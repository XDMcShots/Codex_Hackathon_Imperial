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

import { caseParticipants, repairCases, repairCaseStatus } from "./case";
import { users } from "./identity";
import { operationReceipts } from "./relationship";

export const safetyHoldStatus = pgEnum("safety_hold_status", [
  "private_check",
  "active_hold",
  "dismissed",
  "superseded",
]);

export const safetyHoldSourceType = pgEnum("safety_hold_source_type", [
  "participant_requested",
  "private_model_check_requested",
]);

export const safetyHoldAction = pgEnum("safety_hold_action", [
  "check_opened",
  "hold_activated",
  "check_dismissed",
  "check_superseded",
]);

export const safetyHolds = pgTable(
  "safety_holds",
  {
    id: uuid("id").primaryKey(),
    caseId: uuid("case_id")
      .notNull()
      .references(() => repairCases.id, { onDelete: "restrict" }),
    ownerUserId: uuid("owner_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    currentVersion: bigint("current_version", { mode: "number" })
      .notNull()
      .default(1),
    currentStatus: safetyHoldStatus("current_status")
      .notNull()
      .default("private_check"),
    sourceType: safetyHoldSourceType("source_type").notNull(),
    sourceId: text("source_id"),
    heldFromCaseStatus: repairCaseStatus("held_from_case_status"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    activatedAt: timestamp("activated_at", { withTimezone: true }),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    foreignKey({
      columns: [table.caseId, table.ownerUserId],
      foreignColumns: [caseParticipants.caseId, caseParticipants.userId],
      name: "safety_holds_participant_fk",
    }).onDelete("restrict"),
    uniqueIndex("safety_holds_one_unresolved_owner_unique")
      .on(table.fixtureNamespace, table.caseId, table.ownerUserId)
      .where(sql`${table.currentStatus} in ('private_check', 'active_hold')`),
    uniqueIndex("safety_holds_one_active_case_unique")
      .on(table.fixtureNamespace, table.caseId)
      .where(sql`${table.currentStatus} = 'active_hold'`),
    uniqueIndex("safety_holds_private_model_source_unique")
      .on(
        table.fixtureNamespace,
        table.ownerUserId,
        table.sourceType,
        table.sourceId,
      )
      .where(sql`${table.sourceId} is not null`),
    index("safety_holds_case_status_idx").on(
      table.fixtureNamespace,
      table.caseId,
      table.currentStatus,
    ),
    check("safety_holds_version_positive", sql`${table.currentVersion} > 0`),
    check(
      "safety_holds_source_shape",
      sql`(${table.sourceType} = 'participant_requested' and ${table.sourceId} is null)
        or (${table.sourceType} = 'private_model_check_requested'
          and char_length(${table.sourceId}) between 1 and 128)`,
    ),
    check(
      "safety_holds_state_shape",
      sql`(${table.currentStatus} = 'private_check'
          and ${table.heldFromCaseStatus} is null
          and ${table.activatedAt} is null
          and ${table.resolvedAt} is null)
        or (${table.currentStatus} = 'active_hold'
          and ${table.heldFromCaseStatus} is not null
          and ${table.heldFromCaseStatus} <> 'safety_hold'
          and ${table.activatedAt} is not null
          and ${table.resolvedAt} is null)
        or (${table.currentStatus} in ('dismissed', 'superseded')
          and ${table.activatedAt} is null
          and ${table.resolvedAt} is not null)`,
    ),
  ],
);

export const safetyHoldVersions = pgTable(
  "safety_hold_versions",
  {
    holdId: uuid("hold_id")
      .notNull()
      .references(() => safetyHolds.id, { onDelete: "restrict" }),
    version: bigint("version", { mode: "number" }).notNull(),
    status: safetyHoldStatus("status").notNull(),
    action: safetyHoldAction("action").notNull(),
    actorUserId: uuid("actor_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    sourceType: safetyHoldSourceType("source_type").notNull(),
    operationId: uuid("operation_id")
      .notNull()
      .references(() => operationReceipts.id, { onDelete: "restrict" }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.holdId, table.version] }),
    index("safety_hold_versions_operation_idx").on(
      table.fixtureNamespace,
      table.operationId,
    ),
    check("safety_hold_versions_version_positive", sql`${table.version} > 0`),
  ],
);
