import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";

import {
  contextSnapshotSchema,
  type ContextSnapshot,
  type SharedCaseMemoryProjection,
} from "@/server/ai/conversation-runtime/contracts/context";
import type { CaseBrief } from "@/server/ai/conversation-runtime/contracts/case";
import { toolResultSchema } from "@/server/ai/conversation-runtime/contracts/read-tools";
import type { ConversationRequestInput } from "@/server/ai/conversation-runtime/openai-wire";
import type { PrivateMemoryProjection } from "@/server/ai/conversation-runtime/contracts/context";
import {
  assembleConversationContext,
  prepareConversationContinuation,
  type ConversationContextCountInput,
  type ConversationContextCountResult,
  type ConversationContextAssemblerInput,
  type ConversationInputCountProjection,
} from "@/server/ai/conversation-runtime/conversation-context-assembler";
import { buildConversationInputCountProjection } from "@/server/ai/conversation-runtime/conversation-request-preflight";
import {
  captureCompletedToolFrame,
  createCompactedConversationRequestPreview,
  createInitialConversationRequestPreview,
  type CompletedToolFrame,
} from "@/server/ai/conversation-runtime/openai-conversation-replay";
import { buildConversationResponseRequest } from "@/server/ai/conversation-runtime/openai-wire";
import {
  personalWireInput,
  sharedWireInput,
} from "../../fixtures/conversation-runtime/wire";
import { caseBriefFor } from "../../fixtures/conversation-runtime/case";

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

function fakeCount(tokens: number): ConversationContextCountInput {
  return async (projection) => ({
    status: "counted",
    requestDigest: projection.requestDigest,
    projectionDigest: projection.projectionDigest,
    inputTokens: tokens,
    method: "test_fixture",
  });
}

function privateMemoryProjection(
  id: string,
  ownerId: string,
  exactText = "Fictional approved memory for the owner.",
): PrivateMemoryProjection {
  return {
    schemaVersion: "private_memory/1",
    id,
    version: 2,
    ownerId,
    purpose: "future_private_support",
    claimType: "observation",
    exactText,
    contentHash: createHash("sha256").update(exactText, "utf8").digest("hex"),
    sharingPolicyRef: "private_memory_owner_only_v1",
    status: "owner_approved",
  };
}

function sharedCaseMemoryProjection(
  itemId: string,
  relationshipId: string,
  authorUserId: string,
  exactText: string,
): SharedCaseMemoryProjection {
  return {
    schemaVersion: "shared_case_memory/1",
    itemId,
    itemVersion: 987_654_321,
    approvalReceiptId: `approval-receipt-${itemId}`,
    caseId: "case-approved-perspectives-1",
    relationshipId,
    authorUserId,
    expiresAt: "2026-12-01T00:00:00.000Z",
    exactText,
    contentHash: createHash("sha256").update(exactText, "utf8").digest("hex"),
    purpose: "repair_conversation",
  };
}

function makeWrongCount(
  makeResult: (projection: ConversationInputCountProjection) => unknown,
): ConversationContextCountInput {
  return async (projection) =>
    makeResult(projection) as unknown as ConversationContextCountResult;
}

function conversationFromAssemblerInput(
  input: ConversationContextAssemblerInput,
  messages: ContextSnapshot["messages"] = input.messages,
  checkpoint: ContextSnapshot["checkpoint"] = input.checkpoint,
): ConversationRequestInput {
  const snapshot = contextSnapshotSchema.parse({
    schemaVersion: "context/1",
    snapshotId: input.snapshotId,
    operationId: input.turn.operationId,
    threadId: input.turn.threadId,
    epoch: input.turn.epoch,
    scopeDigest: input.scope.scopeDigest,
    readThroughSeq: input.turn.readThroughSeq,
    policy: {
      revision: input.policy.revision,
      mode: input.policy.mode,
      instructionsRef: input.policy.instructionsRef,
    },
    checkpoint: structuredClone(checkpoint),
    messages: structuredClone(messages),
    currentTriggerId: input.turn.trigger.source.sourceId,
    blocks: {
      profiles: structuredClone(input.scope.profileProjections),
      caseBrief: null,
      memories: structuredClone(input.scope.memoryProjections ?? []),
      ...(input.scope.sharedCaseMemory === undefined
        ? {}
        : {
            sharedCaseMemory: structuredClone(input.scope.sharedCaseMemory),
          }),
    },
    budget: {
      modelProfileRevision: input.profile.revision,
      inputEstimate: 0,
      outputReserve: input.budgetProfile.outputReserve,
      safetyMargin: input.budgetProfile.safetyMargin,
      window: input.budgetProfile.window,
      estimateMethod: "serialization_draft",
      segments: [],
    },
    availability: "complete",
    gaps: [],
    dependencies: structuredClone(input.scope.dependencyRefs),
    manifestDigest: "0".repeat(64),
  });
  return {
    turn: structuredClone(input.turn),
    scope: structuredClone(input.scope),
    snapshot,
    policy: structuredClone(input.policy),
    profile: structuredClone(input.profile),
    safetyIdentifier: input.safetyIdentifier,
  };
}

function createCompletedToolFrameForInput(
  input: ConversationContextAssemblerInput,
  assistantText: string,
  toolResultText: string,
): Readonly<{
  frame: CompletedToolFrame;
  nativeToolMessages: ContextSnapshot["messages"];
}> {
  const sourceRef = input.scope.dependencyRefs.find(
    (ref) => ref.author.kind === "human",
  );
  if (sourceRef === undefined) throw new Error("Expected a human source ref.");
  const callId = "call_assembler_frame_1";
  const result = toolResultSchema.parse({
    callId,
    status: "ok",
    items: [
      {
        ref: sourceRef,
        text: toolResultText,
        isExcerpt: false,
        nextCursor: null,
      },
    ],
    nextCursor: null,
    truncated: false,
    reason: null,
  });
  const nativeToolMessages: ContextSnapshot["messages"] = [
    {
      id: "assembler-frame-assistant-call",
      role: "assistant",
      sourceRef: null,
      speakerId: null,
      content: "",
      toolCalls: [
        {
          callId,
          operationId: input.turn.operationId,
          attemptId: "attempt_assembler_frame_1",
          name: "search_history",
          arguments: { query: "fixture history", cursor: null },
          scopeDigest: input.scope.scopeDigest,
        },
      ],
      toolCallId: null,
    },
    {
      id: "assembler-frame-tool-result",
      role: "tool",
      sourceRef: null,
      speakerId: null,
      content: JSON.stringify(result),
      toolCalls: [],
      toolCallId: callId,
    },
  ];
  const canonicalConversation = conversationFromAssemblerInput(input);
  const canonicalRequest = buildConversationResponseRequest(
    canonicalConversation,
  );
  if (!Array.isArray(canonicalRequest.input)) {
    throw new Error("Expected canonical Responses input items.");
  }
  const conversationWithTools = conversationFromAssemblerInput(input, [
    ...input.messages,
    ...nativeToolMessages,
  ]);
  const nativeRequest = buildConversationResponseRequest(conversationWithTools);
  const preview = createInitialConversationRequestPreview(nativeRequest);
  const request: unknown = JSON.parse(preview.serializedRequest);
  if (
    typeof request !== "object" ||
    request === null ||
    !("input" in request) ||
    !Array.isArray(request.input)
  ) {
    throw new Error("Expected serialized Responses input items.");
  }
  const inputItems = request.input;
  inputItems.splice(canonicalRequest.input.length, 0, {
    id: "rs_assembler_frame_text",
    created_by: "route_assembler_frame_text",
    type: "message",
    role: "assistant",
    status: "completed",
    phase: "commentary",
    content: [{ type: "output_text", text: assistantText, annotations: [] }],
  });
  const frame = captureCompletedToolFrame(conversationWithTools, {
    ...preview,
    serializedRequest: JSON.stringify(request),
  });
  return { frame, nativeToolMessages };
}

