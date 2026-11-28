import { isDeepStrictEqual } from "node:util";

import type {
  AttemptObservation,
  ConversationProviderOutcome,
  ConversationRuntimeToolCall,
  ProviderFailureReason,
  ReplyCandidate,
} from "@/server/ai/conversation-runtime/contracts/outcome";
import {
  contextSnapshotSchema,
  toolCallSchema,
  type ContextSnapshot,
} from "@/server/ai/conversation-runtime/contracts/context";
import {
  readSourceArgumentsSchema,
  searchHistoryArgumentsSchema,
  personalTodoToolResultSchema,
  toolArgumentsSchemas,
  toolResultSchema,
  type PersonalTodoToolResult,
  type ScopedReadServerContext,
  type ScopedReadTools,
  type ToolResult,
} from "@/server/ai/conversation-runtime/contracts/read-tools";
import {
  buildConversationResponseRequest,
  type ConversationRequestInput,
} from "@/server/ai/conversation-runtime/openai-wire";
import {
  createOpenAIConversationReplay,
  type CompletedToolFrame,
  type ProviderRequestPreview,
} from "@/server/ai/conversation-runtime/openai-conversation-replay";
import {
  executeOpenAIConversation,
  type ConversationRuntimeAttemptInput,
} from "@/server/ai/conversation-runtime/openai-provider";
import type { SourceRef } from "@/server/ai/conversation-runtime/contracts/turn";
import type { HardenedOpenAIResponsesRawBoundary } from "@/server/ai/openai/hardened-openai-responses-boundary";

type CoreTextBlock = Readonly<{ type: "text"; text: string }>;
type CoreToolCall = Readonly<{
  type: "toolCall";
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}>;
type CoreUsage = Readonly<{
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  totalTokens: number;
  cost: Readonly<{
    input: number;
    output: number;
    cacheRead: number;
    cacheWrite: number;
    total: number;
  }>;
  usageReport: Readonly<{ state: "unavailable" }>;
}>;
type CoreUserMessage = Readonly<{
  role: "user";
  content: string | readonly CoreTextBlock[];
  timestamp: number;
}>;
type CoreAssistantMessage = Readonly<{
  role: "assistant";
  content: readonly (CoreTextBlock | CoreToolCall)[];
  api: string;
  provider: string;
  model: string;
  responseModel?: string;
  usage: CoreUsage;
  stopReason: "stop" | "length" | "toolUse" | "error" | "aborted";
  endTurn?: boolean;
  errorMessage?: string;
  turnId?: string;
  timestamp: number;
}>;
type CoreToolResultMessage = Readonly<{
  role: "toolResult";
  toolCallId: string;
  toolName: string;
  content: readonly CoreTextBlock[];
  isError: boolean;
  details?: unknown;
  timestamp: number;
}>;
type CoreAgentToolResult = Readonly<{
  content: readonly CoreTextBlock[];
  details: unknown;
}>;
type CoreAgentTool = Readonly<{
  label: string;
  name: string;
  description: string;
  parameters: Readonly<Record<string, unknown>>;
  executionMode: "sequential";
  execute: (
    toolCallId: string,
    params: unknown,
    signal?: AbortSignal,
  ) => Promise<CoreAgentToolResult>;
}>;
type CoreToolDefinition = Readonly<{
  name: string;
  description: string;
  parameters: Readonly<Record<string, unknown>>;
}>;
type PendingToolBatch = {
  baseConversation: ConversationRequestInput;
  calls: readonly ConversationRuntimeToolCall[];
  callsById: ReadonlyMap<string, ConversationRuntimeToolCall>;
  results: Map<string, ToolResult | PersonalTodoToolResult>;
};
type CoreAgentMessage =
  CoreUserMessage | CoreAssistantMessage | CoreToolResultMessage;
type CoreModel = {
  id: string;
  name: string;
  api: "openai-responses";
  provider: "openai";
  baseUrl: "https://api.openai.com/v1";
  reasoning: true;
  input: readonly ["text"];
  cost: Readonly<{
    input: 0;
    output: 0;
    cacheRead: 0;
    cacheWrite: 0;
  }>;
  maxTokens: number;
  contextWindow: number;
};
type CoreLlmContext = Readonly<{
  systemPrompt?: string;
  preparedSystemPrompt?: Readonly<{ text: string; instructions: string }>;
  messages: CoreAgentMessage[];
  tools?: readonly unknown[];
}>;
type CoreStreamOptions = Readonly<{ signal?: AbortSignal }>;
type CoreAssistantEventStream = AsyncIterable<unknown> &
  Readonly<{
    push: (event: CoreTerminalEvent) => void;
    end: (message?: CoreAssistantMessage) => void;
    result: () => Promise<CoreAssistantMessage>;
  }>;
type CoreTerminalEvent =
  | Readonly<{
      type: "done";
      reason: "stop";
      message: CoreAssistantMessage;
    }>
  | Readonly<{
      type: "error";
      reason: "aborted";
      error: CoreAssistantMessage;
    }>;
type CoreAgentContext = Readonly<{
  systemPrompt: string;
  messages: CoreAgentMessage[];
  tools?: readonly CoreAgentTool[];
}>;
type CoreLoopConfig = Readonly<{
  model: CoreModel;
  convertToLlm: (messages: CoreAgentMessage[]) => CoreAgentMessage[];
  toolExecution?: "sequential" | "parallel";
}>;
type CoreRuntime = Readonly<{
  streamSimple: (
    model: CoreModel,
    context: CoreLlmContext,
    options?: CoreStreamOptions,
  ) => Promise<CoreAssistantEventStream> | CoreAssistantEventStream;
  isLocalError: (error: unknown) => boolean;
}>;
type CoreABI = Readonly<{
  runAgentLoop: (
    prompts: CoreAgentMessage[],
    context: CoreAgentContext,
    config: CoreLoopConfig,
    emit: (event: unknown) => void | Promise<void>,
    signal: AbortSignal | undefined,
    streamFn: undefined,
    runtime: CoreRuntime,
  ) => Promise<CoreAgentMessage[]>;
  createAssistantMessageEventStream: () => CoreAssistantEventStream;
}>;

