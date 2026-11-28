import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

import type {
  LivingMemoryConsumer,
  LivingMemoryProjectionSnapshot,
  LivingMemoryPurpose,
} from "@/shared/contracts/living-memory";

import { users } from "./identity";
import { privateMessages, privateModelRuns } from "./private";
import {
  operationReceipts,
  relationshipParticipants,
  relationships,
} from "./relationship";
import { sharedLivingMemoryRuns } from "./living-memory-shared-run";

export const memoryProcessingAuthorityState = pgEnum(
  "memory_processing_authority_state",
  ["granted", "withdrawn"],
);
export const memoryProcessingAuthorityDecision = pgEnum(
  "memory_processing_authority_decision",
  ["grant", "withdraw", "regrant"],
);
export const livingMemoryScope = pgEnum("living_memory_scope", [
  "owner_private",
  "relationship",
]);
export const livingMemoryState = pgEnum("living_memory_state", [
  "provisional",
  "active",
  "rejected",
  "withdrawn",
  "invalidated",
  "expired",
]);
export const livingMemoryVersionOriginKind = pgEnum(
  "living_memory_version_origin_kind",
  ["owner_direct", "private_model_extracted", "shared_model_extracted"],
);
export const livingMemoryTimeHorizon = pgEnum("living_memory_time_horizon", [
  "episodic",
  "semantic",
]);
export const livingMemoryClass = pgEnum("living_memory_class", [
  "communication_preference",
  "support_preference",
  "value",
  "goal",
  "need",
  "boundary",
  "sensitivity",
  "strength",
  "coping_strategy",
  "owner_attributed_perspective",
  "relationship_support_pattern",
  "unresolved_hypothesis",
]);
export const livingMemorySensitivity = pgEnum("living_memory_sensitivity", [
  "low",
  "moderate",
  "high",
  "restricted",
]);
export const livingMemoryAssertionAuthority = pgEnum(
  "living_memory_assertion_authority",
  [
    "owner_self_statement",
    "owner_attributed_perspective",
    "provisional_inference",
    "shared_visible_observation",
    "bilateral_shared_fact",
    "bilateral_shared_agreement",
  ],
);
export const livingMemoryProviderExposure = pgEnum(
  "living_memory_provider_exposure",
  ["eligible", "withheld"],
);
export const livingMemoryVersionOperation = pgEnum(
  "living_memory_version_operation",
  [
    "create",
    "correct",
    "promote",
    "reject",
    "withdraw",
    "invalidate",
    "expire",
  ],
);
export const livingMemorySourceKind = pgEnum("living_memory_source_kind", [
  "owner_entry",
  "private_message",
  "room_message",
  "legacy_personal_context",
  "legacy_private_memory",
  "legacy_shared_memory",
  "context_capsule",
]);
export const livingMemoryDependencyRole = pgEnum(
  "living_memory_dependency_role",
  ["primary_source", "corroborating_source", "owner_confirmation"],
);
export const livingMemoryProjectionKind = pgEnum(
  "living_memory_projection_kind",
  ["personal_model", "relationship_model"],
);
export const livingMemoryProjectionState = pgEnum(
  "living_memory_projection_state",
  ["current", "stale"],
);
export const livingMemoryProjectionOperation = pgEnum(
  "living_memory_projection_operation",
  ["create", "rebuild", "mark_stale"],
);
export const livingMemoryProjectionSourceAuthority = pgEnum(
  "living_memory_projection_source_authority",
  [
    "living_memory",
    "legacy_personal_context",
    "legacy_private_memory",
    "legacy_shared_memory",
  ],
);
export const livingMemoryRelationshipDecision = pgEnum(
  "living_memory_relationship_decision",
  ["accept", "decline"],
);
export const livingMemoryRelationshipResolutionOutcome = pgEnum(
  "living_memory_relationship_resolution_outcome",
  ["accepted", "declined"],
);

