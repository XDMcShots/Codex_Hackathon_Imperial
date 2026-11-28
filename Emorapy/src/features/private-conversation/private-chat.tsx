"use client";

import {
  ClockCounterClockwise,
  Feather,
  Info,
  SidebarSimpleIcon,
  Sparkle,
} from "@phosphor-icons/react";
import Link from "next/link";
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { focusAuthenticatedPage } from "@/features/session/focus-authenticated-page";

import { companionLabel } from "@/features/ai-naming/ai-names";
import { PersonalReplyAvatar } from "@/features/avatar-playback/personal-reply-avatar";
import { PersonalReplySimulation } from "@/features/avatar-playback/personal-reply-simulation";
import { ConversationDrawer } from "@/features/chats/conversation-drawer";
import { ConversationList } from "@/features/chats/conversation-list";
import { CompanionAvatar } from "@/features/companion/companion-avatar";
import { MentalSupportTools } from "@/features/mental-support/tools";
import {
  useConversationSessionDenial,
  usePrivateConversationStopped,
} from "@/features/chats/conversation-workspace";
import { MessageTime } from "@/features/time/viewer-time";
import {
  useAutoGrowChatInput,
  useChatTranscript,
} from "@/features/chats/use-chat-viewport";
import chatStyles from "@/features/chats/chats.module.css";
import type { CompanionPet } from "@/shared/contracts/companion";
import type { ConversationIndex } from "@/shared/contracts/conversation-index";
import { personalChatPromptParagraphSeparator } from "@/shared/contracts/personal-chat-module";
import { personalTodoSuggestionRequest } from "@/shared/contracts/personal-chat-todo";

import { AiProcessingNotice } from "@/features/ai-processing/ai-processing-notice";
import type {
  PrivateMessageReadModel,
  PrivateThreadListReadModel,
  PrivateThreadReadModel,
} from "@/shared/contracts/private-conversation";
import {
  isAmbiguousPrivateConversationFailure,
  privateCurrentSegmentOnlyEffectPreviewVersion,
  privateFutureUseWithdrawalEffectPreviewVersion,
  privateResetContinuityPreviewVersion,
} from "@/shared/contracts/private-conversation";
import type { ModelProcessingProvider } from "@/shared/contracts/model-processing";

import {
  PersonalChatHistory,
  PrivateAiActivity,
  PrivateConversationHistory,
} from "./private-conversation-history";
import {
  clearCarriedPrivateDraft,
  peekCarriedPrivateDraft,
} from "./carried-draft";
import styles from "./private-conversation.module.css";
import {
  PrivateReadUnauthenticatedError,
  usePrivateConversationReadback,
} from "./use-private-conversation-readback";
import { usePrivateNavigationProtection } from "./use-private-navigation-protection";
import {
  applyReflectionReadback,
  checkPrivateReflectionMessages,
  createActorBoundReflectionRequest,
  clearReflectionHistory,
  isPrivateThreadReadModel,
  restorePrivateReflectionRange,
} from "./private-reflection-pagination";
import {
  currentPrivateConversationRun,
  classifyReflectionOutcome,
  matchesPrivateRunConflict,
  readPrivateRunFailure,
  privateRunHoldReason,
  privateRunReceiptId,
  reflectionHttpFailureIsUnconfirmed,
  selectPrivateRunKey,
  type PrivateRunConflict,
  type PrivateRunKeyBinding,
} from "./private-run-conflict";
import { requestPrivateCommand } from "./private-run-request";
import { PersonalChatInterview } from "./personal-chat-interview";
import { PersonalChatModuleView } from "./personal-chat-module";
import {
  currentPersonalSafetySupportRun,
  PersonalSafetySupport,
} from "./personal-safety-support";
import { PersonalChatTodo } from "./personal-chat-todo";
import { PrivateDictation } from "./private-dictation";

type CommandEnvelope<T> = Readonly<{ data: T }>;
type ErrorEnvelope = Readonly<{ error?: Readonly<{ message?: string }> }>;
const maxPrivateMessageLength = 4_000;

type FrozenPrivateMessage = Readonly<{
  actor: string;
  threadId: string;
  expectedVersion: number;
  body: string;
  revision: number | null;
  carriedFromHome: boolean;
  avatarSendSequence?: number;
}>;
type WithdrawalCommandData = Readonly<{
  thread: PrivateThreadReadModel;
  dependencyClosure: Readonly<{
    dependentRunCount: number;
    dependentOutputCount: number;
  }>;
}>;

type Props = Readonly<{
  conversationIndex?: ConversationIndex;
  personal?: boolean;
  inlineSupportModules?: boolean;
  companionPet?: CompanionPet;
  principal: Readonly<{ id: string; displayName: string }>;
  initialThread: PrivateThreadReadModel | null;
  initialThreadList: PrivateThreadListReadModel;
  modelProvider: ModelProcessingProvider;
  canStopPrivateRun?: boolean;
  personalAvatarMode?: "live" | "live-openai" | "simulation";
  dictationEnabled?: boolean;
}>;

type PrivateStopRequestBinding = Readonly<{
  actor: string;
  threadId: string;
  runId: string;
  sourceMessageId: string;
  key: string;
}>;

type PrivateStopAcknowledgment =
  | Readonly<{ kind: "stopped"; thread: PrivateThreadReadModel }>
  | Readonly<{ kind: "published"; outputMessageId: string }>;

function operationKey(prefix: string) {
  return `${prefix}_${crypto.randomUUID()}`;
}

function privateStopAcknowledgment(
  value: unknown,
  expected: Readonly<{
    threadId: string;
    runId: string;
    sourceMessageId: string;
  }>,
): PrivateStopAcknowledgment | null {
  if (!value || typeof value !== "object" || !("data" in value)) return null;
  const data = value.data;
  if (!data || typeof data !== "object") return null;
  const fields = data as Record<string, unknown>;
  if (
    fields.status === "published" &&
    fields.threadId === expected.threadId &&
    fields.runId === expected.runId &&
    fields.sourceMessageId === expected.sourceMessageId &&
    typeof fields.outputMessageId === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      fields.outputMessageId,
    )
  ) {
    return { kind: "published", outputMessageId: fields.outputMessageId };
  }
  const stoppedRun =
    "stoppedRun" in fields &&
    fields.stoppedRun &&
    typeof fields.stoppedRun === "object"
      ? (fields.stoppedRun as Record<string, unknown>)
      : null;
  const stoppedThread =
    "thread" in fields && isPrivateThreadReadModel(fields.thread)
      ? fields.thread
      : null;
  if (
    stoppedRun?.threadId !== expected.threadId ||
    stoppedRun.runId !== expected.runId ||
    stoppedRun.sourceMessageId !== expected.sourceMessageId ||
    !stoppedThread ||
    stoppedThread.id !== expected.threadId ||
    !("receipt" in value)
  ) {
    return null;
  }
  const receipt = value.receipt;
  if (!receipt || typeof receipt !== "object") return null;
  const receiptFields = receipt as Record<string, unknown>;
  return receiptFields.commandType === "private_conversation.stop" &&
    receiptFields.targetId === expected.threadId &&
    Number.isSafeInteger(receiptFields.resultingVersion) &&
    Number(receiptFields.resultingVersion) > 0 &&
    Number(receiptFields.resultingVersion) <= stoppedThread.version &&
    typeof receiptFields.operationId === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      receiptFields.operationId,
    ) &&
    (receiptFields.idempotencyStatus === "created" ||
      receiptFields.idempotencyStatus === "replayed") &&
    typeof receiptFields.committedAt === "string" &&
    !Number.isNaN(Date.parse(receiptFields.committedAt))
    ? { kind: "stopped", thread: stoppedThread }
    : null;
}

async function withinPrivateMessageDeadline<T>(work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error("Message outcome unconfirmed.")),
          10_000,
        );
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function isPrivateMessageAcknowledgment(
  value: unknown,
  threadId: string,
  expectedVersion: number,
): value is Readonly<{
  data: Readonly<{ thread: PrivateThreadReadModel; messageId: string }>;
  receipt: Readonly<{ resultingVersion: number }>;
}> {
  if (
    !value ||
    typeof value !== "object" ||
    !("data" in value) ||
    !("receipt" in value)
  )
    return false;
  const { data, receipt } = value;
  if (
    !data ||
    typeof data !== "object" ||
    !receipt ||
    typeof receipt !== "object"
  )
    return false;
  const fields = data as Record<string, unknown>;
  const result = receipt as Record<string, unknown>;
  const uuid =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  return (
    isPrivateThreadReadModel(fields.thread) &&
    fields.thread.id === threadId &&
    fields.thread.status === "active" &&
    typeof fields.messageId === "string" &&
    uuid.test(fields.messageId) &&
    result.commandType === "private_message.create" &&
    result.operationId === fields.messageId &&
    result.targetId === fields.messageId &&
    (result.idempotencyStatus === "created" ||
      result.idempotencyStatus === "replayed") &&
    Number.isSafeInteger(result.resultingVersion) &&
    result.resultingVersion === fields.thread.version &&
    fields.thread.version > expectedVersion &&
    typeof result.committedAt === "string" &&
    !Number.isNaN(Date.parse(result.committedAt))
  );
}

function reflectionHoldKey(
  principalId: string,
  threadId: string,
  sourceMessageId: string,
) {
  return JSON.stringify([principalId, threadId, sourceMessageId]);
}

async function errorMessage(response: Response) {
  const payload = (await response.json().catch(() => ({}))) as ErrorEnvelope;
  return payload.error?.message ?? "The private action could not be completed.";
}

function isDailyThreadAcknowledgment(
  value: unknown,
): value is CommandEnvelope<PrivateThreadReadModel> {
  if (
    !value ||
    typeof value !== "object" ||
    !("data" in value) ||
    !("receipt" in value)
  )
    return false;
  const { data, receipt } = value;
  if (
    !isPrivateThreadReadModel(data) ||
    !receipt ||
    typeof receipt !== "object"
  )
    return false;
  const fields = receipt as Record<string, unknown>;
  const uuid =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  return (
    uuid.test(data.id) &&
    data.status === "active" &&
    data.version >= 1 &&
    fields.commandType === "private_thread.create" &&
    fields.operationId === data.id &&
    fields.targetId === data.id &&
    fields.resultingVersion === data.version &&
    (fields.idempotencyStatus === "created" ||
      fields.idempotencyStatus === "replayed") &&
    typeof fields.committedAt === "string" &&
    !Number.isNaN(Date.parse(fields.committedAt))
  );
}

function isUsableInitialThreadList(
  value: unknown,
  expected: PrivateThreadReadModel,
) {
  if (
    !value ||
    typeof value !== "object" ||
    !("threads" in value) ||
    !("olderCursor" in value)
  )
    return false;
  if (
    !Array.isArray(value.threads) ||
    !(
      value.olderCursor === null ||
      (typeof value.olderCursor === "string" && value.olderCursor.length > 0)
    )
  )
    return false;
  const uuid =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  const valid = value.threads.every((item: unknown) => {
    if (!item || typeof item !== "object") return false;
    const thread = item as Record<string, unknown>;
    return (
      typeof thread.id === "string" &&
      uuid.test(thread.id) &&
      thread.purpose === "daily_reflection" &&
      (thread.status === "active" || thread.status === "archived") &&
      Number.isSafeInteger(thread.version) &&
      Number(thread.version) > 0 &&
      typeof thread.createdAt === "string" &&
      !Number.isNaN(Date.parse(thread.createdAt)) &&
      typeof thread.updatedAt === "string" &&
      !Number.isNaN(Date.parse(thread.updatedAt)) &&
      (thread.id !== expected.id ||
        (thread.status === "active" && thread.version === expected.version))
    );
  });
  if (!valid) return false;
  const threads = value.threads as PrivateThreadListReadModel["threads"];
  if (
    threads.some((item) => item.status === "active" && item.id !== expected.id)
  )
    return false;
  const matches = threads.filter((item) => item.id === expected.id);
  return (
    matches.length === 1 || (matches.length === 0 && value.olderCursor !== null)
  );
}

function isNewConversationAcknowledgment(
  value: unknown,
  previousThreadId: string,
): value is CommandEnvelope<PrivateThreadReadModel> {
  if (
    !value ||
    typeof value !== "object" ||
    !("data" in value) ||
    !("receipt" in value)
  )
    return false;
  const data = value.data;
  const receipt = value.receipt;
  if (
    !isPrivateThreadReadModel(data) ||
    !receipt ||
    typeof receipt !== "object"
  )
    return false;
  const fields = receipt as Record<string, unknown>;
  const uuid =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  return (
    uuid.test(data.id) &&
    data.id !== previousThreadId &&
    data.status === "active" &&
    data.version >= 1 &&
    data.continuityEpoch >= 1 &&
    data.eligibilityEpoch >= 1 &&
    data.contextModeVersion >= 1 &&
    uuid.test(data.currentContextSegmentId) &&
    fields.commandType === "private_thread.new_conversation" &&
    fields.targetId === data.id &&
    fields.resultingVersion === 1 &&
    typeof fields.operationId === "string" &&
    uuid.test(fields.operationId) &&
    (fields.idempotencyStatus === "created" ||
      fields.idempotencyStatus === "replayed") &&
    typeof fields.committedAt === "string" &&
    !Number.isNaN(Date.parse(fields.committedAt))
  );
}

function isArchiveAcknowledgment(
  value: unknown,
  threadId: string,
  expectedVersion: number,
): value is CommandEnvelope<PrivateThreadReadModel> {
  if (
    !value ||
    typeof value !== "object" ||
    !("data" in value) ||
    !("receipt" in value)
  )
    return false;
  const { data, receipt } = value;
  if (
    !isPrivateThreadReadModel(data) ||
    !receipt ||
    typeof receipt !== "object"
  )
    return false;
  const fields = receipt as Record<string, unknown>;
  const uuid =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  return (
    data.id === threadId &&
    data.status === "archived" &&
    uuid.test(data.currentContextSegmentId) &&
    data.continuityEpoch >= 1 &&
    data.eligibilityEpoch >= 1 &&
    data.contextModeVersion >= 1 &&
    data.version === expectedVersion + 1 &&
    fields.commandType === "private_thread.archive" &&
    fields.targetId === threadId &&
    fields.resultingVersion === data.version &&
    typeof fields.operationId === "string" &&
    uuid.test(fields.operationId) &&
    (fields.idempotencyStatus === "created" ||
      fields.idempotencyStatus === "replayed") &&
    typeof fields.committedAt === "string" &&
    !Number.isNaN(Date.parse(fields.committedAt))
  );
}

function isCurrentSegmentOnlyAcknowledgment(
  value: unknown,
  previous: PrivateThreadReadModel,
): value is CommandEnvelope<PrivateThreadReadModel> {
  if (
    !value ||
    typeof value !== "object" ||
    !("data" in value) ||
    !("receipt" in value)
  )
    return false;
  const { data, receipt } = value;
  if (
    !isPrivateThreadReadModel(data) ||
    !receipt ||
    typeof receipt !== "object"
  )
    return false;
  const fields = receipt as Record<string, unknown>;
  const uuid =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  return (
    data.id === previous.id &&
    data.status === "active" &&
    data.contextMode === "current_segment_only" &&
    uuid.test(data.currentContextSegmentId) &&
    data.currentContextSegmentId !== previous.currentContextSegmentId &&
    data.version === previous.version + 1 &&
    data.contextModeVersion === previous.contextModeVersion + 1 &&
    data.continuityEpoch === previous.continuityEpoch + 1 &&
    data.eligibilityEpoch === previous.eligibilityEpoch + 1 &&
    fields.commandType === "private_thread.enter_current_segment_only" &&
    fields.targetId === previous.id &&
    fields.resultingVersion === data.version &&
    typeof fields.operationId === "string" &&
    uuid.test(fields.operationId) &&
    (fields.idempotencyStatus === "created" ||
      fields.idempotencyStatus === "replayed") &&
    typeof fields.committedAt === "string" &&
    !Number.isNaN(Date.parse(fields.committedAt))
  );
}

