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

import {
  capsuleAudience,
  capsuleClaimType,
  capsuleDuration,
  capsulePurpose,
  capsuleVisibilityScope,
  contextCapsules,
  contextCapsuleVersions,
} from "./capsule";
import { repairCases } from "./case";
import { users } from "./identity";
import { sharedMemoryItemVersions } from "./memory";
import { operationReceipts } from "./relationship";
import { roomCharterMode, roomCharterVersions, roomMessages } from "./room";
import { sharedMemoryAuthority } from "./shared-memory-authority";

export const sharedClaimStatus = pgEnum("shared_claim_status", [
  "current",
  "superseded",
  "withdrawn",
]);
export const decisionCoreTask = pgEnum("decision_core_task", [
  "AI-SHR-FRAME-001",
  "AI-SHR-CONVERSE-001",
  "AI-SHR-INTERVENE-001",
  "AI-SHR-AGREEMENT-001",
]);
export const decisionCoreAuthority = pgEnum("decision_core_authority", [
  "shared_perspective",
  "shared_human_message",
  "shared_ai_message_context",
]);
export const decisionCoreSubjectType = pgEnum("decision_core_subject_type", [
  "shared_claim",
  "room_message",
]);
export const sharedFrameRunStatus = pgEnum("shared_frame_run_status", [
  "pending",
  "validated",
  "withheld",
]);
export const sharedFrameStatus = pgEnum("shared_frame_status", [
  "current",
  "invalidated",
]);
export const aiInterventionStatus = pgEnum("ai_intervention_status", [
  "pending",
  "displayed",
  "invalidated",
  "withheld",
]);
export const aiInterventionExecutionKind = pgEnum(
  "ai_intervention_execution_kind",
  ["single_model", "living_memory_two_stage", "conversation_runtime"],
);
export const sharedClaimTransitionAction = pgEnum(
  "shared_claim_transition_action",
  ["correct", "withdraw"],
);
export const aiInterventionTriggerType = pgEnum(
  "ai_intervention_trigger_type",
  [
    "direct_mention",
    "clarify_fact_perspective_boundary",
    "offer_perspective_exchange",
  ],
);
export const decisionCoreInitiatorType = pgEnum(
  "decision_core_initiator_type",
  ["participant", "server_policy"],
);

export const sharedClaims = pgTable(
  "shared_claims",
  {
    id: uuid("id").primaryKey(),
    caseId: uuid("case_id")
      .notNull()
      .references(() => repairCases.id, { onDelete: "restrict" }),
    sourceUserId: uuid("source_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    sourceCapsuleId: uuid("source_capsule_id")
      .notNull()
      .references(() => contextCapsules.id, { onDelete: "restrict" }),
    currentVersion: bigint("current_version", { mode: "number" })
      .notNull()
      .default(1),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    uniqueIndex("shared_claims_capsule_unique").on(
      table.fixtureNamespace,
      table.caseId,
      table.sourceCapsuleId,
    ),
    index("shared_claims_case_owner_idx").on(
      table.fixtureNamespace,
      table.caseId,
      table.sourceUserId,
    ),
    check("shared_claims_version_positive", sql`${table.currentVersion} > 0`),
  ],
);

export const sharedClaimVersions = pgTable(
  "shared_claim_versions",
  {
    claimId: uuid("claim_id")
      .notNull()
      .references(() => sharedClaims.id, { onDelete: "restrict" }),
    version: bigint("version", { mode: "number" }).notNull(),
    sourceCapsuleId: uuid("source_capsule_id").notNull(),
    sourceCapsuleVersion: bigint("source_capsule_version", {
      mode: "number",
    }).notNull(),
    sourceUserId: uuid("source_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    claimType: capsuleClaimType("claim_type").notNull(),
    audience: capsuleAudience("audience").notNull(),
    purpose: capsulePurpose("purpose").notNull(),
    visibilityScope: capsuleVisibilityScope("visibility_scope").notNull(),
    duration: capsuleDuration("duration").notNull(),
    expectedEffect: text("expected_effect").notNull(),
    contentHash: text("content_hash").notNull(),
    status: sharedClaimStatus("status").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.claimId, table.version] }),
    foreignKey({
      columns: [table.sourceCapsuleId, table.sourceCapsuleVersion],
      foreignColumns: [
        contextCapsuleVersions.capsuleId,
        contextCapsuleVersions.version,
      ],
      name: "shared_claim_versions_capsule_version_fk",
    }).onDelete("restrict"),
    uniqueIndex("shared_claim_versions_one_current_unique")
      .on(table.fixtureNamespace, table.claimId)
      .where(sql`${table.status} = 'current'`),
    index("shared_claim_versions_source_idx").on(
      table.fixtureNamespace,
      table.sourceCapsuleId,
      table.sourceCapsuleVersion,
    ),
    check(
      "shared_claim_versions_positive",
      sql`${table.version} > 0 and ${table.sourceCapsuleVersion} > 0`,
    ),
    check(
      "shared_claim_versions_hash_shape",
      sql`${table.contentHash} ~ '^[a-f0-9]{64}$'`,
    ),
    check(
      "shared_claim_versions_effect_length",
      sql`char_length(${table.expectedEffect}) between 1 and 300`,
    ),
  ],
);

