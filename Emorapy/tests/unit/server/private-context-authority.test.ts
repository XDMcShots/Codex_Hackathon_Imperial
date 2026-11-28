import { describe, expect, it } from "vitest";

import {
  effectivePrivateMessageFutureUse,
  privateContextAuthorityContractVersion,
  PrivateContextAuthorityReconciliationError,
  privateContextSegmentDigest,
  reconcilePrivateContextAuthority,
  type PrivateContextAuthorityReadModel,
} from "@/server/domain/private/private-context-authority";

function modelFixture(): PrivateContextAuthorityReadModel {
  const segment = {
    id: "segment-1",
    threadId: "thread-1",
    ownerUserId: "owner-1",
    segmentOrdinal: 1,
    provenance: "new_write" as const,
    fixtureNamespace: "private-context-authority-test",
    createdAt: "2026-07-31T12:00:00.000Z",
  };
  const segmentWithDigest = {
    ...segment,
    contextSegmentDigest: privateContextSegmentDigest(segment),
  };
  const thread = {
    id: segment.threadId,
    ownerUserId: segment.ownerUserId,
    status: "active" as const,
    version: 4,
    fixtureNamespace: segment.fixtureNamespace,
  };
  const authority = {
    threadId: segment.threadId,
    ownerUserId: segment.ownerUserId,
    currentContextSegmentId: segment.id,
    continuityEpoch: 1,
    eligibilityEpoch: 1,
    lastTriggerOrdinal: 2,
    authorityVersion: 1,
    lifecycleVersion: 1,
    correctionVersion: 0,
    safetyVersion: 0,
    contextMode: "ordinary" as const,
    contextModeVersion: 1,
    provenance: "new_write" as const,
    fixtureNamespace: segment.fixtureNamespace,
    createdAt: "2026-07-31T12:00:00.000Z",
    updatedAt: "2026-07-31T12:03:00.000Z",
  };
  const humanOne = {
    id: "human-1",
    threadId: segment.threadId,
    ownerUserId: segment.ownerUserId,
    authorType: "human" as const,
    status: "committed" as const,
    version: 1,
    threadSequence: 1,
    modelRunId: null,
    contextSegmentId: segment.id,
    continuityEpoch: 1,
    triggerOrdinal: 1,
    replyToTriggerOrdinal: null,
    futureModelUseState: "eligible" as const,
    futureModelUseVersion: 1,
    contextAuthorityProvenance: "new_write" as const,
    contextAuthorityRecordedAt: "2026-07-31T12:01:00.000Z",
    fixtureNamespace: segment.fixtureNamespace,
  };
  const aiOne = {
    id: "ai-1",
    threadId: segment.threadId,
    ownerUserId: segment.ownerUserId,
    authorType: "private_ai" as const,
    status: "committed" as const,
    version: 1,
    threadSequence: 2,
    modelRunId: "run-1",
    contextSegmentId: segment.id,
    continuityEpoch: 1,
    triggerOrdinal: null,
    replyToTriggerOrdinal: 1,
    futureModelUseState: "legacy_unknown" as const,
    futureModelUseVersion: 0,
    contextAuthorityProvenance: "new_write" as const,
    contextAuthorityRecordedAt: "2026-07-31T12:02:00.000Z",
    fixtureNamespace: segment.fixtureNamespace,
  };
  const humanTwo = {
    ...humanOne,
    id: "human-2",
    threadSequence: 3,
    triggerOrdinal: 2,
    contextAuthorityRecordedAt: "2026-07-31T12:03:00.000Z",
  };

  return {
    contractVersion: privateContextAuthorityContractVersion,
    thread,
    authority,
    currentSegment: segmentWithDigest,
    segments: [segmentWithDigest],
    messages: [humanOne, aiOne, humanTwo].map((message) => ({
      ...message,
      effectiveFutureUse: effectivePrivateMessageFutureUse(
        thread,
        authority,
        message,
      ),
    })),
    modelRunSourceBindings: [
      {
        runId: "run-1",
        threadId: segment.threadId,
        ownerUserId: segment.ownerUserId,
        sourceMessageId: humanOne.id,
        status: "validated",
        fixtureNamespace: segment.fixtureNamespace,
      },
    ],
  };
}

