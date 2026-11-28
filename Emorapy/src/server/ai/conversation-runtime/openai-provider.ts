import { z } from "zod";
import type { ResponseCreateParamsNonStreaming } from "openai/resources/responses/responses";

import {
  attemptObservationV2Schema,
  type AttemptObservationV2,
  type AttemptObservation,
  type AttemptObservationUsageV2,
  type ConversationProviderOutcome,
  type SummaryProviderOutcome,
  type ConversationRuntimeToolCall,
  type ProviderFailureReason,
  type ReplyCandidate,
} from "@/server/ai/conversation-runtime/contracts/outcome";
import { type CaseDelta } from "@/server/ai/conversation-runtime/contracts/case";
import {
  conversationModelProfileSchema,
  toolCallNameSchema,
  type ConversationModelProfile,
} from "@/server/ai/conversation-runtime/contracts/context";
import { toolArgumentsSchemas } from "@/server/ai/conversation-runtime/contracts/read-tools";
import { type SharedCaseBriefMaintenanceReadyPlan } from "@/server/ai/conversation-runtime/shared-case-brief-maintenance-proposal";
import {
  buildSharedCaseBriefMaintenanceResponseRequest,
  SharedCaseBriefMaintenanceWireError,
} from "@/server/ai/conversation-runtime/shared-case-brief-maintenance-wire";
import {
  isPrivateProductOutputFormat,
  parsePrivateProductOutputText,
} from "@/server/ai/conversation-runtime/private-product-output";
import {
  parseConversationProductOutputText,
  sharedProductOutputFormatName,
} from "@/server/ai/conversation-runtime/conversation-product-output";
import {
  ConversationRequestPreflightError,
  buildSummaryInputCountProjection,
} from "@/server/ai/conversation-runtime/conversation-request-preflight";
import {
  ConversationRuntimeWireError,
  buildConversationResponseRequest,
  type ConversationRequestInput,
} from "@/server/ai/conversation-runtime/openai-wire";
import {
  buildOpenAISummaryResponseRequest,
  OpenAISummaryWireError,
} from "@/server/ai/conversation-runtime/openai-summary-wire";
import { ConversationRuntimeAttemptBoundaryError } from "@/server/ai/conversation-runtime/attempt-boundary";
import type { ProviderRequestPreview } from "@/server/ai/conversation-runtime/openai-conversation-replay";
import { classifyOpenAIResponsesFailure } from "@/server/ai/provider-control/openai-responses-transport";
import type { HardenedOpenAIResponsesRawBoundary } from "@/server/ai/openai/hardened-openai-responses-boundary";

type FieldPath = readonly (string | number)[];

export type ConversationRuntimeAttemptInput = Readonly<{
  attemptId: string;
  ordinal: number;
  purpose: "reply" | "tool_continuation";
}>;

export type OpenAISummaryAttemptInput = Readonly<{
  attemptId: string;
  ordinal: number;
  purpose: "compaction";
  modelProfileRevision: string;
}>;

export type OpenAICaseBriefMaintenanceAttemptInput = Readonly<{
  attemptId: string;
  ordinal: number;
  purpose: "case_maintenance";
  modelProfileRevision: string;
}>;

export type ExecuteOpenAICaseBriefMaintenanceInput = Readonly<{
  plan: SharedCaseBriefMaintenanceReadyPlan;
  operation: Readonly<{ operationId: string; snapshotId: string }>;
  attempt: OpenAICaseBriefMaintenanceAttemptInput;
  profile: ConversationModelProfile;
  safetyIdentifier: string;
  allowedReturnedModels: readonly string[];
  boundary: HardenedOpenAIResponsesRawBoundary;
  observedAt: () => string;
  abortSignal?: AbortSignal;
}>;

export type ExecuteOpenAIConversationInput = ConversationRequestInput &
  Readonly<{
    attempt: ConversationRuntimeAttemptInput;
    allowedReturnedModels: readonly string[];
    boundary: HardenedOpenAIResponsesRawBoundary;
    observedAt: () => string;
    abortSignal?: AbortSignal;
  }>;

export type ExecuteOpenAISummaryInput = Readonly<{
  context: unknown;
  source: Readonly<{ operationId: string; snapshotId: string }>;
  attempt: OpenAISummaryAttemptInput;
  profile: ConversationModelProfile;
  maxOutputTokens: number;
  safetyIdentifier: string;
  allowedReturnedModels: readonly string[];
  boundary: HardenedOpenAIResponsesRawBoundary;
  observedAt: () => string;
  abortSignal?: AbortSignal;
}>;

export type OpenAISummaryProviderOutcome = SummaryProviderOutcome;
export type OpenAICaseBriefMaintenanceProviderOutcome =
  | Readonly<{
      kind: "proposal";
      delta: CaseDelta;
      observation: AttemptObservationV2;
    }>
  | Readonly<{
      kind: "no_change";
      observation: AttemptObservationV2;
    }>
  | ProviderFailureOutcome;