export const sharedClaimTransitions = pgTable(
  "shared_claim_transitions",
  {
    operationId: uuid("operation_id")
      .primaryKey()
      .references(() => operationReceipts.id, { onDelete: "restrict" }),
    caseId: uuid("case_id")
      .notNull()
      .references(() => repairCases.id, { onDelete: "restrict" }),
    claimId: uuid("claim_id")
      .notNull()
      .references(() => sharedClaims.id, { onDelete: "restrict" }),
    sourceUserId: uuid("source_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    action: sharedClaimTransitionAction("action").notNull(),
    fromClaimVersion: bigint("from_claim_version", {
      mode: "number",
    }).notNull(),
    toClaimVersion: bigint("to_claim_version", { mode: "number" }).notNull(),
    sourceCapsuleId: uuid("source_capsule_id")
      .notNull()
      .references(() => contextCapsules.id, { onDelete: "restrict" }),
    fromSourceCapsuleVersion: bigint("from_source_capsule_version", {
      mode: "number",
    }).notNull(),
    toSourceCapsuleVersion: bigint("to_source_capsule_version", {
      mode: "number",
    }).notNull(),
    roomVersion: bigint("room_version", { mode: "number" }).notNull(),
    invalidatedFrameCount: integer("invalidated_frame_count").notNull(),
    invalidatedInterventionCount: integer(
      "invalidated_intervention_count",
    ).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    foreignKey({
      columns: [table.claimId, table.fromClaimVersion],
      foreignColumns: [
        sharedClaimVersions.claimId,
        sharedClaimVersions.version,
      ],
      name: "shared_claim_transitions_from_claim_version_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [table.claimId, table.toClaimVersion],
      foreignColumns: [
        sharedClaimVersions.claimId,
        sharedClaimVersions.version,
      ],
      name: "shared_claim_transitions_to_claim_version_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [table.sourceCapsuleId, table.fromSourceCapsuleVersion],
      foreignColumns: [
        contextCapsuleVersions.capsuleId,
        contextCapsuleVersions.version,
      ],
      name: "shared_claim_transitions_from_capsule_version_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [table.sourceCapsuleId, table.toSourceCapsuleVersion],
      foreignColumns: [
        contextCapsuleVersions.capsuleId,
        contextCapsuleVersions.version,
      ],
      name: "shared_claim_transitions_to_capsule_version_fk",
    }).onDelete("restrict"),
    uniqueIndex("shared_claim_transitions_source_version_unique").on(
      table.fixtureNamespace,
      table.claimId,
      table.fromClaimVersion,
    ),
    index("shared_claim_transitions_case_idx").on(
      table.fixtureNamespace,
      table.caseId,
      table.createdAt,
    ),
    check(
      "shared_claim_transitions_shape",
      sql`${table.fromClaimVersion} > 0
        and ${table.toClaimVersion} = ${table.fromClaimVersion} + 1
        and ${table.fromSourceCapsuleVersion} > 0
        and ${table.toSourceCapsuleVersion} > 0
        and ${table.roomVersion} > 0
        and ${table.invalidatedFrameCount} >= 0
        and ${table.invalidatedInterventionCount} >= 0
        and (
          (${table.action} = 'correct' and ${table.toSourceCapsuleVersion} = ${table.fromSourceCapsuleVersion} + 1)
          or (${table.action} = 'withdraw' and ${table.toSourceCapsuleVersion} = ${table.fromSourceCapsuleVersion})
        )`,
    ),
  ],
);

export const decisionCoreManifests = pgTable(
  "decision_core_manifests",
  {
    id: uuid("id").primaryKey(),
    caseId: uuid("case_id")
      .notNull()
      .references(() => repairCases.id, { onDelete: "restrict" }),
    operationId: uuid("operation_id").notNull(),
    taskId: decisionCoreTask("task_id").notNull(),
    roomVersion: bigint("room_version", { mode: "number" }).notNull(),
    charterVersionId: uuid("charter_version_id")
      .notNull()
      .references(() => roomCharterVersions.id, { onDelete: "restrict" }),
    charterVersion: bigint("charter_version", { mode: "number" }).notNull(),
    charterMode: roomCharterMode("charter_mode").notNull(),
    manifestHash: text("manifest_hash").notNull(),
    initiatorType: decisionCoreInitiatorType("initiator_type")
      .notNull()
      .default("participant"),
    createdByUserId: uuid("created_by_user_id").references(() => users.id, {
      onDelete: "restrict",
    }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    uniqueIndex("decision_core_manifests_operation_unique").on(
      table.fixtureNamespace,
      table.caseId,
      table.operationId,
    ),
    index("decision_core_manifests_case_idx").on(
      table.fixtureNamespace,
      table.caseId,
      table.createdAt,
    ),
    check(
      "decision_core_manifests_positive",
      sql`${table.roomVersion} > 0 and ${table.charterVersion} > 0`,
    ),
    check(
      "decision_core_manifests_hash_shape",
      sql`${table.manifestHash} ~ '^[a-f0-9]{64}$'`,
    ),
    check(
      "decision_core_manifests_authority",
      sql`${table.charterMode} in ('mention', 'guide')`,
    ),
    check(
      "decision_core_manifests_initiator_shape",
      sql`(${table.initiatorType} = 'participant' and ${table.createdByUserId} is not null)
        or (${table.initiatorType} = 'server_policy' and ${table.createdByUserId} is null and ${table.taskId}::text = 'AI-SHR-INTERVENE-001' and ${table.charterMode} = 'guide')`,
    ),
  ],
);

export const decisionCoreManifestSeals = pgTable(
  "decision_core_manifest_seals",
  {
    manifestId: uuid("manifest_id")
      .primaryKey()
      .references(() => decisionCoreManifests.id, { onDelete: "restrict" }),
    sealedItemCount: integer("sealed_item_count").notNull(),
    sealedAt: timestamp("sealed_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    check(
      "decision_core_manifest_seals_item_count_positive",
      sql`${table.sealedItemCount} > 0`,
    ),
  ],
);

export const decisionCoreManifestItems = pgTable(
  "decision_core_manifest_items",
  {
    manifestId: uuid("manifest_id")
      .notNull()
      .references(() => decisionCoreManifests.id, { onDelete: "restrict" }),
    ordinal: integer("ordinal").notNull(),
    subjectType: decisionCoreSubjectType("subject_type")
      .notNull()
      .default("shared_claim"),
    sourceId: text("source_id").notNull(),
    sourceVersion: bigint("source_version", { mode: "number" }).notNull(),
    sourceUserId: uuid("source_user_id").references(() => users.id, {
      onDelete: "restrict",
    }),
    claimId: uuid("claim_id"),
    claimVersion: bigint("claim_version", { mode: "number" }),
    roomMessageId: uuid("room_message_id").references(() => roomMessages.id, {
      onDelete: "restrict",
    }),
    authority: decisionCoreAuthority("authority").notNull(),
    contentHash: text("content_hash").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.manifestId, table.ordinal] }),
    foreignKey({
      columns: [table.claimId, table.claimVersion],
      foreignColumns: [
        sharedClaimVersions.claimId,
        sharedClaimVersions.version,
      ],
      name: "decision_core_manifest_items_claim_version_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [table.roomMessageId, table.sourceVersion],
      foreignColumns: [roomMessages.id, roomMessages.version],
      name: "decision_core_manifest_items_room_message_version_fk",
    }).onDelete("restrict"),
    uniqueIndex("decision_core_manifest_items_source_unique").on(
      table.manifestId,
      table.sourceId,
    ),
    check(
      "decision_core_manifest_items_positive",
      sql`${table.ordinal} >= 0 and ${table.sourceVersion} > 0 and (${table.claimVersion} is null or ${table.claimVersion} > 0)`,
    ),
    check(
      "decision_core_manifest_items_hash_shape",
      sql`${table.contentHash} ~ '^[a-f0-9]{64}$'`,
    ),
    check(
      "decision_core_manifest_items_subject_shape",
      sql`(
        ${table.subjectType} = 'shared_claim'
        and ${table.authority} = 'shared_perspective'
        and ${table.sourceUserId} is not null
        and ${table.claimId} is not null
        and ${table.claimVersion} is not null
        and ${table.roomMessageId} is null
      ) or (
        ${table.subjectType} = 'room_message'
        and ((${table.authority}::text = 'shared_human_message' and ${table.sourceUserId} is not null)
          or (${table.authority}::text = 'shared_ai_message_context' and ${table.sourceUserId} is null))
        and ${table.claimId} is null
        and ${table.claimVersion} is null
        and ${table.roomMessageId} is not null
      )`,
    ),
  ],
);

