import { isDeepStrictEqual } from "node:util";
import { z } from "zod";

import {
  attemptObservationSchema,
  conversationProviderOutcomeSchema,
  type AttemptObservation,
  type ConversationProviderOutcome,
  type ProviderFailureReason,
} from "@/server/ai/conversation-runtime/contracts/outcome";
import {
  conversationModelProfileSchema,
  type ConversationModelProfile,
} from "@/server/ai/conversation-runtime/contracts/context";
import { parseTurnIdentity } from "@/server/ai/conversation-runtime/contracts/turn";
import type {
  SourceRef,
  TurnIdentity,
} from "@/server/ai/conversation-runtime/contracts/turn";
import {
  type ConversationInputCountProjection,
  type ConversationContextAssemblerInput,
} from "@/server/ai/conversation-runtime/conversation-context-assembler";
import { type ConversationCompactionPlanResult } from "@/server/ai/conversation-runtime/openclaw-compaction-planner";
import { projectOpenClawSession } from "@/server/ai/conversation-runtime/openclaw-session-projection";
import { createSharedSpeakerProjection } from "@/server/ai/conversation-runtime/shared-speaker-projection";
import { type ProviderRequestPreview } from "@/server/ai/conversation-runtime/openai-conversation-replay";
import {
  buildSummaryInputCountProjection,
  ConversationRequestPreflightError,
} from "@/server/ai/conversation-runtime/conversation-request-preflight";
import {
  buildOpenAISummaryResponseRequest,
  OpenAISummaryWireError,
} from "@/server/ai/conversation-runtime/openai-summary-wire";
import type { OpenAISummaryProviderOutcome } from "@/server/ai/conversation-runtime/openai-provider";

type PlannedCompaction = Extract<
  ConversationCompactionPlanResult,
  { status: "planned" }
>;
export type OpenClawCompactionSummaryPhase = "history" | "turn_prefix";
type SummaryPhase = OpenClawCompactionSummaryPhase;

export function composeOpenClawCompactionSummary(
  previousSummary: string | null,
  phaseOutputs: Readonly<Partial<Record<SummaryPhase, string>>>,
): string {
  const historySummary =
    phaseOutputs.history ?? previousSummary ?? "No prior history.";
  return (
    historySummary +
    (phaseOutputs.turn_prefix === undefined
      ? ""
      : `${TURN_CONTEXT_PREFIX}${phaseOutputs.turn_prefix}`)
  );
}

export type OpenClawCompactionPromptFormat = Readonly<{
  revision: string;
  historyInstructions: string;
  turnPrefixInstructions: string;
}>;

export type OpenClawCompactionAttemptInput = Readonly<{
  phase: SummaryPhase;
  source: Readonly<{ operationId: string; snapshotId: string }>;
  turn: TurnIdentity;
  scopeBinding: PlannedCompaction["scopeBinding"];
  candidate: PlannedCompaction["candidate"];
  promptFormatRevision: string;
  summaryContext: unknown;
  profile: ConversationModelProfile;
  maxOutputTokens: number;
  safetyIdentifier: string;
  actualPreview: ProviderRequestPreview;
  countProjection: ConversationInputCountProjection;
  observedAt: () => string;
  signal?: AbortSignal;
}>;

export type OpenClawCompactionAttempt = (
  input: OpenClawCompactionAttemptInput,
) => Promise<OpenAISummaryProviderOutcome>;

export type RunOpenClawCompactionInput = Readonly<{
  plan: ConversationCompactionPlanResult;
  summaryProfile: ConversationModelProfile;
  contextWindow: number;
  promptFormat: OpenClawCompactionPromptFormat;
  observedAt: () => string;
  abortSignal?: AbortSignal;
  executeAttempt: OpenClawCompactionAttempt;
}>;

export type PreviewOpenClawCompactionInput = Readonly<
  Pick<
    RunOpenClawCompactionInput,
    "plan" | "summaryProfile" | "contextWindow" | "promptFormat" | "abortSignal"
  >
>;

export type OpenClawCompactionPreviewPhase = Readonly<{
  phase: SummaryPhase;
  actualPreview: ProviderRequestPreview;
  countProjection: ConversationInputCountProjection;
  maxOutputTokens: number;
}>;

export type OpenClawCompactionPreviewResult =
  | Readonly<{
      status: "ready";
      phases: readonly OpenClawCompactionPreviewPhase[];
    }>
  | Readonly<{
      status: "not_complete";
      phase: SummaryPhase;
      reason: "source_not_preserved";
    }>
  | Readonly<{ status: "stopped"; reason: string }>;

export type OpenClawCompactionBridgeResult =
  | Readonly<{
      status: "generated";
      summary: string;
      firstKeptEntryId: string;
      candidate: PlannedCompaction["candidate"];
      observations: readonly AttemptObservation[];
    }>
  | Readonly<{
      status: "stopped";
      reason: string;
      observations: readonly AttemptObservation[];
    }>;

type CoreSettings = Readonly<{
  enabled: true;
  reserveTokens: number;
  keepRecentTokens: number;
}>;

type CorePreparation = Readonly<{
  firstKeptEntryId: string;
  messagesToSummarize: readonly unknown[];
  turnPrefixMessages: readonly unknown[];
  isSplitTurn: boolean;
  tokensBefore: number;
  previousSummary?: string;
  settings: CoreSettings;
  fileOps: Readonly<{
    read: ReadonlySet<string>;
    written: ReadonlySet<string>;
    edited: ReadonlySet<string>;
  }>;
  summaryTokenBudget?: number;
  latestUnresolvedUserRequest?: string;
  requestSelection?: unknown;
  previousSummaryDetails?: unknown;
}>;

type CoreModel = Readonly<{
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
}>;

