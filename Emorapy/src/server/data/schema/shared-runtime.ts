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

import { aiInterventionExecutionKind, aiInterventions } from "./shared-ai";
import {
  providerExposureAttempts,
  providerOperationGraphs,
  providerOperationNodes,
} from "./provider-operation";
import { providerRuntimeAttemptEvents } from "./provider-runtime";
import { relationshipRooms } from "./relationship-room";
import { roomMessages } from "./room";

export type SharedRuntimeExecutionState =
  | "queued"
  | "preparing"
  | "effect_pending"
  | "reconciliation_required"
  | "completed"
  | "cancelled"
  | "failed";

export const sharedRuntimeRoomHeads = pgTable(
  "shared_runtime_room_heads",
  {
    fixtureNamespace: text("fixture_namespace").notNull(),
    roomId: uuid("room_id").notNull(),
    caseId: uuid("case_id").notNull(),
    relationshipId: uuid("relationship_id").notNull(),
    historyPolicyRevision: text("history_policy_revision")
      .$type<"ecr_shared_history/1">()
      .notNull(),
    historyStartSequence: bigint("history_start_sequence", {
      mode: "bigint",
    }).notNull(),
    continuityEpoch: bigint("continuity_epoch", { mode: "bigint" }).notNull(),
    fence: bigint("fence", { mode: "bigint" }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    primaryKey({
      columns: [table.fixtureNamespace, table.roomId],
      name: "shared_runtime_room_heads_pk",
    }),
    foreignKey({
      columns: [
        table.fixtureNamespace,
        table.caseId,
        table.relationshipId,
        table.roomId,
      ],
      foreignColumns: [
        relationshipRooms.fixtureNamespace,
        relationshipRooms.caseId,
        relationshipRooms.relationshipId,
        relationshipRooms.id,
      ],
      name: "shared_runtime_room_heads_room_scope_fk",
    }).onDelete("restrict"),
    check(
      "shared_runtime_room_heads_policy_revision_check",
      sql`${table.historyPolicyRevision} = 'ecr_shared_history/1'`,
    ),
    check(
      "shared_runtime_room_heads_identity_check",
      sql`${table.historyStartSequence} > 0
        and ${table.continuityEpoch} > 0
        and ${table.fence} >= 0`,
    ),
  ],
);

export const sharedRuntimeOperations = pgTable(
  "shared_runtime_operations",
  {
    operationId: uuid("operation_id").primaryKey(),
    fixtureNamespace: text("fixture_namespace").notNull(),
    roomId: uuid("room_id").notNull(),
    caseId: uuid("case_id").notNull(),
    relationshipId: uuid("relationship_id").notNull(),
    actorUserId: uuid("actor_user_id").notNull(),
    sourceMessageId: uuid("source_message_id").notNull(),
    executionKind: aiInterventionExecutionKind("execution_kind").notNull(),
    participantUserIds: jsonb("participant_user_ids")
      .$type<readonly string[]>()
      .notNull(),
    triggerSeq: bigint("trigger_seq", { mode: "bigint" }).notNull(),
    triggerRevision: bigint("trigger_revision", { mode: "bigint" }).notNull(),
    triggerEligibilityRevision: bigint("trigger_eligibility_revision", {
      mode: "bigint",
    }).notNull(),
    epoch: bigint("epoch", { mode: "bigint" }).notNull(),
    historyPolicyRevision: text("history_policy_revision")
      .$type<"ecr_shared_history/1">()
      .notNull(),
    historyStartSequence: bigint("history_start_sequence", {
      mode: "bigint",
    }).notNull(),
    runtimeRevision: text("runtime_revision").notNull(),
    policyRevision: text("policy_revision").notNull(),
    operationKey: text("operation_key").notNull(),
    requestDigest: text("request_digest").notNull(),
    state: text("state")
      .$type<SharedRuntimeExecutionState>()
      .notNull()
      .default("queued"),
    fence: bigint("fence", { mode: "bigint" }),
    workerId: text("worker_id"),
    leaseExpiresAt: timestamp("lease_expires_at", { withTimezone: true }),
    claimedRunStartedAt: timestamp("claimed_run_started_at", {
      withTimezone: true,
    }),
    readThroughSeq: bigint("read_through_seq", { mode: "bigint" }),
    membershipRevision: bigint("membership_revision", { mode: "bigint" }),
    eligibilityRevision: bigint("eligibility_revision", { mode: "bigint" }),
    executionAuthorityDigest: text("execution_authority_digest"),
    relationshipSupportPolicyDigest: text("relationship_support_policy_digest"),
    sharedCaseMemoryDependencies: jsonb(
      "shared_case_memory_dependencies",
    ).$type<
      readonly Readonly<{
        itemId: string;
        itemVersion: number;
        approvalReceiptId: string;
        contentHash: string;
      }>[]
    >(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    foreignKey({
      columns: [
        table.fixtureNamespace,
        table.caseId,
        table.relationshipId,
        table.roomId,
      ],
      foreignColumns: [
        relationshipRooms.fixtureNamespace,
        relationshipRooms.caseId,
        relationshipRooms.relationshipId,
        relationshipRooms.id,
      ],
      name: "shared_runtime_operations_room_scope_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [table.fixtureNamespace, table.roomId],
      foreignColumns: [
        sharedRuntimeRoomHeads.fixtureNamespace,
        sharedRuntimeRoomHeads.roomId,
      ],
      name: "shared_runtime_operations_head_scope_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [
        table.fixtureNamespace,
        table.caseId,
        table.actorUserId,
        table.sourceMessageId,
        table.executionKind,
        table.operationId,
      ],
      foreignColumns: [
        aiInterventions.fixtureNamespace,
        aiInterventions.caseId,
        aiInterventions.actorUserId,
        aiInterventions.directMentionMessageId,
        aiInterventions.executionKind,
        aiInterventions.id,
      ],
      name: "shared_runtime_operations_intervention_identity_fk",
    }).onDelete("restrict"),
    uniqueIndex("shared_runtime_operations_room_source_unique").on(
      table.fixtureNamespace,
      table.roomId,
      table.sourceMessageId,
    ),
    uniqueIndex("shared_runtime_operations_room_key_unique").on(
      table.fixtureNamespace,
      table.roomId,
      table.operationKey,
    ),
    index("shared_runtime_operations_case_created_idx").on(
      table.fixtureNamespace,
      table.caseId,
      table.createdAt,
    ),
    index("shared_runtime_operations_room_queue_idx").on(
      table.fixtureNamespace,
      table.roomId,
      table.state,
      table.triggerSeq,
      table.operationId,
    ),
    check(
      "shared_runtime_operations_identity_check",
      sql`${table.executionKind}::text = 'conversation_runtime'
        and char_length(btrim(${table.fixtureNamespace})) > 0
        and ${table.triggerSeq} > 0
        and ${table.triggerRevision} > 0
        and ${table.triggerEligibilityRevision} > 0
        and ${table.epoch} > 0
        and ${table.historyStartSequence} > 0
        and ${table.historyStartSequence} <= ${table.triggerSeq}
        and ${table.historyPolicyRevision} = 'ecr_shared_history/1'
        and char_length(btrim(${table.runtimeRevision})) > 0
        and char_length(btrim(${table.policyRevision})) > 0
        and ${table.operationKey} = 'shared_direct_mention:' || ${table.sourceMessageId}::text
        and ${table.requestDigest} ~ '^[a-f0-9]{64}$'`,
    ),
    check(
      "shared_runtime_operations_participants_check",
      sql`(case
        when jsonb_typeof(${table.participantUserIds}) = 'array' then
          jsonb_array_length(${table.participantUserIds}) = 2
          and jsonb_typeof(${table.participantUserIds} -> 0) = 'string'
          and jsonb_typeof(${table.participantUserIds} -> 1) = 'string'
          and char_length(btrim(${table.participantUserIds} ->> 0)) > 0
          and char_length(btrim(${table.participantUserIds} ->> 1)) > 0
          and (${table.participantUserIds} ->> 0) < (${table.participantUserIds} ->> 1)
          and (${table.actorUserId}::text = ${table.participantUserIds} ->> 0
            or ${table.actorUserId}::text = ${table.participantUserIds} ->> 1)
        else false
      end) is true`,
    ),
    check(
      "shared_runtime_operations_state_check",
      sql`${table.state} in (
        'queued', 'preparing', 'effect_pending', 'reconciliation_required',
        'completed', 'cancelled', 'failed'
      )`,
    ),
    check(
      "shared_runtime_operations_capture_shape_check",
      sql`(
        (
          (
            ${table.fence} is null
            and ${table.workerId} is null
            and ${table.leaseExpiresAt} is null
            and ${table.claimedRunStartedAt} is null
            and ${table.readThroughSeq} is null
            and ${table.membershipRevision} is null
            and ${table.eligibilityRevision} is null
            and ${table.executionAuthorityDigest} is null
          )
          or (
            ${table.fence} is not null
            and ${table.fence} > 0
            and ${table.workerId} is not null
            and char_length(btrim(${table.workerId})) > 0
            and ${table.leaseExpiresAt} is not null
            and ${table.claimedRunStartedAt} is not null
            and ${table.readThroughSeq} is not null
            and ${table.readThroughSeq} >= ${table.triggerSeq}
            and ${table.membershipRevision} is not null
            and ${table.membershipRevision} > 0
            and ${table.eligibilityRevision} is not null
            and ${table.eligibilityRevision} > 0
            and ${table.executionAuthorityDigest} is not null
            and ${table.executionAuthorityDigest} ~ '^[a-f0-9]{64}$'
          )
        )
        and (
          (${table.state} = 'queued' and ${table.fence} is null)
          or (${table.state} in ('preparing', 'effect_pending', 'reconciliation_required')
            and ${table.fence} is not null)
          or (${table.state} in ('completed', 'cancelled', 'failed'))
        )
      ) is true`,
    ),
    check(
      "shared_runtime_operations_case_memory_dependencies_shape_check",
      sql`case
        when ${table.sharedCaseMemoryDependencies} is null then true
        when jsonb_typeof(${table.sharedCaseMemoryDependencies}) = 'array' then
          jsonb_array_length(${table.sharedCaseMemoryDependencies}) <= 8
        else false
      end`,
    ),
    check(
      "shared_runtime_operations_support_policy_digest_check",
      sql`${table.relationshipSupportPolicyDigest} is null
        or ${table.relationshipSupportPolicyDigest} ~ '^[a-f0-9]{64}$'`,
    ),
  ],
);

export const sharedRuntimeCaseBriefs = pgTable(
  "shared_runtime_case_briefs",
  {
    fixtureNamespace: text("fixture_namespace").notNull(),
    roomId: uuid("room_id").notNull(),
    caseId: uuid("case_id").notNull(),
    relationshipId: uuid("relationship_id").notNull(),
    epoch: bigint("epoch", { mode: "bigint" }).notNull(),
    revision: bigint("revision", { mode: "bigint" }).notNull(),
    throughSeq: bigint("through_seq", { mode: "bigint" }).notNull(),
    audienceUserIds: jsonb("audience_user_ids")
      .$type<readonly string[]>()
      .notNull(),
    membershipRevision: bigint("membership_revision", {
      mode: "bigint",
    }).notNull(),
    eligibilityRevision: bigint("eligibility_revision", {
      mode: "bigint",
    }).notNull(),
    scopeDigest: text("scope_digest").notNull(),
    caseBrief: jsonb("case_brief")
      .$type<Readonly<Record<string, unknown>>>()
      .notNull(),
    sourceRefs: jsonb("source_refs").$type<readonly unknown[]>().notNull(),
    lastOperationId: uuid("last_operation_id").notNull(),
    lastBaseRevision: bigint("last_base_revision", {
      mode: "bigint",
    }).notNull(),
    lastDeltaDigest: text("last_delta_digest").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({
      columns: [table.fixtureNamespace, table.roomId, table.epoch],
      name: "shared_runtime_case_briefs_pk",
    }),
    foreignKey({
      columns: [
        table.fixtureNamespace,
        table.caseId,
        table.relationshipId,
        table.roomId,
      ],
      foreignColumns: [
        relationshipRooms.fixtureNamespace,
        relationshipRooms.caseId,
        relationshipRooms.relationshipId,
        relationshipRooms.id,
      ],
      name: "shared_runtime_case_briefs_room_scope_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [table.fixtureNamespace, table.roomId],
      foreignColumns: [
        sharedRuntimeRoomHeads.fixtureNamespace,
        sharedRuntimeRoomHeads.roomId,
      ],
      name: "shared_runtime_case_briefs_head_scope_fk",
    }).onDelete("restrict"),
    check(
      "shared_runtime_case_briefs_identity_check",
      sql`char_length(btrim(${table.fixtureNamespace})) > 0
        and ${table.epoch} > 0
        and ${table.revision} > 0
        and ${table.throughSeq} > 0
        and ${table.membershipRevision} > 0
        and ${table.eligibilityRevision} > 0
        and ${table.lastBaseRevision} >= 0
        and ${table.revision} = ${table.lastBaseRevision} + 1
        and ${table.scopeDigest} ~ '^[a-f0-9]{64}$'
        and ${table.lastDeltaDigest} ~ '^[a-f0-9]{64}$'`,
    ),
    check(
      "shared_runtime_case_briefs_audience_check",
      sql`(case
        when jsonb_typeof(${table.audienceUserIds}) = 'array' then
          jsonb_array_length(${table.audienceUserIds}) = 2
          and jsonb_typeof(${table.audienceUserIds} -> 0) = 'string'
          and jsonb_typeof(${table.audienceUserIds} -> 1) = 'string'
          and char_length(btrim(${table.audienceUserIds} ->> 0)) > 0
          and char_length(btrim(${table.audienceUserIds} ->> 1)) > 0
          and (${table.audienceUserIds} ->> 0) collate "C"
            < (${table.audienceUserIds} ->> 1) collate "C"
        else false
      end) is true`,
    ),
    check(
      "shared_runtime_case_briefs_body_check",
      sql`(case
        when jsonb_typeof(${table.caseBrief}) = 'object' then
          ${table.caseBrief} ->> 'schemaVersion' = 'case/1'
          and ${table.caseBrief} ->> 'threadId' = ${table.roomId}::text
          and ${table.caseBrief} ->> 'revision' = ${table.revision}::text
          and ${table.caseBrief} ->> 'epoch' = ${table.epoch}::text
          and ${table.caseBrief} ->> 'throughSeq' = ${table.throughSeq}::text
        else false
      end) is true`,
    ),
    check(
      "shared_runtime_case_briefs_source_refs_check",
      sql`(case
        when jsonb_typeof(${table.sourceRefs}) = 'array' then
          jsonb_array_length(${table.sourceRefs}) > 0
        else false
      end) is true`,
    ),
  ],
);

export const sharedRuntimeCheckpoints = pgTable(
  "shared_runtime_checkpoints",
  {
    id: uuid("id").primaryKey(),
    fixtureNamespace: text("fixture_namespace").notNull(),
    roomId: uuid("room_id").notNull(),
    caseId: uuid("case_id").notNull(),
    relationshipId: uuid("relationship_id").notNull(),
    epoch: bigint("epoch", { mode: "bigint" }).notNull(),
    runtimeRevision: text("runtime_revision").notNull(),
    policyRevision: text("policy_revision").notNull(),
    revision: bigint("revision", { mode: "bigint" }).notNull(),
    throughSeq: bigint("through_seq", { mode: "bigint" }).notNull(),
    prefixDigest: text("prefix_digest").notNull(),
    summary: text("summary").notNull(),
    sourceRefs: jsonb("source_refs").$type<readonly unknown[]>().notNull(),
    generationProof: jsonb("generation_proof")
      .$type<Readonly<Record<string, unknown>>>()
      .notNull(),
    lastCommitDigest: text("last_commit_digest").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    foreignKey({
      columns: [
        table.fixtureNamespace,
        table.caseId,
        table.relationshipId,
        table.roomId,
      ],
      foreignColumns: [
        relationshipRooms.fixtureNamespace,
        relationshipRooms.caseId,
        relationshipRooms.relationshipId,
        relationshipRooms.id,
      ],
      name: "shared_runtime_checkpoints_room_scope_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [table.fixtureNamespace, table.roomId],
      foreignColumns: [
        sharedRuntimeRoomHeads.fixtureNamespace,
        sharedRuntimeRoomHeads.roomId,
      ],
      name: "shared_runtime_checkpoints_head_scope_fk",
    }).onDelete("restrict"),
    uniqueIndex("shared_runtime_checkpoints_partition_unique").on(
      table.fixtureNamespace,
      table.roomId,
      table.epoch,
      table.runtimeRevision,
      table.policyRevision,
    ),
    check(
      "shared_runtime_checkpoints_identity_check",
      sql`char_length(btrim(${table.fixtureNamespace})) > 0
        and ${table.epoch} > 0
        and char_length(btrim(${table.runtimeRevision})) > 0
        and char_length(btrim(${table.policyRevision})) > 0
        and ${table.revision} > 0
        and ${table.throughSeq} > 0
        and ${table.prefixDigest} ~ '^[a-f0-9]{64}$'
        and char_length(btrim(${table.summary})) > 0
        and ${table.lastCommitDigest} ~ '^[a-f0-9]{64}$'`,
    ),
    check(
      "shared_runtime_checkpoints_source_refs_check",
      sql`(case
        when jsonb_typeof(${table.sourceRefs}) = 'array' then
          jsonb_array_length(${table.sourceRefs}) > 0
        else false
      end) is true`,
    ),
    check(
      "shared_runtime_checkpoints_generation_proof_check",
      sql`(case
        when jsonb_typeof(${table.generationProof}) = 'object' then
          ${table.generationProof} ->> 'schemaVersion' = 'ecr_shared_checkpoint_generation/1'
        else false
      end) is true`,
    ),
  ],
);

export const sharedRuntimePublications = pgTable(
  "shared_runtime_publications",
  {
    receiptId: uuid("receipt_id").primaryKey(),
    fixtureNamespace: text("fixture_namespace").notNull(),
    operationId: uuid("operation_id")
      .notNull()
      .references(() => sharedRuntimeOperations.operationId, {
        onDelete: "restrict",
      }),
    roomId: uuid("room_id").notNull(),
    caseId: uuid("case_id").notNull(),
    relationshipId: uuid("relationship_id").notNull(),
    actorUserId: uuid("actor_user_id").notNull(),
    participantUserIds: jsonb("participant_user_ids")
      .$type<readonly string[]>()
      .notNull(),
    epoch: bigint("epoch", { mode: "bigint" }).notNull(),
    historyPolicyRevision: text("history_policy_revision")
      .$type<"ecr_shared_history/1">()
      .notNull(),
    historyStartSequence: bigint("history_start_sequence", {
      mode: "bigint",
    }).notNull(),
    readThroughSeq: bigint("read_through_seq", { mode: "bigint" }).notNull(),
    runtimeRevision: text("runtime_revision").notNull(),
    policyRevision: text("policy_revision").notNull(),
    trigger: jsonb("trigger")
      .$type<Readonly<Record<string, unknown>>>()
      .notNull(),
    dependencies: jsonb("dependencies")
      .$type<readonly Readonly<Record<string, unknown>>[]>()
      .notNull(),
    sourceManifestDigest: text("source_manifest_digest").notNull(),
    scopeDigest: text("scope_digest").notNull(),
    snapshotId: text("snapshot_id").notNull(),
    dependencyContentHashes: jsonb("dependency_content_hashes")
      .$type<Readonly<Record<string, string>>>()
      .notNull(),
    outputMessageId: uuid("output_message_id").notNull(),
    outputRevision: bigint("output_revision", { mode: "bigint" }).notNull(),
    outputSequence: bigint("output_sequence", { mode: "bigint" }).notNull(),
    outputEligibilityRevision: bigint("output_eligibility_revision", {
      mode: "bigint",
    }).notNull(),
    outputContentHash: text("output_content_hash").notNull(),
    graphId: uuid("graph_id")
      .notNull()
      .references(() => providerOperationGraphs.graphId, {
        onDelete: "restrict",
      }),
    nodeId: uuid("node_id")
      .notNull()
      .references(() => providerOperationNodes.nodeId, {
        onDelete: "restrict",
      }),
    attemptId: uuid("attempt_id")
      .notNull()
      .references(() => providerExposureAttempts.attemptId, {
        onDelete: "restrict",
      }),
    admissionEventDigest: text("admission_event_digest").notNull(),
    resultEventDigest: text("result_event_digest").notNull(),
    resultDigest: text("result_digest").notNull(),
    dispatchAuthorityDigest: text("dispatch_authority_digest").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("shared_runtime_publications_namespace_operation_unique").on(
      table.fixtureNamespace,
      table.operationId,
    ),
    uniqueIndex("shared_runtime_publications_namespace_output_unique").on(
      table.fixtureNamespace,
      table.outputMessageId,
    ),
    index("shared_runtime_publications_intake_scope_sequence_idx").on(
      table.fixtureNamespace,
      table.roomId,
      table.caseId,
      table.epoch,
      table.outputSequence,
    ),
    foreignKey({
      columns: [
        table.fixtureNamespace,
        table.caseId,
        table.relationshipId,
        table.roomId,
      ],
      foreignColumns: [
        relationshipRooms.fixtureNamespace,
        relationshipRooms.caseId,
        relationshipRooms.relationshipId,
        relationshipRooms.id,
      ],
      name: "shared_runtime_publications_room_scope_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [
        table.fixtureNamespace,
        table.caseId,
        table.roomId,
        table.outputMessageId,
        table.outputRevision,
        table.outputSequence,
      ],
      foreignColumns: [
        roomMessages.fixtureNamespace,
        roomMessages.caseId,
        roomMessages.roomId,
        roomMessages.id,
        roomMessages.version,
        roomMessages.messageSequence,
      ],
      name: "shared_runtime_publications_output_scope_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [
        table.fixtureNamespace,
        table.attemptId,
        table.admissionEventDigest,
      ],
      foreignColumns: [
        providerRuntimeAttemptEvents.fixtureNamespace,
        providerRuntimeAttemptEvents.attemptId,
        providerRuntimeAttemptEvents.eventDigest,
      ],
      name: "shared_runtime_publications_admission_event_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [
        table.fixtureNamespace,
        table.attemptId,
        table.resultEventDigest,
      ],
      foreignColumns: [
        providerRuntimeAttemptEvents.fixtureNamespace,
        providerRuntimeAttemptEvents.attemptId,
        providerRuntimeAttemptEvents.eventDigest,
      ],
      name: "shared_runtime_publications_result_event_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [table.fixtureNamespace, table.graphId],
      foreignColumns: [
        providerOperationGraphs.fixtureNamespace,
        providerOperationGraphs.graphId,
      ],
      name: "shared_runtime_publications_graph_scope_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [table.fixtureNamespace, table.graphId, table.nodeId],
      foreignColumns: [
        providerOperationNodes.fixtureNamespace,
        providerOperationNodes.graphId,
        providerOperationNodes.nodeId,
      ],
      name: "shared_runtime_publications_node_scope_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [table.fixtureNamespace, table.graphId, table.nodeId],
      foreignColumns: [
        providerExposureAttempts.fixtureNamespace,
        providerExposureAttempts.graphId,
        providerExposureAttempts.nodeId,
      ],
      name: "shared_runtime_publications_attempt_node_scope_fk",
    }).onDelete("restrict"),
    check(
      "shared_runtime_publications_identity_check",
      sql`char_length(btrim(${table.fixtureNamespace})) > 0
        and char_length(btrim(${table.runtimeRevision})) > 0
        and char_length(btrim(${table.policyRevision})) > 0
        and ${table.historyPolicyRevision} = 'ecr_shared_history/1'
        and ${table.epoch} > 0
        and ${table.historyStartSequence} > 0
        and (case
          when jsonb_typeof(${table.trigger}) = 'object'
            and jsonb_typeof(${table.trigger} -> 'seq') = 'string'
            and ${table.trigger} ->> 'seq' ~ '^[1-9][0-9]*$' then
            ${table.historyStartSequence} <= (${table.trigger} ->> 'seq')::numeric
            and ${table.readThroughSeq} >= (${table.trigger} ->> 'seq')::numeric
          else false
        end) is true
        and ${table.readThroughSeq} < ${table.outputSequence}
        and ${table.outputRevision} > 0
        and ${table.outputSequence} > 0
        and ${table.outputEligibilityRevision} > 0
        and ${table.sourceManifestDigest} ~ '^[a-f0-9]{64}$'
        and ${table.scopeDigest} ~ '^[a-f0-9]{64}$'
        and char_length(btrim(${table.snapshotId})) > 0
        and ${table.outputContentHash} ~ '^[a-f0-9]{64}$'
        and ${table.admissionEventDigest} ~ '^[a-f0-9]{64}$'
        and ${table.resultEventDigest} ~ '^[a-f0-9]{64}$'
        and ${table.resultDigest} ~ '^[a-f0-9]{64}$'
        and ${table.dispatchAuthorityDigest} ~ '^[a-f0-9]{64}$'`,
    ),
    check(
      "shared_runtime_publications_participants_check",
      sql`(case
        when jsonb_typeof(${table.participantUserIds}) = 'array' then
          jsonb_array_length(${table.participantUserIds}) = 2
          and jsonb_typeof(${table.participantUserIds} -> 0) = 'string'
          and jsonb_typeof(${table.participantUserIds} -> 1) = 'string'
          and char_length(btrim(${table.participantUserIds} ->> 0)) > 0
          and char_length(btrim(${table.participantUserIds} ->> 1)) > 0
          and (${table.participantUserIds} ->> 0) < (${table.participantUserIds} ->> 1)
          and (${table.actorUserId}::text = ${table.participantUserIds} ->> 0
            or ${table.actorUserId}::text = ${table.participantUserIds} ->> 1)
        else false
      end) is true`,
    ),
    check(
      "shared_runtime_publications_trigger_shape_check",
      sql`(case
        when jsonb_typeof(${table.trigger}) = 'object'
          and jsonb_typeof(${table.trigger} -> 'author') = 'object'
          and jsonb_typeof(${table.trigger} -> 'threadId') = 'string'
          and jsonb_typeof(${table.trigger} -> 'sourceId') = 'string'
          and jsonb_typeof(${table.trigger} -> 'revision') = 'string'
          and jsonb_typeof(${table.trigger} -> 'seq') = 'string'
          and jsonb_typeof(${table.trigger} -> 'eligibilityRevision') = 'string'
          and jsonb_typeof(${table.trigger} -> 'author' -> 'kind') = 'string'
          and jsonb_typeof(${table.trigger} -> 'author' -> 'actorId') = 'string' then
          ${table.trigger} ->> 'threadId' = ${table.roomId}::text
          and char_length(btrim(${table.trigger} ->> 'sourceId')) > 0
          and ${table.trigger} ->> 'seq' ~ '^[1-9][0-9]*$'
          and ${table.trigger} ->> 'revision' ~ '^[1-9][0-9]*$'
          and ${table.trigger} ->> 'eligibilityRevision' ~ '^[1-9][0-9]*$'
          and ${table.trigger} -> 'author' ->> 'kind' = 'human'
          and ${table.trigger} -> 'author' ->> 'actorId' = ${table.actorUserId}::text
        else false
      end) is true`,
    ),
    check(
      "shared_runtime_publications_dependencies_shape_check",
      sql`(case
        when jsonb_typeof(${table.dependencies}) = 'array'
          and jsonb_typeof(${table.dependencyContentHashes}) = 'object' then
          jsonb_array_length(${table.dependencies}) > 0
        else false
      end) is true`,
    ),
  ],
);

