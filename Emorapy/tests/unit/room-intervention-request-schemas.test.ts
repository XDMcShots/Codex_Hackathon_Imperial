import { describe, expect, it } from "vitest";

import {
  roomGuideInterventionRequestSchema,
  roomInterventionRequestSchema,
  roomMessageRequestSchema,
} from "@/server/domain/room/room-request-schemas";

const messageId = "00000000-0000-4000-8000-000000000301";

describe("room intervention request schema", () => {
  it("[EMO-AI-INTERVENE-001][002] accepts only one exact direct-Mention message and current authority versions", () => {
    expect(
      roomInterventionRequestSchema.safeParse({
        directMentionMessageId: messageId,
        expectedRoomVersion: 9,
        expectedCharterVersion: 2,
      }).success,
    ).toBe(true);

    for (const callerSelectedAuthority of [
      { actorUserId: "00000000-0000-4000-8000-000000000101" },
      { sourceIds: ["claim:private:v1"] },
      { charterMode: "mention" },
      { manifestId: "00000000-0000-4000-8000-000000000302" },
      { reason: "Please agree with me." },
      { taskId: "AI-SHR-INTERVENE-001" },
      { modelContext: "PRIVATE_CONTEXT_CANARY" },
      { proposedEffect: "activate_module" },
    ]) {
      expect(
        roomInterventionRequestSchema.safeParse({
          directMentionMessageId: messageId,
          expectedRoomVersion: 9,
          expectedCharterVersion: 2,
          ...callerSelectedAuthority,
        }).success,
      ).toBe(false);
    }
  });

  it("[EMO-AI-INTERVENE-001][005] rejects absent, malformed, or non-positive authority identity", () => {
    for (const candidate of [
      {},
      {
        directMentionMessageId: "not-a-message-id",
        expectedRoomVersion: 9,
        expectedCharterVersion: 2,
      },
      {
        directMentionMessageId: messageId,
        expectedRoomVersion: 0,
        expectedCharterVersion: 2,
      },
      {
        directMentionMessageId: messageId,
        expectedRoomVersion: 9,
        expectedCharterVersion: -1,
      },
    ]) {
      expect(roomInterventionRequestSchema.safeParse(candidate).success).toBe(
        false,
      );
    }
  });

  it("[EMO-AI-INTERVENE-003][004] cannot be repurposed into a proactive Guide request", () => {
    expect(
      roomInterventionRequestSchema.safeParse({
        expectedRoomVersion: 9,
        expectedCharterVersion: 2,
      }).success,
    ).toBe(false);
    expect(
      roomInterventionRequestSchema.safeParse({
        directMentionMessageId: messageId,
        expectedRoomVersion: 9,
        expectedCharterVersion: 2,
        triggerId: "clarify_fact_perspective_boundary",
        evidenceMessageIds: [messageId],
      }).success,
    ).toBe(false);
  });

  it("[EMO-AI-INTERVENE-003][004] accepts one selected visible message but no caller-authored Guide authority", () => {
    expect(
      roomGuideInterventionRequestSchema.safeParse({
        directMentionMessageId: "00000000-0000-4000-8000-000000000302",
        selectedMessageId: messageId,
        expectedRoomVersion: 15,
        expectedCharterVersion: 3,
      }).success,
    ).toBe(true);

    for (const callerSelectedAuthority of [
      { triggerId: "clarify_fact_perspective_boundary" },
      { evidenceMessageIds: [messageId] },
      { boundaryMessageId: messageId },
      { candidateKey: "a".repeat(64) },
      { reason: "Please interrupt now." },
      { moduleId: "perspective_exchange" },
    ]) {
      expect(
        roomGuideInterventionRequestSchema.safeParse({
          directMentionMessageId: "00000000-0000-4000-8000-000000000302",
          selectedMessageId: messageId,
          expectedRoomVersion: 15,
          expectedCharterVersion: 3,
          ...callerSelectedAuthority,
        }).success,
      ).toBe(false);
    }
  });

  it("[EMO-UX-003C3A] accepts legacy direct requests and rejects contradictory request kinds", () => {
    const base = {
      text: "@Emorapy please help",
      clientMessageId: messageId,
      replyTo: null,
    };
    expect(
      roomMessageRequestSchema.safeParse({
        ...base,
        facilitatorRequested: true,
      }).success,
    ).toBe(true);
    expect(
      roomMessageRequestSchema.safeParse({
        ...base,
        facilitatorRequested: false,
        requestKind: "direct_conversation",
      }).success,
    ).toBe(false);
    expect(
      roomMessageRequestSchema.safeParse({
        ...base,
        facilitatorRequested: true,
        requestKind: "selected_message_clarification",
      }).success,
    ).toBe(false);
    expect(
      roomMessageRequestSchema.safeParse({
        ...base,
        facilitatorRequested: true,
        requestKind: "unknown_request",
      }).success,
    ).toBe(false);
  });
});