function expectReconciliationCode(
  action: () => unknown,
  code: PrivateContextAuthorityReconciliationError["code"],
) {
  expect(action).toThrow(PrivateContextAuthorityReconciliationError);
  try {
    action();
  } catch (error) {
    expect(error).toMatchObject({ code });
  }
}

describe("private context authority", () => {
  it("[EMO-CTX-PRI-001] derives a deterministic domain-separated digest from the persisted segment tuple", () => {
    const model = modelFixture();
    const digest = privateContextSegmentDigest(model.currentSegment);

    expect(digest).toBe(model.currentSegment.contextSegmentDigest);
    expect(digest).toBe(
      "0c56744e24449a6a949397bcbd89a07edeadeacf97d2e3b5b5d3e791c76a7155",
    );
    expect(digest).toMatch(/^[a-f0-9]{64}$/);
    expect(
      privateContextSegmentDigest({
        ...model.currentSegment,
        provenance: "legacy_backfill",
        createdAt: "2026-08-01T12:00:00.000Z",
      }),
    ).toBe(digest);
    expect(
      privateContextSegmentDigest({
        ...model.currentSegment,
        segmentOrdinal: 2,
      }),
    ).not.toBe(digest);
  });

  it("[EMO-CTX-PRI-004] reconciles exact segment, human-trigger, and AI run-source authority without content", () => {
    const model = modelFixture();

    expect(reconcilePrivateContextAuthority(model)).toEqual({
      status: "reconciled",
      contractVersion: privateContextAuthorityContractVersion,
      threadId: "thread-1",
      currentContextSegmentDigest: model.currentSegment.contextSegmentDigest,
      continuityEpoch: 1,
      eligibilityEpoch: 1,
      lastTriggerOrdinal: 2,
      checkedSegmentCount: 1,
      checkedMessageCount: 3,
      checkedHumanTriggerCount: 2,
      checkedAiReplyCount: 1,
    });
    expect(JSON.stringify(model)).not.toContain("content");
  });

  it("[EMO-CTX-PRI-061] rejects missing, unknown, and non-positive context-mode authority", () => {
    const model = modelFixture();
    for (const authority of [
      { ...model.authority, contextMode: "unknown_mode" as never },
      { ...model.authority, contextModeVersion: 0 },
    ]) {
      expectReconciliationCode(
        () => reconcilePrivateContextAuthority({ ...model, authority }),
        "context_mode_invalid",
      );
    }
  });

  it("[EMO-CTX-PRI-003] rejects a fabricated segment that is newer than the authority current segment", () => {
    const model = modelFixture();
    const fabricated = {
      ...model.currentSegment,
      id: "segment-2",
      segmentOrdinal: 2,
    };
    const fabricatedWithDigest = {
      ...fabricated,
      contextSegmentDigest: privateContextSegmentDigest(fabricated),
    };

    expectReconciliationCode(
      () =>
        reconcilePrivateContextAuthority({
          ...model,
          segments: [...model.segments, fabricatedWithDigest],
        }),
      "current_segment_missing",
    );
  });

  it("[EMO-CTX-PRI-003] rejects an AI reply whose exact run source does not match its trigger", () => {
    const model = modelFixture();
    const mismatched = {
      ...model,
      modelRunSourceBindings: model.modelRunSourceBindings.map((run) => ({
        ...run,
        sourceMessageId: "human-2",
      })),
    };

    expectReconciliationCode(
      () => reconcilePrivateContextAuthority(mismatched),
      "ai_run_source_invalid",
    );
  });

  it("[EMO-CTX-PRI-003] rejects any owner-scoped run binding whose source is outside the read model", () => {
    const model = modelFixture();
    const modelRunSourceBindings = [
      ...model.modelRunSourceBindings,
      {
        ...model.modelRunSourceBindings[0]!,
        runId: "withheld-run-with-cross-scope-source",
        sourceMessageId: "message-outside-owner-scope",
        status: "withheld" as const,
      },
    ];

    expectReconciliationCode(
      () =>
        reconcilePrivateContextAuthority({
          ...model,
          modelRunSourceBindings,
        }),
      "ai_run_source_invalid",
    );
  });

  it("[EMO-CTX-PRI-003] rejects duplicate AI materialization from one model run", () => {
    const model = modelFixture();
    const ai = model.messages.find((message) => message.id === "ai-1")!;
    const duplicate = {
      ...ai,
      id: "ai-duplicate",
      threadSequence: 4,
    };

    expectReconciliationCode(
      () =>
        reconcilePrivateContextAuthority({
          ...model,
          messages: [...model.messages, duplicate],
        }),
      "ai_run_source_invalid",
    );
  });

  it("[EMO-CTX-PRI-001] rejects a skipped human-only trigger ordinal", () => {
    const model = modelFixture();
    const messages = model.messages.map((message) =>
      message.id === "human-2" ? { ...message, triggerOrdinal: 3 } : message,
    );

    expectReconciliationCode(
      () => reconcilePrivateContextAuthority({ ...model, messages }),
      "human_trigger_order_invalid",
    );
  });

  it("[EMO-CTX-PRI-001] rejects human trigger ordinals swapped across canonical physical order", () => {
    const model = modelFixture();
    const messages = model.messages.map((message) => {
      if (message.id === "human-1") return { ...message, triggerOrdinal: 2 };
      if (message.id === "human-2") return { ...message, triggerOrdinal: 1 };
      if (message.id === "ai-1") {
        return { ...message, replyToTriggerOrdinal: 2 };
      }
      return message;
    });

    expectReconciliationCode(
      () => reconcilePrivateContextAuthority({ ...model, messages }),
      "human_trigger_order_invalid",
    );
  });

  it("[EMO-CTX-PRI-001] allows a continuity reset to advance the epoch without replacing the segment", () => {
    const prior = modelFixture();
    const currentSegment = prior.currentSegment;
    const thread = prior.thread;
    const authority = {
      ...prior.authority,
      continuityEpoch: 2,
      lastTriggerOrdinal: 1,
    };
    const currentHuman = {
      ...prior.messages[0]!,
      id: "human-epoch-2",
      threadSequence: 4,
      continuityEpoch: 2,
      triggerOrdinal: 1,
      effectiveFutureUse: {
        eligible: true,
        reason: "eligible" as const,
      },
    };
    const messages = [
      ...prior.messages.map((message) => ({
        ...message,
        effectiveFutureUse: effectivePrivateMessageFutureUse(
          thread,
          authority,
          message,
        ),
      })),
      currentHuman,
    ];

    expect(
      reconcilePrivateContextAuthority({
        ...prior,
        authority,
        currentSegment,
        messages,
      }),
    ).toMatchObject({
      status: "reconciled",
      continuityEpoch: 2,
      lastTriggerOrdinal: 1,
    });
  });

  it("[EMO-CTX-PRI-003] rejects continuity epochs that move backwards in physical message order", () => {
    const prior = modelFixture();
    const authority = {
      ...prior.authority,
      continuityEpoch: 2,
      lastTriggerOrdinal: 1,
    };
    const thread = prior.thread;
    const priorMessages = prior.messages.map((message) => ({
      ...message,
      effectiveFutureUse: effectivePrivateMessageFutureUse(
        thread,
        authority,
        message,
      ),
    }));
    const currentHuman = {
      ...prior.messages[0]!,
      id: "human-epoch-2",
      threadSequence: 4,
      continuityEpoch: 2,
      triggerOrdinal: 1,
      effectiveFutureUse: {
        eligible: true,
        reason: "eligible" as const,
      },
    };
    const regressedAi = {
      ...prior.messages[1]!,
      id: "ai-regressed-epoch",
      threadSequence: 5,
      modelRunId: "run-regressed-epoch",
      effectiveFutureUse: effectivePrivateMessageFutureUse(
        thread,
        authority,
        prior.messages[1]!,
      ),
    };

    expectReconciliationCode(
      () =>
        reconcilePrivateContextAuthority({
          ...prior,
          authority,
          messages: [...priorMessages, currentHuman, regressedAi],
          modelRunSourceBindings: [
            ...prior.modelRunSourceBindings,
            {
              ...prior.modelRunSourceBindings[0]!,
              runId: "run-regressed-epoch",
            },
          ],
        }),
      "message_epoch_order_invalid",
    );
  });

  it("[EMO-CTX-PRI-003] keeps stored legacy authority distinct from effective eligibility", () => {
    const model = modelFixture();
    const ai = model.messages.find((message) => message.id === "ai-1");

    expect(ai).toMatchObject({
      futureModelUseState: "legacy_unknown",
      futureModelUseVersion: 0,
      effectiveFutureUse: {
        eligible: false,
        reason: "future_model_use_not_eligible",
      },
    });
  });
});
