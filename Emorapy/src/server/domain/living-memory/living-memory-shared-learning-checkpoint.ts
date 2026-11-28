import { createHash } from "node:crypto";

import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import type { z } from "zod";

import { sharedAiSourceTimeCompatibilityRevision } from "@/server/config/shared-ai-source-time-environment";
import type { EmorapyDatabase } from "@/server/data/database";
import {
  memoryProcessingAuthorities,
  relationshipParticipants,
  relationshipRooms,
  relationships,
  repairCases,
  roomMessages,
  users,
} from "@/server/data/schema";
import { readEligibleRoomMessageUsing } from "@/server/domain/room/shared-ai-source-time-authority";
import { ApplicationError } from "@/shared/contracts/application-error";

import { extractSharedLivingMemoryCheckpointRequestSchema } from "./living-memory-request-schemas";

type Transaction = Parameters<Parameters<EmorapyDatabase["transaction"]>[0]>[0];
type Database = EmorapyDatabase | Transaction;
type Request = z.infer<typeof extractSharedLivingMemoryCheckpointRequestSchema>;

export type SharedLivingMemoryCheckpointSource = Readonly<{
  id: string;
  providerSourceId: string;
  version: number;
  sequence: number;
  authorUserId: string;
  sourceAuthorFutureUseVersion: number;
  content: string;
  contentHash: string;
}>;

function sha256(value: unknown) {
  return createHash("sha256")
    .update(typeof value === "string" ? value : JSON.stringify(value), "utf8")
    .digest("hex");
}

function providerSourceId(id: string, version: number) {
  return `room_message:${id}:v${version}`;
}

