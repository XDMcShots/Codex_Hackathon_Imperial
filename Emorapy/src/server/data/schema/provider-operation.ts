import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  type PgTableExtraConfigValue,
  bigint,
  check,
  foreignKey,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

const safeIntegerUpperBound = sql.raw("9007199254740991");

export const providerAvailabilityGates = pgTable(
  "provider_availability_gates",
  {
    gateId: uuid("gate_id").primaryKey(),
    credentialProfileKey: text("credential_profile_key").notNull(),
    projectKeyDigest: text("project_key_digest").notNull(),
    endpointClass: text("endpoint_class").notNull(),
    state: text("state").notNull(),
    revision: bigint("revision", { mode: "number" }).notNull(),
    notBefore: timestamp("not_before", { withTimezone: true }),
    reasonCode: text("reason_code").notNull(),
    decisionDigest: text("decision_digest").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    uniqueIndex("provider_availability_gates_scope_unique").on(
      table.fixtureNamespace,
      table.credentialProfileKey,
      table.projectKeyDigest,
      table.endpointClass,
    ),
    unique("provider_availability_gates_identity_unique").on(
      table.fixtureNamespace,
      table.gateId,
    ),
    check(
      "provider_availability_gates_endpoint_check",
      sql`${table.endpointClass} in ('responses', 'input_tokens', 'files_create', 'files_retrieve', 'files_content', 'files_list', 'files_delete', 'batches_create', 'batches_retrieve', 'batches_cancel')`,
    ),
    check(
      "provider_availability_gates_state_check",
      sql`${table.state} in ('available', 'blocked')`,
    ),
    check(
      "provider_availability_gates_revision_check",
      sql`${table.revision} > 0 and ${table.revision} <= ${safeIntegerUpperBound}`,
    ),
    check(
      "provider_availability_gates_identity_check",
      sql`${table.credentialProfileKey} ~ '^[a-z0-9]+(_[a-z0-9]+)*$'
        and length(${table.credentialProfileKey}) <= 64
        and ${table.projectKeyDigest} ~ '^[a-f0-9]{64}$'`,
    ),
    check(
      "provider_availability_gates_decision_check",
      sql`${table.reasonCode} ~ '^[a-z0-9]+(_[a-z0-9]+)*$'
        and length(${table.reasonCode}) <= 64
        and ${table.decisionDigest} ~ '^[a-f0-9]{64}$'`,
    ),
    check(
      "provider_availability_gates_state_shape_check",
      sql`${table.state} = 'available' or (${table.state} = 'blocked' and ${table.notBefore} is null)`,
    ),
  ],
);

export const providerSemanticBreakers = pgTable(
  "provider_semantic_breakers",
  {
    breakerId: uuid("breaker_id").primaryKey(),
    qualificationEpochId: uuid("qualification_epoch_id").references(
      (): AnyPgColumn => providerSemanticQualificationEpochs.epochId,
      { onDelete: "restrict" },
    ),
    publicQualificationId: uuid("public_qualification_id"),
    credentialProfileKey: text("credential_profile_key").notNull(),
    projectKeyDigest: text("project_key_digest").notNull(),
    endpointClass: text("endpoint_class").notNull(),
    approvedModelMappingDigest: text("approved_model_mapping_digest").notNull(),
    configFamilyKey: text("config_family_key").notNull(),
    providerExecutionProfileDigest: text(
      "provider_execution_profile_digest",
    ).notNull(),
    breakerClass: text("breaker_class").notNull().default("base_transport"),
    continuityProfileDigest: text("continuity_profile_digest"),
    state: text("state").notNull(),
    revision: bigint("revision", { mode: "number" }).notNull(),
    reasonCode: text("reason_code").notNull(),
    decisionDigest: text("decision_digest").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table): PgTableExtraConfigValue[] => [
    uniqueIndex("provider_semantic_breakers_scope_unique")
      .on(
        table.fixtureNamespace,
        table.credentialProfileKey,
        table.projectKeyDigest,
        table.endpointClass,
        table.approvedModelMappingDigest,
        table.configFamilyKey,
        table.breakerClass,
      )
      .where(
        sql`${table.qualificationEpochId} is null and ${table.publicQualificationId} is null`,
      ),
    uniqueIndex("provider_semantic_breakers_public_qualification_unique")
      .on(table.fixtureNamespace, table.publicQualificationId)
      .where(sql`${table.publicQualificationId} is not null`),
    foreignKey({
      name: "provider_semantic_breakers_public_qualification_fk",
      columns: [
        table.fixtureNamespace,
        table.publicQualificationId,
        table.providerExecutionProfileDigest,
      ],
      foreignColumns: [
        providerPublicQualifications.fixtureNamespace,
        providerPublicQualifications.id,
        providerPublicQualifications.providerExecutionProfileDigest,
      ],
    }).onDelete("restrict"),
    check(
      "provider_semantic_breakers_public_qualification_shape",
      sql`${table.publicQualificationId} is null or (${table.qualificationEpochId} is null and ${table.breakerClass} = 'base_transport' and ${table.continuityProfileDigest} is null)`,
    ),
    uniqueIndex("provider_semantic_breakers_epoch_unique")
      .on(table.fixtureNamespace, table.qualificationEpochId)
      .where(sql`${table.qualificationEpochId} is not null`),
    check(
      "provider_semantic_breakers_epoch_class_check",
      sql`${table.qualificationEpochId} is null or (${table.breakerClass} = 'base_transport' and ${table.continuityProfileDigest} is null)`,
    ),
    unique("provider_semantic_breakers_identity_unique").on(
      table.fixtureNamespace,
      table.breakerId,
    ),
    check(
      "provider_semantic_breakers_endpoint_check",
      sql`${table.endpointClass} = 'responses'`,
    ),
    check(
      "provider_semantic_breakers_state_check",
      sql`${table.state} in ('closed', 'open')`,
    ),
    check(
      "provider_semantic_breakers_class_shape_check",
      sql`(${table.breakerClass} = 'base_transport' and ${table.continuityProfileDigest} is null)
        or (${table.breakerClass} = 'continuity_profile' and ${table.continuityProfileDigest} ~ '^[a-f0-9]{64}$')`,
    ),
    check(
      "provider_semantic_breakers_revision_check",
      sql`${table.revision} > 0 and ${table.revision} <= ${safeIntegerUpperBound}`,
    ),
    check(
      "provider_semantic_breakers_identity_check",
      sql`${table.credentialProfileKey} ~ '^[a-z0-9]+(_[a-z0-9]+)*$'
        and length(${table.credentialProfileKey}) <= 64
        and ${table.projectKeyDigest} ~ '^[a-f0-9]{64}$'
        and ${table.approvedModelMappingDigest} ~ '^[a-f0-9]{64}$'
        and ${table.configFamilyKey} ~ '^[a-z0-9]+(_[a-z0-9]+)*$'
        and length(${table.configFamilyKey}) <= 64
        and ${table.providerExecutionProfileDigest} ~ '^[a-f0-9]{64}$'`,
    ),
    check(
      "provider_semantic_breakers_decision_check",
      sql`${table.reasonCode} ~ '^[a-z0-9]+(_[a-z0-9]+)*$'
        and length(${table.reasonCode}) <= 64
        and ${table.decisionDigest} ~ '^[a-f0-9]{64}$'`,
    ),
  ],
);

export const providerPublicQualifications = pgTable(
  "provider_public_qualifications",
  {
    id: uuid("id").primaryKey(),
    fixtureNamespace: text("fixture_namespace").notNull(),
    predecessorBreakerId: uuid("predecessor_breaker_id").notNull(),
    predecessorRevision: bigint("predecessor_revision", {
      mode: "number",
    }).notNull(),
    predecessorProfileDigest: text("predecessor_profile_digest").notNull(),
    providerExecutionProfileDigest: text(
      "provider_execution_profile_digest",
    ).notNull(),
    decisionDigest: text("decision_digest").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table): PgTableExtraConfigValue[] => [
    foreignKey({
      name: "provider_public_qualifications_predecessor_fk",
      columns: [table.fixtureNamespace, table.predecessorBreakerId],
      foreignColumns: [
        providerSemanticBreakers.fixtureNamespace,
        providerSemanticBreakers.breakerId,
      ],
    }).onDelete("restrict"),
    unique("provider_public_qualifications_profile_identity").on(
      table.fixtureNamespace,
      table.id,
      table.providerExecutionProfileDigest,
    ),
    unique("provider_public_qualifications_predecessor_unique").on(
      table.fixtureNamespace,
      table.predecessorBreakerId,
      table.predecessorRevision,
    ),
    unique("provider_public_qualifications_decision_unique").on(
      table.fixtureNamespace,
      table.decisionDigest,
    ),
    check(
      "provider_public_qualifications_identity_check",
      sql`
      length(${table.fixtureNamespace}) between 1 and 128
      and ${table.predecessorRevision} > 0 and ${table.predecessorRevision} <= ${safeIntegerUpperBound}
      and ${table.predecessorProfileDigest} ~ '^[a-f0-9]{64}$'
      and ${table.providerExecutionProfileDigest} ~ '^[a-f0-9]{64}$'
      and ${table.decisionDigest} ~ '^[a-f0-9]{64}$'
    `,
    ),
  ],
);

