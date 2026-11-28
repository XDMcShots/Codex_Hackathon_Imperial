import { and, eq } from "drizzle-orm";

import type { EmorapyDatabase } from "@/server/data/database";
import {
  caseParticipants,
  relationshipParticipants,
  relationships,
  repairCases,
  safetyHolds,
} from "@/server/data/schema";
import { hasCompatibleRoomParticipation } from "@/server/domain/room/room-capability-resolver";
import { ApplicationError } from "@/shared/contracts/application-error";
import {
  safetyHoldCopy,
  safetyLimitations,
  safetyPrivateBoundary,
  type SafetyReadModel,
} from "@/shared/contracts/safety";

export type SafetyDatabase =
  | EmorapyDatabase
  | Parameters<Parameters<EmorapyDatabase["transaction"]>[0]>[0];

function isPrivateContinuityError(error: unknown): error is ApplicationError {
  return (
    error instanceof ApplicationError &&
    [
      "case_closed",
      "not_found",
      "relationship_paused",
      "relationship_unlinked",
    ].includes(error.code)
  );
}

export async function readSafetyPrincipalUsing(
  database: SafetyDatabase,
  fixtureNamespace: string,
  actorUserId: string,
  caseId: string,
) {
  const [principal] = await database
    .select({
      caseId: repairCases.id,
      caseVersion: repairCases.version,
      caseStatus: repairCases.status,
      neutralTopic: repairCases.neutralTopic,
      participantStatus: caseParticipants.status,
    })
    .from(repairCases)
    .innerJoin(
      caseParticipants,
      and(
        eq(caseParticipants.caseId, repairCases.id),
        eq(caseParticipants.userId, actorUserId),
        eq(caseParticipants.fixtureNamespace, fixtureNamespace),
      ),
    )
    .where(
      and(
        eq(repairCases.id, caseId),
        eq(repairCases.fixtureNamespace, fixtureNamespace),
      ),
    )
    .limit(1);
  if (!principal) throw new ApplicationError("not_found");
  return principal;
}

export async function authorizeSafetyParticipantUsing(
  database: SafetyDatabase,
  fixtureNamespace: string,
  actorUserId: string,
  caseId: string,
) {
  const [authorized] = await database
    .select({
      caseId: repairCases.id,
      caseVersion: repairCases.version,
      caseStatus: repairCases.status,
      neutralTopic: repairCases.neutralTopic,
      privateTitle: repairCases.privateTitle,
      incidentPromptPrivate: repairCases.incidentPromptPrivate,
      desiredOutcomePrivate: repairCases.desiredOutcomePrivate,
      participantStatus: caseParticipants.status,
      relationshipStatus: relationships.status,
      relationshipAccessEndedAt: relationshipParticipants.accessEndedAt,
    })
    .from(repairCases)
    .innerJoin(
      caseParticipants,
      and(
        eq(caseParticipants.caseId, repairCases.id),
        eq(caseParticipants.userId, actorUserId),
        eq(caseParticipants.fixtureNamespace, fixtureNamespace),
      ),
    )
    .innerJoin(
      relationships,
      and(
        eq(relationships.id, repairCases.relationshipId),
        eq(relationships.fixtureNamespace, fixtureNamespace),
      ),
    )
    .innerJoin(
      relationshipParticipants,
      and(
        eq(relationshipParticipants.relationshipId, repairCases.relationshipId),
        eq(relationshipParticipants.userId, actorUserId),
        eq(relationshipParticipants.fixtureNamespace, fixtureNamespace),
      ),
    )
    .where(
      and(
        eq(repairCases.id, caseId),
        eq(repairCases.fixtureNamespace, fixtureNamespace),
      ),
    )
    .limit(1);
  if (!authorized) throw new ApplicationError("not_found");
  if (authorized.caseStatus === "closed") {
    throw new ApplicationError("case_closed");
  }
  if (
    authorized.relationshipStatus === "unlinked" ||
    authorized.relationshipAccessEndedAt !== null
  ) {
    throw new ApplicationError("relationship_unlinked");
  }
  if (authorized.relationshipStatus === "paused") {
    throw new ApplicationError("relationship_paused");
  }
  const progressiveRoom =
    authorized.privateTitle === null &&
    authorized.incidentPromptPrivate === null &&
    authorized.desiredOutcomePrivate === null;
  if (
    authorized.relationshipStatus !== "linked" ||
    !hasCompatibleRoomParticipation(
      progressiveRoom,
      authorized.participantStatus,
    ) ||
    !["room_active", "safety_hold"].includes(authorized.caseStatus)
  ) {
    throw new ApplicationError("not_found");
  }
  return authorized;
}