export const memoryProcessingAuthorities = pgTable(
  "memory_processing_authorities",
  {
    id: uuid("id").primaryKey(),
    ownerUserId: uuid("owner_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    contractVersion: text("contract_version").notNull(),
    currentVersion: bigint("current_version", { mode: "number" })
      .notNull()
      .default(1),
    currentState: memoryProcessingAuthorityState("current_state")
      .notNull()
      .default("granted"),
    grantedAt: timestamp("granted_at", { withTimezone: true }).notNull(),
    withdrawnAt: timestamp("withdrawn_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    uniqueIndex("memory_processing_authorities_owner_unique").on(
      table.fixtureNamespace,
      table.ownerUserId,
    ),
    uniqueIndex("memory_processing_authorities_exact_owner_unique").on(
      table.fixtureNamespace,
      table.id,
      table.ownerUserId,
    ),
    check(
      "memory_processing_authorities_shape",
      sql`${table.currentVersion} > 0
        and ${table.contractVersion} = 'living_memory_service_consent.v1'
        and (
          (${table.currentState} = 'granted' and ${table.withdrawnAt} is null)
          or (${table.currentState} = 'withdrawn' and ${table.withdrawnAt} is not null)
        )`,
    ),
  ],
);

export const memoryProcessingAuthorityVersions = pgTable(
  "memory_processing_authority_versions",
  {
    authorityId: uuid("authority_id").notNull(),
    version: bigint("version", { mode: "number" }).notNull(),
    ownerUserId: uuid("owner_user_id").notNull(),
    contractVersion: text("contract_version").notNull(),
    decision: memoryProcessingAuthorityDecision("decision").notNull(),
    operationId: uuid("operation_id")
      .notNull()
      .references(() => operationReceipts.id, { onDelete: "restrict" }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.authorityId, table.version] }),
    uniqueIndex("memory_processing_authority_versions_operation_unique").on(
      table.operationId,
    ),
    foreignKey({
      columns: [table.fixtureNamespace, table.authorityId, table.ownerUserId],
      foreignColumns: [
        memoryProcessingAuthorities.fixtureNamespace,
        memoryProcessingAuthorities.id,
        memoryProcessingAuthorities.ownerUserId,
      ],
      name: "memory_processing_authority_versions_exact_owner_fk",
    }).onDelete("restrict"),
    check(
      "memory_processing_authority_versions_shape",
      sql`${table.version} > 0
        and ${table.contractVersion} = 'living_memory_service_consent.v1'
        and (
          (${table.version} = 1 and ${table.decision} = 'grant')
          or (${table.version} > 1 and ${table.decision} in ('withdraw', 'regrant'))
        )`,
    ),
  ],
);

export const livingMemoryItems = pgTable(
  "living_memory_items",
  {
    id: uuid("id").primaryKey(),
    scope: livingMemoryScope("scope").notNull(),
    ownerUserId: uuid("owner_user_id").references(() => users.id, {
      onDelete: "restrict",
    }),
    subjectUserId: uuid("subject_user_id").references(() => users.id, {
      onDelete: "restrict",
    }),
    relationshipId: uuid("relationship_id").references(() => relationships.id, {
      onDelete: "restrict",
    }),
    currentVersion: bigint("current_version", { mode: "number" })
      .notNull()
      .default(1),
    currentState: livingMemoryState("current_state").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    withdrawnAt: timestamp("withdrawn_at", { withTimezone: true }),
    invalidatedAt: timestamp("invalidated_at", { withTimezone: true }),
    expiredAt: timestamp("expired_at", { withTimezone: true }),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    index("living_memory_items_owner_state_idx").on(
      table.fixtureNamespace,
      table.ownerUserId,
      table.currentState,
      table.updatedAt,
    ),
    index("living_memory_items_relationship_state_idx").on(
      table.fixtureNamespace,
      table.relationshipId,
      table.currentState,
      table.updatedAt,
    ),
    check(
      "living_memory_items_scope_shape",
      sql`(
          ${table.scope} = 'owner_private'
          and ${table.ownerUserId} is not null
          and ${table.subjectUserId} = ${table.ownerUserId}
          and ${table.relationshipId} is null
        ) or (
          ${table.scope} = 'relationship'
          and ${table.ownerUserId} is null
          and ${table.relationshipId} is not null
        )`,
    ),
    check(
      "living_memory_items_lifecycle_shape",
      sql`${table.currentVersion} > 0 and (
        (${table.currentState} in ('active', 'provisional', 'rejected') and ${table.withdrawnAt} is null and ${table.invalidatedAt} is null and ${table.expiredAt} is null)
        or (${table.currentState} = 'withdrawn' and ${table.withdrawnAt} is not null and ${table.invalidatedAt} is null and ${table.expiredAt} is null)
        or (${table.currentState} = 'invalidated' and ${table.withdrawnAt} is null and ${table.invalidatedAt} is not null and ${table.expiredAt} is null)
        or (${table.currentState} = 'expired' and ${table.withdrawnAt} is null and ${table.invalidatedAt} is null and ${table.expiredAt} is not null)
      )`,
    ),
  ],
);