export const providerSemanticQualificationEpochs = pgTable(
  "provider_semantic_qualification_epochs",
  {
    epochId: uuid("epoch_id").primaryKey(),
    fixtureNamespace: text("fixture_namespace").notNull(),
    predecessorBreakerId: uuid("predecessor_breaker_id")
      .notNull()
      .references((): AnyPgColumn => providerSemanticBreakers.breakerId, {
        onDelete: "restrict",
      }),
    predecessorRevision: bigint("predecessor_revision", {
      mode: "number",
    }).notNull(),
    providerExecutionProfileDigest: text(
      "provider_execution_profile_digest",
    ).notNull(),
    scopeDigest: text("scope_digest").notNull(),
    operationScopeKeyDigest: text("operation_scope_key_digest").notNull(),
    taskId: text("task_id").notNull(),
    decisionDigest: text("decision_digest").notNull(),
    notBefore: timestamp("not_before", { withTimezone: true }).notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    ceilingNanoUsd: bigint("ceiling_nano_usd", { mode: "number" }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    unique("provider_semantic_epochs_namespace_identity_unique").on(
      table.fixtureNamespace,
      table.epochId,
    ),
    uniqueIndex("provider_semantic_epochs_decision_unique").on(
      table.fixtureNamespace,
      table.decisionDigest,
    ),
    check(
      "provider_semantic_epochs_identity_check",
      sql`
      length(${table.fixtureNamespace}) between 1 and 128
      and ${table.predecessorRevision} > 0 and ${table.predecessorRevision} <= ${safeIntegerUpperBound}
      and ${table.providerExecutionProfileDigest} ~ '^[a-f0-9]{64}$'
      and ${table.scopeDigest} ~ '^[a-f0-9]{64}$'
      and ${table.operationScopeKeyDigest} ~ '^[a-f0-9]{64}$'
      and ${table.decisionDigest} ~ '^[a-f0-9]{64}$'
      and ${table.taskId} = 'AI-SHR-CONVERSE-001'`,
    ),
    check(
      "provider_semantic_epochs_window_check",
      sql`${table.expiresAt} > ${table.notBefore} and ${table.expiresAt} <= ${table.notBefore} + interval '1 hour'`,
    ),
    check(
      "provider_semantic_epochs_ceiling_check",
      sql`${table.ceilingNanoUsd} > 0 and ${table.ceilingNanoUsd} <= ${safeIntegerUpperBound}`,
    ),
  ],
);

export const providerCountReconciliationBreakers = pgTable(
  "provider_count_reconciliation_breakers",
  {
    breakerId: uuid("breaker_id").primaryKey(),
    credentialProfileKey: text("credential_profile_key").notNull(),
    projectKeyDigest: text("project_key_digest").notNull(),
    endpointClass: text("endpoint_class").notNull(),
    providerExecutionProfileDigest: text(
      "provider_execution_profile_digest",
    ).notNull(),
    reconciliationProfileDigest: text(
      "reconciliation_profile_digest",
    ).notNull(),
    state: text("state").notNull(),
    revision: bigint("revision", { mode: "number" }).notNull(),
    reasonCode: text("reason_code").notNull(),
    decisionDigest: text("decision_digest").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    uniqueIndex("provider_count_reconciliation_breakers_scope_unique").on(
      table.fixtureNamespace,
      table.credentialProfileKey,
      table.projectKeyDigest,
      table.providerExecutionProfileDigest,
      table.reconciliationProfileDigest,
    ),
    unique("provider_count_reconciliation_breakers_identity_unique").on(
      table.fixtureNamespace,
      table.breakerId,
    ),
    check(
      "provider_count_reconciliation_breakers_endpoint_check",
      sql`${table.endpointClass} = 'responses'`,
    ),
    check(
      "provider_count_reconciliation_breakers_state_check",
      sql`${table.state} in ('closed', 'open')`,
    ),
    check(
      "provider_count_reconciliation_breakers_revision_check",
      sql`${table.revision} > 0 and ${table.revision} <= ${safeIntegerUpperBound}`,
    ),
    check(
      "provider_count_reconciliation_breakers_identity_check",
      sql`${table.credentialProfileKey} ~ '^[a-z0-9]+(_[a-z0-9]+)*$'
        and length(${table.credentialProfileKey}) <= 64
        and ${table.projectKeyDigest} ~ '^[a-f0-9]{64}$'
        and ${table.providerExecutionProfileDigest} ~ '^[a-f0-9]{64}$'
        and ${table.reconciliationProfileDigest} ~ '^[a-f0-9]{64}$'`,
    ),
    check(
      "provider_count_reconciliation_breakers_decision_check",
      sql`${table.reasonCode} ~ '^[a-z0-9]+(_[a-z0-9]+)*$'
        and length(${table.reasonCode}) <= 64
        and ${table.decisionDigest} ~ '^[a-f0-9]{64}$'`,
    ),
  ],
);

export const providerOperationGraphs = pgTable(
  "provider_operation_graphs",
  {
    graphId: uuid("graph_id").primaryKey(),
    operationId: uuid("operation_id").notNull(),
    taskId: text("task_id").notNull(),
    inputProfileId: text("input_profile_id").notNull(),
    scopeKeyDigest: text("scope_key_digest").notNull(),
    authorizationState: text("authorization_state").notNull(),
    authorizationRevision: bigint("authorization_revision", {
      mode: "number",
    }).notNull(),
    authorizationDecisionDigest: text(
      "authorization_decision_digest",
    ).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    uniqueIndex("provider_operation_graphs_operation_unique").on(
      table.fixtureNamespace,
      table.operationId,
    ),
    uniqueIndex("provider_operation_graphs_scope_unique").on(
      table.fixtureNamespace,
      table.graphId,
    ),
    index("provider_operation_graphs_task_created_idx").on(
      table.fixtureNamespace,
      table.taskId,
      table.createdAt,
    ),
    check(
      "provider_operation_graphs_authorization_state_check",
      sql`${table.authorizationState} in ('authorized', 'denied', 'revoked')`,
    ),
    check(
      "provider_operation_graphs_task_check",
      sql`${table.taskId} in ('AI-PRI-CONVERSE-001', 'AI-PRI-REFLECT-001', 'AI-PRI-CAPSULE-001', 'AI-SHR-FRAME-001', 'AI-SHR-INTERVENE-001', 'AI-SHR-CONVERSE-001', 'AI-SHR-AGREEMENT-001', 'AI-SHR-ACTIVITY-001', 'AI-PRI-LEARNING-001', 'AI-PRI-MEMORY-001', 'AI-CHAT-RUNTIME-001')`,
    ),
    check(
      "provider_operation_graphs_profile_check",
      sql`${table.inputProfileId} in ('private_conversation_v3', 'private_thread_reflection_v1', 'structured_case_reflection_v1', 'private_capsule_selected_v1', 'shared_frame_exact_v1', 'shared_guide_selected_message_v2', 'shared_guide_boundary_v2', 'shared_intervention_direct_frame_v2', 'shared_direct_mention_v2', 'shared_agreement_exact_v1', 'shared_activity_registry_only', 'private_learning_exact_v1', 'private_living_memory_checkpoint_v1', 'conversation_runtime_v1')`,
    ),
    check(
      "provider_operation_graphs_runtime_pair_check",
      sql`(${table.taskId} = 'AI-CHAT-RUNTIME-001' and ${table.inputProfileId} = 'conversation_runtime_v1')
        or (${table.taskId} <> 'AI-CHAT-RUNTIME-001' and ${table.inputProfileId} <> 'conversation_runtime_v1')`,
    ),
    check(
      "provider_operation_graphs_revision_check",
      sql`${table.authorizationRevision} > 0 and ${table.authorizationRevision} <= ${safeIntegerUpperBound}`,
    ),
    check(
      "provider_operation_graphs_digest_check",
      sql`${table.scopeKeyDigest} ~ '^[a-f0-9]{64}$'
        and ${table.authorizationDecisionDigest} ~ '^[a-f0-9]{64}$'`,
    ),
  ],
);

export const providerOperationAuthorizationFences = pgTable(
  "provider_operation_authorization_fences",
  {
    graphId: uuid("graph_id")
      .primaryKey()
      .references(() => providerOperationGraphs.graphId, {
        onDelete: "restrict",
      }),
    state: text("state").notNull(),
    revision: bigint("revision", { mode: "number" }).notNull(),
    decisionDigest: text("decision_digest").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    uniqueIndex("provider_operation_authorization_fences_scope_unique").on(
      table.fixtureNamespace,
      table.graphId,
    ),
    check(
      "provider_operation_authorization_fences_state_check",
      sql`${table.state} in ('authorized', 'denied', 'revoked')`,
    ),
    check(
      "provider_operation_authorization_fences_revision_check",
      sql`${table.revision} > 0 and ${table.revision} <= ${safeIntegerUpperBound}`,
    ),
    check(
      "provider_operation_authorization_fences_digest_check",
      sql`${table.decisionDigest} ~ '^[a-f0-9]{64}$'`,
    ),
  ],
);

export const providerOperationNodes = pgTable(
  "provider_operation_nodes",
  {
    nodeId: uuid("node_id").primaryKey(),
    graphId: uuid("graph_id")
      .notNull()
      .references(() => providerOperationGraphs.graphId, {
        onDelete: "restrict",
      }),
    logicalNodeKey: text("logical_node_key").notNull(),
    endpointClass: text("endpoint_class").notNull(),
    purpose: text("purpose").notNull(),
    projectionHash: text("projection_hash").notNull(),
    worstCaseInputTokens: bigint("worst_case_input_tokens", {
      mode: "number",
    }).notNull(),
    worstCaseOutputTokens: bigint("worst_case_output_tokens", {
      mode: "number",
    }).notNull(),
    worstCaseNanoUsd: bigint("worst_case_nano_usd", {
      mode: "number",
    }).notNull(),
    predecessorNodeId: uuid("predecessor_node_id"),
    allowedPredecessorOutcome: text("allowed_predecessor_outcome"),
    branchGroupKey: text("branch_group_key"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    uniqueIndex("provider_operation_nodes_logical_unique").on(
      table.fixtureNamespace,
      table.graphId,
      table.logicalNodeKey,
    ),
    uniqueIndex("provider_operation_nodes_scope_unique").on(
      table.fixtureNamespace,
      table.graphId,
      table.nodeId,
    ),
    uniqueIndex("provider_operation_nodes_ecr_predecessor_unique")
      .on(table.fixtureNamespace, table.graphId, table.predecessorNodeId)
      .where(
        sql`${table.allowedPredecessorOutcome} in ('ecr_summary', 'ecr_tool_continuation')`,
      ),
    foreignKey({
      name: "provider_operation_nodes_predecessor_fk",
      columns: [table.fixtureNamespace, table.graphId, table.predecessorNodeId],
      foreignColumns: [table.fixtureNamespace, table.graphId, table.nodeId],
    }).onDelete("restrict"),
    check(
      "provider_operation_nodes_endpoint_check",
      sql`${table.endpointClass} in ('responses', 'input_tokens', 'compact', 'files_create', 'files_retrieve', 'files_content', 'files_list', 'files_delete', 'batches_create', 'batches_retrieve', 'batches_cancel')`,
    ),
    check(
      "provider_operation_nodes_purpose_check",
      sql`${table.purpose} in ('generation', 'reconciliation_generation', 'admission_count', 'compaction', 'file_upload', 'file_retrieve', 'file_content_ingestion', 'file_inventory', 'file_delete', 'batch_create', 'batch_retrieve', 'batch_cancel')`,
    ),
    check(
      "provider_operation_nodes_projection_hash_check",
      sql`${table.projectionHash} ~ '^[a-f0-9]{64}$'`,
    ),
    check(
      "provider_operation_nodes_budget_check",
      sql`${table.worstCaseInputTokens} >= 0
        and ${table.worstCaseOutputTokens} >= 0
        and ${table.worstCaseNanoUsd} > 0
        and ${table.worstCaseInputTokens} <= ${safeIntegerUpperBound}
        and ${table.worstCaseOutputTokens} <= ${safeIntegerUpperBound}
        and ${table.worstCaseNanoUsd} <= ${safeIntegerUpperBound}`,
    ),
    check(
      "provider_operation_nodes_predecessor_shape_check",
      sql`(${table.predecessorNodeId} is null and ${table.allowedPredecessorOutcome} is null)
        or (${table.predecessorNodeId} is not null and ${table.allowedPredecessorOutcome} in ('validated', 'validated_count', 'validated_fit', 'validated_over_limit', 'ecr_summary', 'ecr_tool_continuation'))`,
    ),
  ],
);

export const providerOperationAvailabilityBindings = pgTable(
  "provider_operation_availability_bindings",
  {
    nodeId: uuid("node_id").primaryKey(),
    graphId: uuid("graph_id")
      .notNull()
      .references(() => providerOperationGraphs.graphId, {
        onDelete: "restrict",
      }),
    gateId: uuid("gate_id")
      .notNull()
      .references(() => providerAvailabilityGates.gateId, {
        onDelete: "restrict",
      }),
    observedRevision: bigint("observed_revision", { mode: "number" }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    uniqueIndex("provider_operation_availability_bindings_scope_unique").on(
      table.fixtureNamespace,
      table.graphId,
      table.nodeId,
    ),
    foreignKey({
      name: "provider_operation_availability_bindings_node_fk",
      columns: [table.fixtureNamespace, table.graphId, table.nodeId],
      foreignColumns: [
        providerOperationNodes.fixtureNamespace,
        providerOperationNodes.graphId,
        providerOperationNodes.nodeId,
      ],
    }).onDelete("restrict"),
    foreignKey({
      name: "provider_operation_availability_bindings_gate_fk",
      columns: [table.fixtureNamespace, table.gateId],
      foreignColumns: [
        providerAvailabilityGates.fixtureNamespace,
        providerAvailabilityGates.gateId,
      ],
    }).onDelete("restrict"),
    check(
      "provider_operation_availability_bindings_revision_check",
      sql`${table.observedRevision} > 0 and ${table.observedRevision} <= ${safeIntegerUpperBound}`,
    ),
  ],
);

export const providerFileOperationBindings = pgTable(
  "provider_file_operation_bindings",
  {
    nodeId: uuid("node_id").primaryKey(),
    graphId: uuid("graph_id")
      .notNull()
      .references(() => providerOperationGraphs.graphId, {
        onDelete: "restrict",
      }),
    lifecycleProfileDigest: text("lifecycle_profile_digest").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    uniqueIndex("provider_file_operation_bindings_scope_unique").on(
      table.fixtureNamespace,
      table.graphId,
      table.nodeId,
    ),
    foreignKey({
      name: "provider_file_operation_bindings_node_fk",
      columns: [table.fixtureNamespace, table.graphId, table.nodeId],
      foreignColumns: [
        providerOperationNodes.fixtureNamespace,
        providerOperationNodes.graphId,
        providerOperationNodes.nodeId,
      ],
    }).onDelete("restrict"),
    check(
      "provider_file_operation_bindings_digest_check",
      sql`${table.lifecycleProfileDigest} ~ '^[a-f0-9]{64}$'`,
    ),
  ],
);

export const providerBatchOperationBindings = pgTable(
  "provider_batch_operation_bindings",
  {
    nodeId: uuid("node_id").primaryKey(),
    graphId: uuid("graph_id")
      .notNull()
      .references(() => providerOperationGraphs.graphId, {
        onDelete: "restrict",
      }),
    reconciliationProfileDigest: text(
      "reconciliation_profile_digest",
    ).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    uniqueIndex("provider_batch_operation_bindings_scope_unique").on(
      table.fixtureNamespace,
      table.graphId,
      table.nodeId,
    ),
    foreignKey({
      name: "provider_batch_operation_bindings_node_fk",
      columns: [table.fixtureNamespace, table.graphId, table.nodeId],
      foreignColumns: [
        providerOperationNodes.fixtureNamespace,
        providerOperationNodes.graphId,
        providerOperationNodes.nodeId,
      ],
    }).onDelete("restrict"),
    check(
      "provider_batch_operation_bindings_digest_check",
      sql`${table.reconciliationProfileDigest} ~ '^[a-f0-9]{64}$'`,
    ),
  ],
);

export const providerOperationSemanticBindings = pgTable(
  "provider_operation_semantic_bindings",
  {
    nodeId: uuid("node_id").primaryKey(),
    graphId: uuid("graph_id")
      .notNull()
      .references(() => providerOperationGraphs.graphId, {
        onDelete: "restrict",
      }),
    breakerId: uuid("breaker_id")
      .notNull()
      .references(() => providerSemanticBreakers.breakerId, {
        onDelete: "restrict",
      }),
    observedRevision: bigint("observed_revision", { mode: "number" }).notNull(),
    providerExecutionProfileDigest: text(
      "provider_execution_profile_digest",
    ).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    uniqueIndex("provider_operation_semantic_bindings_scope_unique").on(
      table.fixtureNamespace,
      table.graphId,
      table.nodeId,
    ),
    foreignKey({
      name: "provider_operation_semantic_bindings_node_fk",
      columns: [table.fixtureNamespace, table.graphId, table.nodeId],
      foreignColumns: [
        providerOperationNodes.fixtureNamespace,
        providerOperationNodes.graphId,
        providerOperationNodes.nodeId,
      ],
    }).onDelete("restrict"),
    foreignKey({
      name: "provider_operation_semantic_bindings_breaker_fk",
      columns: [table.fixtureNamespace, table.breakerId],
      foreignColumns: [
        providerSemanticBreakers.fixtureNamespace,
        providerSemanticBreakers.breakerId,
      ],
    }).onDelete("restrict"),
    check(
      "provider_operation_semantic_bindings_revision_check",
      sql`${table.observedRevision} > 0 and ${table.observedRevision} <= ${safeIntegerUpperBound}`,
    ),
    check(
      "provider_operation_semantic_bindings_digest_check",
      sql`${table.providerExecutionProfileDigest} ~ '^[a-f0-9]{64}$'`,
    ),
  ],
);

export const providerOperationContinuityBindings = pgTable(
  "provider_operation_continuity_bindings",
  {
    nodeId: uuid("node_id").primaryKey(),
    graphId: uuid("graph_id")
      .notNull()
      .references(() => providerOperationGraphs.graphId, {
        onDelete: "restrict",
      }),
    breakerId: uuid("breaker_id")
      .notNull()
      .references(() => providerSemanticBreakers.breakerId, {
        onDelete: "restrict",
      }),
    observedRevision: bigint("observed_revision", { mode: "number" }).notNull(),
    providerExecutionProfileDigest: text(
      "provider_execution_profile_digest",
    ).notNull(),
    continuityProfileDigest: text("continuity_profile_digest").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    uniqueIndex("provider_operation_continuity_bindings_scope_unique").on(
      table.fixtureNamespace,
      table.graphId,
      table.nodeId,
    ),
    foreignKey({
      name: "provider_operation_continuity_bindings_node_fk",
      columns: [table.fixtureNamespace, table.graphId, table.nodeId],
      foreignColumns: [
        providerOperationNodes.fixtureNamespace,
        providerOperationNodes.graphId,
        providerOperationNodes.nodeId,
      ],
    }).onDelete("restrict"),
    foreignKey({
      name: "provider_operation_continuity_bindings_breaker_fk",
      columns: [table.fixtureNamespace, table.breakerId],
      foreignColumns: [
        providerSemanticBreakers.fixtureNamespace,
        providerSemanticBreakers.breakerId,
      ],
    }).onDelete("restrict"),
    check(
      "provider_operation_continuity_bindings_revision_check",
      sql`${table.observedRevision} > 0 and ${table.observedRevision} <= ${safeIntegerUpperBound}`,
    ),
    check(
      "provider_operation_continuity_bindings_digest_check",
      sql`${table.providerExecutionProfileDigest} ~ '^[a-f0-9]{64}$'
        and ${table.continuityProfileDigest} ~ '^[a-f0-9]{64}$'`,
    ),
  ],
);

export const providerCountedGenerationBindings = pgTable(
  "provider_counted_generation_bindings",
  {
    nodeId: uuid("node_id").primaryKey(),
    graphId: uuid("graph_id")
      .notNull()
      .references(() => providerOperationGraphs.graphId, {
        onDelete: "restrict",
      }),
    countNodeId: uuid("count_node_id").notNull(),
    breakerId: uuid("breaker_id")
      .notNull()
      .references(() => providerCountReconciliationBreakers.breakerId, {
        onDelete: "restrict",
      }),
    observedRevision: bigint("observed_revision", { mode: "number" }).notNull(),
    providerExecutionProfileDigest: text(
      "provider_execution_profile_digest",
    ).notNull(),
    bundleDigest: text("bundle_digest").notNull(),
    countProjectionDigest: text("count_projection_digest").notNull(),
    generationProjectionDigest: text("generation_projection_digest").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    uniqueIndex("provider_counted_generation_bindings_scope_unique").on(
      table.fixtureNamespace,
      table.graphId,
      table.nodeId,
    ),
    uniqueIndex("provider_counted_generation_bindings_count_unique").on(
      table.fixtureNamespace,
      table.graphId,
      table.countNodeId,
    ),
    foreignKey({
      name: "provider_counted_generation_bindings_generation_node_fk",
      columns: [table.fixtureNamespace, table.graphId, table.nodeId],
      foreignColumns: [
        providerOperationNodes.fixtureNamespace,
        providerOperationNodes.graphId,
        providerOperationNodes.nodeId,
      ],
    }).onDelete("restrict"),
    foreignKey({
      name: "provider_counted_generation_bindings_count_node_fk",
      columns: [table.fixtureNamespace, table.graphId, table.countNodeId],
      foreignColumns: [
        providerOperationNodes.fixtureNamespace,
        providerOperationNodes.graphId,
        providerOperationNodes.nodeId,
      ],
    }).onDelete("restrict"),
    foreignKey({
      name: "provider_counted_generation_bindings_breaker_fk",
      columns: [table.fixtureNamespace, table.breakerId],
      foreignColumns: [
        providerCountReconciliationBreakers.fixtureNamespace,
        providerCountReconciliationBreakers.breakerId,
      ],
    }).onDelete("restrict"),
    check(
      "provider_counted_generation_bindings_revision_check",
      sql`${table.observedRevision} > 0 and ${table.observedRevision} <= ${safeIntegerUpperBound}`,
    ),
    check(
      "provider_counted_generation_bindings_digest_check",
      sql`${table.providerExecutionProfileDigest} ~ '^[a-f0-9]{64}$'
        and ${table.bundleDigest} ~ '^[a-f0-9]{64}$'
        and ${table.countProjectionDigest} ~ '^[a-f0-9]{64}$'
        and ${table.generationProjectionDigest} ~ '^[a-f0-9]{64}$'`,
    ),
  ],
);

export const providerCountAdmissionBindings = pgTable(
  "provider_count_admission_bindings",
  {
    bindingId: uuid("binding_id").primaryKey(),
    graphId: uuid("graph_id")
      .notNull()
      .references(() => providerOperationGraphs.graphId, {
        onDelete: "restrict",
      }),
    countNodeId: uuid("count_node_id").notNull(),
    primaryNodeId: uuid("primary_node_id").notNull(),
    fallbackNodeId: uuid("fallback_node_id"),
    branchGroupKey: text("branch_group_key").notNull(),
    admissionProfileDigest: text("admission_profile_digest").notNull(),
    providerExecutionProfileDigest: text(
      "provider_execution_profile_digest",
    ).notNull(),
    reconciliationProfileDigest: text(
      "reconciliation_profile_digest",
    ).notNull(),
    preCountDecisionDigest: text("pre_count_decision_digest").notNull(),
    qualificationEvidenceDigest: text(
      "qualification_evidence_digest",
    ).notNull(),
    countExposureReserveNanoUsd: bigint("count_exposure_reserve_nano_usd", {
      mode: "number",
    }).notNull(),
    primaryProjectionDigest: text("primary_projection_digest").notNull(),
    fallbackProjectionDigest: text("fallback_projection_digest"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    uniqueIndex("provider_count_admission_bindings_scope_unique").on(
      table.fixtureNamespace,
      table.graphId,
      table.branchGroupKey,
    ),
    uniqueIndex("provider_count_admission_bindings_identity_unique").on(
      table.fixtureNamespace,
      table.graphId,
      table.bindingId,
    ),
    uniqueIndex("provider_count_admission_bindings_count_unique").on(
      table.fixtureNamespace,
      table.graphId,
      table.countNodeId,
    ),
    foreignKey({
      name: "provider_count_admission_bindings_count_node_fk",
      columns: [table.fixtureNamespace, table.graphId, table.countNodeId],
      foreignColumns: [
        providerOperationNodes.fixtureNamespace,
        providerOperationNodes.graphId,
        providerOperationNodes.nodeId,
      ],
    }).onDelete("restrict"),
    foreignKey({
      name: "provider_count_admission_bindings_primary_node_fk",
      columns: [table.fixtureNamespace, table.graphId, table.primaryNodeId],
      foreignColumns: [
        providerOperationNodes.fixtureNamespace,
        providerOperationNodes.graphId,
        providerOperationNodes.nodeId,
      ],
    }).onDelete("restrict"),
    foreignKey({
      name: "provider_count_admission_bindings_fallback_node_fk",
      columns: [table.fixtureNamespace, table.graphId, table.fallbackNodeId],
      foreignColumns: [
        providerOperationNodes.fixtureNamespace,
        providerOperationNodes.graphId,
        providerOperationNodes.nodeId,
      ],
    }).onDelete("restrict"),
    check(
      "provider_count_admission_bindings_identity_check",
      sql`${table.admissionProfileDigest} ~ '^[a-f0-9]{64}$'
        and ${table.providerExecutionProfileDigest} ~ '^[a-f0-9]{64}$'
        and ${table.reconciliationProfileDigest} ~ '^[a-f0-9]{64}$'
        and ${table.preCountDecisionDigest} ~ '^[a-f0-9]{64}$'
        and ${table.qualificationEvidenceDigest} ~ '^[a-f0-9]{64}$'
        and ${table.primaryProjectionDigest} ~ '^[a-f0-9]{64}$'
        and (${table.fallbackProjectionDigest} is null or ${table.fallbackProjectionDigest} ~ '^[a-f0-9]{64}$')
        and ${table.countExposureReserveNanoUsd} > 0
        and ${table.countExposureReserveNanoUsd} <= ${safeIntegerUpperBound}`,
    ),
    check(
      "provider_count_admission_bindings_fallback_shape_check",
      sql`(${table.fallbackNodeId} is null and ${table.fallbackProjectionDigest} is null)
        or (${table.fallbackNodeId} is not null and ${table.fallbackProjectionDigest} is not null)`,
    ),
  ],
);

export const providerOperationBranches = pgTable(
  "provider_operation_branches",
  {
    branchId: uuid("branch_id").defaultRandom().primaryKey(),
    graphId: uuid("graph_id")
      .notNull()
      .references(() => providerOperationGraphs.graphId, {
        onDelete: "restrict",
      }),
    branchGroupKey: text("branch_group_key").notNull(),
    state: text("state").notNull().default("pending"),
    selectedNodeId: uuid("selected_node_id"),
    version: bigint("version", { mode: "number" }).notNull().default(1),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    uniqueIndex("provider_operation_branches_group_unique").on(
      table.fixtureNamespace,
      table.graphId,
      table.branchGroupKey,
    ),
    foreignKey({
      name: "provider_operation_branches_selected_node_fk",
      columns: [table.fixtureNamespace, table.graphId, table.selectedNodeId],
      foreignColumns: [
        providerOperationNodes.fixtureNamespace,
        providerOperationNodes.graphId,
        providerOperationNodes.nodeId,
      ],
    }).onDelete("restrict"),
    check(
      "provider_operation_branches_state_check",
      sql`${table.state} in ('pending', 'primary_selected', 'fallback_selected', 'terminated')`,
    ),
    check(
      "provider_operation_branches_shape_check",
      sql`(${table.state} = 'pending' and ${table.selectedNodeId} is null)
        or (${table.state} in ('primary_selected', 'fallback_selected') and ${table.selectedNodeId} is not null)
        or (${table.state} = 'terminated' and ${table.selectedNodeId} is null)`,
    ),
    check(
      "provider_operation_branches_version_check",
      sql`${table.version} > 0 and ${table.version} <= ${safeIntegerUpperBound}`,
    ),
  ],
);

export const providerBudgetReservations = pgTable(
  "provider_budget_reservations",
  {
    reservationId: uuid("reservation_id").primaryKey(),
    graphId: uuid("graph_id")
      .notNull()
      .references(() => providerOperationGraphs.graphId, {
        onDelete: "restrict",
      }),
    state: text("state").notNull(),
    revision: bigint("revision", { mode: "number" }).notNull(),
    reservedInputTokens: bigint("reserved_input_tokens", {
      mode: "number",
    }).notNull(),
    reservedOutputTokens: bigint("reserved_output_tokens", {
      mode: "number",
    }).notNull(),
    reservedNanoUsd: bigint("reserved_nano_usd", { mode: "number" }).notNull(),
    committedInputTokens: bigint("committed_input_tokens", {
      mode: "number",
    })
      .notNull()
      .default(0),
    committedOutputTokens: bigint("committed_output_tokens", {
      mode: "number",
    })
      .notNull()
      .default(0),
    committedNanoUsd: bigint("committed_nano_usd", { mode: "number" })
      .notNull()
      .default(0),
    actualInputTokens: bigint("actual_input_tokens", { mode: "number" })
      .notNull()
      .default(0),
    actualOutputTokens: bigint("actual_output_tokens", { mode: "number" })
      .notNull()
      .default(0),
    actualNanoUsd: bigint("actual_nano_usd", { mode: "number" })
      .notNull()
      .default(0),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    uniqueIndex("provider_budget_reservations_graph_unique").on(
      table.fixtureNamespace,
      table.graphId,
    ),
    check(
      "provider_budget_reservations_state_check",
      sql`${table.state} in ('denied', 'reserved', 'retained_unknown', 'overrun', 'settled', 'released')`,
    ),
    check(
      "provider_budget_reservations_revision_check",
      sql`${table.revision} > 0 and ${table.revision} <= ${safeIntegerUpperBound}`,
    ),
    check(
      "provider_budget_reservations_amount_check",
      sql`${table.reservedInputTokens} >= 0
        and ${table.reservedOutputTokens} >= 0
        and ${table.reservedNanoUsd} >= 0
        and ${table.committedInputTokens} >= 0
        and ${table.committedOutputTokens} >= 0
        and ${table.committedNanoUsd} >= 0
        and ${table.actualInputTokens} >= 0
        and ${table.actualOutputTokens} >= 0
        and ${table.actualNanoUsd} >= 0
        and ${table.committedInputTokens} <= ${table.reservedInputTokens}
        and ${table.committedOutputTokens} <= ${table.reservedOutputTokens}
        and ${table.committedNanoUsd} <= ${table.reservedNanoUsd}`,
    ),
    check(
      "provider_budget_reservations_state_shape_check",
      sql`(${table.state} = 'denied'
          and ${table.reservedInputTokens} = 0
          and ${table.reservedOutputTokens} = 0
          and ${table.reservedNanoUsd} = 0)
        or (${table.state} <> 'denied'
          and ${table.reservedNanoUsd} > 0)`,
    ),
  ],
);

export const providerNodeBudgetTruth = pgTable(
  "provider_node_budget_truth",
  {
    nodeId: uuid("node_id").primaryKey(),
    graphId: uuid("graph_id")
      .notNull()
      .references(() => providerOperationGraphs.graphId, {
        onDelete: "restrict",
      }),
    state: text("state").notNull(),
    revision: bigint("revision", { mode: "number" }).notNull(),
    costPosture: text("cost_posture").notNull(),
    reservedInputTokens: bigint("reserved_input_tokens", {
      mode: "number",
    }).notNull(),
    reservedOutputTokens: bigint("reserved_output_tokens", {
      mode: "number",
    }).notNull(),
    reservedNanoUsd: bigint("reserved_nano_usd", { mode: "number" }).notNull(),
    actualInputTokens: bigint("actual_input_tokens", { mode: "number" }),
    actualOutputTokens: bigint("actual_output_tokens", { mode: "number" }),
    actualNanoUsd: bigint("actual_nano_usd", { mode: "number" }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    uniqueIndex("provider_node_budget_truth_scope_unique").on(
      table.fixtureNamespace,
      table.graphId,
      table.nodeId,
    ),
    foreignKey({
      name: "provider_node_budget_truth_node_fk",
      columns: [table.fixtureNamespace, table.graphId, table.nodeId],
      foreignColumns: [
        providerOperationNodes.fixtureNamespace,
        providerOperationNodes.graphId,
        providerOperationNodes.nodeId,
      ],
    }).onDelete("restrict"),
    check(
      "provider_node_budget_truth_state_check",
      sql`${table.state} in ('reserved', 'committed', 'retained_unknown', 'settled', 'released', 'overrun')`,
    ),
    check(
      "provider_node_budget_truth_posture_check",
      sql`${table.costPosture} in ('reserved', 'actual_known', 'retained_unknown', 'released')`,
    ),
    check(
      "provider_node_budget_truth_revision_check",
      sql`${table.revision} > 0 and ${table.revision} <= ${safeIntegerUpperBound}`,
    ),
    check(
      "provider_node_budget_truth_amount_check",
      sql`${table.reservedInputTokens} >= 0
        and ${table.reservedOutputTokens} >= 0
        and ${table.reservedNanoUsd} > 0
        and ${table.reservedInputTokens} <= ${safeIntegerUpperBound}
        and ${table.reservedOutputTokens} <= ${safeIntegerUpperBound}
        and ${table.reservedNanoUsd} <= ${safeIntegerUpperBound}
        and (${table.actualInputTokens} is null or (${table.actualInputTokens} >= 0 and ${table.actualInputTokens} <= ${safeIntegerUpperBound}))
        and (${table.actualOutputTokens} is null or (${table.actualOutputTokens} >= 0 and ${table.actualOutputTokens} <= ${safeIntegerUpperBound}))
        and (${table.actualNanoUsd} is null or (${table.actualNanoUsd} >= 0 and ${table.actualNanoUsd} <= ${safeIntegerUpperBound}))`,
    ),
    check(
      "provider_node_budget_truth_shape_check",
      sql`(((${table.state} in ('reserved', 'committed') and ${table.costPosture} = 'reserved')
          or (${table.state} = 'retained_unknown' and ${table.costPosture} = 'retained_unknown')
          or (${table.state} in ('settled', 'overrun') and ${table.costPosture} = 'actual_known')
          or (${table.state} = 'released' and ${table.costPosture} = 'released'))
        and ((${table.costPosture} in ('reserved', 'retained_unknown', 'released')
          and ${table.actualInputTokens} is null
          and ${table.actualOutputTokens} is null
          and ${table.actualNanoUsd} is null)
        or (${table.costPosture} = 'actual_known'
          and ${table.actualInputTokens} is not null
          and ${table.actualOutputTokens} is not null
          and ${table.actualNanoUsd} is not null)))`,
    ),
  ],
);

export const providerExposureAttempts = pgTable(
  "provider_exposure_attempts",
  {
    attemptId: uuid("attempt_id").primaryKey(),
    qualificationEpochId: uuid("qualification_epoch_id").references(
      (): AnyPgColumn => providerSemanticQualificationEpochs.epochId,
      { onDelete: "restrict" },
    ),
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
    clientRequestId: uuid("client_request_id").notNull(),
    availabilityGateId: uuid("availability_gate_id").references(
      () => providerAvailabilityGates.gateId,
      { onDelete: "restrict" },
    ),
    availabilityRevision: bigint("availability_revision", { mode: "number" }),
    semanticBreakerId: uuid("semantic_breaker_id").references(
      () => providerSemanticBreakers.breakerId,
      { onDelete: "restrict" },
    ),
    semanticBreakerRevision: bigint("semantic_breaker_revision", {
      mode: "number",
    }),
    providerExecutionProfileDigest: text("provider_execution_profile_digest"),
    continuityBreakerId: uuid("continuity_breaker_id").references(
      () => providerSemanticBreakers.breakerId,
      { onDelete: "restrict" },
    ),
    continuityBreakerRevision: bigint("continuity_breaker_revision", {
      mode: "number",
    }),
    continuityProfileDigest: text("continuity_profile_digest"),
    providerFilesLifecycleProfileDigest: text(
      "provider_files_lifecycle_profile_digest",
    ),
    providerBatchReconciliationProfileDigest: text(
      "provider_batch_reconciliation_profile_digest",
    ),
    countReconciliationBreakerId: uuid(
      "count_reconciliation_breaker_id",
    ).references(() => providerCountReconciliationBreakers.breakerId, {
      onDelete: "restrict",
    }),
    countReconciliationBreakerRevision: bigint(
      "count_reconciliation_breaker_revision",
      { mode: "number" },
    ),
    countedGenerationBundleDigest: text("counted_generation_bundle_digest"),
    providerRequestId: text("provider_request_id"),
    providerOutcome: text("provider_outcome").notNull(),
    validationOutcome: text("validation_outcome").notNull(),
    validationOutcomeCode: text("validation_outcome_code"),
    publicationOutcome: text("publication_outcome").notNull(),
    failureClass: text("failure_class"),
    actualInputTokens: bigint("actual_input_tokens", { mode: "number" }),
    actualOutputTokens: bigint("actual_output_tokens", { mode: "number" }),
    actualNanoUsd: bigint("actual_nano_usd", { mode: "number" }),
    providerHttpStatus: integer("provider_http_status"),
    retryAfterMs: bigint("retry_after_ms", { mode: "number" }),
    rateLimitLimitRequests: bigint("rate_limit_limit_requests", {
      mode: "number",
    }),
    rateLimitRemainingRequests: bigint("rate_limit_remaining_requests", {
      mode: "number",
    }),
    rateLimitLimitTokens: bigint("rate_limit_limit_tokens", { mode: "number" }),
    rateLimitRemainingTokens: bigint("rate_limit_remaining_tokens", {
      mode: "number",
    }),
    rateLimitResetRequestsMs: bigint("rate_limit_reset_requests_ms", {
      mode: "number",
    }),
    rateLimitResetTokensMs: bigint("rate_limit_reset_tokens_ms", {
      mode: "number",
    }),
    rateLimitLimitProjectTokens: bigint("rate_limit_limit_project_tokens", {
      mode: "number",
    }),
    rateLimitRemainingProjectTokens: bigint(
      "rate_limit_remaining_project_tokens",
      { mode: "number" },
    ),
    rateLimitResetProjectTokensMs: bigint(
      "rate_limit_reset_project_tokens_ms",
      { mode: "number" },
    ),
    dispatchedAt: timestamp("dispatched_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    providerTerminalAt: timestamp("provider_terminal_at", {
      withTimezone: true,
    }),
    validatedAt: timestamp("validated_at", { withTimezone: true }),
    publishedAt: timestamp("published_at", { withTimezone: true }),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    uniqueIndex("provider_exposure_attempts_node_unique").on(
      table.fixtureNamespace,
      table.graphId,
      table.nodeId,
    ),
    uniqueIndex("provider_exposure_attempts_epoch_unique")
      .on(table.fixtureNamespace, table.qualificationEpochId)
      .where(sql`${table.qualificationEpochId} is not null`),
    uniqueIndex("provider_exposure_attempts_client_request_unique").on(
      table.clientRequestId,
    ),
    index("provider_exposure_attempts_graph_dispatched_idx").on(
      table.fixtureNamespace,
      table.graphId,
      table.dispatchedAt,
    ),
    check(
      "provider_exposure_attempts_provider_outcome_check",
      sql`${table.providerOutcome} in ('dispatched', 'completed', 'count_completed', 'failed', 'delivery_unknown', 'runtime_known')`,
    ),
    check(
      "provider_exposure_attempts_validation_outcome_check",
      sql`${table.validationOutcome} in ('pending', 'validated', 'rejected')`,
    ),
    check(
      "provider_exposure_attempts_publication_outcome_check",
      sql`${table.publicationOutcome} in ('withheld', 'published')`,
    ),
    check(
      "provider_exposure_attempts_provider_shape_check",
      sql`(${table.providerOutcome} = 'dispatched'
          and ${table.providerRequestId} is null
          and ${table.providerTerminalAt} is null
          and ${table.failureClass} is null
          and ${table.actualInputTokens} is null
          and ${table.actualOutputTokens} is null
          and ${table.actualNanoUsd} is null)
        or (${table.providerOutcome} = 'completed'
          and ${table.providerRequestId} is not null
          and ${table.providerTerminalAt} is not null
          and ${table.failureClass} is null
          and ${table.actualInputTokens} is not null
          and ${table.actualOutputTokens} is not null
          and ${table.actualNanoUsd} is not null)
        or (${table.providerOutcome} = 'count_completed'
          and ${table.providerRequestId} is not null
          and ${table.providerTerminalAt} is not null
          and ${table.failureClass} is null
          and ${table.actualInputTokens} is null
          and ${table.actualOutputTokens} is null
          and ${table.actualNanoUsd} is null)
        or (${table.providerOutcome} = 'failed'
          and ${table.providerTerminalAt} is not null
          and ${table.failureClass} is not null
          and ${table.actualInputTokens} is null
          and ${table.actualOutputTokens} is null
          and ${table.actualNanoUsd} is null)
        or (${table.providerOutcome} = 'delivery_unknown'
          and ${table.providerTerminalAt} is not null
          and ${table.failureClass} is not null
          and ${table.actualInputTokens} is null
          and ${table.actualOutputTokens} is null
          and ${table.actualNanoUsd} is null)
        or (${table.providerOutcome} = 'runtime_known'
          and ${table.providerTerminalAt} is not null
          and ${table.actualInputTokens} is null
          and ${table.actualOutputTokens} is null
          and ${table.actualNanoUsd} is null
          and ((${table.validationOutcome} = 'validated'
              and ${table.failureClass} is null)
            or (${table.validationOutcome} = 'rejected'
              and ${table.failureClass} is not null)))`,
    ),
    check(
      "provider_exposure_attempts_validation_shape_check",
      sql`(${table.validationOutcome} = 'pending'
          and ${table.validationOutcomeCode} is null
          and ${table.validatedAt} is null)
        or (${table.validationOutcome} in ('validated', 'rejected')
          and ${table.validationOutcomeCode} is not null
          and ${table.validatedAt} is not null)`,
    ),
    check(
      "provider_exposure_attempts_validation_provider_check",
      sql`(${table.validationOutcome} = 'pending'
          and ${table.providerOutcome} in ('dispatched', 'completed'))
        or (${table.validationOutcome} = 'validated'
          and ${table.providerOutcome} in ('completed', 'count_completed', 'runtime_known'))
        or (${table.validationOutcome} = 'rejected'
          and ${table.providerOutcome} in ('completed', 'failed', 'delivery_unknown', 'runtime_known'))`,
    ),
    check(
      "provider_exposure_attempts_publication_shape_check",
      sql`(${table.publicationOutcome} = 'withheld' and ${table.publishedAt} is null)
        or (${table.publicationOutcome} = 'published'
          and ${table.providerOutcome} in ('completed', 'runtime_known')
          and ${table.validationOutcome} = 'validated'
          and ${table.publishedAt} is not null)`,
    ),
    check(
      "provider_exposure_attempts_usage_check",
      sql`(${table.actualInputTokens} is null
          and ${table.actualOutputTokens} is null
          and ${table.actualNanoUsd} is null)
        or (${table.actualInputTokens} >= 0
          and ${table.actualOutputTokens} >= 0
          and ${table.actualNanoUsd} >= 0)`,
    ),
    check(
      "provider_exposure_attempts_content_safe_code_check",
      sql`(${table.providerRequestId} is null or ${table.providerRequestId} ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$')
        and (${table.failureClass} is null or ${table.failureClass} ~ '^[a-z0-9]+(_[a-z0-9]+)*$')
        and (${table.validationOutcomeCode} is null or ${table.validationOutcomeCode} ~ '^[a-z0-9]+(_[a-z0-9]+)*$')`,
    ),
    check(
      "provider_exposure_attempts_availability_shape_check",
      sql`(${table.availabilityGateId} is null and ${table.availabilityRevision} is null)
        or (${table.availabilityGateId} is not null
          and ${table.availabilityRevision} > 0
          and ${table.availabilityRevision} <= ${safeIntegerUpperBound})`,
    ),
    check(
      "provider_exposure_attempts_semantic_shape_check",
      sql`(${table.semanticBreakerId} is null
          and ${table.semanticBreakerRevision} is null
          and ${table.providerExecutionProfileDigest} is null)
        or (${table.semanticBreakerId} is not null
          and ${table.semanticBreakerRevision} > 0
          and ${table.semanticBreakerRevision} <= ${safeIntegerUpperBound}
          and ${table.providerExecutionProfileDigest} ~ '^[a-f0-9]{64}$')`,
    ),
    check(
      "provider_exposure_attempts_provider_fence_shape_check",
      sql`(${table.availabilityGateId} is null
          and ${table.semanticBreakerId} is null
          and ${table.providerFilesLifecycleProfileDigest} is null
          and ${table.providerBatchReconciliationProfileDigest} is null)
        or (${table.availabilityGateId} is not null
          and ${table.semanticBreakerId} is not null
          and ${table.providerFilesLifecycleProfileDigest} is null
          and ${table.providerBatchReconciliationProfileDigest} is null)
        or (${table.availabilityGateId} is not null
          and ${table.semanticBreakerId} is null
          and ${table.providerFilesLifecycleProfileDigest} ~ '^[a-f0-9]{64}$'
          and ${table.providerBatchReconciliationProfileDigest} is null)
        or (${table.availabilityGateId} is not null
          and ${table.semanticBreakerId} is null
          and ${table.providerFilesLifecycleProfileDigest} is null
          and ${table.providerBatchReconciliationProfileDigest} ~ '^[a-f0-9]{64}$')`,
    ),
    check(
      "provider_exposure_attempts_continuity_shape_check",
      sql`(${table.continuityBreakerId} is null
          and ${table.continuityBreakerRevision} is null
          and ${table.continuityProfileDigest} is null)
        or (${table.continuityBreakerId} is not null
          and ${table.semanticBreakerId} is not null
          and ${table.continuityBreakerRevision} > 0
          and ${table.continuityBreakerRevision} <= ${safeIntegerUpperBound}
          and ${table.continuityProfileDigest} ~ '^[a-f0-9]{64}$')`,
    ),
    check(
      "provider_exposure_attempts_count_reconciliation_shape_check",
      sql`(${table.countReconciliationBreakerId} is null
          and ${table.countReconciliationBreakerRevision} is null
          and ${table.countedGenerationBundleDigest} is null)
        or (${table.countReconciliationBreakerId} is not null
          and ${table.countReconciliationBreakerRevision} > 0
          and ${table.countReconciliationBreakerRevision} <= ${safeIntegerUpperBound}
          and ${table.countedGenerationBundleDigest} ~ '^[a-f0-9]{64}$')`,
    ),
    check(
      "provider_exposure_attempts_metadata_shape_check",
      sql`(${table.providerHttpStatus} is null
          and ${table.retryAfterMs} is null
          and ${table.rateLimitLimitRequests} is null
          and ${table.rateLimitRemainingRequests} is null
          and ${table.rateLimitLimitTokens} is null
          and ${table.rateLimitRemainingTokens} is null
          and ${table.rateLimitResetRequestsMs} is null
          and ${table.rateLimitResetTokensMs} is null
          and ${table.rateLimitLimitProjectTokens} is null
          and ${table.rateLimitRemainingProjectTokens} is null
          and ${table.rateLimitResetProjectTokensMs} is null)
        or (${table.providerHttpStatus} between 100 and 599
          and (${table.retryAfterMs} is null or ${table.retryAfterMs} >= 0)
          and (${table.rateLimitLimitRequests} is null or ${table.rateLimitLimitRequests} >= 0)
          and (${table.rateLimitRemainingRequests} is null or ${table.rateLimitRemainingRequests} >= 0)
          and (${table.rateLimitLimitTokens} is null or ${table.rateLimitLimitTokens} >= 0)
          and (${table.rateLimitRemainingTokens} is null or ${table.rateLimitRemainingTokens} >= 0)
          and (${table.rateLimitResetRequestsMs} is null or ${table.rateLimitResetRequestsMs} >= 0)
          and (${table.rateLimitResetTokensMs} is null or ${table.rateLimitResetTokensMs} >= 0)
          and (${table.rateLimitLimitProjectTokens} is null or ${table.rateLimitLimitProjectTokens} >= 0)
          and (${table.rateLimitRemainingProjectTokens} is null or ${table.rateLimitRemainingProjectTokens} >= 0)
          and (${table.rateLimitResetProjectTokensMs} is null or ${table.rateLimitResetProjectTokensMs} >= 0))`,
    ),
  ],
);

export const providerCountAdmissionReceipts = pgTable(
  "provider_count_admission_receipts",
  {
    decisionId: uuid("decision_id").primaryKey(),
    bindingId: uuid("binding_id")
      .notNull()
      .references(() => providerCountAdmissionBindings.bindingId, {
        onDelete: "restrict",
      }),
    graphId: uuid("graph_id")
      .notNull()
      .references(() => providerOperationGraphs.graphId, {
        onDelete: "restrict",
      }),
    countAttemptId: uuid("count_attempt_id").references(
      () => providerExposureAttempts.attemptId,
      { onDelete: "restrict" },
    ),
    branchGroupKey: text("branch_group_key").notNull(),
    admissionProfileDigest: text("admission_profile_digest").notNull(),
    fitDecision: text("fit_decision").notNull(),
    branchState: text("branch_state").notNull(),
    outcomeCode: text("outcome_code").notNull(),
    countedInputTokens: bigint("counted_input_tokens", { mode: "number" }),
    reservedOutputTokens: bigint("reserved_output_tokens", { mode: "number" }),
    effectiveInputLimit: bigint("effective_input_limit", { mode: "number" }),
    pricingTierKey: text("pricing_tier_key"),
    maximumCostNanoUsd: bigint("maximum_cost_nano_usd", { mode: "number" }),
    selectedNodeId: uuid("selected_node_id"),
    selectedProjectionDigest: text("selected_projection_digest"),
    decisionDigest: text("decision_digest").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    uniqueIndex("provider_count_admission_receipts_scope_unique").on(
      table.fixtureNamespace,
      table.graphId,
      table.branchGroupKey,
    ),
    foreignKey({
      name: "provider_count_admission_receipts_selected_node_fk",
      columns: [table.fixtureNamespace, table.graphId, table.selectedNodeId],
      foreignColumns: [
        providerOperationNodes.fixtureNamespace,
        providerOperationNodes.graphId,
        providerOperationNodes.nodeId,
      ],
    }).onDelete("restrict"),
    check(
      "provider_count_admission_receipts_decision_check",
      sql`${table.fitDecision} in ('validated_fit', 'validated_over_limit', 'not_evaluated')
        and ${table.branchState} in ('primary_selected', 'fallback_selected', 'terminated')
        and ${table.outcomeCode} ~ '^[a-z0-9]+(_[a-z0-9]+)*$'
        and length(${table.outcomeCode}) <= 64`,
    ),
    check(
      "provider_count_admission_receipts_identity_check",
      sql`${table.admissionProfileDigest} ~ '^[a-f0-9]{64}$'
        and ${table.decisionDigest} ~ '^[a-f0-9]{64}$'
        and (${table.selectedProjectionDigest} is null or ${table.selectedProjectionDigest} ~ '^[a-f0-9]{64}$')`,
    ),
    check(
      "provider_count_admission_receipts_amount_check",
      sql`(${table.countedInputTokens} is null or (${table.countedInputTokens} >= 0 and ${table.countedInputTokens} <= ${safeIntegerUpperBound}))
        and (${table.reservedOutputTokens} is null or (${table.reservedOutputTokens} > 0 and ${table.reservedOutputTokens} <= ${safeIntegerUpperBound}))
        and (${table.effectiveInputLimit} is null or (${table.effectiveInputLimit} >= 0 and ${table.effectiveInputLimit} <= ${safeIntegerUpperBound}))
        and (${table.maximumCostNanoUsd} is null or (${table.maximumCostNanoUsd} >= 0 and ${table.maximumCostNanoUsd} <= ${safeIntegerUpperBound}))`,
    ),
    check(
      "provider_count_admission_receipts_shape_check",
      sql`(${table.fitDecision} = 'not_evaluated'
          and ${table.branchState} = 'terminated'
          and ${table.countAttemptId} is null
          and ${table.countedInputTokens} is null
          and ${table.reservedOutputTokens} is null
          and ${table.effectiveInputLimit} is null
          and ${table.pricingTierKey} is null
          and ${table.maximumCostNanoUsd} is null
          and ${table.selectedNodeId} is null
          and ${table.selectedProjectionDigest} is null)
        or (${table.fitDecision} in ('validated_fit', 'validated_over_limit')
          and ${table.countAttemptId} is not null
          and ${table.countedInputTokens} is not null
          and ${table.reservedOutputTokens} is not null
          and ${table.effectiveInputLimit} is not null
          and ${table.pricingTierKey} is not null
          and ${table.maximumCostNanoUsd} is not null
          and ((${table.branchState} in ('primary_selected', 'fallback_selected')
              and ${table.selectedNodeId} is not null
              and ${table.selectedProjectionDigest} is not null)
            or (${table.branchState} = 'terminated'
              and ${table.selectedNodeId} is null
              and ${table.selectedProjectionDigest} is null)))`,
    ),
  ],
);

export const providerInputTokenCountReceipts = pgTable(
  "provider_input_token_count_receipts",
  {
    attemptId: uuid("attempt_id")
      .primaryKey()
      .references(() => providerExposureAttempts.attemptId, {
        onDelete: "restrict",
      }),
    projectionDigest: text("projection_digest").notNull(),
    providerExecutionProfileDigest: text(
      "provider_execution_profile_digest",
    ).notNull(),
    availabilityGateId: uuid("availability_gate_id")
      .notNull()
      .references(() => providerAvailabilityGates.gateId, {
        onDelete: "restrict",
      }),
    observedAvailabilityRevision: bigint("observed_availability_revision", {
      mode: "number",
    }).notNull(),
    semanticBreakerId: uuid("semantic_breaker_id")
      .notNull()
      .references(() => providerSemanticBreakers.breakerId, {
        onDelete: "restrict",
      }),
    observedSemanticRevision: bigint("observed_semantic_revision", {
      mode: "number",
    }).notNull(),
    receiptVersion: text("receipt_version").notNull(),
    responseObject: text("response_object").notNull(),
    inputTokens: bigint("input_tokens", { mode: "number" }).notNull(),
    providerRequestId: text("provider_request_id").notNull(),
    clientRequestId: uuid("client_request_id").notNull(),
    providerHttpStatus: integer("provider_http_status").notNull(),
    metadataDigest: text("metadata_digest").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    uniqueIndex("provider_input_token_count_receipts_scope_unique").on(
      table.fixtureNamespace,
      table.attemptId,
    ),
    foreignKey({
      name: "provider_input_token_count_receipts_availability_fk",
      columns: [table.fixtureNamespace, table.availabilityGateId],
      foreignColumns: [
        providerAvailabilityGates.fixtureNamespace,
        providerAvailabilityGates.gateId,
      ],
    }).onDelete("restrict"),
    foreignKey({
      name: "provider_input_token_count_receipts_semantic_fk",
      columns: [table.fixtureNamespace, table.semanticBreakerId],
      foreignColumns: [
        providerSemanticBreakers.fixtureNamespace,
        providerSemanticBreakers.breakerId,
      ],
    }).onDelete("restrict"),
    check(
      "provider_input_token_count_receipts_revision_check",
      sql`${table.observedAvailabilityRevision} > 0
        and ${table.observedAvailabilityRevision} <= ${safeIntegerUpperBound}
        and ${table.observedSemanticRevision} > 0
        and ${table.observedSemanticRevision} <= ${safeIntegerUpperBound}`,
    ),
    check(
      "provider_input_token_count_receipts_contract_check",
      sql`${table.receiptVersion} = 'provider_input_token_count_receipt.v1'
        and ${table.responseObject} = 'response.input_tokens'
        and ${table.inputTokens} >= 0
        and ${table.inputTokens} <= ${safeIntegerUpperBound}
        and ${table.providerHttpStatus} between 200 and 299
        and ${table.projectionDigest} ~ '^[a-f0-9]{64}$'
        and ${table.providerExecutionProfileDigest} ~ '^[a-f0-9]{64}$'
        and ${table.metadataDigest} ~ '^[a-f0-9]{64}$'
        and ${table.providerRequestId} ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$'`,
    ),
  ],
);

export const providerSemanticValidationReceipts = pgTable(
  "provider_semantic_validation_receipts",
  {
    attemptId: uuid("attempt_id")
      .primaryKey()
      .references(() => providerExposureAttempts.attemptId, {
        onDelete: "restrict",
      }),
    breakerId: uuid("breaker_id")
      .notNull()
      .references(() => providerSemanticBreakers.breakerId, {
        onDelete: "restrict",
      }),
    observedBreakerRevision: bigint("observed_breaker_revision", {
      mode: "number",
    }).notNull(),
    resultingBreakerRevision: bigint("resulting_breaker_revision", {
      mode: "number",
    }).notNull(),
    providerExecutionProfileDigest: text(
      "provider_execution_profile_digest",
    ).notNull(),
    semanticEvidenceDigest: text("semantic_evidence_digest").notNull(),
    decision: text("decision").notNull(),
    outcomeCode: text("outcome_code").notNull(),
    evidenceVersion: text("evidence_version").notNull(),
    returnedModel: text("returned_model").notNull(),
    effectiveServiceTier: text("effective_service_tier").notNull(),
    storeEvidence: text("store_evidence").notNull(),
    conversationEvidence: text("conversation_evidence").notNull(),
    previousResponseEvidence: text("previous_response_evidence").notNull(),
    backgroundEvidence: text("background_evidence").notNull(),
    truncationEvidence: text("truncation_evidence").notNull(),
    reasoningContextEvidence: text("reasoning_context_evidence").notNull(),
    reasoningModeEvidence: text("reasoning_mode_evidence").notNull(),
    reasoningEffortEvidence: text("reasoning_effort_evidence").notNull(),
    reasoningSummaryEvidence: text("reasoning_summary_evidence").notNull(),
    textVerbosityEvidence: text("text_verbosity_evidence").notNull(),
    returnedToolsCount: integer("returned_tools_count").notNull(),
    inputTokens: bigint("input_tokens", { mode: "number" }).notNull(),
    outputTokens: bigint("output_tokens", { mode: "number" }).notNull(),
    totalTokens: bigint("total_tokens", { mode: "number" }).notNull(),
    cachedInputTokens: bigint("cached_input_tokens", {
      mode: "number",
    }).notNull(),
    cacheWriteTokens: bigint("cache_write_tokens", {
      mode: "number",
    }).notNull(),
    reasoningTokens: bigint("reasoning_tokens", { mode: "number" }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    uniqueIndex("provider_semantic_validation_receipts_scope_unique").on(
      table.fixtureNamespace,
      table.attemptId,
    ),
    foreignKey({
      name: "provider_semantic_validation_receipts_breaker_fk",
      columns: [table.fixtureNamespace, table.breakerId],
      foreignColumns: [
        providerSemanticBreakers.fixtureNamespace,
        providerSemanticBreakers.breakerId,
      ],
    }).onDelete("restrict"),
    check(
      "provider_semantic_validation_receipts_revision_check",
      sql`${table.observedBreakerRevision} > 0
        and ${table.observedBreakerRevision} <= ${safeIntegerUpperBound}
        and ${table.resultingBreakerRevision} >= ${table.observedBreakerRevision}
        and ${table.resultingBreakerRevision} <= ${safeIntegerUpperBound}`,
    ),
    check(
      "provider_semantic_validation_receipts_decision_check",
      sql`${table.decision} in ('validated', 'rejected')
        and ${table.outcomeCode} ~ '^[a-z0-9]+(_[a-z0-9]+)*$'
        and length(${table.outcomeCode}) <= 64`,
    ),
    check(
      "provider_semantic_validation_receipts_evidence_check",
      sql`${table.evidenceVersion} = 'provider_semantic_evidence.v1'
        and ${table.providerExecutionProfileDigest} ~ '^[a-f0-9]{64}$'
        and ${table.semanticEvidenceDigest} ~ '^[a-f0-9]{64}$'
        and ${table.returnedModel} ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$'
        and ${table.effectiveServiceTier} ~ '^[a-z0-9]+(_[a-z0-9]+)*$'
        and ${table.storeEvidence} ~ '^[a-z0-9]+(_[a-z0-9]+)*$'
        and ${table.conversationEvidence} ~ '^[a-z0-9]+(_[a-z0-9]+)*$'
        and ${table.previousResponseEvidence} ~ '^[a-z0-9]+(_[a-z0-9]+)*$'
        and ${table.backgroundEvidence} ~ '^[a-z0-9]+(_[a-z0-9]+)*$'
        and ${table.truncationEvidence} ~ '^[a-z0-9]+(_[a-z0-9]+)*$'
        and ${table.reasoningContextEvidence} ~ '^[a-z0-9]+(_[a-z0-9]+)*$'
        and ${table.reasoningModeEvidence} ~ '^[a-z0-9]+(_[a-z0-9]+)*$'
        and ${table.reasoningEffortEvidence} ~ '^[a-z0-9]+(_[a-z0-9]+)*$'
        and ${table.reasoningSummaryEvidence} ~ '^[a-z0-9]+(_[a-z0-9]+)*$'
        and ${table.textVerbosityEvidence} ~ '^[a-z0-9]+(_[a-z0-9]+)*$'`,
    ),
    check(
      "provider_semantic_validation_receipts_usage_check",
      sql`${table.returnedToolsCount} >= 0
        and ${table.inputTokens} >= 0
        and ${table.outputTokens} >= 0
        and ${table.totalTokens} >= 0
        and ${table.cachedInputTokens} >= 0
        and ${table.cacheWriteTokens} >= 0
        and ${table.reasoningTokens} >= 0
        and ${table.inputTokens} <= ${safeIntegerUpperBound}
        and ${table.outputTokens} <= ${safeIntegerUpperBound}
        and ${table.totalTokens} <= ${safeIntegerUpperBound}
        and ${table.cachedInputTokens} <= ${safeIntegerUpperBound}
        and ${table.cacheWriteTokens} <= ${safeIntegerUpperBound}
        and ${table.reasoningTokens} <= ${safeIntegerUpperBound}`,
    ),
  ],
);

export const providerContinuityValidationReceipts = pgTable(
  "provider_continuity_validation_receipts",
  {
    attemptId: uuid("attempt_id")
      .primaryKey()
      .references(() => providerExposureAttempts.attemptId, {
        onDelete: "restrict",
      }),
    breakerId: uuid("breaker_id")
      .notNull()
      .references(() => providerSemanticBreakers.breakerId, {
        onDelete: "restrict",
      }),
    observedBreakerRevision: bigint("observed_breaker_revision", {
      mode: "number",
    }).notNull(),
    resultingBreakerRevision: bigint("resulting_breaker_revision", {
      mode: "number",
    }).notNull(),
    providerExecutionProfileDigest: text(
      "provider_execution_profile_digest",
    ).notNull(),
    continuityProfileDigest: text("continuity_profile_digest").notNull(),
    evidenceDigest: text("evidence_digest").notNull(),
    semanticEvidenceDigest: text("semantic_evidence_digest").notNull(),
    outputDigest: text("output_digest").notNull(),
    lifecycleDecisionDigest: text("lifecycle_decision_digest").notNull(),
    evidenceVersion: text("evidence_version").notNull(),
    decision: text("decision").notNull(),
    outcomeCode: text("outcome_code").notNull(),
    itemCount: integer("item_count").notNull(),
    canonicalByteLength: bigint("canonical_byte_length", {
      mode: "number",
    }).notNull(),
    conservativeEstimatedTokens: bigint("conservative_estimated_tokens", {
      mode: "number",
    }).notNull(),
    dependencyDepth: bigint("dependency_depth", { mode: "number" }).notNull(),
    coverageEntries: bigint("coverage_entries", { mode: "number" }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    uniqueIndex("provider_continuity_validation_receipts_scope_unique").on(
      table.fixtureNamespace,
      table.attemptId,
    ),
    foreignKey({
      name: "provider_continuity_validation_receipts_breaker_fk",
      columns: [table.fixtureNamespace, table.breakerId],
      foreignColumns: [
        providerSemanticBreakers.fixtureNamespace,
        providerSemanticBreakers.breakerId,
      ],
    }).onDelete("restrict"),
    check(
      "provider_continuity_validation_receipts_revision_check",
      sql`${table.observedBreakerRevision} > 0
        and ${table.resultingBreakerRevision} >= ${table.observedBreakerRevision}
        and ${table.resultingBreakerRevision} <= ${safeIntegerUpperBound}`,
    ),
    check(
      "provider_continuity_validation_receipts_decision_check",
      sql`${table.decision} in ('validated', 'rejected')
        and ${table.outcomeCode} ~ '^[a-z0-9]+(_[a-z0-9]+)*$'
        and length(${table.outcomeCode}) <= 64`,
    ),
    check(
      "provider_continuity_validation_receipts_evidence_check",
      sql`${table.evidenceVersion} = 'provider_continuity_evidence.v1'
        and ${table.providerExecutionProfileDigest} ~ '^[a-f0-9]{64}$'
        and ${table.continuityProfileDigest} ~ '^[a-f0-9]{64}$'
        and ${table.evidenceDigest} ~ '^[a-f0-9]{64}$'
        and ${table.semanticEvidenceDigest} ~ '^[a-f0-9]{64}$'
        and ${table.outputDigest} ~ '^[a-f0-9]{64}$'
        and ${table.lifecycleDecisionDigest} ~ '^[a-f0-9]{64}$'`,
    ),
    check(
      "provider_continuity_validation_receipts_growth_check",
      sql`${table.itemCount} >= 0
        and ${table.canonicalByteLength} >= 0
        and ${table.canonicalByteLength} <= ${safeIntegerUpperBound}
        and ${table.conservativeEstimatedTokens} >= 0
        and ${table.conservativeEstimatedTokens} <= ${safeIntegerUpperBound}
        and ${table.dependencyDepth} >= 0
        and ${table.dependencyDepth} <= ${safeIntegerUpperBound}
        and ${table.coverageEntries} >= 0
        and ${table.coverageEntries} <= ${safeIntegerUpperBound}
        and (${table.decision} = 'rejected'
          or (${table.itemCount} between 1 and 2
            and ${table.canonicalByteLength} between 1 and 32000
            and ${table.conservativeEstimatedTokens} between 1 and 32000
            and ${table.dependencyDepth} between 1 and 8
            and ${table.coverageEntries} between 1 and 64))`,
    ),
  ],
);

export const providerCountReconciliationReceipts = pgTable(
  "provider_count_reconciliation_receipts",
  {
    generationAttemptId: uuid("generation_attempt_id")
      .primaryKey()
      .references(() => providerExposureAttempts.attemptId, {
        onDelete: "restrict",
      }),
    countAttemptId: uuid("count_attempt_id")
      .notNull()
      .references(() => providerExposureAttempts.attemptId, {
        onDelete: "restrict",
      }),
    graphId: uuid("graph_id")
      .notNull()
      .references(() => providerOperationGraphs.graphId, {
        onDelete: "restrict",
      }),
    breakerId: uuid("breaker_id")
      .notNull()
      .references(() => providerCountReconciliationBreakers.breakerId, {
        onDelete: "restrict",
      }),
    observedBreakerRevision: bigint("observed_breaker_revision", {
      mode: "number",
    }).notNull(),
    resultingBreakerRevision: bigint("resulting_breaker_revision", {
      mode: "number",
    }).notNull(),
    providerExecutionProfileDigest: text(
      "provider_execution_profile_digest",
    ).notNull(),
    bundleDigest: text("bundle_digest").notNull(),
    countProjectionDigest: text("count_projection_digest").notNull(),
    generationProjectionDigest: text("generation_projection_digest").notNull(),
    receiptVersion: text("receipt_version").notNull(),
    decision: text("decision").notNull(),
    outcomeCode: text("outcome_code").notNull(),
    countedInputTokens: bigint("counted_input_tokens", {
      mode: "number",
    }).notNull(),
    generatedInputTokens: bigint("generated_input_tokens", {
      mode: "number",
    }).notNull(),
    evidenceDigest: text("evidence_digest").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    uniqueIndex("provider_count_reconciliation_receipts_scope_unique").on(
      table.fixtureNamespace,
      table.generationAttemptId,
    ),
    uniqueIndex("provider_count_reconciliation_receipts_count_unique").on(
      table.fixtureNamespace,
      table.countAttemptId,
    ),
    foreignKey({
      name: "provider_count_reconciliation_receipts_breaker_fk",
      columns: [table.fixtureNamespace, table.breakerId],
      foreignColumns: [
        providerCountReconciliationBreakers.fixtureNamespace,
        providerCountReconciliationBreakers.breakerId,
      ],
    }).onDelete("restrict"),
    check(
      "provider_count_reconciliation_receipts_revision_check",
      sql`${table.observedBreakerRevision} > 0
        and ${table.resultingBreakerRevision} >= ${table.observedBreakerRevision}
        and ${table.resultingBreakerRevision} <= ${safeIntegerUpperBound}`,
    ),
    check(
      "provider_count_reconciliation_receipts_contract_check",
      sql`${table.receiptVersion} = 'provider_count_reconciliation_receipt.v1'
        and ${table.countedInputTokens} >= 0
        and ${table.generatedInputTokens} >= 0
        and ${table.countedInputTokens} <= ${safeIntegerUpperBound}
        and ${table.generatedInputTokens} <= ${safeIntegerUpperBound}
        and ${table.providerExecutionProfileDigest} ~ '^[a-f0-9]{64}$'
        and ${table.bundleDigest} ~ '^[a-f0-9]{64}$'
        and ${table.countProjectionDigest} ~ '^[a-f0-9]{64}$'
        and ${table.generationProjectionDigest} ~ '^[a-f0-9]{64}$'
        and ${table.evidenceDigest} ~ '^[a-f0-9]{64}$'
        and ((${table.decision} = 'reconciled_equal'
            and ${table.outcomeCode} = 'count_usage_equal'
            and ${table.countedInputTokens} = ${table.generatedInputTokens}
            and ${table.resultingBreakerRevision} = ${table.observedBreakerRevision})
          or (${table.decision} = 'rejected_mismatch'
            and ${table.outcomeCode} = 'count_usage_mismatch'
            and ${table.countedInputTokens} <> ${table.generatedInputTokens}
            and ${table.resultingBreakerRevision} = ${table.observedBreakerRevision} + 1))`,
    ),
  ],
);

export const providerFileResources = pgTable(
  "provider_file_resources",
  {
    resourceId: uuid("resource_id").primaryKey(),
    graphId: uuid("graph_id")
      .notNull()
      .references(() => providerOperationGraphs.graphId, {
        onDelete: "restrict",
      }),
    originAttemptId: uuid("origin_attempt_id")
      .notNull()
      .references(() => providerExposureAttempts.attemptId, {
        onDelete: "restrict",
      }),
    providerFileId: text("provider_file_id").notNull(),
    role: text("role").notNull(),
    artifactKey: text("artifact_key").notNull(),
    artifactDigest: text("artifact_digest").notNull(),
    filename: text("filename").notNull(),
    bytes: bigint("bytes", { mode: "number" }).notNull(),
    providerCreatedAt: timestamp("provider_created_at", {
      withTimezone: true,
    }).notNull(),
    providerExpiresAt: timestamp("provider_expires_at", {
      withTimezone: true,
    }).notNull(),
    lifecycleProfileDigest: text("lifecycle_profile_digest").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    uniqueIndex("provider_file_resources_provider_id_unique").on(
      table.fixtureNamespace,
      table.providerFileId,
    ),
    uniqueIndex("provider_file_resources_origin_attempt_role_unique").on(
      table.fixtureNamespace,
      table.originAttemptId,
      table.role,
    ),
    check(
      "provider_file_resources_identity_check",
      sql`${table.providerFileId} ~ '^file-[A-Za-z0-9][A-Za-z0-9_-]{0,250}$'
        and ${table.role} in ('input', 'output', 'error')
        and ${table.artifactKey} ~ '^[a-z0-9]+(_[a-z0-9]+)*$'
        and length(${table.artifactKey}) <= 64
        and ${table.artifactDigest} ~ '^[a-f0-9]{64}$'
        and ${table.filename} ~ '^[a-z0-9]+([._-][a-z0-9]+)*[.]jsonl$'
        and length(${table.filename}) <= 128
        and ${table.lifecycleProfileDigest} ~ '^[a-f0-9]{64}$'`,
    ),
    check(
      "provider_file_resources_size_expiry_check",
      sql`${table.bytes} > 0
        and ${table.bytes} <= 209715200
        and ${table.providerExpiresAt} > ${table.providerCreatedAt}`,
    ),
  ],
);

export const providerFileLifecycleEvents = pgTable(
  "provider_file_lifecycle_events",
  {
    eventId: uuid("event_id").primaryKey(),
    resourceId: uuid("resource_id")
      .notNull()
      .references(() => providerFileResources.resourceId, {
        onDelete: "restrict",
      }),
    attemptId: uuid("attempt_id")
      .notNull()
      .references(() => providerExposureAttempts.attemptId, {
        onDelete: "restrict",
      }),
    eventType: text("event_type").notNull(),
    evidenceDigest: text("evidence_digest").notNull(),
    contentDigest: text("content_digest"),
    contentBytes: bigint("content_bytes", { mode: "number" }),
    lineCount: bigint("line_count", { mode: "number" }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    uniqueIndex("provider_file_lifecycle_events_attempt_unique").on(
      table.fixtureNamespace,
      table.attemptId,
    ),
    index("provider_file_lifecycle_events_resource_idx").on(
      table.fixtureNamespace,
      table.resourceId,
      table.createdAt,
    ),
    check(
      "provider_file_lifecycle_events_evidence_check",
      sql`${table.evidenceDigest} ~ '^[a-f0-9]{64}$'`,
    ),
    check(
      "provider_file_lifecycle_events_shape_check",
      sql`(${table.eventType} = 'content_ingested'
          and ${table.contentDigest} ~ '^[a-f0-9]{64}$'
          and ${table.contentBytes} > 0
          and ${table.contentBytes} <= 209715200
          and ${table.lineCount} > 0
          and ${table.lineCount} <= 50000)
        or (${table.eventType} in ('deletion_confirmed', 'deletion_unknown')
          and ${table.contentDigest} is null
          and ${table.contentBytes} is null
          and ${table.lineCount} is null)`,
    ),
  ],
);

export const providerFileInventoryReceipts = pgTable(
  "provider_file_inventory_receipts",
  {
    attemptId: uuid("attempt_id")
      .primaryKey()
      .references(() => providerExposureAttempts.attemptId, {
        onDelete: "restrict",
      }),
    lifecycleProfileDigest: text("lifecycle_profile_digest").notNull(),
    expectedActiveDigest: text("expected_active_digest").notNull(),
    observedDigest: text("observed_digest").notNull(),
    expectedCount: bigint("expected_count", { mode: "number" }).notNull(),
    observedCount: bigint("observed_count", { mode: "number" }).notNull(),
    undeclaredCount: bigint("undeclared_count", { mode: "number" }).notNull(),
    missingCount: bigint("missing_count", { mode: "number" }).notNull(),
    pageCount: bigint("page_count", { mode: "number" }).notNull(),
    paginationState: text("pagination_state").notNull(),
    decision: text("decision").notNull(),
    evidenceDigest: text("evidence_digest").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    uniqueIndex("provider_file_inventory_receipts_scope_unique").on(
      table.fixtureNamespace,
      table.attemptId,
    ),
    check(
      "provider_file_inventory_receipts_digest_check",
      sql`${table.lifecycleProfileDigest} ~ '^[a-f0-9]{64}$'
        and ${table.expectedActiveDigest} ~ '^[a-f0-9]{64}$'
        and ${table.observedDigest} ~ '^[a-f0-9]{64}$'
        and ${table.evidenceDigest} ~ '^[a-f0-9]{64}$'`,
    ),
    check(
      "provider_file_inventory_receipts_count_check",
      sql`${table.expectedCount} >= 0
        and ${table.observedCount} >= 0
        and ${table.undeclaredCount} >= 0
        and ${table.missingCount} >= 0
        and ${table.pageCount} > 0
        and ${table.expectedCount} <= ${safeIntegerUpperBound}
        and ${table.observedCount} <= ${safeIntegerUpperBound}
        and ${table.undeclaredCount} <= ${safeIntegerUpperBound}
        and ${table.missingCount} <= ${safeIntegerUpperBound}
        and ${table.pageCount} <= ${safeIntegerUpperBound}`,
    ),
    check(
      "provider_file_inventory_receipts_decision_check",
      sql`(${table.decision} = 'reconciled_absent'
          and ${table.paginationState} = 'complete'
          and ${table.expectedCount} = 0
          and ${table.observedCount} = 0
          and ${table.undeclaredCount} = 0
          and ${table.missingCount} = 0)
        or (${table.decision} = 'rejected_inventory_drift'
          and ${table.paginationState} in ('complete', 'incomplete')
          and (${table.paginationState} = 'incomplete'
            or ${table.expectedCount} <> 0
            or ${table.observedCount} <> 0
            or ${table.undeclaredCount} <> 0
            or ${table.missingCount} <> 0))`,
    ),
  ],
);

export const providerBatchResources = pgTable(
  "provider_batch_resources",
  {
    resourceId: uuid("resource_id").primaryKey(),
    graphId: uuid("graph_id")
      .notNull()
      .references(() => providerOperationGraphs.graphId, {
        onDelete: "restrict",
      }),
    originAttemptId: uuid("origin_attempt_id")
      .notNull()
      .references(() => providerExposureAttempts.attemptId, {
        onDelete: "restrict",
      }),
    inputFileResourceId: uuid("input_file_resource_id")
      .notNull()
      .references(() => providerFileResources.resourceId, {
        onDelete: "restrict",
      }),
    providerBatchId: text("provider_batch_id").notNull(),
    manifestDigest: text("manifest_digest").notNull(),
    reconciliationProfileDigest: text(
      "reconciliation_profile_digest",
    ).notNull(),
    providerExecutionProfileDigest: text(
      "provider_execution_profile_digest",
    ).notNull(),
    modelMappingDigest: text("model_mapping_digest").notNull(),
    requestedModel: text("requested_model").notNull(),
    endpoint: text("endpoint").notNull(),
    completionWindow: text("completion_window").notNull(),
    outputExpirySeconds: bigint("output_expiry_seconds", {
      mode: "number",
    }).notNull(),
    candidateManifestDigest: text("candidate_manifest_digest").notNull(),
    waveDigest: text("wave_digest").notNull(),
    expectedCustomIdsDigest: text("expected_custom_ids_digest").notNull(),
    expectedItemCount: bigint("expected_item_count", {
      mode: "number",
    }).notNull(),
    worstCaseInputTokens: bigint("worst_case_input_tokens", {
      mode: "number",
    }).notNull(),
    worstCaseOutputTokens: bigint("worst_case_output_tokens", {
      mode: "number",
    }).notNull(),
    worstCaseNanoUsd: bigint("worst_case_nano_usd", {
      mode: "number",
    }).notNull(),
    providerCreatedAt: timestamp("provider_created_at", {
      withTimezone: true,
    }).notNull(),
    providerExpiresAt: timestamp("provider_expires_at", {
      withTimezone: true,
    }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    uniqueIndex("provider_batch_resources_provider_id_unique").on(
      table.fixtureNamespace,
      table.providerBatchId,
    ),
    uniqueIndex("provider_batch_resources_origin_attempt_unique").on(
      table.fixtureNamespace,
      table.originAttemptId,
    ),
    uniqueIndex("provider_batch_resources_input_file_unique").on(
      table.fixtureNamespace,
      table.inputFileResourceId,
    ),
    check(
      "provider_batch_resources_identity_check",
      sql`${table.providerBatchId} ~ '^batch_[A-Za-z0-9][A-Za-z0-9_-]{0,249}$'
        and ${table.requestedModel} ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$'
        and ${table.endpoint} = '/v1/responses'
        and ${table.completionWindow} = '24h'
        and ${table.outputExpirySeconds} = 259200
        and ${table.manifestDigest} ~ '^[a-f0-9]{64}$'
        and ${table.reconciliationProfileDigest} ~ '^[a-f0-9]{64}$'
        and ${table.providerExecutionProfileDigest} ~ '^[a-f0-9]{64}$'
        and ${table.modelMappingDigest} ~ '^[a-f0-9]{64}$'
        and ${table.candidateManifestDigest} ~ '^[a-f0-9]{64}$'
        and ${table.waveDigest} ~ '^[a-f0-9]{64}$'
        and ${table.expectedCustomIdsDigest} ~ '^[a-f0-9]{64}$'`,
    ),
    check(
      "provider_batch_resources_bounds_check",
      sql`${table.expectedItemCount} between 1 and 50000
        and ${table.worstCaseInputTokens} >= 0
        and ${table.worstCaseOutputTokens} >= 0
        and ${table.worstCaseNanoUsd} > 0
        and ${table.worstCaseInputTokens} <= ${safeIntegerUpperBound}
        and ${table.worstCaseOutputTokens} <= ${safeIntegerUpperBound}
        and ${table.worstCaseNanoUsd} <= ${safeIntegerUpperBound}
        and ${table.providerExpiresAt} > ${table.providerCreatedAt}`,
    ),
  ],
);

export const providerBatchExpectedItems = pgTable(
  "provider_batch_expected_items",
  {
    itemId: uuid("item_id").primaryKey(),
    batchResourceId: uuid("batch_resource_id")
      .notNull()
      .references(() => providerBatchResources.resourceId, {
        onDelete: "restrict",
      }),
    customId: text("custom_id").notNull(),
    ordinal: bigint("ordinal", { mode: "number" }).notNull(),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    uniqueIndex("provider_batch_expected_items_custom_unique").on(
      table.fixtureNamespace,
      table.batchResourceId,
      table.customId,
    ),
    uniqueIndex("provider_batch_expected_items_ordinal_unique").on(
      table.fixtureNamespace,
      table.batchResourceId,
      table.ordinal,
    ),
    check(
      "provider_batch_expected_items_identity_check",
      sql`${table.customId} ~ '^[a-z0-9]+(_[a-z0-9]+)*$'
        and length(${table.customId}) <= 64
        and ${table.ordinal} >= 0
        and ${table.ordinal} < 50000`,
    ),
  ],
);

export const providerBatchObservations = pgTable(
  "provider_batch_observations",
  {
    observationId: uuid("observation_id").primaryKey(),
    batchResourceId: uuid("batch_resource_id")
      .notNull()
      .references(() => providerBatchResources.resourceId, {
        onDelete: "restrict",
      }),
    attemptId: uuid("attempt_id")
      .notNull()
      .references(() => providerExposureAttempts.attemptId, {
        onDelete: "restrict",
      }),
    status: text("status").notNull(),
    totalCount: bigint("total_count", { mode: "number" }).notNull(),
    completedCount: bigint("completed_count", { mode: "number" }).notNull(),
    failedCount: bigint("failed_count", { mode: "number" }).notNull(),
    outputProviderFileId: text("output_provider_file_id"),
    errorProviderFileId: text("error_provider_file_id"),
    evidenceDigest: text("evidence_digest").notNull(),
    observedAt: timestamp("observed_at", { withTimezone: true }).notNull(),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    uniqueIndex("provider_batch_observations_attempt_unique").on(
      table.fixtureNamespace,
      table.attemptId,
    ),
    index("provider_batch_observations_resource_idx").on(
      table.fixtureNamespace,
      table.batchResourceId,
      table.observedAt,
    ),
    check(
      "provider_batch_observations_status_check",
      sql`${table.status} in ('validating', 'failed', 'in_progress', 'finalizing', 'completed', 'expired', 'cancelling', 'cancelled')`,
    ),
    check(
      "provider_batch_observations_count_check",
      sql`${table.totalCount} between 1 and 50000
        and ${table.completedCount} >= 0
        and ${table.failedCount} >= 0
        and ${table.completedCount} + ${table.failedCount} <= ${table.totalCount}`,
    ),
    check(
      "provider_batch_observations_identity_check",
      sql`${table.evidenceDigest} ~ '^[a-f0-9]{64}$'
        and (${table.outputProviderFileId} is null or ${table.outputProviderFileId} ~ '^file-[A-Za-z0-9][A-Za-z0-9_-]{0,250}$')
        and (${table.errorProviderFileId} is null or ${table.errorProviderFileId} ~ '^file-[A-Za-z0-9][A-Za-z0-9_-]{0,250}$')`,
    ),
  ],
);

export const providerBatchFileBindings = pgTable(
  "provider_batch_file_bindings",
  {
    resourceId: uuid("resource_id")
      .primaryKey()
      .references(() => providerFileResources.resourceId, {
        onDelete: "restrict",
      }),
    batchResourceId: uuid("batch_resource_id")
      .notNull()
      .references(() => providerBatchResources.resourceId, {
        onDelete: "restrict",
      }),
    observationId: uuid("observation_id")
      .notNull()
      .references(() => providerBatchObservations.observationId, {
        onDelete: "restrict",
      }),
    role: text("role").notNull(),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    uniqueIndex("provider_batch_file_bindings_role_unique").on(
      table.fixtureNamespace,
      table.batchResourceId,
      table.role,
    ),
    check(
      "provider_batch_file_bindings_role_check",
      sql`${table.role} in ('output', 'error')`,
    ),
  ],
);

export const providerBatchReconciliationReceipts = pgTable(
  "provider_batch_reconciliation_receipts",
  {
    batchResourceId: uuid("batch_resource_id")
      .primaryKey()
      .references(() => providerBatchResources.resourceId, {
        onDelete: "restrict",
      }),
    observationId: uuid("observation_id")
      .notNull()
      .references(() => providerBatchObservations.observationId, {
        onDelete: "restrict",
      }),
    status: text("status").notNull(),
    outputCount: bigint("output_count", { mode: "number" }).notNull(),
    errorCount: bigint("error_count", { mode: "number" }).notNull(),
    blockedCount: bigint("blocked_count", { mode: "number" }).notNull(),
    partitionDigest: text("partition_digest").notNull(),
    evidenceDigest: text("evidence_digest").notNull(),
    decision: text("decision").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    uniqueIndex("provider_batch_reconciliation_receipts_scope_unique").on(
      table.fixtureNamespace,
      table.batchResourceId,
    ),
    check(
      "provider_batch_reconciliation_receipts_shape_check",
      sql`${table.status} in ('failed', 'completed', 'expired', 'cancelled')
        and ${table.outputCount} >= 0
        and ${table.errorCount} >= 0
        and ${table.blockedCount} >= 0
        and ${table.outputCount} + ${table.errorCount} + ${table.blockedCount} between 1 and 50000
        and ${table.partitionDigest} ~ '^[a-f0-9]{64}$'
        and ${table.evidenceDigest} ~ '^[a-f0-9]{64}$'
        and ${table.decision} = 'reconciled_exactly_once'`,
    ),
  ],
);

export const providerBatchResultItems = pgTable(
  "provider_batch_result_items",
  {
    itemId: uuid("item_id").primaryKey(),
    batchResourceId: uuid("batch_resource_id")
      .notNull()
      .references(() => providerBatchResources.resourceId, {
        onDelete: "restrict",
      }),
    customId: text("custom_id").notNull(),
    category: text("category").notNull(),
    resultDigest: text("result_digest").notNull(),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    uniqueIndex("provider_batch_result_items_custom_unique").on(
      table.fixtureNamespace,
      table.batchResourceId,
      table.customId,
    ),
    check(
      "provider_batch_result_items_shape_check",
      sql`${table.customId} ~ '^[a-z0-9]+(_[a-z0-9]+)*$'
        and length(${table.customId}) <= 64
        and ${table.category} in ('output', 'error', 'blocked')
        and ${table.resultDigest} ~ '^[a-f0-9]{64}$'`,
    ),
  ],
);

export const providerScopedRolloutAuthorities = pgTable(
  "provider_scoped_rollout_authorities",
  {
    rolloutId: uuid("rollout_id").primaryKey(),
    qualificationEpochId: uuid("qualification_epoch_id").references(
      (): AnyPgColumn => providerSemanticQualificationEpochs.epochId,
      { onDelete: "restrict" },
    ),
    fixtureNamespace: text("fixture_namespace").notNull(),
    scopeDigest: text("scope_digest").notNull(),
    providerExecutionProfileDigest: text(
      "provider_execution_profile_digest",
    ).notNull(),
    taskId: text("task_id").notNull(),
    revision: bigint("revision", { mode: "number" }).notNull(),
    state: text("state").notNull().default("disabled"),
    notBefore: timestamp("not_before", { withTimezone: true }).notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    ceilingNanoUsd: bigint("ceiling_nano_usd", { mode: "number" }).notNull(),
    claimedOperationId: uuid("claimed_operation_id"),
    claimedProjectionHash: text("claimed_projection_hash"),
    reservedNanoUsd: bigint("reserved_nano_usd", { mode: "number" }),
    claimedAt: timestamp("claimed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("provider_scoped_rollout_active_scope_unique")
      .on(
        table.fixtureNamespace,
        table.scopeDigest,
        table.providerExecutionProfileDigest,
      )
      .where(sql`${table.state} = 'active'`),
    uniqueIndex("provider_scoped_rollout_epoch_unique")
      .on(table.fixtureNamespace, table.qualificationEpochId)
      .where(sql`${table.qualificationEpochId} is not null`),
    check(
      "provider_scoped_rollout_epoch_claim_check",
      sql`
      (${table.claimedProjectionHash} is null or ${table.claimedProjectionHash} ~ '^[a-f0-9]{64}$')
      and (${table.qualificationEpochId} is null or
        ((${table.claimedOperationId} is null and ${table.claimedProjectionHash} is null)
        or (${table.claimedOperationId} is not null and ${table.claimedProjectionHash} is not null)))`,
    ),
    foreignKey({
      columns: [table.fixtureNamespace, table.claimedOperationId],
      foreignColumns: [
        providerOperationGraphs.fixtureNamespace,
        providerOperationGraphs.operationId,
      ],
      name: "provider_scoped_rollout_operation_fk",
    }).onDelete("restrict"),
    check(
      "provider_scoped_rollout_identity_check",
      sql`
      length(${table.fixtureNamespace}) between 1 and 128
      and ${table.scopeDigest} ~ '^[a-f0-9]{64}$'
      and ${table.providerExecutionProfileDigest} ~ '^[a-f0-9]{64}$'
      and ${table.taskId} = 'AI-SHR-CONVERSE-001'
      and ${table.revision} > 0 and ${table.revision} <= ${safeIntegerUpperBound}`,
    ),
    check(
      "provider_scoped_rollout_state_check",
      sql`${table.state} in ('disabled','active','revoked','consumed')`,
    ),
    check(
      "provider_scoped_rollout_window_check",
      sql`${table.expiresAt} > ${table.notBefore} and ${table.expiresAt} <= ${table.notBefore} + interval '1 hour'`,
    ),
    check(
      "provider_scoped_rollout_ceiling_check",
      sql`${table.ceilingNanoUsd} > 0 and ${table.ceilingNanoUsd} <= ${safeIntegerUpperBound}`,
    ),
    check(
      "provider_scoped_rollout_claim_check",
      sql`
      (${table.claimedOperationId} is null and ${table.reservedNanoUsd} is null and ${table.claimedAt} is null and ${table.state} <> 'consumed')
      or (${table.claimedOperationId} is not null and ${table.reservedNanoUsd} is not null and ${table.claimedAt} is not null and ${table.reservedNanoUsd} > 0
        and ${table.reservedNanoUsd} <= ${table.ceilingNanoUsd}
        and ${table.claimedAt} >= ${table.notBefore} and ${table.claimedAt} < ${table.expiresAt}
        and ${table.state} in ('consumed','revoked'))`,
    ),
  ],
);
