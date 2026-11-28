import { describe, expect, it } from "vitest";

import type { PrivateContextAuthorityReadModel } from "@/server/domain/private/private-context-authority";
import {
  materializePrivateConversationExactSourceWindow,
  selectPrivateConversationExactSourceAuthorityCandidates,
} from "@/server/domain/private/private-conversation-exact-source-authority";
import { ApplicationError } from "@/shared/contracts/application-error";

type AuthorityMessage = PrivateContextAuthorityReadModel["messages"][number];

function humanMessage(
  sequence: number,
  overrides: Partial<AuthorityMessage> = {},
): AuthorityMessage {
  const eligible = overrides.futureModelUseState
    ? overrides.futureModelUseState === "eligible"
    : true;
  return {
    id: `message_${String(sequence).padStart(2, "0")}`,
    threadId: "thread_01",
    ownerUserId: "owner_01",
    authorType: "human",
    status: "committed",
    version: 1,
    threadSequence: sequence,
    modelRunId: null,
    contextSegmentId: "segment_01",
    continuityEpoch: 1,
    triggerOrdinal: sequence,
    replyToTriggerOrdinal: null,
    futureModelUseState: "eligible",
    futureModelUseVersion: 1,
    contextAuthorityProvenance: "new_write",
    contextAuthorityRecordedAt: "2026-08-03T00:00:00.000Z",
    fixtureNamespace: "unit_fixture",
    effectiveFutureUse: {
      eligible,
      reason: eligible ? "eligible" : "future_model_use_not_eligible",
    },
    ...overrides,
  } as AuthorityMessage;
}

function aiMessage(sequence: number): AuthorityMessage {
  return {
    ...humanMessage(sequence),
    authorType: "private_ai",
    modelRunId: `run_${sequence}`,
    triggerOrdinal: null,
    replyToTriggerOrdinal: sequence - 1,
    futureModelUseState: "legacy_unknown",
    futureModelUseVersion: 0,
    effectiveFutureUse: {
      eligible: false,
      reason: "future_model_use_not_eligible",
    },
  } as AuthorityMessage;
}

function authorityModel(
  messages: readonly AuthorityMessage[],
): PrivateContextAuthorityReadModel {
  return {
    contractVersion: "private_context_authority.v2",
    thread: {
      id: "thread_01",
      ownerUserId: "owner_01",
      status: "active",
      version: messages.length + 1,
      fixtureNamespace: "unit_fixture",
    },
    authority: {
      threadId: "thread_01",
      ownerUserId: "owner_01",
      currentContextSegmentId: "segment_01",
      continuityEpoch: 1,
      eligibilityEpoch: 1,
      lastTriggerOrdinal: messages.filter(
        (message) => message.authorType === "human",
      ).length,
      authorityVersion: 1,
      lifecycleVersion: 1,
      correctionVersion: 0,
      safetyVersion: 0,
      contextMode: "ordinary",
      contextModeVersion: 1,
      provenance: "new_write",
      createdAt: "2026-08-03T00:00:00.000Z",
      updatedAt: "2026-08-03T00:00:00.000Z",
      fixtureNamespace: "unit_fixture",
    },
    currentSegment: {
      id: "segment_01",
      threadId: "thread_01",
      ownerUserId: "owner_01",
      segmentOrdinal: 1,
      provenance: "new_write",
      createdAt: "2026-08-03T00:00:00.000Z",
      fixtureNamespace: "unit_fixture",
      contextSegmentDigest: "a".repeat(64),
    },
    segments: [],
    messages,
    modelRunSourceBindings: [],
  };
}

