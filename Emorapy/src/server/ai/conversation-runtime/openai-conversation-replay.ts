import { isDeepStrictEqual } from "node:util";
import { toResponseInputItems } from "openai/lib/responses/ResponseInputItems";
import type {
  ResponseCreateParamsNonStreaming,
  ResponseFunctionToolCall,
  ResponseInputItem,
  ResponseOutputItem,
  ResponseOutputMessage,
  ResponseOutputText,
  ResponseReasoningItem,
} from "openai/resources/responses/responses";

import {
  attemptObservationSchema,
  type AttemptObservation,
} from "@/server/ai/conversation-runtime/contracts/outcome";
import {
  toolCallNameSchema,
  toolCallSchema,
  type ContextSnapshot,
} from "@/server/ai/conversation-runtime/contracts/context";
import {
  personalTodoToolResultSchema,
  toolArgumentsSchemas,
  toolResultSchema,
  type ConversationRuntimeToolCall,
} from "@/server/ai/conversation-runtime/contracts/read-tools";
import type { ConversationProviderOutcome } from "@/server/ai/conversation-runtime/contracts/outcome";
import type { HardenedOpenAIResponsesRawBoundary } from "@/server/ai/openai/hardened-openai-responses-boundary";
import {
  buildConversationResponseRequest,
  type ConversationRequestInput,
} from "@/server/ai/conversation-runtime/openai-wire";
import {
  buildConversationInputCountProjection,
  hasMatchedFunctionCallOutputs,
  hasValidFunctionCallExchange,
  type ProviderRequestPreview,
} from "@/server/ai/conversation-runtime/conversation-request-preflight";
export type { ProviderRequestPreview } from "@/server/ai/conversation-runtime/conversation-request-preflight";

export type CompactedToolFrameProviderItem =
  | Readonly<{
      type: "message";
      role: "assistant";
      status: "completed";
      content: readonly ResponseOutputText[];
      phase?: "commentary" | "final_answer" | null;
    }>
  | Readonly<{
      type: "function_call";
      call_id: string;
      name: string;
      arguments: string;
      status?: "completed";
      caller?: Readonly<{ type: "direct" }> | null;
      namespace?: null;
    }>
  | Readonly<{
      type: "function_call_output";
      call_id: string;
      output: string;
      status?: "completed" | null;
      caller?: Readonly<{ type: "direct" }> | null;
    }>;

export type CompletedToolFrame = Readonly<{
  schemaVersion: "completed_tool_frame/1";
  contextBinding: Readonly<Record<string, unknown>>;
  requestParameters: Readonly<Record<string, unknown>>;
  messages: readonly ContextSnapshot["messages"][number][];
  providerItems: readonly CompactedToolFrameProviderItem[];
  priorObservations: readonly AttemptObservation[];
}>;

export type OpenAIConversationReplayInitialFrame = Readonly<{
  conversation: ConversationRequestInput;
  frame: CompletedToolFrame;
}>;

export type ReplayToolOutput = Readonly<{
  callId: string;
  output: string;
}>;

export type OpenAIConversationReplay = Readonly<{
  boundary: HardenedOpenAIResponsesRawBoundary;
  priorObservations: readonly AttemptObservation[];
  acceptToolContinuation: (
    outcome: Extract<
      ConversationProviderOutcome,
      { kind: "tool_continuation" }
    >,
  ) => void;
  createContinuationPreview: (
    nativeRequest: ResponseCreateParamsNonStreaming,
    calls: readonly ConversationRuntimeToolCall[],
    outputs: readonly ReplayToolOutput[],
    priorObservations: readonly AttemptObservation[],
    toolChoice: "auto" | "none",
  ) => ProviderRequestPreview;
  confirmPreparedContinuation: (
    nativeRequest: ResponseCreateParamsNonStreaming,
    toolChoice: "auto" | "none",
  ) => void;
}>;

const reasoningInclude = ["reasoning.encrypted_content"] as const;

type CapturedExecution = Readonly<{
  request: ResponseCreateParamsNonStreaming;
  data: unknown;
  bodyParseError: boolean;
}>;

type PreparedContinuation = Readonly<{
  nativeRequest: ResponseCreateParamsNonStreaming;
  actualRequest: ResponseCreateParamsNonStreaming;
  calls: readonly ConversationRuntimeToolCall[];
  outputs: readonly ReplayToolOutput[];
  toolChoice: "auto" | "none";
}>;

class ReplayValidationError extends Error {
  constructor() {
    super("OpenAI conversation replay is not supported.");
    this.name = "ReplayValidationError";
  }
}

function failReplay(): never {
  throw new ReplayValidationError();
}