export type ConversationRuntimeProviderConfigurationErrorCode =
  | "invalid_attempt"
  | "invalid_model_allowlist"
  | "invalid_observed_at"
  | "invalid_observation_identity";

export class ConversationRuntimeProviderConfigurationError extends Error {
  readonly code: ConversationRuntimeProviderConfigurationErrorCode;
  readonly paths: readonly FieldPath[];

  constructor(
    code: ConversationRuntimeProviderConfigurationErrorCode,
    paths: readonly FieldPath[],
  ) {
    super(code);
    this.name = "ConversationRuntimeProviderConfigurationError";
    this.code = code;
    this.paths = paths.map((path) => [...path]);
  }
}

const idSchema = z.string().min(1);
const clientRequestIdSchema = z
  .string()
  .min(1)
  .max(512)
  .regex(/^[\x20-\x7E]+$/);
const attemptSchema = z
  .object({
    attemptId: clientRequestIdSchema,
    ordinal: z.number().int().positive().refine(Number.isSafeInteger),
    purpose: z.enum(["reply", "tool_continuation"]),
  })
  .strict();
const summarySourceSchema = z
  .object({ operationId: idSchema, snapshotId: idSchema })
  .strict();
const summaryAttemptSchema = z
  .object({
    attemptId: clientRequestIdSchema,
    ordinal: z.number().int().positive().refine(Number.isSafeInteger),
    purpose: z.literal("compaction"),
    modelProfileRevision: idSchema,
  })
  .strict();
const caseBriefMaintenanceAttemptSchema = z
  .object({
    attemptId: clientRequestIdSchema,
    ordinal: z.number().int().positive().refine(Number.isSafeInteger),
    purpose: z.literal("case_maintenance"),
    modelProfileRevision: idSchema,
  })
  .strict();
const modelAllowlistSchema = z
  .array(idSchema)
  .min(1)
  .refine((models) => new Set(models).size === models.length);
const observedAtSchema = z.string().datetime({ offset: false });
const providerRequestIdSchema = z
  .string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/);
const jsonObjectSchema = z.record(z.string(), z.json());

type ObservationIdentity = Readonly<{
  operationId: string;
  attemptId: string;
  purpose: AttemptObservation["purpose"];
  ordinal: number;
  snapshotId: string;
  modelProfileRevision: string;
}>;

type ExecutionIdentity = ObservationIdentity &
  Readonly<{ scopeDigest: string | null }>;

type ParsedProviderOutput =
  | Readonly<{
      ok: true;
      kind: "content";
      text: string;
      calls: readonly ConversationRuntimeToolCall[];
      offerHumanSupport?: boolean;
      todoAction?: ReplyCandidate["todoAction"];
    }>
  | Readonly<{ ok: true; kind: "safety_signal" }>
  | Readonly<{
      ok: false;
      reason: ProviderFailureReason;
    }>;

type ParsedSummaryOutput =
  | Readonly<{ ok: true; text: string }>
  | Readonly<{ ok: false; reason: ProviderFailureReason }>;

type ParsedCaseBriefMaintenanceOutput =
  | Readonly<{
      ok: true;
      result:
        | Readonly<{ status: "no_change" }>
        | Readonly<{ status: "proposal"; delta: CaseDelta }>;
    }>
  | Readonly<{ ok: false; reason: ProviderFailureReason }>;

type ProviderFailureOutcome = Extract<
  ConversationProviderOutcome,
  { kind: "failed_known" | "outcome_unknown" | "not_sent" }
>;

type SharedResponseExecution = Readonly<{
  kind: "response";
  response: Record<string, unknown>;
  status: unknown;
  returnedModel: string | null;
  requestId: string | null;
  responseStatus: number;
  bodyParseError: boolean;
  observe: (outcome: AttemptObservation["outcome"]) => AttemptObservationV2;
}>;

