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

import { caseParticipants, repairCases } from "./case";
import { users } from "./identity";
import { privateOutcomes, privateOutcomeVersions } from "./outcome";
import { privateModelRuns } from "./private";
import {
  operationReceipts,
  relationshipParticipants,
  relationships,
} from "./relationship";
import { sharedMemoryAuthority } from "./shared-memory-authority";

export { sharedMemoryAuthority } from "./shared-memory-authority";

export const privateLearningProposalStatus = pgEnum(
  "private_learning_proposal_status",
  ["draft", "approved", "rejected", "invalidated"],
);
export const privateLearningRunStatus = pgEnum("private_learning_run_status", [
  "validated",
  "withheld",
]);
export const privateMemoryStatus = pgEnum("private_memory_status", [
  "active",
  "withdrawn",
  "invalidated",
]);
export const privateMemoryClaimType = pgEnum("private_memory_claim_type", [
  "observation",
  "interpretation",
  "feeling",
  "need",
  "goal",
  "unknown",
]);

export const privateLearningRuns = pgTable(
  "private_learning_runs",
  {
    id: uuid("id").primaryKey(),
    caseId: uuid("case_id")
      .notNull()
      .references(() => repairCases.id, { onDelete: "restrict" }),
    ownerUserId: uuid("owner_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    sourceOutcomeId: uuid("source_outcome_id")
      .notNull()
      .references(() => privateOutcomes.id, { onDelete: "restrict" }),
    sourceOutcomeVersion: bigint("source_outcome_version", {
      mode: "number",
    }).notNull(),
    taskId: text("task_id").notNull(),
    taskVersion: text("task_version").notNull(),
    promptVersion: text("prompt_version").notNull(),
    schemaVersion: text("schema_version").notNull(),
    idempotencyKey: text("idempotency_key").notNull(),
    inputManifestHash: text("input_manifest_hash").notNull(),
    requestedEffectHash: text("requested_effect_hash").notNull(),
    status: privateLearningRunStatus("status").notNull(),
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
    uniqueIndex("private_learning_runs_owner_key_unique").on(
      table.fixtureNamespace,
      table.ownerUserId,
      table.idempotencyKey,
    ),
    index("private_learning_runs_owner_case_idx").on(
      table.fixtureNamespace,
      table.ownerUserId,
      table.caseId,
      table.createdAt,
    ),
    foreignKey({
      columns: [table.caseId, table.ownerUserId],
      foreignColumns: [caseParticipants.caseId, caseParticipants.userId],
      name: "private_learning_runs_participant_fk",
    }).onDelete("restrict"),
    check(
      "private_learning_runs_shape",
      sql`${table.sourceOutcomeVersion} > 0
        and ${table.taskId} = 'AI-PRI-LEARNING-001'
        and ${table.inputManifestHash} ~ '^[a-f0-9]{64}$'
        and ${table.requestedEffectHash} ~ '^[a-f0-9]{64}$'
        and char_length(${table.idempotencyKey}) between 8 and 128
        and ((${table.status} = 'validated' and ${table.failureKind} is null and ${table.returnedModel} is not null and ${table.latencyMs} is not null)
          or (${table.status} = 'withheld' and ${table.failureKind} is not null and ${table.returnedModel} is null and ${table.latencyMs} is null))`,
    ),
  ],
);

export const privateLearningProposals = pgTable(
  "private_learning_proposals",
  {
    id: uuid("id").primaryKey(),
    caseId: uuid("case_id")
      .notNull()
      .references(() => repairCases.id, { onDelete: "restrict" }),
    ownerUserId: uuid("owner_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    sourceOutcomeId: uuid("source_outcome_id")
      .notNull()
      .references(() => privateOutcomes.id, { onDelete: "restrict" }),
    sourceOutcomeVersion: bigint("source_outcome_version", {
      mode: "number",
    }).notNull(),
    currentVersion: bigint("current_version", { mode: "number" }).notNull(),
    currentStatus: privateLearningProposalStatus("current_status").notNull(),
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
    uniqueIndex("private_learning_proposals_source_unique").on(
      table.fixtureNamespace,
      table.sourceOutcomeId,
    ),
    index("private_learning_proposals_owner_case_idx").on(
      table.fixtureNamespace,
      table.ownerUserId,
      table.caseId,
    ),
    foreignKey({
      columns: [table.caseId, table.ownerUserId],
      foreignColumns: [caseParticipants.caseId, caseParticipants.userId],
      name: "private_learning_proposals_participant_fk",
    }).onDelete("restrict"),
    check(
      "private_learning_proposals_shape",
      sql`${table.sourceOutcomeVersion} > 0 and ${table.currentVersion} > 0
        and ((${table.currentStatus} = 'draft' and ${table.resolvedAt} is null)
          or (${table.currentStatus} in ('approved', 'rejected', 'invalidated') and ${table.resolvedAt} is not null))`,
    ),
  ],
);

export const privateLearningProposalVersions = pgTable(
  "private_learning_proposal_versions",
  {
    proposalId: uuid("proposal_id")
      .notNull()
      .references(() => privateLearningProposals.id, {
        onDelete: "restrict",
      }),
    version: bigint("version", { mode: "number" }).notNull(),
    sourceOutcomeVersion: bigint("source_outcome_version", {
      mode: "number",
    }).notNull(),
    status: privateLearningProposalStatus("status").notNull(),
    exactText: text("exact_text").notNull(),
    claimType: privateMemoryClaimType("claim_type").notNull(),
    proposedTarget: text("proposed_target").notNull(),
    audience: text("audience").notNull(),
    purpose: text("purpose").notNull(),
    visibilityScope: text("visibility_scope").notNull(),
    duration: text("duration").notNull(),
    expectedEffect: text("expected_effect").notNull(),
    authorType: text("author_type").notNull(),
    modelRunId: uuid("model_run_id").references(() => privateLearningRuns.id, {
      onDelete: "restrict",
    }),
    operationId: uuid("operation_id")
      .notNull()
      .references(() => operationReceipts.id, { onDelete: "restrict" }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.proposalId, table.version] }),
    check(
      "private_learning_proposal_versions_shape",
      sql`${table.version} > 0
        and ${table.sourceOutcomeVersion} > 0
        and char_length(${table.exactText}) between 1 and 1500
        and ${table.proposedTarget} = 'private_profile'
        and ${table.audience} = 'self'
        and ${table.purpose} = 'future_private_support'
        and ${table.visibilityScope} = 'private_profile'
        and ${table.duration} = 'until_owner_withdraws'
        and ${table.expectedEffect} = 'May inform future owner-private reflections after approval.'
        and ((${table.authorType} = 'private_ai' and ${table.modelRunId} is not null)
          or (${table.authorType} = 'owner' and ${table.modelRunId} is null))`,
    ),
  ],
);

