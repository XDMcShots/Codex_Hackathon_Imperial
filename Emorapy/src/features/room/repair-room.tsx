"use client";

import { ConversationDrawer } from "@/features/chats/conversation-drawer";
import { useConversationSessionDenial } from "@/features/chats/conversation-workspace";
import {
  useAutoGrowChatInput,
  useChatTranscript,
} from "@/features/chats/use-chat-viewport";

import {
  Activity,
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type FormEvent,
  type MouseEvent as ReactMouseEvent,
} from "react";
import { z } from "zod";
import {
  CaretRight,
  ChatsCircle,
  FileText,
  FirstAid,
  FolderOpen,
  Handshake,
  LockKey,
  ShieldCheck,
  SlidersHorizontal,
  Sparkle,
  UsersThree,
} from "@phosphor-icons/react";

import type {
  DirectMentionRequestStatus,
  RoomCharterMode,
  RoomCharterTriggerId,
  RoomEventReadModel,
  RoomFacilitatorRequestKind,
  RoomMessageCommittedEvent,
  RoomReadModel,
  RoomSnapshotChangedEvent,
  RoomSupportArea,
} from "@/shared/contracts/room";
import { hasDirectEmorapyMention } from "@/shared/contracts/direct-mention";
import type {
  SharedMemoryActorReadModel,
  SharedMemoryReadModel,
} from "@/shared/contracts/memory";
import type { RelationshipLifecycleReadModel } from "@/shared/contracts/relationship";
import type { ClosureReadModel } from "@/shared/contracts/closure";
import type { RepairPlanDesignReadModel } from "@/shared/contracts/repair-plan-design";

import { focusAuthenticatedPage } from "@/features/session/focus-authenticated-page";

import styles from "./room.module.css";
import { AgreementCard } from "./agreement-card";
import { roomModeLabel } from "@/features/ai-naming/ai-names";
import { MessageTime } from "@/features/time/viewer-time";
import { FacilitatorMessage } from "./facilitator-message";
import { clusterPlacement, roomMessageClusters } from "./message-clusters";
import { PerspectiveExchangeCard } from "./perspective-exchange-card";
import { preserveExchangeDraft } from "./preserve-exchange-draft";
import { preserveExchangeDecision } from "./preserve-exchange-decision";
import { RepairPlanDesignExperience } from "./repair-plan-design-experience";
import { SharedFrameCard } from "./shared-frame-card";
import {
  SharedMemoryPanel,
  type SharedMemoryCorrectionDraft,
} from "./shared-memory-panel";
import { SharedLongHistoryPanel } from "./shared-long-history-panel";
import {
  canonicalGuideClarificationRequest,
  hasCanonicalEmorapyAddress,
  insertCanonicalEmorapyAddress,
  restoreRoomDraft,
  roomDraftStorageKey as createRoomDraftStorageKey,
  serializeRoomDraft,
} from "./room-draft-storage";
import { TrustLedger } from "./trust-ledger";
import { useSharedSourceChange } from "./use-shared-source-change";
import { useSharedBackgroundRequestStatus } from "./use-shared-background-request-status";
import {
  readConfirmedMessageReceipt,
  type MessageAttempt,
} from "./shared-message-attempt";
import { ClosurePanel } from "@/features/closure/closure-panel";
import { ClosureView } from "@/features/closure/closure-view";
import { RelationshipLifecyclePanel } from "@/features/relationship/relationship-lifecycle-panel";
import { SafetyHoldUnavailable } from "@/features/safety/safety-hold-unavailable";
import { SafetyPanel } from "@/features/safety/safety-panel";
import {
  safetyHoldCopy,
  type SafetyReadModel,
} from "@/shared/contracts/safety";

type Envelope<T> = Readonly<{ data: T }>;
type ErrorPayload = Readonly<{
  error?: Readonly<{ code?: string; message?: string; currentState?: string }>;
}>;
type ConnectionState = "connecting" | "live" | "reconnecting" | "offline";
const eventSourceOpenState = 1;
type SourceReconciliationHold = Readonly<{
  generation: number;
  phase: "submitting" | "confirmed" | "rejected" | "unconfirmed";
  minimumRoomVersion: number | null;
}>;
type ConnectionReconciliationHold = Readonly<{
  generation: number;
  minimumRoomVersion: number;
}>;

function frameMatchesMemory(
  room: RoomReadModel,
  memory: SharedMemoryReadModel,
) {
  return (room.sharedFrame?.memorySources ?? []).every((source) =>
    memory.items.some(
      (item) =>
        item.id === source.memoryItemId &&
        item.version === source.sourceVersion &&
        item.status === "active",
    ),
  );
}

function memoryFramePending(
  room: RoomReadModel,
  memory: SharedMemoryReadModel | null,
) {
  return Boolean(
    (room.sharedFrame?.memorySources.length ?? 0) > 0 &&
    (!memory || !frameMatchesMemory(room, memory)),
  );
}

function memoryAiPending(
  room: RoomReadModel,
  memory: SharedMemoryReadModel | null,
  hasMemoryPanel: boolean,
) {
  return Boolean(
    hasMemoryPanel &&
    !memory &&
    room.messages.some(
      (message) => message.authorType === "shared_facilitator",
    ),
  );
}

function hasCurrentDerivedSupport(room: RoomReadModel) {
  return !room.unavailableSupport.some((area) =>
    [
      "shared_frame",
      "shared_source_history",
      "facilitator_history",
      "agreement",
    ].includes(area),
  );
}

function sourceReadbackCanResolve(
  room: RoomReadModel,
  hold: SourceReconciliationHold,
) {
  return (
    (hold.phase === "confirmed" || hold.phase === "rejected") &&
    (hold.minimumRoomVersion === null ||
      room.roomVersion >= hold.minimumRoomVersion) &&
    hasCurrentDerivedSupport(room)
  );
}
type AccessState =
  | "case_closed"
  | "safety_hold"
  | "paused"
  | "unlinked"
  | "unavailable"
  | "revalidate_room";
function isRoomLifecycleDenial(code: string | undefined) {
  return [
    "case_closed",
    "relationship_unlinked",
    "safety_hold",
    "relationship_paused",
  ].includes(code ?? "");
}
function isMessagePrecommitRejection(status: number, code: string | undefined) {
  return (
    (status === 400 && code === "invalid_request") ||
    (status === 413 && code === "request_too_large") ||
    (status === 429 && code === "rate_limited") ||
    (status === 409 &&
      [
        "stale_version",
        "invalid_transition",
        "consent_required",
        "charter_required",
      ].includes(code ?? ""))
  );
}
type MobileSupportTab = "work" | "context" | "room";
type MobileWorkTarget =
  "shared_frame" | "perspective_exchange" | "agreement" | "repair_plan";

const directMentionStatusCopy: Readonly<
  Record<Exclude<DirectMentionRequestStatus, "published">, string>
> = {
  not_started: "An AI reply has been requested but has not started.",
  pending: "No AI reply has been confirmed yet. This message remains saved.",
  withheld: "The AI reply was not added. This message remains saved.",
  delivery_unknown:
    "We could not confirm the AI response. This message remains saved. This request will not be sent again automatically.",
  unavailable: "This AI request is no longer available.",
};

const narrowRoomLayoutQuery = "(max-width: 52rem)";

function subscribeToNarrowRoomLayout(onStoreChange: () => void) {
  const media = window.matchMedia(narrowRoomLayoutQuery);
  media.addEventListener("change", onStoreChange);
  return () => media.removeEventListener("change", onStoreChange);
}

function getNarrowRoomLayoutSnapshot() {
  return window.matchMedia(narrowRoomLayoutQuery).matches;
}

function getServerNarrowRoomLayoutSnapshot() {
  return false;
}

const supportAreaLabels: Record<RoomSupportArea, string> = {
  shared_frame: "shared summary",
  shared_source_history: "shared source history",
  facilitator_history: "facilitator history",
  perspective_exchange: "perspective exchange",
  agreement: "agreement",
  activity: "activity",
  repair_plan: "Repair Plan support",
  safety: "safety",
  shared_memory: "shared memory",
  relationship: "relationship controls",
};
type InterventionResult = Readonly<{
  message: Extract<
    RoomReadModel["messages"][number],
    { authorType: "shared_facilitator" }
  >;
  roomVersion: number;
}>;

type DirectMentionSource = Readonly<{
  id: string;
  version: number;
  actor: string;
  text: string;
}>;

type SharedDirectMentionStopAttempt = Readonly<{
  actorId: string;
  roomId: string;
  caseId: string;
  sourceMessageId: string;
  sourceMessageVersion: number;
  idempotencyKey: string;
  phase: "sending" | "unconfirmed";
}>;

const directMentionSuccessShape = z.object({
  data: z.object({
    roomVersion: z.number().int().positive(),
    message: z.object({
      id: z.string().min(1),
      authorType: z.literal("shared_facilitator"),
      authorUserId: z.null(),
      authorDisplayName: z.literal("Shared Facilitator"),
      authorAvatarKey: z.literal("emorapy"),
      isCurrentUser: z.literal(false),
      messageType: z.literal("facilitator_intervention"),
      text: z.string(),
      status: z.literal("saved"),
      version: z.number().int().positive(),
      createdAt: z.string(),
      intervention: z.object({
        id: z.string().min(1),
        triggerId: z.literal("explicit_mention"),
        charterRuleId: z.literal("direct_mention_v1"),
        timing: z.literal("direct_request"),
        requestedByDisplayName: z.string().nullable(),
        contextBoundary: z.string(),
        rationale: z.string(),
        triggerLabel: z.string(),
        charterMode: z.enum(["mention", "guide"]),
        sources: z.array(
          z.object({
            sourceId: z.string(),
            sourceVersion: z.number().int().positive(),
            sourceUserId: z.string().nullable(),
            label: z.string(),
            text: z.string(),
            authority: z.string(),
            usedInResponse: z.boolean(),
          }),
        ),
        uncertainties: z.array(z.string()),
        proposedSummary: z.object({ text: z.string() }).nullable(),
        moduleOffer: z.object({ purpose: z.string() }).nullable(),
      }),
    }),
  }),
  receipt: z.object({
    operationId: z.uuid(),
    commandType: z.literal("shared_intervention.request"),
    targetId: z.uuid(),
    resultingVersion: z.number().int().positive(),
    idempotencyStatus: z.enum(["created", "replayed"]),
    committedAt: z.iso.datetime(),
  }),
});

function hasDirectMentionSource(
  message: InterventionResult["message"],
  source: DirectMentionSource,
) {
  const matching = message.intervention.sources.filter(
    (item) => item.sourceId === `message:${source.id}:v${source.version}`,
  );
  return (
    matching.length === 1 &&
    matching[0]?.sourceVersion === source.version &&
    matching[0]?.sourceUserId === source.actor &&
    matching[0]?.authority === "shared_human_message" &&
    matching[0]?.text === source.text
  );
}
type SavedFrameBoundary = Readonly<{
  id: string;
  version: number;
  manifestHash: string;
  roomVersion: number;
}>;
type FrameAttempt = Readonly<{
  actor: string;
  key: string;
  body: string;
  expectedRoomVersion: number;
}>;

function matchesSavedFrame(room: RoomReadModel, saved: SavedFrameBoundary) {
  return (
    !room.unavailableSupport.includes("shared_frame") &&
    room.roomVersion >= saved.roomVersion &&
    room.sharedFrame?.id === saved.id &&
    room.sharedFrame.version === saved.version &&
    room.sharedFrame.manifestHash === saved.manifestHash
  );
}

function markFacilitatorRequestPublished(
  messages: RoomReadModel["messages"],
  requestId: string,
) {
  return messages.map((message) =>
    message.authorType === "human" && message.id === requestId
      ? {
          ...message,
          facilitatorRequestStatus: "published" as const,
          facilitatorRequestRecoverable: false,
        }
      : message,
  );
}

function hasMatchingSavedFacilitatorReply(
  room: RoomReadModel,
  result: InterventionResult,
) {
  return (
    room.roomVersion >= result.roomVersion &&
    room.messages.some(
      (message) =>
        message.authorType === "shared_facilitator" &&
        message.id === result.message.id &&
        message.version === result.message.version &&
        message.intervention.id === result.message.intervention.id,
    )
  );
}

function hasMatchingSavedDirectMentionReply(
  room: RoomReadModel,
  result: InterventionResult,
  source: DirectMentionSource,
) {
  const human = room.messages.find((message) => message.id === source.id);
  return (
    human?.authorType === "human" &&
    human.authorUserId === source.actor &&
    human.version === source.version &&
    human.text === source.text &&
    human.facilitatorRequestStatus === "published" &&
    room.roomVersion >= result.roomVersion &&
    room.messages.some(
      (message) =>
        message.authorType === "shared_facilitator" &&
        message.id === result.message.id &&
        message.version === result.message.version &&
        message.text === result.message.text &&
        message.intervention.id === result.message.intervention.id &&
        message.intervention.triggerId === "explicit_mention" &&
        message.intervention.charterRuleId === "direct_mention_v1" &&
        message.intervention.timing === "direct_request" &&
        hasDirectMentionSource(message, source),
    )
  );
}

class RoomLoadError extends Error {
  constructor(
    readonly status: number,
    readonly code?: string,
  ) {
    super("The room could not refresh.");
  }
}

class DirectMentionDeadlineExceeded extends Error {}

const messageSavedNotice = "Message saved.";

function hasDecisiveDirectMentionStatus(
  room: RoomReadModel,
  messageId: string,
) {
  const source = room.messages.find((message) => message.id === messageId);
  return (
    source?.authorType === "human" &&
    source.facilitatorRequestKind === "direct_conversation" &&
    (source.facilitatorRequestStatus === "withheld" ||
      source.facilitatorRequestStatus === "delivery_unknown" ||
      source.facilitatorRequestStatus === "published")
  );
}

function hasDecisiveGuideStatus(room: RoomReadModel, messageId: string) {
  const source = room.messages.find((message) => message.id === messageId);
  return (
    source?.authorType === "human" &&
    source.facilitatorRequestKind === "selected_message_clarification" &&
    source.facilitatorRequestRecoverable === false
  );
}

function accessStateFromError(error: unknown): AccessState | null {
  if (!(error instanceof RoomLoadError)) return null;
  return [401, 403, 404].includes(error.status) ||
    [
      "principal_changed",
      "case_closed",
      "safety_hold",
      "relationship_paused",
      "relationship_unlinked",
    ].includes(error.code ?? "")
    ? "revalidate_room"
    : null;
}