export const livingMemoryLearningRunResults = pgTable(
  "living_memory_learning_run_results",
  {
    runId: uuid("run_id")
      .primaryKey()
      .references(() => privateModelRuns.id, { onDelete: "restrict" }),
    ownerUserId: uuid("owner_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    checkpointSourceMessageId: uuid("checkpoint_source_message_id")
      .notNull()
      .references(() => privateMessages.id, { onDelete: "restrict" }),
    extractionPolicyVersion: text("extraction_policy_version").notNull(),
    requestFingerprint: text("request_fingerprint").notNull(),
    outputHash: text("output_hash").notNull(),
    candidateCount: integer("candidate_count").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    foreignKey({
      columns: [table.fixtureNamespace, table.runId, table.ownerUserId],
      foreignColumns: [
        privateModelRuns.fixtureNamespace,
        privateModelRuns.id,
        privateModelRuns.ownerUserId,
      ],
      name: "living_memory_learning_results_exact_run_fk",
    }).onDelete("restrict"),
    check(
      "living_memory_learning_run_results_shape",
      sql`${table.extractionPolicyVersion} = 'living_memory_extraction.v1'
        and ${table.requestFingerprint} ~ '^[a-f0-9]{64}$'
        and ${table.outputHash} ~ '^[a-f0-9]{64}$'
        and ${table.candidateCount} between 0 and 4`,
    ),
  ],
);

export const livingMemoryLearningCandidates = pgTable(
  "living_memory_learning_candidates",
  {
    id: uuid("id").primaryKey(),
    runId: uuid("run_id")
      .notNull()
      .references(() => livingMemoryLearningRunResults.runId, {
        onDelete: "restrict",
      }),
    ownerUserId: uuid("owner_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    ordinal: integer("ordinal").notNull(),
    statement: text("statement").notNull(),
    evidenceKind: text("evidence_kind").notNull(),
    subjectKind: text("subject_kind").notNull(),
    memoryClass: livingMemoryClass("memory_class").notNull(),
    sensitivity: livingMemorySensitivity("sensitivity").notNull(),
    stability: text("stability").notNull(),
    conflictStatus: text("conflict_status").notNull(),
    confidenceBand: text("confidence_band").notNull(),
    sourceIds: jsonb("source_ids").$type<readonly string[]>().notNull(),
    sourceDiversity: integer("source_diversity").notNull(),
    decision: text("decision").notNull(),
    decisionReason: text("decision_reason").notNull(),
    resultingItemId: uuid("resulting_item_id").references(
      () => livingMemoryItems.id,
      { onDelete: "restrict" },
    ),
    contentHash: text("content_hash").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    uniqueIndex("living_memory_learning_candidates_run_ordinal_unique").on(
      table.runId,
      table.ordinal,
    ),
    index("living_memory_learning_candidates_owner_run_idx").on(
      table.fixtureNamespace,
      table.ownerUserId,
      table.runId,
      table.ordinal,
    ),
    check(
      "living_memory_learning_candidates_shape",
      sql`${table.ordinal} between 0 and 3
        and char_length(${table.statement}) between 1 and 1500
        and ${table.evidenceKind} in ('exact_owner_statement', 'inferred_pattern')
        and ${table.subjectKind} in ('owner_self', 'partner_attributed', 'relationship_dynamic')
        and ${table.stability} in ('stable', 'temporary', 'uncertain')
        and ${table.conflictStatus} in ('none', 'possible', 'known')
        and ${table.confidenceBand} in ('low', 'medium', 'high')
        and ${table.sourceDiversity} between 1 and 8
        and ${table.decision} in ('auto_active', 'provisional', 'rejected')
        and ${table.decisionReason} in ('exact_low_risk', 'owner_review_required', 'existing_class_requires_review', 'partner_or_relationship_directed', 'known_conflict', 'sensitive_candidate', 'unsupported_evidence_shape', 'duplicate_candidate', 'already_recorded')
        and ${table.contentHash} ~ '^[a-f0-9]{64}$'
        and ((${table.decision} = 'rejected' and ${table.resultingItemId} is null)
          or (${table.decision} in ('auto_active', 'provisional') and ${table.resultingItemId} is not null))`,
    ),
  ],
);

export const livingMemoryItemVersions = pgTable(
  "living_memory_item_versions",
  {
    itemId: uuid("item_id")
      .notNull()
      .references(() => livingMemoryItems.id, { onDelete: "restrict" }),
    version: bigint("version", { mode: "number" }).notNull(),
    scope: livingMemoryScope("scope").notNull(),
    ownerUserId: uuid("owner_user_id"),
    subjectUserId: uuid("subject_user_id"),
    relationshipId: uuid("relationship_id"),
    state: livingMemoryState("state").notNull(),
    statement: text("statement").notNull(),
    supportImplication: text("support_implication").notNull(),
    memoryClass: livingMemoryClass("memory_class").notNull(),
    sensitivity: livingMemorySensitivity("sensitivity").notNull(),
    assertionAuthority: livingMemoryAssertionAuthority(
      "assertion_authority",
    ).notNull(),
    timeHorizon: livingMemoryTimeHorizon("time_horizon").notNull(),
    confidencePermille: integer("confidence_permille").notNull(),
    sourceDiversity: integer("source_diversity").notNull(),
    purposes: jsonb("purposes")
      .$type<readonly LivingMemoryPurpose[]>()
      .notNull(),
    consumers: jsonb("consumers")
      .$type<readonly LivingMemoryConsumer[]>()
      .notNull(),
    providerExposure:
      livingMemoryProviderExposure("provider_exposure").notNull(),
    reviewAt: timestamp("review_at", { withTimezone: true }),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    contentHash: text("content_hash").notNull(),
    operation: livingMemoryVersionOperation("operation").notNull(),
    operationId: uuid("operation_id")
      .notNull()
      .references(() => operationReceipts.id, { onDelete: "restrict" }),
    versionOriginKind: livingMemoryVersionOriginKind(
      "version_origin_kind",
    ).notNull(),
    originPrivateModelRunId: uuid("origin_private_model_run_id").references(
      () => privateModelRuns.id,
      { onDelete: "restrict" },
    ),
    originSharedModelRunId: uuid("origin_shared_model_run_id").references(
      () => sharedLivingMemoryRuns.id,
      { onDelete: "restrict" },
    ),
    createdByUserId: uuid("created_by_user_id").references(() => users.id, {
      onDelete: "restrict",
    }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.itemId, table.version] }),
    check(
      "living_memory_item_versions_shape",
      sql`${table.version} > 0
        and char_length(${table.statement}) between 1 and 1500
        and char_length(${table.supportImplication}) between 1 and 600
        and ${table.confidencePermille} between 0 and 1000
        and ${table.sourceDiversity} between 1 and 100
        and ${table.contentHash} ~ '^[a-f0-9]{64}$'
        and (
          (${table.scope} = 'owner_private' and ${table.ownerUserId} is not null and ${table.subjectUserId} = ${table.ownerUserId} and ${table.relationshipId} is null)
          or (${table.scope} = 'relationship' and ${table.ownerUserId} is null and ${table.relationshipId} is not null)
        )
        and (
          (${table.version} = 1 and ${table.operation} = 'create')
          or (${table.version} > 1 and ${table.operation} in ('correct', 'promote', 'reject', 'withdraw', 'invalidate', 'expire'))
        )
        and (
          (${table.operation} in ('create', 'correct') and ${table.state} in ('active', 'provisional'))
          or (${table.operation} = 'promote' and ${table.state} = 'active')
          or (${table.operation} = 'reject' and ${table.state} = 'rejected')
          or (${table.operation} = 'withdraw' and ${table.state} = 'withdrawn')
          or (${table.operation} = 'invalidate' and ${table.state} = 'invalidated')
          or (${table.operation} = 'expire' and ${table.state} = 'expired')
        )
        and (
          (${table.versionOriginKind} = 'owner_direct' and ${table.createdByUserId} is not null and ${table.originPrivateModelRunId} is null and ${table.originSharedModelRunId} is null)
          or (${table.versionOriginKind} = 'private_model_extracted' and ${table.scope} = 'owner_private' and ${table.createdByUserId} is null and ${table.originPrivateModelRunId} is not null and ${table.originSharedModelRunId} is null)
          or (${table.versionOriginKind} = 'shared_model_extracted' and ${table.scope} = 'relationship' and ${table.createdByUserId} is null and ${table.originPrivateModelRunId} is null and ${table.originSharedModelRunId} is not null)
        )
        and (
          ${table.expiresAt} is null
          or ${table.operation} in ('reject', 'withdraw', 'invalidate', 'expire')
          or ${table.expiresAt} > ${table.createdAt}
        )`,
    ),
  ],
);

