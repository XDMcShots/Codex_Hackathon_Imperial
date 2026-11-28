import { createHash } from "node:crypto";

import { sql } from "drizzle-orm";
import { z } from "zod";

import type { EmorapyDatabase } from "@/server/data/database";
import { settleConversationRuntimeReplyUsageInScopedEvidenceTransaction } from "@/server/runtime/conversation-runtime-scoped-usage-settlement";
import type {
  ConversationRuntimeReplyUsageSettlementInput,
  ConversationRuntimeReplyUsageSettlementResult,
} from "@/server/runtime/conversation-runtime-reply-usage-settlement";
import { id } from "@/server/usage-metering/observation";

const pageInputSchema = z
  .object({
    fixtureNamespace: z.string().min(1).max(128),
    afterOperationId: z.uuid().nullable(),
    limit: z.number().int().min(1).max(50),
  })
  .strict();

const settlementWorkRowSchema = z
  .object({
    operation_id: z.uuid(),
    graph_id: z.uuid(),
    receipt_id: z.uuid(),
    kind: z.enum(["private", "shared"]),
    ledger_id: id,
    grant_id: id,
    published_at: z.iso.datetime(),
  })
  .strict();

type SettlementWork = Readonly<{
  fixtureNamespace: string;
  operationId: string;
  graphId: string;
  receiptId: string;
  kind: "private" | "shared";
  ledgerId: string;
  grantId: string;
  publishedAt: string;
}>;

type SettlementLatePolicy =
  ConversationRuntimeReplyUsageSettlementInput["command"]["latePolicy"];

type ApprovedSettlementPlan = Pick<
  ConversationRuntimeReplyUsageSettlementInput,
  "binding" | "bindings" | "readerGeneration" | "writerGeneration"
> &
  Readonly<{ latePolicy: SettlementLatePolicy; settleBefore?: string }>;

export type ConversationRuntimeReplyUsageSettlementPageInput = Readonly<{
  database: Pick<EmorapyDatabase, "execute" | "transaction">;
  fixtureNamespace: string;
  afterOperationId: string | null;
  limit: number;
  resolveApprovedSettlementPlan: (
    work: SettlementWork,
  ) => Promise<ApprovedSettlementPlan | null>;
}>;

export type ConversationRuntimeReplyUsageSettlementPageResult =
  | Readonly<{ status: "unavailable" }>
  | Readonly<{
      status: "completed";
      items: readonly Readonly<{
        operationId: string;
        settlement:
          | ConversationRuntimeReplyUsageSettlementResult
          | Readonly<{
              status: "pending";
              reason: "settlement_plan_missing";
            }>;
      }>[];
      nextCursor: string | null;
    }>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function eventIdForWork(work: SettlementWork): string {
  const digest = createHash("sha256")
    .update(`${work.fixtureNamespace}:${work.operationId}`, "utf8")
    .digest("hex");
  return `ecr.d7.reply-settlement.v1:${digest}`;
}

function readSettlementWork(
  raw: unknown,
  fixtureNamespace: string,
): SettlementWork | undefined {
  const parsed = settlementWorkRowSchema.safeParse(raw);
  if (!parsed.success) return undefined;

  const publishedAt = parsed.data.published_at;
  const publishedAtMilliseconds = Date.parse(publishedAt);
  if (!Number.isFinite(publishedAtMilliseconds)) return undefined;
  const publishedAtIso = new Date(publishedAtMilliseconds).toISOString();

  return Object.freeze({
    fixtureNamespace,
    operationId: parsed.data.operation_id.toLowerCase(),
    graphId: parsed.data.graph_id.toLowerCase(),
    receiptId: parsed.data.receipt_id.toLowerCase(),
    kind: parsed.data.kind,
    ledgerId: parsed.data.ledger_id,
    grantId: parsed.data.grant_id,
    publishedAt: publishedAtIso,
  });
}

function isLatePolicy(value: unknown): value is SettlementLatePolicy {
  return value === "original-cycle" || value === "pending";
}

