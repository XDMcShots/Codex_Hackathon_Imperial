import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

import { and, desc, eq, sql } from "drizzle-orm";
import { z } from "zod";

import {
  conversationRuntimeNodeRegistrationReceiptSchema,
  conversationRuntimeNodePurposeSchema,
  type ConversationRuntimeNodeRegistrationReceipt,
} from "@/server/ai/conversation-runtime/contracts/node-registration";
import { conversationRuntimeWorstCaseSchema } from "@/server/ai/conversation-runtime/contracts/operation-registration";
import {
  bindConversationRuntimeRequest,
  freezeConversationRuntimeProviderProfile,
  frozenConversationRuntimeProviderProfileSchema,
  type ConversationRuntimeRequestBinding,
  type FrozenConversationRuntimeProviderProfile,
} from "@/server/ai/conversation-runtime/provider-request-binding";
import type { ProviderRequestPreview } from "@/server/ai/conversation-runtime/openai-conversation-replay";
import type { HardenedOpenAIResponsesRawBoundary } from "@/server/ai/openai/hardened-openai-responses-boundary";
import type { EmorapyDatabase } from "@/server/data/database";
import { providerOperationNodes } from "@/server/data/schema/provider-operation";
import { providerRuntimeNodeBindings } from "@/server/data/schema/provider-runtime";
import {
  loadConversationRuntimeNodeUsing,
  loadRegistrationUsing,
  type ConversationRuntimeRegistrationReceipt,
} from "@/server/runtime/conversation-runtime-operation-service";
import { readConversationRuntimeAttemptUsing } from "@/server/runtime/conversation-runtime-attempt-service";

type Transaction = Parameters<Parameters<EmorapyDatabase["transaction"]>[0]>[0];

const uuidSchema = z.uuid();
const identifierSchema = z
  .string()
  .min(1)
  .refine((value) => value.trim().length > 0);
const digestSchema = z.string().regex(/^[a-f0-9]{64}$/);
const requestKindSchema = z.enum(["conversation", "summary"]);
const inputSchema = z
  .object({
    operationId: uuidSchema,
    predecessor: z
      .object({
        nodeId: uuidSchema,
        attemptId: uuidSchema,
        resultEventDigest: digestSchema,
      })
      .strict(),
    node: z
      .object({
        logicalNodeKey: identifierSchema.max(128),
        snapshotId: identifierSchema,
        purpose: conversationRuntimeNodePurposeSchema,
        profile: frozenConversationRuntimeProviderProfileSchema,
        requestKind: requestKindSchema,
        preview: z.unknown(),
        worstCase: conversationRuntimeWorstCaseSchema,
      })
      .strict(),
  })
  .strict();

type CapturedNodeInput = z.infer<typeof inputSchema>["node"] &
  Readonly<{ binding: ConversationRuntimeRequestBinding }>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasOnlyKeys(
  value: Record<string, unknown>,
  expected: readonly string[],
): boolean {
  const keys = Object.keys(value);
  return (
    keys.length === expected.length &&
    keys.every((key) => expected.includes(key))
  );
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const nested of Object.values(value as Record<string, unknown>)) {
      deepFreeze(nested);
    }
    Object.freeze(value);
  }
  return value;
}

function canonicalNodeIdentity(
  node: ConversationRuntimeNodeRegistrationReceipt,
): unknown {
  return {
    logicalNodeKey: node.logicalNodeKey,
    snapshotId: node.snapshotId,
    purpose: node.purpose,
    profile: node.profile,
    binding: node.binding,
    worstCase: node.worstCase,
    predecessorNodeId: node.predecessorNodeId,
    allowedPredecessorOutcome: node.allowedPredecessorOutcome,
  };
}

function requestKindForPurpose(
  purpose: CapturedNodeInput["purpose"],
): "conversation" | "summary" {
  return purpose === "compaction" ? "summary" : "conversation";
}

