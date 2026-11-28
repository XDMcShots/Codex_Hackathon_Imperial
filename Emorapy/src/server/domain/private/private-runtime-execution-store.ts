import { createHash, randomUUID } from "node:crypto";

import {
  and,
  asc,
  desc,
  eq,
  inArray,
  isNull,
  lt,
  notInArray,
  or,
  sql,
} from "drizzle-orm";
import { z } from "zod";

import {
  turnIdentitySchema,
  type TurnIdentity,
} from "@/server/ai/conversation-runtime/contracts/turn";
import type { PrivateRuntimeExecutionClaim } from "@/server/domain/private/private-runtime-source-mapping";
import type { EmorapyDatabase } from "@/server/data/database";
import {
  privateRuntimeOperations,
  privateRuntimePublications,
  privateRuntimeThreadHeads,
} from "@/server/data/schema/private-runtime";
import {
  privateMessages,
  privateModelRuns,
  privateThreadContextAuthorities,
  privateThreads,
} from "@/server/data/schema/private";
import { providerRuntimeNodeBindings } from "@/server/data/schema/provider-runtime";
import { providerOperationGraphs } from "@/server/data/schema/provider-operation";
import { operationReceipts } from "@/server/data/schema/relationship";
import { privateConversationOperationAuthorityContract } from "@/server/ai/contracts/private-conversation-operation-authority";
import { isPrivateProductOutputFormat } from "@/server/ai/conversation-runtime/private-product-output";
import {
  hasConversationRuntimePhysicalAttemptUsing,
  readConversationRuntimeOperationAttemptManifestForUpdateUsing,
  readConversationRuntimeAttemptUsing,
} from "@/server/runtime/conversation-runtime-attempt-service";
import {
  loadConversationRuntimeNodeUsing,
  loadRegistrationUsing,
} from "@/server/runtime/conversation-runtime-operation-service";

import { loadPrivateContextAuthorityUsing } from "./private-context-authority-read-model";
import {
  PrivateContextAuthorityReconciliationError,
  reconcilePrivateContextAuthority,
} from "./private-context-authority";
import { privateRuntimeProviderScopeKeyDigest } from "./private-runtime-provider-scope";
import { loadPrivateRuntimeEffectivePreferenceProjectionUsing } from "./private-runtime-preference-projection";
import { captureOrMatchPrivateRuntimePreferenceDependenciesUsing } from "./private-runtime-preference-dependencies";
import {
  supportsPrivateRuntimeMemory,
  supportsPrivateRuntimePreferences,
} from "./private-runtime-capabilities";
import { checkPrivateRuntimeMemoryProjectionUsing } from "./private-runtime-memory-authority";
import { readPrivateRuntimeCapturedMemoryUsing } from "./private-runtime-memory-dependencies";

const admissionInputSchema = z
  .object({
    principalId: z.string().uuid(),
    threadId: z.string().uuid(),
    operationId: z.string().uuid(),
    operationKey: z
      .string()
      .min(1)
      .refine((value) => value.trim().length > 0),
    requestDigest: z.string().regex(/^[a-f0-9]{64}$/),
    runtimeRevision: z
      .string()
      .min(1)
      .refine((value) => value.trim().length > 0),
    policyRevision: z
      .string()
      .min(1)
      .refine((value) => value.trim().length > 0),
    expectedEpoch: z.number().int().positive().safe(),
  })
  .strict();

const stopPendingUserTurnInputSchema = z
  .object({
    principalId: z.uuid(),
    threadId: z.uuid(),
    operationId: z.uuid(),
    sourceMessageId: z.uuid(),
    idempotencyKey: z.string().regex(/^[A-Za-z0-9_-]{8,128}$/),
  })
  .strict();

const stopPendingUserTurnCommand = "private_conversation.stop";
const stopPendingUserTurnWriteConflict = Symbol(
  "stop pending user turn write conflict",
);
const stopPendingUserTurnGraphFirstRetry = Symbol(
  "stop pending user turn graph first retry",
);

export type PrivateRuntimeExecutionAdmissionInput = z.infer<
  typeof admissionInputSchema
>;

export type PrivateRuntimeExecutionReceipt = Readonly<{
  operationId: string;
  fixtureNamespace: string;
  ownerUserId: string;
  threadId: string;
  sourceMessageId: string;
  operationKey: string;
  requestDigest: string;
  runtimeRevision: string;
  policyRevision: string;
  epoch: string;
  triggerSeq: string;
  readThroughSeq: string;
}>;

export type PrivateRuntimeExecutionAdmissionResult =
  | Readonly<{
      status: "admitted" | "replayed";
      receipt: PrivateRuntimeExecutionReceipt;
    }>
  | Readonly<{
      status:
        | "conflict"
        | "denied"
        | "invalid_input"
        | "not_admissible"
        | "authority_changed"
        | "unavailable";
    }>;

export type CreatePrivateRuntimeExecutionStoreOptions = Readonly<{
  database: EmorapyDatabase;
  fixtureNamespace: string;
  leaseDurationMs: number;
}>;

const acquireInputSchema = z
  .object({
    principalId: z.string().uuid(),
    threadId: z.string().uuid(),
    operationId: z.string().uuid(),
    workerId: z
      .string()
      .min(1)
      .refine((value) => value.trim().length > 0),
  })
  .strict();

const readClaimInputSchema = z
  .object({
    principalId: z.string().uuid(),
    turn: turnIdentitySchema,
  })
  .strict()
  .superRefine(({ turn }, context) => {
    if (!z.string().uuid().safeParse(turn.operationId).success) {
      context.addIssue({ code: "custom", path: ["turn", "operationId"] });
    }
    if (!z.string().uuid().safeParse(turn.threadId).success) {
      context.addIssue({ code: "custom", path: ["turn", "threadId"] });
    }
  });

const reconcileOperationInputSchema = z
  .object({
    principalId: z.uuid(),
    threadId: z.uuid(),
    operationId: z.uuid(),
    ownedContinuationStop: z
      .object({
        workerId: z
          .string()
          .min(1)
          .refine((value) => value.trim().length > 0),
        turn: turnIdentitySchema,
      })
      .strict()
      .optional(),
  })
  .strict();

const stopOwnedPreparationInputSchema = z
  .object({
    principalId: z.uuid(),
    turn: turnIdentitySchema,
    workerId: z
      .string()
      .min(1)
      .refine((value) => value.trim().length > 0),
  })
  .strict()
  .superRefine(({ turn }, context) => {
    if (!z.uuid().safeParse(turn.operationId).success) {
      context.addIssue({ code: "custom", path: ["turn", "operationId"] });
    }
    if (!z.uuid().safeParse(turn.threadId).success) {
      context.addIssue({ code: "custom", path: ["turn", "threadId"] });
    }
  });

const readClaimUsingInputSchema = z
  .object({
    fixtureNamespace: z
      .string()
      .min(1)
      .refine((value) => value.trim().length > 0),
    principalId: z.string().uuid(),
    turn: turnIdentitySchema,
  })
  .strict()
  .superRefine(({ turn }, context) => {
    if (!z.string().uuid().safeParse(turn.operationId).success) {
      context.addIssue({ code: "custom", path: ["turn", "operationId"] });
    }
    if (!z.string().uuid().safeParse(turn.threadId).success) {
      context.addIssue({ code: "custom", path: ["turn", "threadId"] });
    }
  });

type AcquireInput = z.infer<typeof acquireInputSchema>;
type ReadClaimInput = z.infer<typeof readClaimInputSchema>;
type StopOwnedPreparationInput = z.infer<
  typeof stopOwnedPreparationInputSchema
>;
type PrivateRuntimeOperation = typeof privateRuntimeOperations.$inferSelect;
type LockedOperationExecutionRows = Extract<
  Awaited<ReturnType<typeof lockOperationExecutionRowsUsingTransaction>>,
  { status: "locked" }
>;
type RegistrationLookup = Awaited<ReturnType<typeof loadRegistrationUsing>>;
type PrivateRuntimeExecutionTransaction = Parameters<
  Parameters<EmorapyDatabase["transaction"]>[0]
>[0];
type PrivateRuntimeExecutionDatabase =
  EmorapyDatabase | PrivateRuntimeExecutionTransaction;
type StopPendingUserTurnInput = z.infer<typeof stopPendingUserTurnInputSchema>;

export type StopPendingUserTurnResult =
  | Readonly<{
      status: "stopped" | "replayed";
      stoppedRun: Readonly<{
        threadId: string;
        runId: string;
        sourceMessageId: string;
      }>;
      receipt: Readonly<{
        operationId: string;
        commandType: typeof stopPendingUserTurnCommand;
        targetId: string;
        resultingVersion: number;
        idempotencyStatus: "created" | "replayed";
        committedAt: string;
      }>;
    }>
  | Readonly<{
      status: "operation_registered";
      operationId: string;
      state: PrivateRuntimeOperation["state"];
    }>
  | Readonly<{
      status:
        | "authority_changed"
        | "conflict"
        | "denied"
        | "invalid_input"
        | "not_admissible"
        | "unavailable";
    }>;

export type ReadPrivateRuntimeExecutionClaimUsingInput = Readonly<{
  fixtureNamespace: string;
  principalId: string;
  turn: TurnIdentity;
}>;

async function lockThreadAndAuthorityUsingTransaction(
  transaction: PrivateRuntimeExecutionTransaction,
  fixtureNamespace: string,
  principalId: string,
  threadId: string,
  lockOptions?: Readonly<{ noWait?: true }>,
) {
  const threadQuery = transaction
    .select({
      id: privateThreads.id,
      status: privateThreads.status,
      version: privateThreads.version,
    })
    .from(privateThreads)
    .where(
      and(
        eq(privateThreads.id, threadId),
        eq(privateThreads.ownerUserId, principalId),
        eq(privateThreads.fixtureNamespace, fixtureNamespace),
      ),
    )
    .limit(1);
  const [thread] = lockOptions?.noWait
    ? await threadQuery.for("update", { noWait: true })
    : await threadQuery.for("update");
  if (!thread) return { status: "denied" as const };

  const authorityQuery = transaction
    .select({ threadId: privateThreadContextAuthorities.threadId })
    .from(privateThreadContextAuthorities)
    .where(
      and(
        eq(privateThreadContextAuthorities.threadId, threadId),
        eq(privateThreadContextAuthorities.ownerUserId, principalId),
        eq(privateThreadContextAuthorities.fixtureNamespace, fixtureNamespace),
      ),
    )
    .limit(1);
  const [authority] = lockOptions?.noWait
    ? await authorityQuery.for("update", { noWait: true })
    : await authorityQuery.for("update");
  if (!authority) return { status: "authority_changed" as const };
  return { status: "locked" as const, thread };
}

async function lockRunHeadAndOperationRowsUsingTransaction(
  transaction: PrivateRuntimeExecutionTransaction,
  fixtureNamespace: string,
  principalId: string,
  threadId: string,
  operationId: string,
  lockOptions?: Readonly<{ noWait?: true }>,
) {
  const runQuery = transaction
    .select({
      id: privateModelRuns.id,
      sourceMessageId: privateModelRuns.sourceMessageId,
      taskId: privateModelRuns.taskId,
      inputManifestHash: privateModelRuns.inputManifestHash,
      status: privateModelRuns.status,
      failureKind: privateModelRuns.failureKind,
      startedAt: privateModelRuns.startedAt,
      completedAt: privateModelRuns.completedAt,
    })
    .from(privateModelRuns)
    .where(
      and(
        eq(privateModelRuns.id, operationId),
        eq(privateModelRuns.ownerUserId, principalId),
        eq(privateModelRuns.threadId, threadId),
        eq(privateModelRuns.fixtureNamespace, fixtureNamespace),
      ),
    )
    .limit(1);
  const [run] = lockOptions?.noWait
    ? await runQuery.for("update", { noWait: true })
    : await runQuery.for("update");

  const headQuery = transaction
    .select({ fence: privateRuntimeThreadHeads.fence })
    .from(privateRuntimeThreadHeads)
    .where(
      and(
        eq(privateRuntimeThreadHeads.fixtureNamespace, fixtureNamespace),
        eq(privateRuntimeThreadHeads.ownerUserId, principalId),
        eq(privateRuntimeThreadHeads.threadId, threadId),
      ),
    )
    .limit(1);
  const [head] = lockOptions?.noWait
    ? await headQuery.for("update", { noWait: true })
    : await headQuery.for("update");

  const operationQuery = transaction
    .select()
    .from(privateRuntimeOperations)
    .where(
      and(
        eq(privateRuntimeOperations.fixtureNamespace, fixtureNamespace),
        eq(privateRuntimeOperations.ownerUserId, principalId),
        eq(privateRuntimeOperations.threadId, threadId),
        eq(privateRuntimeOperations.operationId, operationId),
      ),
    )
    .limit(1);
  const [operation] = lockOptions?.noWait
    ? await operationQuery.for("update", { noWait: true })
    : await operationQuery.for("update");

  return { run, head, operation };
}

async function lockOperationExecutionRowsUsingTransaction(
  transaction: PrivateRuntimeExecutionTransaction,
  fixtureNamespace: string,
  principalId: string,
  threadId: string,
  operationId: string,
) {
  const scope = and(
    eq(privateRuntimeOperations.fixtureNamespace, fixtureNamespace),
    eq(privateRuntimeOperations.ownerUserId, principalId),
    eq(privateRuntimeOperations.threadId, threadId),
    eq(privateRuntimeOperations.operationId, operationId),
  );
  const [found] = await transaction
    .select({ operationId: privateRuntimeOperations.operationId })
    .from(privateRuntimeOperations)
    .where(scope)
    .limit(1);
  if (!found) return { status: "missing" as const };
  const locked = await lockRunHeadAndOperationRowsUsingTransaction(
    transaction,
    fixtureNamespace,
    principalId,
    threadId,
    operationId,
  );
  if (!locked.operation) return { status: "missing" as const };
  if (!locked.head) {
    return {
      status: "head_missing" as const,
      operation: locked.operation,
      run: locked.run,
    };
  }
  return {
    status: "locked" as const,
    operation: locked.operation,
    head: locked.head,
    run: locked.run,
  };
}

async function currentModelUsingTransaction(
  transaction: PrivateRuntimeExecutionTransaction,
  fixtureNamespace: string,
  principalId: string,
  threadId: string,
) {
  const model = await loadPrivateContextAuthorityUsing(transaction, {
    fixtureNamespace,
    ownerUserId: principalId,
    threadId,
  });
  reconcilePrivateContextAuthority(model);
  return model;
}

export type PrivateRuntimeExecutionAcquireResult =
  | Readonly<{
      status: "acquired" | "replayed";
      turn: TurnIdentity;
      leaseExpiresAt: string;
    }>
  | Readonly<{
      status:
        | "authority_changed"
        | "busy"
        | "denied"
        | "invalid_input"
        | "not_found"
        | "reconciliation_required"
        | "terminal"
        | "unavailable";
    }>
  | Readonly<{
      status: "queued";
      blockingOperationId: string;
    }>;

export type PrivateRuntimeExecutionReadClaimResult =
  | Readonly<{
      status: "observed";
      claim: PrivateRuntimeExecutionClaim | null;
    }>
  | Readonly<{
      status: "denied" | "invalid_input" | "unavailable";
    }>;

export type PrivateRuntimeExecutionReconcileOperationInput = Readonly<{
  principalId: string;
  threadId: string;
  operationId: string;
  ownedContinuationStop?: Readonly<{
    workerId: string;
    turn: TurnIdentity;
  }>;
}>;

type PrivateRuntimeExecutionFailureKind =
  | "runtime_not_dispatched"
  | "runtime_candidate_unavailable"
  | "runtime_interrupted"
  | "delivery_unknown"
  | "provider_attempt_terminal"
  | "safety_signal";

type PrivateRuntimeExecutionReconcileFailureKind =
  PrivateRuntimeExecutionFailureKind | "context_revoked";

