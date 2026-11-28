import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  foreignKey,
  index,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

import type { RepairPlanDraftContent } from "@/shared/contracts/repair-plan-design";
import type { RepairPlanSessionFit } from "@/shared/contracts/repair-plan-contextual-selection";
import type { ActivityCandidateReadModel } from "@/shared/contracts/room";

import { agreementUnresolvedRecords } from "./agreement";
import { repairCases } from "./case";
import { users } from "./identity";
import { operationReceipts, relationships } from "./relationship";
import { relationshipRooms } from "./relationship-room";

export const repairPlanDesignSessions = pgTable(
  "repair_plan_design_sessions",
  {
    id: uuid("id").primaryKey(),
    caseId: uuid("case_id")
      .notNull()
      .references(() => repairCases.id, { onDelete: "restrict" }),
    roomId: uuid("room_id")
      .notNull()
      .references(() => relationshipRooms.id, { onDelete: "restrict" }),
    relationshipId: uuid("relationship_id")
      .notNull()
      .references(() => relationships.id, { onDelete: "restrict" }),
    version: bigint("version", { mode: "number" }).notNull(),
    readinessPolicyVersion: text("readiness_policy_version").notNull(),
    sourceAgreementLatestVersion: bigint("source_agreement_latest_version", {
      mode: "number",
    }).notNull(),
    sourceAgreementActiveVersion: bigint("source_agreement_active_version", {
      mode: "number",
    }),
    sourceAgreementUnresolvedId: uuid(
      "source_agreement_unresolved_id",
    ).references(() => agreementUnresolvedRecords.id, { onDelete: "restrict" }),
    participantUserIds: jsonb("participant_user_ids")
      .$type<readonly string[]>()
      .notNull(),
    authorityFenceDigest: text("authority_fence_digest").notNull(),
    state: text("state").notNull(),
    currentCandidateSetVersion: bigint("current_candidate_set_version", {
      mode: "number",
    }),
    alternativeSetCount: bigint("alternative_set_count", { mode: "number" })
      .notNull()
      .default(0),
    currentDraftVersion: bigint("current_draft_version", { mode: "number" }),
    replacedPlanId: uuid("replaced_plan_id"),
    replacedPlanVersion: bigint("replaced_plan_version", { mode: "number" }),
    activatedPlanId: uuid("activated_plan_id"),
    createdByUserId: uuid("created_by_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    uniqueIndex("repair_plan_design_sessions_one_current_case_unique")
      .on(table.fixtureNamespace, table.caseId)
      .where(
        sql`${table.state} in ('repair_fit_open', 'ballot_open', 'overlap_resolved', 'refinement_requested', 'draft_open', 'awaiting_bilateral_confirmation')`,
      ),
    uniqueIndex("repair_plan_design_sessions_namespace_id_unique").on(
      table.fixtureNamespace,
      table.id,
    ),
    index("repair_plan_design_sessions_case_history_idx").on(
      table.fixtureNamespace,
      table.caseId,
      table.createdAt,
      table.id,
    ),
    check(
      "repair_plan_design_sessions_shape",
      sql`${table.version} > 0
        and (${table.currentCandidateSetVersion} is null or ${table.currentCandidateSetVersion} > 0)
        and ${table.alternativeSetCount} between 0 and 1
        and (${table.currentDraftVersion} is null or ${table.currentDraftVersion} > 0)
        and ((${table.replacedPlanId} is null and ${table.replacedPlanVersion} is null)
          or (${table.replacedPlanId} is not null and ${table.replacedPlanVersion} > 0))
        and ${table.sourceAgreementLatestVersion} >= 0
        and ((${table.sourceAgreementActiveVersion} is not null and ${table.sourceAgreementUnresolvedId} is null)
          or (${table.sourceAgreementActiveVersion} is null and ${table.sourceAgreementUnresolvedId} is not null))
        and ${table.readinessPolicyVersion} = 'repair_plan_design_readiness_v1'
        and jsonb_typeof(${table.participantUserIds}) = 'array'
        and jsonb_array_length(${table.participantUserIds}) = 2
        and (${table.participantUserIds} ->> 0) ~ '^[a-f0-9-]{36}$'
        and (${table.participantUserIds} ->> 1) ~ '^[a-f0-9-]{36}$'
        and (${table.participantUserIds} ->> 0) <> (${table.participantUserIds} ->> 1)
        and ${table.authorityFenceDigest} ~ '^[a-f0-9]{64}$'
        and ${table.state} in ('repair_fit_open', 'ballot_open', 'overlap_resolved', 'refinement_requested', 'draft_open', 'awaiting_bilateral_confirmation', 'activated', 'continued_without_plan', 'expired', 'invalidated')
        and ${table.expiresAt} > ${table.createdAt}
        and ${table.updatedAt} >= ${table.createdAt}
        and ((${table.state} = 'repair_fit_open' and ${table.currentCandidateSetVersion} is null and ${table.currentDraftVersion} is null and ${table.activatedPlanId} is null)
          or (${table.state} in ('ballot_open', 'overlap_resolved', 'refinement_requested') and ${table.currentCandidateSetVersion} > 0 and ${table.currentDraftVersion} is null and ${table.activatedPlanId} is null)
          or (${table.state} in ('draft_open', 'awaiting_bilateral_confirmation') and ${table.currentCandidateSetVersion} > 0 and ${table.currentDraftVersion} is not null and ${table.activatedPlanId} is null)
          or (${table.state} = 'activated' and ${table.currentCandidateSetVersion} > 0 and ${table.currentDraftVersion} is not null and ${table.activatedPlanId} is not null)
          or (${table.state} in ('continued_without_plan', 'expired', 'invalidated') and ${table.activatedPlanId} is null))
        and ((${table.state} in ('repair_fit_open', 'ballot_open', 'overlap_resolved', 'refinement_requested', 'draft_open', 'awaiting_bilateral_confirmation') and ${table.resolvedAt} is null)
          or (${table.state} in ('activated', 'continued_without_plan', 'expired', 'invalidated') and ${table.resolvedAt} is not null))`,
    ),
  ],
);

export const repairPlanDesignFitVersions = pgTable(
  "repair_plan_design_fit_versions",
  {
    id: uuid("id").primaryKey(),
    sessionId: uuid("session_id")
      .notNull()
      .references(() => repairPlanDesignSessions.id, { onDelete: "restrict" }),
    participantUserId: uuid("participant_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    version: bigint("version", { mode: "number" }).notNull(),
    purpose: text("purpose").notNull(),
    disposition: text("disposition").notNull(),
    fit: jsonb("fit").$type<RepairPlanSessionFit>(),
    publicEffectNoticeVersion: text("public_effect_notice_version").notNull(),
    operationId: uuid("operation_id")
      .notNull()
      .references(() => operationReceipts.id, { onDelete: "restrict" }),
    authorizedAt: timestamp("authorized_at", { withTimezone: true }).notNull(),
    supersededAt: timestamp("superseded_at", { withTimezone: true }),
    supersededByOperationId: uuid("superseded_by_operation_id").references(
      () => operationReceipts.id,
      { onDelete: "restrict" },
    ),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    uniqueIndex("repair_plan_design_fit_versions_one_current_owner_unique")
      .on(table.fixtureNamespace, table.sessionId, table.participantUserId)
      .where(sql`${table.supersededAt} is null`),
    uniqueIndex("repair_plan_design_fit_versions_owner_version_unique").on(
      table.fixtureNamespace,
      table.sessionId,
      table.participantUserId,
      table.version,
    ),
    index("repair_plan_design_fit_versions_owner_read_idx").on(
      table.fixtureNamespace,
      table.participantUserId,
      table.sessionId,
    ),
    check(
      "repair_plan_design_fit_versions_shape",
      sql`${table.version} > 0
        and ${table.purpose} = 'repair_plan_candidate_fit_v1'
        and ${table.publicEffectNoticeVersion} = 'repair_plan_fit_public_effect_notice_v1'
        and ${table.disposition} in ('use_fit', 'use_general_set')
        and ((${table.disposition} = 'use_fit' and jsonb_typeof(${table.fit}) = 'object')
          or (${table.disposition} = 'use_general_set' and ${table.fit} is null))
        and ((${table.supersededAt} is null and ${table.supersededByOperationId} is null)
          or (${table.supersededAt} >= ${table.authorizedAt} and ${table.supersededByOperationId} is not null))`,
    ),
  ],
);

export const repairPlanRefinementRequestVersions = pgTable(
  "repair_plan_refinement_request_versions",
  {
    id: uuid("id").primaryKey(),
    sessionId: uuid("session_id")
      .notNull()
      .references(() => repairPlanDesignSessions.id, { onDelete: "restrict" }),
    candidateSetVersion: bigint("candidate_set_version", {
      mode: "number",
    }).notNull(),
    participantUserId: uuid("participant_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    version: bigint("version", { mode: "number" }).notNull(),
    operationId: uuid("operation_id")
      .notNull()
      .references(() => operationReceipts.id, { onDelete: "restrict" }),
    requestedAt: timestamp("requested_at", { withTimezone: true }).notNull(),
    supersededAt: timestamp("superseded_at", { withTimezone: true }),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    uniqueIndex("repair_plan_refinement_requests_one_current_owner_unique")
      .on(table.fixtureNamespace, table.sessionId, table.participantUserId)
      .where(sql`${table.supersededAt} is null`),
    uniqueIndex("repair_plan_refinement_requests_owner_version_unique").on(
      table.fixtureNamespace,
      table.sessionId,
      table.participantUserId,
      table.version,
    ),
    index("repair_plan_refinement_requests_owner_read_idx").on(
      table.fixtureNamespace,
      table.participantUserId,
      table.sessionId,
    ),
    check(
      "repair_plan_refinement_request_versions_shape",
      sql`${table.version} > 0
        and ${table.candidateSetVersion} > 0
        and (${table.supersededAt} is null or ${table.supersededAt} >= ${table.requestedAt})`,
    ),
  ],
);

export const repairPlanCandidateSetVersions = pgTable(
  "repair_plan_candidate_set_versions",
  {
    sessionId: uuid("session_id")
      .notNull()
      .references(() => repairPlanDesignSessions.id, { onDelete: "restrict" }),
    version: bigint("version", { mode: "number" }).notNull(),
    candidateSourceVersion: text("catalog_version").notNull(),
    selectionRegistryVersion: text("selection_registry_version")
      .notNull()
      .default("activity_catalog_v1"),
    selectionPolicyVersion: text("selection_policy_version").notNull(),
    registryDigest: text("registry_digest"),
    policyDigest: text("policy_digest"),
    portfolioSlot: text("portfolio_slot").notNull().default("initial"),
    candidateSnapshots: jsonb("candidate_snapshots")
      .$type<readonly ActivityCandidateReadModel[]>()
      .notNull(),
    sharedSourceManifestDigest: text("shared_source_manifest_digest").notNull(),
    publicEffectDependencyDigest: text(
      "public_effect_dependency_digest",
    ).notNull(),
    selectionOutcome: text("fallback_class").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.sessionId, table.version] }),
    check(
      "repair_plan_candidate_set_versions_shape",
      sql`${table.version} > 0
        and ${table.portfolioSlot} in ('initial', 'single_alternative')
        and ((${table.selectionPolicyVersion} = 'repair_plan_fixed_catalog_selection_v1'
          and ${table.candidateSourceVersion} = 'activity_catalog_v1'
          and ${table.selectionRegistryVersion} = 'activity_catalog_v1'
          and ${table.registryDigest} is null
          and ${table.policyDigest} is null
          and ${table.portfolioSlot} = 'initial'
          and ${table.selectionOutcome} = 'reviewed_general_set'
          and jsonb_array_length(${table.candidateSnapshots}) = 3)
        or (${table.selectionPolicyVersion} = 'repair_plan_contextual_selection_v1'
          and ${table.candidateSourceVersion} in ('activity_catalog_v1', 'repair_mechanism_registry_v1')
          and ${table.selectionRegistryVersion} = 'repair_mechanism_registry_v1'
          and ${table.registryDigest} ~ '^[a-f0-9]{64}$'
          and ${table.policyDigest} ~ '^[a-f0-9]{64}$'
          and ${table.selectionOutcome} in ('reviewed_general_set', 'contextual_candidate_set')
          and jsonb_array_length(${table.candidateSnapshots}) between 2 and 3))
        and jsonb_typeof(${table.candidateSnapshots}) = 'array'
        and ${table.sharedSourceManifestDigest} ~ '^[a-f0-9]{64}$'
        and ${table.publicEffectDependencyDigest} ~ '^[a-f0-9]{64}$'`,
    ),
  ],
);