export const decisionCoreMemoryManifestItems = pgTable(
  "decision_core_memory_manifest_items",
  {
    manifestId: uuid("manifest_id")
      .notNull()
      .references(() => decisionCoreManifests.id, { onDelete: "restrict" }),
    ordinal: integer("ordinal").notNull(),
    sourceId: text("source_id").notNull(),
    sourceVersion: bigint("source_version", { mode: "number" }).notNull(),
    sourceUserId: uuid("source_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    memoryItemId: uuid("memory_item_id").notNull(),
    memoryItemVersion: bigint("memory_item_version", {
      mode: "number",
    }).notNull(),
    authority: sharedMemoryAuthority("authority").notNull(),
    contentHash: text("content_hash").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.manifestId, table.ordinal] }),
    foreignKey({
      columns: [table.memoryItemId, table.memoryItemVersion],
      foreignColumns: [
        sharedMemoryItemVersions.itemId,
        sharedMemoryItemVersions.version,
      ],
      name: "decision_core_memory_items_item_version_fk",
    }).onDelete("restrict"),
    uniqueIndex("decision_core_memory_items_source_unique").on(
      table.manifestId,
      table.sourceId,
    ),
    check(
      "decision_core_memory_items_shape",
      sql`${table.ordinal} >= 0
        and ${table.sourceVersion} > 0
        and ${table.memoryItemVersion} = ${table.sourceVersion}
        and ${table.contentHash} ~ '^[a-f0-9]{64}$'`,
    ),
  ],
);