type ProviderOutcomeAcceptance = Readonly<{
  status: "accepted" | "stopped";
}>;

export type OpenClawConversationLoopInput = Readonly<{
  conversation: ConversationRequestInput;
  completedToolFrame?: CompletedToolFrame;
  initialToolChoice?: "auto" | "none";
  attempt: ConversationRuntimeAttemptInput;
  allowedReturnedModels: readonly string[];
  boundary: HardenedOpenAIResponsesRawBoundary;
  observedAt: () => string;
  now: () => number;
  abortSignal?: AbortSignal;
  toolContinuation?: OpenClawConversationToolContinuation;
  onProviderOutcome?: (
    outcome: ConversationProviderOutcome,
  ) => Promise<ProviderOutcomeAcceptance>;
}>;

export type OpenClawConversationToolContinuation = Readonly<{
  scopedReadTools: ScopedReadTools;
  prepareSnapshot: (
    proposal: ContextSnapshot,
    preview: ProviderRequestPreview,
  ) => Promise<ContextSnapshot>;
  allocateNextAttempt: (
    current: ConversationRuntimeAttemptInput,
  ) => ConversationRuntimeAttemptInput;
  maxProviderAttempts: number;
  maxToolCalls: number;
}>;

export type OpenClawConversationLoopResult = Readonly<{
  providerOutcomeKind:
    | "reply"
    | "tool_continuation"
    | "safety_signal"
    | "failed_known"
    | "outcome_unknown"
    | "not_sent"
    | null;
  observations: readonly AttemptObservation[];
  observation: AttemptObservation | null;
  failureReason: ProviderFailureReason | null;
  toolCalls: readonly ConversationRuntimeToolCall[];
  nativeReplyCandidate: ReplyCandidate | null;
  core: Readonly<{
    status: "completed" | "stopped";
    providerCallCount: number;
    toolCallCount: number;
    assistantText: string | null;
    stopReason:
      | "provider_nonreply"
      | "cancelled"
      | "pre_aborted"
      | "loop_guard"
      | "outcome_not_accepted"
      | "bridge_error"
      | null;
  }>;
}>;

class LocalLoopStop extends Error {
  readonly kind:
    | "provider_nonreply"
    | "loop_guard"
    | "callback_error"
    | "outcome_not_accepted";

  constructor(kind: LocalLoopStop["kind"]) {
    super(kind);
    this.name = "LocalLoopStop";
    this.kind = kind;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isFunction(value: unknown): boolean {
  return typeof value === "function";
}

function isAcceptedOutcomePortResult(value: unknown): boolean {
  try {
    if (!isRecord(value)) return false;
    const keys = Reflect.ownKeys(value);
    const status = Object.getOwnPropertyDescriptor(value, "status");
    return (
      keys.length === 1 &&
      keys[0] === "status" &&
      status !== undefined &&
      "value" in status &&
      status.value === "accepted"
    );
  } catch {
    return false;
  }
}

async function loadCoreABI(): Promise<CoreABI> {
  // These signatures are the narrow subset of packages/agent-core/src/agent-loop.ts,
  // packages/agent-core/src/types.ts, and packages/llm-core/src/types.ts used here.
  const moduleValue: unknown =
    await import("@/server/ai/conversation-runtime/upstream-v2/openclaw-core.mjs");
  if (
    !isRecord(moduleValue) ||
    !isFunction(moduleValue.runAgentLoop) ||
    !isFunction(moduleValue.createAssistantMessageEventStream)
  ) {
    throw new Error("Pinned OpenClaw core is missing required loop exports.");
  }
  return {
    runAgentLoop: moduleValue.runAgentLoop as CoreABI["runAgentLoop"],
    createAssistantMessageEventStream:
      moduleValue.createAssistantMessageEventStream as CoreABI["createAssistantMessageEventStream"],
  };
}

function deepFreeze<T>(value: T): T {
  if (typeof value !== "object" || value === null || Object.isFrozen(value)) {
    return value;
  }
  Object.freeze(value);
  if (Array.isArray(value)) {
    for (const child of value) deepFreeze(child);
  } else {
    for (const child of Object.values(value as Record<string, unknown>)) {
      deepFreeze(child);
    }
  }
  return value;
}

function sameJsonValue(first: unknown, second: unknown): boolean {
  return isDeepStrictEqual(first, second);
}

function positiveSafeInteger(value: number, name: string): number {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new Error(`${name} must be a positive safe integer.`);
  }
  return value;
}

function nonNegativeSafeInteger(value: number, name: string): number {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new Error(`${name} must be a non-negative safe integer.`);
  }
  return value;
}

function sourceIdentityKey(source: SourceRef): string {
  return JSON.stringify([source.threadId, source.sourceId]);
}

function sameSourceRef(first: SourceRef, second: SourceRef): boolean {
  return sameJsonValue(first, second);
}

function wireToolDefinitions(
  conversation: ConversationRequestInput,
): CoreToolDefinition[] {
  const tools = buildConversationResponseRequest(conversation).tools;
  if (tools === undefined) {
    throw new Error("Conversation wire returned no tool definitions.");
  }
  return tools.map((tool) => {
    if (
      tool.type !== "function" ||
      typeof tool.description !== "string" ||
      !isRecord(tool.parameters)
    ) {
      throw new Error("Conversation wire returned an unsupported tool type.");
    }
    return {
      name: tool.name,
      description: tool.description,
      parameters: deepFreeze(structuredClone(tool.parameters)),
    };
  });
}

function toolDefinitionsFromContext(
  tools: readonly unknown[] | undefined,
): CoreToolDefinition[] | null {
  if (tools === undefined) return null;
  const definitions: CoreToolDefinition[] = [];
  for (const tool of tools) {
    if (
      !isRecord(tool) ||
      typeof tool.name !== "string" ||
      typeof tool.description !== "string" ||
      !isRecord(tool.parameters)
    ) {
      return null;
    }
    definitions.push({
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters,
    });
  }
  return definitions;
}