export const privateMemoryItems = pgTable(
  "private_memory_items",
  {
    id: uuid("id").primaryKey(),
    proposalId: uuid("proposal_id")
      .notNull()
      .references(() => privateLearningProposals.id, {
        onDelete: "restrict",
      }),
    proposalVersion: bigint("proposal_version", { mode: "number" }).notNull(),
    caseId: uuid("case_id")
      .notNull()
      .references(() => repairCases.id, { onDelete: "restrict" }),
    ownerUserId: uuid("owner_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    sourceOutcomeId: uuid("source_outcome_id")
      .notNull()
      .references(() => privateOutcomes.id, { onDelete: "restrict" }),
    sourceOutcomeVersion: bigint("source_outcome_version", {
      mode: "number",
    }).notNull(),
    currentVersion: bigint("current_version", { mode: "number" }).notNull(),
    currentStatus: privateMemoryStatus("current_status").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    withdrawnAt: timestamp("withdrawn_at", { withTimezone: true }),
    invalidatedAt: timestamp("invalidated_at", { withTimezone: true }),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    uniqueIndex("private_memory_items_proposal_unique").on(
      table.fixtureNamespace,
      table.proposalId,
    ),
    index("private_memory_items_owner_status_idx").on(
      table.fixtureNamespace,
      table.ownerUserId,
      table.currentStatus,
    ),
    foreignKey({
      columns: [table.caseId, table.ownerUserId],
      foreignColumns: [caseParticipants.caseId, caseParticipants.userId],
      name: "private_memory_items_participant_fk",
    }).onDelete("restrict"),
    check(
      "private_memory_items_shape",
      sql`${table.proposalVersion} > 0 and ${table.sourceOutcomeVersion} > 0 and ${table.currentVersion} > 0
        and ((${table.currentStatus} = 'active' and ${table.withdrawnAt} is null and ${table.invalidatedAt} is null)
          or (${table.currentStatus} = 'withdrawn' and ${table.withdrawnAt} is not null and ${table.invalidatedAt} is null)
          or (${table.currentStatus} = 'invalidated' and ${table.invalidatedAt} is not null and ${table.withdrawnAt} is null))`,
    ),
  ],
);

export const privateMemoryItemVersions = pgTable(
  "private_memory_item_versions",
  {
    itemId: uuid("item_id")
      .notNull()
      .references(() => privateMemoryItems.id, { onDelete: "restrict" }),
    version: bigint("version", { mode: "number" }).notNull(),
    proposalId: uuid("proposal_id")
      .notNull()
      .references(() => privateLearningProposals.id, {
        onDelete: "restrict",
      }),
    proposalVersion: bigint("proposal_version", { mode: "number" }).notNull(),
    sourceOutcomeVersion: bigint("source_outcome_version", {
      mode: "number",
    }).notNull(),
    status: privateMemoryStatus("status").notNull(),
    exactText: text("exact_text").notNull(),
    claimType: privateMemoryClaimType("claim_type").notNull(),
    purpose: text("purpose").notNull(),
    duration: text("duration").notNull(),
    expectedEffect: text("expected_effect").notNull(),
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
    check(
      "private_memory_item_versions_shape",
      sql`${table.version} > 0 and ${table.proposalVersion} > 0 and ${table.sourceOutcomeVersion} > 0
        and char_length(${table.exactText}) between 1 and 1500
        and ${table.purpose} = 'future_private_support'
        and ${table.duration} = 'until_owner_withdraws'
        and ${table.expectedEffect} = 'May inform future owner-private reflections after approval.'`,
    ),
  ],
);

export const privateModelMemoryDependencies = pgTable(
  "private_model_memory_dependencies",
  {
    runId: uuid("run_id")
      .notNull()
      .references(() => privateModelRuns.id, { onDelete: "restrict" }),
    itemId: uuid("item_id").notNull(),
    itemVersion: bigint("item_version", { mode: "number" }).notNull(),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.runId, table.itemId] }),
    foreignKey({
      columns: [table.itemId, table.itemVersion],
      foreignColumns: [
        privateMemoryItemVersions.itemId,
        privateMemoryItemVersions.version,
      ],
      name: "private_model_memory_dependencies_item_version_fk",
    }).onDelete("restrict"),
    check(
      "private_model_memory_dependencies_version_positive",
      sql`${table.itemVersion} > 0`,
    ),
  ],
);

