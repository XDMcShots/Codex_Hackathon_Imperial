import { and, eq, or } from "drizzle-orm";

import type { EmorapyDatabase } from "@/server/data/database";
import {
  caseParticipants,
  relationshipParticipants,
  relationshipRooms,
  relationships,
  repairCases,
  roomCharterVersions,
} from "@/server/data/schema";
import type { RoomAuthoritySnapshot } from "@/server/domain/room/room-capability-resolver";

type RoomTransaction = Parameters<
  Parameters<EmorapyDatabase["transaction"]>[0]
>[0];

export type RoomAuthorityDatabase = EmorapyDatabase | RoomTransaction;

export async function loadRoomAuthoritySnapshotUsing(
  database: RoomAuthorityDatabase,
  fixtureNamespace: string,
  actorUserId: string,
  roomId: string,
): Promise<RoomAuthoritySnapshot | null> {
  const [authority] = await database
    .select({
      roomId: relationshipRooms.id,
      caseId: relationshipRooms.caseId,
      relationshipId: relationshipRooms.relationshipId,
      messageSequence: relationshipRooms.messageSequence,
      eventSequence: relationshipRooms.eventSequence,
      relationshipStatus: relationships.status,
      actorAccessEndedAt: relationshipParticipants.accessEndedAt,
      caseStatus: repairCases.status,
      actorParticipantStatus: caseParticipants.status,
    })
    .from(relationshipRooms)
    .innerJoin(
      repairCases,
      and(
        eq(repairCases.id, relationshipRooms.caseId),
        eq(repairCases.relationshipId, relationshipRooms.relationshipId),
        eq(repairCases.fixtureNamespace, fixtureNamespace),
      ),
    )
    .innerJoin(
      relationships,
      and(
        eq(relationships.id, relationshipRooms.relationshipId),
        eq(relationships.fixtureNamespace, fixtureNamespace),
      ),
    )
    .innerJoin(
      caseParticipants,
      and(
        eq(caseParticipants.caseId, relationshipRooms.caseId),
        eq(caseParticipants.userId, actorUserId),
        eq(caseParticipants.fixtureNamespace, fixtureNamespace),
      ),
    )
    .innerJoin(
      relationshipParticipants,
      and(
        eq(
          relationshipParticipants.relationshipId,
          relationshipRooms.relationshipId,
        ),
        eq(relationshipParticipants.userId, actorUserId),
        eq(relationshipParticipants.fixtureNamespace, fixtureNamespace),
      ),
    )
    .where(
      and(
        eq(relationshipRooms.id, roomId),
        eq(relationshipRooms.fixtureNamespace, fixtureNamespace),
      ),
    )
    .limit(1);

  if (!authority) return null;

  const charters = await database
    .select({
      mode: roomCharterVersions.mode,
      status: roomCharterVersions.status,
    })
    .from(roomCharterVersions)
    .where(
      and(
        eq(roomCharterVersions.roomId, roomId),
        eq(roomCharterVersions.caseId, authority.caseId),
        eq(roomCharterVersions.fixtureNamespace, fixtureNamespace),
        or(
          eq(roomCharterVersions.status, "effective"),
          eq(roomCharterVersions.status, "pending"),
        ),
      ),
    );
  const effective = charters.find((charter) => charter.status === "effective");

  return {
    roomId: authority.roomId,
    caseId: authority.caseId,
    relationshipId: authority.relationshipId,
    relationshipStatus: authority.relationshipStatus,
    actorAccessEnded: authority.actorAccessEndedAt !== null,
    caseStatus: authority.caseStatus,
    actorParticipantStatus: authority.actorParticipantStatus,
    effectiveCharterMode: effective?.mode ?? null,
    pendingCharter: charters.some((charter) => charter.status === "pending"),
    sharedActivityOccurred:
      authority.messageSequence > 0 || authority.eventSequence > 0,
  };
}