export const livingMemoryDependencies = pgTable(
  "living_memory_dependencies",
  {
    itemId: uuid("item_id").notNull(),
    itemVersion: bigint("item_version", { mode: "number" }).notNull(),
    sourceKind: livingMemorySourceKind("source_kind").notNull(),
    sourceId: uuid("source_id").notNull(),
    sourceVersion: bigint("source_version", { mode: "number" }).notNull(),
    sourceContentHash: text("source_content_hash").notNull(),
    sourceOwnerUserId: uuid("source_owner_user_id"),
    relationshipId: uuid("relationship_id"),
    role: livingMemoryDependencyRole("role").notNull(),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    primaryKey({
      columns: [
        table.itemId,
        table.itemVersion,
        table.sourceKind,
        table.sourceId,
        table.sourceVersion,
      ],
    }),
    index("living_memory_dependencies_source_idx").on(
      table.fixtureNamespace,
      table.sourceKind,
      table.sourceId,
      table.sourceVersion,
    ),
    foreignKey({
      columns: [table.itemId, table.itemVersion],
      foreignColumns: [
        livingMemoryItemVersions.itemId,
        livingMemoryItemVersions.version,
      ],
      name: "living_memory_dependencies_item_version_fk",
    }).onDelete("restrict"),
    check(
      "living_memory_dependencies_shape",
      sql`${table.itemVersion} > 0
        and ${table.sourceVersion} > 0
        and ${table.sourceContentHash} ~ '^[a-f0-9]{64}$'`,
    ),
  ],
);