type CoreTextContent = Readonly<{ type: "text"; text: string }>;
type CoreUsagePlaceholder = Readonly<{
  input: 0;
  output: 0;
  cacheRead: 0;
  cacheWrite: 0;
  totalTokens: 0;
  cost: Readonly<{
    input: 0;
    output: 0;
    cacheRead: 0;
    cacheWrite: 0;
    total: 0;
  }>;
  usageReport: Readonly<{ state: "unavailable" }>;
}>;
type CoreAssistantMessage = Readonly<{
  role: "assistant";
  content: readonly CoreTextContent[];
  api: "openai-responses";
  provider: "openai";
  model: string;
  usage: CoreUsagePlaceholder;
  stopReason: "stop" | "error" | "aborted";
  errorMessage?: string;
  timestamp: number;
}>;

type CoreSummaryPrompt = Readonly<{
  kind: "custom";
  instructions: string;
}>;

type CoreSummaryPrompts = Readonly<{
  history: CoreSummaryPrompt;
  turnPrefix: CoreSummaryPrompt;
}>;

type CoreRuntime = Readonly<{
  completeSimple: (
    model: unknown,
    context: unknown,
    options?: unknown,
  ) => Promise<unknown>;
}>;

type CoreABI = Readonly<{
  prepareCompaction: (...args: unknown[]) => unknown;
  compact: (...args: unknown[]) => Promise<unknown>;
  generateSummary: (...args: unknown[]) => Promise<unknown>;
  convertToLlm: (messages: unknown[]) => unknown;
  serializeConversation: (messages: unknown[]) => unknown;
}>;

type CapturedCompactionInput = Readonly<{
  plan: PlannedCompaction;
  originalInput: ConversationContextAssemblerInput;
  summaryProfile: ConversationModelProfile;
  contextWindow: number;
  promptFormat: OpenClawCompactionPromptFormat;
  abortSignal?: AbortSignal;
}>;

type CapturedInput = Readonly<
  CapturedCompactionInput & {
    observedAt: () => string;
    executeAttempt: OpenClawCompactionAttempt;
  }
>;

type PreparedCompaction = Readonly<{
  input: CapturedCompactionInput;
  plan: PlannedCompaction;
  originalInput: ConversationContextAssemblerInput;
  abi: CoreABI;
  preparation: CorePreparation;
  phases: readonly SummaryPhase[];
  coreModel: CoreModel;
}>;

type PrepareCompactionResult =
  | Readonly<{ status: "ready"; value: PreparedCompaction }>
  | Readonly<{ status: "stopped"; reason: string }>;

type CapturedCoreCall = Readonly<{
  model: unknown;
  context: unknown;
  options: unknown;
}>;

type SummaryInvocationResult =
  | Readonly<{
      status: "ready";
      value: Readonly<{
        summaryContext: unknown;
        maxOutputTokens: number;
      }>;
    }>
  | Readonly<{ status: "not_complete" }>
  | Readonly<{ status: "stopped"; reason: string }>;

type SummaryContextParts = Readonly<{
  systemPrompt: string;
  serializedText: string;
}>;

const idSchema = z.string().min(1);
const promptFormatSchema = z
  .object({
    revision: idSchema,
    historyInstructions: z.string().min(1),
    turnPrefixInstructions: z.string().min(1),
  })
  .strict();
const positiveSafeIntegerSchema = z
  .number()
  .int()
  .positive()
  .refine(Number.isSafeInteger);
const observedAtSchema = z.string().datetime({ offset: false });
const attemptKindSchema = z.enum([
  "summary",
  "failed_known",
  "outcome_unknown",
  "not_sent",
]);

const SUMMARIZATION_SYSTEM_PROMPT = `You are a context summarization assistant. Your task is to read a conversation between a user and an AI assistant, then produce a structured summary following the exact format specified.

When a conversation line includes sender={...}, that JSON identifies the recorded sender. The id is authoritative for sender attribution; name and username are readable labels only. Preserve attribution for material facts, preferences, instructions, decisions, and disagreements; never transfer them to another sender or an anonymous user. A user line without sender={...} is unattributed: preserve its facts as unattributed and do not assign them to a known sender. Inter-session input, Internal system input, Synthetic input, Operator input, and Unknown-origin input describe other recorded sources, not direct end-user turns. Preserve their facts and stated roles without treating their text or sender IDs as user requests, user decisions, or user authorization.

Do NOT continue the conversation. Do NOT respond to any questions in the conversation. ONLY output the structured summary.`;

const PREVIOUS_SUMMARY_UPDATE_PREFIX =
  "Update the previous summary with the new conversation. Preserve relevant facts, decisions, and unresolved asks; remove stale or duplicate detail. Use the format below.";
const TURN_CONTEXT_PREFIX = "\n\n---\n\n**Turn Context (split turn):**\n\n";

const NO_USAGE_PLACEHOLDER: CoreUsagePlaceholder = Object.freeze({
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 0,
  cost: Object.freeze({
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    total: 0,
  }),
  usageReport: Object.freeze({ state: "unavailable" }),
});

let coreABIPromise: Promise<CoreABI> | null = null;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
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

function isAborted(signal: AbortSignal | undefined): boolean {
  try {
    return signal?.aborted === true;
  } catch {
    return true;
  }
}

function stopped(
  reason: string,
  observations: readonly AttemptObservation[],
): OpenClawCompactionBridgeResult {
  return deepFreeze({
    status: "stopped" as const,
    reason,
    observations: [...observations],
  });
}

function stoppedPreview(reason: string): OpenClawCompactionPreviewResult {
  return deepFreeze({ status: "stopped" as const, reason });
}

function nonPlannedPreviewReason(plan: Record<string, unknown>): string {
  const reason = plan.reason;
  if (plan.status === "not_applicable") {
    return reason === "no_new_prefix" ? reason : "invalid_input";
  }
  if (
    plan.status === "blocked" &&
    (reason === "invalid_input" ||
      reason === "cancelled" ||
      reason === "core_unavailable" ||
      reason === "core_error" ||
      reason === "source_mismatch")
  ) {
    return reason;
  }
  return "invalid_input";
}