export const sharedMemoryTarget = pgEnum("shared_memory_target", [
  "case_limited_perspective",
  "durable_shared_perspective",
  "durable_shared_fact",
  "durable_shared_agreement",
]);
export const sharedMemoryProposalStatus = pgEnum(
  "shared_memory_proposal_status",
  [
    "draft",
    "awaiting_partner",
    "active",
    "rejected",
    "invalidated",
    "correction_pending",
  ],
);
export const sharedMemoryDecision = pgEnum("shared_memory_decision", [
  "source_approve",
  "source_reject",
  "acknowledge",
  "dispute",
  "dispute_and_store",
  "accept",
  "decline",
]);
export const sharedMemoryItemStatus = pgEnum("shared_memory_item_status", [
  "active",
  "correction_pending",
  "withdrawn",
  "invalidated",
]);
export const sharedMemoryClaimType = pgEnum("shared_memory_claim_type", [
  "source_perspective",
  "fact",
  "agreement",
]);
export const sharedMemoryAcknowledgment = pgEnum(
  "shared_memory_acknowledgment",
  ["pending", "acknowledged", "disputed", "accepted"],
);

export const sharedMemoryProposals = pgTable(
  "shared_memory_proposals",
  {
    id: uuid("id").primaryKey(),
    caseId: uuid("case_id")
      .notNull()
      .references(() => repairCases.id, { onDelete: "restrict" }),
    relationshipId: uuid("relationship_id")
      .notNull()
      .references(() => relationships.id, { onDelete: "restrict" }),
    sourceUserId: uuid("source_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    sourceOutcomeId: uuid("source_outcome_id")
      .notNull()
      .references(() => privateOutcomes.id, { onDelete: "restrict" }),
    sourceOutcomeVersion: bigint("source_outcome_version", {
      mode: "number",
    }).notNull(),
    sourcePrivateProposalId: uuid("source_private_proposal_id")
      .notNull()
      .references(() => privateLearningProposals.id, {
        onDelete: "restrict",
      }),
    sourcePrivateProposalVersion: bigint("source_private_proposal_version", {
      mode: "number",
    }).notNull(),
    target: sharedMemoryTarget("target").notNull(),
    currentVersion: bigint("current_version", { mode: "number" }).notNull(),
    currentStatus: sharedMemoryProposalStatus("current_status").notNull(),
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
    uniqueIndex("shared_memory_proposals_private_source_unique").on(
      table.fixtureNamespace,
      table.sourcePrivateProposalId,
    ),
    index("shared_memory_proposals_case_source_idx").on(
      table.fixtureNamespace,
      table.caseId,
      table.sourceUserId,
    ),
    index("shared_memory_proposals_relationship_status_idx").on(
      table.fixtureNamespace,
      table.relationshipId,
      table.currentStatus,
    ),
    foreignKey({
      columns: [table.caseId, table.sourceUserId],
      foreignColumns: [caseParticipants.caseId, caseParticipants.userId],
      name: "shared_memory_proposals_case_participant_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [table.relationshipId, table.sourceUserId],
      foreignColumns: [
        relationshipParticipants.relationshipId,
        relationshipParticipants.userId,
      ],
      name: "shared_memory_proposals_relationship_participant_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [table.sourceOutcomeId, table.sourceOutcomeVersion],
      foreignColumns: [
        privateOutcomeVersions.outcomeId,
        privateOutcomeVersions.version,
      ],
      name: "shared_memory_proposals_outcome_version_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [
        table.sourcePrivateProposalId,
        table.sourcePrivateProposalVersion,
      ],
      foreignColumns: [
        privateLearningProposalVersions.proposalId,
        privateLearningProposalVersions.version,
      ],
      name: "shared_memory_proposals_private_proposal_version_fk",
    }).onDelete("restrict"),
    check(
      "shared_memory_proposals_shape",
      sql`${table.sourceOutcomeVersion} > 0
        and ${table.sourcePrivateProposalVersion} > 0
        and ${table.currentVersion} > 0
        and ((${table.currentStatus} in ('draft', 'awaiting_partner', 'correction_pending') and ${table.resolvedAt} is null)
          or (${table.currentStatus} in ('active', 'rejected', 'invalidated') and ${table.resolvedAt} is not null))`,
    ),
  ],
);

