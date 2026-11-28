import { createHash, randomUUID } from "node:crypto";

import { and, desc, eq, isNull, ne, sql } from "drizzle-orm";

import type { EmorapyDatabase } from "@/server/data/database";
import {
  casePrivatePreparations,
  caseInvitationVersions,
  caseInvitationDecisions,
  caseInvitations,
  caseInvitationReminders,
  caseInvitationWithdrawals,
  caseParticipants,
  inProductNotifications,
  operationReceipts,
  relationshipParticipants,
  relationshipRooms,
  relationships,
  repairCases,
  roomCharterDecisions,
  roomCharterVersions,
  roomDomainEvents,
  users,
} from "@/server/data/schema";
import { isPostgresUniqueViolation } from "@/server/domain/relationship/relationship-contracts";
import {
  lockRelationshipAuthorityForCaseUsing,
  lockRelationshipAuthorityForInvitationUsing,
} from "@/server/domain/relationship/relationship-authority-lock";
import { ApplicationError } from "@/shared/contracts/application-error";
import type {
  InvitationNotificationReadModel,
  InvitationOwnerPreview,
  InvitationOwnerReadModel,
  InvitationRecipientReadModel,
} from "@/shared/contracts/invitation";
import { isNeutralTopic } from "@/shared/contracts/neutral-topic";

type InvitationTransaction = Parameters<
  Parameters<EmorapyDatabase["transaction"]>[0]
>[0];
type InvitationDatabase = EmorapyDatabase | InvitationTransaction;

type Options = Readonly<{
  database: EmorapyDatabase;
  fixtureNamespace: string;
  now?: () => Date;
  createId?: () => string;
  deliverReminder?: () => Promise<void>;
}>;

type SendInput = Readonly<{
  expectedCaseVersion: number;
  expiresAt: Date;
  idempotencyKey: string;
}>;

type CommandReceipt = Readonly<{
  operationId: string;
  commandType: "case_invitation.send";
  targetId: string;
  resultingVersion: number;
  idempotencyStatus: "created" | "replayed";
  committedAt: string;
}>;

type CommandResult = Readonly<{
  invitation: InvitationOwnerReadModel;
  receipt: CommandReceipt;
}>;

type DecisionInput = Readonly<{
  invitationVersion: number;
  decision: "join" | "decline";
  roomMode?: "mention" | "human_only" | undefined;
  idempotencyKey: string;
}>;

type VersionedCommandInput = Readonly<{
  expectedVersion: number;
  idempotencyKey: string;
}>;

type RenewalInput = VersionedCommandInput &
  Readonly<{
    expiresAt: Date;
  }>;

type InvitationCommandType =
  | "case_invitation.decide"
  | "case_invitation.remind"
  | "case_invitation.withdraw"
  | "case_invitation.renew";

type InvitationCommandReceipt = Readonly<{
  operationId: string;
  commandType: InvitationCommandType;
  targetId: string;
  resultingVersion: number;
  idempotencyStatus: "created" | "replayed";
  committedAt: string;
}>;

type RecipientCommandResult = Readonly<{
  invitation: InvitationRecipientReadModel;
  receipt: InvitationCommandReceipt;
}>;

type OwnerCommandResult = Readonly<{
  invitation: InvitationOwnerReadModel;
  receipt: InvitationCommandReceipt;
}>;

type ReminderDeliveryReference = Readonly<{
  invitationId: string;
  invitationVersion: number;
  reminderId: string;
  notificationId: string;
}>;

type ReminderDeliveryResult = "sent" | "failed_retryable";

const commandType = "case_invitation.send";
const processCopyVersion = "invitation-process-v1" as const;
const privacyCopyVersion = "invitation-privacy-v1" as const;
const sevenDaysMs = 7 * 24 * 60 * 60 * 1_000;
const idempotencyKeyPattern = /^[A-Za-z0-9_-]{8,128}$/;

function fingerprint(value: unknown) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function validateInput(input: SendInput, now: Date) {
  if (
    !Number.isInteger(input.expectedCaseVersion) ||
    input.expectedCaseVersion < 1 ||
    !idempotencyKeyPattern.test(input.idempotencyKey) ||
    Number.isNaN(input.expiresAt.getTime()) ||
    input.expiresAt.getTime() <= now.getTime() ||
    input.expiresAt.getTime() > now.getTime() + sevenDaysMs
  ) {
    throw new ApplicationError("invalid_request");
  }
}

function validateVersionedInput(input: VersionedCommandInput) {
  if (
    !Number.isInteger(input.expectedVersion) ||
    input.expectedVersion < 1 ||
    !idempotencyKeyPattern.test(input.idempotencyKey)
  ) {
    throw new ApplicationError("invalid_request");
  }
}

function validateDecisionInput(input: DecisionInput) {
  if (
    !Number.isInteger(input.invitationVersion) ||
    input.invitationVersion < 1 ||
    !["join", "decline"].includes(input.decision) ||
    (input.decision === "decline" && input.roomMode !== undefined) ||
    !idempotencyKeyPattern.test(input.idempotencyKey)
  ) {
    throw new ApplicationError("invalid_request");
  }
}

function validateRenewalInput(input: RenewalInput, now: Date) {
  validateVersionedInput(input);
  if (
    Number.isNaN(input.expiresAt.getTime()) ||
    input.expiresAt.getTime() <= now.getTime() ||
    input.expiresAt.getTime() > now.getTime() + sevenDaysMs
  ) {
    throw new ApplicationError("invalid_request");
  }
}