export const repairPlanBallotVersions = pgTable(
  "repair_plan_ballot_versions",
  {
    id: uuid("id").primaryKey(),
    sessionId: uuid("session_id")
      .notNull()
      .references(() => repairPlanDesignSessions.id, { onDelete: "restrict" }),
    candidateSetVersion: bigint("candidate_set_version", {
      mode: "number",
    }).notNull(),
    participantUserId: uuid("participant_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    version: bigint("version", { mode: "number" }).notNull(),
    preferredCandidateId: text("preferred_candidate_id").notNull(),
    openToCandidateId: text("open_to_candidate_id"),
    operationId: uuid("operation_id")
      .notNull()
      .references(() => operationReceipts.id, { onDelete: "restrict" }),
    submittedAt: timestamp("submitted_at", { withTimezone: true }).notNull(),
    supersededAt: timestamp("superseded_at", { withTimezone: true }),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    uniqueIndex("repair_plan_ballot_versions_one_current_owner_unique")
      .on(table.fixtureNamespace, table.sessionId, table.participantUserId)
      .where(sql`${table.supersededAt} is null`),
    uniqueIndex("repair_plan_ballot_versions_owner_version_unique").on(
      table.fixtureNamespace,
      table.sessionId,
      table.participantUserId,
      table.version,
    ),
    index("repair_plan_ballot_versions_owner_read_idx").on(
      table.fixtureNamespace,
      table.participantUserId,
      table.sessionId,
    ),
    check(
      "repair_plan_ballot_versions_shape",
      sql`${table.version} > 0
        and ${table.candidateSetVersion} > 0
        and char_length(${table.preferredCandidateId}) between 1 and 80
        and (${table.openToCandidateId} is null or (char_length(${table.openToCandidateId}) between 1 and 80 and ${table.openToCandidateId} <> ${table.preferredCandidateId}))
        and (${table.supersededAt} is null or ${table.supersededAt} >= ${table.submittedAt})`,
    ),
  ],
);

export const repairPlanOverlapResolutions = pgTable(
  "repair_plan_overlap_resolutions",
  {
    id: uuid("id").primaryKey(),
    sessionId: uuid("session_id")
      .notNull()
      .references(() => repairPlanDesignSessions.id, { onDelete: "restrict" }),
    candidateSetVersion: bigint("candidate_set_version", {
      mode: "number",
    }).notNull(),
    candidateIds: jsonb("candidate_ids").$type<readonly string[]>().notNull(),
    resolutionClass: text("resolution_class").notNull(),
    operationId: uuid("operation_id")
      .notNull()
      .references(() => operationReceipts.id, { onDelete: "restrict" }),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }).notNull(),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    uniqueIndex("repair_plan_overlap_resolutions_set_unique").on(
      table.fixtureNamespace,
      table.sessionId,
      table.candidateSetVersion,
    ),
    check(
      "repair_plan_overlap_resolutions_shape",
      sql`${table.candidateSetVersion} > 0
        and ${table.resolutionClass} in ('overlap', 'no_overlap')
        and jsonb_typeof(${table.candidateIds}) = 'array'
        and jsonb_array_length(${table.candidateIds}) <= 3
        and ((${table.resolutionClass} = 'overlap' and jsonb_array_length(${table.candidateIds}) > 0)
          or (${table.resolutionClass} = 'no_overlap' and jsonb_array_length(${table.candidateIds}) = 0))`,
    ),
  ],
);

