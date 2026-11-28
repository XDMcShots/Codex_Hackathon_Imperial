import { describe, expect, it, vi } from "vitest";

import {
  executeOpenAISummary,
  type OpenAISummaryProviderOutcome,
} from "@/server/ai/conversation-runtime/openai-provider";
import type { AttemptObservation } from "@/server/ai/conversation-runtime/contracts/outcome";
import type { ContextSnapshot } from "@/server/ai/conversation-runtime/contracts/context";
import { buildSummaryInputCountProjection } from "@/server/ai/conversation-runtime/conversation-request-preflight";
import {
  assembleConversationContext,
  type ConversationContextAssemblerInput,
  type ConversationInputCountProjection,
} from "@/server/ai/conversation-runtime/conversation-context-assembler";
import { planConversationCompaction } from "@/server/ai/conversation-runtime/openclaw-compaction-planner";
import {
  previewOpenClawCompaction,
  runOpenClawCompaction,
  type OpenClawCompactionAttemptInput,
} from "@/server/ai/conversation-runtime/openclaw-compaction-bridge";
import { buildOpenAISummaryResponseRequest } from "@/server/ai/conversation-runtime/openai-summary-wire";
import { createHardenedOpenAIResponsesRawBoundary } from "@/server/ai/openai/hardened-openai-responses-boundary";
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
    ...structuredClone(wire.scope),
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
      revision: "budget-profile-compaction-bridge-1",
      modelProfileRevision: wire.profile.revision,
      window: 512,
      maxInputTokens: 464,
      outputReserve: wire.profile.maxOutputTokens,
      safetyMargin: 16,
      compactionTriggerTokens: 400,
    },
  };
}

async function planPressure(
  wire:
    ReturnType<typeof personalWireInput> | ReturnType<typeof sharedWireInput>,
  keepRecentTokens = 0,
) {
  const originalInput = assemblerInputFromWire(wire);
  const assembled = await assembleConversationContext(originalInput, {
    countInput: async (projection: ConversationInputCountProjection) => ({
      status: "counted" as const,
      requestDigest: projection.requestDigest,
      projectionDigest: projection.projectionDigest,
      inputTokens: 401,
      method: "test_fixture" as const,
    }),
  });
  expect(assembled.status).toBe("needs_compaction");
  if (assembled.status !== "needs_compaction") {
    throw new Error("Expected real assembler pressure.");
  }
  const plan = await planConversationCompaction(assembled, {
    revision: "retention-bridge-test-1",
    reserveTokens: 16,
    keepRecentTokens,
  });
  expect(plan.status).toBe("planned");
  if (plan.status !== "planned") {
    throw new Error("Expected real C1 compaction plan.");
  }
  return { originalInput, plan };
}

function sharedWireWithSpeakerProjection() {
  const wire = sharedWireInput();
  const firstHuman = wire.snapshot.messages[0];
  if (firstHuman === undefined || firstHuman.sourceRef === null) {
    throw new Error("Expected the first Shared human source.");
  }
  const secondParticipantSource = {
    ...firstHuman.sourceRef,
    sourceId: "shared-message-history-second",
    seq: "9007199254740994",
    author: { kind: "human" as const, actorId: "person-2" },
  };
  wire.snapshot.messages = [
    firstHuman,
    {
      ...firstHuman,
      id: secondParticipantSource.sourceId,
      sourceRef: secondParticipantSource,
      speakerId: "person-2",
      content: "I prefer a shorter option.",
    },
    ...wire.snapshot.messages.slice(1),
  ];
  const checkpointSource = {
    ...firstHuman.sourceRef,
    sourceId: "shared-checkpoint-source",
    seq: "9007199254740992",
  };
  wire.snapshot.checkpoint = {
    id: "shared-checkpoint-1",
    revision: "1",
    throughSeq: checkpointSource.seq,
    summary: "Earlier Shared checkpoint text must remain unchanged.",
    sourceRefs: [checkpointSource],
    quality: "complete",
    gaps: [],
  };
  wire.policy.sharedSpeakerProjection = "room_participant_v1";
  return wire;
}

function personalWireWithEarlierTurn() {
  const wire = personalWireInput();
  const shiftedMessages = wire.snapshot.messages.map((message) =>
    message.sourceRef === null
      ? message
      : {
          ...message,
          sourceRef: {
            ...message.sourceRef,
            seq: (BigInt(message.sourceRef.seq) + 2n).toString(),
          },
        },
  );
  const tailHuman = shiftedMessages.find(
    (message) => message.id === "message-3",
  );
  const tailAssistant = shiftedMessages.find(
    (message) => message.id === "message-4",
  );
  const trigger = shiftedMessages.find(
    (message) => message.id === "message-trigger",
  );
  if (
    !tailHuman ||
    tailHuman.sourceRef === null ||
    !tailAssistant ||
    tailAssistant.sourceRef === null ||
    !trigger ||
    trigger.sourceRef === null
  ) {
    throw new Error("Expected complete source fixture messages.");
  }

  const earlierHumanRef = {
    ...tailHuman.sourceRef,
    sourceId: "message-history-user",
    seq: "3",
  };
  const earlierAssistantRef = {
    ...tailAssistant.sourceRef,
    sourceId: "message-history-assistant",
    seq: "4",
  };
  const earlierHuman = {
    ...tailHuman,
    id: earlierHumanRef.sourceId,
    sourceRef: earlierHumanRef,
    content: "A completed earlier turn from this conversation.",
  };
  const earlierAssistant = {
    ...tailAssistant,
    id: earlierAssistantRef.sourceId,
    sourceRef: earlierAssistantRef,
    content: "The assistant finished the earlier turn.",
  };
  wire.snapshot.messages = [earlierHuman, earlierAssistant, ...shiftedMessages];
  wire.snapshot.readThroughSeq = "8";
  wire.snapshot.dependencies = [
    ...(wire.snapshot.checkpoint?.sourceRefs ?? []),
    ...wire.snapshot.messages.flatMap((message) =>
      message.sourceRef === null ? [] : [message.sourceRef],
    ),
  ];
  wire.turn.trigger = { ...wire.turn.trigger, source: trigger.sourceRef };
  wire.turn.readThroughSeq = "8";
  return wire;
}

