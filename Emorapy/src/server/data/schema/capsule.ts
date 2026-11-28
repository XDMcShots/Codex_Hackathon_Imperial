import { sql } from "drizzle-orm";
import {
  bigint,
  bigserial,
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

import { repairCases, structuredReflectionItemVersions } from "./case";
import { users } from "./identity";

export const capsuleClaimType = pgEnum("capsule_claim_type", [
  "observation",
  "perspective",
  "feeling",
  "need",
  "boundary",
  "request",
  "constraint",
  "unknown",
]);

export const capsuleAudience = pgEnum("capsule_audience", [
  "case_participants",
]);
export const capsulePurpose = pgEnum("capsule_purpose", [
  "repair_conversation",
]);
export const capsuleVisibilityScope = pgEnum("capsule_visibility_scope", [
  "current_case",
]);
export const capsuleDuration = pgEnum("capsule_duration", [
  "until_case_closure",
]);
export const capsuleAuthorType = pgEnum("capsule_author_type", [
  "private_ai",
  "owner",
]);
export const capsuleVersionInitialStatus = pgEnum(
  "capsule_version_initial_status",
  ["proposed_for_share"],
);
export const capsuleRunStatus = pgEnum("capsule_run_status", [
  "validated",
  "withheld",
]);
export const capsuleDecision = pgEnum("capsule_decision", [
  "source_approve",
  "reject",
  "withdraw",
]);

export const contextCapsuleRuns = pgTable(
  "context_capsule_runs",
  {
    id: uuid("id").primaryKey(),
    sequence: bigserial("sequence", { mode: "number" }).notNull(),
    caseId: uuid("case_id")
      .notNull()
      .references(() => repairCases.id, { onDelete: "restrict" }),
    sourceUserId: uuid("source_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    sourceCaseVersion: bigint("source_case_version", {
      mode: "number",
    }).notNull(),
    taskId: text("task_id").notNull(),
    taskVersion: text("task_version").notNull(),
    promptVersion: text("prompt_version").notNull(),
    schemaVersion: text("schema_version").notNull(),
    configurationVersion: text("configuration_version").notNull(),
    idempotencyKey: text("idempotency_key").notNull(),
    inputManifestHash: text("input_manifest_hash").notNull(),
    requestedEffectHash: text("requested_effect_hash").notNull(),
    status: capsuleRunStatus("status").notNull(),
    failureKind: text("failure_kind"),
    returnedModel: text("returned_model"),
    latencyMs: bigint("latency_ms", { mode: "number" }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    completedAt: timestamp("completed_at", { withTimezone: true }).notNull(),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    uniqueIndex("context_capsule_runs_operation_key_unique").on(
      table.fixtureNamespace,
      table.sourceUserId,
      table.caseId,
      table.idempotencyKey,
    ),
    uniqueIndex("context_capsule_runs_validated_manifest_unique")
      .on(
        table.fixtureNamespace,
        table.sourceUserId,
        table.caseId,
        table.inputManifestHash,
        table.requestedEffectHash,
      )
      .where(sql`${table.status} = 'validated'`),
    index("context_capsule_runs_case_idx").on(
      table.fixtureNamespace,
      table.sourceUserId,
      table.caseId,
      table.createdAt,
    ),
    check(
      "context_capsule_runs_source_version_positive",
      sql`${table.sourceCaseVersion} > 0`,
    ),
    check(
      "context_capsule_runs_hash_shape",
      sql`${table.inputManifestHash} ~ '^[a-f0-9]{64}$' and ${table.requestedEffectHash} ~ '^[a-f0-9]{64}$'`,
    ),
    check(
      "context_capsule_runs_idempotency_key_length",
      sql`char_length(${table.idempotencyKey}) between 8 and 128`,
    ),
    check(
      "context_capsule_runs_result_shape",
      sql`(${table.status} = 'validated' and ${table.failureKind} is null and ${table.returnedModel} is not null and ${table.latencyMs} is not null)
        or (${table.status} = 'withheld' and ${table.failureKind} is not null and ${table.returnedModel} is null and ${table.latencyMs} is null)`,
    ),
  ],
);

export const contextCapsules = pgTable(
  "context_capsules",
  {
    id: uuid("id").primaryKey(),
    caseId: uuid("case_id")
      .notNull()
      .references(() => repairCases.id, { onDelete: "restrict" }),
    sourceUserId: uuid("source_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    currentVersion: bigint("current_version", { mode: "number" })
      .notNull()
      .default(1),
    displayOrder: integer("display_order").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    uniqueIndex("context_capsules_case_order_unique").on(
      table.fixtureNamespace,
      table.sourceUserId,
      table.caseId,
      table.displayOrder,
    ),
    index("context_capsules_case_idx").on(
      table.fixtureNamespace,
      table.sourceUserId,
      table.caseId,
      table.id,
    ),
    check(
      "context_capsules_current_version_positive",
      sql`${table.currentVersion} > 0`,
    ),
    check(
      "context_capsules_display_order_nonnegative",
      sql`${table.displayOrder} >= 0`,
    ),
  ],
);

export const contextCapsuleVersions = pgTable(
  "context_capsule_versions",
  {
    capsuleId: uuid("capsule_id")
      .notNull()
      .references(() => contextCapsules.id, { onDelete: "restrict" }),
    version: bigint("version", { mode: "number" }).notNull(),
    exactText: text("exact_text").notNull(),
    claimType: capsuleClaimType("claim_type").notNull(),
    audience: capsuleAudience("audience").notNull(),
    purpose: capsulePurpose("purpose").notNull(),
    visibilityScope: capsuleVisibilityScope("visibility_scope").notNull(),
    duration: capsuleDuration("duration").notNull(),
    expectedEffect: text("expected_effect").notNull(),
    initialStatus: capsuleVersionInitialStatus("initial_status")
      .notNull()
      .default("proposed_for_share"),
    authorType: capsuleAuthorType("author_type").notNull(),
    modelRunId: uuid("model_run_id").references(() => contextCapsuleRuns.id, {
      onDelete: "restrict",
    }),
    supersedesVersion: bigint("supersedes_version", { mode: "number" }),
    createdByUserId: uuid("created_by_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.capsuleId, table.version] }),
    check(
      "context_capsule_versions_version_positive",
      sql`${table.version} > 0`,
    ),
    check(
      "context_capsule_versions_text_length",
      sql`char_length(${table.exactText}) between 1 and 1500`,
    ),
    check(
      "context_capsule_versions_effect_length",
      sql`char_length(${table.expectedEffect}) between 1 and 300`,
    ),
    check(
      "context_capsule_versions_supersedes_shape",
      sql`(${table.version} = 1 and ${table.supersedesVersion} is null)
        or (${table.version} > 1 and ${table.supersedesVersion} = ${table.version} - 1)`,
    ),
    check(
      "context_capsule_versions_author_shape",
      sql`(${table.authorType} = 'private_ai' and ${table.modelRunId} is not null)
        or (${table.authorType} = 'owner' and ${table.modelRunId} is null)`,
    ),
  ],
);

export const contextCapsuleVersionSources = pgTable(
  "context_capsule_version_sources",
  {
    capsuleId: uuid("capsule_id").notNull(),
    capsuleVersion: bigint("capsule_version", { mode: "number" }).notNull(),
    ordinal: integer("ordinal").notNull(),
    structuredItemId: uuid("structured_item_id").notNull(),
    structuredItemVersion: bigint("structured_item_version", {
      mode: "number",
    }).notNull(),
  },
  (table) => [
    primaryKey({
      columns: [table.capsuleId, table.capsuleVersion, table.ordinal],
    }),
    uniqueIndex("context_capsule_version_sources_exact_unique").on(
      table.capsuleId,
      table.capsuleVersion,
      table.structuredItemId,
      table.structuredItemVersion,
    ),
    foreignKey({
      columns: [table.capsuleId, table.capsuleVersion],
      foreignColumns: [
        contextCapsuleVersions.capsuleId,
        contextCapsuleVersions.version,
      ],
      name: "context_capsule_version_sources_capsule_version_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [table.structuredItemId, table.structuredItemVersion],
      foreignColumns: [
        structuredReflectionItemVersions.itemId,
        structuredReflectionItemVersions.version,
      ],
      name: "context_capsule_version_sources_structured_item_version_fk",
    }).onDelete("restrict"),
    check(
      "context_capsule_version_sources_positive",
      sql`${table.capsuleVersion} > 0 and ${table.structuredItemVersion} > 0 and ${table.ordinal} >= 0`,
    ),
  ],
);

export const capsuleConsentRecords = pgTable(
  "capsule_consent_records",
  {
    id: uuid("id").primaryKey(),
    capsuleId: uuid("capsule_id").notNull(),
    capsuleVersion: bigint("capsule_version", { mode: "number" }).notNull(),
    sourceUserId: uuid("source_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    decision: capsuleDecision("decision").notNull(),
    audience: capsuleAudience("audience").notNull(),
    purpose: capsulePurpose("purpose").notNull(),
    visibilityScope: capsuleVisibilityScope("visibility_scope").notNull(),
    duration: capsuleDuration("duration").notNull(),
    expectedEffect: text("expected_effect").notNull(),
    operationId: uuid("operation_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    foreignKey({
      columns: [table.capsuleId, table.capsuleVersion],
      foreignColumns: [
        contextCapsuleVersions.capsuleId,
        contextCapsuleVersions.version,
      ],
      name: "capsule_consent_records_capsule_version_fk",
    }).onDelete("restrict"),
    uniqueIndex("capsule_consent_records_exact_decision_unique").on(
      table.fixtureNamespace,
      table.sourceUserId,
      table.capsuleId,
      table.capsuleVersion,
      table.decision,
    ),
    uniqueIndex("capsule_consent_records_operation_unique").on(
      table.fixtureNamespace,
      table.operationId,
    ),
    index("capsule_consent_records_capsule_idx").on(
      table.fixtureNamespace,
      table.sourceUserId,
      table.capsuleId,
      table.createdAt,
    ),
    check(
      "capsule_consent_records_version_positive",
      sql`${table.capsuleVersion} > 0`,
    ),
    check(
      "capsule_consent_records_effect_length",
      sql`char_length(${table.expectedEffect}) between 1 and 300`,
    ),
  ],
);