async function loadEligibleSharedLivingMemoryCheckpointForInitiatorUsing(
  database: Database,
  input: Readonly<{
    fixtureNamespace: string;
    actorUserId: string | null;
    request: Request;
    now: Date;
    lock: boolean;
  }>,
) {
  if (input.lock) {
    await database.execute(sql`
      select id from relationships
      where fixture_namespace = ${input.fixtureNamespace}
        and id = ${input.request.relationshipId}
      for update
    `);
  }
  const [relationship] = await database
    .select({ version: relationships.version, status: relationships.status })
    .from(relationships)
    .where(
      and(
        eq(relationships.fixtureNamespace, input.fixtureNamespace),
        eq(relationships.id, input.request.relationshipId),
      ),
    )
    .limit(1);
  if (!relationship) throw new ApplicationError("not_found");
  if (
    relationship.status !== "linked" ||
    relationship.version !== input.request.expectedRelationshipVersion
  ) {
    throw new ApplicationError("stale_version");
  }

  const [room] = await database
    .select({ id: relationshipRooms.id, caseStatus: repairCases.status })
    .from(relationshipRooms)
    .innerJoin(
      repairCases,
      and(
        eq(repairCases.fixtureNamespace, relationshipRooms.fixtureNamespace),
        eq(repairCases.id, relationshipRooms.caseId),
        eq(repairCases.relationshipId, relationshipRooms.relationshipId),
      ),
    )
    .where(
      and(
        eq(relationshipRooms.fixtureNamespace, input.fixtureNamespace),
        eq(relationshipRooms.id, input.request.roomId),
        eq(relationshipRooms.caseId, input.request.caseId),
        eq(relationshipRooms.relationshipId, input.request.relationshipId),
      ),
    )
    .limit(1);
  if (!room || room.caseStatus !== "room_active") {
    throw new ApplicationError("invalid_transition");
  }

  const participants = await database
    .select({
      userId: relationshipParticipants.userId,
      participantVersion: relationshipParticipants.version,
      accessEndedAt: relationshipParticipants.accessEndedAt,
      displayName: users.displayName,
    })
    .from(relationshipParticipants)
    .innerJoin(users, eq(users.id, relationshipParticipants.userId))
    .where(
      and(
        eq(relationshipParticipants.fixtureNamespace, input.fixtureNamespace),
        eq(
          relationshipParticipants.relationshipId,
          input.request.relationshipId,
        ),
        eq(users.fixtureNamespace, input.fixtureNamespace),
        eq(users.status, "active"),
      ),
    )
    .orderBy(asc(relationshipParticipants.userId));
  if (
    participants.length !== 2 ||
    participants.some((participant) => participant.accessEndedAt !== null) ||
    (input.actorUserId !== null &&
      !participants.some(
        (participant) => participant.userId === input.actorUserId,
      ))
  ) {
    throw new ApplicationError("forbidden");
  }

  const authoritiesQuery = database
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
        inArray(
          memoryProcessingAuthorities.ownerUserId,
          participants.map(({ userId }) => userId),
        ),
      ),
    );
  const authorities = input.lock
    ? await authoritiesQuery.for("share")
    : await authoritiesQuery;
  const authorityByUser = new Map(
    authorities.map((authority) => [authority.ownerUserId, authority]),
  );
  if (
    participants.some(
      ({ userId }) => authorityByUser.get(userId)?.state !== "granted",
    )
  ) {
    throw new ApplicationError("consent_required");
  }

  const messagesQuery = database
    .select({
      id: roomMessages.id,
      version: roomMessages.version,
      sequence: roomMessages.messageSequence,
      authorType: roomMessages.authorType,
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
    })
    .from(roomMessages)
    .where(
      and(
        eq(roomMessages.fixtureNamespace, input.fixtureNamespace),
        eq(roomMessages.caseId, input.request.caseId),
        eq(roomMessages.roomId, input.request.roomId),
        inArray(roomMessages.id, input.request.sourceMessageIds),
        isNull(roomMessages.invalidatedAt),
      ),
    )
    .orderBy(asc(roomMessages.messageSequence));
  const messages = input.lock
    ? await messagesQuery.for("share")
    : await messagesQuery;
  if (messages.length !== input.request.sourceMessageIds.length) {
    throw new ApplicationError("consent_required");
  }
  const checkpoint = messages.find(
    (message) => message.id === input.request.checkpointMessageId,
  );
  const participantUserIds = participants.map(({ userId }) => userId);
  if (
    !checkpoint ||
    checkpoint.version !== input.request.expectedCheckpointMessageVersion ||
    checkpoint.sourceAuthorFutureUseVersion !==
      input.request.expectedCheckpointFutureUseVersion ||
    checkpoint.sequence !== messages.at(-1)?.sequence
  ) {
    throw new ApplicationError("stale_version");
  }

  const sources: SharedLivingMemoryCheckpointSource[] = [];
  for (const message of messages) {
    if (
      !message.sequence ||
      message.authorType !== "human" ||
      !message.authorUserId ||
      !participantUserIds.includes(message.authorUserId) ||
      message.creationSharedAiUseClass !== "ordinary_allowed" ||
      !message.sourceAuthorFutureUseVersion ||
      message.sourceAuthorFutureUseState !== "eligible" ||
      message.retrospectiveGrantId !== null ||
      message.retrospectiveGrantVersion !== null ||
      message.futureSharedAiUseStatus !== "eligible" ||
      message.sourceTimeCompatibilityRevision !==
        sharedAiSourceTimeCompatibilityRevision
    ) {
      throw new ApplicationError("consent_required");
    }
    const eligible = await readEligibleRoomMessageUsing(database, {
      fixtureNamespace: input.fixtureNamespace,
      caseId: input.request.caseId,
      roomId: input.request.roomId,
      messageId: message.id,
      purpose: "shared_conversation",
      participantUserIds,
      now: input.now,
    });
    if (!eligible || eligible.authorType !== "human") {
      throw new ApplicationError("consent_required");
    }
    sources.push({
      id: message.id,
      providerSourceId: providerSourceId(message.id, message.version),
      version: message.version,
      sequence: message.sequence,
      authorUserId: message.authorUserId,
      sourceAuthorFutureUseVersion: message.sourceAuthorFutureUseVersion,
      content: message.content,
      contentHash: sha256(message.content),
    });
  }
  if (
    new Set(sources.map(({ authorUserId }) => authorUserId)).size !== 2 ||
    sources.reduce((total, source) => total + source.content.length, 0) > 16_000
  ) {
    throw new ApplicationError("invalid_request");
  }

  const participantSet = participants.map((participant) => ({
    userId: participant.userId,
    version: participant.participantVersion,
  }));
  const memoryAuthoritySet = participants.map((participant) => ({
    userId: participant.userId,
    version: authorityByUser.get(participant.userId)!.version,
  }));
  const participantSetDigest = sha256(participantSet);
  const memoryAuthoritySetDigest = sha256(memoryAuthoritySet);
  const inputManifestHash = sha256({
    relationshipId: input.request.relationshipId,
    relationshipVersion: relationship.version,
    caseId: input.request.caseId,
    roomId: input.request.roomId,
    participantSet,
    memoryAuthoritySet,
    sources: sources.map((source) => ({
      id: source.id,
      version: source.version,
      sequence: source.sequence,
      authorUserId: source.authorUserId,
      sourceAuthorFutureUseVersion: source.sourceAuthorFutureUseVersion,
      contentHash: source.contentHash,
    })),
  });
  return {
    relationshipVersion: relationship.version,
    participantSetDigest,
    memoryAuthoritySetDigest,
    participantUserIds,
    participantDisplayNames: participants.map(({ displayName }) => displayName),
    sources,
    checkpoint: sources.find(
      (source) => source.id === input.request.checkpointMessageId,
    )!,
    inputManifestHash,
  } as const;
}

export async function loadEligibleSharedLivingMemoryCheckpointUsing(
  database: Database,
  input: Readonly<{
    fixtureNamespace: string;
    actorUserId: string;
    request: Request;
    now: Date;
    lock: boolean;
  }>,
) {
  return loadEligibleSharedLivingMemoryCheckpointForInitiatorUsing(database, {
    ...input,
    actorUserId: input.actorUserId,
  });
}

export async function loadEligibleSharedLivingMemorySystemCheckpointUsing(
  database: Database,
  input: Readonly<{
    fixtureNamespace: string;
    request: Request;
    now: Date;
    lock: boolean;
  }>,
) {
  return loadEligibleSharedLivingMemoryCheckpointForInitiatorUsing(database, {
    ...input,
    actorUserId: null,
  });
}
