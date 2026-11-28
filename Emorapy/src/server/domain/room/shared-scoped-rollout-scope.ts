import { and, eq } from "drizzle-orm";
import type { EmorapyDatabase } from "@/server/data/database";
import {
  caseParticipants,
  relationshipParticipants,
  relationshipRooms,
  relationships,
  repairCases,
} from "@/server/data/schema";
import type {
  SharedRolloutRoomReference,
  SharedRolloutScope,
} from "@/server/ai/provider-control/shared-scoped-rollout-contract";
import { sharedRolloutRoomReferenceSchema } from "@/server/ai/provider-control/shared-scoped-rollout-contract";
import type { ProviderOperationTransaction } from "@/server/runtime/provider-operation-service";

export async function readSharedScopedRolloutScopeUsing(
  database: EmorapyDatabase | ProviderOperationTransaction,
  namespace: string,
  reference: SharedRolloutRoomReference,
): Promise<SharedRolloutScope | null> {
  const parsed = sharedRolloutRoomReferenceSchema.safeParse(reference);
  if (!parsed.success) return null;
  const [room] = await database
    .select({
      roomId: relationshipRooms.id,
      caseId: repairCases.id,
      relationshipId: relationships.id,
      relationshipVersion: relationships.version,
      caseStatus: repairCases.status,
      relationshipStatus: relationships.status,
    })
    .from(relationshipRooms)
    .innerJoin(
      repairCases,
      and(
        eq(repairCases.id, relationshipRooms.caseId),
        eq(repairCases.relationshipId, relationshipRooms.relationshipId),
        eq(repairCases.fixtureNamespace, namespace),
      ),
    )
    .innerJoin(
      relationships,
      and(
        eq(relationships.id, relationshipRooms.relationshipId),
        eq(relationships.fixtureNamespace, namespace),
      ),
    )
    .where(
      and(
        eq(relationshipRooms.fixtureNamespace, namespace),
        eq(relationshipRooms.id, reference.roomId),
        eq(relationshipRooms.caseId, reference.caseId),
      ),
    )
    .limit(1);
  if (
    !room ||
    room.caseStatus !== "room_active" ||
    room.relationshipStatus !== "linked"
  )
    return null;
  const participants = await database
    .select({
      principalId: caseParticipants.userId,
      caseVersion: caseParticipants.version,
      relationshipVersion: relationshipParticipants.version,
      status: caseParticipants.status,
      accessEndedAt: relationshipParticipants.accessEndedAt,
    })
    .from(caseParticipants)
    .innerJoin(
      relationshipParticipants,
      and(
        eq(relationshipParticipants.relationshipId, room.relationshipId),
        eq(relationshipParticipants.userId, caseParticipants.userId),
        eq(relationshipParticipants.fixtureNamespace, namespace),
      ),
    )
    .where(
      and(
        eq(caseParticipants.fixtureNamespace, namespace),
        eq(caseParticipants.caseId, room.caseId),
      ),
    );
  if (
    participants.length < 2 ||
    participants.length > 32 ||
    participants.some(
      (p) =>
        p.accessEndedAt !== null ||
        !["joined", "preparing", "ready"].includes(p.status),
    )
  )
    return null;
  return {
    roomId: room.roomId,
    caseId: room.caseId,
    relationshipId: room.relationshipId,
    relationshipVersion: room.relationshipVersion,
    participants: participants.map(
      ({ principalId, caseVersion, relationshipVersion }) => ({
        principalId,
        caseVersion,
        relationshipVersion,
      }),
    ),
  };
}