export type PrivateRuntimeExecutionReconcileOperationResult =
  | Readonly<{
      status: "finalized" | "replayed";
      operationId: string;
      failureKind: PrivateRuntimeExecutionReconcileFailureKind;
    }>
  | Readonly<{
      status: "terminal";
      state: "completed" | "cancelled";
    }>
  | Readonly<{
      status: "attempt_recovery_required";
      operationId: string;
      nodeId: string;
      attemptId: string;
      admissionEventDigest: string;
    }>
  | Readonly<{
      status:
        | "not_ready"
        | "reconciliation_required"
        | "not_found"
        | "denied"
        | "invalid_input"
        | "unavailable";
    }>;

export type PrivateRuntimeExecutionStopOwnedPreparationResult =
  | Readonly<{
      status: "finalized" | "replayed";
      operationId: string;
      failureKind: "runtime_not_dispatched";
    }>
  | Readonly<{
      status:
        "not_ready" | "denied" | "not_found" | "invalid_input" | "unavailable";
    }>;

const stopOwnedPreparationWriteConflict = Symbol(
  "stopOwnedPreparationWriteConflict",
);

function toSafeCounter(value: number, minimum: number): bigint | undefined {
  if (!Number.isSafeInteger(value) || value < minimum) return undefined;
  return BigInt(value);
}

function receiptFromOperation(
  operation: typeof privateRuntimeOperations.$inferSelect,
): PrivateRuntimeExecutionReceipt {
  return {
    operationId: operation.operationId,
    fixtureNamespace: operation.fixtureNamespace,
    ownerUserId: operation.ownerUserId,
    threadId: operation.threadId,
    sourceMessageId: operation.sourceMessageId,
    operationKey: operation.operationKey,
    requestDigest: operation.requestDigest,
    runtimeRevision: operation.runtimeRevision,
    policyRevision: operation.policyRevision,
    epoch: operation.epoch.toString(),
    triggerSeq: operation.triggerSeq.toString(),
    readThroughSeq: operation.readThroughSeq.toString(),
  };
}

function sameImmutableIdentity(
  operation: typeof privateRuntimeOperations.$inferSelect,
  input: PrivateRuntimeExecutionAdmissionInput,
  fixtureNamespace: string,
) {
  return (
    operation.operationId === input.operationId &&
    operation.fixtureNamespace === fixtureNamespace &&
    operation.ownerUserId === input.principalId &&
    operation.threadId === input.threadId &&
    operation.operationKey === input.operationKey &&
    operation.requestDigest === input.requestDigest &&
    operation.runtimeRevision === input.runtimeRevision &&
    operation.policyRevision === input.policyRevision &&
    operation.epoch === BigInt(input.expectedEpoch)
  );
}

function isUniqueViolation(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const candidate = error as {
    code?: unknown;
    cause?: { code?: unknown };
  };
  return candidate.code === "23505" || candidate.cause?.code === "23505";
}

function isLockNotAvailable(error: unknown): boolean {
  let current: unknown = error;
  const seen = new Set<unknown>();
  while (current && typeof current === "object" && !seen.has(current)) {
    seen.add(current);
    const candidate = current as { cause?: unknown; code?: unknown };
    if (candidate.code === "55P03") return true;
    current = candidate.cause;
  }
  return false;
}

function stopPendingUserTurnFingerprint(input: StopPendingUserTurnInput) {
  return createHash("sha256")
    .update(
      JSON.stringify({
        command: stopPendingUserTurnCommand,
        operationId: input.operationId,
        sourceMessageId: input.sourceMessageId,
        threadId: input.threadId,
      }),
      "utf8",
    )
    .digest("hex");
}

async function replayStopPendingUserTurnReceiptUsing(
  database: PrivateRuntimeExecutionDatabase,
  fixtureNamespace: string,
  input: StopPendingUserTurnInput,
  fingerprint: string,
): Promise<StopPendingUserTurnResult | null> {
  const [receipt] = await database
    .select()
    .from(operationReceipts)
    .where(
      and(
        eq(operationReceipts.fixtureNamespace, fixtureNamespace),
        eq(operationReceipts.actorUserId, input.principalId),
        eq(operationReceipts.commandType, stopPendingUserTurnCommand),
        eq(operationReceipts.idempotencyKey, input.idempotencyKey),
      ),
    )
    .limit(1);

  if (!receipt) return null;
  if (
    receipt.requestFingerprint !== fingerprint ||
    receipt.targetId !== input.threadId
  ) {
    return { status: "conflict" };
  }
  if (
    !Number.isSafeInteger(receipt.resultingVersion) ||
    receipt.resultingVersion < 1 ||
    Number.isNaN(receipt.committedAt.getTime())
  ) {
    return { status: "unavailable" };
  }

  return {
    status: "replayed",
    stoppedRun: {
      threadId: input.threadId,
      runId: input.operationId,
      sourceMessageId: input.sourceMessageId,
    },
    receipt: {
      operationId: receipt.id,
      commandType: stopPendingUserTurnCommand,
      targetId: receipt.targetId,
      resultingVersion: receipt.resultingVersion,
      idempotencyStatus: "replayed",
      committedAt: receipt.committedAt.toISOString(),
    },
  };
}

function turnFromOperation(
  operation: PrivateRuntimeOperation,
): TurnIdentity | undefined {
  if (operation.fence === null) return undefined;
  const parsed = turnIdentitySchema.safeParse({
    schemaVersion: "turn/1",
    operationId: operation.operationId,
    operationKey: operation.operationKey,
    requestDigest: operation.requestDigest,
    threadId: operation.threadId,
    mode: "personal",
    epoch: operation.epoch.toString(),
    trigger: {
      source: {
        threadId: operation.threadId,
        sourceId: operation.sourceMessageId,
        revision: operation.triggerRevision.toString(),
        seq: operation.triggerSeq.toString(),
        author: { kind: "human", actorId: operation.ownerUserId },
        eligibilityRevision: operation.triggerEligibilityRevision.toString(),
      },
      kind: "personal_send",
    },
    actorId: operation.ownerUserId,
    participants: [operation.ownerUserId],
    readThroughSeq: operation.readThroughSeq.toString(),
    runtimeRevision: operation.runtimeRevision,
    policyRevision: operation.policyRevision,
    authority: {
      membershipRevision: operation.membershipRevision.toString(),
      eligibilityRevision: operation.eligibilityRevision.toString(),
      continuityEpoch: operation.epoch.toString(),
      fence: operation.fence.toString(),
    },
  });
  return parsed.success ? parsed.data : undefined;
}

function claimFromOperation(
  operation: PrivateRuntimeOperation,
  state: "active" | "revoked",
): PrivateRuntimeExecutionClaim | null {
  if (operation.fence === null) return null;
  return {
    operationId: operation.operationId,
    threadId: operation.threadId,
    epoch: operation.epoch.toString(),
    fence: operation.fence.toString(),
    state,
  };
}

function sameTurnIdentity(
  operation: PrivateRuntimeOperation,
  turn: TurnIdentity,
): boolean {
  return (
    turn.operationId === operation.operationId &&
    turn.operationKey === operation.operationKey &&
    turn.requestDigest === operation.requestDigest &&
    turn.threadId === operation.threadId &&
    turn.mode === "personal" &&
    turn.epoch === operation.epoch.toString() &&
    turn.trigger.kind === "personal_send" &&
    turn.trigger.source.threadId === operation.threadId &&
    turn.trigger.source.sourceId === operation.sourceMessageId &&
    turn.trigger.source.revision === operation.triggerRevision.toString() &&
    turn.trigger.source.seq === operation.triggerSeq.toString() &&
    turn.trigger.source.author.kind === "human" &&
    turn.trigger.source.author.actorId === operation.ownerUserId &&
    turn.trigger.source.eligibilityRevision ===
      operation.triggerEligibilityRevision.toString() &&
    turn.actorId === operation.ownerUserId &&
    turn.participants.length === 1 &&
    turn.participants[0] === operation.ownerUserId &&
    turn.readThroughSeq === operation.readThroughSeq.toString() &&
    turn.runtimeRevision === operation.runtimeRevision &&
    turn.policyRevision === operation.policyRevision &&
    turn.authority.membershipRevision ===
      operation.membershipRevision.toString() &&
    turn.authority.eligibilityRevision ===
      operation.eligibilityRevision.toString() &&
    turn.authority.continuityEpoch === operation.epoch.toString() &&
    operation.fence !== null &&
    turn.authority.fence === operation.fence.toString()
  );
}

function dateMatches(first: Date | null, second: Date | null): boolean {
  return first === null
    ? second === null
    : second !== null && first.getTime() === second.getTime();
}

async function databaseNowUsing(
  transaction: PrivateRuntimeExecutionTransaction,
): Promise<Date | undefined> {
  const result = await transaction.execute<{ milliseconds: string }>(
    sql`select floor(extract(epoch from date_trunc('milliseconds', clock_timestamp())) * 1000)::bigint::text as milliseconds`,
  );
  const milliseconds = result.rows[0]?.milliseconds;
  if (!milliseconds || !/^-?(0|[1-9]\d{0,15})$/.test(milliseconds)) {
    return undefined;
  }
  const parsedMilliseconds = Number(milliseconds);
  const now = new Date(parsedMilliseconds);
  return Number.isSafeInteger(parsedMilliseconds) &&
    now.getTime() === parsedMilliseconds
    ? now
    : undefined;
}

function hasCurrentCapturedAuthority(
  operation: PrivateRuntimeOperation,
  model: Awaited<ReturnType<typeof loadPrivateContextAuthorityUsing>>,
): boolean {
  if (
    model.thread.status !== "active" ||
    model.thread.fixtureNamespace !== operation.fixtureNamespace ||
    model.thread.ownerUserId !== operation.ownerUserId ||
    model.thread.id !== operation.threadId ||
    model.authority.continuityEpoch !== Number(operation.epoch) ||
    model.authority.currentContextSegmentId !== operation.contextSegmentId ||
    model.authority.lifecycleVersion !== Number(operation.membershipRevision) ||
    model.authority.eligibilityEpoch !==
      Number(operation.eligibilityRevision) ||
    model.authority.authorityVersion !== Number(operation.authorityVersion) ||
    model.authority.correctionVersion !== Number(operation.correctionVersion) ||
    model.authority.safetyVersion !== Number(operation.safetyVersion) ||
    model.authority.contextModeVersion !== Number(operation.contextModeVersion)
  ) {
    return false;
  }

  const trigger = model.messages.find(
    (message) => message.id === operation.sourceMessageId,
  );
  const sourceBinding = model.modelRunSourceBindings.find(
    (binding) =>
      binding.runId === operation.operationId &&
      binding.sourceMessageId === operation.sourceMessageId &&
      binding.threadId === operation.threadId &&
      binding.ownerUserId === operation.ownerUserId &&
      binding.fixtureNamespace === operation.fixtureNamespace &&
      binding.status === "withheld",
  );
  return (
    sourceBinding !== undefined &&
    trigger !== undefined &&
    trigger.threadId === operation.threadId &&
    trigger.ownerUserId === operation.ownerUserId &&
    trigger.fixtureNamespace === operation.fixtureNamespace &&
    trigger.authorType === "human" &&
    trigger.status === "committed" &&
    trigger.contextAuthorityProvenance === "new_write" &&
    trigger.version === Number(operation.triggerRevision) &&
    trigger.threadSequence === Number(operation.triggerSeq) &&
    trigger.futureModelUseVersion ===
      Number(operation.triggerEligibilityRevision) &&
    trigger.continuityEpoch === Number(operation.epoch) &&
    trigger.contextSegmentId === operation.contextSegmentId &&
    trigger.triggerOrdinal !== null &&
    trigger.futureModelUseState === "eligible" &&
    trigger.effectiveFutureUse.eligible
  );
}

function pendingRunMatchesOperation(
  operation: PrivateRuntimeOperation,
  run:
    | Readonly<{
        id: string;
        sourceMessageId: string;
        taskId: string;
        inputManifestHash: string | null;
        status: "validated" | "withheld";
        failureKind: string | null;
        startedAt: Date | null;
        completedAt: Date | null;
      }>
    | undefined,
): boolean {
  if (
    !run ||
    run.id !== operation.operationId ||
    run.sourceMessageId !== operation.sourceMessageId ||
    run.taskId !== privateConversationOperationAuthorityContract.taskId ||
    run.status !== "withheld" ||
    run.failureKind !== "pending_execution" ||
    run.completedAt !== null
  ) {
    return false;
  }
  return dateMatches(run.startedAt, operation.claimedRunStartedAt);
}

async function inspectDispatchedStopAttemptUsing(
  transaction: PrivateRuntimeExecutionTransaction,
  operation: PrivateRuntimeOperationWithExecutionFields,
  registration: Extract<RegistrationLookup, { status: "found" }>["receipt"],
): Promise<"ready" | "missing" | "published" | "unavailable"> {
  const manifest =
    await readConversationRuntimeOperationAttemptManifestForUpdateUsing(
      transaction,
      {
        fixtureNamespace: operation.fixtureNamespace,
        operationId: operation.operationId,
      },
    );
  if (manifest.status === "not_found") return "missing";
  if (
    manifest.status !== "found" ||
    manifest.operationId !== operation.operationId ||
    manifest.graphId !== registration.graphId
  ) {
    return "unavailable";
  }
  const lastPhysicalAttempt = manifest.attempts.at(-1);
  if (!lastPhysicalAttempt) return "unavailable";
  const inspected = await readConversationRuntimeAttemptUsing(transaction, {
    fixtureNamespace: operation.fixtureNamespace,
    operationId: operation.operationId,
    nodeId: lastPhysicalAttempt.nodeId,
  });
  if (inspected.status !== "found") return "unavailable";

  const admission = inspected.receipt.admission;
  const authorityProof = admission.authorityProof;
  if (
    admission.operationId !== operation.operationId ||
    admission.graphId !== registration.graphId ||
    admission.nodeId !== lastPhysicalAttempt.nodeId ||
    admission.attemptId !== lastPhysicalAttempt.attemptId ||
    admission.registrationDigest !== registration.registrationDigest ||
    admission.ordinal !== lastPhysicalAttempt.ordinal ||
    authorityProof.operationId !== operation.operationId ||
    authorityProof.scopeKeyDigest !== registration.scopeKeyDigest ||
    authorityProof.executionFence !== operation.fence.toString() ||
    authorityProof.leaseExpiresAt !== operation.leaseExpiresAt.toISOString()
  ) {
    return "unavailable";
  }
  if (inspected.nativeState.publicationOutcome === "published") {
    return "published";
  }
  return inspected.nativeState.publicationOutcome === "withheld"
    ? "ready"
    : "unavailable";
}

type PrivateRuntimeOperationWithExecutionFields = PrivateRuntimeOperation &
  Readonly<{
    fence: bigint;
    workerId: string;
    leaseExpiresAt: Date;
    claimedRunStartedAt: Date;
  }>;

function hasValidExecutionFields(
  operation: PrivateRuntimeOperation,
): operation is PrivateRuntimeOperationWithExecutionFields {
  return (
    operation.fence !== null &&
    operation.fence > 0n &&
    operation.workerId !== null &&
    operation.workerId.trim().length > 0 &&
    operation.leaseExpiresAt !== null &&
    operation.claimedRunStartedAt !== null
  );
}

export type PrivateRuntimeStoppedAttemptRecoveryInspection =
  | Readonly<{
      status: "recoverable";
      proof: Readonly<{
        operationId: string;
        graphId: string;
        nodeId: string;
        attemptId: string;
        admissionEventDigest: string;
      }>;
    }>
  | Readonly<{
      status: "recovered";
      operationId: string;
      graphId: string;
      nodeId: string;
      attemptId: string;
      eventDigest: string;
    }>
  | Readonly<{
      status: "terminal";
      operationId: string;
      graphId: string;
      nodeId: string;
      attemptId: string;
      eventDigest: string;
    }>
  | Readonly<{ status: "not_ready" | "not_found" | "unavailable" }>;