function isContinuityAcknowledgment(
  value: unknown,
  previous: PrivateThreadReadModel,
  command: "reset" | "reopen",
): value is CommandEnvelope<PrivateThreadReadModel> {
  if (
    !value ||
    typeof value !== "object" ||
    !("data" in value) ||
    !("receipt" in value)
  )
    return false;
  const { data, receipt } = value;
  if (
    !isPrivateThreadReadModel(data) ||
    !receipt ||
    typeof receipt !== "object"
  )
    return false;
  const fields = receipt as Record<string, unknown>;
  const uuid =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  return (
    data.id === previous.id &&
    data.status === "active" &&
    data.version === previous.version + 1 &&
    data.continuityEpoch === previous.continuityEpoch + 1 &&
    data.eligibilityEpoch === previous.eligibilityEpoch + 1 &&
    data.contextMode === previous.contextMode &&
    data.contextModeVersion === previous.contextModeVersion &&
    uuid.test(data.currentContextSegmentId) &&
    data.currentContextSegmentId !== previous.currentContextSegmentId &&
    fields.commandType ===
      (command === "reset"
        ? "private_thread.reset_continuity"
        : "private_thread.reopen") &&
    fields.targetId === previous.id &&
    fields.resultingVersion === data.version &&
    typeof fields.operationId === "string" &&
    uuid.test(fields.operationId) &&
    (fields.idempotencyStatus === "created" ||
      fields.idempotencyStatus === "replayed") &&
    typeof fields.committedAt === "string" &&
    !Number.isNaN(Date.parse(fields.committedAt))
  );
}

function isWithdrawalAcknowledgment(
  value: unknown,
  previous: PrivateThreadReadModel,
  source: PrivateMessageReadModel,
): value is CommandEnvelope<WithdrawalCommandData> {
  if (
    !value ||
    typeof value !== "object" ||
    !("data" in value) ||
    !("receipt" in value)
  )
    return false;
  const { data, receipt } = value;
  if (
    !data ||
    typeof data !== "object" ||
    !("thread" in data) ||
    !("dependencyClosure" in data) ||
    !isPrivateThreadReadModel(data.thread) ||
    !data.dependencyClosure ||
    typeof data.dependencyClosure !== "object" ||
    !receipt ||
    typeof receipt !== "object"
  )
    return false;
  const current = data.thread;
  const closure = data.dependencyClosure as Record<string, unknown>;
  const fields = receipt as Record<string, unknown>;
  const matches = current.messages.filter(
    (message) => message.id === source.id,
  );
  const target = matches[0];
  const uuid =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  return (
    current.id === previous.id &&
    current.status === previous.status &&
    current.version === previous.version &&
    current.continuityEpoch === previous.continuityEpoch &&
    current.eligibilityEpoch === previous.eligibilityEpoch + 1 &&
    current.currentContextSegmentId === previous.currentContextSegmentId &&
    current.contextMode === previous.contextMode &&
    current.contextModeVersion === previous.contextModeVersion &&
    matches.length === 1 &&
    target !== undefined &&
    target.version === source.version &&
    target.authorType === source.authorType &&
    target.content === source.content &&
    target.futureModelUseState === "withdrawn" &&
    target.futureModelUseVersion === source.futureModelUseVersion + 1 &&
    !target.canStructure &&
    !target.canWithdrawFutureUse &&
    Number.isSafeInteger(closure.dependentRunCount) &&
    Number(closure.dependentRunCount) >= 0 &&
    Number.isSafeInteger(closure.dependentOutputCount) &&
    Number(closure.dependentOutputCount) >= 0 &&
    fields.commandType === "private_message.withdraw_future_use" &&
    fields.targetId === source.id &&
    fields.resultingVersion === source.futureModelUseVersion + 1 &&
    typeof fields.operationId === "string" &&
    uuid.test(fields.operationId) &&
    (fields.idempotencyStatus === "created" ||
      fields.idempotencyStatus === "replayed") &&
    typeof fields.committedAt === "string" &&
    !Number.isNaN(Date.parse(fields.committedAt))
  );
}

