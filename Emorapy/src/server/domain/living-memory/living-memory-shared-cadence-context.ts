import { createHash } from "node:crypto";

import {
  and,
  asc,
  desc,
  eq,
  gt,
  gte,
  inArray,
  lte,
  or,
  sql,
} from "drizzle-orm";

import { sharedAiSourceTimeCompatibilityRevision } from "@/server/config/shared-ai-source-time-environment";
import type { EmorapyDatabase } from "@/server/data/database";
import {
  memoryProcessingAuthorities,
  relationshipParticipants,
  relationships,
  repairCases,
  roomMessages,
  sharedLivingMemoryCadenceIntents,
  sharedLivingMemoryCadenceIntentStates,
} from "@/server/data/schema";
import { readEligibleRoomMessageUsing } from "@/server/domain/room/shared-ai-source-time-authority";

import type { SharedLivingMemoryCadenceSource } from "./living-memory-shared-cadence-policy";
import { hasOpenSharedModelProposalUsing } from "./living-memory-shared-proposal-state";

type Transaction = Parameters<Parameters<EmorapyDatabase["transaction"]>[0]>[0];

export function hashSharedLivingMemoryCadenceValue(value: unknown) {
  return createHash("sha256")
    .update(typeof value === "string" ? value : JSON.stringify(value), "utf8")
    .digest("hex");
}

function utcDayStart(value: Date) {
  return new Date(
    Date.UTC(value.getUTCFullYear(), value.getUTCMonth(), value.getUTCDate()),
  );
}