type SharedExecutionResult =
  | Readonly<{ kind: "failure"; outcome: ProviderFailureOutcome }>
  | SharedResponseExecution;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function fieldId(value: unknown) {
  const parsed = idSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

function readObservationIdentity(
  input: ExecuteOpenAIConversationInput,
  attempt: ConversationRuntimeAttemptInput,
): ObservationIdentity {
  const operationId = fieldId(input.turn?.operationId);
  if (operationId === null) {
    throw new ConversationRuntimeProviderConfigurationError(
      "invalid_observation_identity",
      [["turn", "operationId"]],
    );
  }
  const snapshotId = fieldId(input.snapshot?.snapshotId);
  if (snapshotId === null) {
    throw new ConversationRuntimeProviderConfigurationError(
      "invalid_observation_identity",
      [["snapshot", "snapshotId"]],
    );
  }
  const modelProfileRevision = fieldId(input.profile?.revision);
  if (modelProfileRevision === null) {
    throw new ConversationRuntimeProviderConfigurationError(
      "invalid_observation_identity",
      [["profile", "revision"]],
    );
  }
  return {
    operationId,
    attemptId: attempt.attemptId,
    purpose: attempt.purpose,
    ordinal: attempt.ordinal,
    snapshotId,
    modelProfileRevision,
  };
}

function nullableCount(value: unknown) {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0
    ? value
    : null;
}

function usageFromResponse(
  status: unknown,
  usage: unknown,
): AttemptObservationUsageV2 {
  const hasUsage = isRecord(usage);
  const terminal =
    status === "completed" ||
    status === "failed" ||
    status === "incomplete" ||
    status === "cancelled";
  const inputDetails = hasUsage ? usage.input_tokens_details : undefined;
  const inputDetailsRecord = isRecord(inputDetails) ? inputDetails : undefined;
  const cacheWriteDetails = inputDetailsRecord?.cache_write_tokens_details;
  const outputDetails = hasUsage ? usage.output_tokens_details : undefined;
  return {
    inputTokens: hasUsage ? nullableCount(usage.input_tokens) : null,
    cachedInputTokens: inputDetailsRecord
      ? nullableCount(inputDetailsRecord.cached_tokens)
      : null,
    cacheWriteTokens: inputDetailsRecord
      ? nullableCount(inputDetailsRecord.cache_write_tokens)
      : null,
    cacheWrite30mTokens: isRecord(cacheWriteDetails)
      ? nullableCount(cacheWriteDetails.ttl_30m_tokens)
      : null,
    cacheWrite12hTokens: isRecord(cacheWriteDetails)
      ? nullableCount(cacheWriteDetails.ttl_12h_tokens)
      : null,
    outputTokens: hasUsage ? nullableCount(usage.output_tokens) : null,
    reasoningTokens: isRecord(outputDetails)
      ? nullableCount(outputDetails.reasoning_tokens)
      : null,
    totalTokens: hasUsage ? nullableCount(usage.total_tokens) : null,
    final: terminal && hasUsage,
    tokenSemanticsRevision: "openai_responses_tokens/2",
    rateRevision: null,
  };
}

function providerRequestId(value: unknown) {
  const parsed = providerRequestIdSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

function observation(
  identity: ObservationIdentity,
  observedAt: string,
  fields: Readonly<{
    returnedModel?: string | null;
    effectiveServiceTier?: string | null;
    providerRequestId?: string | null;
    httpStatus?: number | null;
    sendState: AttemptObservation["sendState"];
    outcome: AttemptObservation["outcome"];
    usage?: AttemptObservationUsageV2;
  }>,
): AttemptObservationV2 {
  return attemptObservationV2Schema.parse({
    schemaVersion: "attempt/2",
    operationId: identity.operationId,
    attemptId: identity.attemptId,
    purpose: identity.purpose,
    ordinal: identity.ordinal,
    snapshotId: identity.snapshotId,
    provider: "openai",
    modelProfileRevision: identity.modelProfileRevision,
    returnedModel: fields.returnedModel ?? null,
    effectiveServiceTier: fields.effectiveServiceTier ?? null,
    providerRequestId: fields.providerRequestId ?? null,
    httpStatus: fields.httpStatus ?? null,
    sendState: fields.sendState,
    outcome: fields.outcome,
    usage: fields.usage ?? usageFromResponse("not_started", null),
    observedAt,
  });
}

function failure(
  kind: "failed_known" | "outcome_unknown" | "not_sent",
  reason: ProviderFailureReason,
  identity: ObservationIdentity,
  observedAt: string,
  fields: Parameters<typeof observation>[2],
): ProviderFailureOutcome {
  const captured = observation(identity, observedAt, fields);
  if (kind === "failed_known") return { kind, reason, observation: captured };
  if (kind === "outcome_unknown")
    return { kind, reason, observation: captured };
  if (
    reason !== "invalid_contract" &&
    reason !== "pre_aborted" &&
    reason !== "provider_configuration"
  ) {
    throw new Error("invalid not_sent provider failure reason");
  }
  return { kind, reason, observation: captured };
}

function parseOutput(
  output: unknown,
  identity: ExecutionIdentity,
  responseFormat: ConversationModelProfile["responseFormat"],
  personalTodoAllowed: boolean,
): ParsedProviderOutput {
  if (!Array.isArray(output)) {
    return { ok: false, reason: "provider_invalid_response" };
  }

  const textParts: string[] = [];
  const calls: ConversationRuntimeToolCall[] = [];
  const seenCallIds = new Set<string>();

  for (const item of output) {
    if (!isRecord(item) || typeof item.type !== "string") {
      return { ok: false, reason: "provider_invalid_response" };
    }
    if (item.type === "reasoning") continue;
    if (item.type === "message") {
      if (item.role !== "assistant" || !Array.isArray(item.content)) {
        return { ok: false, reason: "provider_invalid_response" };
      }
      if (item.status !== "completed") {
        return {
          ok: false,
          reason:
            item.status === "incomplete"
              ? "provider_incomplete"
              : "provider_invalid_response",
        };
      }
      for (const content of item.content) {
        if (!isRecord(content) || typeof content.type !== "string") {
          return { ok: false, reason: "provider_invalid_response" };
        }
        if (content.type === "refusal") {
          return { ok: false, reason: "provider_refusal" };
        }
        if (
          content.type !== "output_text" ||
          typeof content.text !== "string"
        ) {
          return { ok: false, reason: "provider_invalid_response" };
        }
        textParts.push(content.text);
      }
      continue;
    }
    if (item.type === "function_call") {
      const name = toolCallNameSchema.safeParse(item.name);
      if (
        (item.status !== undefined && item.status !== "completed") ||
        typeof item.call_id !== "string" ||
        item.call_id.length === 0 ||
        seenCallIds.has(item.call_id) ||
        !name.success ||
        (name.data === "read_todo" && !personalTodoAllowed) ||
        typeof item.arguments !== "string"
      ) {
        return { ok: false, reason: "provider_invalid_response" };
      }
      if (identity.scopeDigest === null) {
        return { ok: false, reason: "provider_invalid_response" };
      }
      let argumentsValue: unknown;
      try {
        argumentsValue = JSON.parse(item.arguments);
      } catch {
        return { ok: false, reason: "provider_invalid_response" };
      }
      if (!isRecord(argumentsValue)) {
        return { ok: false, reason: "provider_invalid_response" };
      }
      const parsedArguments = jsonObjectSchema.safeParse(argumentsValue);
      if (
        !parsedArguments.success ||
        (name.data === "read_todo" &&
          !toolArgumentsSchemas.read_todo.safeParse(argumentsValue).success)
      ) {
        return { ok: false, reason: "provider_invalid_response" };
      }
      seenCallIds.add(item.call_id);
      calls.push({
        callId: item.call_id,
        operationId: identity.operationId,
        attemptId: identity.attemptId,
        name: name.data,
        arguments: parsedArguments.data,
        scopeDigest: identity.scopeDigest,
      });
      continue;
    }
    return { ok: false, reason: "provider_invalid_response" };
  }

  const text = textParts.join("");
  if (
    isPrivateProductOutputFormat(responseFormat) ||
    responseFormat === sharedProductOutputFormatName
  ) {
    const privateOutput =
      isPrivateProductOutputFormat(responseFormat) && textParts.length > 0
        ? parsePrivateProductOutputText(text, responseFormat)
        : null;
    const parsed =
      textParts.length === 0
        ? null
        : responseFormat === sharedProductOutputFormatName
          ? parseConversationProductOutputText(text)
          : privateOutput;
    if (parsed?.safetyCheckRequested) {
      return { ok: true, kind: "safety_signal" };
    }
    if (calls.length > 0) {
      return {
        ok: true,
        kind: "content",
        text: parsed?.userVisibleText ?? text,
        calls,
      };
    }
    if (parsed === null || parsed.userVisibleText.trim().length === 0) {
      return {
        ok: false,
        reason:
          textParts.length === 0 ? "empty_output" : "provider_invalid_response",
      };
    }
    return {
      ok: true,
      kind: "content",
      text: parsed.userVisibleText,
      calls,
      ...(privateOutput?.offerHumanSupport !== undefined
        ? { offerHumanSupport: privateOutput.offerHumanSupport }
        : {}),
      ...(privateOutput?.todoAction !== undefined
        ? { todoAction: privateOutput.todoAction }
        : {}),
    };
  }
  if (text.trim().length === 0 && calls.length === 0) {
    return { ok: false, reason: "empty_output" };
  }
  return { ok: true, kind: "content", text, calls };
}

function parseSummaryOutput(output: unknown): ParsedSummaryOutput {
  if (!Array.isArray(output)) {
    return { ok: false, reason: "provider_invalid_response" };
  }
  const textParts: string[] = [];
  for (const item of output) {
    if (!isRecord(item) || typeof item.type !== "string") {
      return { ok: false, reason: "provider_invalid_response" };
    }
    if (item.type === "reasoning") continue;
    if (
      item.type !== "message" ||
      item.role !== "assistant" ||
      !Array.isArray(item.content)
    ) {
      return { ok: false, reason: "provider_invalid_response" };
    }
    if (item.status !== "completed") {
      return {
        ok: false,
        reason:
          item.status === "incomplete"
            ? "provider_incomplete"
            : "provider_invalid_response",
      };
    }
    for (const content of item.content) {
      if (!isRecord(content) || typeof content.type !== "string") {
        return { ok: false, reason: "provider_invalid_response" };
      }
      if (content.type === "refusal") {
        return { ok: false, reason: "provider_refusal" };
      }
      if (content.type !== "output_text" || typeof content.text !== "string") {
        return { ok: false, reason: "provider_invalid_response" };
      }
      textParts.push(content.text);
    }
  }
  const text = textParts.join("");
  if (text.trim().length === 0) {
    return { ok: false, reason: "empty_output" };
  }
  return { ok: true, text };
}

function parseCaseBriefMaintenanceOutput(
  output: unknown,
  plan: SharedCaseBriefMaintenanceReadyPlan,
): ParsedCaseBriefMaintenanceOutput {
  if (!Array.isArray(output)) {
    return { ok: false, reason: "provider_invalid_response" };
  }
  let message: Record<string, unknown> | null = null;
  for (const item of output) {
    if (!isRecord(item) || typeof item.type !== "string") {
      return { ok: false, reason: "provider_invalid_response" };
    }
    if (item.type === "reasoning") continue;
    if (
      item.type !== "message" ||
      item.role !== "assistant" ||
      !Array.isArray(item.content) ||
      message !== null
    ) {
      return { ok: false, reason: "provider_invalid_response" };
    }
    message = item;
  }
  if (message === null) return { ok: false, reason: "empty_output" };
  if (message.status === "incomplete") {
    return { ok: false, reason: "provider_incomplete" };
  }
  if (message.status !== "completed") {
    return { ok: false, reason: "provider_invalid_response" };
  }
  const content = message.content;
  if (!Array.isArray(content) || content.length !== 1) {
    return { ok: false, reason: "provider_invalid_response" };
  }
  const textBlock = content[0];
  if (!isRecord(textBlock) || typeof textBlock.type !== "string") {
    return { ok: false, reason: "provider_invalid_response" };
  }
  if (textBlock.type === "refusal") {
    return { ok: false, reason: "provider_refusal" };
  }
  if (textBlock.type !== "output_text" || typeof textBlock.text !== "string") {
    return { ok: false, reason: "provider_invalid_response" };
  }

  let rawProposal: unknown;
  try {
    rawProposal = JSON.parse(textBlock.text) as unknown;
  } catch {
    return { ok: false, reason: "provider_invalid_response" };
  }
  let decoded: ReturnType<
    SharedCaseBriefMaintenanceReadyPlan["decodeProposal"]
  >;
  try {
    decoded = plan.decodeProposal(rawProposal);
  } catch {
    return { ok: false, reason: "provider_invalid_response" };
  }
  if (decoded.status === "invalid_input") {
    return { ok: false, reason: "provider_invalid_response" };
  }
  return { ok: true, result: decoded };
}

function observationIdentityFromInput(
  input: ExecuteOpenAIConversationInput,
  attempt: ConversationRuntimeAttemptInput,
): ExecutionIdentity {
  const identity = readObservationIdentity(input, attempt);
  const scopeDigest = input.scope?.scopeDigest;
  return {
    ...identity,
    scopeDigest:
      typeof scopeDigest === "string" && /^[a-f0-9]{64}$/.test(scopeDigest)
        ? scopeDigest
        : null,
  };
}

function readSummaryObservationIdentity(
  input: ExecuteOpenAISummaryInput,
  attempt: z.infer<typeof summaryAttemptSchema>,
): ObservationIdentity {
  const source = summarySourceSchema.safeParse(input.source);
  if (!source.success) {
    throw new ConversationRuntimeProviderConfigurationError(
      "invalid_observation_identity",
      [["source"]],
    );
  }
  const profileRevision = fieldId(input.profile?.revision);
  if (
    profileRevision === null ||
    attempt.modelProfileRevision !== profileRevision
  ) {
    throw new ConversationRuntimeProviderConfigurationError(
      "invalid_observation_identity",
      [["attempt", "modelProfileRevision"]],
    );
  }
  return {
    operationId: source.data.operationId,
    attemptId: attempt.attemptId,
    purpose: "compaction",
    ordinal: attempt.ordinal,
    snapshotId: source.data.snapshotId,
    modelProfileRevision: attempt.modelProfileRevision,
  };
}

function readCaseBriefMaintenanceObservationIdentity(
  input: ExecuteOpenAICaseBriefMaintenanceInput,
  attempt: z.infer<typeof caseBriefMaintenanceAttemptSchema>,
): ObservationIdentity {
  const operation = summarySourceSchema.safeParse(input.operation);
  if (!operation.success) {
    throw new ConversationRuntimeProviderConfigurationError(
      "invalid_observation_identity",
      [["operation"]],
    );
  }
  const profile = conversationModelProfileSchema.safeParse(input.profile);
  if (
    !profile.success ||
    profile.data.revision !== attempt.modelProfileRevision
  ) {
    throw new ConversationRuntimeProviderConfigurationError(
      "invalid_observation_identity",
      [["attempt", "modelProfileRevision"]],
    );
  }
  return {
    operationId: operation.data.operationId,
    attemptId: attempt.attemptId,
    purpose: "case_maintenance",
    ordinal: attempt.ordinal,
    snapshotId: operation.data.snapshotId,
    modelProfileRevision: attempt.modelProfileRevision,
  };
}

function readObservedAt(observedAt: () => string): string {
  let value: unknown;
  try {
    value = observedAt();
  } catch {
    throw new ConversationRuntimeProviderConfigurationError(
      "invalid_observed_at",
      [["observedAt"]],
    );
  }
  const parsed = observedAtSchema.safeParse(value);
  if (!parsed.success) {
    throw new ConversationRuntimeProviderConfigurationError(
      "invalid_observed_at",
      [["observedAt"]],
    );
  }
  return parsed.data;
}

function readAllowedReturnedModels(value: unknown): string[] {
  const parsed = modelAllowlistSchema.safeParse(value);
  if (!parsed.success) {
    throw new ConversationRuntimeProviderConfigurationError(
      "invalid_model_allowlist",
      [["allowedReturnedModels"]],
    );
  }
  return parsed.data;
}

async function executeOpenAIResponsesOnce(
  input: Readonly<{
    request: ResponseCreateParamsNonStreaming;
    identity: ObservationIdentity;
    observedAt: string;
    boundary: HardenedOpenAIResponsesRawBoundary;
    abortSignal?: AbortSignal;
  }>,
): Promise<SharedExecutionResult> {
  if (input.abortSignal?.aborted) {
    return {
      kind: "failure",
      outcome: failure(
        "not_sent",
        "pre_aborted",
        input.identity,
        input.observedAt,
        {
          sendState: "not_sent",
          outcome: "failed_known",
        },
      ),
    };
  }

  let execution;
  try {
    execution = await input.boundary.execute(input.request, {
      clientRequestId: input.identity.attemptId,
      ...(input.abortSignal ? { abortSignal: input.abortSignal } : {}),
    });
  } catch (error) {
    if (
      error instanceof ConversationRuntimeAttemptBoundaryError &&
      !error.rawInvoked
    ) {
      const reason =
        error.code === "pre_aborted" ? "pre_aborted" : "invalid_contract";
      return {
        kind: "failure",
        outcome: failure("not_sent", reason, input.identity, input.observedAt, {
          sendState: "not_sent",
          outcome: "failed_known",
        }),
      };
    }
    const classified = classifyOpenAIResponsesFailure(error);
    const requestId = providerRequestId(
      "providerRequestId" in classified
        ? classified.providerRequestId
        : undefined,
    );
    const status =
      "metadata" in classified ? classified.metadata?.httpStatus : undefined;
    if (classified.kind === "delivery_unknown") {
      return {
        kind: "failure",
        outcome: failure(
          "outcome_unknown",
          classified.failureClass,
          input.identity,
          input.observedAt,
          {
            sendState: "unknown",
            outcome: "outcome_unknown",
            providerRequestId: requestId,
            httpStatus: status ?? null,
          },
        ),
      };
    }
    if (status === undefined) {
      return {
        kind: "failure",
        outcome: failure(
          "not_sent",
          "provider_configuration",
          input.identity,
          input.observedAt,
          {
            sendState: "not_sent",
            outcome: "failed_known",
            providerRequestId: requestId,
            httpStatus: null,
          },
        ),
      };
    }
    return {
      kind: "failure",
      outcome: failure(
        "failed_known",
        classified.failureClass,
        input.identity,
        input.observedAt,
        {
          sendState: "sent",
          outcome: "failed_known",
          providerRequestId: requestId,
          httpStatus: status,
        },
      ),
    };
  }

  const responseValue: unknown = execution.data;
  const response = isRecord(responseValue) ? responseValue : {};
  const status = response.status;
  const returnedModel = fieldId(response.model);
  const effectiveServiceTier =
    typeof response.service_tier === "string" &&
    response.service_tier.trim().length > 0
      ? response.service_tier
      : null;
  const requestId = providerRequestId(execution.requestId);
  const usage = usageFromResponse(status, response.usage);
  return {
    kind: "response",
    response,
    status,
    returnedModel,
    requestId,
    responseStatus: execution.response.status,
    bodyParseError: execution.bodyParseError,
    observe: (outcome) =>
      observation(input.identity, input.observedAt, {
        returnedModel,
        effectiveServiceTier,
        providerRequestId: requestId,
        httpStatus: execution.response.status,
        sendState: "sent",
        outcome,
        usage,
      }),
  };
}

function isTerminalResponseStatus(status: unknown): boolean {
  return (
    status === "completed" ||
    status === "failed" ||
    status === "incomplete" ||
    status === "cancelled"
  );
}

function completedResponseFailure(
  execution: SharedResponseExecution,
  identity: ObservationIdentity,
  observedAt: string,
  allowedReturnedModels: readonly string[],
  abortSignal?: AbortSignal,
): ProviderFailureOutcome | null {
  if (execution.bodyParseError) {
    return failure(
      "outcome_unknown",
      "provider_invalid_response",
      identity,
      observedAt,
      {
        returnedModel: execution.returnedModel,
        providerRequestId: execution.requestId,
        httpStatus: execution.responseStatus,
        sendState: "sent",
        outcome: "outcome_unknown",
      },
    );
  }
  if (!isTerminalResponseStatus(execution.status)) {
    return {
      kind: "outcome_unknown",
      reason: "provider_nonterminal",
      observation: execution.observe("outcome_unknown"),
    };
  }
  if (abortSignal?.aborted) {
    return {
      kind: "failed_known",
      reason: "provider_abort",
      observation: execution.observe("failed_known"),
    };
  }
  if (execution.status !== "completed") {
    const reason: ProviderFailureReason =
      execution.status === "incomplete"
        ? "provider_incomplete"
        : execution.status === "failed"
          ? "provider_failed"
          : execution.status === "cancelled"
            ? "provider_cancelled"
            : "provider_invalid_response";
    return {
      kind: "failed_known",
      reason,
      observation: execution.observe("failed_known"),
    };
  }
  if (
    execution.returnedModel === null ||
    !allowedReturnedModels.includes(execution.returnedModel)
  ) {
    return {
      kind: "failed_known",
      reason: "model_not_allowed",
      observation: execution.observe("failed_known"),
    };
  }
  return null;
}

export async function executeOpenAIConversation(
  input: ExecuteOpenAIConversationInput,
): Promise<ConversationProviderOutcome> {
  const parsedAttempt = attemptSchema.safeParse(input.attempt);
  if (!parsedAttempt.success) {
    throw new ConversationRuntimeProviderConfigurationError(
      "invalid_attempt",
      parsedAttempt.error.issues.map((issue) => [
        "attempt",
        ...issue.path.map((segment) =>
          typeof segment === "symbol" ? String(segment) : segment,
        ),
      ]),
    );
  }
  const allowedReturnedModels = readAllowedReturnedModels(
    input.allowedReturnedModels,
  );
  const identity = observationIdentityFromInput(input, parsedAttempt.data);
  const observedAt = readObservedAt(input.observedAt);

  let request;
  try {
    request = buildConversationResponseRequest(input);
  } catch (error) {
    if (!(error instanceof ConversationRuntimeWireError)) throw error;
    return failure("not_sent", "invalid_contract", identity, observedAt, {
      sendState: "not_sent",
      outcome: "failed_known",
    });
  }

  const replyToTriggerId = input.turn.trigger.source.sourceId;
  const dispatched = await executeOpenAIResponsesOnce({
    request,
    identity,
    observedAt,
    boundary: input.boundary,
    ...(input.abortSignal ? { abortSignal: input.abortSignal } : {}),
  });
  if (dispatched.kind === "failure") return dispatched.outcome;
  const responseFailure = completedResponseFailure(
    dispatched,
    identity,
    observedAt,
    allowedReturnedModels,
    input.abortSignal,
  );
  if (responseFailure !== null) return responseFailure;

  const parsedOutput = parseOutput(
    dispatched.response.output,
    identity,
    input.profile.responseFormat,
    request.tools?.some(
      (tool) => tool.type === "function" && tool.name === "read_todo",
    ) === true,
  );
  if (!parsedOutput.ok) {
    return {
      kind: "failed_known",
      reason: parsedOutput.reason,
      observation: dispatched.observe("failed_known"),
    };
  }
  const capturedObservation = dispatched.observe("completed");
  if (parsedOutput.kind === "safety_signal") {
    return {
      kind: "safety_signal",
      observation: capturedObservation,
      signal: "private_safety_check_requested",
    };
  }
  if (parsedOutput.calls.length > 0) {
    return {
      kind: "tool_continuation",
      observation: capturedObservation,
      calls: [...parsedOutput.calls],
    };
  }

  const reply: ReplyCandidate = {
    schemaVersion: "reply/1",
    operationId: identity.operationId,
    attemptId: identity.attemptId,
    snapshotId: identity.snapshotId,
    replyToTriggerId,
    text: parsedOutput.text,
    citedSourceRefs: [],
    proposedCaseDelta: null,
    ...(parsedOutput.offerHumanSupport !== undefined
      ? { offerHumanSupport: parsedOutput.offerHumanSupport }
      : {}),
    ...(parsedOutput.todoAction !== undefined
      ? { todoAction: parsedOutput.todoAction }
      : {}),
  };
  return { kind: "reply", observation: capturedObservation, reply };
}

export async function executeOpenAISummary(
  input: ExecuteOpenAISummaryInput,
): Promise<OpenAISummaryProviderOutcome> {
  const parsedAttempt = summaryAttemptSchema.safeParse(input.attempt);
  if (!parsedAttempt.success) {
    throw new ConversationRuntimeProviderConfigurationError(
      "invalid_attempt",
      parsedAttempt.error.issues.map((issue) => [
        "attempt",
        ...issue.path.map((segment) =>
          typeof segment === "symbol" ? String(segment) : segment,
        ),
      ]),
    );
  }
  const allowedReturnedModels = readAllowedReturnedModels(
    input.allowedReturnedModels,
  );
  const identity = readSummaryObservationIdentity(input, parsedAttempt.data);
  const observedAt = readObservedAt(input.observedAt);

  let request: ResponseCreateParamsNonStreaming;
  try {
    request = buildOpenAISummaryResponseRequest(
      input.context,
      input.profile,
      input.maxOutputTokens,
      input.safetyIdentifier,
    );
  } catch (error) {
    if (!(error instanceof OpenAISummaryWireError)) throw error;
    return failure("not_sent", "invalid_contract", identity, observedAt, {
      sendState: "not_sent",
      outcome: "failed_known",
    });
  }

  try {
    const preview: ProviderRequestPreview = {
      schemaVersion: "provider_request_preview/1",
      serializedRequest: JSON.stringify(request),
      priorObservations: [],
    };
    buildSummaryInputCountProjection(preview);
  } catch (error) {
    if (!(error instanceof ConversationRequestPreflightError)) throw error;
    return failure("not_sent", "invalid_contract", identity, observedAt, {
      sendState: "not_sent",
      outcome: "failed_known",
    });
  }

  const dispatched = await executeOpenAIResponsesOnce({
    request,
    identity,
    observedAt,
    boundary: input.boundary,
    ...(input.abortSignal ? { abortSignal: input.abortSignal } : {}),
  });
  if (dispatched.kind === "failure") return dispatched.outcome;

  const responseFailure = completedResponseFailure(
    dispatched,
    identity,
    observedAt,
    allowedReturnedModels,
    input.abortSignal,
  );
  if (responseFailure !== null) return responseFailure;

  const parsedOutput = parseSummaryOutput(dispatched.response.output);
  if (!parsedOutput.ok) {
    return {
      kind: "failed_known",
      reason: parsedOutput.reason,
      observation: dispatched.observe("failed_known"),
    };
  }
  return {
    kind: "summary",
    text: parsedOutput.text,
    observation: dispatched.observe("completed"),
  };
}

export async function executeOpenAICaseBriefMaintenance(
  input: ExecuteOpenAICaseBriefMaintenanceInput,
): Promise<OpenAICaseBriefMaintenanceProviderOutcome> {
  const parsedAttempt = caseBriefMaintenanceAttemptSchema.safeParse(
    input.attempt,
  );
  if (!parsedAttempt.success) {
    throw new ConversationRuntimeProviderConfigurationError(
      "invalid_attempt",
      parsedAttempt.error.issues.map((issue) => [
        "attempt",
        ...issue.path.map((segment) =>
          typeof segment === "symbol" ? String(segment) : segment,
        ),
      ]),
    );
  }
  const allowedReturnedModels = readAllowedReturnedModels(
    input.allowedReturnedModels,
  );
  const identity = readCaseBriefMaintenanceObservationIdentity(
    input,
    parsedAttempt.data,
  );
  const capturedAt = readObservedAt(input.observedAt);

  let request: ResponseCreateParamsNonStreaming;
  try {
    request = buildSharedCaseBriefMaintenanceResponseRequest(
      input.plan,
      input.profile,
      input.safetyIdentifier,
    );
  } catch (error) {
    if (!(error instanceof SharedCaseBriefMaintenanceWireError)) throw error;
    return failure("not_sent", "invalid_contract", identity, capturedAt, {
      sendState: "not_sent",
      outcome: "failed_known",
    });
  }

  const dispatched = await executeOpenAIResponsesOnce({
    request,
    identity,
    observedAt: capturedAt,
    boundary: input.boundary,
    ...(input.abortSignal ? { abortSignal: input.abortSignal } : {}),
  });
  if (dispatched.kind === "failure") return dispatched.outcome;

  const responseFailure = completedResponseFailure(
    dispatched,
    identity,
    capturedAt,
    allowedReturnedModels,
    input.abortSignal,
  );
  if (responseFailure !== null) return responseFailure;

  const parsedOutput = parseCaseBriefMaintenanceOutput(
    dispatched.response.output,
    input.plan,
  );
  if (!parsedOutput.ok) {
    return {
      kind: "failed_known",
      reason: parsedOutput.reason,
      observation: dispatched.observe("failed_known"),
    };
  }
  const observation = dispatched.observe("completed");
  if (parsedOutput.result.status === "no_change") {
    return { kind: "no_change", observation };
  }
  return {
    kind: "proposal",
    delta: parsedOutput.result.delta,
    observation,
  };
}