export const sharedMemoryProposalVersions = pgTable(
  "shared_memory_proposal_versions",
  {
    proposalId: uuid("proposal_id")
      .notNull()
      .references(() => sharedMemoryProposals.id, { onDelete: "restrict" }),
    version: bigint("version", { mode: "number" }).notNull(),
    status: sharedMemoryProposalStatus("status").notNull(),
    target: sharedMemoryTarget("target").notNull(),
    exactText: text("exact_text").notNull(),
    claimType: sharedMemoryClaimType("claim_type").notNull(),
    audience: text("audience").notNull(),
    purpose: text("purpose").notNull(),
    visibilityScope: text("visibility_scope").notNull(),
    duration: text("duration").notNull(),
    expectedEffect: text("expected_effect").notNull(),
    reviewAt: timestamp("review_at", { withTimezone: true }),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdByUserId: uuid("created_by_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    operationId: uuid("operation_id")
      .notNull()
      .references(() => operationReceipts.id, { onDelete: "restrict" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.proposalId, table.version] }),
    check(
      "shared_memory_proposal_versions_shape",
      sql`${table.version} > 0
        and char_length(${table.exactText}) between 1 and 1500
        and char_length(${table.expectedEffect}) between 1 and 300
        and ${table.expiresAt} > ${table.createdAt}
        and (
          (${table.target} = 'case_limited_perspective'
            and ${table.claimType} = 'source_perspective'
            and ${table.audience} = 'case_participants'
            and ${table.purpose} = 'repair_conversation'
            and ${table.visibilityScope} = 'current_case'
            and ${table.duration} = '30_days_or_case_end'
            and ${table.reviewAt} is null)
          or (${table.target} = 'durable_shared_perspective'
            and ${table.claimType} = 'source_perspective'
            and ${table.audience} = 'relationship_participants'
            and ${table.purpose} = 'future_relationship_support'
            and ${table.visibilityScope} = 'current_relationship'
            and ${table.duration} = '90_days'
            and ${table.reviewAt} is not null
            and ${table.expiresAt} > ${table.reviewAt})
          or (${table.target} = 'durable_shared_fact'
            and ${table.claimType} = 'fact'
            and ${table.audience} = 'relationship_participants'
            and ${table.purpose} = 'future_relationship_support'
            and ${table.visibilityScope} = 'current_relationship'
            and ${table.duration} = '90_days'
            and ${table.reviewAt} is not null
            and ${table.expiresAt} > ${table.reviewAt})
          or (${table.target} = 'durable_shared_agreement'
            and ${table.claimType} = 'agreement'
            and ${table.audience} = 'relationship_participants'
            and ${table.purpose} = 'future_relationship_support'
            and ${table.visibilityScope} = 'current_relationship'
            and ${table.duration} = '90_days'
            and ${table.reviewAt} is not null
            and ${table.expiresAt} > ${table.reviewAt})
        )`,
    ),
  ],
);