export const livingMemoryRelationshipDecisions = pgTable(
  "living_memory_relationship_decisions",
  {
    id: uuid("id").primaryKey(),
    itemId: uuid("item_id").notNull(),
    itemVersion: bigint("item_version", { mode: "number" }).notNull(),
    relationshipId: uuid("relationship_id")
      .notNull()
      .references(() => relationships.id, { onDelete: "restrict" }),
    actorUserId: uuid("actor_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    decision: livingMemoryRelationshipDecision("decision").notNull(),
    relationshipVersion: bigint("relationship_version", {
      mode: "number",
    }).notNull(),
    participantVersion: bigint("participant_version", {
      mode: "number",
    }).notNull(),
    memoryAuthorityVersion: bigint("memory_authority_version", {
      mode: "number",
    }),
    contractVersion: text("contract_version").notNull(),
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
      columns: [table.itemId, table.itemVersion],
      foreignColumns: [
        livingMemoryItemVersions.itemId,
        livingMemoryItemVersions.version,
      ],
      name: "living_memory_relationship_decisions_item_version_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [table.relationshipId, table.actorUserId],
      foreignColumns: [
        relationshipParticipants.relationshipId,
        relationshipParticipants.userId,
      ],
      name: "living_memory_relationship_decisions_participant_fk",
    }).onDelete("restrict"),
    uniqueIndex("living_memory_relationship_decisions_operation_unique").on(
      table.operationId,
    ),
    uniqueIndex("living_memory_relationship_decisions_epoch_unique").on(
      table.fixtureNamespace,
      table.itemId,
      table.itemVersion,
      table.actorUserId,
      table.relationshipVersion,
      table.participantVersion,
      table.memoryAuthorityVersion,
    ),
    index("living_memory_relationship_decisions_item_idx").on(
      table.fixtureNamespace,
      table.itemId,
      table.itemVersion,
      table.createdAt,
    ),
    check(
      "living_memory_relationship_decisions_shape",
      sql`${table.itemVersion} > 0
        and ${table.relationshipVersion} > 0
        and ${table.participantVersion} > 0
        and ${table.contractVersion} = 'living_memory_relationship_decision.v1'
        and (
          (${table.decision} = 'accept' and ${table.memoryAuthorityVersion} is not null and ${table.memoryAuthorityVersion} > 0)
          or ${table.decision} = 'decline'
        )`,
    ),
  ],
);

