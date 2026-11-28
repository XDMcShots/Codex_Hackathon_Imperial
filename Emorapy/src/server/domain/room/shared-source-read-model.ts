import { and, desc, eq, inArray } from "drizzle-orm";

import type { EmorapyDatabase } from "@/server/data/database";
import {
  sharedClaims,
  sharedClaimTransitions,
  sharedClaimVersions,
  users,
} from "@/server/data/schema";
import type { SharedSourceChangeReadModel } from "@/shared/contracts/room";

type SharedSourceReadDatabase =
  | EmorapyDatabase
  | Parameters<Parameters<EmorapyDatabase["transaction"]>[0]>[0];

export async function readLatestSharedSourceChangeUsing(
  database: SharedSourceReadDatabase,
  fixtureNamespace: string,
  caseId: string,
): Promise<SharedSourceChangeReadModel | null> {
  const [transition] = await database
    .select({
      operationId: sharedClaimTransitions.operationId,
      claimId: sharedClaimTransitions.claimId,
      claimVersion: sharedClaimTransitions.toClaimVersion,
      sourceCapsuleVersion: sharedClaimTransitions.toSourceCapsuleVersion,
      sourceUserId: sharedClaimTransitions.sourceUserId,
      sourceDisplayName: users.displayName,
      action: sharedClaimTransitions.action,
      invalidatedFrameCount: sharedClaimTransitions.invalidatedFrameCount,
      invalidatedInterventionCount:
        sharedClaimTransitions.invalidatedInterventionCount,
      createdAt: sharedClaimTransitions.createdAt,
    })
    .from(sharedClaimTransitions)
    .innerJoin(
      users,
      and(
        eq(users.id, sharedClaimTransitions.sourceUserId),
        eq(users.fixtureNamespace, fixtureNamespace),
      ),
    )
    .where(
      and(
        eq(sharedClaimTransitions.caseId, caseId),
        eq(sharedClaimTransitions.fixtureNamespace, fixtureNamespace),
      ),
    )
    .orderBy(
      desc(sharedClaimTransitions.roomVersion),
      desc(sharedClaimTransitions.operationId),
    )
    .limit(1);
  if (!transition) return null;
  return {
    operationId: transition.operationId,
    claimId: transition.claimId,
    claimVersion: transition.claimVersion,
    sourceCapsuleVersion: transition.sourceCapsuleVersion,
    sourceUserId: transition.sourceUserId,
    sourceDisplayName: transition.sourceDisplayName,
    action: transition.action === "correct" ? "corrected" : "withdrawn",
    invalidatedFrame: transition.invalidatedFrameCount > 0,
    invalidatedInterventionCount: transition.invalidatedInterventionCount,
    changedAt: transition.createdAt.toISOString(),
  };
}

export async function hasBilateralCurrentSharedClaimsUsing(
  database: SharedSourceReadDatabase,
  fixtureNamespace: string,
  caseId: string,
  participantUserIds: readonly string[],
) {
  if (
    participantUserIds.length !== 2 ||
    new Set(participantUserIds).size !== 2
  ) {
    return false;
  }
  const rows = await database
    .select({ sourceUserId: sharedClaimVersions.sourceUserId })
    .from(sharedClaims)
    .innerJoin(
      sharedClaimVersions,
      and(
        eq(sharedClaimVersions.claimId, sharedClaims.id),
        eq(sharedClaimVersions.version, sharedClaims.currentVersion),
        eq(sharedClaimVersions.fixtureNamespace, fixtureNamespace),
      ),
    )
    .where(
      and(
        eq(sharedClaims.caseId, caseId),
        eq(sharedClaims.fixtureNamespace, fixtureNamespace),
        eq(sharedClaimVersions.status, "current"),
        inArray(sharedClaimVersions.sourceUserId, [...participantUserIds]),
      ),
    );
  return (
    new Set(rows.map((row) => row.sourceUserId)).size ===
    participantUserIds.length
  );
}