export async function readSafetyUsing(
  database: SafetyDatabase,
  fixtureNamespace: string,
  actorUserId: string,
  caseId: string,
): Promise<SafetyReadModel> {
  const principal = await readSafetyPrincipalUsing(
    database,
    fixtureNamespace,
    actorUserId,
    caseId,
  );
  const [privateCheck] = await database
    .select({ id: safetyHolds.id, version: safetyHolds.currentVersion })
    .from(safetyHolds)
    .where(
      and(
        eq(safetyHolds.fixtureNamespace, fixtureNamespace),
        eq(safetyHolds.caseId, caseId),
        eq(safetyHolds.ownerUserId, actorUserId),
        eq(safetyHolds.currentStatus, "private_check"),
      ),
    )
    .limit(1);
  if (privateCheck) {
    let canActivate = false;
    try {
      const authorized = await authorizeSafetyParticipantUsing(
        database,
        fixtureNamespace,
        actorUserId,
        caseId,
      );
      canActivate = authorized.caseStatus === "room_active";
    } catch (error) {
      if (!isPrivateContinuityError(error)) throw error;
    }
    return {
      caseId,
      caseVersion: principal.caseVersion,
      neutralTopic: principal.neutralTopic,
      state: "private_check",
      check: privateCheck,
      sharedCopy: null,
      privacyBoundary: safetyPrivateBoundary,
      limitations: safetyLimitations,
      availableActions: canActivate
        ? ["activate_hold", "dismiss"]
        : ["dismiss"],
    };
  }

  let authorized;
  try {
    authorized = await authorizeSafetyParticipantUsing(
      database,
      fixtureNamespace,
      actorUserId,
      caseId,
    );
  } catch (error) {
    if (!isPrivateContinuityError(error)) throw error;
    const [dismissedCheck] = await database
      .select({ id: safetyHolds.id })
      .from(safetyHolds)
      .where(
        and(
          eq(safetyHolds.fixtureNamespace, fixtureNamespace),
          eq(safetyHolds.caseId, caseId),
          eq(safetyHolds.ownerUserId, actorUserId),
          eq(safetyHolds.currentStatus, "dismissed"),
        ),
      )
      .limit(1);
    if (!dismissedCheck) throw error;
    return {
      caseId,
      caseVersion: principal.caseVersion,
      neutralTopic: principal.neutralTopic,
      state: "ordinary_flow",
      check: null,
      sharedCopy: null,
      privacyBoundary: safetyPrivateBoundary,
      limitations: safetyLimitations,
      availableActions: [],
    };
  }
  if (authorized.caseStatus === "safety_hold") {
    return {
      caseId,
      caseVersion: authorized.caseVersion,
      neutralTopic: authorized.neutralTopic,
      state: "safety_hold",
      check: null,
      sharedCopy: safetyHoldCopy,
      privacyBoundary: safetyPrivateBoundary,
      limitations: safetyLimitations,
      availableActions: ["open_private_continuation"],
    };
  }
  return {
    caseId,
    caseVersion: authorized.caseVersion,
    neutralTopic: authorized.neutralTopic,
    state: "ordinary_flow",
    check: null,
    sharedCopy: null,
    privacyBoundary: safetyPrivateBoundary,
    limitations: safetyLimitations,
    availableActions: ["open_private_check"],
  };
}