export const sharedRuntimeCaseBriefMaintenanceReceipts = pgTable(
  "shared_runtime_case_brief_maintenance_receipts",
  {
    fixtureNamespace: text("fixture_namespace").notNull(),
    operationId: uuid("operation_id").notNull(),
    requestDigest: text("request_digest").notNull(),
    baseRevision: bigint("base_revision", { mode: "bigint" }).notNull(),
    resultingRevision: bigint("resulting_revision", {
      mode: "bigint",
    }).notNull(),
    outcome: text("outcome").$type<"applied" | "noop">().notNull(),
    groupEffectEvidence: jsonb("group_effect_evidence").$type<Readonly<{
      schemaVersion: "ecr_case_maintenance_group_effect_v1";
      issueId: string;
      beforeContentDigest: string;
      afterContentDigest: string;
    }> | null>(),
    committedAt: timestamp("committed_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({
      columns: [table.fixtureNamespace, table.operationId],
      name: "shared_runtime_case_brief_maintenance_receipts_pk",
    }),
    foreignKey({
      columns: [table.fixtureNamespace, table.operationId],
      foreignColumns: [
        sharedRuntimePublications.fixtureNamespace,
        sharedRuntimePublications.operationId,
      ],
      name: "shared_runtime_case_brief_maintenance_receipts_publication_fk",
    }).onDelete("restrict"),
    check(
      "shared_runtime_case_brief_maintenance_receipts_identity_check",
      sql`char_length(btrim(${table.fixtureNamespace})) > 0
        and ${table.requestDigest} ~ '^[a-f0-9]{64}$'
        and ${table.baseRevision} >= 0
        and ${table.resultingRevision} >= 0`,
    ),
    check(
      "shared_runtime_case_brief_maintenance_receipts_result_check",
      sql`case
        when ${table.outcome} = 'applied' then
          ${table.resultingRevision}::numeric = ${table.baseRevision}::numeric + 1
        when ${table.outcome} = 'noop' then
          ${table.resultingRevision}::numeric = ${table.baseRevision}::numeric
        else false
      end`,
    ),
    check(
      "shared_runtime_case_brief_receipts_group_effect_check",
      sql`case
        when ${table.groupEffectEvidence} is null then true
        when jsonb_typeof(${table.groupEffectEvidence}) is distinct from 'object' then false
        when ${table.groupEffectEvidence} <> jsonb_build_object(
          'schemaVersion', ${table.groupEffectEvidence}->'schemaVersion',
          'issueId', ${table.groupEffectEvidence}->'issueId',
          'beforeContentDigest', ${table.groupEffectEvidence}->'beforeContentDigest',
          'afterContentDigest', ${table.groupEffectEvidence}->'afterContentDigest'
        ) then false
        when jsonb_typeof(${table.groupEffectEvidence}->'schemaVersion') is distinct from 'string' then false
        when ${table.groupEffectEvidence}->>'schemaVersion' is distinct from 'ecr_case_maintenance_group_effect_v1' then false
        when jsonb_typeof(${table.groupEffectEvidence}->'issueId') is distinct from 'string' then false
        when ${table.groupEffectEvidence}->>'issueId' !~ '[^[:space:]]' then false
        when jsonb_typeof(${table.groupEffectEvidence}->'beforeContentDigest') is distinct from 'string' then false
        when ${table.groupEffectEvidence}->>'beforeContentDigest' !~ '^[a-f0-9]{64}$' then false
        when jsonb_typeof(${table.groupEffectEvidence}->'afterContentDigest') is distinct from 'string' then false
        when ${table.groupEffectEvidence}->>'afterContentDigest' !~ '^[a-f0-9]{64}$' then false
        when ${table.outcome} = 'noop'
          and ${table.groupEffectEvidence}->>'beforeContentDigest' is distinct from ${table.groupEffectEvidence}->>'afterContentDigest' then false
        else true
      end`,
    ),
  ],
);

