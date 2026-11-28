import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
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

import { activityRounds, repairPlans } from "./activity";
import { caseParticipants, repairCases } from "./case";
import { users } from "./identity";
import { operationReceipts } from "./relationship";

export const privateOutcomeStatus = pgEnum("private_outcome_status", [
  "awaiting_completion_report",
  "available",
  "draft",
  "submitted",
  "skipped",
]);
export const privateOutcomeClassification = pgEnum(
  "private_outcome_classification",
  ["unclassified", "mixed", "incomplete", "negative"],
);
export const privateOutcomeAnswer = pgEnum("private_outcome_answer", [
  "yes",
  "partly",
  "no",
  "not_applicable",
  "prefer_not_to_answer",
]);
export const privateOutcomeEffect = pgEnum("private_outcome_effect", [
  "helped",
  "no_effect",
  "added_stress",
  "mixed",
  "not_applicable",
  "prefer_not_to_answer",
]);
export const repairPlanCompletionValue = pgEnum(
  "repair_plan_completion_value",
  ["completed", "not_completed", "uncertain", "prefer_not_to_answer"],
);

export const privateOutcomes = pgTable(
  "private_outcomes",
  {
    id: uuid("id").primaryKey(),
    caseId: uuid("case_id")
      .notNull()
      .references(() => repairCases.id, { onDelete: "restrict" }),
    ownerUserId: uuid("owner_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    sourceRoundId: uuid("source_round_id").references(() => activityRounds.id, {
      onDelete: "restrict",
    }),
    sourceRoundVersion: bigint("source_round_version", {
      mode: "number",
    }),
    sourcePlanId: uuid("source_plan_id").references(() => repairPlans.id, {
      onDelete: "restrict",
    }),
    sourcePlanVersion: bigint("source_plan_version", { mode: "number" }),
    promptSchemaVersion: text("prompt_schema_version").notNull(),
    currentVersion: bigint("current_version", { mode: "number" }).notNull(),
    currentStatus: privateOutcomeStatus("current_status").notNull(),
    internalClassification: privateOutcomeClassification(
      "internal_classification",
    ),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    submittedAt: timestamp("submitted_at", { withTimezone: true }),
    skippedAt: timestamp("skipped_at", { withTimezone: true }),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    uniqueIndex("private_outcomes_plan_owner_unique")
      .on(table.fixtureNamespace, table.sourcePlanId, table.ownerUserId)
      .where(sql`${table.sourcePlanId} is not null`),
    uniqueIndex("private_outcomes_no_plan_round_owner_unique")
      .on(table.fixtureNamespace, table.sourceRoundId, table.ownerUserId)
      .where(sql`${table.sourcePlanId} is null`),
    index("private_outcomes_case_owner_created_idx").on(
      table.fixtureNamespace,
      table.caseId,
      table.ownerUserId,
      table.createdAt,
      table.id,
    ),
    index("private_outcomes_owner_status_idx").on(
      table.fixtureNamespace,
      table.ownerUserId,
      table.currentStatus,
    ),
    foreignKey({
      columns: [table.caseId, table.ownerUserId],
      foreignColumns: [caseParticipants.caseId, caseParticipants.userId],
      name: "private_outcomes_participant_fk",
    }).onDelete("restrict"),
    check(
      "private_outcomes_shape",
      sql`${table.currentVersion} > 0
        and ((${table.sourceRoundId} is not null and ${table.sourceRoundVersion} > 0)
          or (${table.sourceRoundId} is null and ${table.sourceRoundVersion} is null and ${table.sourcePlanId} is not null))
        and ${table.promptSchemaVersion} = 'private_outcome_v1'
        and ((${table.sourcePlanId} is null and ${table.sourcePlanVersion} is null)
          or (${table.sourcePlanId} is not null and ${table.sourcePlanVersion} is not null and ${table.sourcePlanVersion} > 0))
        and ((${table.currentStatus} = 'submitted' and ${table.submittedAt} is not null and ${table.skippedAt} is null and ${table.internalClassification} is not null)
          or (${table.currentStatus} = 'skipped' and ${table.skippedAt} is not null and ${table.submittedAt} is null and ${table.internalClassification} = 'incomplete')
          or (${table.currentStatus} in ('awaiting_completion_report', 'available', 'draft') and ${table.submittedAt} is null and ${table.skippedAt} is null and ${table.internalClassification} is null))`,
    ),
  ],
);