export const sharedMemoryProposalDecisions = pgTable(
  "shared_memory_proposal_decisions",
  {
    id: uuid("id").primaryKey(),
    proposalId: uuid("proposal_id").notNull(),
    proposalVersion: bigint("proposal_version", { mode: "number" }).notNull(),
    actorUserId: uuid("actor_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    decision: sharedMemoryDecision("decision").notNull(),
    operationId: uuid("operation_id")
      .notNull()
      .references(() => operationReceipts.id, { onDelete: "restrict" }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    foreignKey({
      columns: [table.proposalId, table.proposalVersion],
      foreignColumns: [
        sharedMemoryProposalVersions.proposalId,
        sharedMemoryProposalVersions.version,
      ],
      name: "shared_memory_decisions_proposal_version_fk",
    }).onDelete("restrict"),
    uniqueIndex("shared_memory_decisions_actor_version_unique").on(
      table.fixtureNamespace,
      table.proposalId,
      table.proposalVersion,
      table.actorUserId,
    ),
    check(
      "shared_memory_decisions_version_positive",
      sql`${table.proposalVersion} > 0`,
    ),
  ],
);

export const sharedMemoryItems = pgTable(
  "shared_memory_items",
  {
    id: uuid("id").primaryKey(),
    proposalId: uuid("proposal_id")
      .notNull()
      .references(() => sharedMemoryProposals.id, { onDelete: "restrict" }),
    proposalVersion: bigint("proposal_version", { mode: "number" }).notNull(),
    caseId: uuid("case_id")
      .notNull()
      .references(() => repairCases.id, { onDelete: "restrict" }),
    relationshipId: uuid("relationship_id")
      .notNull()
      .references(() => relationships.id, { onDelete: "restrict" }),
    sourceUserId: uuid("source_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    sourceOutcomeId: uuid("source_outcome_id")
      .notNull()
      .references(() => privateOutcomes.id, { onDelete: "restrict" }),
    sourceOutcomeVersion: bigint("source_outcome_version", {
      mode: "number",
    }).notNull(),
    target: sharedMemoryTarget("target").notNull(),
    currentVersion: bigint("current_version", { mode: "number" }).notNull(),
    currentStatus: sharedMemoryItemStatus("current_status").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    withdrawnAt: timestamp("withdrawn_at", { withTimezone: true }),
    invalidatedAt: timestamp("invalidated_at", { withTimezone: true }),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    uniqueIndex("shared_memory_items_proposal_unique").on(
      table.fixtureNamespace,
      table.proposalId,
    ),
    index("shared_memory_items_relationship_status_idx").on(
      table.fixtureNamespace,
      table.relationshipId,
      table.currentStatus,
      table.updatedAt,
    ),
    foreignKey({
      columns: [table.proposalId, table.proposalVersion],
      foreignColumns: [
        sharedMemoryProposalVersions.proposalId,
        sharedMemoryProposalVersions.version,
      ],
      name: "shared_memory_items_proposal_version_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [table.sourceOutcomeId, table.sourceOutcomeVersion],
      foreignColumns: [
        privateOutcomeVersions.outcomeId,
        privateOutcomeVersions.version,
      ],
      name: "shared_memory_items_outcome_version_fk",
    }).onDelete("restrict"),
    check(
      "shared_memory_items_shape",
      sql`${table.proposalVersion} > 0
        and ${table.sourceOutcomeVersion} > 0
        and ${table.currentVersion} > 0
        and ((${table.currentStatus} in ('active', 'correction_pending') and ${table.withdrawnAt} is null and ${table.invalidatedAt} is null)
          or (${table.currentStatus} = 'withdrawn' and ${table.withdrawnAt} is not null and ${table.invalidatedAt} is null)
          or (${table.currentStatus} = 'invalidated' and ${table.invalidatedAt} is not null and ${table.withdrawnAt} is null))`,
    ),
  ],
);

export const sharedMemoryItemVersions = pgTable(
  "shared_memory_item_versions",
  {
    itemId: uuid("item_id")
      .notNull()
      .references(() => sharedMemoryItems.id, { onDelete: "restrict" }),
    version: bigint("version", { mode: "number" }).notNull(),
    proposalId: uuid("proposal_id").notNull(),
    proposalVersion: bigint("proposal_version", { mode: "number" }).notNull(),
    status: sharedMemoryItemStatus("status").notNull(),
    target: sharedMemoryTarget("target").notNull(),
    authority: sharedMemoryAuthority("authority").notNull(),
    acknowledgment: sharedMemoryAcknowledgment("acknowledgment").notNull(),
    exactText: text("exact_text").notNull(),
    claimType: sharedMemoryClaimType("claim_type").notNull(),
    audience: text("audience").notNull(),
    purpose: text("purpose").notNull(),
    visibilityScope: text("visibility_scope").notNull(),
    duration: text("duration").notNull(),
    expectedEffect: text("expected_effect").notNull(),
    reviewAt: timestamp("review_at", { withTimezone: true }),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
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
    foreignKey({
      columns: [table.proposalId, table.proposalVersion],
      foreignColumns: [
        sharedMemoryProposalVersions.proposalId,
        sharedMemoryProposalVersions.version,
      ],
      name: "shared_memory_item_versions_proposal_version_fk",
    }).onDelete("restrict"),
    check(
      "shared_memory_item_versions_shape",
      sql`${table.version} > 0
        and ${table.proposalVersion} > 0
        and char_length(${table.exactText}) between 1 and 1500
        and char_length(${table.expectedEffect}) between 1 and 300
        and ${table.expiresAt} > ${table.createdAt}`,
    ),
  ],
);