export function createInvitationService(options: Options) {
  const now = options.now ?? (() => new Date());
  const createId = options.createId ?? randomUUID;

  async function readPreviewUsing(
    database: InvitationDatabase,
    actorUserId: string,
    caseId: string,
  ): Promise<InvitationOwnerPreview> {
    const [row] = await database
      .select({
        caseId: repairCases.id,
        caseVersion: repairCases.version,
        neutralTopic: repairCases.neutralTopic,
        privateTitle: repairCases.privateTitle,
        incidentPromptPrivate: repairCases.incidentPromptPrivate,
        desiredOutcomePrivate: repairCases.desiredOutcomePrivate,
        relationshipId: repairCases.relationshipId,
        recipientDisplayName: users.displayName,
      })
      .from(repairCases)
      .innerJoin(
        relationships,
        and(
          eq(relationships.id, repairCases.relationshipId),
          eq(relationships.fixtureNamespace, options.fixtureNamespace),
          eq(relationships.status, "linked"),
        ),
      )
      .innerJoin(
        relationshipParticipants,
        and(
          eq(
            relationshipParticipants.relationshipId,
            repairCases.relationshipId,
          ),
          eq(
            relationshipParticipants.fixtureNamespace,
            options.fixtureNamespace,
          ),
          ne(relationshipParticipants.userId, actorUserId),
          isNull(relationshipParticipants.accessEndedAt),
        ),
      )
      .innerJoin(
        users,
        and(
          eq(users.id, relationshipParticipants.userId),
          eq(users.fixtureNamespace, options.fixtureNamespace),
        ),
      )
      .where(
        and(
          eq(repairCases.id, caseId),
          eq(repairCases.createdByUserId, actorUserId),
          eq(repairCases.status, "private_draft"),
          eq(repairCases.fixtureNamespace, options.fixtureNamespace),
        ),
      )
      .limit(1);

    if (!row) throw new ApplicationError("not_found");
    if (!isNeutralTopic(row.neutralTopic)) {
      throw new ApplicationError("neutral_topic_required");
    }
    const progressiveRoom =
      row.privateTitle === null &&
      row.incidentPromptPrivate === null &&
      row.desiredOutcomePrivate === null;
    return {
      caseId: row.caseId,
      caseVersion: row.caseVersion,
      neutralTopic: row.neutralTopic,
      recipient: { displayName: row.recipientDisplayName },
      expiresAt: new Date(now().getTime() + sevenDaysMs).toISOString(),
      processCopyVersion,
      privacyCopyVersion,
      availableActions: ["send"],
      ...(progressiveRoom ? { initialRoomMode: "mention" as const } : {}),
    };
  }

  async function readInvitation(
    database: InvitationDatabase,
    invitationId: string,
    principalField: "owner" | "recipient",
    actorUserId: string,
  ) {
    const [row] = await database
      .select({
        id: caseInvitations.id,
        caseId: caseInvitations.caseId,
        version: caseInvitations.currentVersion,
        status: caseInvitations.status,
        neutralTopic: caseInvitationVersions.neutralTopic,
        processCopyVersion: caseInvitationVersions.processCopyVersion,
        privacyCopyVersion: caseInvitationVersions.privacyCopyVersion,
        boundCharterVersionId: caseInvitationVersions.boundCharterVersionId,
        expiresAt: caseInvitationVersions.expiresAt,
        inviterDisplayName: users.displayName,
        intendedUserId: caseInvitations.intendedUserId,
        inviterUserId: caseInvitations.inviterUserId,
        relationshipStatus: relationships.status,
        participantAccessEndedAt: relationshipParticipants.accessEndedAt,
      })
      .from(caseInvitations)
      .innerJoin(
        caseInvitationVersions,
        and(
          eq(caseInvitationVersions.invitationId, caseInvitations.id),
          eq(caseInvitationVersions.version, caseInvitations.currentVersion),
        ),
      )
      .innerJoin(
        users,
        and(
          eq(users.id, caseInvitations.inviterUserId),
          eq(users.fixtureNamespace, options.fixtureNamespace),
        ),
      )
      .innerJoin(
        repairCases,
        and(
          eq(repairCases.id, caseInvitations.caseId),
          eq(repairCases.fixtureNamespace, options.fixtureNamespace),
        ),
      )
      .innerJoin(
        relationships,
        and(
          eq(relationships.id, repairCases.relationshipId),
          eq(relationships.fixtureNamespace, options.fixtureNamespace),
        ),
      )
      .innerJoin(
        relationshipParticipants,
        and(
          eq(relationshipParticipants.relationshipId, relationships.id),
          eq(relationshipParticipants.userId, actorUserId),
          eq(
            relationshipParticipants.fixtureNamespace,
            options.fixtureNamespace,
          ),
        ),
      )
      .where(
        and(
          eq(caseInvitations.id, invitationId),
          eq(caseInvitations.fixtureNamespace, options.fixtureNamespace),
          principalField === "owner"
            ? eq(caseInvitations.inviterUserId, actorUserId)
            : eq(caseInvitations.intendedUserId, actorUserId),
        ),
      )
      .limit(1);
    if (!row) throw new ApplicationError("not_found");
    if (row.participantAccessEndedAt !== null) {
      throw new ApplicationError("relationship_unlinked");
    }
    const relationshipStatus = row.relationshipStatus;
    if (relationshipStatus === "unlinked") {
      throw new ApplicationError("relationship_unlinked");
    }
    if (
      row.processCopyVersion !== processCopyVersion ||
      row.privacyCopyVersion !== privacyCopyVersion
    ) {
      throw new ApplicationError("internal_failure");
    }
    if (principalField === "recipient" && !isNeutralTopic(row.neutralTopic)) {
      throw new ApplicationError("neutral_topic_required");
    }
    return {
      ...row,
      relationshipStatus,
    };
  }

  function requireLinkedInvitationAuthority(
    current: Awaited<ReturnType<typeof readInvitation>>,
  ) {
    if (current.relationshipStatus === "paused") {
      throw new ApplicationError("relationship_paused", {
        currentVersion: current.version,
        currentState: current.status,
        availableActions: [],
      });
    }
  }

  async function expireInvitationIfNeeded(invitationId: string) {
    return options.database.transaction(async (transaction) => {
      await lockRelationshipAuthorityForInvitationUsing(
        transaction,
        options.fixtureNamespace,
        invitationId,
      );
      await lockCaseAndRoomForInvitationUsing(transaction, invitationId);
      await transaction.execute(sql`
          select id from case_invitations
          where id = ${invitationId}
            and fixture_namespace = ${options.fixtureNamespace}
          for update
        `);
      const [current] = await transaction
        .select({
          caseId: caseInvitations.caseId,
          status: caseInvitations.status,
          version: caseInvitations.currentVersion,
          boundCharterVersionId: caseInvitationVersions.boundCharterVersionId,
          expiresAt: caseInvitationVersions.expiresAt,
        })
        .from(caseInvitations)
        .innerJoin(
          caseInvitationVersions,
          and(
            eq(caseInvitationVersions.invitationId, caseInvitations.id),
            eq(caseInvitationVersions.version, caseInvitations.currentVersion),
          ),
        )
        .where(
          and(
            eq(caseInvitations.id, invitationId),
            eq(caseInvitations.fixtureNamespace, options.fixtureNamespace),
          ),
        )
        .limit(1);
      if (
        !current ||
        current.status !== "sent" ||
        current.expiresAt.getTime() > now().getTime()
      ) {
        return current?.status;
      }
      const currentTime = now();
      await resolvePendingBoundCharterUsing(
        transaction,
        current.caseId,
        current.boundCharterVersionId,
        "rejected",
      );
      await transaction
        .update(caseInvitations)
        .set({ status: "expired", updatedAt: currentTime })
        .where(
          and(
            eq(caseInvitations.id, invitationId),
            eq(caseInvitations.currentVersion, current.version),
            eq(caseInvitations.status, "sent"),
            eq(caseInvitations.fixtureNamespace, options.fixtureNamespace),
          ),
        );
      await transaction
        .update(repairCases)
        .set({
          status: "expired",
          version: sql`${repairCases.version} + 1`,
          updatedAt: currentTime,
        })
        .where(
          and(
            eq(repairCases.id, current.caseId),
            eq(repairCases.status, "awaiting_partner"),
            eq(repairCases.fixtureNamespace, options.fixtureNamespace),
          ),
        );
      await transaction
        .update(caseParticipants)
        .set({
          nextActionCode: "invitation_expired",
          version: sql`${caseParticipants.version} + 1`,
        })
        .where(
          and(
            eq(caseParticipants.caseId, current.caseId),
            eq(caseParticipants.status, "invited"),
            eq(caseParticipants.fixtureNamespace, options.fixtureNamespace),
          ),
        );
      await transaction
        .update(inProductNotifications)
        .set({ status: "expired" })
        .where(
          and(
            eq(inProductNotifications.targetId, invitationId),
            eq(inProductNotifications.targetVersion, current.version),
            eq(
              inProductNotifications.fixtureNamespace,
              options.fixtureNamespace,
            ),
          ),
        );
      return "expired" as const;
    });
  }

  async function applyExpiryUsing(
    transaction: InvitationTransaction,
    current: Readonly<{
      id: string;
      caseId: string;
      status: "sent" | "joined" | "declined" | "expired" | "withdrawn";
      version: number;
      boundCharterVersionId: string | null;
      expiresAt: Date;
    }>,
    currentTime: Date,
  ) {
    if (
      current.status !== "sent" ||
      current.expiresAt.getTime() > currentTime.getTime()
    ) {
      return false;
    }
    await resolvePendingBoundCharterUsing(
      transaction,
      current.caseId,
      current.boundCharterVersionId,
      "rejected",
    );
    await transaction
      .update(caseInvitations)
      .set({ status: "expired", updatedAt: currentTime })
      .where(
        and(
          eq(caseInvitations.caseId, current.caseId),
          eq(caseInvitations.currentVersion, current.version),
          eq(caseInvitations.status, "sent"),
          eq(caseInvitations.fixtureNamespace, options.fixtureNamespace),
        ),
      );
    await transaction
      .update(repairCases)
      .set({
        status: "expired",
        version: sql`${repairCases.version} + 1`,
        updatedAt: currentTime,
      })
      .where(
        and(
          eq(repairCases.id, current.caseId),
          eq(repairCases.status, "awaiting_partner"),
          eq(repairCases.fixtureNamespace, options.fixtureNamespace),
        ),
      );
    await transaction
      .update(caseParticipants)
      .set({
        nextActionCode: "invitation_expired",
        version: sql`${caseParticipants.version} + 1`,
      })
      .where(
        and(
          eq(caseParticipants.caseId, current.caseId),
          eq(caseParticipants.status, "invited"),
          eq(caseParticipants.fixtureNamespace, options.fixtureNamespace),
        ),
      );
    await transaction
      .update(inProductNotifications)
      .set({ status: "expired" })
      .where(
        and(
          eq(inProductNotifications.targetId, current.id),
          eq(inProductNotifications.targetVersion, current.version),
          eq(inProductNotifications.fixtureNamespace, options.fixtureNamespace),
        ),
      );
    return true;
  }

  async function readReminderStatus(invitationId: string, version: number) {
    const [reminder] = await options.database
      .select({ deliveryStatus: caseInvitationReminders.deliveryStatus })
      .from(caseInvitationReminders)
      .where(
        and(
          eq(caseInvitationReminders.invitationId, invitationId),
          eq(caseInvitationReminders.invitationVersion, version),
          eq(
            caseInvitationReminders.fixtureNamespace,
            options.fixtureNamespace,
          ),
        ),
      )
      .limit(1);
    return reminder?.deliveryStatus ?? ("not_sent" as const);
  }

  async function reconcileReminderDelivery(
    reference: ReminderDeliveryReference,
    deliveryResult?: ReminderDeliveryResult,
  ) {
    return options.database.transaction(async (transaction) => {
      const relationshipId = await lockRelationshipAuthorityForInvitationUsing(
        transaction,
        options.fixtureNamespace,
        reference.invitationId,
      );
      const [authority] = await transaction
        .select({
          invitationStatus: caseInvitations.status,
          invitationVersion: caseInvitations.currentVersion,
          relationshipStatus: relationships.status,
        })
        .from(caseInvitations)
        .innerJoin(
          repairCases,
          and(
            eq(repairCases.id, caseInvitations.caseId),
            eq(repairCases.relationshipId, relationshipId),
            eq(repairCases.fixtureNamespace, options.fixtureNamespace),
          ),
        )
        .innerJoin(
          relationships,
          and(
            eq(relationships.id, repairCases.relationshipId),
            eq(relationships.fixtureNamespace, options.fixtureNamespace),
          ),
        )
        .where(
          and(
            eq(caseInvitations.id, reference.invitationId),
            eq(caseInvitations.fixtureNamespace, options.fixtureNamespace),
          ),
        )
        .limit(1);
      const [reminder] = await transaction
        .select({ deliveryStatus: caseInvitationReminders.deliveryStatus })
        .from(caseInvitationReminders)
        .where(
          and(
            eq(caseInvitationReminders.id, reference.reminderId),
            eq(
              caseInvitationReminders.fixtureNamespace,
              options.fixtureNamespace,
            ),
          ),
        )
        .limit(1);
      const [notification] = await transaction
        .select({ status: inProductNotifications.status })
        .from(inProductNotifications)
        .where(
          and(
            eq(inProductNotifications.id, reference.notificationId),
            eq(
              inProductNotifications.fixtureNamespace,
              options.fixtureNamespace,
            ),
          ),
        )
        .limit(1);

      const exactPending =
        reminder?.deliveryStatus === "pending" &&
        notification?.status === "pending";
      const currentlyAuthorized =
        exactPending &&
        authority?.relationshipStatus === "linked" &&
        authority.invitationStatus === "sent" &&
        authority.invitationVersion === reference.invitationVersion;

      if (!currentlyAuthorized) {
        await transaction
          .update(caseInvitationReminders)
          .set({ deliveryStatus: "suppressed" })
          .where(
            and(
              eq(caseInvitationReminders.id, reference.reminderId),
              eq(caseInvitationReminders.deliveryStatus, "pending"),
              eq(
                caseInvitationReminders.fixtureNamespace,
                options.fixtureNamespace,
              ),
            ),
          );
        await transaction
          .update(inProductNotifications)
          .set({ status: "suppressed" })
          .where(
            and(
              eq(inProductNotifications.id, reference.notificationId),
              eq(inProductNotifications.status, "pending"),
              eq(
                inProductNotifications.fixtureNamespace,
                options.fixtureNamespace,
              ),
            ),
          );
        return false;
      }

      if (!deliveryResult) return true;

      const [completedReminder] = await transaction
        .update(caseInvitationReminders)
        .set({ deliveryStatus: deliveryResult })
        .where(
          and(
            eq(caseInvitationReminders.id, reference.reminderId),
            eq(caseInvitationReminders.deliveryStatus, "pending"),
            eq(
              caseInvitationReminders.fixtureNamespace,
              options.fixtureNamespace,
            ),
          ),
        )
        .returning({ id: caseInvitationReminders.id });
      const [completedNotification] = await transaction
        .update(inProductNotifications)
        .set({ status: deliveryResult })
        .where(
          and(
            eq(inProductNotifications.id, reference.notificationId),
            eq(inProductNotifications.status, "pending"),
            eq(
              inProductNotifications.fixtureNamespace,
              options.fixtureNamespace,
            ),
          ),
        )
        .returning({ id: inProductNotifications.id });
      if (!completedReminder || !completedNotification) {
        throw new ApplicationError("internal_failure");
      }
      return true;
    });
  }

  async function readInitialDeliveryStatus(
    invitationId: string,
    version: number,
  ) {
    const [delivery] = await options.database
      .select({ status: inProductNotifications.status })
      .from(inProductNotifications)
      .where(
        and(
          eq(inProductNotifications.targetId, invitationId),
          eq(inProductNotifications.targetVersion, version),
          eq(inProductNotifications.kind, "initial"),
          eq(inProductNotifications.fixtureNamespace, options.fixtureNamespace),
        ),
      )
      .limit(1);
    if (!delivery) throw new ApplicationError("internal_failure");
    return delivery.status;
  }

  async function readCommandReceiptUsing(
    database: InvitationDatabase,
    actorUserId: string,
    command: InvitationCommandType,
    idempotencyKey: string,
    requestFingerprint: string,
  ) {
    const [receipt] = await database
      .select()
      .from(operationReceipts)
      .where(
        and(
          eq(operationReceipts.fixtureNamespace, options.fixtureNamespace),
          eq(operationReceipts.actorUserId, actorUserId),
          eq(operationReceipts.commandType, command),
          eq(operationReceipts.idempotencyKey, idempotencyKey),
        ),
      )
      .limit(1);
    if (!receipt) return null;
    if (receipt.requestFingerprint !== requestFingerprint) {
      throw new ApplicationError("duplicate_mismatch");
    }
    return receipt;
  }

  function receiptReadModel(
    receipt: typeof operationReceipts.$inferSelect,
    command: InvitationCommandType,
    status: "created" | "replayed",
  ): InvitationCommandReceipt {
    return {
      operationId: receipt.id,
      commandType: command,
      targetId: receipt.targetId,
      resultingVersion: receipt.resultingVersion,
      idempotencyStatus: status,
      committedAt: receipt.committedAt.toISOString(),
    };
  }

  async function lockInvitationFor(
    transaction: InvitationTransaction,
    invitationId: string,
    principalField: "owner" | "recipient",
    actorUserId: string,
  ) {
    await transaction.execute(sql`
      select id from case_invitations
      where id = ${invitationId}
        and fixture_namespace = ${options.fixtureNamespace}
      for update
    `);
    return readInvitation(
      transaction,
      invitationId,
      principalField,
      actorUserId,
    );
  }

  async function lockRoomForCaseUsing(
    transaction: InvitationTransaction,
    caseId: string,
  ) {
    const [room] = await transaction
      .select({ id: relationshipRooms.id })
      .from(relationshipRooms)
      .where(
        and(
          eq(relationshipRooms.caseId, caseId),
          eq(relationshipRooms.fixtureNamespace, options.fixtureNamespace),
        ),
      )
      .limit(1)
      .for("update");
    if (!room) throw new ApplicationError("not_found");
    return room.id;
  }

  async function lockCaseAndRoomForInvitationUsing(
    transaction: InvitationTransaction,
    invitationId: string,
  ) {
    const [invitation] = await transaction
      .select({ caseId: caseInvitations.caseId })
      .from(caseInvitations)
      .where(
        and(
          eq(caseInvitations.id, invitationId),
          eq(caseInvitations.fixtureNamespace, options.fixtureNamespace),
        ),
      )
      .limit(1);
    if (!invitation) throw new ApplicationError("not_found");
    await transaction.execute(sql`
      select id from repair_cases
      where id = ${invitation.caseId}
        and fixture_namespace = ${options.fixtureNamespace}
      for update
    `);
    const roomId = await lockRoomForCaseUsing(transaction, invitation.caseId);
    return { caseId: invitation.caseId, roomId };
  }

  async function resolvePendingBoundCharterUsing(
    transaction: InvitationTransaction,
    caseId: string,
    charterVersionId: string | null,
    resolutionKind: "rejected" | "replaced",
  ) {
    if (!charterVersionId) return;
    await transaction.execute(sql`
      select id from room_charter_versions
      where id = ${charterVersionId}
        and case_id = ${caseId}
        and fixture_namespace = ${options.fixtureNamespace}
      for update
    `);
    await transaction
      .update(roomCharterVersions)
      .set({ status: "superseded", resolutionKind })
      .where(
        and(
          eq(roomCharterVersions.id, charterVersionId),
          eq(roomCharterVersions.caseId, caseId),
          eq(roomCharterVersions.status, "pending"),
          eq(roomCharterVersions.fixtureNamespace, options.fixtureNamespace),
        ),
      );
  }

  function assertCurrentVersion(
    currentVersion: number,
    expectedVersion: number,
    currentState: string,
  ) {
    if (currentVersion !== expectedVersion) {
      throw new ApplicationError("stale_version", {
        currentVersion,
        currentState,
      });
    }
  }

  async function getForOwner(
    actorUserId: string,
    caseId: string,
  ): Promise<InvitationOwnerReadModel> {
    const [identity] = await options.database
      .select({ id: caseInvitations.id })
      .from(caseInvitations)
      .where(
        and(
          eq(caseInvitations.caseId, caseId),
          eq(caseInvitations.inviterUserId, actorUserId),
          eq(caseInvitations.fixtureNamespace, options.fixtureNamespace),
        ),
      )
      .limit(1);
    if (!identity) throw new ApplicationError("not_found");
    const authorized = await readInvitation(
      options.database,
      identity.id,
      "owner",
      actorUserId,
    );
    if (authorized.status === "sent") {
      await expireInvitationIfNeeded(identity.id);
    }
    const row = await readInvitation(
      options.database,
      identity.id,
      "owner",
      actorUserId,
    );
    const [recipient] = await options.database
      .select({ displayName: users.displayName })
      .from(users)
      .where(
        and(
          eq(users.id, row.intendedUserId),
          eq(users.fixtureNamespace, options.fixtureNamespace),
        ),
      )
      .limit(1);
    if (!recipient) throw new ApplicationError("internal_failure");
    const reminderStatus = await readReminderStatus(row.id, row.version);
    const deliveryStatus = await readInitialDeliveryStatus(row.id, row.version);
    return {
      id: row.id,
      caseId: row.caseId,
      version: row.version,
      status: row.status,
      neutralTopic: row.neutralTopic,
      recipient,
      expiresAt: row.expiresAt.toISOString(),
      processCopyVersion,
      privacyCopyVersion,
      deliveryStatus,
      reminderStatus,
      relationshipStatus: row.relationshipStatus,
      availableActions:
        row.relationshipStatus === "paused"
          ? row.status === "sent"
            ? ["withdraw"]
            : []
          : row.status === "sent"
            ? reminderStatus === "not_sent"
              ? ["remind", "withdraw"]
              : ["withdraw"]
            : row.status === "expired" || row.status === "withdrawn"
              ? ["renew"]
              : [],
      ...(row.boundCharterVersionId
        ? { initialRoomMode: "mention" as const }
        : {}),
    };
  }

  async function replay(
    actorUserId: string,
    idempotencyKey: string,
    requestFingerprint: string,
  ): Promise<CommandResult | null> {
    const [receipt] = await options.database
      .select()
      .from(operationReceipts)
      .where(
        and(
          eq(operationReceipts.fixtureNamespace, options.fixtureNamespace),
          eq(operationReceipts.actorUserId, actorUserId),
          eq(operationReceipts.commandType, commandType),
          eq(operationReceipts.idempotencyKey, idempotencyKey),
        ),
      )
      .limit(1);
    if (!receipt) return null;
    if (receipt.requestFingerprint !== requestFingerprint) {
      throw new ApplicationError("duplicate_mismatch");
    }
    const row = await readInvitation(
      options.database,
      receipt.targetId,
      "owner",
      actorUserId,
    );
    const invitation = await getForOwner(actorUserId, row.caseId);
    return {
      invitation,
      receipt: {
        operationId: receipt.id,
        commandType,
        targetId: receipt.targetId,
        resultingVersion: receipt.resultingVersion,
        idempotencyStatus: "replayed",
        committedAt: receipt.committedAt.toISOString(),
      },
    };
  }

  async function send(
    actorUserId: string,
    caseId: string,
    input: SendInput,
  ): Promise<CommandResult> {
    const currentTime = now();
    validateInput(input, currentTime);
    const requestFingerprint = fingerprint({
      caseId,
      expectedCaseVersion: input.expectedCaseVersion,
      expiresAt: input.expiresAt.toISOString(),
    });
    const replayed = await replay(
      actorUserId,
      input.idempotencyKey,
      requestFingerprint,
    );
    if (replayed) return replayed;

    try {
      return await options.database.transaction(async (transaction) => {
        await lockRelationshipAuthorityForCaseUsing(
          transaction,
          options.fixtureNamespace,
          caseId,
        );
        await transaction.execute(sql`
          select id from repair_cases
          where id = ${caseId}
            and created_by_user_id = ${actorUserId}
            and fixture_namespace = ${options.fixtureNamespace}
          for update
        `);
        const roomId = await lockRoomForCaseUsing(transaction, caseId);
        const preview = await readPreviewUsing(
          transaction,
          actorUserId,
          caseId,
        );
        if (preview.caseVersion !== input.expectedCaseVersion) {
          throw new ApplicationError("stale_version", {
            currentVersion: preview.caseVersion,
            currentState: "private_draft",
          });
        }
        const [recipientMembership] = await transaction
          .select({ userId: relationshipParticipants.userId })
          .from(repairCases)
          .innerJoin(
            relationshipParticipants,
            and(
              eq(
                relationshipParticipants.relationshipId,
                repairCases.relationshipId,
              ),
              ne(relationshipParticipants.userId, actorUserId),
              isNull(relationshipParticipants.accessEndedAt),
            ),
          )
          .where(
            and(
              eq(repairCases.id, caseId),
              eq(repairCases.fixtureNamespace, options.fixtureNamespace),
              eq(
                relationshipParticipants.fixtureNamespace,
                options.fixtureNamespace,
              ),
            ),
          )
          .limit(1);
        if (!recipientMembership) throw new ApplicationError("not_found");

        const invitationId = createId();
        const notificationId = createId();
        const operationId = createId();
        await transaction.insert(caseInvitations).values({
          id: invitationId,
          caseId,
          inviterUserId: actorUserId,
          intendedUserId: recipientMembership.userId,
          currentVersion: 1,
          status: "sent",
          sentAt: currentTime,
          updatedAt: currentTime,
          fixtureNamespace: options.fixtureNamespace,
        });
        const boundCharterVersionId = preview.initialRoomMode
          ? createId()
          : null;
        if (boundCharterVersionId) {
          await transaction.insert(roomCharterVersions).values({
            id: boundCharterVersionId,
            caseId,
            roomId,
            version: 1,
            policyVersion: 1,
            mode: "mention",
            triggerSet: [],
            status: "pending",
            resolutionKind: "pending_bilateral",
            proposerUserId: actorUserId,
            createdAt: currentTime,
            fixtureNamespace: options.fixtureNamespace,
          });
          await transaction.insert(roomCharterDecisions).values({
            id: createId(),
            caseId,
            charterVersionId: boundCharterVersionId,
            charterVersion: 1,
            participantUserId: actorUserId,
            decision: "approve",
            createdAt: currentTime,
            fixtureNamespace: options.fixtureNamespace,
          });
        }
        await transaction.insert(caseInvitationVersions).values({
          invitationId,
          version: 1,
          neutralTopic: preview.neutralTopic,
          processCopyVersion,
          privacyCopyVersion,
          boundCharterVersionId,
          expiresAt: input.expiresAt,
          createdByUserId: actorUserId,
          createdAt: currentTime,
        });
        await transaction.insert(caseParticipants).values({
          caseId,
          userId: recipientMembership.userId,
          status: "invited",
          joinedAt: null,
          version: 1,
          nextActionCode: "review_invitation",
          fixtureNamespace: options.fixtureNamespace,
        });
        await transaction.insert(inProductNotifications).values({
          id: notificationId,
          recipientUserId: recipientMembership.userId,
          eventType: "case_invitation",
          targetId: invitationId,
          targetVersion: 1,
          deepLink: `/invites/${invitationId}`,
          status: "sent",
          createdAt: currentTime,
          fixtureNamespace: options.fixtureNamespace,
        });
        await transaction
          .update(repairCases)
          .set({
            status: "awaiting_partner",
            version: preview.caseVersion + 1,
            updatedAt: currentTime,
          })
          .where(
            and(
              eq(repairCases.id, caseId),
              eq(repairCases.createdByUserId, actorUserId),
              eq(repairCases.version, preview.caseVersion),
              eq(repairCases.fixtureNamespace, options.fixtureNamespace),
            ),
          );
        await transaction.insert(operationReceipts).values({
          id: operationId,
          actorUserId,
          commandType,
          idempotencyKey: input.idempotencyKey,
          requestFingerprint,
          targetId: invitationId,
          resultingVersion: 1,
          committedAt: currentTime,
          fixtureNamespace: options.fixtureNamespace,
        });

        const [recipient] = await transaction
          .select({ displayName: users.displayName })
          .from(users)
          .where(
            and(
              eq(users.id, recipientMembership.userId),
              eq(users.fixtureNamespace, options.fixtureNamespace),
            ),
          )
          .limit(1);
        if (!recipient) throw new ApplicationError("internal_failure");
        return {
          invitation: {
            id: invitationId,
            caseId,
            version: 1,
            status: "sent",
            neutralTopic: preview.neutralTopic,
            recipient,
            expiresAt: input.expiresAt.toISOString(),
            processCopyVersion,
            privacyCopyVersion,
            deliveryStatus: "sent",
            reminderStatus: "not_sent",
            relationshipStatus: "linked",
            availableActions: ["remind", "withdraw"],
            ...(boundCharterVersionId
              ? { initialRoomMode: "mention" as const }
              : {}),
          },
          receipt: {
            operationId,
            commandType,
            targetId: invitationId,
            resultingVersion: 1,
            idempotencyStatus: "created",
            committedAt: currentTime.toISOString(),
          },
        };
      });
    } catch (error) {
      if (!isPostgresUniqueViolation(error)) throw error;
      const recovered = await replay(
        actorUserId,
        input.idempotencyKey,
        requestFingerprint,
      );
      if (recovered) return recovered;
      throw new ApplicationError("conflict", { cause: error });
    }
  }

  async function getForRecipient(
    actorUserId: string,
    invitationId: string,
  ): Promise<InvitationRecipientReadModel> {
    const authorized = await readInvitation(
      options.database,
      invitationId,
      "recipient",
      actorUserId,
    );
    if (authorized.status === "sent") {
      await expireInvitationIfNeeded(invitationId);
    }
    const row = await readInvitation(
      options.database,
      invitationId,
      "recipient",
      actorUserId,
    );
    return {
      id: row.id,
      caseId: row.caseId,
      version: row.version,
      status: row.status,
      neutralTopic: row.neutralTopic,
      inviter: { displayName: row.inviterDisplayName },
      expiresAt: row.expiresAt.toISOString(),
      processCopyVersion,
      privacyCopyVersion,
      relationshipStatus: row.relationshipStatus,
      availableActions:
        row.relationshipStatus === "linked" && row.status === "sent"
          ? ["join", "decline"]
          : [],
      ...(row.boundCharterVersionId
        ? { initialRoomMode: "mention" as const }
        : {}),
    };
  }

  async function decide(
    actorUserId: string,
    invitationId: string,
    input: DecisionInput,
  ): Promise<RecipientCommandResult> {
    validateDecisionInput(input);
    const command: InvitationCommandType = "case_invitation.decide";
    const requestFingerprint = fingerprint({
      invitationId,
      invitationVersion: input.invitationVersion,
      decision: input.decision,
      roomMode: input.roomMode,
    });
    const replayed = await readCommandReceiptUsing(
      options.database,
      actorUserId,
      command,
      input.idempotencyKey,
      requestFingerprint,
    );
    if (replayed) {
      return {
        invitation: await getForRecipient(actorUserId, invitationId),
        receipt: receiptReadModel(replayed, command, "replayed"),
      };
    }

    const outcome = await options.database.transaction(async (transaction) => {
      await lockRelationshipAuthorityForInvitationUsing(
        transaction,
        options.fixtureNamespace,
        invitationId,
      );
      const { roomId } = await lockCaseAndRoomForInvitationUsing(
        transaction,
        invitationId,
      );
      const current = await lockInvitationFor(
        transaction,
        invitationId,
        "recipient",
        actorUserId,
      );
      const progressiveRoom = current.boundCharterVersionId !== null;
      if (
        (input.decision === "join" &&
          progressiveRoom !== (input.roomMode !== undefined)) ||
        (!progressiveRoom && input.roomMode !== undefined)
      ) {
        throw new ApplicationError("invalid_request");
      }
      const concurrentReplay = await readCommandReceiptUsing(
        transaction,
        actorUserId,
        command,
        input.idempotencyKey,
        requestFingerprint,
      );
      if (concurrentReplay) {
        return { kind: "replayed" as const, receipt: concurrentReplay };
      }
      requireLinkedInvitationAuthority(current);
      assertCurrentVersion(
        current.version,
        input.invitationVersion,
        current.status,
      );
      const currentTime = now();
      if (await applyExpiryUsing(transaction, current, currentTime)) {
        return { kind: "expired" as const, version: current.version };
      }
      if (current.status !== "sent") {
        throw new ApplicationError("invalid_transition", {
          currentVersion: current.version,
          currentState: current.status,
          availableActions: [],
        });
      }

      const operationId = createId();
      const decisionId = createId();
      await transaction.insert(operationReceipts).values({
        id: operationId,
        actorUserId,
        commandType: command,
        idempotencyKey: input.idempotencyKey,
        requestFingerprint,
        targetId: invitationId,
        resultingVersion: current.version,
        committedAt: currentTime,
        fixtureNamespace: options.fixtureNamespace,
      });
      await transaction.insert(caseInvitationDecisions).values({
        id: decisionId,
        invitationId,
        invitationVersion: current.version,
        actorUserId,
        decision: input.decision,
        operationId,
        createdAt: currentTime,
        fixtureNamespace: options.fixtureNamespace,
      });
      const joined = input.decision === "join";
      if (progressiveRoom) {
        const [boundCharter] = await transaction
          .select({ version: roomCharterVersions.version })
          .from(roomCharterVersions)
          .where(
            and(
              eq(roomCharterVersions.id, current.boundCharterVersionId!),
              eq(roomCharterVersions.caseId, current.caseId),
              eq(roomCharterVersions.roomId, roomId),
              eq(roomCharterVersions.status, "pending"),
              eq(
                roomCharterVersions.fixtureNamespace,
                options.fixtureNamespace,
              ),
            ),
          )
          .limit(1)
          .for("update");
        if (!boundCharter) throw new ApplicationError("stale_version");
        await transaction.insert(roomCharterDecisions).values({
          id: createId(),
          caseId: current.caseId,
          charterVersionId: current.boundCharterVersionId!,
          charterVersion: boundCharter.version,
          participantUserId: actorUserId,
          decision:
            joined && input.roomMode === "mention" ? "approve" : "reject",
          createdAt: currentTime,
          fixtureNamespace: options.fixtureNamespace,
        });
        await transaction
          .update(roomCharterVersions)
          .set({
            status:
              joined && input.roomMode === "mention"
                ? "effective"
                : "superseded",
            resolutionKind:
              joined && input.roomMode === "mention"
                ? "bilateral_approval"
                : "rejected",
          })
          .where(
            and(
              eq(roomCharterVersions.id, current.boundCharterVersionId!),
              eq(roomCharterVersions.status, "pending"),
              eq(
                roomCharterVersions.fixtureNamespace,
                options.fixtureNamespace,
              ),
            ),
          );
        if (joined && input.roomMode === "human_only") {
          await transaction.insert(roomCharterVersions).values({
            id: createId(),
            caseId: current.caseId,
            roomId,
            version: boundCharter.version + 1,
            policyVersion: 1,
            mode: "listen",
            triggerSet: [],
            status: "effective",
            resolutionKind: "unilateral_reduction",
            proposerUserId: actorUserId,
            createdAt: currentTime,
            fixtureNamespace: options.fixtureNamespace,
          });
        }
      }
      await transaction
        .update(caseInvitations)
        .set({
          status: joined ? "joined" : "declined",
          updatedAt: currentTime,
        })
        .where(
          and(
            eq(caseInvitations.id, invitationId),
            eq(caseInvitations.currentVersion, current.version),
            eq(caseInvitations.status, "sent"),
            eq(caseInvitations.fixtureNamespace, options.fixtureNamespace),
          ),
        );
      await transaction
        .update(caseParticipants)
        .set({
          status: joined ? "joined" : "declined",
          joinedAt: joined ? currentTime : null,
          nextActionCode: joined
            ? progressiveRoom
              ? "enter_room"
              : "begin_private_preparation"
            : "invitation_declined",
          version: sql`${caseParticipants.version} + 1`,
        })
        .where(
          and(
            eq(caseParticipants.caseId, current.caseId),
            eq(caseParticipants.userId, actorUserId),
            eq(caseParticipants.status, "invited"),
            eq(caseParticipants.fixtureNamespace, options.fixtureNamespace),
          ),
        );
      if (joined) {
        await transaction.insert(casePrivatePreparations).values({
          caseId: current.caseId,
          ownerUserId: actorUserId,
          privateTitle: null,
          incidentPromptPrivate: null,
          desiredOutcomePrivate: null,
          readiness: "drafting",
          startedAt: null,
          createdAt: currentTime,
          updatedAt: currentTime,
          version: 1,
          fixtureNamespace: options.fixtureNamespace,
        });
      }
      await transaction
        .update(repairCases)
        .set({
          status: joined
            ? progressiveRoom
              ? "room_active"
              : "partner_preparing"
            : "declined",
          version: sql`${repairCases.version} + 1`,
          updatedAt: currentTime,
        })
        .where(
          and(
            eq(repairCases.id, current.caseId),
            eq(repairCases.status, "awaiting_partner"),
            eq(repairCases.fixtureNamespace, options.fixtureNamespace),
          ),
        );
      if (progressiveRoom && joined) {
        await transaction.insert(roomDomainEvents).values({
          id: createId(),
          caseId: current.caseId,
          roomId,
          charterVersionId: current.boundCharterVersionId,
          eventType: "room_charter.changed",
          roomVersion: current.version + 1,
          createdAt: currentTime,
          fixtureNamespace: options.fixtureNamespace,
        });
      }
      await transaction
        .update(inProductNotifications)
        .set({ status: "expired" })
        .where(
          and(
            eq(inProductNotifications.targetId, invitationId),
            eq(inProductNotifications.targetVersion, current.version),
            eq(
              inProductNotifications.fixtureNamespace,
              options.fixtureNamespace,
            ),
          ),
        );
      return {
        kind: "created" as const,
        receipt: {
          id: operationId,
          actorUserId,
          commandType: command,
          idempotencyKey: input.idempotencyKey,
          requestFingerprint,
          targetId: invitationId,
          resultingVersion: current.version,
          committedAt: currentTime,
          fixtureNamespace: options.fixtureNamespace,
        },
      };
    });

    if (outcome.kind === "expired") {
      throw new ApplicationError("expired", {
        currentVersion: outcome.version,
        currentState: "expired",
        availableActions: [],
      });
    }
    return {
      invitation: await getForRecipient(actorUserId, invitationId),
      receipt: receiptReadModel(outcome.receipt, command, outcome.kind),
    };
  }

  async function remind(
    actorUserId: string,
    invitationId: string,
    input: VersionedCommandInput,
  ): Promise<OwnerCommandResult> {
    validateVersionedInput(input);
    const command: InvitationCommandType = "case_invitation.remind";
    const requestFingerprint = fingerprint({
      invitationId,
      expectedVersion: input.expectedVersion,
    });
    const replayed = await readCommandReceiptUsing(
      options.database,
      actorUserId,
      command,
      input.idempotencyKey,
      requestFingerprint,
    );
    if (replayed) {
      const current = await readInvitation(
        options.database,
        invitationId,
        "owner",
        actorUserId,
      );
      return {
        invitation: await getForOwner(actorUserId, current.caseId),
        receipt: receiptReadModel(replayed, command, "replayed"),
      };
    }

    const outcome = await options.database.transaction(async (transaction) => {
      await lockRelationshipAuthorityForInvitationUsing(
        transaction,
        options.fixtureNamespace,
        invitationId,
      );
      await lockCaseAndRoomForInvitationUsing(transaction, invitationId);
      const current = await lockInvitationFor(
        transaction,
        invitationId,
        "owner",
        actorUserId,
      );
      const concurrentReplay = await readCommandReceiptUsing(
        transaction,
        actorUserId,
        command,
        input.idempotencyKey,
        requestFingerprint,
      );
      if (concurrentReplay) {
        return {
          kind: "replayed" as const,
          receipt: concurrentReplay,
          caseId: current.caseId,
          reminderId: null,
          notificationId: null,
        };
      }
      requireLinkedInvitationAuthority(current);
      assertCurrentVersion(
        current.version,
        input.expectedVersion,
        current.status,
      );
      const currentTime = now();
      if (await applyExpiryUsing(transaction, current, currentTime)) {
        return {
          kind: "expired" as const,
          version: current.version,
          caseId: current.caseId,
          reminderId: null,
          notificationId: null,
        };
      }
      if (current.status !== "sent") {
        throw new ApplicationError("invalid_transition", {
          currentVersion: current.version,
          currentState: current.status,
          availableActions: [],
        });
      }
      const [existingReminder] = await transaction
        .select({ id: caseInvitationReminders.id })
        .from(caseInvitationReminders)
        .where(
          and(
            eq(caseInvitationReminders.invitationId, invitationId),
            eq(caseInvitationReminders.invitationVersion, current.version),
            eq(
              caseInvitationReminders.fixtureNamespace,
              options.fixtureNamespace,
            ),
          ),
        )
        .limit(1);
      if (existingReminder) {
        throw new ApplicationError("invalid_transition", {
          currentVersion: current.version,
          currentState: "reminder_already_sent",
          availableActions: ["withdraw"],
        });
      }

      const operationId = createId();
      const reminderId = createId();
      const notificationId = createId();
      await transaction.insert(operationReceipts).values({
        id: operationId,
        actorUserId,
        commandType: command,
        idempotencyKey: input.idempotencyKey,
        requestFingerprint,
        targetId: invitationId,
        resultingVersion: current.version,
        committedAt: currentTime,
        fixtureNamespace: options.fixtureNamespace,
      });
      await transaction.insert(caseInvitationReminders).values({
        id: reminderId,
        invitationId,
        invitationVersion: current.version,
        actorUserId,
        operationId,
        deliveryStatus: "pending",
        createdAt: currentTime,
        fixtureNamespace: options.fixtureNamespace,
      });
      await transaction.insert(inProductNotifications).values({
        id: notificationId,
        recipientUserId: current.intendedUserId,
        eventType: "case_invitation",
        targetId: invitationId,
        targetVersion: current.version,
        kind: "reminder",
        deepLink: `/invites/${invitationId}`,
        status: "pending",
        createdAt: currentTime,
        fixtureNamespace: options.fixtureNamespace,
      });
      return {
        kind: "created" as const,
        receipt: {
          id: operationId,
          actorUserId,
          commandType: command,
          idempotencyKey: input.idempotencyKey,
          requestFingerprint,
          targetId: invitationId,
          resultingVersion: current.version,
          committedAt: currentTime,
          fixtureNamespace: options.fixtureNamespace,
        },
        caseId: current.caseId,
        invitationVersion: current.version,
        reminderId,
        notificationId,
      };
    });

    if (outcome.kind === "expired") {
      throw new ApplicationError("expired", {
        currentVersion: outcome.version,
        currentState: "expired",
        availableActions: ["renew"],
      });
    }
    if (outcome.kind === "created") {
      const deliveryReference = {
        invitationId,
        invitationVersion: outcome.invitationVersion,
        reminderId: outcome.reminderId,
        notificationId: outcome.notificationId,
      };
      if (await reconcileReminderDelivery(deliveryReference)) {
        let deliveryStatus: ReminderDeliveryResult = "sent";
        try {
          await (options.deliverReminder?.() ?? Promise.resolve());
        } catch {
          deliveryStatus = "failed_retryable";
        }
        await reconcileReminderDelivery(deliveryReference, deliveryStatus);
      }
    }
    return {
      invitation: await getForOwner(actorUserId, outcome.caseId),
      receipt: receiptReadModel(outcome.receipt, command, outcome.kind),
    };
  }

  async function withdraw(
    actorUserId: string,
    invitationId: string,
    input: VersionedCommandInput,
  ): Promise<OwnerCommandResult> {
    validateVersionedInput(input);
    const command: InvitationCommandType = "case_invitation.withdraw";
    const requestFingerprint = fingerprint({
      invitationId,
      expectedVersion: input.expectedVersion,
    });
    const replayed = await readCommandReceiptUsing(
      options.database,
      actorUserId,
      command,
      input.idempotencyKey,
      requestFingerprint,
    );
    if (replayed) {
      const current = await readInvitation(
        options.database,
        invitationId,
        "owner",
        actorUserId,
      );
      return {
        invitation: await getForOwner(actorUserId, current.caseId),
        receipt: receiptReadModel(replayed, command, "replayed"),
      };
    }

    const outcome = await options.database.transaction(async (transaction) => {
      await lockRelationshipAuthorityForInvitationUsing(
        transaction,
        options.fixtureNamespace,
        invitationId,
      );
      await lockCaseAndRoomForInvitationUsing(transaction, invitationId);
      const current = await lockInvitationFor(
        transaction,
        invitationId,
        "owner",
        actorUserId,
      );
      const concurrentReplay = await readCommandReceiptUsing(
        transaction,
        actorUserId,
        command,
        input.idempotencyKey,
        requestFingerprint,
      );
      if (concurrentReplay) {
        return {
          kind: "replayed" as const,
          receipt: concurrentReplay,
          caseId: current.caseId,
        };
      }
      assertCurrentVersion(
        current.version,
        input.expectedVersion,
        current.status,
      );
      const currentTime = now();
      if (await applyExpiryUsing(transaction, current, currentTime)) {
        return {
          kind: "expired" as const,
          version: current.version,
          caseId: current.caseId,
          relationshipStatus: current.relationshipStatus,
        };
      }
      if (current.status !== "sent") {
        throw new ApplicationError("invalid_transition", {
          currentVersion: current.version,
          currentState: current.status,
          availableActions: [],
        });
      }

      const operationId = createId();
      await transaction.insert(operationReceipts).values({
        id: operationId,
        actorUserId,
        commandType: command,
        idempotencyKey: input.idempotencyKey,
        requestFingerprint,
        targetId: invitationId,
        resultingVersion: current.version,
        committedAt: currentTime,
        fixtureNamespace: options.fixtureNamespace,
      });
      await transaction.insert(caseInvitationWithdrawals).values({
        id: createId(),
        invitationId,
        invitationVersion: current.version,
        actorUserId,
        operationId,
        createdAt: currentTime,
        fixtureNamespace: options.fixtureNamespace,
      });
      await resolvePendingBoundCharterUsing(
        transaction,
        current.caseId,
        current.boundCharterVersionId,
        "rejected",
      );
      await transaction
        .update(caseInvitations)
        .set({ status: "withdrawn", updatedAt: currentTime })
        .where(
          and(
            eq(caseInvitations.id, invitationId),
            eq(caseInvitations.currentVersion, current.version),
            eq(caseInvitations.status, "sent"),
            eq(caseInvitations.fixtureNamespace, options.fixtureNamespace),
          ),
        );
      await transaction
        .update(caseParticipants)
        .set({
          status: "withdrawn",
          nextActionCode: "invitation_withdrawn",
          version: sql`${caseParticipants.version} + 1`,
        })
        .where(
          and(
            eq(caseParticipants.caseId, current.caseId),
            eq(caseParticipants.userId, current.intendedUserId),
            eq(caseParticipants.status, "invited"),
            eq(caseParticipants.fixtureNamespace, options.fixtureNamespace),
          ),
        );
      await transaction
        .update(repairCases)
        .set({
          status: "withdrawn",
          closedAt: currentTime,
          version: sql`${repairCases.version} + 1`,
          updatedAt: currentTime,
        })
        .where(
          and(
            eq(repairCases.id, current.caseId),
            eq(repairCases.status, "awaiting_partner"),
            eq(repairCases.fixtureNamespace, options.fixtureNamespace),
          ),
        );
      await transaction
        .update(inProductNotifications)
        .set({ status: "expired" })
        .where(
          and(
            eq(inProductNotifications.targetId, invitationId),
            eq(inProductNotifications.targetVersion, current.version),
            eq(
              inProductNotifications.fixtureNamespace,
              options.fixtureNamespace,
            ),
          ),
        );
      return {
        kind: "created" as const,
        receipt: {
          id: operationId,
          actorUserId,
          commandType: command,
          idempotencyKey: input.idempotencyKey,
          requestFingerprint,
          targetId: invitationId,
          resultingVersion: current.version,
          committedAt: currentTime,
          fixtureNamespace: options.fixtureNamespace,
        },
        caseId: current.caseId,
      };
    });

    if (outcome.kind === "expired") {
      throw new ApplicationError("expired", {
        currentVersion: outcome.version,
        currentState: "expired",
        availableActions:
          outcome.relationshipStatus === "linked" ? ["renew"] : [],
      });
    }
    return {
      invitation: await getForOwner(actorUserId, outcome.caseId),
      receipt: receiptReadModel(outcome.receipt, command, outcome.kind),
    };
  }

  async function renew(
    actorUserId: string,
    invitationId: string,
    input: RenewalInput,
  ): Promise<OwnerCommandResult> {
    const currentTime = now();
    validateRenewalInput(input, currentTime);
    const command: InvitationCommandType = "case_invitation.renew";
    const requestFingerprint = fingerprint({
      invitationId,
      expectedVersion: input.expectedVersion,
      expiresAt: input.expiresAt.toISOString(),
    });
    const replayed = await readCommandReceiptUsing(
      options.database,
      actorUserId,
      command,
      input.idempotencyKey,
      requestFingerprint,
    );
    if (replayed) {
      const current = await readInvitation(
        options.database,
        invitationId,
        "owner",
        actorUserId,
      );
      return {
        invitation: await getForOwner(actorUserId, current.caseId),
        receipt: receiptReadModel(replayed, command, "replayed"),
      };
    }

    const outcome = await options.database.transaction(async (transaction) => {
      await lockRelationshipAuthorityForInvitationUsing(
        transaction,
        options.fixtureNamespace,
        invitationId,
      );
      const { roomId } = await lockCaseAndRoomForInvitationUsing(
        transaction,
        invitationId,
      );
      let current = await lockInvitationFor(
        transaction,
        invitationId,
        "owner",
        actorUserId,
      );
      const concurrentReplay = await readCommandReceiptUsing(
        transaction,
        actorUserId,
        command,
        input.idempotencyKey,
        requestFingerprint,
      );
      if (concurrentReplay) {
        return {
          kind: "replayed" as const,
          receipt: concurrentReplay,
          caseId: current.caseId,
        };
      }
      requireLinkedInvitationAuthority(current);
      assertCurrentVersion(
        current.version,
        input.expectedVersion,
        current.status,
      );
      if (await applyExpiryUsing(transaction, current, currentTime)) {
        current = { ...current, status: "expired" };
      }
      if (current.status !== "expired" && current.status !== "withdrawn") {
        throw new ApplicationError("invalid_transition", {
          currentVersion: current.version,
          currentState: current.status,
          availableActions: [],
        });
      }

      const nextVersion = current.version + 1;
      const operationId = createId();
      const progressiveRoom = current.boundCharterVersionId !== null;
      await resolvePendingBoundCharterUsing(
        transaction,
        current.caseId,
        current.boundCharterVersionId,
        "replaced",
      );
      const nextBoundCharterVersionId = progressiveRoom ? createId() : null;
      if (nextBoundCharterVersionId) {
        const [latestCharter] = await transaction
          .select({ version: roomCharterVersions.version })
          .from(roomCharterVersions)
          .where(
            and(
              eq(roomCharterVersions.caseId, current.caseId),
              eq(
                roomCharterVersions.fixtureNamespace,
                options.fixtureNamespace,
              ),
            ),
          )
          .orderBy(desc(roomCharterVersions.version))
          .limit(1);
        const nextCharterVersion = (latestCharter?.version ?? 0) + 1;
        await transaction.insert(roomCharterVersions).values({
          id: nextBoundCharterVersionId,
          caseId: current.caseId,
          roomId,
          version: nextCharterVersion,
          policyVersion: 1,
          mode: "mention",
          triggerSet: [],
          status: "pending",
          resolutionKind: "pending_bilateral",
          proposerUserId: actorUserId,
          createdAt: currentTime,
          fixtureNamespace: options.fixtureNamespace,
        });
        await transaction.insert(roomCharterDecisions).values({
          id: createId(),
          caseId: current.caseId,
          charterVersionId: nextBoundCharterVersionId,
          charterVersion: nextCharterVersion,
          participantUserId: actorUserId,
          decision: "approve",
          createdAt: currentTime,
          fixtureNamespace: options.fixtureNamespace,
        });
      }
      await transaction.insert(operationReceipts).values({
        id: operationId,
        actorUserId,
        commandType: command,
        idempotencyKey: input.idempotencyKey,
        requestFingerprint,
        targetId: invitationId,
        resultingVersion: nextVersion,
        committedAt: currentTime,
        fixtureNamespace: options.fixtureNamespace,
      });
      await transaction.insert(caseInvitationVersions).values({
        invitationId,
        version: nextVersion,
        neutralTopic: current.neutralTopic,
        processCopyVersion,
        privacyCopyVersion,
        boundCharterVersionId: nextBoundCharterVersionId,
        expiresAt: input.expiresAt,
        createdByUserId: actorUserId,
        createdAt: currentTime,
      });
      await transaction
        .update(caseInvitations)
        .set({
          currentVersion: nextVersion,
          status: "sent",
          sentAt: currentTime,
          updatedAt: currentTime,
        })
        .where(
          and(
            eq(caseInvitations.id, invitationId),
            eq(caseInvitations.currentVersion, current.version),
            eq(caseInvitations.fixtureNamespace, options.fixtureNamespace),
          ),
        );
      await transaction
        .update(caseParticipants)
        .set({
          status: "invited",
          joinedAt: null,
          nextActionCode: "review_invitation",
          version: sql`${caseParticipants.version} + 1`,
        })
        .where(
          and(
            eq(caseParticipants.caseId, current.caseId),
            eq(caseParticipants.userId, current.intendedUserId),
            eq(caseParticipants.fixtureNamespace, options.fixtureNamespace),
          ),
        );
      await transaction
        .update(repairCases)
        .set({
          status: "awaiting_partner",
          closedAt: null,
          version: sql`${repairCases.version} + 1`,
          updatedAt: currentTime,
        })
        .where(
          and(
            eq(repairCases.id, current.caseId),
            eq(repairCases.fixtureNamespace, options.fixtureNamespace),
          ),
        );
      await transaction.insert(inProductNotifications).values({
        id: createId(),
        recipientUserId: current.intendedUserId,
        eventType: "case_invitation",
        targetId: invitationId,
        targetVersion: nextVersion,
        kind: "initial",
        deepLink: `/invites/${invitationId}`,
        status: "sent",
        createdAt: currentTime,
        fixtureNamespace: options.fixtureNamespace,
      });
      return {
        kind: "created" as const,
        receipt: {
          id: operationId,
          actorUserId,
          commandType: command,
          idempotencyKey: input.idempotencyKey,
          requestFingerprint,
          targetId: invitationId,
          resultingVersion: nextVersion,
          committedAt: currentTime,
          fixtureNamespace: options.fixtureNamespace,
        },
        caseId: current.caseId,
      };
    });

    return {
      invitation: await getForOwner(actorUserId, outcome.caseId),
      receipt: receiptReadModel(outcome.receipt, command, outcome.kind),
    };
  }

  async function resolveExpiries() {
    const due = await options.database
      .select({ id: caseInvitations.id })
      .from(caseInvitations)
      .innerJoin(
        caseInvitationVersions,
        and(
          eq(caseInvitationVersions.invitationId, caseInvitations.id),
          eq(caseInvitationVersions.version, caseInvitations.currentVersion),
        ),
      )
      .where(
        and(
          eq(caseInvitations.fixtureNamespace, options.fixtureNamespace),
          eq(caseInvitations.status, "sent"),
          sql`${caseInvitationVersions.expiresAt} <= ${now()}`,
        ),
      );
    let resolved = 0;
    for (const invitation of due) {
      if ((await expireInvitationIfNeeded(invitation.id)) === "expired") {
        resolved += 1;
      }
    }
    return { resolved };
  }

  async function listNotifications(
    actorUserId: string,
  ): Promise<readonly InvitationNotificationReadModel[]> {
    const activeInvitations = await options.database
      .select({ id: caseInvitations.id })
      .from(caseInvitations)
      .where(
        and(
          eq(caseInvitations.intendedUserId, actorUserId),
          eq(caseInvitations.status, "sent"),
          eq(caseInvitations.fixtureNamespace, options.fixtureNamespace),
        ),
      );
    for (const invitation of activeInvitations) {
      await expireInvitationIfNeeded(invitation.id);
    }
    const rows = await options.database
      .select({
        id: inProductNotifications.id,
        targetId: inProductNotifications.targetId,
        targetVersion: inProductNotifications.targetVersion,
        kind: inProductNotifications.kind,
        deepLink: inProductNotifications.deepLink,
        createdAt: inProductNotifications.createdAt,
      })
      .from(inProductNotifications)
      .innerJoin(
        caseInvitations,
        and(
          eq(caseInvitations.id, inProductNotifications.targetId),
          eq(
            caseInvitations.currentVersion,
            inProductNotifications.targetVersion,
          ),
          eq(caseInvitations.status, "sent"),
          eq(caseInvitations.fixtureNamespace, options.fixtureNamespace),
        ),
      )
      .innerJoin(
        repairCases,
        and(
          eq(repairCases.id, caseInvitations.caseId),
          eq(repairCases.fixtureNamespace, options.fixtureNamespace),
        ),
      )
      .innerJoin(
        relationships,
        and(
          eq(relationships.id, repairCases.relationshipId),
          eq(relationships.fixtureNamespace, options.fixtureNamespace),
          eq(relationships.status, "linked"),
        ),
      )
      .innerJoin(
        relationshipParticipants,
        and(
          eq(relationshipParticipants.relationshipId, relationships.id),
          eq(relationshipParticipants.userId, actorUserId),
          eq(
            relationshipParticipants.fixtureNamespace,
            options.fixtureNamespace,
          ),
          isNull(relationshipParticipants.accessEndedAt),
        ),
      )
      .where(
        and(
          eq(inProductNotifications.recipientUserId, actorUserId),
          eq(inProductNotifications.fixtureNamespace, options.fixtureNamespace),
          eq(inProductNotifications.eventType, "case_invitation"),
          eq(inProductNotifications.status, "sent"),
        ),
      )
      .orderBy(
        desc(inProductNotifications.createdAt),
        desc(inProductNotifications.kind),
        desc(inProductNotifications.id),
      );
    return rows.map((row) => ({
      id: row.id,
      eventType: "case_invitation",
      targetId: row.targetId,
      targetVersion: row.targetVersion,
      kind: row.kind,
      deepLink: row.deepLink,
      status: "sent",
      createdAt: row.createdAt.toISOString(),
    }));
  }

  return {
    decide,
    getForOwner,
    getForRecipient,
    listNotifications,
    previewForOwner: (actorUserId: string, caseId: string) =>
      readPreviewUsing(options.database, actorUserId, caseId),
    remind,
    renew,
    resolveExpiries,
    send,
    withdraw,
  };
}
