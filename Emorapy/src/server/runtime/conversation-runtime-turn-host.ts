import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

import { z } from "zod";

import { ConversationRuntimeAttemptBoundaryError } from "@/server/ai/conversation-runtime/attempt-boundary";
import {
  assembleConversationContext,
  prepareConversationContinuation,
  type ConversationContextAssemblerInput,
  type ConversationContextCountInput,
} from "@/server/ai/conversation-runtime/conversation-context-assembler";
import {
  previewOpenClawCompaction,
  runOpenClawCompaction,
  type OpenClawCompactionAttemptInput,
  type OpenClawCompactionPreviewPhase,
} from "@/server/ai/conversation-runtime/openclaw-compaction-bridge";
import { createFreshConversationContextCountInput } from "@/server/ai/conversation-runtime/fresh-context-count";
import {
  planConversationCompaction,
  planEarlierConversationCompaction,
} from "@/server/ai/conversation-runtime/openclaw-compaction-planner";
import {
  conversationRuntimeCountEvidenceSchema,
  type ConversationRuntimeAuthorizeIdentity,
  type ConversationRuntimeAttemptFinishResult,
  type ConversationRuntimeCountEvidence,
} from "@/server/ai/conversation-runtime/contracts/attempt-admission";
import type {
  ConversationRuntimeBeginDispatchInput,
  ConversationRuntimeModelBudgetReservationBinding,
  ConversationRuntimeTransaction,
} from "@/server/runtime/conversation-runtime-authority-port";
import {
  conversationRuntimeCheckpointSummaryDigest,
  type ConversationRuntimeCompactionSource,
} from "@/server/ai/conversation-runtime/contracts/compaction";
import {
  conversationPolicySchema,
  type ContextSnapshot,
  type ConversationPolicy,
  type ScopeProjection,
} from "@/server/ai/conversation-runtime/contracts/context";
import { type ConversationProviderOutcome } from "@/server/ai/conversation-runtime/contracts/outcome";
import type {
  ReadSourceArguments,
  PersonalTodoToolResult,
  ScopedReadServerContext,
  ScopedReadTools,
  SearchHistoryArguments,
  ToolResult,
} from "@/server/ai/conversation-runtime/contracts/read-tools";
import type { TurnIdentity } from "@/server/ai/conversation-runtime/contracts/turn";
import {
  createScopedConversationReadTools,
  type ScopedConversationReadToolLimits,
} from "@/server/ai/conversation-runtime/scoped-read-tools";
import {
  conversationRuntimeAuthorizationSchema,
  conversationRuntimeReservationSchema,
  conversationRuntimeRunPolicySchema,
  conversationRuntimeWorstCaseSchema,
  type ConversationRuntimeRunPolicy,
  type ConversationRuntimeOperationRegistrationInput,
} from "@/server/ai/conversation-runtime/contracts/operation-registration";
import { runOpenClawConversationTurn } from "@/server/ai/conversation-runtime/openclaw-loop-bridge";
import type { OpenClawCompactionPromptFormat } from "@/server/ai/conversation-runtime/openclaw-compaction-bridge";
import type { ConversationCompactionRetention } from "@/server/ai/conversation-runtime/openclaw-compaction-planner";
import {
  executeOpenAISummary,
  type ConversationRuntimeAttemptInput,
  type OpenAISummaryProviderOutcome,
} from "@/server/ai/conversation-runtime/openai-provider";
import {
  captureCompletedToolFrame,
  createCompactedConversationRequestPreview,
  type CompletedToolFrame,
  type ProviderRequestPreview,
} from "@/server/ai/conversation-runtime/openai-conversation-replay";
import {
  conversationRuntimeNodeRegistrationReceiptSchema,
  type ConversationRuntimeNodeRegistrationReceipt,
} from "@/server/ai/conversation-runtime/contracts/node-registration";
import {
  type FrozenConversationRuntimeProviderProfile,
  freezeConversationRuntimeProviderProfile,
  frozenConversationRuntimeProviderProfileSchema,
} from "@/server/ai/conversation-runtime/provider-request-binding";
import type { HardenedOpenAIResponsesRawBoundary } from "@/server/ai/openai/hardened-openai-responses-boundary";
import {
  parseRuntimeBudgetEnvironment,
  type RuntimeBudgetEnvironment,
} from "@/server/config/runtime-budget-environment";
import type { EmorapyDatabase } from "@/server/data/database";
import type {
  ConversationRuntimeExecutionReceipt,
  ConversationRuntimeExecutionReconcileOperationInput,
  ConversationRuntimeExecutionReconcileOperationResult,
  ConversationRuntimeExecutionPort,
} from "@/server/runtime/conversation-runtime-execution-port";
import type {
  ConversationRuntimeCaseBriefCapture,
  ConversationRuntimeContextLoadResult,
  ConversationRuntimeContextPort,
} from "@/server/runtime/conversation-runtime-context-port";
import type { ConversationRuntimeCheckpointPort } from "@/server/runtime/conversation-runtime-checkpoint-port";
import type {
  ConversationRuntimeAuthorityPort,
  ConversationRuntimeAuthorityPortResult,
} from "@/server/runtime/conversation-runtime-authority-port";
import type {
  ConversationRuntimePublicationIdentity,
  ConversationRuntimePublicationPort,
} from "@/server/runtime/conversation-runtime-publication-port";
import { createConversationRuntimeOperationService } from "@/server/runtime/conversation-runtime-operation-service";
import { createConversationRuntimeNodeService } from "@/server/runtime/conversation-runtime-node-service";
import { createModelBudgetRepository } from "@/server/runtime-budget/model-budget-repository";
import type { ConversationRuntimeReplyUsageDispatchPort } from "@/server/runtime/conversation-runtime-reply-usage-reservation";
import {
  conversationRuntimeOutcomeMatchesFirstTerminal,
  createConversationRuntimeAttemptService,
} from "@/server/runtime/conversation-runtime-attempt-service";

const identifierSchema = z
  .string()
  .min(1)
  .refine((value) => value.trim().length > 0);
const digestSchema = z.string().regex(/^[a-f0-9]{64}$/);
const positiveSafeIntegerSchema = z
  .number()
  .int()
  .positive()
  .refine(Number.isSafeInteger);
const toolLimitsSchema = z
  .object({
    scanPageSources: positiveSafeIntegerSchema,
    maxSearchResults: positiveSafeIntegerSchema,
    excerptCodePoints: positiveSafeIntegerSchema,
    readPageCodePoints: positiveSafeIntegerSchema,
    maxQueryCodePoints: positiveSafeIntegerSchema,
    maxCursorBytes: positiveSafeIntegerSchema,
  })
  .strict();

const admissionInputSchema = z
  .object({
    principalId: z.uuid(),
    threadId: z.uuid(),
    operationId: z.uuid(),
    operationKey: identifierSchema,
    requestDigest: digestSchema,
    runtimeRevision: identifierSchema,
    policyRevision: identifierSchema,
    expectedEpoch: positiveSafeIntegerSchema,
  })
  .strict();

const runInputSchema = z
  .object({
    admission: admissionInputSchema,
    workerId: identifierSchema,
    safetyIdentifier: identifierSchema,
  })
  .strict();

const providerPlanSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("unavailable") }).strict(),
  z
    .object({
      status: z.literal("ready"),
      authorization: conversationRuntimeAuthorizationSchema,
      runPolicy: conversationRuntimeRunPolicySchema,
      reservation: conversationRuntimeReservationSchema,
      worstCase: conversationRuntimeWorstCaseSchema,
      availability: z
        .object({ gateId: z.uuid(), revision: positiveSafeIntegerSchema })
        .strict(),
      semantic: z
        .object({ breakerId: z.uuid(), revision: positiveSafeIntegerSchema })
        .strict(),
    })
    .strict(),
]);

const continuationPlanSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("unavailable") }).strict(),
  z
    .object({
      status: z.literal("ready"),
      worstCase: conversationRuntimeWorstCaseSchema,
      availability: z
        .object({ gateId: z.uuid(), revision: positiveSafeIntegerSchema })
        .strict(),
      semantic: z
        .object({ breakerId: z.uuid(), revision: positiveSafeIntegerSchema })
        .strict(),
    })
    .strict(),
]);

const compactionOptionsSchema = z
  .object({
    summaryProfile: frozenConversationRuntimeProviderProfileSchema,
    budgetProfile: z
      .object({
        revision: identifierSchema,
        modelProfileRevision: identifierSchema,
        window: positiveSafeIntegerSchema,
        maxInputTokens: positiveSafeIntegerSchema,
        outputReserve: positiveSafeIntegerSchema,
        safetyMargin: z
          .number()
          .int()
          .nonnegative()
          .refine(Number.isSafeInteger),
        compactionTriggerTokens: positiveSafeIntegerSchema,
      })
      .strict(),
    retention: z
      .object({
        revision: identifierSchema,
        reserveTokens: positiveSafeIntegerSchema,
        keepRecentTokens: z
          .number()
          .int()
          .nonnegative()
          .refine(Number.isSafeInteger),
      })
      .strict(),
    promptFormat: z
      .object({
        revision: identifierSchema,
        historyInstructions: identifierSchema,
        turnPrefixInstructions: identifierSchema,
      })
      .strict(),
    maxPasses: positiveSafeIntegerSchema,
  })
  .strict();

const coreConfigSchema = z
  .object({
    policy: conversationPolicySchema,
    providerProfile: frozenConversationRuntimeProviderProfileSchema,
    compaction: compactionOptionsSchema,
    tools: z
      .object({
        limits: toolLimitsSchema,
        maxToolCalls: positiveSafeIntegerSchema,
      })
      .strict(),
  })
  .strict();

type AdmissionInput = z.infer<typeof admissionInputSchema>;
type RunInput = z.infer<typeof runInputSchema>;
type CoreConfig = z.infer<typeof coreConfigSchema> & {
  runtimeRevision: string;
};
type ReadyProviderPlan = Extract<
  z.infer<typeof providerPlanSchema>,
  { status: "ready" }
>;
type IssuedDispatch = Extract<
  Awaited<
    ReturnType<
      ReturnType<
        typeof createConversationRuntimeAttemptService
      >["beginDispatch"]
    >
  >,
  { status: "issued" }
>;
type DispatchFinishSuccess = Extract<
  ConversationRuntimeAttemptFinishResult,
  { status: "recorded" | "replayed" }
>;
type HostNode = ConversationRuntimeNodeRegistrationReceipt;
type RegistrationWithReceipt = Extract<
  Awaited<
    ReturnType<
      ReturnType<typeof createConversationRuntimeOperationService>["register"]
    >
  >,
  { status: "registered" | "replayed" }
>;
type RegisteredOperation = Omit<RegistrationWithReceipt, "status"> & {
  status: "registered";
};
type DispatchHandle = {
  dispatch: IssuedDispatch;
  node: HostNode;
  snapshot: ContextSnapshot;
  scope: ScopeProjection;
  countEvidence: ConversationRuntimeCountEvidence;
  consumed: boolean;
  finish: DispatchFinishSuccess | null;
  outcome: ConversationProviderOutcome | null;
};
type NotCompletedStage =
  | "input"
  | "admission"
  | "recovery"
  | "claim"
  | "context"
  | "policy"
  | "registration"
  | "dispatch"
  | "loop"
  | "publication";

export type ConversationRuntimeTurnHostProviderPlan = ReadyProviderPlan;

export type ConversationRuntimeTurnHostPrepareProviderPlan = (
  input: Readonly<{
    turn: TurnIdentity;
    leaseExpiresAt: string;
    purpose: "reply" | "compaction";
    requestKind: "conversation" | "summary";
    profile: FrozenConversationRuntimeProviderProfile;
    maxOutputTokens: number;
    countEvidence: ConversationRuntimeCountEvidence;
  }>,
) =>
  | Readonly<{ status: "unavailable" }>
  | ConversationRuntimeTurnHostProviderPlan
  | Promise<
      | Readonly<{ status: "unavailable" }>
      | ConversationRuntimeTurnHostProviderPlan
    >;

export type ConversationRuntimeTurnHostPrepareContinuationPlan = (
  input: Readonly<{
    turn: TurnIdentity;
    runPolicy: ConversationRuntimeRunPolicy;
    reservation: z.infer<typeof conversationRuntimeReservationSchema>;
    nextOrdinal: number;
    purpose: "reply" | "tool_continuation" | "compaction";
    requestKind: "conversation" | "summary";
    profile: FrozenConversationRuntimeProviderProfile;
    maxOutputTokens: number;
    countEvidence: ConversationRuntimeCountEvidence;
  }>,
) =>
  | Readonly<{ status: "unavailable" }>
  | Readonly<{
      status: "ready";
      worstCase: z.infer<typeof conversationRuntimeWorstCaseSchema>;
      availability: Pick<ReadyProviderPlan, "availability">["availability"];
      semantic: Pick<ReadyProviderPlan, "semantic">["semantic"];
    }>
  | Promise<
      | Readonly<{ status: "unavailable" }>
      | Readonly<{
          status: "ready";
          worstCase: z.infer<typeof conversationRuntimeWorstCaseSchema>;
          availability: Pick<ReadyProviderPlan, "availability">["availability"];
          semantic: Pick<ReadyProviderPlan, "semantic">["semantic"];
        }>
    >;

export type ConversationRuntimeTurnHostTools = Readonly<{
  limits: ScopedConversationReadToolLimits;
  maxToolCalls: number;
}>;

export type ConversationRuntimeTurnHostCompaction = Readonly<{
  summaryProfile: FrozenConversationRuntimeProviderProfile;
  budgetProfile: ConversationContextAssemblerInput["budgetProfile"];
  retention: ConversationCompactionRetention;
  promptFormat: OpenClawCompactionPromptFormat;
  maxPasses: number;
}>;

export type ConversationRuntimeTurnHostDomainBundle<
  CapturedContext,
  TPublication extends ConversationRuntimePublicationIdentity,
> =
  | Readonly<{ status: "invalid" }>
  | Readonly<{
      status: "ready";
      fixtureNamespace: string;
      runtimeRevision: string;
      executionPort: ConversationRuntimeExecutionPort;
      contextPort: ConversationRuntimeContextPort<CapturedContext>;
      checkpointPort: ConversationRuntimeCheckpointPort;
      authorityPort: ConversationRuntimeAuthorityPort;
      publicationPort: ConversationRuntimePublicationPort<TPublication>;
      readPersonalTodo?: (
        principalId: string,
        server: ScopedReadServerContext,
      ) => Promise<PersonalTodoToolResult>;
    }>;

export type CreateConversationRuntimeTurnHostOptions<
  CapturedContext,
  TPublication extends ConversationRuntimePublicationIdentity,
> = Readonly<{
  database: EmorapyDatabase;
  domain: ConversationRuntimeTurnHostDomainBundle<
    CapturedContext,
    TPublication
  >;
  operationalBudget?: Exclude<
    RuntimeBudgetEnvironment,
    { profileId: "disabled" }
  >;
  omitModelRequestCountLimits?: () => boolean;
  reserveReplyUsageWithin?: ConversationRuntimeReplyUsageDispatchPort;
  policy: ConversationPolicy;
  providerProfile: FrozenConversationRuntimeProviderProfile;
  boundary: HardenedOpenAIResponsesRawBoundary;
  budgetProfile: ConversationContextAssemblerInput["budgetProfile"];
  compaction: ConversationRuntimeTurnHostCompaction;
  countInput: ConversationContextCountInput;
  prepareProviderPlan: ConversationRuntimeTurnHostPrepareProviderPlan;
  prepareContinuationPlan: ConversationRuntimeTurnHostPrepareContinuationPlan;
  tools: ConversationRuntimeTurnHostTools;
}>;

type ConversationRuntimeTurnHostNotCompleted = Readonly<{
  status: "not_completed";
  operationId: string | null;
  stage: NotCompletedStage;
  reason: string;
  attemptId: string | null;
  providerOutcomeKind:
    | ConversationProviderOutcome["kind"]
    | OpenAISummaryProviderOutcome["kind"]
    | null;
}>;

export type ConversationRuntimeTurnHostResult<
  TPublication extends ConversationRuntimePublicationIdentity,
> =
  | Readonly<{
      status: "published" | "replayed";
      operationId: string;
      receipt: TPublication;
      outputMessageId: string;
    }>
  | ConversationRuntimeTurnHostNotCompleted;

export type ConversationRuntimeTurnHostRunInput = Readonly<{
  admission: AdmissionInput;
  workerId: string;
  safetyIdentifier: string;
}>;

export type ConversationRuntimeTurnHost<
  TPublication extends ConversationRuntimePublicationIdentity,
> = Readonly<{
  run: (
    untrustedInput: ConversationRuntimeTurnHostRunInput,
    abortSignal?: AbortSignal,
  ) => Promise<ConversationRuntimeTurnHostResult<TPublication>>;
}>;

type PublicationReadResult<
  TPublication extends ConversationRuntimePublicationIdentity,
> = Awaited<
  ReturnType<ConversationRuntimePublicationPort<TPublication>["read"]>
>;
type SuccessfulPublication<
  TPublication extends ConversationRuntimePublicationIdentity,
> = Extract<
  Awaited<
    ReturnType<ConversationRuntimePublicationPort<TPublication>["publish"]>
  >,
  { status: "published" | "replayed" }
>;
type OwnedPreparationIdentity = Readonly<{
  actorId: string;
  turn: TurnIdentity;
  workerId: string;
}>;
type HostProviderOutcomeKind =
  ConversationProviderOutcome["kind"] | OpenAISummaryProviderOutcome["kind"];

