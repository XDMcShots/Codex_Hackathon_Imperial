import { describe, expect, it } from "vitest";

import type { ContextSnapshot } from "@/server/ai/conversation-runtime/contracts/context";
import type { SourceRef } from "@/server/ai/conversation-runtime/contracts/turn";
import {
  assembleConversationContext,
  type ConversationContextAssemblerInput,
  type ConversationInputCountProjection,
} from "@/server/ai/conversation-runtime/conversation-context-assembler";
import {
  planConversationCompaction,
  planEarlierConversationCompaction,
} from "@/server/ai/conversation-runtime/openclaw-compaction-planner";
import {
  personalWireInput,
  sharedWireInput,
} from "../../fixtures/conversation-runtime/wire";

function assemblerInputFromWire(
  wire:
    ReturnType<typeof personalWireInput> | ReturnType<typeof sharedWireInput>,
): ConversationContextAssemblerInput {
  const messages: ContextSnapshot["messages"] = wire.snapshot.messages
    .filter((message) => message.sourceRef !== null)
    .map((message) =>
      message.role === "assistant"
        ? { ...message, speakerId: null, toolCalls: [], toolCallId: null }
        : message,
    );
  const dependencies = [
    ...(wire.snapshot.checkpoint?.sourceRefs ?? []),
    ...messages.map((message) => message.sourceRef!),
  ];
  const scope = {
    ...wire.scope,
    authorityRevisions: {
      ...wire.scope.authorityRevisions,
      profilePolicies: [],
    },
    profileProjections: [],
    dependencyRefs: dependencies,
  };

  return {
    turn: structuredClone(wire.turn),
    scope,
    checkpoint: structuredClone(wire.snapshot.checkpoint),
    messages,
    readStamp: {
      viewDigest: scope.scopeDigest,
      readThroughSeq: wire.turn.readThroughSeq,
    },
    policy: structuredClone(wire.policy),
    profile: structuredClone(wire.profile),
    safetyIdentifier: wire.safetyIdentifier,
    snapshotId: `${wire.snapshot.snapshotId}-assembled`,
    assembledAt: "2026-11-09T13:00:00.000Z",
    budgetProfile: {
      revision: "budget-profile-synthetic-1",
      modelProfileRevision: wire.profile.revision,
      window: 512,
      maxInputTokens: 464,
      outputReserve: wire.profile.maxOutputTokens,
      safetyMargin: 16,
      compactionTriggerTokens: 400,
    },
  };
}

function fakeCount(inputTokens: number) {
  return async (projection: ConversationInputCountProjection) => ({
    status: "counted" as const,
    requestDigest: projection.requestDigest,
    projectionDigest: projection.projectionDigest,
    inputTokens,
    method: "test_fixture" as const,
  });
}

async function assemblePressure(input: ConversationContextAssemblerInput) {
  const result = await assembleConversationContext(input, {
    countInput: fakeCount(401),
  });
  expect(result.status).toBe("needs_compaction");
  if (result.status !== "needs_compaction") {
    throw new Error("Expected the real assembler to report pressure.");
  }
  return result;
}

function retention(keepRecentTokens = 0) {
  return {
    revision: "retention-test-1",
    reserveTokens: 16,
    keepRecentTokens,
  } as const;
}

