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

import { users } from "./identity";
import { privateModelRuns } from "./private";
import { operationReceipts } from "./relationship";

export const personalContextPreferenceKind = pgEnum(
  "personal_context_preference_kind",
  ["response_length", "directness", "pacing", "question_style", "support_mode"],
);

export const personalContextPreferenceValue = pgEnum(
  "personal_context_preference_value",
  [
    "concise",
    "balanced",
    "detailed",
    "gentle",
    "direct",
    "one_step_at_a_time",
    "standard",
    "space_before_suggestions",
    "exploratory",
    "practical",
    "mixed",
    "listen_first",
    "clarify_first",
    "options_first",
  ],
);

export const personalContextItemStatus = pgEnum(
  "personal_context_item_status",
  ["active", "withdrawn"],
);

export const personalContextVersionOperation = pgEnum(
  "personal_context_version_operation",
  ["create", "correct", "reactivate"],
);

export const personalContextDecisionValue = pgEnum(
  "personal_context_decision_value",
  ["create", "correct", "withdraw", "reactivate"],
);

export const personalContextItems = pgTable(
  "personal_context_items",
  {
    id: uuid("id").primaryKey(),
    ownerUserId: uuid("owner_user_id").notNull(),
    kind: personalContextPreferenceKind("kind").notNull(),
    currentVersion: bigint("current_version", { mode: "number" })
      .notNull()
      .default(1),
    currentStatus: personalContextItemStatus("current_status")
      .notNull()
      .default("active"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    withdrawnAt: timestamp("withdrawn_at", { withTimezone: true }),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    uniqueIndex("personal_context_items_owner_kind_unique").on(
      table.fixtureNamespace,
      table.ownerUserId,
      table.kind,
    ),
    uniqueIndex("personal_context_items_namespace_id_owner_unique").on(
      table.fixtureNamespace,
      table.id,
      table.ownerUserId,
    ),
    index("personal_context_items_owner_status_idx").on(
      table.fixtureNamespace,
      table.ownerUserId,
      table.currentStatus,
    ),
    foreignKey({
      columns: [table.fixtureNamespace, table.ownerUserId],
      foreignColumns: [users.fixtureNamespace, users.id],
      name: "personal_context_items_owner_namespace_fk",
    }).onDelete("restrict"),
    check(
      "personal_context_items_lifecycle_shape",
      sql`${table.currentVersion} > 0
        and (
          (${table.currentStatus} = 'active' and ${table.withdrawnAt} is null)
          or (${table.currentStatus} = 'withdrawn' and ${table.withdrawnAt} is not null)
        )`,
    ),
  ],
);

export const personalContextItemVersions = pgTable(
  "personal_context_item_versions",
  {
    itemId: uuid("item_id").notNull(),
    version: bigint("version", { mode: "number" }).notNull(),
    ownerUserId: uuid("owner_user_id").notNull(),
    kind: personalContextPreferenceKind("kind").notNull(),
    normalizedValue:
      personalContextPreferenceValue("normalized_value").notNull(),
    ownerFacingLabel: text("owner_facing_label").notNull(),
    effect: text("effect").notNull(),
    contextClass: text("context_class").notNull(),
    sensitivity: text("sensitivity").notNull(),
    purpose: text("purpose").notNull(),
    taxonomyPolicyVersion: text("taxonomy_policy_version").notNull(),
    deliveryPolicyVersion: text("delivery_policy_version").notNull(),
    contentHash: text("content_hash").notNull(),
    operation: personalContextVersionOperation("operation").notNull(),
    operationId: uuid("operation_id")
      .notNull()
      .references(() => operationReceipts.id, { onDelete: "restrict" }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.itemId, table.version] }),
    uniqueIndex("personal_context_versions_namespace_exact_owner_unique").on(
      table.fixtureNamespace,
      table.itemId,
      table.version,
      table.ownerUserId,
    ),
    uniqueIndex("personal_context_versions_operation_unique").on(
      table.operationId,
    ),
    foreignKey({
      columns: [table.fixtureNamespace, table.itemId, table.ownerUserId],
      foreignColumns: [
        personalContextItems.fixtureNamespace,
        personalContextItems.id,
        personalContextItems.ownerUserId,
      ],
      name: "personal_context_versions_item_owner_namespace_fk",
    }).onDelete("restrict"),
    check(
      "personal_context_versions_shape",
      sql`${table.version} > 0
        and (
          (${table.version} = 1 and ${table.operation} = 'create')
          or (${table.version} > 1 and ${table.operation} in ('correct', 'reactivate'))
        )
        and (
          (${table.kind} = 'response_length' and ${table.normalizedValue} in ('concise', 'balanced', 'detailed'))
          or (${table.kind} = 'directness' and ${table.normalizedValue} in ('gentle', 'balanced', 'direct'))
          or (${table.kind} = 'pacing' and ${table.normalizedValue} in ('one_step_at_a_time', 'standard', 'space_before_suggestions'))
          or (${table.kind} = 'question_style' and ${table.normalizedValue} in ('exploratory', 'practical', 'mixed'))
          or (${table.kind} = 'support_mode' and ${table.normalizedValue} in ('listen_first', 'clarify_first', 'options_first'))
        )
        and char_length(${table.ownerFacingLabel}) between 1 and 120
        and char_length(${table.effect}) between 1 and 500
        and ${table.contextClass} = 'delivery_preference'
        and ${table.sensitivity} = 'low'
        and ${table.purpose} = 'private_companion_response_presentation'
        and ${table.taxonomyPolicyVersion} = 'personal_context_taxonomy_v1'
        and ${table.deliveryPolicyVersion} = 'personal_context_delivery_v1'
        and ${table.contentHash} ~ '^[a-f0-9]{64}$'`,
    ),
  ],
);

