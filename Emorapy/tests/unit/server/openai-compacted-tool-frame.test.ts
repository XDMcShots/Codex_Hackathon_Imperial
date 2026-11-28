import { describe, expect, it } from "vitest";

import type { ContextSnapshot } from "@/server/ai/conversation-runtime/contracts/context";
import { sourceRefSchema } from "@/server/ai/conversation-runtime/contracts/turn";
import {
  toolResultSchema,
  type ToolResult,
} from "@/server/ai/conversation-runtime/contracts/read-tools";
import type { ConversationRequestInput } from "@/server/ai/conversation-runtime/openai-wire";
import { buildConversationResponseRequest } from "@/server/ai/conversation-runtime/openai-wire";
import { buildConversationInputCountProjection } from "@/server/ai/conversation-runtime/conversation-request-preflight";
import {
  captureCompletedToolFrame,
  createCompactedConversationRequestPreview,
  createInitialConversationRequestPreview,
  type CompletedToolFrame,
  type ProviderRequestPreview,
} from "@/server/ai/conversation-runtime/openai-conversation-replay";

import {
  personalWireInput,
  sharedWireInput,
} from "../../fixtures/conversation-runtime/wire";

type ToolPairFixture = Readonly<{
  callId: string;
  query: string;
  resultText: string;
}>;

const priorObservation = (conversation: ConversationRequestInput) =>
  [
    {
      schemaVersion: "attempt/1",
      operationId: conversation.turn.operationId,
      attemptId: "attempt-frame-prior",
      purpose: "tool_continuation",
      ordinal: 1,
      snapshotId: conversation.snapshot.snapshotId,
      provider: "openai",
      modelProfileRevision: conversation.profile.revision,
      returnedModel: conversation.profile.requestedModel,
      providerRequestId: null,
      httpStatus: 200,
      sendState: "sent",
      outcome: "completed",
      usage: {
        inputTokens: 17,
        cachedInputTokens: null,
        outputTokens: 3,
        reasoningTokens: null,
        totalTokens: 20,
        final: true,
        tokenSemanticsRevision: "openai_responses_tokens/1",
        rateRevision: null,
      },
      observedAt: "2026-11-10T00:00:00.000Z",
    },
  ] satisfies ProviderRequestPreview["priorObservations"];

function createConversationWithCompletedTools(pairCount = 1): Readonly<{
  conversation: ConversationRequestInput;
  pairs: readonly ToolPairFixture[];
}> {
  const base = personalWireInput();
  const dependencyRef = base.snapshot.checkpoint?.sourceRefs[0];
  if (!dependencyRef) throw new Error("Expected the fixture source ref.");
  const pairs = Array.from({ length: pairCount }, (_, index) => ({
    callId: `call_frame_${index + 1}`,
    query: `history query ${index + 1}`,
    resultText: `authorized result ${index + 1}`,
  }));
  const canonicalMessages = base.snapshot.messages.filter(
    (message) => message.sourceRef !== null && message.id !== "message-6",
  );
  const toolMessages: ContextSnapshot["messages"][number][] = [];
  for (const [index, pair] of pairs.entries()) {
    const toolCall = {
      callId: pair.callId,
      operationId: base.turn.operationId,
      attemptId: `attempt-frame-${index + 1}`,
      name: "search_history" as const,
      arguments: { query: pair.query, cursor: null },
      scopeDigest: base.scope.scopeDigest,
    };
    const result = {
      callId: pair.callId,
      status: "ok" as const,
      items: [
        {
          ref: dependencyRef,
          text: pair.resultText,
          isExcerpt: false,
          nextCursor: null,
        },
      ],
      nextCursor: null,
      truncated: false,
      reason: null,
    };
    toolMessages.push(
      {
        id: `native-tool-assistant-${index + 1}`,
        role: "assistant",
        sourceRef: null,
        speakerId: null,
        content: "",
        toolCalls: [toolCall],
        toolCallId: null,
      },
      {
        id: `native-tool-result-${index + 1}`,
        role: "tool",
        sourceRef: null,
        speakerId: null,
        content: JSON.stringify(result),
        toolCalls: [],
        toolCallId: pair.callId,
      },
    );
  }
  return {
    conversation: {
      ...base,
      scope: { ...base.scope, dependencyRefs: [dependencyRef] },
      snapshot: {
        ...base.snapshot,
        messages: [...canonicalMessages, ...toolMessages],
      },
    },
    pairs,
  };
}