function nodePurposeForStorage(
  purpose: CapturedNodeInput["purpose"],
): "generation" | "compaction" {
  return purpose === "compaction" ? "compaction" : "generation";
}

function predecessorOutcomeForResult(
  outcomeKind: string | undefined,
): "ecr_summary" | "ecr_tool_continuation" | null {
  if (outcomeKind === "summary") return "ecr_summary";
  if (outcomeKind === "tool_continuation") return "ecr_tool_continuation";
  return null;
}

async function validatePredecessor(
  transaction: Transaction,
  fixtureNamespace: string,
  registration: ConversationRuntimeRegistrationReceipt,
  input: z.infer<typeof inputSchema>,
): Promise<
  | Readonly<{
      status: "valid";
      node: ConversationRuntimeNodeRegistrationReceipt;
      outcome: "ecr_summary" | "ecr_tool_continuation";
    }>
  | Readonly<{ status: "conflict" | "unavailable" }>
> {
  const predecessorNode = await loadConversationRuntimeNodeUsing(
    transaction,
    fixtureNamespace,
    registration,
    input.predecessor.nodeId,
  );
  if (predecessorNode.status !== "found") {
    return {
      status:
        predecessorNode.status === "not_found" ? "conflict" : "unavailable",
    };
  }
  const attempt = await readConversationRuntimeAttemptUsing(transaction, {
    fixtureNamespace,
    operationId: input.operationId,
    nodeId: input.predecessor.nodeId,
  });
  if (attempt.status !== "found") {
    return {
      status: attempt.status === "not_found" ? "conflict" : "unavailable",
    };
  }
  const terminal = attempt.receipt.firstTerminal;
  const outcome = predecessorOutcomeForResult(
    terminal?.payload.source === "provider"
      ? terminal.payload.outcomeKind
      : undefined,
  );
  if (
    terminal === null ||
    terminal.sequence !== 1 ||
    terminal.kind !== "result" ||
    terminal.eventDigest !== input.predecessor.resultEventDigest ||
    attempt.receipt.attemptId !== input.predecessor.attemptId ||
    attempt.nativeState.providerOutcome !== "runtime_known" ||
    attempt.nativeState.validationOutcome !== "validated" ||
    attempt.nativeState.publicationOutcome !== "withheld" ||
    outcome === null ||
    (predecessorNode.node.purpose === "reply" &&
      outcome !== "ecr_tool_continuation" &&
      outcome !== "ecr_summary") ||
    (predecessorNode.node.purpose === "tool_continuation" &&
      outcome !== "ecr_tool_continuation") ||
    (predecessorNode.node.purpose === "compaction" &&
      outcome !== "ecr_summary") ||
    (outcome === "ecr_summary" &&
      !["reply", "compaction", "tool_continuation"].includes(
        input.node.purpose,
      )) ||
    (outcome === "ecr_tool_continuation" &&
      !["tool_continuation", "compaction"].includes(input.node.purpose))
  ) {
    return { status: "conflict" };
  }
  return { status: "valid", node: predecessorNode.node, outcome };
}

