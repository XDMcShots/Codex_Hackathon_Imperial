import { createHash, randomUUID } from "node:crypto";

import { and, asc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { z } from "zod";

import type { EmorapyDatabase } from "@/server/data/database";
import {
  agreementDraftRuns,
  agreements,
  agreementUnresolvedRecords,
  agreementVersions,
  aiInterventionDependencies,
  aiInterventions,
  capsuleConsentRecords,
  caseClosureVersions,
  caseClosures,
  caseInvitations,
  caseParticipants,
  contextCapsules,
  inProductNotifications,
  operationReceipts,
  privateOutcomes,
  protocolModules,
  protocolModuleVersions,
  relationships,
  relationshipParticipants,
  repairCases,
  repairPlans,
  roomCharterVersions,
  roomMessages,
  sharedFrameDependencies,
  sharedFrameMemoryDependencies,
  sharedFrameRuns,
  sharedFrames,
  sharedMemoryItems,
  sharedMemoryItemVersions,
} from "@/server/data/schema";
import type {
  ClosureReference,
  ClosureStageManifest,
} from "@/server/data/schema/closure";
import { closeCaseRequestSchema } from "@/server/domain/closure/closure-request-schemas";
import { isPostgresUniqueViolation } from "@/server/domain/relationship/relationship-contracts";
import { lockRelationshipAuthorityForCaseUsing } from "@/server/domain/relationship/relationship-authority-lock";
import { invalidatePendingAgreementsForFramesUsing } from "@/server/domain/room/agreement-invalidation";
import { ApplicationError } from "@/shared/contracts/application-error";
import type {
  ClosureCommandReceipt,
  ClosureCommandResult,
  ClosureReadModel,
  ClosureReason,
} from "@/shared/contracts/closure";

type Transaction = Parameters<Parameters<EmorapyDatabase["transaction"]>[0]>[0];
type ClosureDatabase = EmorapyDatabase | Transaction;
type Options = Readonly<{
  database: EmorapyDatabase;
  fixtureNamespace: string;
  now?: () => Date;
  createId?: () => string;
}>;
type CloseInput = z.input<typeof closeCaseRequestSchema> &
  Readonly<{ idempotencyKey: string }>;

const idempotencyKeySchema = z.string().regex(/^[A-Za-z0-9_-]{8,128}$/);
const closeCommandSchema = closeCaseRequestSchema.extend({
  idempotencyKey: idempotencyKeySchema,
});
const closeCommand = "case.close" as const;
const terminalStatuses = ["declined", "expired", "withdrawn"] as const;
const closureViewBasisVersion = 2;
const durableSharedMemoryTargets = [
  "durable_shared_perspective",
  "durable_shared_fact",
  "durable_shared_agreement",
] as const;
const closableStatuses = [
  "room_active",
  "paused",
  "safety_hold",
  ...terminalStatuses,
] as const;

function fingerprint(value: unknown) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function receiptModel(
  receipt: typeof operationReceipts.$inferSelect,
  idempotencyStatus: ClosureCommandReceipt["idempotencyStatus"],
): ClosureCommandReceipt {
  return {
    operationId: receipt.id,
    commandType: closeCommand,
    targetId: receipt.targetId,
    resultingVersion: receipt.resultingVersion,
    idempotencyStatus,
    committedAt: receipt.committedAt.toISOString(),
  };
}

async function lockCase(
  transaction: Transaction,
  fixtureNamespace: string,
  caseId: string,
) {
  await transaction.execute(sql`
    select id from repair_cases
    where id = ${caseId} and fixture_namespace = ${fixtureNamespace}
    for update
  `);
}

async function authorizeClosureUsing(
  database: ClosureDatabase,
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
      relationshipId: repairCases.relationshipId,
      relationshipStatus: relationships.status,
      relationshipVersion: relationships.version,
      actorAccessEndedAt: relationshipParticipants.accessEndedAt,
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
  return authorized;
}

function deriveReason(
  authorized: Awaited<ReturnType<typeof authorizeClosureUsing>>,
): ClosureReason {
  if (
    authorized.relationshipStatus === "unlinked" ||
    authorized.actorAccessEndedAt !== null
  ) {
    return "relationship_unlinked";
  }
  if (authorized.caseStatus === "safety_hold") return "closed_for_safety";
  if (authorized.relationshipStatus === "paused") return "paused_then_closed";
  if (authorized.caseStatus === "declined") return "declined";
  if (authorized.caseStatus === "expired") return "invitation_expired";
  if (authorized.caseStatus === "withdrawn") return "withdrawn";
  return "administrative_close";
}

async function currentConsentReferences(
  database: ClosureDatabase,
  fixtureNamespace: string,
  caseId: string,
) {
  const rows = await database
    .select({
      id: capsuleConsentRecords.id,
      capsuleId: capsuleConsentRecords.capsuleId,
      capsuleVersion: capsuleConsentRecords.capsuleVersion,
      decision: capsuleConsentRecords.decision,
      createdAt: capsuleConsentRecords.createdAt,
    })
    .from(capsuleConsentRecords)
    .innerJoin(
      contextCapsules,
      and(
        eq(contextCapsules.id, capsuleConsentRecords.capsuleId),
        eq(contextCapsules.caseId, caseId),
        eq(contextCapsules.fixtureNamespace, fixtureNamespace),
      ),
    )
    .where(eq(capsuleConsentRecords.fixtureNamespace, fixtureNamespace))
    .orderBy(
      asc(capsuleConsentRecords.createdAt),
      asc(capsuleConsentRecords.id),
    );
  const latest = new Map<string, (typeof rows)[number]>();
  for (const row of rows) latest.set(row.capsuleId, row);
  return [...latest.values()]
    .filter((row) => row.decision === "source_approve")
    .map((row): ClosureReference => ({
      id: row.id,
      version: row.capsuleVersion,
      status: row.decision,
    }));
}

async function captureSharedReferences(
  database: ClosureDatabase,
  fixtureNamespace: string,
  caseId: string,
) {
  const frames = await database
    .select({
      id: sharedFrames.id,
      version: sharedFrames.version,
      status: sharedFrames.status,
    })
    .from(sharedFrames)
    .where(
      and(
        eq(sharedFrames.fixtureNamespace, fixtureNamespace),
        eq(sharedFrames.caseId, caseId),
      ),
    )
    .orderBy(asc(sharedFrames.version));
  const agreementRows = await database
    .select({
      id: agreementVersions.agreementId,
      version: agreementVersions.version,
      status: agreementVersions.status,
    })
    .from(agreementVersions)
    .where(
      and(
        eq(agreementVersions.fixtureNamespace, fixtureNamespace),
        eq(agreementVersions.caseId, caseId),
      ),
    )
    .orderBy(asc(agreementVersions.version));
  const unresolvedRows = await database
    .select({
      id: agreementUnresolvedRecords.id,
      version: agreementUnresolvedRecords.sourceAgreementLatestVersion,
      status: agreementUnresolvedRecords.resolutionKind,
    })
    .from(agreementUnresolvedRecords)
    .where(
      and(
        eq(agreementUnresolvedRecords.fixtureNamespace, fixtureNamespace),
        eq(agreementUnresolvedRecords.caseId, caseId),
      ),
    );
  const [plan] = await database
    .select({
      id: repairPlans.id,
      version: repairPlans.currentVersion,
      status: repairPlans.currentStatus,
    })
    .from(repairPlans)
    .where(
      and(
        eq(repairPlans.fixtureNamespace, fixtureNamespace),
        eq(repairPlans.caseId, caseId),
      ),
    )
    .limit(1);
  const dependencyMemory = await database
    .select({
      id: sharedFrameMemoryDependencies.itemId,
      version: sharedFrameMemoryDependencies.itemVersion,
      status: sharedMemoryItemVersions.status,
    })
    .from(sharedFrameMemoryDependencies)
    .innerJoin(
      sharedFrames,
      and(
        eq(sharedFrames.id, sharedFrameMemoryDependencies.frameId),
        eq(sharedFrames.fixtureNamespace, fixtureNamespace),
      ),
    )
    .innerJoin(
      sharedMemoryItemVersions,
      and(
        eq(
          sharedMemoryItemVersions.itemId,
          sharedFrameMemoryDependencies.itemId,
        ),
        eq(
          sharedMemoryItemVersions.version,
          sharedFrameMemoryDependencies.itemVersion,
        ),
        eq(sharedMemoryItemVersions.fixtureNamespace, fixtureNamespace),
      ),
    )
    .where(eq(sharedFrames.caseId, caseId))
    .orderBy(
      asc(sharedFrames.version),
      asc(sharedFrameMemoryDependencies.ordinal),
    );
  const currentCaseMemory = await database
    .select({
      id: sharedMemoryItems.id,
      version: sharedMemoryItems.currentVersion,
      status: sharedMemoryItems.currentStatus,
    })
    .from(sharedMemoryItems)
    .where(
      and(
        eq(sharedMemoryItems.fixtureNamespace, fixtureNamespace),
        eq(sharedMemoryItems.caseId, caseId),
        inArray(sharedMemoryItems.currentStatus, [
          "active",
          "correction_pending",
        ]),
      ),
    )
    .orderBy(asc(sharedMemoryItems.createdAt), asc(sharedMemoryItems.id));
  const memoryByVersion = new Map<string, ClosureReference>();
  for (const item of [...dependencyMemory, ...currentCaseMemory]) {
    memoryByVersion.set(`${item.id}:${item.version}`, item);
  }
  const memory = [...memoryByVersion.values()];
  const [room] = await database
    .select({ id: roomCharterVersions.id })
    .from(roomCharterVersions)
    .where(
      and(
        eq(roomCharterVersions.fixtureNamespace, fixtureNamespace),
        eq(roomCharterVersions.caseId, caseId),
      ),
    )
    .limit(1);
  const [agreementAggregate] = await database
    .select({ id: agreements.id, activeVersion: agreements.activeVersion })
    .from(agreements)
    .where(
      and(
        eq(agreements.fixtureNamespace, fixtureNamespace),
        eq(agreements.caseId, caseId),
      ),
    )
    .limit(1);
  const consent = await currentConsentReferences(
    database,
    fixtureNamespace,
    caseId,
  );
  const stageManifest: ClosureStageManifest = {
    room: room ? "present" : "absent",
    sharedFrame: frames.length > 0 ? "present" : "absent",
    agreement: agreementAggregate?.activeVersion
      ? "active"
      : agreementRows.length > 0 || unresolvedRows.length > 0
        ? "unresolved"
        : "absent",
    repairPlan: plan
      ? plan.status === "active"
        ? "active"
        : "cancelled"
      : "absent",
    sharedMemory: memory.length > 0 ? "present" : "absent",
  };
  return {
    stageManifest,
    sharedFrameReferences: frames,
    agreementReferences: agreementRows,
    repairPlanReference: plan ?? null,
    sharedMemoryReferences: memory,
    consentReferences: consent,
    unresolvedReferences: unresolvedRows.map((row) => ({
      id: row.id,
      version: row.version ?? 0,
      status: row.status,
    })),
  };
}

async function invalidateSharedAuthority(
  transaction: Transaction,
  fixtureNamespace: string,
  caseId: string,
  operationId: string,
  changedAt: Date,
) {
  const frameRows = await transaction
    .select({ id: sharedFrames.id })
    .from(sharedFrames)
    .where(
      and(
        eq(sharedFrames.fixtureNamespace, fixtureNamespace),
        eq(sharedFrames.caseId, caseId),
        eq(sharedFrames.status, "current"),
      ),
    );
  const frameIds = frameRows.map((row) => row.id);
  if (frameIds.length > 0) {
    await invalidatePendingAgreementsForFramesUsing(transaction, {
      fixtureNamespace,
      frameIds,
      operationId,
      changedAt,
    });
    await transaction
      .update(sharedFrameDependencies)
      .set({ invalidatedAt: changedAt, invalidatedByOperationId: operationId })
      .where(
        and(
          inArray(sharedFrameDependencies.frameId, frameIds),
          isNull(sharedFrameDependencies.invalidatedAt),
        ),
      );
    await transaction
      .update(sharedFrameMemoryDependencies)
      .set({ invalidatedAt: changedAt, invalidatedByOperationId: operationId })
      .where(
        and(
          inArray(sharedFrameMemoryDependencies.frameId, frameIds),
          isNull(sharedFrameMemoryDependencies.invalidatedAt),
        ),
      );
    await transaction
      .update(sharedFrames)
      .set({
        status: "invalidated",
        invalidatedAt: changedAt,
        invalidatedByOperationId: operationId,
      })
      .where(inArray(sharedFrames.id, frameIds));
  }
  await transaction
    .update(sharedFrameRuns)
    .set({
      status: "withheld",
      failureKind: "case_closed",
      completedAt: changedAt,
    })
    .where(
      and(
        eq(sharedFrameRuns.fixtureNamespace, fixtureNamespace),
        eq(sharedFrameRuns.caseId, caseId),
        eq(sharedFrameRuns.status, "pending"),
      ),
    );
  const interventions = await transaction
    .select({
      id: aiInterventions.id,
      status: aiInterventions.status,
      displayMessageId: aiInterventions.displayMessageId,
    })
    .from(aiInterventions)
    .where(
      and(
        eq(aiInterventions.fixtureNamespace, fixtureNamespace),
        eq(aiInterventions.caseId, caseId),
        inArray(aiInterventions.status, ["pending", "displayed"]),
      ),
    );
  const displayed = interventions.filter((row) => row.status === "displayed");
  const displayedIds = displayed.map((row) => row.id);
  if (displayedIds.length > 0) {
    await transaction
      .update(aiInterventionDependencies)
      .set({ invalidatedAt: changedAt, invalidatedByOperationId: operationId })
      .where(
        and(
          inArray(aiInterventionDependencies.interventionId, displayedIds),
          isNull(aiInterventionDependencies.invalidatedAt),
        ),
      );
    await transaction
      .update(aiInterventions)
      .set({
        status: "invalidated",
        invalidatedAt: changedAt,
        invalidatedByOperationId: operationId,
      })
      .where(inArray(aiInterventions.id, displayedIds));
    const messageIds = displayed.flatMap((row) =>
      row.displayMessageId ? [row.displayMessageId] : [],
    );
    if (messageIds.length > 0) {
      await transaction
        .update(roomMessages)
        .set({
          invalidatedAt: changedAt,
          invalidatedByOperationId: operationId,
        })
        .where(
          and(
            inArray(roomMessages.id, messageIds),
            isNull(roomMessages.invalidatedAt),
          ),
        );
    }
  }
  const pendingIds = interventions
    .filter((row) => row.status === "pending")
    .map((row) => row.id);
  if (pendingIds.length > 0) {
    await transaction
      .update(aiInterventions)
      .set({
        status: "withheld",
        failureKind: "case_closed",
        completedAt: changedAt,
      })
      .where(inArray(aiInterventions.id, pendingIds));
  }
  const withheldDrafts = await transaction
    .update(agreementDraftRuns)
    .set({
      status: "withheld",
      failureKind: "case_closed",
      completedAt: changedAt,
    })
    .where(
      and(
        eq(agreementDraftRuns.fixtureNamespace, fixtureNamespace),
        eq(agreementDraftRuns.caseId, caseId),
        eq(agreementDraftRuns.status, "pending"),
      ),
    )
    .returning({ id: agreementDraftRuns.id });
  return {
    invalidatedFrameCount: frameIds.length,
    invalidatedInterventionCount: interventions.length + withheldDrafts.length,
  };
}

async function endSharedModules(
  transaction: Transaction,
  fixtureNamespace: string,
  actorUserId: string,
  caseId: string,
  operationId: string,
  changedAt: Date,
) {
  const modules = await transaction
    .select()
    .from(protocolModules)
    .where(
      and(
        eq(protocolModules.fixtureNamespace, fixtureNamespace),
        eq(protocolModules.caseId, caseId),
        inArray(protocolModules.status, ["offered", "active"]),
      ),
    );
  for (const protocolModule of modules) {
    const nextVersion = protocolModule.stateVersion + 1;
    await transaction.insert(protocolModuleVersions).values({
      moduleId: protocolModule.id,
      stateVersion: nextVersion,
      caseId,
      proposalVersion: protocolModule.proposalVersion,
      rulesVersion: protocolModule.rulesVersion,
      status: "left",
      currentStep: null,
      proposerUserId: protocolModule.proposerUserId,
      firstSpeakerUserId: protocolModule.firstSpeakerUserId,
      currentTurnUserId: null,
      resolutionKind: "left",
      createdByUserId: actorUserId,
      operationId,
      createdAt: changedAt,
      fixtureNamespace,
    });
    await transaction
      .update(protocolModules)
      .set({
        stateVersion: nextVersion,
        status: "left",
        currentStep: null,
        currentTurnUserId: null,
        updatedAt: changedAt,
      })
      .where(eq(protocolModules.id, protocolModule.id));
  }
  await transaction
    .update(roomCharterVersions)
    .set({ status: "superseded" })
    .where(
      and(
        eq(roomCharterVersions.fixtureNamespace, fixtureNamespace),
        eq(roomCharterVersions.caseId, caseId),
        eq(roomCharterVersions.status, "pending"),
      ),
    );
}

async function suppressCaseDelivery(
  transaction: Transaction,
  fixtureNamespace: string,
  caseId: string,
  changedAt: Date,
) {
  const invitations = await transaction
    .select({ id: caseInvitations.id })
    .from(caseInvitations)
    .where(
      and(
        eq(caseInvitations.fixtureNamespace, fixtureNamespace),
        eq(caseInvitations.caseId, caseId),
      ),
    );
  if (invitations.length === 0) return 0;
  await transaction
    .update(caseInvitations)
    .set({ status: "withdrawn", updatedAt: changedAt })
    .where(
      and(
        eq(caseInvitations.fixtureNamespace, fixtureNamespace),
        eq(caseInvitations.caseId, caseId),
        eq(caseInvitations.status, "sent"),
      ),
    );
  const notifications = await transaction
    .update(inProductNotifications)
    .set({ status: "suppressed" })
    .where(
      and(
        eq(inProductNotifications.fixtureNamespace, fixtureNamespace),
        inArray(
          inProductNotifications.targetId,
          invitations.map((row) => row.id),
        ),
        inArray(inProductNotifications.status, [
          "pending",
          "sent",
          "failed_retryable",
        ]),
      ),
    )
    .returning({ id: inProductNotifications.id });
  return notifications.length;
}

export async function readClosureUsing(
  database: ClosureDatabase,
  fixtureNamespace: string,
  actorUserId: string,
  caseId: string,
): Promise<ClosureReadModel> {
  const authorized = await authorizeClosureUsing(
    database,
    fixtureNamespace,
    actorUserId,
    caseId,
  );
  const [row] = await database
    .select({
      id: caseClosures.id,
      version: caseClosures.currentVersion,
      caseVersion: caseClosures.closedCaseVersion,
      relationshipId: caseClosures.relationshipId,
      reason: caseClosures.reason,
      publicCaseStatus: caseClosures.publicCaseStatus,
      closedAt: caseClosures.closedAt,
      viewBasisVersion: caseClosureVersions.viewBasisVersion,
      stageManifest: caseClosureVersions.stageManifest,
      sharedFrameReferences: caseClosureVersions.sharedFrameReferences,
      agreementReferences: caseClosureVersions.agreementReferences,
      repairPlanReference: caseClosureVersions.repairPlanReference,
      sharedMemoryReferences: caseClosureVersions.sharedMemoryReferences,
      consentReferences: caseClosureVersions.consentReferences,
      unresolvedReferences: caseClosureVersions.unresolvedReferences,
    })
    .from(caseClosures)
    .innerJoin(
      caseClosureVersions,
      and(
        eq(caseClosureVersions.closureId, caseClosures.id),
        eq(caseClosureVersions.version, caseClosures.currentVersion),
      ),
    )
    .where(
      and(
        eq(caseClosures.fixtureNamespace, fixtureNamespace),
        eq(caseClosures.caseId, caseId),
      ),
    )
    .limit(1);
  if (!row) throw new ApplicationError("not_found");
  const minimumView =
    authorized.relationshipStatus === "unlinked" ||
    authorized.actorAccessEndedAt !== null;
  const activeMemory = minimumView
    ? []
    : await database
        .select({
          id: sharedMemoryItems.id,
          version: sharedMemoryItems.currentVersion,
          status: sharedMemoryItems.currentStatus,
        })
        .from(sharedMemoryItems)
        .where(
          and(
            eq(sharedMemoryItems.fixtureNamespace, fixtureNamespace),
            eq(sharedMemoryItems.relationshipId, authorized.relationshipId),
            inArray(sharedMemoryItems.currentStatus, [
              "active",
              "correction_pending",
            ]),
            or(
              eq(sharedMemoryItems.caseId, caseId),
              inArray(sharedMemoryItems.target, durableSharedMemoryTargets),
            ),
          ),
        );
  const activeMemoryKeys = new Set(
    activeMemory.map((item) => `${item.id}:${item.version}:${item.status}`),
  );
  const activeConsent = minimumView
    ? []
    : await currentConsentReferences(database, fixtureNamespace, caseId);
  const activeConsentKeys = new Set(
    activeConsent.map((item) => `${item.id}:${item.version}:${item.status}`),
  );
  const [ownOutcome] = await database
    .select({ id: privateOutcomes.id })
    .from(privateOutcomes)
    .where(
      and(
        eq(privateOutcomes.fixtureNamespace, fixtureNamespace),
        eq(privateOutcomes.caseId, caseId),
        eq(privateOutcomes.ownerUserId, actorUserId),
      ),
    )
    .limit(1);
  const availableActions: ClosureReadModel["availableActions"][number][] = [
    "continue_privately",
  ];
  if (ownOutcome) availableActions.push("open_private_follow_up");
  if (
    authorized.relationshipStatus === "linked" &&
    authorized.actorAccessEndedAt === null
  ) {
    availableActions.push("start_new_case");
  }
  const emptyManifest: ClosureStageManifest = {
    room: "absent",
    sharedFrame: "absent",
    agreement: "absent",
    repairPlan: "absent",
    sharedMemory: "absent",
  };
  return {
    id: row.id,
    version: row.version,
    caseId,
    caseVersion: row.caseVersion,
    relationshipId: row.relationshipId,
    neutralTopic: authorized.neutralTopic,
    reason: row.reason,
    publicCaseStatus: row.publicCaseStatus,
    closedAt: row.closedAt.toISOString(),
    minimumView,
    lineageStatus:
      row.viewBasisVersion >= closureViewBasisVersion
        ? "complete"
        : "legacy_incomplete",
    shared: {
      stageManifest: minimumView ? emptyManifest : row.stageManifest,
      sharedFrames: minimumView ? [] : row.sharedFrameReferences,
      agreements: minimumView ? [] : row.agreementReferences,
      repairPlan: minimumView ? null : row.repairPlanReference,
      sharedMemory: minimumView
        ? []
        : row.sharedMemoryReferences.filter((item) =>
            activeMemoryKeys.has(`${item.id}:${item.version}:${item.status}`),
          ),
      consent: minimumView
        ? []
        : row.consentReferences.filter((item) =>
            activeConsentKeys.has(`${item.id}:${item.version}:${item.status}`),
          ),
      unresolved: minimumView ? [] : row.unresolvedReferences,
    },
    privateFollowUp: {
      available: Boolean(ownOutcome),
      href: ownOutcome ? `/cases/${caseId}/outcome` : null,
    },
    availableActions,
    export: {
      available: false,
      label: "Export view",
      explanation: "Exporting this record is not available yet.",
    },
  };
}

export function createClosureService(options: Options) {
  const now = options.now ?? (() => new Date());
  const createId = options.createId ?? randomUUID;

  async function getClosure(actorUserId: string, caseId: string) {
    return readClosureUsing(
      options.database,
      options.fixtureNamespace,
      actorUserId,
      caseId,
    );
  }

  async function replayUsing(
    database: ClosureDatabase,
    actorUserId: string,
    caseId: string,
    idempotencyKey: string,
    requestFingerprint: string,
  ): Promise<ClosureCommandResult | null> {
    const [receipt] = await database
      .select()
      .from(operationReceipts)
      .where(
        and(
          eq(operationReceipts.fixtureNamespace, options.fixtureNamespace),
          eq(operationReceipts.actorUserId, actorUserId),
          eq(operationReceipts.commandType, closeCommand),
          eq(operationReceipts.idempotencyKey, idempotencyKey),
        ),
      )
      .limit(1);
    if (!receipt) return null;
    const closure = await readClosureUsing(
      database,
      options.fixtureNamespace,
      actorUserId,
      caseId,
    );
    if (receipt.requestFingerprint !== requestFingerprint) {
      throw new ApplicationError("duplicate_mismatch");
    }
    return {
      closure,
      receipt: receiptModel(receipt, "replayed"),
    };
  }

  async function closeCase(
    actorUserId: string,
    caseId: string,
    rawInput: CloseInput,
  ): Promise<ClosureCommandResult> {
    const parsed = closeCommandSchema.safeParse(rawInput);
    if (!parsed.success) throw new ApplicationError("invalid_request");
    const requestFingerprint = fingerprint({
      caseId,
      expectedCaseVersion: parsed.data.expectedCaseVersion,
    });
    const replay = await replayUsing(
      options.database,
      actorUserId,
      caseId,
      parsed.data.idempotencyKey,
      requestFingerprint,
    );
    if (replay) return replay;
    try {
      return await options.database.transaction(async (transaction) => {
        await lockRelationshipAuthorityForCaseUsing(
          transaction,
          options.fixtureNamespace,
          caseId,
        );
        await lockCase(transaction, options.fixtureNamespace, caseId);
        const transactionReplay = await replayUsing(
          transaction,
          actorUserId,
          caseId,
          parsed.data.idempotencyKey,
          requestFingerprint,
        );
        if (transactionReplay) return transactionReplay;
        const authorized = await authorizeClosureUsing(
          transaction,
          options.fixtureNamespace,
          actorUserId,
          caseId,
        );
        if (authorized.caseStatus === "closed") {
          throw new ApplicationError("case_closed");
        }
        if (authorized.caseVersion !== parsed.data.expectedCaseVersion) {
          throw new ApplicationError("stale_version", {
            currentVersion: authorized.caseVersion,
            currentState: authorized.caseStatus,
          });
        }
        const relationshipIsUnlinked =
          authorized.relationshipStatus === "unlinked" ||
          authorized.actorAccessEndedAt !== null;
        if (
          !relationshipIsUnlinked &&
          !(closableStatuses as readonly string[]).includes(
            authorized.caseStatus,
          )
        ) {
          throw new ApplicationError("invalid_transition");
        }
        const [existing] = await transaction
          .select({ id: caseClosures.id })
          .from(caseClosures)
          .where(
            and(
              eq(caseClosures.fixtureNamespace, options.fixtureNamespace),
              eq(caseClosures.caseId, caseId),
            ),
          )
          .limit(1);
        if (existing) throw new ApplicationError("case_closed");
        const changedAt = now();
        const operationId = createId();
        const closureId = createId();
        const nextCaseVersion = authorized.caseVersion + 1;
        const reason = deriveReason(authorized);
        const publicCaseStatus = terminalStatuses.includes(
          authorized.caseStatus as (typeof terminalStatuses)[number],
        )
          ? authorized.caseStatus
          : "closed";
        const references = await captureSharedReferences(
          transaction,
          options.fixtureNamespace,
          caseId,
        );
        const consentManifestHash = fingerprint({
          relationshipVersion: authorized.relationshipVersion,
          consent: references.consentReferences,
          sharedMemory: references.sharedMemoryReferences,
        });
        await transaction.insert(operationReceipts).values({
          id: operationId,
          actorUserId,
          commandType: closeCommand,
          idempotencyKey: parsed.data.idempotencyKey,
          requestFingerprint,
          targetId: closureId,
          resultingVersion: 1,
          committedAt: changedAt,
          fixtureNamespace: options.fixtureNamespace,
        });
        const invalidation = await invalidateSharedAuthority(
          transaction,
          options.fixtureNamespace,
          caseId,
          operationId,
          changedAt,
        );
        await endSharedModules(
          transaction,
          options.fixtureNamespace,
          actorUserId,
          caseId,
          operationId,
          changedAt,
        );
        const suppressedNotificationCount = await suppressCaseDelivery(
          transaction,
          options.fixtureNamespace,
          caseId,
          changedAt,
        );
        await transaction
          .update(repairCases)
          .set({
            status: publicCaseStatus,
            publicStatusReason: null,
            version: nextCaseVersion,
            updatedAt: changedAt,
            closedAt: sql`coalesce(${repairCases.closedAt}, ${changedAt})`,
          })
          .where(
            and(
              eq(repairCases.id, caseId),
              eq(repairCases.fixtureNamespace, options.fixtureNamespace),
              eq(repairCases.version, authorized.caseVersion),
            ),
          );
        await transaction
          .update(caseParticipants)
          .set({
            nextActionCode: "review_closure",
            version: sql`${caseParticipants.version} + 1`,
          })
          .where(
            and(
              eq(caseParticipants.caseId, caseId),
              eq(caseParticipants.fixtureNamespace, options.fixtureNamespace),
            ),
          );
        await transaction.insert(caseClosures).values({
          id: closureId,
          caseId,
          relationshipId: authorized.relationshipId,
          currentVersion: 1,
          reason,
          publicCaseStatus,
          closedCaseVersion: nextCaseVersion,
          relationshipVersion: authorized.relationshipVersion,
          actorCategory: "participant",
          viewBasisVersion: closureViewBasisVersion,
          operationId,
          closedAt: changedAt,
          fixtureNamespace: options.fixtureNamespace,
        });
        await transaction.insert(caseClosureVersions).values({
          closureId,
          version: 1,
          caseVersion: nextCaseVersion,
          relationshipVersion: authorized.relationshipVersion,
          reason,
          publicCaseStatus,
          ...references,
          consentManifestHash,
          viewBasisVersion: closureViewBasisVersion,
          actorCategory: "participant",
          ...invalidation,
          suppressedNotificationCount,
          operationId,
          createdAt: changedAt,
          fixtureNamespace: options.fixtureNamespace,
        });
        return {
          closure: await readClosureUsing(
            transaction,
            options.fixtureNamespace,
            actorUserId,
            caseId,
          ),
          receipt: {
            operationId,
            commandType: closeCommand,
            targetId: closureId,
            resultingVersion: 1,
            idempotencyStatus: "created",
            committedAt: changedAt.toISOString(),
          },
        };
      });
    } catch (error) {
      if (!isPostgresUniqueViolation(error)) throw error;
      const conflictReplay = await replayUsing(
        options.database,
        actorUserId,
        caseId,
        parsed.data.idempotencyKey,
        requestFingerprint,
      );
      if (conflictReplay) return conflictReplay;
      throw new ApplicationError("conflict", { cause: error });
    }
  }

  return { closeCase, getClosure };
}