function captureRunInput(value: unknown): RunInput | null {
  let cloned: unknown;
  try {
    cloned = structuredClone(value);
  } catch {
    return null;
  }
  try {
    const parsed = runInputSchema.safeParse(cloned);
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

function createFreshSourceCountInput(
  input: Readonly<{
    countInput: ConversationContextCountInput;
    contextPort: Pick<
      ConversationRuntimeContextPort<never>,
      "sourcePort" | "checkContextSources"
    >;
    principalId: string;
    turn: TurnIdentity;
    scope: ScopeProjection;
    readStamp: Readonly<{ viewDigest: string; readThroughSeq: string }>;
    caseBrief?: ConversationRuntimeCaseBriefCapture | null;
  }>,
): ConversationContextCountInput {
  return createFreshConversationContextCountInput({
    countInput: input.countInput,
    sourcePort: input.contextPort.sourcePort,
    principalId: input.principalId,
    turn: input.turn,
    scope: input.scope,
    readStamp: input.readStamp,
    ...(input.caseBrief === undefined
      ? {}
      : {
          caseBrief:
            input.caseBrief === null
              ? null
              : {
                  revision: input.caseBrief.brief.revision,
                  contentDigest: input.caseBrief.contentDigest,
                },
        }),
    checkContextSources: input.contextPort.checkContextSources,
  });
}

function deepFreeze<T>(value: T): T {
  if (typeof value !== "object" || value === null || Object.isFrozen(value)) {
    return value;
  }
  Object.freeze(value);
  if (Array.isArray(value)) {
    for (const item of value) deepFreeze(item);
  } else {
    for (const item of Object.values(value as Record<string, unknown>)) {
      deepFreeze(item);
    }
  }
  return value;
}

function captureOperationalBudgetEnvironment(
  input:
    Exclude<RuntimeBudgetEnvironment, { profileId: "disabled" }> | undefined,
): Exclude<RuntimeBudgetEnvironment, { profileId: "disabled" }> | null {
  if (input === undefined) return null;
  const parsed = parseRuntimeBudgetEnvironment({
    RUNTIME_BUDGET_PROFILE: input.profileId,
    RUNTIME_BUDGET_ENVIRONMENT: input.environmentName,
    RUNTIME_BUDGET_HASH_SECRET: input.hashSecret,
  });
  if (parsed.profileId === "disabled") {
    throw new Error("An active runtime budget profile is required.");
  }
  return deepFreeze({ ...parsed });
}

function authorizeWithOperationalBudget(
  authorizeWithin: (
    transaction: ConversationRuntimeTransaction,
    identity: ConversationRuntimeAuthorizeIdentity,
  ) => Promise<ConversationRuntimeAuthorityPortResult>,
  input: Readonly<{
    ordinal: number;
    reservedNanoUsd: number;
    fixtureNamespace: string;
    turn: TurnIdentity;
  }>,
  repository: ReturnType<typeof createModelBudgetRepository> | null,
  reserveReplyUsageWithin:
    ConversationRuntimeReplyUsageDispatchPort | undefined,
): ConversationRuntimeBeginDispatchInput["authorizeWithin"] {
  return async (transaction, identity) => {
    const authority = await authorizeWithin(transaction, identity);
    if (authority.status !== "authorized") return authority;
    const nativeAuthority = {
      status: "authorized" as const,
      proof: authority.proof,
    };
    if (
      reserveReplyUsageWithin !== undefined &&
      identity.operationId !== input.turn.operationId
    ) {
      return { status: "denied" };
    }
    let modelBudgetReservation:
      ConversationRuntimeModelBudgetReservationBinding | undefined;
    if (repository !== null) {
      const reservation = await repository.reserveAttemptWithin(transaction, {
        operationId: identity.operationId,
        attemptNumber: input.ordinal,
        principalScope: authority.operationalQuotaScope,
        reservedNanoUsd: input.reservedNanoUsd,
      });
      if (reservation.status !== "reserved") return { status: "denied" };
      modelBudgetReservation = reservation.binding;
    }
    if (reserveReplyUsageWithin !== undefined) {
      const usageReservation = await reserveReplyUsageWithin(transaction, {
        fixtureNamespace: input.fixtureNamespace,
        operationId: input.turn.operationId,
        threadId: input.turn.threadId,
        actorId: input.turn.actorId,
        kind: input.turn.mode === "personal" ? "private" : "shared",
      });
      if (
        usageReservation?.status !== "reserved" &&
        usageReservation?.status !== "unmetered"
      ) {
        return { status: "denied" };
      }
    }
    return modelBudgetReservation === undefined
      ? nativeAuthority
      : { ...nativeAuthority, modelBudgetReservation };
  };
}

function createDispatchBoundaryRouter(
  boundary: HardenedOpenAIResponsesRawBoundary,
  dispatches: ReadonlyMap<string, DispatchHandle>,
  checkCapturedContext: (scope: ScopeProjection) => Promise<boolean>,
): HardenedOpenAIResponsesRawBoundary {
  const execute: HardenedOpenAIResponsesRawBoundary["execute"] = async (
    request,
    executionOptions,
  ) => {
    const attemptId = executionOptions.clientRequestId;
    const handle = dispatches.get(attemptId);
    if (
      handle === undefined ||
      handle.consumed ||
      handle.dispatch.receipt.admission.attemptId !== attemptId
    ) {
      throw new Error("No unconsumed native dispatch matches this attempt.");
    }
    handle.consumed = true;
    if (
      (handle.scope.personalProfileNote ||
        handle.scope.personalWorkspaceExcerpt ||
        handle.snapshot.messages.some((message) =>
          message.toolCalls.some((call) => call.name === "read_todo"),
        )) &&
      !(await checkCapturedContext(handle.scope).catch(() => false))
    ) {
      // The counted request no longer matches live authority. No raw send occurred.
      throw new ConversationRuntimeAttemptBoundaryError(
        "request_mismatch",
        false,
      );
    }
    return handle.dispatch.boundary.execute(request, executionOptions);
  };

  const descriptors = Object.getOwnPropertyDescriptors(boundary) as Record<
    PropertyKey,
    PropertyDescriptor
  >;
  descriptors.execute = {
    value: execute,
    configurable: true,
    enumerable: true,
    writable: true,
  };
  const routed = Object.create(
    Object.getPrototypeOf(boundary),
    descriptors,
  ) as HardenedOpenAIResponsesRawBoundary;
  Object.defineProperty(routed, "execute", {
    configurable: true,
    enumerable: true,
    writable: true,
    value: execute,
  });
  return Object.freeze(routed);
}

function fatalToolFailure(result: ToolResult): string | null {
  const recoverableErrorReasons = new Set([
    "invalid_arguments",
    "invalid_query",
    "invalid_cursor",
    "invalid_cursor_offset",
    "cursor_kind_mismatch",
    "cursor_scope_mismatch",
    "cursor_source_mismatch",
    "cursor_query_mismatch",
  ]);
  const recoverableCapacityReasons = new Set([
    "query_capacity",
    "query_exceeds_excerpt_capacity",
    "cursor_capacity",
  ]);
  if (result.status === "stale") return "source_stale";
  if (result.status === "error") {
    return result.reason !== null && recoverableErrorReasons.has(result.reason)
      ? null
      : (result.reason ?? "tool_error");
  }
  if (result.status === "not_available") {
    return result.reason === "source_not_available"
      ? null
      : result.reason === "scope_not_available"
        ? "scope_not_available"
        : "tool_not_available";
  }
  if (result.status === "budget_exhausted") {
    return result.reason !== null &&
      recoverableCapacityReasons.has(result.reason)
      ? null
      : (result.reason ?? "tool_budget_exhausted");
  }
  if (
    (result.status === "ok" || result.status === "empty") &&
    result.reason !== null
  ) {
    return "invalid_tool_result";
  }
  return null;
}

function monitorReadTools(
  tools: ScopedReadTools,
  state: { failure: string | null },
): ScopedReadTools {
  const captureFailure = (result: ToolResult): ToolResult => {
    const failure = fatalToolFailure(result);
    if (failure !== null) state.failure ??= failure;
    return result;
  };
  return Object.freeze({
    async searchHistory(
      arguments_: SearchHistoryArguments,
      server: ScopedReadServerContext,
    ) {
      return captureFailure(await tools.searchHistory(arguments_, server));
    },
    async readSource(
      arguments_: ReadSourceArguments,
      server: ScopedReadServerContext,
    ) {
      return captureFailure(await tools.readSource(arguments_, server));
    },
  });
}

function operationIdFrom(value: unknown): string | null {
  try {
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
      return null;
    }
    const admission = (value as Record<string, unknown>).admission;
    if (
      typeof admission !== "object" ||
      admission === null ||
      Array.isArray(admission)
    ) {
      return null;
    }
    const operationId = (admission as Record<string, unknown>).operationId;
    const parsed = z.uuid().safeParse(operationId);
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

function isAborted(signal: AbortSignal | undefined): boolean {
  if (signal === undefined) return false;
  try {
    return signal.aborted;
  } catch {
    return true;
  }
}

function incomplete(
  operationId: string | null,
  stage: NotCompletedStage,
  reason: string,
  attemptId: string | null = null,
  providerOutcomeKind: HostProviderOutcomeKind | null = null,
): ConversationRuntimeTurnHostNotCompleted {
  return {
    status: "not_completed",
    operationId,
    stage,
    reason,
    attemptId,
    providerOutcomeKind,
  };
}

export function createInvalidConversationRuntimeTurnHost<
  TPublication extends ConversationRuntimePublicationIdentity,
>(): ConversationRuntimeTurnHost<TPublication> {
  return Object.freeze({
    async run(untrustedInput: ConversationRuntimeTurnHostRunInput) {
      const operationId = operationIdFrom(untrustedInput);
      captureRunInput(untrustedInput);
      return incomplete(operationId, "input", "invalid_input");
    },
  });
}

function validProviderOutcomeKind(
  value: unknown,
): HostProviderOutcomeKind | null {
  if (
    value === "summary" ||
    value === "reply" ||
    value === "tool_continuation" ||
    value === "safety_signal" ||
    value === "failed_known" ||
    value === "outcome_unknown" ||
    value === "not_sent"
  ) {
    return value;
  }
  return null;
}

function attemptDetails(
  result: Awaited<
    ReturnType<
      ReturnType<typeof createConversationRuntimeAttemptService>["read"]
    >
  >,
): Readonly<{
  attemptId: string | null;
  providerOutcomeKind: HostProviderOutcomeKind | null;
}> {
  if (result.status !== "found") {
    return { attemptId: null, providerOutcomeKind: null };
  }
  return {
    attemptId: result.receipt.admission.attemptId,
    providerOutcomeKind:
      result.receipt.firstTerminal?.payload.source === "provider"
        ? validProviderOutcomeKind(
            result.receipt.firstTerminal.payload.outcomeKind,
          )
        : null,
  };
}

function registrationMatchesPublication<
  TPublication extends ConversationRuntimePublicationIdentity,
>(
  publicationPort: ConversationRuntimePublicationPort<TPublication>,
  registration: Awaited<
    ReturnType<
      ReturnType<typeof createConversationRuntimeOperationService>["read"]
    >
  >,
  publication: PublicationReadResult<TPublication>,
  attempt: Awaited<
    ReturnType<
      ReturnType<typeof createConversationRuntimeAttemptService>["read"]
    >
  >,
  admission: AdmissionInput,
  admitted: ConversationRuntimeExecutionReceipt,
): publication is Extract<
  PublicationReadResult<TPublication>,
  { status: "found" }
> {
  if (
    registration.status !== "found" ||
    publication.status !== "found" ||
    attempt.status !== "found"
  ) {
    return false;
  }
  const registered = registration.receipt;
  const publicationReceipt = publication.receipt;
  const attemptReceipt = attempt.receipt;
  const publishedNode = publication.provider.node;
  const firstTerminal = attemptReceipt.firstTerminal;
  const binding = attemptReceipt.publicationBinding;
  return (
    registered.operationId === admission.operationId &&
    registered.runtimeRevision === admission.runtimeRevision &&
    publishedNode.nodeId === publication.provider.attempt.admission.nodeId &&
    publishedNode.ordinal === publication.provider.attempt.admission.ordinal &&
    publishedNode.snapshotId ===
      publication.provider.attempt.admission.snapshotId &&
    publishedNode.purpose === publication.provider.attempt.admission.purpose &&
    isDeepStrictEqual(publication.provider.attempt, attemptReceipt) &&
    attemptReceipt.admission.operationId === admission.operationId &&
    attemptReceipt.admission.graphId === registered.graphId &&
    attemptReceipt.admission.registrationDigest ===
      registered.registrationDigest &&
    attemptReceipt.admission.nodeId === publishedNode.nodeId &&
    attemptReceipt.admission.ordinal === publishedNode.ordinal &&
    attemptReceipt.admission.snapshotId === publishedNode.snapshotId &&
    attemptReceipt.admission.purpose === publishedNode.purpose &&
    attemptReceipt.admission.purpose !== "compaction" &&
    attemptReceipt.nativeState.providerOutcome === "runtime_known" &&
    attemptReceipt.nativeState.validationOutcome === "validated" &&
    attemptReceipt.nativeState.publicationOutcome === "published" &&
    firstTerminal !== null &&
    firstTerminal.sequence === 1 &&
    firstTerminal.kind === "result" &&
    firstTerminal.payload.source === "provider" &&
    firstTerminal.payload.outcomeKind === "reply" &&
    firstTerminal.payload.observation.purpose === publishedNode.purpose &&
    binding !== null &&
    binding.publicationKind === publicationPort.publicationKind &&
    binding.publicationReceiptId === publicationReceipt.receiptId &&
    binding.resultEventDigest === firstTerminal.eventDigest &&
    publicationReceipt.state === "published" &&
    publicationReceipt.fixtureNamespace === admitted.fixtureNamespace &&
    publicationPort.matchesDomainReceipt(
      publicationReceipt,
      admission.principalId,
    ) &&
    publicationReceipt.threadId === admission.threadId &&
    publicationReceipt.runId === admission.operationId &&
    publicationReceipt.runtimeRevision === registered.runtimeRevision &&
    publicationReceipt.trigger.sourceId === admitted.sourceMessageId &&
    publicationReceipt.output.sourceId === publication.outputMessageId
  );
}

export function createConversationRuntimeTurnHost<
  CapturedContext,
  TPublication extends ConversationRuntimePublicationIdentity,
>(
  options: CreateConversationRuntimeTurnHostOptions<
    CapturedContext,
    TPublication
  >,
): ConversationRuntimeTurnHost<TPublication> {
  const boundary = options.boundary;
  const countInput = options.countInput;
  const prepareProviderPlan = options.prepareProviderPlan;
  const prepareContinuationPlan = options.prepareContinuationPlan;
  const domainBundle = options.domain;
  let config: CoreConfig | null = null;
  let providerProfile: FrozenConversationRuntimeProviderProfile | null = null;
  let compactionConfig: z.infer<typeof compactionOptionsSchema> | null = null;
  let budgetProfile: ConversationContextAssemblerInput["budgetProfile"] | null =
    null;
  let operationalBudgetRepository: ReturnType<
    typeof createModelBudgetRepository
  > | null = null;
  let reserveReplyUsageWithin:
    ConversationRuntimeReplyUsageDispatchPort | undefined;
  let factoryIsValid = false;

  try {
    const configuredReplyUsagePort = options.reserveReplyUsageWithin;
    if (
      configuredReplyUsagePort !== undefined &&
      typeof configuredReplyUsagePort !== "function"
    ) {
      throw new Error("Invalid reply usage dispatch port.");
    }
    reserveReplyUsageWithin = configuredReplyUsagePort;
    const operationalBudgetEnvironment = captureOperationalBudgetEnvironment(
      options.operationalBudget,
    );
    const parsedConfig = coreConfigSchema.safeParse({
      policy: options.policy,
      providerProfile: options.providerProfile,
      compaction: options.compaction,
      tools: {
        limits: options.tools?.limits,
        maxToolCalls: options.tools?.maxToolCalls,
      },
    });
    if (parsedConfig.success && domainBundle.status === "ready") {
      const frozenProfile = freezeConversationRuntimeProviderProfile(
        parsedConfig.data.providerProfile.profile,
      );
      const frozenSummaryProfile = freezeConversationRuntimeProviderProfile(
        parsedConfig.data.compaction.summaryProfile.profile,
      );
      const capturedBudget = structuredClone(options.budgetProfile);
      const capturedCompaction = deepFreeze({
        ...structuredClone(parsedConfig.data.compaction),
        summaryProfile: frozenSummaryProfile,
      });
      const boundaryMatches =
        boundary.credentialProfileKey ===
          frozenProfile.profile.credentialProfileKey &&
        boundary.projectKeyDigest === frozenProfile.profile.projectKeyDigest;
      const summaryBoundaryMatches =
        boundary.credentialProfileKey ===
          frozenSummaryProfile.profile.credentialProfileKey &&
        boundary.projectKeyDigest ===
          frozenSummaryProfile.profile.projectKeyDigest;
      const summaryBudget = capturedCompaction.budgetProfile;
      const summaryAvailableInput =
        BigInt(summaryBudget.window) -
        BigInt(summaryBudget.outputReserve) -
        BigInt(summaryBudget.safetyMargin);
      if (
        frozenProfile.digest === parsedConfig.data.providerProfile.digest &&
        frozenSummaryProfile.digest ===
          parsedConfig.data.compaction.summaryProfile.digest &&
        frozenProfile.profile.modelProfile.revision ===
          capturedBudget.modelProfileRevision &&
        frozenSummaryProfile.profile.modelProfile.revision ===
          summaryBudget.modelProfileRevision &&
        summaryBudget.outputReserve >=
          frozenSummaryProfile.profile.modelProfile.maxOutputTokens &&
        summaryAvailableInput >= 0n &&
        BigInt(summaryBudget.compactionTriggerTokens) <=
          BigInt(summaryBudget.maxInputTokens) &&
        BigInt(summaryBudget.compactionTriggerTokens) <=
          summaryAvailableInput &&
        boundaryMatches &&
        summaryBoundaryMatches &&
        typeof countInput === "function" &&
        typeof prepareProviderPlan === "function" &&
        typeof prepareContinuationPlan === "function"
      ) {
        config = deepFreeze({
          ...parsedConfig.data,
          runtimeRevision: domainBundle.runtimeRevision,
        });
        providerProfile = frozenProfile;
        compactionConfig = capturedCompaction;
        budgetProfile = deepFreeze(capturedBudget);
        operationalBudgetRepository = operationalBudgetEnvironment
          ? createModelBudgetRepository({
              database: options.database,
              environment: operationalBudgetEnvironment,
              ...(options.omitModelRequestCountLimits === undefined
                ? {}
                : {
                    omitRequestCountLimits: options.omitModelRequestCountLimits,
                  }),
            })
          : null;
        factoryIsValid = true;
      }
    }
  } catch {
    factoryIsValid = false;
  }

  if (!factoryIsValid || config === null || domainBundle.status !== "ready") {
    return createInvalidConversationRuntimeTurnHost<TPublication>();
  }

  const fixtureNamespace = domainBundle.fixtureNamespace;
  const executionPort = domainBundle.executionPort;
  const contextPort = domainBundle.contextPort;
  const checkpointPort = domainBundle.checkpointPort;
  const authorityPort = domainBundle.authorityPort;
  const publicationPort = domainBundle.publicationPort;
  const readPersonalTodo = domainBundle.readPersonalTodo;
  const operationService = createConversationRuntimeOperationService({
    database: options.database,
    fixtureNamespace,
  });
  const attemptService = createConversationRuntimeAttemptService({
    database: options.database,
    fixtureNamespace,
  });
  const nodeService = createConversationRuntimeNodeService({
    database: options.database,
    fixtureNamespace,
  });

  type CoordinatedOperationResult =
    | ConversationRuntimeExecutionReconcileOperationResult
    | Readonly<{ status: "native_recovery_stopped"; reason: string }>;

  async function coordinateExistingOperation(
    input: ConversationRuntimeExecutionReconcileOperationInput,
  ): Promise<CoordinatedOperationResult> {
    const recovery = await executionPort.reconcileOperation(input);
    if (recovery.status !== "attempt_recovery_required") return recovery;

    let nativeRecovery: Awaited<ReturnType<typeof attemptService.recover>>;
    try {
      nativeRecovery = await attemptService.recover({
        operationId: recovery.operationId,
        nodeId: recovery.nodeId,
        attemptId: recovery.attemptId,
        admissionEventDigest: recovery.admissionEventDigest,
      });
    } catch {
      return { status: "native_recovery_stopped", reason: "unavailable" };
    }
    if (
      nativeRecovery.status !== "recorded" &&
      nativeRecovery.status !== "replayed"
    ) {
      return {
        status: "native_recovery_stopped",
        reason: nativeRecovery.status,
      };
    }
    return executionPort.reconcileOperation(input);
  }

  async function resolveExistingPublicationOrRecovery(
    admission: AdmissionInput,
    admitted: ConversationRuntimeExecutionReceipt,
  ): Promise<
    | Readonly<{ status: "missing" }>
    | Readonly<{
        status: "recovery";
        reason: string;
        attemptId: string | null;
        providerOutcomeKind: HostProviderOutcomeKind | null;
      }>
    | Readonly<{
        status: "replayed";
        publication: SuccessfulPublication<TPublication>;
      }>
  > {
    const [registration, publication] = await Promise.all([
      operationService.read({ operationId: admission.operationId }),
      publicationPort.read({
        principalId: admission.principalId,
        threadId: admission.threadId,
        operationId: admission.operationId,
      }),
    ]);
    if (registration.status === "not_found") {
      if (publication.status === "not_found") return { status: "missing" };
      return {
        status: "recovery",
        reason:
          publication.status === "found"
            ? "candidate_mismatch"
            : publication.status,
        attemptId: null,
        providerOutcomeKind: null,
      };
    }
    if (registration.status !== "found") {
      return {
        status: "recovery",
        reason: registration.status,
        attemptId: null,
        providerOutcomeKind: null,
      };
    }

    if (publication.status === "not_found") {
      const recovery = await coordinateExistingOperation({
        actorId: admission.principalId,
        threadId: admission.threadId,
        operationId: admission.operationId,
      });
      if (recovery.status === "finalized" || recovery.status === "replayed") {
        const latest = await attemptService.readLatest({
          operationId: admission.operationId,
        });
        return {
          status: "recovery",
          reason: recovery.failureKind,
          ...attemptDetails(latest),
        };
      }
      if (recovery.status === "terminal" && recovery.state === "completed") {
        const completedPublication = await publicationPort.read({
          principalId: admission.principalId,
          threadId: admission.threadId,
          operationId: admission.operationId,
        });
        if (completedPublication.status === "found") {
          const completedAttempt = await attemptService.read({
            operationId: admission.operationId,
            nodeId: completedPublication.provider.node.nodeId,
          });
          const details = attemptDetails(completedAttempt);
          if (
            registrationMatchesPublication(
              publicationPort,
              registration,
              completedPublication,
              completedAttempt,
              admission,
              admitted,
            )
          ) {
            return {
              status: "replayed",
              publication: {
                status: "replayed",
                receipt: completedPublication.receipt,
                outputMessageId: completedPublication.outputMessageId,
              },
            };
          }
          return {
            status: "recovery",
            reason:
              completedAttempt.status === "unavailable"
                ? "unavailable"
                : "candidate_mismatch",
            ...details,
          };
        }
        const latest = await attemptService.readLatest({
          operationId: admission.operationId,
        });
        return {
          status: "recovery",
          reason:
            completedPublication.status === "not_found"
              ? "unavailable"
              : completedPublication.status,
          ...attemptDetails(latest),
        };
      }
      const latest = await attemptService.readLatest({
        operationId: admission.operationId,
      });
      return {
        status: "recovery",
        reason:
          recovery.status === "not_ready"
            ? "existing_registration"
            : recovery.status === "native_recovery_stopped"
              ? `attempt_recovery_${recovery.reason}`
              : recovery.status === "terminal"
                ? "terminal"
                : recovery.status,
        ...attemptDetails(latest),
      };
    }
    if (publication.status !== "found") {
      const latest = await attemptService.readLatest({
        operationId: admission.operationId,
      });
      return {
        status: "recovery",
        reason: publication.status,
        ...attemptDetails(latest),
      };
    }
    const attempt = await attemptService.read({
      operationId: admission.operationId,
      nodeId: publication.provider.node.nodeId,
    });
    const details = attemptDetails(attempt);
    if (
      !registrationMatchesPublication(
        publicationPort,
        registration,
        publication,
        attempt,
        admission,
        admitted,
      )
    ) {
      return {
        status: "recovery",
        reason:
          attempt.status === "unavailable"
            ? "unavailable"
            : "candidate_mismatch",
        ...details,
      };
    }
    return {
      status: "replayed",
      publication: {
        status: "replayed",
        receipt: publication.receipt,
        outputMessageId: publication.outputMessageId,
      },
    };
  }

  const implementation = Object.freeze({
    async runWithAcquireCapture(
      untrustedInput: Readonly<{
        admission: AdmissionInput;
        workerId: string;
        safetyIdentifier: string;
      }>,
      abortSignal: AbortSignal | undefined,
      onAcquired: (identity: OwnedPreparationIdentity) => void,
    ): Promise<ConversationRuntimeTurnHostResult<TPublication>> {
      const operationId = operationIdFrom(untrustedInput);
      const input = captureRunInput(untrustedInput);
      if (!factoryIsValid || config === null || !input) {
        return incomplete(operationId, "input", "invalid_input");
      }
      if (
        input.admission.runtimeRevision !== config.runtimeRevision ||
        input.admission.policyRevision !== config.policy.revision
      ) {
        return incomplete(
          input.admission.operationId,
          "input",
          "invalid_input",
        );
      }

      const admissionResult = await executionPort.prepareOperation({
        actorId: input.admission.principalId,
        threadId: input.admission.threadId,
        operationId: input.admission.operationId,
        operationKey: input.admission.operationKey,
        requestDigest: input.admission.requestDigest,
        runtimeRevision: input.admission.runtimeRevision,
        policyRevision: input.admission.policyRevision,
        expectedEpoch: input.admission.expectedEpoch,
      });
      if (
        admissionResult.status !== "admitted" &&
        admissionResult.status !== "replayed"
      ) {
        return incomplete(
          input.admission.operationId,
          "admission",
          admissionResult.status,
        );
      }
      const admitted = admissionResult.receipt;

      const existing = await resolveExistingPublicationOrRecovery(
        input.admission,
        admitted,
      );
      if (existing.status === "replayed") {
        return {
          status: "replayed",
          operationId: input.admission.operationId,
          receipt: existing.publication.receipt,
          outputMessageId: existing.publication.outputMessageId,
        };
      }
      if (existing.status === "recovery") {
        return incomplete(
          input.admission.operationId,
          "recovery",
          existing.reason,
          existing.attemptId,
          existing.providerOutcomeKind,
        );
      }

      if (isAborted(abortSignal)) {
        return incomplete(input.admission.operationId, "claim", "pre_aborted");
      }
      let acquireResult = await executionPort.acquire({
        actorId: input.admission.principalId,
        threadId: input.admission.threadId,
        operationId: input.admission.operationId,
        workerId: input.workerId,
      });
      if (acquireResult.status === "queued") {
        const blockingRecovery = await coordinateExistingOperation({
          actorId: input.admission.principalId,
          threadId: input.admission.threadId,
          operationId: acquireResult.blockingOperationId,
          requestingOperationId: input.admission.operationId,
        });
        if (
          blockingRecovery.status === "finalized" ||
          blockingRecovery.status === "replayed" ||
          blockingRecovery.status === "terminal"
        ) {
          acquireResult = await executionPort.acquire({
            actorId: input.admission.principalId,
            threadId: input.admission.threadId,
            operationId: input.admission.operationId,
            workerId: input.workerId,
          });
        } else {
          const reason =
            blockingRecovery.status === "not_ready"
              ? "queued"
              : blockingRecovery.status === "native_recovery_stopped"
                ? `attempt_recovery_${blockingRecovery.reason}`
                : blockingRecovery.status;
          return incomplete(
            input.admission.operationId,
            blockingRecovery.status === "not_ready" ? "claim" : "recovery",
            reason,
          );
        }
      }
      if (
        acquireResult.status !== "acquired" &&
        acquireResult.status !== "replayed"
      ) {
        return incomplete(
          input.admission.operationId,
          "claim",
          acquireResult.status,
        );
      }
      const turn = acquireResult.turn;
      if (acquireResult.status === "acquired") {
        onAcquired({
          actorId: input.admission.principalId,
          turn,
          workerId: input.workerId,
        });
      }

      const claimResult = await executionPort.readClaim({
        actorId: input.admission.principalId,
        turn,
      });
      if (
        claimResult.status !== "observed" ||
        claimResult.claim === null ||
        claimResult.claim.state !== "active"
      ) {
        return incomplete(
          input.admission.operationId,
          "claim",
          claimResult.status === "observed"
            ? "authority_changed"
            : claimResult.status,
        );
      }
      if (isAborted(abortSignal)) {
        return incomplete(
          input.admission.operationId,
          "context",
          "pre_aborted",
        );
      }

      const scopeId = randomUUID();
      const loaded = await contextPort.load({
        principalId: input.admission.principalId,
        turn,
        scopeId,
      });
      if (loaded.status !== "allowed") {
        const reason =
          loaded.status === "unavailable" ? loaded.reason : loaded.status;
        return incomplete(input.admission.operationId, "context", reason);
      }
      const contextCapture = contextPort.captureForReload({
        turn,
        scope: loaded.scope,
        ...(loaded.caseBrief === undefined
          ? {}
          : { caseBrief: loaded.caseBrief }),
      });
      if (contextCapture.status !== "captured") {
        return incomplete(
          input.admission.operationId,
          "context",
          "unavailable",
        );
      }
      const capturedContext = contextCapture.capturedContext;
      if (isAborted(abortSignal)) {
        return incomplete(
          input.admission.operationId,
          "context",
          "pre_aborted",
        );
      }

      const snapshotId = randomUUID();
      const initialCountInput = createFreshSourceCountInput({
        countInput,
        contextPort,
        principalId: input.admission.principalId,
        turn,
        scope: loaded.scope,
        readStamp: loaded.readStamp,
        ...(loaded.caseBrief === undefined
          ? {}
          : { caseBrief: loaded.caseBrief }),
      });
      const initialAssembly = await assembleConversationContext(
        {
          turn,
          scope: loaded.scope,
          checkpoint: loaded.checkpoint,
          messages: loaded.messages,
          readStamp: loaded.readStamp,
          policy: config.policy,
          profile: providerProfile!.profile.modelProfile,
          safetyIdentifier: input.safetyIdentifier,
          snapshotId,
          assembledAt: new Date().toISOString(),
          budgetProfile: budgetProfile!,
          ...(loaded.caseBrief === undefined
            ? {}
            : { caseBrief: loaded.caseBrief?.brief ?? null }),
        },
        abortSignal === undefined
          ? { countInput: initialCountInput }
          : { countInput: initialCountInput, signal: abortSignal },
      );
      let activeLoaded = loaded;
      let preparedPlanOverride: ReadyProviderPlan | null = null;
      let registrationOverride: RegisteredOperation | null = null;
      let dispatchOverride: IssuedDispatch | null = null;
      let nodeOverride: HostNode | null = null;
      let preparedInitialToolChoice: "auto" | "none" | null = null;
      let summaryAttemptCount = 0;

      if (initialAssembly.status === "blocked") {
        return incomplete(
          input.admission.operationId,
          "context",
          initialAssembly.reason,
        );
      }
      let assembled = initialAssembly;

      const compactionInput = input;
      const compactionHostConfig = config;
      const compactionAcquireResult = acquireResult;
      type ContextAssemblyResult = Awaited<
        ReturnType<typeof assembleConversationContext>
      >;
      type NeedsCompactionAssembly = Extract<
        ContextAssemblyResult,
        { status: "needs_compaction" }
      >;
      type ReadyConversationAssembly = Extract<
        ContextAssemblyResult,
        { status: "ready" }
      >;
      type ReadyOrNeedsCompactionAssembly =
        ReadyConversationAssembly | NeedsCompactionAssembly;
      type AllowedContextSourceLoad = Extract<
        ConversationRuntimeContextLoadResult,
        { status: "allowed" }
      >;
      type CompactionResumeState = Readonly<{
        plan: ReadyProviderPlan;
        registration: RegisteredOperation;
        predecessor: DispatchHandle;
        completedToolFrame: CompletedToolFrame;
        providerAttemptsUsed: number;
        summaryAttemptCount: number;
        passesUsed: number;
        effectiveKeepRecentTokens: number;
        resumePurpose: "tool_continuation";
      }>;
      type InitialCompactionPreparation =
        | Readonly<{
            status: "prepared";
            assembly: ReadyConversationAssembly;
            loaded: AllowedContextSourceLoad;
            plan: ReadyProviderPlan;
            registration: RegisteredOperation;
            dispatch: IssuedDispatch;
            node: HostNode;
            completedToolFrame: CompletedToolFrame | null;
            initialToolChoice: "auto" | "none";
            providerAttemptsUsed: number;
            summaryAttemptCount: number;
            passesUsed: number;
            effectiveKeepRecentTokens: number;
            resumePurpose: "reply" | "tool_continuation";
          }>
        | Extract<
            ConversationRuntimeTurnHostResult<TPublication>,
            { status: "not_completed" }
          >;
      type SummaryPhaseResult = Readonly<{
        phase: "history" | "turn_prefix";
        nodeId: string;
        outcome: OpenAISummaryProviderOutcome;
        dispatch: IssuedDispatch;
        node: HostNode;
        finish: DispatchFinishSuccess;
      }>;
      type PendingToolCompactionRecovery = Readonly<{
        assembly: ReadyOrNeedsCompactionAssembly;
        loaded: AllowedContextSourceLoad;
        snapshotId: string;
        completedToolFrame: CompletedToolFrame;
        predecessor: DispatchHandle;
      }>;
      let providerAttemptsUsed = 0;
      let toolCallsUsed = 0;
      let passesUsed = 0;
      let effectiveKeepRecentTokens =
        compactionConfig?.retention.keepRecentTokens ?? 0;
      let completedToolFrame: CompletedToolFrame | null = null;
      let pendingToolCompactionRecovery: PendingToolCompactionRecovery | null =
        null;
      const readPendingToolCompactionRecovery =
        (): PendingToolCompactionRecovery | null =>
          pendingToolCompactionRecovery;
      async function prepareCompactionContinuation(
        initialAssembly: ReadyOrNeedsCompactionAssembly,
        initialLoaded: AllowedContextSourceLoad,
        initialSnapshotId: string,
        resumeState?: CompactionResumeState,
      ): Promise<InitialCompactionPreparation> {
        let assembled: ReadyOrNeedsCompactionAssembly = initialAssembly;
        let activeLoaded = initialLoaded;
        let activeSnapshotId = initialSnapshotId;
        let providerAttemptsUsed = resumeState?.providerAttemptsUsed ?? 0;
        let summaryAttemptCount = resumeState?.summaryAttemptCount ?? 0;
        let compactionProviderPlan: ReadyProviderPlan | null =
          resumeState?.plan ?? null;
        let compactionRegistration: RegisteredOperation | null =
          resumeState?.registration ?? null;
        let lastSummaryPhase: SummaryPhaseResult | null = null;
        const initialToolPredecessor = resumeState?.predecessor ?? null;
        const completedToolFrame = resumeState?.completedToolFrame ?? null;
        const readCompactionProviderPlan = (): ReadyProviderPlan | null =>
          compactionProviderPlan;
        const readCompactionRegistration = (): RegisteredOperation | null =>
          compactionRegistration;
        let localPassIndex = 0;
        let passesUsed = resumeState?.passesUsed ?? 0;
        let initialToolChoice: "auto" | "none" = "auto";
        let effectiveKeepRecentTokens =
          resumeState?.effectiveKeepRecentTokens ??
          compactionConfig?.retention.keepRecentTokens ??
          0;
        while (assembled.status === "needs_compaction") {
          if (compactionConfig === null) {
            return incomplete(
              compactionInput.admission.operationId,
              "context",
              "invalid_compaction_configuration",
            );
          }
          const activeCompaction = compactionConfig;
          const needsCompactionForPass = assembled;
          if (passesUsed >= activeCompaction.maxPasses) {
            return incomplete(
              compactionInput.admission.operationId,
              "context",
              "needs_compaction",
              lastSummaryPhase?.dispatch.receipt.admission.attemptId ?? null,
              lastSummaryPhase?.outcome.kind ?? null,
            );
          }
          const activeRunPlan = readCompactionProviderPlan();
          if (
            localPassIndex > 0 &&
            (activeRunPlan === null ||
              providerAttemptsUsed + 2 >
                activeRunPlan.runPolicy.maxProviderAttempts)
          ) {
            return incomplete(
              compactionInput.admission.operationId,
              "policy",
              "attempt_limit",
              lastSummaryPhase?.dispatch.receipt.admission.attemptId ?? null,
              lastSummaryPhase?.outcome.kind ?? null,
            );
          }
          localPassIndex += 1;
          const compactionSnapshotId = activeSnapshotId;
          type PlannedCompactionPlan = Extract<
            Awaited<ReturnType<typeof planConversationCompaction>>,
            { status: "planned" }
          >;
          type EarlierCompactionPlan =
            | Readonly<{
                status: "planned";
                plan: PlannedCompactionPlan;
                target: number;
              }>
            | Readonly<{ status: "stopped"; reason: string }>;
          const findEarlierCompactionPlan = async (
            initialTarget: number,
            currentCheckpointThroughSeq: string,
          ): Promise<EarlierCompactionPlan> => {
            let target = initialTarget;
            let attempts = 0;
            while (true) {
              if (isAborted(abortSignal)) {
                return { status: "stopped", reason: "pre_aborted" };
              }
              attempts += 1;
              const candidateRetention = {
                ...activeCompaction.retention,
                revision: `${activeCompaction.retention.revision}/residual-v1/${target}`,
                keepRecentTokens: target,
              };
              const candidatePlan = await planConversationCompaction(
                needsCompactionForPass,
                candidateRetention,
                abortSignal,
              );
              if (candidatePlan.status === "planned") {
                if (
                  BigInt(candidatePlan.candidate.throughSeq) <=
                  BigInt(currentCheckpointThroughSeq)
                ) {
                  return {
                    status: "stopped",
                    reason: "no_compaction_progress",
                  };
                }
                return { status: "planned", plan: candidatePlan, target };
              }
              if (candidatePlan.status !== "not_applicable") {
                return {
                  status: "stopped",
                  reason:
                    candidatePlan.reason === "cancelled"
                      ? "pre_aborted"
                      : candidatePlan.reason,
                };
              }
              if (target === 0 || attempts >= 54) {
                return { status: "stopped", reason: "no_new_prefix" };
              }
              target = Math.floor(target / 2);
            }
          };
          let compactionPlan: Awaited<
            ReturnType<typeof planConversationCompaction>
          >;
          try {
            if (localPassIndex === 1) {
              const firstPassRetention = {
                ...activeCompaction.retention,
                keepRecentTokens: effectiveKeepRecentTokens,
              };
              compactionPlan = await planConversationCompaction(
                needsCompactionForPass,
                firstPassRetention,
                abortSignal,
              );
              const checkpoint = activeLoaded.checkpoint;
              const checkpointThroughSeq = checkpoint?.throughSeq ?? "0";
              const checkpointSourceRefs = checkpoint?.sourceRefs ?? [];
              const hasValidCoverageFloor =
                checkpoint === null ||
                activeLoaded.checkpointGeneration !== null;
              const triggerSeq = BigInt(
                needsCompactionForPass.validatedInput.originalInput.turn.trigger
                  .source.seq,
              );
              const hasUncoveredEligibleSource =
                hasValidCoverageFloor &&
                needsCompactionForPass.validatedInput.originalInput.messages.some(
                  (message) => {
                    const sourceRef = message.sourceRef;
                    return (
                      sourceRef !== null &&
                      BigInt(sourceRef.seq) > BigInt(checkpointThroughSeq) &&
                      BigInt(sourceRef.seq) < triggerSeq &&
                      !checkpointSourceRefs.some((checkpointSourceRef) =>
                        isDeepStrictEqual(checkpointSourceRef, sourceRef),
                      )
                    );
                  },
                );
              if (
                compactionPlan.status === "not_applicable" &&
                compactionPlan.reason === "no_new_prefix" &&
                hasValidCoverageFloor &&
                hasUncoveredEligibleSource
              ) {
                const earlierPlan = await findEarlierCompactionPlan(
                  Math.floor(effectiveKeepRecentTokens / 2),
                  checkpointThroughSeq,
                );
                if (earlierPlan.status !== "planned") {
                  return incomplete(
                    compactionInput.admission.operationId,
                    "context",
                    earlierPlan.reason,
                    lastSummaryPhase?.dispatch.receipt.admission.attemptId ??
                      null,
                    lastSummaryPhase?.outcome.kind ?? null,
                  );
                }
                compactionPlan = earlierPlan.plan;
                effectiveKeepRecentTokens = earlierPlan.target;
              }
            } else {
              const currentCheckpointThroughSeq =
                activeLoaded.checkpoint?.throughSeq;
              if (
                currentCheckpointThroughSeq === undefined ||
                activeLoaded.checkpointGeneration === null
              ) {
                return incomplete(
                  compactionInput.admission.operationId,
                  "context",
                  "checkpoint_generation_unavailable",
                  lastSummaryPhase?.dispatch.receipt.admission.attemptId ??
                    null,
                  lastSummaryPhase?.outcome.kind ?? null,
                );
              }
              const earlierPlan = await findEarlierCompactionPlan(
                Math.floor(effectiveKeepRecentTokens / 2),
                currentCheckpointThroughSeq,
              );
              if (earlierPlan.status !== "planned") {
                return incomplete(
                  compactionInput.admission.operationId,
                  "context",
                  earlierPlan.reason,
                  lastSummaryPhase?.dispatch.receipt.admission.attemptId ??
                    null,
                  lastSummaryPhase?.outcome.kind ?? null,
                );
              }
              compactionPlan = earlierPlan.plan;
              effectiveKeepRecentTokens = earlierPlan.target;
            }
          } catch {
            return incomplete(
              compactionInput.admission.operationId,
              "context",
              isAborted(abortSignal)
                ? "pre_aborted"
                : "compaction_plan_unavailable",
              lastSummaryPhase?.dispatch.receipt.admission.attemptId ?? null,
              lastSummaryPhase?.outcome.kind ?? null,
            );
          }
          if (compactionPlan.status !== "planned") {
            return incomplete(
              compactionInput.admission.operationId,
              "context",
              compactionPlan.reason,
              lastSummaryPhase?.dispatch.receipt.admission.attemptId ?? null,
              lastSummaryPhase?.outcome.kind ?? null,
            );
          }

          type CountedPreviewPhase = OpenClawCompactionPreviewPhase &
            Readonly<{ countEvidence: ConversationRuntimeCountEvidence }>;
          let selectedPlan = compactionPlan;
          let selectedPreviewPhases: readonly CountedPreviewPhase[] | null =
            null;
          const initialPrefixCount =
            selectedPlan.messagesToSummarize.length +
            selectedPlan.turnPrefixMessages.length;
          let earlierCutCount = 0;
          const summaryBudget = activeCompaction.budgetProfile;
          const availableSummaryInput =
            BigInt(summaryBudget.window) -
            BigInt(summaryBudget.outputReserve) -
            BigInt(summaryBudget.safetyMargin);
          if (availableSummaryInput < 0n) {
            return incomplete(
              compactionInput.admission.operationId,
              "context",
              "invalid_compaction_configuration",
              lastSummaryPhase?.dispatch.receipt.admission.attemptId ?? null,
              lastSummaryPhase?.outcome.kind ?? null,
            );
          }

          const tryEarlierCut = async (): Promise<
            | Readonly<{ status: "advanced" }>
            | Readonly<{ status: "stopped"; reason: string }>
          > => {
            if (isAborted(abortSignal)) {
              return { status: "stopped", reason: "pre_aborted" };
            }
            if (earlierCutCount >= initialPrefixCount) {
              return { status: "stopped", reason: "no_compaction_progress" };
            }
            let earlierPlan: Awaited<
              ReturnType<typeof planEarlierConversationCompaction>
            >;
            try {
              earlierPlan = await planEarlierConversationCompaction(
                needsCompactionForPass,
                selectedPlan,
                abortSignal,
              );
            } catch {
              return {
                status: "stopped",
                reason: isAborted(abortSignal)
                  ? "pre_aborted"
                  : "compaction_plan_unavailable",
              };
            }
            if (earlierPlan.status !== "planned") {
              return {
                status: "stopped",
                reason:
                  earlierPlan.status === "blocked" &&
                  earlierPlan.reason === "cancelled"
                    ? "pre_aborted"
                    : earlierPlan.status === "not_applicable"
                      ? "summary_capacity"
                      : earlierPlan.reason,
              };
            }
            if (
              earlierPlan.messagesToSummarize.length +
                earlierPlan.turnPrefixMessages.length >=
                selectedPlan.messagesToSummarize.length +
                  selectedPlan.turnPrefixMessages.length ||
              earlierPlan.messagesToSummarize.length +
                earlierPlan.turnPrefixMessages.length >=
                initialPrefixCount ||
              BigInt(earlierPlan.candidate.throughSeq) >=
                BigInt(selectedPlan.candidate.throughSeq)
            ) {
              return { status: "stopped", reason: "no_compaction_progress" };
            }
            earlierCutCount += 1;
            selectedPlan = earlierPlan;
            effectiveKeepRecentTokens = earlierPlan.retention.keepRecentTokens;
            return { status: "advanced" };
          };

          while (selectedPreviewPhases === null) {
            if (isAborted(abortSignal)) {
              return incomplete(
                compactionInput.admission.operationId,
                "context",
                "pre_aborted",
                lastSummaryPhase?.dispatch.receipt.admission.attemptId ?? null,
                lastSummaryPhase?.outcome.kind ?? null,
              );
            }
            const preview = await previewOpenClawCompaction({
              plan: selectedPlan,
              summaryProfile:
                activeCompaction.summaryProfile.profile.modelProfile,
              contextWindow: summaryBudget.window,
              promptFormat: activeCompaction.promptFormat,
              ...(abortSignal === undefined ? {} : { abortSignal }),
            });
            if (preview.status === "stopped") {
              return incomplete(
                compactionInput.admission.operationId,
                "context",
                preview.reason === "cancelled" ? "pre_aborted" : preview.reason,
                lastSummaryPhase?.dispatch.receipt.admission.attemptId ?? null,
                lastSummaryPhase?.outcome.kind ?? null,
              );
            }
            if (preview.status === "not_complete") {
              const earlier = await tryEarlierCut();
              if (earlier.status === "stopped") {
                return incomplete(
                  compactionInput.admission.operationId,
                  "context",
                  earlier.reason,
                  lastSummaryPhase?.dispatch.receipt.admission.attemptId ??
                    null,
                  lastSummaryPhase?.outcome.kind ?? null,
                );
              }
              continue;
            }
            if (preview.phases.length === 0) {
              return incomplete(
                compactionInput.admission.operationId,
                "context",
                "no_compaction_prefix",
                lastSummaryPhase?.dispatch.receipt.admission.attemptId ?? null,
                lastSummaryPhase?.outcome.kind ?? null,
              );
            }

            const fixedOutputCapacityFailure = preview.phases.some(
              (phase) =>
                phase.maxOutputTokens >
                  activeCompaction.summaryProfile.profile.modelProfile
                    .maxOutputTokens ||
                phase.maxOutputTokens > summaryBudget.outputReserve,
            );
            if (fixedOutputCapacityFailure) {
              return incomplete(
                compactionInput.admission.operationId,
                "context",
                "summary_capacity",
                lastSummaryPhase?.dispatch.receipt.admission.attemptId ?? null,
                lastSummaryPhase?.outcome.kind ?? null,
              );
            }

            const countedPhases: CountedPreviewPhase[] = [];
            let needsEarlierCut = false;
            for (const phase of preview.phases) {
              if (isAborted(abortSignal)) {
                return incomplete(
                  compactionInput.admission.operationId,
                  "context",
                  "pre_aborted",
                  lastSummaryPhase?.dispatch.receipt.admission.attemptId ??
                    null,
                  lastSummaryPhase?.outcome.kind ?? null,
                );
              }
              let counted: Awaited<ReturnType<typeof countInput>>;
              try {
                const phaseCountInput = createFreshSourceCountInput({
                  countInput,
                  contextPort,
                  principalId: compactionInput.admission.principalId,
                  turn,
                  scope: activeLoaded.scope,
                  readStamp: activeLoaded.readStamp,
                });
                counted = await phaseCountInput(
                  phase.countProjection,
                  abortSignal,
                );
              } catch {
                return incomplete(
                  compactionInput.admission.operationId,
                  "context",
                  "count_unavailable",
                  lastSummaryPhase?.dispatch.receipt.admission.attemptId ??
                    null,
                  lastSummaryPhase?.outcome.kind ?? null,
                );
              }
              if (counted.status !== "counted") {
                return incomplete(
                  compactionInput.admission.operationId,
                  "context",
                  counted.status,
                  lastSummaryPhase?.dispatch.receipt.admission.attemptId ??
                    null,
                  lastSummaryPhase?.outcome.kind ?? null,
                );
              }
              const parsedEvidence =
                conversationRuntimeCountEvidenceSchema.safeParse({
                  requestDigest: counted.requestDigest,
                  projectionDigest: counted.projectionDigest,
                  inputTokens: counted.inputTokens,
                  method: counted.method,
                });
              if (
                !parsedEvidence.success ||
                parsedEvidence.data.requestDigest !==
                  phase.countProjection.requestDigest ||
                parsedEvidence.data.projectionDigest !==
                  phase.countProjection.projectionDigest
              ) {
                return incomplete(
                  compactionInput.admission.operationId,
                  "context",
                  "invalid_count",
                  lastSummaryPhase?.dispatch.receipt.admission.attemptId ??
                    null,
                  lastSummaryPhase?.outcome.kind ?? null,
                );
              }
              if (
                BigInt(parsedEvidence.data.inputTokens) >
                  BigInt(summaryBudget.maxInputTokens) ||
                BigInt(parsedEvidence.data.inputTokens) > availableSummaryInput
              ) {
                needsEarlierCut = true;
                break;
              }
              countedPhases.push({
                ...phase,
                countEvidence: parsedEvidence.data,
              });
            }
            if (needsEarlierCut) {
              const earlier = await tryEarlierCut();
              if (earlier.status === "stopped") {
                return incomplete(
                  compactionInput.admission.operationId,
                  "context",
                  earlier.reason,
                  lastSummaryPhase?.dispatch.receipt.admission.attemptId ??
                    null,
                  lastSummaryPhase?.outcome.kind ?? null,
                );
              }
              continue;
            }
            selectedPreviewPhases = deepFreeze(countedPhases);
          }

          compactionPlan = selectedPlan;
          const plannedPhases = selectedPreviewPhases.map(({ phase }) => phase);
          if (plannedPhases.length === 0) {
            return incomplete(
              compactionInput.admission.operationId,
              "context",
              "no_compaction_prefix",
            );
          }

          let previousCheckpoint: ConversationRuntimeCompactionSource["previousCheckpoint"];
          if (activeLoaded.checkpoint === null) {
            previousCheckpoint = null;
          } else if (activeLoaded.checkpointGeneration === null) {
            return incomplete(
              compactionInput.admission.operationId,
              "context",
              "checkpoint_generation_unavailable",
            );
          } else {
            previousCheckpoint = {
              id: activeLoaded.checkpoint.id,
              revision: activeLoaded.checkpoint.revision,
              summaryDigest: activeLoaded.checkpointGeneration.summaryDigest,
            };
          }

          const proposal = await checkpointPort.prepareGenerated({
            principalId: compactionInput.admission.principalId,
            turn,
            throughSeq: compactionPlan.candidate.throughSeq,
          });
          if (proposal.status !== "prepared") {
            return incomplete(
              compactionInput.admission.operationId,
              "context",
              proposal.status,
            );
          }
          const compactionSource: ConversationRuntimeCompactionSource = {
            turn,
            scope: activeLoaded.scope,
            readStamp: activeLoaded.readStamp,
            sourceSnapshotId: compactionSnapshotId,
            proposal: proposal.proposal,
            previousCheckpoint,
            promptFormatRevision: activeCompaction.promptFormat.revision,
            plannedPhases,
          };
          const phaseResults: SummaryPhaseResult[] = [];
          const compactionState: {
            failure: Readonly<{
              stage: NotCompletedStage;
              reason: string;
              attemptId: string | null;
              providerOutcomeKind: HostProviderOutcomeKind | null;
            }> | null;
          } = { failure: null };
          const stopCompaction = (
            stage: NotCompletedStage,
            reason: string,
            attemptId: string | null = null,
            providerOutcomeKind: HostProviderOutcomeKind | null = null,
          ): never => {
            compactionState.failure = {
              stage,
              reason,
              attemptId,
              providerOutcomeKind,
            };
            throw new Error("Private runtime compaction was stopped.");
          };

          const bridge = await runOpenClawCompaction({
            plan: compactionPlan,
            summaryProfile:
              activeCompaction.summaryProfile.profile.modelProfile,
            contextWindow: activeCompaction.budgetProfile.window,
            promptFormat: activeCompaction.promptFormat,
            observedAt: () => new Date().toISOString(),
            ...(abortSignal === undefined ? {} : { abortSignal }),
            executeAttempt: async (
              attemptInput: OpenClawCompactionAttemptInput,
            ) => {
              const expectedAttemptId =
                (phaseResults.at(-1) ?? lastSummaryPhase)?.dispatch.receipt
                  .admission.attemptId ?? null;
              if (
                isAborted(abortSignal) ||
                attemptInput.turn.operationId !== turn.operationId ||
                attemptInput.source.operationId !== turn.operationId ||
                attemptInput.source.snapshotId !== compactionSnapshotId
              ) {
                return stopCompaction(
                  "context",
                  isAborted(abortSignal) ? "pre_aborted" : "candidate_mismatch",
                  expectedAttemptId,
                );
              }

              const selectedPhase = selectedPreviewPhases[phaseResults.length];
              if (
                selectedPhase === undefined ||
                attemptInput.phase !== selectedPhase.phase ||
                attemptInput.maxOutputTokens !==
                  selectedPhase.maxOutputTokens ||
                !isDeepStrictEqual(
                  attemptInput.actualPreview,
                  selectedPhase.actualPreview,
                ) ||
                !isDeepStrictEqual(
                  attemptInput.countProjection,
                  selectedPhase.countProjection,
                ) ||
                !isDeepStrictEqual(
                  attemptInput.candidate,
                  selectedPlan.candidate,
                ) ||
                !isDeepStrictEqual(
                  attemptInput.scopeBinding,
                  selectedPlan.scopeBinding,
                )
              ) {
                return stopCompaction(
                  "context",
                  "candidate_mismatch",
                  expectedAttemptId,
                );
              }

              let counted: Awaited<ReturnType<typeof countInput>>;
              try {
                const phaseCountInput = createFreshSourceCountInput({
                  countInput: async (projection, signal) => {
                    if (
                      isAborted(signal) ||
                      !isDeepStrictEqual(
                        projection,
                        selectedPhase.countProjection,
                      )
                    ) {
                      return { status: "unavailable" };
                    }
                    return {
                      status: "counted",
                      ...selectedPhase.countEvidence,
                    };
                  },
                  contextPort,
                  principalId: compactionInput.admission.principalId,
                  turn,
                  scope: compactionSource.scope,
                  readStamp: compactionSource.readStamp,
                });
                counted = await phaseCountInput(
                  attemptInput.countProjection,
                  abortSignal,
                );
              } catch {
                return stopCompaction(
                  "context",
                  "count_unavailable",
                  expectedAttemptId,
                  phaseResults.at(-1)?.outcome.kind ??
                    lastSummaryPhase?.outcome.kind ??
                    null,
                );
              }
              if (counted.status !== "counted") {
                return stopCompaction(
                  "context",
                  counted.status,
                  expectedAttemptId,
                  phaseResults.at(-1)?.outcome.kind ??
                    lastSummaryPhase?.outcome.kind ??
                    null,
                );
              }
              const countEvidence =
                conversationRuntimeCountEvidenceSchema.safeParse({
                  requestDigest: counted.requestDigest,
                  projectionDigest: counted.projectionDigest,
                  inputTokens: counted.inputTokens,
                  method: counted.method,
                });
              if (
                !countEvidence.success ||
                countEvidence.data.requestDigest !==
                  attemptInput.countProjection.requestDigest ||
                countEvidence.data.projectionDigest !==
                  attemptInput.countProjection.projectionDigest
              ) {
                return stopCompaction(
                  "context",
                  "invalid_count",
                  expectedAttemptId,
                  phaseResults.at(-1)?.outcome.kind ??
                    lastSummaryPhase?.outcome.kind ??
                    null,
                );
              }

              const summaryBudget = activeCompaction.budgetProfile;
              const availableSummaryInput =
                BigInt(summaryBudget.window) -
                BigInt(summaryBudget.outputReserve) -
                BigInt(summaryBudget.safetyMargin);
              if (
                attemptInput.maxOutputTokens >
                  activeCompaction.summaryProfile.profile.modelProfile
                    .maxOutputTokens ||
                attemptInput.maxOutputTokens > summaryBudget.outputReserve ||
                BigInt(countEvidence.data.inputTokens) >
                  BigInt(summaryBudget.maxInputTokens) ||
                availableSummaryInput < 0n ||
                BigInt(countEvidence.data.inputTokens) > availableSummaryInput
              ) {
                return stopCompaction(
                  "context",
                  "summary_capacity",
                  expectedAttemptId,
                  phaseResults.at(-1)?.outcome.kind ??
                    lastSummaryPhase?.outcome.kind ??
                    null,
                );
              }

              let summaryAvailability: ReadyProviderPlan["availability"];
              let summarySemantic: ReadyProviderPlan["semantic"];
              let summaryWorstCase: ReadyProviderPlan["worstCase"];
              let summaryExpectedBudgetRevision: number;
              let summaryNode: HostNode;

              if (compactionProviderPlan === null) {
                let rawPlan: unknown;
                try {
                  rawPlan = await prepareProviderPlan(
                    structuredClone({
                      turn,
                      leaseExpiresAt: compactionAcquireResult.leaseExpiresAt,
                      purpose: "compaction" as const,
                      requestKind: "summary" as const,
                      profile: activeCompaction.summaryProfile,
                      maxOutputTokens: attemptInput.maxOutputTokens,
                      countEvidence: countEvidence.data,
                    }),
                  );
                } catch {
                  return stopCompaction("policy", "unavailable");
                }
                const parsedPlan = providerPlanSchema.safeParse(rawPlan);
                if (!parsedPlan.success || parsedPlan.data.status !== "ready") {
                  return stopCompaction(
                    "policy",
                    parsedPlan.success ? "unavailable" : "invalid_input",
                  );
                }
                const candidatePlan = parsedPlan.data;
                if (
                  !candidatePlan.runPolicy.approvedProfileDigests.includes(
                    activeCompaction.summaryProfile.digest,
                  ) ||
                  !candidatePlan.runPolicy.approvedProfileDigests.includes(
                    providerProfile!.digest,
                  ) ||
                  candidatePlan.runPolicy.maxProviderAttempts <
                    plannedPhases.length + 1 ||
                  candidatePlan.worstCase.outputTokens !==
                    attemptInput.maxOutputTokens ||
                  candidatePlan.worstCase.inputTokens <
                    countEvidence.data.inputTokens
                ) {
                  return stopCompaction("policy", "invalid_input");
                }
                const registration = await operationService.register({
                  operationId: turn.operationId,
                  scopeKeyDigest: authorityPort.providerScopeKeyDigest({
                    principalId: compactionInput.admission.principalId,
                    threadId: turn.threadId,
                    epoch: turn.epoch,
                  }),
                  runtimeRevision: compactionHostConfig!.runtimeRevision,
                  authorization: candidatePlan.authorization,
                  runPolicy: candidatePlan.runPolicy,
                  reservation: candidatePlan.reservation,
                  firstNode: {
                    logicalNodeKey: "first-compaction-summary",
                    snapshotId: compactionSnapshotId,
                    purpose: "compaction",
                    profile: activeCompaction.summaryProfile,
                    requestKind: "summary",
                    preview: attemptInput.actualPreview,
                    boundary,
                    worstCase: candidatePlan.worstCase,
                  },
                });
                if (registration.status !== "registered") {
                  return stopCompaction(
                    "registration",
                    registration.status === "replayed"
                      ? "existing_registration"
                      : registration.status,
                  );
                }
                compactionProviderPlan = candidatePlan;
                compactionRegistration = {
                  status: "registered",
                  receipt: registration.receipt,
                };
                summaryAvailability = candidatePlan.availability;
                summarySemantic = candidatePlan.semantic;
                summaryWorstCase = candidatePlan.worstCase;
                summaryExpectedBudgetRevision = 1;
                summaryNode = {
                  ...registration.receipt.firstNode,
                  predecessorNodeId: null,
                  allowedPredecessorOutcome: null,
                };
              } else {
                const activeProviderPlan = compactionProviderPlan;
                if (activeProviderPlan === null) {
                  return stopCompaction("policy", "candidate_mismatch");
                }
                const predecessor =
                  phaseResults.at(-1) ??
                  lastSummaryPhase ??
                  initialToolPredecessor;
                const isSeedToolPredecessor =
                  predecessor !== null &&
                  predecessor === initialToolPredecessor &&
                  phaseResults.length === 0 &&
                  lastSummaryPhase === null;
                const predecessorFinish = predecessor?.finish ?? null;
                const predecessorOutcome = predecessor?.outcome ?? null;
                if (
                  !predecessor ||
                  predecessorFinish === null ||
                  predecessorOutcome === null ||
                  (isSeedToolPredecessor
                    ? predecessorOutcome.kind !== "tool_continuation"
                    : predecessorOutcome.kind !== "summary") ||
                  predecessorFinish.receipt.firstTerminal === null
                ) {
                  return stopCompaction(
                    "dispatch",
                    "candidate_mismatch",
                    expectedAttemptId,
                  );
                }
                const nextOrdinal = predecessor.node.ordinal + 1;
                if (
                  activeProviderPlan.runPolicy.maxProviderAttempts <
                  nextOrdinal + (plannedPhases.length - phaseResults.length)
                ) {
                  return stopCompaction(
                    "policy",
                    "attempt_limit",
                    predecessor.dispatch.receipt.admission.attemptId,
                    predecessorOutcome.kind,
                  );
                }
                let rawContinuationPlan: unknown;
                try {
                  rawContinuationPlan = await prepareContinuationPlan(
                    structuredClone({
                      turn,
                      runPolicy: activeProviderPlan.runPolicy,
                      reservation: activeProviderPlan.reservation,
                      nextOrdinal,
                      purpose: "compaction" as const,
                      requestKind: "summary" as const,
                      profile: activeCompaction.summaryProfile,
                      maxOutputTokens: attemptInput.maxOutputTokens,
                      countEvidence: countEvidence.data,
                    }),
                  );
                } catch {
                  return stopCompaction(
                    "policy",
                    "unavailable",
                    predecessor.dispatch.receipt.admission.attemptId,
                    predecessorOutcome.kind,
                  );
                }
                const parsedContinuation =
                  continuationPlanSchema.safeParse(rawContinuationPlan);
                if (
                  !parsedContinuation.success ||
                  parsedContinuation.data.status !== "ready"
                ) {
                  return stopCompaction(
                    "policy",
                    parsedContinuation.success
                      ? "unavailable"
                      : "invalid_input",
                    predecessor.dispatch.receipt.admission.attemptId,
                    predecessorOutcome.kind,
                  );
                }
                const continuation = parsedContinuation.data;
                if (
                  !activeProviderPlan.runPolicy.approvedProfileDigests.includes(
                    activeCompaction.summaryProfile.digest,
                  ) ||
                  continuation.worstCase.outputTokens !==
                    attemptInput.maxOutputTokens ||
                  continuation.worstCase.inputTokens <
                    countEvidence.data.inputTokens
                ) {
                  return stopCompaction(
                    "policy",
                    "invalid_input",
                    predecessor.dispatch.receipt.admission.attemptId,
                    predecessorOutcome.kind,
                  );
                }
                const appended = await nodeService.append({
                  operationId: turn.operationId,
                  predecessor: {
                    nodeId: predecessor.node.nodeId,
                    attemptId: predecessor.dispatch.receipt.admission.attemptId,
                    resultEventDigest:
                      predecessorFinish.receipt.firstTerminal.eventDigest,
                  },
                  node: {
                    logicalNodeKey: `compaction-${nextOrdinal}-${attemptInput.phase}`,
                    snapshotId: compactionSnapshotId,
                    purpose: "compaction",
                    profile: activeCompaction.summaryProfile,
                    requestKind: "summary",
                    preview: attemptInput.actualPreview,
                    boundary,
                    worstCase: continuation.worstCase,
                  },
                });
                if (appended.status !== "appended") {
                  return stopCompaction(
                    "registration",
                    appended.status === "replayed"
                      ? "existing_attempt"
                      : appended.status,
                    predecessor.dispatch.receipt.admission.attemptId,
                    predecessorOutcome.kind,
                  );
                }
                summaryAvailability = continuation.availability;
                summarySemantic = continuation.semantic;
                summaryWorstCase = continuation.worstCase;
                summaryExpectedBudgetRevision =
                  predecessorFinish.receipt.admission.budgetRevisionAfter;
                summaryNode = appended.node;
              }

              if (
                compactionProviderPlan === null ||
                compactionRegistration === null
              ) {
                return stopCompaction("registration", "candidate_mismatch");
              }
              let abortedBeforeIssue = false;
              const summaryBeginInput: ConversationRuntimeBeginDispatchInput = {
                operationId: turn.operationId,
                nodeId: summaryNode.nodeId,
                snapshotId: compactionSnapshotId,
                profile: activeCompaction.summaryProfile,
                requestKind: "summary",
                preview: attemptInput.actualPreview,
                expectedAuthorizationRevision:
                  compactionRegistration.receipt.authorization.revision,
                expectedBudgetRevision: summaryExpectedBudgetRevision,
                availability: summaryAvailability,
                semantic: summarySemantic,
                costEvidence: {
                  countEvidence: countEvidence.data,
                  costPolicyRef:
                    activeCompaction.summaryProfile.profile.costPolicyRef,
                  worstCase: summaryWorstCase,
                },
                boundary,
                authorizeWithin: authorizeWithOperationalBudget(
                  (transaction, identity) => {
                    if (isAborted(abortSignal)) {
                      abortedBeforeIssue = true;
                      return Promise.resolve({ status: "denied" as const });
                    }
                    return authorityPort.authorizeCompactionWithin(
                      transaction,
                      {
                        principalId: compactionInput.admission.principalId,
                        workerId: compactionInput.workerId,
                        source: compactionSource,
                        phase: attemptInput.phase,
                      },
                      identity,
                    );
                  },
                  {
                    ordinal: summaryNode.ordinal,
                    reservedNanoUsd: summaryWorstCase.nanoUsd,
                    fixtureNamespace,
                    turn,
                  },
                  operationalBudgetRepository,
                  reserveReplyUsageWithin,
                ),
              };
              const issued =
                await attemptService.beginDispatch(summaryBeginInput);
              if (issued.status !== "issued") {
                return stopCompaction(
                  "dispatch",
                  abortedBeforeIssue
                    ? "pre_aborted"
                    : issued.status === "replayed"
                      ? "existing_attempt"
                      : issued.status,
                  summaryNode.ordinal > 1
                    ? ((phaseResults.at(-1) ?? lastSummaryPhase)?.dispatch
                        .receipt.admission.attemptId ?? null)
                    : null,
                );
              }

              const outcome = await executeOpenAISummary({
                context: attemptInput.summaryContext,
                source: attemptInput.source,
                attempt: {
                  attemptId: issued.receipt.admission.attemptId,
                  ordinal: issued.receipt.admission.ordinal,
                  purpose: "compaction",
                  modelProfileRevision:
                    activeCompaction.summaryProfile.profile.modelProfile
                      .revision,
                },
                profile: activeCompaction.summaryProfile.profile.modelProfile,
                maxOutputTokens: attemptInput.maxOutputTokens,
                safetyIdentifier: attemptInput.safetyIdentifier,
                allowedReturnedModels:
                  activeCompaction.summaryProfile.profile.allowedReturnedModels,
                boundary: issued.boundary,
                observedAt: attemptInput.observedAt,
              });
              let finish: Awaited<ReturnType<typeof issued.finish>>;
              try {
                finish = await issued.finish(outcome);
              } catch {
                return stopCompaction(
                  "loop",
                  "finish_unavailable",
                  issued.receipt.admission.attemptId,
                  outcome.kind,
                );
              }
              if (
                finish.status !== "recorded" &&
                finish.status !== "replayed"
              ) {
                return stopCompaction(
                  "loop",
                  finish.status,
                  issued.receipt.admission.attemptId,
                  outcome.kind,
                );
              }
              const terminal = finish.receipt.firstTerminal;
              const firstTerminalMatches =
                finish.disposition === "first_terminal" &&
                finish.event.sequence === 1 &&
                finish.event.kind === "result" &&
                terminal !== null &&
                terminal.sequence === 1 &&
                terminal.kind === "result" &&
                finish.event.eventDigest === terminal.eventDigest &&
                isDeepStrictEqual(finish.event.payload, terminal.payload) &&
                finish.receipt.admission.operationId === turn.operationId &&
                finish.receipt.admission.attemptId ===
                  issued.receipt.admission.attemptId &&
                finish.receipt.admission.nodeId === summaryNode.nodeId &&
                finish.receipt.admission.ordinal === summaryNode.ordinal &&
                finish.receipt.admission.purpose === "compaction" &&
                finish.receipt.admission.snapshotId === compactionSnapshotId &&
                outcome.observation.operationId === turn.operationId &&
                outcome.observation.attemptId ===
                  issued.receipt.admission.attemptId &&
                outcome.observation.ordinal === summaryNode.ordinal &&
                outcome.observation.purpose === "compaction" &&
                outcome.observation.snapshotId === compactionSnapshotId;
              if (
                !firstTerminalMatches ||
                !conversationRuntimeOutcomeMatchesFirstTerminal(
                  outcome,
                  finish.receipt,
                  activeCompaction.summaryProfile,
                )
              ) {
                return stopCompaction(
                  "loop",
                  "candidate_mismatch",
                  issued.receipt.admission.attemptId,
                  outcome.kind,
                );
              }
              if (
                outcome.kind === "summary" &&
                (finish.receipt.nativeState.providerOutcome !==
                  "runtime_known" ||
                  finish.receipt.nativeState.validationOutcome !==
                    "validated" ||
                  finish.receipt.nativeState.publicationOutcome !== "withheld")
              ) {
                return stopCompaction(
                  "loop",
                  "candidate_mismatch",
                  issued.receipt.admission.attemptId,
                  outcome.kind,
                );
              }
              phaseResults.push({
                phase: attemptInput.phase,
                nodeId: summaryNode.nodeId,
                outcome,
                dispatch: issued,
                node: summaryNode,
                finish,
              });
              return outcome;
            },
          });

          summaryAttemptCount += phaseResults.length;
          providerAttemptsUsed += phaseResults.length;
          if (bridge.status !== "generated") {
            const lastPhase = phaseResults.at(-1);
            return incomplete(
              compactionInput.admission.operationId,
              compactionState.failure?.stage ?? "loop",
              compactionState.failure?.reason ?? bridge.reason,
              compactionState.failure?.attemptId ??
                lastPhase?.dispatch.receipt.admission.attemptId ??
                null,
              compactionState.failure?.providerOutcomeKind ??
                lastPhase?.outcome.kind ??
                null,
            );
          }
          if (
            compactionProviderPlan === null ||
            compactionRegistration === null ||
            phaseResults.length !== plannedPhases.length
          ) {
            return incomplete(
              compactionInput.admission.operationId,
              "loop",
              "candidate_mismatch",
              phaseResults.at(-1)?.dispatch.receipt.admission.attemptId ?? null,
              "summary",
            );
          }
          lastSummaryPhase = phaseResults.at(-1) ?? lastSummaryPhase;
          if (lastSummaryPhase === null) {
            return incomplete(
              compactionInput.admission.operationId,
              "loop",
              "candidate_mismatch",
              null,
              "summary",
            );
          }

          const generatedCommit = await checkpointPort.commitGenerated({
            principalId: compactionInput.admission.principalId,
            workerId: compactionInput.workerId,
            source: compactionSource,
            candidate: {
              summary: bridge.summary,
              quality: "complete",
              gaps: [],
            },
            previousSummary: compactionPlan.previousSummary,
            phases: phaseResults.map(({ phase, nodeId, outcome }) => ({
              phase,
              nodeId,
              outcome,
            })),
          });
          if (generatedCommit.status !== "committed") {
            return incomplete(
              compactionInput.admission.operationId,
              "context",
              generatedCommit.status,
              phaseResults.at(-1)?.dispatch.receipt.admission.attemptId ?? null,
              "summary",
            );
          }
          passesUsed += 1;

          const refreshedLoaded = await contextPort.load({
            principalId: compactionInput.admission.principalId,
            turn,
            scopeId: randomUUID(),
            capturedContext,
          });
          if (refreshedLoaded.status !== "allowed") {
            return incomplete(
              compactionInput.admission.operationId,
              "context",
              refreshedLoaded.status === "unavailable"
                ? refreshedLoaded.reason
                : refreshedLoaded.status,
              phaseResults.at(-1)?.dispatch.receipt.admission.attemptId ?? null,
              "summary",
            );
          }
          if (
            refreshedLoaded.checkpoint === null ||
            refreshedLoaded.checkpointGeneration === null ||
            refreshedLoaded.checkpoint.summary !== bridge.summary ||
            refreshedLoaded.checkpointGeneration.summaryDigest !==
              conversationRuntimeCheckpointSummaryDigest(bridge.summary)
          ) {
            return incomplete(
              compactionInput.admission.operationId,
              "context",
              "checkpoint_candidate_mismatch",
              phaseResults.at(-1)?.dispatch.receipt.admission.attemptId ?? null,
              "summary",
            );
          }
          activeLoaded = refreshedLoaded;
          const replySnapshotId = randomUUID();
          activeSnapshotId = replySnapshotId;
          const refreshedCountInput = createFreshSourceCountInput({
            countInput,
            contextPort,
            principalId: compactionInput.admission.principalId,
            turn,
            scope: refreshedLoaded.scope,
            readStamp: refreshedLoaded.readStamp,
            ...(refreshedLoaded.caseBrief === undefined
              ? {}
              : { caseBrief: refreshedLoaded.caseBrief }),
          });
          initialToolChoice =
            compactionProviderPlan !== null &&
            (providerAttemptsUsed + 1 >=
              compactionProviderPlan.runPolicy.maxProviderAttempts ||
              toolCallsUsed >= compactionHostConfig.tools.maxToolCalls)
              ? "none"
              : "auto";
          const refreshedAssembly = await assembleConversationContext(
            {
              turn,
              scope: refreshedLoaded.scope,
              checkpoint: refreshedLoaded.checkpoint,
              messages: refreshedLoaded.messages,
              readStamp: refreshedLoaded.readStamp,
              policy: compactionHostConfig.policy,
              profile: providerProfile!.profile.modelProfile,
              safetyIdentifier: compactionInput.safetyIdentifier,
              snapshotId: replySnapshotId,
              assembledAt: new Date().toISOString(),
              budgetProfile: budgetProfile!,
              ...(refreshedLoaded.caseBrief === undefined
                ? {}
                : { caseBrief: refreshedLoaded.caseBrief?.brief ?? null }),
              ...(completedToolFrame === null ? {} : { completedToolFrame }),
            },
            abortSignal === undefined
              ? {
                  countInput: refreshedCountInput,
                  toolChoice: initialToolChoice,
                }
              : {
                  countInput: refreshedCountInput,
                  signal: abortSignal,
                  toolChoice: initialToolChoice,
                },
          );
          if (refreshedAssembly.status === "blocked") {
            return incomplete(
              compactionInput.admission.operationId,
              "context",
              refreshedAssembly.reason,
              lastSummaryPhase.dispatch.receipt.admission.attemptId,
              "summary",
            );
          }
          if (refreshedAssembly.status === "needs_compaction") {
            assembled = refreshedAssembly;
            if (passesUsed < activeCompaction.maxPasses) {
              continue;
            }
            return incomplete(
              compactionInput.admission.operationId,
              "context",
              "needs_compaction",
              lastSummaryPhase.dispatch.receipt.admission.attemptId,
              "summary",
            );
          }
          assembled = refreshedAssembly;
          break;
        }
        const readyAssembly = assembled;
        const finalRunPlan = readCompactionProviderPlan();
        const finalRegistration = readCompactionRegistration();
        const finalLoaded = activeLoaded;
        const continuationPredecessor =
          lastSummaryPhase ?? initialToolPredecessor;
        const continuationPredecessorFinish =
          lastSummaryPhase?.finish ?? initialToolPredecessor?.finish ?? null;
        const continuationAttemptId =
          continuationPredecessor?.dispatch.receipt.admission.attemptId ?? null;
        const continuationOutcomeKind =
          lastSummaryPhase === null ? "tool_continuation" : "summary";
        if (
          finalRunPlan === null ||
          finalRegistration === null ||
          continuationPredecessor === null ||
          continuationPredecessorFinish === null
        ) {
          return incomplete(
            compactionInput.admission.operationId,
            "loop",
            "candidate_mismatch",
          );
        }
        const replyCountEvidence =
          conversationRuntimeCountEvidenceSchema.safeParse(
            readyAssembly.countEvidence,
          );
        if (!replyCountEvidence.success) {
          return incomplete(
            compactionInput.admission.operationId,
            "context",
            "invalid_count",
            continuationAttemptId,
            continuationOutcomeKind,
          );
        }
        const continuationPurpose = resumeState?.resumePurpose ?? "reply";
        const predecessor = continuationPredecessor;
        if (
          (lastSummaryPhase !== null &&
            lastSummaryPhase.outcome.kind !== "summary") ||
          continuationPredecessorFinish.receipt.firstTerminal === null ||
          (lastSummaryPhase === null &&
            (initialToolPredecessor?.outcome?.kind !== "tool_continuation" ||
              continuationPredecessorFinish.receipt.nativeState
                .providerOutcome !== "runtime_known" ||
              continuationPredecessorFinish.receipt.nativeState
                .validationOutcome !== "validated" ||
              continuationPredecessorFinish.receipt.nativeState
                .publicationOutcome !== "withheld" ||
              continuationPredecessorFinish.receipt.publicationBinding !==
                null))
        ) {
          return incomplete(
            compactionInput.admission.operationId,
            "registration",
            "candidate_mismatch",
            continuationAttemptId,
            continuationOutcomeKind,
          );
        }
        const continuationOrdinal = predecessor.node.ordinal + 1;
        if (
          continuationOrdinal > finalRunPlan.runPolicy.maxProviderAttempts ||
          !finalRunPlan.runPolicy.approvedProfileDigests.includes(
            providerProfile!.digest,
          )
        ) {
          return incomplete(
            compactionInput.admission.operationId,
            "policy",
            "attempt_limit",
            continuationAttemptId,
            continuationOutcomeKind,
          );
        }
        let rawReplyPlan: unknown;
        try {
          rawReplyPlan = await prepareContinuationPlan(
            structuredClone({
              turn,
              runPolicy: finalRunPlan.runPolicy,
              reservation: finalRunPlan.reservation,
              nextOrdinal: continuationOrdinal,
              purpose: continuationPurpose,
              requestKind: "conversation" as const,
              profile: providerProfile!,
              maxOutputTokens:
                providerProfile!.profile.modelProfile.maxOutputTokens,
              countEvidence: replyCountEvidence.data,
            }),
          );
        } catch {
          return incomplete(
            compactionInput.admission.operationId,
            "policy",
            "unavailable",
            continuationAttemptId,
            continuationOutcomeKind,
          );
        }
        const parsedReplyPlan = continuationPlanSchema.safeParse(rawReplyPlan);
        if (
          !parsedReplyPlan.success ||
          parsedReplyPlan.data.status !== "ready"
        ) {
          return incomplete(
            compactionInput.admission.operationId,
            "policy",
            parsedReplyPlan.success ? "unavailable" : "invalid_input",
            continuationAttemptId,
            continuationOutcomeKind,
          );
        }
        const replyPlan = parsedReplyPlan.data;
        if (
          replyPlan.worstCase.outputTokens !==
            providerProfile!.profile.modelProfile.maxOutputTokens ||
          replyPlan.worstCase.inputTokens < replyCountEvidence.data.inputTokens
        ) {
          return incomplete(
            compactionInput.admission.operationId,
            "policy",
            "invalid_input",
            continuationAttemptId,
            continuationOutcomeKind,
          );
        }
        const replySnapshot = readyAssembly.snapshot;
        const appendedReply = await nodeService.append({
          operationId: turn.operationId,
          predecessor: {
            nodeId: predecessor.node.nodeId,
            attemptId: predecessor.dispatch.receipt.admission.attemptId,
            resultEventDigest:
              continuationPredecessorFinish.receipt.firstTerminal.eventDigest,
          },
          node: {
            logicalNodeKey:
              continuationPurpose === "reply"
                ? "compaction-following-reply"
                : `compaction-following-tool-continuation-${continuationOrdinal}`,
            snapshotId: readyAssembly.snapshot.snapshotId,
            purpose: continuationPurpose,
            profile: providerProfile!,
            requestKind: "conversation",
            preview: readyAssembly.actualPreview,
            boundary,
            worstCase: replyPlan.worstCase,
          },
        });
        if (appendedReply.status !== "appended") {
          return incomplete(
            compactionInput.admission.operationId,
            "registration",
            appendedReply.status === "replayed"
              ? "existing_attempt"
              : appendedReply.status,
            predecessor.dispatch.receipt.admission.attemptId,
            continuationOutcomeKind,
          );
        }
        let abortedBeforeReplyIssue = false;
        const replyBeginInput: ConversationRuntimeBeginDispatchInput = {
          operationId: turn.operationId,
          nodeId: appendedReply.node.nodeId,
          snapshotId: readyAssembly.snapshot.snapshotId,
          profile: providerProfile!,
          requestKind: "conversation",
          preview: readyAssembly.actualPreview,
          expectedAuthorizationRevision:
            finalRegistration.receipt.authorization.revision,
          expectedBudgetRevision:
            continuationPredecessorFinish.receipt.admission.budgetRevisionAfter,
          availability: replyPlan.availability,
          semantic: replyPlan.semantic,
          costEvidence: {
            countEvidence: replyCountEvidence.data,
            costPolicyRef: providerProfile!.profile.costPolicyRef,
            worstCase: replyPlan.worstCase,
          },
          boundary,
          authorizeWithin: authorizeWithOperationalBudget(
            (transaction, identity) => {
              if (isAborted(abortSignal)) {
                abortedBeforeReplyIssue = true;
                return Promise.resolve({ status: "denied" as const });
              }
              return authorityPort.authorizeConversationWithin(
                transaction,
                {
                  principalId: compactionInput.admission.principalId,
                  workerId: compactionInput.workerId,
                  turn,
                  scope: finalLoaded.scope,
                  snapshot: replySnapshot,
                  readStamp: finalLoaded.readStamp,
                  ...(finalLoaded.caseBrief === undefined &&
                  finalLoaded.scope.relationshipSupportPolicy === undefined
                    ? {}
                    : { preview: readyAssembly.actualPreview }),
                },
                identity,
              );
            },
            {
              ordinal: appendedReply.node.ordinal,
              reservedNanoUsd: replyPlan.worstCase.nanoUsd,
              fixtureNamespace,
              turn,
            },
            operationalBudgetRepository,
            reserveReplyUsageWithin,
          ),
        };
        const replyDispatch =
          await attemptService.beginDispatch(replyBeginInput);
        if (replyDispatch.status !== "issued") {
          return incomplete(
            compactionInput.admission.operationId,
            "dispatch",
            abortedBeforeReplyIssue
              ? "pre_aborted"
              : replyDispatch.status === "replayed"
                ? "existing_attempt"
                : replyDispatch.status,
            predecessor.dispatch.receipt.admission.attemptId,
            continuationOutcomeKind,
          );
        }
        return {
          status: "prepared",
          assembly: readyAssembly,
          loaded: activeLoaded,
          plan: finalRunPlan,
          registration: finalRegistration,
          dispatch: replyDispatch,
          node: appendedReply.node,
          completedToolFrame,
          providerAttemptsUsed,
          summaryAttemptCount,
          passesUsed,
          effectiveKeepRecentTokens,
          resumePurpose: continuationPurpose,
          initialToolChoice,
        };
      }

      if (assembled.status === "needs_compaction") {
        const preparation = await prepareCompactionContinuation(
          assembled,
          loaded,
          snapshotId,
        );
        if (preparation.status !== "prepared") return preparation;
        assembled = preparation.assembly;
        activeLoaded = preparation.loaded;
        preparedPlanOverride = preparation.plan;
        registrationOverride = preparation.registration;
        dispatchOverride = preparation.dispatch;
        nodeOverride = preparation.node;
        preparedInitialToolChoice = preparation.initialToolChoice;
        completedToolFrame = preparation.completedToolFrame;
        providerAttemptsUsed = preparation.providerAttemptsUsed;
        summaryAttemptCount = preparation.summaryAttemptCount;
        passesUsed = preparation.passesUsed;
        effectiveKeepRecentTokens = preparation.effectiveKeepRecentTokens;
      }
      for (;;) {
        if (assembled.status !== "ready") {
          return incomplete(
            input.admission.operationId,
            "context",
            "needs_compaction",
          );
        }
        const readyAssembly = assembled;
        const countEvidence = conversationRuntimeCountEvidenceSchema.safeParse(
          readyAssembly.countEvidence,
        );
        if (!countEvidence.success) {
          return incomplete(
            input.admission.operationId,
            "context",
            "invalid_count",
          );
        }

        let readTools: ScopedReadTools;
        try {
          readTools = createScopedConversationReadTools({
            sourcePort: contextPort.sourcePort,
            principalId: input.admission.principalId,
            turn,
            scope: activeLoaded.scope,
            readStamp: activeLoaded.readStamp,
            limits: config.tools.limits,
          });
        } catch {
          return incomplete(
            input.admission.operationId,
            "context",
            "invalid_tools_configuration",
          );
        }
        const toolFailureState: { failure: string | null } = { failure: null };
        readTools = monitorReadTools(readTools, toolFailureState);
        if (
          config.policy.personalTodoRead &&
          activeLoaded.scope.personalTodoRead &&
          readPersonalTodo
        ) {
          readTools = {
            ...readTools,
            readTodo: (server) =>
              readPersonalTodo(input.admission.principalId, server),
          };
        }

        if (isAborted(abortSignal)) {
          return incomplete(
            input.admission.operationId,
            "policy",
            "pre_aborted",
          );
        }
        let plan: ReadyProviderPlan;
        if (preparedPlanOverride !== null) {
          plan = preparedPlanOverride;
        } else {
          let rawPlan: unknown;
          try {
            rawPlan = await prepareProviderPlan(
              structuredClone({
                turn,
                leaseExpiresAt: acquireResult.leaseExpiresAt,
                purpose: "reply" as const,
                requestKind: "conversation" as const,
                profile: providerProfile!,
                maxOutputTokens:
                  providerProfile!.profile.modelProfile.maxOutputTokens,
                countEvidence: countEvidence.data,
              }),
            );
          } catch {
            return incomplete(
              input.admission.operationId,
              "policy",
              "unavailable",
            );
          }
          const parsedPlan = providerPlanSchema.safeParse(rawPlan);
          if (!parsedPlan.success) {
            return incomplete(
              input.admission.operationId,
              "policy",
              "invalid_input",
            );
          }
          if (parsedPlan.data.status === "unavailable") {
            return incomplete(
              input.admission.operationId,
              "policy",
              "unavailable",
            );
          }
          plan = parsedPlan.data;
        }
        if (
          !plan.runPolicy.approvedProfileDigests.includes(
            providerProfile!.digest,
          ) ||
          (preparedPlanOverride === null &&
            (plan.worstCase.outputTokens !==
              providerProfile!.profile.modelProfile.maxOutputTokens ||
              plan.worstCase.inputTokens < countEvidence.data.inputTokens)) ||
          (preparedPlanOverride !== null &&
            (dispatchOverride === null ||
              nodeOverride === null ||
              (nodeOverride.purpose !== "reply" &&
                nodeOverride.purpose !== "tool_continuation") ||
              nodeOverride.binding.requestKind !== "conversation" ||
              nodeOverride.profile.digest !== providerProfile!.digest ||
              nodeOverride.binding.profileDigest !== providerProfile!.digest ||
              nodeOverride.binding.maxOutputTokens !==
                nodeOverride.worstCase.outputTokens ||
              nodeOverride.worstCase.outputTokens !==
                providerProfile!.profile.modelProfile.maxOutputTokens ||
              nodeOverride.worstCase.inputTokens <
                countEvidence.data.inputTokens))
        ) {
          return incomplete(
            input.admission.operationId,
            "policy",
            "invalid_input",
          );
        }
        if (isAborted(abortSignal)) {
          return incomplete(
            input.admission.operationId,
            "registration",
            "pre_aborted",
          );
        }

        let registrationResult: Awaited<
          ReturnType<typeof operationService.register>
        >;
        if (registrationOverride !== null) {
          registrationResult = registrationOverride;
        } else {
          const registrationInput: ConversationRuntimeOperationRegistrationInput =
            {
              operationId: turn.operationId,
              scopeKeyDigest: authorityPort.providerScopeKeyDigest({
                principalId: input.admission.principalId,
                threadId: turn.threadId,
                epoch: turn.epoch,
              }),
              runtimeRevision: config.runtimeRevision,
              authorization: plan.authorization,
              runPolicy: plan.runPolicy,
              reservation: plan.reservation,
              firstNode: {
                logicalNodeKey: "first-conversation-response",
                snapshotId: readyAssembly.snapshot.snapshotId,
                purpose: "reply",
                profile: providerProfile!,
                requestKind: "conversation",
                preview: readyAssembly.actualPreview,
                boundary,
                worstCase: plan.worstCase,
              },
            };
          registrationResult =
            await operationService.register(registrationInput);
        }
        if (registrationResult.status === "replayed") {
          const replay = await resolveExistingPublicationOrRecovery(
            input.admission,
            admitted,
          );
          if (replay.status === "replayed") {
            return {
              status: "replayed",
              operationId: input.admission.operationId,
              receipt: replay.publication.receipt,
              outputMessageId: replay.publication.outputMessageId,
            };
          }
          return incomplete(
            input.admission.operationId,
            "recovery",
            replay.status === "recovery"
              ? replay.reason
              : "existing_registration",
            replay.status === "recovery" ? replay.attemptId : null,
            replay.status === "recovery" ? replay.providerOutcomeKind : null,
          );
        }
        if (registrationResult.status !== "registered") {
          return incomplete(
            input.admission.operationId,
            "registration",
            registrationResult.status,
          );
        }
        const registeredOperation: RegisteredOperation = {
          ...registrationResult,
          status: "registered",
        };
        if (
          (preparedPlanOverride === null &&
            (registeredOperation.receipt.firstNode.purpose !== "reply" ||
              registeredOperation.receipt.firstNode.binding.requestKind !==
                "conversation")) ||
          (preparedPlanOverride !== null &&
            (!(
              (registeredOperation.receipt.firstNode.purpose === "reply" &&
                registeredOperation.receipt.firstNode.binding.requestKind ===
                  "conversation") ||
              (registeredOperation.receipt.firstNode.purpose === "compaction" &&
                registeredOperation.receipt.firstNode.binding.requestKind ===
                  "summary")
            ) ||
              dispatchOverride === null ||
              nodeOverride === null))
        ) {
          return incomplete(
            input.admission.operationId,
            "registration",
            "candidate_mismatch",
          );
        }

        if (dispatchOverride === null && isAborted(abortSignal)) {
          return incomplete(
            input.admission.operationId,
            "dispatch",
            "pre_aborted",
          );
        }

        let dispatch: IssuedDispatch;
        if (dispatchOverride !== null) {
          dispatch = dispatchOverride;
        } else {
          let abortedBeforeIssue = false;
          const beginInput: ConversationRuntimeBeginDispatchInput = {
            operationId: registeredOperation.receipt.operationId,
            nodeId: registeredOperation.receipt.firstNode.nodeId,
            snapshotId: registeredOperation.receipt.firstNode.snapshotId,
            profile: providerProfile!,
            requestKind: "conversation",
            preview: readyAssembly.actualPreview,
            expectedAuthorizationRevision:
              registeredOperation.receipt.authorization.revision,
            // The native registration transaction creates each new reservation at revision 1.
            expectedBudgetRevision: 1,
            availability: plan.availability,
            semantic: plan.semantic,
            costEvidence: {
              countEvidence: countEvidence.data,
              costPolicyRef: providerProfile!.profile.costPolicyRef,
              worstCase: plan.worstCase,
            },
            boundary,
            authorizeWithin: authorizeWithOperationalBudget(
              (transaction, identity) => {
                if (isAborted(abortSignal)) {
                  abortedBeforeIssue = true;
                  return Promise.resolve({ status: "denied" as const });
                }
                return authorityPort.authorizeConversationWithin(
                  transaction,
                  {
                    principalId: input.admission.principalId,
                    workerId: input.workerId,
                    turn,
                    scope: activeLoaded.scope,
                    snapshot: readyAssembly.snapshot,
                    readStamp: activeLoaded.readStamp,
                    ...(activeLoaded.caseBrief === undefined &&
                    activeLoaded.scope.relationshipSupportPolicy === undefined
                      ? {}
                      : { preview: readyAssembly.actualPreview }),
                  },
                  identity,
                );
              },
              {
                ordinal: registeredOperation.receipt.firstNode.ordinal,
                reservedNanoUsd: plan.worstCase.nanoUsd,
                fixtureNamespace,
                turn,
              },
              operationalBudgetRepository,
              reserveReplyUsageWithin,
            ),
          };
          const issued = await attemptService.beginDispatch(beginInput);
          if (issued.status === "replayed") {
            const replay = await resolveExistingPublicationOrRecovery(
              input.admission,
              admitted,
            );
            if (replay.status === "replayed") {
              return {
                status: "replayed",
                operationId: input.admission.operationId,
                receipt: replay.publication.receipt,
                outputMessageId: replay.publication.outputMessageId,
              };
            }
            return incomplete(
              input.admission.operationId,
              "recovery",
              replay.status === "recovery"
                ? replay.reason
                : "existing_registration",
              replay.status === "recovery" ? replay.attemptId : null,
              replay.status === "recovery" ? replay.providerOutcomeKind : null,
            );
          }
          if (issued.status !== "issued") {
            return incomplete(
              input.admission.operationId,
              "dispatch",
              abortedBeforeIssue ? "pre_aborted" : issued.status,
            );
          }
          dispatch = issued;
        }
        const firstNode =
          nodeOverride ??
          conversationRuntimeNodeRegistrationReceiptSchema.parse({
            ...registeredOperation.receipt.firstNode,
            purpose: "reply",
            predecessorNodeId: null,
            allowedPredecessorOutcome: null,
          });
        if (
          firstNode.purpose !== "reply" &&
          firstNode.purpose !== "tool_continuation"
        ) {
          return incomplete(
            input.admission.operationId,
            "registration",
            "candidate_mismatch",
          );
        }
        const firstConversationPurpose = firstNode.purpose;
        const initialHandle: DispatchHandle = {
          dispatch,
          node: firstNode,
          snapshot: readyAssembly.snapshot,
          scope: activeLoaded.scope,
          countEvidence: countEvidence.data,
          consumed: false,
          finish: null,
          outcome: null,
        };
        const dispatches = new Map<string, DispatchHandle>([
          [dispatch.receipt.admission.attemptId, initialHandle],
        ]);
        const routedBoundary = createDispatchBoundaryRouter(
          boundary,
          dispatches,
          async (scope) =>
            (
              await contextPort.checkContextSources({
                principalId: input.admission.principalId,
                turn,
                scope,
              })
            ).status === "current",
        );
        let activeHandle = initialHandle;
        let preparedNext: Readonly<{
          handle: DispatchHandle;
          attempt: ConversationRuntimeAttemptInput;
        }> | null = null;
        let continuationFailure: Readonly<{
          stage: NotCompletedStage;
          reason: string;
          attemptId: string;
          providerOutcomeKind: ConversationProviderOutcome["kind"] | null;
        }> | null = null;

        const outcomeState: {
          lastOutcome: ConversationProviderOutcome | null;
          lastHandle: DispatchHandle | null;
          finishFailure: string | null;
          acceptedSafetySignal: Readonly<{
            attemptId: string;
            failureKind: "safety_signal" | "context_revoked";
          }> | null;
          acceptedReply: Readonly<{
            handle: DispatchHandle;
            outcome: Extract<ConversationProviderOutcome, { kind: "reply" }>;
          }> | null;
        } = {
          lastOutcome: null,
          lastHandle: null,
          finishFailure: null,
          acceptedSafetySignal: null,
          acceptedReply: null,
        };

        const stopContinuation = (
          stage: NotCompletedStage,
          reason: string,
          handle: DispatchHandle,
        ): never => {
          continuationFailure = {
            stage,
            reason,
            attemptId: handle.dispatch.receipt.admission.attemptId,
            providerOutcomeKind: handle.outcome?.kind ?? null,
          };
          throw new Error("Conversation continuation was stopped.");
        };
        const currentContinuationFailure = (): NonNullable<
          typeof continuationFailure
        > | null => continuationFailure;

        const toolContinuation = {
          scopedReadTools: readTools,
          prepareSnapshot: async (
            proposal: ContextSnapshot,
            preview: ProviderRequestPreview,
          ): Promise<ContextSnapshot> => {
            const predecessor = activeHandle;
            const predecessorFinish = predecessor.finish;
            const predecessorTerminal =
              predecessorFinish?.receipt.firstTerminal ?? null;
            if (toolFailureState.failure !== null) {
              return stopContinuation(
                "loop",
                toolFailureState.failure,
                predecessor,
              );
            }
            if (
              predecessor.outcome?.kind !== "tool_continuation" ||
              predecessorFinish === null ||
              predecessorFinish.disposition !== "first_terminal" ||
              predecessorTerminal === null ||
              predecessorTerminal.sequence !== 1 ||
              predecessorTerminal.kind !== "result" ||
              predecessorTerminal.payload.source !== "provider" ||
              predecessorTerminal.payload.outcomeKind !== "tool_continuation"
            ) {
              return stopContinuation(
                "loop",
                "candidate_mismatch",
                predecessor,
              );
            }

            const nextOrdinal = predecessor.node.ordinal + 1;
            if (nextOrdinal > plan.runPolicy.maxProviderAttempts) {
              return stopContinuation("dispatch", "attempt_limit", predecessor);
            }

            const continuationCountInput = createFreshSourceCountInput({
              countInput,
              contextPort,
              principalId: input.admission.principalId,
              turn,
              scope: activeLoaded.scope,
              readStamp: activeLoaded.readStamp,
              ...(activeLoaded.caseBrief === undefined
                ? {}
                : { caseBrief: activeLoaded.caseBrief }),
            });
            const refreshed = await prepareConversationContinuation(
              {
                proposal,
                preview,
                readStamp: activeLoaded.readStamp,
                budgetProfile: budgetProfile!,
                profile: providerProfile!.profile.modelProfile,
                snapshotId: randomUUID(),
              },
              abortSignal === undefined
                ? { countInput: continuationCountInput }
                : { countInput: continuationCountInput, signal: abortSignal },
            );
            if (refreshed.status !== "ready") {
              if (refreshed.status === "needs_compaction") {
                let frame: CompletedToolFrame;
                try {
                  frame = captureCompletedToolFrame(
                    {
                      ...readyAssembly.conversation,
                      snapshot: proposal,
                    },
                    preview,
                  );
                } catch {
                  return stopContinuation(
                    "context",
                    "candidate_mismatch",
                    predecessor,
                  );
                }
                const recoveredLoaded = await contextPort.load({
                  principalId: input.admission.principalId,
                  turn,
                  scopeId: randomUUID(),
                  capturedContext,
                });
                if (recoveredLoaded.status !== "allowed") {
                  return stopContinuation(
                    "context",
                    recoveredLoaded.status === "unavailable"
                      ? recoveredLoaded.reason
                      : recoveredLoaded.status,
                    predecessor,
                  );
                }
                const recoveredSnapshotId = randomUUID();
                const recoveredCountInput = createFreshSourceCountInput({
                  countInput,
                  contextPort,
                  principalId: input.admission.principalId,
                  turn,
                  scope: recoveredLoaded.scope,
                  readStamp: recoveredLoaded.readStamp,
                  ...(recoveredLoaded.caseBrief === undefined
                    ? {}
                    : { caseBrief: recoveredLoaded.caseBrief }),
                });
                const recoveredAssembly = await assembleConversationContext(
                  {
                    turn,
                    scope: recoveredLoaded.scope,
                    checkpoint: recoveredLoaded.checkpoint,
                    messages: recoveredLoaded.messages,
                    readStamp: recoveredLoaded.readStamp,
                    policy: config.policy,
                    profile: providerProfile!.profile.modelProfile,
                    safetyIdentifier: input.safetyIdentifier,
                    snapshotId: recoveredSnapshotId,
                    assembledAt: new Date().toISOString(),
                    budgetProfile: budgetProfile!,
                    ...(recoveredLoaded.caseBrief === undefined
                      ? {}
                      : {
                          caseBrief: recoveredLoaded.caseBrief?.brief ?? null,
                        }),
                    completedToolFrame: frame,
                  },
                  abortSignal === undefined
                    ? { countInput: recoveredCountInput }
                    : { countInput: recoveredCountInput, signal: abortSignal },
                );
                if (recoveredAssembly.status === "blocked") {
                  return stopContinuation(
                    "context",
                    recoveredAssembly.reason,
                    predecessor,
                  );
                }
                if (recoveredAssembly.status === "ready") {
                  try {
                    const actualFramePreview =
                      createCompactedConversationRequestPreview(
                        recoveredAssembly.conversation,
                        frame,
                      );
                    if (
                      !isDeepStrictEqual(
                        actualFramePreview,
                        recoveredAssembly.actualPreview,
                      )
                    ) {
                      return stopContinuation(
                        "context",
                        "candidate_mismatch",
                        predecessor,
                      );
                    }
                  } catch {
                    return stopContinuation(
                      "context",
                      "candidate_mismatch",
                      predecessor,
                    );
                  }
                } else if (
                  !isDeepStrictEqual(
                    recoveredAssembly.validatedInput.originalInput
                      .completedToolFrame,
                    frame,
                  )
                ) {
                  return stopContinuation(
                    "context",
                    "candidate_mismatch",
                    predecessor,
                  );
                }
                pendingToolCompactionRecovery = {
                  assembly: recoveredAssembly,
                  loaded: recoveredLoaded,
                  snapshotId: recoveredSnapshotId,
                  completedToolFrame: frame,
                  predecessor,
                };
                return stopContinuation(
                  "context",
                  "needs_compaction",
                  predecessor,
                );
              }
              return stopContinuation("context", refreshed.reason, predecessor);
            }
            const continuationCount =
              conversationRuntimeCountEvidenceSchema.safeParse(
                refreshed.countEvidence,
              );
            if (!continuationCount.success) {
              return stopContinuation("context", "invalid_count", predecessor);
            }

            let rawContinuationPlan: unknown;
            try {
              rawContinuationPlan = await prepareContinuationPlan!(
                structuredClone({
                  turn,
                  runPolicy: plan.runPolicy,
                  reservation: plan.reservation,
                  nextOrdinal,
                  purpose: "tool_continuation" as const,
                  requestKind: "conversation" as const,
                  profile: providerProfile!,
                  maxOutputTokens:
                    providerProfile!.profile.modelProfile.maxOutputTokens,
                  countEvidence: continuationCount.data,
                }),
              );
            } catch {
              return stopContinuation("policy", "unavailable", predecessor);
            }
            let continuationPlan: z.infer<typeof continuationPlanSchema>;
            try {
              const parsed =
                continuationPlanSchema.safeParse(rawContinuationPlan);
              if (!parsed.success) {
                return stopContinuation("policy", "invalid_input", predecessor);
              }
              continuationPlan = parsed.data;
            } catch {
              return stopContinuation("policy", "invalid_input", predecessor);
            }
            if (continuationPlan.status === "unavailable") {
              return stopContinuation("policy", "unavailable", predecessor);
            }
            if (
              !plan.runPolicy.approvedProfileDigests.includes(
                providerProfile!.digest,
              ) ||
              continuationPlan.worstCase.outputTokens !==
                providerProfile!.profile.modelProfile.maxOutputTokens ||
              continuationPlan.worstCase.inputTokens <
                continuationCount.data.inputTokens
            ) {
              return stopContinuation("policy", "invalid_input", predecessor);
            }
            if (isAborted(abortSignal)) {
              return stopContinuation("dispatch", "pre_aborted", predecessor);
            }

            const appended = await nodeService.append({
              operationId: turn.operationId,
              predecessor: {
                nodeId: predecessor.node.nodeId,
                attemptId: predecessor.dispatch.receipt.admission.attemptId,
                resultEventDigest: predecessorTerminal.eventDigest,
              },
              node: {
                logicalNodeKey: `tool-continuation-${nextOrdinal}`,
                snapshotId: refreshed.snapshot.snapshotId,
                purpose: "tool_continuation",
                profile: providerProfile!,
                requestKind: "conversation",
                preview: refreshed.actualPreview,
                boundary,
                worstCase: continuationPlan.worstCase,
              },
            });
            if (
              appended.status !== "appended" &&
              appended.status !== "replayed"
            ) {
              return stopContinuation(
                "registration",
                appended.status,
                predecessor,
              );
            }

            let abortedBeforeContinuationIssue = false;
            const continuationBeginInput: ConversationRuntimeBeginDispatchInput =
              {
                operationId: appended.registration.operationId,
                nodeId: appended.node.nodeId,
                snapshotId: refreshed.snapshot.snapshotId,
                profile: providerProfile!,
                requestKind: "conversation",
                preview: refreshed.actualPreview,
                expectedAuthorizationRevision:
                  appended.registration.authorization.revision,
                expectedBudgetRevision:
                  predecessorFinish.receipt.admission.budgetRevisionAfter,
                availability: continuationPlan.availability,
                semantic: continuationPlan.semantic,
                costEvidence: {
                  countEvidence: continuationCount.data,
                  costPolicyRef: providerProfile!.profile.costPolicyRef,
                  worstCase: continuationPlan.worstCase,
                },
                boundary,
                authorizeWithin: authorizeWithOperationalBudget(
                  (transaction, identity) => {
                    if (isAborted(abortSignal)) {
                      abortedBeforeContinuationIssue = true;
                      return Promise.resolve({ status: "denied" as const });
                    }
                    return authorityPort.authorizeConversationWithin(
                      transaction,
                      {
                        principalId: input.admission.principalId,
                        workerId: input.workerId,
                        turn,
                        scope: activeLoaded.scope,
                        snapshot: refreshed.snapshot,
                        readStamp: activeLoaded.readStamp,
                        ...(activeLoaded.caseBrief === undefined &&
                        activeLoaded.scope.relationshipSupportPolicy ===
                          undefined
                          ? {}
                          : { preview: refreshed.actualPreview }),
                      },
                      identity,
                    );
                  },
                  {
                    ordinal: appended.node.ordinal,
                    reservedNanoUsd: continuationPlan.worstCase.nanoUsd,
                    fixtureNamespace,
                    turn,
                  },
                  operationalBudgetRepository,
                  reserveReplyUsageWithin,
                ),
              };
            const nextDispatch = await attemptService.beginDispatch(
              continuationBeginInput,
            );
            if (nextDispatch.status === "replayed") {
              return stopContinuation(
                "dispatch",
                "existing_attempt",
                predecessor,
              );
            }
            if (nextDispatch.status !== "issued") {
              return stopContinuation(
                "dispatch",
                abortedBeforeContinuationIssue
                  ? "pre_aborted"
                  : nextDispatch.status,
                predecessor,
              );
            }
            if (
              nextDispatch.receipt.admission.nodeId !== appended.node.nodeId ||
              nextDispatch.receipt.admission.snapshotId !==
                refreshed.snapshot.snapshotId ||
              nextDispatch.receipt.admission.ordinal !== nextOrdinal
            ) {
              continuationFailure = {
                stage: "dispatch",
                reason: "candidate_mismatch",
                attemptId: nextDispatch.receipt.admission.attemptId,
                providerOutcomeKind: null,
              };
              throw new Error("Native continuation identity did not match.");
            }

            const nextHandle: DispatchHandle = {
              dispatch: nextDispatch,
              node: appended.node,
              snapshot: refreshed.snapshot,
              scope: activeLoaded.scope,
              countEvidence: continuationCount.data,
              consumed: false,
              finish: null,
              outcome: null,
            };
            const nextAttemptId = nextDispatch.receipt.admission.attemptId;
            if (dispatches.has(nextAttemptId)) {
              return stopContinuation(
                "dispatch",
                "candidate_mismatch",
                predecessor,
              );
            }
            dispatches.set(nextAttemptId, nextHandle);
            preparedNext = {
              handle: nextHandle,
              attempt: {
                attemptId: nextAttemptId,
                ordinal: nextDispatch.receipt.admission.ordinal,
                purpose: "tool_continuation",
              },
            };
            return refreshed.snapshot;
          },
          allocateNextAttempt: (
            current: ConversationRuntimeAttemptInput,
          ): ConversationRuntimeAttemptInput => {
            const pending = preparedNext;
            if (
              pending === null ||
              current.attemptId !==
                activeHandle.dispatch.receipt.admission.attemptId ||
              current.ordinal !== activeHandle.node.ordinal ||
              pending.attempt.ordinal !== current.ordinal + 1
            ) {
              return stopContinuation(
                "loop",
                "candidate_mismatch",
                activeHandle,
              );
            }
            activeHandle = pending.handle;
            preparedNext = null;
            return pending.attempt;
          },
          maxProviderAttempts:
            plan.runPolicy.maxProviderAttempts - providerAttemptsUsed,
          maxToolCalls: config.tools.maxToolCalls - toolCallsUsed,
        };

        let loopResult: Awaited<ReturnType<typeof runOpenClawConversationTurn>>;
        try {
          loopResult = await runOpenClawConversationTurn({
            conversation: readyAssembly.conversation,
            attempt: {
              attemptId: dispatch.receipt.admission.attemptId,
              ordinal: dispatch.receipt.admission.ordinal,
              purpose: firstConversationPurpose,
            },
            ...(completedToolFrame === null ? {} : { completedToolFrame }),
            ...(preparedInitialToolChoice === null
              ? {}
              : { initialToolChoice: preparedInitialToolChoice }),
            allowedReturnedModels:
              providerProfile!.profile.allowedReturnedModels,
            boundary: routedBoundary,
            observedAt: () => new Date().toISOString(),
            now: () => Date.now(),
            ...(abortSignal === undefined ? {} : { abortSignal }),
            toolContinuation,
            onProviderOutcome: async (outcome) => {
              outcomeState.lastOutcome = outcome;
              const handle = dispatches.get(outcome.observation.attemptId);
              if (handle === undefined) {
                outcomeState.finishFailure = "unissued_attempt";
                return { status: "stopped" };
              }
              outcomeState.lastHandle = handle;
              handle.outcome = outcome;
              let finish: Awaited<ReturnType<typeof handle.dispatch.finish>>;
              try {
                finish = await handle.dispatch.finish(outcome);
              } catch {
                outcomeState.finishFailure = "unavailable";
                return { status: "stopped" };
              }
              if (
                finish.status !== "recorded" &&
                finish.status !== "replayed"
              ) {
                outcomeState.finishFailure = finish.status;
                return { status: "stopped" };
              }
              handle.finish = finish;
              const firstTerminal = finish.receipt.firstTerminal;
              const firstEventMatches =
                finish.disposition === "first_terminal" &&
                finish.event.sequence === 1 &&
                finish.event.kind === "result" &&
                firstTerminal !== null &&
                firstTerminal.sequence === 1 &&
                firstTerminal.kind === "result" &&
                finish.receipt.admission.operationId === turn.operationId &&
                finish.receipt.admission.attemptId ===
                  outcome.observation.attemptId &&
                finish.receipt.admission.nodeId === handle.node.nodeId &&
                finish.receipt.admission.ordinal === handle.node.ordinal &&
                finish.receipt.admission.purpose === handle.node.purpose &&
                finish.receipt.admission.snapshotId ===
                  handle.snapshot.snapshotId &&
                outcome.observation.operationId === turn.operationId &&
                outcome.observation.ordinal === handle.node.ordinal &&
                outcome.observation.purpose === handle.node.purpose &&
                outcome.observation.snapshotId === handle.snapshot.snapshotId &&
                finish.event.eventDigest === firstTerminal.eventDigest &&
                isDeepStrictEqual(finish.event.payload, firstTerminal.payload);
              if (
                !firstEventMatches ||
                !conversationRuntimeOutcomeMatchesFirstTerminal(
                  outcome,
                  finish.receipt,
                  handle.node.profile,
                )
              ) {
                outcomeState.finishFailure = "candidate_mismatch";
                return { status: "stopped" };
              }
              if (outcome.kind === "safety_signal") {
                if (
                  finish.receipt.nativeState.providerOutcome !==
                    "runtime_known" ||
                  finish.receipt.nativeState.validationOutcome !==
                    "validated" ||
                  finish.receipt.nativeState.publicationOutcome !== "withheld"
                ) {
                  outcomeState.finishFailure = "candidate_mismatch";
                  return { status: "stopped" };
                }
                let reconciliation: Awaited<
                  ReturnType<typeof executionPort.reconcileOperation>
                >;
                try {
                  reconciliation = await executionPort.reconcileOperation({
                    actorId: input.admission.principalId,
                    threadId: input.admission.threadId,
                    operationId: turn.operationId,
                  });
                } catch {
                  outcomeState.finishFailure = "unavailable";
                  return { status: "stopped" };
                }
                if (
                  (reconciliation.status !== "finalized" &&
                    reconciliation.status !== "replayed") ||
                  (reconciliation.failureKind !== "safety_signal" &&
                    reconciliation.failureKind !== "context_revoked")
                ) {
                  outcomeState.finishFailure =
                    reconciliation.status === "finalized" ||
                    reconciliation.status === "replayed"
                      ? "candidate_mismatch"
                      : reconciliation.status;
                  return { status: "stopped" };
                }
                outcomeState.acceptedSafetySignal = {
                  attemptId: handle.dispatch.receipt.admission.attemptId,
                  failureKind: reconciliation.failureKind,
                };
                return { status: "stopped" };
              }
              if (
                outcome.kind !== "reply" &&
                outcome.kind !== "tool_continuation"
              ) {
                return { status: "stopped" };
              }
              if (
                finish.receipt.nativeState.providerOutcome !==
                  "runtime_known" ||
                finish.receipt.nativeState.validationOutcome !== "validated" ||
                finish.receipt.nativeState.publicationOutcome !== "withheld"
              ) {
                outcomeState.finishFailure = "candidate_mismatch";
                return { status: "stopped" };
              }
              if (outcome.kind === "reply") {
                outcomeState.acceptedReply = { handle, outcome };
              }
              return { status: "accepted" };
            },
          });
          preparedInitialToolChoice = null;
        } catch {
          const acceptedSafetySignal = outcomeState.acceptedSafetySignal;
          if (acceptedSafetySignal !== null) {
            return incomplete(
              input.admission.operationId,
              "recovery",
              acceptedSafetySignal.failureKind,
              acceptedSafetySignal.attemptId,
              "safety_signal",
            );
          }
          const latestHandle = outcomeState.lastHandle ?? activeHandle;
          return incomplete(
            input.admission.operationId,
            "loop",
            "unavailable",
            latestHandle.dispatch.receipt.admission.attemptId,
            outcomeState.lastOutcome?.kind ?? null,
          );
        }

        providerAttemptsUsed += loopResult.core.providerCallCount;
        toolCallsUsed += loopResult.core.toolCallCount;

        const latestHandle = outcomeState.lastHandle ?? activeHandle;
        const actualAttemptId =
          latestHandle.dispatch.receipt.admission.attemptId;
        const actualOutcomeKind = outcomeState.lastOutcome?.kind ?? null;
        const acceptedSafetySignal = outcomeState.acceptedSafetySignal;
        if (acceptedSafetySignal !== null) {
          return incomplete(
            input.admission.operationId,
            "recovery",
            acceptedSafetySignal.failureKind,
            acceptedSafetySignal.attemptId,
            "safety_signal",
          );
        }
        const continuationStop = currentContinuationFailure();
        const pendingRecovery = readPendingToolCompactionRecovery();
        const pendingPredecessorFinish =
          pendingRecovery?.predecessor.finish ?? null;
        if (
          pendingRecovery !== null &&
          continuationStop?.stage === "context" &&
          continuationStop.reason === "needs_compaction" &&
          continuationStop.providerOutcomeKind === "tool_continuation" &&
          continuationStop.attemptId ===
            pendingRecovery.predecessor.dispatch.receipt.admission.attemptId &&
          outcomeState.finishFailure === null &&
          toolFailureState.failure === null &&
          outcomeState.lastHandle === pendingRecovery.predecessor &&
          outcomeState.lastOutcome?.kind === "tool_continuation" &&
          loopResult.providerOutcomeKind === "tool_continuation" &&
          loopResult.core.status === "stopped" &&
          pendingPredecessorFinish?.disposition === "first_terminal" &&
          pendingPredecessorFinish.receipt.firstTerminal?.sequence === 1 &&
          pendingPredecessorFinish.receipt.firstTerminal.kind === "result" &&
          pendingPredecessorFinish.receipt.firstTerminal.payload.source ===
            "provider" &&
          pendingPredecessorFinish.receipt.firstTerminal.payload.outcomeKind ===
            "tool_continuation" &&
          pendingPredecessorFinish.receipt.nativeState.providerOutcome ===
            "runtime_known" &&
          pendingPredecessorFinish.receipt.nativeState.validationOutcome ===
            "validated" &&
          pendingPredecessorFinish.receipt.nativeState.publicationOutcome ===
            "withheld" &&
          pendingPredecessorFinish.receipt.publicationBinding === null
        ) {
          const preparation = await prepareCompactionContinuation(
            pendingRecovery.assembly,
            pendingRecovery.loaded,
            pendingRecovery.snapshotId,
            {
              plan,
              registration: registeredOperation,
              predecessor: pendingRecovery.predecessor,
              completedToolFrame: pendingRecovery.completedToolFrame,
              providerAttemptsUsed,
              summaryAttemptCount,
              passesUsed,
              effectiveKeepRecentTokens,
              resumePurpose: "tool_continuation",
            },
          );
          if (preparation.status !== "prepared") return preparation;
          assembled = preparation.assembly;
          activeLoaded = preparation.loaded;
          preparedPlanOverride = preparation.plan;
          registrationOverride = preparation.registration;
          dispatchOverride = preparation.dispatch;
          nodeOverride = preparation.node;
          preparedInitialToolChoice = preparation.initialToolChoice;
          completedToolFrame = preparation.completedToolFrame;
          providerAttemptsUsed = preparation.providerAttemptsUsed;
          summaryAttemptCount = preparation.summaryAttemptCount;
          passesUsed = preparation.passesUsed;
          effectiveKeepRecentTokens = preparation.effectiveKeepRecentTokens;
          pendingToolCompactionRecovery = null;
          continue;
        }
        if (continuationStop !== null) {
          return incomplete(
            input.admission.operationId,
            continuationStop.stage,
            continuationStop.reason,
            continuationStop.attemptId,
            continuationStop.providerOutcomeKind,
          );
        }
        if (outcomeState.finishFailure !== null) {
          return incomplete(
            input.admission.operationId,
            "loop",
            outcomeState.finishFailure,
            actualAttemptId,
            actualOutcomeKind,
          );
        }
        if (toolFailureState.failure !== null) {
          return incomplete(
            input.admission.operationId,
            "loop",
            toolFailureState.failure,
            actualAttemptId,
            actualOutcomeKind,
          );
        }
        const acceptedReply = outcomeState.acceptedReply;
        const reply = acceptedReply?.outcome ?? null;
        const finalHandle = acceptedReply?.handle ?? null;
        const nativeReply = loopResult.nativeReplyCandidate;
        const loopStopReason =
          outcomeState.lastOutcome !== null &&
          "reason" in outcomeState.lastOutcome
            ? outcomeState.lastOutcome.reason
            : (loopResult.core.stopReason ?? "candidate_mismatch");
        if (
          reply === null ||
          finalHandle === null ||
          loopResult.core.status !== "completed" ||
          loopResult.providerOutcomeKind !== "reply" ||
          nativeReply === null ||
          !isDeepStrictEqual(nativeReply, reply.reply) ||
          loopResult.core.assistantText !== reply.reply.text
        ) {
          return incomplete(
            input.admission.operationId,
            "loop",
            loopStopReason,
            actualAttemptId,
            actualOutcomeKind,
          );
        }

        const publication = await publicationPort.publish({
          principalId: input.admission.principalId,
          workerId: input.workerId,
          turn,
          scope: activeLoaded.scope,
          snapshot: finalHandle.snapshot,
          readStamp: activeLoaded.readStamp,
          outcome: reply,
        });
        if (
          publication.status !== "published" &&
          publication.status !== "replayed"
        ) {
          return incomplete(
            input.admission.operationId,
            "publication",
            publication.status,
            actualAttemptId,
            actualOutcomeKind,
          );
        }
        if (
          publication.receipt.output.sourceId !== publication.outputMessageId ||
          publication.receipt.runId !== input.admission.operationId
        ) {
          return incomplete(
            input.admission.operationId,
            "publication",
            "candidate_mismatch",
            actualAttemptId,
            actualOutcomeKind,
          );
        }
        return {
          status: publication.status,
          operationId: input.admission.operationId,
          receipt: publication.receipt,
          outputMessageId: publication.outputMessageId,
        };
      }
    },
  });

  return Object.freeze({
    async run(
      untrustedInput: Readonly<{
        admission: AdmissionInput;
        workerId: string;
        safetyIdentifier: string;
      }>,
      abortSignal?: AbortSignal,
    ): Promise<ConversationRuntimeTurnHostResult<TPublication>> {
      const acquired: { identity: OwnedPreparationIdentity | null } = {
        identity: null,
      };
      const result = await implementation.runWithAcquireCapture(
        untrustedInput,
        abortSignal,
        (identity) => {
          acquired.identity = identity;
        },
      );
      if (result.status === "not_completed" && acquired.identity !== null) {
        const stopped = await executionPort.stopOwnedPreparation(
          acquired.identity,
        );
        if (stopped.status === "not_ready") {
          await executionPort.reconcileOperation({
            actorId: acquired.identity.actorId,
            threadId: acquired.identity.turn.threadId,
            operationId: acquired.identity.turn.operationId,
            ownedContinuationStop: {
              workerId: acquired.identity.workerId,
              turn: acquired.identity.turn,
            },
          });
        }
      }
      return result;
    },
  });
}