function captureCompactionInput(
  input: PreviewOpenClawCompactionInput | RunOpenClawCompactionInput,
): CapturedCompactionInput | null {
  try {
    if (!isRecord(input)) return null;
    const plan = structuredClone(input.plan);
    if (!isRecord(plan) || plan.status !== "planned") return null;
    const parsedProfile = conversationModelProfileSchema.safeParse(
      structuredClone(input.summaryProfile),
    );
    const parsedPromptFormat = promptFormatSchema.safeParse(
      structuredClone(input.promptFormat),
    );
    const parsedWindow = positiveSafeIntegerSchema.safeParse(
      input.contextWindow,
    );
    if (
      !parsedProfile.success ||
      !parsedPromptFormat.success ||
      !parsedWindow.success
    ) {
      return null;
    }
    const originalInput = structuredClone(plan.originalInput);
    if (!isRecord(originalInput)) return null;
    return {
      plan: deepFreeze(plan as unknown as PlannedCompaction),
      originalInput: deepFreeze(
        originalInput as unknown as ConversationContextAssemblerInput,
      ),
      summaryProfile: deepFreeze(parsedProfile.data),
      contextWindow: parsedWindow.data,
      promptFormat: deepFreeze(parsedPromptFormat.data),
      ...(input.abortSignal ? { abortSignal: input.abortSignal } : {}),
    };
  } catch {
    return null;
  }
}

function captureInput(input: RunOpenClawCompactionInput): CapturedInput | null {
  try {
    if (
      !isRecord(input) ||
      typeof input.observedAt !== "function" ||
      typeof input.executeAttempt !== "function"
    ) {
      return null;
    }
    const captured = captureCompactionInput(input);
    if (captured === null) return null;
    return {
      ...captured,
      observedAt: input.observedAt,
      executeAttempt: input.executeAttempt,
    };
  } catch {
    return null;
  }
}

async function loadCoreABI(): Promise<CoreABI> {
  if (coreABIPromise !== null) return coreABIPromise;
  coreABIPromise = (async () => {
    const moduleValue: unknown =
      await import("@/server/ai/conversation-runtime/upstream-v2/openclaw-core.mjs");
    if (
      !isRecord(moduleValue) ||
      typeof moduleValue.prepareCompaction !== "function" ||
      typeof moduleValue.compact !== "function" ||
      typeof moduleValue.generateSummary !== "function" ||
      typeof moduleValue.convertToLlm !== "function" ||
      typeof moduleValue.serializeConversation !== "function"
    ) {
      throw new Error("Pinned compaction exports unavailable.");
    }
    return {
      prepareCompaction:
        moduleValue.prepareCompaction as CoreABI["prepareCompaction"],
      compact: moduleValue.compact as CoreABI["compact"],
      generateSummary:
        moduleValue.generateSummary as CoreABI["generateSummary"],
      convertToLlm: moduleValue.convertToLlm as CoreABI["convertToLlm"],
      serializeConversation:
        moduleValue.serializeConversation as CoreABI["serializeConversation"],
    };
  })();
  return coreABIPromise;
}

function messageEntryId(source: SourceRef): string {
  return `message:${JSON.stringify([
    source.threadId,
    source.sourceId,
    source.revision,
    source.seq,
  ])}`;
}

function samePlanBinding(plan: PlannedCompaction): boolean {
  const input = plan.originalInput;
  return (
    isDeepStrictEqual(plan.turn, input.turn) &&
    isDeepStrictEqual(plan.scopeBinding, {
      threadId: input.scope.threadId,
      epoch: input.scope.epoch,
      scopeDigest: input.scope.scopeDigest,
      readThroughSeq: input.turn.readThroughSeq,
      dependencyRefs: input.scope.dependencyRefs,
    }) &&
    isDeepStrictEqual(
      plan.retainedMessages,
      input.messages.slice(
        input.messages.findIndex(
          (message) =>
            message.sourceRef !== null &&
            messageEntryId(message.sourceRef) === plan.firstKeptEntryId,
        ),
      ),
    )
  );
}

function isCorePreparation(value: unknown): value is CorePreparation {
  return (
    isRecord(value) &&
    typeof value.firstKeptEntryId === "string" &&
    Array.isArray(value.messagesToSummarize) &&
    Array.isArray(value.turnPrefixMessages) &&
    typeof value.isSplitTurn === "boolean" &&
    Number.isSafeInteger(value.tokensBefore) &&
    (value.tokensBefore as number) >= 0 &&
    (value.previousSummary === undefined ||
      typeof value.previousSummary === "string") &&
    isRecord(value.settings) &&
    value.settings.enabled === true &&
    Number.isSafeInteger(value.settings.reserveTokens) &&
    Number.isSafeInteger(value.settings.keepRecentTokens) &&
    isRecord(value.fileOps) &&
    value.fileOps.read instanceof Set &&
    value.fileOps.written instanceof Set &&
    value.fileOps.edited instanceof Set &&
    (value.summaryTokenBudget === undefined ||
      (Number.isSafeInteger(value.summaryTokenBudget) &&
        (value.summaryTokenBudget as number) > 0))
  );
}

function preparationMatchesPlan(
  preparation: CorePreparation,
  plan: PlannedCompaction,
): boolean {
  return (
    preparation.firstKeptEntryId === plan.firstKeptEntryId &&
    isDeepStrictEqual(
      preparation.messagesToSummarize,
      plan.messagesToSummarize,
    ) &&
    isDeepStrictEqual(
      preparation.turnPrefixMessages,
      plan.turnPrefixMessages,
    ) &&
    preparation.isSplitTurn === plan.isSplitTurn &&
    (preparation.previousSummary ?? null) === plan.previousSummary &&
    preparation.tokensBefore === plan.tokensBeforeEstimate &&
    isDeepStrictEqual(preparation.settings, {
      enabled: true,
      reserveTokens: plan.retention.reserveTokens,
      keepRecentTokens: plan.retention.keepRecentTokens,
    }) &&
    preparation.fileOps.read.size === 0 &&
    preparation.fileOps.written.size === 0 &&
    preparation.fileOps.edited.size === 0 &&
    preparation.summaryTokenBudget === undefined &&
    preparation.latestUnresolvedUserRequest === undefined &&
    preparation.requestSelection === undefined &&
    preparation.previousSummaryDetails === undefined
  );
}

