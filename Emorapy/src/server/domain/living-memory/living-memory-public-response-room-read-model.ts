import { createHash } from "node:crypto";

import { and, eq, inArray } from "drizzle-orm";

import { sharedConversationOutputSchema } from "@/server/ai/contracts/output/shared-task-outputs";
import type { EmorapyDatabase } from "@/server/data/database";
import {
  sharedMemoryItems,
  sharedMemoryItemVersions,
  roomMessages,
  users,
} from "@/server/data/schema";
import {
  directMentionCharterRuleId,
  directMentionTriggerId,
} from "@/server/domain/room/direct-mention-policy";
import { ApplicationError } from "@/shared/contracts/application-error";
import type { FacilitatorRoomMessageReadModel } from "@/shared/contracts/room";

import { hashLivingMemoryContent } from "./living-memory-policy";
import {
  projectLivingMemoryCandidateToSharedConversationOutput,
  readCanonicalLivingMemoryPublicResponseCandidateUsing,
} from "./living-memory-public-response-candidate-read-model";

type ReadDatabase =
  | EmorapyDatabase
  | Parameters<Parameters<EmorapyDatabase["transaction"]>[0]>[0];

function hashExactText(value: string) {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

export async function readPublishedLivingMemoryRoomInterventionUsing(
  database: ReadDatabase,
  input: Readonly<{
    fixtureNamespace: string;
    caseId: string;
    interventionId: string;
    actorDisplayName: string;
    directMentionMessageId: string;
    interventionOutput: unknown;
    charterVersion: number;
    charterMode: "mention" | "guide";
    displayText: string;
  }>,
): Promise<FacilitatorRoomMessageReadModel["intervention"]> {
  const canonical = await readCanonicalLivingMemoryPublicResponseCandidateUsing(
    database,
    {
      fixtureNamespace: input.fixtureNamespace,
      interventionId: input.interventionId,
    },
  );
  const projected = projectLivingMemoryCandidateToSharedConversationOutput(
    canonical.candidate,
  );
  const persistedOutput = sharedConversationOutputSchema.safeParse(
    input.interventionOutput,
  );
  if (
    canonical.run.state !== "published" ||
    canonical.run.publishedAt === null ||
    input.displayText !== canonical.candidate.userVisibleText ||
    !persistedOutput.success ||
    hashLivingMemoryContent(persistedOutput.data) !==
      hashLivingMemoryContent(projected)
  ) {
    throw new ApplicationError("internal_failure");
  }

  const publicSources = [...canonical.sources, canonical.replyTarget].filter(
    (source, index, sources) =>
      sources.findIndex(
        (candidate) => candidate.sourceId === source.sourceId,
      ) === index,
  );
  const transcriptIds = publicSources.flatMap((source) =>
    source.roomMessageId ? [source.roomMessageId] : [],
  );
  const memoryIds = publicSources.flatMap((source) =>
    source.sharedMemoryItemId ? [source.sharedMemoryItemId] : [],
  );
  const transcriptRows = transcriptIds.length
    ? await database
        .select({
          id: roomMessages.id,
          caseId: roomMessages.caseId,
          authorType: roomMessages.authorType,
          authorUserId: roomMessages.authorUserId,
          messageType: roomMessages.messageType,
          text: roomMessages.displayContent,
          version: roomMessages.version,
          invalidatedAt: roomMessages.invalidatedAt,
          authorDisplayName: users.displayName,
        })
        .from(roomMessages)
        .leftJoin(
          users,
          and(
            eq(users.id, roomMessages.authorUserId),
            eq(users.fixtureNamespace, input.fixtureNamespace),
          ),
        )
        .where(
          and(
            inArray(roomMessages.id, transcriptIds),
            eq(roomMessages.fixtureNamespace, input.fixtureNamespace),
          ),
        )
    : [];
  const memoryRows = memoryIds.length
    ? await database
        .select({
          id: sharedMemoryItems.id,
          caseId: sharedMemoryItems.caseId,
          relationshipId: sharedMemoryItems.relationshipId,
          sourceUserId: sharedMemoryItems.sourceUserId,
          version: sharedMemoryItemVersions.version,
          authority: sharedMemoryItemVersions.authority,
          text: sharedMemoryItemVersions.exactText,
          sourceDisplayName: users.displayName,
        })
        .from(sharedMemoryItems)
        .innerJoin(
          sharedMemoryItemVersions,
          and(
            eq(sharedMemoryItemVersions.itemId, sharedMemoryItems.id),
            eq(
              sharedMemoryItemVersions.fixtureNamespace,
              input.fixtureNamespace,
            ),
          ),
        )
        .innerJoin(
          users,
          and(
            eq(users.id, sharedMemoryItems.sourceUserId),
            eq(users.fixtureNamespace, input.fixtureNamespace),
          ),
        )
        .where(
          and(
            inArray(sharedMemoryItems.id, memoryIds),
            eq(sharedMemoryItems.fixtureNamespace, input.fixtureNamespace),
          ),
        )
    : [];
  const transcriptById = new Map(
    transcriptRows.map((source) => [source.id, source]),
  );
  const memoryByIdentity = new Map(
    memoryRows.map((source) => [`${source.id}:${source.version}`, source]),
  );
  const usedSourceIds = new Set(projected.sourceIds);
  const sources = publicSources.map((source) => {
    if (source.lane === "visible_transcript" && source.roomMessageId) {
      const message = transcriptById.get(source.roomMessageId);
      const human = source.authority === "shared_human_message";
      if (
        !message ||
        message.caseId !== input.caseId ||
        message.invalidatedAt !== null ||
        message.version !== source.sourceVersion ||
        source.sourceId !== `message:${message.id}:v${message.version}` ||
        hashExactText(message.text) !== source.sourceContentHash ||
        (human
          ? message.authorType !== "human" ||
            message.messageType !== "human" ||
            !message.authorUserId ||
            !message.authorDisplayName
          : source.authority !== "shared_ai_message_context" ||
            message.authorType !== "shared_facilitator" ||
            message.messageType !== "facilitator_intervention" ||
            message.authorUserId !== null)
      ) {
        throw new ApplicationError("internal_failure");
      }
      const sourceDisplayName = human
        ? message.authorDisplayName!
        : "Shared Facilitator";
      return {
        sourceId: source.sourceId,
        sourceVersion: source.sourceVersion,
        sourceUserId: message.authorUserId,
        sourceDisplayName,
        authority: source.authority,
        label:
          message.id === input.directMentionMessageId
            ? `Direct mention by ${sourceDisplayName}`
            : human
              ? `Selected exact message by ${sourceDisplayName}`
              : "Selected prior Shared Facilitator context",
        text: message.text,
        usedInResponse: usedSourceIds.has(source.sourceId),
      } as const;
    }
    if (source.lane === "governed_shared" && source.sharedMemoryItemId) {
      const memory = memoryByIdentity.get(
        `${source.sharedMemoryItemId}:${source.sourceVersion}`,
      );
      if (
        !memory ||
        memory.caseId !== input.caseId ||
        memory.relationshipId !== canonical.run.relationshipId ||
        memory.authority !== source.authority ||
        !memory.sourceDisplayName ||
        source.sourceId !== `shared_memory:${memory.id}:v${memory.version}` ||
        hashExactText(memory.text) !== source.sourceContentHash
      ) {
        throw new ApplicationError("internal_failure");
      }
      return {
        sourceId: source.sourceId,
        sourceVersion: source.sourceVersion,
        sourceUserId: memory.sourceUserId,
        sourceDisplayName: memory.sourceDisplayName,
        authority: source.authority,
        label: `Governed Shared Memory by ${memory.sourceDisplayName}`,
        text: memory.text,
        usedInResponse: usedSourceIds.has(source.sourceId),
      } as const;
    }
    throw new ApplicationError("internal_failure");
  });

  return {
    id: input.interventionId,
    triggerId: directMentionTriggerId,
    triggerLabel: "Direct @Emorapy mention",
    charterRuleId: directMentionCharterRuleId,
    charterVersion: input.charterVersion,
    charterMode: input.charterMode,
    timing: "direct_request",
    outputType: canonical.candidate.responseKind,
    rationale:
      "A participant explicitly asked the Shared Facilitator to respond under the current Mention or Guide charter.",
    sources,
    contextBoundary:
      "Only the exact visible Room messages and governed Shared Memory listed here are public evidence. Private material is never exposed or cited as Shared evidence.",
    uncertainties: projected.uncertainties,
    proposedSummary: null,
    moduleOffer: null,
    requestedByDisplayName: input.actorDisplayName,
  };
}