export const livingMemoryRelationshipResolutions = pgTable(
  "living_memory_relationship_resolutions",
  {
    itemId: uuid("item_id").notNull(),
    proposalVersion: bigint("proposal_version", { mode: "number" }).notNull(),
    resultingVersion: bigint("resulting_version", {
      mode: "number",
    }).notNull(),
    relationshipId: uuid("relationship_id")
      .notNull()
      .references(() => relationships.id, { onDelete: "restrict" }),
    outcome: livingMemoryRelationshipResolutionOutcome("outcome").notNull(),
    operationId: uuid("operation_id")
      .notNull()
      .references(() => operationReceipts.id, { onDelete: "restrict" }),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }).notNull(),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.itemId, table.proposalVersion] }),
    foreignKey({
      columns: [table.itemId, table.proposalVersion],
      foreignColumns: [
        livingMemoryItemVersions.itemId,
        livingMemoryItemVersions.version,
      ],
      name: "living_memory_relationship_resolutions_proposal_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [table.itemId, table.resultingVersion],
      foreignColumns: [
        livingMemoryItemVersions.itemId,
        livingMemoryItemVersions.version,
      ],
      name: "living_memory_relationship_resolutions_result_fk",
    }).onDelete("restrict"),
    uniqueIndex("living_memory_relationship_resolutions_result_unique").on(
      table.itemId,
      table.resultingVersion,
    ),
    uniqueIndex("living_memory_relationship_resolutions_operation_unique").on(
      table.operationId,
    ),
    check(
      "living_memory_relationship_resolutions_shape",
      sql`${table.proposalVersion} > 0
        and ${table.resultingVersion} = ${table.proposalVersion} + 1`,
    ),
  ],
);

export const livingMemoryRelationshipResolutionDecisions = pgTable(
  "living_memory_relationship_resolution_decisions",
  {
    itemId: uuid("item_id").notNull(),
    proposalVersion: bigint("proposal_version", { mode: "number" }).notNull(),
    actorUserId: uuid("actor_user_id").notNull(),
    decisionId: uuid("decision_id")
      .notNull()
      .references(() => livingMemoryRelationshipDecisions.id, {
        onDelete: "restrict",
      }),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    primaryKey({
      columns: [table.itemId, table.proposalVersion, table.actorUserId],
    }),
    foreignKey({
      columns: [table.itemId, table.proposalVersion],
      foreignColumns: [
        livingMemoryRelationshipResolutions.itemId,
        livingMemoryRelationshipResolutions.proposalVersion,
      ],
      name: "living_memory_relationship_resolution_decisions_resolution_fk",
    }).onDelete("restrict"),
    uniqueIndex(
      "living_memory_relationship_resolution_decisions_decision_unique",
    ).on(table.decisionId),
  ],
);