export const personalContextDecisions = pgTable(
  "personal_context_decisions",
  {
    id: uuid("id").primaryKey(),
    itemId: uuid("item_id").notNull(),
    itemVersion: bigint("item_version", { mode: "number" }).notNull(),
    actorUserId: uuid("actor_user_id").notNull(),
    decision: personalContextDecisionValue("decision").notNull(),
    operationId: uuid("operation_id")
      .notNull()
      .references(() => operationReceipts.id, { onDelete: "restrict" }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    uniqueIndex("personal_context_decisions_operation_unique").on(
      table.operationId,
    ),
    uniqueIndex("personal_context_decisions_exact_value_unique").on(
      table.fixtureNamespace,
      table.itemId,
      table.itemVersion,
      table.decision,
    ),
    index("personal_context_decisions_owner_created_idx").on(
      table.fixtureNamespace,
      table.actorUserId,
      table.createdAt,
    ),
    foreignKey({
      columns: [
        table.fixtureNamespace,
        table.itemId,
        table.itemVersion,
        table.actorUserId,
      ],
      foreignColumns: [
        personalContextItemVersions.fixtureNamespace,
        personalContextItemVersions.itemId,
        personalContextItemVersions.version,
        personalContextItemVersions.ownerUserId,
      ],
      name: "personal_context_decisions_exact_owner_version_fk",
    }).onDelete("restrict"),
    check(
      "personal_context_decisions_version_positive",
      sql`${table.itemVersion} > 0`,
    ),
  ],
);

export const personalContextModelDependencies = pgTable(
  "personal_context_model_dependencies",
  {
    runId: uuid("run_id").notNull(),
    ownerUserId: uuid("owner_user_id").notNull(),
    itemId: uuid("item_id").notNull(),
    itemVersion: bigint("item_version", { mode: "number" }).notNull(),
    purpose: text("purpose").notNull(),
    policyVersion: text("policy_version").notNull(),
    ordinal: integer("ordinal").notNull(),
    contentHash: text("content_hash").notNull(),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.runId, table.itemId] }),
    uniqueIndex("personal_context_dependencies_run_ordinal_unique").on(
      table.runId,
      table.ordinal,
    ),
    foreignKey({
      columns: [table.fixtureNamespace, table.runId, table.ownerUserId],
      foreignColumns: [
        privateModelRuns.fixtureNamespace,
        privateModelRuns.id,
        privateModelRuns.ownerUserId,
      ],
      name: "personal_context_dependencies_run_owner_namespace_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [
        table.fixtureNamespace,
        table.itemId,
        table.itemVersion,
        table.ownerUserId,
      ],
      foreignColumns: [
        personalContextItemVersions.fixtureNamespace,
        personalContextItemVersions.itemId,
        personalContextItemVersions.version,
        personalContextItemVersions.ownerUserId,
      ],
      name: "personal_context_dependencies_exact_owner_version_fk",
    }).onDelete("restrict"),
    check(
      "personal_context_dependencies_shape",
      sql`${table.itemVersion} > 0
        and ${table.ordinal} between 0 and 4
        and ${table.purpose} = 'private_companion_response_presentation'
        and ${table.policyVersion} = 'personal_context_delivery_v1'
        and ${table.contentHash} ~ '^[a-f0-9]{64}$'`,
    ),
  ],
);
