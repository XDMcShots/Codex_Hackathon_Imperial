import { createHash, randomUUID } from "node:crypto";

import { and, eq, inArray, sql } from "drizzle-orm";

import type { RepairPlanCoDesignEnvironment } from "@/server/config/repair-plan-co-design-environment";
import type { EmorapyDatabase } from "@/server/data/database";
import { repairCases } from "@/server/data/schema/case";
import { repairPlanDesignSessions } from "@/server/data/schema/repair-plan-design";
import { operationReceipts } from "@/server/data/schema/relationship";
import { roomDomainEvents } from "@/server/data/schema/room-event";
import { lockRelationshipAuthorityForCaseUsing } from "@/server/domain/relationship/relationship-authority-lock";
import { readCurrentActivityAgreementSourceUsing } from "@/server/domain/room/activity-source-policy";
import { readRepairPlanDesignUsing } from "@/server/domain/room/repair-plan-design-read-model";
import {
  authorizeRoomHistoryForCaseUsing,
  authorizeRoomUsing,
} from "@/server/domain/room/room-service";
import { ApplicationError } from "@/shared/contracts/application-error";

export type RepairPlanDesignServiceOptions = Readonly<{
  database: EmorapyDatabase;
  fixtureNamespace: string;
  environment?: RepairPlanCoDesignEnvironment;
  now?: () => Date;
  createId?: () => string;
}>;

export type RepairPlanDesignTransaction = Parameters<
  Parameters<EmorapyDatabase["transaction"]>[0]
>[0];

export const repairPlanDesignCurrentSessionStates = [
  "repair_fit_open",
  "ballot_open",
  "overlap_resolved",
  "refinement_requested",
  "draft_open",
  "awaiting_bilateral_confirmation",
] as const;
export const repairPlanDesignPreActivationStates = [
  "repair_fit_open",
  "ballot_open",
  "overlap_resolved",
  "refinement_requested",
  "draft_open",
  "awaiting_bilateral_confirmation",
] as const;
export const repairPlanDesignSessionLifetimeMs = 7 * 24 * 60 * 60 * 1_000;
export const repairPlanDesignReadinessPolicyVersion =
  "repair_plan_design_readiness_v1";
export const repairPlanDesignSelectionPolicyVersion =
  "repair_plan_fixed_catalog_selection_v1";

export function repairPlanDesignDigest(value: unknown) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

export async function lockRepairPlanDesignCase(
  transaction: RepairPlanDesignTransaction,
  fixtureNamespace: string,
  caseId: string,
) {
  await lockRelationshipAuthorityForCaseUsing(
    transaction,
    fixtureNamespace,
    caseId,
  );
  await transaction.execute(sql`
    select id from repair_cases
    where id = ${caseId} and fixture_namespace = ${fixtureNamespace}
    for update
  `);
}

export async function publishRepairPlanDesignChange(
  transaction: RepairPlanDesignTransaction,
  input: Readonly<{
    fixtureNamespace: string;
    caseId: string;
    expectedRoomVersion: number;
    sessionId: string;
    eventId: string;
    changedAt: Date;
  }>,
) {
  const nextRoomVersion = input.expectedRoomVersion + 1;
  const changed = await transaction
    .update(repairCases)
    .set({ version: nextRoomVersion, updatedAt: input.changedAt })
    .where(
      and(
        eq(repairCases.id, input.caseId),
        eq(repairCases.version, input.expectedRoomVersion),
        inArray(repairCases.status, ["room_active", "paused", "safety_hold"]),
        eq(repairCases.fixtureNamespace, input.fixtureNamespace),
      ),
    )
    .returning({ id: repairCases.id });
  if (changed.length !== 1) throw new ApplicationError("stale_version");
  await transaction.insert(roomDomainEvents).values({
    id: input.eventId,
    caseId: input.caseId,
    repairPlanDesignSessionId: input.sessionId,
    eventType: "room_repair_plan.changed",
    roomVersion: nextRoomVersion,
    createdAt: input.changedAt,
    fixtureNamespace: input.fixtureNamespace,
  });
  return nextRoomVersion;
}

export function repairPlanDesignSourceMatches(
  source: Awaited<ReturnType<typeof readCurrentActivityAgreementSourceUsing>>,
  session: typeof repairPlanDesignSessions.$inferSelect,
) {
  return (
    source !== null &&
    source.latestAgreementVersion === session.sourceAgreementLatestVersion &&
    source.activeAgreementVersion === session.sourceAgreementActiveVersion &&
    source.unresolvedId === session.sourceAgreementUnresolvedId
  );
}

export function repairPlanDesignAuthorityMatches(
  room: Awaited<ReturnType<typeof authorizeRoomUsing>>,
  session: typeof repairPlanDesignSessions.$inferSelect,
) {
  if (!Array.isArray(session.participantUserIds)) return false;
  const participantUserIds = room.participants
    .map((participant) => participant.id)
    .sort();
  return (
    room.roomId === session.roomId &&
    room.relationshipId === session.relationshipId &&
    participantUserIds.length === session.participantUserIds.length &&
    participantUserIds.every(
      (participantUserId, index) =>
        participantUserId === session.participantUserIds[index],
    )
  );
}

