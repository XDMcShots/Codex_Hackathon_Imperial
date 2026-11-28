import { and, asc, eq, exists, gt, gte, isNull } from "drizzle-orm";
import { z } from "zod";

import type { EmorapyDatabase } from "@/server/data/database";
import type { ConversationRuntimeTransaction } from "@/server/runtime/conversation-runtime-authority-port";
import {
  providerExposureAttempts,
  providerOperationGraphs,
  providerOperationNodes,
} from "@/server/data/schema/provider-operation";
import {
  providerRuntimeAttemptEvents,
  providerRuntimeGraphBindings,
  providerRuntimeNodeBindings,
} from "@/server/data/schema/provider-runtime";
import {
  runtimeModelBudgetAttemptBindings,
  runtimeModelBudgetDecisions,
} from "@/server/data/schema/runtime-budget";
import {
  createModelBudgetRepository,
  type ModelBudgetAttemptSettlementResult,
} from "@/server/runtime-budget/model-budget-repository";
import {
  settleConversationRuntimeModelBudgetAttempt,
  previewConversationRuntimeModelBudgetAttemptUsing,
  type ConversationRuntimeRateCatalogEntry,
} from "@/server/runtime/conversation-runtime-budget-settlement";
import type { ConversationRuntimeUsageBinding } from "@/server/runtime/conversation-runtime-usage";

const batchInputSchema = z
  .object({
    fixtureNamespace: z
      .string()
      .min(1)
      .max(128)
      .refine((value) => value.trim() === value),
    limit: z.number().int().min(1).max(50).refine(Number.isSafeInteger),
    afterAttemptId: z.uuid().nullable(),
  })
  .strict();

const previewInputSchema = z
  .object({
    fixtureNamespace: z
      .string()
      .min(1)
      .max(128)
      .refine((value) => value.trim() === value),
    profileVersion: z.string().min(1).max(64),
    environmentName: z.string().min(1).max(64),
    limit: z.number().int().min(1).max(50).refine(Number.isSafeInteger),
  })
  .strict();

export type ConversationRuntimeBudgetSettlementBatchCandidate = Readonly<{
  fixtureNamespace: string;
  attemptId: string;
  operationId: string;
  nodeId: string;
  ordinal: number;
}>;

export type ConversationRuntimeBudgetSettlementBatchItem =
  ConversationRuntimeBudgetSettlementBatchCandidate &
    Readonly<{ settlement: ModelBudgetAttemptSettlementResult }>;

export type ConversationRuntimeBudgetSettlementBatchResult =
  | Readonly<{
      status: "completed";
      items: readonly ConversationRuntimeBudgetSettlementBatchItem[];
      hasMore: boolean;
      nextCursor: string | null;
    }>
  | Readonly<{ status: "invalid_input" }>
  | Readonly<{ status: "unavailable" }>;

export type ConversationRuntimeBudgetSettlementPreviewBatchResult =
  | Readonly<{
      status: "completed";
      scope: Readonly<{
        fixtureNamespace: string;
        profileVersion: string;
        environmentName: string;
      }>;
      candidateCount: number;
      estimableCount: number;
      pendingCount: number;
      conflictCount: number;
      estimatedNanoUsd: string;
      hasMore: boolean;
    }>
  | Readonly<{ status: "invalid_input" | "unavailable" }>;

type SettlementCandidateQueryInput = Readonly<{
  database: Pick<ConversationRuntimeTransaction, "select">;
  fixtureNamespace: string;
  profileVersion: string;
  environmentName: string;
  limit: number;
  afterAttemptId: string | null;
}>;