function initialActualRequest(
  nativeRequest: ResponseCreateParamsNonStreaming,
  toolChoice?: "auto" | "none",
): ResponseCreateParamsNonStreaming {
  if (nativeRequest.include !== undefined) return failReplay();
  const request = {
    ...structuredClone(nativeRequest),
    include: [...reasoningInclude],
  };
  if (toolChoice === "none") request.tool_choice = "none";
  return request;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasOnlyKeys(
  value: Record<string, unknown>,
  allowed: readonly string[],
): boolean {
  const allowedSet = new Set(allowed);
  return Object.keys(value).every((key) => allowedSet.has(key));
}

function nonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function isByteArray(value: unknown): value is number[] {
  return (
    Array.isArray(value) &&
    value.every((byte) => Number.isInteger(byte) && byte >= 0 && byte <= 255)
  );
}

function isSafeIndex(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0;
}

function isLogprobCore(value: unknown): value is Record<string, unknown> {
  return (
    isRecord(value) &&
    hasOnlyKeys(value, ["token", "bytes", "logprob"]) &&
    typeof value.token === "string" &&
    isByteArray(value.bytes) &&
    typeof value.logprob === "number" &&
    Number.isFinite(value.logprob)
  );
}

function isLogprob(value: unknown): boolean {
  if (
    !isRecord(value) ||
    !hasOnlyKeys(value, ["token", "bytes", "logprob", "top_logprobs"]) ||
    !isLogprobCore({
      token: value.token,
      bytes: value.bytes,
      logprob: value.logprob,
    }) ||
    !Array.isArray(value.top_logprobs)
  ) {
    return false;
  }
  return value.top_logprobs.every(isLogprobCore);
}

function isOutputTextAnnotation(value: unknown): boolean {
  if (!isRecord(value) || typeof value.type !== "string") return false;
  switch (value.type) {
    case "file_citation":
      return (
        hasOnlyKeys(value, ["type", "file_id", "filename", "index"]) &&
        typeof value.file_id === "string" &&
        typeof value.filename === "string" &&
        isSafeIndex(value.index)
      );
    case "url_citation":
      return (
        hasOnlyKeys(value, [
          "type",
          "start_index",
          "end_index",
          "url",
          "title",
        ]) &&
        isSafeIndex(value.start_index) &&
        isSafeIndex(value.end_index) &&
        value.end_index >= value.start_index &&
        typeof value.url === "string" &&
        typeof value.title === "string"
      );
    case "container_file_citation":
      return (
        hasOnlyKeys(value, [
          "type",
          "container_id",
          "file_id",
          "filename",
          "start_index",
          "end_index",
        ]) &&
        typeof value.container_id === "string" &&
        typeof value.file_id === "string" &&
        typeof value.filename === "string" &&
        isSafeIndex(value.start_index) &&
        isSafeIndex(value.end_index) &&
        value.end_index >= value.start_index
      );
    case "file_path":
      return (
        hasOnlyKeys(value, ["type", "file_id", "index"]) &&
        typeof value.file_id === "string" &&
        isSafeIndex(value.index)
      );
    default:
      return false;
  }
}

function isOutputText(value: unknown): value is ResponseOutputText {
  return (
    isRecord(value) &&
    value.type === "output_text" &&
    typeof value.text === "string" &&
    Array.isArray(value.annotations) &&
    value.annotations.every(isOutputTextAnnotation) &&
    (value.logprobs === undefined ||
      (Array.isArray(value.logprobs) && value.logprobs.every(isLogprob))) &&
    hasOnlyKeys(value, ["type", "text", "annotations", "logprobs"])
  );
}

function isAllowedReasoningText(value: unknown, type: string): boolean {
  return (
    isRecord(value) &&
    value.type === type &&
    typeof value.text === "string" &&
    hasOnlyKeys(value, ["type", "text"])
  );
}

function validateReasoningPlaintext(value: Record<string, unknown>): void {
  if (
    value.summary !== undefined &&
    (!Array.isArray(value.summary) ||
      !value.summary.every((part) =>
        isAllowedReasoningText(part, "summary_text"),
      ))
  ) {
    failReplay();
  }
  if (
    value.content !== undefined &&
    (!Array.isArray(value.content) ||
      !value.content.every((part) =>
        isAllowedReasoningText(part, "reasoning_text"),
      ))
  ) {
    failReplay();
  }
}

function normalizeReasoning(
  value: Record<string, unknown>,
): ResponseReasoningItem {
  if (
    !hasOnlyKeys(value, [
      "id",
      "type",
      "status",
      "summary",
      "content",
      "encrypted_content",
      "created_by",
    ]) ||
    value.type !== "reasoning" ||
    !nonEmptyString(value.id) ||
    !nonEmptyString(value.encrypted_content) ||
    (value.status !== undefined && value.status !== "completed") ||
    (value.created_by !== undefined && !nonEmptyString(value.created_by))
  ) {
    return failReplay();
  }
  validateReasoningPlaintext(value);
  return {
    id: value.id,
    type: "reasoning",
    summary: [],
    encrypted_content: value.encrypted_content,
    ...(value.status === undefined ? {} : { status: "completed" as const }),
  };
}

function normalizeAssistantMessage(
  value: Record<string, unknown>,
): ResponseOutputMessage {
  if (
    !hasOnlyKeys(value, [
      "id",
      "type",
      "role",
      "status",
      "phase",
      "content",
      "created_by",
    ]) ||
    !nonEmptyString(value.id) ||
    value.type !== "message" ||
    value.role !== "assistant" ||
    value.status !== "completed" ||
    !Array.isArray(value.content) ||
    value.content.length === 0 ||
    !value.content.every(isOutputText) ||
    (value.phase !== undefined &&
      value.phase !== null &&
      value.phase !== "commentary" &&
      value.phase !== "final_answer") ||
    (value.created_by !== undefined && !nonEmptyString(value.created_by))
  ) {
    return failReplay();
  }
  return {
    id: value.id,
    type: "message",
    role: "assistant",
    status: "completed",
    content: structuredClone(value.content) as ResponseOutputText[],
    ...(value.phase === undefined ? {} : { phase: value.phase }),
  };
}

function normalizeFunctionCall(
  value: Record<string, unknown>,
  nativeCall: ConversationRuntimeToolCall | undefined,
): ResponseFunctionToolCall {
  if (
    !hasOnlyKeys(value, [
      "id",
      "type",
      "status",
      "call_id",
      "name",
      "arguments",
      "caller",
      "namespace",
      "created_by",
    ]) ||
    value.type !== "function_call" ||
    !nonEmptyString(value.id) ||
    !nonEmptyString(value.call_id) ||
    !nonEmptyString(value.name) ||
    typeof value.arguments !== "string" ||
    (value.status !== undefined && value.status !== "completed") ||
    (value.namespace !== undefined && value.namespace !== null) ||
    (value.created_by !== undefined && !nonEmptyString(value.created_by)) ||
    (value.caller !== undefined &&
      value.caller !== null &&
      (!isRecord(value.caller) ||
        value.caller.type !== "direct" ||
        !hasOnlyKeys(value.caller, ["type"])))
  ) {
    return failReplay();
  }

  let argumentsValue: unknown;
  try {
    argumentsValue = JSON.parse(value.arguments);
  } catch {
    return failReplay();
  }
  if (
    !isRecord(argumentsValue) ||
    nativeCall === undefined ||
    nativeCall.callId !== value.call_id ||
    nativeCall.name !== value.name ||
    !isDeepStrictEqual(argumentsValue, nativeCall.arguments)
  ) {
    return failReplay();
  }

  return {
    id: value.id,
    type: "function_call",
    call_id: value.call_id,
    name: value.name,
    arguments: value.arguments,
    ...(value.status === undefined ? {} : { status: "completed" as const }),
    ...(value.caller === undefined || value.caller === null
      ? {}
      : { caller: { type: "direct" as const } }),
  };
}

function normalizeProviderOutput(
  data: unknown,
  outcome: Extract<ConversationProviderOutcome, { kind: "tool_continuation" }>,
): readonly ResponseInputItem[] {
  if (
    !isRecord(data) ||
    data.status !== "completed" ||
    !Array.isArray(data.output)
  ) {
    return failReplay();
  }

  let callIndex = 0;
  const normalizedOutput: ResponseOutputItem[] = [];
  for (const item of data.output) {
    if (!isRecord(item) || typeof item.type !== "string") return failReplay();
    if (item.type === "reasoning") {
      normalizedOutput.push(normalizeReasoning(item));
    } else if (item.type === "message") {
      normalizedOutput.push(normalizeAssistantMessage(item));
    } else if (item.type === "function_call") {
      normalizedOutput.push(
        normalizeFunctionCall(item, outcome.calls[callIndex]),
      );
      callIndex += 1;
    } else {
      return failReplay();
    }
  }

  if (callIndex !== outcome.calls.length || callIndex === 0)
    return failReplay();

  let sdkNormalized: ResponseInputItem[];
  try {
    sdkNormalized = toResponseInputItems(normalizedOutput);
  } catch {
    return failReplay();
  }
  if (
    sdkNormalized.length !== normalizedOutput.length ||
    !isDeepStrictEqual(sdkNormalized, normalizedOutput)
  ) {
    return failReplay();
  }
  return structuredClone(sdkNormalized);
}

function parseRuntimeContextSnapshotId(item: unknown): string {
  if (
    !isRecord(item) ||
    item.type !== "message" ||
    item.role !== "user" ||
    typeof item.content !== "string"
  ) {
    return failReplay();
  }
  let envelope: unknown;
  try {
    envelope = JSON.parse(item.content);
  } catch {
    return failReplay();
  }
  if (
    !isRecord(envelope) ||
    envelope.kind !== "runtime_context" ||
    !nonEmptyString(envelope.snapshotId)
  ) {
    return failReplay();
  }
  return envelope.snapshotId;
}

function nativePrefixMatches(
  previousInput: readonly ResponseInputItem[],
  nativeInput: readonly ResponseInputItem[],
): boolean {
  if (nativeInput.length < previousInput.length || previousInput.length === 0) {
    return false;
  }
  const baseEnvelope = JSON.parse(
    (previousInput[0] as { content: string }).content,
  ) as Record<string, unknown>;
  const nativeEnvelope = JSON.parse(
    (nativeInput[0] as { content: string }).content,
  ) as Record<string, unknown>;
  const previousSnapshotId = parseRuntimeContextSnapshotId(previousInput[0]);
  if (
    !nonEmptyString(nativeEnvelope.snapshotId) ||
    baseEnvelope.snapshotId !== previousSnapshotId
  ) {
    return false;
  }
  nativeEnvelope.snapshotId = previousSnapshotId;
  return (
    isDeepStrictEqual(baseEnvelope, nativeEnvelope) &&
    isDeepStrictEqual(
      previousInput.slice(1),
      nativeInput.slice(1, previousInput.length),
    )
  );
}

function requestWithoutInput(
  request: ResponseCreateParamsNonStreaming,
): Record<string, unknown> {
  const copy = structuredClone(request) as unknown as Record<string, unknown>;
  delete copy.input;
  return copy;
}

function continuationRequest(
  previousNativeRequest: ResponseCreateParamsNonStreaming,
  previousActualRequest: ResponseCreateParamsNonStreaming,
  nativeRequest: ResponseCreateParamsNonStreaming,
  replayOutput: readonly ResponseInputItem[],
  calls: readonly ConversationRuntimeToolCall[],
  outputs: readonly ReplayToolOutput[],
  toolChoice: "auto" | "none",
): ResponseCreateParamsNonStreaming {
  if (
    !Array.isArray(previousNativeRequest.input) ||
    !Array.isArray(previousActualRequest.input) ||
    !Array.isArray(nativeRequest.input) ||
    previousActualRequest.include === undefined ||
    nativeRequest.include !== undefined ||
    nativeRequest.tool_choice !== "auto" ||
    calls.length === 0 ||
    calls.length !== outputs.length ||
    !isDeepStrictEqual(
      requestWithoutInput(previousNativeRequest),
      requestWithoutInput(nativeRequest),
    ) ||
    !isDeepStrictEqual(requestWithoutInput(previousActualRequest), {
      ...requestWithoutInput(nativeRequest),
      include: structuredClone(previousActualRequest.include),
    })
  ) {
    return failReplay();
  }

  const previousNativeInput = previousNativeRequest.input;
  const previousActualInput = previousActualRequest.input;
  const nativeInput = nativeRequest.input;
  if (!nativePrefixMatches(previousNativeInput, nativeInput)) {
    return failReplay();
  }

  const nativeTail = nativeInput.slice(previousNativeInput.length);
  if (nativeTail.length !== calls.length + outputs.length) return failReplay();
  const nativeCallItems = nativeTail.slice(0, calls.length);
  const nativeOutputItems = nativeTail.slice(calls.length);

  for (const [index, call] of calls.entries()) {
    const item = nativeCallItems[index];
    if (
      !isRecord(item) ||
      item.type !== "function_call" ||
      item.call_id !== call.callId ||
      item.name !== call.name ||
      typeof item.arguments !== "string"
    ) {
      return failReplay();
    }
    let argumentsValue: unknown;
    try {
      argumentsValue = JSON.parse(item.arguments);
    } catch {
      return failReplay();
    }
    if (
      !isRecord(argumentsValue) ||
      !isDeepStrictEqual(argumentsValue, call.arguments)
    ) {
      return failReplay();
    }
  }

  for (const [index, output] of outputs.entries()) {
    const item = nativeOutputItems[index];
    if (
      !isRecord(item) ||
      item.type !== "function_call_output" ||
      item.call_id !== output.callId ||
      item.output !== output.output
    ) {
      return failReplay();
    }
  }

  const input = [
    ...structuredClone(previousActualInput),
    ...structuredClone(replayOutput),
    ...structuredClone(nativeOutputItems),
  ] as ResponseInputItem[];
  const actualRequest = {
    ...structuredClone(previousActualRequest),
    input,
  };
  actualRequest.tool_choice = toolChoice;
  return actualRequest;
}

type PreparedConversationFrameInput = Readonly<{
  conversation: ConversationRequestInput;
  nativeRequest: ResponseCreateParamsNonStreaming;
  canonicalRequest: ResponseCreateParamsNonStreaming;
  canonicalInput: readonly ResponseInputItem[];
  nativeToolInput: readonly ResponseInputItem[];
  projectedToolOutputs: ReadonlyMap<string, string> | null;
  nativeToolMessages: readonly ContextSnapshot["messages"][number][];
  contextBinding: Readonly<Record<string, unknown>>;
}>;

function cloneForReplay<T>(value: T): T {
  try {
    return structuredClone(value);
  } catch {
    return failReplay();
  }
}

function freezeReplayValue<T>(value: T, seen = new WeakSet<object>()): T {
  if (typeof value !== "object" || value === null) return value;
  if (seen.has(value)) return value;
  seen.add(value);
  for (const child of Object.values(value)) {
    freezeReplayValue(child, seen);
  }
  return Object.freeze(value);
}

function withoutInput(value: Record<string, unknown>): Record<string, unknown> {
  const copy = cloneForReplay(value);
  delete copy.input;
  return copy;
}

function prepareConversationFrameInput(
  input: unknown,
): PreparedConversationFrameInput {
  if (
    !isRecord(input) ||
    !hasOnlyKeys(input, [
      "turn",
      "scope",
      "snapshot",
      "policy",
      "profile",
      "safetyIdentifier",
    ])
  ) {
    return failReplay();
  }
  const conversation = cloneForReplay(input) as ConversationRequestInput;
  const messages = conversation.snapshot.messages;
  const firstToolMessageIndex = messages.findIndex(
    (message) => message.sourceRef === null,
  );
  if (
    firstToolMessageIndex < 0 ||
    messages
      .slice(firstToolMessageIndex)
      .some((message) => message.sourceRef !== null)
  ) {
    return failReplay();
  }

  const canonicalMessages = messages.slice(0, firstToolMessageIndex);
  const nativeToolMessages = messages.slice(firstToolMessageIndex);
  const canonicalConversation: ConversationRequestInput = {
    ...conversation,
    snapshot: { ...conversation.snapshot, messages: canonicalMessages },
  };

  let nativeRequest: ResponseCreateParamsNonStreaming;
  let canonicalRequest: ResponseCreateParamsNonStreaming;
  try {
    nativeRequest = buildConversationResponseRequest(conversation);
    canonicalRequest = buildConversationResponseRequest(canonicalConversation);
  } catch {
    return failReplay();
  }
  if (
    !Array.isArray(nativeRequest.input) ||
    !Array.isArray(canonicalRequest.input) ||
    canonicalRequest.input.length === 0 ||
    !isDeepStrictEqual(
      canonicalRequest.input,
      nativeRequest.input.slice(0, canonicalRequest.input.length),
    )
  ) {
    return failReplay();
  }

  for (const message of nativeToolMessages) {
    if (message.role === "assistant") {
      if (
        message.content !== "" ||
        message.speakerId !== null ||
        message.toolCallId !== null ||
        message.toolCalls.length === 0
      ) {
        return failReplay();
      }
      for (const call of message.toolCalls) {
        const parsedCall = toolCallSchema.safeParse(call);
        if (
          !parsedCall.success ||
          parsedCall.data.operationId !== conversation.turn.operationId ||
          parsedCall.data.scopeDigest !== conversation.scope.scopeDigest
        ) {
          return failReplay();
        }
        const argumentsResult = toolArgumentsSchemas[
          parsedCall.data.name
        ].safeParse(parsedCall.data.arguments);
        if (
          !argumentsResult.success ||
          !isDeepStrictEqual(argumentsResult.data, parsedCall.data.arguments)
        ) {
          return failReplay();
        }
      }
    } else if (
      message.role !== "tool" ||
      message.speakerId !== null ||
      message.toolCalls.length !== 0 ||
      !nonEmptyString(message.toolCallId)
    ) {
      return failReplay();
    }
  }

  const nativeToolInput = nativeRequest.input.slice(
    canonicalRequest.input.length,
  );
  if (
    nativeToolInput.length === 0 ||
    !nativeToolInput.every(
      (item) =>
        isRecord(item) &&
        (item.type === "function_call" || item.type === "function_call_output"),
    )
  ) {
    return failReplay();
  }

  let projectedToolOutputs: ReadonlyMap<string, string> | null = null;
  if (conversation.policy.sharedSpeakerProjection !== undefined) {
    const outputs = new Map<string, string>();
    for (const item of nativeToolInput) {
      if (item.type !== "function_call_output") continue;
      if (
        !nonEmptyString(item.call_id) ||
        typeof item.output !== "string" ||
        outputs.has(item.call_id)
      ) {
        return failReplay();
      }
      outputs.set(item.call_id, item.output);
    }
    if (outputs.size === 0) return failReplay();
    projectedToolOutputs = outputs;
  }

  const contextBinding = runtimeContextBinding(canonicalRequest.input[0]);
  return {
    conversation,
    nativeRequest,
    canonicalRequest,
    canonicalInput: canonicalRequest.input,
    nativeToolInput,
    projectedToolOutputs,
    nativeToolMessages,
    contextBinding,
  };
}

function runtimeContextBinding(
  item: ResponseInputItem | undefined,
): Readonly<Record<string, unknown>> {
  if (
    !isRecord(item) ||
    item.type !== "message" ||
    item.role !== "user" ||
    typeof item.content !== "string"
  ) {
    return failReplay();
  }
  let envelope: unknown;
  try {
    envelope = JSON.parse(item.content);
  } catch {
    return failReplay();
  }
  const envelopeKeys = [
    "kind",
    "schemaVersion",
    "snapshotId",
    "operationId",
    "threadId",
    "epoch",
    "scopeDigest",
    "readThroughSeq",
    "checkpoint",
    "blocks",
    "replyToTrigger",
  ];
  if (
    !isRecord(envelope) ||
    !hasOnlyKeys(envelope, envelopeKeys) ||
    envelope.kind !== "runtime_context" ||
    envelope.schemaVersion !== "runtime_context/2" ||
    !nonEmptyString(envelope.snapshotId) ||
    !nonEmptyString(envelope.operationId) ||
    !nonEmptyString(envelope.threadId) ||
    typeof envelope.epoch !== "string" ||
    typeof envelope.scopeDigest !== "string" ||
    typeof envelope.readThroughSeq !== "string" ||
    !Object.hasOwn(envelope, "checkpoint") ||
    !isRecord(envelope.blocks) ||
    !isRecord(envelope.replyToTrigger)
  ) {
    return failReplay();
  }
  for (const key of envelopeKeys) {
    if (!Object.hasOwn(envelope, key)) return failReplay();
  }
  const binding = cloneForReplay(envelope);
  delete binding.snapshotId;
  delete binding.checkpoint;
  return binding;
}

function parsePreview(value: unknown): Readonly<{
  request: Record<string, unknown>;
  priorObservations: readonly AttemptObservation[];
}> {
  if (!isRecord(value)) return failReplay();
  const preview = cloneForReplay(value) as unknown as ProviderRequestPreview;
  try {
    buildConversationInputCountProjection(preview);
  } catch {
    return failReplay();
  }
  if (typeof preview.serializedRequest !== "string") return failReplay();
  let request: unknown;
  try {
    request = JSON.parse(preview.serializedRequest);
  } catch {
    return failReplay();
  }
  if (!isRecord(request) || !Array.isArray(request.input)) {
    return failReplay();
  }
  return {
    request,
    priorObservations: cloneForReplay(preview.priorObservations),
  };
}

function actualRequestMatchesNative(
  actualRequest: Record<string, unknown>,
  nativeRequest: ResponseCreateParamsNonStreaming,
): boolean {
  const actualWithoutInput = withoutInput(actualRequest);
  const nativeWithoutInput = requestWithoutInput(nativeRequest);
  const expected: Record<string, unknown> = {
    ...nativeWithoutInput,
    include: [...reasoningInclude],
  };
  if (isDeepStrictEqual(actualWithoutInput, expected)) return true;
  if (
    actualWithoutInput.tool_choice !== "none" ||
    expected.tool_choice !== "auto" ||
    !hasValidFunctionCallExchange(actualRequest.input)
  ) {
    return false;
  }
  delete actualWithoutInput.tool_choice;
  delete expected.tool_choice;
  return isDeepStrictEqual(actualWithoutInput, expected);
}

function requestParametersForFrame(
  request: ResponseCreateParamsNonStreaming,
): Record<string, unknown> {
  const parameters = requestWithoutInput(request);
  delete parameters.include;
  return parameters;
}

function frameRequestParametersMatch(
  frameParameters: Readonly<Record<string, unknown>>,
  nativeRequest: ResponseCreateParamsNonStreaming,
  providerItems: readonly CompactedToolFrameProviderItem[],
): boolean {
  const expected = requestParametersForFrame(nativeRequest);
  const actual = cloneForReplay(frameParameters) as Record<string, unknown>;
  if (isDeepStrictEqual(actual, expected)) return true;
  if (
    actual.tool_choice !== "none" ||
    expected.tool_choice !== "auto" ||
    !hasMatchedFunctionCallOutputs(providerItems)
  ) {
    return false;
  }
  delete actual.tool_choice;
  delete expected.tool_choice;
  return isDeepStrictEqual(actual, expected);
}

function canonicalPrefixFirstMetadataMatches(
  actualPrefix: readonly ResponseInputItem[],
  nativePrefix: readonly ResponseInputItem[],
): boolean {
  const actualFirst = actualPrefix[0];
  const nativeFirst = nativePrefix[0];
  if (!isRecord(actualFirst) || !isRecord(nativeFirst)) return false;
  const actualMetadata = cloneForReplay(actualFirst);
  const nativeMetadata = cloneForReplay(nativeFirst);
  delete actualMetadata.content;
  delete nativeMetadata.content;
  return isDeepStrictEqual(actualMetadata, nativeMetadata);
}

function validateToolResultOutput(
  output: string,
  callId: string,
  dependencyRefs: ConversationRequestInput["scope"]["dependencyRefs"],
  personalTodo: boolean,
): boolean {
  let value: unknown;
  try {
    value = JSON.parse(output);
  } catch {
    return false;
  }
  if (personalTodo) {
    const parsed = personalTodoToolResultSchema.safeParse(value);
    return parsed.success && parsed.data.callId === callId;
  }
  const parsed = toolResultSchema.safeParse(value);
  return (
    parsed.success &&
    parsed.data.callId === callId &&
    parsed.data.items.every((item) =>
      dependencyRefs.some((ref) => isDeepStrictEqual(item.ref, ref)),
    )
  );
}

function normalizeFrameReasoning(value: unknown): void {
  if (
    !isRecord(value) ||
    !hasOnlyKeys(value, [
      "id",
      "type",
      "status",
      "summary",
      "content",
      "encrypted_content",
      "created_by",
    ]) ||
    value.type !== "reasoning" ||
    !nonEmptyString(value.encrypted_content) ||
    (value.id !== undefined && !nonEmptyString(value.id)) ||
    (value.status !== undefined && value.status !== "completed") ||
    (value.created_by !== undefined && !nonEmptyString(value.created_by))
  ) {
    return failReplay();
  }
  validateReasoningPlaintext(value);
}

function isAllowedAssistantMessagePhase(
  value: unknown,
): value is "commentary" | "final_answer" | null | undefined {
  return (
    value === undefined ||
    value === null ||
    value === "commentary" ||
    value === "final_answer"
  );
}

function normalizeFrameAssistantMessage(
  value: unknown,
  allowRouteMetadata: boolean,
): CompactedToolFrameProviderItem {
  const allowed = ["type", "role", "status", "phase", "content"];
  const phase = isRecord(value) ? value.phase : undefined;
  if (!isAllowedAssistantMessagePhase(phase)) return failReplay();
  if (allowRouteMetadata) allowed.push("id", "created_by");
  if (
    !isRecord(value) ||
    !hasOnlyKeys(value, allowed) ||
    value.type !== "message" ||
    value.role !== "assistant" ||
    value.status !== "completed" ||
    (allowRouteMetadata &&
      value.id !== undefined &&
      !nonEmptyString(value.id)) ||
    (allowRouteMetadata &&
      value.created_by !== undefined &&
      !nonEmptyString(value.created_by)) ||
    !Array.isArray(value.content) ||
    value.content.length === 0 ||
    !value.content.every(isOutputText)
  ) {
    return failReplay();
  }
  return {
    type: "message",
    role: "assistant",
    status: "completed",
    content: cloneForReplay(value.content) as ResponseOutputText[],
    ...(phase === undefined ? {} : { phase }),
  };
}

function parseFrameToolCallArguments(
  name: unknown,
  argumentsText: unknown,
): Readonly<Record<string, unknown>> {
  const parsedName = toolCallNameSchema.safeParse(name);
  if (!parsedName.success || typeof argumentsText !== "string") {
    return failReplay();
  }
  let value: unknown;
  try {
    value = JSON.parse(argumentsText);
  } catch {
    return failReplay();
  }
  if (!isRecord(value)) return failReplay();
  const parsed = toolArgumentsSchemas[parsedName.data].safeParse(value);
  if (!parsed.success || !isDeepStrictEqual(parsed.data, value)) {
    return failReplay();
  }
  return value;
}

function normalizeFrameFunctionCall(
  value: unknown,
  allowRouteMetadata: boolean,
): CompactedToolFrameProviderItem {
  const allowed = [
    "type",
    "call_id",
    "name",
    "arguments",
    "status",
    "caller",
    "namespace",
  ];
  if (allowRouteMetadata) allowed.push("id", "created_by");
  if (
    !isRecord(value) ||
    !hasOnlyKeys(value, allowed) ||
    value.type !== "function_call" ||
    !nonEmptyString(value.call_id) ||
    !nonEmptyString(value.name) ||
    (allowRouteMetadata &&
      value.id !== undefined &&
      !nonEmptyString(value.id)) ||
    (allowRouteMetadata &&
      value.created_by !== undefined &&
      !nonEmptyString(value.created_by)) ||
    (value.status !== undefined && value.status !== "completed") ||
    (value.namespace !== undefined && value.namespace !== null) ||
    (value.caller !== undefined &&
      value.caller !== null &&
      (!isRecord(value.caller) ||
        value.caller.type !== "direct" ||
        !hasOnlyKeys(value.caller, ["type"])))
  ) {
    return failReplay();
  }
  parseFrameToolCallArguments(value.name, value.arguments);
  return {
    type: "function_call",
    call_id: value.call_id,
    name: value.name,
    arguments: value.arguments as string,
    ...(value.status === undefined ? {} : { status: "completed" as const }),
    ...(value.caller === undefined
      ? {}
      : { caller: cloneForReplay(value.caller) as { type: "direct" } | null }),
    ...(value.namespace === undefined ? {} : { namespace: null }),
  };
}

function normalizeFrameFunctionOutput(
  value: unknown,
  allowRouteMetadata: boolean,
  dependencyRefs: ConversationRequestInput["scope"]["dependencyRefs"],
  projectedToolOutputs: ReadonlyMap<string, string> | null,
  personalTodoCalls: ReadonlySet<string>,
): CompactedToolFrameProviderItem {
  const allowed = ["type", "call_id", "output", "status", "caller"];
  if (allowRouteMetadata) allowed.push("id", "created_by");
  if (
    !isRecord(value) ||
    !hasOnlyKeys(value, allowed) ||
    value.type !== "function_call_output" ||
    !nonEmptyString(value.call_id) ||
    typeof value.output !== "string" ||
    (allowRouteMetadata &&
      value.id !== undefined &&
      value.id !== null &&
      !nonEmptyString(value.id)) ||
    (allowRouteMetadata &&
      value.created_by !== undefined &&
      !nonEmptyString(value.created_by)) ||
    (value.status !== undefined &&
      value.status !== null &&
      value.status !== "completed") ||
    (value.caller !== undefined &&
      value.caller !== null &&
      (!isRecord(value.caller) ||
        value.caller.type !== "direct" ||
        !hasOnlyKeys(value.caller, ["type"])))
  ) {
    return failReplay();
  }
  if (
    projectedToolOutputs === null
      ? !validateToolResultOutput(
          value.output,
          value.call_id,
          dependencyRefs,
          personalTodoCalls.has(value.call_id),
        )
      : projectedToolOutputs.get(value.call_id) !== value.output
  ) {
    return failReplay();
  }
  return {
    type: "function_call_output",
    call_id: value.call_id,
    output: value.output,
    ...(value.status === undefined ? {} : { status: value.status }),
    ...(value.caller === undefined
      ? {}
      : { caller: cloneForReplay(value.caller) as { type: "direct" } | null }),
  };
}

function assertFrameProviderItemsMatchNativeTools(
  providerItems: readonly CompactedToolFrameProviderItem[],
  nativeToolInput: readonly ResponseInputItem[],
): void {
  const providerToolItems = providerItems.filter(
    (item) =>
      item.type === "function_call" || item.type === "function_call_output",
  );
  if (
    nativeToolInput.length === 0 ||
    providerToolItems.length !== nativeToolInput.length
  ) {
    return failReplay();
  }
  for (const [index, nativeToolItem] of nativeToolInput.entries()) {
    const providerToolItem = providerToolItems[index];
    if (!isRecord(nativeToolItem) || providerToolItem === undefined) {
      return failReplay();
    }
    if (
      nativeToolItem.type === "function_call" &&
      providerToolItem.type === "function_call"
    ) {
      let nativeArguments: unknown;
      let providerArguments: unknown;
      try {
        nativeArguments = JSON.parse(String(nativeToolItem.arguments));
        providerArguments = JSON.parse(providerToolItem.arguments);
      } catch {
        return failReplay();
      }
      if (
        nativeToolItem.call_id !== providerToolItem.call_id ||
        nativeToolItem.name !== providerToolItem.name ||
        !isDeepStrictEqual(nativeArguments, providerArguments)
      ) {
        return failReplay();
      }
    } else if (
      nativeToolItem.type !== "function_call_output" ||
      providerToolItem.type !== "function_call_output" ||
      nativeToolItem.call_id !== providerToolItem.call_id ||
      nativeToolItem.output !== providerToolItem.output
    ) {
      return failReplay();
    }
  }
}

function normalizeFrameProviderItems(
  items: readonly unknown[],
  allowRouteMetadata: boolean,
  dependencyRefs: ConversationRequestInput["scope"]["dependencyRefs"],
  projectedToolOutputs: ReadonlyMap<string, string> | null,
): readonly CompactedToolFrameProviderItem[] {
  const providerItems: CompactedToolFrameProviderItem[] = [];
  const personalTodoCalls = new Set<string>();
  for (const item of items) {
    if (!isRecord(item) || typeof item.type !== "string") {
      return failReplay();
    }
    if (item.type === "reasoning") {
      if (!allowRouteMetadata) return failReplay();
      normalizeFrameReasoning(item);
      continue;
    }
    if (item.type === "message") {
      providerItems.push(
        normalizeFrameAssistantMessage(item, allowRouteMetadata),
      );
    } else if (item.type === "function_call") {
      providerItems.push(normalizeFrameFunctionCall(item, allowRouteMetadata));
      if (item.name === "read_todo" && typeof item.call_id === "string") {
        personalTodoCalls.add(item.call_id);
      }
    } else if (item.type === "function_call_output") {
      providerItems.push(
        normalizeFrameFunctionOutput(
          item,
          allowRouteMetadata,
          dependencyRefs,
          projectedToolOutputs,
          personalTodoCalls,
        ),
      );
    } else {
      return failReplay();
    }
  }
  return providerItems;
}

function contextBindingMatchesFrame(
  value: unknown,
  expected: Readonly<Record<string, unknown>>,
): boolean {
  return isRecord(value) && isDeepStrictEqual(value, expected);
}

function parseCompletedToolFrame(
  value: unknown,
  dependencyRefs: ConversationRequestInput["scope"]["dependencyRefs"],
  projectedToolOutputs: ReadonlyMap<string, string> | null,
): CompletedToolFrame {
  if (
    !isRecord(value) ||
    !hasOnlyKeys(value, [
      "schemaVersion",
      "contextBinding",
      "requestParameters",
      "messages",
      "providerItems",
      "priorObservations",
    ]) ||
    value.schemaVersion !== "completed_tool_frame/1" ||
    !isRecord(value.contextBinding) ||
    !isRecord(value.requestParameters) ||
    !Array.isArray(value.messages) ||
    value.messages.length === 0 ||
    !Array.isArray(value.providerItems) ||
    !Array.isArray(value.priorObservations)
  ) {
    return failReplay();
  }
  const priorObservations: AttemptObservation[] = [];
  for (const observation of value.priorObservations) {
    const parsed = attemptObservationSchema.safeParse(observation);
    if (!parsed.success) return failReplay();
    priorObservations.push(parsed.data);
  }
  const providerItems = normalizeFrameProviderItems(
    value.providerItems,
    false,
    dependencyRefs,
    projectedToolOutputs,
  );
  if (!isDeepStrictEqual(providerItems, value.providerItems)) {
    return failReplay();
  }
  return {
    schemaVersion: "completed_tool_frame/1",
    contextBinding: cloneForReplay(value.contextBinding),
    requestParameters: cloneForReplay(value.requestParameters),
    messages: cloneForReplay(value.messages) as CompletedToolFrame["messages"],
    providerItems,
    priorObservations,
  };
}

export function captureCompletedToolFrame(
  conversationInput: ConversationRequestInput,
  previewInput: ProviderRequestPreview,
): CompletedToolFrame {
  try {
    const capturedConversation = freezeReplayValue(
      cloneForReplay(conversationInput),
    );
    const capturedPreview = freezeReplayValue(cloneForReplay(previewInput));
    const prepared = prepareConversationFrameInput(capturedConversation);
    const preview = parsePreview(capturedPreview);
    if (!actualRequestMatchesNative(preview.request, prepared.nativeRequest)) {
      return failReplay();
    }
    const actualInput = preview.request.input;
    if (
      !Array.isArray(actualInput) ||
      actualInput.length <= prepared.canonicalInput.length ||
      !canonicalPrefixFirstMetadataMatches(
        actualInput.slice(
          0,
          prepared.canonicalInput.length,
        ) as ResponseInputItem[],
        prepared.canonicalInput,
      ) ||
      !nativePrefixMatches(
        actualInput.slice(
          0,
          prepared.canonicalInput.length,
        ) as ResponseInputItem[],
        prepared.canonicalInput,
      )
    ) {
      return failReplay();
    }
    const providerItems = normalizeFrameProviderItems(
      actualInput.slice(prepared.canonicalInput.length),
      true,
      prepared.conversation.scope.dependencyRefs,
      prepared.projectedToolOutputs,
    );
    assertFrameProviderItemsMatchNativeTools(
      providerItems,
      prepared.nativeToolInput,
    );
    const frame: CompletedToolFrame = {
      schemaVersion: "completed_tool_frame/1",
      contextBinding: cloneForReplay(prepared.contextBinding),
      requestParameters: requestParametersForFrame(
        preview.request as unknown as ResponseCreateParamsNonStreaming,
      ),
      messages: cloneForReplay(
        prepared.nativeToolMessages,
      ) as CompletedToolFrame["messages"],
      providerItems: cloneForReplay(providerItems),
      priorObservations: cloneForReplay(preview.priorObservations),
    };
    return freezeReplayValue(frame);
  } catch (error) {
    if (error instanceof ReplayValidationError) throw error;
    return failReplay();
  }
}

export function createCompactedConversationRequestPreview(
  conversationInput: ConversationRequestInput,
  frameInput: CompletedToolFrame,
  toolChoice?: "auto" | "none",
): ProviderRequestPreview {
  try {
    const capturedConversation = freezeReplayValue(
      cloneForReplay(conversationInput),
    );
    const capturedFrame = freezeReplayValue(cloneForReplay(frameInput));
    const prepared = prepareConversationFrameInput(capturedConversation);
    const frame = parseCompletedToolFrame(
      capturedFrame,
      prepared.conversation.scope.dependencyRefs,
      prepared.projectedToolOutputs,
    );
    if (
      !contextBindingMatchesFrame(
        frame.contextBinding,
        prepared.contextBinding,
      ) ||
      !frameRequestParametersMatch(
        frame.requestParameters,
        prepared.nativeRequest,
        frame.providerItems,
      ) ||
      !isDeepStrictEqual(frame.messages, prepared.nativeToolMessages)
    ) {
      return failReplay();
    }
    if (
      toolChoice === "none" &&
      !hasMatchedFunctionCallOutputs(frame.providerItems)
    ) {
      return failReplay();
    }
    assertFrameProviderItemsMatchNativeTools(
      frame.providerItems,
      prepared.nativeToolInput,
    );

    const actualRequest = cloneForReplay(prepared.nativeRequest);
    actualRequest.input = [
      ...cloneForReplay(prepared.canonicalInput),
      ...cloneForReplay(frame.providerItems),
    ] as ResponseInputItem[];
    actualRequest.include = [...reasoningInclude];
    if (
      frame.requestParameters.tool_choice === "none" ||
      toolChoice === "none"
    ) {
      actualRequest.tool_choice = "none";
    }
    const preview: ProviderRequestPreview = {
      schemaVersion: "provider_request_preview/1",
      serializedRequest: JSON.stringify(actualRequest),
      priorObservations: cloneForReplay(frame.priorObservations),
    };
    return freezeReplayValue(preview);
  } catch (error) {
    if (error instanceof ReplayValidationError) throw error;
    return failReplay();
  }
}

export function createInitialConversationRequestPreview(
  nativeRequest: ResponseCreateParamsNonStreaming,
  toolChoice?: "auto" | "none",
): ProviderRequestPreview {
  const actualRequest = initialActualRequest(nativeRequest, toolChoice);
  return {
    schemaVersion: "provider_request_preview/1",
    serializedRequest: JSON.stringify(actualRequest),
    priorObservations: [],
  };
}

export function createOpenAIConversationReplay(
  capturedBoundary: HardenedOpenAIResponsesRawBoundary,
  initialFrame?: OpenAIConversationReplayInitialFrame,
  initialToolChoice?: "auto" | "none",
): OpenAIConversationReplay {
  const capturedInitialFrame =
    initialFrame === undefined
      ? null
      : (() => {
          const capturedConversation = freezeReplayValue(
            cloneForReplay(initialFrame.conversation),
          );
          const capturedFrame = freezeReplayValue(
            cloneForReplay(initialFrame.frame),
          );
          const prepared = prepareConversationFrameInput(capturedConversation);
          const preview = createCompactedConversationRequestPreview(
            capturedConversation,
            capturedFrame,
            initialToolChoice,
          );
          const parsedPreview = parsePreview(preview);
          if (
            !actualRequestMatchesNative(
              parsedPreview.request,
              prepared.nativeRequest,
            ) ||
            !Array.isArray(parsedPreview.request.input)
          ) {
            return failReplay();
          }
          return {
            nativeRequest: cloneForReplay(prepared.nativeRequest),
            actualRequest: cloneForReplay(
              parsedPreview.request,
            ) as unknown as ResponseCreateParamsNonStreaming,
            priorObservations: cloneForReplay(parsedPreview.priorObservations),
          };
        })();
  let lastNativeRequest: ResponseCreateParamsNonStreaming | null = null;
  let lastActualRequest: ResponseCreateParamsNonStreaming | null = null;
  let latestExecution: CapturedExecution | null = null;
  let replayOutput: readonly ResponseInputItem[] | null = null;
  let preparedContinuation: PreparedContinuation | null = null;
  const capturedExecute = capturedBoundary.execute.bind(capturedBoundary);

  const replayBoundaryDescriptors = Object.getOwnPropertyDescriptors(
    capturedBoundary,
  ) as Record<PropertyKey, PropertyDescriptor>;
  replayBoundaryDescriptors.execute = {
    value: capturedExecute,
    configurable: true,
    enumerable: true,
    writable: true,
  };
  const wrappedBoundary = Object.create(
    Object.getPrototypeOf(capturedBoundary),
    replayBoundaryDescriptors,
  ) as HardenedOpenAIResponsesRawBoundary;
  Object.defineProperty(wrappedBoundary, "execute", {
    configurable: true,
    enumerable: true,
    writable: true,
    value: async (
      nativeRequest: ResponseCreateParamsNonStreaming,
      executionOptions: Parameters<
        HardenedOpenAIResponsesRawBoundary["execute"]
      >[1],
    ) => {
      let actualRequest: ResponseCreateParamsNonStreaming;
      if (lastNativeRequest === null && lastActualRequest === null) {
        if (capturedInitialFrame === null) {
          actualRequest = initialActualRequest(
            nativeRequest,
            initialToolChoice,
          );
        } else {
          if (
            !isDeepStrictEqual(
              nativeRequest,
              capturedInitialFrame.nativeRequest,
            )
          ) {
            return failReplay();
          }
          actualRequest = cloneForReplay(capturedInitialFrame.actualRequest);
        }
      } else {
        const staged = preparedContinuation;
        if (
          lastNativeRequest === null ||
          lastActualRequest === null ||
          staged === null ||
          !isDeepStrictEqual(nativeRequest, staged.nativeRequest)
        ) {
          return failReplay();
        }
        actualRequest = structuredClone(staged.actualRequest);
        preparedContinuation = null;
      }

      const execution = await capturedExecute(actualRequest, executionOptions);
      lastNativeRequest = structuredClone(nativeRequest);
      lastActualRequest = structuredClone(actualRequest);
      latestExecution = {
        request: structuredClone(actualRequest),
        data: execution.data,
        bodyParseError: execution.bodyParseError,
      };
      return execution;
    },
  });
  Object.freeze(wrappedBoundary);

  return {
    boundary: wrappedBoundary,
    priorObservations: freezeReplayValue(
      cloneForReplay(capturedInitialFrame?.priorObservations ?? []),
    ),
    acceptToolContinuation(outcome) {
      const execution = latestExecution;
      if (execution === null || execution.bodyParseError) return failReplay();
      replayOutput = normalizeProviderOutput(execution.data, outcome);
    },
    createContinuationPreview(
      nativeRequest,
      calls,
      outputs,
      priorObservations,
      toolChoice,
    ) {
      if (
        lastNativeRequest === null ||
        lastActualRequest === null ||
        replayOutput === null
      ) {
        return failReplay();
      }
      const actualRequest = continuationRequest(
        lastNativeRequest,
        lastActualRequest,
        nativeRequest,
        replayOutput,
        calls,
        outputs,
        toolChoice,
      );
      const preview: ProviderRequestPreview = {
        schemaVersion: "provider_request_preview/1",
        serializedRequest: JSON.stringify(actualRequest),
        priorObservations: structuredClone(priorObservations),
      };
      preparedContinuation = {
        nativeRequest: structuredClone(nativeRequest),
        actualRequest,
        calls: structuredClone(calls),
        outputs: structuredClone(outputs),
        toolChoice,
      };
      return preview;
    },
    confirmPreparedContinuation(nativeRequest, toolChoice) {
      const proposed = preparedContinuation;
      if (
        lastNativeRequest === null ||
        lastActualRequest === null ||
        replayOutput === null ||
        proposed === null ||
        toolChoice !== proposed.toolChoice
      ) {
        return failReplay();
      }
      const actualRequest = continuationRequest(
        lastNativeRequest,
        lastActualRequest,
        nativeRequest,
        replayOutput,
        proposed.calls,
        proposed.outputs,
        toolChoice,
      );
      if (!isDeepStrictEqual(actualRequest, proposed.actualRequest)) {
        return failReplay();
      }
      preparedContinuation = {
        nativeRequest: structuredClone(nativeRequest),
        actualRequest,
        calls: proposed.calls,
        outputs: proposed.outputs,
        toolChoice,
      };
    },
  };
}