function snapshotWithoutRefreshFields(snapshot: ContextSnapshot): unknown {
  const fixed = structuredClone(snapshot) as Record<string, unknown>;
  delete fixed.snapshotId;
  delete fixed.manifestDigest;
  delete fixed.budget;
  return fixed;
}

function coreMessagesMatch(
  actual: readonly unknown[],
  expected: readonly CoreAgentMessage[],
): boolean {
  if (actual.length !== expected.length) return false;
  return expected.every((message, index) => {
    const current = actual[index];
    if (message.role === "assistant") {
      if (!isRecord(current)) return false;
      const currentWithoutTurnId = { ...current };
      const expectedWithoutTurnId = { ...message };
      if (
        currentWithoutTurnId.turnId !== undefined &&
        (typeof currentWithoutTurnId.turnId !== "string" ||
          currentWithoutTurnId.turnId.length === 0)
      ) {
        return false;
      }
      delete currentWithoutTurnId.turnId;
      delete expectedWithoutTurnId.turnId;
      return sameJsonValue(currentWithoutTurnId, expectedWithoutTurnId);
    }
    if (message.role !== "toolResult") {
      return sameJsonValue(current, message);
    }
    if (!isRecord(current) || !Number.isSafeInteger(current.timestamp)) {
      return false;
    }
    const currentWithoutTimestamp = { ...current };
    const expectedWithoutTimestamp = { ...message } as Record<string, unknown>;
    delete currentWithoutTimestamp.timestamp;
    delete expectedWithoutTimestamp.timestamp;
    return sameJsonValue(currentWithoutTimestamp, expectedWithoutTimestamp);
  });
}