export function createConversationRuntimeNodeService(options: {
  database: EmorapyDatabase;
  fixtureNamespace: string;
  createId?: () => string;
}) {
  const createId = options.createId ?? randomUUID;

  async function append(rawInput: unknown) {
    let captured: unknown;
    let boundary: HardenedOpenAIResponsesRawBoundary;
    try {
      if (
        !isRecord(rawInput) ||
        !hasOnlyKeys(rawInput, ["operationId", "predecessor", "node"])
      ) {
        return { status: "invalid_input" as const };
      }
      const rawNode = rawInput.node;
      if (
        !isRecord(rawNode) ||
        !hasOnlyKeys(rawNode, [
          "logicalNodeKey",
          "snapshotId",
          "purpose",
          "profile",
          "requestKind",
          "preview",
          "worstCase",
          "boundary",
        ])
      ) {
        return { status: "invalid_input" as const };
      }
      boundary = rawNode.boundary as HardenedOpenAIResponsesRawBoundary;
      captured = structuredClone({
        operationId: rawInput.operationId,
        predecessor: rawInput.predecessor,
        node: {
          logicalNodeKey: rawNode.logicalNodeKey,
          snapshotId: rawNode.snapshotId,
          purpose: rawNode.purpose,
          profile: rawNode.profile,
          requestKind: rawNode.requestKind,
          preview: rawNode.preview,
          worstCase: rawNode.worstCase,
        },
      });
    } catch {
      return { status: "invalid_input" as const };
    }
    const parsed = inputSchema.safeParse(captured);
    if (!parsed.success) return { status: "invalid_input" as const };
    const input = parsed.data;

    let profile: FrozenConversationRuntimeProviderProfile;
    let binding: ConversationRuntimeRequestBinding;
    try {
      profile = freezeConversationRuntimeProviderProfile(
        input.node.profile.profile,
      );
      if (profile.digest !== input.node.profile.digest) {
        return { status: "invalid_input" as const };
      }
      if (
        requestKindForPurpose(input.node.purpose) !== input.node.requestKind
      ) {
        return { status: "invalid_input" as const };
      }
      binding = bindConversationRuntimeRequest({
        profile,
        requestKind: input.node.requestKind,
        preview: input.node.preview as ProviderRequestPreview,
        boundary,
      });
      if (
        binding.profileDigest !== profile.digest ||
        binding.maxOutputTokens !== input.node.worstCase.outputTokens
      ) {
        return { status: "invalid_input" as const };
      }
    } catch {
      return { status: "invalid_input" as const };
    }
    const nodeInput: CapturedNodeInput = deepFreeze({
      ...input.node,
      profile,
      binding,
    });

    try {
      return await options.database.transaction(async (transaction) => {
        await transaction.execute(
          sql`SET TRANSACTION ISOLATION LEVEL READ COMMITTED`,
        );
        const lookup = await loadRegistrationUsing(
          transaction,
          options.fixtureNamespace,
          input.operationId,
        );
        if (lookup.status === "not_found")
          return { status: "not_found" as const };
        if (lookup.status !== "found")
          return { status: "unavailable" as const };
        const registration = lookup.receipt;
        const predecessor = await validatePredecessor(
          transaction,
          options.fixtureNamespace,
          registration,
          input,
        );
        if (predecessor.status !== "valid")
          return { status: predecessor.status };

        const existingRows = await transaction
          .select()
          .from(providerOperationNodes)
          .where(
            and(
              eq(
                providerOperationNodes.fixtureNamespace,
                options.fixtureNamespace,
              ),
              eq(providerOperationNodes.graphId, registration.graphId),
              eq(
                providerOperationNodes.logicalNodeKey,
                nodeInput.logicalNodeKey,
              ),
            ),
          )
          .limit(1);
        const existing = existingRows[0];
        if (existing) {
          const loaded = await loadConversationRuntimeNodeUsing(
            transaction,
            options.fixtureNamespace,
            registration,
            existing.nodeId,
          );
          if (loaded.status !== "found")
            return { status: "unavailable" as const };
          const expected = {
            logicalNodeKey: nodeInput.logicalNodeKey,
            snapshotId: nodeInput.snapshotId,
            purpose: nodeInput.purpose,
            profile: nodeInput.profile,
            binding: nodeInput.binding,
            worstCase: nodeInput.worstCase,
            predecessorNodeId: predecessor.node.nodeId,
            allowedPredecessorOutcome: predecessor.outcome,
          };
          if (
            !isDeepStrictEqual(canonicalNodeIdentity(loaded.node), expected)
          ) {
            return { status: "conflict" as const };
          }
          return {
            status: "replayed" as const,
            registration,
            node: loaded.node,
          };
        }

        if (
          !registration.runPolicy.approvedProfileDigests.includes(
            profile.digest,
          ) ||
          nodeInput.worstCase.inputTokens >
            registration.reservation.inputTokens ||
          nodeInput.worstCase.outputTokens >
            registration.reservation.outputTokens ||
          nodeInput.worstCase.nanoUsd > registration.reservation.nanoUsd
        ) {
          return { status: "denied" as const };
        }
        const tailRows = await transaction
          .select({
            nodeId: providerRuntimeNodeBindings.nodeId,
            ordinal: providerRuntimeNodeBindings.ordinal,
          })
          .from(providerRuntimeNodeBindings)
          .where(
            and(
              eq(
                providerRuntimeNodeBindings.fixtureNamespace,
                options.fixtureNamespace,
              ),
              eq(providerRuntimeNodeBindings.graphId, registration.graphId),
            ),
          )
          .orderBy(desc(providerRuntimeNodeBindings.ordinal))
          .limit(1);
        const tail = tailRows[0];
        const ordinal = (tail?.ordinal ?? 0) + 1;
        if (
          !tail ||
          tail.nodeId !== predecessor.node.nodeId ||
          !Number.isSafeInteger(ordinal) ||
          ordinal <= 1 ||
          ordinal > registration.runPolicy.maxProviderAttempts
        ) {
          return { status: "conflict" as const };
        }
        const [deadline] = await transaction
          .select({
            current: sql<boolean>`clock_timestamp() < ${registration.runPolicy.deadlineAt}::timestamptz`,
          })
          .from(providerOperationNodes)
          .where(
            and(
              eq(
                providerOperationNodes.fixtureNamespace,
                options.fixtureNamespace,
              ),
              eq(providerOperationNodes.graphId, registration.graphId),
              eq(providerOperationNodes.nodeId, predecessor.node.nodeId),
            ),
          )
          .limit(1);
        if (!deadline?.current) return { status: "denied" as const };

        const nodeId = createId();
        if (!uuidSchema.safeParse(nodeId).success)
          return { status: "unavailable" as const };
        const nodeReceipt =
          conversationRuntimeNodeRegistrationReceiptSchema.parse({
            nodeId,
            logicalNodeKey: nodeInput.logicalNodeKey,
            ordinal,
            snapshotId: nodeInput.snapshotId,
            purpose: nodeInput.purpose,
            profile: nodeInput.profile,
            binding: nodeInput.binding,
            worstCase: nodeInput.worstCase,
            predecessorNodeId: predecessor.node.nodeId,
            allowedPredecessorOutcome: predecessor.outcome,
          });
        await transaction.insert(providerOperationNodes).values({
          nodeId,
          graphId: registration.graphId,
          logicalNodeKey: nodeReceipt.logicalNodeKey,
          endpointClass: "responses",
          purpose: nodePurposeForStorage(nodeInput.purpose),
          projectionHash: nodeInput.binding.requestDigest,
          worstCaseInputTokens: nodeInput.worstCase.inputTokens,
          worstCaseOutputTokens: nodeInput.worstCase.outputTokens,
          worstCaseNanoUsd: nodeInput.worstCase.nanoUsd,
          predecessorNodeId: predecessor.node.nodeId,
          allowedPredecessorOutcome: predecessor.outcome,
          branchGroupKey: null,
          fixtureNamespace: options.fixtureNamespace,
        });
        await transaction.insert(providerRuntimeNodeBindings).values({
          fixtureNamespace: options.fixtureNamespace,
          graphId: registration.graphId,
          nodeId,
          ordinal,
          snapshotId: nodeInput.snapshotId,
          purpose: nodeInput.purpose,
          profile: nodeInput.profile as unknown as Record<string, unknown>,
          requestBinding: nodeInput.binding as unknown as Record<
            string,
            unknown
          >,
        });
        return {
          status: "appended" as const,
          registration,
          node: deepFreeze(nodeReceipt),
        };
      });
    } catch {
      return { status: "unavailable" as const };
    }
  }

  return Object.freeze({ append });
}