function matchesPlan(
  work: SettlementWork,
  value: unknown,
): value is ApprovedSettlementPlan {
  if (!isRecord(value) || !isRecord(value.binding)) return false;
  return (
    value.binding.kind === work.kind &&
    value.binding.ledgerId === work.ledgerId &&
    value.binding.grantId === work.grantId &&
    Array.isArray(value.bindings) &&
    typeof value.readerGeneration === "number" &&
    Number.isSafeInteger(value.readerGeneration) &&
    value.readerGeneration > 0 &&
    typeof value.writerGeneration === "number" &&
    Number.isSafeInteger(value.writerGeneration) &&
    value.writerGeneration > 0 &&
    (value.settleBefore === undefined ||
      z.iso.datetime().safeParse(value.settleBefore).success) &&
    isLatePolicy(value.latePolicy)
  );
}

export async function runConversationRuntimeReplyUsageSettlementPage(
  untrustedInput: ConversationRuntimeReplyUsageSettlementPageInput,
): Promise<ConversationRuntimeReplyUsageSettlementPageResult> {
  if (!isRecord(untrustedInput)) return { status: "unavailable" };
  const database = untrustedInput.database;
  const resolver = untrustedInput.resolveApprovedSettlementPlan;
  if (
    !isRecord(database) ||
    typeof database.execute !== "function" ||
    typeof database.transaction !== "function" ||
    typeof resolver !== "function"
  ) {
    return { status: "unavailable" };
  }

  const pageInput = pageInputSchema.safeParse({
    fixtureNamespace: untrustedInput.fixtureNamespace,
    afterOperationId: untrustedInput.afterOperationId,
    limit: untrustedInput.limit,
  });
  if (!pageInput.success) return { status: "unavailable" };

  const fixtureNamespace = pageInput.data.fixtureNamespace;
  const afterOperationId =
    pageInput.data.afterOperationId?.toLowerCase() ?? null;
  const limit = pageInput.data.limit;

  let rawRows: readonly unknown[];
  try {
    const page = await database.execute<Record<string, unknown>>(sql`
      select operation_id, graph_id, receipt_id, kind, ledger_id, grant_id,
             pg_catalog.to_char(
               pg_catalog.timezone('UTC', published_at),
               'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'
             ) as published_at
      from usage_product_v1.list_reply_settlement_work(
        ${fixtureNamespace},
        ${afterOperationId}::uuid,
        ${limit}
      )
    `);
    if (!Array.isArray(page.rows) || page.rows.length > limit) {
      return { status: "unavailable" };
    }
    rawRows = page.rows;
  } catch {
    return { status: "unavailable" };
  }

  const workItems: SettlementWork[] = [];
  let previousOperationId = afterOperationId;
  for (const rawRow of rawRows) {
    const work = readSettlementWork(rawRow, fixtureNamespace);
    if (
      !work ||
      (previousOperationId !== null && work.operationId <= previousOperationId)
    ) {
      return { status: "unavailable" };
    }
    workItems.push(work);
    previousOperationId = work.operationId;
  }

  const items: {
    operationId: string;
    settlement:
      | ConversationRuntimeReplyUsageSettlementResult
      | Readonly<{ status: "pending"; reason: "settlement_plan_missing" }>;
  }[] = [];

  for (const work of workItems) {
    let settlement:
      | ConversationRuntimeReplyUsageSettlementResult
      | Readonly<{ status: "pending"; reason: "settlement_plan_missing" }>;
    try {
      const plan = await resolver(work);
      if (plan === null) {
        settlement = {
          status: "pending",
          reason: "settlement_plan_missing",
        };
      } else if (!matchesPlan(work, plan)) {
        settlement = { status: "unavailable" };
      } else {
        settlement =
          await settleConversationRuntimeReplyUsageInScopedEvidenceTransaction(
            database,
            {
              readerGeneration: plan.readerGeneration,
              writerGeneration: plan.writerGeneration,
              binding: plan.binding,
              command: {
                type: "settle",
                operationId: work.operationId,
                eventId: eventIdForWork(work),
                at: work.publishedAt,
                latePolicy: plan.latePolicy,
              },
              scope: {
                fixtureNamespace: work.fixtureNamespace,
                operationId: work.operationId,
              },
              bindings: plan.bindings,
              ...(plan.settleBefore === undefined
                ? {}
                : { settleBefore: plan.settleBefore }),
            },
          );
      }
    } catch {
      settlement = { status: "unavailable" };
    }
    items.push({ operationId: work.operationId, settlement });
  }

  const lastOperationId = workItems.at(-1)?.operationId ?? null;
  return {
    status: "completed",
    items,
    nextCursor: workItems.length === limit ? lastOperationId : null,
  };
}