const stoppedAttemptRecoveryInputSchema = z
  .object({
    fixtureNamespace: z.string().min(1).max(128),
    operationId: z.uuid(),
  })
  .strict();

const stoppedAttemptRecoveryDigestSchema = z.string().regex(/^[a-f0-9]{64}$/);

export async function inspectStoppedPrivateAttemptForRecoveryUsing(
  database: EmorapyDatabase,
  untrustedInput: unknown,
): Promise<PrivateRuntimeStoppedAttemptRecoveryInspection> {
  let input: z.infer<typeof stoppedAttemptRecoveryInputSchema>;
  try {
    const parsed = stoppedAttemptRecoveryInputSchema.safeParse(
      structuredClone(untrustedInput),
    );
    if (!parsed.success) return { status: "unavailable" };
    input = parsed.data;
  } catch {
    return { status: "unavailable" };
  }

  try {
    return await database.transaction(
      async (transaction) => {
        await transaction.execute(
          sql`SET TRANSACTION ISOLATION LEVEL READ COMMITTED`,
        );
        const manifest =
          await readConversationRuntimeOperationAttemptManifestForUpdateUsing(
            transaction,
            input,
          );
        if (manifest.status === "not_found") return { status: "not_found" };
        if (
          manifest.status !== "found" ||
          manifest.operationId !== input.operationId
        ) {
          return { status: "unavailable" };
        }

        const [scope] = await transaction
          .select({
            ownerUserId: privateRuntimeOperations.ownerUserId,
            threadId: privateRuntimeOperations.threadId,
          })
          .from(privateRuntimeOperations)
          .where(
            and(
              eq(
                privateRuntimeOperations.fixtureNamespace,
                input.fixtureNamespace,
              ),
              eq(privateRuntimeOperations.operationId, input.operationId),
            ),
          )
          .limit(1);
        if (!scope) return { status: "not_found" };

        const threadLock = await lockThreadAndAuthorityUsingTransaction(
          transaction,
          input.fixtureNamespace,
          scope.ownerUserId,
          scope.threadId,
        );
        if (threadLock.status !== "locked") {
          return { status: "unavailable" };
        }
        const locked = await lockOperationExecutionRowsUsingTransaction(
          transaction,
          input.fixtureNamespace,
          scope.ownerUserId,
          scope.threadId,
          input.operationId,
        );
        if (locked.status !== "locked") return { status: "unavailable" };
        if (!locked.run) return { status: "unavailable" };

        const { operation, run, head } = locked;
        if (
          operation.fixtureNamespace !== input.fixtureNamespace ||
          operation.operationId !== input.operationId ||
          operation.ownerUserId !== scope.ownerUserId ||
          operation.threadId !== scope.threadId ||
          run.sourceMessageId !== operation.sourceMessageId ||
          run.taskId !== privateConversationOperationAuthorityContract.taskId
        ) {
          return { status: "unavailable" };
        }
        if (
          operation.state !== "cancelled" ||
          run.status !== "withheld" ||
          run.failureKind !== "user_stopped"
        ) {
          return { status: "not_ready" };
        }
        if (
          !hasValidExecutionFields(operation) ||
          head.fence <= operation.fence ||
          run.completedAt === null ||
          !dateMatches(run.startedAt, operation.claimedRunStartedAt) ||
          !dateMatches(run.completedAt, operation.updatedAt) ||
          !stoppedAttemptRecoveryDigestSchema.safeParse(operation.requestDigest)
            .success ||
          !stoppedAttemptRecoveryDigestSchema.safeParse(run.inputManifestHash)
            .success
        ) {
          return { status: "unavailable" };
        }

        const lastAttempt = manifest.attempts.at(-1);
        if (!lastAttempt) return { status: "not_ready" };
        const attempt = await readConversationRuntimeAttemptUsing(transaction, {
          fixtureNamespace: input.fixtureNamespace,
          operationId: input.operationId,
          nodeId: lastAttempt.nodeId,
        });
        if (attempt.status !== "found") return { status: "unavailable" };

        const admission = attempt.receipt.admission;
        const authorityProof = admission.authorityProof;
        if (
          attempt.receipt.operationId !== operation.operationId ||
          attempt.receipt.graphId !== manifest.graphId ||
          admission.operationId !== operation.operationId ||
          admission.graphId !== manifest.graphId ||
          admission.nodeId !== lastAttempt.nodeId ||
          admission.attemptId !== lastAttempt.attemptId ||
          admission.ordinal !== lastAttempt.ordinal ||
          authorityProof.scopeKeyDigest !==
            privateRuntimeProviderScopeKeyDigest({
              fixtureNamespace: operation.fixtureNamespace,
              principalId: operation.ownerUserId,
              threadId: operation.threadId,
              epoch: operation.epoch.toString(),
            }) ||
          authorityProof.executionFence !== operation.fence.toString() ||
          authorityProof.leaseExpiresAt !==
            operation.leaseExpiresAt.toISOString() ||
          authorityProof.snapshotId !== admission.snapshotId
        ) {
          return { status: "unavailable" };
        }

        if (
          attempt.nativeState.publicationOutcome !== "withheld" ||
          attempt.receipt.publicationBinding !== null
        ) {
          return { status: "unavailable" };
        }
        const [publication] = await transaction
          .select({ receiptId: privateRuntimePublications.receiptId })
          .from(privateRuntimePublications)
          .where(
            and(
              eq(
                privateRuntimePublications.fixtureNamespace,
                input.fixtureNamespace,
              ),
              eq(privateRuntimePublications.ownerUserId, operation.ownerUserId),
              eq(privateRuntimePublications.threadId, operation.threadId),
              eq(privateRuntimePublications.runId, operation.operationId),
            ),
          )
          .limit(1);
        if (publication) return { status: "unavailable" };

        if (attempt.receipt.firstTerminal !== null) {
          const firstTerminal = attempt.receipt.firstTerminal;
          const result = {
            operationId: operation.operationId,
            graphId: manifest.graphId,
            nodeId: lastAttempt.nodeId,
            attemptId: lastAttempt.attemptId,
            eventDigest: firstTerminal.eventDigest,
          };
          return firstTerminal.payload.source === "recovery"
            ? { status: "recovered" as const, ...result }
            : { status: "terminal" as const, ...result };
        }

        if (
          attempt.nativeState.providerOutcome !== "dispatched" ||
          attempt.nativeState.validationOutcome !== "pending"
        ) {
          return { status: "unavailable" };
        }
        const now = await databaseNowUsing(transaction);
        if (!now) return { status: "unavailable" };
        if (operation.leaseExpiresAt.getTime() > now.getTime()) {
          return { status: "not_ready" };
        }

        return {
          status: "recoverable",
          proof: {
            operationId: operation.operationId,
            graphId: manifest.graphId,
            nodeId: lastAttempt.nodeId,
            attemptId: lastAttempt.attemptId,
            admissionEventDigest: attempt.receipt.eventDigest,
          },
        };
      },
      { isolationLevel: "read committed" },
    );
  } catch {
    return { status: "unavailable" };
  }
}

function failedRunMatchesOperation(
  operation: PrivateRuntimeOperation,
  run:
    | Readonly<{
        id: string;
        sourceMessageId: string;
        taskId: string;
        inputManifestHash: string | null;
        status: "validated" | "withheld";
        failureKind: string | null;
        startedAt: Date | null;
        completedAt: Date | null;
      }>
    | undefined,
): boolean {
  if (
    !hasValidExecutionFields(operation) ||
    !run ||
    run.id !== operation.operationId ||
    run.sourceMessageId !== operation.sourceMessageId ||
    run.taskId !== privateConversationOperationAuthorityContract.taskId ||
    run.status !== "withheld" ||
    run.completedAt === null ||
    !dateMatches(run.startedAt, operation.claimedRunStartedAt) ||
    !dateMatches(run.completedAt, operation.updatedAt)
  ) {
    return false;
  }
  if (run.failureKind === "runtime_not_dispatched") {
    return run.inputManifestHash === null;
  }
  return (
    run.inputManifestHash !== null &&
    /^[a-f0-9]{64}$/.test(run.inputManifestHash) &&
    run.failureKind !== "runtime_not_dispatched" &&
    isPrivateRuntimeExecutionFailureKind(run.failureKind)
  );
}

function contextRevokedRunMatchesOperation(
  operation: PrivateRuntimeOperation,
  run:
    | Readonly<{
        id: string;
        sourceMessageId: string;
        taskId: string;
        inputManifestHash: string | null;
        status: "validated" | "withheld";
        failureKind: string | null;
        startedAt: Date | null;
        completedAt: Date | null;
      }>
    | undefined,
): boolean {
  return (
    hasValidExecutionFields(operation) &&
    run !== undefined &&
    run.id === operation.operationId &&
    run.sourceMessageId === operation.sourceMessageId &&
    run.taskId === privateConversationOperationAuthorityContract.taskId &&
    run.inputManifestHash !== null &&
    /^[a-f0-9]{64}$/.test(run.inputManifestHash) &&
    run.status === "withheld" &&
    run.failureKind === "context_revoked" &&
    run.completedAt !== null &&
    dateMatches(run.startedAt, operation.claimedRunStartedAt) &&
    dateMatches(run.completedAt, operation.updatedAt)
  );
}

function isPrivateRuntimeExecutionFailureKind(
  value: string | null,
): value is PrivateRuntimeExecutionFailureKind {
  return (
    value === "runtime_not_dispatched" ||
    value === "runtime_candidate_unavailable" ||
    value === "runtime_interrupted" ||
    value === "delivery_unknown" ||
    value === "provider_attempt_terminal" ||
    value === "safety_signal"
  );
}

function maxCanonicalReadThroughSeq(
  model: Awaited<ReturnType<typeof loadPrivateContextAuthorityUsing>>,
): bigint | undefined {
  if (model.messages.length === 0) return undefined;

  let maximum = 0n;
  for (const message of model.messages) {
    if (
      !Number.isSafeInteger(message.threadSequence) ||
      message.threadSequence < 1
    ) {
      return undefined;
    }
    const sequence = BigInt(message.threadSequence);
    if (sequence > maximum) maximum = sequence;
  }
  return maximum > 0n ? maximum : undefined;
}

export async function readPrivateRuntimeExecutionClaimUsing(
  transaction: PrivateRuntimeExecutionTransaction,
  untrustedInput: ReadPrivateRuntimeExecutionClaimUsingInput,
): Promise<PrivateRuntimeExecutionReadClaimResult> {
  let parsed: ReturnType<typeof readClaimUsingInputSchema.safeParse>;
  try {
    parsed = readClaimUsingInputSchema.safeParse(untrustedInput);
  } catch {
    return { status: "invalid_input" };
  }
  if (!parsed.success) return { status: "invalid_input" };
  const value = parsed.data;

  try {
    const scope = await lockThreadAndAuthorityUsingTransaction(
      transaction,
      value.fixtureNamespace,
      value.principalId,
      value.turn.threadId,
    );
    if (scope.status === "denied") return { status: "denied" };

    if (scope.status === "authority_changed") {
      const [operation] = await transaction
        .select()
        .from(privateRuntimeOperations)
        .where(
          and(
            eq(
              privateRuntimeOperations.fixtureNamespace,
              value.fixtureNamespace,
            ),
            eq(privateRuntimeOperations.ownerUserId, value.principalId),
            eq(privateRuntimeOperations.threadId, value.turn.threadId),
            eq(privateRuntimeOperations.operationId, value.turn.operationId),
          ),
        )
        .limit(1);
      return {
        status: "observed",
        claim: operation ? claimFromOperation(operation, "revoked") : null,
      };
    }

    const locked = await lockOperationExecutionRowsUsingTransaction(
      transaction,
      value.fixtureNamespace,
      value.principalId,
      value.turn.threadId,
      value.turn.operationId,
    );
    if (locked.status === "missing") {
      return { status: "observed", claim: null };
    }
    if (locked.status === "head_missing") {
      return {
        status: "observed",
        claim: claimFromOperation(locked.operation, "revoked"),
      };
    }

    const { operation, head, run } = locked;
    if (operation.fence === null) {
      return { status: "observed", claim: null };
    }
    const revoked = claimFromOperation(operation, "revoked");
    if (!revoked) return { status: "observed", claim: null };

    const now = await databaseNowUsing(transaction);
    if (!now) return { status: "unavailable" };

    let active =
      (operation.state === "preparing" ||
        operation.state === "effect_pending") &&
      sameTurnIdentity(operation, value.turn) &&
      head.fence === operation.fence &&
      operation.leaseExpiresAt !== null &&
      operation.leaseExpiresAt.getTime() > now.getTime() &&
      pendingRunMatchesOperation(operation, run) &&
      scope.thread.status === "active";

    if (active) {
      try {
        const model = await currentModelUsingTransaction(
          transaction,
          value.fixtureNamespace,
          value.principalId,
          value.turn.threadId,
        );
        active = hasCurrentCapturedAuthority(operation, model);
      } catch (error) {
        if (!(error instanceof PrivateContextAuthorityReconciliationError)) {
          throw error;
        }
        active = false;
      }
    }

    return {
      status: "observed",
      claim: active ? claimFromOperation(operation, "active") : revoked,
    };
  } catch {
    return { status: "unavailable" };
  }
}