type SharedToolFrameFixture = Readonly<{
  conversation: ConversationRequestInput;
  pair: ToolPairFixture;
  sourceRefs: readonly ToolResult["items"][number]["ref"][];
  canonicalResult: ToolResult;
}>;

function createSharedConversationWithCompletedTool(): SharedToolFrameFixture {
  const base = sharedWireInput();
  const humanMessage = base.snapshot.messages.find(
    (message) =>
      message.role === "user" &&
      message.id !== base.turn.trigger.source.sourceId,
  );
  const assistantMessage = base.snapshot.messages.find(
    (message) => message.role === "assistant" && message.sourceRef !== null,
  );
  if (
    humanMessage?.sourceRef === null ||
    humanMessage?.sourceRef === undefined ||
    assistantMessage?.sourceRef === null ||
    assistantMessage?.sourceRef === undefined
  ) {
    throw new Error("Expected two canonical Shared tool source refs.");
  }

  const pair = {
    callId: "call_shared_frame_1",
    query: "compare earlier options",
    resultText: "The earlier options were a short walk and a café.",
  };
  const sourceRefs = [humanMessage.sourceRef, assistantMessage.sourceRef];
  const canonicalResult: ToolResult = {
    callId: pair.callId,
    status: "ok",
    items: sourceRefs.map((ref, index) => ({
      ref,
      text:
        index === 0
          ? "Maya suggested comparing a couple of options."
          : "Emorapy summarized the earlier exchange.",
      isExcerpt: false,
      nextCursor: null,
    })),
    nextCursor: null,
    truncated: false,
    reason: null,
  };
  const toolMessages: ContextSnapshot["messages"] = [
    {
      id: "shared-native-tool-assistant-1",
      role: "assistant",
      sourceRef: null,
      speakerId: null,
      content: "",
      toolCalls: [
        {
          callId: pair.callId,
          operationId: base.turn.operationId,
          attemptId: "attempt-shared-frame-1",
          name: "search_history",
          arguments: { query: pair.query, cursor: null },
          scopeDigest: base.scope.scopeDigest,
        },
      ],
      toolCallId: null,
    },
    {
      id: "shared-native-tool-result-1",
      role: "tool",
      sourceRef: null,
      speakerId: null,
      content: JSON.stringify(canonicalResult),
      toolCalls: [],
      toolCallId: pair.callId,
    },
  ];
  const conversation: ConversationRequestInput = {
    ...base,
    scope: {
      ...base.scope,
      authorityRevisions: {
        ...base.scope.authorityRevisions,
        profilePolicies: [],
      },
      profileProjections: [],
      dependencyRefs: [...sourceRefs],
    },
    snapshot: {
      ...base.snapshot,
      messages: [...base.snapshot.messages, ...toolMessages],
      blocks: { ...base.snapshot.blocks, profiles: [], memories: [] },
    },
    policy: {
      ...base.policy,
      sharedSpeakerProjection: "room_participant_v1",
    },
  };

  return { conversation, pair, sourceRefs, canonicalResult };
}

function canonicalRequestInput(
  conversation: ConversationRequestInput,
): readonly unknown[] {
  const canonicalConversation: ConversationRequestInput = {
    ...conversation,
    snapshot: {
      ...conversation.snapshot,
      messages: conversation.snapshot.messages.filter(
        (message) => message.sourceRef !== null,
      ),
    },
  };
  const request = buildConversationResponseRequest(canonicalConversation);
  if (!Array.isArray(request.input)) {
    throw new Error("Expected canonical input items.");
  }
  return request.input;
}