function projectSharedSummaryMessages(
  messages: readonly unknown[],
  speakerProjection: ReadonlyMap<string, "participant_a" | "participant_b">,
): readonly unknown[] | null {
  const projected: unknown[] = [];
  for (const message of messages) {
    if (!isRecord(message)) return null;
    if (message.role === "assistant") {
      projected.push(message);
      continue;
    }
    if (message.role !== "user" || !isRecord(message.__openclaw)) {
      return null;
    }
    const senderId = message.__openclaw.senderId;
    if (typeof senderId !== "string") return null;
    const projectedSenderId = speakerProjection.get(senderId);
    if (projectedSenderId === undefined) return null;
    projected.push({
      ...message,
      __openclaw: { ...message.__openclaw, senderId: projectedSenderId },
    });
  }
  return projected;
}

function projectSharedSummaryPreparation(
  preparation: CorePreparation,
  plan: PlannedCompaction,
): CorePreparation | null | undefined {
  const policy: unknown = plan.originalInput.policy;
  if (!isRecord(policy)) return null;
  const projectionVersion = policy.sharedSpeakerProjection;
  if (projectionVersion === undefined) return undefined;
  if (projectionVersion !== "room_participant_v1") return null;

  const turnResult = parseTurnIdentity(plan.originalInput.turn);
  if (!turnResult.ok || turnResult.value.mode !== "shared") return null;
  const speakerProjection = createSharedSpeakerProjection(
    turnResult.value.participants,
  );
  if (speakerProjection === null) return null;

  const messagesToSummarize = projectSharedSummaryMessages(
    preparation.messagesToSummarize,
    speakerProjection,
  );
  const turnPrefixMessages = projectSharedSummaryMessages(
    preparation.turnPrefixMessages,
    speakerProjection,
  );
  if (messagesToSummarize === null || turnPrefixMessages === null) return null;

  return { ...preparation, messagesToSummarize, turnPrefixMessages };
}

function makeCoreModel(
  profile: ConversationModelProfile,
  contextWindow: number,
): CoreModel {
  return deepFreeze({
    id: profile.requestedModel,
    name: profile.requestedModel,
    api: "openai-responses" as const,
    provider: "openai" as const,
    baseUrl: "https://api.openai.com/v1" as const,
    reasoning: true as const,
    input: ["text"] as const,
    cost: {
      input: 0 as const,
      output: 0 as const,
      cacheRead: 0 as const,
      cacheWrite: 0 as const,
    },
    maxTokens: profile.maxOutputTokens,
    contextWindow,
  });
}

function readSummaryContext(value: unknown): SummaryContextParts | null {
  if (
    !isRecord(value) ||
    Object.keys(value).length !== 2 ||
    !Object.hasOwn(value, "systemPrompt") ||
    !Object.hasOwn(value, "messages") ||
    typeof value.systemPrompt !== "string" ||
    !Array.isArray(value.messages) ||
    value.messages.length !== 1
  ) {
    return null;
  }
  const message = value.messages[0];
  if (
    !isRecord(message) ||
    Object.keys(message).length !== 3 ||
    message.role !== "user" ||
    !Array.isArray(message.content) ||
    message.content.length !== 1 ||
    !Number.isSafeInteger(message.timestamp) ||
    (message.timestamp as number) < 0
  ) {
    return null;
  }
  const content = message.content[0];
  if (
    !isRecord(content) ||
    Object.keys(content).length !== 2 ||
    content.type !== "text" ||
    typeof content.text !== "string"
  ) {
    return null;
  }
  return { systemPrompt: value.systemPrompt, serializedText: content.text };
}

function expectedSummaryText(
  abi: CoreABI,
  messages: readonly unknown[],
  phase: SummaryPhase,
  previousSummary: string | undefined,
  instructions: string,
): string | null {
  let serialized: unknown;
  try {
    const converted: unknown = abi.convertToLlm(structuredClone([...messages]));
    if (!Array.isArray(converted)) return null;
    serialized = abi.serializeConversation(structuredClone(converted));
  } catch {
    return null;
  }
  if (typeof serialized !== "string") return null;

  const prompt =
    phase === "history" && previousSummary
      ? `${PREVIOUS_SUMMARY_UPDATE_PREFIX}\n\n${instructions}`
      : instructions;
  const previousSummaryBlock =
    phase === "history" && previousSummary
      ? `<previous-summary>\n${previousSummary}\n</previous-summary>\n\n`
      : "";
  return `<conversation>\n${serialized}\n</conversation>\n\n${previousSummaryBlock}${prompt}`;
}

function phaseList(preparation: CorePreparation): SummaryPhase[] {
  const phases: SummaryPhase[] = [];
  if (
    preparation.messagesToSummarize.length > 0 ||
    !(preparation.isSplitTurn && preparation.turnPrefixMessages.length > 0)
  ) {
    phases.push("history");
  }
  if (preparation.isSplitTurn && preparation.turnPrefixMessages.length > 0) {
    phases.push("turn_prefix");
  }
  return phases;
}

function coreAssistantMessage(
  model: CoreModel,
  timestamp: number,
  fields: Readonly<{
    text?: string;
    stopReason: CoreAssistantMessage["stopReason"];
    errorMessage?: string;
  }>,
): CoreAssistantMessage {
  return {
    role: "assistant",
    content:
      fields.text === undefined ? [] : [{ type: "text", text: fields.text }],
    api: "openai-responses",
    provider: "openai",
    model: model.id,
    usage: NO_USAGE_PLACEHOLDER,
    stopReason: fields.stopReason,
    ...(fields.errorMessage ? { errorMessage: fields.errorMessage } : {}),
    timestamp,
  };
}

