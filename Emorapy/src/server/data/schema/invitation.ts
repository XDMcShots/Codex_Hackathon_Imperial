import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  foreignKey,
  index,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

import { repairCases } from "./case";
import { users } from "./identity";
import { roomCharterVersions } from "./room";

export const caseInvitationStatus = pgEnum("case_invitation_status", [
  "sent",
  "joined",
  "declined",
  "expired",
  "withdrawn",
]);

export const inProductNotificationStatus = pgEnum(
  "in_product_notification_status",
  [
    "pending",
    "sent",
    "failed_retryable",
    "failed_final",
    "suppressed",
    "expired",
  ],
);

export const inProductNotificationKind = pgEnum(
  "in_product_notification_kind",
  ["initial", "reminder"],
);

export const caseInvitationDecision = pgEnum("case_invitation_decision", [
  "join",
  "decline",
]);

export const caseInvitationReminderDeliveryStatus = pgEnum(
  "case_invitation_reminder_delivery_status",
  ["pending", "sent", "failed_retryable", "suppressed"],
);

export const caseInvitations = pgTable(
  "case_invitations",
  {
    id: uuid("id").primaryKey(),
    caseId: uuid("case_id")
      .notNull()
      .references(() => repairCases.id, { onDelete: "restrict" }),
    inviterUserId: uuid("inviter_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    intendedUserId: uuid("intended_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    currentVersion: bigint("current_version", { mode: "number" })
      .notNull()
      .default(1),
    status: caseInvitationStatus("status").notNull().default("sent"),
    sentAt: timestamp("sent_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    uniqueIndex("case_invitations_case_unique").on(
      table.fixtureNamespace,
      table.caseId,
    ),
    index("case_invitations_recipient_status_idx").on(
      table.fixtureNamespace,
      table.intendedUserId,
      table.status,
      table.updatedAt,
    ),
    check(
      "case_invitations_distinct_principals",
      sql`${table.inviterUserId} <> ${table.intendedUserId}`,
    ),
    check(
      "case_invitations_current_version_positive",
      sql`${table.currentVersion} > 0`,
    ),
  ],
);

export const caseInvitationVersions = pgTable(
  "case_invitation_versions",
  {
    invitationId: uuid("invitation_id")
      .notNull()
      .references(() => caseInvitations.id, { onDelete: "restrict" }),
    version: bigint("version", { mode: "number" }).notNull(),
    neutralTopic: text("neutral_topic").notNull(),
    processCopyVersion: text("process_copy_version").notNull(),
    privacyCopyVersion: text("privacy_copy_version").notNull(),
    boundCharterVersionId: uuid("bound_charter_version_id").references(
      () => roomCharterVersions.id,
      { onDelete: "restrict" },
    ),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdByUserId: uuid("created_by_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.invitationId, table.version] }),
    check(
      "case_invitation_versions_version_positive",
      sql`${table.version} > 0`,
    ),
    check(
      "case_invitation_versions_topic_length",
      sql`char_length(${table.neutralTopic}) between 1 and 120`,
    ),
    check(
      "case_invitation_versions_copy_shape",
      sql`char_length(${table.processCopyVersion}) between 1 and 80 and char_length(${table.privacyCopyVersion}) between 1 and 80`,
    ),
    check(
      "case_invitation_versions_expiry_shape",
      sql`${table.expiresAt} > ${table.createdAt}`,
    ),
  ],
);

export const caseInvitationDecisions = pgTable(
  "case_invitation_decisions",
  {
    id: uuid("id").primaryKey(),
    invitationId: uuid("invitation_id")
      .notNull()
      .references(() => caseInvitations.id, { onDelete: "restrict" }),
    invitationVersion: bigint("invitation_version", {
      mode: "number",
    }).notNull(),
    actorUserId: uuid("actor_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    decision: caseInvitationDecision("decision").notNull(),
    operationId: uuid("operation_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    uniqueIndex("case_invitation_decisions_exact_version_unique").on(
      table.fixtureNamespace,
      table.invitationId,
      table.invitationVersion,
    ),
    uniqueIndex("case_invitation_decisions_operation_unique").on(
      table.fixtureNamespace,
      table.operationId,
    ),
    foreignKey({
      columns: [table.invitationId, table.invitationVersion],
      foreignColumns: [
        caseInvitationVersions.invitationId,
        caseInvitationVersions.version,
      ],
      name: "case_invitation_decisions_exact_version_fk",
    }).onDelete("restrict"),
    check(
      "case_invitation_decisions_version_positive",
      sql`${table.invitationVersion} > 0`,
    ),
  ],
);

export const caseInvitationReminders = pgTable(
  "case_invitation_reminders",
  {
    id: uuid("id").primaryKey(),
    invitationId: uuid("invitation_id")
      .notNull()
      .references(() => caseInvitations.id, { onDelete: "restrict" }),
    invitationVersion: bigint("invitation_version", {
      mode: "number",
    }).notNull(),
    actorUserId: uuid("actor_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    operationId: uuid("operation_id").notNull(),
    deliveryStatus:
      caseInvitationReminderDeliveryStatus("delivery_status").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    uniqueIndex("case_invitation_reminders_exact_version_unique").on(
      table.fixtureNamespace,
      table.invitationId,
      table.invitationVersion,
    ),
    uniqueIndex("case_invitation_reminders_operation_unique").on(
      table.fixtureNamespace,
      table.operationId,
    ),
    foreignKey({
      columns: [table.invitationId, table.invitationVersion],
      foreignColumns: [
        caseInvitationVersions.invitationId,
        caseInvitationVersions.version,
      ],
      name: "case_invitation_reminders_exact_version_fk",
    }).onDelete("restrict"),
    check(
      "case_invitation_reminders_version_positive",
      sql`${table.invitationVersion} > 0`,
    ),
  ],
);

export const caseInvitationWithdrawals = pgTable(
  "case_invitation_withdrawals",
  {
    id: uuid("id").primaryKey(),
    invitationId: uuid("invitation_id")
      .notNull()
      .references(() => caseInvitations.id, { onDelete: "restrict" }),
    invitationVersion: bigint("invitation_version", {
      mode: "number",
    }).notNull(),
    actorUserId: uuid("actor_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    operationId: uuid("operation_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    uniqueIndex("case_invitation_withdrawals_exact_version_unique").on(
      table.fixtureNamespace,
      table.invitationId,
      table.invitationVersion,
    ),
    uniqueIndex("case_invitation_withdrawals_operation_unique").on(
      table.fixtureNamespace,
      table.operationId,
    ),
    foreignKey({
      columns: [table.invitationId, table.invitationVersion],
      foreignColumns: [
        caseInvitationVersions.invitationId,
        caseInvitationVersions.version,
      ],
      name: "case_invitation_withdrawals_exact_version_fk",
    }).onDelete("restrict"),
    check(
      "case_invitation_withdrawals_version_positive",
      sql`${table.invitationVersion} > 0`,
    ),
  ],
);

export const inProductNotifications = pgTable(
  "in_product_notifications",
  {
    id: uuid("id").primaryKey(),
    recipientUserId: uuid("recipient_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    eventType: text("event_type").notNull(),
    targetId: uuid("target_id").notNull(),
    targetVersion: bigint("target_version", { mode: "number" }).notNull(),
    kind: inProductNotificationKind("kind").notNull().default("initial"),
    deepLink: text("deep_link").notNull(),
    status: inProductNotificationStatus("status").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    uniqueIndex("in_product_notifications_logical_unique").on(
      table.fixtureNamespace,
      table.recipientUserId,
      table.eventType,
      table.targetId,
      table.targetVersion,
      table.kind,
    ),
    index("in_product_notifications_recipient_idx").on(
      table.fixtureNamespace,
      table.recipientUserId,
      table.createdAt,
    ),
    check(
      "in_product_notifications_target_version_positive",
      sql`${table.targetVersion} > 0`,
    ),
    check(
      "in_product_notifications_event_type",
      sql`${table.eventType} = 'case_invitation'`,
    ),
    check(
      "in_product_notifications_deep_link_shape",
      sql`${table.deepLink} ~ '^/invites/[0-9a-f-]{36}$'`,
    ),
  ],
);
