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
  type AnyPgColumn,
} from "drizzle-orm/pg-core";

import { users } from "./identity";
import type { PersonalChatModule } from "@/shared/contracts/personal-chat-module";
import type { PersonalTodoAction } from "@/shared/contracts/personal-chat-todo";

export const privateThreadPurpose = pgEnum("private_thread_purpose", [
  "daily_reflection",
]);

export const privateThreadStatus = pgEnum("private_thread_status", [
  "active",
  "archived",
]);

export const privateMessageAuthor = pgEnum("private_message_author", [
  "human",
  "private_ai",
]);

export const privateMessageStatus = pgEnum("private_message_status", [
  "committed",
  "invalidated",
]);

export const privateMessageFutureModelUseState = pgEnum(
  "private_message_future_model_use_state",
  ["eligible", "withdrawn", "deleted_or_ineligible", "legacy_unknown"],
);

export const privateContextAuthorityProvenance = pgEnum(
  "private_context_authority_provenance",
  ["legacy_backfill", "legacy_writer", "new_write"],
);

export const privateContextMode = pgEnum("private_context_mode", [
  "ordinary",
  "current_segment_only",
]);

export const privateModelRunStatus = pgEnum("private_model_run_status", [
  "validated",
  "withheld",
]);

export const privateThreads = pgTable(
  "private_threads",
  {
    id: uuid("id").primaryKey(),
    ownerUserId: uuid("owner_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    purpose: privateThreadPurpose("purpose").notNull(),
    status: privateThreadStatus("status").notNull().default("active"),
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
    uniqueIndex("private_threads_scope_unique").on(
      table.fixtureNamespace,
      table.ownerUserId,
      table.id,
    ),
    uniqueIndex("private_threads_active_owner_purpose_unique")
      .on(table.fixtureNamespace, table.ownerUserId, table.purpose)
      .where(sql`${table.status} = 'active'`),
    index("private_threads_owner_read_idx").on(
      table.fixtureNamespace,
      table.ownerUserId,
      table.status,
      table.updatedAt,
      table.id,
    ),
    check("private_threads_version_positive", sql`${table.version} > 0`),
  ],
);

export const privateContextSegments = pgTable(
  "private_context_segments",
  {
    id: uuid("id").primaryKey(),
    threadId: uuid("thread_id").notNull(),
    ownerUserId: uuid("owner_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    segmentOrdinal: bigint("segment_ordinal", { mode: "number" }).notNull(),
    provenance: privateContextAuthorityProvenance("provenance").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    uniqueIndex("private_context_segments_thread_ordinal_unique").on(
      table.fixtureNamespace,
      table.threadId,
      table.segmentOrdinal,
    ),
    uniqueIndex("private_context_segments_scope_unique").on(
      table.fixtureNamespace,
      table.ownerUserId,
      table.threadId,
      table.id,
    ),
    foreignKey({
      columns: [table.fixtureNamespace, table.ownerUserId, table.threadId],
      foreignColumns: [
        privateThreads.fixtureNamespace,
        privateThreads.ownerUserId,
        privateThreads.id,
      ],
      name: "private_context_segments_thread_scope_fk",
    }).onDelete("restrict"),
    check(
      "private_context_segments_ordinal_safe",
      sql`${table.segmentOrdinal} > 0 and ${table.segmentOrdinal} <= 9007199254740991`,
    ),
  ],
);

export const privateThreadContextAuthorities = pgTable(
  "private_thread_context_authorities",
  {
    threadId: uuid("thread_id")
      .primaryKey()
      .references(() => privateThreads.id, { onDelete: "restrict" }),
    ownerUserId: uuid("owner_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    currentContextSegmentId: uuid("current_context_segment_id").notNull(),
    continuityEpoch: bigint("continuity_epoch", { mode: "number" })
      .notNull()
      .default(1),
    eligibilityEpoch: bigint("eligibility_epoch", { mode: "number" })
      .notNull()
      .default(1),
    lastTriggerOrdinal: bigint("last_trigger_ordinal", { mode: "number" })
      .notNull()
      .default(0),
    authorityVersion: bigint("authority_version", { mode: "number" })
      .notNull()
      .default(1),
    lifecycleVersion: bigint("lifecycle_version", { mode: "number" })
      .notNull()
      .default(1),
    correctionVersion: bigint("correction_version", { mode: "number" })
      .notNull()
      .default(0),
    safetyVersion: bigint("safety_version", { mode: "number" })
      .notNull()
      .default(0),
    contextMode: privateContextMode("context_mode")
      .notNull()
      .default("ordinary"),
    contextModeVersion: bigint("context_mode_version", { mode: "number" })
      .notNull()
      .default(1),
    provenance: privateContextAuthorityProvenance("provenance").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    uniqueIndex("private_thread_context_authorities_scope_unique").on(
      table.fixtureNamespace,
      table.ownerUserId,
      table.threadId,
    ),
    foreignKey({
      columns: [table.fixtureNamespace, table.ownerUserId, table.threadId],
      foreignColumns: [
        privateThreads.fixtureNamespace,
        privateThreads.ownerUserId,
        privateThreads.id,
      ],
      name: "private_thread_context_authorities_thread_scope_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [
        table.fixtureNamespace,
        table.ownerUserId,
        table.threadId,
        table.currentContextSegmentId,
      ],
      foreignColumns: [
        privateContextSegments.fixtureNamespace,
        privateContextSegments.ownerUserId,
        privateContextSegments.threadId,
        privateContextSegments.id,
      ],
      name: "private_thread_context_authorities_current_segment_scope_fk",
    }).onDelete("restrict"),
    check(
      "private_thread_context_authorities_versions_safe",
      sql`${table.continuityEpoch} > 0
        and ${table.eligibilityEpoch} > 0
        and ${table.lastTriggerOrdinal} >= 0
        and ${table.authorityVersion} > 0
        and ${table.lifecycleVersion} > 0
        and ${table.correctionVersion} >= 0
        and ${table.safetyVersion} >= 0
        and ${table.contextModeVersion} > 0
        and ${table.continuityEpoch} <= 9007199254740991
        and ${table.eligibilityEpoch} <= 9007199254740991
        and ${table.lastTriggerOrdinal} <= 9007199254740991
        and ${table.authorityVersion} <= 9007199254740991
        and ${table.lifecycleVersion} <= 9007199254740991
        and ${table.correctionVersion} <= 9007199254740991
        and ${table.safetyVersion} <= 9007199254740991
        and ${table.contextModeVersion} <= 9007199254740991`,
    ),
  ],
);

export const privateMessages = pgTable(
  "private_messages",
  {
    id: uuid("id").primaryKey(),
    threadId: uuid("thread_id")
      .notNull()
      .references(() => privateThreads.id, { onDelete: "restrict" }),
    ownerUserId: uuid("owner_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    authorType: privateMessageAuthor("author_type").notNull(),
    content: text("content").notNull(),
    personalChatModule: text(
      "personal_chat_module",
    ).$type<PersonalChatModule>(),
    personalTodoAction: jsonb(
      "personal_todo_action",
    ).$type<PersonalTodoAction>(),
    clientMessageId: text("client_message_id"),
    modelRunId: uuid("model_run_id").references(
      (): AnyPgColumn => privateModelRuns.id,
      { onDelete: "restrict" },
    ),
    status: privateMessageStatus("status").notNull().default("committed"),
    threadSequence: bigint("thread_sequence", { mode: "number" }).notNull(),
    contextSegmentId: uuid("context_segment_id").notNull(),
    continuityEpoch: bigint("continuity_epoch", { mode: "number" }).notNull(),
    triggerOrdinal: bigint("trigger_ordinal", { mode: "number" }),
    replyToTriggerOrdinal: bigint("reply_to_trigger_ordinal", {
      mode: "number",
    }),
    futureModelUseState: privateMessageFutureModelUseState(
      "future_model_use_state",
    ).notNull(),
    futureModelUseVersion: bigint("future_model_use_version", {
      mode: "number",
    }).notNull(),
    contextAuthorityProvenance: privateContextAuthorityProvenance(
      "context_authority_provenance",
    ).notNull(),
    contextAuthorityRecordedAt: timestamp("context_authority_recorded_at", {
      withTimezone: true,
    }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    version: bigint("version", { mode: "number" }).notNull().default(1),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    uniqueIndex("private_messages_client_message_unique")
      .on(
        table.fixtureNamespace,
        table.ownerUserId,
        table.threadId,
        table.clientMessageId,
      )
      .where(sql`${table.clientMessageId} is not null`),
    uniqueIndex("private_messages_thread_sequence_unique").on(
      table.fixtureNamespace,
      table.threadId,
      table.threadSequence,
    ),
    index("private_messages_thread_read_idx").on(
      table.fixtureNamespace,
      table.threadId,
      table.status,
      table.threadSequence,
      table.id,
    ),
    uniqueIndex("private_messages_human_trigger_ordinal_unique")
      .on(
        table.fixtureNamespace,
        table.threadId,
        table.continuityEpoch,
        table.triggerOrdinal,
      )
      .where(sql`${table.authorType} = 'human'`),
    index("private_messages_ai_reply_trigger_idx")
      .on(
        table.fixtureNamespace,
        table.threadId,
        table.continuityEpoch,
        table.replyToTriggerOrdinal,
        table.threadSequence,
      )
      .where(sql`${table.authorType} = 'private_ai'`),
    uniqueIndex("private_messages_ai_model_run_unique")
      .on(table.fixtureNamespace, table.modelRunId)
      .where(sql`${table.authorType} = 'private_ai'`),
    index("private_messages_context_authority_selector_idx").on(
      table.fixtureNamespace,
      table.ownerUserId,
      table.threadId,
      table.continuityEpoch,
      table.contextSegmentId,
      table.threadSequence,
    ),
    uniqueIndex("private_messages_id_version_unique").on(
      table.id,
      table.version,
    ),
    uniqueIndex("private_messages_continuity_source_scope_unique").on(
      table.fixtureNamespace,
      table.ownerUserId,
      table.threadId,
      table.id,
      table.version,
    ),
    uniqueIndex("private_messages_reflection_source_scope_unique").on(
      table.fixtureNamespace,
      table.ownerUserId,
      table.threadId,
      table.id,
    ),
    check(
      "private_messages_content_length",
      sql`char_length(${table.content}) between 1 and 4000`,
    ),
    check(
      "private_messages_personal_chat_module_shape",
      sql`${table.personalChatModule} is null or (
        ${table.authorType} = 'private_ai' and
        ${table.personalChatModule} in ('fun_fact', 'support_offer', 'support_area_selection', 'england_support')
      )`,
    ),
    check(
      "private_messages_personal_todo_action_shape",
      sql`${table.personalTodoAction} is null or (
        ${table.authorType} = 'private_ai' and ${table.personalChatModule} is null and (
          ${table.personalTodoAction} = '{"kind":"invite"}'::jsonb or (
            ${table.personalTodoAction}->>'kind' = 'suggestion' and
            jsonb_typeof(${table.personalTodoAction}->'title') = 'string' and
            length(${table.personalTodoAction}->>'title') between 1 and 160 and
            ${table.personalTodoAction}->>'workspaceRevision' ~ '^(missing|[a-f0-9]{64})$' and
            ${table.personalTodoAction} - array['kind', 'title', 'workspaceRevision'] = '{}'::jsonb
          )
        ) is true
      )`,
    ),
    check(
      "private_messages_version_positive",
      sql`${table.version} > 0 and ${table.threadSequence} > 0`,
    ),
    check(
      "private_messages_source_shape",
      sql`(${table.authorType} = 'human' and ${table.clientMessageId} is not null and ${table.modelRunId} is null)
        or (${table.authorType} = 'private_ai' and ${table.clientMessageId} is null and ${table.modelRunId} is not null)`,
    ),
    foreignKey({
      columns: [
        table.fixtureNamespace,
        table.ownerUserId,
        table.threadId,
        table.contextSegmentId,
      ],
      foreignColumns: [
        privateContextSegments.fixtureNamespace,
        privateContextSegments.ownerUserId,
        privateContextSegments.threadId,
        privateContextSegments.id,
      ],
      name: "private_messages_context_segment_scope_fk",
    }).onDelete("restrict"),
    check(
      "private_messages_context_causal_shape",
      sql`${table.continuityEpoch} > 0
        and ${table.continuityEpoch} <= 9007199254740991
        and (
          (${table.authorType} = 'human'
            and ${table.triggerOrdinal} > 0
            and ${table.triggerOrdinal} <= 9007199254740991
            and ${table.replyToTriggerOrdinal} is null)
          or (${table.authorType} = 'private_ai'
            and ${table.triggerOrdinal} is null
            and ${table.replyToTriggerOrdinal} > 0
            and ${table.replyToTriggerOrdinal} <= 9007199254740991)
        )`,
    ),
    check(
      "private_messages_future_model_use_shape",
      sql`${table.futureModelUseVersion} >= 0
        and ${table.futureModelUseVersion} <= 9007199254740991
        and (${table.status} <> 'invalidated'
          or ${table.futureModelUseState} = 'deleted_or_ineligible')
        and (
          (${table.futureModelUseState} = 'legacy_unknown'
            and ${table.futureModelUseVersion} = 0)
          or (${table.futureModelUseState} in ('eligible', 'withdrawn', 'deleted_or_ineligible')
            and ${table.futureModelUseVersion} > 0)
        )
        and (
          (${table.contextAuthorityProvenance} in ('legacy_backfill', 'legacy_writer')
            and ${table.futureModelUseState} in ('legacy_unknown', 'deleted_or_ineligible'))
          or (${table.contextAuthorityProvenance} = 'new_write'
            and (
              (${table.authorType} = 'human'
                and ${table.futureModelUseState} in ('eligible', 'withdrawn', 'deleted_or_ineligible'))
              or (${table.authorType} = 'private_ai'
                and ${table.futureModelUseState} in ('legacy_unknown', 'withdrawn', 'deleted_or_ineligible'))
            ))
        )`,
    ),
  ],
);

export const privateModelRuns = pgTable(
  "private_model_runs",
  {
    id: uuid("id").primaryKey(),
    threadId: uuid("thread_id")
      .notNull()
      .references(() => privateThreads.id, { onDelete: "restrict" }),
    ownerUserId: uuid("owner_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    sourceMessageId: uuid("source_message_id")
      .notNull()
      .references(() => privateMessages.id, { onDelete: "restrict" }),
    taskId: text("task_id").notNull(),
    taskVersion: text("task_version").notNull(),
    promptVersion: text("prompt_version").notNull(),
    schemaVersion: text("schema_version").notNull(),
    idempotencyKey: text("idempotency_key").notNull(),
    inputManifestHash: text("input_manifest_hash"),
    status: privateModelRunStatus("status").notNull(),
    failureKind: text("failure_kind"),
    returnedModel: text("returned_model"),
    latencyMs: bigint("latency_ms", { mode: "number" }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    startedAt: timestamp("started_at", { withTimezone: true }),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    uniqueIndex("private_model_runs_source_task_key_unique").on(
      table.fixtureNamespace,
      table.ownerUserId,
      table.sourceMessageId,
      table.taskId,
      table.idempotencyKey,
    ),
    uniqueIndex("private_model_runs_namespace_id_owner_unique").on(
      table.fixtureNamespace,
      table.id,
      table.ownerUserId,
    ),
    uniqueIndex("private_model_runs_continuity_operation_scope_unique").on(
      table.fixtureNamespace,
      table.ownerUserId,
      table.threadId,
      table.sourceMessageId,
      table.id,
    ),
    uniqueIndex("private_runs_reflection_final_scope_unique").on(
      table.fixtureNamespace,
      table.ownerUserId,
      table.threadId,
      table.sourceMessageId,
      table.taskId,
      table.id,
      table.status,
    ),
    uniqueIndex("private_model_runs_living_memory_learning_key_unique")
      .on(table.fixtureNamespace, table.ownerUserId, table.idempotencyKey)
      .where(sql`${table.taskId} = 'AI-PRI-MEMORY-001'`),
    index("private_model_runs_thread_idx").on(
      table.fixtureNamespace,
      table.threadId,
      table.createdAt,
    ),
    index("private_model_runs_owner_thread_read_idx").on(
      table.fixtureNamespace,
      table.ownerUserId,
      table.threadId,
      table.createdAt,
      table.id,
    ),
    check(
      "private_model_runs_manifest_hash_shape",
      sql`${table.inputManifestHash} is null or ${table.inputManifestHash} ~ '^[a-f0-9]{64}$'`,
    ),
    check(
      "private_model_runs_idempotency_key_length",
      sql`char_length(${table.idempotencyKey}) between 8 and 128`,
    ),
    check(
      "private_model_runs_result_shape",
      sql`(${table.status} = 'withheld' and ${table.failureKind} = 'pending_execution' and ${table.returnedModel} is null and ${table.latencyMs} is null and ${table.completedAt} is null)
        or (${table.status} = 'validated' and ${table.inputManifestHash} is not null and ${table.failureKind} is null and ${table.returnedModel} is not null and ${table.latencyMs} is not null and ${table.completedAt} is not null)
        or (${table.status} = 'withheld' and ${table.failureKind} is not null and ${table.failureKind} <> 'pending_execution' and ${table.inputManifestHash} is not null and ${table.returnedModel} is null and ${table.latencyMs} is null and ${table.completedAt} is not null)
        or (${table.status} = 'withheld' and ${table.failureKind} = 'runtime_not_dispatched' and ${table.taskId} = 'AI-PRI-CONVERSE-001' and ${table.inputManifestHash} is null and ${table.startedAt} is not null and ${table.completedAt} is not null and ${table.returnedModel} is null and ${table.latencyMs} is null)
        or (${table.status} = 'withheld' and ${table.failureKind} is not null and ${table.failureKind} = 'user_stopped' and ${table.taskId} = 'AI-PRI-CONVERSE-001' and ${table.inputManifestHash} is null and ${table.completedAt} is not null and ${table.returnedModel} is null and ${table.latencyMs} is null)`,
    ),
  ],
);

export const privateReflectionClaims = pgTable(
  "private_reflection_claims",
  {
    id: uuid("id").primaryKey(),
    fixtureNamespace: text("fixture_namespace").notNull(),
    ownerUserId: uuid("owner_user_id").notNull(),
    threadId: uuid("thread_id").notNull(),
    sourceMessageId: uuid("source_message_id").notNull(),
    taskId: text("task_id").notNull(),
    sourceVersion: bigint("source_version", { mode: "number" }).notNull(),
    futureUseVersion: bigint("future_use_version", {
      mode: "number",
    }).notNull(),
    sourceTriggerOrdinal: bigint("source_trigger_ordinal", {
      mode: "number",
    }).notNull(),
    threadVersion: bigint("thread_version", { mode: "number" }).notNull(),
    contextSegmentId: uuid("context_segment_id").notNull(),
    continuityEpoch: bigint("continuity_epoch", { mode: "number" }).notNull(),
    contextMode: privateContextMode("context_mode").notNull(),
    contextModeVersion: bigint("context_mode_version", {
      mode: "number",
    }).notNull(),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull(),
    deadlineAt: timestamp("deadline_at", { withTimezone: true }).notNull(),
    status: text("status").notNull(),
    finalRunId: uuid("final_run_id"),
    finalRunStatus: privateModelRunStatus("final_run_status"),
    budgetDenialProof: text("budget_denial_proof"),
  },
  (table) => [
    uniqueIndex("private_reflection_claim_scope_unique").on(
      table.fixtureNamespace,
      table.ownerUserId,
      table.threadId,
      table.sourceMessageId,
      table.taskId,
      table.id,
    ),
    uniqueIndex("private_reflection_source_barrier_unique")
      .on(
        table.fixtureNamespace,
        table.ownerUserId,
        table.threadId,
        table.sourceMessageId,
        table.taskId,
      )
      .where(
        sql`${table.status} in ('started', 'delivery_unknown', 'validated')`,
      ),
    foreignKey({
      columns: [table.fixtureNamespace, table.ownerUserId, table.threadId],
      foreignColumns: [
        privateThreads.fixtureNamespace,
        privateThreads.ownerUserId,
        privateThreads.id,
      ],
      name: "private_reflection_claim_thread_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [
        table.fixtureNamespace,
        table.ownerUserId,
        table.threadId,
        table.sourceMessageId,
      ],
      foreignColumns: [
        privateMessages.fixtureNamespace,
        privateMessages.ownerUserId,
        privateMessages.threadId,
        privateMessages.id,
      ],
      name: "private_reflection_claim_source_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [
        table.fixtureNamespace,
        table.ownerUserId,
        table.threadId,
        table.contextSegmentId,
      ],
      foreignColumns: [
        privateContextSegments.fixtureNamespace,
        privateContextSegments.ownerUserId,
        privateContextSegments.threadId,
        privateContextSegments.id,
      ],
      name: "private_reflection_claim_segment_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [
        table.fixtureNamespace,
        table.ownerUserId,
        table.threadId,
        table.sourceMessageId,
        table.taskId,
        table.finalRunId,
        table.finalRunStatus,
      ],
      foreignColumns: [
        privateModelRuns.fixtureNamespace,
        privateModelRuns.ownerUserId,
        privateModelRuns.threadId,
        privateModelRuns.sourceMessageId,
        privateModelRuns.taskId,
        privateModelRuns.id,
        privateModelRuns.status,
      ],
      name: "private_reflection_claim_final_run_fk",
    }).onDelete("restrict"),
    check(
      "private_reflection_claim_task_check",
      sql`${table.taskId} = 'AI-PRI-REFLECT-001'`,
    ),
    check(
      "private_reflection_claim_versions_check",
      sql`${table.sourceVersion} between 1 and 9007199254740991 and ${table.futureUseVersion} between 1 and 9007199254740991 and ${table.sourceTriggerOrdinal} between 1 and 9007199254740991 and ${table.threadVersion} between 1 and 9007199254740991 and ${table.continuityEpoch} between 1 and 9007199254740991 and ${table.contextModeVersion} between 1 and 9007199254740991`,
    ),
    check(
      "private_reflection_claim_deadline_check",
      sql`${table.deadlineAt} > ${table.startedAt}`,
    ),
    check(
      "private_reflection_claim_state_check",
      sql`(${table.status} in ('started', 'delivery_unknown') and ${table.finalRunId} is null and ${table.finalRunStatus} is null) or (${table.status} = 'validated' and ${table.finalRunId} is not null and ${table.finalRunId} = ${table.id} and ${table.finalRunStatus} is not null and ${table.finalRunStatus} = 'validated') or (${table.status} = 'known_failure' and ${table.finalRunId} is not null and ${table.finalRunId} = ${table.id} and ${table.finalRunStatus} is not null and ${table.finalRunStatus} = 'withheld')`,
    ),
    check(
      "private_reflection_budget_proof_check",
      sql`${table.budgetDenialProof} is null or (${table.budgetDenialProof} = 'budget_denied_before_handoff_v1' and ${table.status} = 'known_failure' and ${table.finalRunId} is not null and ${table.finalRunStatus} is not null and ${table.finalRunStatus} = 'withheld')`,
    ),
  ],
);

export const privateReflectionKeyBindings = pgTable(
  "private_reflection_key_bindings",
  {
    fixtureNamespace: text("fixture_namespace").notNull(),
    ownerUserId: uuid("owner_user_id").notNull(),
    threadId: uuid("thread_id").notNull(),
    commandType: text("command_type").notNull(),
    originalKey: text("original_key").notNull(),
    sourceMessageId: uuid("source_message_id").notNull(),
    taskId: text("task_id").notNull(),
    claimId: uuid("claim_id").notNull(),
  },
  (table) => [
    primaryKey({
      name: "private_reflection_binding_key_pk",
      columns: [
        table.fixtureNamespace,
        table.ownerUserId,
        table.threadId,
        table.commandType,
        table.originalKey,
      ],
    }),
    foreignKey({
      columns: [
        table.fixtureNamespace,
        table.ownerUserId,
        table.threadId,
        table.sourceMessageId,
        table.taskId,
        table.claimId,
      ],
      foreignColumns: [
        privateReflectionClaims.fixtureNamespace,
        privateReflectionClaims.ownerUserId,
        privateReflectionClaims.threadId,
        privateReflectionClaims.sourceMessageId,
        privateReflectionClaims.taskId,
        privateReflectionClaims.id,
      ],
      name: "private_reflection_binding_claim_fk",
    }).onDelete("restrict"),
    check(
      "private_reflection_binding_command_check",
      sql`${table.commandType} = 'private_reflection.run' and ${table.taskId} = 'AI-PRI-REFLECT-001'`,
    ),
    check(
      "private_reflection_binding_key_check",
      sql`${table.originalKey} ~ '^[A-Za-z0-9_-]{8,128}$'`,
    ),
  ],
);

export const privateContinuityEligibilityDecisions = pgTable(
  "private_continuity_eligibility_decisions",
  {
    sourceMessageId: uuid("source_message_id")
      .primaryKey()
      .references(() => privateMessages.id, { onDelete: "restrict" }),
    ownerUserId: uuid("owner_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    threadId: uuid("thread_id")
      .notNull()
      .references(() => privateThreads.id, { onDelete: "restrict" }),
    sourceMessageVersion: bigint("source_message_version", {
      mode: "number",
    }).notNull(),
    sourceFutureModelUseState: text("source_future_model_use_state").notNull(),
    sourceFutureModelUseVersion: bigint("source_future_model_use_version", {
      mode: "number",
    }).notNull(),
    contextSegmentId: uuid("context_segment_id").notNull(),
    continuityEpoch: bigint("continuity_epoch", { mode: "number" }).notNull(),
    triggerOrdinal: bigint("trigger_ordinal", { mode: "number" }).notNull(),
    eligibilityEpoch: bigint("eligibility_epoch", { mode: "number" }).notNull(),
    authorityVersion: bigint("authority_version", { mode: "number" }).notNull(),
    lifecycleVersion: bigint("lifecycle_version", { mode: "number" }).notNull(),
    correctionVersion: bigint("correction_version", {
      mode: "number",
    }).notNull(),
    safetyVersion: bigint("safety_version", { mode: "number" }).notNull(),
    contextMode: text("context_mode"),
    contextModeVersion: bigint("context_mode_version", { mode: "number" }),
    initialOperationId: uuid("initial_operation_id")
      .notNull()
      .references(() => privateModelRuns.id, { onDelete: "restrict" }),
    decisionSchemaVersion: text("decision_schema_version").notNull(),
    resolutionState: text("resolution_state").notNull(),
    eligibilityCeiling: text("eligibility_ceiling"),
    policyVersion: text("policy_version"),
    decisionReason: text("decision_reason").notNull(),
    operationBindingVersion: text("operation_binding_version").notNull(),
    operationBindingDigest: text("operation_binding_digest").notNull(),
    decisionDigestVersion: text("decision_digest_version").notNull(),
    decisionDigest: text("decision_digest").notNull(),
    provenance: text("provenance").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    uniqueIndex("private_continuity_decisions_initial_operation_unique").on(
      table.initialOperationId,
    ),
    uniqueIndex("private_continuity_decisions_trigger_unique").on(
      table.fixtureNamespace,
      table.threadId,
      table.continuityEpoch,
      table.triggerOrdinal,
    ),
    index("private_continuity_decisions_owner_thread_idx").on(
      table.fixtureNamespace,
      table.ownerUserId,
      table.threadId,
      table.triggerOrdinal,
    ),
    foreignKey({
      columns: [
        table.fixtureNamespace,
        table.ownerUserId,
        table.threadId,
        table.sourceMessageId,
        table.sourceMessageVersion,
      ],
      foreignColumns: [
        privateMessages.fixtureNamespace,
        privateMessages.ownerUserId,
        privateMessages.threadId,
        privateMessages.id,
        privateMessages.version,
      ],
      name: "private_continuity_decisions_source_scope_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [
        table.fixtureNamespace,
        table.ownerUserId,
        table.threadId,
        table.sourceMessageId,
        table.initialOperationId,
      ],
      foreignColumns: [
        privateModelRuns.fixtureNamespace,
        privateModelRuns.ownerUserId,
        privateModelRuns.threadId,
        privateModelRuns.sourceMessageId,
        privateModelRuns.id,
      ],
      name: "private_continuity_decisions_initial_operation_scope_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [
        table.fixtureNamespace,
        table.ownerUserId,
        table.threadId,
        table.contextSegmentId,
      ],
      foreignColumns: [
        privateContextSegments.fixtureNamespace,
        privateContextSegments.ownerUserId,
        privateContextSegments.threadId,
        privateContextSegments.id,
      ],
      name: "private_continuity_decisions_context_segment_scope_fk",
    }).onDelete("restrict"),
    check(
      "private_continuity_decisions_versions_safe",
      sql`${table.sourceMessageVersion} > 0
        and ${table.sourceFutureModelUseVersion} > 0
        and ${table.continuityEpoch} > 0
        and ${table.triggerOrdinal} > 0
        and ${table.eligibilityEpoch} > 0
        and ${table.authorityVersion} > 0
        and ${table.lifecycleVersion} > 0
        and ${table.correctionVersion} >= 0
        and ${table.safetyVersion} >= 0
        and ${table.sourceMessageVersion} <= 9007199254740991
        and ${table.sourceFutureModelUseVersion} <= 9007199254740991
        and ${table.continuityEpoch} <= 9007199254740991
        and ${table.triggerOrdinal} <= 9007199254740991
        and ${table.eligibilityEpoch} <= 9007199254740991
        and ${table.authorityVersion} <= 9007199254740991
        and ${table.lifecycleVersion} <= 9007199254740991
        and ${table.correctionVersion} <= 9007199254740991
        and ${table.safetyVersion} <= 9007199254740991
        and (${table.contextModeVersion} is null
          or (${table.contextModeVersion} > 0
            and ${table.contextModeVersion} <= 9007199254740991))`,
    ),
    check(
      "private_continuity_decisions_first_slice_shape",
      sql`${table.operationBindingVersion} = 'private_operation_authority_binding.v1'
        and ${table.provenance} = 'new_writer'
        and ${table.sourceFutureModelUseState} = 'eligible'
        and ${table.sourceFutureModelUseVersion} = 1
        and ${table.operationBindingDigest} ~ '^[a-f0-9]{64}$'
        and ${table.decisionDigest} ~ '^[a-f0-9]{64}$'
        and (
          (${table.decisionSchemaVersion} = 'private_continuity_eligibility_decision.v1'
            and ${table.decisionDigestVersion} = 'private_continuity_decision_digest.v1'
            and ${table.contextMode} is null
            and ${table.contextModeVersion} is null)
          or (${table.decisionSchemaVersion} = 'private_continuity_eligibility_decision.v2'
            and ${table.decisionDigestVersion} = 'private_continuity_decision_digest.v2'
            and ${table.contextMode} in ('ordinary', 'current_segment_only')
            and ${table.contextModeVersion} > 0)
        )
        and (
          (${table.resolutionState} = 'resolved'
            and ${table.eligibilityCeiling} = 'exact_only'
            and ${table.policyVersion} = 'private_continuity_exact_only.v1'
            and ${table.decisionReason} = 'conservative_exact_only')
          or (${table.resolutionState} = 'unresolved'
            and ${table.eligibilityCeiling} is null
            and ${table.policyVersion} is null
            and ${table.decisionReason} in ('policy_unavailable', 'operation_authority_unbound', 'source_authority_incomplete'))
        )`,
    ),
  ],
);

export const privateModelMessageDependencies = pgTable(
  "private_model_message_dependencies",
  {
    runId: uuid("run_id")
      .notNull()
      .references(() => privateModelRuns.id, { onDelete: "restrict" }),
    messageId: uuid("message_id").notNull(),
    messageVersion: bigint("message_version", { mode: "number" }).notNull(),
    ordinal: integer("ordinal").notNull(),
    contentHash: text("content_hash").notNull(),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.runId, table.ordinal] }),
    foreignKey({
      columns: [table.messageId, table.messageVersion],
      foreignColumns: [privateMessages.id, privateMessages.version],
      name: "private_model_message_dependencies_message_version_fk",
    }).onDelete("restrict"),
    uniqueIndex("private_model_message_dependencies_message_unique").on(
      table.runId,
      table.messageId,
      table.messageVersion,
    ),
    check(
      "private_model_message_dependencies_shape",
      sql`${table.ordinal} >= 0
        and ${table.messageVersion} > 0
        and ${table.contentHash} ~ '^[a-f0-9]{64}$'`,
    ),
  ],
);