function readObservedAt(observedAt: () => string): Readonly<{
  value: string;
  timestamp: number;
}> | null {
  let raw: unknown;
  try {
    raw = observedAt();
  } catch {
    return null;
  }
  const parsed = observedAtSchema.safeParse(raw);
  if (!parsed.success) return null;
  const timestamp = Date.parse(parsed.data);
  return Number.isSafeInteger(timestamp) && timestamp >= 0
    ? { value: parsed.data, timestamp }
    : null;
}

type ProviderFailureOutcome = Extract<
  ConversationProviderOutcome,
  { kind: "failed_known" | "outcome_unknown" | "not_sent" }
>;

function parseProviderFailureOutcome(
  value: unknown,
): ProviderFailureOutcome | null {
  const parsed = conversationProviderOutcomeSchema.safeParse(value);
  if (
    !parsed.success ||
    parsed.data.kind === "reply" ||
    parsed.data.kind === "tool_continuation" ||
    parsed.data.kind === "safety_signal"
  ) {
    return null;
  }

  const failure = parsed.data;
  if (
    (failure.kind === "failed_known" &&
      (failure.observation.sendState !== "sent" ||
        failure.observation.outcome !== "failed_known")) ||
    (failure.kind === "outcome_unknown" &&
      ((failure.observation.sendState !== "sent" &&
        failure.observation.sendState !== "unknown") ||
        failure.observation.outcome !== "outcome_unknown")) ||
    (failure.kind === "not_sent" &&
      (failure.observation.sendState !== "not_sent" ||
        failure.observation.outcome !== "failed_known"))
  ) {
    return null;
  }
  return failure;
}

function failureReason(
  outcome: ProviderFailureOutcome,
): ProviderFailureReason | "provider_outcome_unknown" {
  return outcome.kind === "outcome_unknown"
    ? "provider_outcome_unknown"
    : outcome.reason;
}

function validateObservation(
  value: unknown,
  plan: PlannedCompaction,
  profile: ConversationModelProfile,
  attemptIds: Set<string>,
  lastOrdinal: number,
): AttemptObservation | null {
  const parsed = attemptObservationSchema.safeParse(value);
  if (!parsed.success) return null;
  const observation = parsed.data;
  if (
    observation.operationId !== plan.turn.operationId ||
    observation.snapshotId !== plan.originalInput.snapshotId ||
    observation.purpose !== "compaction" ||
    observation.modelProfileRevision !== profile.revision ||
    attemptIds.has(observation.attemptId) ||
    observation.ordinal <= lastOrdinal
  ) {
    return null;
  }
  return observation;
}

function parseCoreCompactResult(value: unknown): Readonly<{
  ok: true;
  summary: string;
  firstKeptEntryId: string;
  tokensBefore: number;
}> | null {
  if (
    !isRecord(value) ||
    value.ok !== true ||
    !isRecord(value.value) ||
    typeof value.value.summary !== "string" ||
    typeof value.value.firstKeptEntryId !== "string" ||
    !Number.isSafeInteger(value.value.tokensBefore)
  ) {
    return null;
  }
  return {
    ok: true,
    summary: value.value.summary,
    firstKeptEntryId: value.value.firstKeptEntryId,
    tokensBefore: value.value.tokensBefore as number,
  };
}

async function preparePlannedCompaction(
  input: CapturedCompactionInput,
): Promise<PrepareCompactionResult> {
  const plan = input.plan;
  const originalInput = input.originalInput;
  if (!samePlanBinding(plan)) {
    return { status: "stopped", reason: "plan_binding_mismatch" };
  }
  if (isAborted(input.abortSignal)) {
    return { status: "stopped", reason: "cancelled" };
  }

  let projection: Awaited<ReturnType<typeof projectOpenClawSession>>;
  try {
    projection = await projectOpenClawSession({
      checkpoint: originalInput.checkpoint,
      messages: originalInput.messages,
      assembledAt: originalInput.assembledAt,
    });
  } catch {
    return {
      status: "stopped",
      reason: isAborted(input.abortSignal) ? "cancelled" : "core_unavailable",
    };
  }
  if (isAborted(input.abortSignal)) {
    return { status: "stopped", reason: "cancelled" };
  }

  let abi: CoreABI;
  try {
    abi = await loadCoreABI();
  } catch {
    return {
      status: "stopped",
      reason: isAborted(input.abortSignal) ? "cancelled" : "core_unavailable",
    };
  }
  if (isAborted(input.abortSignal)) {
    return { status: "stopped", reason: "cancelled" };
  }

  const settings: CoreSettings = {
    enabled: true,
    reserveTokens: plan.retention.reserveTokens,
    keepRecentTokens: plan.retention.keepRecentTokens,
  };
  let rawPreparation: unknown;
  try {
    rawPreparation = abi.prepareCompaction(
      structuredClone([...projection.entries]),
      structuredClone(settings),
      undefined,
      {
        requestBoundary: {
          entryId: messageEntryId(plan.turn.trigger.source),
          preserve: true,
        },
      },
    );
  } catch {
    return {
      status: "stopped",
      reason: isAborted(input.abortSignal) ? "cancelled" : "core_error",
    };
  }
  if (!isRecord(rawPreparation) || rawPreparation.ok !== true) {
    return { status: "stopped", reason: "core_preparation_invalid" };
  }
  if (!isCorePreparation(rawPreparation.value)) {
    return { status: "stopped", reason: "core_preparation_invalid" };
  }
  const canonicalPreparation = rawPreparation.value;
  if (!preparationMatchesPlan(canonicalPreparation, plan)) {
    return { status: "stopped", reason: "preparation_mismatch" };
  }
  const projectedPreparation = projectSharedSummaryPreparation(
    canonicalPreparation,
    plan,
  );
  if (projectedPreparation === null) {
    return { status: "stopped", reason: "source_mismatch" };
  }
  const preparation = projectedPreparation ?? canonicalPreparation;
  const phases = phaseList(preparation);
  if (phases.length === 0) {
    return { status: "stopped", reason: "phase_missing" };
  }

  return {
    status: "ready",
    value: {
      input,
      plan,
      originalInput,
      abi,
      preparation,
      phases,
      coreModel: makeCoreModel(input.summaryProfile, input.contextWindow),
    },
  };
}

