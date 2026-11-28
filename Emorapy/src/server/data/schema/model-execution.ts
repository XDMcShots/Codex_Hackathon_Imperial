import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";

export const modelExecutionReceipts = pgTable(
  "model_execution_receipts",
  {
    receiptId: uuid("receipt_id").defaultRandom().primaryKey(),
    operationId: uuid("operation_id").notNull(),
    taskId: text("task_id").notNull(),
    taskVersion: text("task_version").notNull(),
    promptVersion: text("prompt_version").notNull(),
    schemaVersion: text("schema_version").notNull(),
    provider: text("provider").notNull(),
    requestedModel: text("requested_model").notNull(),
    returnedModel: text("returned_model"),
    reasoningEffort: text("reasoning_effort").notNull(),
    store: boolean("store").notNull(),
    attemptNumber: integer("attempt_number"),
    maxOutputTokens: integer("max_output_tokens"),
    resultClass: text("result_class").notNull(),
    failureKind: text("failure_kind"),
    latencyMs: bigint("latency_ms", { mode: "number" }).notNull(),
    retryAfterMs: bigint("retry_after_ms", { mode: "number" }),
    providerRequestId: text("provider_request_id"),
    inputTokens: bigint("input_tokens", { mode: "number" }),
    cachedInputTokens: bigint("cached_input_tokens", { mode: "number" }),
    cacheWriteTokens: bigint("cache_write_tokens", { mode: "number" }),
    outputTokens: bigint("output_tokens", { mode: "number" }),
    reasoningTokens: bigint("reasoning_tokens", { mode: "number" }),
    totalTokens: bigint("total_tokens", { mode: "number" }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    index("model_execution_receipts_task_created_idx").on(
      table.fixtureNamespace,
      table.taskId,
      table.createdAt,
    ),
    index("model_execution_receipts_operation_created_idx").on(
      table.operationId,
      table.createdAt,
    ),
    check(
      "model_execution_receipts_provider_check",
      sql`${table.provider} in ('fake', 'openai')`,
    ),
    check(
      "model_execution_receipts_reasoning_check",
      sql`${table.reasoningEffort} in ('none', 'low', 'medium', 'high')`,
    ),
    check("model_execution_receipts_store_check", sql`${table.store} = false`),
    check(
      "model_execution_receipts_attempt_check",
      sql`(${table.attemptNumber} is null and ${table.maxOutputTokens} is null)
        or (${table.attemptNumber} between 1 and 2 and ${table.maxOutputTokens} > 0)`,
    ),
    check(
      "model_execution_receipts_result_class_check",
      sql`${table.resultClass} in ('completed', 'refusal', 'incomplete', 'timeout', 'rate_limited', 'provider_error')`,
    ),
    check(
      "model_execution_receipts_task_check",
      sql`${table.taskId} in ('AI-PRI-REFLECT-001', 'AI-PRI-CONVERSE-001', 'AI-PRI-CAPSULE-001', 'AI-SHR-FRAME-001', 'AI-SHR-CONVERSE-001', 'AI-SHR-INTERVENE-001', 'AI-SHR-AGREEMENT-001', 'AI-SHR-ACTIVITY-001', 'AI-PRI-LEARNING-001', 'AI-PRI-MEMORY-001', 'AI-SHR-MEMORY-001')`,
    ),
    check(
      "model_execution_receipts_version_check",
      sql`${table.taskVersion} in ('1.0.0', '2.0.0', '3.0.0') and ${table.promptVersion} in ('p1', 'p2') and ${table.schemaVersion} in ('1', '2')`,
    ),
    check(
      "model_execution_receipts_result_shape",
      sql`(
        ${table.resultClass} = 'completed'
        and ${table.returnedModel} is not null
        and ${table.failureKind} is null
        and ${table.retryAfterMs} is null
      ) or (
        ${table.resultClass} <> 'completed'
        and ${table.returnedModel} is null
        and ${table.failureKind} is not null
        and ((${table.resultClass} = 'rate_limited' and ${table.retryAfterMs} is not null)
          or (${table.resultClass} <> 'rate_limited' and ${table.retryAfterMs} is null))
      )`,
    ),
    check(
      "model_execution_receipts_token_shape",
      sql`(
        ${table.inputTokens} is null
        and ${table.cachedInputTokens} is null
        and ${table.cacheWriteTokens} is null
        and ${table.outputTokens} is null
        and ${table.reasoningTokens} is null
        and ${table.totalTokens} is null
      ) or (
        ${table.inputTokens} is not null and ${table.inputTokens} >= 0
        and ${table.cachedInputTokens} is not null and ${table.cachedInputTokens} >= 0
        and ${table.cacheWriteTokens} is not null and ${table.cacheWriteTokens} >= 0
        and ${table.outputTokens} is not null and ${table.outputTokens} >= 0
        and ${table.reasoningTokens} is not null and ${table.reasoningTokens} >= 0
        and ${table.totalTokens} is not null and ${table.totalTokens} >= 0
      )`,
    ),
    check(
      "model_execution_receipts_latency_nonnegative",
      sql`${table.latencyMs} >= 0`,
    ),
    check(
      "model_execution_receipts_retry_nonnegative",
      sql`${table.retryAfterMs} is null or ${table.retryAfterMs} >= 0`,
    ),
    check(
      "model_execution_receipts_provider_request_id_check",
      sql`${table.providerRequestId} is null or ${table.providerRequestId} ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$'`,
    ),
  ],
);