export function PrivateChat({
  inlineSupportModules = false,
  conversationIndex,
  personal = false,
  companionPet = "cat",
  principal,
  initialThread,
  initialThreadList,
  modelProvider,
  canStopPrivateRun = false,
  personalAvatarMode,
  dictationEnabled = false,
}: Props) {
  const denySession = useConversationSessionDenial();
  const isPrivateStopped = usePrivateConversationStopped();
  const personalToolsId = useId();
  const [personalToolsOpen, setPersonalToolsOpen] = useState(true);
  const mountedPrivateChat = useRef(true);
  useEffect(() => {
    mountedPrivateChat.current = true;
    return () => {
      mountedPrivateChat.current = false;
    };
  }, []);
  function isPrivateViewCurrent() {
    return mountedPrivateChat.current && !isPrivateStopped?.();
  }
  const [deniedPrivateThread, setDeniedPrivateThread] = useState<Readonly<{
    thread: PrivateThreadReadModel | null;
    status: 401 | 403 | 404 | null;
  }> | null>(null);
  function denyPrivateSession(snapshot: PrivateThreadReadModel | null) {
    if (!mountedPrivateChat.current) return;
    if (denySession) denySession();
    else setDeniedPrivateThread({ thread: snapshot, status: 401 });
  }
  const {
    activeThread,
    clearReadError,
    loadMoreThreads,
    loadOlderMessages,
    loadRunHistory,
    openThread,
    readError,
    readStatus,
    refreshThreadList,
    runHistory,
    setRunHistory,
    setThread,
    thread,
    threadList,
  } = usePrivateConversationReadback(
    initialThread,
    initialThreadList,
    denyPrivateSession,
    principal.id,
  );
  // UX-010C: text carried from the Home launcher arrives as unsent text.
  const [carriedText] = useState(() => peekCarriedPrivateDraft(principal.id));
  const [draft, setDraft] = useState(carriedText ?? "");
  const currentDraft = useRef(draft);
  const avatarEnabled =
    personal &&
    (personalAvatarMode === "live" || personalAvatarMode === "live-openai");
  const avatarSendSequence = useRef(0);
  const [firstAvatarThreadScope, setFirstAvatarThreadScope] = useState<string>();
  const [avatarPublication, setAvatarPublication] = useState<Readonly<{
    sendSequence: number;
    threadId: string;
    threadVersion: number;
    messageId: string;
    messageVersion: number;
  }>>();
  const [suggestedChatPrompt, setSuggestedChatPrompt] = useState<string | null>(
    null,
  );
  const draftWithChatPrompt =
    suggestedChatPrompt !== null && draft
      ? `${draft}${personalChatPromptParagraphSeparator}${suggestedChatPrompt}`
      : suggestedChatPrompt;
  const [unconfirmedMessage, setUnconfirmedMessage] = useState(false);
  const [messageVersionRejected, setMessageVersionRejected] = useState(false);
  const [threadCreationHold, setThreadCreationHold] = useState<Readonly<{
    stage: "create" | "history";
    originalText: string;
  }> | null>(null);
  const threadCreationHoldRef = useRef<"create" | "history" | null>(null);
  const messageRequest = useRef<FrozenPrivateMessage | null>(null);
  const messageRequestInFlight = useRef(false);
  const messageFlowSequence = useRef(0);
  const currentActor = useRef(principal.id);
  const currentThread = useRef(thread);
  useLayoutEffect(() => {
    currentActor.current = principal.id;
    currentThread.current = thread;
  }, [principal.id, thread]);
  const draftRevision = useRef(0);
  const [carriedFromHome, setCarriedFromHome] = useState(carriedText !== null);
  const [unknownPrivateAction, setUnknownPrivateAction] = useState<
    | "new_conversation"
    | "archive"
    | "current_segment_only"
    | "reset"
    | "reopen"
    | "withdrawal"
    | null
  >(null);
  const newConversationUnknownRef = useRef(false);
  const archiveUnknownRef = useRef(false);
  const currentSegmentUnknownRef = useRef(false);
  const continuityUnknownRef = useRef(false);
  const withdrawalUnknownRef = useRef(false);
  const sourceSensitiveRequest = useRef(false);
  const withdrawalRequest = useRef<Readonly<{
    actor: string;
    threadId: string;
    messageId: string;
    key: string;
    body: string;
  }> | null>(null);
  const continuityRequest = useRef<Readonly<{
    actor: string;
    threadId: string;
    key: string;
    body: string;
  }> | null>(null);
  function isPrivateMutationBlocked() {
    return (
      continuityUnknownRef.current ||
      continuityRequest.current !== null ||
      withdrawalUnknownRef.current ||
      withdrawalRequest.current !== null ||
      threadCreationHoldRef.current !== null ||
      messageRequest.current !== null
    );
  }
  const newConversationRequest = useRef<Readonly<{
    key: string;
    body: string;
  }> | null>(null);
  const archiveRequest = useRef<Readonly<{ key: string; body: string }> | null>(
    null,
  );
  const currentSegmentRequest = useRef<Readonly<{
    key: string;
    body: string;
  }> | null>(null);
  const newConversationUnknownHeading = useRef<HTMLHeadingElement>(null);
  const [panel, setPanel] = useState<
    "details" | "activity" | "privacy" | "history" | null
  >(null);
  const [status, setStatus] = useState<
    | "idle"
    | "saving"
    | "reflecting"
    | "stopping_run"
    | "structuring"
    | "checking_reflection"
    | "starting"
    | "archiving"
    | "reopening"
    | "resetting"
    | "restricting"
    | "withdrawing"
  >("idle");
  const [confirmingLifecycle, setConfirmingLifecycle] = useState<
    | "new_conversation"
    | "archive"
    | "reopen"
    | "reset"
    | "current_segment_only"
    | null
  >(null);
  const [confirmingWithdrawal, setConfirmingWithdrawal] =
    useState<PrivateMessageReadModel | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reflectionError, setReflectionError] = useState<Readonly<{
    thread: PrivateThreadReadModel;
    message: string;
  }> | null>(null);
  const [runConflict, setRunConflict] = useState<PrivateRunConflict | null>(
    null,
  );
  const [reflectionHolds, setReflectionHolds] = useState<
    ReadonlyMap<string, "unconfirmed" | "unavailable" | "retryable">
  >(() => new Map());
  const reflectionHoldsRef = useRef(reflectionHolds);
  const reflectionCheckInFlight = useRef(false);
  const [checkingReflectionKey, setCheckingReflectionKey] = useState<
    string | null
  >(null);
  const runRequestSequence = useRef(0);
  const runRequestSourceIdsInFlight = useRef(new Set<string>());
  const stopRequestInFlight = useRef(false);
  const [stoppingRun, setStoppingRun] = useState(false);
  const [stopUnconfirmedRequest, setStopUnconfirmedRequest] =
    useState<PrivateStopRequestBinding | null>(null);
  const threadKey = useRef(operationKey("private_thread"));
  const pendingMessageKey = useRef(operationKey("private_message"));
  const pendingRunKey = useRef<PrivateRunKeyBinding | null>(null);
  const pendingStopRequest = useRef<PrivateStopRequestBinding | null>(null);
  const pendingReflectionKey = useRef<PrivateRunKeyBinding | null>(null);
  const pendingNewConversationKey = useRef(
    operationKey("private_new_conversation"),
  );
  const pendingArchiveKey = useRef(operationKey("private_archive"));
  const pendingReopenKey = useRef(operationKey("private_reopen"));
  const pendingResetKey = useRef(operationKey("private_reset_continuity"));
  const pendingCurrentSegmentOnlyKey = useRef(
    operationKey("private_current_segment_only"),
  );
  const pendingWithdrawalKey = useRef(
    operationKey("private_message_future_use_withdrawal"),
  );
  const newConversationButton = useRef<HTMLButtonElement>(null);
  const confirmNewConversationButton = useRef<HTMLButtonElement>(null);
  const archiveButton = useRef<HTMLButtonElement>(null);
  const confirmArchiveButton = useRef<HTMLButtonElement>(null);
  const reopenButton = useRef<HTMLButtonElement>(null);
  const confirmReopenButton = useRef<HTMLButtonElement>(null);
  const resetButton = useRef<HTMLButtonElement>(null);
  const confirmResetButton = useRef<HTMLButtonElement>(null);
  const currentSegmentOnlyButton = useRef<HTMLButtonElement>(null);
  const confirmCurrentSegmentOnlyButton = useRef<HTMLButtonElement>(null);
  const confirmWithdrawalButton = useRef<HTMLButtonElement>(null);
  const withdrawalButtons = useRef(new Map<string, HTMLButtonElement>());
  const composer = useRef<HTMLTextAreaElement>(null);
  useAutoGrowChatInput(composer, draft);
  const {
    attachTranscript: attachTranscriptRef,
    onScroll: onTranscriptScroll,
    showLatest: showLatestMessages,
    scrollToLatest: scrollToLatestMessage,
    prepareOlderPage: prepareOlderMessagePage,
    cancelOlderPage: cancelOlderMessagePage,
    followOwnSend: followOwnMessage,
  } = useChatTranscript(
    `${thread?.id ?? "empty"}:${thread?.status ?? "empty"}`,
    `${thread?.version ?? 0}:${thread?.messages[0]?.id ?? ""}:${thread?.messages.length ?? 0}`,
  );
  const revealInTranscript = useCallback(
    (element: HTMLElement) => {
      const viewport = element.closest<HTMLElement>(`.${styles.transcript}`);
      if (!viewport) return;
      const sectionTop = element.getBoundingClientRect().top;
      viewport.scrollTop +=
        sectionTop - viewport.getBoundingClientRect().top - 12;
      onTranscriptScroll();
    },
    [onTranscriptScroll],
  );
  const activityTrigger = useRef<HTMLButtonElement>(null);
  const detailsTrigger = useRef<HTMLButtonElement>(null);
  const focusDestination = useRef<"composer" | "heading" | null>(null);
  const detailsReturnFocus = useCallback(
    () =>
      focusDestination.current === "composer"
        ? composer.current
        : focusDestination.current === "heading"
          ? conversationHeading.current
          : detailsTrigger.current,
    [],
  );
  const conversationHeading = useRef<HTMLHeadingElement>(null);
  const initialSelection = useRef(initialThread?.id);
  const confirmLeave = usePrivateNavigationProtection(
    draft,
    status !== "idle" || readStatus !== "idle",
    discardDraft,
    undefined,
    unconfirmedMessage,
    threadCreationHold !== null,
    () => sourceSensitiveRequest.current,
    () => threadCreationHoldRef.current !== null,
    dictationEnabled,
  );

  useEffect(() => {
    clearCarriedPrivateDraft();
    const element = composer.current;
    if (element) {
      element.setSelectionRange(element.value.length, element.value.length);
    }
  }, []);

  useEffect(() => {
    if (unknownPrivateAction) newConversationUnknownHeading.current?.focus();
  }, [unknownPrivateAction]);

  const canStartNewConversation =
    thread?.lifecycleCapabilities.canStartNewConversation;
  useEffect(() => {
    let cancelFocus: (() => void) | undefined;
    function focusNew() {
      cancelFocus?.();
      if (window.location.hash !== "#new-conversation") return;
      if (canStartNewConversation) setPanel("details");
      const target = canStartNewConversation
        ? newConversationButton.current
        : composer.current;
      if (target) cancelFocus = focusAuthenticatedPage(target);
    }
    focusNew();
    window.addEventListener("hashchange", focusNew);
    return () => {
      cancelFocus?.();
      window.removeEventListener("hashchange", focusNew);
    };
  }, [thread?.id, canStartNewConversation]);

  useEffect(() => {
    if (!thread) return;
    const url = new URL(window.location.href);
    if (
      initialSelection.current === thread.id &&
      !url.searchParams.has("thread")
    )
      return;
    url.searchParams.set("thread", thread.id);
    window.history.replaceState(null, "", url);
  }, [thread]);

  function clearErrors() {
    setError(null);
    setReflectionError(null);
    clearReadError();
  }

  function updateDraft(value: string) {
    draftRevision.current += 1;
    currentDraft.current = value;
    setDraft(value);
  }

  function discardDraft() {
    updateDraft("");
    setCarriedFromHome(false);
    setSuggestedChatPrompt(null);
  }

  async function openThreadAndFocus(threadId: string) {
    if (
      isPrivateMutationBlocked() ||
      sourceSensitiveRequest.current ||
      status !== "idle"
    )
      return;
    if (!confirmLeave()) return;
    clearErrors();
    const selected = await openThread(threadId);
    if (!selected) return;
    if (personal) setPanel(null);
    setConfirmingLifecycle(null);
    queueMicrotask(() => conversationHeading.current?.focus());
  }

  function openNewConversationConfirmation() {
    if (
      isPrivateMutationBlocked() ||
      !thread ||
      status !== "idle" ||
      readStatus !== "idle"
    )
      return;
    // Text carried from Home is meant for the new conversation, so it stays.
    if (!(carriedFromHome && draft.trim()) && !confirmLeave()) return;
    clearErrors();
    setConfirmingLifecycle("new_conversation");
    queueMicrotask(() => confirmNewConversationButton.current?.focus());
  }

  function openLifecycleConfirmation(
    command: "archive" | "reopen" | "reset" | "current_segment_only",
  ) {
    if (
      isPrivateMutationBlocked() ||
      !thread ||
      status !== "idle" ||
      readStatus !== "idle"
    )
      return;
    clearErrors();
    setConfirmingLifecycle(command);
    queueMicrotask(() =>
      command === "archive"
        ? confirmArchiveButton.current?.focus()
        : command === "reopen"
          ? confirmReopenButton.current?.focus()
          : command === "reset"
            ? confirmResetButton.current?.focus()
            : confirmCurrentSegmentOnlyButton.current?.focus(),
    );
  }

  function cancelLifecycle() {
    const cancelled = confirmingLifecycle;
    setConfirmingLifecycle(null);
    if (cancelled === "new_conversation") {
      pendingNewConversationKey.current = operationKey(
        "private_new_conversation",
      );
      queueMicrotask(() => newConversationButton.current?.focus());
    } else if (cancelled === "archive") {
      pendingArchiveKey.current = operationKey("private_archive");
      queueMicrotask(() => archiveButton.current?.focus());
    } else if (cancelled === "reopen") {
      pendingReopenKey.current = operationKey("private_reopen");
      queueMicrotask(() => reopenButton.current?.focus());
    } else if (cancelled === "reset") {
      pendingResetKey.current = operationKey("private_reset_continuity");
      queueMicrotask(() => resetButton.current?.focus());
    } else if (cancelled === "current_segment_only") {
      pendingCurrentSegmentOnlyKey.current = operationKey(
        "private_current_segment_only",
      );
      queueMicrotask(() => currentSegmentOnlyButton.current?.focus());
    }
  }

  function openWithdrawalConfirmation(message: PrivateMessageReadModel) {
    if (
      isPrivateMutationBlocked() ||
      !thread ||
      status !== "idle" ||
      readStatus !== "idle"
    )
      return;
    clearErrors();
    setConfirmingWithdrawal(message);
    queueMicrotask(() => confirmWithdrawalButton.current?.focus());
  }

  function cancelWithdrawal() {
    const messageId = confirmingWithdrawal?.id;
    setConfirmingWithdrawal(null);
    pendingWithdrawalKey.current = operationKey(
      "private_message_future_use_withdrawal",
    );
    if (messageId) {
      window.requestAnimationFrame(() => {
        const button = withdrawalButtons.current.get(messageId);
        const menu = button?.closest("details");
        if (menu) menu.open = true;
        button?.focus();
      });
    }
  }

  async function startNewConversation() {
    if (
      !thread ||
      isPrivateMutationBlocked() ||
      archiveUnknownRef.current ||
      currentSegmentUnknownRef.current ||
      status !== "idle" ||
      readStatus !== "idle" ||
      newConversationRequest.current
    )
      return;

    if (!principal.id) {
      denyPrivateSession(thread);
      return;
    }

    const body = JSON.stringify({
      command: "new_conversation",
      expectedActiveThreadId: thread.id,
      expectedActiveThreadVersion: thread.version,
    });
    const operation = { key: pendingNewConversationKey.current, body };
    newConversationRequest.current = operation;
    const holdUnknown = () => {
      newConversationUnknownRef.current = true;
      setUnknownPrivateAction("new_conversation");
    };

    clearErrors();
    setStatus("starting");
    try {
      let response: Response;
      try {
        response = await requestPrivateCommand(
          "/api/private/threads",
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "Idempotency-Key": operation.key,
            },
            body: operation.body,
          },
          principal.id,
        );
      } catch {
        holdUnknown();
        return;
      }
      if (response.status === 401 && denySession) {
        denySession();
        return;
      }
      if (
        response.status === 408 ||
        response.status >= 500 ||
        (response.ok && response.status !== 200)
      ) {
        holdUnknown();
        return;
      }
      if (!response.ok) throw new Error(await errorMessage(response));

      const result: unknown = await response.json().catch(() => null);
      if (!isNewConversationAcknowledgment(result, thread.id)) {
        holdUnknown();
        return;
      }
      setThread(result.data);
      setRunHistory(null);
      if (!carriedFromHome) updateDraft("");
      setConfirmingLifecycle(null);
      focusDestination.current = "composer";
      setPanel(null);
      pendingNewConversationKey.current = operationKey(
        "private_new_conversation",
      );
      try {
        await refreshThreadList(result.data);
      } catch {
        setError(
          "Your new conversation started, but conversation history could not be refreshed.",
        );
      }
      queueMicrotask(() => {
        if (composer.current) focusAuthenticatedPage(composer.current);
      });
    } catch (startError) {
      setError(
        startError instanceof Error
          ? startError.message
          : "The new conversation could not be started.",
      );
    } finally {
      if (!newConversationUnknownRef.current)
        newConversationRequest.current = null;
      setStatus("idle");
    }
  }

  async function applyLifecycleTransition(
    command: "archive" | "reopen" | "reset",
  ) {
    if (
      !thread ||
      isPrivateMutationBlocked() ||
      archiveUnknownRef.current ||
      currentSegmentUnknownRef.current ||
      archiveRequest.current ||
      currentSegmentRequest.current ||
      newConversationRequest.current ||
      status !== "idle" ||
      readStatus !== "idle"
    )
      return;
    if (!principal.id) {
      denyPrivateSession(thread);
      return;
    }

    clearErrors();
    setStatus(
      command === "archive"
        ? "archiving"
        : command === "reopen"
          ? "reopening"
          : "resetting",
    );
    const body = JSON.stringify({
      ...(command === "reset"
        ? {
            effectPreviewVersion: privateResetContinuityPreviewVersion,
            expectedContinuityEpoch: thread.continuityEpoch,
          }
        : {}),
      expectedThreadVersion: thread.version,
      expectedEligibilityEpoch: thread.eligibilityEpoch,
    });
    const key =
      command === "archive"
        ? pendingArchiveKey.current
        : command === "reopen"
          ? pendingReopenKey.current
          : pendingResetKey.current;
    if (command === "archive") archiveRequest.current = { key, body };
    const continuityCommand = command === "reset" || command === "reopen";
    if (continuityCommand)
      continuityRequest.current = {
        actor: principal.id,
        threadId: thread.id,
        key,
        body,
      };
    const holdArchive = () => {
      archiveUnknownRef.current = true;
      setUnknownPrivateAction("archive");
    };
    const holdContinuity = () => {
      continuityUnknownRef.current = true;
      setUnknownPrivateAction(command === "reset" ? "reset" : "reopen");
    };
    const continuityController = continuityCommand
      ? new AbortController()
      : null;
    const continuityDeadline = continuityController
      ? setTimeout(() => continuityController.abort(), 10_000)
      : null;
    try {
      const endpoint = command === "reset" ? "reset-continuity" : command;
      let response: Response;
      try {
        response = await requestPrivateCommand(
          `/api/private/threads/${thread.id}/${endpoint}`,
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "Idempotency-Key": key,
            },
            body,
            ...(continuityController
              ? { signal: continuityController.signal }
              : {}),
          },
          principal.id,
        );
      } catch (error) {
        if (continuityCommand && !isPrivateViewCurrent()) return;
        if (command === "archive") {
          holdArchive();
          return;
        }
        if (continuityCommand) {
          holdContinuity();
          return;
        }
        throw error;
      }
      if (continuityCommand && !isPrivateViewCurrent()) return;
      if (response.status === 401) {
        denyPrivateSession(thread);
        return;
      }
      if (!response.ok) {
        if (response.status === 403) {
          const failure = (await response.json().catch(() => null)) as {
            error?: { code?: string; message?: string };
          } | null;
          if (continuityCommand && !isPrivateViewCurrent()) return;
          if (failure?.error?.code === "forbidden")
            throw new Error(
              failure.error.message ??
                "The private action could not be completed.",
            );
        }
        if (command === "archive") holdArchive();
        else holdContinuity();
        return;
      }
      if (response.status !== 200) {
        if (command === "archive") holdArchive();
        else holdContinuity();
        return;
      }
      const result: unknown = await response.json().catch(() => null);
      if (continuityCommand && !isPrivateViewCurrent()) return;
      if (
        command === "archive" &&
        !isArchiveAcknowledgment(result, thread.id, thread.version)
      ) {
        holdArchive();
        return;
      }
      if (
        continuityCommand &&
        !isContinuityAcknowledgment(
          result,
          thread,
          command === "reset" ? "reset" : "reopen",
        )
      ) {
        holdContinuity();
        return;
      }
      const confirmed = result as CommandEnvelope<PrivateThreadReadModel>;
      setThread(confirmed.data);
      setRunHistory(null);
      setConfirmingLifecycle(null);
      focusDestination.current = command === "archive" ? "heading" : "composer";
      setPanel(null);
      if (command === "archive") {
        pendingArchiveKey.current = operationKey("private_archive");
      } else if (command === "reopen") {
        pendingReopenKey.current = operationKey("private_reopen");
      } else {
        pendingResetKey.current = operationKey("private_reset_continuity");
      }
      try {
        if (continuityCommand) {
          if (continuityDeadline !== null) clearTimeout(continuityDeadline);
          const historyController = new AbortController();
          let historyDeadline: ReturnType<typeof setTimeout> | undefined;
          try {
            await Promise.race([
              refreshThreadList(confirmed.data, {
                signal: historyController.signal,
                isCurrent: isPrivateViewCurrent,
              }),
              new Promise<never>((_, reject) => {
                historyDeadline = setTimeout(() => {
                  historyController.abort();
                  reject(new Error("Private history read timed out."));
                }, 10_000);
              }),
            ]);
          } finally {
            clearTimeout(historyDeadline);
          }
        } else {
          await refreshThreadList(confirmed.data);
        }
      } catch {
        if (!continuityCommand || isPrivateViewCurrent())
          setError(
            `Your conversation was ${command === "archive" ? "archived" : command === "reopen" ? "reopened" : "reset"}, but conversation history could not be refreshed.`,
          );
      }
      queueMicrotask(() => {
        if (continuityCommand && !isPrivateViewCurrent()) return;
        const target =
          command === "archive"
            ? conversationHeading.current
            : composer.current;
        if (target) focusAuthenticatedPage(target);
      });
    } catch (transitionError) {
      if (continuityCommand && !isPrivateViewCurrent()) return;
      setError(
        transitionError instanceof Error
          ? transitionError.message
          : `The conversation could not be ${command === "archive" ? "archived" : command === "reopen" ? "reopened" : "reset"}.`,
      );
    } finally {
      if (continuityDeadline !== null) clearTimeout(continuityDeadline);
      if (command === "archive" && !archiveUnknownRef.current)
        archiveRequest.current = null;
      if (continuityCommand && !continuityUnknownRef.current)
        continuityRequest.current = null;
      if (!continuityCommand || isPrivateViewCurrent()) setStatus("idle");
    }
  }

  async function enterCurrentSegmentOnly() {
    if (
      !thread ||
      isPrivateMutationBlocked() ||
      archiveUnknownRef.current ||
      currentSegmentUnknownRef.current ||
      currentSegmentRequest.current ||
      status !== "idle" ||
      readStatus !== "idle"
    )
      return;
    if (!principal.id) {
      denyPrivateSession(thread);
      return;
    }

    clearErrors();
    setStatus("restricting");
    const operation = {
      key: pendingCurrentSegmentOnlyKey.current,
      body: JSON.stringify({
        effectPreviewVersion: privateCurrentSegmentOnlyEffectPreviewVersion,
        expectedThreadVersion: thread.version,
        expectedContextSegmentId: thread.currentContextSegmentId,
        expectedContinuityEpoch: thread.continuityEpoch,
        expectedEligibilityEpoch: thread.eligibilityEpoch,
        expectedModeVersion: thread.contextModeVersion,
      }),
    };
    currentSegmentRequest.current = operation;
    const holdCurrentSegment = () => {
      currentSegmentUnknownRef.current = true;
      setUnknownPrivateAction("current_segment_only");
    };
    try {
      let response: Response;
      try {
        response = await requestPrivateCommand(
          `/api/private/threads/${thread.id}/context-modes/current-segment-only`,
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "Idempotency-Key": operation.key,
            },
            body: operation.body,
          },
          principal.id,
        );
      } catch {
        holdCurrentSegment();
        return;
      }
      if (response.status === 401) {
        denyPrivateSession(thread);
        return;
      }
      if (!response.ok) {
        if (response.status === 403) {
          const failure = (await response.json().catch(() => null)) as {
            error?: { code?: string; message?: string };
          } | null;
          if (failure?.error?.code === "forbidden")
            throw new Error(
              failure.error.message ??
                "The private action could not be completed.",
            );
        }
        holdCurrentSegment();
        return;
      }
      if (response.status !== 200) {
        holdCurrentSegment();
        return;
      }
      const result: unknown = await response.json().catch(() => null);
      if (!isCurrentSegmentOnlyAcknowledgment(result, thread)) {
        holdCurrentSegment();
        return;
      }
      setThread(result.data);
      setRunHistory(null);
      setConfirmingLifecycle(null);
      focusDestination.current = "composer";
      setPanel(null);
      pendingCurrentSegmentOnlyKey.current = operationKey(
        "private_current_segment_only",
      );
      queueMicrotask(() => {
        if (composer.current) focusAuthenticatedPage(composer.current);
      });
    } catch (transitionError) {
      setError(
        transitionError instanceof Error
          ? transitionError.message
          : "Current Conversation Only could not be enabled.",
      );
    } finally {
      if (!currentSegmentUnknownRef.current)
        currentSegmentRequest.current = null;
      setStatus("idle");
    }
  }

  async function withdrawMessageFutureUse() {
    if (
      !thread ||
      isPrivateMutationBlocked() ||
      archiveUnknownRef.current ||
      currentSegmentUnknownRef.current ||
      archiveRequest.current ||
      currentSegmentRequest.current ||
      newConversationRequest.current ||
      sourceSensitiveRequest.current ||
      !confirmingWithdrawal ||
      status !== "idle" ||
      readStatus !== "idle"
    ) {
      return;
    }
    if (!principal.id) {
      denyPrivateSession(thread);
      return;
    }
    const source = confirmingWithdrawal;
    const operation = {
      actor: principal.id,
      threadId: thread.id,
      messageId: source.id,
      key: pendingWithdrawalKey.current,
      body: JSON.stringify({
        effectPreviewVersion: privateFutureUseWithdrawalEffectPreviewVersion,
        expectedThreadId: thread.id,
        expectedMessageVersion: source.version,
        expectedFutureModelUseState: "eligible",
        expectedFutureModelUseVersion: source.futureModelUseVersion,
        expectedEligibilityEpoch: thread.eligibilityEpoch,
      }),
    };
    withdrawalRequest.current = operation;
    const holdUnknown = () => {
      withdrawalUnknownRef.current = true;
      setUnknownPrivateAction("withdrawal");
    };
    clearErrors();
    setStatus("withdrawing");
    const controller = new AbortController();
    const deadline = setTimeout(() => controller.abort(), 10_000);
    try {
      let response: Response;
      try {
        response = await requestPrivateCommand(
          `/api/private/messages/${operation.messageId}/future-use-withdrawals`,
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "Idempotency-Key": operation.key,
            },
            body: operation.body,
            signal: controller.signal,
          },
          operation.actor,
        );
      } catch {
        if (isPrivateViewCurrent()) holdUnknown();
        return;
      }
      if (!isPrivateViewCurrent()) return;
      if (response.status === 401) {
        denyPrivateSession(thread);
        return;
      }
      if (!response.ok) {
        if (response.status === 403) {
          const failure = (await response.json().catch(() => null)) as {
            error?: { code?: string; message?: string };
          } | null;
          if (!isPrivateViewCurrent()) return;
          if (failure?.error?.code === "forbidden")
            throw new Error(
              failure.error.message ??
                "Future AI use could not be stopped for this message.",
            );
        }
        holdUnknown();
        return;
      }
      if (response.status !== 200) {
        holdUnknown();
        return;
      }
      const result: unknown = await response.json().catch(() => null);
      if (!isPrivateViewCurrent()) return;
      if (!isWithdrawalAcknowledgment(result, thread, source)) {
        holdUnknown();
        return;
      }
      setThread(result.data.thread);
      setRunHistory(null);
      setConfirmingWithdrawal(null);
      pendingWithdrawalKey.current = operationKey(
        "private_message_future_use_withdrawal",
      );
      queueMicrotask(() => {
        if (isPrivateViewCurrent()) conversationHeading.current?.focus();
      });
    } catch (withdrawalError) {
      if (!isPrivateViewCurrent()) return;
      setError(
        withdrawalError instanceof Error
          ? withdrawalError.message
          : "Future AI use could not be stopped for this message.",
      );
    } finally {
      clearTimeout(deadline);
      if (!withdrawalUnknownRef.current) withdrawalRequest.current = null;
      if (isPrivateViewCurrent()) setStatus("idle");
    }
  }

  async function ensureThread(
    originalText: string,
    allowFirstAvatarThread: boolean,
  ) {
    if (!principal.id) {
      denySession?.();
      return null;
    }
    if (thread) {
      return thread;
    }
    const actor = principal.id;
    const sameActor = () => currentActor.current === actor;
    const currentView = () =>
      sameActor() && isPrivateViewCurrent() && currentThread.current === null;
    const denyOriginalWorkspace = () => {
      if (!sameActor()) return;
      if (denySession) denySession();
      else denyPrivateSession(null);
    };
    const hold = (stage: "create" | "history") => {
      if (!currentView()) return;
      threadCreationHoldRef.current = stage;
      setThreadCreationHold({ stage, originalText });
    };
    async function bounded<T>(exchange: Promise<T>): Promise<T> {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        return await Promise.race([
          exchange,
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new Error("deadline")), 10_000);
          }),
        ]);
      } finally {
        clearTimeout(timer);
      }
    }

    let result: CommandEnvelope<PrivateThreadReadModel>;
    try {
      const response = await bounded(
        (async () => {
          const response = await fetch("/api/private/threads", {
            method: "POST",
            headers: {
              "Idempotency-Key": threadKey.current,
              "X-Emorapy-Expected-Principal": actor,
            },
          });
          if (response.status === 401 || response.redirected) {
            denyOriginalWorkspace();
            throw new PrivateReadUnauthenticatedError(
              "Verify your session to continue.",
            );
          }
          const payload: unknown = await response.json().catch(() => null);
          return { response, payload };
        })(),
      );
      if (!currentView()) return null;
      if (
        response.response.status !== 200 ||
        !isDailyThreadAcknowledgment(response.payload)
      ) {
        hold("create");
        return null;
      }
      result = response.payload;
    } catch (error) {
      if (!(error instanceof PrivateReadUnauthenticatedError)) hold("create");
      return null;
    }
    let historyDataCurrent = true;
    try {
      await bounded(
        refreshThreadList(result.data, {
          isCurrent: sameActor,
          isDataCurrent: () => historyDataCurrent && currentView(),
          onUnauthenticated: denyOriginalWorkspace,
          require200: true,
          denyRedirect: true,
          validateData: (value) =>
            isUsableInitialThreadList(value, result.data),
        }),
      );
    } catch (error) {
      if (!(error instanceof PrivateReadUnauthenticatedError)) hold("history");
      return null;
    } finally {
      historyDataCurrent = false;
    }
    if (!currentView()) return null;
    if (allowFirstAvatarThread) {
      // The first typed send creates the thread without leaving this chat.
      setFirstAvatarThreadScope(
        JSON.stringify([
          result.data.id,
          result.data.currentContextSegmentId,
          result.data.continuityEpoch,
          result.data.eligibilityEpoch,
        ]),
      );
    }
    setThread(result.data);
    setRunHistory(null);
    return result.data;
  }

  async function runConversation(
    currentThread: PrivateThreadReadModel,
    sourceMessageId: string,
    newOperation = false,
    avatarSend?: number,
  ) {
    if (!principal.id) {
      denyPrivateSession(currentThread);
      return;
    }
    const runKey = selectPrivateRunKey(
      pendingRunKey.current,
      currentThread.id,
      sourceMessageId,
      newOperation,
      () => operationKey(newOperation ? "private_retry" : "private_run"),
    );
    pendingRunKey.current = runKey;
    const requestSequence = ++runRequestSequence.current;
    const ownsRunWait = () =>
      requestSequence === runRequestSequence.current &&
      messageViewIsCurrent({
        actor: principal.id,
        threadId: currentThread.id,
      });
    const markHold = (kind: "stale" | "uncertain") => {
      if (requestSequence !== runRequestSequence.current) return;
      setRunConflict({
        threadId: currentThread.id,
        sourceMessageId,
        kind,
        runAtRequest: currentPrivateConversationRun(currentThread),
        ...(currentPrivateConversationRun(currentThread)
          ? {}
          : {
              sourceAtRequest: currentThread.messages.find(
                (message) => message.id === sourceMessageId,
              ),
            }),
      });
    };
    setStatus("reflecting");
    let response: Response;
    try {
      response = await requestPrivateCommand(
        `/api/private/threads/${currentThread.id}/runs`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Idempotency-Key": runKey.key,
          },
          body: JSON.stringify({
            sourceMessageId,
            taskId: "AI-PRI-CONVERSE-001",
          }),
        },
        principal.id,
      );
    } catch {
      markHold("uncertain");
      throw new Error("The AI response could not be confirmed.");
    }

    if (response.status === 401) {
      if (ownsRunWait()) {
        markHold("uncertain");
        denyPrivateSession(currentThread);
      }
      return;
    }
    if (!ownsRunWait()) return;
    if (!response.ok) {
      const failure = await readPrivateRunFailure(response);
      const hold = privateRunHoldReason(response.status, failure.code);
      if (hold) {
        markHold(hold);
        throw new Error(
          hold === "stale"
            ? "This conversation changed. Check the latest messages before continuing."
            : response.status === 403 && failure.code === "forbidden"
              ? failure.message
              : "The AI response could not be confirmed.",
        );
      }
      throw new Error(failure.message);
    }

    let result: CommandEnvelope<PrivateThreadReadModel>;
    let responseOperationId: string | null = null;
    try {
      result =
        (await response.json()) as CommandEnvelope<PrivateThreadReadModel>;
      responseOperationId = privateRunReceiptId(
        result,
        "private_conversation.run",
        currentThread.id,
      );
      if (
        !result?.data ||
        result.data.id !== currentThread.id ||
        !Array.isArray(result.data.messages) ||
        !("latestRun" in result.data) ||
        !responseOperationId
      ) {
        throw new Error(
          "Private run readback did not match the requested thread.",
        );
      }
    } catch {
      markHold("uncertain");
      throw new Error("The AI response could not be confirmed.");
    }
    if (!ownsRunWait()) return;
    if (avatarSend !== undefined) {
      const run = currentPrivateConversationRun(result.data);
      const reply = result.data.messages.at(-1);
      if (
        run?.id === responseOperationId &&
        run.sourceMessageId === sourceMessageId &&
        run.status === "validated" &&
        reply?.authorType === "private_ai" &&
        reply.id !== currentThread.messages.at(-1)?.id &&
        !reply.personalChatModule
      ) {
        setAvatarPublication({
          sendSequence: avatarSend,
          threadId: result.data.id,
          threadVersion: result.data.version,
          messageId: reply.id,
          messageVersion: reply.version,
        });
      }
    }
    setThread((current) => {
      if (current === currentThread) return result.data;
      if (
        current?.id === currentThread.id &&
        currentPrivateConversationRun(current)?.id === responseOperationId &&
        result.data.version >= current.version
      ) {
        return result.data;
      }
      return current;
    });
    setRunHistory(null);
  }

  async function structureMessage(sourceMessageId: string) {
    if (
      !thread ||
      isPrivateMutationBlocked() ||
      sourceSensitiveRequest.current ||
      thread.status !== "active" ||
      status !== "idle" ||
      readStatus !== "idle"
    )
      return;

    if (!principal.id) {
      denyPrivateSession(thread);
      return;
    }

    const oldestMessageId = thread.messages[0]?.id;
    let errorThread = thread;
    const runHistoryAtStart = runHistory;
    const clearOriginalRunHistory = () =>
      setRunHistory((current) =>
        clearReflectionHistory(current, runHistoryAtStart),
      );
    const holdKey = reflectionHoldKey(principal.id, thread.id, sourceMessageId);
    if (
      reflectionHoldsRef.current.has(holdKey) &&
      reflectionHoldsRef.current.get(holdKey) !== "retryable"
    )
      return;
    const holdReflection = (
      kind: "unconfirmed" | "unavailable" | "retryable",
    ) => {
      if (reflectionHoldsRef.current.get(holdKey) === kind) return;
      const next = new Map(reflectionHoldsRef.current);
      next.set(holdKey, kind);
      reflectionHoldsRef.current = next;
      setReflectionHolds(next);
    };
    const reflectionKey = selectPrivateRunKey(
      pendingReflectionKey.current,
      thread.id,
      sourceMessageId,
      false,
      () => operationKey("private_reflection"),
    );
    pendingReflectionKey.current = reflectionKey;
    sourceSensitiveRequest.current = true;
    clearErrors();
    setStatus("structuring");
    try {
      let response: Response;
      try {
        response = await requestPrivateCommand(
          `/api/private/threads/${thread.id}/runs`,
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "Idempotency-Key": reflectionKey.key,
            },
            body: JSON.stringify({
              sourceMessageId,
              taskId: "AI-PRI-REFLECT-001",
            }),
          },
          principal.id,
        );
      } catch {
        holdReflection("unconfirmed");
        throw new Error("The reflection could not be confirmed.");
      }
      if (response.status === 401) {
        if (isPrivateViewCurrent()) {
          holdReflection("unconfirmed");
          denyPrivateSession(thread);
        }
        return;
      }
      if (!response.ok) {
        const failure = await readPrivateRunFailure(response);
        if (reflectionHttpFailureIsUnconfirmed(response.status, failure.code)) {
          holdReflection("unconfirmed");
          throw new Error(
            response.status === 403 && failure.code === "forbidden"
              ? failure.message
              : "The reflection could not be confirmed.",
          );
        }
        holdReflection("retryable");
        throw new Error(failure.message);
      }
      let result: CommandEnvelope<
        PrivateThreadReadModel & { operationOutcome?: unknown }
      >;
      try {
        result = (await response.json()) as CommandEnvelope<
          PrivateThreadReadModel & { operationOutcome?: unknown }
        >;
        if (
          !result?.data ||
          result.data.id !== thread.id ||
          !Array.isArray(result.data.messages) ||
          !("latestRun" in result.data) ||
          !privateRunReceiptId(result, "private_reflection.run", thread.id)
        )
          throw new Error("Invalid Reflection readback.");
      } catch {
        holdReflection("unconfirmed");
        throw new Error("The reflection could not be confirmed.");
      }
      const operationId = privateRunReceiptId(
        result,
        "private_reflection.run",
        thread.id,
      )!;
      const outcome = classifyReflectionOutcome(
        result.data.operationOutcome,
        sourceMessageId,
        operationId,
      );
      if (outcome === "unconfirmed") holdReflection("unconfirmed");
      if (outcome === "unavailable") holdReflection("unavailable");
      const restored = await restorePrivateReflectionRange(
        result.data,
        oldestMessageId,
        createActorBoundReflectionRequest(principal.id),
      );
      if (restored.kind === "denied") {
        if (outcome === "retryable") holdReflection("unavailable");
        if (restored.status === 401) denyPrivateSession(thread);
        else setDeniedPrivateThread({ thread, status: restored.status });
        return;
      }
      const nextThread = restored.thread;
      errorThread = nextThread;
      const paginationNotice =
        restored.kind === "partial"
          ? " Earlier messages could not be reloaded. Use Load older messages."
          : "";
      if (outcome === "unconfirmed") {
        setThread((current) =>
          applyReflectionReadback(current, thread, nextThread),
        );
        clearOriginalRunHistory();
        throw new Error(
          `The reflection could not be confirmed.${paginationNotice}`,
        );
      }
      if (outcome === "unavailable") {
        setThread((current) =>
          applyReflectionReadback(current, thread, nextThread),
        );
        clearOriginalRunHistory();
        throw new Error(`The reflection is unavailable.${paginationNotice}`);
      }
      if (outcome === "retryable") {
        holdReflection("retryable");
        setThread((current) =>
          applyReflectionReadback(current, thread, nextThread),
        );
        clearOriginalRunHistory();
        if (pendingReflectionKey.current === reflectionKey)
          pendingReflectionKey.current = null;
        const canRetry =
          nextThread.status === "active" &&
          nextThread.messages.some(
            (message) => message.id === sourceMessageId && message.canStructure,
          );
        throw new Error(
          `The reflection was not completed.${canRetry ? " You can try again." : ""}${paginationNotice}`,
        );
      }
      setThread((current) =>
        applyReflectionReadback(current, thread, nextThread),
      );
      clearOriginalRunHistory();
      if (paginationNotice)
        setReflectionError({
          thread: nextThread,
          message: paginationNotice.trim(),
        });
      if (reflectionHoldsRef.current.has(holdKey)) {
        const next = new Map(reflectionHoldsRef.current);
        next.delete(holdKey);
        reflectionHoldsRef.current = next;
        setReflectionHolds(next);
      }
      if (pendingReflectionKey.current === reflectionKey) {
        pendingReflectionKey.current = null;
      }
    } catch (reflectionError) {
      setReflectionError({
        thread: errorThread,
        message:
          reflectionError instanceof Error
            ? reflectionError.message
            : "The structured reflection is unavailable.",
      });
    } finally {
      sourceSensitiveRequest.current = false;
      setStatus("idle");
    }
  }

  async function checkReflectionMessages(sourceMessageId: string) {
    if (
      !thread ||
      isPrivateMutationBlocked() ||
      status !== "idle" ||
      readStatus !== "idle" ||
      reflectionCheckInFlight.current
    )
      return;
    if (!principal.id) {
      denyPrivateSession(thread);
      return;
    }
    const holdKey = reflectionHoldKey(principal.id, thread.id, sourceMessageId);
    if (reflectionHoldsRef.current.get(holdKey) !== "unconfirmed") return;
    const original = thread;
    const historyAtStart = runHistory;
    reflectionCheckInFlight.current = true;
    setCheckingReflectionKey(holdKey);
    setStatus("checking_reflection");
    clearErrors();
    try {
      const checked = await checkPrivateReflectionMessages(
        original.id,
        original.messages[0]?.id,
        createActorBoundReflectionRequest(principal.id),
      );
      if (checked.kind === "denied") {
        if (checked.status === 401) denyPrivateSession(original);
        else
          setDeniedPrivateThread({ thread: original, status: checked.status });
      } else if (checked.kind === "failed") {
        setReflectionError({
          thread: original,
          message:
            "The latest messages could not be loaded. The reflection remains unconfirmed.",
        });
      } else {
        setThread((current) =>
          applyReflectionReadback(current, original, checked.thread),
        );
        setRunHistory((current) =>
          clearReflectionHistory(current, historyAtStart),
        );
        if (
          checked.kind === "partial" ||
          !checked.thread.messages.some(
            (message) => message.id === sourceMessageId,
          )
        ) {
          setReflectionError({
            thread: checked.thread,
            message:
              "Earlier messages could not be reloaded. Use Load older messages. The reflection remains unconfirmed.",
          });
        }
      }
    } finally {
      reflectionCheckInFlight.current = false;
      setCheckingReflectionKey(null);
      setStatus("idle");
    }
  }

  function messageViewIsCurrent(
    request: Pick<FrozenPrivateMessage, "actor" | "threadId">,
  ) {
    return (
      isPrivateViewCurrent() &&
      currentActor.current === request.actor &&
      currentThread.current?.id === request.threadId
    );
  }

  async function messageFetch(
    request: FrozenPrivateMessage,
    url: string,
    options: RequestInit,
  ) {
    const pending = fetch(url, options);
    // A deadline does not cancel the server request. A late authentication
    // denial still belongs to the original mounted view, even after a retry.
    void pending.then(
      (response) => {
        if (response.status === 401 && messageViewIsCurrent(request)) {
          denyPrivateSession(currentThread.current);
        }
      },
      () => {},
    );
    return withinPrivateMessageDeadline(
      pending.then(async (response) => ({
        status: response.status,
        redirected: response.redirected,
        data:
          response.status === 200 || response.status === 409
            ? ((await response.json().catch(() => null)) as unknown)
            : null,
      })),
    );
  }

  async function reviewRejectedMessage() {
    const request = messageRequest.current;
    if (
      !request ||
      !messageVersionRejected ||
      messageRequestInFlight.current ||
      !messageViewIsCurrent(request)
    )
      return;
    messageRequestInFlight.current = true;
    setStatus("saving");
    try {
      const response = await messageFetch(
        request,
        `/api/private/threads/${request.threadId}`,
        {
          cache: "no-store",
          headers: { "X-Emorapy-Expected-Principal": request.actor },
        },
      );
      if (response.status === 401) return;
      const result = response.data;
      if (
        response.status !== 200 ||
        response.redirected ||
        !result ||
        typeof result !== "object" ||
        !("data" in result) ||
        !isPrivateThreadReadModel(result.data) ||
        result.data.id !== request.threadId ||
        result.data.status !== "active" ||
        result.data.version <= request.expectedVersion ||
        (currentThread.current &&
          result.data.version < currentThread.current.version)
      )
        throw new Error(
          "The latest messages could not be verified. Your draft is still here.",
        );
      if (!messageViewIsCurrent(request) || messageRequest.current !== request)
        return;
      setThread(result.data);
      setRunHistory(null);
      messageRequest.current = null;
      pendingMessageKey.current = operationKey("private_message");
      setMessageVersionRejected(false);
      setUnconfirmedMessage(false);
      setError(null);
    } catch {
      if (messageViewIsCurrent(request))
        setError(
          "The latest messages could not be verified. Your draft is still here.",
        );
    } finally {
      messageRequestInFlight.current = false;
      if (messageViewIsCurrent(request)) setStatus("idle");
    }
  }

  async function executeFrozenMessage(
    request: FrozenPrivateMessage,
    recovery: boolean,
    flowSequence?: number,
  ) {
    if (messageRequestInFlight.current || !messageViewIsCurrent(request))
      return;
    const flowOwner = flowSequence ?? ++messageFlowSequence.current;
    messageRequestInFlight.current = true;
    setStatus("saving");
    try {
      const response = await messageFetch(
        request,
        `/api/private/threads/${request.threadId}/messages`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Emorapy-Expected-Principal": request.actor,
          },
          body: request.body,
        },
      );
      if (response.status === 401) return;
      if (
        response.status === 409 &&
        !response.redirected &&
        response.data &&
        typeof response.data === "object" &&
        "error" in response.data &&
        response.data.error &&
        typeof response.data.error === "object" &&
        "code" in response.data.error &&
        response.data.error.code === "stale_version" &&
        messageViewIsCurrent(request) &&
        messageRequest.current === request
      ) {
        setMessageVersionRejected(true);
        setUnconfirmedMessage(true);
        setError(null);
        return;
      }
      if (response.status !== 200)
        throw new Error("Message outcome unconfirmed.");
      const saved = response.data;
      if (
        !isPrivateMessageAcknowledgment(
          saved,
          request.threadId,
          request.expectedVersion,
        )
      )
        throw new Error("Message outcome unconfirmed.");
      let projection = saved.data.thread;
      if (recovery) {
        const read = await messageFetch(
          request,
          `/api/private/threads/${request.threadId}`,
          {
            cache: "no-store",
            headers: { "X-Emorapy-Expected-Principal": request.actor },
          },
        );
        if (read.status === 401) return;
        if (read.status !== 200)
          throw new Error("Message outcome unconfirmed.");
        const result = read.data;
        if (
          !result ||
          typeof result !== "object" ||
          !("data" in result) ||
          !isPrivateThreadReadModel(result.data) ||
          result.data.id !== request.threadId ||
          result.data.status !== "active" ||
          result.data.version < saved.receipt.resultingVersion
        ) {
          throw new Error("Message outcome unconfirmed.");
        }
        projection = result.data;
      }
      if (!messageViewIsCurrent(request) || messageRequest.current !== request)
        return;
      if (
        currentThread.current &&
        projection.version < currentThread.current.version
      )
        throw new Error("Message outcome unconfirmed.");
      setThread(projection);
      setRunHistory(null);
      if (draftRevision.current === request.revision) discardDraft();
      else if (request.carriedFromHome) setCarriedFromHome(false);
      pendingMessageKey.current = operationKey("private_message");
      messageRequest.current = null;
      setUnconfirmedMessage(false);
      if (!recovery) {
        messageRequestInFlight.current = false;
        runRequestSourceIdsInFlight.current.add(saved.data.messageId);
        try {
          await runConversation(
            projection,
            saved.data.messageId,
            false,
            request.avatarSendSequence,
          );
        } catch (runError) {
          if (flowOwner === messageFlowSequence.current) {
            setError(
              runError instanceof Error
                ? `${runError.message} Your message is saved.`
                : "AI response is unavailable. Your message is saved.",
            );
          }
        } finally {
          runRequestSourceIdsInFlight.current.delete(saved.data.messageId);
        }
      }
    } catch {
      if (messageViewIsCurrent(request) && messageRequest.current === request) {
        setUnconfirmedMessage(true);
        setError(null);
      }
    } finally {
      if (flowOwner === messageFlowSequence.current) {
        messageRequestInFlight.current = false;
        if (messageViewIsCurrent(request) && !stopRequestInFlight.current) {
          setStatus("idle");
        }
      }
    }
  }

  async function sendMessage(shortcutText?: string) {
    if (
      isPrivateMutationBlocked() ||
      sourceSensitiveRequest.current ||
      archiveUnknownRef.current ||
      currentSegmentUnknownRef.current
    )
      return;
    if (!principal.id) {
      denySession?.();
      return;
    }
    const text = shortcutText ?? draft.trim();
    if (
      !text ||
      thread?.status === "archived" ||
      confirmingLifecycle === "new_conversation" ||
      status !== "idle" ||
      readStatus !== "idle"
    ) {
      return;
    }

    const submittedRevision =
      shortcutText === undefined ? draftRevision.current : null;
    const submittedFromHome = shortcutText === undefined && carriedFromHome;
    const avatarSend =
      avatarEnabled && shortcutText === undefined
        ? ++avatarSendSequence.current
        : undefined;
    const flowSequence = ++messageFlowSequence.current;
    clearErrors();
    followOwnMessage();
    setStatus("saving");

    sourceSensitiveRequest.current = true;
    try {
      const selectedThread = await ensureThread(text, avatarSend !== undefined);
      if (
        !selectedThread ||
        !isPrivateViewCurrent() ||
        currentActor.current !== principal.id
      )
        return;
      currentThread.current = selectedThread;
      const request = {
        actor: principal.id,
        threadId: selectedThread.id,
        expectedVersion: selectedThread.version,
        body: JSON.stringify({
          text,
          clientMessageId: pendingMessageKey.current,
          expectedThreadVersion: selectedThread.version,
        }),
        revision: submittedRevision,
        carriedFromHome: submittedFromHome,
        ...(avatarSend === undefined ? {} : { avatarSendSequence: avatarSend }),
      };
      messageRequest.current = request;
      await executeFrozenMessage(request, false, flowSequence);
    } catch (saveError) {
      if (flowSequence === messageFlowSequence.current) {
        setError(
          saveError instanceof Error
            ? saveError.message
            : "Your message was not saved. Try again.",
        );
      }
    } finally {
      if (flowSequence === messageFlowSequence.current) {
        if (!stopRequestInFlight.current) {
          sourceSensitiveRequest.current = false;
        }
        if (isPrivateViewCurrent() && !stopRequestInFlight.current) {
          setStatus("idle");
        }
      }
    }
  }

  const hasRunConflict = matchesPrivateRunConflict(thread, runConflict);
  const needsLatestReview = hasRunConflict && runConflict?.kind === "stale";
  const conversationRun = thread ? currentPrivateConversationRun(thread) : null;
  const safetySupportRun =
    personal && inlineSupportModules && !hasRunConflict && !isPrivateStopped?.()
      ? currentPersonalSafetySupportRun(thread)
      : null;
  const nonRetryableConversation =
    conversationRun?.taskId === "AI-PRI-CONVERSE-001" &&
    conversationRun.status === "withheld" &&
    (conversationRun.failureKind === "provider_attempt_terminal" ||
      conversationRun.failureKind === "provider_incomplete" ||
      conversationRun.failureKind === "private_source_anchor_invalid" ||
      conversationRun.failureKind === "safety_signal");
  const stoppedConversationRun =
    conversationRun?.taskId === "AI-PRI-CONVERSE-001" &&
    conversationRun.status === "withheld" &&
    conversationRun.failureKind === "user_stopped";
  const unknownDelivery =
    thread &&
    conversationRun?.taskId === "AI-PRI-CONVERSE-001" &&
    conversationRun.status === "withheld" &&
    (conversationRun.failureKind === "delivery_unknown" ||
      isAmbiguousPrivateConversationFailure(conversationRun.failureKind));
  const recoverableSourceMessageId =
    thread && !hasRunConflict
      ? conversationRun
        ? conversationRun.taskId === "AI-PRI-CONVERSE-001" &&
          conversationRun.status === "withheld" &&
          !nonRetryableConversation &&
          !unknownDelivery &&
          conversationRun.retryable
          ? conversationRun.sourceMessageId
          : null
        : thread.latestRun === null
          ? (thread.messages.findLast(
              (message) =>
                message.authorType === "human" && message.canStructure,
            )?.id ?? null)
          : null
      : null;
  const conversationPending =
    conversationRun?.taskId === "AI-PRI-CONVERSE-001" &&
    conversationRun.status === "withheld" &&
    conversationRun.failureKind === "pending_execution";
  const claimedPending =
    hasRunConflict ||
    (conversationPending && conversationRun.pendingClaimed === true);

  const stoppableConversationRun =
    canStopPrivateRun &&
    thread?.status === "active" &&
    conversationPending &&
    thread.messages.some(
      (message) =>
        message.id === conversationRun.sourceMessageId &&
        message.authorType === "human",
    )
      ? conversationRun
      : null;

  const stopUnconfirmedForCurrentRun =
    stopUnconfirmedRequest?.actor === principal.id &&
    stopUnconfirmedRequest.threadId === thread?.id &&
    stopUnconfirmedRequest.runId === conversationRun?.id &&
    stopUnconfirmedRequest.sourceMessageId === conversationRun?.sourceMessageId;

  async function stopConversationRun(
    run: NonNullable<typeof stoppableConversationRun>,
  ) {
    const selectedThread = thread;
    if (
      !selectedThread ||
      !canStopPrivateRun ||
      !isPrivateViewCurrent() ||
      currentActor.current !== principal.id ||
      currentThread.current?.id !== selectedThread.id ||
      currentPrivateConversationRun(selectedThread)?.id !== run.id ||
      stopRequestInFlight.current
    ) {
      return;
    }

    const previous = pendingStopRequest.current;
    const request =
      previous?.actor === principal.id &&
      previous.threadId === selectedThread.id &&
      previous.runId === run.id &&
      previous.sourceMessageId === run.sourceMessageId
        ? previous
        : {
            actor: principal.id,
            threadId: selectedThread.id,
            runId: run.id,
            sourceMessageId: run.sourceMessageId,
            key: operationKey("private_conversation_stop"),
          };
    pendingStopRequest.current = request;
    stopRequestInFlight.current = true;
    setStoppingRun(true);
    setStopUnconfirmedRequest(null);
    clearErrors();
    setStatus("stopping_run");

    const requestStillOwnsView = () =>
      isPrivateViewCurrent() &&
      currentActor.current === request.actor &&
      currentThread.current?.id === request.threadId;
    let durableStopConfirmed = false;
    let terminalReadback = false;
    let pendingReadback = false;
    let routeError: string | null = null;

    const releaseRunWait = () => {
      messageFlowSequence.current += 1;
      runRequestSequence.current += 1;
      messageRequestInFlight.current = false;
      sourceSensitiveRequest.current = false;
      setStatus("idle");
      setRunConflict(null);
    };

    try {
      let response: Response | null = null;
      try {
        response = await requestPrivateCommand(
          `/api/private/threads/${request.threadId}/runs/${request.runId}/stop`,
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "Idempotency-Key": request.key,
            },
            body: JSON.stringify({ sourceMessageId: request.sourceMessageId }),
          },
          request.actor,
        );
      } catch {
        setStopUnconfirmedRequest(request);
      }

      if (response?.status === 401) {
        if (requestStillOwnsView()) denyPrivateSession(selectedThread);
        return;
      }
      if (response?.status === 200) {
        const outcome = privateStopAcknowledgment(
          await response.json().catch(() => null),
          request,
        );
        if (outcome?.kind === "stopped") {
          durableStopConfirmed = true;
          pendingStopRequest.current = null;
          setStopUnconfirmedRequest(null);
          if (requestStillOwnsView()) {
            setThread((current) =>
              current?.id === request.threadId &&
              outcome.thread.version >= current.version
                ? outcome.thread
                : current,
            );
            releaseRunWait();
            setError(null);
          }
        } else if (outcome?.kind === "published") {
          const readback = requestStillOwnsView()
            ? await openThread(request.threadId, true)
            : null;
          const publishedVisible =
            readback?.id === request.threadId &&
            readback.messages.some(
              (message) =>
                message.id === outcome.outputMessageId &&
                message.authorType === "private_ai",
            );
          if (publishedVisible) {
            durableStopConfirmed = true;
            terminalReadback = true;
            pendingStopRequest.current = null;
            setStopUnconfirmedRequest(null);
            if (requestStillOwnsView()) {
              releaseRunWait();
              setError(null);
            }
          } else {
            setStopUnconfirmedRequest(request);
            routeError = "The published response could not be reloaded yet.";
          }
        } else {
          setStopUnconfirmedRequest(request);
        }
      } else if (response) {
        const failure = await readPrivateRunFailure(response);
        routeError = failure.message;
        if (
          response.status === 408 ||
          response.status >= 500 ||
          response.status === 409
        ) {
          setStopUnconfirmedRequest(request);
        }
      }

      if (durableStopConfirmed) {
        return;
      }

      const readback = requestStillOwnsView()
        ? await openThread(request.threadId, true)
        : null;
      const observedRun = readback
        ? currentPrivateConversationRun(readback)
        : null;
      const exactObservedRun =
        observedRun?.id === request.runId &&
        observedRun.sourceMessageId === request.sourceMessageId &&
        observedRun.taskId === "AI-PRI-CONVERSE-001";
      const stillPending =
        exactObservedRun &&
        observedRun.status === "withheld" &&
        observedRun.failureKind === "pending_execution";
      pendingReadback = Boolean(stillPending);
      terminalReadback = Boolean(exactObservedRun && !stillPending);
      if (exactObservedRun && !stillPending) {
        pendingStopRequest.current = null;
        setStopUnconfirmedRequest(null);
        routeError = null;
        releaseRunWait();
      } else if (!stillPending) {
        setStopUnconfirmedRequest(request);
      }
      if (requestStillOwnsView()) {
        if (stillPending) {
          if (
            runRequestSourceIdsInFlight.current.has(request.sourceMessageId)
          ) {
            setStatus("reflecting");
          } else {
            sourceSensitiveRequest.current = false;
            setStatus("idle");
          }
        }
        if (terminalReadback) setError(null);
        else {
          setError(
            routeError ??
              (stillPending
                ? "Stop could not be confirmed. Check again to retry the same request."
                : readback
                  ? "The conversation state could not be confirmed. Check for updates."
                  : "Stop could not be confirmed. Check again to retry the same request."),
          );
        }
      }
    } finally {
      stopRequestInFlight.current = false;
      setStoppingRun(false);
      if (
        requestStillOwnsView() &&
        pendingReadback &&
        !runRequestSourceIdsInFlight.current.has(request.sourceMessageId) &&
        !durableStopConfirmed
      ) {
        sourceSensitiveRequest.current = false;
        setStatus("idle");
      }
    }
  }

  async function retryConversation() {
    if (
      !thread ||
      isPrivateMutationBlocked() ||
      sourceSensitiveRequest.current ||
      thread.status !== "active" ||
      !recoverableSourceMessageId ||
      readStatus !== "idle"
    ) {
      return;
    }

    const flowSequence = ++messageFlowSequence.current;
    sourceSensitiveRequest.current = true;
    runRequestSourceIdsInFlight.current.add(recoverableSourceMessageId);
    clearErrors();
    try {
      await runConversation(thread, recoverableSourceMessageId, true);
    } catch (runError) {
      if (flowSequence === messageFlowSequence.current) {
        setError(
          runError instanceof Error
            ? `${runError.message} Your message remains saved.`
            : "AI response is unavailable. Your message remains saved.",
        );
      }
    } finally {
      runRequestSourceIdsInFlight.current.delete(recoverableSourceMessageId);
      if (flowSequence === messageFlowSequence.current) {
        if (!stopRequestInFlight.current) {
          sourceSensitiveRequest.current = false;
          setStatus("idle");
        }
      }
    }
  }

  const personalToolsLabel = personalToolsOpen ? "Hide tools" : "Show tools";
  const personalToolsToggle = personal ? (
    <button
      className={styles.personalToolsToggle}
      type="button"
      aria-expanded={personalToolsOpen}
      aria-controls={personalToolsId}
      onClick={() => setPersonalToolsOpen((open) => !open)}
    >
      <SidebarSimpleIcon
        aria-hidden="true"
        size={18}
        weight={personalToolsOpen ? "fill" : "regular"}
      />
      <span>{personalToolsLabel}</span>
    </button>
  ) : null;

  function withPersonalTools(content: ReactNode, disabled: boolean) {
    return personal ? (
      <>
        <MentalSupportTools
          id={personalToolsId}
          hidden={!personalToolsOpen}
          onDraftPrompt={
            inlineSupportModules
              ? (text) => {
                  if (draft) {
                    setSuggestedChatPrompt(text);
                  } else {
                    updateDraft(text);
                    setSuggestedChatPrompt(null);
                  }
                  composer.current?.focus();
                }
              : undefined
          }
          draftPromptDisabled={disabled}
        />
        {content}
      </>
    ) : (
      content
    );
  }

  if (deniedPrivateThread && deniedPrivateThread.thread === thread) {
    return withPersonalTools(
      <section role="alert">
        {personalToolsToggle}
        <p>
          {deniedPrivateThread.status === 401
            ? "Sign in to continue."
            : "This conversation is unavailable."}
        </p>
        <Link
          href={
            deniedPrivateThread.status === 401
              ? "/start"
              : personal
                ? "/private"
                : "/chats"
          }
        >
          {deniedPrivateThread.status === 401 ? "Sign in" : "Return to chats"}
        </Link>
      </section>,
      true,
    );
  }

  if (unknownPrivateAction) {
    return withPersonalTools(
      <section role="alert">
        {personalToolsToggle}
        <h1 ref={newConversationUnknownHeading} tabIndex={-1}>
          {unknownPrivateAction === "archive"
            ? "Archive could not be confirmed"
            : unknownPrivateAction === "reset"
              ? "Reset could not be confirmed"
              : unknownPrivateAction === "reopen"
                ? "Reopen could not be confirmed"
                : unknownPrivateAction === "withdrawal"
                  ? "Future AI use could not be confirmed"
                  : unknownPrivateAction === "current_segment_only"
                    ? "Context change could not be confirmed"
                    : "New conversation could not be confirmed"}
        </h1>
        <p>
          {unknownPrivateAction === "archive"
            ? "The conversation may have been archived."
            : unknownPrivateAction === "reset"
              ? "Continuity may have been reset."
              : unknownPrivateAction === "reopen"
                ? "The conversation may have been reopened."
                : unknownPrivateAction === "withdrawal"
                  ? "The withdrawal may have completed."
                  : unknownPrivateAction === "current_segment_only"
                    ? "Current Conversation Only may have been enabled."
                    : "The new conversation may have been created."}{" "}
          Copy your draft before reloading; unsaved private text will be lost
          when you reload.
        </p>
        {unknownPrivateAction === "reset" ||
        unknownPrivateAction === "reopen" ||
        unknownPrivateAction === "withdrawal" ? (
          <p>An earlier request may still finish.</p>
        ) : null}
        <label htmlFor="unconfirmed-private-draft">Unsent private draft</label>
        <textarea
          id="unconfirmed-private-draft"
          value={draft}
          readOnly
          rows={4}
        />
        <button type="button" onClick={() => window.location.reload()}>
          Reload
        </button>
      </section>,
      true,
    );
  }

  const chatControlsBusy = status !== "idle" || readStatus !== "idle";
  const threadSelectionBlocked =
    unconfirmedMessage || threadCreationHold !== null;
  const chatPromptsDisabled =
    chatControlsBusy ||
    threadSelectionBlocked ||
    thread?.status === "archived" ||
    confirmingLifecycle === "new_conversation";
  const chatPromptExceedsLimit =
    draftWithChatPrompt !== null &&
    draftWithChatPrompt.length > maxPrivateMessageLength;
  const dictationDisabled = chatPromptsDisabled || Boolean(isPrivateStopped?.());
  const companionResponding =
    status === "reflecting" ||
    status === "stopping_run" ||
    status === "structuring";
  const showPendingReply =
    personal &&
    conversationPending &&
    (status === "reflecting" || status === "stopping_run") &&
    !hasRunConflict &&
    !stopUnconfirmedForCurrentRun;
  const stopResponseAction = stoppableConversationRun ? (
    <button
      className={showPendingReply ? styles.inlineStopResponse : undefined}
      type="button"
      disabled={stoppingRun || readStatus !== "idle"}
      onClick={() => void stopConversationRun(stoppableConversationRun)}
    >
      {stoppingRun
        ? "Stopping…"
        : stopUnconfirmedForCurrentRun
          ? "Check stop status"
          : "Stop response"}
    </button>
  ) : null;
  const latestCompanionMessageId =
    personal && !companionResponding
      ? thread?.messages.findLast((message) => message.authorType !== "human")
          ?.id
      : undefined;
  const latestMessage = thread?.messages.at(-1);
  const avatarThreadScope = avatarEnabled && thread
    ? JSON.stringify([
        thread.id,
        thread.currentContextSegmentId,
        thread.continuityEpoch,
        thread.eligibilityEpoch,
      ])
    : undefined;
  const avatarReply =
    avatarPublication &&
    !isPrivateStopped?.() &&
    status === "idle" &&
    readStatus !== "thread" &&
    !threadSelectionBlocked &&
    thread?.status === "active" &&
    thread.contextMode === "ordinary" &&
    latestMessage?.authorType === "private_ai" &&
    !latestMessage.personalChatModule &&
    thread.id === avatarPublication.threadId &&
    thread.version === avatarPublication.threadVersion &&
    latestMessage.id === avatarPublication.messageId &&
    latestMessage.version === avatarPublication.messageVersion
      ? {
          threadId: thread.id,
          threadVersion: thread.version,
          segmentId: thread.currentContextSegmentId,
          messageId: latestMessage.id,
          messageVersion: latestMessage.version,
          text: latestMessage.content,
          sendSequence: avatarPublication.sendSequence,
        }
      : undefined;
  const keepCurrentAvatarReply =
    !isPrivateStopped?.() &&
    thread?.status === "active" &&
    thread.contextMode === "ordinary" &&
    readStatus !== "thread" &&
    !threadSelectionBlocked &&
    (status === "idle" || status === "saving" || status === "reflecting");

  const chat = (
    <div
      className={
        personal
          ? styles.personalWorkspace
          : conversationIndex
            ? `${chatStyles.workspace} ${chatStyles.conversationWorkspace}`
            : chatStyles.conversationWorkspace
      }
    >
      {!personal && conversationIndex ? (
        <ConversationList
          collapsibleOnNarrow
          compact
          index={conversationIndex}
          actorUserId={principal.id}
          archiveReloadRisk="private"
          privatePage={threadList}
          selectedThreadId={thread?.id}
          controlsDisabled={status !== "idle" || readStatus !== "idle"}
          privateThreadSelectionDisabled={
            unconfirmedMessage || threadCreationHold !== null
          }
          onOpenThread={(id) => void openThreadAndFocus(id)}
          onLoadMore={() => void loadMoreThreads()}
        />
      ) : null}
      <section
        className={`${styles.chat} ${!personal && conversationIndex ? chatStyles.privatePanel : ""}`}
        aria-labelledby="private-chat-title"
      >
        <div className={styles.chatIntro}>
          <div className={styles.chatHeader}>
            <div className={personal ? styles.personalChatHeading : undefined}>
              {personalToolsToggle}
              <h1
                id="private-chat-title"
                ref={conversationHeading}
                tabIndex={-1}
              >
                {thread?.status === "archived"
                  ? personal
                    ? "Archived chat"
                    : "Archived conversation"
                  : personal
                    ? "Chat Room"
                    : "Private conversation"}
              </h1>
              {personal ? null : <p className={styles.audience}>Only you</p>}
            </div>
            <div className={styles.chatHeaderActions}>
              {personal ? (
                <button type="button" onClick={() => setPanel("history")}>
                  <ClockCounterClockwise aria-hidden="true" size={20} />
                  <span className={styles.controlLabel}>History</span>
                </button>
              ) : null}
              <button
                ref={activityTrigger}
                type="button"
                onClick={() => {
                  setPanel("activity");
                  if (thread && !runHistory && readStatus === "idle")
                    void loadRunHistory();
                }}
                disabled={!thread || status !== "idle" || readStatus !== "idle"}
              >
                <Sparkle aria-hidden="true" size={20} />
                <span className={styles.controlLabel}>AI activity</span>
              </button>
              <button
                ref={detailsTrigger}
                type="button"
                onClick={() => setPanel("details")}
              >
                <Info aria-hidden="true" size={20} />
                <span className={styles.controlLabel}>
                  Conversation details
                </span>
              </button>
            </div>
          </div>
          {personal ? (
            <ConversationDrawer
              open={panel === "history"}
              title="Chat history"
              onClose={() => setPanel(null)}
            >
              <PersonalChatHistory
                busy={chatControlsBusy || threadSelectionBlocked}
                onLoadMoreThreads={() => void loadMoreThreads()}
                onOpenThread={(id) => void openThreadAndFocus(id)}
                readStatus={readStatus}
                thread={thread}
                threadList={threadList}
              />
              {panel === "history" && readError ? (
                <p className={styles.error} role="alert">
                  {readError}
                </p>
              ) : null}
            </ConversationDrawer>
          ) : null}
          <ConversationDrawer
            open={panel === "details"}
            title="Conversation details"
            returnFocusTarget={detailsReturnFocus}
            onClose={() => setPanel(null)}
          >
            {personal ? (
              <p>
                {thread
                  ? "Manage this chat and its history."
                  : "Send a message to start a chat."}
              </p>
            ) : (
              <>
                <p>
                  Visible only to {principal.displayName} within EMORAPY. This
                  conversation is not shown to the other participant or treated
                  as shared fact.
                </p>
                <Link
                  className={styles.inlineLink}
                  href="/memory"
                  prefetch={false}
                >
                  Review what may shape replies
                </Link>
              </>
            )}
            {panel === "details" && error ? (
              <p className={styles.error} role="alert">
                {error}
              </p>
            ) : null}
            {thread &&
            (thread.lifecycleCapabilities.canStartNewConversation ||
              thread.lifecycleCapabilities.canArchive ||
              thread.lifecycleCapabilities.canReopen ||
              thread.lifecycleCapabilities.canResetContinuity ||
              thread.lifecycleCapabilities.canEnterCurrentSegmentOnly) ? (
              <div className={styles.lifecycleControl}>
                {confirmingLifecycle === null ? (
                  <div className={styles.lifecycleActions}>
                    {thread.lifecycleCapabilities.canStartNewConversation ? (
                      <button
                        ref={newConversationButton}
                        id="new-conversation"
                        type="button"
                        disabled={
                          unconfirmedMessage ||
                          threadCreationHold !== null ||
                          status !== "idle" ||
                          readStatus !== "idle"
                        }
                        onClick={openNewConversationConfirmation}
                      >
                        New conversation
                      </button>
                    ) : null}
                    {thread.lifecycleCapabilities.canArchive ? (
                      <button
                        ref={archiveButton}
                        type="button"
                        disabled={
                          unconfirmedMessage ||
                          threadCreationHold !== null ||
                          status !== "idle" ||
                          readStatus !== "idle"
                        }
                        onClick={() => openLifecycleConfirmation("archive")}
                      >
                        Archive conversation
                      </button>
                    ) : null}
                    {thread.lifecycleCapabilities.canReopen ? (
                      <button
                        ref={reopenButton}
                        type="button"
                        disabled={
                          unconfirmedMessage ||
                          threadCreationHold !== null ||
                          status !== "idle" ||
                          readStatus !== "idle"
                        }
                        onClick={() => openLifecycleConfirmation("reopen")}
                      >
                        Reopen conversation
                      </button>
                    ) : null}
                    {thread.lifecycleCapabilities.canResetContinuity ? (
                      <button
                        ref={resetButton}
                        type="button"
                        disabled={
                          unconfirmedMessage ||
                          threadCreationHold !== null ||
                          status !== "idle" ||
                          readStatus !== "idle"
                        }
                        onClick={() => openLifecycleConfirmation("reset")}
                      >
                        Reset continuity
                      </button>
                    ) : null}
                    {thread.lifecycleCapabilities.canEnterCurrentSegmentOnly ? (
                      <button
                        ref={currentSegmentOnlyButton}
                        type="button"
                        disabled={
                          unconfirmedMessage ||
                          threadCreationHold !== null ||
                          status !== "idle" ||
                          readStatus !== "idle"
                        }
                        onClick={() =>
                          openLifecycleConfirmation("current_segment_only")
                        }
                      >
                        Use current conversation only
                      </button>
                    ) : null}
                  </div>
                ) : (
                  <div
                    className={styles.lifecycleConfirmation}
                    role="group"
                    aria-labelledby="lifecycle-confirmation-title"
                  >
                    <strong id="lifecycle-confirmation-title">
                      {confirmingLifecycle === "new_conversation"
                        ? "Start a new conversation?"
                        : confirmingLifecycle === "archive"
                          ? "Archive this conversation?"
                          : confirmingLifecycle === "reopen"
                            ? "Reopen this conversation?"
                            : confirmingLifecycle === "reset"
                              ? "Reset conversation continuity?"
                              : "Use current conversation only?"}
                    </strong>
                    <p>
                      {confirmingLifecycle === "new_conversation"
                        ? `Your current conversation will be archived. The new conversation starts without earlier messages. Confirmed memory and How I want support remain separately available. You can open the archived chat from ${personal ? "History" : "Chats, under Archived"}.`
                        : confirmingLifecycle === "archive"
                          ? "Archiving stops new messages and AI work here. Your history remains visible and is not deleted. Confirmed memory and How I want support remain separately governed. Reopening later starts a new continuity segment rather than restoring earlier model continuity."
                          : confirmingLifecycle === "reopen"
                            ? "Reopening starts a new continuity segment. Earlier messages remain visible, but they are not automatically used as current conversation history. Confirmed memory and How I want support remain separately available under their own controls. This does not restore any earlier model continuity."
                            : confirmingLifecycle === "reset"
                              ? "Resetting starts a new continuity segment in this conversation. Earlier messages remain visible, but they will not be used as current conversation history. Confirmed memory and How I want support remain separately available. This does not delete provider copies or withdraw those separate sources."
                              : "Earlier messages remain visible but outside current model context. Confirmed memory and How I want support are not deleted or withdrawn, but they will not be used in this conversation. Broader continuity cannot currently be restored inside this conversation. New conversation starts a separate ordinary conversation."}
                    </p>
                    <div className={styles.lifecycleActions}>
                      <button
                        ref={
                          confirmingLifecycle === "new_conversation"
                            ? confirmNewConversationButton
                            : confirmingLifecycle === "archive"
                              ? confirmArchiveButton
                              : confirmingLifecycle === "reopen"
                                ? confirmReopenButton
                                : confirmingLifecycle === "reset"
                                  ? confirmResetButton
                                  : confirmCurrentSegmentOnlyButton
                        }
                        type="button"
                        disabled={
                          unconfirmedMessage ||
                          threadCreationHold !== null ||
                          status !== "idle" ||
                          readStatus !== "idle"
                        }
                        onClick={() =>
                          void (confirmingLifecycle === "new_conversation"
                            ? startNewConversation()
                            : confirmingLifecycle === "current_segment_only"
                              ? enterCurrentSegmentOnly()
                              : applyLifecycleTransition(confirmingLifecycle))
                        }
                      >
                        {confirmingLifecycle === "new_conversation"
                          ? status === "starting"
                            ? "Starting…"
                            : "Start new conversation"
                          : confirmingLifecycle === "archive"
                            ? status === "archiving"
                              ? "Archiving…"
                              : "Archive conversation"
                            : confirmingLifecycle === "reopen"
                              ? status === "reopening"
                                ? "Reopening…"
                                : "Reopen conversation"
                              : confirmingLifecycle === "reset"
                                ? status === "resetting"
                                  ? "Resetting…"
                                  : "Reset continuity"
                                : status === "restricting"
                                  ? "Enabling…"
                                  : "Use current conversation only"}
                      </button>
                      <button
                        type="button"
                        disabled={status !== "idle" || readStatus !== "idle"}
                        onClick={cancelLifecycle}
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                )}
              </div>
            ) : null}
          </ConversationDrawer>
          {thread?.contextMode === "current_segment_only" ? (
            <aside className={styles.contextModeIndicator} role="status">
              <strong>Current conversation only</strong>
              <p>
                Only messages in the current conversation segment can inform new
                AI work here. Earlier history remains visible. Confirmed memory
                and How I want support remain saved but are not used in this
                conversation.
              </p>
            </aside>
          ) : null}
        </div>

        {avatarEnabled ? (
          <PersonalReplyAvatar
            key={JSON.stringify([
              principal.id,
              avatarThreadScope === firstAvatarThreadScope
                ? null
                : avatarThreadScope,
              thread?.status ?? "active",
              thread?.contextMode ?? "ordinary",
            ])}
            principalId={principal.id}
            sendSequence={avatarSendSequence}
            keepCurrentReply={keepCurrentAvatarReply}
            {...(avatarReply ? { reply: avatarReply } : {})}
          />
        ) : null}
        <div
          className={styles.transcript}
          ref={attachTranscriptRef}
          onScroll={onTranscriptScroll}
          role="region"
          aria-label="Private messages"
        >
          <div className={styles.transcriptContent}>
            <PrivateConversationHistory
              hideList={personal || !!conversationIndex}
              compact
              activeThread={activeThread}
              conversationHeading={conversationHeading}
              mutationIdle={status === "idle"}
              onLoadMoreThreads={() => void loadMoreThreads()}
              onOpenThread={(threadId) => void openThreadAndFocus(threadId)}
              readStatus={readStatus}
              thread={thread}
              threadList={threadList}
            />

            <div className={styles.messageList} aria-live="polite">
              {thread?.olderMessagesCursor ? (
                <button
                  className={styles.loadMore}
                  type="button"
                  disabled={readStatus !== "idle" || status !== "idle"}
                  onClick={() => {
                    prepareOlderMessagePage();
                    void loadOlderMessages().finally(() =>
                      requestAnimationFrame(cancelOlderMessagePage),
                    );
                  }}
                >
                  {readStatus === "messages"
                    ? "Loading older messages…"
                    : "Load older messages"}
                </button>
              ) : null}
              {!thread?.messages.length && thread?.status !== "archived" ? (
                personal ? (
                  <div className={styles.personalEmpty}>
                    <CompanionAvatar
                      pet={companionPet}
                      animate
                      className={styles.personalEmptyAvatar}
                    />
                    <h2>What’s on your mind?</h2>
                    <p>Start with whatever feels easiest to put into words.</p>
                  </div>
                ) : (
                  <article className={styles.aiMessage}>
                    <span className={styles.aiAvatar} aria-hidden="true">
                      <Feather size={18} weight="regular" />
                    </span>
                    <div>
                      <p className={styles.messageAuthor}>{companionLabel}</p>
                      <p>What feels most useful to put into words today?</p>
                    </div>
                  </article>
                )
              ) : null}
              {thread?.messages.map((message) => {
                const own = message.authorType === "human";
                const showAvatarSimulation =
                  personal &&
                  personalAvatarMode === "simulation" &&
                  !own &&
                  !message.personalChatModule &&
                  thread.status === "active" &&
                  thread.contextMode === "ordinary" &&
                  thread.messages.at(-1)?.id === message.id;
                const reflectionHold = reflectionHolds.get(
                  reflectionHoldKey(principal.id, thread.id, message.id),
                );
                return (
                  <article
                    className={own ? styles.ownMessage : styles.aiMessage}
                    key={message.id}
                    data-message-id={message.id}
                    aria-label={`${own ? principal.displayName : companionLabel} message`}
                  >
                    {!own && personal ? (
                      <CompanionAvatar
                        pet={companionPet}
                        animate={message.id === latestCompanionMessageId}
                        className={styles.personalMessageAvatar}
                      />
                    ) : (
                      <span
                        className={own ? styles.ownAvatar : styles.aiAvatar}
                        aria-hidden="true"
                      >
                        {own ? (
                          principal.displayName.slice(0, 1)
                        ) : (
                          <Feather size={18} weight="regular" />
                        )}
                      </span>
                    )}
                    <div>
                      <p className={styles.messageAuthor}>
                        {own ? principal.displayName : companionLabel}
                        {own ? null : (
                          <MessageTime
                            className={styles.messageTime}
                            value={message.createdAt}
                          />
                        )}
                      </p>
                      <p className={styles.messageContent}>{message.content}</p>
                      {showAvatarSimulation ? (
                        <PersonalReplySimulation
                          key={`${principal.id}:${thread.id}:${thread.currentContextSegmentId}:${thread.version}:${message.id}:${message.version}`}
                          principalId={principal.id}
                          threadId={thread.id}
                          threadVersion={thread.version}
                          segmentId={thread.currentContextSegmentId}
                          messageId={message.id}
                          messageVersion={message.version}
                          replyText={message.content}
                        />
                      ) : null}
                      {!own && personal && message.personalChatModule ? (
                        <PersonalChatModuleView
                          module={message.personalChatModule}
                          focusComposer={() =>
                            composer.current?.focus({ preventScroll: true })
                          }
                          revealInTranscript={revealInTranscript}
                          canRespond={
                            thread.status === "active" &&
                            thread.messages.at(-1)?.id === message.id
                          }
                        />
                      ) : null}
                      {!own &&
                      personal &&
                      inlineSupportModules &&
                      message.personalInterviewAction ===
                        "open_adaptive_interview" &&
                      thread.status === "active" &&
                      thread.contextMode === "ordinary" &&
                      thread.messages.at(-1)?.id === message.id &&
                      status === "idle" &&
                      readStatus === "idle" ? (
                        <PersonalChatInterview
                          principalId={principal.id}
                          messageId={message.id}
                          focusComposer={() =>
                            composer.current?.focus({ preventScroll: true })
                          }
                        />
                      ) : null}
                      {!own &&
                      personal &&
                      inlineSupportModules &&
                      message.personalTodoAction &&
                      thread.status === "active" &&
                      thread.contextMode === "ordinary" &&
                      thread.messages.at(-1)?.id === message.id ? (
                        <PersonalChatTodo
                          key={`${principal.id}:${thread.id}:${thread.version}:${message.id}:${message.version}`}
                          action={message.personalTodoAction}
                          principalId={principal.id}
                          reply={{
                            threadId: thread.id,
                            threadVersion: thread.version,
                            segmentId: thread.currentContextSegmentId,
                            messageId: message.id,
                            messageVersion: message.version,
                          }}
                          canRespond={
                            status === "idle" && readStatus === "idle"
                          }
                          requestSuggestion={() =>
                            void sendMessage(personalTodoSuggestionRequest)
                          }
                          focusComposer={() => {
                            if (isPrivateViewCurrent()) {
                              composer.current?.focus({ preventScroll: true });
                            }
                          }}
                        />
                      ) : null}
                      {own ? (
                        <MessageTime
                          className={styles.ownMessageTime}
                          value={message.createdAt}
                        />
                      ) : null}
                      {message.futureModelUseState === "withdrawn" ? (
                        <p className={styles.futureUseStatus} role="status">
                          Not used for future AI
                        </p>
                      ) : null}
                      {own && reflectionHold ? (
                        <p className={styles.futureUseStatus} role="status">
                          {reflectionHold === "unavailable"
                            ? "The reflection is unavailable."
                            : reflectionHold === "retryable"
                              ? thread.status === "active" &&
                                message.canStructure
                                ? "The reflection was not completed. You can try again."
                                : "The reflection was not completed."
                              : "The reflection could not be confirmed."}
                          {thread.status === "active" &&
                          reflectionHold !== "retryable"
                            ? " You can continue writing."
                            : null}
                        </p>
                      ) : null}
                      {own && reflectionHold === "unconfirmed" ? (
                        <div>
                          <p>
                            Checking messages does not confirm the reflection.
                          </p>
                          <button
                            type="button"
                            disabled={
                              status !== "idle" || readStatus !== "idle"
                            }
                            onClick={() =>
                              void checkReflectionMessages(message.id)
                            }
                          >
                            {checkingReflectionKey ===
                            reflectionHoldKey(
                              principal.id,
                              thread.id,
                              message.id,
                            )
                              ? "Checking…"
                              : "Check latest messages"}
                          </button>
                        </div>
                      ) : null}
                      {!own && message.rememberedContext.length > 0 ? (
                        <details className={styles.memoryReceipt}>
                          <summary>Used remembered context</summary>
                          <p>
                            {personal
                              ? "These notes you approved informed this reply."
                              : "These owner-approved notes informed this reply. They were not treated as shared or verified facts."}
                          </p>
                          <ul>
                            {message.rememberedContext.map((item) => (
                              <li key={`${item.itemId}:${item.itemVersion}`}>
                                <span>{item.claimType.replace("_", " ")}</span>
                                {item.exactText}
                              </li>
                            ))}
                          </ul>
                        </details>
                      ) : null}
                      {message.canStructure || message.canWithdrawFutureUse ? (
                        <details
                          className={styles.messageActions}
                          open={
                            confirmingWithdrawal?.id === message.id || undefined
                          }
                        >
                          <summary aria-label="Message actions">⋯</summary>
                          {own && message.canStructure ? (
                            <>
                              <button
                                type="button"
                                disabled={
                                  status !== "idle" ||
                                  readStatus !== "idle" ||
                                  (reflectionHold !== undefined &&
                                    reflectionHold !== "retryable")
                                }
                                onClick={() =>
                                  void structureMessage(message.id)
                                }
                              >
                                Organize my thoughts
                              </button>
                              {!reflectionHold ? (
                                <p>
                                  Requests an AI reflection of this message.
                                </p>
                              ) : null}
                            </>
                          ) : null}
                          {message.canWithdrawFutureUse ? (
                            confirmingWithdrawal?.id === message.id ? (
                              <div
                                className={styles.withdrawalConfirmation}
                                role="group"
                                aria-labelledby={`withdrawal-title-${message.id}`}
                              >
                                <strong id={`withdrawal-title-${message.id}`}>
                                  Stop future AI use of this message?
                                </strong>
                                <p>
                                  The message stays visible, but it will not be
                                  used in later AI work. This does not hide the
                                  message, prevent the same topic from appearing
                                  elsewhere, change Confirmed memory or How I
                                  want support, delete provider copies, or erase
                                  stored data.
                                </p>
                                <div className={styles.withdrawalActions}>
                                  <button
                                    ref={confirmWithdrawalButton}
                                    type="button"
                                    disabled={
                                      status !== "idle" || readStatus !== "idle"
                                    }
                                    onClick={() =>
                                      void withdrawMessageFutureUse()
                                    }
                                  >
                                    {status === "withdrawing"
                                      ? "Stopping…"
                                      : "Stop future AI use"}
                                  </button>
                                  <button
                                    type="button"
                                    disabled={
                                      status !== "idle" || readStatus !== "idle"
                                    }
                                    onClick={cancelWithdrawal}
                                  >
                                    Cancel
                                  </button>
                                </div>
                              </div>
                            ) : (
                              <button
                                ref={(node) => {
                                  if (node)
                                    withdrawalButtons.current.set(
                                      message.id,
                                      node,
                                    );
                                  else
                                    withdrawalButtons.current.delete(
                                      message.id,
                                    );
                                }}
                                type="button"
                                disabled={
                                  status !== "idle" || readStatus !== "idle"
                                }
                                onClick={() =>
                                  openWithdrawalConfirmation(message)
                                }
                              >
                                Stop future AI use
                              </button>
                            )
                          ) : null}{" "}
                        </details>
                      ) : null}
                    </div>
                  </article>
                );
              })}
              {companionResponding ? (
                <article className={styles.aiMessage}>
                  {personal ? (
                    <CompanionAvatar
                      pet={companionPet}
                      animate
                      className={styles.personalMessageAvatar}
                    />
                  ) : (
                    <span className={styles.aiAvatar} aria-hidden="true">
                      <Feather size={18} weight="regular" />
                    </span>
                  )}
                  <div>
                    <p className={styles.messageAuthor}>{companionLabel}</p>
                    <p className={styles.messageContent}>
                      {status === "structuring"
                        ? "Structuring that message…"
                        : status === "stopping_run"
                          ? "Stopping this response…"
                          : "Responding to what you saved…"}
                    </p>
                    {showPendingReply ? stopResponseAction : null}
                  </div>
                </article>
              ) : null}
            </div>

            {personal && inlineSupportModules ? (
              <p className="sr-only" role="status">
                {safetySupportRun ? "Human support options are available." : ""}
              </p>
            ) : null}
            {safetySupportRun && thread ? (
              <PersonalSafetySupport
                key={`${thread.id}:${safetySupportRun.id}`}
                revealInTranscript={revealInTranscript}
              />
            ) : unknownDelivery && !needsLatestReview ? (
              <aside className={styles.recoveryPanel} role="status">
                <div>
                  <strong>Your message is saved.</strong>
                  <p>
                    The conversation response could not be confirmed.
                    {thread?.status === "active"
                      ? " You can continue writing."
                      : null}
                  </p>
                </div>
              </aside>
            ) : stoppedConversationRun ? (
              <aside className={styles.recoveryPanel} role="status">
                <div>
                  <strong>Response stopped</strong>
                  <p>Your message is saved. The AI response was stopped.</p>
                </div>
              </aside>
            ) : conversationRun?.taskId === "AI-PRI-CONVERSE-001" &&
              conversationRun.status === "withheld" &&
              conversationRun.failureKind === "runtime_not_dispatched" &&
              !needsLatestReview ? (
              <aside className={styles.recoveryPanel} role="status">
                <div>
                  <strong>Your message is saved.</strong>
                  <p>The AI response did not start.</p>
                </div>
              </aside>
            ) : nonRetryableConversation && !needsLatestReview ? (
              <aside className={styles.recoveryPanel} role="status">
                <div>
                  <strong>Your message is saved.</strong>
                  <p>
                    The conversation response is unavailable.
                    {thread?.status === "active"
                      ? " You can continue writing."
                      : null}
                  </p>
                </div>
              </aside>
            ) : showPendingReply ? null : needsLatestReview ||
              claimedPending ||
              stoppableConversationRun ? (
              <aside className={styles.recoveryPanel}>
                <div role="status">
                  <strong>
                    {needsLatestReview
                      ? "This conversation changed."
                      : "Your message is saved."}
                  </strong>
                  {needsLatestReview ? (
                    <p>
                      Check the latest messages before requesting another
                      response.
                    </p>
                  ) : (
                    <p>
                      The AI response may still be processing or could not be
                      confirmed.
                      {thread?.status === "active"
                        ? " You can continue writing."
                        : null}
                    </p>
                  )}
                  <p>
                    Checking loads the latest messages; earlier messages can be
                    loaded again.
                  </p>
                  {stopUnconfirmedForCurrentRun ? (
                    <p role="status">
                      Stop could not be confirmed. Checking again reuses the
                      same request.
                    </p>
                  ) : null}
                </div>
                {stopResponseAction}
                <button
                  type="button"
                  disabled={status !== "idle" || readStatus !== "idle"}
                  onClick={() => {
                    if (!thread || status !== "idle") return;
                    clearErrors();
                    void openThread(thread.id, true);
                  }}
                >
                  {readStatus === "thread" ? "Checking…" : "Check for updates"}
                </button>
              </aside>
            ) : thread?.status === "active" && recoverableSourceMessageId ? (
              <aside className={styles.recoveryPanel}>
                <div>
                  <strong>Your message is saved.</strong>
                  <p>
                    The conversation response is not visible. You can retry or
                    continue writing without it.
                  </p>
                </div>
                <button
                  type="button"
                  disabled={status !== "idle" || readStatus !== "idle"}
                  onClick={() => void retryConversation()}
                >
                  Retry response
                </button>
              </aside>
            ) : null}
          </div>
        </div>
        {showLatestMessages ? (
          <button
            type="button"
            className={styles.latest}
            onClick={scrollToLatestMessage}
          >
            Latest messages
          </button>
        ) : null}

        <ConversationDrawer
          open={panel === "activity"}
          title="AI activity"
          returnFocusRef={activityTrigger}
          onClose={() => setPanel(null)}
        >
          {thread ? (
            <PrivateAiActivity
              mutationIdle={status === "idle"}
              onLoadRunHistory={() => void loadRunHistory()}
              readStatus={readStatus}
              runHistory={runHistory}
            />
          ) : null}
        </ConversationDrawer>
        <ConversationDrawer
          open={panel === "privacy"}
          title="About AI & privacy"
          onClose={() => setPanel(null)}
        >
          {panel === "privacy" ? (
            <AiProcessingNotice
              activation="automatic_after_save"
              provider={modelProvider}
              surface="Your companion"
              personal={personal ? "full" : undefined}
            />
          ) : null}
          {personal ? null : (
            <Link href="/privacy" prefetch={false}>
              Privacy & support
            </Link>
          )}
        </ConversationDrawer>
        <div className={styles.composerRegion}>
          {threadCreationHold ? (
            <aside className={styles.recoveryPanel} role="status">
              <div>
                <strong>
                  {threadCreationHold.stage === "create"
                    ? "Your conversation could not be confirmed."
                    : "Your conversation was returned, but its history could not be confirmed."}
                </strong>
                <p>
                  {threadCreationHold.stage === "create"
                    ? "The conversation may still be created. "
                    : ""}
                  Your message has not been sent. Copy any unsaved private text
                  before reloading; reloading does not cancel the earlier
                  request.
                </p>
                <label>
                  Original unsent message
                  <textarea readOnly value={threadCreationHold.originalText} />
                </label>
              </div>
              <button type="button" onClick={() => window.location.reload()}>
                Reload private conversation
              </button>
            </aside>
          ) : null}
          {unconfirmedMessage ? (
            <aside className={styles.recoveryPanel} role="status">
              <div>
                <strong>
                  {messageVersionRejected
                    ? "Your message was not sent because the conversation changed."
                    : "Your original message is unconfirmed."}
                </strong>
                <p>
                  {messageVersionRejected
                    ? "Review the latest messages, then choose whether to send your draft. Reviewing does not send a message or start AI."
                    : "Retrying may save it for the first time. Your later draft will stay here, and no AI response will be started automatically."}
                </p>
              </div>
              <button
                type="button"
                disabled={status !== "idle" || readStatus !== "idle"}
                onClick={() => {
                  if (messageVersionRejected) {
                    void reviewRejectedMessage();
                    return;
                  }
                  const request = messageRequest.current;
                  if (request) void executeFrozenMessage(request, true);
                }}
              >
                {messageVersionRejected
                  ? "Review latest messages"
                  : "Retry original message"}
              </button>
            </aside>
          ) : null}
          {thread?.status !== "archived" && !thread?.latestRun ? (
            <div className={styles.processingBoundary}>
              <AiProcessingNotice
                activation="automatic_after_save"
                provider={modelProvider}
                surface="Your companion"
                personal={personal ? "brief" : undefined}
              />
            </div>
          ) : null}

          {thread?.status !== "archived" ? (
            <form
              className={styles.composer}
              onSubmit={(event) => {
                event.preventDefault();
                void sendMessage();
              }}
            >
              <label htmlFor="private-message">Message your companion</label>
              {confirmingLifecycle === "new_conversation" ||
              status === "starting" ? (
                <p id="private-composer-paused" role="status">
                  {status === "starting"
                    ? "Starting your new conversation. Editing will resume when it finishes."
                    : "Cancel New conversation in Conversation details to resume editing."}
                </p>
              ) : null}
              {carriedFromHome && draft.trim() ? (
                <div className={styles.carriedNotice}>
                  <p>
                    {personal
                      ? "An unsent draft is ready to edit."
                      : "From Home. Nothing is sent until you press Send."}
                  </p>
                  <button
                    className={styles.carriedDiscard}
                    type="button"
                    onClick={() => {
                      discardDraft();
                      composer.current?.focus();
                    }}
                  >
                    Discard
                  </button>
                </div>
              ) : null}
              <textarea
                ref={composer}
                id="private-message"
                value={draft}
                readOnly={
                  confirmingLifecycle === "new_conversation" ||
                  status === "starting"
                }
                aria-describedby={
                  confirmingLifecycle === "new_conversation" ||
                  status === "starting"
                    ? "private-composer-paused"
                    : undefined
                }
                maxLength={maxPrivateMessageLength}
                rows={1}
                placeholder="Write privately…"
                onChange={(event) => updateDraft(event.target.value)}
              />
              {inlineSupportModules ? (
                <div className={styles.chatPromptStatus} role="status">
                  {suggestedChatPrompt !== null ? (
                    <p>
                      Suggested prompt · {suggestedChatPrompt}
                      {chatPromptExceedsLimit
                        ? " Shorten your draft to add it."
                        : null}
                    </p>
                  ) : null}
                </div>
              ) : null}
              {draftWithChatPrompt !== null ? (
                <div className={styles.chatPromptActions}>
                  <button
                    className={styles.carriedDiscard}
                    type="button"
                    disabled={chatPromptsDisabled || chatPromptExceedsLimit}
                    onClick={() => {
                      updateDraft(draftWithChatPrompt);
                      setSuggestedChatPrompt(null);
                      composer.current?.focus();
                    }}
                  >
                    Add to draft
                  </button>
                  <button
                    className={styles.carriedDiscard}
                    type="button"
                    onClick={() => {
                      setSuggestedChatPrompt(null);
                      composer.current?.focus();
                    }}
                  >
                    Dismiss prompt
                  </button>
                </div>
              ) : null}
              {dictationEnabled ? (
                <PrivateDictation
                  key={JSON.stringify([principal.id, thread?.id, dictationDisabled])}
                  principalId={principal.id}
                  threadId={thread?.id}
                  disabled={dictationDisabled}
                  hasDraft={draft.length > 0}
                  addTranscript={(text) => {
                    if (!isPrivateViewCurrent()) return false;
                    const previous = currentDraft.current;
                    const next = previous
                      ? `${previous}\n\n${text}`
                      : text;
                    if (next.length > maxPrivateMessageLength) return false;
                    updateDraft(next);
                    composer.current?.focus();
                    return true;
                  }}
                />
              ) : null}
              <div className={styles.composerFooter}>
                <button
                  className={styles.aboutAi}
                  type="button"
                  onClick={() => setPanel("privacy")}
                >
                  About AI & privacy
                </button>
                <button
                  type="submit"
                  disabled={
                    !draft.trim() ||
                    unconfirmedMessage ||
                    threadCreationHold !== null ||
                    confirmingLifecycle === "new_conversation" ||
                    status !== "idle" ||
                    readStatus !== "idle"
                  }
                >
                  {status === "saving"
                    ? "Saving…"
                    : status === "reflecting"
                      ? "Reflecting…"
                      : personal
                        ? "Send"
                        : "Send privately"}
                </button>
              </div>
            </form>
          ) : null}
          <div className={styles.errorSlot} aria-live="polite">
            {((panel === "details" ? null : error) ??
            readError ??
            (reflectionError?.thread === thread
              ? reflectionError.message
              : null)) ? (
              <p className={styles.error}>
                {(panel === "details" ? null : error) ??
                  readError ??
                  reflectionError?.message}
              </p>
            ) : null}
          </div>
        </div>
      </section>
    </div>
  );
  return withPersonalTools(chat, chatPromptsDisabled);
}
