import { createHash, randomUUID } from "node:crypto";

import { and, asc, eq, sql } from "drizzle-orm";
import { z } from "zod";

import type { ModelAdapter } from "@/server/ai/adapter/model-adapter";
import type { relationshipMemoryLearningOutputSchema } from "@/server/ai/contracts/output/shared-task-outputs";
import {
  createFakeModelAdapter,
  fakeModelFixtureIds,
  type FakeModelFixtureId,
} from "@/server/ai/fake/fake-model-adapter";
import { executeModelTask } from "@/server/ai/pipeline/execute-model-task";
import {
  disabledModelInputVNextExecutionAdmission,
  type ModelInputVNextExecutionAdmission,
} from "@/server/ai/pipeline/model-input-vnext-execution-admission";
import type { EmorapyDatabase } from "@/server/data/database";
import {
  sharedLivingMemoryCandidates,
  sharedLivingMemoryRuns,
  sharedLivingMemoryRunSources,
} from "@/server/data/schema";
import { ApplicationError } from "@/shared/contracts/application-error";

import type { createLivingMemoryItemService } from "./living-memory-item-service";
import { loadEligibleSharedLivingMemoryCheckpointUsing } from "./living-memory-shared-learning-checkpoint";
import { materializeRelationshipMemoryCandidateUsing } from "./living-memory-shared-learning-materialization";
import { relationshipMemoryExtractionPolicyVersion } from "./living-memory-shared-learning-policy";
import { hasOpenSharedModelProposalUsing } from "./living-memory-shared-proposal-state";
import { extractSharedLivingMemoryCheckpointRequestSchema } from "./living-memory-request-schemas";

type Transaction = Parameters<Parameters<EmorapyDatabase["transaction"]>[0]>[0];
type Output = z.infer<typeof relationshipMemoryLearningOutputSchema>;
type Input = z.input<typeof extractSharedLivingMemoryCheckpointRequestSchema> &
  Readonly<{ idempotencyKey: string; fixture?: FakeModelFixtureId }>;
type Options = Readonly<{
  database: EmorapyDatabase;
  fixtureNamespace: string;
  enabled: boolean;
  items: Pick<
    ReturnType<typeof createLivingMemoryItemService>,
    "createInTransaction"
  >;
  now?: () => Date;
  createId?: () => string;
  modelAdapterFactory?: (fixture: FakeModelFixtureId) => ModelAdapter;
  modelInputVNextExecutionAdmission?: ModelInputVNextExecutionAdmission;
  forbiddenOutputCanaries?: readonly string[];
}>;

const commandSchema = extractSharedLivingMemoryCheckpointRequestSchema.extend({
  idempotencyKey: z.string().regex(/^[A-Za-z0-9_-]{8,128}$/),
  fixture: z.enum(fakeModelFixtureIds).optional(),
});
const taskId = "AI-SHR-MEMORY-001" as const;
const taskVersion = "1.0.0" as const;
const promptVersion = "p1" as const;
const schemaVersion = "1" as const;

function sha256(value: unknown) {
  return createHash("sha256")
    .update(typeof value === "string" ? value : JSON.stringify(value), "utf8")
    .digest("hex");
}

