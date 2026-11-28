import { createHash } from "node:crypto";

import {
  charterTriggerIds,
  type CharterTriggerId,
} from "@/server/domain/room/room-charter-policy";
import { hasDirectEmorapyMention } from "@/server/domain/room/direct-mention-policy";

export const guideCharterRuleId = "guide_trigger_v1" as const;
export const selectedMessageGuideCharterRuleId =
  "guide_selected_message_v1" as const;

export type GuideEvidenceMessage = Readonly<{
  id: string;
  version: number;
  authorUserId: string;
  text: string;
  roomVersion: number;
}>;

export type GuideTriggerCandidate = Readonly<{
  triggerId: CharterTriggerId;
  charterRuleId:
    typeof guideCharterRuleId | typeof selectedMessageGuideCharterRuleId;
  candidateKey: string;
  boundaryMessageId: string;
  boundaryRoomVersion: number;
  evidenceMessages: readonly GuideEvidenceMessage[];
}>;

const globalFactPattern =
  /^\s*(?:we both know(?: that)?|everyone knows(?: that)?|it is a fact that)\s+(.+?)\s*[.!?]*\s*$/i;

const perspectiveExchangeOptIns = new Set([
  "i want a structured perspective exchange",
  "i would like a structured perspective exchange",
]);

function normalizeAssertion(value: string) {
  return value
    .normalize("NFKC")
    .toLocaleLowerCase("en")
    .replace(/[.!?]+$/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function globalFactAssertion(value: string) {
  const match = globalFactPattern.exec(value);
  return match?.[1] ? normalizeAssertion(match[1]) : null;
}

function isPerspectiveExchangeOptIn(value: string) {
  return perspectiveExchangeOptIns.has(normalizeAssertion(value));
}

function candidateKey(
  triggerId: CharterTriggerId,
  evidenceMessages: readonly GuideEvidenceMessage[],
) {
  return createHash("sha256")
    .update(
      JSON.stringify({
        triggerId,
        evidence: evidenceMessages.map((message) => ({
          id: message.id,
          version: message.version,
          authorUserId: message.authorUserId,
        })),
      }),
    )
    .digest("hex");
}

function selectedMessageCandidateKey(message: GuideEvidenceMessage) {
  return createHash("sha256")
    .update(
      JSON.stringify({
        charterRuleId: selectedMessageGuideCharterRuleId,
        triggerId: "clarify_fact_perspective_boundary",
        evidence: {
          id: message.id,
          version: message.version,
          authorUserId: message.authorUserId,
        },
      }),
    )
    .digest("hex");
}

function buildCandidate(
  triggerId: CharterTriggerId,
  evidenceMessages: readonly GuideEvidenceMessage[],
): GuideTriggerCandidate {
  const boundaryMessage = evidenceMessages.at(-1)!;
  return {
    triggerId,
    charterRuleId: guideCharterRuleId,
    candidateKey: candidateKey(triggerId, evidenceMessages),
    boundaryMessageId: boundaryMessage.id,
    boundaryRoomVersion: boundaryMessage.roomVersion,
    evidenceMessages,
  };
}

export function detectGuideTriggerCandidate(
  input: Readonly<{
    approvedTriggerIds: readonly CharterTriggerId[];
    participantUserIds: readonly string[];
    messages: readonly GuideEvidenceMessage[];
  }>,
): GuideTriggerCandidate | null {
  const participantIds = new Set(input.participantUserIds);
  const approvedTriggerIds = new Set(input.approvedTriggerIds);
  if (
    participantIds.size !== 2 ||
    input.participantUserIds.length !== 2 ||
    input.messages.length === 0 ||
    input.messages.length > 32 ||
    input.approvedTriggerIds.some(
      (triggerId) => !charterTriggerIds.includes(triggerId),
    ) ||
    input.messages.some(
      (message) =>
        !participantIds.has(message.authorUserId) ||
        message.version < 1 ||
        message.roomVersion < 1 ||
        message.text.length < 1 ||
        message.text.length > 4_000,
    ) ||
    new Set(input.messages.map((message) => message.id)).size !==
      input.messages.length
  ) {
    return null;
  }

  const boundaryMessage = input.messages.at(-1)!;
  if (hasDirectEmorapyMention(boundaryMessage.text)) return null;

  if (approvedTriggerIds.has("clarify_fact_perspective_boundary")) {
    const boundaryAssertion = globalFactAssertion(boundaryMessage.text);
    if (boundaryAssertion) {
      const prior = input.messages
        .slice(0, -1)
        .reverse()
        .find(
          (message) =>
            message.authorUserId === boundaryMessage.authorUserId &&
            !hasDirectEmorapyMention(message.text) &&
            globalFactAssertion(message.text) === boundaryAssertion,
        );
      if (prior) {
        return buildCandidate("clarify_fact_perspective_boundary", [
          prior,
          boundaryMessage,
        ]);
      }
    }
  }

  if (
    approvedTriggerIds.has("offer_perspective_exchange") &&
    isPerspectiveExchangeOptIn(boundaryMessage.text)
  ) {
    const prior = input.messages
      .slice(0, -1)
      .reverse()
      .find(
        (message) =>
          message.authorUserId !== boundaryMessage.authorUserId &&
          !hasDirectEmorapyMention(message.text) &&
          isPerspectiveExchangeOptIn(message.text),
      );
    if (prior) {
      return buildCandidate("offer_perspective_exchange", [
        prior,
        boundaryMessage,
      ]);
    }
  }

  return null;
}

export function buildSelectedMessageGuideCandidate(
  input: Readonly<{
    participantUserIds: readonly string[];
    message: GuideEvidenceMessage;
    boundaryRoomVersion: number;
  }>,
): GuideTriggerCandidate | null {
  const participantIds = new Set(input.participantUserIds);
  if (
    participantIds.size !== 2 ||
    input.participantUserIds.length !== 2 ||
    !participantIds.has(input.message.authorUserId) ||
    input.message.version < 1 ||
    input.message.roomVersion < 1 ||
    input.message.roomVersion > input.boundaryRoomVersion ||
    input.message.text.length < 1 ||
    input.message.text.length > 4_000 ||
    hasDirectEmorapyMention(input.message.text)
  ) {
    return null;
  }
  return {
    triggerId: "clarify_fact_perspective_boundary",
    charterRuleId: selectedMessageGuideCharterRuleId,
    candidateKey: selectedMessageCandidateKey(input.message),
    boundaryMessageId: input.message.id,
    boundaryRoomVersion: input.boundaryRoomVersion,
    evidenceMessages: [input.message],
  };
}
