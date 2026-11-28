import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  foreignKey,
  index,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

import type { RepairPlanDraftContent } from "@/shared/contracts/repair-plan-design";
import type { ActivityCandidateReadModel } from "@/shared/contracts/room";

import { repairCases } from "./case";
import { agreementUnresolvedRecords } from "./agreement";
import { users } from "./identity";
import { operationReceipts } from "./relationship";
import {
  repairPlanDesignSessions,
  repairPlanDraftVersions,
} from "./repair-plan-design";

export const activityRoundStatus = pgEnum("activity_round_status", [
  "open",
  "awaiting_confirmation",
  "no_plan",
  "plan_active",
  "cancelled",
  "superseded_for_replacement",
]);
// Non-current values remain only so historical owner-private rows stay readable.
// New request writes admit only `select` and `decline`.
export const activityPreferenceKind = pgEnum("activity_preference_kind", [
  "select",
  "maybe",
  "decline",
  "request_alternatives",
  "skip_activity_stage",
]);
export const repairPlanStatus = pgEnum("repair_plan_status", [
  "active",
  "cancelled",
  "superseded_for_replacement",
]);

export const activityRounds = pgTable(
  "activity_rounds",
  {
    id: uuid("id").primaryKey(),
    caseId: uuid("case_id")
      .notNull()
      .references(() => repairCases.id, { onDelete: "restrict" }),
    version: bigint("version", { mode: "number" }).notNull(),
    catalogVersion: text("catalog_version").notNull(),
    candidateIds: jsonb("candidate_ids").$type<readonly string[]>().notNull(),
    sourceAgreementLatestVersion: bigint("source_agreement_latest_version", {
      mode: "number",
    }).notNull(),
    sourceAgreementActiveVersion: bigint("source_agreement_active_version", {
      mode: "number",
    }),
    sourceAgreementUnresolvedId: uuid(
      "source_agreement_unresolved_id",
    ).references(() => agreementUnresolvedRecords.id, { onDelete: "restrict" }),
    status: activityRoundStatus("status").notNull(),
    matchedCandidateId: text("matched_candidate_id"),
    planId: uuid("plan_id"),
    createdByUserId: uuid("created_by_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    uniqueIndex("activity_rounds_case_unique").on(
      table.fixtureNamespace,
      table.caseId,
    ),
    check(
      "activity_rounds_shape",
      sql`${table.version} > 0
        and ${table.sourceAgreementLatestVersion} >= 0
        and ((${table.sourceAgreementActiveVersion} is not null and ${table.sourceAgreementUnresolvedId} is null)
          or (${table.sourceAgreementActiveVersion} is null and ${table.sourceAgreementUnresolvedId} is not null))
        and char_length(${table.catalogVersion}) between 1 and 80
        and (
          (${table.status} = 'open' and ${table.matchedCandidateId} is null and ${table.planId} is null and ${table.resolvedAt} is null)
          or (${table.status} = 'awaiting_confirmation' and ${table.matchedCandidateId} is not null and ${table.planId} is null and ${table.resolvedAt} is null)
          or (${table.status} = 'no_plan' and ${table.matchedCandidateId} is null and ${table.planId} is null and ${table.resolvedAt} is not null)
          or (${table.status} = 'plan_active' and ${table.matchedCandidateId} is not null and ${table.planId} is not null and ${table.resolvedAt} is not null)
          or (${table.status} in ('cancelled', 'superseded_for_replacement') and ${table.matchedCandidateId} is not null and ${table.planId} is not null and ${table.resolvedAt} is not null)
        )`,
    ),
  ],
);