export function createPrivateRuntimeExecutionStore(
  options: CreatePrivateRuntimeExecutionStoreOptions,
) {
  const optionsValid =
    options.fixtureNamespace.trim().length > 0 &&
    Number.isInteger(options.leaseDurationMs) &&
    options.leaseDurationMs >= 1_000 &&
    options.leaseDurationMs <= 300_000;

  const lockThreadAndAuthorityUsing = (
    transaction: PrivateRuntimeExecutionTransaction,
    principalId: string,
    threadId: string,
    lockOptions?: Readonly<{ noWait?: true }>,
  ) =>
    lockThreadAndAuthorityUsingTransaction(
      transaction,
      options.fixtureNamespace,
      principalId,
      threadId,
      lockOptions,
    );
  const lockOperationExecutionRowsUsing = (
    transaction: PrivateRuntimeExecutionTransaction,
    principalId: string,
    threadId: string,
    operationId: string,
  ) =>
    lockOperationExecutionRowsUsingTransaction(
      transaction,
      options.fixtureNamespace,
      principalId,
      threadId,
      operationId,
    );

  async function cancelOrReconcileChangedOperationUsing(
    transaction: PrivateRuntimeExecutionTransaction,
    operation: PrivateRuntimeOperation,
    now: Date,
  ): Promise<PrivateRuntimeExecutionAcquireResult> {
    if (operation.state === "queued" || operation.state === "preparing") {
      await transaction
        .update(privateRuntimeOperations)
        .set({ state: "cancelled", updatedAt: now })
        .where(eq(privateRuntimeOperations.operationId, operation.operationId));
      return { status: "authority_changed" };
    }
    if (operation.state === "effect_pending") {
      await transaction
        .update(privateRuntimeOperations)
        .set({ state: "reconciliation_required", updatedAt: now })
        .where(eq(privateRuntimeOperations.operationId, operation.operationId));
      return { status: "reconciliation_required" };
    }
    if (operation.state === "reconciliation_required") {
      return { status: "reconciliation_required" };
    }
    if (
      operation.state === "completed" ||
      operation.state === "cancelled" ||
      operation.state === "failed"
    ) {
      return { status: "terminal" };
    }
    return { status: "unavailable" };
  }

  const currentModelUsing = (
    transaction: PrivateRuntimeExecutionTransaction,
    principalId: string,
    threadId: string,
  ) =>
    currentModelUsingTransaction(
      transaction,
      options.fixtureNamespace,
      principalId,
      threadId,
    );

  const acquireWriteConflict = Symbol("private-runtime-acquire-write-conflict");
  const recoverWriteConflict = Symbol("private-runtime-recover-write-conflict");

  async function finalizeZeroB1PreparationUsing(input: {
    transaction: PrivateRuntimeExecutionTransaction;
    principalId: string;
    threadId: string;
    operationId: string;
    operation: PrivateRuntimeOperation;
    head: LockedOperationExecutionRows["head"];
    run: LockedOperationExecutionRows["run"];
    registrationLookup: RegistrationLookup;
  }): Promise<PrivateRuntimeExecutionStopOwnedPreparationResult> {
    const {
      transaction,
      principalId,
      threadId,
      operationId,
      operation,
      head,
      run,
      registrationLookup,
    } = input;
    if (
      registrationLookup.status === "unavailable" ||
      registrationLookup.status === "foreign_lane"
    ) {
      return { status: "unavailable" };
    }
    if (!hasValidExecutionFields(operation)) {
      return { status: "unavailable" };
    }
    if (
      operation.operationId !== operationId ||
      operation.ownerUserId !== principalId ||
      operation.threadId !== threadId ||
      operation.state !== "preparing" ||
      operation.fence !== head.fence
    ) {
      return { status: "not_ready" };
    }
    if (
      !run ||
      !pendingRunMatchesOperation(operation, run) ||
      run.inputManifestHash !== null
    ) {
      return { status: "unavailable" };
    }

    if (registrationLookup.status === "found") {
      const registration = registrationLookup.receipt;
      if (
        registration.operationId !== operationId ||
        registration.runtimeRevision !== operation.runtimeRevision ||
        registration.scopeKeyDigest !==
          privateRuntimeProviderScopeKeyDigest({
            fixtureNamespace: options.fixtureNamespace,
            principalId,
            threadId,
            epoch: operation.epoch.toString(),
          })
      ) {
        return { status: "unavailable" };
      }

      const nodeBindings = await transaction
        .select({
          nodeId: providerRuntimeNodeBindings.nodeId,
          ordinal: providerRuntimeNodeBindings.ordinal,
          snapshotId: providerRuntimeNodeBindings.snapshotId,
          purpose: providerRuntimeNodeBindings.purpose,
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
        .orderBy(asc(providerRuntimeNodeBindings.ordinal));
      if (
        nodeBindings.length !== 1 ||
        nodeBindings[0]?.nodeId !== registration.firstNode.nodeId ||
        nodeBindings[0]?.ordinal !== 1 ||
        nodeBindings[0]?.snapshotId !== registration.firstNode.snapshotId ||
        nodeBindings[0]?.purpose !== registration.firstNode.purpose
      ) {
        return { status: "unavailable" };
      }

      const nodeLookup = await loadConversationRuntimeNodeUsing(
        transaction,
        options.fixtureNamespace,
        registration,
        registration.firstNode.nodeId,
      );
      if (
        nodeLookup.status !== "found" ||
        nodeLookup.node.ordinal !== 1 ||
        nodeLookup.node.nodeId !== registration.firstNode.nodeId ||
        nodeLookup.node.snapshotId !== registration.firstNode.snapshotId ||
        nodeLookup.node.purpose !== registration.firstNode.purpose ||
        nodeLookup.node.predecessorNodeId !== null ||
        nodeLookup.node.allowedPredecessorOutcome !== null
      ) {
        return { status: "unavailable" };
      }
      const attemptLookup = await readConversationRuntimeAttemptUsing(
        transaction,
        {
          fixtureNamespace: options.fixtureNamespace,
          operationId,
          nodeId: registration.firstNode.nodeId,
        },
      );
      if (attemptLookup.status !== "not_found") {
        return { status: "unavailable" };
      }
    } else if (registrationLookup.status !== "not_found") {
      return { status: "unavailable" };
    }

    const [publication] = await transaction
      .select({ receiptId: privateRuntimePublications.receiptId })
      .from(privateRuntimePublications)
      .where(
        and(
          eq(
            privateRuntimePublications.fixtureNamespace,
            options.fixtureNamespace,
          ),
          eq(privateRuntimePublications.ownerUserId, principalId),
          eq(privateRuntimePublications.threadId, threadId),
          eq(privateRuntimePublications.runId, operationId),
        ),
      )
      .limit(1);
    const [canonicalReply] = await transaction
      .select({ id: privateMessages.id })
      .from(privateMessages)
      .where(
        and(
          eq(privateMessages.fixtureNamespace, options.fixtureNamespace),
          eq(privateMessages.ownerUserId, principalId),
          eq(privateMessages.threadId, threadId),
          eq(privateMessages.modelRunId, operationId),
          eq(privateMessages.authorType, "private_ai"),
        ),
      )
      .limit(1);
    if (publication || canonicalReply) {
      return { status: "unavailable" };
    }

    const now = await databaseNowUsing(transaction);
    if (
      !now ||
      now.getTime() < operation.claimedRunStartedAt.getTime() ||
      head.fence >= BigInt(Number.MAX_SAFE_INTEGER)
    ) {
      return { status: "unavailable" };
    }
    const nextFence = head.fence + 1n;

    const [updatedHead] = await transaction
      .update(privateRuntimeThreadHeads)
      .set({ fence: nextFence })
      .where(
        and(
          eq(
            privateRuntimeThreadHeads.fixtureNamespace,
            options.fixtureNamespace,
          ),
          eq(privateRuntimeThreadHeads.ownerUserId, principalId),
          eq(privateRuntimeThreadHeads.threadId, threadId),
          eq(privateRuntimeThreadHeads.fence, head.fence),
        ),
      )
      .returning({ fence: privateRuntimeThreadHeads.fence });
    if (updatedHead?.fence !== nextFence) {
      throw stopOwnedPreparationWriteConflict;
    }

    const [updatedOperation] = await transaction
      .update(privateRuntimeOperations)
      .set({ state: "failed", updatedAt: now })
      .where(
        and(
          eq(
            privateRuntimeOperations.fixtureNamespace,
            options.fixtureNamespace,
          ),
          eq(privateRuntimeOperations.ownerUserId, principalId),
          eq(privateRuntimeOperations.threadId, threadId),
          eq(privateRuntimeOperations.operationId, operationId),
          eq(privateRuntimeOperations.state, "preparing"),
          eq(privateRuntimeOperations.fence, operation.fence),
          eq(privateRuntimeOperations.workerId, operation.workerId),
          eq(
            privateRuntimeOperations.claimedRunStartedAt,
            operation.claimedRunStartedAt,
          ),
        ),
      )
      .returning({ operationId: privateRuntimeOperations.operationId });
    if (updatedOperation?.operationId !== operationId) {
      throw stopOwnedPreparationWriteConflict;
    }

    const [updatedRun] = await transaction
      .update(privateModelRuns)
      .set({ failureKind: "runtime_not_dispatched", completedAt: now })
      .where(
        and(
          eq(privateModelRuns.fixtureNamespace, options.fixtureNamespace),
          eq(privateModelRuns.ownerUserId, principalId),
          eq(privateModelRuns.threadId, threadId),
          eq(privateModelRuns.id, operationId),
          eq(privateModelRuns.sourceMessageId, operation.sourceMessageId),
          eq(
            privateModelRuns.taskId,
            privateConversationOperationAuthorityContract.taskId,
          ),
          eq(privateModelRuns.status, "withheld"),
          eq(privateModelRuns.failureKind, "pending_execution"),
          eq(privateModelRuns.startedAt, operation.claimedRunStartedAt),
          isNull(privateModelRuns.inputManifestHash),
          isNull(privateModelRuns.completedAt),
        ),
      )
      .returning({ id: privateModelRuns.id });
    if (updatedRun?.id !== operationId) {
      throw stopOwnedPreparationWriteConflict;
    }

    return {
      status: "finalized",
      operationId,
      failureKind: "runtime_not_dispatched",
    };
  }

  return Object.freeze({
    async stopPendingUserTurn(
      input: unknown,
    ): Promise<StopPendingUserTurnResult> {
      const parsed = stopPendingUserTurnInputSchema.safeParse(input);
      if (!optionsValid || !parsed.success) return { status: "invalid_input" };
      const value = parsed.data;
      const fingerprint = stopPendingUserTurnFingerprint(value);
      let graphFirstRetryUsed = false;
      for (;;) {
        try {
          return await options.database.transaction(
            async (transaction) => {
              const [preflight] = await transaction
                .select({
                  sourceMessageId: privateModelRuns.sourceMessageId,
                  taskId: privateModelRuns.taskId,
                })
                .from(privateModelRuns)
                .innerJoin(
                  privateThreads,
                  and(
                    eq(privateThreads.id, privateModelRuns.threadId),
                    eq(
                      privateThreads.ownerUserId,
                      privateModelRuns.ownerUserId,
                    ),
                    eq(
                      privateThreads.fixtureNamespace,
                      privateModelRuns.fixtureNamespace,
                    ),
                  ),
                )
                .where(
                  and(
                    eq(privateThreads.id, value.threadId),
                    eq(privateThreads.ownerUserId, value.principalId),
                    eq(
                      privateThreads.fixtureNamespace,
                      options.fixtureNamespace,
                    ),
                    eq(privateModelRuns.id, value.operationId),
                    eq(privateModelRuns.ownerUserId, value.principalId),
                    eq(privateModelRuns.threadId, value.threadId),
                    eq(
                      privateModelRuns.fixtureNamespace,
                      options.fixtureNamespace,
                    ),
                  ),
                )
                .limit(1);
              const exactRunScope =
                preflight?.sourceMessageId === value.sourceMessageId &&
                preflight.taskId ===
                  privateConversationOperationAuthorityContract.taskId;
              let preflightOperationId: string | undefined;
              if (exactRunScope) {
                const [preflightOperation] = await transaction
                  .select({ operationId: privateRuntimeOperations.operationId })
                  .from(privateRuntimeOperations)
                  .where(
                    and(
                      eq(
                        privateRuntimeOperations.fixtureNamespace,
                        options.fixtureNamespace,
                      ),
                      eq(
                        privateRuntimeOperations.ownerUserId,
                        value.principalId,
                      ),
                      eq(privateRuntimeOperations.threadId, value.threadId),
                      eq(
                        privateRuntimeOperations.operationId,
                        value.operationId,
                      ),
                    ),
                  )
                  .limit(1);
                preflightOperationId = preflightOperation?.operationId;
              }
              let graphInitiallyPresent = false;
              if (exactRunScope && !preflightOperationId) {
                const [preflightGraph] = await transaction
                  .select({ graphId: providerOperationGraphs.graphId })
                  .from(providerOperationGraphs)
                  .where(
                    and(
                      eq(
                        providerOperationGraphs.fixtureNamespace,
                        options.fixtureNamespace,
                      ),
                      eq(
                        providerOperationGraphs.operationId,
                        value.operationId,
                      ),
                    ),
                  )
                  .limit(1);
                graphInitiallyPresent = preflightGraph !== undefined;
              }
              const registrationLookup =
                exactRunScope &&
                (preflightOperationId !== undefined || graphInitiallyPresent)
                  ? await loadRegistrationUsing(
                      transaction,
                      options.fixtureNamespace,
                      value.operationId,
                    )
                  : null;
              const registeredGraphInitiallyAbsent =
                preflightOperationId !== undefined &&
                registrationLookup?.status === "not_found";
              const trulyUnregisteredInitially =
                exactRunScope &&
                preflightOperationId === undefined &&
                !graphInitiallyPresent;

              const scope = await lockThreadAndAuthorityUsing(
                transaction,
                value.principalId,
                value.threadId,
                registeredGraphInitiallyAbsent ? { noWait: true } : undefined,
              );
              if (scope.status === "denied") return { status: "denied" };
              if (scope.status === "authority_changed") {
                return { status: "authority_changed" };
              }
              const thread = scope.thread;

              const replay = await replayStopPendingUserTurnReceiptUsing(
                transaction,
                options.fixtureNamespace,
                value,
                fingerprint,
              );
              if (replay) return replay;
              if (!exactRunScope) return { status: "not_admissible" };
              if (trulyUnregisteredInitially) {
                const [operationAfterWait] = await transaction
                  .select({ operationId: privateRuntimeOperations.operationId })
                  .from(privateRuntimeOperations)
                  .where(
                    and(
                      eq(
                        privateRuntimeOperations.fixtureNamespace,
                        options.fixtureNamespace,
                      ),
                      eq(
                        privateRuntimeOperations.ownerUserId,
                        value.principalId,
                      ),
                      eq(privateRuntimeOperations.threadId, value.threadId),
                      eq(
                        privateRuntimeOperations.operationId,
                        value.operationId,
                      ),
                    ),
                  )
                  .limit(1);
                const [graphAfterWait] = await transaction
                  .select({ graphId: providerOperationGraphs.graphId })
                  .from(providerOperationGraphs)
                  .where(
                    and(
                      eq(
                        providerOperationGraphs.fixtureNamespace,
                        options.fixtureNamespace,
                      ),
                      eq(
                        providerOperationGraphs.operationId,
                        value.operationId,
                      ),
                    ),
                  )
                  .limit(1);
                if (operationAfterWait || graphAfterWait) {
                  throw stopPendingUserTurnGraphFirstRetry;
                }
              }

              const locked = await lockRunHeadAndOperationRowsUsingTransaction(
                transaction,
                options.fixtureNamespace,
                value.principalId,
                value.threadId,
                value.operationId,
                registeredGraphInitiallyAbsent ? { noWait: true } : undefined,
              );
              if (registeredGraphInitiallyAbsent) {
                const [graphAfterPreflight] = await transaction
                  .select({ graphId: providerOperationGraphs.graphId })
                  .from(providerOperationGraphs)
                  .where(
                    and(
                      eq(
                        providerOperationGraphs.fixtureNamespace,
                        options.fixtureNamespace,
                      ),
                      eq(
                        providerOperationGraphs.operationId,
                        value.operationId,
                      ),
                    ),
                  )
                  .limit(1);
                if (graphAfterPreflight) {
                  throw stopPendingUserTurnGraphFirstRetry;
                }
              }

              const run = locked.run;
              if (
                !run ||
                run.sourceMessageId !== value.sourceMessageId ||
                run.taskId !==
                  privateConversationOperationAuthorityContract.taskId
              ) {
                return { status: "not_admissible" };
              }

              const registeredOperations = await transaction
                .select({
                  operationId: privateRuntimeOperations.operationId,
                  sourceMessageId: privateRuntimeOperations.sourceMessageId,
                  state: privateRuntimeOperations.state,
                })
                .from(privateRuntimeOperations)
                .where(
                  and(
                    eq(
                      privateRuntimeOperations.fixtureNamespace,
                      options.fixtureNamespace,
                    ),
                    eq(privateRuntimeOperations.ownerUserId, value.principalId),
                    eq(privateRuntimeOperations.threadId, value.threadId),
                    or(
                      eq(
                        privateRuntimeOperations.operationId,
                        value.operationId,
                      ),
                      eq(
                        privateRuntimeOperations.sourceMessageId,
                        value.sourceMessageId,
                      ),
                    ),
                  ),
                )
                .limit(2);
              if (
                registeredOperations.length > 0 &&
                (registeredOperations.length !== 1 ||
                  registeredOperations[0]?.operationId !== value.operationId ||
                  registeredOperations[0]?.sourceMessageId !==
                    value.sourceMessageId)
              ) {
                return { status: "conflict" };
              }

              const operation = locked.operation;
              const dispatchedOperation =
                operation?.state === "effect_pending" ||
                operation?.state === "reconciliation_required";
              let dispatchedWithoutPublication = false;
              if (operation && registeredOperations.length === 0) {
                return { status: "unavailable" };
              }
              if (!operation && registeredOperations.length > 0) {
                return { status: "unavailable" };
              }
              if (
                !operation &&
                registrationLookup !== null &&
                registrationLookup.status !== "not_found"
              ) {
                return { status: "unavailable" };
              }
              if (
                operation &&
                operation.state !== "queued" &&
                operation.state !== "preparing" &&
                !dispatchedOperation
              ) {
                return {
                  status: "operation_registered",
                  operationId: operation.operationId,
                  state: operation.state,
                };
              }

              if (operation) {
                if (
                  registrationLookup?.status !== "found" &&
                  registrationLookup?.status !== "not_found"
                ) {
                  return {
                    status: "operation_registered",
                    operationId: operation.operationId,
                    state: operation.state,
                  };
                }
                if (
                  registrationLookup.status === "found" &&
                  (registrationLookup.receipt.operationId !==
                    operation.operationId ||
                    registrationLookup.receipt.runtimeRevision !==
                      operation.runtimeRevision ||
                    registrationLookup.receipt.scopeKeyDigest !==
                      privateRuntimeProviderScopeKeyDigest({
                        fixtureNamespace: options.fixtureNamespace,
                        principalId: value.principalId,
                        threadId: value.threadId,
                        epoch: operation.epoch.toString(),
                      }))
                ) {
                  return { status: "unavailable" };
                }
                if (dispatchedOperation) {
                  if (
                    registrationLookup.status !== "found" ||
                    !hasValidExecutionFields(operation) ||
                    locked.head === undefined ||
                    locked.head.fence !== operation.fence ||
                    !pendingRunMatchesOperation(operation, run) ||
                    run.inputManifestHash === null ||
                    !/^[a-f0-9]{64}$/.test(run.inputManifestHash)
                  ) {
                    return { status: "unavailable" };
                  }
                  const attemptStatus = await inspectDispatchedStopAttemptUsing(
                    transaction,
                    operation,
                    registrationLookup.receipt,
                  );
                  if (
                    attemptStatus === "missing" ||
                    attemptStatus === "published"
                  ) {
                    return {
                      status: "operation_registered",
                      operationId: operation.operationId,
                      state: operation.state,
                    };
                  }
                  if (attemptStatus !== "ready") {
                    return { status: "unavailable" };
                  }
                  dispatchedWithoutPublication = true;
                } else if (
                  registrationLookup.status === "found" &&
                  (await hasConversationRuntimePhysicalAttemptUsing(
                    transaction,
                    {
                      fixtureNamespace: options.fixtureNamespace,
                      operationId: operation.operationId,
                    },
                  ))
                ) {
                  return {
                    status: "operation_registered",
                    operationId: operation.operationId,
                    state: operation.state,
                  };
                }

                const queuedWithoutCapture =
                  operation.state === "queued" &&
                  operation.fence === null &&
                  operation.workerId === null &&
                  operation.leaseExpiresAt === null &&
                  operation.claimedRunStartedAt === null &&
                  run.status === "withheld" &&
                  run.failureKind === "pending_execution" &&
                  run.inputManifestHash === null &&
                  run.startedAt === null &&
                  run.completedAt === null;
                const preparingWithoutDispatch =
                  operation.state === "preparing" &&
                  hasValidExecutionFields(operation) &&
                  locked.head !== undefined &&
                  locked.head.fence === operation.fence &&
                  pendingRunMatchesOperation(operation, run) &&
                  run.inputManifestHash === null;
                if (
                  !queuedWithoutCapture &&
                  !preparingWithoutDispatch &&
                  !dispatchedWithoutPublication
                ) {
                  return {
                    status: "operation_registered",
                    operationId: operation.operationId,
                    state: operation.state,
                  };
                }
              } else if (
                run.status !== "withheld" ||
                run.failureKind !== "pending_execution" ||
                run.inputManifestHash !== null ||
                run.startedAt !== null ||
                run.completedAt !== null
              ) {
                return { status: "not_admissible" };
              }

              if (thread.status !== "active") {
                return { status: "authority_changed" };
              }
              if (
                !Number.isSafeInteger(thread.version) ||
                thread.version < 1 ||
                thread.version >= Number.MAX_SAFE_INTEGER
              ) {
                return { status: "unavailable" };
              }

              const model = await loadPrivateContextAuthorityUsing(
                transaction,
                {
                  fixtureNamespace: options.fixtureNamespace,
                  ownerUserId: value.principalId,
                  threadId: value.threadId,
                },
              );
              reconcilePrivateContextAuthority(model);
              if (
                model.thread.fixtureNamespace !== options.fixtureNamespace ||
                model.thread.ownerUserId !== value.principalId ||
                model.thread.id !== value.threadId ||
                model.thread.status !== "active" ||
                model.thread.version !== thread.version ||
                model.authority.continuityEpoch < 1
              ) {
                return { status: "authority_changed" };
              }
              if (operation && !hasCurrentCapturedAuthority(operation, model)) {
                return { status: "authority_changed" };
              }

              const sourceBinding = model.modelRunSourceBindings.find(
                (binding) =>
                  binding.runId === run.id &&
                  binding.sourceMessageId === run.sourceMessageId &&
                  binding.threadId === value.threadId &&
                  binding.ownerUserId === value.principalId &&
                  binding.fixtureNamespace === options.fixtureNamespace &&
                  binding.status === "withheld",
              );
              const trigger = model.messages.find(
                (message) => message.id === run.sourceMessageId,
              );
              if (
                !sourceBinding ||
                !trigger ||
                trigger.authorType !== "human" ||
                trigger.status !== "committed" ||
                trigger.contextAuthorityProvenance !== "new_write"
              ) {
                return { status: "not_admissible" };
              }
              if (
                trigger.futureModelUseState !== "eligible" ||
                !trigger.effectiveFutureUse.eligible ||
                trigger.continuityEpoch !== model.authority.continuityEpoch ||
                trigger.contextSegmentId !==
                  model.authority.currentContextSegmentId
              ) {
                return { status: "authority_changed" };
              }

              const now = await databaseNowUsing(transaction);
              if (!now) return { status: "unavailable" };
              const resultingVersion = thread.version + 1;

              const advancesExecutionFence =
                operation?.state === "preparing" || dispatchedOperation;
              if (advancesExecutionFence && operation && locked.head) {
                const [updatedHead] = await transaction
                  .update(privateRuntimeThreadHeads)
                  .set({ fence: locked.head.fence + 1n })
                  .where(
                    and(
                      eq(
                        privateRuntimeThreadHeads.fixtureNamespace,
                        options.fixtureNamespace,
                      ),
                      eq(
                        privateRuntimeThreadHeads.ownerUserId,
                        value.principalId,
                      ),
                      eq(privateRuntimeThreadHeads.threadId, value.threadId),
                      eq(privateRuntimeThreadHeads.fence, locked.head.fence),
                    ),
                  )
                  .returning({ fence: privateRuntimeThreadHeads.fence });
                if (updatedHead?.fence !== locked.head.fence + 1n) {
                  throw stopPendingUserTurnWriteConflict;
                }
              }

              const startedAtCondition =
                operation && operation.state !== "queued"
                  ? eq(
                      privateModelRuns.startedAt,
                      operation.claimedRunStartedAt!,
                    )
                  : isNull(privateModelRuns.startedAt);
              const inputManifestCondition =
                dispatchedOperation && run.inputManifestHash !== null
                  ? eq(
                      privateModelRuns.inputManifestHash,
                      run.inputManifestHash,
                    )
                  : isNull(privateModelRuns.inputManifestHash);
              const [updatedRun] = await transaction
                .update(privateModelRuns)
                .set({ failureKind: "user_stopped", completedAt: now })
                .where(
                  and(
                    eq(
                      privateModelRuns.fixtureNamespace,
                      options.fixtureNamespace,
                    ),
                    eq(privateModelRuns.ownerUserId, value.principalId),
                    eq(privateModelRuns.threadId, value.threadId),
                    eq(privateModelRuns.id, value.operationId),
                    eq(privateModelRuns.sourceMessageId, value.sourceMessageId),
                    eq(
                      privateModelRuns.taskId,
                      privateConversationOperationAuthorityContract.taskId,
                    ),
                    eq(privateModelRuns.status, "withheld"),
                    eq(privateModelRuns.failureKind, "pending_execution"),
                    inputManifestCondition,
                    startedAtCondition,
                    isNull(privateModelRuns.completedAt),
                  ),
                )
                .returning({ id: privateModelRuns.id });
              if (updatedRun?.id !== value.operationId) {
                throw stopPendingUserTurnWriteConflict;
              }

              if (operation) {
                const operationConditions = [
                  eq(
                    privateRuntimeOperations.fixtureNamespace,
                    options.fixtureNamespace,
                  ),
                  eq(privateRuntimeOperations.ownerUserId, value.principalId),
                  eq(privateRuntimeOperations.threadId, value.threadId),
                  eq(privateRuntimeOperations.operationId, value.operationId),
                  eq(privateRuntimeOperations.state, operation.state),
                  operation.fence === null
                    ? isNull(privateRuntimeOperations.fence)
                    : eq(privateRuntimeOperations.fence, operation.fence),
                ];
                if (operation.state !== "queued") {
                  operationConditions.push(
                    eq(privateRuntimeOperations.workerId, operation.workerId!),
                    eq(
                      privateRuntimeOperations.leaseExpiresAt,
                      operation.leaseExpiresAt!,
                    ),
                    eq(
                      privateRuntimeOperations.claimedRunStartedAt,
                      operation.claimedRunStartedAt!,
                    ),
                  );
                }
                const [updatedOperation] = await transaction
                  .update(privateRuntimeOperations)
                  .set({ state: "cancelled", updatedAt: now })
                  .where(and(...operationConditions))
                  .returning({
                    operationId: privateRuntimeOperations.operationId,
                  });
                if (updatedOperation?.operationId !== value.operationId) {
                  throw stopPendingUserTurnWriteConflict;
                }
              }

              const [updatedThread] = await transaction
                .update(privateThreads)
                .set({ version: resultingVersion, updatedAt: now })
                .where(
                  and(
                    eq(privateThreads.id, value.threadId),
                    eq(privateThreads.ownerUserId, value.principalId),
                    eq(
                      privateThreads.fixtureNamespace,
                      options.fixtureNamespace,
                    ),
                    eq(privateThreads.status, "active"),
                    eq(privateThreads.version, thread.version),
                  ),
                )
                .returning({ version: privateThreads.version });
              if (updatedThread?.version !== resultingVersion) {
                throw stopPendingUserTurnWriteConflict;
              }

              const receiptId = randomUUID();
              const [receipt] = await transaction
                .insert(operationReceipts)
                .values({
                  id: receiptId,
                  actorUserId: value.principalId,
                  commandType: stopPendingUserTurnCommand,
                  idempotencyKey: value.idempotencyKey,
                  requestFingerprint: fingerprint,
                  targetId: value.threadId,
                  resultingVersion,
                  committedAt: now,
                  fixtureNamespace: options.fixtureNamespace,
                })
                .returning({ id: operationReceipts.id });
              if (receipt?.id !== receiptId) {
                throw stopPendingUserTurnWriteConflict;
              }

              return {
                status: "stopped",
                stoppedRun: {
                  threadId: value.threadId,
                  runId: value.operationId,
                  sourceMessageId: value.sourceMessageId,
                },
                receipt: {
                  operationId: receiptId,
                  commandType: stopPendingUserTurnCommand,
                  targetId: value.threadId,
                  resultingVersion,
                  idempotencyStatus: "created",
                  committedAt: now.toISOString(),
                },
              };
            },
            { isolationLevel: "read committed" },
          );
        } catch (error) {
          if (
            error === stopPendingUserTurnGraphFirstRetry ||
            isLockNotAvailable(error)
          ) {
            if (!graphFirstRetryUsed) {
              graphFirstRetryUsed = true;
              continue;
            }
            return { status: "unavailable" };
          }
          if (error === stopPendingUserTurnWriteConflict) {
            return { status: "authority_changed" };
          }
          if (error instanceof PrivateContextAuthorityReconciliationError) {
            return { status: "authority_changed" };
          }
          try {
            return await options.database.transaction(
              async (transaction) => {
                const scope = await lockThreadAndAuthorityUsing(
                  transaction,
                  value.principalId,
                  value.threadId,
                );
                if (scope.status === "denied") return { status: "denied" };
                if (scope.status === "authority_changed") {
                  return { status: "authority_changed" };
                }
                return (
                  (await replayStopPendingUserTurnReceiptUsing(
                    transaction,
                    options.fixtureNamespace,
                    value,
                    fingerprint,
                  )) ?? { status: "unavailable" }
                );
              },
              { isolationLevel: "read committed" },
            );
          } catch {
            return { status: "unavailable" };
          }
        }
      }
    },

    async admit(
      input: PrivateRuntimeExecutionAdmissionInput,
    ): Promise<PrivateRuntimeExecutionAdmissionResult> {
      const parsed = admissionInputSchema.safeParse(input);
      if (!optionsValid || !parsed.success) return { status: "invalid_input" };
      const value = parsed.data;

      try {
        return await options.database.transaction(async (transaction) => {
          const [thread] = await transaction
            .select({
              id: privateThreads.id,
              status: privateThreads.status,
            })
            .from(privateThreads)
            .where(
              and(
                eq(privateThreads.id, value.threadId),
                eq(privateThreads.ownerUserId, value.principalId),
                eq(privateThreads.fixtureNamespace, options.fixtureNamespace),
              ),
            )
            .for("update")
            .limit(1);
          if (!thread) return { status: "denied" };

          const [authorityLock] = await transaction
            .select({ threadId: privateThreadContextAuthorities.threadId })
            .from(privateThreadContextAuthorities)
            .where(
              and(
                eq(privateThreadContextAuthorities.threadId, value.threadId),
                eq(
                  privateThreadContextAuthorities.ownerUserId,
                  value.principalId,
                ),
                eq(
                  privateThreadContextAuthorities.fixtureNamespace,
                  options.fixtureNamespace,
                ),
              ),
            )
            .for("update")
            .limit(1);
          if (!authorityLock) return { status: "authority_changed" };

          const [existingById] = await transaction
            .select()
            .from(privateRuntimeOperations)
            .where(
              and(
                eq(
                  privateRuntimeOperations.fixtureNamespace,
                  options.fixtureNamespace,
                ),
                eq(privateRuntimeOperations.ownerUserId, value.principalId),
                eq(privateRuntimeOperations.threadId, value.threadId),
                eq(privateRuntimeOperations.operationId, value.operationId),
              ),
            )
            .limit(1);
          const [existingByKey] = await transaction
            .select()
            .from(privateRuntimeOperations)
            .where(
              and(
                eq(
                  privateRuntimeOperations.fixtureNamespace,
                  options.fixtureNamespace,
                ),
                eq(privateRuntimeOperations.ownerUserId, value.principalId),
                eq(privateRuntimeOperations.threadId, value.threadId),
                eq(privateRuntimeOperations.operationKey, value.operationKey),
              ),
            )
            .limit(1);
          if (existingById || existingByKey) {
            if (
              existingById &&
              existingByKey &&
              existingById.operationId !== existingByKey.operationId
            ) {
              return { status: "conflict" };
            }
            const existing = existingById ?? existingByKey!;
            if (
              !sameImmutableIdentity(existing, value, options.fixtureNamespace)
            ) {
              return { status: "conflict" };
            }
            return {
              status: "replayed",
              receipt: receiptFromOperation(existing),
            };
          }

          if (thread.status !== "active") {
            return { status: "authority_changed" };
          }

          const [run] = await transaction
            .select({
              id: privateModelRuns.id,
              sourceMessageId: privateModelRuns.sourceMessageId,
              taskId: privateModelRuns.taskId,
              status: privateModelRuns.status,
              failureKind: privateModelRuns.failureKind,
              startedAt: privateModelRuns.startedAt,
              completedAt: privateModelRuns.completedAt,
            })
            .from(privateModelRuns)
            .where(
              and(
                eq(privateModelRuns.id, value.operationId),
                eq(privateModelRuns.threadId, value.threadId),
                eq(privateModelRuns.ownerUserId, value.principalId),
                eq(privateModelRuns.fixtureNamespace, options.fixtureNamespace),
              ),
            )
            .for("update")
            .limit(1);
          if (
            !run ||
            run.taskId !==
              privateConversationOperationAuthorityContract.taskId ||
            run.status !== "withheld" ||
            run.failureKind !== "pending_execution" ||
            run.startedAt !== null ||
            run.completedAt !== null
          ) {
            return { status: "not_admissible" };
          }

          const model = await loadPrivateContextAuthorityUsing(transaction, {
            fixtureNamespace: options.fixtureNamespace,
            ownerUserId: value.principalId,
            threadId: value.threadId,
          });
          reconcilePrivateContextAuthority(model);

          if (
            value.expectedEpoch !== model.authority.continuityEpoch ||
            model.thread.status !== "active"
          ) {
            return { status: "authority_changed" };
          }

          const sourceBinding = model.modelRunSourceBindings.find(
            (binding) =>
              binding.runId === run.id &&
              binding.sourceMessageId === run.sourceMessageId &&
              binding.threadId === value.threadId &&
              binding.ownerUserId === value.principalId &&
              binding.fixtureNamespace === options.fixtureNamespace &&
              binding.status === "withheld",
          );
          const trigger = model.messages.find(
            (message) => message.id === run.sourceMessageId,
          );
          if (
            !sourceBinding ||
            !trigger ||
            trigger.authorType !== "human" ||
            trigger.status !== "committed" ||
            trigger.contextAuthorityProvenance !== "new_write"
          ) {
            return { status: "not_admissible" };
          }
          if (
            trigger.futureModelUseState !== "eligible" ||
            !trigger.effectiveFutureUse.eligible ||
            trigger.continuityEpoch !== model.authority.continuityEpoch ||
            trigger.contextSegmentId !== model.authority.currentContextSegmentId
          ) {
            return { status: "authority_changed" };
          }

          const readThroughSeq = model.messages.reduce(
            (maximum, message) => Math.max(maximum, message.threadSequence),
            trigger.threadSequence,
          );
          const capturedCounters = {
            epoch: toSafeCounter(model.authority.continuityEpoch, 1),
            triggerSeq: toSafeCounter(trigger.threadSequence, 1),
            triggerRevision: toSafeCounter(trigger.version, 1),
            triggerEligibilityRevision: toSafeCounter(
              trigger.futureModelUseVersion,
              1,
            ),
            readThroughSeq: toSafeCounter(readThroughSeq, 1),
            membershipRevision: toSafeCounter(
              model.authority.lifecycleVersion,
              1,
            ),
            eligibilityRevision: toSafeCounter(
              model.authority.eligibilityEpoch,
              1,
            ),
            authorityVersion: toSafeCounter(
              model.authority.authorityVersion,
              1,
            ),
            correctionVersion: toSafeCounter(
              model.authority.correctionVersion,
              0,
            ),
            safetyVersion: toSafeCounter(model.authority.safetyVersion, 0),
            contextModeVersion: toSafeCounter(
              model.authority.contextModeVersion,
              1,
            ),
          };
          if (
            Object.values(capturedCounters).some(
              (counter) => counter === undefined,
            ) ||
            readThroughSeq < trigger.threadSequence
          ) {
            return { status: "authority_changed" };
          }

          await transaction
            .insert(privateRuntimeThreadHeads)
            .values({
              fixtureNamespace: options.fixtureNamespace,
              ownerUserId: value.principalId,
              threadId: value.threadId,
            })
            .onConflictDoNothing();
          const [head] = await transaction
            .select({ fence: privateRuntimeThreadHeads.fence })
            .from(privateRuntimeThreadHeads)
            .where(
              and(
                eq(
                  privateRuntimeThreadHeads.fixtureNamespace,
                  options.fixtureNamespace,
                ),
                eq(privateRuntimeThreadHeads.ownerUserId, value.principalId),
                eq(privateRuntimeThreadHeads.threadId, value.threadId),
              ),
            )
            .for("update")
            .limit(1);
          if (!head) return { status: "unavailable" };

          const [operation] = await transaction
            .insert(privateRuntimeOperations)
            .values({
              operationId: value.operationId,
              fixtureNamespace: options.fixtureNamespace,
              ownerUserId: value.principalId,
              threadId: value.threadId,
              sourceMessageId: run.sourceMessageId,
              operationKey: value.operationKey,
              requestDigest: value.requestDigest,
              runtimeRevision: value.runtimeRevision,
              policyRevision: value.policyRevision,
              epoch: capturedCounters.epoch!,
              triggerSeq: capturedCounters.triggerSeq!,
              triggerRevision: capturedCounters.triggerRevision!,
              triggerEligibilityRevision:
                capturedCounters.triggerEligibilityRevision!,
              readThroughSeq: capturedCounters.readThroughSeq!,
              membershipRevision: capturedCounters.membershipRevision!,
              eligibilityRevision: capturedCounters.eligibilityRevision!,
              authorityVersion: capturedCounters.authorityVersion!,
              correctionVersion: capturedCounters.correctionVersion!,
              safetyVersion: capturedCounters.safetyVersion!,
              contextModeVersion: capturedCounters.contextModeVersion!,
              contextSegmentId: trigger.contextSegmentId,
            })
            .returning();
          if (!operation) return { status: "unavailable" };

          return {
            status: "admitted",
            receipt: receiptFromOperation(operation),
          };
        });
      } catch (error) {
        if (error instanceof PrivateContextAuthorityReconciliationError) {
          return { status: "authority_changed" };
        }
        if (isUniqueViolation(error)) return { status: "conflict" };
        return { status: "unavailable" };
      }
    },

    async acquire(
      input: unknown,
    ): Promise<PrivateRuntimeExecutionAcquireResult> {
      const parsed = acquireInputSchema.safeParse(input);
      if (!optionsValid || !parsed.success) return { status: "invalid_input" };
      const value: AcquireInput = parsed.data;

      try {
        return await options.database.transaction(async (transaction) => {
          const scope = await lockThreadAndAuthorityUsing(
            transaction,
            value.principalId,
            value.threadId,
          );
          if (scope.status === "denied") return { status: "denied" };
          if (scope.status === "authority_changed") {
            return { status: "authority_changed" };
          }

          const locked = await lockOperationExecutionRowsUsing(
            transaction,
            value.principalId,
            value.threadId,
            value.operationId,
          );
          if (locked.status === "missing") return { status: "not_found" };
          if (locked.status === "head_missing") {
            return { status: "unavailable" };
          }
          const { operation, head, run } = locked;

          if (
            operation.state === "completed" ||
            operation.state === "cancelled" ||
            operation.state === "failed"
          ) {
            return { status: "terminal" };
          }
          if (operation.state === "reconciliation_required") {
            return { status: "reconciliation_required" };
          }

          const now = await databaseNowUsing(transaction);
          if (!now) return { status: "unavailable" };

          let model: Awaited<
            ReturnType<typeof loadPrivateContextAuthorityUsing>
          >;
          try {
            model = await currentModelUsing(
              transaction,
              value.principalId,
              value.threadId,
            );
          } catch (error) {
            if (error instanceof PrivateContextAuthorityReconciliationError) {
              return cancelOrReconcileChangedOperationUsing(
                transaction,
                operation,
                now,
              );
            }
            throw error;
          }

          if (
            !hasCurrentCapturedAuthority(operation, model) ||
            !pendingRunMatchesOperation(operation, run)
          ) {
            return cancelOrReconcileChangedOperationUsing(
              transaction,
              operation,
              now,
            );
          }

          if (operation.fence !== null && operation.fence !== head.fence) {
            return { status: "unavailable" };
          }

          if (operation.state === "queued") {
            const [occupied] = await transaction
              .select({ operationId: privateRuntimeOperations.operationId })
              .from(privateRuntimeOperations)
              .where(
                and(
                  eq(
                    privateRuntimeOperations.fixtureNamespace,
                    options.fixtureNamespace,
                  ),
                  eq(privateRuntimeOperations.ownerUserId, value.principalId),
                  eq(privateRuntimeOperations.threadId, value.threadId),
                  notInArray(privateRuntimeOperations.operationId, [
                    operation.operationId,
                  ]),
                  inArray(privateRuntimeOperations.state, [
                    "preparing",
                    "effect_pending",
                    "reconciliation_required",
                  ]),
                ),
              )
              .orderBy(
                asc(privateRuntimeOperations.triggerSeq),
                asc(privateRuntimeOperations.operationId),
              )
              .limit(1);
            if (occupied) {
              return {
                status: "queued",
                blockingOperationId: occupied.operationId,
              };
            }

            const [earlier] = await transaction
              .select({ operationId: privateRuntimeOperations.operationId })
              .from(privateRuntimeOperations)
              .where(
                and(
                  eq(
                    privateRuntimeOperations.fixtureNamespace,
                    options.fixtureNamespace,
                  ),
                  eq(privateRuntimeOperations.ownerUserId, value.principalId),
                  eq(privateRuntimeOperations.threadId, value.threadId),
                  lt(privateRuntimeOperations.triggerSeq, operation.triggerSeq),
                  notInArray(privateRuntimeOperations.state, [
                    "completed",
                    "cancelled",
                    "failed",
                  ]),
                ),
              )
              .orderBy(
                asc(privateRuntimeOperations.triggerSeq),
                asc(privateRuntimeOperations.operationId),
              )
              .limit(1);
            if (earlier) {
              return {
                status: "queued",
                blockingOperationId: earlier.operationId,
              };
            }
          }

          if (operation.state === "effect_pending") {
            if (!operation.leaseExpiresAt || !operation.fence) {
              return { status: "unavailable" };
            }
            if (operation.leaseExpiresAt.getTime() <= now.getTime()) {
              await transaction
                .update(privateRuntimeOperations)
                .set({ state: "reconciliation_required", updatedAt: now })
                .where(
                  and(
                    eq(
                      privateRuntimeOperations.fixtureNamespace,
                      options.fixtureNamespace,
                    ),
                    eq(privateRuntimeOperations.ownerUserId, value.principalId),
                    eq(privateRuntimeOperations.threadId, value.threadId),
                    eq(privateRuntimeOperations.operationId, value.operationId),
                    eq(privateRuntimeOperations.state, "effect_pending"),
                    eq(privateRuntimeOperations.fence, operation.fence),
                  ),
                );
              return { status: "reconciliation_required" };
            }
            return { status: "busy" };
          }

          if (operation.state !== "queued" && operation.state !== "preparing") {
            return { status: "unavailable" };
          }

          if (operation.state === "preparing") {
            if (
              operation.fence === null ||
              operation.workerId === null ||
              !operation.leaseExpiresAt ||
              operation.claimedRunStartedAt === null
            ) {
              return { status: "unavailable" };
            }
            if (operation.leaseExpiresAt.getTime() > now.getTime()) {
              if (operation.workerId !== value.workerId) {
                return { status: "busy" };
              }
              const turn = turnFromOperation(operation);
              if (!turn) return { status: "unavailable" };
              return {
                status: "replayed",
                turn,
                leaseExpiresAt: operation.leaseExpiresAt.toISOString(),
              };
            }
          }

          if (
            operation.state === "queued" &&
            (operation.fence !== null ||
              operation.workerId !== null ||
              operation.leaseExpiresAt !== null ||
              operation.claimedRunStartedAt !== null)
          ) {
            return { status: "unavailable" };
          }

          if (head.fence < 0n) return { status: "unavailable" };
          const nextFence = head.fence + 1n;
          const readThroughSeq =
            operation.state === "queued"
              ? maxCanonicalReadThroughSeq(model)
              : operation.readThroughSeq;
          if (
            readThroughSeq === undefined ||
            readThroughSeq < operation.readThroughSeq ||
            readThroughSeq < operation.triggerSeq
          ) {
            return { status: "unavailable" };
          }
          const claimedRunStartedAt =
            operation.state === "queued" ? now : operation.claimedRunStartedAt;
          if (!claimedRunStartedAt) return { status: "unavailable" };
          const leaseExpiresAt = new Date(
            now.getTime() + options.leaseDurationMs,
          );
          const candidate: PrivateRuntimeOperation = {
            ...operation,
            state: "preparing",
            fence: nextFence,
            readThroughSeq,
            workerId: value.workerId,
            leaseExpiresAt,
            claimedRunStartedAt,
            updatedAt: now,
          };
          const candidateTurn = turnFromOperation(candidate);
          if (!candidateTurn) return { status: "unavailable" };

          if (operation.state === "queued") {
            const [claimedRun] = await transaction
              .update(privateModelRuns)
              .set({ startedAt: now })
              .where(
                and(
                  eq(privateModelRuns.id, operation.operationId),
                  eq(
                    privateModelRuns.fixtureNamespace,
                    options.fixtureNamespace,
                  ),
                  eq(privateModelRuns.ownerUserId, value.principalId),
                  eq(privateModelRuns.threadId, value.threadId),
                  eq(
                    privateModelRuns.taskId,
                    privateConversationOperationAuthorityContract.taskId,
                  ),
                  eq(privateModelRuns.status, "withheld"),
                  eq(privateModelRuns.failureKind, "pending_execution"),
                  isNull(privateModelRuns.startedAt),
                  isNull(privateModelRuns.completedAt),
                ),
              )
              .returning({ id: privateModelRuns.id });
            if (!claimedRun) {
              await transaction
                .update(privateRuntimeOperations)
                .set({ state: "cancelled", updatedAt: now })
                .where(
                  and(
                    eq(
                      privateRuntimeOperations.fixtureNamespace,
                      options.fixtureNamespace,
                    ),
                    eq(privateRuntimeOperations.ownerUserId, value.principalId),
                    eq(privateRuntimeOperations.threadId, value.threadId),
                    eq(privateRuntimeOperations.operationId, value.operationId),
                    eq(privateRuntimeOperations.state, "queued"),
                    isNull(privateRuntimeOperations.fence),
                  ),
                );
              return { status: "authority_changed" };
            }
          }

          const [updatedHead] = await transaction
            .update(privateRuntimeThreadHeads)
            .set({ fence: nextFence })
            .where(
              and(
                eq(
                  privateRuntimeThreadHeads.fixtureNamespace,
                  options.fixtureNamespace,
                ),
                eq(privateRuntimeThreadHeads.ownerUserId, value.principalId),
                eq(privateRuntimeThreadHeads.threadId, value.threadId),
                eq(privateRuntimeThreadHeads.fence, head.fence),
              ),
            )
            .returning({ fence: privateRuntimeThreadHeads.fence });
          if (!updatedHead) throw acquireWriteConflict;

          const [updatedOperation] = await transaction
            .update(privateRuntimeOperations)
            .set({
              state: "preparing",
              fence: nextFence,
              readThroughSeq,
              workerId: value.workerId,
              leaseExpiresAt,
              claimedRunStartedAt,
              updatedAt: now,
            })
            .where(
              and(
                eq(
                  privateRuntimeOperations.fixtureNamespace,
                  options.fixtureNamespace,
                ),
                eq(privateRuntimeOperations.ownerUserId, value.principalId),
                eq(privateRuntimeOperations.threadId, value.threadId),
                eq(privateRuntimeOperations.operationId, value.operationId),
                eq(privateRuntimeOperations.state, operation.state),
                operation.fence === null
                  ? isNull(privateRuntimeOperations.fence)
                  : eq(privateRuntimeOperations.fence, operation.fence),
              ),
            )
            .returning();
          if (!updatedOperation) throw acquireWriteConflict;
          const turn = turnFromOperation(updatedOperation);
          if (!turn) throw acquireWriteConflict;

          return {
            status: "acquired",
            turn,
            leaseExpiresAt: updatedOperation.leaseExpiresAt!.toISOString(),
          };
        });
      } catch (error) {
        if (error === acquireWriteConflict) return { status: "unavailable" };
        return { status: "unavailable" };
      }
    },

    async readClaim(
      input: unknown,
    ): Promise<PrivateRuntimeExecutionReadClaimResult> {
      const parsed = readClaimInputSchema.safeParse(input);
      if (!optionsValid || !parsed.success) return { status: "invalid_input" };
      const value: ReadClaimInput = parsed.data;

      try {
        return await options.database.transaction(async (transaction) => {
          return readPrivateRuntimeExecutionClaimUsing(transaction, {
            fixtureNamespace: options.fixtureNamespace,
            principalId: value.principalId,
            turn: value.turn,
          });
        });
      } catch {
        return { status: "unavailable" };
      }
    },

    async stopOwnedPreparation(
      untrustedInput: unknown,
    ): Promise<PrivateRuntimeExecutionStopOwnedPreparationResult> {
      let parsed: ReturnType<typeof stopOwnedPreparationInputSchema.safeParse>;
      try {
        parsed = stopOwnedPreparationInputSchema.safeParse(
          structuredClone(untrustedInput),
        );
      } catch {
        return { status: "invalid_input" };
      }
      if (!optionsValid || !parsed.success) {
        return { status: "invalid_input" };
      }
      const value: StopOwnedPreparationInput = parsed.data;
      const { principalId, turn, workerId } = value;
      const operationId = turn.operationId;

      try {
        return await options.database.transaction(async (transaction) => {
          const registrationLookup = await loadRegistrationUsing(
            transaction,
            options.fixtureNamespace,
            operationId,
          );
          const scope = await lockThreadAndAuthorityUsing(
            transaction,
            principalId,
            turn.threadId,
          );
          if (scope.status === "denied") return { status: "denied" };
          if (scope.status !== "locked") return { status: "unavailable" };

          const locked = await lockOperationExecutionRowsUsing(
            transaction,
            principalId,
            turn.threadId,
            operationId,
          );
          if (locked.status === "missing") return { status: "not_found" };
          if (locked.status !== "locked" || !locked.run) {
            return { status: "unavailable" };
          }

          const { operation, head, run } = locked;
          if (
            registrationLookup.status === "unavailable" ||
            registrationLookup.status === "foreign_lane"
          ) {
            return { status: "unavailable" };
          }
          if (
            !hasValidExecutionFields(operation) ||
            operation.workerId !== workerId ||
            !sameTurnIdentity(operation, turn)
          ) {
            return { status: "denied" };
          }

          if (
            operation.state === "failed" &&
            failedRunMatchesOperation(operation, run) &&
            run.failureKind === "runtime_not_dispatched" &&
            run.inputManifestHash === null
          ) {
            const [publication] = await transaction
              .select({ receiptId: privateRuntimePublications.receiptId })
              .from(privateRuntimePublications)
              .where(
                and(
                  eq(
                    privateRuntimePublications.fixtureNamespace,
                    options.fixtureNamespace,
                  ),
                  eq(privateRuntimePublications.ownerUserId, principalId),
                  eq(privateRuntimePublications.threadId, turn.threadId),
                  eq(privateRuntimePublications.runId, operationId),
                ),
              )
              .limit(1);
            const [canonicalReply] = await transaction
              .select({ id: privateMessages.id })
              .from(privateMessages)
              .where(
                and(
                  eq(
                    privateMessages.fixtureNamespace,
                    options.fixtureNamespace,
                  ),
                  eq(privateMessages.ownerUserId, principalId),
                  eq(privateMessages.threadId, turn.threadId),
                  eq(privateMessages.modelRunId, operationId),
                  eq(privateMessages.authorType, "private_ai"),
                ),
              )
              .limit(1);
            if (publication || canonicalReply) {
              return { status: "unavailable" };
            }
            return {
              status: "replayed",
              operationId,
              failureKind: "runtime_not_dispatched",
            };
          }

          return finalizeZeroB1PreparationUsing({
            transaction,
            principalId,
            threadId: turn.threadId,
            operationId,
            operation,
            head,
            run,
            registrationLookup,
          });
        });
      } catch (error) {
        if (error === stopOwnedPreparationWriteConflict) {
          return { status: "unavailable" };
        }
        return { status: "unavailable" };
      }
    },

    async reconcileOperation(
      untrustedInput: PrivateRuntimeExecutionReconcileOperationInput,
    ): Promise<PrivateRuntimeExecutionReconcileOperationResult> {
      let parsed: ReturnType<typeof reconcileOperationInputSchema.safeParse>;
      try {
        parsed = reconcileOperationInputSchema.safeParse(
          structuredClone(untrustedInput),
        );
      } catch {
        return { status: "invalid_input" };
      }
      if (!optionsValid || !parsed.success) return { status: "invalid_input" };

      const { principalId, threadId, operationId, ownedContinuationStop } =
        parsed.data;
      try {
        return await options.database.transaction(async (transaction) => {
          const registrationLookup = await loadRegistrationUsing(
            transaction,
            options.fixtureNamespace,
            operationId,
          );
          const scope = await lockThreadAndAuthorityUsing(
            transaction,
            principalId,
            threadId,
          );
          if (scope.status === "denied") return { status: "denied" };
          if (scope.status !== "locked") return { status: "unavailable" };

          const locked = await lockOperationExecutionRowsUsing(
            transaction,
            principalId,
            threadId,
            operationId,
          );
          if (locked.status === "missing") {
            return { status: "not_found" };
          }
          if (locked.status !== "locked" || !locked.run) {
            return { status: "unavailable" };
          }
          const { operation, head, run } = locked;

          if (
            registrationLookup.status === "unavailable" ||
            registrationLookup.status === "foreign_lane"
          ) {
            return { status: "unavailable" };
          }

          if (
            ownedContinuationStop !== undefined &&
            (!hasValidExecutionFields(operation) ||
              operation.workerId !== ownedContinuationStop.workerId ||
              !sameTurnIdentity(operation, ownedContinuationStop.turn) ||
              ownedContinuationStop.turn.threadId !== threadId ||
              ownedContinuationStop.turn.operationId !== operationId)
          ) {
            return { status: "denied" };
          }
          const hasOwnedContinuationStop = ownedContinuationStop !== undefined;

          if (operation.state === "completed") {
            return {
              status: "terminal",
              state: operation.state,
            };
          }

          if (operation.state === "cancelled") {
            if (run?.failureKind === "context_revoked") {
              if (!contextRevokedRunMatchesOperation(operation, run)) {
                return { status: "unavailable" };
              }
              return {
                status: "replayed",
                operationId,
                failureKind: "context_revoked",
              };
            }
            return { status: "terminal", state: operation.state };
          }

          if (operation.state === "failed") {
            if (
              !failedRunMatchesOperation(operation, run) ||
              !isPrivateRuntimeExecutionFailureKind(run.failureKind)
            ) {
              return { status: "unavailable" };
            }
            return {
              status: "replayed",
              operationId,
              failureKind: run.failureKind,
            };
          }

          if (operation.state === "preparing") {
            if (
              !hasValidExecutionFields(operation) ||
              operation.fence !== head.fence ||
              !pendingRunMatchesOperation(operation, run) ||
              !run ||
              run.inputManifestHash !== null
            ) {
              return { status: "unavailable" };
            }
            const now = await databaseNowUsing(transaction);
            if (!now) return { status: "unavailable" };
            if (operation.leaseExpiresAt.getTime() > now.getTime()) {
              return { status: "not_ready" };
            }
            return finalizeZeroB1PreparationUsing({
              transaction,
              principalId,
              threadId,
              operationId,
              operation,
              head,
              run,
              registrationLookup,
            });
          }

          if (
            operation.state !== "effect_pending" &&
            operation.state !== "reconciliation_required"
          ) {
            return { status: "reconciliation_required" };
          }
          if (
            !hasValidExecutionFields(operation) ||
            operation.fence !== head.fence ||
            !pendingRunMatchesOperation(operation, run) ||
            run.inputManifestHash === null ||
            !/^[a-f0-9]{64}$/.test(run.inputManifestHash)
          ) {
            return { status: "unavailable" };
          }

          const now = await databaseNowUsing(transaction);
          if (!now) return { status: "unavailable" };

          let model: Awaited<
            ReturnType<typeof loadPrivateContextAuthorityUsing>
          >;
          try {
            model = await currentModelUsing(transaction, principalId, threadId);
          } catch (error) {
            if (error instanceof PrivateContextAuthorityReconciliationError) {
              return { status: "reconciliation_required" };
            }
            return { status: "unavailable" };
          }
          let capturedAuthorityIsCurrent = hasCurrentCapturedAuthority(
            operation,
            model,
          );
          const leaseIsLive =
            operation.leaseExpiresAt.getTime() > now.getTime();

          if (
            capturedAuthorityIsCurrent &&
            supportsPrivateRuntimePreferences(operation.runtimeRevision)
          ) {
            const freshPreferences =
              await loadPrivateRuntimeEffectivePreferenceProjectionUsing(
                transaction,
                options.fixtureNamespace,
                principalId,
                threadId,
                operation.epoch.toString(),
              );
            if (freshPreferences.status === "authority_changed") {
              capturedAuthorityIsCurrent = false;
            } else if (freshPreferences.status !== "allowed") {
              return { status: "unavailable" };
            } else {
              const dependencyBinding =
                await captureOrMatchPrivateRuntimePreferenceDependenciesUsing(
                  transaction,
                  {
                    fixtureNamespace: options.fixtureNamespace,
                    ownerUserId: principalId,
                    threadId,
                    operationId,
                    startedAt: run.startedAt,
                    capture: false,
                    dependencies: freshPreferences.dependencies,
                  },
                );
              if (dependencyBinding.status === "unavailable") {
                return { status: "unavailable" };
              }
              if (dependencyBinding.status === "changed") {
                capturedAuthorityIsCurrent = false;
              }
            }
          }

          if (
            capturedAuthorityIsCurrent &&
            supportsPrivateRuntimeMemory(operation.runtimeRevision)
          ) {
            const capturedMemory = await readPrivateRuntimeCapturedMemoryUsing(
              transaction,
              {
                fixtureNamespace: options.fixtureNamespace,
                ownerUserId: principalId,
                threadId,
                operationId,
                startedAt: run?.startedAt ?? null,
              },
            );
            if (capturedMemory.status !== "available") {
              return { status: "unavailable" };
            }

            const memoryCheck = await checkPrivateRuntimeMemoryProjectionUsing(
              transaction,
              {
                fixtureNamespace: options.fixtureNamespace,
                ownerUserId: principalId,
                threadId,
                expectedContinuityEpoch: operation.epoch.toString(),
                memoryProjections: capturedMemory.memoryProjections,
                lockSources: true,
              },
            );
            if (memoryCheck.status === "changed") {
              capturedAuthorityIsCurrent = false;
            } else if (memoryCheck.status !== "current") {
              return { status: "unavailable" };
            }
          }

          if (registrationLookup.status !== "found") {
            return { status: "unavailable" };
          }
          const registration = registrationLookup.receipt;
          if (
            registration.operationId !== operation.operationId ||
            registration.runtimeRevision !== operation.runtimeRevision ||
            registration.scopeKeyDigest !==
              privateRuntimeProviderScopeKeyDigest({
                fixtureNamespace: options.fixtureNamespace,
                principalId,
                threadId,
                epoch: operation.epoch.toString(),
              })
          ) {
            return { status: "unavailable" };
          }

          const [tailNode] = await transaction
            .select({ nodeId: providerRuntimeNodeBindings.nodeId })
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
          if (!tailNode) return { status: "unavailable" };

          const nodeLookup = await loadConversationRuntimeNodeUsing(
            transaction,
            options.fixtureNamespace,
            registration,
            tailNode.nodeId,
          );
          if (nodeLookup.status !== "found") {
            return { status: "unavailable" };
          }
          const tailNodeReceipt = nodeLookup.node;
          const attemptLookup = await readConversationRuntimeAttemptUsing(
            transaction,
            {
              fixtureNamespace: options.fixtureNamespace,
              operationId,
              nodeId: tailNode.nodeId,
            },
          );
          if (attemptLookup.status === "unavailable") {
            return { status: "unavailable" };
          }
          let failureKind: PrivateRuntimeExecutionFailureKind | null = null;
          if (attemptLookup.status === "found") {
            const attempt = attemptLookup.receipt;
            const firstTerminal = attempt.firstTerminal;
            if (
              attempt.admission.operationId !== operationId ||
              attempt.admission.graphId !== registration.graphId ||
              attempt.admission.nodeId !== tailNode.nodeId ||
              attempt.admission.ordinal !== tailNodeReceipt.ordinal ||
              attempt.admission.snapshotId !== tailNodeReceipt.snapshotId ||
              attempt.admission.purpose !== tailNodeReceipt.purpose
            ) {
              return { status: "unavailable" };
            }

            if (!capturedAuthorityIsCurrent) {
              const hasLegalPendingPosture =
                firstTerminal === null &&
                attempt.nativeState.providerOutcome === "dispatched" &&
                attempt.nativeState.validationOutcome === "pending";
              const hasLegalTerminalPosture =
                firstTerminal !== null &&
                ((attempt.nativeState.providerOutcome === "runtime_known" &&
                  (attempt.nativeState.validationOutcome === "validated" ||
                    attempt.nativeState.validationOutcome === "rejected")) ||
                  (attempt.nativeState.providerOutcome === "delivery_unknown" &&
                    attempt.nativeState.validationOutcome === "rejected"));
              if (
                attempt.nativeState.publicationOutcome !== "withheld" ||
                attempt.publicationBinding !== null ||
                (!hasLegalPendingPosture && !hasLegalTerminalPosture)
              ) {
                return { status: "unavailable" };
              }
            } else if (firstTerminal === null) {
              if (
                attempt.nativeState.providerOutcome !== "dispatched" ||
                attempt.nativeState.validationOutcome !== "pending" ||
                attempt.nativeState.publicationOutcome !== "withheld" ||
                attempt.publicationBinding !== null
              ) {
                return { status: "unavailable" };
              }
              if (leaseIsLive) return { status: "not_ready" };
              const [publication] = await transaction
                .select({ receiptId: privateRuntimePublications.receiptId })
                .from(privateRuntimePublications)
                .where(
                  and(
                    eq(
                      privateRuntimePublications.fixtureNamespace,
                      options.fixtureNamespace,
                    ),
                    eq(privateRuntimePublications.ownerUserId, principalId),
                    eq(privateRuntimePublications.threadId, threadId),
                    eq(privateRuntimePublications.runId, operationId),
                  ),
                )
                .limit(1);
              const [canonicalReply] = await transaction
                .select({ id: privateMessages.id })
                .from(privateMessages)
                .where(
                  and(
                    eq(
                      privateMessages.fixtureNamespace,
                      options.fixtureNamespace,
                    ),
                    eq(privateMessages.ownerUserId, principalId),
                    eq(privateMessages.threadId, threadId),
                    eq(privateMessages.modelRunId, operationId),
                    eq(privateMessages.authorType, "private_ai"),
                  ),
                )
                .limit(1);
              if (publication || canonicalReply) {
                return { status: "unavailable" };
              }
              return {
                status: "attempt_recovery_required",
                operationId,
                nodeId: tailNode.nodeId,
                attemptId: attempt.admission.attemptId,
                admissionEventDigest: attempt.eventDigest,
              };
            }

            if (capturedAuthorityIsCurrent && firstTerminal !== null) {
              const isDurableUnknownTerminal =
                (firstTerminal.payload.source === "provider" &&
                  firstTerminal.payload.outcomeKind === "outcome_unknown") ||
                (firstTerminal.payload.source === "recovery" &&
                  firstTerminal.payload.reason === "recovery_without_result");
              if (isDurableUnknownTerminal) {
                if (
                  firstTerminal.sequence !== 1 ||
                  firstTerminal.kind !== "result" ||
                  firstTerminal.payload.operationId !== operationId ||
                  firstTerminal.payload.graphId !== registration.graphId ||
                  firstTerminal.payload.nodeId !== tailNode.nodeId ||
                  firstTerminal.payload.attemptId !==
                    attempt.admission.attemptId
                ) {
                  return { status: "unavailable" };
                }
                if (
                  attempt.nativeState.providerOutcome !== "delivery_unknown" ||
                  attempt.nativeState.validationOutcome !== "rejected" ||
                  attempt.nativeState.publicationOutcome !== "withheld" ||
                  attempt.publicationBinding !== null
                ) {
                  return { status: "unavailable" };
                }
                failureKind = "delivery_unknown";
              } else if (
                firstTerminal.payload.source === "provider" &&
                (firstTerminal.payload.outcomeKind === "failed_known" ||
                  firstTerminal.payload.outcomeKind === "not_sent")
              ) {
                if (
                  firstTerminal.sequence !== 1 ||
                  firstTerminal.kind !== "result" ||
                  firstTerminal.payload.operationId !== operationId ||
                  firstTerminal.payload.graphId !== registration.graphId ||
                  firstTerminal.payload.nodeId !== tailNode.nodeId ||
                  firstTerminal.payload.attemptId !==
                    attempt.admission.attemptId
                ) {
                  return { status: "unavailable" };
                }
                if (
                  attempt.nativeState.providerOutcome !== "runtime_known" ||
                  attempt.nativeState.validationOutcome !== "rejected" ||
                  attempt.nativeState.publicationOutcome !== "withheld" ||
                  attempt.publicationBinding !== null
                ) {
                  return { status: "unavailable" };
                }
                failureKind = "provider_attempt_terminal";
              } else if (
                firstTerminal.payload.source === "provider" &&
                firstTerminal.payload.outcomeKind === "tool_continuation"
              ) {
                if (
                  tailNodeReceipt.binding.requestKind !== "conversation" ||
                  (tailNodeReceipt.purpose !== "reply" &&
                    tailNodeReceipt.purpose !== "tool_continuation")
                ) {
                  return { status: "reconciliation_required" };
                }
                if (
                  firstTerminal.sequence !== 1 ||
                  firstTerminal.kind !== "result" ||
                  firstTerminal.payload.operationId !== operationId ||
                  firstTerminal.payload.graphId !== registration.graphId ||
                  firstTerminal.payload.nodeId !== tailNode.nodeId ||
                  firstTerminal.payload.attemptId !==
                    attempt.admission.attemptId
                ) {
                  return { status: "reconciliation_required" };
                }
                if (
                  attempt.nativeState.providerOutcome !== "runtime_known" ||
                  attempt.nativeState.validationOutcome !== "validated" ||
                  attempt.nativeState.publicationOutcome !== "withheld" ||
                  attempt.publicationBinding !== null
                ) {
                  return { status: "unavailable" };
                }
                failureKind = "runtime_interrupted";
              } else if (
                firstTerminal.payload.source === "provider" &&
                firstTerminal.payload.outcomeKind === "safety_signal"
              ) {
                if (
                  tailNodeReceipt.binding.requestKind !== "conversation" ||
                  (tailNodeReceipt.purpose !== "reply" &&
                    tailNodeReceipt.purpose !== "tool_continuation") ||
                  !isPrivateProductOutputFormat(
                    tailNodeReceipt.profile.profile.modelProfile.responseFormat,
                  )
                ) {
                  return { status: "reconciliation_required" };
                }
                if (
                  firstTerminal.sequence !== 1 ||
                  firstTerminal.kind !== "result" ||
                  firstTerminal.payload.operationId !== operationId ||
                  firstTerminal.payload.graphId !== registration.graphId ||
                  firstTerminal.payload.nodeId !== tailNode.nodeId ||
                  firstTerminal.payload.attemptId !==
                    attempt.admission.attemptId ||
                  firstTerminal.payload.observation.purpose !==
                    tailNodeReceipt.purpose ||
                  firstTerminal.payload.reason !== null
                ) {
                  return { status: "reconciliation_required" };
                }
                if (
                  attempt.nativeState.providerOutcome !== "runtime_known" ||
                  attempt.nativeState.validationOutcome !== "validated" ||
                  attempt.nativeState.publicationOutcome !== "withheld" ||
                  attempt.publicationBinding !== null
                ) {
                  return { status: "unavailable" };
                }
                failureKind = "safety_signal";
              } else if (
                tailNodeReceipt.purpose === "compaction" &&
                tailNodeReceipt.binding.requestKind === "summary"
              ) {
                if (
                  firstTerminal?.payload.source !== "provider" ||
                  firstTerminal.payload.operationId !== operationId ||
                  firstTerminal.payload.graphId !== registration.graphId ||
                  firstTerminal.payload.nodeId !== tailNode.nodeId ||
                  firstTerminal.payload.attemptId !==
                    attempt.admission.attemptId
                ) {
                  return { status: "reconciliation_required" };
                }
                if (
                  firstTerminal.sequence !== 1 ||
                  firstTerminal.kind !== "result" ||
                  firstTerminal.payload.outcomeKind !== "summary"
                ) {
                  return { status: "reconciliation_required" };
                }
                if (
                  attempt.nativeState.providerOutcome !== "runtime_known" ||
                  attempt.nativeState.validationOutcome !== "validated" ||
                  attempt.nativeState.publicationOutcome !== "withheld" ||
                  attempt.publicationBinding !== null
                ) {
                  return { status: "unavailable" };
                }
                failureKind = "runtime_interrupted";
              } else {
                if (
                  tailNodeReceipt.binding.requestKind !== "conversation" ||
                  (tailNodeReceipt.purpose !== "reply" &&
                    tailNodeReceipt.purpose !== "tool_continuation")
                ) {
                  return { status: "reconciliation_required" };
                }
                if (
                  firstTerminal?.payload.source !== "provider" ||
                  firstTerminal.payload.operationId !== operationId ||
                  firstTerminal.payload.graphId !== registration.graphId ||
                  firstTerminal.payload.nodeId !== tailNode.nodeId ||
                  firstTerminal.payload.attemptId !==
                    attempt.admission.attemptId
                ) {
                  return { status: "reconciliation_required" };
                }
                if (
                  firstTerminal.sequence !== 1 ||
                  firstTerminal.kind !== "result" ||
                  firstTerminal.payload.outcomeKind !== "reply"
                ) {
                  return { status: "reconciliation_required" };
                }
                if (
                  attempt.nativeState.providerOutcome !== "runtime_known" ||
                  attempt.nativeState.validationOutcome !== "validated" ||
                  attempt.nativeState.publicationOutcome !== "withheld" ||
                  attempt.publicationBinding !== null
                ) {
                  return { status: "unavailable" };
                }
                failureKind = "runtime_candidate_unavailable";
              }
              if (
                leaseIsLive &&
                failureKind !== "provider_attempt_terminal" &&
                failureKind !== "safety_signal" &&
                !(
                  hasOwnedContinuationStop &&
                  failureKind === "runtime_interrupted"
                )
              ) {
                return { status: "not_ready" };
              }
            }
          } else if (attemptLookup.status === "not_found") {
            if (
              capturedAuthorityIsCurrent &&
              leaseIsLive &&
              !hasOwnedContinuationStop
            ) {
              return { status: "not_ready" };
            }
            const predecessorOutcome =
              tailNodeReceipt.allowedPredecessorOutcome;
            const hasLegalTailForPredecessor =
              (predecessorOutcome === "ecr_summary" &&
                (((tailNodeReceipt.purpose === "reply" ||
                  tailNodeReceipt.purpose === "tool_continuation") &&
                  tailNodeReceipt.binding.requestKind === "conversation") ||
                  (tailNodeReceipt.purpose === "compaction" &&
                    tailNodeReceipt.binding.requestKind === "summary"))) ||
              (predecessorOutcome === "ecr_tool_continuation" &&
                ((tailNodeReceipt.purpose === "tool_continuation" &&
                  tailNodeReceipt.binding.requestKind === "conversation") ||
                  (tailNodeReceipt.purpose === "compaction" &&
                    tailNodeReceipt.binding.requestKind === "summary")));
            if (
              tailNodeReceipt.predecessorNodeId === null ||
              tailNodeReceipt.ordinal <= 1 ||
              !hasLegalTailForPredecessor
            ) {
              return { status: "reconciliation_required" };
            }
            const predecessorLookup = await loadConversationRuntimeNodeUsing(
              transaction,
              options.fixtureNamespace,
              registration,
              tailNodeReceipt.predecessorNodeId,
            );
            if (predecessorLookup.status !== "found") {
              return { status: "unavailable" };
            }
            const predecessorNode = predecessorLookup.node;
            if (
              tailNodeReceipt.predecessorNodeId !== predecessorNode.nodeId ||
              predecessorNode.ordinal + 1 !== tailNodeReceipt.ordinal ||
              (predecessorOutcome === "ecr_summary" &&
                (predecessorNode.purpose !== "compaction" ||
                  predecessorNode.binding.requestKind !== "summary")) ||
              (predecessorOutcome === "ecr_tool_continuation" &&
                !(
                  (predecessorNode.purpose === "reply" ||
                    predecessorNode.purpose === "tool_continuation") &&
                  predecessorNode.binding.requestKind === "conversation"
                ))
            ) {
              return { status: "unavailable" };
            }
            const predecessorAttemptLookup =
              await readConversationRuntimeAttemptUsing(transaction, {
                fixtureNamespace: options.fixtureNamespace,
                operationId,
                nodeId: predecessorNode.nodeId,
              });
            if (predecessorAttemptLookup.status !== "found") {
              return { status: "unavailable" };
            }
            const predecessorAttempt = predecessorAttemptLookup.receipt;
            if (
              predecessorAttempt.admission.operationId !== operationId ||
              predecessorAttempt.admission.graphId !== registration.graphId ||
              predecessorAttempt.admission.nodeId !== predecessorNode.nodeId ||
              predecessorAttempt.admission.ordinal !==
                predecessorNode.ordinal ||
              predecessorAttempt.admission.snapshotId !==
                predecessorNode.snapshotId ||
              predecessorAttempt.admission.purpose !== predecessorNode.purpose
            ) {
              return { status: "unavailable" };
            }
            const firstTerminal = predecessorAttempt.firstTerminal;
            if (
              firstTerminal?.payload.source !== "provider" ||
              firstTerminal.payload.operationId !== operationId ||
              firstTerminal.payload.graphId !== registration.graphId ||
              firstTerminal.payload.nodeId !== predecessorNode.nodeId ||
              firstTerminal.payload.attemptId !==
                predecessorAttempt.admission.attemptId ||
              firstTerminal.sequence !== 1 ||
              firstTerminal.kind !== "result" ||
              firstTerminal.payload.outcomeKind !==
                (predecessorOutcome === "ecr_summary"
                  ? "summary"
                  : "tool_continuation")
            ) {
              return { status: "reconciliation_required" };
            }
            if (
              predecessorAttempt.nativeState.providerOutcome !==
                "runtime_known" ||
              predecessorAttempt.nativeState.validationOutcome !==
                "validated" ||
              predecessorAttempt.nativeState.publicationOutcome !==
                "withheld" ||
              predecessorAttempt.publicationBinding !== null
            ) {
              return { status: "unavailable" };
            }
            if (capturedAuthorityIsCurrent) {
              failureKind = "runtime_interrupted";
            }
          } else {
            return { status: "unavailable" };
          }

          const [publication] = await transaction
            .select({ receiptId: privateRuntimePublications.receiptId })
            .from(privateRuntimePublications)
            .where(
              and(
                eq(
                  privateRuntimePublications.fixtureNamespace,
                  options.fixtureNamespace,
                ),
                eq(privateRuntimePublications.ownerUserId, principalId),
                eq(privateRuntimePublications.threadId, threadId),
                eq(privateRuntimePublications.runId, operationId),
              ),
            )
            .limit(1);
          const [canonicalReply] = await transaction
            .select({ id: privateMessages.id })
            .from(privateMessages)
            .where(
              and(
                eq(privateMessages.fixtureNamespace, options.fixtureNamespace),
                eq(privateMessages.ownerUserId, principalId),
                eq(privateMessages.threadId, threadId),
                eq(privateMessages.modelRunId, operationId),
                eq(privateMessages.authorType, "private_ai"),
              ),
            )
            .limit(1);
          if (publication || canonicalReply) {
            return { status: "unavailable" };
          }

          let terminalFailureKind: PrivateRuntimeExecutionReconcileFailureKind;
          if (capturedAuthorityIsCurrent) {
            if (failureKind === null) return { status: "unavailable" };
            terminalFailureKind = failureKind;
          } else {
            terminalFailureKind = "context_revoked";
          }

          const nextFence = head.fence + 1n;
          const [updatedHead] = await transaction
            .update(privateRuntimeThreadHeads)
            .set({ fence: nextFence })
            .where(
              and(
                eq(
                  privateRuntimeThreadHeads.fixtureNamespace,
                  options.fixtureNamespace,
                ),
                eq(privateRuntimeThreadHeads.ownerUserId, principalId),
                eq(privateRuntimeThreadHeads.threadId, threadId),
                eq(privateRuntimeThreadHeads.fence, head.fence),
              ),
            )
            .returning({ fence: privateRuntimeThreadHeads.fence });
          if (updatedHead?.fence !== nextFence) throw recoverWriteConflict;

          const [updatedOperation] = await transaction
            .update(privateRuntimeOperations)
            .set({
              state: capturedAuthorityIsCurrent ? "failed" : "cancelled",
              updatedAt: now,
            })
            .where(
              and(
                eq(
                  privateRuntimeOperations.fixtureNamespace,
                  options.fixtureNamespace,
                ),
                eq(privateRuntimeOperations.ownerUserId, principalId),
                eq(privateRuntimeOperations.threadId, threadId),
                eq(privateRuntimeOperations.operationId, operationId),
                eq(privateRuntimeOperations.state, operation.state),
                eq(privateRuntimeOperations.fence, operation.fence),
                eq(privateRuntimeOperations.workerId, operation.workerId),
                eq(
                  privateRuntimeOperations.leaseExpiresAt,
                  operation.leaseExpiresAt,
                ),
                eq(
                  privateRuntimeOperations.claimedRunStartedAt,
                  operation.claimedRunStartedAt,
                ),
              ),
            )
            .returning({ operationId: privateRuntimeOperations.operationId });
          if (updatedOperation?.operationId !== operationId) {
            throw recoverWriteConflict;
          }

          const [updatedRun] = await transaction
            .update(privateModelRuns)
            .set({
              status: "withheld",
              failureKind: terminalFailureKind,
              completedAt: now,
            })
            .where(
              and(
                eq(privateModelRuns.fixtureNamespace, options.fixtureNamespace),
                eq(privateModelRuns.ownerUserId, principalId),
                eq(privateModelRuns.threadId, threadId),
                eq(privateModelRuns.id, operationId),
                eq(privateModelRuns.sourceMessageId, operation.sourceMessageId),
                eq(privateModelRuns.inputManifestHash, run.inputManifestHash),
                eq(
                  privateModelRuns.taskId,
                  privateConversationOperationAuthorityContract.taskId,
                ),
                eq(privateModelRuns.status, "withheld"),
                eq(privateModelRuns.failureKind, "pending_execution"),
                eq(privateModelRuns.startedAt, operation.claimedRunStartedAt),
                isNull(privateModelRuns.completedAt),
              ),
            )
            .returning({ id: privateModelRuns.id });
          if (updatedRun?.id !== operationId) throw recoverWriteConflict;

          return {
            status: "finalized",
            operationId,
            failureKind: terminalFailureKind,
          };
        });
      } catch (error) {
        if (error === recoverWriteConflict) return { status: "unavailable" };
        return { status: "unavailable" };
      }
    },
  });
}
