import { describe, expect, it } from "vitest";

import {
  appendPrivateMessageRequestSchema,
  enterPrivateCurrentSegmentOnlyRequestSchema,
  privateReadPageQuerySchema,
  resetPrivateContinuityRequestSchema,
  privateThreadLifecycleTransitionRequestSchema,
  privateThreadListQuerySchema,
  runPrivateReflectionRequestSchema,
  startPrivateConversationRequestSchema,
  withdrawPrivateMessageFutureUseRequestSchema,
} from "@/server/domain/private/private-conversation-request-schemas";
import {
  privateCurrentSegmentOnlyEffectPreviewVersion,
  privateFutureUseWithdrawalEffectPreviewVersion,
  privateResetContinuityPreviewVersion,
} from "@/shared/contracts/private-conversation";

describe("private conversation request schemas", () => {
  it("[EMO-CTX-PRI-033] accepts only bounded strict read queries", () => {
    expect(privateThreadListQuerySchema.parse({})).toEqual({ status: "all" });
    expect(
      privateThreadListQuerySchema.parse({
        status: "archived",
        cursor: "opaque-private-cursor",
      }),
    ).toEqual({ status: "archived", cursor: "opaque-private-cursor" });
    expect(
      privateThreadListQuerySchema.safeParse({ status: "deleted" }).success,
    ).toBe(false);
    expect(
      privateThreadListQuerySchema.safeParse({ unknown: true }).success,
    ).toBe(false);
    expect(
      privateReadPageQuerySchema.safeParse({ cursor: "too-short" }).success,
    ).toBe(false);
    expect(
      privateReadPageQuerySchema.safeParse({ cursor: "a".repeat(2_049) })
        .success,
    ).toBe(false);
  });

  it("[EMO-CTX-PRI-043][EMO-CTX-PRI-045] accepts only exact lifecycle transition authority", () => {
    const valid = {
      expectedThreadVersion: 7,
      expectedEligibilityEpoch: 3,
    };

    expect(privateThreadLifecycleTransitionRequestSchema.parse(valid)).toEqual(
      valid,
    );
    expect(
      privateThreadLifecycleTransitionRequestSchema.safeParse({
        ...valid,
        expectedEligibilityEpoch: 0,
      }).success,
    ).toBe(false);
    expect(
      privateThreadLifecycleTransitionRequestSchema.safeParse({
        ...valid,
        ownerUserId: "b6c55c27-16af-4bd8-b503-653c4aa3a3ed",
      }).success,
    ).toBe(false);
  });

  it("[EMO-CTX-PRI-052][EMO-CTX-PRI-054] binds Reset to an exact preview and authority", () => {
    const valid = {
      effectPreviewVersion: privateResetContinuityPreviewVersion,
      expectedThreadVersion: 7,
      expectedContinuityEpoch: 2,
      expectedEligibilityEpoch: 4,
    };

    expect(resetPrivateContinuityRequestSchema.parse(valid)).toEqual(valid);
    expect(
      resetPrivateContinuityRequestSchema.safeParse({
        ...valid,
        effectPreviewVersion: "private_reset_continuity_preview.v0",
      }).success,
    ).toBe(false);
    expect(
      resetPrivateContinuityRequestSchema.safeParse({
        ...valid,
        expectedContinuityEpoch: 0,
      }).success,
    ).toBe(false);
    expect(
      resetPrivateContinuityRequestSchema.safeParse({
        ...valid,
        ownerUserId: "b6c55c27-16af-4bd8-b503-653c4aa3a3ed",
      }).success,
    ).toBe(false);
  });

  it("[EMO-CTX-PRI-063][EMO-CTX-PRI-064] binds current-only entry to an exact preview and authority", () => {
    const valid = {
      effectPreviewVersion: privateCurrentSegmentOnlyEffectPreviewVersion,
      expectedThreadVersion: 7,
      expectedContextSegmentId: "85b92f55-5188-45a3-b1bf-cb63d88bf302",
      expectedContinuityEpoch: 2,
      expectedEligibilityEpoch: 4,
      expectedModeVersion: 1,
    };

    expect(enterPrivateCurrentSegmentOnlyRequestSchema.parse(valid)).toEqual(
      valid,
    );
    expect(
      enterPrivateCurrentSegmentOnlyRequestSchema.safeParse({
        ...valid,
        effectPreviewVersion: "private_current_segment_only_preview.v0",
      }).success,
    ).toBe(false);
    expect(
      enterPrivateCurrentSegmentOnlyRequestSchema.safeParse({
        ...valid,
        expectedModeVersion: 0,
      }).success,
    ).toBe(false);
    expect(
      enterPrivateCurrentSegmentOnlyRequestSchema.safeParse({
        ...valid,
        ownerUserId: "b6c55c27-16af-4bd8-b503-653c4aa3a3ed",
      }).success,
    ).toBe(false);
  });

  it("[EMO-CTX-PRI-071][EMO-CTX-PRI-073] binds withdrawal to exact message and eligibility authority", () => {
    const valid = {
      effectPreviewVersion: privateFutureUseWithdrawalEffectPreviewVersion,
      expectedThreadId: "85b92f55-5188-45a3-b1bf-cb63d88bf302",
      expectedMessageVersion: 1,
      expectedFutureModelUseState: "eligible" as const,
      expectedFutureModelUseVersion: 1,
      expectedEligibilityEpoch: 4,
    };
    expect(withdrawPrivateMessageFutureUseRequestSchema.parse(valid)).toEqual(
      valid,
    );
    expect(
      withdrawPrivateMessageFutureUseRequestSchema.safeParse({
        ...valid,
        expectedFutureModelUseState: "withdrawn",
      }).success,
    ).toBe(false);
    expect(
      withdrawPrivateMessageFutureUseRequestSchema.safeParse({
        ...valid,
        expectedFutureModelUseVersion: 0,
      }).success,
    ).toBe(false);
    expect(
      withdrawPrivateMessageFutureUseRequestSchema.safeParse({
        ...valid,
        extra: true,
      }).success,
    ).toBe(false);
  });

  it("[EMO-PRI-CHAT-006][NFR-PRIV-001] rejects caller-supplied owner and model authority", () => {
    expect(
      appendPrivateMessageRequestSchema.safeParse({
        text: "Private owner text",
        clientMessageId: "message_001",
        expectedThreadVersion: 1,
        ownerUserId: "85b92f55-5188-45a3-b1bf-cb63d88bf302",
      }).success,
    ).toBe(false);
    expect(
      runPrivateReflectionRequestSchema.safeParse({
        sourceMessageId: "85b92f55-5188-45a3-b1bf-cb63d88bf302",
        taskId: "AI-SHR-INTERVENE-001",
      }).success,
    ).toBe(false);
  });

  it("[EMO-CTX-PRI-019][EMO-CTX-PRI-022] accepts only the exact New Conversation command", () => {
    const valid = {
      command: "new_conversation",
      expectedActiveThreadId: "85b92f55-5188-45a3-b1bf-cb63d88bf302",
      expectedActiveThreadVersion: 3,
    };

    expect(startPrivateConversationRequestSchema.parse(valid)).toEqual(valid);
    expect(
      startPrivateConversationRequestSchema.safeParse({
        ...valid,
        ownerUserId: "b6c55c27-16af-4bd8-b503-653c4aa3a3ed",
      }).success,
    ).toBe(false);
    expect(
      startPrivateConversationRequestSchema.safeParse({
        ...valid,
        command: "archive",
      }).success,
    ).toBe(false);
    expect(
      startPrivateConversationRequestSchema.safeParse({
        ...valid,
        expectedActiveThreadVersion: 0,
      }).success,
    ).toBe(false);
  });
});