const syntheticApiKey = "synthetic-openai-compaction-canary-key";
const responsesUrl = "https://api.openai.com/v1/responses";
const observedAt = () => "2026-11-09T13:00:00.000Z";
const summaryText = "A structured summary of the earlier context.";
type LegacyAttemptObservation = Extract<
  AttemptObservation,
  { schemaVersion: "attempt/1" }
>;
type LegacySyntheticSummaryOutcome = Readonly<{
  kind: "summary";
  text: string;
  observation: LegacyAttemptObservation;
}>;

function syntheticObservation(
  plan: Extract<
    Awaited<ReturnType<typeof planPressure>>["plan"],
    { status: "planned" }
  >,
  originalInput: Awaited<ReturnType<typeof planPressure>>["originalInput"],
  fields: Pick<LegacyAttemptObservation, "sendState" | "outcome"> &
    Partial<Pick<LegacyAttemptObservation, "attemptId" | "ordinal" | "usage">>,
): LegacyAttemptObservation {
  return {
    schemaVersion: "attempt/1",
    operationId: plan.turn.operationId,
    attemptId: fields.attemptId ?? "bridge-negative-attempt-1",
    purpose: "compaction",
    ordinal: fields.ordinal ?? 1,
    snapshotId: originalInput.snapshotId,
    provider: "openai",
    modelProfileRevision: originalInput.profile.revision,
    returnedModel: originalInput.profile.requestedModel,
    providerRequestId: "req_bridge_negative",
    httpStatus: 200,
    sendState: fields.sendState,
    outcome: fields.outcome,
    usage: fields.usage ?? {
      inputTokens: null,
      cachedInputTokens: null,
      outputTokens: null,
      reasoningTokens: null,
      totalTokens: null,
      final: false,
      tokenSemanticsRevision: "openai_responses_tokens/1",
      rateRevision: null,
    },
    observedAt: "2026-11-09T13:00:00.000Z",
  };
}

function syntheticSummaryOutcome(
  plan: Awaited<ReturnType<typeof planPressure>>["plan"],
  originalInput: Awaited<ReturnType<typeof planPressure>>["originalInput"],
  text: string,
  ordinal: number,
): LegacySyntheticSummaryOutcome {
  return {
    kind: "summary",
    text,
    observation: syntheticObservation(plan, originalInput, {
      sendState: "sent",
      outcome: "completed",
      attemptId: `bridge-synthetic-attempt-${ordinal}`,
      ordinal,
    }),
  };
}

function serializedSummaryText(
  attempt: OpenClawCompactionAttemptInput,
): string {
  return (
    (
      attempt.summaryContext as {
        messages: Array<{ content: Array<{ text: string }> }>;
      }
    ).messages[0]?.content[0]?.text ?? ""
  );
}

function bridgeInput(
  plan: Awaited<ReturnType<typeof planPressure>>["plan"],
  originalInput: Awaited<ReturnType<typeof planPressure>>["originalInput"],
  executeAttempt: Parameters<typeof runOpenClawCompaction>[0]["executeAttempt"],
  abortSignal?: AbortSignal,
): Parameters<typeof runOpenClawCompaction>[0] {
  return {
    plan,
    summaryProfile: originalInput.profile,
    contextWindow: 8192,
    promptFormat: {
      revision: "compaction-format-1",
      historyInstructions: "Return a structured history summary.",
      turnPrefixInstructions: "Preserve the early turn request and progress.",
    },
    observedAt,
    executeAttempt,
    ...(abortSignal ? { abortSignal } : {}),
  };
}

function previewInput(
  plan: Awaited<ReturnType<typeof planPressure>>["plan"],
  originalInput: Awaited<ReturnType<typeof planPressure>>["originalInput"],
  contextWindow = 8192,
  abortSignal?: AbortSignal,
): Parameters<typeof previewOpenClawCompaction>[0] {
  return {
    plan,
    summaryProfile: originalInput.profile,
    contextWindow,
    promptFormat: {
      revision: "compaction-format-1",
      historyInstructions: "Return a structured history summary.",
      turnPrefixInstructions: "Preserve the early turn request and progress.",
    },
    ...(abortSignal ? { abortSignal } : {}),
  };
}

