import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  foreignKey,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

import { privateMessages, privateModelRuns, privateThreads } from "./private";

export const privateRuntimeThreadHeads = pgTable(
  "private_runtime_thread_heads",
  {
    fixtureNamespace: text("fixture_namespace").notNull(),
    ownerUserId: uuid("owner_user_id").notNull(),
    threadId: uuid("thread_id").notNull(),
    fence: bigint("fence", { mode: "bigint" })
      .notNull()
      .default(sql`0`),
  },
  (table) => [
    primaryKey({
      columns: [table.fixtureNamespace, table.ownerUserId, table.threadId],
      name: "private_runtime_thread_heads_pk",
    }),
    foreignKey({
      columns: [table.fixtureNamespace, table.ownerUserId, table.threadId],
      foreignColumns: [
        privateThreads.fixtureNamespace,
        privateThreads.ownerUserId,
        privateThreads.id,
      ],
      name: "private_runtime_thread_heads_thread_scope_fk",
    }).onDelete("restrict"),
    check(
      "private_runtime_thread_heads_fence_nonnegative",
      sql`${table.fence} >= 0`,
    ),
  ],
);

export const privateRuntimeOperations = pgTable(
  "private_runtime_operations",
  {
    operationId: uuid("operation_id").primaryKey(),
    fixtureNamespace: text("fixture_namespace").notNull(),
    ownerUserId: uuid("owner_user_id").notNull(),
    threadId: uuid("thread_id").notNull(),
    sourceMessageId: uuid("source_message_id").notNull(),
    operationKey: text("operation_key").notNull(),
    requestDigest: text("request_digest").notNull(),
    runtimeRevision: text("runtime_revision").notNull(),
    policyRevision: text("policy_revision").notNull(),
    epoch: bigint("epoch", { mode: "bigint" }).notNull(),
    triggerSeq: bigint("trigger_seq", { mode: "bigint" }).notNull(),
    triggerRevision: bigint("trigger_revision", { mode: "bigint" }).notNull(),
    triggerEligibilityRevision: bigint("trigger_eligibility_revision", {
      mode: "bigint",
    }).notNull(),
    readThroughSeq: bigint("read_through_seq", { mode: "bigint" }).notNull(),
    membershipRevision: bigint("membership_revision", {
      mode: "bigint",
    }).notNull(),
    eligibilityRevision: bigint("eligibility_revision", {
      mode: "bigint",
    }).notNull(),
    authorityVersion: bigint("authority_version", { mode: "bigint" }).notNull(),
    correctionVersion: bigint("correction_version", {
      mode: "bigint",
    }).notNull(),
    safetyVersion: bigint("safety_version", { mode: "bigint" }).notNull(),
    contextModeVersion: bigint("context_mode_version", {
      mode: "bigint",
    }).notNull(),
    contextSegmentId: uuid("context_segment_id").notNull(),
    state: text("state").notNull().default("queued"),
    fence: bigint("fence", { mode: "bigint" }),
    workerId: text("worker_id"),
    leaseExpiresAt: timestamp("lease_expires_at", { withTimezone: true }),
    claimedRunStartedAt: timestamp("claimed_run_started_at", {
      withTimezone: true,
    }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => {
    const executionFieldsAllNull = sql`
      ${table.fence} is null
      and ${table.workerId} is null
      and ${table.leaseExpiresAt} is null
      and ${table.claimedRunStartedAt} is null`;
    const executionFieldsAllValid = sql`
      ${table.fence} is not null
      and ${table.fence} > 0
      and ${table.workerId} is not null
      and btrim(${table.workerId}) <> ''
      and ${table.leaseExpiresAt} is not null
      and ${table.claimedRunStartedAt} is not null`;

    return [
      uniqueIndex("private_runtime_operations_scope_key_unique").on(
        table.fixtureNamespace,
        table.ownerUserId,
        table.threadId,
        table.operationKey,
      ),
      uniqueIndex("private_runtime_operations_scope_source_unique").on(
        table.fixtureNamespace,
        table.ownerUserId,
        table.threadId,
        table.sourceMessageId,
      ),
      foreignKey({
        columns: [table.fixtureNamespace, table.ownerUserId, table.threadId],
        foreignColumns: [
          privateThreads.fixtureNamespace,
          privateThreads.ownerUserId,
          privateThreads.id,
        ],
        name: "private_runtime_operations_thread_scope_fk",
      }).onDelete("restrict"),
      foreignKey({
        columns: [
          table.fixtureNamespace,
          table.ownerUserId,
          table.threadId,
          table.sourceMessageId,
          table.operationId,
        ],
        foreignColumns: [
          privateModelRuns.fixtureNamespace,
          privateModelRuns.ownerUserId,
          privateModelRuns.threadId,
          privateModelRuns.sourceMessageId,
          privateModelRuns.id,
        ],
        name: "private_runtime_operations_model_run_scope_fk",
      }).onDelete("restrict"),
      check(
        "private_runtime_operations_identity_nonempty",
        sql`btrim(${table.fixtureNamespace}) <> ''
          and btrim(${table.operationKey}) <> ''
          and btrim(${table.runtimeRevision}) <> ''
          and btrim(${table.policyRevision}) <> ''`,
      ),
      check(
        "private_runtime_operations_request_digest_shape",
        sql`${table.requestDigest} ~ '^[a-f0-9]{64}$'`,
      ),
      check(
        "private_runtime_operations_captured_counters_safe",
        sql`${table.epoch} > 0 and ${table.epoch} <= 9007199254740991
          and ${table.triggerSeq} > 0 and ${table.triggerSeq} <= 9007199254740991
          and ${table.triggerRevision} > 0 and ${table.triggerRevision} <= 9007199254740991
          and ${table.triggerEligibilityRevision} > 0 and ${table.triggerEligibilityRevision} <= 9007199254740991
          and ${table.readThroughSeq} >= ${table.triggerSeq} and ${table.readThroughSeq} <= 9007199254740991
          and ${table.membershipRevision} > 0 and ${table.membershipRevision} <= 9007199254740991
          and ${table.eligibilityRevision} > 0 and ${table.eligibilityRevision} <= 9007199254740991
          and ${table.authorityVersion} > 0 and ${table.authorityVersion} <= 9007199254740991
          and ${table.correctionVersion} >= 0 and ${table.correctionVersion} <= 9007199254740991
          and ${table.safetyVersion} >= 0 and ${table.safetyVersion} <= 9007199254740991
          and ${table.contextModeVersion} > 0 and ${table.contextModeVersion} <= 9007199254740991`,
      ),
      check(
        "private_runtime_operations_state_shape",
        sql`(
          ${table.state} = 'queued'
          and ${executionFieldsAllNull}
        ) or (
          ${table.state} in ('preparing', 'effect_pending', 'reconciliation_required')
          and ${executionFieldsAllValid}
        ) or (
          ${table.state} in ('completed', 'cancelled')
          and (${executionFieldsAllNull} or ${executionFieldsAllValid})
        ) or (
          ${table.state} = 'failed'
          and ${executionFieldsAllValid}
        )`,
      ),
      check(
        "private_runtime_operations_state_value",
        sql`${table.state} in ('queued', 'preparing', 'effect_pending', 'reconciliation_required', 'completed', 'cancelled', 'failed')`,
      ),
    ];
  },
);

export const privateRuntimePublications = pgTable(
  "private_runtime_publications",
  {
    receiptId: uuid("receipt_id").primaryKey(),
    fixtureNamespace: text("fixture_namespace").notNull(),
    ownerUserId: uuid("owner_user_id").notNull(),
    threadId: uuid("thread_id").notNull(),
    revision: bigint("revision", { mode: "bigint" }).notNull(),
    state: text("state").notNull(),
    contextSegmentId: uuid("context_segment_id").notNull(),
    epoch: bigint("epoch", { mode: "bigint" }).notNull(),
    runtimeRevision: text("runtime_revision").notNull(),
    sourceManifestDigest: text("source_manifest_digest").notNull(),
    outputMessageId: uuid("output_message_id").notNull(),
    outputRevision: bigint("output_revision", { mode: "bigint" }).notNull(),
    outputSeq: bigint("output_seq", { mode: "bigint" }).notNull(),
    runId: uuid("run_id").notNull(),
    trigger: jsonb("trigger").notNull(),
    dependencies: jsonb("dependencies").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("private_runtime_publications_namespace_output_unique").on(
      table.fixtureNamespace,
      table.outputMessageId,
    ),
    uniqueIndex("private_runtime_publications_namespace_run_unique").on(
      table.fixtureNamespace,
      table.runId,
    ),
    foreignKey({
      columns: [table.fixtureNamespace, table.ownerUserId, table.threadId],
      foreignColumns: [
        privateThreads.fixtureNamespace,
        privateThreads.ownerUserId,
        privateThreads.id,
      ],
      name: "private_runtime_publications_thread_scope_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [
        table.fixtureNamespace,
        table.ownerUserId,
        table.threadId,
        table.outputMessageId,
      ],
      foreignColumns: [
        privateMessages.fixtureNamespace,
        privateMessages.ownerUserId,
        privateMessages.threadId,
        privateMessages.id,
      ],
      name: "private_runtime_publications_output_scope_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [table.fixtureNamespace, table.runId, table.ownerUserId],
      foreignColumns: [
        privateModelRuns.fixtureNamespace,
        privateModelRuns.id,
        privateModelRuns.ownerUserId,
      ],
      name: "private_runtime_publications_run_scope_fk",
    }).onDelete("restrict"),
    check(
      "private_runtime_publications_identity_nonempty",
      sql`btrim(${table.fixtureNamespace}) <> ''
        and btrim(${table.runtimeRevision}) <> ''`,
    ),
    check(
      "private_runtime_publications_state_value",
      sql`${table.state} in ('published', 'revoked')`,
    ),
    check(
      "private_runtime_publications_positive_counters",
      sql`${table.revision} > 0
        and ${table.epoch} > 0
        and ${table.outputRevision} > 0
        and ${table.outputSeq} > 0`,
    ),
    check(
      "private_runtime_publications_digest_shape",
      sql`${table.sourceManifestDigest} ~ '^[a-f0-9]{64}$'`,
    ),
    check(
      "private_runtime_publications_json_shape",
      sql`jsonb_typeof(${table.trigger}) = 'object'
        and jsonb_typeof(${table.dependencies}) = 'array'`,
    ),
  ],
);

export const privateRuntimeCheckpoints = pgTable(
  "private_runtime_checkpoints",
  {
    id: uuid("id").primaryKey(),
    fixtureNamespace: text("fixture_namespace").notNull(),
    ownerUserId: uuid("owner_user_id").notNull(),
    threadId: uuid("thread_id").notNull(),
    epoch: bigint("epoch", { mode: "bigint" }).notNull(),
    runtimeRevision: text("runtime_revision").notNull(),
    policyRevision: text("policy_revision").notNull(),
    revision: bigint("revision", { mode: "bigint" }).notNull(),
    throughSeq: bigint("through_seq", { mode: "bigint" }).notNull(),
    prefixDigest: text("prefix_digest").notNull(),
    summary: text("summary").notNull(),
    sourceRefs: jsonb("source_refs").notNull(),
    generationProof: jsonb("generation_proof").$type<Record<string, unknown>>(),
    lastCommitDigest: text("last_commit_digest").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("private_runtime_checkpoints_partition_unique").on(
      table.fixtureNamespace,
      table.ownerUserId,
      table.threadId,
      table.epoch,
      table.runtimeRevision,
      table.policyRevision,
    ),
    foreignKey({
      columns: [table.fixtureNamespace, table.ownerUserId, table.threadId],
      foreignColumns: [
        privateThreads.fixtureNamespace,
        privateThreads.ownerUserId,
        privateThreads.id,
      ],
      name: "private_runtime_checkpoints_thread_scope_fk",
    }).onDelete("restrict"),
    check(
      "private_runtime_checkpoints_identity_nonempty",
      sql`btrim(${table.fixtureNamespace}) <> ''
        and btrim(${table.runtimeRevision}) <> ''
        and btrim(${table.policyRevision}) <> ''`,
    ),
    check(
      "private_runtime_checkpoints_counter_shape",
      sql`${table.epoch} >= 0
        and ${table.revision} > 0
        and ${table.throughSeq} > 0`,
    ),
    check(
      "private_runtime_checkpoints_digest_shape",
      sql`${table.prefixDigest} ~ '^[a-f0-9]{64}$'
        and ${table.lastCommitDigest} ~ '^[a-f0-9]{64}$'`,
    ),
    check(
      "private_runtime_checkpoints_payload_shape",
      sql`btrim(${table.summary}) <> ''
        and jsonb_typeof(${table.sourceRefs}) = 'array'`,
    ),
    check(
      "private_runtime_checkpoints_generation_proof_shape",
      sql`${table.generationProof} is null or (
        jsonb_typeof(${table.generationProof}) = 'object'
        and coalesce(
          ${table.generationProof} ->> 'schemaVersion' = 'ecr_private_checkpoint_generation/1',
          false
        )
      )`,
    ),
  ],
);