export const livingMemoryProjections = pgTable(
  "living_memory_projections",
  {
    id: uuid("id").primaryKey(),
    kind: livingMemoryProjectionKind("kind").notNull(),
    ownerUserId: uuid("owner_user_id").references(() => users.id, {
      onDelete: "restrict",
    }),
    relationshipId: uuid("relationship_id").references(() => relationships.id, {
      onDelete: "restrict",
    }),
    currentVersion: bigint("current_version", { mode: "number" })
      .notNull()
      .default(1),
    currentState: livingMemoryProjectionState("current_state")
      .notNull()
      .default("current"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    uniqueIndex("living_memory_personal_projection_owner_unique")
      .on(table.fixtureNamespace, table.ownerUserId)
      .where(sql`${table.kind} = 'personal_model'`),
    uniqueIndex("living_memory_relationship_projection_unique")
      .on(table.fixtureNamespace, table.relationshipId)
      .where(sql`${table.kind} = 'relationship_model'`),
    check(
      "living_memory_projections_target_shape",
      sql`${table.currentVersion} > 0 and (
        (${table.kind} = 'personal_model' and ${table.ownerUserId} is not null and ${table.relationshipId} is null)
        or (${table.kind} = 'relationship_model' and ${table.ownerUserId} is null and ${table.relationshipId} is not null)
      )`,
    ),
  ],
);

export const livingMemoryProjectionVersions = pgTable(
  "living_memory_projection_versions",
  {
    projectionId: uuid("projection_id")
      .notNull()
      .references(() => livingMemoryProjections.id, { onDelete: "restrict" }),
    version: bigint("version", { mode: "number" }).notNull(),
    state: livingMemoryProjectionState("state").notNull(),
    snapshot: jsonb("snapshot")
      .$type<LivingMemoryProjectionSnapshot>()
      .notNull(),
    contentHash: text("content_hash").notNull(),
    operation: livingMemoryProjectionOperation("operation").notNull(),
    operationId: uuid("operation_id")
      .notNull()
      .references(() => operationReceipts.id, { onDelete: "restrict" }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.projectionId, table.version] }),
    check(
      "living_memory_projection_versions_shape",
      sql`${table.version} > 0
        and ${table.contentHash} ~ '^[a-f0-9]{64}$'
        and (
          (${table.version} = 1 and ${table.operation} = 'create')
          or (${table.version} > 1 and ${table.operation} in ('rebuild', 'mark_stale'))
        )`,
    ),
  ],
);

export const livingMemoryProjectionDependencies = pgTable(
  "living_memory_projection_dependencies",
  {
    projectionId: uuid("projection_id").notNull(),
    projectionVersion: bigint("projection_version", {
      mode: "number",
    }).notNull(),
    sourceAuthority:
      livingMemoryProjectionSourceAuthority("source_authority").notNull(),
    sourceId: uuid("source_id").notNull(),
    sourceVersion: bigint("source_version", { mode: "number" }).notNull(),
    sourceContentHash: text("source_content_hash").notNull(),
    ownerUserId: uuid("owner_user_id"),
    relationshipId: uuid("relationship_id"),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    primaryKey({
      columns: [
        table.projectionId,
        table.projectionVersion,
        table.sourceAuthority,
        table.sourceId,
        table.sourceVersion,
      ],
    }),
    index("living_memory_projection_dependencies_source_idx").on(
      table.fixtureNamespace,
      table.sourceAuthority,
      table.sourceId,
      table.sourceVersion,
    ),
    foreignKey({
      columns: [table.projectionId, table.projectionVersion],
      foreignColumns: [
        livingMemoryProjectionVersions.projectionId,
        livingMemoryProjectionVersions.version,
      ],
      name: "living_memory_projection_dependencies_version_fk",
    }).onDelete("restrict"),
    check(
      "living_memory_projection_dependencies_shape",
      sql`${table.projectionVersion} > 0
        and ${table.sourceVersion} > 0
        and ${table.sourceContentHash} ~ '^[a-f0-9]{64}$'`,
    ),
  ],
);