export const activityPreferences = pgTable(
  "activity_preferences",
  {
    id: uuid("id").primaryKey(),
    roundId: uuid("round_id")
      .notNull()
      .references(() => activityRounds.id, { onDelete: "restrict" }),
    roundVersion: bigint("round_version", { mode: "number" }).notNull(),
    participantUserId: uuid("participant_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    preference: activityPreferenceKind("preference").notNull(),
    candidateId: text("candidate_id"),
    operationId: uuid("operation_id")
      .notNull()
      .references(() => operationReceipts.id, { onDelete: "restrict" }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    supersededAt: timestamp("superseded_at", { withTimezone: true }),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    uniqueIndex("activity_preferences_one_current_actor_unique")
      .on(table.fixtureNamespace, table.roundId, table.participantUserId)
      .where(sql`${table.supersededAt} is null`),
    index("activity_preferences_owner_idx").on(
      table.fixtureNamespace,
      table.participantUserId,
      table.roundId,
    ),
    check(
      "activity_preferences_shape",
      sql`${table.roundVersion} > 0
        and ((${table.preference} in ('select', 'maybe') and ${table.candidateId} is not null)
          or (${table.preference} in ('decline', 'request_alternatives', 'skip_activity_stage') and ${table.candidateId} is null))
        and (${table.supersededAt} is null or ${table.supersededAt} >= ${table.createdAt})`,
    ),
  ],
);

export const activityConfirmations = pgTable(
  "activity_confirmations",
  {
    id: uuid("id").primaryKey(),
    roundId: uuid("round_id")
      .notNull()
      .references(() => activityRounds.id, { onDelete: "restrict" }),
    roundVersion: bigint("round_version", { mode: "number" }).notNull(),
    candidateId: text("candidate_id").notNull(),
    participantUserId: uuid("participant_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    operationId: uuid("operation_id")
      .notNull()
      .references(() => operationReceipts.id, { onDelete: "restrict" }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    uniqueIndex("activity_confirmations_actor_unique").on(
      table.fixtureNamespace,
      table.roundId,
      table.participantUserId,
    ),
    check(
      "activity_confirmations_version_positive",
      sql`${table.roundVersion} > 0`,
    ),
  ],
);

export const repairPlans = pgTable(
  "repair_plans",
  {
    id: uuid("id").primaryKey(),
    caseId: uuid("case_id")
      .notNull()
      .references(() => repairCases.id, { onDelete: "restrict" }),
    roundId: uuid("round_id").references(() => activityRounds.id, {
      onDelete: "restrict",
    }),
    designSessionId: uuid("design_session_id").references(
      () => repairPlanDesignSessions.id,
      { onDelete: "restrict" },
    ),
    currentVersion: bigint("current_version", { mode: "number" }).notNull(),
    currentStatus: repairPlanStatus("current_status").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    uniqueIndex("repair_plans_round_unique")
      .on(table.fixtureNamespace, table.roundId)
      .where(sql`${table.roundId} is not null`),
    uniqueIndex("repair_plans_design_session_unique")
      .on(table.fixtureNamespace, table.designSessionId)
      .where(sql`${table.designSessionId} is not null`),
    uniqueIndex("repair_plans_one_active_case_unique")
      .on(table.fixtureNamespace, table.caseId)
      .where(sql`${table.currentStatus} = 'active'`),
    index("repair_plans_case_status_idx").on(
      table.fixtureNamespace,
      table.caseId,
      table.currentStatus,
    ),
    check(
      "repair_plans_shape",
      sql`${table.currentVersion} > 0
        and ((${table.roundId} is not null and ${table.designSessionId} is null)
          or (${table.roundId} is null and ${table.designSessionId} is not null))`,
    ),
  ],
);

export const repairPlanVersions = pgTable(
  "repair_plan_versions",
  {
    planId: uuid("plan_id")
      .notNull()
      .references(() => repairPlans.id, { onDelete: "restrict" }),
    version: bigint("version", { mode: "number" }).notNull(),
    caseId: uuid("case_id")
      .notNull()
      .references(() => repairCases.id, { onDelete: "restrict" }),
    roundId: uuid("round_id").references(() => activityRounds.id, {
      onDelete: "restrict",
    }),
    roundVersion: bigint("round_version", { mode: "number" }),
    designSessionId: uuid("design_session_id").references(
      () => repairPlanDesignSessions.id,
      { onDelete: "restrict" },
    ),
    designDraftVersion: bigint("design_draft_version", { mode: "number" }),
    catalogVersion: text("catalog_version"),
    candidateId: text("candidate_id").notNull(),
    candidateSnapshot:
      jsonb("candidate_snapshot").$type<ActivityCandidateReadModel>(),
    structuredDraft: jsonb("structured_draft").$type<RepairPlanDraftContent>(),
    sharedSourceManifestDigest: text("shared_source_manifest_digest"),
    publicEffectDependencyDigest: text("public_effect_dependency_digest"),
    status: repairPlanStatus("status").notNull(),
    sharedTiming: text("shared_timing"),
    sharedLocationMode: text("shared_location_mode"),
    operationId: uuid("operation_id")
      .notNull()
      .references(() => operationReceipts.id, { onDelete: "restrict" }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.planId, table.version] }),
    index("repair_plan_versions_operation_idx").on(
      table.fixtureNamespace,
      table.operationId,
    ),
    foreignKey({
      columns: [table.designSessionId, table.designDraftVersion],
      foreignColumns: [
        repairPlanDraftVersions.sessionId,
        repairPlanDraftVersions.version,
      ],
      name: "repair_plan_versions_design_draft_fk",
    }).onDelete("restrict"),
    check(
      "repair_plan_versions_shape",
      sql`${table.version} > 0
        and char_length(${table.candidateId}) between 1 and 80
        and ((${table.roundId} is not null
            and ${table.roundVersion} > 0
            and ${table.designSessionId} is null
            and ${table.designDraftVersion} is null
            and ${table.catalogVersion} is not null
            and ${table.candidateSnapshot} is null
            and ${table.structuredDraft} is null
            and ${table.sharedSourceManifestDigest} is null
            and ${table.publicEffectDependencyDigest} is null)
          or (${table.roundId} is null
            and ${table.roundVersion} is null
            and ${table.designSessionId} is not null
            and ${table.designDraftVersion} > 0
            and ${table.catalogVersion} is null
            and jsonb_typeof(${table.candidateSnapshot}) = 'object'
            and jsonb_typeof(${table.structuredDraft}) = 'object'
            and ${table.sharedSourceManifestDigest} ~ '^[a-f0-9]{64}$'
            and ${table.publicEffectDependencyDigest} ~ '^[a-f0-9]{64}$'))`,
    ),
  ],
);
