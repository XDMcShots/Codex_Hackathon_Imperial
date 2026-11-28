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
import { relationships } from "./relationship";

export const repairCaseStatus = pgEnum("repair_case_status", [
  "private_draft",
  "awaiting_partner",
  "partner_preparing",
  "room_ready",
  "room_active",
  "paused",
  "safety_hold",
  "declined",
  "expired",
  "withdrawn",
  "closed",
]);

export const caseParticipantStatus = pgEnum("case_participant_status", [
  "invited",
  "joined",
  "preparing",
  "ready",
  "paused",
  "declined",
  "withdrawn",
  "complete",
]);

export const privateCaseReadiness = pgEnum("private_case_readiness", [
  "drafting",
  "ready_for_structure",
]);

export const structuredReflectionItemType = pgEnum(
  "structured_reflection_item_type",
  ["observation", "interpretation", "feeling", "need", "goal", "unknown"],
);

export const structuredReflectionSourceType = pgEnum(
  "structured_reflection_source_type",
  ["ai_suggested", "owner_written", "owner_correction"],
);

export const structuredReflectionConfirmationStatus = pgEnum(
  "structured_reflection_confirmation_status",
  ["proposed", "confirmed", "uncertain", "rejected"],
);

export const structuredReflectionUncertaintyLabel = pgEnum(
  "structured_reflection_uncertainty_label",
  ["direct", "tentative", "unknown"],
);

export const structuredReflectionRunStatus = pgEnum(
  "structured_reflection_run_status",
  ["validated", "withheld"],
);

export const structuredReflectionDecisionActor = pgEnum(
  "structured_reflection_decision_actor",
  ["private_ai", "owner"],
);