export async function loadSharedLivingMemoryCadenceContextUsing(
  transaction: Transaction,
  input: Readonly<{
    fixtureNamespace: string;
    roomId: string;
    caseId: string;
    relationshipId: string;
    triggerMessageId: string;
    evaluatedAt: Date;
  }>,
) {
  const [relationshipState] = await transaction
    .select({
      version: relationships.version,
      status: relationships.status,
      caseStatus: repairCases.status,
    })
    .from(relationships)
    .innerJoin(
      repairCases,
      and(
        eq(repairCases.fixtureNamespace, input.fixtureNamespace),
        eq(repairCases.id, input.caseId),
        eq(repairCases.relationshipId, relationships.id),
      ),
    )
    .where(
      and(
        eq(relationships.fixtureNamespace, input.fixtureNamespace),
        eq(relationships.id, input.relationshipId),
      ),
    )
    .limit(1);
  if (
    !relationshipState ||
    relationshipState.status !== "linked" ||
    relationshipState.caseStatus !== "room_active"
  ) {
    return { kind: "skip" as const, reason: "relationship_inactive" as const };
  }

  const participants = await transaction
    .select({
      userId: relationshipParticipants.userId,
      version: relationshipParticipants.version,
      accessEndedAt: relationshipParticipants.accessEndedAt,
    })
    .from(relationshipParticipants)
    .where(
      and(
        eq(relationshipParticipants.fixtureNamespace, input.fixtureNamespace),
        eq(relationshipParticipants.relationshipId, input.relationshipId),
      ),
    )
    .orderBy(asc(relationshipParticipants.userId));
  if (
    participants.length !== 2 ||
    participants.some((participant) => participant.accessEndedAt !== null)
  ) {
    return { kind: "skip" as const, reason: "relationship_inactive" as const };
  }
  const participantUserIds = participants.map(
    (participant) => participant.userId,
  ) as [string, string];
  const authorities = await transaction
    .select({
      ownerUserId: memoryProcessingAuthorities.ownerUserId,
      version: memoryProcessingAuthorities.currentVersion,
      state: memoryProcessingAuthorities.currentState,
    })
    .from(memoryProcessingAuthorities)
    .where(
      and(
        eq(
          memoryProcessingAuthorities.fixtureNamespace,
          input.fixtureNamespace,
        ),
        inArray(memoryProcessingAuthorities.ownerUserId, participantUserIds),
      ),
    )
    .for("share");
  const authorityByUser = new Map(
    authorities.map((authority) => [authority.ownerUserId, authority]),
  );
  if (
    participantUserIds.some(
      (participantId) =>
        authorityByUser.get(participantId)?.state !== "granted",
    )
  ) {
    return {
      kind: "skip" as const,
      reason: "memory_authority_missing" as const,
    };
  }

  const [trigger] = await transaction
    .select({
      id: roomMessages.id,
      sequence: roomMessages.messageSequence,
      authorType: roomMessages.authorType,
      authorUserId: roomMessages.authorUserId,
      creationSharedAiUseClass: roomMessages.creationSharedAiUseClass,
      sourceAuthorFutureUseState: roomMessages.sourceAuthorFutureUseState,
      retrospectiveGrantId: roomMessages.retrospectiveGrantId,
      retrospectiveGrantVersion: roomMessages.retrospectiveGrantVersion,
      futureSharedAiUseStatus: roomMessages.futureSharedAiUseStatus,
      sourceTimeCompatibilityRevision:
        roomMessages.sourceTimeCompatibilityRevision,
      invalidatedAt: roomMessages.invalidatedAt,
    })
    .from(roomMessages)
    .where(
      and(
        eq(roomMessages.fixtureNamespace, input.fixtureNamespace),
        eq(roomMessages.caseId, input.caseId),
        eq(roomMessages.roomId, input.roomId),
        eq(roomMessages.id, input.triggerMessageId),
      ),
    )
    .limit(1);
  if (
    !trigger?.sequence ||
    trigger.authorType !== "human" ||
    !trigger.authorUserId ||
    !participantUserIds.includes(trigger.authorUserId) ||
    trigger.creationSharedAiUseClass !== "ordinary_allowed" ||
    trigger.sourceAuthorFutureUseState !== "eligible" ||
    trigger.retrospectiveGrantId !== null ||
    trigger.retrospectiveGrantVersion !== null ||
    trigger.futureSharedAiUseStatus !== "eligible" ||
    trigger.sourceTimeCompatibilityRevision !==
      sharedAiSourceTimeCompatibilityRevision ||
    trigger.invalidatedAt !== null
  ) {
    return { kind: "skip" as const, reason: "trigger_not_eligible" as const };
  }

  const [latestIntent] = await transaction
    .select({
      roomId: sharedLivingMemoryCadenceIntents.roomId,
      checkpointMessageSequence:
        sharedLivingMemoryCadenceIntents.checkpointMessageSequence,
      createdAt: sharedLivingMemoryCadenceIntents.createdAt,
    })
    .from(sharedLivingMemoryCadenceIntents)
    .where(
      and(
        eq(
          sharedLivingMemoryCadenceIntents.fixtureNamespace,
          input.fixtureNamespace,
        ),
        eq(
          sharedLivingMemoryCadenceIntents.relationshipId,
          input.relationshipId,
        ),
      ),
    )
    .orderBy(desc(sharedLivingMemoryCadenceIntents.createdAt))
    .limit(1);
  const [liveIntent] = await transaction
    .select({ intentId: sharedLivingMemoryCadenceIntentStates.intentId })
    .from(sharedLivingMemoryCadenceIntentStates)
    .innerJoin(
      sharedLivingMemoryCadenceIntents,
      eq(
        sharedLivingMemoryCadenceIntents.id,
        sharedLivingMemoryCadenceIntentStates.intentId,
      ),
    )
    .where(
      and(
        eq(
          sharedLivingMemoryCadenceIntentStates.fixtureNamespace,
          input.fixtureNamespace,
        ),
        eq(
          sharedLivingMemoryCadenceIntents.relationshipId,
          input.relationshipId,
        ),
        or(
          eq(sharedLivingMemoryCadenceIntentStates.status, "pending"),
          eq(sharedLivingMemoryCadenceIntentStates.status, "claimed"),
        ),
      ),
    )
    .limit(1);
  const [dailyCount] = await transaction
    .select({ count: sql<number>`count(*)::int` })
    .from(sharedLivingMemoryCadenceIntents)
    .where(
      and(
        eq(
          sharedLivingMemoryCadenceIntents.fixtureNamespace,
          input.fixtureNamespace,
        ),
        eq(
          sharedLivingMemoryCadenceIntents.relationshipId,
          input.relationshipId,
        ),
        gte(
          sharedLivingMemoryCadenceIntents.createdAt,
          utcDayStart(input.evaluatedAt),
        ),
      ),
    );
  const previousCheckpointSequence =
    latestIntent?.roomId === input.roomId
      ? latestIntent.checkpointMessageSequence
      : 0;
  const recentHumanMessages = await transaction
    .select({
      id: roomMessages.id,
      version: roomMessages.version,
      sequence: roomMessages.messageSequence,
      authorUserId: roomMessages.authorUserId,
      content: roomMessages.displayContent,
      creationSharedAiUseClass: roomMessages.creationSharedAiUseClass,
      sourceAuthorFutureUseVersion: roomMessages.sourceAuthorFutureUseVersion,
      sourceAuthorFutureUseState: roomMessages.sourceAuthorFutureUseState,
      retrospectiveGrantId: roomMessages.retrospectiveGrantId,
      retrospectiveGrantVersion: roomMessages.retrospectiveGrantVersion,
      futureSharedAiUseStatus: roomMessages.futureSharedAiUseStatus,
      sourceTimeCompatibilityRevision:
        roomMessages.sourceTimeCompatibilityRevision,
      invalidatedAt: roomMessages.invalidatedAt,
    })
    .from(roomMessages)
    .where(
      and(
        eq(roomMessages.fixtureNamespace, input.fixtureNamespace),
        eq(roomMessages.caseId, input.caseId),
        eq(roomMessages.roomId, input.roomId),
        eq(roomMessages.authorType, "human"),
        gt(roomMessages.messageSequence, previousCheckpointSequence),
        lte(roomMessages.messageSequence, trigger.sequence),
      ),
    )
    .orderBy(desc(roomMessages.messageSequence))
    .limit(8)
    .for("share");
  const contiguousEligibleSources: SharedLivingMemoryCadenceSource[] = [];
  for (const message of recentHumanMessages) {
    if (
      !message.sequence ||
      !message.authorUserId ||
      !participantUserIds.includes(message.authorUserId) ||
      message.creationSharedAiUseClass !== "ordinary_allowed" ||
      !message.sourceAuthorFutureUseVersion ||
      message.sourceAuthorFutureUseState !== "eligible" ||
      message.retrospectiveGrantId !== null ||
      message.retrospectiveGrantVersion !== null ||
      message.futureSharedAiUseStatus !== "eligible" ||
      message.sourceTimeCompatibilityRevision !==
        sharedAiSourceTimeCompatibilityRevision ||
      message.invalidatedAt !== null
    ) {
      break;
    }
    const eligible = await readEligibleRoomMessageUsing(transaction, {
      fixtureNamespace: input.fixtureNamespace,
      caseId: input.caseId,
      roomId: input.roomId,
      messageId: message.id,
      purpose: "shared_conversation",
      participantUserIds,
      now: input.evaluatedAt,
    });
    if (!eligible || eligible.authorType !== "human") break;
    contiguousEligibleSources.unshift({
      id: message.id,
      version: message.version,
      sequence: message.sequence,
      authorUserId: message.authorUserId,
      sourceAuthorFutureUseVersion: message.sourceAuthorFutureUseVersion,
      content: message.content,
      contentHash: hashSharedLivingMemoryCadenceValue(message.content),
    });
  }

  return {
    kind: "ready" as const,
    relationshipVersion: relationshipState.version,
    participants,
    participantUserIds,
    authorityByUser,
    latestIntent,
    hasLiveIntent: Boolean(liveIntent),
    admissionsToday: dailyCount?.count ?? 0,
    hasOpenProposal: await hasOpenSharedModelProposalUsing(
      transaction,
      input.fixtureNamespace,
      input.relationshipId,
    ),
    contiguousEligibleSources,
  };
}