describe("Private Conversation exact-source authority selection", () => {
  it("filters authority before the 24-message budget and fail-closes historical AI", () => {
    const messages = Array.from({ length: 26 }, (_, index) =>
      humanMessage(index + 1),
    );
    messages[2] = humanMessage(3, {
      futureModelUseState: "withdrawn",
      effectiveFutureUse: {
        eligible: false,
        reason: "future_model_use_not_eligible",
      },
    });
    messages[3] = aiMessage(4);

    const result = selectPrivateConversationExactSourceAuthorityCandidates(
      authorityModel(messages),
      "message_26",
    );

    expect(result.candidates).toHaveLength(24);
    expect(result.candidates.map((message) => message.id)).toEqual([
      "message_01",
      "message_02",
      ...Array.from(
        { length: 22 },
        (_, index) => `message_${String(index + 5).padStart(2, "0")}`,
      ),
    ]);
    expect(result.current.id).toBe("message_26");
  });

  it("requires a currently eligible human source", () => {
    const eligible = authorityModel([humanMessage(1)]);
    expect(() =>
      selectPrivateConversationExactSourceAuthorityCandidates(
        eligible,
        "missing_source",
      ),
    ).toThrowError(ApplicationError);

    const withdrawn = authorityModel([
      humanMessage(1, {
        futureModelUseState: "withdrawn",
        effectiveFutureUse: {
          eligible: false,
          reason: "future_model_use_not_eligible",
        },
      }),
    ]);
    try {
      selectPrivateConversationExactSourceAuthorityCandidates(
        withdrawn,
        "message_01",
      );
      throw new Error("Expected withdrawn current source rejection.");
    } catch (error) {
      expect(error).toMatchObject({ code: "forbidden" });
    }

    const historicalAi = authorityModel([aiMessage(1)]);
    expect(() =>
      selectPrivateConversationExactSourceAuthorityCandidates(
        historicalAi,
        "message_01",
      ),
    ).toThrowError(ApplicationError);
  });

  it("excludes legacy, invalidated, wrong-segment, and wrong-epoch human history", () => {
    const messages = [
      humanMessage(1),
      humanMessage(2, {
        futureModelUseState: "legacy_unknown",
        futureModelUseVersion: 0,
        contextAuthorityProvenance: "legacy_writer",
        effectiveFutureUse: {
          eligible: false,
          reason: "future_model_use_not_eligible",
        },
      }),
      humanMessage(3, {
        contextSegmentId: "segment_legacy",
        effectiveFutureUse: {
          eligible: false,
          reason: "outside_current_context_segment",
        },
      }),
      humanMessage(4, {
        continuityEpoch: 2,
        effectiveFutureUse: {
          eligible: false,
          reason: "outside_current_continuity_epoch",
        },
      }),
      humanMessage(5, {
        status: "invalidated",
        futureModelUseState: "deleted_or_ineligible",
        futureModelUseVersion: 2,
        effectiveFutureUse: {
          eligible: false,
          reason: "message_not_committed",
        },
      }),
      humanMessage(6),
    ];

    const result = selectPrivateConversationExactSourceAuthorityCandidates(
      authorityModel(messages),
      "message_06",
    );
    expect(result.candidates.map((message) => message.id)).toEqual([
      "message_01",
      "message_06",
    ]);

    const inactive = authorityModel([humanMessage(1)]);
    const archived = {
      ...inactive,
      thread: { ...inactive.thread, status: "archived" as const },
    };
    expect(() =>
      selectPrivateConversationExactSourceAuthorityCandidates(
        archived,
        "message_01",
      ),
    ).toThrowError(ApplicationError);
  });

  it("preserves chronology and the current source while enforcing the character cap", () => {
    const candidates = [humanMessage(1), humanMessage(2), humanMessage(3)];
    const selected = materializePrivateConversationExactSourceWindow(
      candidates,
      candidates.map((message, index) => ({
        id: message.id,
        version: message.version,
        content: String(index + 1).repeat(10_000),
        createdAt: new Date(Date.UTC(2026, 7, 3, 0, 0, index)),
      })),
      "message_03",
    );

    expect(selected.map((message) => message.messageId)).toEqual([
      "message_02",
      "message_03",
    ]);
    expect(selected.map((message) => message.ordinal)).toEqual([0, 1]);
  });

  it("rejects missing, stale, or source-swapped content", () => {
    const candidates = [humanMessage(1), humanMessage(2)];
    const content = candidates.map((message, index) => ({
      id: message.id,
      version: message.version,
      content: `content_${index + 1}`,
      createdAt: new Date(Date.UTC(2026, 7, 3, 0, 0, index)),
    }));
    expect(() =>
      materializePrivateConversationExactSourceWindow(
        candidates,
        content.slice(1),
        "message_02",
      ),
    ).toThrowError(ApplicationError);
    expect(() =>
      materializePrivateConversationExactSourceWindow(
        candidates,
        content.map((item, index) =>
          index === 0 ? { ...item, version: 2 } : item,
        ),
        "message_02",
      ),
    ).toThrowError(ApplicationError);
  });
});