export const repairCases = pgTable(
  "repair_cases",
  {
    id: uuid("id").primaryKey(),
    relationshipId: uuid("relationship_id")
      .notNull()
      .references(() => relationships.id, { onDelete: "restrict" }),
    createdByUserId: uuid("created_by_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    neutralTopic: text("neutral_topic").notNull(),
    privateTitle: text("private_title"),
    incidentPromptPrivate: text("incident_prompt_private"),
    desiredOutcomePrivate: text("desired_outcome_private"),
    readiness: privateCaseReadiness("readiness").notNull().default("drafting"),
    status: repairCaseStatus("status").notNull().default("private_draft"),
    publicStatusReason: text("public_status_reason"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    closedAt: timestamp("closed_at", { withTimezone: true }),
    version: bigint("version", { mode: "number" }).notNull().default(1),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    index("repair_cases_owner_status_updated_idx").on(
      table.fixtureNamespace,
      table.createdByUserId,
      table.status,
      table.updatedAt,
    ),
    index("repair_cases_relationship_status_updated_idx").on(
      table.fixtureNamespace,
      table.relationshipId,
      table.status,
      table.updatedAt,
    ),
    uniqueIndex("repair_cases_room_scope_unique").on(
      table.fixtureNamespace,
      table.id,
      table.relationshipId,
    ),
    check(
      "repair_cases_private_title_length",
      sql`char_length(${table.privateTitle}) between 1 and 120`,
    ),
    check(
      "repair_cases_neutral_topic_length",
      sql`char_length(${table.neutralTopic}) between 1 and 120`,
    ),
    check(
      "repair_cases_incident_prompt_length",
      sql`char_length(${table.incidentPromptPrivate}) between 1 and 4000`,
    ),
    check(
      "repair_cases_desired_outcome_length",
      sql`char_length(${table.desiredOutcomePrivate}) between 1 and 1000`,
    ),
    check("repair_cases_version_positive", sql`${table.version} > 0`),
    check(
      "repair_cases_closed_shape",
      sql`(${table.status} = 'withdrawn' and ${table.closedAt} is not null)
        or (${table.status} <> 'withdrawn')`,
    ),
  ],
);

export const caseParticipants = pgTable(
  "case_participants",
  {
    caseId: uuid("case_id")
      .notNull()
      .references(() => repairCases.id, { onDelete: "restrict" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    status: caseParticipantStatus("status").notNull(),
    joinedAt: timestamp("joined_at", { withTimezone: true }),
    readyAt: timestamp("ready_at", { withTimezone: true }),
    pausedAt: timestamp("paused_at", { withTimezone: true }),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    version: bigint("version", { mode: "number" }).notNull().default(1),
    nextActionCode: text("next_action_code").notNull(),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.caseId, table.userId] }),
    index("case_participants_user_status_idx").on(
      table.fixtureNamespace,
      table.userId,
      table.status,
    ),
    check("case_participants_version_positive", sql`${table.version} > 0`),
    check(
      "case_participants_next_action_length",
      sql`char_length(${table.nextActionCode}) between 1 and 80`,
    ),
  ],
);

export const casePrivatePreparations = pgTable(
  "case_private_preparations",
  {
    caseId: uuid("case_id")
      .notNull()
      .references(() => repairCases.id, { onDelete: "restrict" }),
    ownerUserId: uuid("owner_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    privateTitle: text("private_title"),
    incidentPromptPrivate: text("incident_prompt_private"),
    desiredOutcomePrivate: text("desired_outcome_private"),
    readiness: privateCaseReadiness("readiness").notNull().default("drafting"),
    startedAt: timestamp("started_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    version: bigint("version", { mode: "number" }).notNull().default(1),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.caseId, table.ownerUserId] }),
    foreignKey({
      columns: [table.caseId, table.ownerUserId],
      foreignColumns: [caseParticipants.caseId, caseParticipants.userId],
      name: "case_private_preparations_participant_fk",
    }).onDelete("restrict"),
    index("case_private_preparations_owner_updated_idx").on(
      table.fixtureNamespace,
      table.ownerUserId,
      table.updatedAt,
    ),
    check(
      "case_private_preparations_content_shape",
      sql`(${table.startedAt} is null
          and ${table.privateTitle} is null
          and ${table.incidentPromptPrivate} is null
          and ${table.desiredOutcomePrivate} is null)
        or (${table.startedAt} is not null
          and ${table.privateTitle} is not null
          and ${table.incidentPromptPrivate} is not null
          and ${table.desiredOutcomePrivate} is not null
          and char_length(${table.privateTitle}) between 1 and 120
          and char_length(${table.incidentPromptPrivate}) between 1 and 4000
          and char_length(${table.desiredOutcomePrivate}) between 1 and 1000)`,
    ),
    check(
      "case_private_preparations_version_positive",
      sql`${table.version} > 0`,
    ),
  ],
);

export const structuredReflectionRuns = pgTable(
  "structured_reflection_runs",
  {
    id: uuid("id").primaryKey(),
    caseId: uuid("case_id")
      .notNull()
      .references(() => repairCases.id, { onDelete: "restrict" }),
    ownerUserId: uuid("owner_user_id")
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
    status: structuredReflectionRunStatus("status").notNull(),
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
    uniqueIndex("structured_reflection_runs_source_key_unique").on(
      table.fixtureNamespace,
      table.ownerUserId,
      table.caseId,
      table.sourceCaseVersion,
      table.idempotencyKey,
    ),
    uniqueIndex("structured_reflection_runs_validated_source_unique")
      .on(
        table.fixtureNamespace,
        table.ownerUserId,
        table.caseId,
        table.sourceCaseVersion,
      )
      .where(sql`${table.status} = 'validated'`),
    index("structured_reflection_runs_case_idx").on(
      table.fixtureNamespace,
      table.ownerUserId,
      table.caseId,
      table.createdAt,
    ),
    check(
      "structured_reflection_runs_source_version_positive",
      sql`${table.sourceCaseVersion} > 0`,
    ),
    check(
      "structured_reflection_runs_manifest_hash_shape",
      sql`${table.inputManifestHash} ~ '^[a-f0-9]{64}$'`,
    ),
    check(
      "structured_reflection_runs_idempotency_key_length",
      sql`char_length(${table.idempotencyKey}) between 8 and 128`,
    ),
    check(
      "structured_reflection_runs_result_shape",
      sql`(${table.status} = 'validated' and ${table.failureKind} is null and ${table.returnedModel} is not null and ${table.latencyMs} is not null)
        or (${table.status} = 'withheld' and ${table.failureKind} is not null and ${table.returnedModel} is null and ${table.latencyMs} is null)`,
    ),
  ],
);

export const structuredReflectionItems = pgTable(
  "structured_reflection_items",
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
    uniqueIndex("structured_reflection_items_case_order_unique").on(
      table.fixtureNamespace,
      table.ownerUserId,
      table.caseId,
      table.displayOrder,
    ),
    index("structured_reflection_items_case_idx").on(
      table.fixtureNamespace,
      table.ownerUserId,
      table.caseId,
      table.id,
    ),
    check(
      "structured_reflection_items_current_version_positive",
      sql`${table.currentVersion} > 0`,
    ),
    check(
      "structured_reflection_items_display_order_nonnegative",
      sql`${table.displayOrder} >= 0`,
    ),
  ],
);

export const structuredReflectionItemVersions = pgTable(
  "structured_reflection_item_versions",
  {
    itemId: uuid("item_id")
      .notNull()
      .references(() => structuredReflectionItems.id, { onDelete: "restrict" }),
    version: bigint("version", { mode: "number" }).notNull(),
    sourceEntityType: text("source_entity_type").notNull(),
    sourceEntityId: uuid("source_entity_id").notNull(),
    sourceEntityVersion: bigint("source_entity_version", {
      mode: "number",
    }).notNull(),
    itemType: structuredReflectionItemType("item_type").notNull(),
    content: text("content").notNull(),
    sourceType: structuredReflectionSourceType("source_type").notNull(),
    confirmationStatus: structuredReflectionConfirmationStatus(
      "confirmation_status",
    ).notNull(),
    uncertaintyLabel:
      structuredReflectionUncertaintyLabel("uncertainty_label").notNull(),
    modelRunId: uuid("model_run_id").references(
      () => structuredReflectionRuns.id,
      { onDelete: "restrict" },
    ),
    supersedesVersion: bigint("supersedes_version", { mode: "number" }),
    decisionActor:
      structuredReflectionDecisionActor("decision_actor").notNull(),
    createdByUserId: uuid("created_by_user_id").references(() => users.id, {
      onDelete: "restrict",
    }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.itemId, table.version] }),
    index("structured_reflection_item_versions_source_idx").on(
      table.sourceEntityType,
      table.sourceEntityId,
      table.sourceEntityVersion,
    ),
    check(
      "structured_reflection_item_versions_version_positive",
      sql`${table.version} > 0 and ${table.sourceEntityVersion} > 0`,
    ),
    check(
      "structured_reflection_item_versions_source_entity_type",
      sql`${table.sourceEntityType} = 'private_case_incident'`,
    ),
    check(
      "structured_reflection_item_versions_content_length",
      sql`char_length(${table.content}) between 1 and 1000`,
    ),
    check(
      "structured_reflection_item_versions_supersedes_shape",
      sql`(${table.version} = 1 and ${table.supersedesVersion} is null)
        or (${table.version} > 1 and ${table.supersedesVersion} = ${table.version} - 1)`,
    ),
    check(
      "structured_reflection_item_versions_actor_shape",
      sql`(${table.decisionActor} = 'private_ai' and ${table.createdByUserId} is null and ${table.sourceType} = 'ai_suggested' and ${table.confirmationStatus} = 'proposed' and ${table.modelRunId} is not null)
        or (${table.decisionActor} = 'owner' and ${table.createdByUserId} is not null and ${table.sourceType} in ('owner_written', 'owner_correction') and ${table.confirmationStatus} in ('confirmed', 'uncertain', 'rejected'))`,
    ),
  ],
);