function longPersonalWireInput(pairCount: number) {
  const wire = personalWireInput();
  const humanTemplate = wire.snapshot.messages.find(
    (message) => message.id === "message-3",
  );
  const assistantTemplate = wire.snapshot.messages.find(
    (message) => message.id === "message-4",
  );
  if (
    humanTemplate?.sourceRef === null ||
    humanTemplate === undefined ||
    assistantTemplate?.sourceRef === null ||
    assistantTemplate === undefined
  ) {
    throw new Error("Expected canonical human and assistant templates.");
  }

  const source = (
    template: SourceRef,
    sourceId: string,
    seq: number,
  ): SourceRef => ({ ...template, sourceId, seq: String(seq) });
  const messages: ContextSnapshot["messages"] = [];
  for (let index = 0; index < pairCount; index += 1) {
    const humanSeq = 3 + index * 2;
    const humanId = `long-human-${index + 1}`;
    const assistantId = `long-assistant-${index + 1}`;
    messages.push(
      {
        ...humanTemplate,
        id: humanId,
        sourceRef: source(humanTemplate.sourceRef, humanId, humanSeq),
        content: `Earlier request ${index + 1} asks for a practical next step.`,
      },
      {
        ...assistantTemplate,
        id: assistantId,
        sourceRef: source(
          assistantTemplate.sourceRef,
          assistantId,
          humanSeq + 1,
        ),
        content: `Earlier answer ${index + 1} gives a concise suggestion.`,
      },
    );
  }
  const triggerSeq = 3 + pairCount * 2;
  const triggerId = "long-current-trigger";
  const afterTriggerId = "long-after-trigger";
  const triggerSource = source(humanTemplate.sourceRef, triggerId, triggerSeq);
  const afterTriggerSource = source(
    assistantTemplate.sourceRef,
    afterTriggerId,
    triggerSeq + 1,
  );
  messages.push(
    {
      ...humanTemplate,
      id: triggerId,
      sourceRef: triggerSource,
      content: "Given that whole history, what should I do next?",
    },
    {
      ...assistantTemplate,
      id: afterTriggerId,
      sourceRef: afterTriggerSource,
      content: "A queued answer after the current trigger.",
    },
  );

  wire.snapshot.messages = messages;
  wire.snapshot.currentTriggerId = triggerId;
  wire.snapshot.readThroughSeq = String(triggerSeq + 1);
  wire.turn.trigger = { ...wire.turn.trigger, source: triggerSource };
  wire.turn.readThroughSeq = String(triggerSeq + 1);
  return wire;
}