export async function replayRepairPlanDesignCommandUsing(
  database: EmorapyDatabase | RepairPlanDesignTransaction,
  options: RepairPlanDesignServiceOptions,
  environmentEnabled: boolean,
  actorUserId: string,
  caseId: string,
  commandType: string,
  key: string,
  requestFingerprint: string,
) {
  const [receipt] = await database
    .select()
    .from(operationReceipts)
    .where(
      and(
        eq(operationReceipts.fixtureNamespace, options.fixtureNamespace),
        eq(operationReceipts.actorUserId, actorUserId),
        eq(operationReceipts.commandType, commandType),
        eq(operationReceipts.idempotencyKey, key),
      ),
    )
    .limit(1);
  if (!receipt) return null;
  const design = await readRepairPlanDesignReplayUsing(
    database,
    options,
    actorUserId,
    caseId,
    environmentEnabled,
  );
  if (receipt.requestFingerprint !== requestFingerprint) {
    throw new ApplicationError("duplicate_mismatch");
  }
  return {
    design,
    receipt: {
      operationId: receipt.id,
      commandType: receipt.commandType,
      targetId: receipt.targetId,
      resultingVersion: receipt.resultingVersion,
      idempotencyStatus: "replayed" as const,
      committedAt: receipt.committedAt.toISOString(),
    },
  };
}

export async function terminateRepairPlanDesignSession(
  transaction: RepairPlanDesignTransaction,
  options: RepairPlanDesignServiceOptions,
  session: typeof repairPlanDesignSessions.$inferSelect,
  roomVersion: number,
  state: "expired" | "invalidated",
  currentTime: Date,
  createId: () => string,
) {
  const changed = await transaction
    .update(repairPlanDesignSessions)
    .set({
      version: session.version + 1,
      state,
      updatedAt: currentTime,
      resolvedAt: currentTime,
    })
    .where(
      and(
        eq(repairPlanDesignSessions.id, session.id),
        eq(repairPlanDesignSessions.version, session.version),
        inArray(
          repairPlanDesignSessions.state,
          repairPlanDesignPreActivationStates,
        ),
        eq(repairPlanDesignSessions.fixtureNamespace, options.fixtureNamespace),
      ),
    )
    .returning({ id: repairPlanDesignSessions.id });
  if (changed.length !== 1) throw new ApplicationError("stale_version");
  await publishRepairPlanDesignChange(transaction, {
    fixtureNamespace: options.fixtureNamespace,
    caseId: session.caseId,
    expectedRoomVersion: roomVersion,
    sessionId: session.id,
    eventId: createId(),
    changedAt: currentTime,
  });
}

export async function materializeExpiredRepairPlanDesignSessionUsing(
  transaction: RepairPlanDesignTransaction,
  options: RepairPlanDesignServiceOptions,
  actorUserId: string,
  caseId: string,
  currentTime: Date,
  createId: () => string,
) {
  const room = await authorizeRoomHistoryForCaseUsing(
    transaction,
    options.fixtureNamespace,
    actorUserId,
    caseId,
  );
  const [session] = await transaction
    .select()
    .from(repairPlanDesignSessions)
    .where(
      and(
        eq(repairPlanDesignSessions.caseId, caseId),
        inArray(
          repairPlanDesignSessions.state,
          repairPlanDesignCurrentSessionStates,
        ),
        eq(repairPlanDesignSessions.fixtureNamespace, options.fixtureNamespace),
      ),
    )
    .limit(1);
  if (!session || session.expiresAt.getTime() > currentTime.getTime()) {
    return false;
  }
  await terminateRepairPlanDesignSession(
    transaction,
    options,
    session,
    room.roomVersion,
    "expired",
    currentTime,
    createId,
  );
  return true;
}

async function readRepairPlanDesignReplayUsing(
  database: EmorapyDatabase | RepairPlanDesignTransaction,
  options: RepairPlanDesignServiceOptions,
  actorUserId: string,
  caseId: string,
  environmentEnabled: boolean,
) {
  const design = await readRepairPlanDesignUsing(
    database,
    options.fixtureNamespace,
    actorUserId,
    caseId,
    environmentEnabled,
  );
  if (
    !design.currentSession ||
    new Date(design.currentSession.expiresAt).getTime() >
      (options.now?.() ?? new Date()).getTime()
  ) {
    return design;
  }
  const createId = options.createId ?? randomUUID;
  if ("transaction" in database) {
    await database.transaction(async (transaction) => {
      await lockRepairPlanDesignCase(
        transaction,
        options.fixtureNamespace,
        caseId,
      );
      await materializeExpiredRepairPlanDesignSessionUsing(
        transaction,
        options,
        actorUserId,
        caseId,
        options.now?.() ?? new Date(),
        createId,
      );
    });
  } else {
    await materializeExpiredRepairPlanDesignSessionUsing(
      database,
      options,
      actorUserId,
      caseId,
      options.now?.() ?? new Date(),
      createId,
    );
  }
  return readRepairPlanDesignUsing(
    database,
    options.fixtureNamespace,
    actorUserId,
    caseId,
    environmentEnabled,
  );
}