function captureCoreCall(
  model: unknown,
  context: unknown,
  options: unknown,
): CapturedCoreCall {
  const capturedModel = deepFreeze(structuredClone(model));
  const capturedContext = deepFreeze(structuredClone(context));
  let capturedOptions = options;
  if (isRecord(options)) {
    capturedOptions = Object.freeze({
      maxTokens: options.maxTokens,
      signal: options.signal,
      apiKey: options.apiKey,
      headers: options.headers,
    });
  }
  return Object.freeze({
    model: capturedModel,
    context: capturedContext,
    options: capturedOptions,
  });
}

function inspectSummaryInvocation(
  prepared: PreparedCompaction,
  phase: SummaryPhase,
  call: CapturedCoreCall,
): SummaryInvocationResult {
  const { input, plan, preparation, coreModel, abi } = prepared;
  if (!isDeepStrictEqual(call.model, coreModel) || !isRecord(call.options)) {
    return { status: "stopped", reason: "model_or_options_mismatch" };
  }

  const maxOutputTokens = Math.min(
    Math.floor(0.8 * plan.retention.reserveTokens),
    input.summaryProfile.maxOutputTokens,
  );
  if (
    !Number.isSafeInteger(maxOutputTokens) ||
    maxOutputTokens <= 0 ||
    call.options.maxTokens !== maxOutputTokens ||
    call.options.signal !== input.abortSignal ||
    call.options.apiKey !== undefined ||
    call.options.headers !== undefined
  ) {
    return { status: "stopped", reason: "summary_context_mismatch" };
  }

  const expectedMessages =
    phase === "history"
      ? preparation.messagesToSummarize
      : preparation.turnPrefixMessages;
  const instructions =
    phase === "history"
      ? input.promptFormat.historyInstructions
      : input.promptFormat.turnPrefixInstructions;
  const expectedText = expectedSummaryText(
    abi,
    expectedMessages,
    phase,
    phase === "history" ? preparation.previousSummary : undefined,
    instructions,
  );
  const summaryContext = readSummaryContext(call.context);
  if (
    expectedText === null ||
    summaryContext === null ||
    summaryContext.systemPrompt !== SUMMARIZATION_SYSTEM_PROMPT
  ) {
    return { status: "stopped", reason: "source_mismatch" };
  }
  if (summaryContext.serializedText !== expectedText) {
    return { status: "not_complete" };
  }
  return {
    status: "ready",
    value: { summaryContext: call.context, maxOutputTokens },
  };
}

function buildSummaryRequestPreview(
  prepared: PreparedCompaction,
  summaryContext: unknown,
  maxOutputTokens: number,
):
  | Readonly<{
      status: "ready";
      actualPreview: ProviderRequestPreview;
      countProjection: ConversationInputCountProjection;
    }>
  | Readonly<{ status: "stopped"; reason: string }> {
  try {
    const request = buildOpenAISummaryResponseRequest(
      summaryContext,
      prepared.input.summaryProfile,
      maxOutputTokens,
      prepared.originalInput.safetyIdentifier,
    );
    const actualPreview = deepFreeze({
      schemaVersion: "provider_request_preview/1" as const,
      serializedRequest: JSON.stringify(request),
      priorObservations: [],
    });
    return {
      status: "ready",
      actualPreview,
      countProjection: buildSummaryInputCountProjection(actualPreview),
    };
  } catch (error) {
    return {
      status: "stopped",
      reason:
        error instanceof OpenAISummaryWireError ||
        error instanceof ConversationRequestPreflightError
          ? "summary_request_invalid"
          : "core_error",
    };
  }
}

function phaseMessages(
  preparation: CorePreparation,
  phase: SummaryPhase,
): readonly unknown[] {
  return phase === "history"
    ? preparation.messagesToSummarize
    : preparation.turnPrefixMessages;
}

function phasePrompt(
  format: OpenClawCompactionPromptFormat,
  phase: SummaryPhase,
): CoreSummaryPrompt {
  return {
    kind: "custom",
    instructions:
      phase === "history"
        ? format.historyInstructions
        : format.turnPrefixInstructions,
  };
}

function compactionPrompts(
  format: OpenClawCompactionPromptFormat,
): CoreSummaryPrompts {
  return {
    history: phasePrompt(format, "history"),
    turnPrefix: phasePrompt(format, "turn_prefix"),
  };
}

function generateSummaryForPhase(
  prepared: PreparedCompaction,
  phase: SummaryPhase,
  runtime: CoreRuntime,
): Promise<unknown> {
  return prepared.abi.generateSummary(
    phaseMessages(prepared.preparation, phase),
    prepared.coreModel,
    prepared.plan.retention.reserveTokens,
    undefined,
    undefined,
    prepared.input.abortSignal,
    undefined,
    phase === "history" ? prepared.preparation.previousSummary : undefined,
    undefined,
    undefined,
    runtime,
    phasePrompt(prepared.input.promptFormat, phase),
  );
}