export const privateProjectionRunSelections = pgTable(
  "private_projection_run_selections",
  {
    runId: uuid("run_id").primaryKey(),
    ownerUserId: uuid("owner_user_id").notNull(),
    projectionId: uuid("projection_id").notNull(),
    projectionVersion: bigint("projection_version", {
      mode: "number",
    }).notNull(),
    projectionContentHash: text("projection_content_hash").notNull(),
    selectionPolicyVersion: text("selection_policy_version").notNull(),
    selectionDigest: text("selection_digest").notNull(),
    selectedCharacters: integer("selected_characters").notNull(),
    selectedEntryCount: integer("selected_entry_count").notNull(),
    eligibleEntryCount: integer("eligible_entry_count").notNull(),
    omittedByBudgetCount: integer("omitted_by_budget_count").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    uniqueIndex("private_projection_selection_exact_unique").on(
      table.runId,
      table.projectionId,
      table.projectionVersion,
    ),
    foreignKey({
      columns: [table.fixtureNamespace, table.runId, table.ownerUserId],
      foreignColumns: [
        privateModelRuns.fixtureNamespace,
        privateModelRuns.id,
        privateModelRuns.ownerUserId,
      ],
      name: "private_projection_selection_run_owner_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [table.projectionId, table.projectionVersion],
      foreignColumns: [
        livingMemoryProjectionVersions.projectionId,
        livingMemoryProjectionVersions.version,
      ],
      name: "private_projection_selection_version_fk",
    }).onDelete("restrict"),
    check(
      "private_projection_selection_shape",
      sql`${table.projectionVersion} > 0
        and ${table.projectionContentHash} ~ '^[a-f0-9]{64}$'
        and ${table.selectionPolicyVersion} = 'private_personal_projection_selection.v1'
        and ${table.selectionDigest} ~ '^[a-f0-9]{64}$'
        and ${table.selectedCharacters} between 0 and 8000
        and ${table.selectedEntryCount} between 0 and 8
        and ${table.eligibleEntryCount} >= ${table.selectedEntryCount}
        and ${table.omittedByBudgetCount} = ${table.eligibleEntryCount} - ${table.selectedEntryCount}`,
    ),
  ],
);

export const privateProjectionRunSelectionEntries = pgTable(
  "private_projection_run_selection_entries",
  {
    runId: uuid("run_id").notNull(),
    ordinal: integer("ordinal").notNull(),
    projectionId: uuid("projection_id").notNull(),
    projectionVersion: bigint("projection_version", {
      mode: "number",
    }).notNull(),
    sourceAuthority:
      livingMemoryProjectionSourceAuthority("source_authority").notNull(),
    sourceId: uuid("source_id").notNull(),
    sourceVersion: bigint("source_version", { mode: "number" }).notNull(),
    sourceContentHash: text("source_content_hash").notNull(),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.runId, table.ordinal] }),
    uniqueIndex("private_projection_entry_source_unique").on(
      table.runId,
      table.sourceAuthority,
      table.sourceId,
      table.sourceVersion,
    ),
    foreignKey({
      columns: [table.runId, table.projectionId, table.projectionVersion],
      foreignColumns: [
        privateProjectionRunSelections.runId,
        privateProjectionRunSelections.projectionId,
        privateProjectionRunSelections.projectionVersion,
      ],
      name: "private_projection_entry_selection_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [
        table.projectionId,
        table.projectionVersion,
        table.sourceAuthority,
        table.sourceId,
        table.sourceVersion,
      ],
      foreignColumns: [
        livingMemoryProjectionDependencies.projectionId,
        livingMemoryProjectionDependencies.projectionVersion,
        livingMemoryProjectionDependencies.sourceAuthority,
        livingMemoryProjectionDependencies.sourceId,
        livingMemoryProjectionDependencies.sourceVersion,
      ],
      name: "private_projection_entry_dependency_fk",
    }).onDelete("restrict"),
    check(
      "private_projection_entry_shape",
      sql`${table.ordinal} between 0 and 7
        and ${table.projectionVersion} > 0
        and ${table.sourceVersion} > 0
        and ${table.sourceContentHash} ~ '^[a-f0-9]{64}$'`,
    ),
  ],
);