export const repairPlanDraftVersions = pgTable(
  "repair_plan_draft_versions",
  {
    sessionId: uuid("session_id")
      .notNull()
      .references(() => repairPlanDesignSessions.id, { onDelete: "restrict" }),
    version: bigint("version", { mode: "number" }).notNull(),
    candidateSetVersion: bigint("candidate_set_version", {
      mode: "number",
    }).notNull(),
    selectedCandidateId: text("selected_candidate_id").notNull(),
    content: jsonb("content").$type<RepairPlanDraftContent>().notNull(),
    sharedSourceManifestDigest: text("shared_source_manifest_digest").notNull(),
    publicEffectDependencyDigest: text(
      "public_effect_dependency_digest",
    ).notNull(),
    operationId: uuid("operation_id")
      .notNull()
      .references(() => operationReceipts.id, { onDelete: "restrict" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.sessionId, table.version] }),
    index("repair_plan_draft_versions_session_idx").on(
      table.fixtureNamespace,
      table.sessionId,
      table.version,
    ),
    check(
      "repair_plan_draft_versions_shape",
      sql`${table.version} > 0
        and ${table.candidateSetVersion} > 0
        and char_length(${table.selectedCandidateId}) between 1 and 80
        and jsonb_typeof(${table.content}) = 'object'
        and ${table.sharedSourceManifestDigest} ~ '^[a-f0-9]{64}$'
        and ${table.publicEffectDependencyDigest} ~ '^[a-f0-9]{64}$'`,
    ),
  ],
);

export const repairPlanDraftConfirmations = pgTable(
  "repair_plan_draft_confirmations",
  {
    id: uuid("id").primaryKey(),
    sessionId: uuid("session_id")
      .notNull()
      .references(() => repairPlanDesignSessions.id, { onDelete: "restrict" }),
    draftVersion: bigint("draft_version", { mode: "number" }).notNull(),
    participantUserId: uuid("participant_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    operationId: uuid("operation_id")
      .notNull()
      .references(() => operationReceipts.id, { onDelete: "restrict" }),
    confirmedAt: timestamp("confirmed_at", { withTimezone: true }).notNull(),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    uniqueIndex("repair_plan_draft_confirmations_actor_unique").on(
      table.fixtureNamespace,
      table.sessionId,
      table.draftVersion,
      table.participantUserId,
    ),
    foreignKey({
      columns: [table.sessionId, table.draftVersion],
      foreignColumns: [
        repairPlanDraftVersions.sessionId,
        repairPlanDraftVersions.version,
      ],
      name: "repair_plan_draft_confirmations_draft_fk",
    }).onDelete("restrict"),
    check(
      "repair_plan_draft_confirmations_version_positive",
      sql`${table.draftVersion} > 0`,
    ),
  ],
);