export const privateOutcomeVersions = pgTable(
  "private_outcome_versions",
  {
    outcomeId: uuid("outcome_id")
      .notNull()
      .references(() => privateOutcomes.id, { onDelete: "restrict" }),
    version: bigint("version", { mode: "number" }).notNull(),
    status: privateOutcomeStatus("status").notNull(),
    feltHeard: privateOutcomeAnswer("felt_heard"),
    accurateRepresentation: privateOutcomeAnswer("accurate_representation"),
    agreementRealistic: privateOutcomeAnswer("agreement_realistic"),
    activityEffect: privateOutcomeEffect("activity_effect"),
    communicationBehavior: privateOutcomeAnswer("communication_behavior"),
    privateReflection: text("private_reflection"),
    shareableInsightDraft: text("shareable_insight_draft"),
    privateSupportRequested: boolean("private_support_requested")
      .notNull()
      .default(false),
    operationId: uuid("operation_id")
      .notNull()
      .references(() => operationReceipts.id, { onDelete: "restrict" }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.outcomeId, table.version] }),
    index("private_outcome_versions_operation_idx").on(
      table.fixtureNamespace,
      table.operationId,
    ),
    check(
      "private_outcome_versions_shape",
      sql`${table.version} > 0
        and ((${table.status} in ('draft', 'submitted')
          and ${table.feltHeard} is not null
          and ${table.accurateRepresentation} is not null
          and ${table.agreementRealistic} is not null
          and ${table.activityEffect} is not null
          and ${table.communicationBehavior} is not null
          and (${table.privateReflection} is null or char_length(${table.privateReflection}) <= 2000)
          and (${table.shareableInsightDraft} is null or char_length(${table.shareableInsightDraft}) <= 1000))
        or (${table.status} in ('awaiting_completion_report', 'available', 'skipped')
          and ${table.feltHeard} is null
          and ${table.accurateRepresentation} is null
          and ${table.agreementRealistic} is null
          and ${table.activityEffect} is null
          and ${table.communicationBehavior} is null
          and ${table.privateReflection} is null
          and ${table.shareableInsightDraft} is null
          and ${table.privateSupportRequested} = false))`,
    ),
  ],
);

export const repairPlanCompletionReports = pgTable(
  "repair_plan_completion_reports",
  {
    id: uuid("id").primaryKey(),
    outcomeId: uuid("outcome_id")
      .notNull()
      .references(() => privateOutcomes.id, { onDelete: "restrict" }),
    caseId: uuid("case_id")
      .notNull()
      .references(() => repairCases.id, { onDelete: "restrict" }),
    planId: uuid("plan_id")
      .notNull()
      .references(() => repairPlans.id, { onDelete: "restrict" }),
    ownerUserId: uuid("owner_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    currentVersion: bigint("current_version", { mode: "number" }).notNull(),
    currentValue: repairPlanCompletionValue("current_value").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    uniqueIndex("repair_plan_completion_owner_unique").on(
      table.fixtureNamespace,
      table.planId,
      table.ownerUserId,
    ),
    uniqueIndex("repair_plan_completion_outcome_unique").on(
      table.fixtureNamespace,
      table.outcomeId,
    ),
    foreignKey({
      columns: [table.caseId, table.ownerUserId],
      foreignColumns: [caseParticipants.caseId, caseParticipants.userId],
      name: "repair_plan_completion_participant_fk",
    }).onDelete("restrict"),
    check(
      "repair_plan_completion_reports_version_positive",
      sql`${table.currentVersion} > 0`,
    ),
  ],
);

export const repairPlanCompletionReportVersions = pgTable(
  "repair_plan_completion_report_versions",
  {
    reportId: uuid("report_id")
      .notNull()
      .references(() => repairPlanCompletionReports.id, {
        onDelete: "restrict",
      }),
    version: bigint("version", { mode: "number" }).notNull(),
    outcomeId: uuid("outcome_id")
      .notNull()
      .references(() => privateOutcomes.id, { onDelete: "restrict" }),
    planId: uuid("plan_id")
      .notNull()
      .references(() => repairPlans.id, { onDelete: "restrict" }),
    planVersion: bigint("plan_version", { mode: "number" }).notNull(),
    ownerUserId: uuid("owner_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    value: repairPlanCompletionValue("value").notNull(),
    operationId: uuid("operation_id")
      .notNull()
      .references(() => operationReceipts.id, { onDelete: "restrict" }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.reportId, table.version] }),
    check(
      "repair_plan_completion_report_versions_shape",
      sql`${table.version} > 0 and ${table.planVersion} > 0`,
    ),
  ],
);