export const sharedRuntimeCaseBriefMaintenanceWork = pgTable(
  "shared_runtime_case_brief_maintenance_work",
  {
    fixtureNamespace: text("fixture_namespace").notNull(),
    publicationOperationId: uuid("publication_operation_id").notNull(),
    publicationReceiptId: uuid("publication_receipt_id").notNull(),
    attemptId: uuid("attempt_id").notNull(),
    maintenanceOperationId: uuid("maintenance_operation_id").notNull(),
    principalId: uuid("principal_id").notNull(),
    roomId: uuid("room_id").notNull(),
    caseId: uuid("case_id").notNull(),
    relationshipId: uuid("relationship_id").notNull(),
    epoch: bigint("epoch", { mode: "bigint" }).notNull(),
    runtimeRevision: text("runtime_revision").notNull(),
    policyRevision: text("policy_revision").notNull(),
    mode: text("mode").$type<"ordinary" | "rebuild">().notNull(),
    expectedBriefRevision: bigint("expected_brief_revision", {
      mode: "bigint",
    }).notNull(),
    selectedSourceRefs: jsonb("selected_source_refs")
      .$type<readonly Readonly<Record<string, unknown>>[]>()
      .notNull(),
    preparedCountPlan: jsonb("prepared_count_plan"),
    capacityEvidence: jsonb("capacity_evidence").$type<Readonly<
      Record<string, unknown>
    > | null>(),
    scopeDigest: text("scope_digest").notNull(),
    requestDigest: text("request_digest").notNull(),
    state: text("state")
      .$type<
        | "queued"
        | "claimed"
        | "expired_before_dispatch"
        | "capacity_exceeded_before_dispatch"
        | "terminal"
        | "needs_reconciliation"
      >()
      .notNull(),
    terminalAttemptId: uuid("terminal_attempt_id"),
    terminalResultDigest: text("terminal_result_digest"),
    terminalOutcomeKind: text("terminal_outcome_kind").$type<
      | "case_maintenance_proposal"
      | "case_maintenance_no_change"
      | "failed_known"
      | "outcome_unknown"
      | "not_sent"
      | "recovery_without_result"
    >(),
    terminalEffectStatus: text("terminal_effect_status").$type<
      | "applied"
      | "noop"
      | "replayed"
      | "conflict"
      | "stale"
      | "authority_changed"
      | "invalid_input"
      | "not_required"
    >(),
    leaseOwner: text("lease_owner"),
    leaseExpiresAt: timestamp("lease_expires_at", { withTimezone: true }),
    dispatchDeadlineAt: timestamp("dispatch_deadline_at", {
      withTimezone: true,
    }),
    claimFence: bigint("claim_fence", { mode: "bigint" })
      .notNull()
      .default(sql`0`),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({
      columns: [table.fixtureNamespace, table.publicationOperationId],
      name: "shared_runtime_case_brief_maintenance_work_pk",
    }),
    uniqueIndex(
      "shared_runtime_case_brief_maintenance_work_namespace_operation_unique",
    ).on(table.fixtureNamespace, table.maintenanceOperationId),
    foreignKey({
      columns: [table.fixtureNamespace, table.publicationOperationId],
      foreignColumns: [
        sharedRuntimePublications.fixtureNamespace,
        sharedRuntimePublications.operationId,
      ],
      name: "shared_runtime_case_brief_maintenance_work_publication_fk",
    }).onDelete("restrict"),
    check(
      "shared_runtime_case_brief_maintenance_work_identity_check",
      sql`char_length(btrim(${table.fixtureNamespace})) > 0
        and char_length(btrim(${table.runtimeRevision})) > 0
        and char_length(btrim(${table.policyRevision})) > 0
        and ${table.epoch} >= 0
        and ${table.expectedBriefRevision} >= 0
        and ${table.claimFence} >= 0
        and (${table.dispatchDeadlineAt} is null or ${table.dispatchDeadlineAt} > ${table.createdAt})
        and ${table.scopeDigest} ~ '^[a-f0-9]{64}$'
        and ${table.requestDigest} ~ '^[a-f0-9]{64}$'
        and jsonb_typeof(${table.selectedSourceRefs}) = 'array'
        and jsonb_array_length(${table.selectedSourceRefs}) > 0`,
    ),
    check(
      "shared_runtime_case_brief_maintenance_work_mode_check",
      sql`${table.mode} in ('ordinary', 'rebuild')`,
    ),
    check(
      "shared_runtime_case_brief_maintenance_work_prepared_count_plan_check",
      sql`case
        when ${table.preparedCountPlan} is null then true
        when ${table.mode} <> 'ordinary' then false
        when jsonb_typeof(${table.preparedCountPlan}) is distinct from 'object' then false
        when ${table.preparedCountPlan}->>'schemaVersion' is distinct from 'ecr_case_maintenance_full_candidate_v1'
          and ${table.preparedCountPlan}->>'schemaVersion' is distinct from 'ecr_case_maintenance_issue_index_v2'
          and ${table.preparedCountPlan}->>'schemaVersion' is distinct from 'ecr_case_maintenance_issue_group_v3' then false
        when ${table.preparedCountPlan}->>'state' is distinct from 'pending'
          and ${table.preparedCountPlan}->>'state' is distinct from 'counted' then false
        when ${table.preparedCountPlan}->>'workRequestDigest' is null then false
        when ${table.preparedCountPlan}->>'workRequestDigest' !~ '^[a-f0-9]{64}$' then false
        when ${table.preparedCountPlan}->>'workRequestDigest' <> ${table.requestDigest} then false
        when jsonb_typeof(${table.preparedCountPlan}->'selectedSourceIds') is distinct from 'array' then false
        when jsonb_array_length(${table.preparedCountPlan}->'selectedSourceIds') = 0 then false
        when ${table.preparedCountPlan}->>'schemaVersion' = 'ecr_case_maintenance_issue_index_v2'
          and ${table.preparedCountPlan}->>'state' = 'pending'
          and ${table.preparedCountPlan}->'projection' is not null then false
        when ${table.preparedCountPlan}->>'schemaVersion' = 'ecr_case_maintenance_issue_index_v2'
          and ${table.preparedCountPlan}->>'state' = 'counted'
          and jsonb_typeof(${table.preparedCountPlan}->'projection') is distinct from 'string' then false
        when ${table.preparedCountPlan}->>'schemaVersion' = 'ecr_case_maintenance_issue_index_v2'
          and ${table.preparedCountPlan}->>'state' = 'counted'
          and ${table.preparedCountPlan}->>'projection' not in ('full', 'issue_index') then false
        when ${table.preparedCountPlan}->>'schemaVersion' = 'ecr_case_maintenance_issue_group_v3'
          and ${table.preparedCountPlan}->>'state' = 'pending'
          and (${table.preparedCountPlan}->'projection' is not null
            or ${table.preparedCountPlan}->'indexFocus' is not null
            or ${table.preparedCountPlan}->'issueItems' is not null) then false
        when ${table.preparedCountPlan}->>'schemaVersion' = 'ecr_case_maintenance_issue_group_v3'
          and ${table.preparedCountPlan}->>'state' = 'counted'
          and jsonb_typeof(${table.preparedCountPlan}->'projection') is distinct from 'string' then false
        when ${table.preparedCountPlan}->>'schemaVersion' = 'ecr_case_maintenance_issue_group_v3'
          and ${table.preparedCountPlan}->>'state' = 'counted'
          and ${table.preparedCountPlan}->>'projection' not in ('full', 'issue_index') then false
        when ${table.preparedCountPlan}->>'schemaVersion' = 'ecr_case_maintenance_issue_group_v3'
          and ${table.preparedCountPlan}->'indexFocus' is not null
          and (${table.preparedCountPlan}->>'projection' is distinct from 'issue_index'
            or jsonb_typeof(${table.preparedCountPlan}->'indexFocus') is distinct from 'object'
            or jsonb_typeof(${table.preparedCountPlan}->'indexFocus'->'issueId') is distinct from 'string'
            or char_length(btrim(${table.preparedCountPlan}->'indexFocus'->>'issueId')) = 0
            or jsonb_typeof(${table.preparedCountPlan}->'indexFocus'->'proofDigest') is distinct from 'string'
            or ${table.preparedCountPlan}->'indexFocus'->>'proofDigest' !~ '^[a-f0-9]{64}$'
            or jsonb_array_length(${table.preparedCountPlan}->'selectedSourceIds') <> 1
            or ${table.preparedCountPlan}->'issueItems' is not null) then false
        when ${table.preparedCountPlan}->>'schemaVersion' = 'ecr_case_maintenance_issue_group_v3'
          and ${table.preparedCountPlan}->'issueItems' is not null
          and (${table.preparedCountPlan}->>'state' is distinct from 'counted'
            or ${table.preparedCountPlan}->>'projection' is distinct from 'issue_index'
            or jsonb_typeof(${table.preparedCountPlan}->'issueItems') is distinct from 'array'
            or jsonb_array_length(${table.preparedCountPlan}->'selectedSourceIds') <> 1
            or ${table.preparedCountPlan}->'indexFocus' is not null) then false
        when ${table.preparedCountPlan}->>'schemaVersion' = 'ecr_case_maintenance_issue_group_v3'
          and ${table.preparedCountPlan}->'issueItems' is not null
          and (jsonb_array_length(${table.preparedCountPlan}->'issueItems') = 0
            or jsonb_array_length(${table.preparedCountPlan}->'issueItems') <> jsonb_array_length(
              jsonb_path_query_array(
                ${table.preparedCountPlan}->'issueItems',
                'strict $[*] ? (@.type() == "object" && exists(@.issueId ? (@.type() == "string" && @ like_regex "[^[:space:]]")) && exists(@.contentDigest ? (@.type() == "string" && @ like_regex "^[a-f0-9]{64}$")))',
                '{}'::jsonb,
                true
              )
            )) then false
        else true
      end`,
    ),
    check(
      "shared_runtime_case_brief_maintenance_work_capacity_evidence_check",
      sql`case
        when ${table.capacityEvidence} is null then true
        when ${table.mode} is distinct from 'ordinary' then false
        when ${table.state} is distinct from 'capacity_exceeded_before_dispatch' then false
        when jsonb_typeof(${table.capacityEvidence}) is distinct from 'object' then false
        when ${table.capacityEvidence}->>'schemaVersion' is distinct from 'ecr_case_maintenance_single_source_capacity_v1' then false
        when ${table.capacityEvidence}->>'workRequestDigest' is null then false
        when ${table.capacityEvidence}->>'workRequestDigest' !~ '^[a-f0-9]{64}$' then false
        when ${table.capacityEvidence}->>'workRequestDigest' is distinct from ${table.requestDigest} then false
        when jsonb_typeof(${table.capacityEvidence}->'selectedSourceRef') is distinct from 'object' then false
        when ${table.capacityEvidence}->'selectedSourceRef'->>'sourceId' is null then false
        when ${table.capacityEvidence}->'selectedSourceRef'->>'sourceId' !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' then false
        when ${table.capacityEvidence}->'selectedSourceRef'->>'threadId' is distinct from ${table.roomId}::text then false
        when jsonb_typeof(${table.capacityEvidence}->'selectedSourceRef'->'author') is distinct from 'object' then false
        when ${table.capacityEvidence}->'selectedSourceRef'->'author'->>'kind' is distinct from 'human' then false
        when jsonb_typeof(${table.capacityEvidence}->'selectedSourceRef'->'author'->'actorId') is distinct from 'string' then false
        when ${table.capacityEvidence}->>'sourceContentHash' is null then false
        when ${table.capacityEvidence}->>'sourceContentHash' !~ '^[a-f0-9]{64}$' then false
        when ${table.capacityEvidence}->>'projection' is distinct from 'full'
          and ${table.capacityEvidence}->>'projection' is distinct from 'issue_index' then false
        when ${table.capacityEvidence}->>'preparedRequestDigest' is null then false
        when ${table.capacityEvidence}->>'preparedRequestDigest' !~ '^[a-f0-9]{64}$' then false
        when ${table.capacityEvidence}->>'preparedProjectionDigest' is null then false
        when ${table.capacityEvidence}->>'preparedProjectionDigest' !~ '^[a-f0-9]{64}$' then false
        when ${table.capacityEvidence}->>'profileDigest' is null then false
        when ${table.capacityEvidence}->>'profileDigest' !~ '^[a-f0-9]{64}$' then false
        when jsonb_typeof(${table.capacityEvidence}->'inputTokens') is distinct from 'number' then false
        when jsonb_typeof(${table.capacityEvidence}->'maxInputTokens') is distinct from 'number' then false
        when (${table.capacityEvidence}->>'inputTokens')::numeric <> trunc((${table.capacityEvidence}->>'inputTokens')::numeric) then false
        when (${table.capacityEvidence}->>'maxInputTokens')::numeric <> trunc((${table.capacityEvidence}->>'maxInputTokens')::numeric) then false
        when (${table.capacityEvidence}->>'inputTokens')::numeric < 0 then false
        when (${table.capacityEvidence}->>'inputTokens')::numeric > 9007199254740991 then false
        when (${table.capacityEvidence}->>'maxInputTokens')::numeric <= 0 then false
        when (${table.capacityEvidence}->>'maxInputTokens')::numeric > 9007199254740991 then false
        when (${table.capacityEvidence}->>'inputTokens')::numeric <= (${table.capacityEvidence}->>'maxInputTokens')::numeric then false
        when ${table.capacityEvidence}->>'method' is distinct from 'provider_input_tokens' then false
        when jsonb_typeof(${table.preparedCountPlan}) is distinct from 'object' then false
        when ${table.preparedCountPlan}->>'schemaVersion' is distinct from 'ecr_case_maintenance_issue_index_v2'
          and ${table.preparedCountPlan}->>'schemaVersion' is distinct from 'ecr_case_maintenance_issue_group_v3' then false
        when ${table.preparedCountPlan}->>'state' is distinct from 'pending' then false
        when jsonb_typeof(${table.preparedCountPlan}->'selectedSourceIds') is distinct from 'array' then false
        when ${table.preparedCountPlan}->'selectedSourceIds'->>0 is distinct from ${table.capacityEvidence}->'selectedSourceRef'->>'sourceId' then false
        when not (${table.selectedSourceRefs} @> jsonb_build_array(${table.capacityEvidence}->'selectedSourceRef')) then false
        when (${table.capacityEvidence} ? 'indexFocus')
          and ${table.capacityEvidence}->>'projection' is distinct from 'issue_index' then false
        when (${table.capacityEvidence} ? 'indexFocus')
          and jsonb_typeof(${table.capacityEvidence}->'indexFocus') is distinct from 'object' then false
        when (${table.capacityEvidence} ? 'indexFocus')
          and (${table.capacityEvidence}->'indexFocus'->>'issueId' is null
            or char_length(btrim(${table.capacityEvidence}->'indexFocus'->>'issueId')) = 0
            or ${table.capacityEvidence}->'indexFocus'->>'proofDigest' is null
            or ${table.capacityEvidence}->'indexFocus'->>'proofDigest' !~ '^[a-f0-9]{64}$') then false
        when (${table.capacityEvidence} ? 'issueGroup')
          and (${table.preparedCountPlan}->>'schemaVersion' is distinct from 'ecr_case_maintenance_issue_group_v3'
            or ${table.capacityEvidence}->>'projection' is distinct from 'issue_index'
            or jsonb_typeof(${table.capacityEvidence}->'issueGroup') is distinct from 'object'
            or jsonb_typeof(${table.capacityEvidence}->'issueGroup'->'issueId') is distinct from 'string'
            or char_length(btrim(${table.capacityEvidence}->'issueGroup'->>'issueId')) = 0
            or jsonb_typeof(${table.capacityEvidence}->'issueGroup'->'contentDigest') is distinct from 'string'
            or ${table.capacityEvidence}->'issueGroup'->>'contentDigest' !~ '^[a-f0-9]{64}$'
            or ${table.capacityEvidence} ? 'indexFocus') then false
        else true
      end`,
    ),
    check(
      "shared_runtime_case_brief_maintenance_work_lease_check",
      sql`case
        when ${table.state} = 'queued' then
          ${table.leaseOwner} is null
          and ${table.leaseExpiresAt} is null
          and ${table.claimFence} = 0
          and ${table.terminalAttemptId} is null
          and ${table.terminalResultDigest} is null
          and ${table.terminalOutcomeKind} is null
          and ${table.terminalEffectStatus} is null
        when ${table.state} = 'claimed' then
          ${table.leaseOwner} is not null
          and char_length(btrim(${table.leaseOwner})) > 0
          and ${table.leaseExpiresAt} is not null
          and ${table.claimFence} > 0
          and case
            when ${table.terminalAttemptId} is null then
              ${table.terminalResultDigest} is null
              and ${table.terminalOutcomeKind} is null
              and ${table.terminalEffectStatus} is null
            else
              ${table.terminalAttemptId} is not null
              and ${table.terminalResultDigest} is not null
              and ${table.terminalResultDigest} ~ '^[a-f0-9]{64}$'
              and ${table.terminalOutcomeKind} is not null
              and ${table.terminalOutcomeKind} = 'case_maintenance_proposal'
              and ${table.terminalEffectStatus} is not null
              and ${table.terminalEffectStatus} in (
                'applied', 'noop', 'replayed', 'conflict', 'stale',
                'authority_changed', 'invalid_input', 'not_required'
              )
          end
        when ${table.state} in ('terminal', 'needs_reconciliation') then
          ${table.leaseOwner} is null
          and ${table.leaseExpiresAt} is null
          and ${table.claimFence} > 0
          and ${table.terminalAttemptId} is not null
          and ${table.terminalResultDigest} is not null
          and ${table.terminalResultDigest} ~ '^[a-f0-9]{64}$'
          and ${table.terminalOutcomeKind} is not null
          and ${table.terminalOutcomeKind} in (
            'case_maintenance_proposal',
            'case_maintenance_no_change',
            'failed_known',
            'outcome_unknown',
            'not_sent',
            'recovery_without_result'
          )
          and case
            when ${table.state} = 'needs_reconciliation' then
              ${table.terminalOutcomeKind} is not null
              and ${table.terminalOutcomeKind} = 'case_maintenance_proposal'
              and ${table.terminalEffectStatus} is null
            when ${table.terminalOutcomeKind} = 'case_maintenance_proposal' then
              ${table.terminalEffectStatus} is not null
              and ${table.terminalEffectStatus} in (
                'applied', 'noop', 'replayed', 'conflict', 'stale',
                'authority_changed', 'invalid_input', 'not_required'
              )
            else ${table.terminalEffectStatus} is null
          end
        when ${table.state} = 'expired_before_dispatch' then
          ${table.dispatchDeadlineAt} is not null
          and ${table.updatedAt} >= ${table.dispatchDeadlineAt}
          and ${table.leaseOwner} is null
          and ${table.leaseExpiresAt} is null
          and ${table.terminalAttemptId} is null
          and ${table.terminalResultDigest} is null
          and ${table.terminalOutcomeKind} is null
          and ${table.terminalEffectStatus} is null
        when ${table.state} = 'capacity_exceeded_before_dispatch' then
          ${table.leaseOwner} is null
          and ${table.leaseExpiresAt} is null
          and ${table.claimFence} > 0
          and ${table.terminalAttemptId} is null
          and ${table.terminalResultDigest} is null
          and ${table.terminalOutcomeKind} is null
          and ${table.terminalEffectStatus} is null
        else false
      end`,
    ),
  ],
);