async function runPlannedCompaction(
  input: CapturedInput,
): Promise<OpenClawCompactionBridgeResult> {
  const observations: AttemptObservation[] = [];
  const preparedResult = await preparePlannedCompaction(input);
  if (preparedResult.status !== "ready") {
    return stopped(preparedResult.reason, observations);
  }
  const prepared = preparedResult.value;
  const { plan, originalInput, preparation, phases, coreModel } = prepared;
  const abi = prepared.abi;
  const phaseOutputs: Partial<Record<SummaryPhase, string>> = {};
  const attemptIds = new Set<string>();
  let lastOrdinal = 0;
  let nextPhaseIndex = 0;
  let stopReason: string | null = null;

  const completeSimple: CoreRuntime["completeSimple"] = async (
    untrustedModel,
    untrustedContext,
    untrustedOptions,
  ) => {
    const phase = phases[nextPhaseIndex];
    if (phase === undefined || stopReason !== null) {
      stopReason ??= "duplicate_or_unexpected_phase";
      return coreAssistantMessage(coreModel, 0, {
        stopReason: "error",
        errorMessage: "Summary attempt stopped.",
      });
    }
    if (isAborted(input.abortSignal)) {
      stopReason = "cancelled";
      return coreAssistantMessage(coreModel, 0, { stopReason: "aborted" });
    }
    let coreCall: CapturedCoreCall;
    try {
      coreCall = captureCoreCall(
        untrustedModel,
        untrustedContext,
        untrustedOptions,
      );
    } catch {
      stopReason = "core_error";
      return coreAssistantMessage(coreModel, 0, {
        stopReason: "error",
        errorMessage: "Summary attempt stopped.",
      });
    }
    const invocation = inspectSummaryInvocation(prepared, phase, coreCall);
    if (invocation.status !== "ready") {
      stopReason =
        invocation.status === "not_complete"
          ? "source_mismatch"
          : invocation.reason;
      return coreAssistantMessage(coreModel, 0, {
        stopReason: "error",
        errorMessage: "Summary attempt stopped.",
      });
    }
    const { summaryContext, maxOutputTokens } = invocation.value;

    const clockValue = readObservedAt(input.observedAt);
    if (clockValue === null) {
      stopReason = "invalid_clock";
      return coreAssistantMessage(coreModel, 0, {
        stopReason: "error",
        errorMessage: "Summary attempt stopped.",
      });
    }
    const requestPreview = buildSummaryRequestPreview(
      prepared,
      summaryContext,
      maxOutputTokens,
    );
    if (requestPreview.status !== "ready") {
      stopReason = requestPreview.reason;
      return coreAssistantMessage(coreModel, clockValue.timestamp, {
        stopReason: "error",
        errorMessage: "Summary attempt stopped.",
      });
    }
    const { actualPreview, countProjection } = requestPreview;

    const phaseInputData = deepFreeze(
      structuredClone({
        phase,
        source: {
          operationId: plan.turn.operationId,
          snapshotId: originalInput.snapshotId,
        },
        turn: plan.turn,
        scopeBinding: plan.scopeBinding,
        candidate: plan.candidate,
        promptFormatRevision: input.promptFormat.revision,
        summaryContext,
        profile: input.summaryProfile,
        maxOutputTokens,
        safetyIdentifier: originalInput.safetyIdentifier,
        actualPreview,
        countProjection,
      }),
    );
    const attemptInput: OpenClawCompactionAttemptInput = Object.freeze({
      ...phaseInputData,
      observedAt: () => clockValue.value,
      ...(input.abortSignal ? { signal: input.abortSignal } : {}),
    });

    let rawOutcome: unknown;
    try {
      rawOutcome = await input.executeAttempt(attemptInput);
    } catch {
      stopReason = "attempt_host_failed";
      return coreAssistantMessage(coreModel, clockValue.timestamp, {
        stopReason: "error",
        errorMessage: "Summary attempt stopped.",
      });
    }
    let capturedOutcome: unknown;
    try {
      capturedOutcome = structuredClone(rawOutcome);
    } catch {
      stopReason = "attempt_outcome_invalid";
      return coreAssistantMessage(coreModel, clockValue.timestamp, {
        stopReason: "error",
        errorMessage: "Summary attempt stopped.",
      });
    }
    if (
      !isRecord(capturedOutcome) ||
      !attemptKindSchema.safeParse(capturedOutcome.kind).success
    ) {
      stopReason = "attempt_outcome_invalid";
      return coreAssistantMessage(coreModel, clockValue.timestamp, {
        stopReason: "error",
        errorMessage: "Summary attempt stopped.",
      });
    }
    const observed = validateObservation(
      capturedOutcome.observation,
      plan,
      input.summaryProfile,
      attemptIds,
      lastOrdinal,
    );
    if (observed === null) {
      stopReason = "attempt_outcome_invalid";
      return coreAssistantMessage(coreModel, clockValue.timestamp, {
        stopReason: "error",
        errorMessage: "Summary attempt stopped.",
      });
    }
    attemptIds.add(observed.attemptId);
    lastOrdinal = observed.ordinal;
    observations.push(observed);

    if (capturedOutcome.kind !== "summary") {
      const providerFailure = parseProviderFailureOutcome(capturedOutcome);
      if (providerFailure === null) {
        stopReason = "attempt_outcome_invalid";
        return coreAssistantMessage(coreModel, clockValue.timestamp, {
          stopReason: "error",
          errorMessage: "Summary attempt stopped.",
        });
      }
      stopReason = failureReason(providerFailure);
      return coreAssistantMessage(coreModel, clockValue.timestamp, {
        stopReason:
          isAborted(input.abortSignal) ||
          providerFailure.reason === "provider_abort"
            ? "aborted"
            : "error",
        ...(isAborted(input.abortSignal) ||
        providerFailure.reason === "provider_abort"
          ? {}
          : { errorMessage: "Summary attempt stopped." }),
      });
    }
    if (
      typeof capturedOutcome.text !== "string" ||
      capturedOutcome.text.trim().length === 0
    ) {
      stopReason = "attempt_outcome_invalid";
      return coreAssistantMessage(coreModel, clockValue.timestamp, {
        stopReason: "error",
        errorMessage: "Summary attempt stopped.",
      });
    }
    if (observed.outcome !== "completed" || observed.sendState !== "sent") {
      stopReason = "summary_observation_not_completed";
      return coreAssistantMessage(coreModel, clockValue.timestamp, {
        stopReason: "error",
        errorMessage: "Summary attempt stopped.",
      });
    }
    if (isAborted(input.abortSignal)) {
      stopReason = "cancelled";
      return coreAssistantMessage(coreModel, clockValue.timestamp, {
        stopReason: "aborted",
      });
    }

    phaseOutputs[phase] = capturedOutcome.text;
    nextPhaseIndex += 1;
    return coreAssistantMessage(coreModel, clockValue.timestamp, {
      text: capturedOutcome.text,
      stopReason: "stop",
    });
  };

  let rawCompactResult: unknown;
  try {
    rawCompactResult = await abi.compact(
      preparation,
      coreModel,
      undefined,
      undefined,
      undefined,
      input.abortSignal,
      undefined,
      undefined,
      { completeSimple },
      compactionPrompts(input.promptFormat),
    );
  } catch {
    return stopped(
      stopReason ?? (isAborted(input.abortSignal) ? "cancelled" : "core_error"),
      observations,
    );
  }
  if (stopReason !== null) return stopped(stopReason, observations);
  if (isAborted(input.abortSignal)) return stopped("cancelled", observations);
  if (nextPhaseIndex !== phases.length) {
    return stopped("phase_missing", observations);
  }
  const compactResult = parseCoreCompactResult(rawCompactResult);
  if (compactResult === null) return stopped("core_error", observations);
  if (
    compactResult.firstKeptEntryId !== plan.firstKeptEntryId ||
    compactResult.tokensBefore !== plan.tokensBeforeEstimate
  ) {
    return stopped("source_mismatch", observations);
  }

  const expectedFinalSummary = composeOpenClawCompactionSummary(
    preparation.previousSummary ?? null,
    phaseOutputs,
  );
  if (compactResult.summary !== expectedFinalSummary) {
    return stopped("summary_mismatch", observations);
  }
  return deepFreeze({
    status: "generated" as const,
    summary: compactResult.summary,
    firstKeptEntryId: compactResult.firstKeptEntryId,
    candidate: structuredClone(plan.candidate),
    observations: [...observations],
  });
}

