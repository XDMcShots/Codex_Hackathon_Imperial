import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  foreignKey,
  index,
  integer,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

import { caseParticipants, casePrivatePreparations } from "./case";
import { contextCapsuleVersions } from "./capsule";

export const caseParticipantReadinessAction = pgEnum(
  "case_participant_readiness_action",
  ["mark_ready", "return_to_preparation", "invalidate"],
);

export const caseParticipantReadiness = pgTable(
  "case_participant_readiness",
  {
    caseId: uuid("case_id").notNull(),
    ownerUserId: uuid("owner_user_id").notNull(),
    currentVersion: bigint("current_version", { mode: "number" })
      .notNull()
      .default(0),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.caseId, table.ownerUserId] }),
    foreignKey({
      columns: [table.caseId, table.ownerUserId],
      foreignColumns: [caseParticipants.caseId, caseParticipants.userId],
      name: "case_participant_readiness_participant_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [table.caseId, table.ownerUserId],
      foreignColumns: [
        casePrivatePreparations.caseId,
        casePrivatePreparations.ownerUserId,
      ],
      name: "case_participant_readiness_preparation_fk",
    }).onDelete("restrict"),
    index("case_participant_readiness_owner_idx").on(
      table.fixtureNamespace,
      table.ownerUserId,
      table.caseId,
    ),
    check(
      "case_participant_readiness_version_nonnegative",
      sql`${table.currentVersion} >= 0`,
    ),
  ],
);

export const caseParticipantReadinessVersions = pgTable(
  "case_participant_readiness_versions",
  {
    caseId: uuid("case_id").notNull(),
    ownerUserId: uuid("owner_user_id").notNull(),
    version: bigint("version", { mode: "number" }).notNull(),
    action: caseParticipantReadinessAction("action").notNull(),
    preparationVersion: bigint("preparation_version", { mode: "number" }),
    operationId: uuid("operation_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.caseId, table.ownerUserId, table.version] }),
    foreignKey({
      columns: [table.caseId, table.ownerUserId],
      foreignColumns: [
        caseParticipantReadiness.caseId,
        caseParticipantReadiness.ownerUserId,
      ],
      name: "case_participant_readiness_versions_stable_fk",
    }).onDelete("restrict"),
    uniqueIndex("case_participant_readiness_versions_operation_unique").on(
      table.fixtureNamespace,
      table.operationId,
    ),
    check(
      "case_participant_readiness_versions_shape",
      sql`${table.version} > 0 and (
        (${table.action} = 'mark_ready' and ${table.preparationVersion} > 0)
        or (${table.action} in ('return_to_preparation', 'invalidate') and ${table.preparationVersion} is null)
      )`,
    ),
  ],
);

export const caseParticipantReadinessCapsules = pgTable(
  "case_participant_readiness_capsules",
  {
    caseId: uuid("case_id").notNull(),
    ownerUserId: uuid("owner_user_id").notNull(),
    readinessVersion: bigint("readiness_version", { mode: "number" }).notNull(),
    ordinal: integer("ordinal").notNull(),
    capsuleId: uuid("capsule_id").notNull(),
    capsuleVersion: bigint("capsule_version", { mode: "number" }).notNull(),
  },
  (table) => [
    primaryKey({
      columns: [
        table.caseId,
        table.ownerUserId,
        table.readinessVersion,
        table.ordinal,
      ],
    }),
    foreignKey({
      columns: [table.caseId, table.ownerUserId, table.readinessVersion],
      foreignColumns: [
        caseParticipantReadinessVersions.caseId,
        caseParticipantReadinessVersions.ownerUserId,
        caseParticipantReadinessVersions.version,
      ],
      name: "case_participant_readiness_capsules_readiness_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [table.capsuleId, table.capsuleVersion],
      foreignColumns: [
        contextCapsuleVersions.capsuleId,
        contextCapsuleVersions.version,
      ],
      name: "case_participant_readiness_capsules_capsule_version_fk",
    }).onDelete("restrict"),
    uniqueIndex("case_participant_readiness_capsules_exact_unique").on(
      table.caseId,
      table.ownerUserId,
      table.readinessVersion,
      table.capsuleId,
    ),
    check(
      "case_participant_readiness_capsules_positive",
      sql`${table.readinessVersion} > 0 and ${table.capsuleVersion} > 0 and ${table.ordinal} >= 0`,
    ),
  ],
);