function coreModelFor(conversation: ConversationRequestInput): CoreModel {
  return {
    id: conversation.profile.requestedModel,
    name: conversation.profile.requestedModel,
    api: "openai-responses",
    provider: "openai",
    baseUrl: "https://api.openai.com/v1",
    reasoning: true,
    input: ["text"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    maxTokens: conversation.profile.maxOutputTokens,
    contextWindow: conversation.snapshot.budget.window,
  };
}

function coreUsagePlaceholder(): CoreUsage {
  return {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: 0,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    usageReport: { state: "unavailable" },
  };
}

function coreAssistantMessage(
  model: CoreModel,
  timestamp: number,
  content: readonly (CoreTextBlock | CoreToolCall)[],
  stopReason: CoreAssistantMessage["stopReason"],
  endTurn: boolean,
  errorMessage?: string,
  responseModel?: string,
): CoreAssistantMessage {
  return {
    role: "assistant",
    content,
    api: model.api,
    provider: model.provider,
    model: model.id,
    ...(responseModel && responseModel !== model.id ? { responseModel } : {}),
    usage: coreUsagePlaceholder(),
    stopReason,
    endTurn,
    ...(errorMessage === undefined ? {} : { errorMessage }),
    timestamp,
  };
}

function isErrorToolResult(content: string): boolean {
  try {
    const value: unknown = JSON.parse(content);
    return isRecord(value) && value.status === "error";
  } catch {
    return false;
  }
}

function projectSnapshotMessages(
  conversation: ConversationRequestInput,
  model: CoreModel,
  timestamp: number,
): CoreAgentMessage[] {
  const messages: CoreAgentMessage[] = [];
  const toolNames = new Map<string, string>();

  for (const message of conversation.snapshot.messages) {
    if (message.role === "user") {
      messages.push({
        role: "user",
        content: [{ type: "text", text: message.content }],
        timestamp,
      });
      continue;
    }

    if (message.role === "assistant") {
      const content: (CoreTextBlock | CoreToolCall)[] = [];
      if (message.sourceRef !== null && message.content.length > 0) {
        content.push({ type: "text", text: message.content });
      }
      for (const call of message.toolCalls) {
        toolNames.set(call.callId, call.name);
        content.push({
          type: "toolCall",
          id: call.callId,
          name: call.name,
          arguments: call.arguments,
        });
      }
      messages.push(
        coreAssistantMessage(model, timestamp, content, "stop", true),
      );
      continue;
    }

    const toolCallId = message.toolCallId;
    if (toolCallId === null) {
      throw new Error("Snapshot tool result has no call id.");
    }
    const toolName = toolNames.get(toolCallId);
    if (!toolName) {
      throw new Error("Snapshot tool result has no preceding call name.");
    }
    messages.push({
      role: "toolResult",
      toolCallId,
      toolName,
      content: [{ type: "text", text: message.content }],
      isError: isErrorToolResult(message.content),
      timestamp,
    });
  }

  return deepFreeze(messages);
}

function outcomeResultFields(outcome: ConversationProviderOutcome | null) {
  if (outcome === null) {
    return {
      providerOutcomeKind: null,
      observation: null,
      failureReason: null,
      toolCalls: [],
      nativeReplyCandidate: null,
    } as const;
  }
  switch (outcome.kind) {
    case "reply":
      return {
        providerOutcomeKind: outcome.kind,
        observation: outcome.observation,
        failureReason: null,
        toolCalls: [],
        nativeReplyCandidate: outcome.reply,
      } as const;
    case "tool_continuation":
      return {
        providerOutcomeKind: outcome.kind,
        observation: outcome.observation,
        failureReason: null,
        toolCalls: outcome.calls,
        nativeReplyCandidate: null,
      } as const;
    case "safety_signal":
      return {
        providerOutcomeKind: outcome.kind,
        observation: outcome.observation,
        failureReason: null,
        toolCalls: [],
        nativeReplyCandidate: null,
      } as const;
    case "failed_known":
    case "outcome_unknown":
    case "not_sent":
      return {
        providerOutcomeKind: outcome.kind,
        observation: outcome.observation,
        failureReason: outcome.reason,
        toolCalls: [],
        nativeReplyCandidate: null,
      } as const;
  }
}

function result(
  outcome: ConversationProviderOutcome | null,
  core: OpenClawConversationLoopResult["core"],
  outcomes: readonly ConversationProviderOutcome[] = outcome === null
    ? []
    : [outcome],
): OpenClawConversationLoopResult {
  const fields = outcomeResultFields(outcome);
  return {
    ...fields,
    observations: outcomes.map(({ observation }) => observation),
    nativeReplyCandidate:
      core.status === "completed" ? fields.nativeReplyCandidate : null,
    core,
  };
}

function bridgeErrorResult(
  outcome: ConversationProviderOutcome,
  outcomes: readonly ConversationProviderOutcome[],
  providerCallCount: number,
  toolCallCount: number,
): OpenClawConversationLoopResult {
  const fields = outcomeResultFields(outcome);
  return {
    ...fields,
    observations: outcomes.map(({ observation }) => observation),
    nativeReplyCandidate: null,
    core: {
      status: "stopped",
      providerCallCount,
      toolCallCount,
      assistantText: null,
      stopReason: "bridge_error",
    },
  };
}

function terminalStream(
  abi: CoreABI,
  message: CoreAssistantMessage,
): CoreAssistantEventStream {
  const stream = abi.createAssistantMessageEventStream();
  if (message.stopReason === "aborted" || message.stopReason === "error") {
    stream.push({ type: "error", reason: "aborted", error: message });
  } else {
    stream.push({ type: "done", reason: "stop", message });
  }
  return stream;
}

export async function runOpenClawConversationTurn(
  input: OpenClawConversationLoopInput,
): Promise<OpenClawConversationLoopResult> {
  let capturedOutcomePort: OpenClawConversationLoopInput["onProviderOutcome"];
  try {
    const suppliedOutcomePort: unknown = input.onProviderOutcome;
    if (suppliedOutcomePort !== undefined && !isFunction(suppliedOutcomePort)) {
      throw new Error("Provider outcome acceptance port is invalid.");
    }
    capturedOutcomePort = suppliedOutcomePort as
      OpenClawConversationLoopInput["onProviderOutcome"] | undefined;
  } catch {
    throw new Error("Provider outcome acceptance port could not be captured.");
  }
  const conversation = deepFreeze(structuredClone(input.conversation));
  const completedToolFrame =
    input.completedToolFrame === undefined
      ? undefined
      : deepFreeze(structuredClone(input.completedToolFrame));
  const initialAttempt = deepFreeze(structuredClone(input.attempt));
  const allowedReturnedModels = deepFreeze([...input.allowedReturnedModels]);
  const initialToolChoice =
    input.initialToolChoice === "none" ||
    completedToolFrame?.requestParameters.tool_choice === "none"
      ? "none"
      : "auto";
  const replay = createOpenAIConversationReplay(
    input.boundary,
    completedToolFrame === undefined
      ? undefined
      : { conversation, frame: completedToolFrame },
    initialToolChoice,
  );
  const boundary = replay.boundary;
  const observedAt = input.observedAt;
  const now = input.now;
  const externalAbortSignal = input.abortSignal;
  const suppliedToolContinuation = input.toolContinuation;
  const toolContinuation =
    suppliedToolContinuation === undefined
      ? null
      : (() => {
          const tools = suppliedToolContinuation.scopedReadTools;
          const readSource = tools.readSource;
          const searchHistory = tools.searchHistory;
          const readTodo = tools.readTodo;
          const prepareSnapshot = suppliedToolContinuation.prepareSnapshot;
          const allocateNextAttempt =
            suppliedToolContinuation.allocateNextAttempt;
          if (
            !isFunction(readSource) ||
            !isFunction(searchHistory) ||
            (readTodo !== undefined && !isFunction(readTodo)) ||
            !isFunction(prepareSnapshot) ||
            !isFunction(allocateNextAttempt)
          ) {
            throw new Error("Tool continuation callbacks are required.");
          }
          return {
            readSource: readSource.bind(tools),
            searchHistory: searchHistory.bind(tools),
            readTodo: readTodo?.bind(tools),
            prepareSnapshot: prepareSnapshot.bind(suppliedToolContinuation),
            allocateNextAttempt: allocateNextAttempt.bind(
              suppliedToolContinuation,
            ),
            maxProviderAttempts: positiveSafeInteger(
              suppliedToolContinuation.maxProviderAttempts,
              "maxProviderAttempts",
            ),
            maxToolCalls: nonNegativeSafeInteger(
              suppliedToolContinuation.maxToolCalls,
              "maxToolCalls",
            ),
          };
        })();
  const timestamp = now();
  if (!Number.isSafeInteger(timestamp) || timestamp < 0) {
    throw new Error("OpenClaw loop bridge clock must return a safe timestamp.");
  }

  const model = coreModelFor(conversation);
  const projectedMessages = projectSnapshotMessages(
    conversation,
    model,
    timestamp,
  );
  const toolDefinitions =
    toolContinuation === null ? [] : wireToolDefinitions(conversation);
  if (
    toolContinuation !== null &&
    !sameJsonValue(
      toolDefinitions.map(({ name }) => name).sort(),
      toolContinuation.readTodo === undefined
        ? ["read_source", "search_history"]
        : ["read_source", "read_todo", "search_history"],
    )
  ) {
    throw new Error("Conversation wire tool definitions are incomplete.");
  }
  const localStopController = new AbortController();
  const signal = externalAbortSignal
    ? AbortSignal.any([externalAbortSignal, localStopController.signal])
    : localStopController.signal;
  const abi = await loadCoreABI();
  const providerOutcomes: ConversationProviderOutcome[] = [];
  let providerCallCount = 0;
  let toolCallCount = 0;
  let activeConversation = conversation;
  let currentAttempt = initialAttempt;
  let expectedCoreMessages = [...projectedMessages];
  let pendingToolBatch: PendingToolBatch | null = null;
  const seenCallIds = new Set(
    conversation.snapshot.messages.flatMap((message) =>
      message.role === "assistant"
        ? message.toolCalls.map((call) => call.callId)
        : [],
    ),
  );
  const seenAttemptIds = new Set<string>([initialAttempt.attemptId]);
  const seenSnapshotIds = new Set<string>([conversation.snapshot.snapshotId]);
  const seenManifestDigests = new Set<string>([
    conversation.snapshot.manifestDigest,
  ]);
  const localStops: LocalLoopStop[] = [];
  let callbackFailure: unknown;
  let callbackFailed = false;

  const createLocalStop = (
    kind: LocalLoopStop["kind"],
    error?: unknown,
  ): LocalLoopStop => {
    const localStop = new LocalLoopStop(kind);
    localStops.push(localStop);
    if (error !== undefined) {
      callbackFailed = true;
      callbackFailure = error;
    }
    localStopController.abort(localStop);
    return localStop;
  };

  const stopLocally = (
    kind: LocalLoopStop["kind"],
    error?: unknown,
  ): CoreAssistantEventStream => {
    createLocalStop(kind, error);
    return terminalStream(
      abi,
      coreAssistantMessage(model, timestamp, [], "aborted", true, ""),
    );
  };

  const throwLocalStop = (
    kind: LocalLoopStop["kind"],
    error?: unknown,
  ): never => {
    throw createLocalStop(kind, error);
  };

  const executeNativeTool = async (
    toolName: string,
    toolCallId: string,
    params: unknown,
    toolSignal?: AbortSignal,
  ): Promise<CoreAgentToolResult> => {
    try {
      const continuation = toolContinuation;
      const batch = pendingToolBatch;
      const providerCall = batch?.callsById.get(toolCallId);
      if (
        continuation === null ||
        batch === null ||
        batch === undefined ||
        providerCall === undefined ||
        providerCall.name !== toolName ||
        batch.results.has(toolCallId)
      ) {
        throw new Error(
          "OpenClaw tool callback does not match the provider call.",
        );
      }
      if (externalAbortSignal?.aborted) {
        throw externalAbortSignal.reason ?? new Error("Tool call cancelled.");
      }
      if (toolSignal?.aborted || signal.aborted) {
        throw new Error("Tool call stopped before execution.");
      }
      if (toolCallCount >= continuation.maxToolCalls) {
        throw new Error("Tool call limit reached.");
      }

      const parsedCall = toolCallSchema.safeParse({
        ...providerCall,
        arguments: params,
      });
      if (
        !parsedCall.success ||
        !sameJsonValue(parsedCall.data.arguments, providerCall.arguments) ||
        parsedCall.data.operationId !== activeConversation.turn.operationId ||
        parsedCall.data.attemptId !== currentAttempt.attemptId ||
        parsedCall.data.scopeDigest !== activeConversation.scope.scopeDigest
      ) {
        throw new Error(
          "OpenClaw tool arguments changed after provider validation.",
        );
      }

      const serverContext: ScopedReadServerContext = deepFreeze(
        structuredClone({
          turn: activeConversation.turn,
          scope: activeConversation.scope,
          attemptId: parsedCall.data.attemptId,
          callId: parsedCall.data.callId,
        }),
      );
      let resultValue: unknown;
      if (toolName === "read_source") {
        const parsedArguments = readSourceArgumentsSchema.safeParse(
          parsedCall.data.arguments,
        );
        if (!parsedArguments.success) {
          throw new Error("read_source arguments failed native validation.");
        }
        toolCallCount += 1;
        resultValue = await continuation.readSource(
          deepFreeze(structuredClone(parsedArguments.data)),
          serverContext,
        );
      } else if (toolName === "search_history") {
        const parsedArguments = searchHistoryArgumentsSchema.safeParse(
          parsedCall.data.arguments,
        );
        if (!parsedArguments.success) {
          throw new Error("search_history arguments failed native validation.");
        }
        toolCallCount += 1;
        resultValue = await continuation.searchHistory(
          deepFreeze(structuredClone(parsedArguments.data)),
          serverContext,
        );
      } else if (toolName === "read_todo" && continuation.readTodo) {
        if (
          !toolArgumentsSchemas.read_todo.safeParse(parsedCall.data.arguments)
            .success
        ) {
          throw new Error("read_todo arguments failed native validation.");
        }
        toolCallCount += 1;
        resultValue = await continuation.readTodo(serverContext);
      } else {
        throw new Error("OpenClaw requested an unsupported native tool.");
      }

      if (externalAbortSignal?.aborted) {
        throw externalAbortSignal.reason ?? new Error("Tool call cancelled.");
      }
      const resultSchema =
        toolName === "read_todo"
          ? personalTodoToolResultSchema
          : toolResultSchema;
      const parsedResult = resultSchema.safeParse(resultValue);
      if (
        !parsedResult.success ||
        parsedResult.data.callId !== parsedCall.data.callId
      ) {
        throw new Error("Native tool result failed C4 validation.");
      }
      const toolResult = deepFreeze(structuredClone(parsedResult.data));
      const content = JSON.stringify(toolResult);
      batch.results.set(toolCallId, toolResult);
      expectedCoreMessages = [
        ...expectedCoreMessages,
        {
          role: "toolResult",
          toolCallId,
          toolName,
          content: [{ type: "text", text: content }],
          isError: false,
          details: toolResult,
          timestamp: 0,
        },
      ];
      return {
        content: [{ type: "text", text: content }],
        details: toolResult,
      };
    } catch (error) {
      if (error instanceof LocalLoopStop) throw error;
      if (externalAbortSignal?.aborted) throw error;
      throw throwLocalStop("callback_error", error);
    }
  };

  const coreTools: CoreAgentTool[] =
    toolContinuation === null
      ? []
      : toolDefinitions.map((definition) => ({
          label: definition.name,
          name: definition.name,
          description: definition.description,
          parameters: definition.parameters,
          executionMode: "sequential",
          execute: (toolCallId, params, toolSignal) =>
            executeNativeTool(definition.name, toolCallId, params, toolSignal),
        }));

  const prepareToolContinuation = async (): Promise<void> => {
    const batch = pendingToolBatch;
    if (batch === null || toolContinuation === null) {
      throw new Error("OpenClaw tool continuation state is missing.");
    }
    if (batch.results.size !== batch.calls.length) {
      throw new Error("OpenClaw did not return every sequential tool result.");
    }

    const base = batch.baseConversation;
    const knownRefs = [
      ...base.scope.dependencyRefs,
      ...base.snapshot.dependencies,
      ...base.snapshot.messages.flatMap((message) =>
        message.sourceRef === null ? [] : [message.sourceRef],
      ),
      ...(base.snapshot.checkpoint?.sourceRefs ?? []),
    ];
    const knownByIdentity = new Map<string, SourceRef>();
    for (const ref of knownRefs) {
      const key = sourceIdentityKey(ref);
      const previous = knownByIdentity.get(key);
      if (previous !== undefined && !sameSourceRef(previous, ref)) {
        throw new Error(
          "Native source dependencies contain conflicting revisions.",
        );
      }
      knownByIdentity.set(key, ref);
    }

    const dependencies = [...base.snapshot.dependencies];
    for (const call of batch.calls) {
      const toolResult = batch.results.get(call.callId);
      if (toolResult === undefined) {
        throw new Error(
          "OpenClaw tool result is missing from the continuation.",
        );
      }
      for (const item of "items" in toolResult ? toolResult.items : []) {
        const key = sourceIdentityKey(item.ref);
        const known = knownByIdentity.get(key);
        if (known !== undefined && !sameSourceRef(known, item.ref)) {
          throw new Error(
            "Native tool result conflicts with a known source revision.",
          );
        }
        knownByIdentity.set(key, item.ref);
        if (!dependencies.some((ref) => sameSourceRef(ref, item.ref))) {
          dependencies.push(item.ref);
        }
      }
    }

    const messageIds = new Set(base.snapshot.messages.map(({ id }) => id));
    const assistantMessageId =
      "runtime-tool-assistant-" + String(currentAttempt.ordinal);
    if (messageIds.has(assistantMessageId)) {
      throw new Error("Tool continuation assistant message id is not unique.");
    }
    messageIds.add(assistantMessageId);
    const assistantMessage: ContextSnapshot["messages"][number] = {
      id: assistantMessageId,
      role: "assistant",
      sourceRef: null,
      speakerId: null,
      content: "",
      toolCalls: [...batch.calls],
      toolCallId: null,
    };
    const nativeToolResults: ContextSnapshot["messages"][number][] = [];
    for (const call of batch.calls) {
      const id = "runtime-tool-result-" + call.callId;
      if (messageIds.has(id)) {
        throw new Error("Tool continuation result message id is not unique.");
      }
      messageIds.add(id);
      const toolResult = batch.results.get(call.callId);
      if (toolResult === undefined) {
        throw new Error(
          "OpenClaw tool result is missing from the continuation.",
        );
      }
      nativeToolResults.push({
        id,
        role: "tool",
        sourceRef: null,
        speakerId: null,
        content: JSON.stringify(toolResult),
        toolCalls: [],
        toolCallId: call.callId,
      });
    }
    const proposalResult = contextSnapshotSchema.safeParse({
      ...base.snapshot,
      messages: [
        ...base.snapshot.messages,
        assistantMessage,
        ...nativeToolResults,
      ],
      dependencies,
    });
    if (!proposalResult.success) {
      throw new Error(
        "Native tool continuation proposal failed C3 validation.",
      );
    }
    const proposal = deepFreeze(structuredClone(proposalResult.data));
    const proposalConversation = deepFreeze({ ...base, snapshot: proposal });
    const proposalNativeRequest =
      buildConversationResponseRequest(proposalConversation);
    if (!Array.isArray(proposalNativeRequest.input)) {
      throw new Error("OpenClaw native tool request has no input items.");
    }
    const nativeToolOutputsByCallId = new Map<string, string>();
    for (const item of proposalNativeRequest.input) {
      if (item.type !== "function_call_output") continue;
      if (
        typeof item.output !== "string" ||
        nativeToolOutputsByCallId.has(item.call_id)
      ) {
        throw new Error("OpenClaw native tool output is not uniquely mapped.");
      }
      nativeToolOutputsByCallId.set(item.call_id, item.output);
    }
    const replayToolOutputs = batch.calls.map((call) => {
      const output = nativeToolOutputsByCallId.get(call.callId);
      if (output === undefined) {
        throw new Error(
          "OpenClaw native request is missing a tool output for replay.",
        );
      }
      return { callId: call.callId, output };
    });
    const nextToolChoice =
      toolCallCount >= toolContinuation.maxToolCalls ||
      providerCallCount + 1 >= toolContinuation.maxProviderAttempts
        ? "none"
        : "auto";
    const preview = replay.createContinuationPreview(
      proposalNativeRequest,
      batch.calls,
      replayToolOutputs,
      [
        ...replay.priorObservations,
        ...providerOutcomes.map(({ observation }) => observation),
      ],
      nextToolChoice,
    );

    const preparedRaw = await toolContinuation.prepareSnapshot(
      deepFreeze(structuredClone(proposal)),
      preview,
    );
    const preparedResult = contextSnapshotSchema.safeParse(preparedRaw);
    if (!preparedResult.success) {
      throw new Error("Prepared continuation snapshot failed C3 validation.");
    }
    const prepared = deepFreeze(structuredClone(preparedResult.data));
    if (
      !sameJsonValue(
        snapshotWithoutRefreshFields(proposal),
        snapshotWithoutRefreshFields(prepared),
      ) ||
      !sameJsonValue(prepared.dependencies, proposal.dependencies) ||
      prepared.budget.modelProfileRevision !== base.profile.revision ||
      seenSnapshotIds.has(prepared.snapshotId) ||
      seenManifestDigests.has(prepared.manifestDigest)
    ) {
      throw new Error("Preparation changed protected continuation identity.");
    }
    const nextConversation = deepFreeze({
      ...base,
      snapshot: prepared,
    });
    const preparedNativeRequest =
      buildConversationResponseRequest(nextConversation);
    replay.confirmPreparedContinuation(preparedNativeRequest, nextToolChoice);
    if (
      !sameJsonValue(wireToolDefinitions(nextConversation), toolDefinitions)
    ) {
      throw new Error("Continuation changed the native tool definitions.");
    }

    if (providerCallCount >= toolContinuation.maxProviderAttempts) {
      throw new Error("Provider attempt limit reached before continuation.");
    }
    const nextAttempt = toolContinuation.allocateNextAttempt(currentAttempt);
    if (
      typeof nextAttempt.attemptId !== "string" ||
      nextAttempt.attemptId.length === 0 ||
      nextAttempt.attemptId.length > 512 ||
      !/^[\x20-\x7e]+$/.test(nextAttempt.attemptId) ||
      !Number.isSafeInteger(currentAttempt.ordinal + 1) ||
      !Number.isSafeInteger(nextAttempt.ordinal) ||
      nextAttempt.ordinal !== currentAttempt.ordinal + 1 ||
      nextAttempt.purpose !== "tool_continuation" ||
      seenAttemptIds.has(nextAttempt.attemptId)
    ) {
      throw new Error("Next provider attempt identity is invalid.");
    }

    activeConversation = nextConversation;
    currentAttempt = deepFreeze(structuredClone(nextAttempt));
    model.contextWindow = prepared.budget.window;
    seenAttemptIds.add(currentAttempt.attemptId);
    seenSnapshotIds.add(prepared.snapshotId);
    seenManifestDigests.add(prepared.manifestDigest);
    pendingToolBatch = null;
  };

  const runtime: CoreRuntime = {
    isLocalError: (error) => localStops.some((stop) => error === stop),
    async streamSimple(callbackModel, context, options) {
      try {
        const prompt = context.preparedSystemPrompt;
        const callbackContextMatches = coreMessagesMatch(
          context.messages,
          expectedCoreMessages,
        );
        const callbackToolsMatch =
          toolContinuation === null
            ? context.tools === undefined
            : sameJsonValue(
                toolDefinitionsFromContext(context.tools),
                toolDefinitions,
              );
        if (
          callbackModel.id !== model.id ||
          callbackModel.contextWindow !==
            activeConversation.snapshot.budget.window ||
          context.systemPrompt !== conversation.policy.instructions ||
          prompt?.text !== conversation.policy.instructions ||
          !callbackContextMatches ||
          !callbackToolsMatch
        ) {
          return stopLocally(
            "callback_error",
            new Error(
              "OpenClaw callback context differs from its native projection.",
            ),
          );
        }

        if (pendingToolBatch !== null) await prepareToolContinuation();
        if (providerCallCount >= (toolContinuation?.maxProviderAttempts ?? 1)) {
          return stopLocally("loop_guard");
        }
        providerCallCount += 1;
        const outcome = await executeOpenAIConversation({
          ...activeConversation,
          attempt: currentAttempt,
          allowedReturnedModels,
          boundary,
          observedAt,
          abortSignal: options?.signal ?? signal,
        });
        providerOutcomes.push(outcome);

        if (capturedOutcomePort !== undefined) {
          let accepted = false;
          try {
            const hostOutcome = deepFreeze(structuredClone(outcome));
            const hostResult = await capturedOutcomePort(hostOutcome);
            accepted = isAcceptedOutcomePortResult(hostResult);
          } catch {
            accepted = false;
          }
          if (!accepted) return stopLocally("outcome_not_accepted");
        }

        if (outcome.kind === "reply") {
          if (signal.aborted) {
            return terminalStream(
              abi,
              coreAssistantMessage(model, timestamp, [], "aborted", true, ""),
            );
          }
          return terminalStream(
            abi,
            coreAssistantMessage(
              model,
              timestamp,
              [{ type: "text", text: outcome.reply.text }],
              "stop",
              true,
              undefined,
              outcome.observation.returnedModel ?? undefined,
            ),
          );
        }

        if (outcome.kind === "tool_continuation") {
          if (signal.aborted) {
            return terminalStream(
              abi,
              coreAssistantMessage(model, timestamp, [], "aborted", true, ""),
            );
          }
          if (toolContinuation === null) {
            return stopLocally("provider_nonreply");
          }
          try {
            replay.acceptToolContinuation(outcome);
          } catch (error) {
            return stopLocally("callback_error", error);
          }
          if (
            (providerCallCount === 1 && initialToolChoice === "none") ||
            providerCallCount >= toolContinuation.maxProviderAttempts ||
            outcome.calls.length === 0 ||
            outcome.calls.length > toolContinuation.maxToolCalls - toolCallCount
          ) {
            return stopLocally("loop_guard");
          }
          const validatedCalls: ConversationRuntimeToolCall[] = [];
          const callsById = new Map<string, ConversationRuntimeToolCall>();
          for (const call of outcome.calls) {
            const parsedCall = toolCallSchema.safeParse(call);
            if (
              !parsedCall.success ||
              parsedCall.data.operationId !==
                activeConversation.turn.operationId ||
              parsedCall.data.attemptId !== currentAttempt.attemptId ||
              parsedCall.data.scopeDigest !==
                activeConversation.scope.scopeDigest ||
              seenCallIds.has(parsedCall.data.callId) ||
              callsById.has(parsedCall.data.callId)
            ) {
              return stopLocally(
                "callback_error",
                new Error(
                  "Provider tool call failed native identity validation.",
                ),
              );
            }
            const argumentsResult = toolArgumentsSchemas[
              parsedCall.data.name
            ].safeParse(parsedCall.data.arguments);
            if (!argumentsResult.success) {
              return stopLocally(
                "callback_error",
                new Error("Provider tool arguments failed C4 validation."),
              );
            }
            validatedCalls.push(deepFreeze(structuredClone(parsedCall.data)));
            callsById.set(parsedCall.data.callId, parsedCall.data);
          }
          for (const call of validatedCalls) seenCallIds.add(call.callId);
          const assistantMessage = coreAssistantMessage(
            model,
            timestamp,
            validatedCalls.map((call) => ({
              type: "toolCall" as const,
              id: call.callId,
              name: call.name,
              arguments: call.arguments,
            })),
            "toolUse",
            false,
          );
          expectedCoreMessages = [...expectedCoreMessages, assistantMessage];
          pendingToolBatch = {
            baseConversation: activeConversation,
            calls: validatedCalls,
            callsById,
            results: new Map(),
          };
          return terminalStream(abi, assistantMessage);
        }

        return stopLocally("provider_nonreply");
      } catch (error) {
        return stopLocally("callback_error", error);
      }
    },
  };

  const context: CoreAgentContext = {
    systemPrompt: conversation.policy.instructions,
    messages: projectedMessages,
    ...(toolContinuation === null ? {} : { tools: coreTools }),
  };
  const config: CoreLoopConfig = {
    model,
    convertToLlm: (messages) => messages,
    ...(toolContinuation === null ? {} : { toolExecution: "sequential" }),
  };

  let coreMessages: CoreAgentMessage[];
  try {
    coreMessages = await abi.runAgentLoop(
      [],
      context,
      config,
      async () => {},
      signal,
      undefined,
      runtime,
    );
  } catch (error) {
    const providerOutcome = providerOutcomes.at(-1) ?? null;
    if (externalAbortSignal?.aborted) {
      return result(
        providerOutcome,
        {
          status: "stopped",
          providerCallCount,
          toolCallCount,
          assistantText: null,
          stopReason:
            providerOutcome?.kind === "not_sent" &&
            providerOutcome.reason === "pre_aborted"
              ? "pre_aborted"
              : "cancelled",
        },
        providerOutcomes,
      );
    }
    const localStop = localStops.at(-1);
    if (localStop !== undefined && error === localStop) {
      if (localStop.kind === "outcome_not_accepted") {
        return result(
          providerOutcome,
          {
            status: "stopped",
            providerCallCount,
            toolCallCount,
            assistantText: null,
            stopReason: "outcome_not_accepted",
          },
          providerOutcomes,
        );
      }
      if (localStop.kind === "callback_error") {
        if (providerOutcome !== null) {
          return bridgeErrorResult(
            providerOutcome,
            providerOutcomes,
            providerCallCount,
            toolCallCount,
          );
        }
        if (callbackFailed) throw callbackFailure;
        throw new Error("OpenClaw callback failed without an original error.");
      }
      return result(
        providerOutcome,
        {
          status: "stopped",
          providerCallCount,
          toolCallCount,
          assistantText: null,
          stopReason: localStop.kind,
        },
        providerOutcomes,
      );
    }
    if (providerOutcome !== null) {
      return bridgeErrorResult(
        providerOutcome,
        providerOutcomes,
        providerCallCount,
        toolCallCount,
      );
    }
    if (callbackFailed) throw callbackFailure;
    throw error;
  }

  const providerOutcome = providerOutcomes.at(-1) ?? null;
  if (callbackFailed && providerOutcome === null) throw callbackFailure;
  if (providerOutcome === null) {
    if (externalAbortSignal?.aborted) {
      return result(
        null,
        {
          status: "stopped",
          providerCallCount,
          toolCallCount,
          assistantText: null,
          stopReason: "pre_aborted",
        },
        providerOutcomes,
      );
    }
    throw new Error("OpenClaw core finished without invoking the provider.");
  }
  if (callbackFailed) {
    return bridgeErrorResult(
      providerOutcome,
      providerOutcomes,
      providerCallCount,
      toolCallCount,
    );
  }
  if (externalAbortSignal?.aborted) {
    return result(
      providerOutcome,
      {
        status: "stopped",
        providerCallCount,
        toolCallCount,
        assistantText: null,
        stopReason:
          providerOutcome.kind === "not_sent" &&
          providerOutcome.reason === "pre_aborted"
            ? "pre_aborted"
            : "cancelled",
      },
      providerOutcomes,
    );
  }
  if (localStops.at(-1)?.kind === "outcome_not_accepted") {
    return result(
      providerOutcome,
      {
        status: "stopped",
        providerCallCount,
        toolCallCount,
        assistantText: null,
        stopReason: "outcome_not_accepted",
      },
      providerOutcomes,
    );
  }
  if (signal.aborted && providerOutcome.kind !== "reply") {
    return result(
      providerOutcome,
      {
        status: "stopped",
        providerCallCount,
        toolCallCount,
        assistantText: null,
        stopReason: "provider_nonreply",
      },
      providerOutcomes,
    );
  }

  if (
    providerOutcome.kind !== "reply" &&
    providerOutcome.kind !== "tool_continuation"
  ) {
    return result(
      providerOutcome,
      {
        status: "stopped",
        providerCallCount,
        toolCallCount,
        assistantText: null,
        stopReason: "provider_nonreply",
      },
      providerOutcomes,
    );
  }

  try {
    if (providerOutcome.kind === "tool_continuation") {
      const assistant = coreMessages.find(
        (message): message is CoreAssistantMessage =>
          message.role === "assistant" &&
          message.content.some((item) => item.type === "toolCall"),
      );
      const coreCalls =
        assistant?.content.filter(
          (item): item is CoreToolCall => item.type === "toolCall",
        ) ?? [];
      if (
        !sameJsonValue(
          coreCalls,
          providerOutcome.calls.map((call) => ({
            type: "toolCall",
            id: call.callId,
            name: call.name,
            arguments: call.arguments,
          })),
        )
      ) {
        throw new Error(
          "OpenClaw core did not preserve the provider tool call.",
        );
      }
      return result(
        providerOutcome,
        {
          status: "stopped",
          providerCallCount,
          toolCallCount,
          assistantText: null,
          stopReason: "provider_nonreply",
        },
        providerOutcomes,
      );
    }

    const assistant = coreMessages.findLast(
      (message): message is CoreAssistantMessage =>
        message.role === "assistant" && message.stopReason === "stop",
    );
    const assistantText =
      assistant?.content
        .filter((item): item is CoreTextBlock => item.type === "text")
        .map((item) => item.text)
        .join("") ?? null;
    if (assistantText !== providerOutcome.reply.text) {
      throw new Error("OpenClaw core did not consume the provider reply.");
    }

    return result(
      providerOutcome,
      {
        status: "completed",
        providerCallCount,
        toolCallCount,
        assistantText,
        stopReason: null,
      },
      providerOutcomes,
    );
  } catch {
    if (externalAbortSignal?.aborted) {
      return result(
        providerOutcome,
        {
          status: "stopped",
          providerCallCount,
          toolCallCount,
          assistantText: null,
          stopReason: "cancelled",
        },
        providerOutcomes,
      );
    }
    return bridgeErrorResult(
      providerOutcome,
      providerOutcomes,
      providerCallCount,
      toolCallCount,
    );
  }
}
