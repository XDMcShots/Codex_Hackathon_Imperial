import { createHash, randomUUID } from "node:crypto";

import { and, eq, inArray, isNull } from "drizzle-orm";

import { sharedConversationOutputSchema } from "@/server/ai/contracts/output/shared-task-outputs";
import type { EmorapyDatabase } from "@/server/data/database";
import {
  aiInterventions,
  livingMemoryPublicResponseRuns,
  repairCases,
  roomCharterVersions,
  roomMessageExactContextDependencies,
  roomMessages,
} from "@/server/data/schema";
import { publishFacilitatorRoomMessageUsing } from "@/server/domain/room/facilitator-room-publication";
import { deriveRoomMessageSourceTime } from "@/server/domain/room/shared-ai-source-time-authority";
import { ApplicationError } from "@/shared/contracts/application-error";

import {
  requireLivingMemoryEnabled,
  type LivingMemoryTransaction,
} from "./living-memory-command-support";
import { hashLivingMemoryContent } from "./living-memory-policy";
import {
  projectLivingMemoryCandidateToSharedConversationOutput,
  readCanonicalLivingMemoryPublicResponseCandidateUsing,
} from "./living-memory-public-response-candidate-read-model";
import type { createLivingMemoryPublicResponsePreparationService } from "./living-memory-public-response-preparation-service";

type PreparationResolver = Pick<
  ReturnType<typeof createLivingMemoryPublicResponsePreparationService>,
  "resolveCurrentUsing"
>;

type Options = Readonly<{
  database: EmorapyDatabase;
  fixtureNamespace: string;
  enabled: boolean;
  preparation: PreparationResolver;
  now?: () => Date;
  createId?: () => string;
}>;

