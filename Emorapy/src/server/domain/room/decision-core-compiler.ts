import { createHash } from "node:crypto";

import { selectBoundedConversationWindow } from "@/server/ai/context/conversation-window";
import { modelTaskRegistry } from "@/server/ai/contracts/task-registry";
import type { ModelTaskRequest } from "@/server/ai/contracts/model-task-request";
import { hasDirectEmorapyMention } from "@/server/domain/room/direct-mention-policy";
import {
  buildSelectedMessageGuideCandidate,
  detectGuideTriggerCandidate,
  selectedMessageGuideCharterRuleId,
  type GuideTriggerCandidate,
} from "@/server/domain/room/guide-trigger-policy";
import { ApplicationError } from "@/shared/contracts/application-error";

const allowedClaimTypes = new Set([
  "observation",
  "perspective",
  "feeling",
  "need",
  "boundary",
  "request",
  "constraint",
  "unknown",
]);

export const sharedConversationWindowLimits = {
  maxMessages: 16,
  maxCharacters: 16_000,
} as const;

export type SharedFrameClaimCandidate = Readonly<{
  claimId: string;
  claimVersion: number;
  sourceCapsuleId: string;
  sourceCapsuleVersion: number;
  sourceUserId: string;
  exactText: string;
  claimType: string;
  audience: string;
  purpose: string;
  scope: string;
  duration: string;
  expectedEffect: string;
}>;

export type SharedFrameMemoryCandidate = Readonly<{
  itemId: string;
  itemVersion: number;
  sourceUserId: string;
  exactText: string;
  claimType: "source_perspective" | "fact" | "agreement";
  target:
    | "case_limited_perspective"
    | "durable_shared_perspective"
    | "durable_shared_fact"
    | "durable_shared_agreement";
  authority:
    | "shared_perspective"
    | "shared_dispute"
    | "shared_fact"
    | "shared_agreement";
}>;

export type DecisionCoreItem = Readonly<{
  ordinal: number;
  sourceId: string;
  sourceVersion: number;
  sourceUserId: string;
  claimId: string;
  claimVersion: number;
  sourceCapsuleId: string;
  sourceCapsuleVersion: number;
  claimType: string;
  authority: "shared_perspective";
  contentHash: string;
}>;

export type DecisionCoreMemoryItem = Readonly<{
  ordinal: number;
  sourceId: string;
  sourceVersion: number;
  sourceUserId: string;
  memoryItemId: string;
  memoryItemVersion: number;
  claimType: SharedFrameMemoryCandidate["claimType"];
  target: SharedFrameMemoryCandidate["target"];
  authority: SharedFrameMemoryCandidate["authority"];
  contentHash: string;
}>;

export type DirectMentionDecisionCoreItem =
  | Readonly<DecisionCoreItem & { subjectType: "shared_claim" }>
  | Readonly<{
      subjectType: "room_message";
      ordinal: number;
      sourceId: string;
      sourceVersion: number;
      sourceUserId: string;
      roomMessageId: string;
      authority: "shared_human_message";
      contentHash: string;
    }>;

export type ConversationDecisionCoreItem = Readonly<{
  subjectType: "room_message";
  ordinal: number;
  sourceId: string;
  sourceVersion: number;
  sourceUserId: string | null;
  roomMessageId: string;
  authority: "shared_human_message" | "shared_ai_message_context";
  contentHash: string;
}>;

function sha256(value: string) {
  return createHash("sha256").update(value).digest("hex");
}

function fail(): never {
  throw new ApplicationError("invalid_transition");
}