export const sharedFrameRuns = pgTable(
  "shared_frame_runs",
  {
    id: uuid("id").primaryKey(),
    caseId: uuid("case_id")
      .notNull()
      .references(() => repairCases.id, { onDelete: "restrict" }),
    actorUserId: uuid("actor_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    idempotencyKey: text("idempotency_key").notNull(),
    requestFingerprint: text("request_fingerprint").notNull(),
    manifestId: uuid("manifest_id")
      .notNull()
      .references(() => decisionCoreManifests.id, { onDelete: "restrict" }),
    taskId: decisionCoreTask("task_id").notNull(),
    taskVersion: text("task_version").notNull(),
    promptVersion: text("prompt_version").notNull(),
    schemaVersion: text("schema_version").notNull(),
    status: sharedFrameRunStatus("status").notNull(),
    failureKind: text("failure_kind"),
    returnedModel: text("returned_model"),
    latencyMs: bigint("latency_ms", { mode: "number" }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    uniqueIndex("shared_frame_runs_idempotency_unique").on(
      table.fixtureNamespace,
      table.actorUserId,
      table.caseId,
      table.idempotencyKey,
    ),
    index("shared_frame_runs_case_idx").on(
      table.fixtureNamespace,
      table.caseId,
      table.createdAt,
    ),
    check(
      "shared_frame_runs_key_length",
      sql`char_length(${table.idempotencyKey}) between 8 and 128`,
    ),
    check(
      "shared_frame_runs_fingerprint_shape",
      sql`${table.requestFingerprint} ~ '^[a-f0-9]{64}$'`,
    ),
    check(
      "shared_frame_runs_result_shape",
      sql`(${table.status} = 'pending' and ${table.failureKind} is null and ${table.returnedModel} is null and ${table.latencyMs} is null and ${table.completedAt} is null)
        or (${table.status} = 'validated' and ${table.failureKind} is null and ${table.returnedModel} is not null and ${table.latencyMs} is not null and ${table.completedAt} is not null)
        or (${table.status} = 'withheld' and ${table.failureKind} is not null and ${table.returnedModel} is null and ${table.latencyMs} is null and ${table.completedAt} is not null)`,
    ),
    check(
      "shared_frame_runs_task_shape",
      sql`${table.taskId} = 'AI-SHR-FRAME-001'`,
    ),
  ],
);

export const sharedFrames = pgTable(
  "shared_frames",
  {
    id: uuid("id").primaryKey(),
    caseId: uuid("case_id")
      .notNull()
      .references(() => repairCases.id, { onDelete: "restrict" }),
    version: bigint("version", { mode: "number" }).notNull(),
    manifestId: uuid("manifest_id")
      .notNull()
      .references(() => decisionCoreManifests.id, { onDelete: "restrict" }),
    runId: uuid("run_id")
      .notNull()
      .references(() => sharedFrameRuns.id, { onDelete: "restrict" }),
    output: jsonb("output").$type<Record<string, unknown>>().notNull(),
    status: sharedFrameStatus("status").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    invalidatedAt: timestamp("invalidated_at", { withTimezone: true }),
    invalidatedByOperationId: uuid("invalidated_by_operation_id").references(
      () => operationReceipts.id,
      { onDelete: "restrict" },
    ),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    uniqueIndex("shared_frames_case_version_unique").on(
      table.fixtureNamespace,
      table.caseId,
      table.version,
    ),
    uniqueIndex("shared_frames_one_current_unique")
      .on(table.fixtureNamespace, table.caseId)
      .where(sql`${table.status} = 'current'`),
    check("shared_frames_version_positive", sql`${table.version} > 0`),
    check(
      "shared_frames_status_shape",
      sql`(${table.status} = 'current' and ${table.invalidatedAt} is null and ${table.invalidatedByOperationId} is null)
        or (${table.status} = 'invalidated' and ${table.invalidatedAt} is not null and ${table.invalidatedByOperationId} is not null)`,
    ),
  ],
);

export const sharedFrameDependencies = pgTable(
  "shared_frame_dependencies",
  {
    frameId: uuid("frame_id")
      .notNull()
      .references(() => sharedFrames.id, { onDelete: "restrict" }),
    ordinal: integer("ordinal").notNull(),
    claimId: uuid("claim_id").notNull(),
    claimVersion: bigint("claim_version", { mode: "number" }).notNull(),
    invalidatedAt: timestamp("invalidated_at", { withTimezone: true }),
    invalidatedByOperationId: uuid("invalidated_by_operation_id").references(
      () => operationReceipts.id,
      { onDelete: "restrict" },
    ),
  },
  (table) => [
    primaryKey({ columns: [table.frameId, table.ordinal] }),
    foreignKey({
      columns: [table.claimId, table.claimVersion],
      foreignColumns: [
        sharedClaimVersions.claimId,
        sharedClaimVersions.version,
      ],
      name: "shared_frame_dependencies_claim_version_fk",
    }).onDelete("restrict"),
    uniqueIndex("shared_frame_dependencies_claim_unique").on(
      table.frameId,
      table.claimId,
      table.claimVersion,
    ),
    check(
      "shared_frame_dependencies_positive",
      sql`${table.ordinal} >= 0 and ${table.claimVersion} > 0`,
    ),
    check(
      "shared_frame_dependencies_invalidation_shape",
      sql`(${table.invalidatedAt} is null and ${table.invalidatedByOperationId} is null)
        or (${table.invalidatedAt} is not null and ${table.invalidatedByOperationId} is not null)`,
    ),
  ],
);

export const sharedFrameMemoryDependencies = pgTable(
  "shared_frame_memory_dependencies",
  {
    frameId: uuid("frame_id")
      .notNull()
      .references(() => sharedFrames.id, { onDelete: "restrict" }),
    ordinal: integer("ordinal").notNull(),
    itemId: uuid("item_id").notNull(),
    itemVersion: bigint("item_version", { mode: "number" }).notNull(),
    invalidatedAt: timestamp("invalidated_at", { withTimezone: true }),
    invalidatedByOperationId: uuid("invalidated_by_operation_id").references(
      () => operationReceipts.id,
      { onDelete: "restrict" },
    ),
  },
  (table) => [
    primaryKey({ columns: [table.frameId, table.ordinal] }),
    foreignKey({
      columns: [table.itemId, table.itemVersion],
      foreignColumns: [
        sharedMemoryItemVersions.itemId,
        sharedMemoryItemVersions.version,
      ],
      name: "shared_frame_memory_dependencies_item_version_fk",
    }).onDelete("restrict"),
    index("shared_frame_memory_dependencies_item_idx").on(
      table.itemId,
      table.itemVersion,
    ),
    check(
      "shared_frame_memory_dependencies_shape",
      sql`${table.ordinal} >= 0
        and ${table.itemVersion} > 0
        and ((${table.invalidatedAt} is null and ${table.invalidatedByOperationId} is null)
          or (${table.invalidatedAt} is not null and ${table.invalidatedByOperationId} is not null))`,
    ),
  ],
);

export const aiInterventions = pgTable(
  "ai_interventions",
  {
    id: uuid("id").primaryKey(),
    caseId: uuid("case_id")
      .notNull()
      .references(() => repairCases.id, { onDelete: "restrict" }),
    initiatorType: decisionCoreInitiatorType("initiator_type")
      .notNull()
      .default("participant"),
    actorUserId: uuid("actor_user_id").references(() => users.id, {
      onDelete: "restrict",
    }),
    directMentionMessageId: uuid("direct_mention_message_id").references(
      () => roomMessages.id,
      { onDelete: "restrict" },
    ),
    idempotencyKey: text("idempotency_key").notNull(),
    requestFingerprint: text("request_fingerprint").notNull(),
    triggerType: aiInterventionTriggerType("trigger_type").notNull(),
    triggerCandidateKey: text("trigger_candidate_key"),
    boundaryMessageId: uuid("boundary_message_id").references(
      () => roomMessages.id,
      { onDelete: "restrict" },
    ),
    boundaryRoomVersion: bigint("boundary_room_version", { mode: "number" }),
    boundaryEligibleAt: timestamp("boundary_eligible_at", {
      withTimezone: true,
    }),
    charterVersionId: uuid("charter_version_id")
      .notNull()
      .references(() => roomCharterVersions.id, { onDelete: "restrict" }),
    charterVersion: bigint("charter_version", { mode: "number" }).notNull(),
    manifestId: uuid("manifest_id").references(() => decisionCoreManifests.id, {
      onDelete: "restrict",
    }),
    executionKind: aiInterventionExecutionKind("execution_kind")
      .notNull()
      .default("single_model"),
    taskId: decisionCoreTask("task_id"),
    taskVersion: text("task_version"),
    promptVersion: text("prompt_version"),
    schemaVersion: text("schema_version"),
    sourceTimeCompatibilityRevision: bigint(
      "source_time_compatibility_revision",
      { mode: "number" },
    ),
    sourceTimeSelectorRevision: text("source_time_selector_revision"),
    sourceTimeSourceSetDigest: text("source_time_source_set_digest"),
    output: jsonb("output").$type<Record<string, unknown>>(),
    status: aiInterventionStatus("status").notNull(),
    failureKind: text("failure_kind"),
    returnedModel: text("returned_model"),
    latencyMs: bigint("latency_ms", { mode: "number" }),
    displayMessageId: uuid("display_message_id").references(
      () => roomMessages.id,
      { onDelete: "restrict" },
    ),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    startedAt: timestamp("started_at", { withTimezone: true }),
    directMentionClaimRuntime: text("direct_mention_claim_runtime"),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    invalidatedAt: timestamp("invalidated_at", { withTimezone: true }),
    invalidatedByOperationId: uuid("invalidated_by_operation_id").references(
      () => operationReceipts.id,
      { onDelete: "restrict" },
    ),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    check(
      "ai_interventions_direct_mention_claim_runtime_check",
      sql`${table.directMentionClaimRuntime} is null or (
        ${table.directMentionClaimRuntime} = 'local_fake_p1_v1'
        and ${table.triggerType}::text = 'direct_mention'
        and ${table.taskId}::text = 'AI-SHR-CONVERSE-001'
        and ${table.promptVersion} = 'p1'
        and ${table.startedAt} is not null
      ) is true`,
    ),
    uniqueIndex("ai_interventions_idempotency_unique").on(
      table.fixtureNamespace,
      table.actorUserId,
      table.caseId,
      table.idempotencyKey,
    ),
    uniqueIndex("ai_interventions_direct_message_unique").on(
      table.fixtureNamespace,
      table.caseId,
      table.directMentionMessageId,
    ),
    uniqueIndex("ai_interventions_shared_runtime_identity_unique").on(
      table.fixtureNamespace,
      table.caseId,
      table.actorUserId,
      table.directMentionMessageId,
      table.executionKind,
      table.id,
    ),
    uniqueIndex("ai_interventions_trigger_candidate_unique")
      .on(table.fixtureNamespace, table.caseId, table.triggerCandidateKey)
      .where(sql`${table.triggerCandidateKey} is not null`),
    uniqueIndex("ai_interventions_display_message_unique").on(
      table.fixtureNamespace,
      table.displayMessageId,
    ),
    index("ai_interventions_case_idx").on(
      table.fixtureNamespace,
      table.caseId,
      table.createdAt,
    ),
    check(
      "ai_interventions_key_length",
      sql`char_length(${table.idempotencyKey}) between 8 and 128`,
    ),
    check(
      "ai_interventions_fingerprint_shape",
      sql`${table.requestFingerprint} ~ '^[a-f0-9]{64}$'`,
    ),
    check(
      "ai_interventions_authority_shape",
      sql`${table.charterVersion} > 0
        and (
          (${table.triggerType}::text = 'direct_mention'
            and ${table.initiatorType} = 'participant'
            and ${table.actorUserId} is not null
            and ${table.directMentionMessageId} is not null
            and ${table.triggerCandidateKey} is null
            and ${table.boundaryMessageId} is null
            and ${table.boundaryRoomVersion} is null
            and ${table.boundaryEligibleAt} is null
            and ((${table.executionKind} = 'single_model'
                and ${table.taskId}::text in ('AI-SHR-CONVERSE-001', 'AI-SHR-INTERVENE-001'))
              or (${table.executionKind} = 'living_memory_two_stage'
                and ${table.taskId} is null)
              or (${table.executionKind}::text = 'conversation_runtime'
                and ${table.taskId} is null)))
          or (${table.triggerType}::text in ('clarify_fact_perspective_boundary', 'offer_perspective_exchange')
            and ${table.executionKind} = 'single_model'
            and ${table.taskId}::text = 'AI-SHR-INTERVENE-001'
            and ${table.initiatorType} = 'server_policy'
            and ${table.actorUserId} is null
            and ${table.directMentionMessageId} is null
            and ${table.triggerCandidateKey} ~ '^[a-f0-9]{64}$'
            and ${table.boundaryMessageId} is not null
            and ${table.boundaryRoomVersion} > 0
            and ${table.boundaryEligibleAt} is not null)
          or (${table.triggerType}::text = 'clarify_fact_perspective_boundary'
            and ${table.executionKind} = 'single_model'
            and ${table.taskId}::text = 'AI-SHR-INTERVENE-001'
            and ${table.initiatorType} = 'participant'
            and ${table.actorUserId} is not null
            and ${table.triggerCandidateKey} ~ '^[a-f0-9]{64}$'
            and ${table.boundaryMessageId} is not null
            and ${table.boundaryRoomVersion} > 0
            and ${table.boundaryEligibleAt} is null)
        )`,
    ),
    check(
      "ai_interventions_execution_contract_shape",
      sql`(${table.executionKind} = 'single_model'
          and ${table.taskId} is not null
          and ${table.taskVersion} is not null
          and ${table.promptVersion} is not null
          and ${table.schemaVersion} is not null)
        or (${table.executionKind} = 'living_memory_two_stage'
          and ${table.taskId} is null
          and ${table.taskVersion} is null
          and ${table.promptVersion} is null
          and ${table.schemaVersion} is null)
        or (${table.executionKind}::text = 'conversation_runtime'
          and ${table.taskId} is null
          and ${table.taskVersion} is null
          and ${table.promptVersion} is null
          and ${table.schemaVersion} is null)`,
    ),
    check(
      "ai_interventions_manifest_shape",
      sql`(${table.executionKind}::text = 'conversation_runtime'
          and ${table.manifestId} is null)
        or (${table.executionKind}::text in ('single_model', 'living_memory_two_stage')
          and ${table.manifestId} is not null)`,
    ),
    check(
      "ai_interventions_conversation_runtime_shape",
      sql`${table.executionKind}::text <> 'conversation_runtime'
        or (
          ${table.sourceTimeCompatibilityRevision} is null
          and ${table.sourceTimeSelectorRevision} is null
          and ${table.sourceTimeSourceSetDigest} is null
          and ${table.directMentionClaimRuntime} is null
        )`,
    ),
    check(
      "ai_interventions_result_shape",
      sql`(${table.status}::text = 'pending'
          and ${table.output} is null
          and ${table.failureKind} is null
          and ${table.returnedModel} is null
          and ${table.latencyMs} is null
          and ${table.displayMessageId} is null
          and ${table.completedAt} is null
          and ${table.invalidatedAt} is null
          and ${table.invalidatedByOperationId} is null)
        or (${table.status}::text = 'displayed'
          and ${table.output} is not null
          and ${table.failureKind} is null
          and ((${table.executionKind} = 'single_model'
              and ${table.returnedModel} is not null
              and ${table.latencyMs} is not null)
            or (${table.executionKind} = 'living_memory_two_stage'
              and ${table.returnedModel} is null
              and ${table.latencyMs} is null)
            or (${table.executionKind}::text = 'conversation_runtime'
              and ${table.returnedModel} is null
              and ${table.latencyMs} is null))
          and ${table.displayMessageId} is not null
          and ${table.completedAt} is not null
          and ${table.invalidatedAt} is null
          and ${table.invalidatedByOperationId} is null)
        or (${table.status}::text = 'invalidated'
          and ${table.output} is not null
          and ${table.failureKind} is null
          and ((${table.executionKind} = 'single_model'
              and ${table.returnedModel} is not null
              and ${table.latencyMs} is not null)
            or (${table.executionKind} = 'living_memory_two_stage'
              and ${table.returnedModel} is null
              and ${table.latencyMs} is null)
            or (${table.executionKind}::text = 'conversation_runtime'
              and ${table.returnedModel} is null
              and ${table.latencyMs} is null))
          and ${table.displayMessageId} is not null
          and ${table.completedAt} is not null
          and ${table.invalidatedAt} is not null
          and ${table.invalidatedByOperationId} is not null)
        or (${table.status}::text = 'withheld'
          and ${table.output} is null
          and ${table.failureKind} is not null
          and ${table.returnedModel} is null
          and ${table.latencyMs} is null
          and ${table.displayMessageId} is null
          and ${table.completedAt} is not null
          and (
            (${table.invalidatedAt} is null
              and ${table.invalidatedByOperationId} is null)
            or (${table.failureKind} = 'context_revoked'
              and ${table.invalidatedAt} is not null
              and ${table.invalidatedByOperationId} is not null)
          ))`,
    ),
    check(
      "ai_interventions_source_time_shape",
      sql`((
          ${table.sourceTimeCompatibilityRevision} is null
          and ${table.sourceTimeSelectorRevision} is null
          and ${table.sourceTimeSourceSetDigest} is null
        ) or (
          ${table.sourceTimeCompatibilityRevision} is not null
          and ${table.sourceTimeCompatibilityRevision} > 0
          and ${table.sourceTimeSelectorRevision} is not null
          and ${table.sourceTimeSelectorRevision} = 'ctx004a.v1'
          and ${table.sourceTimeSourceSetDigest} is not null
          and ${table.sourceTimeSourceSetDigest} ~ '^[a-f0-9]{64}$'
        )) is true`,
    ),
  ],
);

export const aiInterventionDependencies = pgTable(
  "ai_intervention_dependencies",
  {
    interventionId: uuid("intervention_id")
      .notNull()
      .references(() => aiInterventions.id, { onDelete: "restrict" }),
    ordinal: integer("ordinal").notNull(),
    claimId: uuid("claim_id").notNull(),
    claimVersion: bigint("claim_version", { mode: "number" }).notNull(),
    invalidatedAt: timestamp("invalidated_at", { withTimezone: true }),
    invalidatedByOperationId: uuid("invalidated_by_operation_id").references(
      () => operationReceipts.id,
      { onDelete: "restrict" },
    ),
  },
  (table) => [
    primaryKey({ columns: [table.interventionId, table.ordinal] }),
    foreignKey({
      columns: [table.claimId, table.claimVersion],
      foreignColumns: [
        sharedClaimVersions.claimId,
        sharedClaimVersions.version,
      ],
      name: "ai_intervention_dependencies_claim_version_fk",
    }).onDelete("restrict"),
    uniqueIndex("ai_intervention_dependencies_claim_unique").on(
      table.interventionId,
      table.claimId,
      table.claimVersion,
    ),
    check(
      "ai_intervention_dependencies_positive",
      sql`${table.ordinal} >= 0 and ${table.claimVersion} > 0`,
    ),
    check(
      "ai_intervention_dependencies_invalidation_shape",
      sql`(${table.invalidatedAt} is null and ${table.invalidatedByOperationId} is null)
        or (${table.invalidatedAt} is not null and ${table.invalidatedByOperationId} is not null)`,
    ),
  ],
);