function utf8ByteCountInput(
  measurements: number[] = [],
): ConversationContextCountInput {
  return async (projection) => {
    const inputTokens = utf8RequestByteCount(projection);
    measurements.push(inputTokens);
    return {
      status: "counted",
      requestDigest: projection.requestDigest,
      projectionDigest: projection.projectionDigest,
      inputTokens,
      method: "test_fixture",
    };
  };
}

function utf8RequestByteCount(
  projection: ConversationInputCountProjection,
): number {
  return new TextEncoder().encode(JSON.stringify(projection.request))
    .byteLength;
}

function setAssemblerInputCapacity(
  input: ConversationContextAssemblerInput,
  maxInputTokens: number,
): void {
  input.budgetProfile = {
    ...input.budgetProfile,
    window:
      maxInputTokens +
      input.budgetProfile.outputReserve +
      input.budgetProfile.safetyMargin,
    maxInputTokens,
    compactionTriggerTokens: maxInputTokens,
  };
}

function manifestDigestFor(
  input: ConversationContextAssemblerInput,
  snapshot: ContextSnapshot,
  count: Readonly<{
    requestDigest: string;
    projectionDigest: string;
  }>,
): string {
  const manifest = {
    schemaVersion: "ecr_context_assembler_manifest/1",
    snapshot: {
      schemaVersion: snapshot.schemaVersion,
      snapshotId: snapshot.snapshotId,
      operationId: snapshot.operationId,
      threadId: snapshot.threadId,
      epoch: snapshot.epoch,
      scopeDigest: snapshot.scopeDigest,
      readThroughSeq: snapshot.readThroughSeq,
      policy: snapshot.policy,
      checkpoint: snapshot.checkpoint,
      messages: snapshot.messages,
      currentTriggerId: snapshot.currentTriggerId,
      blocks: snapshot.blocks,
      budget: snapshot.budget,
      availability: snapshot.availability,
      gaps: snapshot.gaps,
      dependencies: snapshot.dependencies,
    },
    readStamp: input.readStamp,
    budgetProfile: input.budgetProfile,
    requestDigest: count.requestDigest,
    projectionDigest: count.projectionDigest,
  };
  return createHash("sha256")
    .update(JSON.stringify(manifest), "utf8")
    .digest("hex");
}

function withoutContinuationRefresh(snapshot: ContextSnapshot) {
  const { snapshotId, budget, manifestDigest, ...protectedFields } = snapshot;
  void snapshotId;
  void budget;
  void manifestDigest;
  return protectedFields;
}