export function compileSharedFrameDecisionCore(
  input: Readonly<{
    operationId: string;
    caseId: string;
    roomVersion: number;
    charterVersion: number;
    charterMode: "listen" | "mention" | "guide";
    participantUserIds: readonly string[];
    candidates: readonly SharedFrameClaimCandidate[];
    memories?: readonly SharedFrameMemoryCandidate[];
  }>,
) {
  const memories = input.memories ?? [];
  if (
    input.charterMode === "listen" ||
    input.participantUserIds.length !== 2 ||
    new Set(input.participantUserIds).size !== 2 ||
    input.candidates.length < 2 ||
    input.candidates.length + memories.length > 32 ||
    memories.length > 8
  ) {
    fail();
  }

  const participantIds = new Set(input.participantUserIds);
  const candidateOwners = new Set<string>();
  const candidateKeys = new Set<string>();
  for (const candidate of input.candidates) {
    const key = `${candidate.claimId}:${candidate.claimVersion}`;
    if (
      !participantIds.has(candidate.sourceUserId) ||
      candidateKeys.has(key) ||
      !allowedClaimTypes.has(candidate.claimType) ||
      candidate.audience !== "case_participants" ||
      candidate.purpose !== "repair_conversation" ||
      candidate.scope !== "current_case" ||
      candidate.duration !== "until_case_closure" ||
      candidate.claimVersion < 1 ||
      candidate.sourceCapsuleVersion < 1 ||
      candidate.exactText.length < 1 ||
      candidate.exactText.length > 1_500
    ) {
      fail();
    }
    candidateKeys.add(key);
    candidateOwners.add(candidate.sourceUserId);
  }
  if (candidateOwners.size !== participantIds.size) fail();

  const ordered = [...input.candidates].sort(
    (left, right) =>
      left.sourceUserId.localeCompare(right.sourceUserId) ||
      left.claimId.localeCompare(right.claimId) ||
      left.claimVersion - right.claimVersion,
  );
  const items: readonly DecisionCoreItem[] = ordered.map(
    (candidate, ordinal) => ({
      ordinal,
      sourceId: `claim:${candidate.claimId}:v${candidate.claimVersion}`,
      sourceVersion: candidate.claimVersion,
      sourceUserId: candidate.sourceUserId,
      claimId: candidate.claimId,
      claimVersion: candidate.claimVersion,
      sourceCapsuleId: candidate.sourceCapsuleId,
      sourceCapsuleVersion: candidate.sourceCapsuleVersion,
      claimType: candidate.claimType,
      authority: "shared_perspective" as const,
      contentHash: sha256(candidate.exactText),
    }),
  );
  const seenMemoryKeys = new Set<string>();
  const orderedMemories = [...memories].sort(
    (left, right) =>
      left.sourceUserId.localeCompare(right.sourceUserId) ||
      left.itemId.localeCompare(right.itemId) ||
      left.itemVersion - right.itemVersion,
  );
  const memoryItems: readonly DecisionCoreMemoryItem[] = orderedMemories.map(
    (memory, index) => {
      const key = `${memory.itemId}:${memory.itemVersion}`;
      const authorityMatchesTarget =
        (memory.target === "case_limited_perspective" &&
          memory.claimType === "source_perspective" &&
          memory.authority === "shared_perspective") ||
        (memory.target === "durable_shared_perspective" &&
          memory.claimType === "source_perspective" &&
          (memory.authority === "shared_perspective" ||
            memory.authority === "shared_dispute")) ||
        (memory.target === "durable_shared_fact" &&
          memory.claimType === "fact" &&
          memory.authority === "shared_fact") ||
        (memory.target === "durable_shared_agreement" &&
          memory.claimType === "agreement" &&
          memory.authority === "shared_agreement");
      if (
        !participantIds.has(memory.sourceUserId) ||
        memory.itemVersion < 1 ||
        memory.exactText.length < 1 ||
        memory.exactText.length > 1_500 ||
        seenMemoryKeys.has(key) ||
        !authorityMatchesTarget
      ) {
        fail();
      }
      seenMemoryKeys.add(key);
      return {
        ordinal: items.length + index,
        sourceId: `memory:${memory.itemId}:v${memory.itemVersion}`,
        sourceVersion: memory.itemVersion,
        sourceUserId: memory.sourceUserId,
        memoryItemId: memory.itemId,
        memoryItemVersion: memory.itemVersion,
        claimType: memory.claimType,
        target: memory.target,
        authority: memory.authority,
        contentHash: sha256(memory.exactText),
      };
    },
  );
  const manifestHash = sha256(
    JSON.stringify({
      taskId: "AI-SHR-FRAME-001",
      caseId: input.caseId,
      roomVersion: input.roomVersion,
      charterVersion: input.charterVersion,
      charterMode: input.charterMode,
      items: [...items, ...memoryItems],
    }),
  );
  const configuration = modelTaskRegistry["AI-SHR-FRAME-001"];
  const request: ModelTaskRequest = {
    taskId: "AI-SHR-FRAME-001",
    taskVersion: configuration.taskVersion,
    promptVersion: configuration.promptVersion,
    schemaVersion: configuration.schemaVersion,
    operationId: input.operationId,
    principalScope: `case:${input.caseId}`,
    purpose: configuration.purpose,
    locale: "en",
    sourceManifest: [...items, ...memoryItems].map((item) => ({
      sourceId: item.sourceId,
      sourceVersion: item.sourceVersion,
      authority: item.authority,
    })),
    content: [
      ...items.map((item, index) => ({
        sourceId: item.sourceId,
        text: ordered[index]!.exactText,
      })),
      ...memoryItems.map((item, index) => ({
        sourceId: item.sourceId,
        text: orderedMemories[index]!.exactText,
      })),
    ],
    currentState: {
      authorityVersion: input.roomVersion,
      contextStatus: "active",
      charterMode: input.charterMode,
    },
    constraints: {
      allowedProposedActions: ["review_frame", "continue_without_ai"],
      prohibitedEffects: [
        "authorize",
        "consent",
        "share",
        "diagnose",
        "transition_state",
        "notify",
      ],
    },
  };

  return { manifestHash, items, memoryItems, request } as const;
}

