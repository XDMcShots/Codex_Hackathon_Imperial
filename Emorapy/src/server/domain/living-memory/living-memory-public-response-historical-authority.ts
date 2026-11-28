import { createHash } from "node:crypto";

import { and, asc, eq } from "drizzle-orm";

import { sharedAiSourceTimeCompatibilityRevision } from "@/server/config/shared-ai-source-time-environment";
import type { EmorapyDatabase } from "@/server/data/database";
import {
  livingMemoryPublicResponseCandidates,
  livingMemoryPublicResponseCandidateSources,
  livingMemoryPublicResponseRuns,
  livingMemoryPublicResponseSources,
  roomMessageExactContextDependencies,
  roomMessages,
} from "@/server/data/schema";
import { readCurrentSharedMemoryItemByExactIdentityUsing } from "@/server/domain/memory/shared-memory-compiler";

import { hashLivingMemoryContent } from "./living-memory-policy";

type Database =
  | EmorapyDatabase
  | Parameters<Parameters<EmorapyDatabase["transaction"]>[0]>[0];

export type LivingMemoryHistoricalMessageDependency = Readonly<{
  messageId: string;
  messageVersion: number;
  messageSequence: number;
  contentHash: string;
}>;

function hashExactText(value: string) {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function exactMessageIdentity(
  message: LivingMemoryHistoricalMessageDependency,
) {
  return `${message.messageId}:v${message.messageVersion}:s${message.messageSequence}:${message.contentHash}`;
}

/**
 * Qualifies one already displayed two-stage Living Memory producer without
 * importing the Room source-time evaluator back into the Living Memory domain.
 * The caller remains responsible for recursively checking the returned visible
 * messages under current Room source-time authority.
 */
export async function readCurrentLivingMemoryHistoricalDependenciesUsing(
  database: Database,
  input: Readonly<{
    fixtureNamespace: string;
    interventionId: string;
    caseId: string;
    roomId: string;
    displayMessageId: string;
    displayMessageVersion: number;
    displayMessageSequence: number;
    producingModelCompatibilityDigest: string;
    currentTime: Date;
  }>,
): Promise<readonly LivingMemoryHistoricalMessageDependency[] | null> {
  const [run] = await database
    .select({
      id: livingMemoryPublicResponseRuns.id,
      relationshipId: livingMemoryPublicResponseRuns.relationshipId,
      caseId: livingMemoryPublicResponseRuns.caseId,
      roomId: livingMemoryPublicResponseRuns.roomId,
      runContractVersion: livingMemoryPublicResponseRuns.runContractVersion,
      publicRealizerContractVersion:
        livingMemoryPublicResponseRuns.publicRealizerContractVersion,
      candidateHash: livingMemoryPublicResponseRuns.candidateHash,
      sourceSetDigest: livingMemoryPublicResponseRuns.sourceSetDigest,
    })
    .from(livingMemoryPublicResponseRuns)
    .where(
      and(
        eq(
          livingMemoryPublicResponseRuns.fixtureNamespace,
          input.fixtureNamespace,
        ),
        eq(livingMemoryPublicResponseRuns.interventionId, input.interventionId),
        eq(livingMemoryPublicResponseRuns.caseId, input.caseId),
        eq(livingMemoryPublicResponseRuns.roomId, input.roomId),
        eq(livingMemoryPublicResponseRuns.state, "published"),
      ),
    )
    .limit(1);
  if (!run?.candidateHash) return null;

  const expectedCompatibilityDigest = hashLivingMemoryContent({
    contract: "living_memory_historical_ai_compatibility.v1",
    runContractVersion: run.runContractVersion,
    publicRealizerContractVersion: run.publicRealizerContractVersion,
    candidateHash: run.candidateHash,
    sourceSetDigest: run.sourceSetDigest,
    compatibilityRevision: sharedAiSourceTimeCompatibilityRevision,
  });
  if (input.producingModelCompatibilityDigest !== expectedCompatibilityDigest) {
    return null;
  }

  const [candidate] = await database
    .select({
      replyTargetSourceOrdinal:
        livingMemoryPublicResponseCandidates.replyTargetSourceOrdinal,
    })
    .from(livingMemoryPublicResponseCandidates)
    .where(
      and(
        eq(livingMemoryPublicResponseCandidates.runId, run.id),
        eq(
          livingMemoryPublicResponseCandidates.fixtureNamespace,
          input.fixtureNamespace,
        ),
      ),
    )
    .limit(1);
  if (!candidate) return null;

  const allSources = await database
    .select()
    .from(livingMemoryPublicResponseSources)
    .where(
      and(
        eq(livingMemoryPublicResponseSources.runId, run.id),
        eq(
          livingMemoryPublicResponseSources.fixtureNamespace,
          input.fixtureNamespace,
        ),
      ),
    )
    .orderBy(asc(livingMemoryPublicResponseSources.ordinal));
  if (allSources.length === 0) return null;

  for (const source of allSources) {
    if (source.lane !== "governed_shared") continue;
    if (!source.sharedMemoryItemId) return null;
    const current = await readCurrentSharedMemoryItemByExactIdentityUsing(
      database,
      {
        fixtureNamespace: input.fixtureNamespace,
        relationshipId: run.relationshipId,
        caseId: run.caseId,
        itemId: source.sharedMemoryItemId,
        itemVersion: source.sourceVersion,
        currentTime: input.currentTime,
      },
    );
    if (
      !current ||
      source.sourceId !==
        `shared_memory:${current.itemId}:v${current.itemVersion}` ||
      source.authority !== current.authority ||
      source.sourceContentHash !== hashExactText(current.exactText)
    ) {
      return null;
    }
  }

  const selectedSourceOrdinals = await database
    .select({
      sourceOrdinal: livingMemoryPublicResponseCandidateSources.sourceOrdinal,
    })
    .from(livingMemoryPublicResponseCandidateSources)
    .where(
      and(
        eq(livingMemoryPublicResponseCandidateSources.runId, run.id),
        eq(
          livingMemoryPublicResponseCandidateSources.fixtureNamespace,
          input.fixtureNamespace,
        ),
      ),
    )
    .orderBy(asc(livingMemoryPublicResponseCandidateSources.ordinal));
  const visibleSourceOrdinals = new Set([
    candidate.replyTargetSourceOrdinal,
    ...selectedSourceOrdinals.map((source) => source.sourceOrdinal),
  ]);
  const expectedVisibleSources = allSources.filter(
    (source) =>
      visibleSourceOrdinals.has(source.ordinal) &&
      source.lane === "visible_transcript" &&
      source.roomMessageId !== null,
  );
  if (expectedVisibleSources.length === 0) return null;

  const edges = await database
    .select({
      dependencyMessageId:
        roomMessageExactContextDependencies.dependencyMessageId,
      dependencyMessageVersion:
        roomMessageExactContextDependencies.dependencyMessageVersion,
      dependencyMessageSequence:
        roomMessageExactContextDependencies.dependencyMessageSequence,
    })
    .from(roomMessageExactContextDependencies)
    .where(
      and(
        eq(
          roomMessageExactContextDependencies.fixtureNamespace,
          input.fixtureNamespace,
        ),
        eq(roomMessageExactContextDependencies.caseId, input.caseId),
        eq(roomMessageExactContextDependencies.roomId, input.roomId),
        eq(
          roomMessageExactContextDependencies.dependentMessageId,
          input.displayMessageId,
        ),
        eq(
          roomMessageExactContextDependencies.dependentMessageVersion,
          input.displayMessageVersion,
        ),
        eq(
          roomMessageExactContextDependencies.dependentMessageSequence,
          input.displayMessageSequence,
        ),
      ),
    )
    .orderBy(
      asc(roomMessageExactContextDependencies.dependencyMessageSequence),
      asc(roomMessageExactContextDependencies.dependencyMessageId),
    );
  if (edges.length !== expectedVisibleSources.length) return null;

  const dependencies: LivingMemoryHistoricalMessageDependency[] = [];
  for (const edge of edges) {
    const [message] = await database
      .select({
        messageId: roomMessages.id,
        messageVersion: roomMessages.version,
        messageSequence: roomMessages.messageSequence,
        caseId: roomMessages.caseId,
        roomId: roomMessages.roomId,
        displayContent: roomMessages.displayContent,
      })
      .from(roomMessages)
      .where(
        and(
          eq(roomMessages.fixtureNamespace, input.fixtureNamespace),
          eq(roomMessages.id, edge.dependencyMessageId),
          eq(roomMessages.version, edge.dependencyMessageVersion),
          eq(roomMessages.caseId, input.caseId),
          eq(roomMessages.roomId, input.roomId),
        ),
      )
      .limit(1);
    if (
      !message?.messageSequence ||
      message.messageSequence !== edge.dependencyMessageSequence ||
      message.messageSequence >= input.displayMessageSequence
    ) {
      return null;
    }
    dependencies.push({
      messageId: message.messageId,
      messageVersion: message.messageVersion,
      messageSequence: message.messageSequence,
      contentHash: hashExactText(message.displayContent),
    });
  }

  const expectedIdentities = expectedVisibleSources.map((source) => {
    const edge = dependencies.find(
      (dependency) => dependency.messageId === source.roomMessageId,
    );
    if (
      !edge ||
      !source.roomMessageId ||
      source.sourceId !==
        `message:${source.roomMessageId}:v${source.sourceVersion}`
    ) {
      return null;
    }
    return exactMessageIdentity({
      messageId: source.roomMessageId,
      messageVersion: source.sourceVersion,
      messageSequence: edge.messageSequence,
      contentHash: source.sourceContentHash,
    });
  });
  const actualIdentities = dependencies.map(exactMessageIdentity);
  if (
    expectedIdentities.some((identity) => identity === null) ||
    new Set(expectedIdentities).size !== expectedIdentities.length ||
    new Set(actualIdentities).size !== actualIdentities.length ||
    expectedIdentities.some((identity) => !actualIdentities.includes(identity!))
  ) {
    return null;
  }

  return Object.freeze(
    dependencies.map((dependency) => Object.freeze(dependency)),
  );
}