describe("conversation context assembler", () => {
  it("counts the complete completed-tool frame while keeping the summary session canonical", async () => {
    const canonicalInput = assemblerInputFromWire(personalWireInput());
    setAssemblerInputCapacity(canonicalInput, 100_000);
    const canonicalMeasurements: number[] = [];
    const canonicalResult = await assembleConversationContext(canonicalInput, {
      countInput: utf8ByteCountInput(canonicalMeasurements),
    });
    expect(canonicalResult.status).toBe("ready");
    if (canonicalResult.status !== "ready") {
      throw new Error("Expected the canonical request to fit.");
    }
    const canonicalByteCount = canonicalResult.countEvidence.inputTokens;
    expect(canonicalMeasurements).toEqual([canonicalByteCount]);

    const assistantText = `Provider assistant text before its tool call ${"ordinary-word ".repeat(400)}`;
    const toolResultText = `Authorized source result ${"historical detail ".repeat(400)}`;
    const { frame, nativeToolMessages } = createCompletedToolFrameForInput(
      canonicalInput,
      assistantText,
      toolResultText,
    );
    const frameInput = {
      ...structuredClone(canonicalInput),
      completedToolFrame: frame,
    };
    setAssemblerInputCapacity(frameInput, canonicalByteCount + 1);

    const frameMeasurements: number[] = [];
    const result = await assembleConversationContext(frameInput, {
      countInput: utf8ByteCountInput(frameMeasurements),
    });

    expect(result.status).toBe("needs_compaction");
    if (result.status !== "needs_compaction") {
      throw new Error("Expected the complete tool frame to exceed capacity.");
    }
    expect(frameMeasurements).toEqual([
      result.validatedInput.countEvidence.inputTokens,
    ]);
    expect(result.pressure.exceedsHardInputLimit).toBe(true);
    expect(result.validatedInput.countEvidence.inputTokens).toBeGreaterThan(
      canonicalByteCount + 1,
    );
    expect(result.validatedInput.countEvidence.method).toBe("test_fixture");
    expect(result.validatedInput.countProjection.request).toEqual(
      buildConversationInputCountProjection(result.validatedInput.actualPreview)
        .request,
    );
    const serializedCountRequest = JSON.stringify(
      result.validatedInput.countProjection.request,
    );
    expect(serializedCountRequest).toContain(assistantText);
    expect(serializedCountRequest).toContain(toolResultText);
    expect(serializedCountRequest).toContain(
      canonicalInput.turn.trigger.source.sourceId,
    );
    expect(result.validatedInput.originalInput.messages).toEqual(
      canonicalInput.messages,
    );
    expect(result.validatedInput.originalInput.completedToolFrame).toEqual(
      frame,
    );
    expect(result.validatedInput.sessionProjection.entries).toHaveLength(
      canonicalInput.messages.length + 1,
    );
    const serializedSession = JSON.stringify(
      result.validatedInput.sessionProjection,
    );
    expect(serializedSession).not.toContain(assistantText);
    expect(serializedSession).not.toContain(toolResultText);
    expect(serializedSession).not.toContain("call_assembler_frame_1");
    expect(serializedSession).not.toContain(
      nativeToolMessages[0]?.id ?? "missing-frame-message",
    );
  });

  it("becomes ready when a legal checkpoint removes canonical prefix pressure", async () => {
    const input = assemblerInputFromWire(personalWireInput());
    const summarizedMessageIndex = input.messages.findIndex(
      (message) =>
        message.role === "user" &&
        message.id !== input.turn.trigger.source.sourceId,
    );
    const summarizedMessage = input.messages[summarizedMessageIndex];
    if (
      summarizedMessage === undefined ||
      summarizedMessage.sourceRef === null
    ) {
      throw new Error("Expected a canonical history message to summarize.");
    }
    summarizedMessage.content = `Long canonical history ${"support detail ".repeat(1_200)}`;
    const assistantText = "Checking the authorized source before replying.";
    const toolResultText = "A short authorized source excerpt.";
    const { frame, nativeToolMessages } = createCompletedToolFrameForInput(
      input,
      assistantText,
      toolResultText,
    );
    const existingSourceRefs = input.checkpoint?.sourceRefs ?? [];
    const checkpointThroughSeq = summarizedMessage.sourceRef.seq;
    const compactedInput = {
      ...structuredClone(input),
      checkpoint: {
        id: "checkpoint-assembler-frame-shortened-prefix",
        revision: String(BigInt(input.checkpoint?.revision ?? "0") + 1n),
        throughSeq: checkpointThroughSeq,
        summary: "The earlier canonical history was summarized.",
        sourceRefs: [...existingSourceRefs, summarizedMessage.sourceRef],
        quality: "complete" as const,
        gaps: [],
      },
      messages: input.messages.filter(
        (_, index) => index !== summarizedMessageIndex,
      ),
      completedToolFrame: frame,
    };
    const compactedConversation = conversationFromAssemblerInput(
      compactedInput,
      [...compactedInput.messages, ...nativeToolMessages],
      compactedInput.checkpoint,
    );
    const compactedPreview = createCompactedConversationRequestPreview(
      compactedConversation,
      frame,
    );
    const compactedProjection =
      buildConversationInputCountProjection(compactedPreview);
    const compactedByteCount = utf8RequestByteCount(compactedProjection);
    const beforeCompactionInput = {
      ...structuredClone(input),
      completedToolFrame: frame,
    };
    setAssemblerInputCapacity(beforeCompactionInput, compactedByteCount);
    setAssemblerInputCapacity(compactedInput, compactedByteCount);

    const beforeMeasurements: number[] = [];
    const beforeCompaction = await assembleConversationContext(
      beforeCompactionInput,
      { countInput: utf8ByteCountInput(beforeMeasurements) },
    );
    expect(beforeCompaction.status).toBe("needs_compaction");
    if (beforeCompaction.status !== "needs_compaction") {
      throw new Error("Expected the long canonical prefix to exceed capacity.");
    }
    expect(beforeMeasurements[0]).toBeGreaterThan(compactedByteCount);

    const compactedMeasurements: number[] = [];
    const result = await assembleConversationContext(compactedInput, {
      countInput: utf8ByteCountInput(compactedMeasurements),
    });
    expect(result.status).toBe("ready");
    if (result.status !== "ready") {
      throw new Error("Expected the shortened canonical prefix to fit.");
    }
    expect(compactedMeasurements).toEqual([compactedByteCount]);
    expect(result.snapshot.checkpoint?.throughSeq).toBe(checkpointThroughSeq);
    expect(result.snapshot.messages).toEqual([
      ...compactedInput.messages,
      ...nativeToolMessages,
    ]);
    expect(result.snapshot.messages).not.toContainEqual(
      expect.objectContaining({
        id: summarizedMessage.id,
        content: summarizedMessage.content,
      }),
    );
    const finalRequest = JSON.stringify(result.countProjection.request);
    expect(finalRequest).toContain(assistantText);
    expect(finalRequest).toContain(toolResultText);
    expect(finalRequest).toContain(input.turn.trigger.source.sourceId);
    expect(finalRequest).not.toContain(summarizedMessage.content);
    expect(result.actualPreview.serializedRequest).toBe(
      compactedPreview.serializedRequest,
    );
  });

  it("rejects a mismatched completed-tool frame before counting", async () => {
    const input = assemblerInputFromWire(personalWireInput());
    const { frame } = createCompletedToolFrameForInput(
      input,
      "A provider note before the tool call.",
      "A valid source result.",
    );
    const badFrame: CompletedToolFrame = {
      ...frame,
      requestParameters: {
        ...frame.requestParameters,
        model: "unbound-model",
      },
    };
    const inputWithBadFrame = {
      ...input,
      completedToolFrame: badFrame,
    };
    const countInput = vi.fn(fakeCount(128));

    const result = await assembleConversationContext(inputWithBadFrame, {
      countInput,
    });

    expect(result).toEqual({ status: "blocked", reason: "projection_failed" });
    expect(countInput).not.toHaveBeenCalled();
  });

  it("builds a ready Personal C3 and binds final wire to the fake count projection", async () => {
    const input = assemblerInputFromWire(personalWireInput());
    const originalMessages = structuredClone(input.messages);
    const counted: ConversationInputCountProjection[] = [];
    const countInput = vi.fn(
      async (projection: ConversationInputCountProjection) => {
        expect(Object.isFrozen(projection)).toBe(true);
        expect(Object.isFrozen(projection.request)).toBe(true);
        expect(Object.isFrozen(projection.request.input)).toBe(true);
        counted.push(projection);
        return {
          status: "counted" as const,
          requestDigest: projection.requestDigest,
          projectionDigest: projection.projectionDigest,
          inputTokens: 128,
          method: "test_fixture" as const,
        };
      },
    );

    const resultPromise = assembleConversationContext(input, { countInput });
    input.messages[0]!.content = "caller mutation after assembly began";
    const result = await resultPromise;

    expect(result.status).toBe("ready");
    if (result.status !== "ready") throw new Error("Expected ready context.");
    expect(countInput).toHaveBeenCalledTimes(1);
    expect(counted).toHaveLength(1);
    expect(result.countProjection).toEqual(counted[0]);
    expect(result.snapshot.checkpoint?.summary).toBe(input.checkpoint?.summary);
    expect(result.snapshot.messages).toEqual(originalMessages);
    expect(result.snapshot.currentTriggerId).toBe(
      input.turn.trigger.source.sourceId,
    );
    expect(result.snapshot.blocks).toEqual({
      profiles: [],
      caseBrief: null,
      memories: [],
    });
    expect(result.snapshot.budget).toMatchObject({
      modelProfileRevision: input.profile.revision,
      inputEstimate: 128,
      outputReserve: input.profile.maxOutputTokens,
      safetyMargin: 16,
      window: 512,
      estimateMethod: "test_fixture",
      segments: [{ name: "complete_model_input", tokens: 128 }],
    });
    expect(result.conversation.snapshot).toEqual(result.snapshot);
    expect(result.countEvidence).toEqual({
      requestDigest: result.countProjection.requestDigest,
      projectionDigest: result.countProjection.projectionDigest,
      inputTokens: 128,
      method: "test_fixture",
    });
    expect(result.snapshot.manifestDigest).toBe(
      manifestDigestFor(input, result.snapshot, result.countEvidence),
    );
    const finalProjection = buildConversationInputCountProjection(
      result.actualPreview,
    );
    expect(finalProjection.requestDigest).toBe(counted[0]?.requestDigest);
    expect(finalProjection.projectionDigest).toBe(counted[0]?.projectionDigest);
    expect(result.actualPreview.serializedRequest).toContain(
      "reasoning.encrypted_content",
    );
    expect(result.countProjection.request.instructions).toBe(
      input.policy.instructions,
    );
    expect(result.countProjection.request.tools).toHaveLength(2);
    expect(JSON.stringify(result.countProjection.request.input)).toContain(
      input.checkpoint?.summary,
    );
    expect(JSON.stringify(result.countProjection.request.input)).toContain(
      input.turn.trigger.source.sourceId,
    );
    const checkpointSummary =
      originalMessages.length > 0
        ? personalWireInput().snapshot.checkpoint?.summary
        : null;
    expect(checkpointSummary).not.toBeNull();
    expect(
      JSON.stringify(result.countProjection.request.input).split(
        checkpointSummary!,
      ).length - 1,
    ).toBe(1);
    const request = JSON.parse(result.actualPreview.serializedRequest) as {
      input: Array<{ content?: unknown }>;
    };
    const messageFrames = request.input.flatMap((item) => {
      if (typeof item.content !== "string") return [];
      try {
        const parsed: unknown = JSON.parse(item.content);
        return typeof parsed === "object" && parsed !== null
          ? [parsed as Record<string, unknown>]
          : [];
      } catch {
        return [];
      }
    });
    expect(
      messageFrames.filter(
        (frame) =>
          frame.kind === "human_message" &&
          frame.sourceId === result.snapshot.currentTriggerId,
      ),
    ).toHaveLength(1);
    expect(JSON.stringify(result.countProjection.request)).not.toContain(
      "inputEstimate",
    );
    expect(JSON.stringify(result.countProjection.request.input)).toContain(
      "runtime_context",
    );
  });

  it("projects a typed Personal Memory unchanged into the snapshot and count request", async () => {
    const input = assemblerInputFromWire(personalWireInput());
    const actorId = input.turn.actorId;
    if (actorId === null) throw new Error("Expected a Personal actor.");
    const memory = privateMemoryProjection("memory-assembler-1", actorId);
    input.scope.memoryProjections = [memory];
    const countInput = vi.fn(fakeCount(128));

    const result = await assembleConversationContext(input, { countInput });

    expect(result.status).toBe("ready");
    if (result.status !== "ready") throw new Error("Expected ready context.");
    expect(countInput).toHaveBeenCalledTimes(1);
    expect(result.snapshot.blocks.memories).toEqual([memory]);
    expect(result.snapshot.blocks.memories).toEqual(
      result.conversation.scope.memoryProjections,
    );
    const countItems = result.countProjection.request.input as unknown as Array<
      Record<string, unknown>
    >;
    const countEnvelope = JSON.parse(String(countItems[0]?.content)) as {
      blocks: { memories: unknown[] };
    };
    expect(countEnvelope.blocks.memories).toEqual([memory]);
  });

  it("projects approved Shared Case Memory consistently through reply, compaction, count, and continuation", async () => {
    const input = assemblerInputFromWire(sharedWireInput());
    const relationshipId = input.scope.relationshipId;
    if (relationshipId === null) {
      throw new Error("Expected a Shared relationship.");
    }
    const firstMemory = sharedCaseMemoryProjection(
      "shared-case-memory-1",
      relationshipId,
      "person-1",
      "A fictional approved perspective from participant A.",
    );
    const secondMemory = sharedCaseMemoryProjection(
      "shared-case-memory-2",
      relationshipId,
      "person-2",
      "A fictional approved perspective from participant B.",
    );
    const memories = [firstMemory, secondMemory];
    input.scope.sharedCaseMemory = memories;
    input.policy = {
      ...input.policy,
      sharedSpeakerProjection: "room_participant_v1",
      sharedCaseMemoryProjection: "case_approved_perspectives_v1",
    };
    const expectedModelMemory = [
      {
        speakerId: "participant_a",
        purpose: "repair_conversation",
        text: firstMemory.exactText,
      },
      {
        speakerId: "participant_b",
        purpose: "repair_conversation",
        text: secondMemory.exactText,
      },
    ];

    const initial = await assembleConversationContext(input, {
      countInput: fakeCount(128),
    });
    expect(initial.status).toBe("ready");
    if (initial.status !== "ready") {
      throw new Error("Expected the Shared context to be ready.");
    }
    expect(initial.snapshot.scopeDigest).toBe(input.scope.scopeDigest);
    expect(initial.snapshot.blocks.sharedCaseMemory).toEqual(memories);
    expect(initial.conversation.scope.sharedCaseMemory).toEqual(memories);
    expect(initial.snapshot.manifestDigest).toBe(
      manifestDigestFor(input, initial.snapshot, initial.countEvidence),
    );

    const initialCountItems = initial.countProjection.request
      .input as unknown as Array<Record<string, unknown>>;
    const initialCountEnvelope = JSON.parse(
      String(initialCountItems[0]?.content),
    ) as { scopeDigest: string; blocks: { sharedCaseMemory: unknown[] } };
    expect(initialCountEnvelope.scopeDigest).toBe(input.scope.scopeDigest);
    expect(initialCountEnvelope.blocks.sharedCaseMemory).toEqual(
      expectedModelMemory,
    );
    expect(initial.countProjection.request.input).toEqual(
      buildConversationInputCountProjection(initial.actualPreview).request
        .input,
    );
    for (const proof of [
      firstMemory.itemId,
      String(firstMemory.itemVersion),
      firstMemory.approvalReceiptId,
      firstMemory.caseId,
      firstMemory.relationshipId,
      firstMemory.authorUserId,
      firstMemory.expiresAt,
      firstMemory.contentHash,
      secondMemory.itemId,
      String(secondMemory.itemVersion),
      secondMemory.approvalReceiptId,
      secondMemory.caseId,
      secondMemory.relationshipId,
      secondMemory.authorUserId,
      secondMemory.expiresAt,
      secondMemory.contentHash,
    ]) {
      expect(initial.actualPreview.serializedRequest).not.toContain(proof);
    }

    const { frame } = createCompletedToolFrameForInput(
      input,
      "A fictional assistant tool-call frame.",
      "A fictional scoped tool result.",
    );
    const compacted = await assembleConversationContext(
      { ...input, completedToolFrame: frame },
      { countInput: fakeCount(160) },
    );
    expect(compacted.status).toBe("ready");
    if (compacted.status !== "ready") {
      throw new Error("Expected the compacted Shared context to be ready.");
    }
    expect(compacted.snapshot.blocks.sharedCaseMemory).toEqual(memories);
    const compactedItems = compacted.countProjection.request
      .input as unknown as Array<Record<string, unknown>>;
    const compactedEnvelope = JSON.parse(
      String(compactedItems[0]?.content),
    ) as { blocks: { sharedCaseMemory: unknown[] } };
    expect(compactedEnvelope.blocks.sharedCaseMemory).toEqual(
      expectedModelMemory,
    );

    const continued = await prepareConversationContinuation(
      {
        proposal: compacted.snapshot,
        preview: compacted.actualPreview,
        readStamp: {
          viewDigest: compacted.snapshot.scopeDigest,
          readThroughSeq: compacted.snapshot.readThroughSeq,
        },
        budgetProfile: input.budgetProfile,
        profile: input.profile,
        snapshotId: "shared-memory-continuation-snapshot",
      },
      { countInput: fakeCount(192) },
    );
    expect(continued.status).toBe("ready");
    if (continued.status !== "ready") {
      throw new Error("Expected the Shared continuation to be ready.");
    }
    expect(continued.snapshot.blocks.sharedCaseMemory).toEqual(memories);
    expect(withoutContinuationRefresh(continued.snapshot)).toEqual(
      withoutContinuationRefresh(compacted.snapshot),
    );
    const continuedItems = continued.countProjection.request
      .input as unknown as Array<Record<string, unknown>>;
    const continuedEnvelope = JSON.parse(
      String(continuedItems[0]?.content),
    ) as { blocks: { sharedCaseMemory: unknown[] } };
    expect(continuedEnvelope.blocks.sharedCaseMemory).toEqual(
      expectedModelMemory,
    );
  });

  it.each([
    [
      "other owner",
      (memory: PrivateMemoryProjection, actorId: string) => ({
        ...memory,
        ownerId: actorId === "person-1" ? "person-2" : "person-1",
      }),
    ],
    [
      "wrong content hash",
      (memory: PrivateMemoryProjection) => ({
        ...memory,
        contentHash: "0".repeat(64),
      }),
    ],
  ] as const)(
    "rejects Personal Memory with %s before counting",
    async (_name, alter) => {
      const input = assemblerInputFromWire(personalWireInput());
      const actorId = input.turn.actorId;
      if (actorId === null) throw new Error("Expected a Personal actor.");
      input.scope.memoryProjections = [
        alter(
          privateMemoryProjection("memory-assembler-invalid", actorId),
          actorId,
        ),
      ];
      const countInput = vi.fn(fakeCount(128));

      const result = await assembleConversationContext(input, { countInput });

      expect(result).toEqual({ status: "blocked", reason: "invalid_input" });
      expect(countInput).not.toHaveBeenCalled();
    },
  );

  it("rejects Shared Memory and duplicate ids before counting", async () => {
    const shared = assemblerInputFromWire(sharedWireInput());
    const sharedOwner = shared.turn.actorId;
    if (sharedOwner === null) throw new Error("Expected a Shared actor.");
    shared.scope.memoryProjections = [
      privateMemoryProjection("memory-shared-invalid", sharedOwner),
    ];
    const sharedCount = vi.fn(fakeCount(96));
    const sharedResult = await assembleConversationContext(shared, {
      countInput: sharedCount,
    });
    expect(sharedResult).toEqual({
      status: "blocked",
      reason: "invalid_input",
    });
    expect(sharedCount).not.toHaveBeenCalled();

    const unmarkedCaseMemory = assemblerInputFromWire(sharedWireInput());
    const relationshipId = unmarkedCaseMemory.scope.relationshipId;
    if (relationshipId === null) {
      throw new Error("Expected a Shared relationship.");
    }
    unmarkedCaseMemory.scope.sharedCaseMemory = [
      sharedCaseMemoryProjection(
        "shared-case-memory-unmarked",
        relationshipId,
        unmarkedCaseMemory.turn.actorId,
        "A fictional approved perspective.",
      ),
    ];
    const unmarkedCaseMemoryCount = vi.fn(fakeCount(96));
    const unmarkedCaseMemoryResult = await assembleConversationContext(
      unmarkedCaseMemory,
      { countInput: unmarkedCaseMemoryCount },
    );
    expect(unmarkedCaseMemoryResult).toEqual({
      status: "blocked",
      reason: "invalid_input",
    });
    expect(unmarkedCaseMemoryCount).not.toHaveBeenCalled();

    const personal = assemblerInputFromWire(personalWireInput());
    const ownerId = personal.turn.actorId;
    if (ownerId === null) throw new Error("Expected a Personal actor.");
    const duplicate = privateMemoryProjection("memory-duplicate", ownerId);
    personal.scope.memoryProjections = [
      duplicate,
      { ...duplicate, version: 3 },
    ];
    const duplicateCount = vi.fn(fakeCount(128));
    const duplicateResult = await assembleConversationContext(personal, {
      countInput: duplicateCount,
    });
    expect(duplicateResult).toEqual({
      status: "blocked",
      reason: "invalid_input",
    });
    expect(duplicateCount).not.toHaveBeenCalled();
  });

  it("preserves both Shared speakers and legal sequence gaps", async () => {
    const input = assemblerInputFromWire(sharedWireInput());
    const countInput = vi.fn(
      async (projection: ConversationInputCountProjection) => ({
        status: "counted" as const,
        requestDigest: projection.requestDigest,
        projectionDigest: projection.projectionDigest,
        inputTokens: 96,
        method: "test_fixture" as const,
      }),
    );

    const result = await assembleConversationContext(input, { countInput });

    expect(result.status).toBe("ready");
    if (result.status !== "ready") throw new Error("Expected ready context.");
    expect(result.snapshot.checkpoint).toBeNull();
    expect(
      result.snapshot.messages
        .filter((message) => message.role === "user")
        .map((message) => message.speakerId),
    ).toEqual(["person-1", "person-2"]);
    expect(
      result.snapshot.messages.flatMap((message) =>
        message.sourceRef === null ? [] : [message.sourceRef.seq],
      ),
    ).toEqual(["9007199254740993", "9007199254740995", "9007199254740996"]);
    expect(result.snapshot.blocks).toEqual({
      profiles: [],
      caseBrief: null,
      memories: [],
    });
    const request = JSON.parse(result.actualPreview.serializedRequest) as {
      input: Array<{ content?: unknown }>;
    };
    const contextContent = request.input.find(
      (item) => typeof item.content === "string",
    )?.content;
    if (typeof contextContent !== "string") {
      throw new Error("Expected the serialized runtime context envelope.");
    }
    const contextEnvelope = JSON.parse(contextContent) as {
      blocks: { caseBrief: unknown };
    };
    expect(contextEnvelope.blocks.caseBrief).toBeNull();
  });

  it("assembles one evidence-backed Shared CaseBrief for its snapshot and count/reply inputs", async () => {
    const wire = sharedWireInput();
    const input = assemblerInputFromWire(wire);
    input.policy = {
      ...input.policy,
      sharedSpeakerProjection: "room_participant_v1",
      sharedCaseBriefProjection: "case_brief_room_participants_v1",
    };
    const firstHuman = input.messages.find(
      (message) => message.role === "user" && message.speakerId === "person-1",
    );
    const secondHuman = input.messages.find(
      (message) => message.role === "user" && message.speakerId === "person-2",
    );
    const firstRef = firstHuman?.sourceRef;
    const secondRef = secondHuman?.sourceRef;
    if (
      firstHuman === undefined ||
      firstRef === null ||
      firstRef === undefined ||
      secondHuman === undefined ||
      secondRef === null ||
      secondRef === undefined
    ) {
      throw new Error("Expected two Room participant source references.");
    }

    const fixtureBrief = caseBriefFor({
      ...wire,
      scope: { ...wire.scope, dependencyRefs: input.scope.dependencyRefs },
      policy: input.policy,
    });
    const fixtureIssue = fixtureBrief.issues[0];
    if (fixtureIssue === undefined) {
      throw new Error("Expected the typed Shared CaseBrief fixture.");
    }
    const fixtureHypothesis = fixtureIssue.hypotheses[0];
    if (fixtureHypothesis === undefined) {
      throw new Error("Expected the sourced CaseBrief hypothesis fixture.");
    }
    const caseBrief: CaseBrief = {
      ...fixtureBrief,
      issues: [
        {
          ...fixtureIssue,
          sourceRefs: [firstRef, secondRef],
          perspectives: [
            {
              actorId: "person-1",
              statement: "Quiet seating matters to me.",
              sourceRefs: [firstRef],
            },
            {
              actorId: "person-2",
              statement: "Room to move matters to me.",
              sourceRefs: [secondRef],
            },
          ],
          hypotheses: [
            ...fixtureIssue.hypotheses.map((hypothesis) => ({
              ...hypothesis,
              sourceRefs: [firstRef, secondRef],
            })),
            {
              id: "hypothesis-without-evidence",
              statement: "An ungrounded possibility.",
              uncertainty: "tentative",
              sourceRefs: [],
            },
          ],
        },
      ],
    };
    const inputWithBrief = Object.assign(input, { caseBrief });
    const countInput = vi.fn(fakeCount(128));

    const result = await assembleConversationContext(inputWithBrief, {
      countInput,
    });

    expect(result.status).toBe("ready");
    if (result.status !== "ready") {
      throw new Error("Expected the Shared CaseBrief context to be ready.");
    }
    expect(countInput).toHaveBeenCalledTimes(1);
    expect(result.snapshot.blocks.caseBrief).toEqual(caseBrief);
    expect(result.snapshot.manifestDigest).toBe(
      manifestDigestFor(inputWithBrief, result.snapshot, result.countEvidence),
    );

    const reply = buildConversationResponseRequest({
      turn: input.turn,
      scope: input.scope,
      snapshot: result.snapshot,
      policy: input.policy,
      profile: input.profile,
      safetyIdentifier: input.safetyIdentifier,
    });
    expect(result.countProjection.request.input).toEqual(reply.input);
    expect(result.countProjection.request.input).toEqual(
      buildConversationInputCountProjection(result.actualPreview).request.input,
    );
    const countItems = result.countProjection.request.input as unknown as Array<
      Record<string, unknown>
    >;
    const countEnvelope = JSON.parse(String(countItems[0]?.content)) as {
      blocks: {
        caseBrief: {
          revision: string;
          issues: Array<{
            perspectives: Array<{ speakerId: string; text: string }>;
            hypotheses: Array<{
              id: string;
              statement: string;
              uncertainty: string;
              sourceRefs: Array<{ sourceId: string; revision: string }>;
            }>;
          }>;
        };
      };
    };
    expect(countEnvelope.blocks.caseBrief.revision).toBe(caseBrief.revision);
    expect(
      countEnvelope.blocks.caseBrief.issues[0]?.perspectives,
    ).toMatchObject([
      { speakerId: "participant_a", text: "Quiet seating matters to me." },
      { speakerId: "participant_b", text: "Room to move matters to me." },
    ]);
    expect(countEnvelope.blocks.caseBrief.issues[0]?.hypotheses).toEqual([
      {
        id: fixtureHypothesis.id,
        statement: fixtureHypothesis.statement,
        uncertainty: fixtureHypothesis.uncertainty,
        sourceRefs: [firstRef, secondRef].map((sourceRef) => ({
          sourceId: sourceRef.sourceId,
          revision: sourceRef.revision,
        })),
      },
    ]);

    const withoutCaseCapability = assemblerInputFromWire(wire);
    withoutCaseCapability.policy = {
      ...withoutCaseCapability.policy,
      sharedSpeakerProjection: "room_participant_v1",
    };
    const unmarkedInput = Object.assign(withoutCaseCapability, { caseBrief });
    const unmarkedCount = vi.fn(fakeCount(128));
    const unmarkedResult = await assembleConversationContext(unmarkedInput, {
      countInput: unmarkedCount,
    });
    expect(unmarkedResult).toEqual({
      status: "blocked",
      reason: "invalid_input",
    });
    expect(unmarkedCount).not.toHaveBeenCalled();
  });

  it("rejects missing, duplicate, wrong-version, wrong-speaker, and tool sources before counting", async () => {
    const base = assemblerInputFromWire(personalWireInput());
    const assistantIndex = base.messages.findIndex(
      (message) => message.role === "assistant",
    );
    const assistant = base.messages[assistantIndex];
    if (assistant === undefined || assistant.role !== "assistant") {
      throw new Error("Expected a canonical assistant source.");
    }
    const first = base.messages[0];
    if (
      first === undefined ||
      first.role !== "user" ||
      first.sourceRef === null
    ) {
      throw new Error("Expected a canonical human source.");
    }
    const invalidCases: Array<{
      name: string;
      mutate: (input: ConversationContextAssemblerInput) => void;
    }> = [
      {
        name: "missing trigger source",
        mutate(input) {
          input.messages = input.messages.filter(
            (message) => message.id !== input.turn.trigger.source.sourceId,
          );
        },
      },
      {
        name: "duplicate source",
        mutate(input) {
          input.messages.splice(1, 0, structuredClone(input.messages[0]!));
        },
      },
      {
        name: "changed source revision",
        mutate(input) {
          const message = input.messages[0]!;
          if (message.sourceRef === null)
            throw new Error("Expected source ref.");
          input.messages[0] = {
            ...message,
            sourceRef: { ...message.sourceRef, revision: "77" },
          };
        },
      },
      {
        name: "wrong human speaker",
        mutate(input) {
          const message = input.messages[0]!;
          input.messages[0] = { ...message, speakerId: "not-a-participant" };
        },
      },
      {
        name: "tool continuation artifact",
        mutate(input) {
          const message = input.messages[assistantIndex]!;
          if (message.role !== "assistant")
            throw new Error("Expected assistant.");
          input.messages[assistantIndex] = {
            ...message,
            toolCalls: [
              {
                callId: "call-out-of-scope",
                operationId: input.turn.operationId,
                attemptId: "attempt-out-of-scope",
                name: "read_source",
                arguments: {
                  sourceId: "source-out-of-scope",
                  revision: null,
                  cursor: null,
                },
                scopeDigest: input.scope.scopeDigest,
              },
            ],
          };
        },
      },
    ];

    for (const scenario of invalidCases) {
      const input = structuredClone(base);
      scenario.mutate(input);
      const countInput = vi.fn(fakeCount(128));
      const result = await assembleConversationContext(input, { countInput });
      expect(result, scenario.name).toEqual({
        status: "blocked",
        reason: "invalid_input",
      });
      expect(countInput, scenario.name).not.toHaveBeenCalled();
    }
  });

  it("accepts validated Profiles and blocks invalid model budgets before counting", async () => {
    const source = sharedWireInput();
    const profileInput = assemblerInputFromWire(source);
    profileInput.scope.profileProjections = structuredClone(
      source.scope.profileProjections,
    );
    profileInput.scope.authorityRevisions.profilePolicies = structuredClone(
      source.scope.authorityRevisions.profilePolicies,
    );
    const profileCount = vi.fn(fakeCount(100));
    const profileResult = await assembleConversationContext(profileInput, {
      countInput: profileCount,
    });
    expect(profileResult.status).toBe("ready");
    expect(profileCount).toHaveBeenCalledTimes(1);
    if (profileResult.status === "ready") {
      expect(profileResult.conversation.snapshot.blocks.profiles).toEqual(
        source.scope.profileProjections,
      );
    }

    const invalidProfile = assemblerInputFromWire(personalWireInput());
    invalidProfile.profile.maxOutputTokens = 0;
    const invalidCount = vi.fn(fakeCount(100));
    const invalidResult = await assembleConversationContext(invalidProfile, {
      countInput: invalidCount,
    });
    expect(invalidResult).toEqual({
      status: "blocked",
      reason: "invalid_input",
    });
    expect(invalidCount).not.toHaveBeenCalled();

    const policyInput = assemblerInputFromWire(sharedWireInput());
    policyInput.scope.authorityRevisions.profilePolicies = structuredClone(
      sharedWireInput().scope.authorityRevisions.profilePolicies,
    );
    const policyCount = vi.fn(fakeCount(100));
    const policyResult = await assembleConversationContext(policyInput, {
      countInput: policyCount,
    });
    expect(policyResult).toEqual({
      status: "blocked",
      reason: "invalid_input",
    });
    expect(policyCount).not.toHaveBeenCalled();
  });

  it("reports independent soft, hard, and window pressure without truncating the input", async () => {
    const scenarios = [
      {
        name: "soft threshold only",
        maxInputTokens: 500,
        compactionTriggerTokens: 400,
        inputTokens: 401,
        expected: {
          exceedsSoftThreshold: true,
          exceedsHardInputLimit: false,
          exceedsWindow: false,
        },
      },
      {
        name: "hard input limit",
        maxInputTokens: 400,
        compactionTriggerTokens: 300,
        inputTokens: 401,
        expected: {
          exceedsSoftThreshold: true,
          exceedsHardInputLimit: true,
          exceedsWindow: false,
        },
      },
      {
        name: "window pressure with an independent larger hard limit",
        maxInputTokens: 500,
        compactionTriggerTokens: 400,
        inputTokens: 480,
        expected: {
          exceedsSoftThreshold: true,
          exceedsHardInputLimit: false,
          exceedsWindow: true,
        },
      },
    ] as const;

    for (const scenario of scenarios) {
      const input = assemblerInputFromWire(personalWireInput());
      input.budgetProfile.maxInputTokens = scenario.maxInputTokens;
      input.budgetProfile.compactionTriggerTokens =
        scenario.compactionTriggerTokens;
      const result = await assembleConversationContext(input, {
        countInput: fakeCount(scenario.inputTokens),
      });
      expect(result.status, scenario.name).toBe("needs_compaction");
      if (result.status !== "needs_compaction") {
        throw new Error(`Expected pressure result for ${scenario.name}.`);
      }
      expect(result.pressure, scenario.name).toMatchObject(scenario.expected);
      expect(result).not.toHaveProperty("snapshot");
      expect(Object.isFrozen(result.validatedInput)).toBe(true);
    }

    const equalAtAllLimits = assemblerInputFromWire(personalWireInput());
    equalAtAllLimits.budgetProfile.maxInputTokens = 464;
    equalAtAllLimits.budgetProfile.compactionTriggerTokens = 464;
    const equalResult = await assembleConversationContext(equalAtAllLimits, {
      countInput: fakeCount(464),
    });
    expect(equalResult.status).toBe("ready");

    const oversized = assemblerInputFromWire(personalWireInput());
    const fullTriggerText = `large-source-body-${"x".repeat(8_000)}`;
    const triggerMessage = oversized.messages.find(
      (message) => message.id === oversized.turn.trigger.source.sourceId,
    );
    if (triggerMessage === undefined)
      throw new Error("Expected trigger message.");
    triggerMessage.content = fullTriggerText;
    const oversizedResult = await assembleConversationContext(oversized, {
      countInput: fakeCount(600),
    });
    expect(oversizedResult.status).toBe("needs_compaction");
    if (oversizedResult.status !== "needs_compaction") {
      throw new Error("Expected oversized input pressure result.");
    }
    expect(
      oversizedResult.validatedInput.originalInput.messages,
    ).toContainEqual(
      expect.objectContaining({
        id: oversized.turn.trigger.source.sourceId,
        content: fullTriggerText,
      }),
    );
    expect(
      oversizedResult.validatedInput.actualPreview.serializedRequest,
    ).toContain(fullTriggerText);
  });

  it("fails closed for unavailable, throwing, and malformed count results", async () => {
    const unavailable = await assembleConversationContext(
      assemblerInputFromWire(personalWireInput()),
      { countInput: async () => ({ status: "unavailable" }) },
    );
    expect(unavailable).toEqual({
      status: "blocked",
      reason: "count_unavailable",
    });

    const thrown = await assembleConversationContext(
      assemblerInputFromWire(personalWireInput()),
      {
        countInput: async () => {
          throw new Error("private counter failure details");
        },
      },
    );
    expect(thrown).toEqual({
      status: "blocked",
      reason: "count_unavailable",
    });

    const malformedCases = [
      {
        name: "wrong request digest",
        result: (projection: ConversationInputCountProjection) => ({
          status: "counted",
          requestDigest: "0".repeat(64),
          projectionDigest: projection.projectionDigest,
          inputTokens: 128,
          method: "test_fixture",
        }),
      },
      {
        name: "wrong projection digest",
        result: (projection: ConversationInputCountProjection) => ({
          status: "counted",
          requestDigest: projection.requestDigest,
          projectionDigest: "0".repeat(64),
          inputTokens: 128,
          method: "test_fixture",
        }),
      },
      {
        name: "negative count",
        result: (projection: ConversationInputCountProjection) => ({
          status: "counted",
          requestDigest: projection.requestDigest,
          projectionDigest: projection.projectionDigest,
          inputTokens: -1,
          method: "test_fixture",
        }),
      },
      {
        name: "fractional count",
        result: (projection: ConversationInputCountProjection) => ({
          status: "counted",
          requestDigest: projection.requestDigest,
          projectionDigest: projection.projectionDigest,
          inputTokens: 1.5,
          method: "test_fixture",
        }),
      },
      {
        name: "non-finite count",
        result: (projection: ConversationInputCountProjection) => ({
          status: "counted",
          requestDigest: projection.requestDigest,
          projectionDigest: projection.projectionDigest,
          inputTokens: Number.NaN,
          method: "test_fixture",
        }),
      },
      {
        name: "unsupported method",
        result: (projection: ConversationInputCountProjection) => ({
          status: "counted",
          requestDigest: projection.requestDigest,
          projectionDigest: projection.projectionDigest,
          inputTokens: 128,
          method: "unknown_method",
        }),
      },
    ] as const;

    for (const scenario of malformedCases) {
      const result = await assembleConversationContext(
        assemblerInputFromWire(personalWireInput()),
        {
          countInput: makeWrongCount(scenario.result),
        },
      );
      expect(result, scenario.name).toEqual({
        status: "blocked",
        reason: "invalid_count",
      });
    }
  });

  it("cancels when the captured counter completes after abort", async () => {
    const controller = new AbortController();
    const result = await assembleConversationContext(
      assemblerInputFromWire(personalWireInput()),
      {
        signal: controller.signal,
        countInput: async (projection) => {
          controller.abort();
          return {
            status: "counted",
            requestDigest: projection.requestDigest,
            projectionDigest: projection.projectionDigest,
            inputTokens: 128,
            method: "test_fixture",
          };
        },
      },
    );
    expect(result).toEqual({ status: "blocked", reason: "cancelled" });
  });

  it("rejects invalid continuation budgets and a mismatched read stamp before counting", async () => {
    const initial = await assembleConversationContext(
      assemblerInputFromWire(personalWireInput()),
      { countInput: fakeCount(128) },
    );
    if (initial.status !== "ready") {
      throw new Error("Expected the initial context to be ready.");
    }

    const baseInput = {
      proposal: initial.snapshot,
      preview: initial.actualPreview,
      readStamp: {
        viewDigest: initial.snapshot.scopeDigest,
        readThroughSeq: initial.snapshot.readThroughSeq,
      },
      budgetProfile: assemblerInputFromWire(personalWireInput()).budgetProfile,
      profile: personalWireInput().profile,
    } as const;
    const profile = baseInput.profile;
    const baseBudget = baseInput.budgetProfile;
    const invalidBudgets = [
      {
        name: "output reserve below the model profile ceiling",
        budgetProfile: {
          ...baseBudget,
          outputReserve: profile.maxOutputTokens - 1,
        },
      },
      {
        name: "window smaller than output and safety reserves",
        budgetProfile: {
          ...baseBudget,
          safetyMargin: baseBudget.window,
        },
      },
      {
        name: "compaction trigger above the hard input limit",
        budgetProfile: {
          ...baseBudget,
          maxInputTokens: baseBudget.compactionTriggerTokens - 1,
        },
      },
      {
        name: "compaction trigger above available input",
        budgetProfile: {
          ...baseBudget,
          maxInputTokens: baseBudget.maxInputTokens + 1,
          compactionTriggerTokens: baseBudget.maxInputTokens + 1,
        },
      },
    ] as const;

    for (const scenario of invalidBudgets) {
      const countInput = vi.fn<ConversationContextCountInput>(fakeCount(128));
      const result = await prepareConversationContinuation(
        {
          ...baseInput,
          budgetProfile: scenario.budgetProfile,
          snapshotId: `continuation-${scenario.name}`,
        },
        { countInput },
      );
      expect(result, scenario.name).toEqual({
        status: "blocked",
        reason: "invalid_input",
      });
      expect(countInput, scenario.name).not.toHaveBeenCalled();
    }

    for (const readStamp of [
      { ...baseInput.readStamp, viewDigest: "f".repeat(64) },
      { ...baseInput.readStamp, readThroughSeq: "0" },
    ]) {
      const countInput = vi.fn<ConversationContextCountInput>(fakeCount(128));
      const result = await prepareConversationContinuation(
        {
          ...baseInput,
          readStamp,
          snapshotId: `continuation-stale-stamp-${readStamp.readThroughSeq}`,
        },
        { countInput },
      );
      expect(result).toEqual({ status: "blocked", reason: "invalid_input" });
      expect(countInput).not.toHaveBeenCalled();
    }
  });

  it("recounts replayed input and refreshes only continuation protection fields", async () => {
    const assemblerInput = assemblerInputFromWire(personalWireInput());
    const initial = await assembleConversationContext(assemblerInput, {
      countInput: fakeCount(128),
    });
    if (initial.status !== "ready") {
      throw new Error("Expected the initial context to be ready.");
    }

    const countInput = vi.fn<ConversationContextCountInput>(
      async (projection) => ({
        status: "counted",
        requestDigest: projection.requestDigest,
        projectionDigest: projection.projectionDigest,
        inputTokens: 192,
        method: "test_fixture",
      }),
    );
    const readStamp = {
      viewDigest: initial.snapshot.scopeDigest,
      readThroughSeq: initial.snapshot.readThroughSeq,
    };
    const result = await prepareConversationContinuation(
      {
        proposal: initial.snapshot,
        preview: initial.actualPreview,
        readStamp,
        budgetProfile: assemblerInput.budgetProfile,
        profile: assemblerInput.profile,
        snapshotId: "continuation-refreshed-snapshot",
      },
      { countInput },
    );

    expect(result.status).toBe("ready");
    if (result.status !== "ready") {
      throw new Error("Expected the continuation to be ready.");
    }
    expect(countInput).toHaveBeenCalledTimes(1);
    expect(result.countEvidence.inputTokens).toBe(192);
    expect(result.snapshot.snapshotId).toBe("continuation-refreshed-snapshot");
    expect(result.snapshot.budget.inputEstimate).toBe(192);
    expect(withoutContinuationRefresh(result.snapshot)).toEqual(
      withoutContinuationRefresh(initial.snapshot),
    );
    expect(result.snapshot.manifestDigest).toBe(
      manifestDigestFor(assemblerInput, result.snapshot, result.countEvidence),
    );
    expect(result.countProjection).toEqual(
      buildConversationInputCountProjection(result.actualPreview),
    );
  });
});