export function createLivingMemorySharedLearningService(options: Options) {
  const now = options.now ?? (() => new Date());
  const createId = options.createId ?? randomUUID;
  const modelAdapterFactory =
    options.modelAdapterFactory ??
    ((fixture: FakeModelFixtureId) => createFakeModelAdapter({ fixture }));
  const admission =
    options.modelInputVNextExecutionAdmission ??
    disabledModelInputVNextExecutionAdmission;

  async function existingRunUsing(
    database: EmorapyDatabase | Transaction,
    relationshipId: string,
    idempotencyKey: string,
  ) {
    const [run] = await database
      .select()
      .from(sharedLivingMemoryRuns)
      .where(
        and(
          eq(sharedLivingMemoryRuns.fixtureNamespace, options.fixtureNamespace),
          eq(sharedLivingMemoryRuns.relationshipId, relationshipId),
          eq(sharedLivingMemoryRuns.idempotencyKey, idempotencyKey),
        ),
      )
      .limit(1);
    return run ?? null;
  }

  async function readRunViewUsing(
    database: EmorapyDatabase | Transaction,
    run: typeof sharedLivingMemoryRuns.$inferSelect,
    requestFingerprint: string,
  ) {
    if (run.requestFingerprint !== requestFingerprint) {
      throw new ApplicationError("duplicate_mismatch");
    }
    if (run.status === "pending") {
      throw new ApplicationError("retryable_failure");
    }
    const candidates = await database
      .select()
      .from(sharedLivingMemoryCandidates)
      .where(eq(sharedLivingMemoryCandidates.runId, run.id))
      .orderBy(asc(sharedLivingMemoryCandidates.ordinal));
    return {
      run: {
        id: run.id,
        relationshipId: run.relationshipId,
        status: run.status,
        failureKind: run.failureKind,
        completedAt: run.completedAt?.toISOString() ?? null,
      },
      candidates,
      idempotencyStatus: "replayed" as const,
    };
  }

  async function reserveRun(
    actorUserId: string,
    request: z.infer<typeof extractSharedLivingMemoryCheckpointRequestSchema>,
    idempotencyKey: string,
    requestFingerprint: string,
  ) {
    return options.database.transaction(async (transaction) => {
      const checkpoint = await loadEligibleSharedLivingMemoryCheckpointUsing(
        transaction,
        {
          fixtureNamespace: options.fixtureNamespace,
          actorUserId,
          request,
          now: now(),
          lock: true,
        },
      );
      const prior = await existingRunUsing(
        transaction,
        request.relationshipId,
        idempotencyKey,
      );
      if (prior) {
        return {
          kind: "existing" as const,
          view: await readRunViewUsing(transaction, prior, requestFingerprint),
        };
      }
      const [pending] = await transaction
        .select({ id: sharedLivingMemoryRuns.id })
        .from(sharedLivingMemoryRuns)
        .where(
          and(
            eq(
              sharedLivingMemoryRuns.fixtureNamespace,
              options.fixtureNamespace,
            ),
            eq(sharedLivingMemoryRuns.relationshipId, request.relationshipId),
            eq(sharedLivingMemoryRuns.status, "pending"),
          ),
        )
        .limit(1);
      if (pending) throw new ApplicationError("retryable_failure");
      if (
        await hasOpenSharedModelProposalUsing(
          transaction,
          options.fixtureNamespace,
          request.relationshipId,
        )
      ) {
        throw new ApplicationError("invalid_transition");
      }

      const runId = createId();
      const createdAt = now();
      await transaction.insert(sharedLivingMemoryRuns).values({
        id: runId,
        relationshipId: request.relationshipId,
        caseId: request.caseId,
        roomId: request.roomId,
        actorUserId,
        checkpointMessageId: checkpoint.checkpoint.id,
        checkpointMessageVersion: checkpoint.checkpoint.version,
        checkpointMessageSequence: checkpoint.checkpoint.sequence,
        relationshipVersion: checkpoint.relationshipVersion,
        participantSetDigest: checkpoint.participantSetDigest,
        memoryAuthoritySetDigest: checkpoint.memoryAuthoritySetDigest,
        taskId,
        taskVersion,
        promptVersion,
        schemaVersion,
        idempotencyKey,
        requestFingerprint,
        inputManifestHash: checkpoint.inputManifestHash,
        status: "pending",
        failureKind: "pending_execution",
        createdAt,
        fixtureNamespace: options.fixtureNamespace,
      });
      await transaction.insert(sharedLivingMemoryRunSources).values(
        checkpoint.sources.map((source, ordinal) => ({
          runId,
          ordinal,
          messageId: source.id,
          messageVersion: source.version,
          messageSequence: source.sequence,
          sourceUserId: source.authorUserId,
          sourceAuthorFutureUseVersion: source.sourceAuthorFutureUseVersion,
          contentHash: source.contentHash,
          fixtureNamespace: options.fixtureNamespace,
        })),
      );
      return { kind: "reserved" as const, runId, checkpoint };
    });
  }

  async function currentAuthority(
    actorUserId: string,
    request: z.infer<typeof extractSharedLivingMemoryCheckpointRequestSchema>,
    inputManifestHash: string,
  ) {
    try {
      const checkpoint = await loadEligibleSharedLivingMemoryCheckpointUsing(
        options.database,
        {
          fixtureNamespace: options.fixtureNamespace,
          actorUserId,
          request,
          now: now(),
          lock: false,
        },
      );
      return {
        authorityVersion: checkpoint.relationshipVersion,
        contextStatus:
          checkpoint.inputManifestHash === inputManifestHash
            ? ("active" as const)
            : ("revoked" as const),
      };
    } catch {
      return {
        authorityVersion: request.expectedRelationshipVersion,
        contextStatus: "revoked" as const,
      };
    }
  }

  async function finalizeRun(
    actorUserId: string,
    runId: string,
    request: z.infer<typeof extractSharedLivingMemoryCheckpointRequestSchema>,
    requestFingerprint: string,
    reservedManifestHash: string,
    execution: Awaited<ReturnType<typeof executeModelTask>>,
  ) {
    return options.database.transaction(async (transaction) => {
      let checkpoint: Awaited<
        ReturnType<typeof loadEligibleSharedLivingMemoryCheckpointUsing>
      > | null = null;
      try {
        checkpoint = await loadEligibleSharedLivingMemoryCheckpointUsing(
          transaction,
          {
            fixtureNamespace: options.fixtureNamespace,
            actorUserId,
            request,
            now: now(),
            lock: true,
          },
        );
      } catch {
        checkpoint = null;
      }
      await transaction.execute(sql`
        select id from shared_living_memory_runs
        where fixture_namespace = ${options.fixtureNamespace}
          and id = ${runId}
        for update
      `);
      const [run] = await transaction
        .select()
        .from(sharedLivingMemoryRuns)
        .where(
          and(
            eq(
              sharedLivingMemoryRuns.fixtureNamespace,
              options.fixtureNamespace,
            ),
            eq(sharedLivingMemoryRuns.id, runId),
            eq(sharedLivingMemoryRuns.relationshipId, request.relationshipId),
          ),
        )
        .limit(1);
      if (!run) throw new ApplicationError("not_found");
      if (run.status !== "pending") {
        return readRunViewUsing(transaction, run, requestFingerprint);
      }
      const authorityCurrent =
        checkpoint?.inputManifestHash === reservedManifestHash;
      const validated =
        execution.status === "validated" &&
        execution.routingSignal === null &&
        authorityCurrent;
      const failureKind = validated
        ? null
        : execution.status === "withheld"
          ? execution.failureKind
          : execution.routingSignal
            ? "private_safety_check_requested"
            : "authority_changed";
      const output =
        validated && execution.status === "validated"
          ? (execution.output as Output)
          : null;
      const completedAt = now();
      await transaction
        .update(sharedLivingMemoryRuns)
        .set({
          status: validated ? "validated" : "withheld",
          failureKind,
          returnedModel:
            validated && execution.status === "validated"
              ? execution.returnedModel
              : null,
          latencyMs:
            validated && execution.status === "validated"
              ? execution.latencyMs
              : null,
          outputHash: sha256(output ?? { failureKind }),
          candidateCount: output?.candidates.length ?? 0,
          completedAt,
        })
        .where(eq(sharedLivingMemoryRuns.id, runId));

      if (output?.candidates[0] && checkpoint) {
        await materializeRelationshipMemoryCandidateUsing(
          transaction,
          {
            fixtureNamespace: options.fixtureNamespace,
            items: options.items,
            createId,
          },
          {
            actorUserId,
            relationshipId: request.relationshipId,
            runId,
            candidate: output.candidates[0],
            sources: checkpoint.sources,
            participantUserIds: checkpoint.participantUserIds,
            participantDisplayNames: checkpoint.participantDisplayNames,
            completedAt,
          },
        );
      }
      const [terminal] = await transaction
        .select()
        .from(sharedLivingMemoryRuns)
        .where(eq(sharedLivingMemoryRuns.id, runId))
        .limit(1);
      if (!terminal) throw new ApplicationError("internal_failure");
      return {
        ...(await readRunViewUsing(transaction, terminal, requestFingerprint)),
        idempotencyStatus: "created" as const,
      };
    });
  }

  async function extractCheckpoint(actorUserId: string, rawInput: Input) {
    if (!options.enabled) throw new ApplicationError("forbidden");
    const parsed = commandSchema.safeParse(rawInput);
    if (!parsed.success) throw new ApplicationError("invalid_request");
    const { idempotencyKey, fixture, ...request } = parsed.data;
    const requestFingerprint = sha256({
      ...request,
      sourceMessageIds: [...request.sourceMessageIds].sort(),
    });
    const prior = await existingRunUsing(
      options.database,
      request.relationshipId,
      idempotencyKey,
    );
    if (prior) {
      return readRunViewUsing(options.database, prior, requestFingerprint);
    }
    const reservation = await reserveRun(
      actorUserId,
      request,
      idempotencyKey,
      requestFingerprint,
    );
    if (reservation.kind === "existing") return reservation.view;

    const execution = await executeModelTask({
      admission,
      createAdapter: () => modelAdapterFactory(fixture ?? "success"),
      request: {
        taskId,
        taskVersion,
        promptVersion,
        schemaVersion,
        operationId: reservation.runId,
        principalScope: `relationship:${request.relationshipId}`,
        purpose: "relationship_memory_extraction",
        locale: "en",
        sourceManifest: reservation.checkpoint.sources.map((source) => ({
          sourceId: source.providerSourceId,
          sourceVersion: source.version,
          authority: "shared_human_message" as const,
        })),
        content: reservation.checkpoint.sources.map((source) => ({
          sourceId: source.providerSourceId,
          text: source.content,
        })),
        requestedLivingMemoryEffect: {
          policyVersion: relationshipMemoryExtractionPolicyVersion,
          target: "relationship",
          purpose: "relationship_model_maintenance",
          maxCandidates: 1,
        },
        currentState: {
          authorityVersion: reservation.checkpoint.relationshipVersion,
          contextStatus: "active",
          charterMode: null,
        },
        constraints: {
          allowedProposedActions: ["review_proposal", "continue_without_ai"],
          prohibitedEffects: [
            "authorize",
            "consent",
            "share",
            "diagnose",
            "transition_state",
            "notify",
          ],
        },
      },
      forbiddenOutputCanaries: options.forbiddenOutputCanaries ?? [],
      readCurrentAuthority: () =>
        currentAuthority(
          actorUserId,
          request,
          reservation.checkpoint.inputManifestHash,
        ),
    });
    return finalizeRun(
      actorUserId,
      reservation.runId,
      request,
      requestFingerprint,
      reservation.checkpoint.inputManifestHash,
      execution,
    );
  }

  return { extractCheckpoint };
}