function hashExactText(value: string) {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

async function readPublishedViewUsing(
  transaction: LivingMemoryTransaction,
  input: Readonly<{
    fixtureNamespace: string;
    runId: string;
    idempotencyStatus: "created" | "replayed";
  }>,
) {
  const canonical = await readCanonicalLivingMemoryPublicResponseCandidateUsing(
    transaction,
    {
      fixtureNamespace: input.fixtureNamespace,
      runId: input.runId,
    },
  );
  const output = projectLivingMemoryCandidateToSharedConversationOutput(
    canonical.candidate,
  );
  const [published] = await transaction
    .select({
      interventionId: aiInterventions.id,
      interventionOutput: aiInterventions.output,
      displayMessageId: roomMessages.id,
      displayContent: roomMessages.displayContent,
      roomVersion: roomMessages.roomVersion,
      publishedAt: livingMemoryPublicResponseRuns.publishedAt,
    })
    .from(livingMemoryPublicResponseRuns)
    .innerJoin(
      aiInterventions,
      eq(aiInterventions.id, livingMemoryPublicResponseRuns.interventionId),
    )
    .innerJoin(
      roomMessages,
      eq(roomMessages.id, aiInterventions.displayMessageId),
    )
    .where(
      and(
        eq(livingMemoryPublicResponseRuns.id, input.runId),
        eq(livingMemoryPublicResponseRuns.state, "published"),
        eq(aiInterventions.executionKind, "living_memory_two_stage"),
        eq(aiInterventions.status, "displayed"),
        eq(
          livingMemoryPublicResponseRuns.fixtureNamespace,
          input.fixtureNamespace,
        ),
        eq(aiInterventions.fixtureNamespace, input.fixtureNamespace),
        eq(roomMessages.fixtureNamespace, input.fixtureNamespace),
        isNull(roomMessages.invalidatedAt),
      ),
    )
    .limit(1);
  if (!published?.publishedAt) {
    throw new ApplicationError("internal_failure", {
      currentState: "living_memory_publication_row_incomplete",
    });
  }
  if (published.displayContent !== canonical.candidate.userVisibleText) {
    throw new ApplicationError("internal_failure", {
      currentState: "living_memory_publication_display_drifted",
    });
  }
  const persistedOutput = sharedConversationOutputSchema.safeParse(
    published.interventionOutput,
  );
  if (
    !persistedOutput.success ||
    hashLivingMemoryContent(persistedOutput.data) !==
      hashLivingMemoryContent(output)
  ) {
    throw new ApplicationError("internal_failure", {
      currentState: "living_memory_publication_output_drifted",
    });
  }
  return Object.freeze({
    runId: canonical.run.id,
    interventionId: published.interventionId,
    displayMessageId: published.displayMessageId,
    roomVersion: published.roomVersion,
    publishedAt: published.publishedAt.toISOString(),
    output,
    idempotencyStatus: input.idempotencyStatus,
  });
}

export function createLivingMemoryPublicResponsePublicationService(
  options: Options,
) {
  const now = options.now ?? (() => new Date());
  const createId = options.createId ?? randomUUID;

  async function publish(runId: string) {
    requireLivingMemoryEnabled(options.enabled);
    return options.database.transaction(async (transaction) => {
      const resolution = await options.preparation.resolveCurrentUsing(
        transaction,
        runId,
      );
      if (
        resolution.kind === "terminal" &&
        resolution.run.state === "published"
      ) {
        return readPublishedViewUsing(transaction, {
          fixtureNamespace: options.fixtureNamespace,
          runId,
          idempotencyStatus: "replayed",
        });
      }
      if (
        resolution.kind !== "current" ||
        resolution.run.state !== "candidate_complete_unpublished"
      ) {
        throw new ApplicationError("invalid_transition");
      }

      const canonical =
        await readCanonicalLivingMemoryPublicResponseCandidateUsing(
          transaction,
          { fixtureNamespace: options.fixtureNamespace, runId },
        );
      const output = projectLivingMemoryCandidateToSharedConversationOutput(
        canonical.candidate,
      );
      const [currentCase] = await transaction
        .select({ version: repairCases.version, status: repairCases.status })
        .from(repairCases)
        .where(
          and(
            eq(repairCases.id, canonical.run.caseId),
            eq(repairCases.fixtureNamespace, options.fixtureNamespace),
          ),
        )
        .limit(1);
      const [charter] = await transaction
        .select({
          version: roomCharterVersions.version,
          mode: roomCharterVersions.mode,
          status: roomCharterVersions.status,
        })
        .from(roomCharterVersions)
        .where(
          and(
            eq(roomCharterVersions.id, canonical.run.charterVersionId),
            eq(roomCharterVersions.fixtureNamespace, options.fixtureNamespace),
          ),
        )
        .limit(1);
      if (
        currentCase?.status !== "room_active" ||
        charter?.status !== "effective" ||
        charter.version !== canonical.run.charterVersion ||
        charter.mode === "listen"
      ) {
        throw new ApplicationError("stale_version");
      }

      const visibleSources = [
        canonical.replyTarget,
        ...canonical.sources,
      ].filter(
        (source, index, sources) =>
          source.lane === "visible_transcript" &&
          source.roomMessageId !== null &&
          sources.findIndex(
            (candidate) => candidate.roomMessageId === source.roomMessageId,
          ) === index,
      );
      const sourceMessageIds = visibleSources.map(
        (source) => source.roomMessageId!,
      );
      const sourceMessages = await transaction
        .select({
          id: roomMessages.id,
          caseId: roomMessages.caseId,
          roomId: roomMessages.roomId,
          version: roomMessages.version,
          messageSequence: roomMessages.messageSequence,
          displayContent: roomMessages.displayContent,
        })
        .from(roomMessages)
        .where(
          and(
            inArray(roomMessages.id, sourceMessageIds),
            eq(roomMessages.fixtureNamespace, options.fixtureNamespace),
            isNull(roomMessages.invalidatedAt),
          ),
        );
      const sourceMessageById = new Map(
        sourceMessages.map((message) => [message.id, message]),
      );
      for (const source of visibleSources) {
        const message = sourceMessageById.get(source.roomMessageId!);
        if (
          !message ||
          message.caseId !== canonical.run.caseId ||
          message.roomId !== canonical.run.roomId ||
          message.version !== source.sourceVersion ||
          message.messageSequence === null ||
          source.sourceId !== `message:${message.id}:v${message.version}` ||
          hashExactText(message.displayContent) !== source.sourceContentHash
        ) {
          throw new ApplicationError("stale_version");
        }
      }

      const changedAt = now();
      const displayMessageId = createId();
      const sourceTime = deriveRoomMessageSourceTime(charter);
      const producingModelCompatibilityDigest = hashLivingMemoryContent({
        contract: "living_memory_historical_ai_compatibility.v1",
        runContractVersion: canonical.run.runContractVersion,
        publicRealizerContractVersion:
          canonical.run.publicRealizerContractVersion,
        candidateHash: canonical.run.candidateHash,
        sourceSetDigest: canonical.run.sourceSetDigest,
        compatibilityRevision: sourceTime.sourceTimeCompatibilityRevision,
      });
      const publication = await publishFacilitatorRoomMessageUsing(
        transaction,
        {
          fixtureNamespace: options.fixtureNamespace,
          caseId: canonical.run.caseId,
          roomId: canonical.run.roomId,
          operationId: canonical.run.interventionId,
          expectedCaseVersion: currentCase.version,
          displayMessageId,
          eventId: createId(),
          displayContent: canonical.candidate.userVisibleText,
          output,
          sourceTime,
          producingModelCompatibilityDigest,
          changedAt,
          execution: {
            executionKind: "living_memory_two_stage",
            returnedModel: null,
            latencyMs: null,
          },
        },
      );
      await transaction.insert(roomMessageExactContextDependencies).values(
        visibleSources.map((source) => {
          const message = sourceMessageById.get(source.roomMessageId!)!;
          return {
            fixtureNamespace: options.fixtureNamespace,
            caseId: canonical.run.caseId,
            roomId: canonical.run.roomId,
            dependentMessageId: displayMessageId,
            dependentMessageVersion: 1,
            dependentMessageSequence: publication.messageSequence,
            dependencyMessageId: message.id,
            dependencyMessageVersion: message.version,
            dependencyMessageSequence: message.messageSequence!,
            dependencyKind:
              source.ordinal === canonical.replyTarget.ordinal
                ? ("reply" as const)
                : ("referent" as const),
            createdAt: changedAt,
          };
        }),
      );
      const [publishedRun] = await transaction
        .update(livingMemoryPublicResponseRuns)
        .set({
          state: "published",
          publishedAt: changedAt,
          updatedAt: changedAt,
        })
        .where(
          and(
            eq(livingMemoryPublicResponseRuns.id, canonical.run.id),
            eq(
              livingMemoryPublicResponseRuns.state,
              "candidate_complete_unpublished",
            ),
          ),
        )
        .returning({ id: livingMemoryPublicResponseRuns.id });
      if (!publishedRun) throw new ApplicationError("stale_version");

      return readPublishedViewUsing(transaction, {
        fixtureNamespace: options.fixtureNamespace,
        runId,
        idempotencyStatus: "created",
      });
    });
  }

  return { publish };
}