export function compileAgreementDecisionCore(
  input: Readonly<{
    operationId: string;
    caseId: string;
    roomVersion: number;
    charterVersion: number;
    charterMode: "listen" | "mention" | "guide";
    currentFrameId: string;
    currentFrameVersion: number;
    currentFrameManifestHash: string;
    sources: readonly Readonly<{
      sourceId: string;
      sourceVersion: number;
      sourceUserId: string;
      claimId: string;
      sourceCapsuleVersion: number;
      claimType: string;
      text: string;
      authority: "shared_perspective";
    }>[];
  }>,
) {
  if (
    input.charterMode === "listen" ||
    input.currentFrameVersion < 1 ||
    !/^[a-f0-9]{64}$/.test(input.currentFrameManifestHash) ||
    input.sources.length < 2 ||
    input.sources.length > 32
  ) {
    fail();
  }
  const seen = new Set<string>();
  const ordered = [...input.sources].sort((left, right) =>
    left.sourceId.localeCompare(right.sourceId),
  );
  const items: readonly DecisionCoreItem[] = ordered.map((source, ordinal) => {
    if (
      source.authority !== "shared_perspective" ||
      !allowedClaimTypes.has(source.claimType) ||
      source.sourceVersion < 1 ||
      source.sourceCapsuleVersion < 1 ||
      source.sourceId !== `claim:${source.claimId}:v${source.sourceVersion}` ||
      source.text.length < 1 ||
      source.text.length > 1_500 ||
      seen.has(source.sourceId)
    ) {
      fail();
    }
    seen.add(source.sourceId);
    return {
      ordinal,
      sourceId: source.sourceId,
      sourceVersion: source.sourceVersion,
      sourceUserId: source.sourceUserId,
      claimId: source.claimId,
      claimVersion: source.sourceVersion,
      sourceCapsuleId: "",
      sourceCapsuleVersion: source.sourceCapsuleVersion,
      claimType: source.claimType,
      authority: "shared_perspective" as const,
      contentHash: sha256(source.text),
    };
  });
  const manifestHash = sha256(
    JSON.stringify({
      taskId: "AI-SHR-AGREEMENT-001",
      caseId: input.caseId,
      roomVersion: input.roomVersion,
      charterVersion: input.charterVersion,
      charterMode: input.charterMode,
      currentFrameId: input.currentFrameId,
      currentFrameVersion: input.currentFrameVersion,
      currentFrameManifestHash: input.currentFrameManifestHash,
      items,
    }),
  );
  const configuration = modelTaskRegistry["AI-SHR-AGREEMENT-001"];
  const request: ModelTaskRequest = {
    taskId: "AI-SHR-AGREEMENT-001",
    taskVersion: configuration.taskVersion,
    promptVersion: configuration.promptVersion,
    schemaVersion: configuration.schemaVersion,
    operationId: input.operationId,
    principalScope: `case:${input.caseId}`,
    purpose: configuration.purpose,
    locale: "en",
    sourceManifest: items.map((item) => ({
      sourceId: item.sourceId,
      sourceVersion: item.sourceVersion,
      authority: item.authority,
    })),
    content: items.map((item, index) => ({
      sourceId: item.sourceId,
      text: ordered[index]!.text,
    })),
    currentState: {
      authorityVersion: input.roomVersion,
      contextStatus: "active",
      charterMode: input.charterMode,
    },
    constraints: {
      allowedProposedActions: ["review_proposal", "continue_without_ai"],
      prohibitedEffects: [
        "authorize",
        "consent",
        "share",
        "diagnose",
        "transition_state",
        "notify",
      ],
    },
  };
  return { manifestHash, items, request } as const;
}