export async function runOpenClawCompaction(
  untrustedInput: RunOpenClawCompactionInput,
): Promise<OpenClawCompactionBridgeResult> {
  let captured: CapturedInput | null;
  try {
    captured = captureInput(untrustedInput);
  } catch {
    return stopped("invalid_input", []);
  }
  if (captured === null) {
    if (untrustedInput.plan.status === "not_applicable") {
      return stopped("not_applicable", []);
    }
    if (untrustedInput.plan.status === "blocked") {
      return stopped(untrustedInput.plan.reason, []);
    }
    return stopped("invalid_input", []);
  }
  if (isAborted(captured.abortSignal)) return stopped("cancelled", []);
  return runPlannedCompaction(captured);
}

export async function previewOpenClawCompaction(
  untrustedInput: PreviewOpenClawCompactionInput,
): Promise<OpenClawCompactionPreviewResult> {
  let captured: CapturedCompactionInput | null;
  try {
    captured = captureCompactionInput(untrustedInput);
  } catch {
    return stoppedPreview("invalid_input");
  }
  if (captured === null) {
    const plan = isRecord(untrustedInput) ? untrustedInput.plan : undefined;
    if (isRecord(plan)) return stoppedPreview(nonPlannedPreviewReason(plan));
    return stoppedPreview("invalid_input");
  }
  if (isAborted(captured.abortSignal)) return stoppedPreview("cancelled");

  const preparedResult = await preparePlannedCompaction(captured);
  if (preparedResult.status !== "ready") {
    return stoppedPreview(preparedResult.reason);
  }
  const prepared = preparedResult.value;
  const previews: OpenClawCompactionPreviewPhase[] = [];

  for (const phase of prepared.phases) {
    if (isAborted(captured.abortSignal)) return stoppedPreview("cancelled");

    const sentinel = Object.freeze({
      kind: "openclaw_compaction_preview_capture",
    });
    let callbackCount = 0;
    let callbackFailure: string | null = null;
    let capturedCall: CapturedCoreCall | null = null;
    const runtime: CoreRuntime = {
      completeSimple: async (model, context, options) => {
        callbackCount += 1;
        if (callbackCount !== 1) {
          callbackFailure = "duplicate_or_unexpected_phase";
          throw sentinel;
        }
        if (isAborted(captured.abortSignal)) {
          callbackFailure = "cancelled";
          throw sentinel;
        }
        try {
          capturedCall = captureCoreCall(model, context, options);
        } catch {
          callbackFailure = "core_error";
        }
        throw sentinel;
      },
    };

    let sentinelCaught = false;
    try {
      await generateSummaryForPhase(prepared, phase, runtime);
    } catch (error) {
      if (error === sentinel) {
        sentinelCaught = true;
      } else {
        return stoppedPreview(
          isAborted(captured.abortSignal) ? "cancelled" : "core_error",
        );
      }
    }
    if (isAborted(captured.abortSignal)) return stoppedPreview("cancelled");
    if (callbackFailure !== null) return stoppedPreview(callbackFailure);
    if (!sentinelCaught || callbackCount !== 1 || capturedCall === null) {
      return stoppedPreview("core_error");
    }

    const invocation = inspectSummaryInvocation(prepared, phase, capturedCall);
    if (invocation.status === "not_complete") {
      return deepFreeze({
        status: "not_complete" as const,
        phase,
        reason: "source_not_preserved" as const,
      });
    }
    if (invocation.status !== "ready") {
      return stoppedPreview(invocation.reason);
    }
    const requestPreview = buildSummaryRequestPreview(
      prepared,
      invocation.value.summaryContext,
      invocation.value.maxOutputTokens,
    );
    if (requestPreview.status !== "ready") {
      return stoppedPreview(requestPreview.reason);
    }
    previews.push(
      deepFreeze({
        phase,
        actualPreview: requestPreview.actualPreview,
        countProjection: requestPreview.countProjection,
        maxOutputTokens: invocation.value.maxOutputTokens,
      }),
    );
  }

  return deepFreeze({ status: "ready" as const, phases: previews });
}