function createRawPreview(
  conversation: ConversationRequestInput,
  pairs: readonly ToolPairFixture[],
): ProviderRequestPreview {
  const nativeRequest = buildConversationResponseRequest(conversation);
  if (!Array.isArray(nativeRequest.input)) {
    throw new Error("Expected native response input items.");
  }
  const prefix = canonicalRequestInput(conversation);
  const suffix: Record<string, unknown>[] = [
    {
      id: "rs_provider_route_1",
      created_by: "provider_route_reasoning_1",
      type: "reasoning",
      status: "completed",
      summary: [{ type: "summary_text", text: "route-only reasoning" }],
      encrypted_content: "opaque-reasoning-must-not-survive",
    },
  ];
  for (const [index, pair] of pairs.entries()) {
    const nativeResult = nativeRequest.input.find(
      (item) =>
        item.type === "function_call_output" && item.call_id === pair.callId,
    );
    if (!nativeResult || nativeResult.type !== "function_call_output") {
      throw new Error("Expected the native C4 tool output.");
    }
    suffix.push(
      {
        id: `message_provider_route_${index + 1}`,
        created_by: `provider_route_message_${index + 1}`,
        type: "message",
        role: "assistant",
        status: "completed",
        phase: index === 0 ? "commentary" : "final_answer",
        content: [
          {
            type: "output_text",
            text: `Assistant text ${index + 1} stays in order.`,
            annotations: [],
          },
        ],
      },
      {
        id: `fc_provider_route_${index + 1}`,
        created_by: `provider_route_call_${index + 1}`,
        type: "function_call",
        status: "completed",
        call_id: pair.callId,
        name: "search_history",
        arguments: JSON.stringify({ query: pair.query, cursor: null }),
        caller: { type: "direct" },
        namespace: null,
      },
      {
        id: `fco_provider_route_${index + 1}`,
        created_by: `provider_route_output_${index + 1}`,
        type: "function_call_output",
        status: "completed",
        call_id: pair.callId,
        output: nativeResult.output,
        caller: { type: "direct" },
      },
    );
  }
  return {
    schemaVersion: "provider_request_preview/1",
    serializedRequest: JSON.stringify({
      ...nativeRequest,
      input: [...prefix, ...suffix],
      include: ["reasoning.encrypted_content"],
    }),
    priorObservations: priorObservation(conversation),
  };
}

function compactedConversation(
  conversation: ConversationRequestInput,
): ConversationRequestInput {
  const tailSource = conversation.snapshot.messages.find(
    (message) => message.sourceRef?.seq === "3",
  );
  const previousCheckpoint = conversation.snapshot.checkpoint;
  if (!tailSource?.sourceRef || !previousCheckpoint) {
    throw new Error("Expected checkpoint and one retained historical source.");
  }
  return {
    ...conversation,
    scope: { ...conversation.scope, scopeId: "scope-personal-reloaded" },
    snapshot: {
      ...conversation.snapshot,
      snapshotId: "snapshot-personal-after-compaction",
      checkpoint: {
        ...previousCheckpoint,
        id: "checkpoint-after-compaction",
        revision: "5",
        throughSeq: "3",
        summary: "The earlier human source is now covered by this checkpoint.",
        sourceRefs: [...previousCheckpoint.sourceRefs, tailSource.sourceRef],
      },
      messages: conversation.snapshot.messages.filter(
        (message) => message.id !== tailSource.id,
      ),
    },
  };
}

function compactedSharedConversation(
  conversation: ConversationRequestInput,
): ConversationRequestInput {
  const removedMessage = conversation.snapshot.messages.find(
    (message) =>
      message.role === "user" &&
      message.id !== conversation.turn.trigger.source.sourceId,
  );
  if (!removedMessage?.sourceRef) {
    throw new Error("Expected one earlier Shared human message.");
  }
  return {
    ...conversation,
    scope: { ...conversation.scope, scopeId: "scope-shared-frame-reloaded" },
    snapshot: {
      ...conversation.snapshot,
      snapshotId: "snapshot-shared-frame-after-compaction",
      checkpoint: {
        id: "checkpoint-shared-frame-after-compaction",
        revision: "5",
        throughSeq: removedMessage.sourceRef.seq,
        summary: "Maya suggested comparing a couple of options.",
        sourceRefs: [removedMessage.sourceRef],
        quality: "complete",
        gaps: [],
      },
      messages: conversation.snapshot.messages.filter(
        (message) => message.id !== removedMessage.id,
      ),
    },
  };
}

function expectReplayRejected(callback: () => unknown) {
  expect(callback).toThrowError("OpenAI conversation replay is not supported.");
}