async function readSettlementCandidateRowsUsing(
  input: SettlementCandidateQueryInput,
): Promise<ConversationRuntimeBudgetSettlementBatchCandidate[]> {
  const {
    database,
    fixtureNamespace,
    profileVersion,
    environmentName,
    limit,
    afterAttemptId,
  } = input;
  const eventExists = database
    .select({ attemptId: providerRuntimeAttemptEvents.attemptId })
    .from(providerRuntimeAttemptEvents)
    .where(
      and(
        eq(providerRuntimeAttemptEvents.fixtureNamespace, fixtureNamespace),
        eq(
          providerRuntimeAttemptEvents.attemptId,
          providerExposureAttempts.attemptId,
        ),
        gte(providerRuntimeAttemptEvents.sequence, 1),
      ),
    );

  const query = database
    .select({
      fixtureNamespace: providerExposureAttempts.fixtureNamespace,
      attemptId: providerExposureAttempts.attemptId,
      operationId: providerOperationGraphs.operationId,
      nodeId: providerExposureAttempts.nodeId,
      ordinal: providerRuntimeNodeBindings.ordinal,
    })
    .from(runtimeModelBudgetAttemptBindings)
    .innerJoin(
      runtimeModelBudgetDecisions,
      eq(
        runtimeModelBudgetDecisions.decisionId,
        runtimeModelBudgetAttemptBindings.decisionId,
      ),
    )
    .innerJoin(
      providerExposureAttempts,
      eq(
        providerExposureAttempts.attemptId,
        runtimeModelBudgetAttemptBindings.attemptId,
      ),
    )
    .innerJoin(
      providerOperationGraphs,
      and(
        eq(providerOperationGraphs.fixtureNamespace, fixtureNamespace),
        eq(
          providerOperationGraphs.fixtureNamespace,
          providerExposureAttempts.fixtureNamespace,
        ),
        eq(providerOperationGraphs.graphId, providerExposureAttempts.graphId),
        eq(
          providerOperationGraphs.operationId,
          runtimeModelBudgetDecisions.operationId,
        ),
      ),
    )
    .innerJoin(
      providerOperationNodes,
      and(
        eq(providerOperationNodes.fixtureNamespace, fixtureNamespace),
        eq(
          providerOperationNodes.fixtureNamespace,
          providerExposureAttempts.fixtureNamespace,
        ),
        eq(providerOperationNodes.graphId, providerExposureAttempts.graphId),
        eq(providerOperationNodes.nodeId, providerExposureAttempts.nodeId),
      ),
    )
    .innerJoin(
      providerRuntimeGraphBindings,
      and(
        eq(providerRuntimeGraphBindings.fixtureNamespace, fixtureNamespace),
        eq(
          providerRuntimeGraphBindings.fixtureNamespace,
          providerOperationGraphs.fixtureNamespace,
        ),
        eq(
          providerRuntimeGraphBindings.graphId,
          providerOperationGraphs.graphId,
        ),
      ),
    )
    .innerJoin(
      providerRuntimeNodeBindings,
      and(
        eq(providerRuntimeNodeBindings.fixtureNamespace, fixtureNamespace),
        eq(
          providerRuntimeNodeBindings.fixtureNamespace,
          providerOperationNodes.fixtureNamespace,
        ),
        eq(providerRuntimeNodeBindings.graphId, providerOperationNodes.graphId),
        eq(providerRuntimeNodeBindings.nodeId, providerOperationNodes.nodeId),
        eq(
          providerRuntimeNodeBindings.ordinal,
          runtimeModelBudgetDecisions.attemptNumber,
        ),
      ),
    )
    .where(
      and(
        eq(providerExposureAttempts.fixtureNamespace, fixtureNamespace),
        eq(runtimeModelBudgetDecisions.state, "reserved"),
        eq(runtimeModelBudgetDecisions.profileVersion, profileVersion),
        eq(runtimeModelBudgetDecisions.environmentName, environmentName),
        isNull(runtimeModelBudgetAttemptBindings.settlementEvidence),
        exists(eventExists),
        ...(afterAttemptId === null
          ? []
          : [gt(providerExposureAttempts.attemptId, afterAttemptId)]),
      ),
    )
    .orderBy(asc(providerExposureAttempts.attemptId))
    .limit(limit + 1);

  return await query;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

type UsageBindingResolver = (
  candidate: ConversationRuntimeBudgetSettlementBatchCandidate,
) =>
  | ConversationRuntimeUsageBinding
  | null
  | Promise<ConversationRuntimeUsageBinding | null>;

type SettlementBatchInput = Readonly<{
  database: EmorapyDatabase;
  modelBudgetRepository: ReturnType<typeof createModelBudgetRepository>;
  fixtureNamespace: string;
  limit: number;
  afterAttemptId: string | null;
}> &
  (
    | Readonly<{
        resolveUsageBinding: UsageBindingResolver;
        rateCatalog?: never;
      }>
    | Readonly<{
        resolveUsageBinding?: never;
        rateCatalog: readonly ConversationRuntimeRateCatalogEntry[];
      }>
  );

export async function settleConversationRuntimeModelBudgetBatch(
  input: SettlementBatchInput,
): Promise<ConversationRuntimeBudgetSettlementBatchResult> {
  if (!isRecord(input)) return { status: "invalid_input" };

  const hasResolver = Object.hasOwn(input, "resolveUsageBinding");
  const hasRateCatalog = Object.hasOwn(input, "rateCatalog");
  if (hasResolver === hasRateCatalog) return { status: "invalid_input" };
  const resolveUsageBinding = input.resolveUsageBinding;
  const rateCatalog = input.rateCatalog;
  let selection:
    | Readonly<{
        kind: "resolver";
        resolveUsageBinding: UsageBindingResolver;
      }>
    | Readonly<{
        kind: "catalog";
        rateCatalog: readonly ConversationRuntimeRateCatalogEntry[];
      }>
    | null = null;
  if (hasRateCatalog) {
    if (!Array.isArray(rateCatalog)) return { status: "invalid_input" };
    try {
      selection = {
        kind: "catalog",
        rateCatalog: structuredClone(rateCatalog),
      };
    } catch {
      return { status: "invalid_input" };
    }
  } else if (typeof resolveUsageBinding === "function") {
    selection = { kind: "resolver", resolveUsageBinding };
  } else {
    return { status: "invalid_input" };
  }
  if (selection === null) return { status: "invalid_input" };
  const selectedInput = selection;

  const request = batchInputSchema.safeParse({
    fixtureNamespace: input.fixtureNamespace,
    limit: input.limit,
    afterAttemptId: input.afterAttemptId,
  });
  const repositoryScope = input.modelBudgetRepository?.scope;
  if (
    !request.success ||
    typeof input.database?.select !== "function" ||
    typeof input.database?.transaction !== "function" ||
    typeof input.modelBudgetRepository?.settleAttemptWithin !== "function" ||
    typeof repositoryScope?.profileVersion !== "string" ||
    repositoryScope.profileVersion.trim().length === 0 ||
    typeof repositoryScope.environmentName !== "string" ||
    repositoryScope.environmentName.trim().length === 0
  ) {
    return { status: "invalid_input" };
  }

  const { fixtureNamespace, limit, afterAttemptId } = request.data;
  let rows: Array<ConversationRuntimeBudgetSettlementBatchCandidate>;
  try {
    rows = await readSettlementCandidateRowsUsing({
      database: input.database,
      fixtureNamespace,
      profileVersion: repositoryScope.profileVersion,
      environmentName: repositoryScope.environmentName,
      limit,
      afterAttemptId,
    });
  } catch {
    return { status: "unavailable" };
  }

  const hasMore = rows.length > limit;
  const candidates = rows.slice(0, limit);
  const items: ConversationRuntimeBudgetSettlementBatchItem[] = [];

  for (const candidate of candidates) {
    let settlement: ModelBudgetAttemptSettlementResult;
    try {
      if (selectedInput.kind === "catalog") {
        settlement = await settleConversationRuntimeModelBudgetAttempt({
          database: input.database,
          fixtureNamespace,
          operationId: candidate.operationId,
          nodeId: candidate.nodeId,
          modelBudgetRepository: input.modelBudgetRepository,
          rateCatalog: selectedInput.rateCatalog,
        });
      } else {
        const usageBinding = await selectedInput.resolveUsageBinding(candidate);
        settlement = usageBinding
          ? await settleConversationRuntimeModelBudgetAttempt({
              database: input.database,
              fixtureNamespace,
              operationId: candidate.operationId,
              nodeId: candidate.nodeId,
              modelBudgetRepository: input.modelBudgetRepository,
              usageBinding,
            })
          : { status: "pending", reason: "usage_binding_unavailable" };
      }
    } catch {
      settlement = { status: "pending", reason: "settlement_unavailable" };
    }
    items.push({ ...candidate, settlement });
  }

  return {
    status: "completed",
    items,
    hasMore,
    nextCursor: hasMore ? (candidates.at(-1)?.attemptId ?? null) : null,
  };
}

export type ConversationRuntimeBudgetSettlementPreviewBatchInput = Readonly<{
  database: EmorapyDatabase;
  fixtureNamespace: string;
  profileVersion: string;
  environmentName: string;
  limit: number;
  rateCatalog: readonly ConversationRuntimeRateCatalogEntry[];
}>;

export async function previewConversationRuntimeModelBudgetBatch(
  input: ConversationRuntimeBudgetSettlementPreviewBatchInput,
): Promise<ConversationRuntimeBudgetSettlementPreviewBatchResult> {
  if (
    !isRecord(input) ||
    typeof input.database?.select !== "function" ||
    typeof input.database?.transaction !== "function" ||
    !Array.isArray(input.rateCatalog)
  ) {
    return { status: "invalid_input" };
  }
  const request = previewInputSchema.safeParse({
    fixtureNamespace: input.fixtureNamespace,
    profileVersion: input.profileVersion,
    environmentName: input.environmentName,
    limit: input.limit,
  });
  if (!request.success) return { status: "invalid_input" };

  let rateCatalog: readonly ConversationRuntimeRateCatalogEntry[];
  try {
    rateCatalog = structuredClone(input.rateCatalog);
  } catch {
    return { status: "invalid_input" };
  }

  const scope = {
    fixtureNamespace: request.data.fixtureNamespace,
    profileVersion: request.data.profileVersion,
    environmentName: request.data.environmentName,
  };
  try {
    return await input.database.transaction(
      async (transaction) => {
        const rows = await readSettlementCandidateRowsUsing({
          database: transaction,
          ...scope,
          limit: request.data.limit,
          afterAttemptId: null,
        });
        const hasMore = rows.length > request.data.limit;
        const candidates = rows.slice(0, request.data.limit);
        let estimableCount = 0;
        let pendingCount = 0;
        let conflictCount = 0;
        let estimatedNanoUsd = 0n;

        for (const candidate of candidates) {
          const selection =
            await previewConversationRuntimeModelBudgetAttemptUsing(
              transaction,
              {
                fixtureNamespace: candidate.fixtureNamespace,
                operationId: candidate.operationId,
                nodeId: candidate.nodeId,
                rateCatalog,
              },
            );
          if (selection.status === "estimable") {
            estimableCount += 1;
            estimatedNanoUsd += BigInt(selection.estimatedNanoUsd);
          } else if (selection.status === "conflict") {
            conflictCount += 1;
          } else {
            pendingCount += 1;
          }
        }

        return {
          status: "completed",
          scope,
          candidateCount: candidates.length,
          estimableCount,
          pendingCount,
          conflictCount,
          estimatedNanoUsd: estimatedNanoUsd.toString(),
          hasMore,
        };
      },
      { isolationLevel: "repeatable read", accessMode: "read only" },
    );
  } catch {
    return { status: "unavailable" };
  }
}