function createBoundary() {
  const captured: Array<{ url: string; body: string }> = [];
  const fetch = vi.fn<typeof globalThis.fetch>(async (request, init) => {
    let body = typeof init?.body === "string" ? init.body : "";
    if (body.length === 0 && request instanceof Request) {
      body = await request.clone().text();
    }
    captured.push({
      url: request instanceof Request ? request.url : String(request),
      body,
    });
    return new Response(
      JSON.stringify({
        id: `resp_compaction_${captured.length}`,
        object: "response",
        status: "completed",
        model: "gpt-5.6-sol",
        output: [
          {
            id: `msg_compaction_${captured.length}`,
            type: "message",
            role: "assistant",
            status: "completed",
            content: [
              { type: "output_text", text: summaryText, annotations: [] },
            ],
          },
        ],
        usage: {
          input_tokens: 25,
          input_tokens_details: { cached_tokens: 5 },
          output_tokens: 10,
          output_tokens_details: { reasoning_tokens: 2 },
          total_tokens: 35,
        },
      }),
      {
        status: 200,
        headers: {
          "content-type": "application/json",
          "x-request-id": `req_compaction_${captured.length}`,
        },
      },
    );
  });
  const boundary = createHardenedOpenAIResponsesRawBoundary({
    environment: {},
    profile: {
      credentialProfileKey: "openai_primary_v1",
      apiKey: syntheticApiKey,
      organization: null,
      project: null,
      timeoutMs: 5_000,
    },
    fetch,
  });
  return { boundary, captured, fetch };
}