describe("compacted completed tool frame", () => {
  it("captures and rebuilds text and completed tools across a shortened canonical prefix", () => {
    const { conversation, pairs } = createConversationWithCompletedTools();
    const preview = createRawPreview(conversation, pairs);
    const originalConversation = structuredClone(conversation);
    const originalPreview = structuredClone(preview);
    const frame = captureCompletedToolFrame(conversation, preview);
    const rebuilt = createCompactedConversationRequestPreview(
      compactedConversation(conversation),
      frame,
    );

    expect(frame).toMatchObject({ schemaVersion: "completed_tool_frame/1" });
    expect(frame.messages).toEqual(
      conversation.snapshot.messages.filter(
        (message) => message.sourceRef === null,
      ),
    );
    expect(frame.providerItems.map(({ type }) => type)).toEqual([
      "message",
      "function_call",
      "function_call_output",
    ]);
    expect(frame.providerItems[0]).toMatchObject({
      role: "assistant",
      phase: "commentary",
      content: [
        {
          type: "output_text",
          text: "Assistant text 1 stays in order.",
          annotations: [],
        },
      ],
    });
    expect(frame.providerItems[1]).toMatchObject({
      type: "function_call",
      call_id: pairs[0]?.callId,
      caller: { type: "direct" },
    });
    expect(frame.providerItems[2]).toMatchObject({
      type: "function_call_output",
      call_id: pairs[0]?.callId,
      caller: { type: "direct" },
    });
    expect(frame.priorObservations).toEqual(preview.priorObservations);
    expect(JSON.stringify(frame)).not.toContain(
      "opaque-reasoning-must-not-survive",
    );
    expect(JSON.stringify(frame)).not.toContain("provider_route_");
    expect(Object.isFrozen(frame)).toBe(true);
    expect(Object.isFrozen(frame.providerItems)).toBe(true);
    const firstFrameItem = frame.providerItems[0];
    if (firstFrameItem?.type !== "message") {
      throw new Error("Expected assistant text as the first provider item.");
    }
    expect(Object.isFrozen(firstFrameItem.content)).toBe(true);

    const rebuiltRequest = JSON.parse(rebuilt.serializedRequest) as {
      input: Record<string, unknown>[];
    };
    const rebuiltMessages = rebuiltRequest.input.filter(
      (item) => item.type === "message",
    );
    const humanMessages = rebuiltMessages.flatMap((item) => {
      if (typeof item.content !== "string") return [];
      const content: unknown = JSON.parse(item.content);
      return typeof content === "object" &&
        content !== null &&
        "kind" in content &&
        content.kind === "human_message"
        ? [content]
        : [];
    });
    expect(
      humanMessages.filter(
        (message) =>
          typeof message === "object" &&
          message !== null &&
          "sourceId" in message &&
          message.sourceId === conversation.turn.trigger.source.sourceId,
      ),
    ).toHaveLength(1);
    expect(rebuilt.serializedRequest).toContain(
      "Assistant text 1 stays in order.",
    );
    expect(rebuilt.serializedRequest).toContain(pairs[0]!.callId);
    expect(rebuilt.serializedRequest).not.toContain("provider_route_");
    expect(rebuilt.serializedRequest).not.toContain(
      "opaque-reasoning-must-not-survive",
    );
    expect(conversation).toEqual(originalConversation);
    expect(preview).toEqual(originalPreview);
  });

  it("captures and rebuilds projected Shared tool outputs against their exact wire bytes", () => {
    const { conversation, pair, sourceRefs, canonicalResult } =
      createSharedConversationWithCompletedTool();
    const preview = createRawPreview(conversation, [pair]);
    const originalToolMessages = conversation.snapshot.messages.filter(
      (message) => message.sourceRef === null,
    );
    const frame = captureCompletedToolFrame(conversation, preview);
    const frameOutput = frame.providerItems.find(
      (item) => item.type === "function_call_output",
    );
    if (frameOutput?.type !== "function_call_output") {
      throw new Error("Expected the captured projected tool output.");
    }

    const projectedResult = JSON.parse(frameOutput.output) as {
      callId: string;
      status: string;
      reason: string | null;
      truncated: boolean;
      nextCursor: string | null;
      items: ReadonlyArray<{
        ref: {
          sourceId: string;
          revision: string;
          author: { kind: "human" | "assistant"; actorId: string | null };
        };
        text: string;
        isExcerpt: boolean;
        nextCursor: string | null;
      }>;
    };
    expect(projectedResult).toEqual({
      ...canonicalResult,
      items: [
        {
          ref: {
            sourceId: sourceRefs[0]!.sourceId,
            revision: sourceRefs[0]!.revision,
            author: { kind: "human", actorId: "participant_a" },
          },
          text: canonicalResult.items[0]!.text,
          isExcerpt: false,
          nextCursor: null,
        },
        {
          ref: {
            sourceId: sourceRefs[1]!.sourceId,
            revision: sourceRefs[1]!.revision,
            author: { kind: "assistant", actorId: null },
          },
          text: canonicalResult.items[1]!.text,
          isExcerpt: false,
          nextCursor: null,
        },
      ],
    });
    expect(frame.messages).toEqual(originalToolMessages);
    expect(JSON.stringify(frame.providerItems)).not.toContain("person-1");
    expect(JSON.stringify(frame.providerItems)).not.toContain("person-2");
    expect(JSON.stringify(frame.providerItems)).not.toContain("threadId");
    expect(JSON.stringify(frame.providerItems)).not.toContain(
      "eligibilityRevision",
    );
    expect(frame.messages.map((message) => message.content)).toContain(
      JSON.stringify(canonicalResult),
    );

    const compacted = compactedSharedConversation(conversation);
    expect(canonicalRequestInput(compacted).length).toBeLessThan(
      canonicalRequestInput(conversation).length,
    );
    const rebuilt = createCompactedConversationRequestPreview(compacted, frame);
    const rebuiltRequest = JSON.parse(rebuilt.serializedRequest) as {
      input: Record<string, unknown>[];
    };
    const rebuiltOutput = rebuiltRequest.input.find(
      (item) =>
        item.type === "function_call_output" && item.call_id === pair.callId,
    );
    expect(rebuiltOutput).toEqual({
      type: "function_call_output",
      call_id: pair.callId,
      output: frameOutput.output,
      status: "completed",
      caller: { type: "direct" },
    });
    expect(
      buildConversationInputCountProjection(rebuilt).request.input,
    ).toEqual(rebuiltRequest.input);

    const rawCanonicalPreview = JSON.parse(preview.serializedRequest) as {
      input: Record<string, unknown>[];
    };
    const rawPreviewOutput = rawCanonicalPreview.input.find(
      (item) =>
        item.type === "function_call_output" && item.call_id === pair.callId,
    );
    if (!rawPreviewOutput) {
      throw new Error("Expected the provider-visible raw output slot.");
    }
    rawPreviewOutput.output = JSON.stringify(canonicalResult);
    expectReplayRejected(() =>
      captureCompletedToolFrame(conversation, {
        ...preview,
        serializedRequest: JSON.stringify(rawCanonicalPreview),
      }),
    );

    const replaceFrameOutput = (output: string): CompletedToolFrame => ({
      ...frame,
      providerItems: frame.providerItems.map((item) =>
        item.type === "function_call_output" ? { ...item, output } : item,
      ),
    });
    const rawCanonicalFrame = replaceFrameOutput(
      JSON.stringify(canonicalResult),
    );
    expectReplayRejected(() =>
      createCompactedConversationRequestPreview(compacted, rawCanonicalFrame),
    );

    const tamperedResult = JSON.parse(frameOutput.output) as {
      items: { text: string }[];
    };
    tamperedResult.items[0]!.text = "tampered projected source text";
    expectReplayRejected(() =>
      createCompactedConversationRequestPreview(
        compacted,
        replaceFrameOutput(JSON.stringify(tamperedResult)),
      ),
    );
  });

  it("retains two complete tool groups through repeated capture", () => {
    const { conversation, pairs } = createConversationWithCompletedTools(2);
    const captured = captureCompletedToolFrame(
      conversation,
      createRawPreview(conversation, pairs),
    );
    const compacted = compactedConversation(conversation);
    const rebuilt = createCompactedConversationRequestPreview(
      compacted,
      captured,
    );
    const recaptured = captureCompletedToolFrame(compacted, rebuilt);

    expect(captured.providerItems.map(({ type }) => type)).toEqual([
      "message",
      "function_call",
      "function_call_output",
      "message",
      "function_call",
      "function_call_output",
    ]);
    expect(recaptured.providerItems).toEqual(captured.providerItems);
    expect(recaptured.messages).toEqual(captured.messages);
    expect(recaptured.priorObservations).toEqual(captured.priorObservations);
  });

  it("retains a no-tools continuation choice through frame rebuild", () => {
    const { conversation, pairs } = createConversationWithCompletedTools(2);
    const autoPreview = createRawPreview(conversation, pairs);
    const request = JSON.parse(autoPreview.serializedRequest) as {
      tool_choice: string;
      tools: unknown[];
      input: Record<string, unknown>[];
    };
    request.tool_choice = "none";
    const finalPreview = {
      ...autoPreview,
      serializedRequest: JSON.stringify(request),
    };

    const frame = captureCompletedToolFrame(conversation, finalPreview);
    expect(frame.requestParameters.tool_choice).toBe("none");
    expect(
      frame.providerItems.filter((item) => item.type === "function_call"),
    ).toHaveLength(2);
    expect(
      frame.providerItems.filter(
        (item) => item.type === "function_call_output",
      ),
    ).toHaveLength(2);

    const rebuilt = createCompactedConversationRequestPreview(
      compactedConversation(conversation),
      frame,
    );
    const rebuiltRequest = JSON.parse(rebuilt.serializedRequest) as {
      tool_choice: string;
      tools: unknown[];
    };
    expect(rebuiltRequest.tool_choice).toBe("none");
    expect(rebuiltRequest.tools).toEqual(request.tools);
    expect(
      buildConversationInputCountProjection(rebuilt).request.tool_choice,
    ).toBe("none");

    const recaptured = captureCompletedToolFrame(
      compactedConversation(conversation),
      rebuilt,
    );
    expect(recaptured.requestParameters.tool_choice).toBe("none");
    expect(recaptured.providerItems).toEqual(frame.providerItems);
  });

  it("only tightens an auto frame to none when rebuilding", () => {
    const { conversation, pairs } = createConversationWithCompletedTools(2);
    const frame = captureCompletedToolFrame(
      conversation,
      createRawPreview(conversation, pairs),
    );

    const rebuilt = createCompactedConversationRequestPreview(
      compactedConversation(conversation),
      frame,
      "none",
    );
    const request = JSON.parse(rebuilt.serializedRequest) as {
      tool_choice: string;
      tools: unknown[];
      input: Record<string, unknown>[];
    };

    expect(request.tool_choice).toBe("none");
    expect(request.tools).toEqual(
      JSON.parse(createRawPreview(conversation, pairs).serializedRequest).tools,
    );
    expect(
      request.input.filter((item) => item.type === "function_call"),
    ).toHaveLength(2);
    expect(
      request.input.filter((item) => item.type === "function_call_output"),
    ).toHaveLength(2);
  });

  it("rejects a no-tools choice without a completed call and output", () => {
    const { conversation, pairs } = createConversationWithCompletedTools();
    const preview = createRawPreview(conversation, pairs);
    const request = JSON.parse(preview.serializedRequest) as {
      tool_choice: string;
      input: Record<string, unknown>[];
    };
    request.tool_choice = "none";
    request.input = request.input.filter(
      (item) => item.type !== "function_call_output",
    );

    expectReplayRejected(() =>
      captureCompletedToolFrame(conversation, {
        ...preview,
        serializedRequest: JSON.stringify(request),
      }),
    );
  });

  it("accepts a refreshed snapshot and scope id when the context authority is unchanged", () => {
    const { conversation, pairs } = createConversationWithCompletedTools();
    const frame = captureCompletedToolFrame(
      conversation,
      createRawPreview(conversation, pairs),
    );
    const refreshed = compactedConversation(conversation);

    expect(refreshed.snapshot.snapshotId).not.toBe(
      conversation.snapshot.snapshotId,
    );
    expect(refreshed.scope.scopeId).not.toBe(conversation.scope.scopeId);
    expect(() =>
      createCompactedConversationRequestPreview(refreshed, frame),
    ).not.toThrow();
  });

  it.each([
    "changed request parameters",
    "changed native call",
    "changed native tool output",
    "orphaned native call",
    "unknown provider item",
    "first prefix item has changed role",
    "first prefix item has an unknown field",
  ])("rejects %s without relaxing ordinary replay", (variant) => {
    const { conversation, pairs } = createConversationWithCompletedTools();
    const preview = createRawPreview(conversation, pairs);

    if (
      variant === "unknown provider item" ||
      variant === "first prefix item has changed role" ||
      variant === "first prefix item has an unknown field"
    ) {
      const request = JSON.parse(preview.serializedRequest) as {
        input: Record<string, unknown>[];
      };
      if (variant === "unknown provider item") {
        request.input.push({ type: "unknown_provider_item", secret: "hidden" });
      } else {
        const first = request.input[0];
        if (!first) throw new Error("Expected the runtime context input.");
        if (variant === "first prefix item has changed role") {
          first.role = "developer";
        } else {
          first.unexpected = "hidden";
        }
      }
      const malformedPreview = {
        ...preview,
        serializedRequest: JSON.stringify(request),
      };
      expectReplayRejected(() =>
        captureCompletedToolFrame(conversation, malformedPreview),
      );
      return;
    }

    const frame = captureCompletedToolFrame(conversation, preview);
    let candidate = compactedConversation(conversation);
    if (variant === "changed request parameters") {
      candidate = {
        ...candidate,
        policy: {
          ...candidate.policy,
          instructions: `${candidate.policy.instructions} Changed.`,
        },
      };
    } else if (variant === "changed native call") {
      candidate = {
        ...candidate,
        snapshot: {
          ...candidate.snapshot,
          messages: candidate.snapshot.messages.map((message) =>
            message.role === "assistant" && message.sourceRef === null
              ? {
                  ...message,
                  toolCalls: message.toolCalls.map((call) => ({
                    ...call,
                    arguments: { query: "changed query", cursor: null },
                  })),
                }
              : message,
          ),
        },
      };
    } else if (variant === "changed native tool output") {
      candidate = {
        ...candidate,
        snapshot: {
          ...candidate.snapshot,
          messages: candidate.snapshot.messages.map((message) => {
            if (message.role !== "tool") return message;
            const result = JSON.parse(message.content) as {
              items: { text: string }[];
            };
            const firstItem = result.items[0];
            if (!firstItem) return message;
            firstItem.text = "changed output";
            return { ...message, content: JSON.stringify(result) };
          }),
        },
      };
    } else {
      candidate = {
        ...candidate,
        snapshot: {
          ...candidate.snapshot,
          messages: candidate.snapshot.messages.filter(
            (message) => message.role !== "tool",
          ),
        },
      };
    }

    expectReplayRejected(() =>
      createCompactedConversationRequestPreview(candidate, frame),
    );
  });

  it("rejects tool groups reordered from call/result order to calls-before-results", () => {
    const { conversation, pairs } = createConversationWithCompletedTools(2);
    const preview = createRawPreview(conversation, pairs);
    const request = JSON.parse(preview.serializedRequest) as {
      input: Record<string, unknown>[];
    };
    const prefixLength = canonicalRequestInput(conversation).length;
    const prefix = request.input.slice(0, prefixLength);
    const reasoning = request.input[prefixLength];
    const firstAssistant = request.input[prefixLength + 1];
    const firstCall = request.input[prefixLength + 2];
    const firstOutput = request.input[prefixLength + 3];
    const secondAssistant = request.input[prefixLength + 4];
    const secondCall = request.input[prefixLength + 5];
    const secondOutput = request.input[prefixLength + 6];
    if (
      !reasoning ||
      !firstAssistant ||
      !firstCall ||
      !firstOutput ||
      !secondAssistant ||
      !secondCall ||
      !secondOutput
    ) {
      throw new Error("Expected two complete tool groups in the preview.");
    }
    const reorderedPreview = {
      ...preview,
      serializedRequest: JSON.stringify({
        ...request,
        input: [
          ...prefix,
          reasoning,
          firstAssistant,
          firstCall,
          secondAssistant,
          secondCall,
          firstOutput,
          secondOutput,
        ],
      }),
    };

    expectReplayRejected(() =>
      captureCompletedToolFrame(conversation, reorderedPreview),
    );
  });

  it("rejects a foreign tool-result reference and preserves the original first preview", () => {
    const { conversation, pairs } = createConversationWithCompletedTools();
    const foreignReferenceConversation: ConversationRequestInput = {
      ...conversation,
      snapshot: {
        ...conversation.snapshot,
        messages: conversation.snapshot.messages.map((message) => {
          if (message.role !== "tool") return message;
          const result = JSON.parse(message.content) as {
            items: { ref: Record<string, unknown> }[];
          };
          const item = result.items[0];
          if (!item) return message;
          item.ref = { ...item.ref, sourceId: "foreign-source" };
          return { ...message, content: JSON.stringify(result) };
        }),
      },
    };
    const preview = createRawPreview(foreignReferenceConversation, pairs);
    expectReplayRejected(() =>
      captureCompletedToolFrame(foreignReferenceConversation, preview),
    );

    const nativeRequest = buildConversationResponseRequest(conversation);
    const initial = createInitialConversationRequestPreview(nativeRequest);
    expect(JSON.parse(initial.serializedRequest)).toEqual({
      ...nativeRequest,
      include: ["reasoning.encrypted_content"],
    });
    expect(initial.priorObservations).toEqual([]);
  });

  it("rejects rebinding a completed frame to another thread and scope", () => {
    const { conversation, pairs } = createConversationWithCompletedTools();
    const frame = captureCompletedToolFrame(
      conversation,
      createRawPreview(conversation, pairs),
    );
    const otherThreadId = `${conversation.turn.threadId}-other`;
    const otherOperationId = `${conversation.turn.operationId}-other`;
    const otherScopeDigest = "f".repeat(64);
    const replaceThread = <Ref extends { threadId: string }>(ref: Ref) => ({
      ...ref,
      threadId: otherThreadId,
    });
    const replaceToolResult = (content: string): string => {
      const result = toolResultSchema.parse(JSON.parse(content));
      return JSON.stringify({
        ...result,
        items: result.items.map((item) => ({
          ...item,
          ref: replaceThread(item.ref),
        })),
      });
    };
    const rebound: ConversationRequestInput = {
      ...conversation,
      turn: {
        ...conversation.turn,
        operationId: otherOperationId,
        operationKey: `${conversation.turn.operationKey}-other`,
        requestDigest: "e".repeat(64),
        threadId: otherThreadId,
        trigger: {
          ...conversation.turn.trigger,
          source: replaceThread(conversation.turn.trigger.source),
        },
      },
      scope: {
        ...conversation.scope,
        scopeId: `${conversation.scope.scopeId}-other`,
        threadId: otherThreadId,
        scopeDigest: otherScopeDigest,
        dependencyRefs: conversation.scope.dependencyRefs.map(replaceThread),
      },
      snapshot: {
        ...conversation.snapshot,
        operationId: otherOperationId,
        threadId: otherThreadId,
        scopeDigest: otherScopeDigest,
        checkpoint: conversation.snapshot.checkpoint
          ? {
              ...conversation.snapshot.checkpoint,
              sourceRefs:
                conversation.snapshot.checkpoint.sourceRefs.map(replaceThread),
            }
          : null,
        messages: conversation.snapshot.messages.map((message) => ({
          ...message,
          sourceRef:
            message.sourceRef === null
              ? null
              : replaceThread(message.sourceRef),
          toolCalls: message.toolCalls.map((call) => ({
            ...call,
            operationId: otherOperationId,
            scopeDigest: otherScopeDigest,
          })),
          ...(message.role === "tool"
            ? {
                content: replaceToolResult(message.content),
              }
            : {}),
        })),
        dependencies: sourceRefSchema
          .array()
          .parse(conversation.snapshot.dependencies)
          .map(replaceThread),
      },
    };

    expect(() => buildConversationResponseRequest(rebound)).not.toThrow();
    expectReplayRejected(() =>
      createCompactedConversationRequestPreview(rebound, frame),
    );
  });
});