export function compileGuideInterventionDecisionCore(
  input: Readonly<{
    operationId: string;
    caseId: string;
    roomVersion: number;
    charterVersion: number;
    charterMode: "listen" | "mention" | "guide";
    participantUserIds: readonly string[];
    currentFrameId: string;
    currentFrameManifestHash: string;
    candidates: readonly SharedFrameClaimCandidate[];
    guideCandidate: GuideTriggerCandidate;
  }>,
) {
  const selectedMessageRequest =
    input.guideCandidate.charterRuleId === selectedMessageGuideCharterRuleId;
  const derivedCandidate = selectedMessageRequest
    ? input.guideCandidate.evidenceMessages.length === 1
      ? buildSelectedMessageGuideCandidate({
          participantUserIds: input.participantUserIds,
          message: input.guideCandidate.evidenceMessages[0]!,
          boundaryRoomVersion: input.roomVersion,
        })
      : null
    : detectGuideTriggerCandidate({
        approvedTriggerIds: [input.guideCandidate.triggerId],
        participantUserIds: input.participantUserIds,
        messages: input.guideCandidate.evidenceMessages,
      });
  if (
    input.charterMode !== "guide" ||
    input.guideCandidate.boundaryRoomVersion !== input.roomVersion ||
    input.guideCandidate.evidenceMessages.length !==
      (selectedMessageRequest ? 1 : 2) ||
    input.guideCandidate.evidenceMessages.at(-1)?.id !==
      input.guideCandidate.boundaryMessageId ||
    !derivedCandidate ||
    derivedCandidate.candidateKey !== input.guideCandidate.candidateKey ||
    derivedCandidate.triggerId !== input.guideCandidate.triggerId ||
    derivedCandidate.boundaryMessageId !==
      input.guideCandidate.boundaryMessageId ||
    !/^[a-f0-9]{64}$/.test(input.currentFrameManifestHash) ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      input.currentFrameId,
    )
  ) {
    fail();
  }

  const frameCore = compileSharedFrameDecisionCore({
    operationId: input.operationId,
    caseId: input.caseId,
    roomVersion: input.roomVersion,
    charterVersion: input.charterVersion,
    charterMode: input.charterMode,
    participantUserIds: input.participantUserIds,
    candidates: input.candidates,
  });
  const claimItems: readonly DirectMentionDecisionCoreItem[] =
    frameCore.items.map((item) => ({
      ...item,
      subjectType: "shared_claim" as const,
    }));
  const messageItems: readonly DirectMentionDecisionCoreItem[] =
    input.guideCandidate.evidenceMessages.map((message, index) => ({
      subjectType: "room_message" as const,
      ordinal: claimItems.length + index,
      sourceId: `message:${message.id}:v${message.version}`,
      sourceVersion: message.version,
      sourceUserId: message.authorUserId,
      roomMessageId: message.id,
      authority: "shared_human_message" as const,
      contentHash: sha256(message.text),
    }));
  const items = [...claimItems, ...messageItems] as const;
  const manifestHash = sha256(
    JSON.stringify({
      taskId: "AI-SHR-INTERVENE-001",
      caseId: input.caseId,
      roomVersion: input.roomVersion,
      charterVersion: input.charterVersion,
      charterMode: input.charterMode,
      currentFrameId: input.currentFrameId,
      currentFrameManifestHash: input.currentFrameManifestHash,
      triggerId: input.guideCandidate.triggerId,
      candidateKey: input.guideCandidate.candidateKey,
      boundaryMessageId: input.guideCandidate.boundaryMessageId,
      items,
    }),
  );
  const configuration = modelTaskRegistry["AI-SHR-INTERVENE-001"];
  const evidenceSourceIds = messageItems.map((item) => item.sourceId);
  const request: ModelTaskRequest = {
    taskId: "AI-SHR-INTERVENE-001",
    taskVersion: configuration.taskVersion,
    promptVersion: configuration.promptVersion,
    schemaVersion: configuration.schemaVersion,
    operationId: input.operationId,
    principalScope: `case:${input.caseId}`,
    purpose: configuration.purpose,
    locale: "en",
    sourceManifest: items.map((item) => ({
      sourceId: item.sourceId,
      sourceVersion: item.sourceVersion,
      authority: item.authority,
    })),
    content: [
      ...frameCore.request.content,
      ...input.guideCandidate.evidenceMessages.map((message, index) => ({
        sourceId: messageItems[index]!.sourceId,
        text: message.text,
      })),
    ],
    requestedIntervention: {
      triggerId: input.guideCandidate.triggerId,
      charterRuleId: input.guideCandidate.charterRuleId,
      timing: selectedMessageRequest
        ? "participant_request"
        : "conversational_boundary",
      evidenceSourceIds,
      allowedModuleOffer:
        !selectedMessageRequest &&
        input.guideCandidate.triggerId === "offer_perspective_exchange"
          ? "perspective_exchange"
          : null,
    },
    currentState: {
      authorityVersion: input.roomVersion,
      contextStatus: "active",
      charterMode: "guide",
    },
    constraints: {
      allowedProposedActions: ["continue_without_ai"],
      prohibitedEffects: [
        "authorize",
        "consent",
        "share",
        "diagnose",
        "transition_state",
        "notify",
      ],
    },
  };

  return { manifestHash, items, request } as const;
}