describe("OpenClaw compaction planner", () => {
  it("plans a real upstream cut from assembler pressure without losing source identity", async () => {
    const input = assemblerInputFromWire(personalWireInput());
    const assembled = await assemblePressure(input);
    const result = await planConversationCompaction(assembled, retention());

    expect(result.status).toBe("planned");
    if (result.status !== "planned") {
      throw new Error("Expected a source-preserving compaction plan.");
    }
    expect(result.firstKeptEntryId).toBeTruthy();
    expect(result.retainedMessages.at(-1)?.id).toBe(input.messages.at(-1)?.id);
    expect(result.turn.trigger.source).toEqual(input.turn.trigger.source);
    expect(
      result.retainedMessages.filter(
        (message) =>
          message.sourceRef !== null &&
          message.sourceRef.sourceId === input.turn.trigger.source.sourceId,
      ),
    ).toHaveLength(1);
    expect(result.candidate.throughSeq).toBe("4");
    expect(result.candidate.sourceRefs.map((ref) => ref.seq)).toEqual([
      "1",
      "2",
      "3",
      "4",
    ]);
    expect(result.retainedMessages.map((message) => message.id)).toContain(
      "message-6",
    );
  });

  it("rejects changed projected body, speaker, or checkpoint summary with stable entry ids", async () => {
    const assembled = await assemblePressure(
      assemblerInputFromWire(personalWireInput()),
    );
    for (const mutate of [
      (projection: { entries: Array<Record<string, unknown>> }) => {
        const messageEntry = projection.entries.find(
          (entry) => entry.type === "message",
        );
        const message = messageEntry?.message as
          { role: string; content: unknown } | undefined;
        if (message?.role !== "user")
          throw new Error("Expected a human entry.");
        message.content = "changed after validated projection";
      },
      (projection: { entries: Array<Record<string, unknown>> }) => {
        const messageEntry = projection.entries.find(
          (entry) => entry.type === "message",
        );
        const message = messageEntry?.message as
          { role: string; __openclaw?: { senderId: string } } | undefined;
        if (message?.role !== "user" || message.__openclaw === undefined) {
          throw new Error("Expected human sender metadata.");
        }
        message.__openclaw.senderId = "wrong-speaker";
      },
      (projection: { entries: Array<Record<string, unknown>> }) => {
        const checkpoint = projection.entries.find(
          (entry) => entry.type === "compaction",
        );
        if (checkpoint === undefined)
          throw new Error("Expected checkpoint entry.");
        checkpoint.summary = "changed checkpoint summary";
      },
    ]) {
      const changed = structuredClone(assembled);
      const projection = changed.validatedInput
        .sessionProjection as unknown as {
        entries: Array<Record<string, unknown>>;
      };
      mutate(projection);
      await expect(
        planConversationCompaction(changed, retention()),
      ).resolves.toEqual({ status: "blocked", reason: "source_mismatch" });
    }
  });

  it("keeps an excluded checkpoint terminal out of refs and uses the last summarized source seq", async () => {
    const input = assemblerInputFromWire(personalWireInput());
    if (input.checkpoint === null) throw new Error("Expected a checkpoint.");
    input.checkpoint = { ...input.checkpoint, throughSeq: "3" };
    input.messages = input.messages.filter(
      (message) => message.sourceRef?.seq !== "3",
    );
    input.scope.dependencyRefs = [
      ...input.checkpoint.sourceRefs,
      ...input.messages.flatMap((message) =>
        message.sourceRef === null ? [] : [message.sourceRef],
      ),
    ];

    const assembled = await assemblePressure(input);
    const result = await planConversationCompaction(assembled, retention());

    expect(result.status).toBe("planned");
    if (result.status !== "planned") throw new Error("Expected plan.");
    expect(result.candidate.throughSeq).toBe("4");
    expect(result.candidate.sourceRefs.map((ref) => ref.seq)).toEqual([
      "1",
      "2",
      "4",
    ]);
    expect(result.candidate.sourceRefs).not.toContainEqual(
      expect.objectContaining({ seq: "3" }),
    );
  });

  it("preserves Shared speakers and exact large sequence gaps without a checkpoint", async () => {
    const input = assemblerInputFromWire(sharedWireInput());
    const assembled = await assemblePressure(input);
    const result = await planConversationCompaction(assembled, retention());

    expect(result.status).toBe("planned");
    if (result.status !== "planned") throw new Error("Expected plan.");
    expect(result.originalInput.checkpoint).toBeNull();
    expect(result.previousSummary).toBeNull();
    expect(result.candidate.throughSeq).toBe("9007199254740993");
    expect(result.candidate.sourceRefs.map((ref) => ref.seq)).toEqual([
      "9007199254740993",
    ]);
    expect(BigInt(result.candidate.throughSeq)).not.toBe(
      BigInt(result.turn.trigger.source.seq) - 1n,
    );
    expect(result.messagesToSummarize).toMatchObject([
      { role: "user", __openclaw: { senderId: "person-1" } },
    ]);
    expect(result.retainedMessages[0]?.speakerId).toBe("person-2");
    expect(result.retainedMessages.map((message) => message.id)).toContain(
      "shared-message-12",
    );
  });

  it("preserves the real upstream split-turn grouping", async () => {
    const input = assemblerInputFromWire(personalWireInput());
    const assembled = await assemblePressure(input);
    const result = await planConversationCompaction(assembled, retention(28));

    expect(result.status).toBe("planned");
    if (result.status !== "planned") throw new Error("Expected plan.");
    expect(result.isSplitTurn).toBe(true);
    expect(result.messagesToSummarize).toEqual([]);
    expect(result.turnPrefixMessages).toMatchObject([
      { role: "user", __openclaw: { senderId: "person-1" } },
    ]);
    expect(result.candidate.throughSeq).toBe("3");
    expect(result.retainedMessages.map((message) => message.id)).toEqual([
      "message-4",
      "message-trigger",
      "message-6",
    ]);
  });

  it("does not carry an invalidated checkpoint summary into source-changed planning", async () => {
    const input = assemblerInputFromWire(personalWireInput());
    input.checkpoint = null;
    input.scope.dependencyRefs = input.messages.flatMap((message) =>
      message.sourceRef === null ? [] : [message.sourceRef],
    );
    const assembled = await assemblePressure(input);
    const result = await planConversationCompaction(assembled, retention());

    expect(result.status).toBe("planned");
    if (result.status !== "planned") throw new Error("Expected plan.");
    expect(result.previousSummary).toBeNull();
    expect(result.candidate.sourceRefs.map((ref) => ref.seq)).toEqual([
      "3",
      "4",
    ]);
    expect(result.candidate.throughSeq).toBe("4");
  });

  it("reports the core no-op when only the current trigger is available", async () => {
    const input = assemblerInputFromWire(personalWireInput());
    const trigger = input.messages.find(
      (message) => message.id === input.turn.trigger.source.sourceId,
    );
    if (trigger === undefined) throw new Error("Expected the trigger message.");
    input.messages = [trigger];
    input.scope.dependencyRefs = [
      ...(input.checkpoint?.sourceRefs ?? []),
      input.turn.trigger.source,
    ];
    const assembled = await assemblePressure(input);

    await expect(
      planConversationCompaction(assembled, retention()),
    ).resolves.toEqual({
      status: "not_applicable",
      reason: "no_new_prefix",
    });
  });

  it("captures caller data before core loading and rejects invalid retention or cancellation", async () => {
    const assembled = await assemblePressure(
      assemblerInputFromWire(personalWireInput()),
    );
    const mutable = structuredClone(assembled);
    const originalContent =
      mutable.validatedInput.originalInput.messages[0]?.content;
    const pending = planConversationCompaction(mutable, retention());
    const firstMessage = mutable.validatedInput.originalInput.messages[0];
    if (firstMessage === undefined)
      throw new Error("Expected a source message.");
    firstMessage.content = "caller mutation after planner entry";
    const result = await pending;

    expect(result.status).toBe("planned");
    if (result.status !== "planned") throw new Error("Expected plan.");
    expect(result.originalInput.messages[0]?.content).toBe(originalContent);

    for (const invalidRetention of [
      { ...retention(), reserveTokens: 0 },
      { ...retention(), keepRecentTokens: -1 },
      { ...retention(), keepRecentTokens: 1.5 },
    ]) {
      await expect(
        planConversationCompaction(assembled, invalidRetention),
      ).resolves.toEqual({ status: "blocked", reason: "invalid_input" });
    }
    const abortController = new AbortController();
    abortController.abort();
    await expect(
      planConversationCompaction(
        assembled,
        retention(),
        abortController.signal,
      ),
    ).resolves.toEqual({ status: "blocked", reason: "cancelled" });
  });

  it("finds each nearest earlier core cut without changing checkpoint or turn tail", async () => {
    const input = assemblerInputFromWire(longPersonalWireInput(16));
    const expectedRefs = structuredClone(input.scope.dependencyRefs);
    const assembled = await assemblePressure(input);
    const initial = await planConversationCompaction(assembled, retention());
    expect(initial.status).toBe("planned");
    if (initial.status !== "planned") throw new Error("Expected initial plan.");
    expect(expectedRefs.map((ref) => ref.seq)).toEqual(
      Array.from({ length: 36 }, (_, index) => String(index + 1)),
    );
    expect(initial.candidate.throughSeq).toBe("34");

    let current = initial;
    let earlierPlans = 0;
    let reachedNoPrefix = false;
    const expectedEarlierThroughSeqs = Array.from({ length: 31 }, (_, index) =>
      String(33 - index),
    );
    while (earlierPlans <= expectedEarlierThroughSeqs.length) {
      const next = await planEarlierConversationCompaction(assembled, current);
      if (next.status === "not_applicable") {
        expect(next.reason).toBe("no_new_prefix");
        reachedNoPrefix = true;
        break;
      }
      expect(next.status).toBe("planned");
      if (next.status !== "planned") {
        throw new Error("Expected the next earlier source-preserving cut.");
      }

      const expectedThroughSeq = expectedEarlierThroughSeqs[earlierPlans];
      expect(expectedThroughSeq).toBeDefined();
      expect(next.candidate.throughSeq).toBe(expectedThroughSeq);
      expect(next.candidate.sourceRefs).toEqual(
        expectedRefs.slice(0, Number(expectedThroughSeq)),
      );
      expect(next.retention.revision).toBe(current.retention.revision);
      expect(next.retention.reserveTokens).toBe(
        current.retention.reserveTokens,
      );
      expect(next.retention.keepRecentTokens).toBeGreaterThan(
        current.retention.keepRecentTokens,
      );
      expect(next.candidate.sourceRefs.length).toBeLessThan(
        current.candidate.sourceRefs.length,
      );
      expect(BigInt(next.candidate.throughSeq)).toBeLessThan(
        BigInt(current.candidate.throughSeq),
      );
      expect(next.candidate.sourceRefs).toEqual(
        expectedRefs.slice(0, next.candidate.sourceRefs.length),
      );
      expect(next.candidate.sourceRefs.slice(0, 2)).toEqual(
        expectedRefs.slice(0, 2),
      );
      expect(next.candidate.sourceRefs).not.toContainEqual(
        input.turn.trigger.source,
      );
      expect(
        next.retainedMessages.slice(-current.retainedMessages.length),
      ).toEqual(current.retainedMessages);
      expect(
        next.retainedMessages.filter((message) =>
          message.sourceRef === null
            ? false
            : message.sourceRef.sourceId === input.turn.trigger.source.sourceId,
        ),
      ).toHaveLength(1);
      expect(next.previousSummary).toBe(input.checkpoint?.summary ?? null);
      expect(next.retention.revision).toBe("retention-test-1");
      expect(next.retention.reserveTokens).toBe(16);

      const adjacent = await planConversationCompaction(assembled, {
        ...current.retention,
        keepRecentTokens: next.retention.keepRecentTokens - 1,
      });
      expect(adjacent.status).toBe("planned");
      if (adjacent.status !== "planned") {
        throw new Error("Expected the immediately preceding core cut.");
      }
      expect(adjacent.candidate.sourceRefs).toEqual(
        current.candidate.sourceRefs,
      );

      current = next;
      earlierPlans += 1;
    }

    expect(earlierPlans).toBe(expectedEarlierThroughSeqs.length);
    expect(reachedNoPrefix).toBe(true);
  });

  it("rejects a changed prior cut or source binding before searching", async () => {
    const assembled = await assemblePressure(
      assemblerInputFromWire(longPersonalWireInput(8)),
    );
    const initial = await planConversationCompaction(assembled, retention());
    expect(initial.status).toBe("planned");
    if (initial.status !== "planned") throw new Error("Expected initial plan.");

    const changedPlan = structuredClone(initial);
    Object.assign(changedPlan.scopeBinding, { scopeDigest: "c".repeat(64) });
    await expect(
      planEarlierConversationCompaction(assembled, changedPlan),
    ).resolves.toEqual({ status: "blocked", reason: "source_mismatch" });

    const changedSource = structuredClone(assembled);
    Object.assign(changedSource.validatedInput.originalInput.scope, {
      scopeDigest: "d".repeat(64),
    });
    await expect(
      planEarlierConversationCompaction(changedSource, initial),
    ).resolves.toEqual({ status: "blocked", reason: "source_mismatch" });

    const invalidPlan = structuredClone(initial);
    Object.assign(invalidPlan, {
      retention: { ...initial.retention, keepRecentTokens: -1 },
    });
    await expect(
      planEarlierConversationCompaction(assembled, invalidPlan),
    ).resolves.toEqual({ status: "blocked", reason: "invalid_input" });
  });

  it("captures both inputs before awaiting the core and observes cancellation", async () => {
    const assembled = await assemblePressure(
      assemblerInputFromWire(longPersonalWireInput(8)),
    );
    const initial = await planConversationCompaction(assembled, retention());
    expect(initial.status).toBe("planned");
    if (initial.status !== "planned") throw new Error("Expected initial plan.");

    const mutableInput = structuredClone(assembled);
    const mutablePlan = structuredClone(initial);
    const expectedOriginal = structuredClone(initial.originalInput);
    const pending = planEarlierConversationCompaction(
      mutableInput,
      mutablePlan,
    );
    Object.assign(mutableInput.validatedInput.originalInput.messages[0]!, {
      content: "mutated immediately after planner entry",
    });
    Object.assign(mutablePlan.scopeBinding, { scopeDigest: "e".repeat(64) });
    const captured = await pending;
    expect(captured.status).toBe("planned");
    if (captured.status !== "planned") {
      throw new Error("Expected captured inputs to remain usable.");
    }
    expect(captured.originalInput).toEqual(expectedOriginal);

    const abortController = new AbortController();
    const cancelled = planEarlierConversationCompaction(
      assembled,
      initial,
      abortController.signal,
    );
    abortController.abort();
    await expect(cancelled).resolves.toEqual({
      status: "blocked",
      reason: "cancelled",
    });
  });
});