describe("OpenClaw compaction bridge", () => {
  it("previews a single history phase with the same request as compaction", async () => {
    const { originalInput, plan } = await planPressure(personalWireInput());
    const preview = await previewOpenClawCompaction(
      previewInput(plan, originalInput),
    );
    expect(preview.status).toBe("ready");
    if (preview.status !== "ready") {
      throw new Error("Expected a ready summary preview.");
    }
    expect(preview.phases).toHaveLength(1);
    expect(preview.phases[0]?.phase).toBe("history");
    expect(preview.phases[0]?.maxOutputTokens).toBe(12);

    const attemptInputs: OpenClawCompactionAttemptInput[] = [];
    const executeAttempt = vi.fn(
      async (attempt: OpenClawCompactionAttemptInput) => {
        attemptInputs.push(attempt);
        return syntheticSummaryOutcome(
          plan,
          originalInput,
          "Previewed history summary.",
          attemptInputs.length,
        );
      },
    );
    const runResult = await runOpenClawCompaction(
      bridgeInput(plan, originalInput, executeAttempt),
    );
    expect(runResult.status).toBe("generated");
    expect(attemptInputs).toHaveLength(1);
    expect(preview.phases[0]).toMatchObject({
      phase: attemptInputs[0]?.phase,
      actualPreview: attemptInputs[0]?.actualPreview,
      countProjection: attemptInputs[0]?.countProjection,
      maxOutputTokens: attemptInputs[0]?.maxOutputTokens,
    });
  });

  it("previews both split-turn phases before exposing a complete phase list", async () => {
    const { originalInput, plan } = await planPressure(
      personalWireWithEarlierTurn(),
      24,
    );
    expect(plan.isSplitTurn).toBe(true);
    const preview = await previewOpenClawCompaction(
      previewInput(plan, originalInput),
    );
    expect(preview.status).toBe("ready");
    if (preview.status !== "ready") {
      throw new Error("Expected both summary phases to preview.");
    }
    expect(preview.phases.map((phase) => phase.phase)).toEqual([
      "history",
      "turn_prefix",
    ]);

    const attemptInputs: OpenClawCompactionAttemptInput[] = [];
    const executeAttempt = vi.fn(
      async (attempt: OpenClawCompactionAttemptInput) => {
        attemptInputs.push(attempt);
        return syntheticSummaryOutcome(
          plan,
          originalInput,
          `Previewed ${attempt.phase}.`,
          attemptInputs.length,
        );
      },
    );
    const runResult = await runOpenClawCompaction(
      bridgeInput(plan, originalInput, executeAttempt),
    );
    expect(runResult.status).toBe("generated");
    expect(attemptInputs.map((attempt) => attempt.phase)).toEqual([
      "history",
      "turn_prefix",
    ]);
    expect(
      preview.phases.map((phase) => ({
        phase: phase.phase,
        actualPreview: phase.actualPreview,
        countProjection: phase.countProjection,
        maxOutputTokens: phase.maxOutputTokens,
      })),
    ).toEqual(
      attemptInputs.map((attempt) => ({
        phase: attempt.phase,
        actualPreview: attempt.actualPreview,
        countProjection: attempt.countProjection,
        maxOutputTokens: attempt.maxOutputTokens,
      })),
    );
  });

  it("does not expose an unknown planner reason from an unplanned preview", async () => {
    const { originalInput, plan } = await planPressure(personalWireInput());
    const input = previewInput(plan, originalInput);
    const untrustedPlan = {
      status: "blocked",
      reason: "private-detail-must-not-escape",
    } as unknown as typeof input.plan;

    await expect(
      previewOpenClawCompaction({ ...input, plan: untrustedPlan }),
    ).resolves.toEqual({ status: "stopped", reason: "invalid_input" });
  });

  it("reports an incomplete first history preview when core omits source text", async () => {
    const wire = personalWireInput();
    const longSource = wire.snapshot.messages.find(
      (message) => message.id === "message-3",
    );
    if (!longSource) throw new Error("Expected the history source message.");
    longSource.content = `History source canary ${"complete-prefix ".repeat(2_500)}`;
    const { originalInput, plan } = await planPressure(wire);
    const preview = await previewOpenClawCompaction(
      previewInput(plan, originalInput, 4096),
    );
    expect(preview).toEqual({
      status: "not_complete",
      phase: "history",
      reason: "source_not_preserved",
    });
  });

  it("withholds ready history when a later turn-prefix preview omits source text", async () => {
    const wire = personalWireWithEarlierTurn();
    const longPrefix = wire.snapshot.messages.find(
      (message) => message.id === "message-3",
    );
    if (!longPrefix) throw new Error("Expected the turn-prefix source.");
    longPrefix.content = `Turn-prefix source canary ${"preserve-prefix ".repeat(2_500)}`;
    const { originalInput, plan } = await planPressure(wire, 24);
    expect(plan.isSplitTurn).toBe(true);
    const preview = await previewOpenClawCompaction(
      previewInput(plan, originalInput, 4096),
    );
    expect(preview).toEqual({
      status: "not_complete",
      phase: "turn_prefix",
      reason: "source_not_preserved",
    });
    expect(preview).not.toHaveProperty("phases");
  });

  it("captures preview input before awaits and stops when cancelled", async () => {
    const { originalInput, plan } = await planPressure(personalWireInput());
    const callerProfile = structuredClone(originalInput.profile);
    const callerPromptFormat = {
      revision: "compaction-format-1",
      historyInstructions: "Return a structured history summary.",
      turnPrefixInstructions: "Preserve the early turn request and progress.",
    };
    const input = {
      ...previewInput(plan, originalInput),
      summaryProfile: callerProfile,
      promptFormat: callerPromptFormat,
    };
    const pending = previewOpenClawCompaction(input);
    callerProfile.requestedModel = "mutated-after-preview-call";
    callerProfile.maxOutputTokens = 1;
    callerPromptFormat.historyInstructions = "mutated after preview call";
    const preview = await pending;
    expect(preview.status).toBe("ready");
    if (preview.status !== "ready") {
      throw new Error("Expected the captured preview input to remain valid.");
    }
    const request = JSON.parse(
      preview.phases[0]!.actualPreview.serializedRequest,
    ) as Record<string, unknown>;
    expect(request.model).toBe(originalInput.profile.requestedModel);
    expect(preview.phases[0]?.maxOutputTokens).toBe(
      originalInput.profile.maxOutputTokens < 12
        ? originalInput.profile.maxOutputTokens
        : 12,
    );
    expect(preview.phases[0]?.actualPreview.serializedRequest).toContain(
      "Return a structured history summary.",
    );

    const controller = new AbortController();
    const cancelled = previewOpenClawCompaction(
      previewInput(plan, originalInput, 8192, controller.signal),
    );
    controller.abort();
    await expect(cancelled).resolves.toEqual({
      status: "stopped",
      reason: "cancelled",
    });
  });

  it("runs a real C1 plan through core compaction and the summary attempt host", async () => {
    const { originalInput, plan } = await planPressure(personalWireInput());
    const { boundary, captured, fetch } = createBoundary();
    const attemptInputs: OpenClawCompactionAttemptInput[] = [];
    const executeAttempt = vi.fn(
      async (attempt: OpenClawCompactionAttemptInput) => {
        attemptInputs.push(attempt);
        const expectedRequest = buildOpenAISummaryResponseRequest(
          attempt.summaryContext,
          attempt.profile,
          attempt.maxOutputTokens,
          attempt.safetyIdentifier,
        );
        expect(attempt.actualPreview.serializedRequest).toBe(
          JSON.stringify(expectedRequest),
        );
        expect(attempt.countProjection).toEqual(
          buildSummaryInputCountProjection(attempt.actualPreview),
        );
        const ordinal = attemptInputs.length;
        return executeOpenAISummary({
          context: attempt.summaryContext,
          source: attempt.source,
          attempt: {
            attemptId: `bridge-summary-attempt-${ordinal}`,
            ordinal,
            purpose: "compaction",
            modelProfileRevision: attempt.profile.revision,
          },
          profile: attempt.profile,
          maxOutputTokens: attempt.maxOutputTokens,
          safetyIdentifier: attempt.safetyIdentifier,
          allowedReturnedModels: [attempt.profile.requestedModel],
          boundary,
          observedAt: attempt.observedAt,
          ...(attempt.signal ? { abortSignal: attempt.signal } : {}),
        });
      },
    );

    const result = await runOpenClawCompaction({
      plan,
      summaryProfile: originalInput.profile,
      contextWindow: 8192,
      promptFormat: {
        revision: "compaction-format-1",
        historyInstructions: "Return a structured history summary.",
        turnPrefixInstructions: "Preserve the early turn request and progress.",
      },
      observedAt: () => "2026-11-09T13:00:00.000Z",
      executeAttempt,
    });

    expect(result.status, JSON.stringify(result)).toBe("generated");
    if (result.status !== "generated")
      throw new Error("Expected summary candidate.");
    expect(executeAttempt).toHaveBeenCalledTimes(1);
    expect(result.summary).toBe(summaryText);
    expect(result.firstKeptEntryId).toBe(plan.firstKeptEntryId);
    expect(result.candidate).toEqual(plan.candidate);
    expect(result.observations).toHaveLength(1);
    expect(result.observations[0]).toMatchObject({
      operationId: plan.turn.operationId,
      attemptId: "bridge-summary-attempt-1",
      purpose: "compaction",
      ordinal: 1,
      snapshotId: originalInput.snapshotId,
      usage: {
        inputTokens: 25,
        outputTokens: 10,
        totalTokens: 35,
        final: true,
      },
    });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(captured).toHaveLength(1);
    expect(captured[0]?.url).toBe(responsesUrl);
    const request = JSON.parse(captured[0]!.body) as Record<string, unknown>;
    expect(request).toMatchObject({
      model: originalInput.profile.requestedModel,
      max_output_tokens: 12,
      tools: [],
      tool_choice: "none",
      store: false,
      stream: false,
    });
    expect(request).not.toHaveProperty("include");
    expect(request).not.toHaveProperty("previous_response_id");
    expect(attemptInputs[0]?.phase).toBe("history");
    expect(attemptInputs[0]?.summaryContext).toMatchObject({
      systemPrompt: expect.stringContaining("sender={...}"),
    });
    const summaryContextText = (
      attemptInputs[0]?.summaryContext as {
        messages: Array<{ content: Array<{ text: string }> }>;
      }
    ).messages[0]?.content[0]?.text;
    expect(summaryContextText).toContain(plan.previousSummary!);
    expect(summaryContextText).toContain(
      `<previous-summary>\n${plan.previousSummary}\n</previous-summary>`,
    );
    expect(summaryContextText).toContain(
      "Return a structured history summary.",
    );
    expect(summaryContextText).toContain(
      "I already tried the first suggestion.",
    );
  });

  it("does not accept summary text paired with an unknown Provider observation", async () => {
    const { originalInput, plan } = await planPressure(personalWireInput());
    const executeAttempt = vi.fn(
      async () =>
        ({
          kind: "summary",
          text: "untrusted summary paired with unknown delivery",
          observation: syntheticObservation(plan, originalInput, {
            sendState: "sent",
            outcome: "outcome_unknown",
          }),
        }) as unknown as OpenAISummaryProviderOutcome,
    );

    const result = await runOpenClawCompaction({
      plan,
      summaryProfile: originalInput.profile,
      contextWindow: 8192,
      promptFormat: {
        revision: "compaction-format-1",
        historyInstructions: "Return a structured history summary.",
        turnPrefixInstructions: "Preserve the early turn request and progress.",
      },
      observedAt,
      executeAttempt,
    });

    expect(result.status).toBe("stopped");
    if (result.status !== "stopped") throw new Error("Expected a stopped run.");
    expect(result.reason).toBe("summary_observation_not_completed");
    expect(result.observations).toHaveLength(1);
    expect(result.observations[0]?.outcome).toBe("outcome_unknown");
    expect(executeAttempt).toHaveBeenCalledTimes(1);
  });

  it("does not expose a host-supplied non-whitelisted failure reason", async () => {
    const { originalInput, plan } = await planPressure(personalWireInput());
    const reasonCanary = "sensitive-summary-body-canary-9b1";
    const executeAttempt = vi.fn(
      async () =>
        ({
          kind: "failed_known",
          reason: reasonCanary,
          observation: syntheticObservation(plan, originalInput, {
            sendState: "sent",
            outcome: "failed_known",
          }),
        }) as unknown as OpenAISummaryProviderOutcome,
    );

    const result = await runOpenClawCompaction({
      plan,
      summaryProfile: originalInput.profile,
      contextWindow: 8192,
      promptFormat: {
        revision: "compaction-format-1",
        historyInstructions: "Return a structured history summary.",
        turnPrefixInstructions: "Preserve the early turn request and progress.",
      },
      observedAt,
      executeAttempt,
    });

    expect(result.status).toBe("stopped");
    if (result.status !== "stopped") throw new Error("Expected a stopped run.");
    expect(result.reason).not.toContain(reasonCanary);
    expect(result.reason).toBe("attempt_outcome_invalid");
    expect(result.observations).toHaveLength(1);
    expect(result.observations[0]?.outcome).toBe("failed_known");
    expect(executeAttempt).toHaveBeenCalledTimes(1);
  });

  it("preserves a valid unknown Provider observation and does not retry", async () => {
    const { originalInput, plan } = await planPressure(personalWireInput());
    const executeAttempt = vi.fn(
      async () =>
        ({
          kind: "outcome_unknown",
          reason: "provider_transport",
          observation: syntheticObservation(plan, originalInput, {
            sendState: "unknown",
            outcome: "outcome_unknown",
          }),
        }) as unknown as OpenAISummaryProviderOutcome,
    );

    const result = await runOpenClawCompaction(
      bridgeInput(plan, originalInput, executeAttempt),
    );

    expect(result.status).toBe("stopped");
    if (result.status !== "stopped") throw new Error("Expected a stopped run.");
    expect(result.reason).toBe("provider_outcome_unknown");
    expect(result.observations).toHaveLength(1);
    expect(result.observations[0]).toMatchObject({
      sendState: "unknown",
      outcome: "outcome_unknown",
    });
    expect(executeAttempt).toHaveBeenCalledTimes(1);
  });

  it("keeps Shared speakers in the summary body and retained suffix", async () => {
    const { originalInput, plan } = await planPressure(sharedWireInput());
    const attemptInputs: OpenClawCompactionAttemptInput[] = [];
    const executeAttempt = vi.fn(
      async (attempt: OpenClawCompactionAttemptInput) => {
        attemptInputs.push(attempt);
        return syntheticSummaryOutcome(
          plan,
          originalInput,
          "Shared context summary.",
          attemptInputs.length,
        );
      },
    );

    const result = await runOpenClawCompaction(
      bridgeInput(plan, originalInput, executeAttempt),
    );

    expect(result.status).toBe("generated");
    expect(attemptInputs).toHaveLength(1);
    const text = serializedSummaryText(attemptInputs[0]!);
    expect(text).toContain("Let's compare a couple of options.");
    expect(text).toContain("person-1");
    expect(plan.retainedMessages).toContainEqual(
      expect.objectContaining({
        content: "Can you give us a concise comparison?",
        speakerId: "person-2",
      }),
    );
  });

  it("projects both Shared authors through pinned summary phases and count previews", async () => {
    const { originalInput, plan } = await planPressure(
      sharedWireWithSpeakerProjection(),
    );
    const attemptInputs: OpenClawCompactionAttemptInput[] = [];
    const executeAttempt = vi.fn(
      async (attempt: OpenClawCompactionAttemptInput) => {
        attemptInputs.push(attempt);
        return syntheticSummaryOutcome(
          plan,
          originalInput,
          "Shared authors remain distinct.",
          attemptInputs.length,
        );
      },
    );
    const runInput = bridgeInput(plan, originalInput, executeAttempt);
    const preview = await previewOpenClawCompaction(runInput);

    const result = await runOpenClawCompaction(runInput);

    expect(result.status).toBe("generated");
    expect(preview.status).toBe("ready");
    if (preview.status !== "ready") {
      throw new Error("Expected a Shared compaction preview.");
    }
    expect(result.status === "generated" ? result.candidate : null).toEqual(
      plan.candidate,
    );
    expect(
      originalInput.messages
        .filter((message) => message.role === "user")
        .map((message) => message.speakerId),
    ).toEqual(["person-1", "person-2", "person-2"]);
    expect(originalInput.checkpoint).toMatchObject({
      id: "shared-checkpoint-1",
      revision: "1",
      summary: "Earlier Shared checkpoint text must remain unchanged.",
      sourceRefs: [
        expect.objectContaining({ sourceId: "shared-checkpoint-source" }),
      ],
    });

    const expectedPhases: Array<"history" | "turn_prefix"> = [];
    if (
      plan.messagesToSummarize.length > 0 ||
      !(plan.isSplitTurn && plan.turnPrefixMessages.length > 0)
    ) {
      expectedPhases.push("history");
    }
    if (plan.isSplitTurn && plan.turnPrefixMessages.length > 0) {
      expectedPhases.push("turn_prefix");
    }
    expect(attemptInputs.map(({ phase }) => phase)).toEqual(expectedPhases);
    expect(preview.phases.map(({ phase }) => phase)).toEqual(expectedPhases);

    const serializedBodies = attemptInputs.map((attempt) => {
      const preview = JSON.parse(attempt.actualPreview.serializedRequest) as {
        input: Array<{
          content: Array<{ type: string; text: string }>;
        }>;
      };
      expect(attempt.countProjection.request.input).toEqual(preview.input);
      const actualText = preview.input[0]?.content[0]?.text;
      expect(actualText).toBe(serializedSummaryText(attempt));
      return actualText ?? "";
    });
    for (const [index, attempt] of attemptInputs.entries()) {
      const previewPhase = preview.phases[index];
      expect(previewPhase?.phase).toBe(attempt.phase);
      expect(previewPhase?.actualPreview.serializedRequest).toBe(
        attempt.actualPreview.serializedRequest,
      );
      expect(previewPhase?.countProjection).toEqual(attempt.countProjection);
    }
    const combinedText = serializedBodies.join("\n");
    expect(combinedText).toContain('sender={"id":"participant_a"}');
    expect(combinedText).toContain('sender={"id":"participant_b"}');
    expect(combinedText).toContain(
      "Earlier Shared checkpoint text must remain unchanged.",
    );
    expect(combinedText).toContain("Let's compare a couple of options.");
    expect(combinedText).toContain("I prefer a shorter option.");
    expect(combinedText).not.toContain("person-1");
    expect(combinedText).not.toContain("person-2");
    expect(combinedText).not.toContain("shared-message-");
    const expectedCandidateSourceRefs = [
      ...(originalInput.checkpoint?.sourceRefs ?? []),
      ...originalInput.messages
        .filter(
          (message) =>
            message.sourceRef !== null &&
            BigInt(message.sourceRef.seq) <= BigInt(plan.candidate.throughSeq),
        )
        .map((message) => message.sourceRef!),
    ];
    expect(plan.candidate.sourceRefs).toEqual(expectedCandidateSourceRefs);
  });

  it("fails closed on unknown Shared speaker projections and unmapped authors", async () => {
    const { plan } = await planPressure(sharedWireWithSpeakerProjection());
    const { plan: personalPlan } = await planPressure(personalWireInput());
    const executeAttempt = vi.fn(async () => {
      throw new Error("Unexpected summary execution.");
    });

    const unknownMarkerPlan = {
      ...structuredClone(plan),
      originalInput: {
        ...structuredClone(plan.originalInput),
        policy: {
          ...plan.originalInput.policy,
          sharedSpeakerProjection: "room_participant_v2",
        },
      },
    } as unknown as typeof plan;
    const unknownMarkerResult = await runOpenClawCompaction(
      bridgeInput(
        unknownMarkerPlan,
        unknownMarkerPlan.originalInput,
        executeAttempt,
      ),
    );
    expect(unknownMarkerResult).toMatchObject({
      status: "stopped",
      reason: "source_mismatch",
    });

    const personalProjectionPlan = {
      ...structuredClone(personalPlan),
      originalInput: {
        ...structuredClone(personalPlan.originalInput),
        policy: {
          ...personalPlan.originalInput.policy,
          sharedSpeakerProjection: "room_participant_v1",
        },
      },
    } as typeof personalPlan;
    const personalProjectionResult = await runOpenClawCompaction(
      bridgeInput(
        personalProjectionPlan,
        personalProjectionPlan.originalInput,
        executeAttempt,
      ),
    );
    expect(personalProjectionResult).toMatchObject({
      status: "stopped",
      reason: "source_mismatch",
    });

    const invalidTurn = {
      ...plan.turn,
      participants: ["person-2", "person-3"],
    };
    const invalidMappingPlan = {
      ...structuredClone(plan),
      turn: invalidTurn,
      originalInput: {
        ...structuredClone(plan.originalInput),
        turn: invalidTurn,
      },
    } as typeof plan;
    const invalidMappingResult = await runOpenClawCompaction(
      bridgeInput(
        invalidMappingPlan,
        invalidMappingPlan.originalInput,
        executeAttempt,
      ),
    );
    expect(invalidMappingResult).toMatchObject({
      status: "stopped",
      reason: "source_mismatch",
    });
    expect(executeAttempt).not.toHaveBeenCalled();
  });

  it("runs the split-turn prefix when history summarization is omitted", async () => {
    const { originalInput, plan } = await planPressure(personalWireInput(), 24);
    expect(plan.isSplitTurn).toBe(true);
    expect(plan.messagesToSummarize).toEqual([]);
    expect(plan.turnPrefixMessages.length).toBeGreaterThan(0);
    const attemptInputs: OpenClawCompactionAttemptInput[] = [];
    const executeAttempt = vi.fn(
      async (attempt: OpenClawCompactionAttemptInput) => {
        attemptInputs.push(attempt);
        return syntheticSummaryOutcome(
          plan,
          originalInput,
          "Turn prefix summary.",
          attemptInputs.length,
        );
      },
    );

    const result = await runOpenClawCompaction(
      bridgeInput(plan, originalInput, executeAttempt),
    );

    expect(result.status).toBe("generated");
    expect(attemptInputs.map((attempt) => attempt.phase)).toEqual([
      "turn_prefix",
    ]);
    expect(serializedSummaryText(attemptInputs[0]!)).toContain(
      "Preserve the early turn request and progress.",
    );
  });

  it("runs history then turn-prefix phases and preserves both outputs and observations", async () => {
    const { originalInput, plan } = await planPressure(
      personalWireWithEarlierTurn(),
      24,
    );
    expect(plan.isSplitTurn).toBe(true);
    expect(plan.messagesToSummarize.length).toBeGreaterThan(0);
    expect(plan.turnPrefixMessages.length).toBeGreaterThan(0);
    const attemptInputs: OpenClawCompactionAttemptInput[] = [];
    const executeAttempt = vi.fn(
      async (attempt: OpenClawCompactionAttemptInput) => {
        attemptInputs.push(attempt);
        const text =
          attempt.phase === "history"
            ? "Completed older conversation history."
            : "Early progress in the current turn.";
        return syntheticSummaryOutcome(
          plan,
          originalInput,
          text,
          attemptInputs.length,
        );
      },
    );

    const result = await runOpenClawCompaction(
      bridgeInput(plan, originalInput, executeAttempt),
    );

    expect(result.status).toBe("generated");
    if (result.status !== "generated")
      throw new Error("Expected both summary phases to complete.");
    expect(attemptInputs.map((attempt) => attempt.phase)).toEqual([
      "history",
      "turn_prefix",
    ]);
    expect(
      result.observations.map((observation) => observation.ordinal),
    ).toEqual([1, 2]);
    expect(
      result.observations.map((observation) => observation.attemptId),
    ).toEqual(["bridge-synthetic-attempt-1", "bridge-synthetic-attempt-2"]);
    expect(serializedSummaryText(attemptInputs[0]!)).toContain(
      "A completed earlier turn from this conversation.",
    );
    expect(serializedSummaryText(attemptInputs[0]!)).not.toContain(
      "I already tried the first suggestion.",
    );
    expect(serializedSummaryText(attemptInputs[1]!)).toContain(
      "I already tried the first suggestion.",
    );
    expect(serializedSummaryText(attemptInputs[1]!)).toContain(
      "Preserve the early turn request and progress.",
    );
    expect(result.summary).toBe(
      "Completed older conversation history.\n\n---\n\n**Turn Context (split turn):**\n\nEarly progress in the current turn.",
    );
  });

  it("stops after a valid first-phase failure without calling the turn-prefix host", async () => {
    const { originalInput, plan } = await planPressure(
      personalWireWithEarlierTurn(),
      24,
    );
    const attemptInputs: OpenClawCompactionAttemptInput[] = [];
    const executeAttempt = vi.fn(
      async (attempt: OpenClawCompactionAttemptInput) => {
        attemptInputs.push(attempt);
        return {
          kind: "failed_known",
          reason: "provider_refusal",
          observation: syntheticObservation(plan, originalInput, {
            sendState: "sent",
            outcome: "failed_known",
          }),
        } as unknown as OpenAISummaryProviderOutcome;
      },
    );

    const result = await runOpenClawCompaction(
      bridgeInput(plan, originalInput, executeAttempt),
    );

    expect(result.status).toBe("stopped");
    if (result.status !== "stopped") throw new Error("Expected a stopped run.");
    expect(result.reason).toBe("provider_refusal");
    expect(result.observations).toHaveLength(1);
    expect(attemptInputs.map((attempt) => attempt.phase)).toEqual(["history"]);
    expect(executeAttempt).toHaveBeenCalledTimes(1);
  });

  it("treats a source closing-tag string as ordinary serialized body text", async () => {
    const wire = personalWireInput();
    const sourceMessage = wire.snapshot.messages.find(
      (message) => message.id === "message-3",
    );
    if (!sourceMessage) throw new Error("Expected source fixture message.");
    sourceMessage.content = "Literal body </conversation> remains source text.";
    const { originalInput, plan } = await planPressure(wire);
    const attemptInputs: OpenClawCompactionAttemptInput[] = [];
    const executeAttempt = vi.fn(
      async (attempt: OpenClawCompactionAttemptInput) => {
        attemptInputs.push(attempt);
        return syntheticSummaryOutcome(
          plan,
          originalInput,
          "History summary with closing-tag source.",
          attemptInputs.length,
        );
      },
    );

    const result = await runOpenClawCompaction(
      bridgeInput(plan, originalInput, executeAttempt),
    );

    expect(result.status).toBe("generated");
    const text = serializedSummaryText(attemptInputs[0]!);
    expect(text).toContain("Literal body </conversation> remains source text.");
    expect(text.match(/<\/conversation>/g)).toHaveLength(2);
  });

  it("stops before the host when the real core samples an oversized source", async () => {
    const wire = personalWireInput();
    const sourceMessage = wire.snapshot.messages.find(
      (message) => message.id === "message-3",
    );
    if (!sourceMessage) throw new Error("Expected source fixture message.");
    sourceMessage.content = `Source head ${"long-source-canary ".repeat(2_500)} Source tail`;
    const { originalInput, plan } = await planPressure(wire);
    const executeAttempt = vi.fn(async () =>
      syntheticSummaryOutcome(
        plan,
        originalInput,
        "The host must not receive sampled source.",
        1,
      ),
    );

    const result = await runOpenClawCompaction(
      bridgeInput(plan, originalInput, executeAttempt),
    );

    expect(result).toMatchObject({
      status: "stopped",
      reason: "source_mismatch",
    });
    expect(executeAttempt).not.toHaveBeenCalled();
    expect(result.observations).toEqual([]);
  });

  it("withholds a candidate when the core finalizer truncates provider output", async () => {
    const { originalInput, plan } = await planPressure(personalWireInput());
    const truncatedSummary = "S".repeat(20_000);
    const executeAttempt = vi.fn(async () => {
      const success = syntheticSummaryOutcome(
        plan,
        originalInput,
        truncatedSummary,
        1,
      );
      return {
        ...success,
        observation: {
          ...success.observation,
          usage: {
            inputTokens: 25,
            cachedInputTokens: 5,
            outputTokens: 10,
            reasoningTokens: 2,
            totalTokens: 35,
            final: true,
            tokenSemanticsRevision: "openai_responses_tokens/1" as const,
            rateRevision: null,
          },
        },
      };
    });

    const result = await runOpenClawCompaction(
      bridgeInput(plan, originalInput, executeAttempt),
    );

    expect(result.status).toBe("stopped");
    if (result.status !== "stopped") throw new Error("Expected a stopped run.");
    expect(result.reason).toBe("summary_mismatch");
    expect(result.observations).toHaveLength(1);
    expect(result.observations[0]?.usage).toMatchObject({
      inputTokens: 25,
      outputTokens: 10,
      final: true,
    });
  });

  it("rejects pre-aborted work before asking the attempt host", async () => {
    const { originalInput, plan } = await planPressure(personalWireInput());
    const controller = new AbortController();
    controller.abort();
    const executeAttempt = vi.fn(async () =>
      syntheticSummaryOutcome(plan, originalInput, "Should not run.", 1),
    );

    const result = await runOpenClawCompaction(
      bridgeInput(plan, originalInput, executeAttempt, controller.signal),
    );

    expect(result).toMatchObject({ status: "stopped", reason: "cancelled" });
    expect(executeAttempt).not.toHaveBeenCalled();
  });

  it("captures the profile before an awaited core import", async () => {
    const { originalInput, plan } = await planPressure(personalWireInput());
    const callerProfile = structuredClone(originalInput.profile);
    const attemptInputs: OpenClawCompactionAttemptInput[] = [];
    const executeAttempt = vi.fn(
      async (attempt: OpenClawCompactionAttemptInput) => {
        attemptInputs.push(attempt);
        return syntheticSummaryOutcome(
          plan,
          originalInput,
          "Captured profile summary.",
          attemptInputs.length,
        );
      },
    );
    const input = {
      ...bridgeInput(plan, originalInput, executeAttempt),
      summaryProfile: callerProfile,
    };
    const pending = runOpenClawCompaction(input);
    callerProfile.requestedModel = "changed-during-import";
    callerProfile.maxOutputTokens = 1;
    const result = await pending;

    expect(result.status).toBe("generated");
    expect(attemptInputs[0]?.profile).toMatchObject({
      requestedModel: originalInput.profile.requestedModel,
      maxOutputTokens: originalInput.profile.maxOutputTokens,
    });
  });
});