export function compileDirectMentionDecisionCore(
  input: Readonly<{
    operationId: string;
    caseId: string;
    roomVersion: number;
    charterVersion: number;
    charterMode: "listen" | "mention" | "guide";
    participantUserIds: readonly string[];
    currentFrameId: string;
    currentFrameManifestHash: string;
    candidates: readonly SharedFrameClaimCandidate[];
    directMention: Readonly<{
      messageId: string;
      messageVersion: number;
      authorUserId: string;
      exactText: string;
    }>;
  }>,
) {
  if (
    input.charterMode === "listen" ||
    !input.participantUserIds.includes(input.directMention.authorUserId) ||
    input.directMention.messageVersion < 1 ||
    input.directMention.exactText.length < 1 ||
    input.directMention.exactText.length > 4_000 ||
    !hasDirectEmorapyMention(input.directMention.exactText) ||
    !/^[a-f0-9]{64}$/.test(input.currentFrameManifestHash) ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      input.currentFrameId,
    )
  ) {
    fail();
  }

  const frameCore = compileSharedFrameDecisionCore({
    operationId: input.operationId,
    caseId: input.caseId,
    roomVersion: input.roomVersion,
    charterVersion: input.charterVersion,
    charterMode: input.charterMode,
    participantUserIds: input.participantUserIds,
    candidates: input.candidates,
  });
  const claimItems: readonly DirectMentionDecisionCoreItem[] =
    frameCore.items.map((item) => ({
      ...item,
      subjectType: "shared_claim" as const,
    }));
  const messageSourceId = `message:${input.directMention.messageId}:v${input.directMention.messageVersion}`;
  const messageItem: DirectMentionDecisionCoreItem = {
    subjectType: "room_message",
    ordinal: claimItems.length,
    sourceId: messageSourceId,
    sourceVersion: input.directMention.messageVersion,
    sourceUserId: input.directMention.authorUserId,
    roomMessageId: input.directMention.messageId,
    authority: "shared_human_message",
    contentHash: sha256(input.directMention.exactText),
  };
  const items = [...claimItems, messageItem] as const;
  const manifestHash = sha256(
    JSON.stringify({
      taskId: "AI-SHR-INTERVENE-001",
      caseId: input.caseId,
      roomVersion: input.roomVersion,
      charterVersion: input.charterVersion,
      charterMode: input.charterMode,
      currentFrameId: input.currentFrameId,
      currentFrameManifestHash: input.currentFrameManifestHash,
      items,
    }),
  );
  const configuration = modelTaskRegistry["AI-SHR-INTERVENE-001"];
  const request: ModelTaskRequest = {
    taskId: "AI-SHR-INTERVENE-001",
    taskVersion: configuration.taskVersion,
    promptVersion: configuration.promptVersion,
    schemaVersion: configuration.schemaVersion,
    operationId: input.operationId,
    principalScope: `case:${input.caseId}`,
    purpose: configuration.purpose,
    locale: "en",
    sourceManifest: items.map((item) => ({
      sourceId: item.sourceId,
      sourceVersion: item.sourceVersion,
      authority: item.authority,
    })),
    content: [
      ...frameCore.request.content,
      { sourceId: messageSourceId, text: input.directMention.exactText },
    ],
    currentState: {
      authorityVersion: input.roomVersion,
      contextStatus: "active",
      charterMode: input.charterMode,
    },
    requestedIntervention: {
      triggerId: "explicit_mention",
      charterRuleId: "direct_mention_v1",
      timing: "direct_request",
      evidenceSourceIds: [messageSourceId],
      allowedModuleOffer: null,
    },
    constraints: {
      allowedProposedActions: ["continue_without_ai"],
      prohibitedEffects: [
        "authorize",
        "consent",
        "share",
        "diagnose",
        "transition_state",
        "notify",
      ],
    },
  };

  return { manifestHash, items, request } as const;
}