export function RepairRoom({
  initialRoom,
  initialSafety,
  initialSharedMemory,
  initialLifecycle,
  initialRepairPlanDesign = null,
  initialRepairPlanDesignUnavailable = false,
  unavailableSupport = [],
}: Readonly<{
  initialRoom: RoomReadModel;
  initialSafety: SafetyReadModel | null;
  initialSharedMemory: SharedMemoryActorReadModel | null;
  initialLifecycle: RelationshipLifecycleReadModel | null;
  initialRepairPlanDesign?: RepairPlanDesignReadModel | null;
  initialRepairPlanDesignUnavailable?: boolean;
  unavailableSupport?: readonly RoomSupportArea[];
}>) {
  const denyWorkspaceSession = useConversationSessionDenial();
  const [room, setRoom] = useState(initialRoom);
  const [sourceHold, setSourceHold] = useState<SourceReconciliationHold | null>(
    null,
  );
  const [connectionHold, setConnectionHold] =
    useState<ConnectionReconciliationHold | null>(() =>
      initialRoom.interaction === "active"
        ? { generation: 0, minimumRoomVersion: initialRoom.roomVersion }
        : null,
    );
  const [toolsNeedExplicitReload, setToolsNeedExplicitReload] = useState(false);
  const [memorySnapshot, setMemorySnapshot] =
    useState<SharedMemoryReadModel | null>(null);
  const memorySnapshotRef = useRef<SharedMemoryReadModel | null>(null);
  const [memoryExpiryHold, setMemoryExpiryHold] = useState(false);
  const [memoryRateLimitTerminal, setMemoryRateLimitTerminal] = useState(false);
  const initialMemoryUnavailable = unavailableSupport.includes("shared_memory");
  const [frozenTools, setFrozenTools] = useState<Readonly<{
    room: RoomReadModel;
    repairPlanDesign: RepairPlanDesignReadModel | null;
  }> | null>(null);
  const sourceOrConnectionHold = Boolean(sourceHold || connectionHold);
  const memoryDependentPending = memoryFramePending(room, memorySnapshot);
  const memoryAiUnverified = memoryAiPending(
    room,
    memorySnapshot,
    Boolean(initialSharedMemory) || initialMemoryUnavailable,
  );
  const derivedHold =
    sourceOrConnectionHold ||
    memoryDependentPending ||
    (memoryExpiryHold && (room.sharedFrame?.memorySources.length ?? 0) > 0);
  const aiContentHeld = derivedHold || memoryExpiryHold || memoryAiUnverified;
  const aiDispatchHeld =
    aiContentHeld ||
    ((Boolean(initialSharedMemory) || initialMemoryUnavailable) &&
      !memorySnapshot);
  // The Memory panel must remain mounted while its first read is pending.
  const toolsUnavailable = sourceOrConnectionHold || toolsNeedExplicitReload;
  const [supportNeedsReload, setSupportNeedsReload] = useState(false);
  const supportNeedsReloadRef = useRef(false);
  const [memoryNeedsReload, setMemoryNeedsReload] = useState(false);
  const [memoryCommandUnconfirmed, setMemoryCommandUnconfirmed] =
    useState(false);
  const memoryCommandUnconfirmedRef = useRef(false);
  const memoryNeedsReloadRef = useRef(false);
  const memoryReadPendingRef = useRef(0);
  const memoryCommandActiveRef = useRef(false);
  const memoryPageGenerationRef = useRef(0);
  const [memoryCorrectionDraft, setMemoryCorrectionDraft] =
    useState<SharedMemoryCorrectionDraft>({ itemId: null, text: "" });
  const holdSharedMemory = useCallback(
    (reason?: "rate_limited") => {
      if (!initialSharedMemory) return;
      if (reason === "rate_limited") setMemoryRateLimitTerminal(true);
      if (memoryNeedsReloadRef.current) return;
      if (memoryCommandActiveRef.current) {
        memoryCommandUnconfirmedRef.current = true;
        setMemoryCommandUnconfirmed(true);
      }
      memorySnapshotRef.current = null;
      setMemorySnapshot(null);
      memoryNeedsReloadRef.current = true;
      setMemoryNeedsReload(true);
    },
    [initialSharedMemory],
  );
  const [safety, setSafety] = useState(initialSafety);
  const [relationshipLifecycle, setRelationshipLifecycle] =
    useState(initialLifecycle);
  const [draft, setDraft] = useState("");
  const [facilitatorRequestKind, setFacilitatorRequestKind] =
    useState<RoomFacilitatorRequestKind | null>(null);
  // Send stays disabled for a typed leading address until Emorapy is chosen;
  // say why instead of leaving the participant with a silent disabled button.
  const unchosenEmorapyAddressHint =
    facilitatorRequestKind === null && hasDirectEmorapyMention(draft.trim())
      ? room.aiOperations.directConversation.state === "available"
        ? "To ask Emorapy, choose @ Emorapy. To send this as an ordinary message, remove the leading @Emorapy."
        : "Emorapy can't be asked in this Room right now. Remove the leading @Emorapy to send this as an ordinary message."
      : null;
  const facilitatorRequestKindRef = useRef<RoomFacilitatorRequestKind | null>(
    null,
  );
  const directRequestSelected =
    facilitatorRequestKind === "direct_conversation";
  const selectedGuideRequest =
    facilitatorRequestKind === "selected_message_clarification";
  const [draftRestored, setDraftRestored] = useState(false);
  const [pendingText, setPendingText] = useState<string | null>(null);
  const [unconfirmedMessage, setUnconfirmedMessage] =
    useState<MessageAttempt | null>(null);
  const [messageRejected, setMessageRejected] = useState(false);
  const [checkingMessage, setCheckingMessage] = useState(false);
  const [retryingOriginalMessage, setRetryingOriginalMessage] = useState(false);
  const [originalRetryAvailable, setOriginalRetryAvailable] = useState(false);
  const messageInFlightRef = useRef(false);
  const messageCheckInFlightRef = useRef(false);
  const unconfirmedMessageRef = useRef<MessageAttempt | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [olderPageNotice, setOlderPageNotice] = useState<string | null>(null);
  const [draftRecoveryNotice, setDraftRecoveryNotice] = useState<string | null>(
    null,
  );
  const [refreshing, setRefreshing] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [connectionState, setConnectionState] =
    useState<ConnectionState>("connecting");
  const [repairPlanRefreshKey, setRepairPlanRefreshKey] = useState(0);
  const [repairPlanDesign, setRepairPlanDesign] =
    useState<RepairPlanDesignReadModel | null>(initialRepairPlanDesign ?? null);
  const repairPlanDesignRef = useRef(repairPlanDesign);
  const isNarrowScreen = useSyncExternalStore(
    subscribeToNarrowRoomLayout,
    getNarrowRoomLayoutSnapshot,
    getServerNarrowRoomLayoutSnapshot,
  );
  const [mobileSupportOpen, setMobileSupportOpen] = useState(false);
  const [aiActivityOpen, setAiActivityOpen] = useState(false);
  const supportUsesTabs = true;
  const [mobileSupportTab, setMobileSupportTab] =
    useState<MobileSupportTab>("work");
  const [mobileExpandedWorkTarget, setMobileExpandedWorkTarget] =
    useState<MobileWorkTarget | null>(null);
  const [accessState, setAccessStateValue] = useState<AccessState | null>(null);
  const [sharedRequestScopeEpoch, setSharedRequestScopeEpoch] = useState(0);
  const accessStateRef = useRef<AccessState | null>(null);
  const accessGenerationRef = useRef(0);
  const sourceGenerationRef = useRef(0);
  const connectionGenerationRef = useRef(0);
  const bumpSharedRequestScopeEpoch = useCallback(() => {
    setSharedRequestScopeEpoch(
      accessGenerationRef.current +
        sourceGenerationRef.current +
        connectionGenerationRef.current,
    );
  }, []);
  const setAccessState = useCallback(
    (next: AccessState | null) => {
      if (accessStateRef.current !== next) {
        accessGenerationRef.current += 1;
        accessStateRef.current = next;
        bumpSharedRequestScopeEpoch();
      }
      setAccessStateValue(next);
    },
    [bumpSharedRequestScopeEpoch],
  );
  const [roomRefreshNotice, setRoomRefreshNotice] = useState<string | null>(
    null,
  );
  function setLifecycleAccessState(next: AccessState | null) {
    if (accessStateRef.current !== "revalidate_room") setAccessState(next);
  }
  const [closure, setClosure] = useState<ClosureReadModel | null>(null);
  const [closureConfirmed, setClosureConfirmed] = useState(false);
  const [closureUnconfirmed, setClosureUnconfirmed] = useState(false);
  const [charterBusy, setCharterBusy] = useState(false);
  const [charterNotice, setCharterNotice] = useState<string | null>(null);
  const [frameBusy, setFrameBusy] = useState(false);
  const [frameNotice, setFrameNotice] = useState<string | null>(null);
  const [frameReadbackPending, setFrameReadbackPending] = useState(false);
  const [frameUnknown, setFrameUnknown] = useState(false);
  const [interventionBusy, setInterventionBusy] = useState(false);
  const [interventionNotice, setInterventionNotice] = useState<string | null>(
    null,
  );
  const [unconfirmedDirectMentions, setUnconfirmedDirectMentions] = useState<
    ReadonlySet<string>
  >(() => new Set());
  const [uncertainDirectMentions, setUncertainDirectMentions] = useState<
    ReadonlySet<string>
  >(() => new Set());
  const uncertainDirectMentionsRef = useRef(new Set<string>());
  const recordedDirectMentionsRef = useRef(
    new Map<
      string,
      { result: InterventionResult; source: DirectMentionSource }
    >(),
  );
  const [recordedDirectMentions, setRecordedDirectMentions] = useState<
    ReadonlySet<string>
  >(() => new Set());
  const inFlightDirectMentionsRef = useRef(new Set<string>());
  const [checkedUnknownDirectMentions, setCheckedUnknownDirectMentions] =
    useState<ReadonlySet<string>>(() => new Set());
  const [checkingFakeClaim, setCheckingFakeClaim] = useState(false);
  const [unconfirmedGuideRequests, setUnconfirmedGuideRequests] = useState<
    ReadonlySet<string>
  >(() => new Set());
  const [sharedDirectMentionStopAttempts, setSharedDirectMentionStopAttempts] =
    useState<ReadonlyMap<string, SharedDirectMentionStopAttempt>>(
      () => new Map(),
    );
  const sharedDirectMentionStopAttemptsRef = useRef(
    new Map<string, SharedDirectMentionStopAttempt>(),
  );
  const setSharedDirectMentionStopAttempt = (
    sourceMessageId: string,
    attempt: SharedDirectMentionStopAttempt | null,
    expectedKey?: string,
  ) => {
    const current =
      sharedDirectMentionStopAttemptsRef.current.get(sourceMessageId);
    if (expectedKey !== undefined && current?.idempotencyKey !== expectedKey)
      return;
    const next = new Map(sharedDirectMentionStopAttemptsRef.current);
    if (attempt) next.set(sourceMessageId, attempt);
    else next.delete(sourceMessageId);
    sharedDirectMentionStopAttemptsRef.current = next;
    setSharedDirectMentionStopAttempts(next);
  };
  const [sharedFrameExpanded, setSharedFrameExpanded] = useState(
    Boolean(initialRoom.sharedFrame),
  );
  const [perspectiveExpanded, setPerspectiveExpanded] = useState(
    Boolean(
      initialRoom.perspectiveExchange &&
      !["declined", "left", "completed"].includes(
        initialRoom.perspectiveExchange.status,
      ),
    ),
  );
  const [agreementExpanded, setAgreementExpanded] = useState(
    Boolean(initialRoom.agreement?.pending || initialRoom.agreement?.active),
  );
  const [repairPlanExpanded, setRepairPlanExpanded] = useState(
    Boolean(
      initialRoom.activity ||
      (initialRepairPlanDesign &&
        initialRepairPlanDesign.readiness !== "temporarily_unavailable" &&
        (initialRepairPlanDesign.currentSession ||
          initialRepairPlanDesign.startContext)),
    ),
  );
  const [replyTarget, setReplyTarget] = useState<Extract<
    RoomReadModel["messages"][number],
    { authorType: "human" }
  > | null>(null);
  const clientMessageId = useRef(crypto.randomUUID());
  const idempotencyKey = useRef(`room_message_${crypto.randomUUID()}`);
  const draftRevisionRef = useRef(0);
  const composerRef = useRef<HTMLTextAreaElement>(null);
  const roomNoticesRef = useRef<HTMLDivElement>(null);
  const {
    attachTranscript: attachTranscriptRef,
    onScroll: onTranscriptScroll,
    showLatest: showLatestMessages,
    scrollToLatest: scrollToLatestMessage,
    prepareOlderPage: prepareOlderMessagePage,
    cancelOlderPage: cancelOlderMessagePage,
    followOwnSend: followOwnMessage,
  } = useChatTranscript(
    `${initialRoom.roomId}:${accessState ?? room.interaction}`,
    `${room.roomVersion}:${room.messages[0]?.id ?? ""}:${room.messages.length}:${Boolean(pendingText)}`,
  );
  useAutoGrowChatInput(composerRef, draft);
  const mobileSupportTriggerRef = useRef<HTMLButtonElement>(null);
  const safetyDetailsRef = useRef<HTMLDetailsElement>(null);
  const safetySummaryRef = useRef<HTMLElement>(null);
  const sharedFrameDetailsRef = useRef<HTMLDetailsElement>(null);
  const sharedFrameSummaryRef = useRef<HTMLElement>(null);
  const roomRef = useRef(initialRoom);
  const sourceHoldRef = useRef<SourceReconciliationHold | null>(null);
  const roomReadGenerationsRef = useRef(new WeakMap<RoomReadModel, number>());
  const connectionHoldRef = useRef<ConnectionReconciliationHold | null>(
    connectionHold,
  );
  const streamOpenRef = useRef(false);
  const connectionReadGenerationsRef = useRef(
    new WeakMap<RoomReadModel, number>(),
  );
  const toolsNeedExplicitReloadRef = useRef(false);
  const memoryExpiryHoldRef = useRef(false);
  const requestRecoveryRef = useRef<(() => void) | null>(null);
  const savedFrameRef = useRef<SavedFrameBoundary | null>(null);
  const frameAttemptRef = useRef<FrameAttempt | null>(null);
  const frameInFlightRef = useRef(false);
  const mountedRef = useRef(true);
  const holdExpiredMemory = useCallback(() => {
    if (!mountedRef.current) return;
    holdSharedMemory();
    memoryExpiryHoldRef.current = true;
    setMemoryExpiryHold(true);
  }, [holdSharedMemory]);
  const acceptMemorySnapshot = useCallback(
    (snapshot: SharedMemoryReadModel) => {
      if (
        !mountedRef.current ||
        memoryExpiryHoldRef.current ||
        memoryCommandUnconfirmedRef.current
      )
        return false;
      if (!frameMatchesMemory(roomRef.current, snapshot)) return false;
      memorySnapshotRef.current = snapshot;
      setMemorySnapshot(snapshot);
      return true;
    },
    [],
  );
  const beginMemoryRead = useCallback(() => {
    memorySnapshotRef.current = null;
    setMemorySnapshot(null);
  }, []);
  useEffect(() => {
    if (memorySnapshot && !frameMatchesMemory(room, memorySnapshot))
      holdExpiredMemory();
  }, [holdExpiredMemory, memorySnapshot, room]);
  useEffect(() => {
    if (
      !initialSharedMemory &&
      (room.sharedFrame?.memorySources.length ?? 0) > 0
    )
      holdExpiredMemory();
  }, [holdExpiredMemory, initialSharedMemory, room.sharedFrame]);
  const denyRoomSession = useCallback(() => {
    if (!mountedRef.current) return;
    if (denyWorkspaceSession) denyWorkspaceSession();
    else setAccessState("revalidate_room");
  }, [denyWorkspaceSession, setAccessState]);
  const denyLongHistoryAccess = useCallback(() => {
    if (mountedRef.current) setAccessState("revalidate_room");
  }, [setAccessState]);
  const memoryAuthorityToken = useCallback((readOnly = false) => {
    if (
      !mountedRef.current ||
      accessStateRef.current ||
      sourceHoldRef.current ||
      connectionHoldRef.current ||
      memoryExpiryHoldRef.current ||
      memoryCommandUnconfirmedRef.current ||
      (!readOnly && supportNeedsReloadRef.current) ||
      (!readOnly && toolsNeedExplicitReloadRef.current) ||
      document.hidden ||
      document.documentElement.hasAttribute("data-authenticated-page-stale") ||
      document.documentElement.hasAttribute(
        "data-authenticated-principal-invalid",
      )
    )
      return null;
    return `${accessGenerationRef.current}:${sourceGenerationRef.current}:${connectionGenerationRef.current}:${memoryPageGenerationRef.current}`;
  }, []);
  const memoryReadAuthorityToken = useCallback(
    () => memoryAuthorityToken(true),
    [memoryAuthorityToken],
  );
  useEffect(() => {
    const invalidatePending = () => {
      memoryPageGenerationRef.current += 1;
      if (memoryReadPendingRef.current > 0 || memoryCommandActiveRef.current)
        holdSharedMemory();
    };
    const onVisibility = () => {
      if (document.hidden) invalidatePending();
    };
    const observer = new MutationObserver((records) => {
      if (records.some((record) => record.oldValue === null))
        invalidatePending();
    });
    observer.observe(document.documentElement, {
      attributes: true,
      attributeOldValue: true,
      attributeFilter: [
        "data-authenticated-page-stale",
        "data-authenticated-principal-invalid",
      ],
    });
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", invalidatePending);
    return () => {
      observer.disconnect();
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", invalidatePending);
    };
  }, [holdSharedMemory]);
  const charterOperationRef = useRef<{
    fingerprint: string;
    key: string;
  } | null>(null);
  const frameOperationRef = useRef(`shared_frame_${crypto.randomUUID()}`);
  const caseId = initialRoom.caseId;
  const roomId = initialRoom.roomId;
  const actorUserId =
    initialRoom.participants.find((participant) => participant.isCurrentUser)
      ?.id ?? null;
  const draftStorageKey = actorUserId
    ? createRoomDraftStorageKey(actorUserId, roomId)
    : null;
  const noteConnectionLoss = useCallback(
    (observedVersion?: number) => {
      if (memoryCommandActiveRef.current) holdSharedMemory();
      beginMemoryRead();
      const hold: ConnectionReconciliationHold = {
        generation: ++connectionGenerationRef.current,
        minimumRoomVersion: Math.max(
          connectionHoldRef.current?.minimumRoomVersion ?? 0,
          roomRef.current.roomVersion,
          observedVersion ?? 0,
        ),
      };
      bumpSharedRequestScopeEpoch();
      connectionHoldRef.current = hold;
      setConnectionHold(hold);
      const toolSnapshot = {
        room: roomRef.current,
        repairPlanDesign: repairPlanDesignRef.current,
      };
      setFrozenTools((current) => current ?? toolSnapshot);
      toolsNeedExplicitReloadRef.current = true;
      setToolsNeedExplicitReload(true);
      setMobileSupportTab("room");
      setMobileSupportOpen(false);
      setAiActivityOpen(false);
    },
    [
      beginMemoryRead,
      bumpSharedRequestScopeEpoch,
      holdSharedMemory,
      setFrozenTools,
    ],
  );
  const isDerivedHeld = useCallback(
    () =>
      Boolean(
        sourceHoldRef.current ||
        connectionHoldRef.current ||
        memoryExpiryHoldRef.current ||
        memoryFramePending(roomRef.current, memorySnapshotRef.current) ||
        memoryAiPending(
          roomRef.current,
          memorySnapshotRef.current,
          Boolean(initialSharedMemory) || initialMemoryUnavailable,
        ) ||
        ((Boolean(initialSharedMemory) || initialMemoryUnavailable) &&
          !memorySnapshotRef.current),
      ),
    [initialSharedMemory, initialMemoryUnavailable],
  );
  const beginSourceChange = useCallback(() => {
    if (sourceHoldRef.current || connectionHoldRef.current) return false;
    if (memoryCommandActiveRef.current) holdSharedMemory();
    beginMemoryRead();
    const hold: SourceReconciliationHold = {
      generation: ++sourceGenerationRef.current,
      phase: "submitting",
      minimumRoomVersion: null,
    };
    bumpSharedRequestScopeEpoch();
    sourceHoldRef.current = hold;
    setSourceHold(hold);
    setMobileSupportTab("room");
    setAiActivityOpen(false);
    return true;
  }, [beginMemoryRead, bumpSharedRequestScopeEpoch, holdSharedMemory]);

  const confirmSourceChange = useCallback(
    (change: {
      operationId: string;
      roomVersion: number;
      action: "corrected" | "withdrawn";
    }) => {
      const previous = sourceHoldRef.current;
      const hold: SourceReconciliationHold = {
        generation: ++sourceGenerationRef.current,
        phase: "confirmed",
        minimumRoomVersion: Math.max(
          previous?.minimumRoomVersion ?? 0,
          change.roomVersion,
        ),
      };
      bumpSharedRequestScopeEpoch();
      sourceHoldRef.current = hold;
      setSourceHold(hold);
    },
    [bumpSharedRequestScopeEpoch],
  );

  const rejectSourceChange = useCallback(
    (knownNoCommit: boolean, accessDenied: boolean) => {
      const previous = sourceHoldRef.current;
      if (previous) {
        const hold: SourceReconciliationHold = {
          generation: ++sourceGenerationRef.current,
          phase: knownNoCommit ? "rejected" : "unconfirmed",
          minimumRoomVersion: previous.minimumRoomVersion,
        };
        bumpSharedRequestScopeEpoch();
        sourceHoldRef.current = hold;
        setSourceHold(hold);
      }
      if (accessDenied) setAccessState("revalidate_room");
    },
    [bumpSharedRequestScopeEpoch, setAccessState],
  );

  const noteSourceInvalidation = useCallback(
    (roomVersion: number) => {
      if (memoryCommandActiveRef.current) holdSharedMemory();
      beginMemoryRead();
      const previous = sourceHoldRef.current;
      const hold: SourceReconciliationHold = {
        generation: ++sourceGenerationRef.current,
        phase:
          previous?.phase === "submitting" || previous?.phase === "unconfirmed"
            ? previous.phase
            : "confirmed",
        minimumRoomVersion: Math.max(
          previous?.minimumRoomVersion ?? 0,
          roomVersion,
        ),
      };
      bumpSharedRequestScopeEpoch();
      sourceHoldRef.current = hold;
      setSourceHold(hold);
      setMobileSupportTab("room");
      setAiActivityOpen(false);
    },
    [beginMemoryRead, bumpSharedRequestScopeEpoch, holdSharedMemory],
  );
  const unavailableSupportAreas = [
    ...new Set([
      ...unavailableSupport,
      ...room.unavailableSupport,
      ...(initialRepairPlanDesignUnavailable ? (["repair_plan"] as const) : []),
    ]),
  ];
  const toolsRoom = frozenTools?.room ?? room;
  const toolsRepairPlanDesign = frozenTools
    ? frozenTools.repairPlanDesign
    : repairPlanDesign;
  const availableRepairPlanDesign =
    supportNeedsReload ||
    toolsRepairPlanDesign?.readiness === "temporarily_unavailable"
      ? null
      : toolsRepairPlanDesign;
  const showRepairPlanDesign = availableRepairPlanDesign !== null;
  const activePerspectiveExchange =
    toolsRoom.perspectiveExchange &&
    !["declined", "left", "completed"].includes(
      toolsRoom.perspectiveExchange.status,
    );
  const mobileCurrentWork: Readonly<{
    label: string;
    state: string;
    target: MobileWorkTarget;
  }> | null = toolsUnavailable
    ? null
    : activePerspectiveExchange
      ? {
          label: "Perspective Exchange",
          state: "Active together",
          target: "perspective_exchange",
        }
      : room.agreement?.pending
        ? {
            label: "Agreement",
            state: "Waiting for both people",
            target: "agreement",
          }
        : showRepairPlanDesign &&
            (repairPlanDesign?.currentSession ||
              repairPlanDesign?.startContext ||
              repairPlanDesign?.activePlan)
          ? {
              label: "Repair Plan",
              state: repairPlanDesign.activePlan
                ? "Active plan"
                : repairPlanDesign.currentSession
                  ? "Working together"
                  : "Ready to begin",
              target: "repair_plan",
            }
          : room.activity &&
              !["cancelled", "no_plan"].includes(room.activity.status)
            ? {
                label: "Repair Plan",
                state:
                  room.activity.status === "plan_active"
                    ? "Active plan"
                    : room.activity.status === "awaiting_confirmation"
                      ? "Confirmation needed"
                      : "Private selection open",
                target: "repair_plan",
              }
            : room.sharedFrame
              ? {
                  label: "Shared summary",
                  state: "Ready to review",
                  target: "shared_frame",
                }
              : null;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const closeMobileSupport = useCallback(() => {
    setMobileSupportOpen(false);
  }, []);

  const updateFacilitatorRequest = useCallback(
    (requestKind: RoomFacilitatorRequestKind | null) => {
      if (facilitatorRequestKindRef.current !== requestKind) {
        draftRevisionRef.current += 1;
      }
      facilitatorRequestKindRef.current = requestKind;
      setFacilitatorRequestKind(requestKind);
    },
    [],
  );

  const updateDirectRequestSelection = useCallback(
    (selected: boolean) => {
      updateFacilitatorRequest(selected ? "direct_conversation" : null);
    },
    [updateFacilitatorRequest],
  );

  useEffect(() => {
    const frame = window.requestAnimationFrame(() => {
      if (!draftStorageKey) {
        setDraftRestored(true);
        return;
      }
      try {
        const stored = window.sessionStorage.getItem(draftStorageKey);
        if (!stored) {
          setDraft("");
          updateFacilitatorRequest(null);
          setReplyTarget(null);
          return;
        }
        const restored = restoreRoomDraft(stored);
        const restoredReply = restored.envelope.replyTo
          ? roomRef.current.messages.find(
              (message) =>
                message.authorType === "human" &&
                message.id === restored.envelope.replyTo?.messageId &&
                message.version === restored.envelope.replyTo.messageVersion,
            )
          : null;
        const retainDirectRequest =
          restored.envelope.requestKind === "direct_conversation" &&
          hasCanonicalEmorapyAddress(restored.envelope.text) &&
          roomRef.current.aiOperations.directConversation.state === "available";
        const retainSelectedGuide = Boolean(
          restored.envelope.requestKind === "selected_message_clarification" &&
          restored.envelope.text === canonicalGuideClarificationRequest &&
          restoredReply?.authorType === "human" &&
          restoredReply.selectedMessageClarification?.state === "available",
        );
        setDraft(restored.envelope.text);
        updateFacilitatorRequest(
          retainDirectRequest
            ? "direct_conversation"
            : retainSelectedGuide
              ? "selected_message_clarification"
              : null,
        );
        setReplyTarget(
          restoredReply?.authorType === "human" ? restoredReply : null,
        );
        if (
          restored.restoredWithoutIntent ||
          (restored.envelope.requestKind !== null &&
            !retainDirectRequest &&
            !retainSelectedGuide)
        ) {
          setDraftRecoveryNotice(
            "Draft restored without an Emorapy request. Review it before sending.",
          );
        }
      } catch {
        setDraft("");
        updateFacilitatorRequest(null);
        setReplyTarget(null);
      } finally {
        setDraftRestored(true);
      }
    });
    return () => window.cancelAnimationFrame(frame);
  }, [draftStorageKey, updateFacilitatorRequest]);

  useEffect(() => {
    if (!draftRestored || !draftStorageKey) return;
    try {
      if (draft || replyTarget || facilitatorRequestKind) {
        window.sessionStorage.setItem(
          draftStorageKey,
          serializeRoomDraft({
            version: 3,
            text: draft,
            requestKind: facilitatorRequestKind,
            replyTo: replyTarget
              ? {
                  messageId: replyTarget.id,
                  messageVersion: replyTarget.version,
                }
              : null,
          }),
        );
      } else {
        window.sessionStorage.removeItem(draftStorageKey);
      }
    } catch {
      // The mounted draft remains usable when browser storage is unavailable.
    }
  }, [
    draft,
    draftRestored,
    draftStorageKey,
    facilitatorRequestKind,
    replyTarget,
  ]);

  useEffect(() => {
    if (!draftRestored || window.location.hash !== "#room-composer") return;
    if (!composerRef.current) return;
    return focusAuthenticatedPage(composerRef.current);
  }, [draftRestored]);

  function clearDraft() {
    draftRevisionRef.current += 1;
    if (draftStorageKey) {
      try {
        window.sessionStorage.removeItem(draftStorageKey);
      } catch {
        // The mounted draft can still be cleared when storage is unavailable.
      }
    }
    setDraft("");
    updateFacilitatorRequest(null);
    setDraftRecoveryNotice(null);
  }

  const replaceRoom = useCallback(
    (nextRoom: RoomReadModel) => {
      if (!mountedRef.current) return false;
      if (nextRoom.roomVersion < roomRef.current.roomVersion) return false;
      const readGeneration = roomReadGenerationsRef.current.get(nextRoom);
      if (
        readGeneration !== undefined &&
        readGeneration !== sourceGenerationRef.current
      ) {
        return false;
      }
      const connectionReadGeneration =
        connectionReadGenerationsRef.current.get(nextRoom);
      if (
        connectionReadGeneration !== undefined &&
        connectionReadGeneration !== connectionGenerationRef.current
      )
        return false;
      const decisionReconciled = preserveExchangeDecision(
        roomRef.current,
        nextRoom,
        actorUserId,
        Boolean(memoryAuthorityToken()),
      );
      if (!decisionReconciled) return false;
      nextRoom = decisionReconciled;
      // Draft saves do not advance roomVersion; compare their own scoped version.
      const reconciled = preserveExchangeDraft(
        roomRef.current,
        nextRoom,
        actorUserId,
        Boolean(memoryAuthorityToken()),
      );
      if (!reconciled) return false;
      nextRoom = reconciled;
      if (roomRef.current.olderCursor !== nextRoom.olderCursor) {
        setOlderPageNotice(null);
      }
      roomRef.current = nextRoom;
      if (
        facilitatorRequestKindRef.current === "direct_conversation" &&
        nextRoom.aiOperations.directConversation.state !== "available"
      ) {
        draftRevisionRef.current += 1;
        facilitatorRequestKindRef.current = null;
        setFacilitatorRequestKind(null);
        setNotice(
          "Emorapy is no longer available for this draft. The text is preserved; edit the leading address to send it as a human message.",
        );
      }
      setRoom(nextRoom);
      return true;
    },
    [actorUserId, memoryAuthorityToken],
  );

  const readRoomPage = useCallback(
    async (cursor?: string) => {
      if (!actorUserId) throw new RoomLoadError(401);
      const query = cursor ? `?cursor=${encodeURIComponent(cursor)}` : "";
      const response = await fetch(`/api/rooms/${roomId}${query}`, {
        cache: "no-store",
        headers: { "X-Emorapy-Expected-Principal": actorUserId },
      });
      if (!mountedRef.current) throw new RoomLoadError(499);
      if (response.status === 401) {
        throw new RoomLoadError(401);
      }
      if (!response.ok) {
        const payload = (await response
          .json()
          .catch(() => ({}))) as ErrorPayload;
        throw new RoomLoadError(response.status, payload.error?.code);
      }
      const result = (await response.json()) as Envelope<RoomReadModel>;
      if (!mountedRef.current) throw new RoomLoadError(499);
      if (result.data.caseId !== caseId || result.data.roomId !== roomId) {
        throw new RoomLoadError(409);
      }
      if (
        result.data.participants.find(
          (participant) => participant.isCurrentUser,
        )?.id !== actorUserId
      ) {
        throw new RoomLoadError(409, "principal_changed");
      }
      return result.data;
    },
    [actorUserId, caseId, roomId],
  );

  const loadRoomPage = useCallback(
    async (cursor?: string) => {
      const generation = sourceGenerationRef.current;
      const connectionGeneration = connectionGenerationRef.current;
      try {
        const result = await readRoomPage(cursor);
        if (
          generation !== sourceGenerationRef.current ||
          connectionGeneration !== connectionGenerationRef.current
        ) {
          throw new Error("The room changed while loading. Try again.");
        }
        roomReadGenerationsRef.current.set(result, generation);
        if (!cursor)
          connectionReadGenerationsRef.current.set(
            result,
            connectionGeneration,
          );
        return result;
      } catch (error) {
        const nextAccessState = accessStateFromError(error);
        if (error instanceof RoomLoadError && error.status === 401) {
          denyRoomSession();
        } else if (mountedRef.current && nextAccessState) {
          setAccessState(nextAccessState);
        }
        throw error;
      }
    },
    [denyRoomSession, readRoomPage, setAccessState],
  );

  const loadRoom = useCallback(() => loadRoomPage(), [loadRoomPage]);

  const connectionReadbackIsCurrent = useCallback((snapshot: RoomReadModel) => {
    const connection = connectionHoldRef.current;
    return (
      !connection ||
      (connectionReadGenerationsRef.current.get(snapshot) ===
        connection.generation &&
        snapshot.roomVersion >= connection.minimumRoomVersion &&
        hasCurrentDerivedSupport(snapshot))
    );
  }, []);

  const sourceReadbackIsCurrent = useCallback(
    (snapshot: RoomReadModel) => {
      const hold = sourceHoldRef.current;
      return (
        connectionReadbackIsCurrent(snapshot) &&
        (!hold ||
          (roomReadGenerationsRef.current.get(snapshot) === hold.generation &&
            sourceReadbackCanResolve(snapshot, hold)))
      );
    },
    [connectionReadbackIsCurrent],
  );

  const finishSourceReadback = useCallback(
    (snapshot: RoomReadModel) => {
      if (connectionHoldRef.current && snapshot.interaction === "read_only") {
        setAccessState("revalidate_room");
        return;
      }
      const hold = sourceHoldRef.current;
      if (
        hold &&
        roomReadGenerationsRef.current.get(snapshot) === hold.generation &&
        sourceReadbackCanResolve(snapshot, hold)
      ) {
        supportNeedsReloadRef.current = true;
        sourceHoldRef.current = null;
        setSourceHold(null);
        setSupportNeedsReload(true);
      }
      const connection = connectionHoldRef.current;
      if (
        connection &&
        streamOpenRef.current &&
        connectionReadGenerationsRef.current.get(snapshot) ===
          connection.generation &&
        snapshot.roomVersion >= connection.minimumRoomVersion &&
        hasCurrentDerivedSupport(snapshot)
      ) {
        connectionHoldRef.current = null;
        setConnectionHold(null);
      }
    },
    [setAccessState],
  );

  const reconcileSourceReadback = useCallback(async () => {
    const generation = sourceGenerationRef.current;
    const roomAtRead = roomRef.current;
    try {
      const snapshot = await loadRoom();
      if (generation !== sourceGenerationRef.current) return false;
      if (!sourceHoldRef.current) return true;
      if (
        roomRef.current !== roomAtRead ||
        !sourceReadbackIsCurrent(snapshot) ||
        !replaceRoom(snapshot)
      ) {
        return false;
      }
      finishSourceReadback(snapshot);
      return sourceHoldRef.current === null;
    } catch {
      return (
        generation === sourceGenerationRef.current && !sourceHoldRef.current
      );
    }
  }, [finishSourceReadback, loadRoom, replaceRoom, sourceReadbackIsCurrent]);

  const settleSavedFrame = useCallback(
    (snapshot: RoomReadModel, allowSuperseded: boolean) => {
      const saved = savedFrameRef.current;
      if (!saved || snapshot.unavailableSupport.includes("shared_frame")) {
        return false;
      }
      const matches = matchesSavedFrame(snapshot, saved);
      if (
        !matches &&
        !(allowSuperseded && snapshot.roomVersion > saved.roomVersion)
      ) {
        return false;
      }
      savedFrameRef.current = null;
      setFrameReadbackPending(false);
      frameOperationRef.current = `shared_frame_${crypto.randomUUID()}`;
      setFrameNotice(
        matches
          ? "Shared summary added. Your draft is unchanged."
          : "The saved summary is no longer current. Review the latest Room state.",
      );
      return true;
    },
    [],
  );

  const reconcileSavedAiReply = useCallback(
    async (
      result: InterventionResult,
      requestId: string,
      directSource?: DirectMentionSource,
    ) => {
      const roomAtRead = roomRef.current;
      const accessGeneration = accessGenerationRef.current;
      const stillAuthorizedView = () =>
        mountedRef.current &&
        accessStateRef.current === null &&
        accessGenerationRef.current === accessGeneration;
      try {
        const refreshedRoom = await loadRoom();
        if (!stillAuthorizedView()) return false;
        if (directSource && isDerivedHeld()) return false;
        if (roomRef.current === roomAtRead) {
          if (directSource) {
            if (
              hasMatchingSavedDirectMentionReply(
                refreshedRoom,
                result,
                directSource,
              ) &&
              replaceRoom(refreshedRoom)
            )
              return true;
          } else {
            replaceRoom(refreshedRoom);
            if (hasMatchingSavedFacilitatorReply(refreshedRoom, result))
              return true;
          }
        } else if (
          directSource
            ? hasMatchingSavedDirectMentionReply(
                roomRef.current,
                result,
                directSource,
              )
            : hasMatchingSavedFacilitatorReply(roomRef.current, result)
        ) {
          replaceRoom({
            ...roomRef.current,
            messages: markFacilitatorRequestPublished(
              roomRef.current.messages,
              requestId,
            ),
          });
          return true;
        }
      } catch {
        // The command already confirmed a saved reply; this read did not.
      }
      if (!stillAuthorizedView()) return false;
      if (directSource) return false;
      const current = roomRef.current;
      replaceRoom({
        ...current,
        messages: current.messages.map((message) =>
          message.authorType === "human" &&
          message.id === requestId &&
          (message.facilitatorRequestStatus === "not_started" ||
            message.facilitatorRequestStatus === "pending")
            ? {
                ...message,
                facilitatorRequestStatus: "published" as const,
                facilitatorRequestRecoverable: false,
              }
            : message,
        ),
      });
      return false;
    },
    [isDerivedHeld, loadRoom, replaceRoom],
  );

  const loadRelationshipLifecycle = useCallback(async () => {
    if (!actorUserId) {
      denyRoomSession();
      throw new RoomLoadError(401);
    }
    const response = await fetch(
      `/api/relationships/${initialRoom.relationshipId}/lifecycle`,
      {
        cache: "no-store",
        headers: { "X-Emorapy-Expected-Principal": actorUserId },
      },
    );
    if (response.status === 401) denyRoomSession();
    if (!response.ok) {
      const payload = (await response.json().catch(() => ({}))) as ErrorPayload;
      throw new RoomLoadError(response.status, payload.error?.code);
    }
    const result =
      (await response.json()) as Envelope<RelationshipLifecycleReadModel>;
    if (result.data.id !== initialRoom.relationshipId) {
      throw new RoomLoadError(409);
    }
    return result.data;
  }, [actorUserId, denyRoomSession, initialRoom.relationshipId]);

  async function loadOlderMessages() {
    const roomAtStart = roomRef.current;
    const cursor = roomAtStart.olderCursor;
    if (!cursor || loadingOlder) return;
    prepareOlderMessagePage();
    setLoadingOlder(true);
    setOlderPageNotice(null);
    try {
      const older = await loadRoomPage(cursor);
      const current = roomRef.current;
      if (current !== roomAtStart) {
        if (older.roomVersion > current.roomVersion) {
          noteConnectionLoss(older.roomVersion);
          requestRecoveryRef.current?.();
          setOlderPageNotice(
            "Room changed. Use Refresh messages in Room settings before loading older messages.",
          );
          return;
        }
        setOlderPageNotice("Room changed. Load older messages again.");
        return;
      }
      if (older.roomVersion !== current.roomVersion) {
        noteConnectionLoss(older.roomVersion);
        requestRecoveryRef.current?.();
        setOlderPageNotice(
          "Room changed. Use Refresh messages in Room settings before loading older messages.",
        );
        return;
      }
      const currentIds = new Set(current.messages.map((message) => message.id));
      replaceRoom({
        ...current,
        messages: [
          ...older.messages.filter((message) => !currentIds.has(message.id)),
          ...current.messages,
        ],
        olderCursor: older.olderCursor,
        nextCursor: older.olderCursor,
      });
      setOlderPageNotice(
        older.olderCursor
          ? "Older messages loaded."
          : "The beginning of this Room is now visible.",
      );
    } catch (error) {
      if (accessStateFromError(error)) return;
      setOlderPageNotice(
        error instanceof Error
          ? error.message
          : "Older messages could not be loaded.",
      );
    } finally {
      setLoadingOlder(false);
      window.requestAnimationFrame(cancelOlderMessagePage);
    }
  }

  const loadClosure = useCallback(async () => {
    if (!actorUserId) throw new RoomLoadError(401);
    const response = await fetch(`/api/cases/${caseId}/closure`, {
      cache: "no-store",
      headers: { "X-Emorapy-Expected-Principal": actorUserId },
    });
    if (response.status === 401) throw new RoomLoadError(401);
    if (!response.ok) {
      const payload = (await response.json().catch(() => ({}))) as ErrorPayload;
      throw new RoomLoadError(response.status, payload.error?.code);
    }
    const result = (await response.json()) as Envelope<ClosureReadModel>;
    if (result.data.caseId !== caseId) throw new RoomLoadError(409);
    return result.data;
  }, [actorUserId, caseId]);

  useEffect(() => {
    if (
      room.interaction !== "read_only" ||
      room.readOnlyReason !== "case_closed" ||
      closure
    ) {
      return;
    }
    let cancelled = false;
    const generation = accessGenerationRef.current;
    void loadClosure()
      .then((nextClosure) => {
        if (
          !cancelled &&
          mountedRef.current &&
          !accessStateRef.current &&
          generation === accessGenerationRef.current &&
          roomRef.current.interaction === "read_only" &&
          roomRef.current.readOnlyReason === "case_closed"
        )
          setClosure(nextClosure);
      })
      .catch((error: unknown) => {
        if (error instanceof RoomLoadError && error.status === 401) {
          denyRoomSession();
          return;
        }
        if (!cancelled) {
          setNotice("The closure record could not be loaded yet.");
        }
      });
    return () => {
      cancelled = true;
    };
  }, [
    closure,
    denyRoomSession,
    loadClosure,
    room.interaction,
    room.readOnlyReason,
  ]);

  const refreshRoom = useCallback(
    async (origin: "manual" | "automatic" = "automatic") => {
      setRefreshing(true);
      setRoomRefreshNotice(null);
      try {
        const roomAtRead = roomRef.current;
        const refreshedRoom = await loadRoom();
        if (roomRef.current !== roomAtRead) {
          setRoomRefreshNotice("The room changed while refreshing. Try again.");
          return false;
        }
        if (!sourceReadbackIsCurrent(refreshedRoom)) {
          setRoomRefreshNotice(
            "The current shared sources could not be confirmed yet.",
          );
          return false;
        }
        const savedFrame = savedFrameRef.current;
        if (
          savedFrame &&
          (refreshedRoom.roomVersion < savedFrame.roomVersion ||
            (refreshedRoom.roomVersion === savedFrame.roomVersion &&
              !refreshedRoom.unavailableSupport.includes("shared_frame") &&
              !matchesSavedFrame(refreshedRoom, savedFrame)))
        ) {
          setRoomRefreshNotice(
            "Room state could not be confirmed. Try refreshing again.",
          );
          return false;
        }
        if (
          origin === "manual" &&
          refreshedRoom.roomVersion > roomAtRead.roomVersion
        ) {
          holdSharedMemory();
        }
        if (!replaceRoom(refreshedRoom)) return false;
        finishSourceReadback(refreshedRoom);
        settleSavedFrame(refreshedRoom, true);
        setRoomRefreshNotice("Current saved messages loaded.");
        return true;
      } catch (error) {
        setRoomRefreshNotice(
          error instanceof Error
            ? error.message
            : "The room could not refresh.",
        );
        return false;
      } finally {
        setRefreshing(false);
      }
    },
    [
      finishSourceReadback,
      holdSharedMemory,
      loadRoom,
      replaceRoom,
      settleSavedFrame,
      sourceReadbackIsCurrent,
    ],
  );

  const reconcileSavedNativeRequest = useCallback(() => {
    if (requestRecoveryRef.current) {
      requestRecoveryRef.current();
    } else {
      void refreshRoom();
    }
  }, [refreshRoom]);

  const {
    busyClaimId: sourceChangeBusyId,
    changeSource: changeSharedSource,
    notice: sourceChangeNotice,
    unconfirmed: sourceChangeUnconfirmed,
    unconfirmedAction: sourceChangeUnconfirmedAction,
    checking: sourceChangeChecking,
    retryAvailable: sourceChangeRetryAvailable,
    checkSourceChange,
    retrySourceChange,
  } = useSharedSourceChange({
    caseId,
    actorUserId,
    roomRef,
    getAccessGeneration: () =>
      mountedRef.current && accessStateRef.current === null
        ? accessGenerationRef.current
        : null,
    isAccessCurrent: (generation) =>
      mountedRef.current &&
      accessStateRef.current === null &&
      accessGenerationRef.current === generation,
    isSourceUnconfirmed: () => sourceHoldRef.current?.phase === "unconfirmed",
    beginSourceChange,
    confirmSourceChange,
    rejectSourceChange,
    onSessionDenied: denyRoomSession,
    reconcileSource: reconcileSourceReadback,
  });

  useEffect(() => {
    if (accessState || room.interaction === "read_only") {
      return;
    }
    let cancelled = false;
    let eventSource: EventSource | null = null;
    let recoveryTimer: number | null = null;
    let generation = 0;
    let recoveryActive = false;
    let recoveryRequested = false;

    function closeSource() {
      generation += 1;
      streamOpenRef.current = false;
      eventSource?.close();
      eventSource = null;
    }

    function scheduleRecovery() {
      if (cancelled || recoveryTimer !== null) return;
      recoveryTimer = window.setTimeout(() => {
        recoveryTimer = null;
        void recover();
      }, 1_000);
    }

    function acceptMessage(event: RoomMessageCommittedEvent) {
      const current = roomRef.current;
      if (event.caseId !== current.caseId) {
        noteConnectionLoss();
        closeSource();
        void recover(true);
        return;
      }
      if (event.caseVersion <= current.roomVersion) {
        return;
      }
      if (event.caseVersion !== current.roomVersion + 1) {
        noteConnectionLoss(
          Number.isSafeInteger(event.caseVersion) && event.caseVersion > 0
            ? event.caseVersion
            : undefined,
        );
        closeSource();
        void recover(true);
        return;
      }
      const withoutDuplicate = current.messages.filter(
        (message) => message.id !== event.payload.message.id,
      );
      replaceRoom({
        ...current,
        roomVersion: event.caseVersion,
        eventCursor: event.cursor,
        messages: [...withoutDuplicate, event.payload.message],
      });
      if (
        event.payload.message.authorType === "shared_facilitator" &&
        event.payload.message.intervention.outputType !==
          "conversation_reply" &&
        current.messages.some(
          (message) =>
            message.authorType === "human" &&
            message.facilitatorRequestStatus &&
            message.facilitatorRequestStatus !== "published",
        )
      ) {
        // Publication changes the saved request status, not only the new reply.
        void recover();
      }
    }

    function connect(cursor: string) {
      if (cancelled || !navigator.onLine) {
        if (!cancelled) noteConnectionLoss();
        setConnectionState("offline");
        return;
      }
      closeSource();
      const currentGeneration = generation;
      setConnectionState("connecting");
      const source = new EventSource(
        `/api/rooms/${roomId}/events?cursor=${encodeURIComponent(cursor)}`,
      );
      eventSource = source;
      source.onopen = () => {
        if (!cancelled && currentGeneration === generation) {
          if (source.readyState !== eventSourceOpenState) return;
          streamOpenRef.current = true;
          setConnectionState("live");
          if (connectionHoldRef.current) {
            const hold = {
              ...connectionHoldRef.current,
              generation: ++connectionGenerationRef.current,
            };
            bumpSharedRequestScopeEpoch();
            connectionHoldRef.current = hold;
            setConnectionHold(hold);
            void recover();
          }
        }
      };
      source.addEventListener("room.message_committed", (rawEvent) => {
        if (cancelled || currentGeneration !== generation) return;
        try {
          const event = JSON.parse(
            (rawEvent as MessageEvent<string>).data,
          ) as RoomEventReadModel;
          if (event.eventType !== "room.message_committed") {
            noteConnectionLoss();
            closeSource();
            void recover(true);
            return;
          }
          acceptMessage(event);
        } catch {
          noteConnectionLoss();
          closeSource();
          void recover(true);
        }
      });
      source.addEventListener("room.snapshot_changed", (rawEvent) => {
        if (cancelled || currentGeneration !== generation) return;
        try {
          const event = JSON.parse(
            (rawEvent as MessageEvent<string>).data,
          ) as RoomSnapshotChangedEvent;
          if (
            event.eventType !== "room.snapshot_changed" ||
            event.caseId !== caseId ||
            !Number.isSafeInteger(event.caseVersion) ||
            event.caseVersion <= 0
          ) {
            noteConnectionLoss();
            closeSource();
            void recover(true);
            return;
          }
          if (event.caseVersion > roomRef.current.roomVersion + 1) {
            noteConnectionLoss(event.caseVersion);
            closeSource();
          }
          if (
            event.eventType === "room.snapshot_changed" &&
            event.payload.reason === "repair_plan_design_changed"
          ) {
            setRepairPlanRefreshKey((key) => key + 1);
          }
          if (event.payload.reason === "shared_memory_changed") {
            holdSharedMemory();
            noteSourceInvalidation(event.caseVersion);
          }
          if (
            event.eventType === "room.snapshot_changed" &&
            event.caseId === caseId &&
            event.payload.reason === "shared_source_invalidated" &&
            Number.isSafeInteger(event.caseVersion) &&
            event.caseVersion > 0
          ) {
            noteSourceInvalidation(event.caseVersion);
          }
        } catch {
          setRepairPlanRefreshKey((key) => key + 1);
          noteConnectionLoss();
          closeSource();
        }
        void recover();
      });
      source.addEventListener("stream.resync_required", () => {
        if (!cancelled && currentGeneration === generation) {
          noteConnectionLoss();
          closeSource();
          void recover(true);
        }
      });
      source.onerror = () => {
        if (!cancelled && currentGeneration === generation) {
          noteConnectionLoss();
          closeSource();
          void recover(true);
        }
      };
    }

    async function recover(refreshRepairPlan = false) {
      if (cancelled) return;
      if (recoveryActive) {
        recoveryRequested = true;
        return;
      }
      if (refreshRepairPlan) {
        setRepairPlanRefreshKey((key) => key + 1);
      }
      if (!navigator.onLine) {
        noteConnectionLoss();
        closeSource();
        setConnectionState("offline");
        setNotice("Offline. Your draft stays on this device.");
        return;
      }
      recoveryActive = true;
      setConnectionState("reconnecting");
      const readSourceGeneration = sourceGenerationRef.current;
      const readConnectionGeneration = connectionGenerationRef.current;
      try {
        const roomAtRead = roomRef.current;
        const current = await loadRoom();
        if (cancelled) return;
        if (roomRef.current !== roomAtRead) {
          // A command or another read advanced the snapshot while this GET ran.
          // Keep its messages and cursor, then read current authority again.
          scheduleRecovery();
          return;
        }
        if (connectionHoldRef.current && current.interaction === "read_only") {
          if (!connectionReadbackIsCurrent(current)) {
            scheduleRecovery();
            return;
          }
          if (
            ["submitting", "unconfirmed"].includes(
              sourceHoldRef.current?.phase ?? "",
            )
          ) {
            if (!replaceRoom(current)) return;
            setConnectionState("offline");
            setNotice(
              "This Room is read-only. The source change remains unconfirmed; check its status before proceeding.",
            );
            return;
          }
          setAccessState("revalidate_room");
          return;
        }
        if (!sourceReadbackIsCurrent(current)) {
          if (!eventSource) connect(current.eventCursor);
          if (
            connectionHoldRef.current &&
            !["submitting", "unconfirmed"].includes(
              sourceHoldRef.current?.phase ?? "",
            )
          )
            scheduleRecovery();
          return;
        }
        if (current.interaction === "read_only") {
          try {
            setRelationshipLifecycle(await loadRelationshipLifecycle());
          } catch {
            setRelationshipLifecycle(null);
          }
          if (cancelled) return;
          if (
            roomRef.current !== roomAtRead ||
            !sourceReadbackIsCurrent(current)
          ) {
            scheduleRecovery();
            return;
          }
          if (!replaceRoom(current)) return;
          finishSourceReadback(current);
          setConnectionState("offline");
          return;
        }
        if (!replaceRoom(current)) return;
        finishSourceReadback(current);
        if (!eventSource) connect(current.eventCursor);
        else if (streamOpenRef.current) setConnectionState("live");
      } catch (error) {
        if (!cancelled) {
          if (accessStateFromError(error)) return;
          if (
            readSourceGeneration === sourceGenerationRef.current &&
            readConnectionGeneration === connectionGenerationRef.current
          ) {
            noteConnectionLoss();
            closeSource();
          }
          setConnectionState("reconnecting");
          scheduleRecovery();
        }
      } finally {
        recoveryActive = false;
        if (recoveryRequested) {
          recoveryRequested = false;
          if (!cancelled && navigator.onLine) scheduleRecovery();
        }
      }
    }

    function handleOffline() {
      noteConnectionLoss();
      closeSource();
      setConnectionState("offline");
      setNotice("Offline. Your draft stays on this device.");
    }

    function handleOnline() {
      void recover(true);
    }

    function handleFocus() {
      if (!eventSource || eventSource.readyState !== eventSourceOpenState) {
        if (!connectionHoldRef.current) {
          noteConnectionLoss();
          closeSource();
        }
      }
      void recover();
    }

    requestRecoveryRef.current = () => void recover(true);

    window.addEventListener("offline", handleOffline);
    window.addEventListener("online", handleOnline);
    window.addEventListener("focus", handleFocus);
    void recover();

    return () => {
      cancelled = true;
      requestRecoveryRef.current = null;
      closeSource();
      if (recoveryTimer !== null) window.clearTimeout(recoveryTimer);
      window.removeEventListener("offline", handleOffline);
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("focus", handleFocus);
    };
  }, [
    accessState,
    bumpSharedRequestScopeEpoch,
    caseId,
    connectionReadbackIsCurrent,
    finishSourceReadback,
    holdSharedMemory,
    loadRelationshipLifecycle,
    loadRoom,
    noteConnectionLoss,
    noteSourceInvalidation,
    replaceRoom,
    room.interaction,
    roomId,
    setAccessState,
    sourceReadbackIsCurrent,
  ]);

  const sharedRequestScopeGeneration = [
    room.roomId,
    room.caseId,
    actorUserId ?? "",
    sharedRequestScopeEpoch,
  ].join(":");
  const getCurrentSharedRequestScopeGeneration = useCallback(() => {
    const currentRoom = roomRef.current;
    const currentActorUserId = currentRoom.participants.find(
      (participant) => participant.isCurrentUser,
    )?.id;
    if (
      !mountedRef.current ||
      !actorUserId ||
      currentActorUserId !== actorUserId ||
      accessStateRef.current !== null ||
      sourceHoldRef.current !== null ||
      connectionHoldRef.current !== null
    ) {
      return null;
    }
    return [
      currentRoom.roomId,
      currentRoom.caseId,
      actorUserId,
      accessGenerationRef.current +
        sourceGenerationRef.current +
        connectionGenerationRef.current,
    ].join(":");
  }, [actorUserId]);
  const sharedBackgroundRequestStatus = useSharedBackgroundRequestStatus({
    room,
    actorUserId,
    getCurrentRoomSnapshot: () => roomRef.current,
    scopeGeneration: sharedRequestScopeGeneration,
    getCurrentScopeGeneration: getCurrentSharedRequestScopeGeneration,
    enabled:
      actorUserId !== null &&
      accessState === null &&
      !sourceOrConnectionHold &&
      safety?.state !== "safety_hold",
    onUnauthorized: (status, code) => {
      if (status === 401) {
        denyRoomSession();
        return;
      }
      const nextAccessState = accessStateFromError(
        new RoomLoadError(status, code),
      );
      if (nextAccessState || [410, 423].includes(status)) {
        setAccessState(nextAccessState ?? "revalidate_room");
      }
    },
    onReconcile: reconcileSavedNativeRequest,
  });

  async function requestDirectMention(
    directMentionMessageId: string,
    expectedRoomVersion: number,
    expectedCharterVersion: number,
  ) {
    if (
      isDerivedHeld() ||
      accessStateRef.current ||
      uncertainDirectMentionsRef.current.has(directMentionMessageId) ||
      inFlightDirectMentionsRef.current.has(directMentionMessageId)
    )
      return;
    if (!actorUserId) {
      setAccessState("revalidate_room");
      return;
    }
    const sourceMessage = roomRef.current.messages.find(
      (message) => message.id === directMentionMessageId,
    );
    if (
      sourceMessage?.authorType !== "human" ||
      !sourceMessage.isCurrentUser ||
      sourceMessage.authorUserId !== actorUserId ||
      sourceMessage.facilitatorRequestKind !== "direct_conversation" ||
      sourceMessage.facilitatorRequestHandledInBackground === true
    ) {
      setInterventionNotice("Refresh the Room to review this AI request.");
      return;
    }
    const directSource: DirectMentionSource = {
      id: sourceMessage.id,
      version: sourceMessage.version,
      actor: actorUserId,
      text: sourceMessage.text,
    };
    const accessGeneration = accessGenerationRef.current;
    const stillAuthorizedView = () =>
      mountedRef.current &&
      accessStateRef.current === null &&
      accessGenerationRef.current === accessGeneration;
    inFlightDirectMentionsRef.current.add(directMentionMessageId);
    setInterventionBusy(true);
    setInterventionNotice("Emorapy is preparing a reply.");
    let readbackConfirmed = false;
    let dispatchAttempted = false;
    let exchangeOpen = true;
    try {
      const exchange = (async () => {
        const key = `shared_intervention_${crypto.randomUUID()}`;
        const url = `/api/cases/${caseId}/interventions`;
        const request: RequestInit = {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Idempotency-Key": key,
            "X-Emorapy-Expected-Principal": actorUserId,
          },
          body: JSON.stringify({
            directMentionMessageId,
            expectedRoomVersion,
            expectedCharterVersion,
          }),
        };
        dispatchAttempted = true;
        const response = await fetch(url, request);
        if (response.status === 401) {
          denyRoomSession();
          return { response, payload: null };
        }
        if (response.redirected) {
          if (stillAuthorizedView()) setAccessState("revalidate_room");
          return { response, payload: null };
        }
        if ([403, 404].includes(response.status)) {
          if (exchangeOpen && stillAuthorizedView()) {
            uncertainDirectMentionsRef.current.add(directMentionMessageId);
            setUncertainDirectMentions((current) =>
              new Set(current).add(directMentionMessageId),
            );
            setAccessState("revalidate_room");
          }
          return { response, payload: null };
        }
        const payload: unknown = await response.json().catch(() => null);
        return { response, payload };
      })();
      let timer: ReturnType<typeof setTimeout> | undefined;
      let result: Awaited<typeof exchange>;
      try {
        result = await Promise.race([
          exchange,
          new Promise<never>((_, reject) => {
            timer = setTimeout(
              () => reject(new DirectMentionDeadlineExceeded()),
              10_000,
            );
          }),
        ]);
      } finally {
        clearTimeout(timer);
        exchangeOpen = false;
      }
      const { response, payload } = result;
      if (response.status === 401) {
        return;
      }
      if (!stillAuthorizedView()) return;
      if (response.redirected) return;
      if (response.status !== 200) {
        if (!stillAuthorizedView()) return;
        uncertainDirectMentionsRef.current.add(directMentionMessageId);
        setUncertainDirectMentions((current) =>
          new Set(current).add(directMentionMessageId),
        );
        const errorPayload = payload as ErrorPayload | null;
        if (isRoomLifecycleDenial(errorPayload?.error?.code)) {
          setAccessState("revalidate_room");
          return;
        }
        try {
          const roomAtRead = roomRef.current;
          const refreshedRoom = await loadRoom();
          if (!stillAuthorizedView()) return;
          if (roomRef.current !== roomAtRead) throw new Error("Room changed.");
          replaceRoom(refreshedRoom);
          readbackConfirmed = hasDecisiveDirectMentionStatus(
            refreshedRoom,
            directMentionMessageId,
          );
        } catch {
          // Preserve the original intervention error when the refresh fails.
        }
        throw new Error("The AI response could not be confirmed.");
      }
      const parsedSuccess = directMentionSuccessShape.safeParse(payload);
      if (!parsedSuccess.success)
        throw new Error("The AI response could not be confirmed.");
      const resultData = payload as Envelope<InterventionResult>;
      if (
        parsedSuccess.data.receipt.targetId !== caseId ||
        parsedSuccess.data.receipt.operationId !==
          resultData.data.message.intervention.id ||
        parsedSuccess.data.receipt.resultingVersion !==
          resultData.data.roomVersion ||
        !hasDirectMentionSource(resultData.data.message, directSource)
      )
        throw new Error("The AI response could not be confirmed.");
      if (!stillAuthorizedView()) return;
      const current = roomRef.current;
      const currentSource = current.messages.find(
        (message) => message.id === directSource.id,
      );
      const unchangedSource =
        currentSource?.authorType === "human" &&
        currentSource.authorUserId === directSource.actor &&
        currentSource.version === directSource.version &&
        currentSource.text === directSource.text &&
        (currentSource.facilitatorRequestStatus === "not_started" ||
          currentSource.facilitatorRequestStatus === "pending");
      if (
        !isDerivedHeld() &&
        unchangedSource &&
        current.roomVersion === expectedRoomVersion &&
        resultData.data.roomVersion === current.roomVersion + 1
      ) {
        replaceRoom({
          ...current,
          roomVersion: resultData.data.roomVersion,
          messages: [
            ...markFacilitatorRequestPublished(
              current.messages.filter(
                (message) => message.id !== resultData.data.message.id,
              ),
              directMentionMessageId,
            ),
            resultData.data.message,
          ],
        });
      } else if (
        !isDerivedHeld() &&
        hasMatchingSavedDirectMentionReply(
          current,
          resultData.data,
          directSource,
        )
      ) {
        replaceRoom({
          ...current,
          messages: markFacilitatorRequestPublished(
            current.messages,
            directMentionMessageId,
          ),
        });
      } else if (
        isDerivedHeld() ||
        !(await reconcileSavedAiReply(
          resultData.data,
          directMentionMessageId,
          directSource,
        ))
      ) {
        if (!stillAuthorizedView()) return;
        uncertainDirectMentionsRef.current.add(directMentionMessageId);
        setUncertainDirectMentions((current) =>
          new Set(current).add(directMentionMessageId),
        );
        recordedDirectMentionsRef.current.set(directMentionMessageId, {
          result: resultData.data,
          source: directSource,
        });
        setRecordedDirectMentions((current) =>
          new Set(current).add(directMentionMessageId),
        );
        setUnconfirmedDirectMentions((current) =>
          new Set(current).add(directMentionMessageId),
        );
        setInterventionNotice(
          "The AI reply was recorded, but its current Room state could not be confirmed. Refresh messages to review it.",
        );
        return;
      }
      if (stillAuthorizedView())
        setInterventionNotice("Emorapy replied in the Room.");
    } catch {
      if (!stillAuthorizedView()) return;
      if (!dispatchAttempted) {
        setInterventionNotice(
          "The AI response could not start. Your human message remains saved.",
        );
        return;
      }
      uncertainDirectMentionsRef.current.add(directMentionMessageId);
      setUncertainDirectMentions((current) =>
        new Set(current).add(directMentionMessageId),
      );
      if (!readbackConfirmed) {
        setUnconfirmedDirectMentions((current) =>
          new Set(current).add(directMentionMessageId),
        );
      }
      setInterventionNotice(
        readbackConfirmed
          ? "The AI response status was checked. Your human message remains saved."
          : null,
      );
    } finally {
      inFlightDirectMentionsRef.current.delete(directMentionMessageId);
      if (mountedRef.current) setInterventionBusy(false);
    }
  }

  async function checkUnconfirmedAiRequests() {
    setRefreshing(true);
    try {
      const roomAtRead = roomRef.current;
      const refreshedRoom = await loadRoom();
      if (roomRef.current !== roomAtRead) {
        setInterventionNotice("The room changed while checking. Try again.");
        return;
      }
      const recorded = [...recordedDirectMentionsRef.current.entries()];
      if (
        recorded.length > 0 &&
        (isDerivedHeld() ||
          recorded.some(
            ([, attempt]) =>
              !hasMatchingSavedDirectMentionReply(
                refreshedRoom,
                attempt.result,
                attempt.source,
              ),
          ))
      ) {
        setInterventionNotice(
          "The AI reply was recorded, but its current Room state could not be confirmed. Refresh messages to review it.",
        );
        return;
      }
      if (!replaceRoom(refreshedRoom)) {
        setInterventionNotice("The room changed while checking. Try again.");
        return;
      }
      for (const [messageId] of recorded)
        recordedDirectMentionsRef.current.delete(messageId);
      if (recorded.length > 0) setRecordedDirectMentions(new Set());
      setUnconfirmedDirectMentions(
        (current) =>
          new Set(
            [...current].filter(
              (messageId) =>
                !hasDecisiveDirectMentionStatus(refreshedRoom, messageId),
            ),
          ),
      );
      setUnconfirmedGuideRequests(
        (current) =>
          new Set(
            [...current].filter(
              (messageId) => !hasDecisiveGuideStatus(refreshedRoom, messageId),
            ),
          ),
      );
      setInterventionNotice("Current AI response status checked.");
    } catch {
      setInterventionNotice("The AI response status could not be checked.");
    } finally {
      setRefreshing(false);
    }
  }

  async function checkFakeDirectMention(sourceMessageId: string) {
    if (
      !actorUserId ||
      isDerivedHeld() ||
      accessStateRef.current ||
      recordedDirectMentionsRef.current.has(sourceMessageId)
    )
      return;
    const accessGeneration = accessGenerationRef.current;
    const sourceGeneration = sourceGenerationRef.current;
    const isCurrentAccess = () =>
      mountedRef.current &&
      accessStateRef.current === null &&
      accessGenerationRef.current === accessGeneration;
    const isCurrent = () =>
      isCurrentAccess() &&
      sourceGenerationRef.current === sourceGeneration &&
      !isDerivedHeld() &&
      roomRef.current.interaction === "active" &&
      roomRef.current.messages.some(
        (message) =>
          message.authorType === "human" &&
          message.isCurrentUser &&
          message.id === sourceMessageId &&
          message.facilitatorRequestKind === "direct_conversation",
      );
    const handleRoomDenial = () => {
      if (isCurrentAccess()) setAccessState("revalidate_room");
    };
    setCheckingFakeClaim(true);
    try {
      const response = await fetch(
        `/api/cases/${caseId}/interventions/reconcile`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Emorapy-Expected-Principal": actorUserId,
          },
          body: JSON.stringify({ directMentionMessageId: sourceMessageId }),
        },
      );
      if (response.status === 401) {
        denyRoomSession();
        return;
      }
      if (!isCurrentAccess()) return;
      if (response.redirected || response.status === 404) {
        handleRoomDenial();
        return;
      }
      if (!response.ok) {
        const payload = (await response
          .json()
          .catch(() => ({}))) as ErrorPayload;
        if (!isCurrentAccess()) return;
        if (isRoomLifecycleDenial(payload.error?.code)) {
          handleRoomDenial();
          return;
        }
        if (!isCurrent()) return;
        throw new Error("The AI response could not be checked.");
      }
      if (!isCurrent()) return;
      const result: unknown = await response.json();
      if (!isCurrent()) return;
      if (
        !result ||
        typeof result !== "object" ||
        !("meta" in result) ||
        !result.meta ||
        typeof result.meta !== "object" ||
        !("schemaVersion" in result.meta) ||
        result.meta.schemaVersion !== "v1" ||
        !("data" in result) ||
        !result.data ||
        typeof result.data !== "object" ||
        !("sourceMessageId" in result.data) ||
        result.data.sourceMessageId !== sourceMessageId ||
        !("state" in result.data) ||
        typeof result.data.state !== "string" ||
        !["pending", "delivery_unknown", "unavailable"].includes(
          result.data.state,
        )
      )
        throw new Error("The AI response could not be checked.");
      const currentSource = roomRef.current.messages.find(
        (message) =>
          message.authorType === "human" && message.id === sourceMessageId,
      );
      if (
        currentSource?.authorType === "human" &&
        currentSource.facilitatorRequestStatus === "published"
      )
        return;
      if (
        result.data.state !== "delivery_unknown" &&
        (currentSource?.authorType !== "human" ||
          currentSource.facilitatorRequestStatus !== "pending")
      )
        return;
      if (result.data.state === "delivery_unknown") {
        setCheckedUnknownDirectMentions((current) =>
          new Set(current).add(sourceMessageId),
        );
        setUnconfirmedDirectMentions((current) => {
          const next = new Set(current);
          next.delete(sourceMessageId);
          return next;
        });
        setInterventionNotice(null);
      } else if (result.data.state === "pending") {
        setInterventionNotice(
          "The AI response is still unconfirmed. You can check again.",
        );
      } else {
        setInterventionNotice(
          "The AI response status may have changed. Refresh messages in Room settings to see the latest conversation.",
        );
      }
    } catch {
      if (isCurrent()) {
        setInterventionNotice(
          "The AI response could not be checked. Your message remains saved.",
        );
      }
    } finally {
      if (mountedRef.current) setCheckingFakeClaim(false);
    }
  }

  const requestGuideClarification = useCallback(
    async (
      directMentionMessageId: string,
      selectedMessageId: string,
      expectedRoomVersion: number,
      expectedCharterVersion: number,
    ) => {
      if (isDerivedHeld() || accessStateRef.current) return;
      if (!actorUserId) {
        setAccessState("revalidate_room");
        return;
      }
      const accessGeneration = accessGenerationRef.current;
      const stillAuthorizedView = () =>
        mountedRef.current &&
        accessStateRef.current === null &&
        accessGenerationRef.current === accessGeneration;
      setInterventionBusy(true);
      setInterventionNotice(null);
      try {
        const response = await fetch(
          `/api/cases/${caseId}/interventions/guide`,
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "Idempotency-Key": `guide_request_${crypto.randomUUID()}`,
              "X-Emorapy-Expected-Principal": actorUserId,
            },
            body: JSON.stringify({
              directMentionMessageId,
              expectedRoomVersion,
              expectedCharterVersion,
              selectedMessageId,
            }),
          },
        );
        if (response.status === 401) {
          denyRoomSession();
          return;
        }
        if (!stillAuthorizedView()) return;
        if (response.redirected) {
          setAccessState("revalidate_room");
          return;
        }
        if (response.status === 204) {
          if (
            !hasDecisiveGuideStatus(roomRef.current, directMentionMessageId)
          ) {
            setUnconfirmedGuideRequests((current) =>
              new Set(current).add(directMentionMessageId),
            );
          }
          setInterventionNotice(null);
          return;
        }
        if (!response.ok) {
          const payload = (await response
            .json()
            .catch(() => ({}))) as ErrorPayload;
          if (!stillAuthorizedView()) return;
          if (payload.error?.code === "stale_version") {
            await refreshRoom();
            if (!stillAuthorizedView()) return;
          }
          throw new Error(
            payload.error?.message ??
              "Emorapy cannot clarify this message under the current Room setting.",
          );
        }
        const result = (await response.json()) as Envelope<InterventionResult>;
        if (!stillAuthorizedView()) return;
        const current = roomRef.current;
        if (result.data.roomVersion === current.roomVersion + 1) {
          replaceRoom({
            ...current,
            roomVersion: result.data.roomVersion,
            messages: [
              ...markFacilitatorRequestPublished(
                current.messages.filter(
                  (message) => message.id !== result.data.message.id,
                ),
                directMentionMessageId,
              ),
              result.data.message,
            ],
          });
        } else if (hasMatchingSavedFacilitatorReply(current, result.data)) {
          replaceRoom({
            ...current,
            messages: markFacilitatorRequestPublished(
              current.messages,
              directMentionMessageId,
            ),
          });
        } else if (
          !(await reconcileSavedAiReply(result.data, directMentionMessageId))
        ) {
          if (!stillAuthorizedView()) return;
          setInterventionNotice(
            "The AI reply was saved. Refresh messages in Room settings to see the latest conversation.",
          );
          return;
        }
        if (stillAuthorizedView())
          setInterventionNotice(
            "Guide clarification added for the selected message.",
          );
      } catch {
        if (!stillAuthorizedView()) return;
        if (!hasDecisiveGuideStatus(roomRef.current, directMentionMessageId)) {
          setUnconfirmedGuideRequests((current) =>
            new Set(current).add(directMentionMessageId),
          );
        }
        setInterventionNotice(null);
      } finally {
        if (mountedRef.current) setInterventionBusy(false);
      }
    },
    [
      actorUserId,
      caseId,
      denyRoomSession,
      isDerivedHeld,
      reconcileSavedAiReply,
      refreshRoom,
      replaceRoom,
      setAccessState,
    ],
  );

  async function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const text = draft.trim();
    if (
      !text ||
      pendingText ||
      messageInFlightRef.current ||
      unconfirmedMessageRef.current
    )
      return;
    if (!actorUserId) {
      setAccessState("revalidate_room");
      return;
    }
    if (isDerivedHeld() && facilitatorRequestKind) {
      setNotice(
        "Check the current shared sources before asking Emorapy. Your draft is preserved.",
      );
      return;
    }
    if (!facilitatorRequestKind && hasDirectEmorapyMention(text)) {
      setNotice(
        "Choose Emorapy for this message, or edit the leading @Emorapy address before sending.",
      );
      return;
    }
    if (
      facilitatorRequestKind &&
      (facilitatorRequestKind === "direct_conversation"
        ? roomRef.current.aiOperations.directConversation.state
        : replyTarget?.selectedMessageClarification?.state) !== "available"
    ) {
      updateFacilitatorRequest(null);
      setNotice(
        "Emorapy is not available for this message. The draft is preserved; edit the leading address to continue as human conversation.",
      );
      return;
    }
    const facilitatorRequested = facilitatorRequestKind !== null;
    if (facilitatorRequested && !hasCanonicalEmorapyAddress(text)) {
      updateFacilitatorRequest(null);
      setNotice(
        "The Emorapy address changed, so its request was cleared. Review the preserved draft before sending.",
      );
      return;
    }
    const attempt: MessageAttempt = {
      actorId: actorUserId,
      roomId,
      caseId,
      key: idempotencyKey.current,
      composerRevision: draftRevisionRef.current,
      body: {
        text,
        clientMessageId: clientMessageId.current,
        facilitatorRequested,
        requestKind: facilitatorRequestKind,
        replyTo: replyTarget
          ? { messageId: replyTarget.id, messageVersion: replyTarget.version }
          : null,
      },
    };
    const sourceGeneration = sourceGenerationRef.current;
    const accessGeneration = accessGenerationRef.current;
    const stillAuthorizedView = () =>
      mountedRef.current &&
      accessStateRef.current === null &&
      accessGenerationRef.current === accessGeneration;
    messageInFlightRef.current = true;
    followOwnMessage();
    setPendingText(text);
    setNotice(null);
    try {
      const response = await fetch(`/api/rooms/${room.roomId}/messages`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": attempt.key,
          "X-Emorapy-Expected-Principal": attempt.actorId,
        },
        body: JSON.stringify(attempt.body),
      });
      if (response.status === 401) {
        denyRoomSession();
        return;
      }
      if (!stillAuthorizedView()) return;
      if (response.redirected || [403, 404].includes(response.status)) {
        setAccessState("revalidate_room");
        return;
      }
      if (!response.ok) {
        const payload = (await response
          .json()
          .catch(() => ({}))) as ErrorPayload;
        if (!stillAuthorizedView()) return;
        const code = payload.error?.code;
        if (isRoomLifecycleDenial(code)) {
          unconfirmedMessageRef.current = attempt;
          setUnconfirmedMessage(attempt);
          setMessageRejected(true);
          setAccessState("revalidate_room");
          return;
        }
        if (
          response.status === 409 &&
          code === "invalid_transition" &&
          payload.error?.currentState === "guide_source_already_requested" &&
          attempt.body.requestKind === "selected_message_clarification"
        ) {
          setDraftRecoveryNotice(
            "Emorapy has already been requested for this message. Choose another message, or edit this draft to send without Emorapy.",
          );
          return;
        }
        if (!isMessagePrecommitRejection(response.status, code))
          throw new Error("unconfirmed");
        unconfirmedMessageRef.current = attempt;
        setUnconfirmedMessage(attempt);
        setMessageRejected(true);
        setOriginalRetryAvailable(true);
        setNotice(
          "Message was not sent. Retry the original message or discard it to continue.",
        );
        return;
      }
      const payload: unknown = await response.json().catch(() => null);
      if (!stillAuthorizedView()) return;
      const result =
        response.status === 200
          ? readConfirmedMessageReceipt(payload, attempt)
          : null;
      if (!result) throw new Error("unconfirmed");
      const current = roomRef.current;
      const submittedMessageId = attempt.body.clientMessageId;
      const savedMessage = result.message;
      const matchesCurrentSend =
        sourceGeneration === sourceGenerationRef.current &&
        result.idempotencyStatus === "created" &&
        typeof result.room.eventCursor === "string" &&
        result.resultingVersion === result.room.roomVersion;
      const alreadyAppliedMessage =
        matchesCurrentSend &&
        savedMessage &&
        current.roomId === result.room.roomId &&
        current.caseId === result.room.caseId &&
        current.roomVersion === result.resultingVersion &&
        current.charter.version === result.room.charter.version
          ? current.messages.find(
              (message) =>
                message.id === savedMessage.id &&
                message.version === savedMessage.version &&
                message.authorType === "human" &&
                message.authorUserId === savedMessage.authorUserId &&
                message.text === savedMessage.text,
            )
          : null;
      const applied =
        matchesCurrentSend &&
        savedMessage &&
        result.resultingVersion === current.roomVersion + 1
          ? replaceRoom({
              ...current,
              roomVersion: result.room.roomVersion,
              eventCursor: result.room.eventCursor,
              messages: [
                ...current.messages.filter(
                  (message) => message.id !== submittedMessageId,
                ),
                savedMessage,
              ],
            })
          : false;
      if (draftRevisionRef.current === attempt.composerRevision) {
        clearDraft();
        setReplyTarget(null);
      }
      clientMessageId.current = crypto.randomUUID();
      idempotencyKey.current = `room_message_${crypto.randomUUID()}`;
      // Legacy live events carry the message, while its receipt carries AI status.
      const mentionAlreadyApplied =
        attempt.body.requestKind === "direct_conversation" &&
        alreadyAppliedMessage?.authorType === "human" &&
        (alreadyAppliedMessage.facilitatorRequestStatus ??
          savedMessage?.facilitatorRequestStatus) === "not_started";
      const directReady =
        (applied || mentionAlreadyApplied) &&
        !isDerivedHeld() &&
        attempt.body.requestKind === "direct_conversation" &&
        savedMessage?.facilitatorRequestHandledInBackground !== true &&
        savedMessage?.facilitatorRequestStatus === "not_started" &&
        current.aiOperations.directConversation.state === "available";
      const nativeBackgroundHandled =
        savedMessage?.authorType === "human" &&
        savedMessage.facilitatorRequestHandledInBackground === true;
      const directRequestReceiptOnly =
        attempt.body.requestKind === "direct_conversation" && !savedMessage;
      const guideReady =
        applied &&
        !isDerivedHeld() &&
        attempt.body.requestKind === "selected_message_clarification" &&
        Boolean(attempt.body.replyTo) &&
        result.message?.facilitatorRequestRecoverable !== false;
      setNotice(
        nativeBackgroundHandled || directRequestReceiptOnly
          ? messageSavedNotice
          : attempt.body.requestKind && !directReady && !guideReady
            ? "Message saved. This response did not start Emorapy; refresh messages to review the request."
            : applied || alreadyAppliedMessage
              ? messageSavedNotice
              : "Message saved. Refresh messages to see the current Room.",
      );
      setInterventionNotice(null);
      if ((nativeBackgroundHandled || directRequestReceiptOnly) && !applied) {
        reconcileSavedNativeRequest();
      }
      if (directReady) {
        void requestDirectMention(
          submittedMessageId,
          result.room.roomVersion,
          current.charter.version,
        );
      } else if (guideReady && attempt.body.replyTo) {
        void requestGuideClarification(
          submittedMessageId,
          attempt.body.replyTo.messageId,
          result.room.roomVersion,
          current.charter.version,
        );
      }
      window.setTimeout(() => composerRef.current?.focus(), 0);
    } catch {
      if (!stillAuthorizedView()) return;
      unconfirmedMessageRef.current = attempt;
      setUnconfirmedMessage(attempt);
      setMessageRejected(false);
      setOriginalRetryAvailable(false);
      setNotice(
        "Message delivery could not be confirmed. Check its status before sending another message.",
      );
    } finally {
      messageInFlightRef.current = false;
      setPendingText(null);
    }
  }

  async function checkUnconfirmedMessage() {
    const attempt = unconfirmedMessageRef.current;
    if (
      !attempt ||
      messageRejected ||
      checkingMessage ||
      retryingOriginalMessage ||
      messageCheckInFlightRef.current ||
      messageInFlightRef.current ||
      accessStateRef.current
    )
      return;
    const accessGeneration = accessGenerationRef.current;
    const stillAuthorizedView = () =>
      mountedRef.current &&
      unconfirmedMessageRef.current === attempt &&
      accessStateRef.current === null &&
      accessGenerationRef.current === accessGeneration;
    messageCheckInFlightRef.current = true;
    setOriginalRetryAvailable(false);
    setCheckingMessage(true);
    try {
      const response = await fetch(
        `/api/rooms/${attempt.roomId}/messages/receipt-query`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Idempotency-Key": attempt.key,
            "X-Emorapy-Expected-Principal": attempt.actorId,
          },
          body: JSON.stringify(attempt.body),
          cache: "no-store",
        },
      );
      if (response.status === 401) {
        denyRoomSession();
        return;
      }
      if (!stillAuthorizedView()) return;
      if (response.redirected || [403, 404].includes(response.status)) {
        setAccessState("revalidate_room");
        return;
      }
      if (!response.ok) {
        const error = (await response.json().catch(() => ({}))) as ErrorPayload;
        if (!stillAuthorizedView()) return;
        if (isRoomLifecycleDenial(error.error?.code)) {
          setAccessState("revalidate_room");
          return;
        }
        throw new Error("status_unavailable");
      }
      const payload: unknown = await response.json();
      if (!stillAuthorizedView()) return;
      if (!payload || typeof payload !== "object" || !("data" in payload)) {
        throw new Error("status_unavailable");
      }
      const data = payload.data;
      if (!data || typeof data !== "object" || !("state" in data)) {
        throw new Error("status_unavailable");
      }
      if (data.state === "not_observed") {
        setOriginalRetryAvailable(true);
        setNotice(
          "Message delivery is still unconfirmed. Check again before sending another message.",
        );
        return;
      }
      if (
        data.state !== "matched" ||
        !("receipt" in data) ||
        !data.receipt ||
        typeof data.receipt !== "object"
      ) {
        throw new Error("status_unavailable");
      }
      const receipt = data.receipt as Record<string, unknown>;
      if (
        receipt.commandType !== "room_message.send" ||
        receipt.targetId !== attempt.body.clientMessageId ||
        typeof receipt.operationId !== "string" ||
        !receipt.operationId ||
        typeof receipt.resultingVersion !== "number" ||
        !Number.isSafeInteger(receipt.resultingVersion) ||
        receipt.resultingVersion < 1 ||
        typeof receipt.committedAt !== "string" ||
        !Number.isFinite(Date.parse(receipt.committedAt))
      ) {
        throw new Error("status_unavailable");
      }
      unconfirmedMessageRef.current = null;
      setUnconfirmedMessage(null);
      setOriginalRetryAvailable(false);
      if (draftRevisionRef.current === attempt.composerRevision) {
        clearDraft();
        setReplyTarget(null);
      }
      clientMessageId.current = crypto.randomUUID();
      idempotencyKey.current = `room_message_${crypto.randomUUID()}`;
      setNotice(
        attempt.body.requestKind === "direct_conversation"
          ? messageSavedNotice
          : attempt.body.requestKind
            ? "Message confirmed. Refresh messages to review the Emorapy request; this check did not start AI."
            : "Message confirmed. Refresh messages to see the current Room.",
      );
      if (attempt.body.requestKind === "direct_conversation") {
        reconcileSavedNativeRequest();
      }
    } catch {
      if (!stillAuthorizedView()) return;
      setNotice(
        "Message delivery is still unconfirmed. Check again before sending another message.",
      );
    } finally {
      messageCheckInFlightRef.current = false;
      setCheckingMessage(false);
    }
  }

  async function retryOriginalMessage() {
    const attempt = unconfirmedMessageRef.current;
    if (
      !attempt ||
      !originalRetryAvailable ||
      checkingMessage ||
      retryingOriginalMessage ||
      messageInFlightRef.current ||
      messageCheckInFlightRef.current ||
      (isDerivedHeld() && attempt.body.requestKind) ||
      accessStateRef.current
    )
      return;
    const wasRejected = messageRejected;
    const accessGeneration = accessGenerationRef.current;
    const stillAuthorizedView = () =>
      mountedRef.current &&
      unconfirmedMessageRef.current === attempt &&
      accessStateRef.current === null &&
      accessGenerationRef.current === accessGeneration;
    messageInFlightRef.current = true;
    setRetryingOriginalMessage(true);
    setOriginalRetryAvailable(false);
    try {
      const response = await fetch(`/api/rooms/${attempt.roomId}/messages`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": attempt.key,
          "X-Emorapy-Expected-Principal": attempt.actorId,
        },
        body: JSON.stringify(attempt.body),
      });
      if (response.status === 401) {
        denyRoomSession();
        return;
      }
      if (!stillAuthorizedView()) return;
      if (response.redirected || [403, 404].includes(response.status)) {
        setAccessState("revalidate_room");
        return;
      }
      if (!response.ok) {
        const error = (await response.json().catch(() => ({}))) as ErrorPayload;
        if (!stillAuthorizedView()) return;
        if (isRoomLifecycleDenial(error.error?.code)) {
          setAccessState("revalidate_room");
          return;
        }
        if (
          wasRejected &&
          isMessagePrecommitRejection(response.status, error.error?.code)
        ) {
          setOriginalRetryAvailable(true);
          setNotice(
            "Message was not sent. Retry the original message or discard it to continue.",
          );
          return;
        }
        throw new Error("unconfirmed");
      }
      const payload: unknown = response.ok
        ? await response.json().catch(() => null)
        : null;
      if (!stillAuthorizedView()) return;
      const confirmed =
        response.status === 200
          ? readConfirmedMessageReceipt(payload, attempt)
          : null;
      if (!confirmed) throw new Error("unconfirmed");
      unconfirmedMessageRef.current = null;
      setUnconfirmedMessage(null);
      setMessageRejected(false);
      if (draftRevisionRef.current === attempt.composerRevision) {
        clearDraft();
        setReplyTarget(null);
      }
      clientMessageId.current = crypto.randomUUID();
      idempotencyKey.current = `room_message_${crypto.randomUUID()}`;
      setNotice(
        attempt.body.requestKind === "direct_conversation"
          ? messageSavedNotice
          : attempt.body.requestKind
            ? "Message confirmed. Refresh messages to review the Emorapy request; this retry did not start AI."
            : "Message confirmed. Refresh messages to see the current Room.",
      );
      if (attempt.body.requestKind === "direct_conversation") {
        reconcileSavedNativeRequest();
      }
    } catch {
      if (!stillAuthorizedView()) return;
      setMessageRejected(false);
      setNotice(
        "Message delivery is still unconfirmed. Check again before sending another message.",
      );
    } finally {
      messageInFlightRef.current = false;
      setRetryingOriginalMessage(false);
    }
  }

  function discardRejectedMessage() {
    const attempt = unconfirmedMessageRef.current;
    if (
      !attempt ||
      !messageRejected ||
      checkingMessage ||
      retryingOriginalMessage ||
      messageInFlightRef.current ||
      messageCheckInFlightRef.current ||
      accessStateRef.current
    )
      return;
    unconfirmedMessageRef.current = null;
    setUnconfirmedMessage(null);
    setMessageRejected(false);
    setOriginalRetryAvailable(false);
    if (draftRevisionRef.current === attempt.composerRevision) {
      clearDraft();
      setReplyTarget(null);
    }
    clientMessageId.current = crypto.randomUUID();
    idempotencyKey.current = `room_message_${crypto.randomUUID()}`;
    setNotice("The unsent original message was discarded.");
  }

  function updateDraft(nextDraft: string) {
    draftRevisionRef.current += 1;
    setDraftRecoveryNotice(null);
    if (
      facilitatorRequestKind !== null &&
      (facilitatorRequestKind === "selected_message_clarification"
        ? nextDraft.trim() !== canonicalGuideClarificationRequest
        : !hasCanonicalEmorapyAddress(nextDraft.trimStart()))
    ) {
      updateFacilitatorRequest(null);
      setNotice(
        "Emorapy was removed from this message. It will remain human-only unless you choose Emorapy again.",
      );
    }
    setDraft(nextDraft);
  }

  function chooseDirectEmorapyRequest() {
    if (room.aiOperations.directConversation.state !== "available") return;
    draftRevisionRef.current += 1;
    setNotice(
      "Emorapy selected. This message and any response will be visible to both participants in this Room.",
    );
    setDraft((current) => insertCanonicalEmorapyAddress(current));
    updateDirectRequestSelection(true);
    setDraftRecoveryNotice(null);
    window.setTimeout(() => composerRef.current?.focus(), 0);
  }

  function clearDirectEmorapyRequest() {
    draftRevisionRef.current += 1;
    updateDirectRequestSelection(false);
    setDraftRecoveryNotice(null);
    setNotice(
      "Emorapy request cleared. Edit the leading address before sending this as a human-only message.",
    );
    window.setTimeout(() => composerRef.current?.focus(), 0);
  }

  function changeReplyTarget(
    target: Extract<
      RoomReadModel["messages"][number],
      { authorType: "human" }
    > | null,
  ) {
    if (
      target?.id !== replyTarget?.id ||
      target?.version !== replyTarget?.version
    ) {
      draftRevisionRef.current += 1;
    }
    setReplyTarget(target);
    if (
      facilitatorRequestKind === "selected_message_clarification" &&
      (target?.id !== replyTarget?.id ||
        target?.version !== replyTarget?.version)
    ) {
      updateFacilitatorRequest(null);
      setNotice(
        "The selected-message Emorapy request was cleared because its exact Reply changed.",
      );
    }
  }

  function chooseSelectedMessageClarification(
    target: Extract<RoomReadModel["messages"][number], { authorType: "human" }>,
  ) {
    if (target.selectedMessageClarification?.state !== "available") return;
    if (
      draft.trim() &&
      (draft.trim() !== canonicalGuideClarificationRequest ||
        replyTarget?.id !== target.id ||
        replyTarget.version !== target.version)
    ) {
      setNotice(
        "Your current draft was preserved. Send or clear it before starting an Emorapy clarification for this message.",
      );
      window.setTimeout(() => composerRef.current?.focus(), 0);
      return;
    }
    draftRevisionRef.current += 1;
    setReplyTarget(target);
    setDraft(canonicalGuideClarificationRequest);
    updateFacilitatorRequest("selected_message_clarification");
    setDraftRecoveryNotice(null);
    setNotice(
      "Emorapy will clarify this exact message when you press Send. Both participants will see the request and response.",
    );
    window.setTimeout(() => composerRef.current?.focus(), 0);
  }

  function charterIdempotencyKey(fingerprint: string) {
    if (charterOperationRef.current?.fingerprint === fingerprint) {
      return charterOperationRef.current.key;
    }
    const operation = {
      fingerprint,
      key: `room_charter_${crypto.randomUUID()}`,
    };
    charterOperationRef.current = operation;
    return operation.key;
  }

  async function runCharterCommand(path: string, body: object) {
    if (accessStateRef.current) return;
    if (!actorUserId) {
      setAccessState("revalidate_room");
      return;
    }
    const accessGeneration = accessGenerationRef.current;
    const stillAuthorizedView = () =>
      mountedRef.current &&
      accessStateRef.current === null &&
      accessGenerationRef.current === accessGeneration;
    const fingerprint = JSON.stringify({ path, body });
    setCharterBusy(true);
    setCharterNotice(null);
    try {
      const response = await fetch(path, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": charterIdempotencyKey(fingerprint),
          "X-Emorapy-Expected-Principal": actorUserId,
        },
        body: JSON.stringify(body),
      });
      if (response.status === 401) {
        denyRoomSession();
        return;
      }
      if (!stillAuthorizedView()) return;
      if (response.redirected) {
        setAccessState("revalidate_room");
        return;
      }
      if (!response.ok) {
        const payload = (await response
          .json()
          .catch(() => ({}))) as ErrorPayload;
        if (!stillAuthorizedView()) return;
        const refreshed =
          payload.error?.code === "stale_version" ? await refreshRoom() : false;
        if (!stillAuthorizedView()) return;
        throw new Error(
          payload.error?.code === "stale_version"
            ? refreshed
              ? "The Room setting changed. The current setting is shown; review it before trying again."
              : "The Room setting changed. Refresh messages before trying again."
            : (payload.error?.message ?? "The Room setting was not saved."),
        );
      }
      const result = (await response.json()) as Envelope<RoomReadModel>;
      if (!stillAuthorizedView()) return;
      replaceRoom(result.data);
      charterOperationRef.current = null;
      setCharterNotice("Room setting saved.");
    } catch (error) {
      if (!stillAuthorizedView()) return;
      setCharterNotice(
        error instanceof Error && error.message !== "Failed to fetch"
          ? error.message
          : "The Room setting change was not confirmed. Your chat and draft are unchanged.",
      );
    } finally {
      setCharterBusy(false);
    }
  }

  function proposeCharter(
    mode: RoomCharterMode,
    triggerIds: readonly RoomCharterTriggerId[],
  ) {
    const current = roomRef.current;
    void runCharterCommand(`/api/rooms/${roomId}/charters`, {
      mode,
      triggerIds,
      expectedRoomVersion: current.roomVersion,
      expectedEffectiveCharterVersion: current.charter.version,
      expectedPendingCharterVersion: current.pendingCharter?.version ?? null,
    });
  }

  function decideCharter(decision: "approve" | "reject") {
    const current = roomRef.current;
    if (!current.pendingCharter) return;
    void runCharterCommand(
      `/api/rooms/${roomId}/charters/${current.pendingCharter.version}/decisions`,
      {
        decision,
        expectedRoomVersion: current.roomVersion,
        expectedEffectiveCharterVersion: current.charter.version,
        expectedPendingCharterVersion: current.pendingCharter.version,
      },
    );
  }

  async function generateSharedFrame(retry = false) {
    if (
      isDerivedHeld() ||
      toolsNeedExplicitReload ||
      accessStateRef.current ||
      frameInFlightRef.current ||
      savedFrameRef.current ||
      frameReadbackPending
    )
      return;
    if (!actorUserId) {
      setAccessState("revalidate_room");
      return;
    }
    const accessGeneration = accessGenerationRef.current;
    const stillAuthorizedView = () =>
      mountedRef.current &&
      accessStateRef.current === null &&
      accessGenerationRef.current === accessGeneration;
    const current = roomRef.current;
    const regenerating = current.availableActions.includes(
      "regenerate_shared_frame",
    );
    if (retry) {
      if (!frameUnknown || !frameAttemptRef.current) return;
    } else {
      if (
        frameAttemptRef.current ||
        (!regenerating &&
          !current.availableActions.includes("generate_shared_frame"))
      )
        return;
      frameAttemptRef.current = Object.freeze({
        actor: actorUserId,
        key: frameOperationRef.current,
        expectedRoomVersion: current.roomVersion,
        body: JSON.stringify({
          expectedRoomVersion: current.roomVersion,
          expectedCharterVersion: current.charter.version,
        }),
      });
    }
    const attempt = frameAttemptRef.current;
    if (!attempt || attempt.actor !== actorUserId) return;
    frameInFlightRef.current = true;
    setFrameBusy(true);
    setFrameNotice(null);
    try {
      const controller = new AbortController();
      let timer: ReturnType<typeof setTimeout> | undefined;
      const exchange = (async () => {
        const response = await fetch(`/api/cases/${caseId}/frames/runs`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Idempotency-Key": attempt.key,
            "X-Emorapy-Expected-Principal": attempt.actor,
          },
          body: attempt.body,
          signal: controller.signal,
        });
        if (response.status === 401) {
          denyRoomSession();
          return null;
        }
        if (response.redirected) {
          if (stillAuthorizedView()) setAccessState("revalidate_room");
          return null;
        }
        if (response.status !== 200) throw new Error("Unconfirmed Frame.");
        return response.json().catch(() => null) as Promise<unknown>;
      })();
      let payload: unknown;
      try {
        payload = await Promise.race([
          exchange,
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => {
              controller.abort();
              reject(new Error("Frame response deadline exceeded."));
            }, 10_000);
          }),
        ]);
      } finally {
        clearTimeout(timer);
      }
      if (!stillAuthorizedView()) return;
      const result = payload as {
        data?: {
          frame?: { id?: unknown; version?: unknown; manifestHash?: unknown };
          roomVersion?: unknown;
        };
        receipt?: {
          commandType?: unknown;
          operationId?: unknown;
          targetId?: unknown;
          resultingVersion?: unknown;
          idempotencyStatus?: unknown;
          committedAt?: unknown;
        };
      } | null;
      const frame = result?.data?.frame;
      const version = result?.data?.roomVersion;
      if (
        !frame ||
        typeof frame.id !== "string" ||
        !z.uuid().safeParse(frame.id).success ||
        typeof frame.version !== "number" ||
        !Number.isSafeInteger(frame.version) ||
        frame.version <= 0 ||
        typeof frame.manifestHash !== "string" ||
        !/^[a-f0-9]{64}$/.test(frame.manifestHash) ||
        typeof version !== "number" ||
        !Number.isSafeInteger(version) ||
        version <= 0 ||
        version !== attempt.expectedRoomVersion + 1 ||
        result?.receipt?.commandType !== "shared_frame.generate" ||
        !z.uuid().safeParse(result.receipt.operationId).success ||
        result.receipt.targetId !== caseId ||
        result.receipt.resultingVersion !== version ||
        !z.iso.datetime().safeParse(result.receipt.committedAt).success ||
        (result.receipt.idempotencyStatus !== "created" &&
          result.receipt.idempotencyStatus !== "replayed")
      ) {
        throw new Error("The shared summary result could not be confirmed.");
      }
      const saved = {
        id: frame.id,
        version: frame.version,
        manifestHash: frame.manifestHash,
        roomVersion: version,
      };
      frameAttemptRef.current = null;
      setFrameUnknown(false);
      savedFrameRef.current = saved;
      setFrameReadbackPending(true);
      const roomAtRead = roomRef.current;
      try {
        const refreshedRoom = await loadRoom();
        if (!stillAuthorizedView()) return;
        if (roomRef.current === roomAtRead) {
          if (settleSavedFrame(refreshedRoom, true)) {
            replaceRoom(refreshedRoom);
          }
        } else if (matchesSavedFrame(roomRef.current, saved)) {
          settleSavedFrame(roomRef.current, false);
        }
      } catch {
        // The saved summary remains held until an authorized readback succeeds.
      }
    } catch {
      if (!stillAuthorizedView()) return;
      setFrameUnknown(true);
    } finally {
      frameInFlightRef.current = false;
      if (stillAuthorizedView()) setFrameBusy(false);
    }
  }

  const currentUser = room.participants.find(
    (participant) => participant.isCurrentUser,
  );
  const stopAttemptMatchesSource = (
    attempt: SharedDirectMentionStopAttempt | undefined,
    source: Extract<RoomReadModel["messages"][number], { authorType: "human" }>,
  ) =>
    attempt !== undefined &&
    attempt.actorId === actorUserId &&
    attempt.roomId === roomId &&
    attempt.caseId === caseId &&
    attempt.sourceMessageId === source.id &&
    attempt.sourceMessageVersion === source.version;
  const isPendingNativeStopSource = (
    candidateRoom: RoomReadModel,
    attempt: SharedDirectMentionStopAttempt,
  ) => {
    const candidate = candidateRoom.messages.find(
      (message) => message.id === attempt.sourceMessageId,
    );
    return (
      candidate?.authorType === "human" &&
      candidate.authorUserId === attempt.actorId &&
      candidate.isCurrentUser &&
      candidate.version === attempt.sourceMessageVersion &&
      candidate.facilitatorRequestKind === "direct_conversation" &&
      candidate.facilitatorRequestHandledInBackground === true &&
      candidate.facilitatorRequestStatus === "pending" &&
      candidate.facilitatorRequestStopped !== true
    );
  };
  const stopPendingDirectMention = async (
    message: Extract<
      RoomReadModel["messages"][number],
      { authorType: "human" }
    >,
  ) => {
    const currentRoom = roomRef.current;
    const source = currentRoom.messages.find(
      (candidate) => candidate.id === message.id,
    );
    if (
      !actorUserId ||
      !source ||
      source.authorType !== "human" ||
      source.authorUserId !== actorUserId ||
      !source.isCurrentUser ||
      source.facilitatorRequestKind !== "direct_conversation" ||
      source.facilitatorRequestHandledInBackground !== true ||
      source.facilitatorRequestStatus !== "pending" ||
      source.facilitatorRequestStopped === true ||
      currentRoom.roomId !== roomId ||
      currentRoom.caseId !== caseId ||
      accessStateRef.current !== null ||
      sourceHoldRef.current !== null ||
      connectionHoldRef.current !== null
    ) {
      return;
    }

    const prior = sharedDirectMentionStopAttemptsRef.current.get(source.id);
    const reusable = stopAttemptMatchesSource(prior, source)
      ? prior
      : undefined;
    if (reusable?.phase === "sending") return;
    const attempt: SharedDirectMentionStopAttempt = reusable ?? {
      actorId: actorUserId,
      roomId,
      caseId,
      sourceMessageId: source.id,
      sourceMessageVersion: source.version,
      idempotencyKey: `shared_direct_mention_stop_${crypto.randomUUID()}`,
      phase: "sending",
    };
    const requestScope = getCurrentSharedRequestScopeGeneration();
    if (requestScope === null) return;
    const isCurrentStopView = () => {
      const latest = roomRef.current;
      const latestSource = latest.messages.find(
        (candidate) => candidate.id === attempt.sourceMessageId,
      );
      return (
        getCurrentSharedRequestScopeGeneration() === requestScope &&
        actorUserId === attempt.actorId &&
        latest.roomId === attempt.roomId &&
        latest.caseId === attempt.caseId &&
        latestSource?.authorType === "human" &&
        latestSource.authorUserId === attempt.actorId &&
        latestSource.version === attempt.sourceMessageVersion
      );
    };
    const setPhase = (phase: SharedDirectMentionStopAttempt["phase"]) =>
      setSharedDirectMentionStopAttempt(
        source.id,
        { ...attempt, phase },
        attempt.idempotencyKey,
      );
    const readBack = async (): Promise<
      "pending" | "terminal" | "unavailable"
    > => {
      try {
        const snapshot = await readRoomPage();
        if (
          !isCurrentStopView() ||
          snapshot.roomId !== attempt.roomId ||
          snapshot.caseId !== attempt.caseId
        ) {
          return "unavailable";
        }
        const applied = replaceRoom(snapshot);
        const latest = roomRef.current;
        if (!applied && latest.roomVersion < snapshot.roomVersion) {
          return "unavailable";
        }
        const latestSource = latest.messages.find(
          (candidate) => candidate.id === attempt.sourceMessageId,
        );
        if (latestSource?.authorType !== "human") return "unavailable";
        if (latestSource.facilitatorRequestStopped === true) return "terminal";
        return isPendingNativeStopSource(latest, attempt)
          ? "pending"
          : "terminal";
      } catch (error) {
        if (error instanceof RoomLoadError && isCurrentStopView()) {
          if (error.status === 401) denyRoomSession();
          else {
            const nextAccessState = accessStateFromError(error);
            if (nextAccessState) setAccessState(nextAccessState);
          }
        }
        return "unavailable";
      }
    };

    setSharedDirectMentionStopAttempt(source.id, {
      ...attempt,
      phase: "sending",
    });
    try {
      if (reusable?.phase === "unconfirmed") {
        const beforeRetry = await readBack();
        if (!isCurrentStopView()) return;
        if (beforeRetry === "terminal") {
          setSharedDirectMentionStopAttempt(
            source.id,
            null,
            attempt.idempotencyKey,
          );
          return;
        }
        if (beforeRetry !== "pending") {
          setPhase(reusable.phase);
          return;
        }
      }

      if (
        !isCurrentStopView() ||
        !isPendingNativeStopSource(roomRef.current, attempt)
      ) {
        setSharedDirectMentionStopAttempt(
          source.id,
          null,
          attempt.idempotencyKey,
        );
        return;
      }

      let response: Response | null = null;
      try {
        response = await fetch(
          `/api/rooms/${encodeURIComponent(roomId)}/messages/${encodeURIComponent(source.id)}/stop`,
          {
            method: "POST",
            cache: "no-store",
            headers: {
              "Content-Type": "application/json",
              "Idempotency-Key": attempt.idempotencyKey,
              "X-Emorapy-Expected-Principal": actorUserId,
            },
            body: JSON.stringify({ sourceMessageVersion: source.version }),
          },
        );
      } catch {
        // Resolve ambiguous transport outcomes through the original Room read.
      }
      if (!isCurrentStopView()) return;
      if (response?.status === 401) {
        denyRoomSession();
        setSharedDirectMentionStopAttempt(
          source.id,
          null,
          attempt.idempotencyKey,
        );
        return;
      }
      const afterResponse = await readBack();
      if (!isCurrentStopView()) return;
      if (afterResponse === "terminal") {
        setSharedDirectMentionStopAttempt(
          source.id,
          null,
          attempt.idempotencyKey,
        );
        return;
      }
      setPhase("unconfirmed");
    } finally {
      const current = sharedDirectMentionStopAttemptsRef.current.get(source.id);
      if (
        mountedRef.current &&
        current?.idempotencyKey === attempt.idempotencyKey &&
        current.phase === "sending"
      ) {
        setSharedDirectMentionStopAttempt(source.id, {
          ...attempt,
          phase: "unconfirmed",
        });
      }
    }
  };
  const answeredMentionSourceIds = new Set(
    room.messages
      .filter((message) => message.authorType === "shared_facilitator")
      .flatMap((message) =>
        message.intervention.sources.map((source) => source.sourceId),
      ),
  );
  const humanRoomMessages = room.messages.filter(
    (
      message,
    ): message is Extract<
      RoomReadModel["messages"][number],
      { authorType: "human" }
    > => message.authorType === "human",
  );
  const checkableFakeDirectMention = humanRoomMessages.find(
    (message) =>
      message.isCurrentUser &&
      message.facilitatorRequestHandledInBackground !== true &&
      message.facilitatorRequestKind === "direct_conversation" &&
      message.facilitatorRequestStatus === "pending" &&
      message.facilitatorRequestCheckAvailable === true &&
      !recordedDirectMentions.has(message.id) &&
      !checkedUnknownDirectMentions.has(message.id),
  );
  const directMentionIsUnconfirmed = (messageId: string) =>
    unconfirmedDirectMentions.has(messageId) ||
    (uncertainDirectMentions.has(messageId) &&
      !hasDecisiveDirectMentionStatus(room, messageId));
  const hasOtherUnconfirmedAiRequests =
    unconfirmedGuideRequests.size > 0 ||
    [
      ...new Set([...unconfirmedDirectMentions, ...uncertainDirectMentions]),
    ].some(
      (id) =>
        directMentionIsUnconfirmed(id) &&
        id !== checkableFakeDirectMention?.id &&
        !checkedUnknownDirectMentions.has(id),
    );
  const recoverableFacilitatorRequest = humanRoomMessages.find((message) => {
    if (!message.isCurrentUser || !message.facilitatorRequested) return false;
    if (message.facilitatorRequestKind === "selected_message_clarification") {
      if (unconfirmedGuideRequests.has(message.id)) return false;
      const reply = message.exactContextLinks?.find(
        (link) => link.kind === "reply",
      );
      const selected = reply
        ? humanRoomMessages.find(
            (candidate) =>
              candidate.id === reply.messageId &&
              candidate.version === reply.messageVersion,
          )
        : undefined;
      return (
        message.facilitatorRequestRecoverable !== false &&
        reply?.availability === "available" &&
        selected?.selectedMessageClarification?.state === "available" &&
        !answeredMentionSourceIds.has(
          `message:${reply.messageId}:v${reply.messageVersion}`,
        )
      );
    }
    return (
      message.facilitatorRequestKind === "direct_conversation" &&
      !uncertainDirectMentions.has(message.id) &&
      !unconfirmedDirectMentions.has(message.id) &&
      !checkedUnknownDirectMentions.has(message.id) &&
      message.facilitatorRequestHandledInBackground !== true &&
      message.facilitatorRequestCheckAvailable !== true &&
      (message.facilitatorRequestStatus === "not_started" ||
        message.facilitatorRequestStatus === "pending") &&
      message.facilitatorRequestRecoverable === true &&
      room.aiOperations.directConversation?.state === "available" &&
      !answeredMentionSourceIds.has(`message:${message.id}:v${message.version}`)
    );
  });
  const hasUnloadedGuideContext = humanRoomMessages.some((message) => {
    if (
      !message.isCurrentUser ||
      !message.facilitatorRequested ||
      message.facilitatorRequestRecoverable === false ||
      unconfirmedGuideRequests.has(message.id) ||
      message.facilitatorRequestKind !== "selected_message_clarification"
    )
      return false;
    const reply = message.exactContextLinks?.find(
      (link) => link.kind === "reply" && link.availability === "available",
    );
    return (
      !!reply &&
      !answeredMentionSourceIds.has(
        `message:${reply.messageId}:v${reply.messageVersion}`,
      ) &&
      !humanRoomMessages.some(
        (candidate) =>
          candidate.id === reply.messageId &&
          candidate.version === reply.messageVersion,
      )
    );
  });

  function openMobileSupport(
    tab: MobileSupportTab = "work",
    target?: MobileWorkTarget,
  ) {
    const memoryFrameHeld =
      memoryFramePending(roomRef.current, memorySnapshotRef.current) ||
      (memoryExpiryHoldRef.current &&
        (roomRef.current.sharedFrame?.memorySources.length ?? 0) > 0);
    if (
      tab !== "room" &&
      (sourceHoldRef.current ||
        connectionHoldRef.current ||
        toolsNeedExplicitReloadRef.current ||
        (tab === "work" && memoryFrameHeld))
    )
      return;
    setAiActivityOpen(false);
    setMobileSupportTab(tab);
    if (tab === "work") {
      setMobileExpandedWorkTarget(target ?? null);
    }
    if (target === "shared_frame") setSharedFrameExpanded(true);
    if (target === "perspective_exchange") setPerspectiveExpanded(true);
    if (target === "agreement") setAgreementExpanded(true);
    if (target === "repair_plan") setRepairPlanExpanded(true);
    setMobileSupportOpen(true);
  }

  function openMobileSafety() {
    setMobileSupportOpen(true);
    setMobileSupportTab("room");
    window.requestAnimationFrame(() => {
      if (safetyDetailsRef.current) safetyDetailsRef.current.open = true;
      safetySummaryRef.current?.focus();
    });
  }

  function handleTimelineScroll() {
    onTranscriptScroll();
  }

  function handleMobileWorkSummary(
    event: ReactMouseEvent<HTMLElement>,
    target: MobileWorkTarget,
  ) {
    event.preventDefault();
    setMobileExpandedWorkTarget((current) =>
      current === target ? null : target,
    );
  }

  function openSharedFrameSupport() {
    if (!sharedFrameDetailsRef.current) return;
    setSharedFrameExpanded(true);
    openMobileSupport("work", "shared_frame");
    window.requestAnimationFrame(() => sharedFrameSummaryRef.current?.focus());
  }

  const frameUnknownNotice = frameUnknown ? (
    <div className={styles.interventionNotice}>
      <p role="status">
        The shared summary could not be confirmed. It may have been added or may
        still be processing.
      </p>
      <p>
        Retrying may run AI for the first time if the earlier request did not
        reach the server. Leaving or reloading loses this retry, and unsaved
        Room tool edits may be lost.
      </p>
      <button
        type="button"
        disabled={
          frameBusy ||
          aiDispatchHeld ||
          toolsNeedExplicitReload ||
          room.interaction !== "active"
        }
        onClick={() => void generateSharedFrame(true)}
      >
        Retry same summary request
      </button>
    </div>
  ) : null;
  const frameSavedNotice = frameReadbackPending ? (
    <div className={styles.interventionNotice}>
      <p role="status">
        The shared summary was saved. Refresh messages in Room settings to see
        the latest conversation.
      </p>
      <p>
        Unsaved changes in Room tools may be lost when you reload.{" "}
        <a href={`/rooms/${roomId}`}>Reload Room</a>
      </p>
    </div>
  ) : null;

  if (accessState) {
    if (accessState === "revalidate_room") {
      return (
        <section className={styles.accessEnded} aria-labelledby="access-title">
          <p className={styles.eyebrow}>Room access</p>
          <h1 id="access-title">Reload this room to continue.</h1>
          <p>Reload to check your current account and access.</p>
          <p>Unsaved changes in Room tools may be lost when you reload.</p>
          <a href={`/rooms/${roomId}`}>Reload room</a>
        </section>
      );
    }
    if (accessState === "case_closed") {
      return closure ? (
        <ClosureView
          closure={closure}
          draft={draft}
          onClearDraft={clearDraft}
        />
      ) : (
        <section className={styles.accessEnded} aria-labelledby="access-title">
          <p className={styles.eyebrow}>Shared case record</p>
          <h1 id="access-title">This case is closed.</h1>
          <p>{notice ?? "The closure record is being loaded."}</p>
          <a href={`/cases/${caseId}/closure`}>Open closure record</a>
        </section>
      );
    }
    if (accessState === "safety_hold") {
      if (!safety) {
        return (
          <section
            className={styles.accessEnded}
            aria-labelledby="access-title"
          >
            <p className={styles.eyebrow}>Shared safety boundary</p>
            <h1 id="access-title">Shared activity is paused.</h1>
            <p>Return Home and open the available private safety path.</p>
            <a href="/home">Return home</a>
          </section>
        );
      }
      const heldSafety: SafetyReadModel =
        safety.state === "safety_hold"
          ? safety
          : {
              ...safety,
              state: "safety_hold",
              check: null,
              sharedCopy: safetyHoldCopy,
              availableActions: ["open_private_continuation"],
            };
      return (
        <SafetyHoldUnavailable
          safety={heldSafety}
          draft={draft}
          onClearDraft={clearDraft}
        />
      );
    }
    return (
      <section className={styles.accessEnded} aria-labelledby="access-title">
        <p className={styles.eyebrow}>Your connection changed</p>
        <h1 id="access-title">
          {accessState === "unavailable"
            ? "This shared room is no longer available."
            : `Shared activity is ${accessState === "paused" ? "paused" : "ended"}.`}
        </h1>
        <p>
          No further room content is being delivered. Your unsent draft remains
          in this mounted browser view
          {draft ? ` (${draft.length} characters)` : ""}.
        </p>
        {draft ? (
          <section className={styles.accessDraft}>
            <label htmlFor="preserved-room-draft">Preserved unsent draft</label>
            <textarea
              id="preserved-room-draft"
              value={draft}
              readOnly
              rows={4}
            />
            <div>
              <button
                type="button"
                onClick={() => {
                  void navigator.clipboard
                    .writeText(draft)
                    .then(() => setDraftRecoveryNotice("Draft copied."))
                    .catch(() =>
                      setDraftRecoveryNotice(
                        "Copy was unavailable. Select the draft text manually.",
                      ),
                    );
                }}
              >
                Copy draft
              </button>
              <button
                type="button"
                onClick={() => {
                  clearDraft();
                  setDraftRecoveryNotice("Local draft cleared.");
                }}
              >
                Clear draft
              </button>
            </div>
            {draftRecoveryNotice ? (
              <p role="status">{draftRecoveryNotice}</p>
            ) : null}
          </section>
        ) : null}
        {accessState !== "unavailable" && relationshipLifecycle ? (
          <RelationshipLifecyclePanel
            key={`${relationshipLifecycle.id}:${relationshipLifecycle.version}`}
            initialLifecycle={relationshipLifecycle}
            actorUserId={actorUserId}
            refreshOnMount
            onSessionDenied={denyRoomSession}
            onLifecycleChange={(nextLifecycle) => {
              setRelationshipLifecycle(nextLifecycle);
              if (nextLifecycle.status === "linked") {
                setLifecycleAccessState(null);
                setNotice("Shared activity resumed. Rechecking the room now.");
              } else {
                setLifecycleAccessState(nextLifecycle.status);
              }
            }}
          />
        ) : null}
        <a href="/home">Return home</a>
      </section>
    );
  }

  if (closureUnconfirmed) {
    return (
      <section
        className={styles.accessEnded}
        aria-labelledby="unconfirmed-closure-title"
      >
        <p className={styles.eyebrow}>Room status</p>
        <h1 id="unconfirmed-closure-title">
          Closure status could not be confirmed.
        </h1>
        <p>
          Reload to check the Room before taking another action. Unsaved Room
          tool drafts may be lost or may already be unavailable.
        </p>
        {draft ? (
          <section className={styles.accessDraft}>
            <label htmlFor="unconfirmed-closure-draft">
              Preserved unsent draft
            </label>
            <textarea
              id="unconfirmed-closure-draft"
              value={draft}
              readOnly
              rows={4}
            />
          </section>
        ) : null}
        <a href={`/rooms/${roomId}`}>Reload Room</a>
      </section>
    );
  }

  if (closureConfirmed) {
    return (
      <section
        className={styles.accessEnded}
        aria-labelledby="confirmed-closure-title"
      >
        <p className={styles.eyebrow}>Shared case record</p>
        <h1 id="confirmed-closure-title">This Room is closed.</h1>
        <p>
          Reload the Room to review its current read-only record. Unsaved Room
          tool drafts may be lost or may already be unavailable.
        </p>
        {draft ? (
          <section className={styles.accessDraft}>
            <label htmlFor="confirmed-closure-draft">
              Preserved unsent draft
            </label>
            <textarea
              id="confirmed-closure-draft"
              value={draft}
              readOnly
              rows={4}
            />
          </section>
        ) : null}
        <a href={`/rooms/${roomId}`}>Reload Room</a>
      </section>
    );
  }

  const messageClusters = roomMessageClusters(room.messages);

  return (
    <div
      className={styles.roomShell}
      data-support-open={mobileSupportOpen || aiActivityOpen}
    >
      {/* Current Room readback may release transcript content while tool drafts
          remain held. Verify Memory independently, with no command surface. */}
      {!sourceOrConnectionHold &&
      (toolsNeedExplicitReload || supportNeedsReload || memoryNeedsReload) &&
      !memoryCommandUnconfirmed &&
      !memoryExpiryHold &&
      !memoryRateLimitTerminal &&
      initialSharedMemory ? (
        <SharedMemoryPanel
          verificationOnly
          caseId={caseId}
          actorUserId={actorUserId}
          initialMemory={initialSharedMemory}
          held={memoryCommandUnconfirmed || memoryExpiryHold}
          heldRef={memoryCommandUnconfirmedRef}
          getAuthorityToken={memoryReadAuthorityToken}
          readPendingRef={memoryReadPendingRef}
          commandActiveRef={memoryCommandActiveRef}
          correctionDraft={memoryCorrectionDraft}
          onCorrectionDraftChange={setMemoryCorrectionDraft}
          onRefreshFailed={holdSharedMemory}
          onExpiryHold={holdExpiredMemory}
          onMemorySnapshot={acceptMemorySnapshot}
          onMemoryReadStarted={beginMemoryRead}
          onCommandUnconfirmed={holdSharedMemory}
          onAccessDenied={() => setAccessState("revalidate_room")}
          onSessionDenied={denyRoomSession}
          onRoomChanged={async () => {}}
        />
      ) : null}
      <section
        className={styles.chat}
        aria-labelledby="room-title"
        inert={isNarrowScreen && mobileSupportOpen ? true : undefined}
      >
        <header className={styles.roomHeader}>
          <div>
            <h1 id="room-title">{room.neutralTopic}</h1>
            <p>
              {room.participants
                .map((participant) => participant.displayName)
                .join(" + ")}
            </p>
          </div>
          <div className={styles.headerActions}>
            <button
              type="button"
              disabled={derivedHold}
              onClick={() => {
                setMobileSupportOpen(false);
                setAiActivityOpen(true);
              }}
            >
              <Sparkle
                className={styles.phoneIcon}
                aria-hidden="true"
                size={20}
              />
              <span className={styles.controlLabel}>AI activity</span>
            </button>
            {room.interaction === "active" ? (
              <button type="button" onClick={openMobileSafety}>
                <ShieldCheck
                  className={styles.phoneIcon}
                  aria-hidden="true"
                  size={20}
                />
                <span className={styles.controlLabel}>Safety &amp; leave</span>
              </button>
            ) : null}
            <button
              ref={mobileSupportTriggerRef}
              className={styles.mobileRoomToolsTrigger}
              type="button"
              aria-haspopup="dialog"
              aria-expanded={mobileSupportOpen}
              aria-controls="mobile-room-support-sheet"
              aria-label="Open Room tools"
              onClick={() =>
                openMobileSupport(toolsUnavailable ? "room" : "work")
              }
            >
              <FolderOpen aria-hidden="true" size={20} weight="regular" />
              <span className={styles.controlLabel}>Tools</span>
            </button>
            <span
              hidden={
                connectionState === "live" && room.interaction !== "read_only"
              }
              role="status"
              data-state={
                room.interaction === "read_only" ? "offline" : connectionState
              }
            >
              {room.interaction === "read_only"
                ? "Read-only history"
                : connectionState === "live"
                  ? "Connected"
                  : connectionState === "offline"
                    ? "Offline - draft preserved"
                    : connectionState === "reconnecting"
                      ? "Reconnecting..."
                      : "Connecting..."}
            </span>
            <small className={styles.emorapyStatus} data-emorapy-status>
              <Sparkle aria-hidden="true" size={14} weight="fill" />
              {derivedHold
                ? "Checking shared authority"
                : memoryRateLimitTerminal
                  ? "Emorapy unavailable"
                  : memoryAiUnverified && !memoryNeedsReload
                    ? "Checking shared memory"
                    : room.aiOperations.directConversation.state === "available"
                      ? roomModeLabel(room.charter.mode)
                      : room.charter.mode === "listen"
                        ? roomModeLabel("listen")
                        : "Emorapy unavailable"}
            </small>
          </div>
        </header>

        <div
          ref={roomNoticesRef}
          className={styles.roomNotices}
          role={connectionHold ? "region" : undefined}
          aria-label={
            connectionHold ? "Room connection and recovery notices" : undefined
          }
          tabIndex={connectionHold ? 0 : undefined}
        >
          {derivedHold ? (
            <div
              className={styles.interventionNotice}
              data-source-reconciliation={sourceHold?.phase}
              data-connection-reconciliation={
                connectionHold ? "pending" : undefined
              }
              role="status"
            >
              <p>
                Some shared AI content is temporarily hidden while current
                authority is checked.
              </p>
              {sourceChangeUnconfirmed &&
              sourceHold?.phase === "unconfirmed" ? (
                <div>
                  <p>
                    {sourceChangeUnconfirmedAction === "withdraw"
                      ? "The source withdrawal is unconfirmed."
                      : "The source correction is unconfirmed."}
                  </p>
                  <button
                    type="button"
                    onClick={() => void checkSourceChange()}
                    disabled={
                      sourceChangeChecking || sourceChangeBusyId !== null
                    }
                  >
                    {sourceChangeChecking
                      ? "Checking source change status..."
                      : "Check source change status"}
                  </button>
                  {sourceChangeRetryAvailable &&
                  room.interaction === "active" ? (
                    <div>
                      <p>
                        The original source change was not observed yet.
                        Retrying it may make the shared change for the first
                        time.
                      </p>
                      <button
                        type="button"
                        onClick={() => void retrySourceChange()}
                        disabled={
                          sourceChangeChecking || sourceChangeBusyId !== null
                        }
                      >
                        Retry original source change
                      </button>
                    </div>
                  ) : null}
                </div>
              ) : null}
            </div>
          ) : null}
          {toolsNeedExplicitReload ? (
            <p className={styles.interventionNotice} role="status">
              {memoryCommandUnconfirmed
                ? "Your shared-memory change was not confirmed and may have been saved. "
                : null}
              Room tools need a fresh page after the connection changed. Unsaved
              edits in Room tools may be lost when you reload.{" "}
              <a href={`/rooms/${roomId}`}>Reload Room tools</a>
            </p>
          ) : null}
          {memoryNeedsReload && !toolsNeedExplicitReload ? (
            <p className={styles.interventionNotice} role="status">
              {memoryCommandUnconfirmed
                ? "Your shared-memory change was not confirmed and may have been saved. "
                : null}
              {memoryRateLimitTerminal
                ? "Shared memory could not be checked because requests are temporarily rate limited. Dependent AI content remains unavailable until its current state is confirmed. "
                : "Shared memory is unavailable until you reload this Room. Its current state could not be confirmed. Unsaved Room tool edits may be lost when you reload or may already be unavailable. "}
              <a href={`/rooms/${roomId}`}>Reload Room tools</a>
            </p>
          ) : null}
          {memoryExpiryHold &&
          !memoryNeedsReload &&
          !toolsNeedExplicitReload ? (
            <p className={styles.interventionNotice} role="status">
              Shared memory and dependent AI content could not be confirmed.
              Unsaved Room tool edits may be lost when you reload.{" "}
              <a href={`/rooms/${roomId}`}>Reload Room tools</a>
            </p>
          ) : null}
          {memoryDependentPending &&
          supportNeedsReload &&
          !memoryNeedsReload &&
          !toolsNeedExplicitReload ? (
            <p className={styles.interventionNotice} role="status">
              Shared memory and dependent AI content need a fresh page. Unsaved
              Room tool edits may be lost when you reload.{" "}
              <a href={`/rooms/${roomId}`}>Reload Room tools</a>
            </p>
          ) : null}
          {!initialSharedMemory &&
          initialMemoryUnavailable &&
          !memoryExpiryHold &&
          !toolsNeedExplicitReload ? (
            <p className={styles.interventionNotice} role="status">
              Shared memory and related AI content could not be confirmed.
              Unsaved Room tool edits may be lost when you reload.{" "}
              <a href={`/rooms/${roomId}`}>Reload Room tools</a>
            </p>
          ) : null}
          {!derivedHold &&
          !toolsNeedExplicitReload &&
          !memoryNeedsReload &&
          supportNeedsReload &&
          (initialSharedMemory || repairPlanDesign) ? (
            <p className={styles.interventionNotice} role="status">
              Some Room tools need a fresh page before they can be used.{" "}
              <a href={`/rooms/${roomId}`}>Reload Room tools</a>
            </p>
          ) : null}
          {!mobileSupportOpen ? frameSavedNotice : null}
          {!mobileSupportOpen ? frameUnknownNotice : null}
          {roomRefreshNotice ? (
            <p className={styles.interventionNotice} role="status">
              {roomRefreshNotice}
            </p>
          ) : null}
          {unavailableSupportAreas.includes("repair_plan") ? (
            <section
              className={styles.sourceChangeNotice}
              data-testid="repair-plan-initial-read-unavailable"
              role="status"
            >
              <strong>Planning support is temporarily unavailable.</strong>
              <p>
                Your Room conversation still works. Try the Repair Plan again
                later.
              </p>
              <a href={`/rooms/${roomId}`}>Try Repair Plan again</a>
            </section>
          ) : null}
          {unavailableSupportAreas.some((area) => area !== "repair_plan") ? (
            <section className={styles.sourceChangeNotice} role="status">
              <strong>
                Some supporting details are temporarily unavailable.
              </strong>
              <p>
                Your Room conversation still works. Try these again later:{" "}
                {unavailableSupportAreas
                  .filter((area) => area !== "repair_plan")
                  .map((area) => supportAreaLabels[area])
                  .join(", ")}
                .
              </p>
            </section>
          ) : null}

          {room.interaction === "read_only" ? (
            <section className={styles.sourceChangeNotice} role="status">
              <h2>
                {room.readOnlyReason === "relationship_paused"
                  ? "Shared activity is paused."
                  : room.readOnlyReason === "room_paused"
                    ? "This Room is paused."
                    : "This Room is closed."}
              </h2>
              <p>
                Previously visible conversation remains available while the
                relationship is linked. New messages and shared changes are
                disabled.
              </p>
              {room.readOnlyReason === "case_closed" && closure ? (
                <section aria-label="Closure controls">
                  <p>
                    This administrative closure does not say the relationship
                    was repaired, that anyone agreed, or how either person felt.
                  </p>
                  <p>{closure.export.explanation}</p>
                  <button type="button" disabled>
                    Export unavailable
                  </button>
                  {closure.availableActions.includes("start_new_case") ? (
                    <a href="/cases/new">Start a new Room</a>
                  ) : null}
                </section>
              ) : null}
              {draft ? (
                <section className={styles.accessDraft}>
                  <label htmlFor="preserved-read-only-room-draft">
                    Preserved unsent draft
                  </label>
                  <textarea
                    id="preserved-read-only-room-draft"
                    value={draft}
                    readOnly
                    rows={4}
                    onFocus={(event) => {
                      const container = roomNoticesRef.current;
                      if (!container) return;
                      const field = event.currentTarget.getBoundingClientRect();
                      const bounds = container.getBoundingClientRect();
                      const inset = 6;
                      if (field.height + inset * 2 > bounds.height) {
                        const label = event.currentTarget.labels?.[0];
                        const top = label
                          ? label.getBoundingClientRect().top
                          : field.top;
                        container.scrollTop += top - bounds.top - inset;
                      } else if (field.top < bounds.top + inset) {
                        container.scrollTop += field.top - bounds.top - inset;
                      } else if (field.bottom > bounds.bottom - inset) {
                        container.scrollTop +=
                          field.bottom - bounds.bottom + inset;
                      }
                    }}
                  />
                  <div>
                    <button
                      type="button"
                      onClick={() => {
                        void navigator.clipboard
                          .writeText(draft)
                          .then(() => setDraftRecoveryNotice("Draft copied."))
                          .catch(() =>
                            setDraftRecoveryNotice(
                              "Copy was unavailable. Select the draft text manually.",
                            ),
                          );
                      }}
                    >
                      Copy draft
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        clearDraft();
                        setDraftRecoveryNotice("Local draft cleared.");
                      }}
                    >
                      Clear draft
                    </button>
                  </div>
                  {draftRecoveryNotice ? (
                    <p role="status">{draftRecoveryNotice}</p>
                  ) : null}
                </section>
              ) : null}
            </section>
          ) : null}
        </div>
        {!room.olderCursor && olderPageNotice ? (
          <p className={styles.olderPageCompletion} role="status">
            {olderPageNotice}
          </p>
        ) : null}
        <div
          ref={attachTranscriptRef}
          className={styles.timeline}
          role="region"
          aria-label="Room messages"
          aria-live="polite"
          tabIndex={0}
          onScroll={handleTimelineScroll}
        >
          <div className={styles.timelineContent}>
            {room.olderCursor ? (
              <div className={styles.olderPageFeedback}>
                <button
                  type="button"
                  disabled={loadingOlder}
                  onClick={() => void loadOlderMessages()}
                >
                  {loadingOlder
                    ? "Loading older messages..."
                    : "Load older messages"}
                </button>
                {olderPageNotice ? <p>{olderPageNotice}</p> : null}
              </div>
            ) : null}
            {!derivedHold && room.latestSourceChange ? (
              <section
                className={styles.sourceChangeNotice}
                aria-label="Latest shared source change"
              >
                <strong>
                  {room.latestSourceChange.sourceDisplayName}{" "}
                  {room.latestSourceChange.action} a source.
                </strong>
                <p>
                  Current dependent AI output was removed before any
                  replacement. Content another person already saw cannot be made
                  unknown.
                </p>
                {room.interaction === "active" &&
                !room.sharedFrame &&
                room.latestSourceChange.action === "corrected" &&
                room.latestSourceChange.sourceUserId === currentUser?.id ? (
                  <button
                    type="button"
                    disabled={sourceChangeBusyId !== null}
                    onClick={() =>
                      void changeSharedSource(
                        {
                          claimId: room.latestSourceChange!.claimId,
                          sourceVersion: room.latestSourceChange!.claimVersion,
                          sourceCapsuleVersion:
                            room.latestSourceChange!.sourceCapsuleVersion,
                        },
                        { action: "withdraw" },
                      )
                    }
                  >
                    {sourceChangeBusyId === room.latestSourceChange.claimId
                      ? "Withdrawing..."
                      : "Withdraw corrected source from future use"}
                  </button>
                ) : null}
              </section>
            ) : null}
            {sourceChangeNotice ? (
              <p className={styles.sourceChangeStatus} role="status">
                {sourceChangeNotice}
              </p>
            ) : null}
            {!derivedHold && room.sharedFrame ? (
              <div className={styles.frameEvent}>
                <span>A shared summary is ready.</span>
                {room.interaction === "active" && !toolsUnavailable ? (
                  <button
                    type="button"
                    aria-controls="shared-frame-support"
                    onClick={openSharedFrameSupport}
                  >
                    Open shared summary
                  </button>
                ) : null}
              </div>
            ) : null}
            {room.messages.length === 0 &&
            !pendingText &&
            !unconfirmedMessage ? (
              <div className={styles.emptyState}>
                <strong>
                  {room.interaction === "active"
                    ? "The room is open."
                    : "No messages were shared before this Room became read-only."}
                </strong>
                <p>
                  {room.interaction === "active"
                    ? room.charter.mode === "listen"
                      ? "Just the two of you: Emorapy stays out of this Room."
                      : room.charter.mode === "mention"
                        ? "Emorapy stays quiet unless one of you writes @Emorapy."
                        : "Emorapy stays quiet unless one of you asks it to help."
                    : "Start a new Room if both people want to continue the conversation."}
                </p>
              </div>
            ) : null}
            {room.messages.map((message) => {
              if (message.authorType === "shared_facilitator") {
                return aiContentHeld ? null : (
                  <div key={message.id} data-message-id={message.id}>
                    <FacilitatorMessage message={message} />
                  </div>
                );
              }
              const requestStatus =
                sharedBackgroundRequestStatus.statusFor(message);
              const storedStopAttempt = sharedDirectMentionStopAttempts.get(
                message.id,
              );
              const stopAttempt = stopAttemptMatchesSource(
                storedStopAttempt,
                message,
              )
                ? storedStopAttempt
                : undefined;
              const canStopDirectMention = Boolean(
                actorUserId &&
                room.roomId === roomId &&
                room.caseId === caseId &&
                room.participants.find(
                  (participant) => participant.isCurrentUser,
                )?.id === actorUserId &&
                message.isCurrentUser &&
                message.authorUserId === actorUserId &&
                message.facilitatorRequestKind === "direct_conversation" &&
                message.facilitatorRequestHandledInBackground === true &&
                message.facilitatorRequestStatus === "pending" &&
                requestStatus === "pending" &&
                message.facilitatorRequestStopped !== true &&
                !sourceOrConnectionHold &&
                accessState === null,
              );
              return (
                <article
                  className={
                    message.isCurrentUser
                      ? styles.ownMessage
                      : styles.otherMessage
                  }
                  key={message.id}
                  data-message-id={message.id}
                >
                  <div className={styles.bubble}>
                    <strong
                      className={
                        clusterPlacement(messageClusters, message.id).showName
                          ? undefined
                          : styles.visuallyHidden
                      }
                    >
                      {message.authorDisplayName}
                    </strong>
                    <p>{message.text}</p>
                    {message.facilitatorRequestStopped === true ? (
                      <aside
                        className={styles.exactContextLink}
                        aria-label="AI response status"
                        data-ai-request-status="withheld"
                      >
                        <p>Response stopped</p>
                      </aside>
                    ) : !derivedHold &&
                      (checkedUnknownDirectMentions.has(message.id) ||
                        recordedDirectMentions.has(message.id) ||
                        directMentionIsUnconfirmed(message.id) ||
                        unconfirmedGuideRequests.has(message.id) ||
                        (requestStatus && requestStatus !== "published")) ? (
                      <aside
                        className={styles.exactContextLink}
                        aria-label="AI response status"
                        data-ai-request-status={
                          checkedUnknownDirectMentions.has(message.id)
                            ? "delivery_unknown"
                            : recordedDirectMentions.has(message.id)
                              ? "recorded_unverified"
                              : directMentionIsUnconfirmed(message.id) ||
                                  unconfirmedGuideRequests.has(message.id)
                                ? "unconfirmed"
                                : requestStatus
                        }
                      >
                        <p>
                          {checkedUnknownDirectMentions.has(message.id)
                            ? directMentionStatusCopy.delivery_unknown
                            : recordedDirectMentions.has(message.id)
                              ? "The AI reply was recorded, but its current Room state could not be confirmed."
                              : directMentionIsUnconfirmed(message.id) ||
                                  unconfirmedGuideRequests.has(message.id)
                                ? directMentionStatusCopy.pending
                                : requestStatus && requestStatus !== "published"
                                  ? directMentionStatusCopy[requestStatus]
                                  : null}
                        </p>
                      </aside>
                    ) : null}
                    {stopAttempt?.phase === "unconfirmed" &&
                    requestStatus === "pending" &&
                    !sourceOrConnectionHold &&
                    accessState === null ? (
                      <aside className={styles.exactContextLink} role="status">
                        <p>
                          Stop status could not be confirmed. Check this Room
                          before retrying.
                        </p>
                      </aside>
                    ) : null}
                    {!derivedHold &&
                      message.exactContextLinks?.map((link) => (
                        <aside
                          className={styles.exactContextLink}
                          key={`${link.kind}:${link.messageId}:${link.messageVersion}`}
                        >
                          <strong>
                            {link.kind === "reply"
                              ? "Replying to exact message"
                              : `Exact ${link.kind} context`}
                          </strong>
                          {link.availability === "available" ? (
                            <p>
                              {link.authorDisplayName}: {link.text}
                            </p>
                          ) : (
                            <p>Referenced message is no longer available.</p>
                          )}
                        </aside>
                      ))}
                    <div className={styles.messageFooter}>
                      {canStopDirectMention ? (
                        <button
                          className={styles.guideMessageAction}
                          type="button"
                          disabled={stopAttempt?.phase === "sending"}
                          onClick={() => void stopPendingDirectMention(message)}
                        >
                          {stopAttempt?.phase === "sending"
                            ? "Stopping response…"
                            : stopAttempt?.phase === "unconfirmed"
                              ? "Retry stop"
                              : "Stop response"}
                        </button>
                      ) : null}
                      {room.interaction === "active" ? (
                        <button
                          className={styles.guideMessageAction}
                          type="button"
                          aria-label={`Reply to ${message.authorDisplayName} with exact context`}
                          onClick={() => {
                            changeReplyTarget(message);
                            window.setTimeout(
                              () => composerRef.current?.focus(),
                              0,
                            );
                          }}
                        >
                          Reply
                        </button>
                      ) : null}
                      {!aiDispatchHeld &&
                      message.selectedMessageClarification?.state ===
                        "available" &&
                      !message.facilitatorRequested &&
                      !hasDirectEmorapyMention(message.text) ? (
                        <button
                          className={styles.guideMessageAction}
                          type="button"
                          onClick={() =>
                            chooseSelectedMessageClarification(message)
                          }
                        >
                          Clarify with Emorapy
                        </button>
                      ) : null}
                      <MessageTime
                        className={
                          clusterPlacement(messageClusters, message.id).showTime
                            ? styles.messageTime
                            : styles.visuallyHidden
                        }
                        value={message.createdAt}
                      />
                    </div>
                  </div>
                </article>
              );
            })}
            {pendingText ? (
              <article className={styles.ownMessage} data-state="pending">
                <div className={styles.bubble}>
                  <strong>{currentUser?.displayName}</strong>
                  <p>{pendingText}</p>
                  <span>Saving...</span>
                </div>
              </article>
            ) : null}
            {unconfirmedMessage && !pendingText ? (
              <article
                className={styles.failedMessage}
                data-state={messageRejected ? "failed" : "unconfirmed"}
              >
                <div className={styles.bubble}>
                  <strong>{currentUser?.displayName}</strong>
                  {!room.messages.some(
                    (message) =>
                      message.id === unconfirmedMessage.body.clientMessageId,
                  ) ? (
                    <p>{unconfirmedMessage.body.text}</p>
                  ) : null}
                  <span>
                    {messageRejected
                      ? "Message was not sent. Retry the original message or discard it to continue."
                      : "Delivery could not be confirmed."}
                  </span>
                  {!messageRejected ? (
                    <button
                      type="button"
                      onClick={() => void checkUnconfirmedMessage()}
                      disabled={checkingMessage || retryingOriginalMessage}
                    >
                      {checkingMessage
                        ? "Checking message status..."
                        : "Check message status"}
                    </button>
                  ) : null}
                  {originalRetryAvailable ? (
                    <div>
                      {!messageRejected ? (
                        <p>
                          The original message was not observed yet. Sending it
                          again may send it for the first time.
                        </p>
                      ) : null}
                      <button
                        type="button"
                        onClick={() => void retryOriginalMessage()}
                        disabled={
                          checkingMessage ||
                          retryingOriginalMessage ||
                          Boolean(
                            derivedHold && unconfirmedMessage.body.requestKind,
                          )
                        }
                      >
                        {messageRejected
                          ? "Retry original message"
                          : "Send original message again"}
                      </button>
                      {derivedHold && unconfirmedMessage.body.requestKind ? (
                        <p>
                          Check the current shared sources before retrying the
                          Emorapy request.
                        </p>
                      ) : null}
                      {messageRejected ? (
                        <button
                          type="button"
                          onClick={discardRejectedMessage}
                          disabled={checkingMessage || retryingOriginalMessage}
                        >
                          Discard original message
                        </button>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              </article>
            ) : null}
            {!derivedHold && room.activity ? (
              <aside
                className={styles.artifactEvent}
                data-artifact-id={room.activity.id}
              >
                <span>Room artifact</span>
                <strong>
                  {room.activity.status === "plan_active"
                    ? "Repair Plan selected"
                    : room.activity.status === "cancelled"
                      ? "Repair Plan cancelled"
                      : room.activity.status === "no_plan"
                        ? "Repair Plan stage closed without a joint plan"
                        : room.activity.status === "awaiting_confirmation"
                          ? "One Repair Plan option is ready for private confirmation"
                          : "Optional Repair Plan selection is open"}
                </strong>
                <a href={`/cases/${caseId}/repair-plan`}>
                  Open supporting view
                </a>
              </aside>
            ) : null}
          </div>
        </div>

        {showLatestMessages ? (
          <button
            type="button"
            className={styles.latestMessages}
            onClick={scrollToLatestMessage}
          >
            Latest messages
          </button>
        ) : null}

        {isNarrowScreen && mobileCurrentWork ? (
          <section
            className={styles.mobileActiveWork}
            aria-label="Current Room work"
          >
            <UsersThree aria-hidden="true" size={22} weight="regular" />
            <span>
              <strong>{mobileCurrentWork.label}</strong>
              <small>{mobileCurrentWork.state}</small>
            </span>
            <button
              type="button"
              onClick={() =>
                openMobileSupport("work", mobileCurrentWork.target)
              }
            >
              Review
            </button>
          </section>
        ) : null}

        {room.interaction === "active" ? (
          <form
            id="room-composer"
            className={styles.composer}
            onSubmit={(event) => void send(event)}
          >
            <label htmlFor="room-message">Message the room</label>
            <textarea
              ref={composerRef}
              id="room-message"
              rows={1}
              maxLength={4_000}
              required
              disabled={!draftRestored}
              value={draft}
              onChange={(event) => updateDraft(event.target.value)}
              placeholder={
                room.aiOperations.directConversation.state === "available"
                  ? "Write as yourself..."
                  : "Write as yourself..."
              }
            />
            {replyTarget ? (
              <aside className={styles.replyTarget}>
                <p>
                  <strong>Replying to {replyTarget.authorDisplayName}</strong>:{" "}
                  {replyTarget.text}
                </p>
                <button type="button" onClick={() => changeReplyTarget(null)}>
                  Cancel reply
                </button>
              </aside>
            ) : null}
            {selectedGuideRequest ? (
              <p className={styles.intentHint}>
                {aiDispatchHeld
                  ? "Selected-message clarification is paused while the Room state is checked."
                  : "Selected-message clarification: this visible request is bound to the exact Reply above and will use the same Send button."}
              </p>
            ) : null}
            <div className={styles.composerFooter}>
              <div className={styles.emorapyTargetGroup}>
                {room.aiOperations.directConversation.state === "available" ? (
                  <button
                    className={styles.emorapyTarget}
                    type="button"
                    aria-pressed={facilitatorRequestKind !== null}
                    aria-describedby="composer-intent-hint"
                    disabled={
                      !draftRestored ||
                      Boolean(pendingText) ||
                      (aiDispatchHeld && !facilitatorRequestKind)
                    }
                    onClick={
                      facilitatorRequestKind
                        ? clearDirectEmorapyRequest
                        : chooseDirectEmorapyRequest
                    }
                  >
                    {facilitatorRequestKind ? "Emorapy selected" : "@ Emorapy"}
                  </button>
                ) : (
                  <button
                    className={styles.emorapyTarget}
                    type="button"
                    disabled
                    aria-describedby="composer-intent-hint"
                  >
                    @ Emorapy
                  </button>
                )}
                <p
                  className={styles.intentHint}
                  id="composer-intent-hint"
                  hidden={!selectedGuideRequest && !directRequestSelected}
                >
                  {selectedGuideRequest
                    ? "Emorapy is selected to clarify the exact replied-to message."
                    : room.aiOperations.directConversation.state === "available"
                      ? directRequestSelected
                        ? "Selected for this shared message. Both participants will see the request and any response."
                        : "Optional. Choose Emorapy to add a visible Shared Room request."
                      : room.aiOperations.directConversation.state ===
                          "not_available"
                        ? "Emorapy is not available in this Room right now."
                        : "Room rules do not currently allow an Emorapy request."}
                </p>
              </div>
              <p
                className={
                  // A successful send is announced, not shown (UI v1 section 3).
                  notice === messageSavedNotice &&
                  !draftRecoveryNotice &&
                  !unchosenEmorapyAddressHint &&
                  !(aiDispatchHeld && facilitatorRequestKind)
                    ? styles.visuallyHidden
                    : styles.composerStatus
                }
                id="composer-status"
                role="status"
              >
                {(unconfirmedMessage
                  ? messageRejected
                    ? "Message was not sent. Retry the original message or discard it to continue."
                    : originalRetryAvailable
                      ? "Message delivery is still unconfirmed. Check again before sending another message."
                      : "Message delivery could not be confirmed. Check its status before sending another message."
                  : aiDispatchHeld && facilitatorRequestKind
                    ? "Check current Room state or cancel the Emorapy selection to send a human message."
                    : null) ??
                  draftRecoveryNotice ??
                  unchosenEmorapyAddressHint ??
                  notice ??
                  (interventionBusy
                    ? "Your message is saved. Emorapy is preparing a reply. You can keep chatting."
                    : "")}
              </p>
              <div className={styles.composerActions}>
                <button
                  type="submit"
                  aria-label={pendingText ? "Sending message" : "Send message"}
                  aria-describedby="composer-status"
                  disabled={
                    !draftRestored ||
                    !draft.trim() ||
                    Boolean(pendingText) ||
                    Boolean(unconfirmedMessage) ||
                    (aiDispatchHeld && Boolean(facilitatorRequestKind)) ||
                    (!facilitatorRequestKind &&
                      hasDirectEmorapyMention(draft.trim()))
                  }
                >
                  {pendingText ? "Sending..." : "Send"}
                </button>
              </div>
            </div>
            {!derivedHold && interventionNotice ? (
              <p className={styles.interventionNotice} role="status">
                {interventionNotice}
              </p>
            ) : null}
            {!derivedHold && hasOtherUnconfirmedAiRequests ? (
              <p className={styles.interventionNotice} role="status">
                {recordedDirectMentions.size > 0
                  ? "An AI response has a current Room status to review."
                  : "The AI response could not be confirmed."}{" "}
                <button
                  type="button"
                  className={styles.refreshButton}
                  disabled={refreshing}
                  onClick={() => void checkUnconfirmedAiRequests()}
                >
                  {refreshing
                    ? "Checking..."
                    : checkableFakeDirectMention
                      ? "Check other AI responses"
                      : "Check AI response"}
                </button>
              </p>
            ) : null}
            {!derivedHold && checkableFakeDirectMention ? (
              <button
                type="button"
                disabled={checkingFakeClaim}
                onClick={() =>
                  void checkFakeDirectMention(checkableFakeDirectMention.id)
                }
              >
                {checkingFakeClaim ? "Checking..." : "Check AI response"}
              </button>
            ) : null}
            {!derivedHold &&
            !recoverableFacilitatorRequest &&
            hasUnloadedGuideContext ? (
              <p className={styles.interventionNotice} role="status">
                The selected message is not in this view. Check the conversation
                history before resuming.
              </p>
            ) : null}
            {!derivedHold && recoverableFacilitatorRequest ? (
              <button
                type="button"
                disabled={interventionBusy}
                onClick={() => {
                  if (
                    recoverableFacilitatorRequest.facilitatorRequestKind ===
                    "selected_message_clarification"
                  ) {
                    const reply =
                      recoverableFacilitatorRequest.exactContextLinks?.find(
                        (link) => link.kind === "reply",
                      );
                    if (reply?.availability === "available") {
                      void requestGuideClarification(
                        recoverableFacilitatorRequest.id,
                        reply.messageId,
                        room.roomVersion,
                        room.charter.version,
                      );
                    }
                    return;
                  }
                  if (
                    recoverableFacilitatorRequest.facilitatorRequestKind ===
                    "direct_conversation"
                  ) {
                    void requestDirectMention(
                      recoverableFacilitatorRequest.id,
                      room.roomVersion,
                      room.charter.version,
                    );
                  }
                }}
              >
                Resume AI response
              </button>
            ) : null}
          </form>
        ) : null}
      </section>

      <ConversationDrawer
        open={mobileSupportOpen}
        id="mobile-room-support-sheet"
        title="Room tools"
        docked
        onClose={closeMobileSupport}
      >
        <div
          className={styles.supportSheetPanel}
          onMouseDown={(event) => event.stopPropagation()}
        >
          {mobileSupportOpen ? (
            <div>
              {frameSavedNotice}
              {frameUnknownNotice}
              <div
                className={styles.mobileSupportTabs}
                role="tablist"
                aria-label="Room support sections"
              >
                {(
                  [
                    ["work", "Work together"],
                    ["context", "Context"],
                    ["room", "Room"],
                  ] as const
                ).map(([tab, label]) => (
                  <button
                    key={tab}
                    id={`mobile-room-support-${tab}-tab`}
                    type="button"
                    role="tab"
                    disabled={toolsUnavailable && tab !== "room"}
                    aria-selected={mobileSupportTab === tab}
                    aria-controls={`mobile-room-support-${tab}-panel`}
                    tabIndex={mobileSupportTab === tab ? 0 : -1}
                    onClick={() => setMobileSupportTab(tab)}
                    onKeyDown={(event) => {
                      if (toolsUnavailable) return;
                      if (!["ArrowLeft", "ArrowRight"].includes(event.key)) {
                        return;
                      }
                      event.preventDefault();
                      const tabs: readonly MobileSupportTab[] = [
                        "work",
                        "context",
                        "room",
                      ];
                      const currentIndex = tabs.indexOf(tab);
                      const direction = event.key === "ArrowRight" ? 1 : -1;
                      const next =
                        tabs[
                          (currentIndex + direction + tabs.length) % tabs.length
                        ] ?? "work";
                      setMobileSupportTab(next);
                      window.requestAnimationFrame(() =>
                        document
                          .getElementById(`mobile-room-support-${next}-tab`)
                          ?.focus(),
                      );
                    }}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
          ) : null}
          <aside className={styles.supportRail} aria-label="Room support">
            <details className={styles.supportRoot} open>
              <summary className={styles.supportRootSummary}>
                <span>Room support</span>
                <small>Tools, settings, and support for this Room.</small>
              </summary>
              <div className={styles.supportRootBody}>
                {!sourceHold ? (
                  <Activity
                    mode={
                      toolsUnavailable || memoryDependentPending
                        ? "hidden"
                        : "visible"
                    }
                  >
                    <section
                      className={styles.supportGroup}
                      aria-labelledby={
                        supportUsesTabs
                          ? "mobile-room-support-work-tab"
                          : "room-tools-title"
                      }
                      id="mobile-room-support-work-panel"
                      role={supportUsesTabs ? "tabpanel" : undefined}
                      hidden={
                        toolsUnavailable ||
                        memoryDependentPending ||
                        (supportUsesTabs && mobileSupportTab !== "work")
                      }
                      inert={
                        toolsUnavailable || memoryDependentPending
                          ? true
                          : undefined
                      }
                      aria-hidden={
                        toolsUnavailable || memoryDependentPending
                          ? true
                          : undefined
                      }
                    >
                      <header className={styles.supportGroupHeader}>
                        <p className={styles.eyebrow} id="room-tools-title">
                          Room tools
                        </p>
                        <p>
                          Use optional tools to work through things together.
                        </p>
                      </header>

                      {toolsRoom.interaction === "active" ? (
                        <div className={styles.supportItem}>
                          <a
                            className={styles.supportLinkItem}
                            href={`/cases/${caseId}/prepare`}
                          >
                            <LockKey
                              className={styles.supportItemIcon}
                              aria-hidden="true"
                              size={23}
                              weight="regular"
                            />
                            <span>
                              <strong>Prepare privately</strong>
                              <small>
                                Think it through on your own. Only you see it.
                              </small>
                            </span>
                            <CaretRight
                              className={styles.supportItemChevron}
                              aria-hidden="true"
                              size={18}
                              weight="bold"
                            />
                          </a>
                        </div>
                      ) : null}

                      {toolsRoom.interaction === "active" ? (
                        <details
                          ref={sharedFrameDetailsRef}
                          id="shared-frame-support"
                          className={styles.supportItem}
                          open={
                            supportUsesTabs
                              ? mobileExpandedWorkTarget === "shared_frame"
                              : sharedFrameExpanded
                          }
                          onToggle={(event) => {
                            if (supportUsesTabs) return;
                            setSharedFrameExpanded(event.currentTarget.open);
                          }}
                        >
                          <summary
                            ref={sharedFrameSummaryRef}
                            onClick={(event) =>
                              handleMobileWorkSummary(event, "shared_frame")
                            }
                          >
                            <FileText
                              className={styles.supportItemIcon}
                              aria-hidden="true"
                              size={23}
                              weight="regular"
                            />
                            <span>
                              <strong>Shared summary</strong>
                              <small>
                                Check in on what you are working on.
                              </small>
                            </span>
                            <CaretRight
                              className={styles.supportItemChevron}
                              aria-hidden="true"
                              size={18}
                              weight="bold"
                            />
                          </summary>
                          {toolsRoom.sharedFrame ? (
                            <SharedFrameCard
                              frame={toolsRoom.sharedFrame}
                              currentUserId={currentUser?.id ?? ""}
                              busyClaimId={sourceChangeBusyId}
                              onCorrect={(source, exactText, claimType) =>
                                void changeSharedSource(source, {
                                  action: "correct",
                                  exactText,
                                  claimType,
                                })
                              }
                              onWithdraw={(source) =>
                                void changeSharedSource(source, {
                                  action: "withdraw",
                                })
                              }
                            />
                          ) : (
                            <div className={styles.supportEmpty}>
                              <p>No shared summary yet.</p>
                              <button
                                type="button"
                                onClick={() => setMobileSupportTab("context")}
                              >
                                Open Emorapy in this Room
                              </button>
                            </div>
                          )}
                        </details>
                      ) : null}

                      {currentUser && toolsRoom.interaction === "active" ? (
                        <>
                          <details
                            className={styles.supportItem}
                            data-current={
                              activePerspectiveExchange ? "true" : "false"
                            }
                            open={
                              supportUsesTabs
                                ? mobileExpandedWorkTarget ===
                                  "perspective_exchange"
                                : perspectiveExpanded
                            }
                            onToggle={(event) => {
                              if (supportUsesTabs) return;
                              setPerspectiveExpanded(event.currentTarget.open);
                            }}
                          >
                            <summary
                              onClick={(event) =>
                                handleMobileWorkSummary(
                                  event,
                                  "perspective_exchange",
                                )
                              }
                            >
                              <ChatsCircle
                                className={styles.supportItemIcon}
                                aria-hidden="true"
                                size={23}
                                weight="regular"
                              />
                              <span>
                                <strong>Perspective Exchange</strong>
                                <small>Share and understand each other.</small>
                              </span>
                              {activePerspectiveExchange ? (
                                <span className={styles.supportItemState}>
                                  Active
                                </span>
                              ) : null}
                              <CaretRight
                                className={styles.supportItemChevron}
                                aria-hidden="true"
                                size={18}
                                weight="bold"
                              />
                            </summary>
                            {supportNeedsReload ? (
                              <div role="status">
                                <p>
                                  Reload this Room to review the current
                                  exchange. Unsaved tool drafts may be lost or
                                  may already be unavailable.
                                </p>
                                <a href={`/rooms/${roomId}`}>Reload Room</a>
                              </div>
                            ) : (
                              <PerspectiveExchangeCard
                                room={toolsRoom}
                                currentUserId={currentUser.id}
                                loadRoom={loadRoom}
                                replaceRoom={replaceRoom}
                                getAuthorityToken={memoryAuthorityToken}
                                onAccessDenied={denyLongHistoryAccess}
                                onSessionDenied={denyRoomSession}
                              />
                            )}
                          </details>
                          <details
                            className={styles.supportItem}
                            open={
                              supportUsesTabs
                                ? mobileExpandedWorkTarget === "agreement"
                                : agreementExpanded
                            }
                            onToggle={(event) => {
                              if (supportUsesTabs) return;
                              setAgreementExpanded(event.currentTarget.open);
                            }}
                          >
                            <summary
                              onClick={(event) =>
                                handleMobileWorkSummary(event, "agreement")
                              }
                            >
                              <Handshake
                                className={styles.supportItemIcon}
                                aria-hidden="true"
                                size={23}
                                weight="regular"
                              />
                              <span>
                                <strong>Agreement</strong>
                                <small>Align on what you will do.</small>
                              </span>
                              <CaretRight
                                className={styles.supportItemChevron}
                                aria-hidden="true"
                                size={18}
                                weight="bold"
                              />
                            </summary>
                            {supportNeedsReload ? (
                              <div role="status">
                                <p>
                                  Reload this Room to review the current
                                  agreement. Unsaved tool drafts may be lost or
                                  may already be unavailable.
                                </p>
                                <a href={`/rooms/${roomId}`}>Reload Room</a>
                              </div>
                            ) : (
                              <AgreementCard
                                room={toolsRoom}
                                currentUserId={currentUser.id}
                                loadRoom={loadRoom}
                                replaceRoom={replaceRoom}
                                getAuthorityToken={memoryAuthorityToken}
                                onAccessDenied={denyLongHistoryAccess}
                                onSessionDenied={denyRoomSession}
                              />
                            )}
                          </details>
                          <details
                            className={styles.supportItem}
                            open={
                              supportUsesTabs
                                ? mobileExpandedWorkTarget === "repair_plan"
                                : repairPlanExpanded
                            }
                            onToggle={(event) => {
                              if (supportUsesTabs) return;
                              setRepairPlanExpanded(event.currentTarget.open);
                            }}
                          >
                            <summary
                              onClick={(event) =>
                                handleMobileWorkSummary(event, "repair_plan")
                              }
                            >
                              <FirstAid
                                className={styles.supportItemIcon}
                                aria-hidden="true"
                                size={23}
                                weight="regular"
                              />
                              <span>
                                <strong>Repair Plan</strong>
                                <small>Plan a repair together.</small>
                              </span>
                              <CaretRight
                                className={styles.supportItemChevron}
                                aria-hidden="true"
                                size={18}
                                weight="bold"
                              />
                            </summary>
                            {supportNeedsReload && toolsRepairPlanDesign ? (
                              <p>
                                Reload Room tools to review the current Repair
                                Plan.
                              </p>
                            ) : availableRepairPlanDesign ? (
                              <RepairPlanDesignExperience
                                caseId={caseId}
                                actorUserId={actorUserId}
                                participants={toolsRoom.participants}
                                roomHref={`/rooms/${toolsRoom.roomId}#room-composer`}
                                initialDesign={availableRepairPlanDesign}
                                presentation="support"
                                refreshKey={repairPlanRefreshKey}
                                captureRequestAuthority={() => {
                                  if (
                                    !mountedRef.current ||
                                    accessStateRef.current ||
                                    isDerivedHeld() ||
                                    toolsNeedExplicitReloadRef.current
                                  )
                                    return null;
                                  const access = accessGenerationRef.current;
                                  const source = sourceGenerationRef.current;
                                  const connection =
                                    connectionGenerationRef.current;
                                  return () =>
                                    mountedRef.current &&
                                    !accessStateRef.current &&
                                    !isDerivedHeld() &&
                                    !toolsNeedExplicitReloadRef.current &&
                                    accessGenerationRef.current === access &&
                                    sourceGenerationRef.current === source &&
                                    connectionGenerationRef.current ===
                                      connection;
                                }}
                                onAccessDenied={() => {
                                  if (
                                    mountedRef.current &&
                                    !accessStateRef.current
                                  )
                                    setAccessState("revalidate_room");
                                }}
                                onSessionDenied={denyRoomSession}
                                onDesignChange={(next) => {
                                  repairPlanDesignRef.current = next;
                                  setRepairPlanDesign(next);
                                }}
                              />
                            ) : (
                              <section className={styles.repairPlanEntry}>
                                <strong>
                                  {toolsRoom.activity?.plan
                                    ? toolsRoom.activity.plan.status ===
                                      "active"
                                      ? "Shared plan active"
                                      : "Cancelled plan record"
                                    : toolsRoom.activity
                                      ? toolsRoom.activity.status ===
                                        "awaiting_confirmation"
                                        ? "You both chose the same step"
                                        : toolsRoom.activity.status ===
                                            "no_plan"
                                          ? "No joint plan selected"
                                          : "Private selection in progress"
                                      : toolsRoom.availableActions.includes(
                                            "start_activity",
                                          )
                                        ? "Optional next step available"
                                        : "No Repair Plan yet"}
                                </strong>
                                {toolsRoom.activity ||
                                toolsRoom.availableActions.includes(
                                  "start_activity",
                                ) ? (
                                  <>
                                    <p>
                                      Open the Repair Plan to see the shared
                                      plan and your own private choices.
                                    </p>
                                    <a href={`/cases/${caseId}/repair-plan`}>
                                      Open Repair Plan
                                    </a>
                                  </>
                                ) : (
                                  // UI v1 section 5C: no link to a page that would
                                  // only repeat this message.
                                  <p>
                                    A Repair Plan can start after you both agree
                                    on something in this Room.
                                  </p>
                                )}
                              </section>
                            )}
                          </details>
                        </>
                      ) : null}

                      {toolsRoom.interaction === "read_only" ? (
                        <details className={styles.supportItem} open>
                          <summary>
                            <span>
                              <strong>Linked artifact history</strong>
                              <small>
                                Review what this Room already created.
                              </small>
                            </span>
                          </summary>
                          <div className={styles.readOnlyArtifacts}>
                            {toolsRoom.sharedFrame ? (
                              <section>
                                <strong>Shared summary</strong>
                                <p>{toolsRoom.sharedFrame.frame.summary}</p>
                              </section>
                            ) : null}
                            {toolsRoom.perspectiveExchange ? (
                              <p>
                                Perspective exchange:{" "}
                                {toolsRoom.perspectiveExchange.status}
                                {" · "}
                                {
                                  toolsRoom.perspectiveExchange.entries.length
                                }{" "}
                                visible entries
                              </p>
                            ) : null}
                            {toolsRoom.agreement?.active ? (
                              <section>
                                <strong>Active agreement at closure</strong>
                                <p>{toolsRoom.agreement.active.exactText}</p>
                              </section>
                            ) : toolsRoom.agreement?.pending ? (
                              <section>
                                <strong>Unresolved agreement proposal</strong>
                                <p>{toolsRoom.agreement.pending.exactText}</p>
                              </section>
                            ) : null}
                            {toolsRoom.activity?.plan ? (
                              <section>
                                <strong>Repair plan</strong>
                                <p>{toolsRoom.activity.plan.candidate.title}</p>
                                <a href={`/cases/${caseId}/repair-plan`}>
                                  Open Repair Plan record
                                </a>
                              </section>
                            ) : null}
                            {!toolsRoom.sharedFrame &&
                            !toolsRoom.perspectiveExchange &&
                            !toolsRoom.agreement &&
                            !toolsRoom.activity &&
                            unavailableSupportAreas.length === 0 ? (
                              <p>
                                No linked artifact was created in this Room.
                              </p>
                            ) : null}
                          </div>
                        </details>
                      ) : null}
                    </section>
                  </Activity>
                ) : null}

                {!sourceHold ? (
                  <Activity mode={toolsUnavailable ? "hidden" : "visible"}>
                    <section
                      id="mobile-room-support-context-panel"
                      role="tabpanel"
                      aria-labelledby="mobile-room-support-context-tab"
                      hidden={
                        toolsUnavailable || mobileSupportTab !== "context"
                      }
                      inert={toolsUnavailable ? true : undefined}
                      aria-hidden={toolsUnavailable ? true : undefined}
                    >
                      <details className={styles.supportCategory} open>
                        <summary>
                          <SlidersHorizontal
                            className={styles.supportItemIcon}
                            aria-hidden="true"
                            size={23}
                            weight="regular"
                          />
                          <span>
                            <strong>Context &amp; AI settings</strong>
                            <small>
                              Adjust how Emorapy works in this Room.
                            </small>
                          </span>
                        </summary>
                        <div className={styles.supportCategoryBody}>
                          <details className={styles.roomSupportDetails}>
                            <summary>Emorapy in this Room</summary>
                            <TrustLedger
                              ledger={toolsRoom.trustLedger}
                              charter={toolsRoom.charter}
                              directConversationAvailability={
                                toolsRoom.aiOperations.directConversation
                              }
                              pendingCharter={toolsRoom.pendingCharter}
                              canDecide={toolsRoom.availableActions.includes(
                                "decide_charter",
                              )}
                              canPropose={toolsRoom.availableActions.includes(
                                "propose_charter",
                              )}
                              canGenerateFrame={
                                !aiDispatchHeld &&
                                !frameUnknown &&
                                !frameReadbackPending &&
                                (toolsRoom.availableActions.includes(
                                  "generate_shared_frame",
                                ) ||
                                  toolsRoom.availableActions.includes(
                                    "regenerate_shared_frame",
                                  ))
                              }
                              regeneratingFrame={toolsRoom.availableActions.includes(
                                "regenerate_shared_frame",
                              )}
                              busy={charterBusy}
                              frameBusy={frameBusy}
                              notice={charterNotice}
                              frameNotice={frameNotice}
                              onDecision={decideCharter}
                              onPropose={proposeCharter}
                              onGenerateFrame={() => void generateSharedFrame()}
                              headingId="room-trust-ledger-title"
                            />
                          </details>
                          {toolsRoom.interaction === "active" ? (
                            <details className={styles.roomSupportDetails}>
                              <summary>
                                {toolsRoom.trustLedger.context
                                  .continuousRoomHistory
                                  ? "History permissions"
                                  : "Shared long history"}
                              </summary>
                              <SharedLongHistoryPanel
                                roomId={roomId}
                                caseId={caseId}
                                actorUserId={actorUserId}
                                {...(toolsRoom.trustLedger.context
                                  .continuousRoomHistory
                                  ? { continuousRoomHistory: true }
                                  : {})}
                                getAuthorityToken={memoryAuthorityToken}
                                onAccessDenied={denyLongHistoryAccess}
                                onSessionDenied={denyRoomSession}
                              />
                            </details>
                          ) : null}
                          {!supportNeedsReload &&
                          toolsRoom.interaction === "active" &&
                          initialSharedMemory ? (
                            <details className={styles.roomSupportDetails}>
                              <summary>Shared memory</summary>
                              <SharedMemoryPanel
                                caseId={caseId}
                                actorUserId={actorUserId}
                                initialMemory={initialSharedMemory}
                                held={memoryNeedsReload}
                                heldRef={memoryNeedsReloadRef}
                                getAuthorityToken={memoryAuthorityToken}
                                readPendingRef={memoryReadPendingRef}
                                commandActiveRef={memoryCommandActiveRef}
                                correctionDraft={memoryCorrectionDraft}
                                onCorrectionDraftChange={
                                  setMemoryCorrectionDraft
                                }
                                onRefreshFailed={holdSharedMemory}
                                onExpiryHold={holdExpiredMemory}
                                onMemorySnapshot={acceptMemorySnapshot}
                                onMemoryReadStarted={beginMemoryRead}
                                onCommandUnconfirmed={() => {
                                  setMemoryCommandUnconfirmed(true);
                                  memoryCommandUnconfirmedRef.current = true;
                                  holdSharedMemory();
                                }}
                                onAccessDenied={() =>
                                  setAccessState("revalidate_room")
                                }
                                onSessionDenied={denyRoomSession}
                                onRoomChanged={async () => {
                                  replaceRoom(await loadRoom());
                                }}
                              />
                            </details>
                          ) : null}
                        </div>
                      </details>
                    </section>
                  </Activity>
                ) : null}

                <section
                  id="mobile-room-support-room-panel"
                  role="tabpanel"
                  aria-labelledby="mobile-room-support-room-tab"
                  hidden={mobileSupportTab !== "room"}
                >
                  <details className={styles.supportCategory} open>
                    <summary>
                      <FolderOpen
                        className={styles.supportItemIcon}
                        aria-hidden="true"
                        size={23}
                        weight="regular"
                      />
                      <span>
                        <strong>Room settings</strong>
                        <small>
                          Access history, memory, and safety options.
                        </small>
                      </span>
                    </summary>
                    <div className={styles.supportCategoryBody}>
                      <button
                        className={styles.refreshButton}
                        type="button"
                        disabled={refreshing}
                        onClick={() => void refreshRoom("manual")}
                      >
                        {refreshing
                          ? "Refreshing messages..."
                          : "Refresh messages"}
                      </button>
                      {!derivedHold && relationshipLifecycle ? (
                        <details className={styles.roomSupportDetails}>
                          <summary>Relationship controls</summary>
                          <RelationshipLifecyclePanel
                            key={`${relationshipLifecycle.id}:${relationshipLifecycle.version}`}
                            initialLifecycle={relationshipLifecycle}
                            actorUserId={actorUserId}
                            compact
                            refreshOnMount={room.interaction === "read_only"}
                            onSessionDenied={denyRoomSession}
                            onUnlinkConfirmed={(nextLifecycle) => {
                              if (
                                !mountedRef.current ||
                                accessStateRef.current !== null ||
                                !connectionHoldRef.current ||
                                sourceHoldRef.current !== null ||
                                roomRef.current.relationshipId !==
                                  nextLifecycle.id
                              ) {
                                return;
                              }
                              setRelationshipLifecycle(nextLifecycle);
                              setLifecycleAccessState("unlinked");
                            }}
                            onLifecycleChange={(nextLifecycle) => {
                              const authorityChanged =
                                nextLifecycle.version !==
                                  relationshipLifecycle.version ||
                                nextLifecycle.status !==
                                  relationshipLifecycle.status;
                              setRelationshipLifecycle(nextLifecycle);
                              if (!authorityChanged) return;
                              if (nextLifecycle.status === "unlinked") {
                                setLifecycleAccessState("unlinked");
                                return;
                              }
                              void loadRoom()
                                .then(replaceRoom)
                                .catch((error) => {
                                  setLifecycleAccessState(
                                    accessStateFromError(error) ??
                                      (nextLifecycle.status === "paused"
                                        ? "paused"
                                        : "unavailable"),
                                  );
                                });
                            }}
                          />
                        </details>
                      ) : null}
                      {room.interaction === "active" ? (
                        <details
                          ref={safetyDetailsRef}
                          className={styles.roomSupportDetails}
                        >
                          <summary ref={safetySummaryRef}>
                            Safety &amp; private exit
                          </summary>
                          <section className={styles.privateExitEntry}>
                            <p>
                              Leave the shared conversation and continue in your
                              own private space.
                            </p>
                            <a href={`/cases/${caseId}/prepare`}>
                              Prepare privately
                            </a>
                          </section>
                          {safety ? (
                            <SafetyPanel
                              initialSafety={safety}
                              onSessionDenied={denyRoomSession}
                              actorUserId={actorUserId}
                              onSafetyChange={(nextSafety) => {
                                setSafety(nextSafety);
                                if (nextSafety.state === "safety_hold") {
                                  setLifecycleAccessState("safety_hold");
                                }
                              }}
                            />
                          ) : null}
                        </details>
                      ) : null}
                      {!derivedHold && room.interaction === "active" ? (
                        <details className={styles.roomSupportDetails}>
                          <summary>Pause, close, or unlink</summary>
                          <ClosurePanel
                            caseId={caseId}
                            caseVersion={room.roomVersion}
                            actorUserId={actorUserId}
                            onSessionDenied={denyRoomSession}
                            onUnconfirmed={() => {
                              if (
                                mountedRef.current &&
                                !accessStateRef.current &&
                                !(
                                  roomRef.current.interaction === "read_only" &&
                                  roomRef.current.readOnlyReason ===
                                    "case_closed"
                                )
                              )
                                setClosureUnconfirmed(true);
                            }}
                            getAuthorityToken={() => {
                              if (
                                !mountedRef.current ||
                                accessStateRef.current ||
                                document.hidden ||
                                document.documentElement.hasAttribute(
                                  "data-authenticated-page-stale",
                                ) ||
                                document.documentElement.hasAttribute(
                                  "data-authenticated-principal-invalid",
                                ) ||
                                roomRef.current.interaction !== "active"
                              )
                                return null;
                              return `${accessGenerationRef.current}:${sourceGenerationRef.current}:${connectionGenerationRef.current}:${memoryPageGenerationRef.current}:${roomRef.current.roomVersion}`;
                            }}
                            onClosed={(nextClosure) => {
                              setClosure(nextClosure);
                              setClosureUnconfirmed(false);
                              setClosureConfirmed(true);
                              const generation = accessGenerationRef.current;
                              void loadRoom()
                                .then((nextRoom) => {
                                  if (
                                    mountedRef.current &&
                                    !accessStateRef.current &&
                                    generation ===
                                      accessGenerationRef.current &&
                                    nextRoom.caseId === caseId &&
                                    nextRoom.roomId === roomId &&
                                    nextRoom.interaction === "read_only" &&
                                    nextRoom.readOnlyReason === "case_closed" &&
                                    replaceRoom(nextRoom)
                                  )
                                    setClosureConfirmed(false);
                                })
                                .catch(() => undefined);
                            }}
                          />
                        </details>
                      ) : null}
                    </div>
                  </details>
                </section>
              </div>
            </details>
          </aside>
          {supportUsesTabs && room.interaction === "active" ? (
            <button
              className={styles.mobileSafetyFooter}
              type="button"
              onClick={openMobileSafety}
            >
              <ShieldCheck aria-hidden="true" size={24} weight="regular" />
              <span>
                <strong>Safety &amp; private exit</strong>
                <small>Get support or leave privately.</small>
              </span>
              <CaretRight aria-hidden="true" size={20} weight="bold" />
            </button>
          ) : null}
        </div>
      </ConversationDrawer>
      <ConversationDrawer
        open={aiActivityOpen}
        title="AI activity"
        docked
        onClose={() => setAiActivityOpen(false)}
      >
        <p>
          Room setting: {roomModeLabel(room.charter.mode)}.{" "}
          {room.aiOperations.directConversation.state === "available"
            ? "Emorapy answers when one of you writes @Emorapy."
            : "Emorapy is not available for new requests."}
        </p>
        <p>
          This shows how Emorapy works in this Room. It never includes either
          person’s private conversations with their companion.
        </p>
        <button
          type="button"
          onClick={() => {
            setAiActivityOpen(false);
            openMobileSupport("context");
          }}
        >
          Review AI &amp; context
        </button>
      </ConversationDrawer>
    </div>
  );
}