export function compileDirectMentionConversationCore(
  input: Readonly<{
    operationId: string;
    caseId: string;
    roomVersion: number;
    charterVersion: number;
    charterMode: "listen" | "mention" | "guide";
    participantUserIds: readonly string[];
    directMentionMessageId: string;
    messages: readonly Readonly<{
      messageId: string;
      messageVersion: number;
      messageSequence: number;
      roomVersion: number;
      authorType: "human" | "shared_facilitator";
      authorUserId: string | null;
      exactText: string;
      createdAt: Date;
      facilitatorRequested: boolean;
    }>[];
  }>,
) {
  const participantIds = new Set(input.participantUserIds);
  const orderedParticipantIds = [...participantIds].sort();
  const participantSpeaker = (userId: string) =>
    userId === orderedParticipantIds[0]
      ? ("participant_a" as const)
      : ("participant_b" as const);
  const directMention = input.messages.find(
    (message) => message.messageId === input.directMentionMessageId,
  );
  if (
    input.charterMode === "listen" ||
    participantIds.size !== 2 ||
    input.participantUserIds.length !== 2 ||
    !directMention ||
    directMention.authorType !== "human" ||
    !directMention.authorUserId ||
    !participantIds.has(directMention.authorUserId) ||
    !directMention.facilitatorRequested ||
    !hasDirectEmorapyMention(directMention.exactText)
  ) {
    fail();
  }

  const selected = selectBoundedConversationWindow(
    input.messages.map((message) => ({
      messageId: message.messageId,
      messageVersion: message.messageVersion,
      content: message.exactText,
      order: message.messageSequence,
      createdAt: message.createdAt,
    })),
    input.directMentionMessageId,
    sharedConversationWindowLimits,
  );
  const messagesById = new Map(
    input.messages.map((message) => [message.messageId, message]),
  );
  const items: readonly ConversationDecisionCoreItem[] = selected.map(
    (selectedMessage) => {
      const message = messagesById.get(selectedMessage.messageId);
      if (
        !message ||
        message.messageVersion < 1 ||
        (message.authorType === "human"
          ? !message.authorUserId || !participantIds.has(message.authorUserId)
          : message.authorUserId !== null)
      ) {
        fail();
      }
      return {
        subjectType: "room_message" as const,
        ordinal: selectedMessage.ordinal,
        sourceId: `message:${message.messageId}:v${message.messageVersion}`,
        sourceVersion: message.messageVersion,
        sourceUserId: message.authorUserId,
        roomMessageId: message.messageId,
        authority:
          message.authorType === "human"
            ? ("shared_human_message" as const)
            : ("shared_ai_message_context" as const),
        contentHash: selectedMessage.contentHash,
      };
    },
  );
  const manifestHash = sha256(
    JSON.stringify({
      taskId: "AI-SHR-CONVERSE-001",
      caseId: input.caseId,
      roomVersion: input.roomVersion,
      charterVersion: input.charterVersion,
      charterMode: input.charterMode,
      items,
    }),
  );
  const configuration = modelTaskRegistry["AI-SHR-CONVERSE-001"];
  const humanSourceIds = items
    .filter((item) => item.authority === "shared_human_message")
    .map((item) => item.sourceId);
  const request: ModelTaskRequest = {
    taskId: "AI-SHR-CONVERSE-001",
    taskVersion: configuration.taskVersion,
    promptVersion: configuration.promptVersion,
    schemaVersion: configuration.schemaVersion,
    operationId: input.operationId,
    principalScope: `case:${input.caseId}`,
    purpose: configuration.purpose,
    locale: "en",
    sourceManifest: items.map((item) => ({
      sourceId: item.sourceId,
      sourceVersion: item.sourceVersion,
      authority: item.authority,
    })),
    conversationContext: {
      version: "shared_speakers_v1",
      currentSpeaker: participantSpeaker(directMention.authorUserId!),
      currentSourceId: `message:${directMention.messageId}:v${directMention.messageVersion}`,
      sourceSpeakers: items.map((item) => ({
        sourceId: item.sourceId,
        speaker:
          item.sourceUserId === null
            ? "facilitator"
            : participantSpeaker(item.sourceUserId),
      })),
    },
    content: items.map((item) => ({
      sourceId: item.sourceId,
      text: messagesById.get(item.roomMessageId)!.exactText,
    })),
    requestedIntervention: {
      triggerId: "explicit_mention",
      charterRuleId: "direct_mention_v1",
      timing: "direct_request",
      evidenceSourceIds: humanSourceIds,
      allowedModuleOffer: null,
    },
    currentState: {
      authorityVersion: input.roomVersion,
      contextStatus: "active",
      charterMode: input.charterMode,
    },
    constraints: {
      allowedProposedActions: ["continue_without_ai"],
      prohibitedEffects: [
        "authorize",
        "consent",
        "share",
        "diagnose",
        "transition_state",
        "notify",
      ],
    },
  };

  return { manifestHash, items, request } as const;
}
