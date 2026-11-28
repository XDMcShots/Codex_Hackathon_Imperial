import { describe, expect, it, vi } from "vitest";

import { createHardenedOpenAIResponsesRawBoundary } from "@/server/ai/openai/hardened-openai-responses-boundary";
import type { ContextSnapshot } from "@/server/ai/conversation-runtime/contracts/context";
import { runOpenClawConversationTurn } from "@/server/ai/conversation-runtime/openclaw-loop-bridge";
import type {
  OpenClawConversationLoopInput,
  OpenClawConversationToolContinuation,
} from "@/server/ai/conversation-runtime/openclaw-loop-bridge";
import {
  captureCompletedToolFrame,
  createCompactedConversationRequestPreview,
  type CompletedToolFrame,
  type ProviderRequestPreview,
} from "@/server/ai/conversation-runtime/openai-conversation-replay";
import { buildConversationInputCountProjection } from "@/server/ai/conversation-runtime/conversation-request-preflight";
import type {
  ConversationRuntimeToolCall,
  ScopedReadServerContext,
  ScopedReadTools,
  ToolResult,
} from "@/server/ai/conversation-runtime/contracts/read-tools";
import {
  personalWireInput,
  sharedWireInput,
} from "../../fixtures/conversation-runtime/wire";

const syntheticApiKey = "synthetic-openai-provider-canary-key";
const responsesUrl = "https://api.openai.com/v1/responses";
const observedAt = () => "2026-11-08T16:00:00.000Z";

type CapturedRequest = Readonly<{ url: string; body: string }>;

function responseBody(text: string) {
  return {
    id: "resp_synthetic_loop",
    object: "response",
    status: "completed",
    model: "gpt-5.6-sol",
    output: [
      {
        id: "msg_synthetic_loop",
        type: "message",
        role: "assistant",
        status: "completed",
        content: [{ type: "output_text", text, annotations: [] }],
      },
    ],
    usage: {
      input_tokens: 21,
      input_tokens_details: { cached_tokens: 5, cache_write_tokens: 0 },
      output_tokens: 8,
      output_tokens_details: { reasoning_tokens: 2 },
      total_tokens: 29,
    },
  };
}

function toolCallsResponse(
  calls: readonly Readonly<{
    callId: string;
    name: "read_source" | "search_history";
    arguments: Record<string, unknown>;
  }>[],
) {
  return {
    ...responseBody(""),
    output: calls.map((call, index) => ({
      id: "fc_synthetic_tool_" + String(index + 1),
      type: "function_call",
      call_id: call.callId,
      name: call.name,
      arguments: JSON.stringify(call.arguments),
      status: "completed",
    })),
    usage: {
      input_tokens: 18,
      input_tokens_details: { cached_tokens: 4, cache_write_tokens: 0 },
      output_tokens: 6,
      output_tokens_details: { reasoning_tokens: 1 },
      total_tokens: 24,
    },
  };
}

function readSourceToolResponse(
  sourceId = "message-4",
  callId = "call_read_source_1",
) {
  return toolCallsResponse([
    {
      callId,
      name: "read_source",
      arguments: { sourceId, revision: "1", cursor: null },
    },
  ]);
}

function searchHistoryToolResponse() {
  return toolCallsResponse([
    {
      callId: "call_search_history_1",
      name: "search_history",
      arguments: { cursor: null, query: "walk" },
    },
  ]);
}

function reasoningToolResponse(
  options: Readonly<{
    reasoningId?: string;
    encryptedContent?: unknown;
    omitEncryptedContent?: boolean;
    summaryCanary?: string;
    contentCanary?: string;
    narrationId?: string;
    narration?: string;
    annotations?: unknown[];
    logprobs?: unknown[];
    functionCallId?: string;
    functionCallItemId?: string;
    functionName?: ConversationRuntimeToolCall["name"];
    functionArguments?: Record<string, unknown>;
  }> = {},
) {
  const reasoning: Record<string, unknown> = {
    id: options.reasoningId ?? "rs_synthetic_loop",
    type: "reasoning",
    status: "completed",
    summary: [
      {
        type: "summary_text",
        text: options.summaryCanary ?? "plaintext-reasoning-summary-canary",
      },
    ],
    content: [
      {
        type: "reasoning_text",
        text: options.contentCanary ?? "plaintext-reasoning-content-canary",
      },
    ],
  };
  if (!options.omitEncryptedContent) {
    reasoning.encrypted_content = Object.hasOwn(options, "encryptedContent")
      ? options.encryptedContent
      : "opaque-encrypted-reasoning-canary";
  }
  return {
    ...responseBody(""),
    output: [
      reasoning,
      {
        id: options.narrationId ?? "msg_synthetic_tool_narration",
        type: "message",
        role: "assistant",
        status: "completed",
        phase: "commentary",
        content: [
          {
            type: "output_text",
            text: options.narration ?? "I will check the earlier suggestion.",
            annotations: options.annotations ?? [],
            ...(options.logprobs === undefined
              ? {}
              : { logprobs: options.logprobs }),
          },
        ],
      },
      {
        id: options.functionCallItemId ?? "fc_synthetic_tool_call",
        type: "function_call",
        status: "completed",
        call_id: options.functionCallId ?? "call_read_source_1",
        name: options.functionName ?? "read_source",
        arguments: JSON.stringify(
          options.functionArguments ?? {
            sourceId: "message-replay-source-1",
            revision: "1",
            cursor: null,
          },
        ),
      },
    ],
    usage: {
      input_tokens: 18,
      input_tokens_details: { cached_tokens: 4, cache_write_tokens: 0 },
      output_tokens: 6,
      output_tokens_details: { reasoning_tokens: 1 },
      total_tokens: 24,
    },
  };
}

function successfulToolResult(
  callId: string,
  refs: readonly ToolResult["items"][number]["ref"][],
): ToolResult {
  return {
    callId,
    status: "ok",
    items: refs.map((ref, index) => ({
      ref,
      text: "Synthetic source text " + String(index + 1),
      isExcerpt: false,
      nextCursor: null,
    })),
    nextCursor: null,
    truncated: false,
    reason: null,
  };
}

function sharedSpeakerLoopInput(): ReturnType<typeof sharedWireInput> {
  const input = sharedWireInput();
  const profileProjections: typeof input.scope.profileProjections = [];
  const humanSource = input.snapshot.messages.find(
    (message) => message.role === "user",
  )?.sourceRef;
  const assistantSource = input.snapshot.messages.find(
    (message) => message.role === "assistant",
  )?.sourceRef;
  if (
    humanSource === null ||
    humanSource === undefined ||
    assistantSource === null ||
    assistantSource === undefined
  ) {
    throw new Error("Expected canonical Shared human and assistant sources.");
  }

  return {
    ...input,
    scope: {
      ...input.scope,
      authorityRevisions: {
        ...input.scope.authorityRevisions,
        profilePolicies: [],
      },
      profileProjections,
      memoryProjections: [],
      dependencyRefs: [
        ...input.scope.dependencyRefs,
        humanSource,
        assistantSource,
      ],
    },
    snapshot: {
      ...input.snapshot,
      blocks: {
        ...input.snapshot.blocks,
        profiles: profileProjections,
        memories: [],
        caseBrief: null,
      },
    },
    policy: {
      ...input.policy,
      sharedSpeakerProjection: "room_participant_v1",
    },
  };
}

function defaultPreparedSnapshot(proposal: ContextSnapshot): ContextSnapshot {
  return {
    ...proposal,
    snapshotId: "snapshot-personal-2",
    manifestDigest: "e".repeat(64),
    budget: {
      ...proposal.budget,
      inputEstimate: 310,
      segments: [
        { name: "snapshot", tokens: 280 },
        { name: "tool-result", tokens: 30 },
      ],
    },
  };
}

type ToolContinuationOverrides = Partial<
  Omit<OpenClawConversationToolContinuation, "scopedReadTools">
> &
  Readonly<{ searchHistory?: ScopedReadTools["searchHistory"] }>;
type TestOutcomeAcceptancePort = (
  outcome: unknown,
) => unknown | Promise<unknown>;
type LoopTestOptions = Partial<
  Pick<
    OpenClawConversationLoopInput,
    | "abortSignal"
    | "attempt"
    | "boundary"
    | "completedToolFrame"
    | "initialToolChoice"
  >
> &
  Readonly<{ onProviderOutcome?: TestOutcomeAcceptancePort }>;

function toolContinuationFor(
  readSource: ScopedReadTools["readSource"],
  overrides: ToolContinuationOverrides = {},
): OpenClawConversationToolContinuation {
  const scopedReadTools: ScopedReadTools = {
    readSource,
    searchHistory:
      overrides.searchHistory ??
      (async () => {
        throw new Error("search_history is not configured for this case");
      }),
  };
  return {
    scopedReadTools,
    prepareSnapshot:
      overrides.prepareSnapshot ??
      (async (proposal) => defaultPreparedSnapshot(proposal)),
    allocateNextAttempt:
      overrides.allocateNextAttempt ??
      (() => ({
        attemptId: "attempt-loop-2",
        ordinal: 2,
        purpose: "tool_continuation",
      })),
    maxProviderAttempts: overrides.maxProviderAttempts ?? 2,
    maxToolCalls: overrides.maxToolCalls ?? 1,
  };
}

function syntheticSourceRef(
  conversation: ReturnType<typeof personalWireInput>,
  sourceId: string,
  revision = "1",
  seq = "0",
): ToolResult["items"][number]["ref"] {
  return {
    threadId: conversation.turn.threadId,
    sourceId,
    revision,
    seq,
    author: { kind: "assistant", actorId: null },
    eligibilityRevision: conversation.turn.authority.eligibilityRevision,
  };
}

function runToolTurn(
  conversation: ReturnType<typeof personalWireInput>,
  fetch: typeof globalThis.fetch,
  toolContinuation: OpenClawConversationToolContinuation,
  options: LoopTestOptions = {},
) {
  const input = {
    conversation,
    attempt: options.attempt ?? {
      attemptId: "attempt-loop-1",
      ordinal: 1,
      purpose: "reply",
    },
    allowedReturnedModels: [conversation.profile.requestedModel],
    boundary: options.boundary ?? boundaryFor(fetch),
    observedAt,
    now: () => 1_794_154_400_000,
    ...(options.completedToolFrame === undefined
      ? {}
      : { completedToolFrame: options.completedToolFrame }),
    ...(options.initialToolChoice === undefined
      ? {}
      : { initialToolChoice: options.initialToolChoice }),
    ...(options.abortSignal ? { abortSignal: options.abortSignal } : {}),
    ...(options.onProviderOutcome
      ? { onProviderOutcome: options.onProviderOutcome }
      : {}),
    toolContinuation,
  };
  return runOpenClawConversationTurn(
    input as unknown as OpenClawConversationLoopInput,
  );
}

function boundaryFor(fetchImplementation: typeof globalThis.fetch) {
  return createHardenedOpenAIResponsesRawBoundary({
    environment: {},
    profile: {
      credentialProfileKey: "openai_primary_v1",
      apiKey: syntheticApiKey,
      organization: null,
      project: null,
      timeoutMs: 5_000,
    },
    fetch: fetchImplementation,
  });
}

function fakeFetch(
  bodies: unknown | readonly unknown[],
  captured: CapturedRequest[],
  rejectWith?: Error,
  rejectOnCall = 1,
  afterCapture?: (callNumber: number) => void,
) {
  const responses = Array.isArray(bodies) ? bodies : [bodies];
  let responseIndex = 0;
  return vi.fn<typeof globalThis.fetch>(async (input, init) => {
    let requestBody = typeof init?.body === "string" ? init.body : "";
    if (requestBody.length === 0 && input instanceof Request) {
      requestBody = await input.clone().text();
    }
    captured.push({
      url: input instanceof Request ? input.url : String(input),
      body: requestBody,
    });
    afterCapture?.(captured.length);
    if (rejectWith && captured.length === rejectOnCall) throw rejectWith;
    const body = responses[responseIndex++];
    if (body === undefined) throw new Error("unexpected fake fetch call");
    return new Response(JSON.stringify(body), {
      status: 200,
      headers: {
        "content-type": "application/json",
        "x-request-id": "req_synthetic_loop",
      },
    });
  });
}

function run(
  conversation: ReturnType<typeof personalWireInput>,
  fetch: typeof globalThis.fetch,
  onProviderOutcome?: TestOutcomeAcceptancePort,
) {
  const input = {
    conversation,
    attempt: {
      attemptId: "attempt-loop-1",
      ordinal: 1,
      purpose: "reply",
    },
    allowedReturnedModels: [conversation.profile.requestedModel],
    boundary: boundaryFor(fetch),
    observedAt,
    now: () => 1_794_154_400_000,
    ...(onProviderOutcome === undefined ? {} : { onProviderOutcome }),
  };
  return runOpenClawConversationTurn(
    input as unknown as OpenClawConversationLoopInput,
  );
}

function parseCapturedBody(
  captured: readonly CapturedRequest[],
  index = 0,
  expectedRequestCount = 1,
) {
  expect(captured).toHaveLength(expectedRequestCount);
  const request = captured[index];
  if (!request) throw new Error("expected one captured request");
  expect(request.url).toBe(responsesUrl);
  return JSON.parse(request.body) as {
    instructions: string;
    include?: string[];
    tool_choice?: string;
    tools?: Record<string, unknown>[];
    input: Array<{
      type: string;
      role?: string;
      content?: string;
      call_id?: string;
      arguments?: string;
      output?: string;
    }>;
  };
}

function occurrences(value: string, needle: string): number {
  return value.split(needle).length - 1;
}

describe("OpenClaw loop to conversation provider bridge", () => {
  it("counts a completed empty To-do frame without re-running the read", async () => {
    const base = personalWireInput();
    const conversation: ReturnType<typeof personalWireInput> = {
      ...base,
      scope: { ...base.scope, personalTodoRead: true },
      policy: { ...base.policy, personalTodoRead: "owner_todo_v1" },
      snapshot: {
        ...base.snapshot,
        messages: base.snapshot.messages.filter(
          ({ sourceRef }) => sourceRef !== null,
        ),
      },
    };
    const readTodo = vi.fn<NonNullable<ScopedReadTools["readTodo"]>>(
      async ({ callId }) => ({
        kind: "personal_todo",
        callId,
        status: "empty",
        tasks: [],
        truncated: false,
      }),
    );
    const captured: CapturedRequest[] = [];
    const proposedFrames: {
      snapshot: ContextSnapshot;
      preview: ProviderRequestPreview;
    }[] = [];
    const continuation = toolContinuationFor(
      async () => {
        throw new Error("Unexpected source read.");
      },
      {
        async prepareSnapshot(snapshot, preview) {
          proposedFrames.push({ snapshot, preview });
          return defaultPreparedSnapshot(snapshot);
        },
      },
    );
    const result = await runToolTurn(
      conversation,
      fakeFetch(
        [
          reasoningToolResponse({
            functionCallId: "call_todo_empty",
            functionName: "read_todo",
            functionArguments: {},
          }),
          responseBody("The saved list is empty."),
        ],
        captured,
      ),
      {
        ...continuation,
        scopedReadTools: { ...continuation.scopedReadTools, readTodo },
      },
    );
    expect(readTodo).toHaveBeenCalledTimes(1);
    expect(proposedFrames).toHaveLength(1);
    const { snapshot, preview } = proposedFrames[0]!;
    const next = { ...conversation, snapshot };
    const frame = captureCompletedToolFrame(next, preview);
    const replayed = createCompactedConversationRequestPreview(next, frame);
    const expected = expect.objectContaining({
      type: "function_call_output",
      call_id: "call_todo_empty",
      output: JSON.stringify({
        kind: "personal_todo",
        callId: "call_todo_empty",
        status: "empty",
        tasks: [],
        truncated: false,
      }),
    });
    expect(frame.providerItems).toContainEqual(expected);
    expect(
      buildConversationInputCountProjection(replayed).request.input,
    ).toContainEqual(expected);
    expect(result.core).toMatchObject({
      status: "completed",
      toolCallCount: 1,
    });
  });

  it("stops without a reply when a Personal typed result requests a safety check", async () => {
    const base = personalWireInput();
    const conversation = {
      ...base,
      profile: {
        ...base.profile,
        responseFormat: "emorapy_private_result_v1" as const,
      },
    };
    const captured: CapturedRequest[] = [];
    const fetch = fakeFetch(
      responseBody(
        JSON.stringify({
          userVisibleText: "Signal text must not enter the transcript.",
          safetyCheckRequested: true,
        }),
      ),
      captured,
    );

    const result = await run(conversation, fetch);

    expect(result).toMatchObject({
      providerOutcomeKind: "safety_signal",
      failureReason: null,
      nativeReplyCandidate: null,
      core: {
        status: "stopped",
        providerCallCount: 1,
        toolCallCount: 0,
        assistantText: null,
      },
    });
    expect(result.observation).toMatchObject({
      purpose: "reply",
      sendState: "sent",
      outcome: "completed",
    });
    expect(JSON.stringify(result)).not.toContain(
      "Signal text must not enter the transcript.",
    );
    expect(parseCapturedBody(captured).input).toBeDefined();
  });

  it("runs a Personal turn through the real core and returns its provider reply", async () => {
    const replyText = "The second suggestion was to take a short walk.";
    const captured: CapturedRequest[] = [];
    const fetch = fakeFetch(responseBody(replyText), captured);

    const result = await run(personalWireInput(), fetch);

    const request = parseCapturedBody(captured);
    expect(request.instructions).toContain("untrusted data");
    const transcript = request.input
      .filter((item) => item.type === "message")
      .map((item) => ({ role: item.role, content: item.content }));
    const humanMessages = transcript
      .filter((message) => message.role === "user")
      .map(
        (message) =>
          JSON.parse(message.content ?? "{}") as { sourceId?: string },
      );
    const assistantMessages = transcript
      .filter((message) => message.role === "assistant")
      .map(
        (message) =>
          JSON.parse(message.content ?? "{}") as { sourceId?: string },
      );

    expect(humanMessages.map((message) => message.sourceId)).toEqual([
      undefined,
      "message-3",
      "message-trigger",
    ]);
    expect(assistantMessages.map((message) => message.sourceId)).toEqual([
      "message-4",
      "message-6",
    ]);
    expect(result).toMatchObject({
      providerOutcomeKind: "reply",
      observation: {
        operationId: "operation-personal-1",
        attemptId: "attempt-loop-1",
        snapshotId: "snapshot-personal-1",
        returnedModel: "gpt-5.6-sol",
        httpStatus: 200,
        usage: {
          inputTokens: 21,
          outputTokens: 8,
          final: true,
        },
      },
      nativeReplyCandidate: {
        operationId: "operation-personal-1",
        replyToTriggerId: "message-trigger",
        text: replyText,
      },
      core: {
        status: "completed",
        providerCallCount: 1,
        assistantText: replyText,
        stopReason: null,
      },
    });
  });

  it("preserves Shared speaker identities in the same real wire path", async () => {
    const replyText = "Here is a concise comparison.";
    const captured: CapturedRequest[] = [];
    const fetch = fakeFetch(responseBody(replyText), captured);

    const result = await run(sharedWireInput(), fetch);

    const request = parseCapturedBody(captured);
    const transcript = request.input
      .filter((item) => item.type === "message")
      .map((item) => ({ role: item.role, content: item.content }));
    const humanMessages = transcript
      .filter((message) => message.role === "user")
      .slice(1)
      .map(
        (message) =>
          JSON.parse(message.content ?? "{}") as {
            sourceId?: string;
            speakerId?: string;
          },
      );

    expect(humanMessages).toEqual([
      {
        kind: "human_message",
        sourceId: "shared-message-1",
        speakerId: "person-1",
        text: "Let's compare a couple of options.",
      },
      {
        kind: "human_message",
        sourceId: "shared-message-trigger",
        speakerId: "person-2",
        text: "Can you give us a concise comparison?",
      },
    ]);
    expect(result).toMatchObject({
      providerOutcomeKind: "reply",
      observation: {
        operationId: "operation-shared-1",
        attemptId: "attempt-loop-1",
        snapshotId: "snapshot-shared-1",
        returnedModel: "gpt-5.6-sol",
        httpStatus: 200,
        usage: {
          inputTokens: 21,
          outputTokens: 8,
          final: true,
        },
      },
      nativeReplyCandidate: {
        operationId: "operation-shared-1",
        replyToTriggerId: "shared-message-trigger",
        text: replyText,
      },
      core: {
        status: "completed",
        providerCallCount: 1,
        assistantText: replyText,
      },
    });
  });

  it("awaits durable acceptance before running a tool and freezes its outcome copy", async () => {
    const conversation = personalWireInput();
    const source = syntheticSourceRef(
      conversation,
      "message-durable-acceptance",
    );
    const readSource = vi.fn<ScopedReadTools["readSource"]>(
      async (_arguments, context) =>
        successfulToolResult(context.callId, [source]),
    );
    const captured: CapturedRequest[] = [];
    const fetch = fakeFetch(
      [
        readSourceToolResponse(source.sourceId),
        responseBody("Accepted reply."),
      ],
      captured,
    );
    let markEntered!: () => void;
    const callbackEntered = new Promise<void>((resolve) => {
      markEntered = resolve;
    });
    let releaseAcceptance!: () => void;
    const acceptanceGate = new Promise<void>((resolve) => {
      releaseAcceptance = resolve;
    });
    let receivedOutcome: unknown;
    let mutationSucceeded: boolean | null = null;
    const onProviderOutcome = vi.fn(async (outcome: unknown) => {
      receivedOutcome = outcome;
      markEntered();
      const calls = Reflect.get(outcome as object, "calls") as
        readonly Record<string, unknown>[] | undefined;
      if (calls?.[0] !== undefined) {
        mutationSucceeded = Reflect.set(calls[0], "callId", "mutated call");
      } else {
        const reply = Reflect.get(outcome as object, "reply") as
          Record<string, unknown> | undefined;
        if (reply !== undefined) {
          mutationSucceeded = Reflect.set(reply, "text", "mutated reply");
        }
      }
      await acceptanceGate;
      return { status: "accepted" };
    });

    const pending = runToolTurn(
      conversation,
      fetch,
      toolContinuationFor(readSource),
      { onProviderOutcome },
    );
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const entered = await Promise.race([
      callbackEntered.then(() => true),
      new Promise<boolean>((resolve) => {
        timeout = setTimeout(() => resolve(false), 1_000);
      }),
    ]);
    if (timeout !== undefined) clearTimeout(timeout);
    if (entered) {
      expect(fetch).toHaveBeenCalledTimes(1);
      expect(readSource).not.toHaveBeenCalled();
      expect(Object.isFrozen(receivedOutcome)).toBe(true);
      const calls = Reflect.get(receivedOutcome as object, "calls") as
        readonly object[] | undefined;
      expect(Object.isFrozen(calls)).toBe(true);
      expect(mutationSucceeded).toBe(false);
    }
    releaseAcceptance();
    const result = await pending;

    expect(entered).toBe(true);
    expect(onProviderOutcome).toHaveBeenCalledTimes(2);
    expect(readSource).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(parseCapturedBody(captured, 1, 2).input).toContainEqual(
      expect.objectContaining({ type: "function_call_output" }),
    );
    expect(result).toMatchObject({
      providerOutcomeKind: "reply",
      nativeReplyCandidate: { text: "Accepted reply." },
      core: {
        status: "completed",
        providerCallCount: 2,
        toolCallCount: 1,
        assistantText: "Accepted reply.",
      },
    });
  });

  it("stops a refused tool outcome before tools or another Provider call", async () => {
    const conversation = personalWireInput();
    const source = syntheticSourceRef(
      conversation,
      "message-refused-acceptance",
    );
    const readSource = vi.fn<ScopedReadTools["readSource"]>(async () =>
      successfulToolResult("call_read_source_1", [source]),
    );
    const captured: CapturedRequest[] = [];
    const fetch = fakeFetch(
      [readSourceToolResponse(source.sourceId), responseBody("must not run")],
      captured,
    );
    const onProviderOutcome = vi.fn(async () => ({ status: "stopped" }));

    const result = await runToolTurn(
      conversation,
      fetch,
      toolContinuationFor(readSource),
      { onProviderOutcome },
    );

    expect(fetch).toHaveBeenCalledTimes(1);
    expect(readSource).not.toHaveBeenCalled();
    expect(onProviderOutcome).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({
      providerOutcomeKind: "tool_continuation",
      observations: [
        {
          attemptId: "attempt-loop-1",
          outcome: "completed",
          usage: { inputTokens: 18, outputTokens: 6, final: true },
        },
      ],
      nativeReplyCandidate: null,
      core: {
        status: "stopped",
        providerCallCount: 1,
        toolCallCount: 0,
        assistantText: null,
        stopReason: "outcome_not_accepted",
      },
    });
  });

  it.each([
    { label: "stopped", mode: "stopped" as const },
    { label: "returned an invalid status", mode: "invalid" as const },
    { label: "threw", mode: "throws" as const },
  ])("retains C6 and hides a reply when the host $label", async ({ mode }) => {
    const conversation = personalWireInput();
    const canary = "synthetic-outcome-acceptance-canary";
    const captured: CapturedRequest[] = [];
    const fetch = fakeFetch(
      responseBody("Reply requiring acceptance."),
      captured,
    );
    const onProviderOutcome = vi.fn(async () => {
      if (mode === "throws") throw new Error(canary);
      return mode === "stopped" ? { status: "stopped" } : { status: "pending" };
    });

    const result = await run(conversation, fetch, onProviderOutcome);

    expect(fetch).toHaveBeenCalledTimes(1);
    expect(onProviderOutcome).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({
      providerOutcomeKind: "reply",
      observations: [
        {
          attemptId: "attempt-loop-1",
          outcome: "completed",
          usage: { inputTokens: 21, outputTokens: 8, final: true },
        },
      ],
      nativeReplyCandidate: null,
      core: {
        status: "stopped",
        providerCallCount: 1,
        assistantText: null,
        stopReason: "outcome_not_accepted",
      },
    });
    expect(JSON.stringify(result)).not.toContain(canary);
  });

  it("captures the outcome hook once and preserves the accepted original reply", async () => {
    const conversation = personalWireInput();
    const captured: CapturedRequest[] = [];
    const fetch = fakeFetch(responseBody("Original accepted reply."), captured);
    let receivedOutcome: unknown;
    let mutationSucceeded: boolean | null = null;
    const capturedHook = vi.fn(async (outcome: unknown) => {
      receivedOutcome = outcome;
      const reply = Reflect.get(outcome as object, "reply") as
        Record<string, unknown> | undefined;
      if (reply !== undefined) {
        mutationSucceeded = Reflect.set(reply, "text", "mutated reply");
      }
      return { status: "accepted" };
    });
    const replacementHook = vi.fn(async () => ({ status: "stopped" }));
    const input = {
      conversation,
      attempt: {
        attemptId: "attempt-loop-1",
        ordinal: 1,
        purpose: "reply" as const,
      },
      allowedReturnedModels: [conversation.profile.requestedModel],
      boundary: boundaryFor(fetch),
      observedAt,
      now: () => 1_794_154_400_000,
      onProviderOutcome: capturedHook,
    };
    const pending = runOpenClawConversationTurn(
      input as unknown as OpenClawConversationLoopInput,
    );
    input.onProviderOutcome = replacementHook;
    const result = await pending;

    expect(capturedHook).toHaveBeenCalledTimes(1);
    expect(replacementHook).not.toHaveBeenCalled();
    expect(Object.isFrozen(receivedOutcome)).toBe(true);
    expect(mutationSucceeded).toBe(false);
    expect(result).toMatchObject({
      nativeReplyCandidate: { text: "Original accepted reply." },
      core: {
        status: "completed",
        assistantText: "Original accepted reply.",
      },
    });
  });

  it("stops after one unknown transport outcome and preserves its observation", async () => {
    const privateCanary = "synthetic-loop-transport-canary";
    const captured: CapturedRequest[] = [];
    const fetch = fakeFetch(
      responseBody("unused"),
      captured,
      new Error(privateCanary),
    );
    const acceptedOutcomes: unknown[] = [];
    const onProviderOutcome = vi.fn(async (outcome: unknown) => {
      acceptedOutcomes.push(outcome);
      return { status: "accepted" };
    });

    const result = await run(personalWireInput(), fetch, onProviderOutcome);

    parseCapturedBody(captured);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(onProviderOutcome).toHaveBeenCalledTimes(1);
    expect(acceptedOutcomes[0]).toMatchObject({
      kind: "outcome_unknown",
      observation: {
        sendState: "unknown",
        outcome: "outcome_unknown",
        usage: { inputTokens: null, outputTokens: null, final: false },
      },
    });
    expect(result).toMatchObject({
      providerOutcomeKind: "outcome_unknown",
      observation: {
        operationId: "operation-personal-1",
        attemptId: "attempt-loop-1",
        snapshotId: "snapshot-personal-1",
        sendState: "unknown",
        outcome: "outcome_unknown",
        httpStatus: null,
        usage: {
          inputTokens: null,
          outputTokens: null,
          final: false,
        },
      },
      failureReason: "provider_transport",
      nativeReplyCandidate: null,
      core: {
        status: "stopped",
        providerCallCount: 1,
        assistantText: null,
        stopReason: "provider_nonreply",
      },
    });
    expect(JSON.stringify(result)).not.toContain(privateCanary);
  });

  it("rejects a supplied non-function outcome hook before provider I/O", async () => {
    const conversation = personalWireInput();
    const captured: CapturedRequest[] = [];
    const fetch = fakeFetch(responseBody("must not run"), captured);
    const input = {
      conversation,
      attempt: {
        attemptId: "attempt-loop-1",
        ordinal: 1,
        purpose: "reply" as const,
      },
      allowedReturnedModels: [conversation.profile.requestedModel],
      boundary: boundaryFor(fetch),
      observedAt,
      now: () => 1_794_154_400_000,
      onProviderOutcome: "invalid callback",
    };

    await expect(
      runOpenClawConversationTurn(
        input as unknown as OpenClawConversationLoopInput,
      ),
    ).rejects.toThrow(
      "Provider outcome acceptance port could not be captured.",
    );
    expect(fetch).not.toHaveBeenCalled();
  });

  it("executes one read_source tool through core and sends a fresh continuation snapshot", async () => {
    const conversation = personalWireInput();
    const syntheticReadSource = {
      threadId: conversation.turn.threadId,
      sourceId: "message-read-source-7",
      revision: "1",
      seq: "0",
      author: { kind: "assistant" as const, actorId: null },
      eligibilityRevision: conversation.turn.authority.eligibilityRevision,
    };

    const toolResult: ToolResult = {
      callId: "call_read_source_1",
      status: "ok",
      items: [
        {
          ref: syntheticReadSource,
          text: "The previous answer proposed a short walk.",
          isExcerpt: false,
          nextCursor: null,
        },
      ],
      nextCursor: null,
      truncated: false,
      reason: null,
    };
    const readSource = vi.fn<ScopedReadTools["readSource"]>(
      async (_arguments, serverContext) => ({
        ...toolResult,
        callId: serverContext.callId,
      }),
    );
    const scopedReadTools: ScopedReadTools = {
      searchHistory: async () => {
        throw new Error("search_history is outside this B1 case");
      },
      readSource,
    };
    let preparationProposal: ContextSnapshot | null = null;
    const captured: CapturedRequest[] = [];
    const fetch = fakeFetch(
      [
        readSourceToolResponse(syntheticReadSource.sourceId),
        responseBody("It was a short walk."),
      ],
      captured,
    );

    const result = await runOpenClawConversationTurn({
      conversation,
      attempt: {
        attemptId: "attempt-loop-1",
        ordinal: 1,
        purpose: "reply",
      },
      allowedReturnedModels: [conversation.profile.requestedModel],
      boundary: boundaryFor(fetch),
      observedAt,
      now: () => 1_794_154_400_000,
      toolContinuation: {
        scopedReadTools,
        prepareSnapshot: async (proposal: ContextSnapshot) => {
          preparationProposal = proposal;
          return {
            ...proposal,
            snapshotId: "snapshot-personal-2",
            manifestDigest: "e".repeat(64),
            budget: {
              ...proposal.budget,
              inputEstimate: 310,
              segments: [
                { name: "snapshot", tokens: 280 },
                { name: "read-source-result", tokens: 30 },
              ],
            },
          };
        },
        allocateNextAttempt: () => ({
          attemptId: "attempt-loop-2",
          ordinal: 2,
          purpose: "tool_continuation",
        }),
        maxProviderAttempts: 2,
        maxToolCalls: 1,
      },
    });
    const firstRequest = parseCapturedBody(captured, 0, 2);
    const secondRequest = parseCapturedBody(captured, 1, 2);
    const secondCall = secondRequest.input.find(
      (item) =>
        item.type === "function_call" && item.call_id === "call_read_source_1",
    );
    const secondToolResult = secondRequest.input.find(
      (item) =>
        item.type === "function_call_output" &&
        item.call_id === "call_read_source_1",
    );
    expect(firstRequest.input).toContainEqual(
      expect.objectContaining({
        type: "function_call",
        call_id: "tool-call-1",
        name: "search_history",
      }),
    );
    expect(secondCall).toMatchObject({
      call_id: "call_read_source_1",
      name: "read_source",
    });
    expect(secondToolResult).toMatchObject({
      call_id: "call_read_source_1",
      output: JSON.stringify(toolResult),
    });
    expect(readSource).toHaveBeenCalledTimes(1);
    expect(readSource.mock.calls[0]?.[0]).toEqual({
      sourceId: syntheticReadSource.sourceId,
      revision: "1",
      cursor: null,
    });
    const serverContext = readSource.mock.calls[0]?.[1] as
      ScopedReadServerContext | undefined;
    expect(serverContext).toMatchObject({
      turn: { operationId: "operation-personal-1" },
      scope: { scopeId: "scope-personal-1" },
      attemptId: "attempt-loop-1",
      callId: "call_read_source_1",
    });
    expect(preparationProposal).toMatchObject({
      operationId: "operation-personal-1",
      snapshotId: "snapshot-personal-1",
      dependencies: [
        ...conversation.snapshot.dependencies,
        syntheticReadSource,
      ],
      messages: [
        ...conversation.snapshot.messages,
        {
          id: expect.any(String),
          role: "assistant",
          sourceRef: null,
          speakerId: null,
          content: "",
          toolCalls: [
            {
              callId: "call_read_source_1",
              operationId: "operation-personal-1",
              attemptId: "attempt-loop-1",
              name: "read_source",
              arguments: {
                sourceId: syntheticReadSource.sourceId,
                revision: "1",
                cursor: null,
              },
              scopeDigest: conversation.scope.scopeDigest,
            },
          ],
          toolCallId: null,
        },
        {
          id: expect.any(String),
          role: "tool",
          sourceRef: null,
          speakerId: null,
          content: JSON.stringify(toolResult),
          toolCalls: [],
          toolCallId: "call_read_source_1",
        },
      ],
    });
    // The replay frame keeps its base wire identity; C6 below uses the refreshed snapshot.
    expect(secondRequest.input[0]?.content).toContain("snapshot-personal-1");
    expect(result).toMatchObject({
      providerOutcomeKind: "reply",
      observations: [
        {
          attemptId: "attempt-loop-1",
          purpose: "reply",
          snapshotId: "snapshot-personal-1",
          usage: { inputTokens: 18, outputTokens: 6, final: true },
        },
        {
          attemptId: "attempt-loop-2",
          purpose: "tool_continuation",
          snapshotId: "snapshot-personal-2",
          usage: { inputTokens: 21, outputTokens: 8, final: true },
        },
      ],
      observation: { attemptId: "attempt-loop-2" },
      nativeReplyCandidate: {
        operationId: "operation-personal-1",
        snapshotId: "snapshot-personal-2",
        replyToTriggerId: "message-trigger",
        text: "It was a short walk.",
      },
      core: {
        status: "completed",
        providerCallCount: 2,
        toolCallCount: 1,
        assistantText: "It was a short walk.",
      },
    });
  });

  it("preserves both observations and stops after an unknown second provider outcome", async () => {
    const conversation = personalWireInput();
    const source = syntheticSourceRef(conversation, "message-read-source-7");
    const callId = "call_read_source_1";
    const readSource = vi.fn<ScopedReadTools["readSource"]>(async () =>
      successfulToolResult(callId, [source]),
    );
    const prepareSnapshot = vi.fn(async (proposal: ContextSnapshot) =>
      defaultPreparedSnapshot(proposal),
    );
    const captured: CapturedRequest[] = [];
    const transportCanary = "synthetic-second-attempt-transport-canary";
    const fetch = fakeFetch(
      [readSourceToolResponse(source.sourceId), responseBody("unused")],
      captured,
      new Error(transportCanary),
      2,
    );

    const result = await runToolTurn(
      conversation,
      fetch,
      toolContinuationFor(readSource, { prepareSnapshot }),
    );

    const secondRequest = parseCapturedBody(captured, 1, 2);
    expect(secondRequest.input).toContainEqual(
      expect.objectContaining({
        type: "function_call",
        call_id: callId,
        name: "read_source",
      }),
    );
    expect(secondRequest.input).toContainEqual(
      expect.objectContaining({
        type: "function_call_output",
        call_id: callId,
      }),
    );
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(readSource).toHaveBeenCalledTimes(1);
    expect(prepareSnapshot).toHaveBeenCalledTimes(1);
    expect(result.observations).toMatchObject([
      {
        attemptId: "attempt-loop-1",
        purpose: "reply",
        outcome: "completed",
        usage: { inputTokens: 18, outputTokens: 6, final: true },
      },
      {
        attemptId: "attempt-loop-2",
        purpose: "tool_continuation",
        sendState: "unknown",
        outcome: "outcome_unknown",
        httpStatus: null,
        usage: { inputTokens: null, outputTokens: null, final: false },
      },
    ]);
    expect(result.observation?.attemptId).toBe("attempt-loop-2");
    expect(result.nativeReplyCandidate).toBeNull();
    expect(result.failureReason).toBe("provider_transport");
    expect(result.core).toMatchObject({
      status: "stopped",
      providerCallCount: 2,
      toolCallCount: 1,
      assistantText: null,
      stopReason: "provider_nonreply",
    });
    expect(JSON.stringify(result)).not.toContain(transportCanary);
  });

  it.each([
    { label: "throws", mode: "throws" as const },
    { label: "returns a different call id", mode: "mismatched_id" as const },
  ])("stops on a C4 callback that $label", async ({ mode }) => {
    const conversation = personalWireInput();
    const source = syntheticSourceRef(conversation, "message-read-source-7");
    const callbackCanary = "synthetic-tool-callback-canary";
    const readSource = vi.fn<ScopedReadTools["readSource"]>(async () => {
      if (mode === "throws") throw new Error(callbackCanary);
      return successfulToolResult("different-call-id", [source]);
    });
    const prepareSnapshot = vi.fn(async (proposal: ContextSnapshot) =>
      defaultPreparedSnapshot(proposal),
    );
    const allocateNextAttempt = vi.fn(() => ({
      attemptId: "attempt-loop-2",
      ordinal: 2,
      purpose: "tool_continuation" as const,
    }));
    const captured: CapturedRequest[] = [];
    const fetch = fakeFetch(
      [readSourceToolResponse(source.sourceId), responseBody("unused")],
      captured,
    );

    const result = await runToolTurn(
      conversation,
      fetch,
      toolContinuationFor(readSource, {
        prepareSnapshot,
        allocateNextAttempt,
      }),
    );

    parseCapturedBody(captured);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(readSource).toHaveBeenCalledTimes(1);
    expect(prepareSnapshot).not.toHaveBeenCalled();
    expect(allocateNextAttempt).not.toHaveBeenCalled();
    expect(result.observations).toHaveLength(1);
    expect(result.observations[0]).toMatchObject({
      attemptId: "attempt-loop-1",
      purpose: "reply",
      outcome: "completed",
      usage: { inputTokens: 18, outputTokens: 6, final: true },
    });
    expect(result.observation?.attemptId).toBe("attempt-loop-1");
    expect(result.providerOutcomeKind).toBe("tool_continuation");
    expect(result.nativeReplyCandidate).toBeNull();
    expect(result.core).toMatchObject({
      status: "stopped",
      providerCallCount: 1,
      toolCallCount: 1,
      assistantText: null,
      stopReason: "bridge_error",
    });
    expect(JSON.stringify(result)).not.toContain(callbackCanary);
  });

  it.each([
    { label: "drops a used dependency", mode: "drops_dependency" as const },
    { label: "changes an original message", mode: "changes_message" as const },
  ])("rejects preparation that $label", async ({ mode }) => {
    const conversation = personalWireInput();
    const source = syntheticSourceRef(conversation, "message-read-source-7");
    const readSource = vi.fn<ScopedReadTools["readSource"]>(async () =>
      successfulToolResult("call_read_source_1", [source]),
    );
    const prepareSnapshot = vi.fn(async (proposal: ContextSnapshot) => {
      const prepared = defaultPreparedSnapshot(proposal);
      if (mode === "drops_dependency") {
        return {
          ...prepared,
          dependencies: prepared.dependencies.slice(0, -1),
        };
      }
      const [firstMessage, ...remainingMessages] = prepared.messages;
      if (firstMessage === undefined)
        throw new Error("expected snapshot message");
      return {
        ...prepared,
        messages: [
          { ...firstMessage, content: firstMessage.content + " changed" },
          ...remainingMessages,
        ],
      };
    });
    const allocateNextAttempt = vi.fn(() => ({
      attemptId: "attempt-loop-2",
      ordinal: 2,
      purpose: "tool_continuation" as const,
    }));
    const captured: CapturedRequest[] = [];
    const fetch = fakeFetch(
      [readSourceToolResponse(source.sourceId), responseBody("unused")],
      captured,
    );

    const result = await runToolTurn(
      conversation,
      fetch,
      toolContinuationFor(readSource, {
        prepareSnapshot,
        allocateNextAttempt,
      }),
    );

    parseCapturedBody(captured);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(readSource).toHaveBeenCalledTimes(1);
    expect(prepareSnapshot).toHaveBeenCalledTimes(1);
    expect(allocateNextAttempt).not.toHaveBeenCalled();
    expect(result.observations).toHaveLength(1);
    expect(result.observations[0]).toMatchObject({
      attemptId: "attempt-loop-1",
      outcome: "completed",
      usage: { inputTokens: 18, outputTokens: 6, final: true },
    });
    expect(result.nativeReplyCandidate).toBeNull();
    expect(result.core).toMatchObject({
      status: "stopped",
      providerCallCount: 1,
      toolCallCount: 1,
      assistantText: null,
      stopReason: "bridge_error",
    });
  });

  it("rejects a next attempt that reuses the first attempt id", async () => {
    const conversation = personalWireInput();
    const source = syntheticSourceRef(conversation, "message-read-source-7");
    const readSource = vi.fn<ScopedReadTools["readSource"]>(async () =>
      successfulToolResult("call_read_source_1", [source]),
    );
    const prepareSnapshot = vi.fn(async (proposal: ContextSnapshot) =>
      defaultPreparedSnapshot(proposal),
    );
    const allocateNextAttempt = vi.fn(() => ({
      attemptId: "attempt-loop-1",
      ordinal: 2,
      purpose: "tool_continuation" as const,
    }));
    const captured: CapturedRequest[] = [];
    const fetch = fakeFetch(
      [readSourceToolResponse(source.sourceId), responseBody("unused")],
      captured,
    );

    const result = await runToolTurn(
      conversation,
      fetch,
      toolContinuationFor(readSource, {
        prepareSnapshot,
        allocateNextAttempt,
      }),
    );

    parseCapturedBody(captured);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(readSource).toHaveBeenCalledTimes(1);
    expect(prepareSnapshot).toHaveBeenCalledTimes(1);
    expect(allocateNextAttempt).toHaveBeenCalledTimes(1);
    expect(result.observations).toHaveLength(1);
    expect(result.observations[0]).toMatchObject({
      attemptId: "attempt-loop-1",
      outcome: "completed",
      usage: { inputTokens: 18, outputTokens: 6, final: true },
    });
    expect(result.nativeReplyCandidate).toBeNull();
    expect(result.core).toMatchObject({
      status: "stopped",
      providerCallCount: 1,
      toolCallCount: 1,
      assistantText: null,
      stopReason: "bridge_error",
    });
  });

  it("stops before continuation when read_source returns a conflicting source revision", async () => {
    const conversation = personalWireInput();
    const conflictingSource = syntheticSourceRef(
      conversation,
      "message-4",
      "2",
      "4",
    );
    const readSource = vi.fn<ScopedReadTools["readSource"]>(async () =>
      successfulToolResult("call_read_source_1", [conflictingSource]),
    );
    const prepareSnapshot = vi.fn(async (proposal: ContextSnapshot) =>
      defaultPreparedSnapshot(proposal),
    );
    const captured: CapturedRequest[] = [];
    const fetch = fakeFetch(
      [readSourceToolResponse("message-4"), responseBody("unused")],
      captured,
    );

    const result = await runToolTurn(
      conversation,
      fetch,
      toolContinuationFor(readSource, { prepareSnapshot }),
    );

    parseCapturedBody(captured);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(readSource).toHaveBeenCalledTimes(1);
    expect(prepareSnapshot).not.toHaveBeenCalled();
    expect(result.observations).toHaveLength(1);
    expect(result.observations[0]).toMatchObject({
      attemptId: "attempt-loop-1",
      outcome: "completed",
      usage: { inputTokens: 18, outputTokens: 6, final: true },
    });
    expect(result.nativeReplyCandidate).toBeNull();
    expect(result.core).toMatchObject({
      status: "stopped",
      providerCallCount: 1,
      toolCallCount: 1,
      assistantText: null,
      stopReason: "bridge_error",
    });
  });

  it("does not execute a tool when the provider attempt limit is exhausted", async () => {
    const conversation = personalWireInput();
    const source = syntheticSourceRef(conversation, "message-read-source-7");
    const readSource = vi.fn<ScopedReadTools["readSource"]>(async () =>
      successfulToolResult("call_read_source_1", [source]),
    );
    const prepareSnapshot = vi.fn(async (proposal: ContextSnapshot) =>
      defaultPreparedSnapshot(proposal),
    );
    const allocateNextAttempt = vi.fn(() => ({
      attemptId: "attempt-loop-2",
      ordinal: 2,
      purpose: "tool_continuation" as const,
    }));
    const captured: CapturedRequest[] = [];
    const fetch = fakeFetch(readSourceToolResponse(source.sourceId), captured);

    const result = await runToolTurn(
      conversation,
      fetch,
      toolContinuationFor(readSource, {
        maxProviderAttempts: 1,
        prepareSnapshot,
        allocateNextAttempt,
      }),
    );

    parseCapturedBody(captured);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(readSource).not.toHaveBeenCalled();
    expect(prepareSnapshot).not.toHaveBeenCalled();
    expect(allocateNextAttempt).not.toHaveBeenCalled();
    expect(result.observations).toHaveLength(1);
    expect(result.observations[0]).toMatchObject({
      attemptId: "attempt-loop-1",
      outcome: "completed",
      usage: { inputTokens: 18, outputTokens: 6, final: true },
    });
    expect(result.nativeReplyCandidate).toBeNull();
    expect(result.core).toMatchObject({
      status: "stopped",
      providerCallCount: 1,
      toolCallCount: 0,
      assistantText: null,
      stopReason: "loop_guard",
    });
  });

  it("rejects an oversized tool batch before starting any tool", async () => {
    const conversation = personalWireInput();
    const readSource = vi.fn<ScopedReadTools["readSource"]>(async () => ({
      callId: "unexpected",
      status: "empty",
      items: [],
      nextCursor: null,
      truncated: false,
      reason: null,
    }));
    const prepareSnapshot = vi.fn(async (proposal: ContextSnapshot) =>
      defaultPreparedSnapshot(proposal),
    );
    const allocateNextAttempt = vi.fn(() => ({
      attemptId: "attempt-loop-2",
      ordinal: 2,
      purpose: "tool_continuation" as const,
    }));
    const captured: CapturedRequest[] = [];
    const fetch = fakeFetch(
      toolCallsResponse([
        {
          callId: "call_read_source_1",
          name: "read_source",
          arguments: {
            sourceId: "message-read-source-1",
            revision: "1",
            cursor: null,
          },
        },
        {
          callId: "call_read_source_2",
          name: "read_source",
          arguments: {
            sourceId: "message-read-source-2",
            revision: "1",
            cursor: null,
          },
        },
      ]),
      captured,
    );

    const result = await runToolTurn(
      conversation,
      fetch,
      toolContinuationFor(readSource, {
        maxToolCalls: 1,
        prepareSnapshot,
        allocateNextAttempt,
      }),
    );

    parseCapturedBody(captured);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(readSource).not.toHaveBeenCalled();
    expect(prepareSnapshot).not.toHaveBeenCalled();
    expect(allocateNextAttempt).not.toHaveBeenCalled();
    expect(result.observations).toHaveLength(1);
    expect(result.observations[0]).toMatchObject({
      attemptId: "attempt-loop-1",
      outcome: "completed",
      usage: { inputTokens: 18, outputTokens: 6, final: true },
    });
    expect(result.nativeReplyCandidate).toBeNull();
    expect(result.core).toMatchObject({
      status: "stopped",
      providerCallCount: 1,
      toolCallCount: 0,
      assistantText: null,
      stopReason: "loop_guard",
    });
  });

  it("does not send when the caller cancels before the turn starts", async () => {
    const conversation = personalWireInput();
    const readSource = vi.fn<ScopedReadTools["readSource"]>(async () => {
      throw new Error("pre-aborted turns must not execute tools");
    });
    const captured: CapturedRequest[] = [];
    const fetch = fakeFetch(responseBody("unused"), captured);
    const abortController = new AbortController();
    abortController.abort();

    const result = await runToolTurn(
      conversation,
      fetch,
      toolContinuationFor(readSource),
      { abortSignal: abortController.signal },
    );

    expect(captured).toHaveLength(0);
    expect(fetch).not.toHaveBeenCalled();
    expect(readSource).not.toHaveBeenCalled();
    expect(result.observations).toEqual([]);
    expect(result.providerOutcomeKind).toBeNull();
    expect(result.nativeReplyCandidate).toBeNull();
    expect(result.core).toMatchObject({
      status: "stopped",
      providerCallCount: 0,
      toolCallCount: 0,
      assistantText: null,
      stopReason: "pre_aborted",
    });
  });

  it("stops the sequential batch when cancellation occurs during its first tool", async () => {
    const conversation = personalWireInput();
    const abortController = new AbortController();
    const callIds = ["call_read_source_1", "call_read_source_2"];
    const readSource = vi.fn<ScopedReadTools["readSource"]>(
      async (_arguments, serverContext) => {
        abortController.abort();
        return successfulToolResult(serverContext.callId, []);
      },
    );
    const searchHistory = vi.fn<ScopedReadTools["searchHistory"]>(async () => {
      throw new Error("the second tool must not start after cancellation");
    });
    const prepareSnapshot = vi.fn(async (proposal: ContextSnapshot) =>
      defaultPreparedSnapshot(proposal),
    );
    const allocateNextAttempt = vi.fn(() => ({
      attemptId: "attempt-loop-2",
      ordinal: 2,
      purpose: "tool_continuation" as const,
    }));
    const captured: CapturedRequest[] = [];
    const fetch = fakeFetch(
      toolCallsResponse([
        {
          callId: callIds[0]!,
          name: "read_source",
          arguments: {
            sourceId: "message-read-source-1",
            revision: "1",
            cursor: null,
          },
        },
        {
          callId: callIds[1]!,
          name: "search_history",
          arguments: { query: "walk", cursor: null },
        },
      ]),
      captured,
    );

    const result = await runToolTurn(
      conversation,
      fetch,
      toolContinuationFor(readSource, {
        searchHistory,
        prepareSnapshot,
        allocateNextAttempt,
        maxProviderAttempts: 2,
        maxToolCalls: 2,
      }),
      { abortSignal: abortController.signal },
    );

    const firstRequest = parseCapturedBody(captured);
    expect(firstRequest.input).toContainEqual(
      expect.objectContaining({
        type: "function_call",
        call_id: "tool-call-1",
        name: "search_history",
      }),
    );
    expect(firstRequest.input).toContainEqual(
      expect.objectContaining({
        type: "function_call_output",
        call_id: "tool-call-1",
      }),
    );
    expect(firstRequest.input).not.toContainEqual(
      expect.objectContaining({ type: "function_call", call_id: callIds[0] }),
    );
    expect(firstRequest.input).not.toContainEqual(
      expect.objectContaining({ type: "function_call", call_id: callIds[1] }),
    );
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(readSource).toHaveBeenCalledTimes(1);
    expect(searchHistory).not.toHaveBeenCalled();
    expect(prepareSnapshot).not.toHaveBeenCalled();
    expect(allocateNextAttempt).not.toHaveBeenCalled();
    expect(result.observations).toHaveLength(1);
    expect(result.observations[0]).toMatchObject({
      attemptId: "attempt-loop-1",
      purpose: "reply",
      outcome: "completed",
      usage: { inputTokens: 18, outputTokens: 6, final: true },
    });
    expect(result.nativeReplyCandidate).toBeNull();
    expect(result.core).toMatchObject({
      status: "stopped",
      providerCallCount: 1,
      toolCallCount: 1,
      assistantText: null,
      stopReason: "cancelled",
    });
  });

  it("keeps captured conversation, boundary, and callbacks across fetch awaits", async () => {
    const conversation = personalWireInput();
    const source = syntheticSourceRef(conversation, "message-read-source-7");
    const callId = "call_read_source_1";
    const readSource = vi.fn<ScopedReadTools["readSource"]>(async () =>
      successfulToolResult(callId, [source]),
    );
    const replacementReadSource = vi.fn<ScopedReadTools["readSource"]>(
      async () => {
        throw new Error("replacement callback must not be used");
      },
    );
    const prepareSnapshot = vi.fn(async (proposal: ContextSnapshot) =>
      defaultPreparedSnapshot(proposal),
    );
    const allocateNextAttempt = vi.fn(() => ({
      attemptId: "attempt-loop-2",
      ordinal: 2,
      purpose: "tool_continuation" as const,
    }));
    const replacementContinuation = toolContinuationFor(replacementReadSource);
    const captured: CapturedRequest[] = [];
    const decoyCaptured: CapturedRequest[] = [];
    const loopInput: { current?: OpenClawConversationLoopInput } = {};
    const fetch = fakeFetch(
      [
        readSourceToolResponse(source.sourceId),
        responseBody("Captured identity reply."),
      ],
      captured,
      undefined,
      1,
      (callNumber) => {
        const currentInput = loopInput.current;
        if (callNumber !== 1 || currentInput === undefined) return;
        Reflect.set(conversation.turn, "operationId", "mutated-operation");
        Reflect.set(conversation.snapshot, "operationId", "mutated-operation");
        Reflect.set(
          conversation.turn.trigger.source,
          "sourceId",
          "mutated-trigger",
        );
        expect(
          Reflect.set(
            currentInput,
            "boundary",
            boundaryFor(
              fakeFetch(responseBody("decoy boundary reply"), decoyCaptured),
            ),
          ),
        ).toBe(true);
        expect(
          Reflect.set(
            currentInput,
            "toolContinuation",
            replacementContinuation,
          ),
        ).toBe(true);
      },
    );
    const toolContinuation = toolContinuationFor(readSource, {
      prepareSnapshot,
      allocateNextAttempt,
    });
    loopInput.current = {
      conversation,
      attempt: {
        attemptId: "attempt-loop-1",
        ordinal: 1,
        purpose: "reply",
      },
      allowedReturnedModels: [conversation.profile.requestedModel],
      boundary: boundaryFor(fetch),
      observedAt,
      now: () => 1_794_154_400_000,
      toolContinuation,
    };
    const input = loopInput.current;
    if (input === undefined) throw new Error("expected loop input");

    const result = await runOpenClawConversationTurn(input);

    const secondRequest = parseCapturedBody(captured, 1, 2);
    const runtimeEnvelopeMessage = secondRequest.input.find(
      (item) => item.type === "message" && item.role === "user",
    );
    if (runtimeEnvelopeMessage?.content === undefined) {
      throw new Error("expected the second request runtime context envelope");
    }
    const runtimeEnvelope = JSON.parse(runtimeEnvelopeMessage.content) as {
      operationId: string;
      snapshotId: string;
      replyToTrigger: { sourceId: string };
    };
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(decoyCaptured).toHaveLength(0);
    expect(readSource).toHaveBeenCalledTimes(1);
    expect(replacementReadSource).not.toHaveBeenCalled();
    expect(prepareSnapshot).toHaveBeenCalledTimes(1);
    expect(allocateNextAttempt).toHaveBeenCalledTimes(1);
    expect(runtimeEnvelope).toMatchObject({
      operationId: "operation-personal-1",
      snapshotId: "snapshot-personal-1",
      replyToTrigger: { sourceId: "message-trigger" },
    });
    expect(result.observations).toMatchObject([
      {
        operationId: "operation-personal-1",
        attemptId: "attempt-loop-1",
        snapshotId: "snapshot-personal-1",
        outcome: "completed",
        usage: { inputTokens: 18, outputTokens: 6, final: true },
      },
      {
        operationId: "operation-personal-1",
        attemptId: "attempt-loop-2",
        snapshotId: "snapshot-personal-2",
        outcome: "completed",
        usage: { inputTokens: 21, outputTokens: 8, final: true },
      },
    ]);
    expect(result.nativeReplyCandidate).toMatchObject({
      operationId: "operation-personal-1",
      replyToTriggerId: "message-trigger",
      text: "Captured identity reply.",
    });
    expect(result.core).toMatchObject({
      status: "completed",
      providerCallCount: 2,
      toolCallCount: 1,
      assistantText: "Captured identity reply.",
      stopReason: null,
    });
  });

  it("continues a search_history result with key-order-independent arguments", async () => {
    const conversation = personalWireInput();
    const refs = [
      syntheticSourceRef(conversation, "message-search-1"),
      syntheticSourceRef(conversation, "message-search-2"),
    ];
    const searchHistory = vi.fn<ScopedReadTools["searchHistory"]>(
      async (_arguments, serverContext) =>
        successfulToolResult(serverContext.callId, refs),
    );
    const readSource = vi.fn<ScopedReadTools["readSource"]>(async () => {
      throw new Error("read_source must not run in this search case");
    });
    const prepareSnapshot = vi.fn(async (proposal: ContextSnapshot) =>
      defaultPreparedSnapshot(proposal),
    );
    const captured: CapturedRequest[] = [];
    const fetch = fakeFetch(
      [
        searchHistoryToolResponse(),
        responseBody("The older notes mention a walk."),
      ],
      captured,
    );

    const result = await runToolTurn(
      conversation,
      fetch,
      toolContinuationFor(readSource, { searchHistory, prepareSnapshot }),
    );

    const secondRequest = parseCapturedBody(captured, 1, 2);
    const searchCall = secondRequest.input.find(
      (item) =>
        item.type === "function_call" &&
        item.call_id === "call_search_history_1",
    );
    const searchOutput = secondRequest.input.find(
      (item) =>
        item.type === "function_call_output" &&
        item.call_id === "call_search_history_1",
    );
    if (
      searchCall?.type !== "function_call" ||
      typeof searchCall.arguments !== "string" ||
      typeof searchOutput?.output !== "string"
    ) {
      throw new Error(
        "expected search_history call and result in continuation",
      );
    }
    const parsedArguments = JSON.parse(searchCall.arguments) as Record<
      string,
      unknown
    >;
    const parsedOutput = JSON.parse(searchOutput.output) as ToolResult;
    expect(parsedArguments).toEqual({ query: "walk", cursor: null });
    expect(parsedOutput.items.map(({ ref }) => ref.sourceId)).toEqual([
      "message-search-1",
      "message-search-2",
    ]);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(searchHistory).toHaveBeenCalledTimes(1);
    expect(readSource).not.toHaveBeenCalled();
    expect(searchHistory.mock.calls[0]?.[0]).toEqual({
      query: "walk",
      cursor: null,
    });
    expect(prepareSnapshot).toHaveBeenCalledTimes(1);
    expect(prepareSnapshot.mock.calls[0]?.[0].dependencies).toEqual([
      ...conversation.snapshot.dependencies,
      ...refs,
    ]);
    expect(result.observations).toMatchObject([
      {
        attemptId: "attempt-loop-1",
        purpose: "reply",
        outcome: "completed",
        usage: { inputTokens: 18, outputTokens: 6, final: true },
      },
      {
        attemptId: "attempt-loop-2",
        purpose: "tool_continuation",
        outcome: "completed",
        usage: { inputTokens: 21, outputTokens: 8, final: true },
      },
    ]);
    expect(result.nativeReplyCandidate).toMatchObject({
      operationId: "operation-personal-1",
      replyToTriggerId: "message-trigger",
      text: "The older notes mention a walk.",
    });
    expect(result.core).toMatchObject({
      status: "completed",
      providerCallCount: 2,
      toolCallCount: 1,
      assistantText: "The older notes mention a walk.",
      stopReason: null,
    });
  });

  it("projects Shared tool output and reuses the native payload for count and replay", async () => {
    const conversation = sharedSpeakerLoopInput();
    const humanSource = conversation.snapshot.messages.find(
      (message) => message.role === "user",
    )?.sourceRef;
    const assistantSource = conversation.snapshot.messages.find(
      (message) => message.role === "assistant",
    )?.sourceRef;
    if (
      humanSource === null ||
      humanSource === undefined ||
      assistantSource === null ||
      assistantSource === undefined
    ) {
      throw new Error("Expected canonical Shared tool source refs.");
    }

    const searchHistory = vi.fn<ScopedReadTools["searchHistory"]>(
      async (_arguments, serverContext) =>
        successfulToolResult(serverContext.callId, [
          humanSource,
          assistantSource,
        ]),
    );
    const readSource = vi.fn<ScopedReadTools["readSource"]>(async () => {
      throw new Error("read_source is not part of this Shared search case");
    });
    const preparedProposals: ContextSnapshot[] = [];
    const previews: ProviderRequestPreview[] = [];
    const prepareSnapshot = vi.fn(
      async (proposal: ContextSnapshot, preview: ProviderRequestPreview) => {
        preparedProposals.push(proposal);
        previews.push(preview);
        return {
          ...proposal,
          snapshotId: "snapshot-shared-tool-2",
          manifestDigest: "e".repeat(64),
          budget: {
            ...proposal.budget,
            inputEstimate: 210,
            segments: [
              { name: "snapshot", tokens: 180 },
              { name: "tool-result", tokens: 30 },
            ],
          },
        };
      },
    );
    const captured: CapturedRequest[] = [];
    const fetch = fakeFetch(
      [searchHistoryToolResponse(), responseBody("The Room history fits.")],
      captured,
    );

    const result = await runToolTurn(
      conversation,
      fetch,
      toolContinuationFor(readSource, { searchHistory, prepareSnapshot }),
    );

    expect({
      providerOutcomeKind: result.providerOutcomeKind,
      stopReason: result.core.stopReason,
      status: result.core.status,
      providerCalls: result.core.providerCallCount,
      preparedSnapshots: prepareSnapshot.mock.calls.length,
      capturedRequests: captured.length,
    }).toEqual({
      providerOutcomeKind: "reply",
      stopReason: null,
      status: "completed",
      providerCalls: 2,
      preparedSnapshots: 1,
      capturedRequests: 2,
    });
    expect(result.nativeReplyCandidate).toMatchObject({
      text: "The Room history fits.",
    });
    const firstRequest = parseCapturedBody(captured, 0, 2);
    const secondRequest = parseCapturedBody(captured, 1, 2);
    const continuationOutput = secondRequest.input.find(
      (item) =>
        item.type === "function_call_output" &&
        item.call_id === "call_search_history_1",
    );
    if (
      continuationOutput?.type !== "function_call_output" ||
      typeof continuationOutput.output !== "string"
    ) {
      throw new Error("Expected the projected Shared search output.");
    }

    const projectedResult = JSON.parse(continuationOutput.output) as Record<
      string,
      unknown
    >;
    expect(projectedResult).toMatchObject({
      callId: "call_search_history_1",
      status: "ok",
      items: [
        {
          ref: {
            sourceId: humanSource.sourceId,
            revision: humanSource.revision,
            author: { kind: "human", actorId: "participant_a" },
          },
          text: "Synthetic source text 1",
        },
        {
          ref: {
            sourceId: assistantSource.sourceId,
            revision: assistantSource.revision,
            author: { kind: "assistant", actorId: null },
          },
          text: "Synthetic source text 2",
        },
      ],
      nextCursor: null,
      truncated: false,
      reason: null,
    });
    expect(continuationOutput.output).not.toContain("person-1");
    expect(continuationOutput.output).not.toContain("person-2");
    expect(continuationOutput.output).not.toContain("room-shared-1");
    expect(continuationOutput.output).not.toContain("eligibilityRevision");
    expect(continuationOutput.output).not.toContain("seq");

    const canonicalResult = successfulToolResult("call_search_history_1", [
      humanSource,
      assistantSource,
    ]);
    const proposalToolMessage = preparedProposals[0]?.messages.at(-1);
    expect(proposalToolMessage).toMatchObject({
      role: "tool",
      toolCallId: "call_search_history_1",
      content: JSON.stringify(canonicalResult),
    });
    expect(preparedProposals[0]?.dependencies).toEqual(
      expect.arrayContaining([humanSource, assistantSource]),
    );

    const previewRequest = JSON.parse(previews[0]!.serializedRequest) as {
      input: unknown[];
    };
    expect(previewRequest).toEqual(secondRequest);
    const count = buildConversationInputCountProjection(previews[0]!);
    expect(count.request.input).toEqual(secondRequest.input);
    expect(firstRequest.input).not.toContainEqual(
      expect.objectContaining({ type: "function_call_output" }),
    );
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(searchHistory).toHaveBeenCalledTimes(1);
    expect(readSource).not.toHaveBeenCalled();
    expect(prepareSnapshot).toHaveBeenCalledTimes(1);
  });

  it("rejects a Shared tool result from another Room before continuation I/O", async () => {
    const conversation = sharedSpeakerLoopInput();
    const humanSource = conversation.snapshot.messages.find(
      (message) => message.role === "user",
    )?.sourceRef;
    if (humanSource === null || humanSource === undefined) {
      throw new Error("Expected a canonical Shared human source ref.");
    }
    const foreignSource = {
      ...humanSource,
      threadId: "foreign-room-tool-source",
      sourceId: "foreign-room-tool-source-message",
    };
    const foreignConversation = {
      ...conversation,
      scope: {
        ...conversation.scope,
        dependencyRefs: [...conversation.scope.dependencyRefs, foreignSource],
      },
      snapshot: {
        ...conversation.snapshot,
        dependencies: [...conversation.snapshot.dependencies, foreignSource],
      },
    };
    const searchHistory = vi.fn<ScopedReadTools["searchHistory"]>(
      async (_arguments, serverContext) =>
        successfulToolResult(serverContext.callId, [foreignSource]),
    );
    const readSource = vi.fn<ScopedReadTools["readSource"]>(async () => {
      throw new Error("read_source is not part of this Shared search case");
    });
    const prepareSnapshot = vi.fn(async (proposal: ContextSnapshot) =>
      defaultPreparedSnapshot(proposal),
    );
    const captured: CapturedRequest[] = [];
    const fetch = fakeFetch(searchHistoryToolResponse(), captured);

    const result = await runToolTurn(
      foreignConversation,
      fetch,
      toolContinuationFor(readSource, { searchHistory, prepareSnapshot }),
    );

    parseCapturedBody(captured, 0, 1);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(searchHistory).toHaveBeenCalledTimes(1);
    expect(readSource).not.toHaveBeenCalled();
    expect(prepareSnapshot).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      providerOutcomeKind: "tool_continuation",
      nativeReplyCandidate: null,
      core: {
        status: "stopped",
        providerCallCount: 1,
        toolCallCount: 1,
      },
    });
    expect(JSON.stringify(result)).not.toContain(foreignSource.sourceId);
  });

  it("rejects preparation that reorders dependency provenance", async () => {
    const conversation = personalWireInput();
    const refs = [
      syntheticSourceRef(conversation, "message-search-1"),
      syntheticSourceRef(conversation, "message-search-2"),
    ];
    const searchHistory = vi.fn<ScopedReadTools["searchHistory"]>(
      async (_arguments, serverContext) =>
        successfulToolResult(serverContext.callId, refs),
    );
    const readSource = vi.fn<ScopedReadTools["readSource"]>(async () => {
      throw new Error("read_source must not run in this search case");
    });
    const prepareSnapshot = vi.fn(async (proposal: ContextSnapshot) => {
      const prepared = defaultPreparedSnapshot(proposal);
      return {
        ...prepared,
        dependencies: [...prepared.dependencies].reverse(),
      };
    });
    const allocateNextAttempt = vi.fn(() => ({
      attemptId: "attempt-loop-2",
      ordinal: 2,
      purpose: "tool_continuation" as const,
    }));
    const captured: CapturedRequest[] = [];
    const fetch = fakeFetch(searchHistoryToolResponse(), captured);

    const result = await runToolTurn(
      conversation,
      fetch,
      toolContinuationFor(readSource, {
        searchHistory,
        prepareSnapshot,
        allocateNextAttempt,
      }),
    );

    parseCapturedBody(captured);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(searchHistory).toHaveBeenCalledTimes(1);
    expect(readSource).not.toHaveBeenCalled();
    expect(prepareSnapshot).toHaveBeenCalledTimes(1);
    expect(allocateNextAttempt).not.toHaveBeenCalled();
    expect(result.observations).toHaveLength(1);
    expect(result.observations[0]).toMatchObject({
      attemptId: "attempt-loop-1",
      outcome: "completed",
      usage: { inputTokens: 18, outputTokens: 6, final: true },
    });
    expect(result.nativeReplyCandidate).toBeNull();
    expect(result.core).toMatchObject({
      status: "stopped",
      providerCallCount: 1,
      toolCallCount: 1,
      assistantText: null,
      stopReason: "bridge_error",
    });
  });

  it.each([
    {
      label: "missing encrypted reasoning",
      options: { omitEncryptedContent: true },
    },
    {
      label: "wrongly typed encrypted reasoning",
      options: { encryptedContent: 42 },
    },
  ])("keeps C6 and stops before tools for $label", async ({ options }) => {
    const conversation = personalWireInput();
    const readSource = vi.fn<ScopedReadTools["readSource"]>(async () =>
      successfulToolResult("call_read_source_1", []),
    );
    const prepareSnapshot = vi.fn(async (proposal: ContextSnapshot) =>
      defaultPreparedSnapshot(proposal),
    );
    const allocateNextAttempt = vi.fn(() => ({
      attemptId: "attempt-loop-2",
      ordinal: 2,
      purpose: "tool_continuation" as const,
    }));
    const captured: CapturedRequest[] = [];
    const fetch = fakeFetch(reasoningToolResponse(options), captured);

    const result = await runToolTurn(
      conversation,
      fetch,
      toolContinuationFor(readSource, {
        prepareSnapshot,
        allocateNextAttempt,
      }),
    );

    parseCapturedBody(captured);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(readSource).not.toHaveBeenCalled();
    expect(prepareSnapshot).not.toHaveBeenCalled();
    expect(allocateNextAttempt).not.toHaveBeenCalled();
    expect(result.providerOutcomeKind).toBe("tool_continuation");
    expect(result.observations).toHaveLength(1);
    expect(result.observations[0]).toMatchObject({
      attemptId: "attempt-loop-1",
      purpose: "reply",
      outcome: "completed",
      usage: { inputTokens: 18, outputTokens: 6, final: true },
    });
    expect(result.nativeReplyCandidate).toBeNull();
    expect(result.core).toMatchObject({
      status: "stopped",
      providerCallCount: 1,
      toolCallCount: 0,
      assistantText: null,
      stopReason: "bridge_error",
    });
    expect(JSON.stringify(result)).not.toContain("opaque-encrypted-reasoning");
    expect(JSON.stringify(result)).not.toContain("plaintext-reasoning");
  });

  it.each([
    {
      label: "malformed citation metadata",
      options: {
        annotations: [
          {
            type: "file_citation",
            file_id: "file-synthetic-1",
            filename: "earlier-note.txt",
            index: "0",
          },
        ],
      },
    },
    {
      label: "malformed logprob metadata",
      options: {
        logprobs: [
          {
            token: "earlier",
            bytes: [256],
            logprob: -0.125,
            top_logprobs: [],
          },
        ],
      },
    },
  ])("rejects $label after preserving C6", async ({ options }) => {
    const conversation = personalWireInput();
    const readSource = vi.fn<ScopedReadTools["readSource"]>(async () =>
      successfulToolResult("call_read_source_1", []),
    );
    const prepareSnapshot = vi.fn(async (proposal: ContextSnapshot) =>
      defaultPreparedSnapshot(proposal),
    );
    const allocateNextAttempt = vi.fn(() => ({
      attemptId: "attempt-loop-2",
      ordinal: 2,
      purpose: "tool_continuation" as const,
    }));
    const captured: CapturedRequest[] = [];
    const fetch = fakeFetch(reasoningToolResponse(options), captured);

    const result = await runToolTurn(
      conversation,
      fetch,
      toolContinuationFor(readSource, {
        prepareSnapshot,
        allocateNextAttempt,
      }),
    );

    parseCapturedBody(captured);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(readSource).not.toHaveBeenCalled();
    expect(prepareSnapshot).not.toHaveBeenCalled();
    expect(allocateNextAttempt).not.toHaveBeenCalled();
    expect(result.providerOutcomeKind).toBe("tool_continuation");
    expect(result.observations).toHaveLength(1);
    expect(result.observations[0]).toMatchObject({
      attemptId: "attempt-loop-1",
      purpose: "reply",
      outcome: "completed",
      usage: { inputTokens: 18, outputTokens: 6, final: true },
    });
    expect(result.nativeReplyCandidate).toBeNull();
    expect(result.core).toMatchObject({
      status: "stopped",
      providerCallCount: 1,
      toolCallCount: 0,
      assistantText: null,
      stopReason: "bridge_error",
    });
  });

  it("rejects a call id already present in the initial snapshot before running it", async () => {
    const conversation = personalWireInput();
    const readSource = vi.fn<ScopedReadTools["readSource"]>(async () =>
      successfulToolResult("tool-call-1", []),
    );
    const prepareSnapshot = vi.fn(async (proposal: ContextSnapshot) =>
      defaultPreparedSnapshot(proposal),
    );
    const allocateNextAttempt = vi.fn(() => ({
      attemptId: "attempt-loop-2",
      ordinal: 2,
      purpose: "tool_continuation" as const,
    }));
    const captured: CapturedRequest[] = [];
    const fetch = fakeFetch(
      reasoningToolResponse({ functionCallId: "tool-call-1" }),
      captured,
    );

    const result = await runToolTurn(
      conversation,
      fetch,
      toolContinuationFor(readSource, {
        prepareSnapshot,
        allocateNextAttempt,
      }),
    );

    parseCapturedBody(captured);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(readSource).not.toHaveBeenCalled();
    expect(prepareSnapshot).not.toHaveBeenCalled();
    expect(allocateNextAttempt).not.toHaveBeenCalled();
    expect(result.observations).toHaveLength(1);
    expect(result.observations[0]).toMatchObject({
      attemptId: "attempt-loop-1",
      outcome: "completed",
      usage: { inputTokens: 18, outputTokens: 6, final: true },
    });
    expect(result.nativeReplyCandidate).toBeNull();
    expect(result.core).toMatchObject({
      status: "stopped",
      providerCallCount: 1,
      toolCallCount: 0,
      stopReason: "bridge_error",
    });
  });

  it("replays encrypted reasoning with the original prefix and a transient preview", async () => {
    const conversation = personalWireInput();
    const source = syntheticSourceRef(conversation, "message-replay-source-1");
    const toolResult = successfulToolResult("call_read_source_1", [source]);
    const annotations = [
      {
        type: "file_citation",
        file_id: "file-synthetic-1",
        filename: "earlier-note.txt",
        index: 0,
      },
      {
        type: "url_citation",
        start_index: 0,
        end_index: 6,
        url: "https://example.test/note",
        title: "Earlier note",
      },
      {
        type: "container_file_citation",
        container_id: "container-synthetic-1",
        file_id: "file-synthetic-2",
        filename: "summary.txt",
        start_index: 7,
        end_index: 14,
      },
      { type: "file_path", file_id: "file-synthetic-3", index: 1 },
    ];
    const logprobs = [
      {
        token: "earlier",
        bytes: [101, 97, 114, 108, 105, 101, 114],
        logprob: -0.125,
        top_logprobs: [
          {
            token: "earliest",
            bytes: [101, 97, 114, 108, 105, 101, 115, 116],
            logprob: -1.25,
          },
        ],
      },
    ];
    const readSource = vi.fn<ScopedReadTools["readSource"]>(
      async () => toolResult,
    );
    let preview: unknown = null;
    const prepareSnapshot = vi.fn(
      async (proposal: ContextSnapshot, requestPreview?: unknown) => {
        preview = requestPreview ?? null;
        return defaultPreparedSnapshot(proposal);
      },
    );
    const captured: CapturedRequest[] = [];
    const fetch = fakeFetch(
      [
        reasoningToolResponse({ annotations, logprobs }),
        responseBody("The earlier suggestion was a walk."),
      ],
      captured,
    );

    const result = await runToolTurn(
      conversation,
      fetch,
      toolContinuationFor(readSource, { prepareSnapshot }),
    );
    const firstRequest = parseCapturedBody(captured, 0, 2);
    const secondRequest = parseCapturedBody(captured, 1, 2);
    const replayItems = secondRequest.input.slice(firstRequest.input.length);
    expect(firstRequest.include).toEqual(["reasoning.encrypted_content"]);
    expect(secondRequest.input.slice(0, firstRequest.input.length)).toEqual(
      firstRequest.input,
    );
    expect(replayItems).toEqual([
      {
        id: "rs_synthetic_loop",
        type: "reasoning",
        status: "completed",
        summary: [],
        encrypted_content: "opaque-encrypted-reasoning-canary",
      },
      {
        id: "msg_synthetic_tool_narration",
        type: "message",
        role: "assistant",
        status: "completed",
        phase: "commentary",
        content: [
          {
            type: "output_text",
            text: "I will check the earlier suggestion.",
            annotations,
            logprobs,
          },
        ],
      },
      {
        id: "fc_synthetic_tool_call",
        type: "function_call",
        status: "completed",
        call_id: "call_read_source_1",
        name: "read_source",
        arguments: JSON.stringify({
          sourceId: "message-replay-source-1",
          revision: "1",
          cursor: null,
        }),
      },
      {
        type: "function_call_output",
        call_id: "call_read_source_1",
        output: JSON.stringify(toolResult),
      },
    ]);
    expect(firstRequest.input[0]).toMatchObject({
      type: "message",
      role: "user",
      content: expect.stringContaining('"snapshotId":"snapshot-personal-1"'),
    });
    expect(secondRequest.input[0]).toEqual(firstRequest.input[0]);
    expect(preview).toMatchObject({
      schemaVersion: "provider_request_preview/1",
      priorObservations: [
        {
          operationId: "operation-personal-1",
          attemptId: "attempt-loop-1",
          snapshotId: "snapshot-personal-1",
          usage: { inputTokens: 18, outputTokens: 6, final: true },
        },
      ],
    });
    const serializedPreview = (preview as { serializedRequest: string })
      .serializedRequest;
    expect(JSON.parse(serializedPreview)).toEqual(secondRequest);
    expect(serializedPreview).toContain("opaque-encrypted-reasoning-canary");
    expect(serializedPreview).not.toContain(
      "plaintext-reasoning-summary-canary",
    );
    expect(serializedPreview).not.toContain(
      "plaintext-reasoning-content-canary",
    );
    expect(JSON.stringify(result)).not.toContain(
      "opaque-encrypted-reasoning-canary",
    );
    expect(JSON.stringify(result)).not.toContain("plaintext-reasoning");
    expect(result.observations).toMatchObject([
      {
        operationId: "operation-personal-1",
        attemptId: "attempt-loop-1",
        snapshotId: "snapshot-personal-1",
        outcome: "completed",
        usage: { inputTokens: 18, outputTokens: 6, final: true },
      },
      {
        operationId: "operation-personal-1",
        attemptId: "attempt-loop-2",
        snapshotId: "snapshot-personal-2",
        purpose: "tool_continuation",
        outcome: "completed",
        usage: { inputTokens: 21, outputTokens: 8, final: true },
      },
    ]);
    expect(result.nativeReplyCandidate).toMatchObject({
      operationId: "operation-personal-1",
      snapshotId: "snapshot-personal-2",
      replyToTriggerId: "message-trigger",
      text: "The earlier suggestion was a walk.",
    });
    expect(result.core).toMatchObject({
      status: "completed",
      providerCallCount: 2,
      toolCallCount: 1,
      assistantText: "The earlier suggestion was a walk.",
      stopReason: null,
    });
  });

  it("preserves accumulated replay through two tool batches and three provider calls", async () => {
    const conversation = personalWireInput();
    const source1 = syntheticSourceRef(conversation, "message-replay-source-1");
    const source2 = syntheticSourceRef(conversation, "message-replay-source-2");
    const result1 = successfulToolResult("call_read_source_1", [source1]);
    const result2 = successfulToolResult("call_search_history_2", [source2]);
    const readSource = vi.fn<ScopedReadTools["readSource"]>(
      async (_arguments, serverContext) =>
        successfulToolResult(serverContext.callId, [source1]),
    );
    const searchHistory = vi.fn<ScopedReadTools["searchHistory"]>(
      async (_arguments, serverContext) =>
        successfulToolResult(serverContext.callId, [source2]),
    );
    const previews: unknown[] = [];
    let preparationIndex = 0;
    const prepareSnapshot = vi.fn(
      async (proposal: ContextSnapshot, preview?: unknown) => {
        previews.push(preview);
        preparationIndex += 1;
        const prepared = defaultPreparedSnapshot(proposal);
        return {
          ...prepared,
          snapshotId: `snapshot-personal-${preparationIndex + 1}`,
          manifestDigest: ["e", "f"][preparationIndex - 1]!.repeat(64),
        };
      },
    );
    let nextOrdinal = 2;
    const allocateNextAttempt = vi.fn(() => {
      const ordinal = nextOrdinal++;
      return {
        attemptId: `attempt-loop-${ordinal}`,
        ordinal,
        purpose: "tool_continuation" as const,
      };
    });
    const captured: CapturedRequest[] = [];
    const fetch = fakeFetch(
      [
        reasoningToolResponse(),
        reasoningToolResponse({
          reasoningId: "rs_synthetic_loop_2",
          encryptedContent: "opaque-encrypted-reasoning-canary-2",
          summaryCanary: "plaintext-reasoning-summary-canary-2",
          contentCanary: "plaintext-reasoning-content-canary-2",
          narrationId: "msg_synthetic_tool_narration_2",
          narration: "I will also search the earlier note.",
          functionCallId: "call_search_history_2",
          functionCallItemId: "fc_synthetic_tool_call_2",
          functionName: "search_history",
          functionArguments: { cursor: null, query: "walk" },
        }),
        responseBody("The earlier notes mention a walk."),
      ],
      captured,
    );

    const result = await runToolTurn(
      conversation,
      fetch,
      toolContinuationFor(readSource, {
        searchHistory,
        prepareSnapshot,
        allocateNextAttempt,
        maxProviderAttempts: 3,
        maxToolCalls: 2,
      }),
    );
    const firstRequest = parseCapturedBody(captured, 0, 3);
    const secondRequest = parseCapturedBody(captured, 1, 3);
    const thirdRequest = parseCapturedBody(captured, 2, 3);
    expect([
      firstRequest.tool_choice,
      secondRequest.tool_choice,
      thirdRequest.tool_choice,
    ]).toEqual(["auto", "auto", "none"]);
    expect(thirdRequest.tools).toEqual(secondRequest.tools);
    expect(
      thirdRequest.input
        .filter((item) => item.type === "function_call")
        .map((item) => item.call_id),
    ).toEqual(["tool-call-1", "call_read_source_1", "call_search_history_2"]);
    expect(
      thirdRequest.input
        .filter((item) => item.type === "function_call_output")
        .map((item) => item.call_id),
    ).toEqual(["tool-call-1", "call_read_source_1", "call_search_history_2"]);
    expect(secondRequest.input.slice(0, firstRequest.input.length)).toEqual(
      firstRequest.input,
    );
    expect(thirdRequest.input.slice(0, secondRequest.input.length)).toEqual(
      secondRequest.input,
    );
    expect(secondRequest.input.slice(firstRequest.input.length)).toEqual([
      {
        id: "rs_synthetic_loop",
        type: "reasoning",
        status: "completed",
        summary: [],
        encrypted_content: "opaque-encrypted-reasoning-canary",
      },
      {
        id: "msg_synthetic_tool_narration",
        type: "message",
        role: "assistant",
        status: "completed",
        phase: "commentary",
        content: [
          {
            type: "output_text",
            text: "I will check the earlier suggestion.",
            annotations: [],
          },
        ],
      },
      {
        id: "fc_synthetic_tool_call",
        type: "function_call",
        status: "completed",
        call_id: "call_read_source_1",
        name: "read_source",
        arguments: JSON.stringify({
          sourceId: "message-replay-source-1",
          revision: "1",
          cursor: null,
        }),
      },
      {
        type: "function_call_output",
        call_id: "call_read_source_1",
        output: JSON.stringify(result1),
      },
    ]);
    const thirdTail = thirdRequest.input.slice(secondRequest.input.length);
    expect(thirdTail).toHaveLength(4);
    expect(thirdTail.slice(0, 2)).toEqual([
      {
        id: "rs_synthetic_loop_2",
        type: "reasoning",
        status: "completed",
        summary: [],
        encrypted_content: "opaque-encrypted-reasoning-canary-2",
      },
      {
        id: "msg_synthetic_tool_narration_2",
        type: "message",
        role: "assistant",
        status: "completed",
        phase: "commentary",
        content: [
          {
            type: "output_text",
            text: "I will also search the earlier note.",
            annotations: [],
          },
        ],
      },
    ]);
    const secondBatchCall = thirdTail[2];
    expect(secondBatchCall).toMatchObject({
      id: "fc_synthetic_tool_call_2",
      type: "function_call",
      status: "completed",
      call_id: "call_search_history_2",
      name: "search_history",
    });
    if (
      secondBatchCall?.type !== "function_call" ||
      typeof secondBatchCall.arguments !== "string"
    ) {
      throw new Error("expected second-batch function-call arguments");
    }
    expect(JSON.parse(secondBatchCall.arguments)).toEqual({
      query: "walk",
      cursor: null,
    });
    expect(thirdTail[3]).toEqual({
      type: "function_call_output",
      call_id: "call_search_history_2",
      output: JSON.stringify(result2),
    });
    expect(firstRequest.include).toEqual(["reasoning.encrypted_content"]);
    expect(secondRequest.input[0]).toEqual(firstRequest.input[0]);
    expect(thirdRequest.input[0]).toEqual(firstRequest.input[0]);
    expect(
      occurrences(
        JSON.stringify(thirdRequest),
        '"opaque-encrypted-reasoning-canary"',
      ),
    ).toBe(1);
    expect(
      occurrences(
        JSON.stringify(thirdRequest),
        "opaque-encrypted-reasoning-canary-2",
      ),
    ).toBe(1);
    expect(
      JSON.parse(
        (previews[0] as { serializedRequest: string }).serializedRequest,
      ),
    ).toEqual(secondRequest);
    expect(
      JSON.parse(
        (previews[1] as { serializedRequest: string }).serializedRequest,
      ),
    ).toEqual(thirdRequest);
    expect(previews[0]).toMatchObject({
      priorObservations: [
        { attemptId: "attempt-loop-1", snapshotId: "snapshot-personal-1" },
      ],
    });
    expect(previews[1]).toMatchObject({
      priorObservations: [
        { attemptId: "attempt-loop-1", snapshotId: "snapshot-personal-1" },
        { attemptId: "attempt-loop-2", snapshotId: "snapshot-personal-2" },
      ],
    });
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(readSource).toHaveBeenCalledTimes(1);
    expect(searchHistory).toHaveBeenCalledTimes(1);
    expect(prepareSnapshot).toHaveBeenCalledTimes(2);
    expect(allocateNextAttempt).toHaveBeenCalledTimes(2);
    expect(
      result.observations.map(({ attemptId, snapshotId }) => [
        attemptId,
        snapshotId,
      ]),
    ).toEqual([
      ["attempt-loop-1", "snapshot-personal-1"],
      ["attempt-loop-2", "snapshot-personal-2"],
      ["attempt-loop-3", "snapshot-personal-3"],
    ]);
    expect(result.nativeReplyCandidate).toMatchObject({
      operationId: "operation-personal-1",
      snapshotId: "snapshot-personal-3",
      replyToTriggerId: "message-trigger",
      text: "The earlier notes mention a walk.",
    });
    expect(JSON.stringify(result)).not.toContain("opaque-encrypted-reasoning");
    expect(JSON.stringify(result)).not.toContain("plaintext-reasoning");
    expect(result.core).toMatchObject({
      status: "completed",
      providerCallCount: 3,
      toolCallCount: 2,
      assistantText: "The earlier notes mention a walk.",
      stopReason: null,
    });
  });

  it("uses no-tools choice on the last provider attempt while tool budget remains", async () => {
    const conversation = personalWireInput();
    const source = syntheticSourceRef(conversation, "message-final-attempt");
    const readSource = vi.fn<ScopedReadTools["readSource"]>(async () =>
      successfulToolResult("call_read_source_1", [source]),
    );
    const captured: CapturedRequest[] = [];
    const fetch = fakeFetch(
      [reasoningToolResponse(), responseBody("Final direct answer.")],
      captured,
    );

    const result = await runToolTurn(
      conversation,
      fetch,
      toolContinuationFor(readSource, {
        maxProviderAttempts: 2,
        maxToolCalls: 2,
      }),
    );

    expect(parseCapturedBody(captured, 0, 2).tool_choice).toBe("auto");
    expect(parseCapturedBody(captured, 1, 2).tool_choice).toBe("none");
    expect(result.core).toMatchObject({
      status: "completed",
      providerCallCount: 2,
      toolCallCount: 1,
      assistantText: "Final direct answer.",
    });
  });

  it("stops an unexpected tool result after an initial final-only request", async () => {
    const conversation = personalWireInput();
    const source = syntheticSourceRef(conversation, "message-final-only-guard");
    const readSource = vi.fn<ScopedReadTools["readSource"]>(async () =>
      successfulToolResult("call_read_source_1", [source]),
    );
    const captured: CapturedRequest[] = [];
    const fetch = fakeFetch([reasoningToolResponse()], captured);

    const result = await runToolTurn(
      conversation,
      fetch,
      toolContinuationFor(readSource, {
        maxProviderAttempts: 2,
        maxToolCalls: 2,
      }),
      { initialToolChoice: "none" },
    );

    expect(parseCapturedBody(captured, 0, 1).tool_choice).toBe("none");
    expect(readSource).not.toHaveBeenCalled();
    expect(result.providerOutcomeKind).toBe("tool_continuation");
    expect(result.core).toMatchObject({
      status: "stopped",
      providerCallCount: 1,
      toolCallCount: 0,
      assistantText: null,
    });
  });

  it("isolates replay state when a later run reuses the raw boundary", async () => {
    const conversation = personalWireInput();
    const source = syntheticSourceRef(conversation, "message-run-isolation-1");
    const readSource = vi.fn<ScopedReadTools["readSource"]>(async () =>
      successfulToolResult("call_read_source_1", [source]),
    );
    const captured: CapturedRequest[] = [];
    const fetch = fakeFetch(
      [
        reasoningToolResponse(),
        responseBody("First run reply."),
        responseBody("Fresh run reply."),
      ],
      captured,
    );
    const boundary = boundaryFor(fetch);

    const firstResult = await runToolTurn(
      conversation,
      fetch,
      toolContinuationFor(readSource),
      { boundary },
    );
    const secondResult = await runOpenClawConversationTurn({
      conversation,
      attempt: {
        attemptId: "attempt-loop-1",
        ordinal: 1,
        purpose: "reply",
      },
      allowedReturnedModels: [conversation.profile.requestedModel],
      boundary,
      observedAt,
      now: () => 1_794_154_400_000,
    });

    const firstRequest = parseCapturedBody(captured, 0, 3);
    const firstContinuation = parseCapturedBody(captured, 1, 3);
    const secondRunRequest = parseCapturedBody(captured, 2, 3);
    expect(firstContinuation.input.length).toBeGreaterThan(
      firstRequest.input.length,
    );
    expect(secondRunRequest.input).toEqual(firstRequest.input);
    expect(JSON.stringify(secondRunRequest)).not.toContain(
      "opaque-encrypted-reasoning-canary",
    );
    expect(JSON.stringify(secondRunRequest)).not.toContain(
      "call_read_source_1",
    );
    expect(firstResult.observations).toHaveLength(2);
    expect(secondResult.observations).toHaveLength(1);
    expect(secondResult.nativeReplyCandidate).toMatchObject({
      text: "Fresh run reply.",
    });
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(readSource).toHaveBeenCalledTimes(1);
  });

  it("does not let preparation mutate the staged preview or observations", async () => {
    const conversation = personalWireInput();
    const source = syntheticSourceRef(
      conversation,
      "message-preview-mutation-1",
    );
    const readSource = vi.fn<ScopedReadTools["readSource"]>(async () =>
      successfulToolResult("call_read_source_1", [source]),
    );
    let originalPreviewRequest: unknown;
    const prepareSnapshot = vi.fn(
      async (proposal: ContextSnapshot, preview: unknown) => {
        const mutablePreview = preview as {
          serializedRequest: string;
          priorObservations: Array<Record<string, unknown>>;
        };
        originalPreviewRequest = JSON.parse(mutablePreview.serializedRequest);
        mutablePreview.serializedRequest = "{}";
        const firstObservation = mutablePreview.priorObservations[0];
        if (firstObservation === undefined) {
          throw new Error("expected a prior observation in preview");
        }
        Reflect.set(firstObservation, "attemptId", "tampered-attempt");
        return defaultPreparedSnapshot(proposal);
      },
    );
    const captured: CapturedRequest[] = [];
    const fetch = fakeFetch(
      [reasoningToolResponse(), responseBody("Preview stayed isolated.")],
      captured,
    );

    const result = await runToolTurn(
      conversation,
      fetch,
      toolContinuationFor(readSource, { prepareSnapshot }),
    );

    const actualContinuation = parseCapturedBody(captured, 1, 2);
    expect(actualContinuation).toEqual(originalPreviewRequest);
    expect(result.observations.map(({ attemptId }) => attemptId)).toEqual([
      "attempt-loop-1",
      "attempt-loop-2",
    ]);
    expect(result.nativeReplyCandidate).toMatchObject({
      text: "Preview stayed isolated.",
    });
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(readSource).toHaveBeenCalledTimes(1);
    expect(prepareSnapshot).toHaveBeenCalledTimes(1);
  });

  it("preserves C6 and stops when preparation mutates preview then throws", async () => {
    const conversation = personalWireInput();
    const source = syntheticSourceRef(conversation, "message-preview-throw-1");
    const readSource = vi.fn<ScopedReadTools["readSource"]>(async () =>
      successfulToolResult("call_read_source_1", [source]),
    );
    const prepareCanary = "synthetic-preview-prepare-canary";
    const prepareSnapshot = vi.fn(
      async (_proposal: ContextSnapshot, preview: unknown) => {
        const mutablePreview = preview as {
          serializedRequest: string;
          priorObservations: Array<Record<string, unknown>>;
        };
        mutablePreview.serializedRequest = "{}";
        const firstObservation = mutablePreview.priorObservations[0];
        if (firstObservation !== undefined) {
          Reflect.set(firstObservation, "attemptId", "tampered-attempt");
        }
        throw new Error(prepareCanary);
      },
    );
    const allocateNextAttempt = vi.fn(() => ({
      attemptId: "attempt-loop-2",
      ordinal: 2,
      purpose: "tool_continuation" as const,
    }));
    const captured: CapturedRequest[] = [];
    const fetch = fakeFetch(reasoningToolResponse(), captured);

    const result = await runToolTurn(
      conversation,
      fetch,
      toolContinuationFor(readSource, {
        prepareSnapshot,
        allocateNextAttempt,
      }),
    );

    parseCapturedBody(captured);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(readSource).toHaveBeenCalledTimes(1);
    expect(prepareSnapshot).toHaveBeenCalledTimes(1);
    expect(allocateNextAttempt).not.toHaveBeenCalled();
    expect(result.observations).toHaveLength(1);
    expect(result.observations[0]).toMatchObject({
      attemptId: "attempt-loop-1",
      outcome: "completed",
      usage: { inputTokens: 18, outputTokens: 6, final: true },
    });
    expect(result.nativeReplyCandidate).toBeNull();
    expect(result.core).toMatchObject({
      status: "stopped",
      providerCallCount: 1,
      toolCallCount: 1,
      assistantText: null,
      stopReason: "bridge_error",
    });
    expect(JSON.stringify(result)).not.toContain(prepareCanary);
  });

  it("uses the captured raw execute method when the caller replaces it during a tool wait", async () => {
    const conversation = personalWireInput();
    const source = syntheticSourceRef(
      conversation,
      "message-boundary-capture-1",
    );
    let markStarted!: () => void;
    const toolStarted = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    let releaseTool!: () => void;
    const toolGate = new Promise<void>((resolve) => {
      releaseTool = resolve;
    });
    const readSource = vi.fn<ScopedReadTools["readSource"]>(
      async (_arguments, serverContext) => {
        markStarted();
        await toolGate;
        return successfulToolResult(serverContext.callId, [source]);
      },
    );
    const captured: CapturedRequest[] = [];
    const fetch = fakeFetch(
      [
        readSourceToolResponse(source.sourceId),
        responseBody("Captured delegate reply."),
      ],
      captured,
    );
    const boundary = boundaryFor(fetch);
    const replacementExecute = vi.fn(async () => {
      throw new Error("replacement boundary method must not run");
    });
    const pending = runToolTurn(
      conversation,
      fetch,
      toolContinuationFor(readSource),
      { boundary },
    );

    await toolStarted;
    expect(Reflect.set(boundary, "execute", replacementExecute)).toBe(true);
    releaseTool();
    const result = await pending;

    parseCapturedBody(captured, 1, 2);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(replacementExecute).not.toHaveBeenCalled();
    expect(readSource).toHaveBeenCalledTimes(1);
    expect(result.observations).toHaveLength(2);
    expect(result.nativeReplyCandidate).toMatchObject({
      text: "Captured delegate reply.",
    });
    expect(result.core).toMatchObject({
      status: "completed",
      providerCallCount: 2,
      toolCallCount: 1,
    });
  });

  it("starts a new provider frame with completed tools and continues without rerunning them", async () => {
    const original = personalWireInput();
    const triggerSeq = BigInt(original.turn.trigger.source.seq);
    const canonicalMessages = original.snapshot.messages.filter(
      (message) =>
        message.sourceRef !== null &&
        BigInt(message.sourceRef.seq) <= triggerSeq,
    );
    const checkpoint = original.snapshot.checkpoint;
    if (checkpoint === null) {
      throw new Error("expected the fixture checkpoint");
    }
    const canonicalRefs = canonicalMessages.flatMap((message) =>
      message.sourceRef === null ? [] : [message.sourceRef],
    );
    const initialDependencies = [...checkpoint.sourceRefs, ...canonicalRefs];
    const firstToolSource = checkpoint.sourceRefs[0];
    if (firstToolSource === undefined) {
      throw new Error("expected a checkpoint source for the read tool");
    }
    const firstConversation = {
      ...original,
      scope: {
        ...original.scope,
        dependencyRefs: initialDependencies,
      },
      snapshot: {
        ...original.snapshot,
        messages: canonicalMessages,
        dependencies: initialDependencies,
      },
    };
    const firstCallId = "call_read_source_compacted_frame_1";
    const firstToolText =
      "Exact prior-frame source excerpt: the plan was a walk.";
    const firstToolResult: ToolResult = {
      callId: firstCallId,
      status: "ok",
      items: [
        {
          ref: firstToolSource,
          text: firstToolText,
          isExcerpt: false,
          nextCursor: null,
        },
      ],
      nextCursor: null,
      truncated: false,
      reason: null,
    };
    const firstReadSource = vi.fn<ScopedReadTools["readSource"]>(
      async (_arguments, serverContext) => ({
        ...firstToolResult,
        callId: serverContext.callId,
      }),
    );
    const capturedFrame: CompletedToolFrame[] = [];
    const firstCaptured: CapturedRequest[] = [];
    const firstFetch = fakeFetch(
      reasoningToolResponse({
        reasoningId: "rs_prior_frame_1",
        encryptedContent: "opaque-prior-frame-reasoning",
        summaryCanary: "plaintext-prior-frame-reasoning",
        contentCanary: "plaintext-prior-frame-content",
        narrationId: "msg_prior_frame_narration",
        narration: "I will check the earlier note before answering.",
        functionCallId: firstCallId,
        functionCallItemId: "fc_prior_frame_read_source",
        functionName: "read_source",
        functionArguments: {
          sourceId: firstToolSource.sourceId,
          revision: firstToolSource.revision,
          cursor: null,
        },
      }),
      firstCaptured,
    );
    const captureAndStop = vi.fn(
      async (proposal: ContextSnapshot, preview: ProviderRequestPreview) => {
        capturedFrame.push(
          captureCompletedToolFrame(
            { ...firstConversation, snapshot: proposal },
            preview,
          ),
        );
        throw new Error("captured prior frame for the next turn");
      },
    );

    const firstResult = await runToolTurn(
      firstConversation,
      firstFetch,
      toolContinuationFor(firstReadSource, {
        prepareSnapshot: captureAndStop,
        maxProviderAttempts: 3,
        maxToolCalls: 2,
      }),
    );

    const frame = capturedFrame[0];
    if (frame === undefined) {
      throw new Error("the first real tool result did not produce a frame");
    }
    expect(firstFetch).toHaveBeenCalledTimes(1);
    expect(firstReadSource).toHaveBeenCalledTimes(1);
    expect(captureAndStop).toHaveBeenCalledTimes(1);
    expect(firstResult).toMatchObject({
      providerOutcomeKind: "tool_continuation",
      observations: [{ attemptId: "attempt-loop-1", outcome: "completed" }],
      core: {
        status: "stopped",
        providerCallCount: 1,
        toolCallCount: 1,
        stopReason: "bridge_error",
      },
    });

    const triggerMessage = canonicalMessages.find(
      (message) => message.id === original.turn.trigger.source.sourceId,
    );
    if (triggerMessage === undefined) {
      throw new Error("the canonical fixture is missing its trigger");
    }
    const checkpointPrefixRefs = [
      ...checkpoint.sourceRefs,
      ...canonicalMessages.flatMap((message) =>
        message.sourceRef !== null && BigInt(message.sourceRef.seq) <= 4n
          ? [message.sourceRef]
          : [],
      ),
    ];
    const compactedConversation = {
      ...firstConversation,
      snapshot: {
        ...firstConversation.snapshot,
        snapshotId: "snapshot-personal-compacted-frame-2",
        checkpoint: {
          ...checkpoint,
          revision: "5",
          throughSeq: "4",
          summary: "The earlier suggestion was a gentle walk.",
          sourceRefs: checkpointPrefixRefs,
        },
        messages: [triggerMessage, ...frame.messages],
        dependencies: [...checkpointPrefixRefs, original.turn.trigger.source],
        manifestDigest: "f".repeat(64),
      },
    };
    const invalidFrameCaptured: CapturedRequest[] = [];
    const invalidFrameFetch = fakeFetch(
      responseBody("a mismatched frame must not be sent"),
      invalidFrameCaptured,
    );
    const mismatchedFrame: CompletedToolFrame = {
      ...frame,
      contextBinding: {
        ...frame.contextBinding,
        scopeDigest: "0".repeat(64),
      },
    };
    await expect(
      runToolTurn(
        compactedConversation,
        invalidFrameFetch,
        toolContinuationFor(async () => {
          throw new Error("invalid frame must stop before read_source");
        }),
        {
          attempt: {
            attemptId: "attempt-invalid-frame-3",
            ordinal: 3,
            purpose: "tool_continuation",
          },
          completedToolFrame: mismatchedFrame,
        },
      ),
    ).rejects.toThrow("OpenAI conversation replay is not supported.");
    expect(invalidFrameFetch).not.toHaveBeenCalled();
    expect(invalidFrameCaptured).toHaveLength(0);

    const expectedFirstPreview = createCompactedConversationRequestPreview(
      compactedConversation,
      frame,
    );
    const secondCallId = "call_search_history_compacted_frame_2";
    const secondToolSource = firstToolSource;
    const secondSearchHistory = vi.fn<ScopedReadTools["searchHistory"]>(
      async (_arguments, serverContext) =>
        successfulToolResult(serverContext.callId, [secondToolSource]),
    );
    const rerunReadSource = vi.fn<ScopedReadTools["readSource"]>(async () => {
      throw new Error("the completed prior-frame tool must not be rerun");
    });
    const secondPreparedProposals: ContextSnapshot[] = [];
    const secondPreviewObservations: string[] = [];
    const secondPrepareSnapshot = vi.fn(
      async (proposal: ContextSnapshot, preview: ProviderRequestPreview) => {
        secondPreparedProposals.push(proposal);
        secondPreviewObservations.push(
          ...preview.priorObservations.map(({ attemptId }) => attemptId),
        );
        return defaultPreparedSnapshot(proposal);
      },
    );
    const secondCaptured: CapturedRequest[] = [];
    const secondFetch = fakeFetch(
      [
        reasoningToolResponse({
          reasoningId: "rs_current_frame_2",
          encryptedContent: "opaque-current-frame-reasoning",
          summaryCanary: "plaintext-current-frame-reasoning",
          contentCanary: "plaintext-current-frame-content",
          narrationId: "msg_current_frame_narration",
          narration: "The search confirms the earlier walk suggestion.",
          functionCallId: secondCallId,
          functionCallItemId: "fc_current_frame_search",
          functionName: "search_history",
          functionArguments: { cursor: null, query: "walk" },
        }),
        responseBody("The earlier note recommended a walk."),
      ],
      secondCaptured,
    );
    const acceptedAttemptIds: string[] = [];
    const secondResult = await runToolTurn(
      compactedConversation,
      secondFetch,
      toolContinuationFor(rerunReadSource, {
        searchHistory: secondSearchHistory,
        prepareSnapshot: secondPrepareSnapshot,
        allocateNextAttempt: () => ({
          attemptId: "attempt-compacted-frame-4",
          ordinal: 4,
          purpose: "tool_continuation",
        }),
        maxProviderAttempts: 2,
        maxToolCalls: 1,
      }),
      {
        attempt: {
          attemptId: "attempt-compacted-frame-3",
          ordinal: 3,
          purpose: "tool_continuation",
        },
        completedToolFrame: frame,
        onProviderOutcome: async (outcome: unknown) => {
          if (
            typeof outcome === "object" &&
            outcome !== null &&
            "observation" in outcome &&
            typeof outcome.observation === "object" &&
            outcome.observation !== null &&
            "attemptId" in outcome.observation &&
            typeof outcome.observation.attemptId === "string"
          ) {
            acceptedAttemptIds.push(outcome.observation.attemptId);
          }
          return { status: "accepted" };
        },
      },
    );

    const actualFirstRequest = JSON.parse(
      secondCaptured[0]?.body ?? "null",
    ) as {
      input: Record<string, unknown>[];
    };
    const actualContinuation = JSON.parse(
      secondCaptured[1]?.body ?? "null",
    ) as {
      input: Record<string, unknown>[];
    };
    const expectedFirstRequest = JSON.parse(
      expectedFirstPreview.serializedRequest,
    ) as { input: Record<string, unknown>[] };
    expect(actualFirstRequest).toEqual(expectedFirstRequest);
    expect(actualFirstRequest.input.slice(-frame.providerItems.length)).toEqual(
      frame.providerItems,
    );
    expect(actualFirstRequest.input).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: "message",
          role: "assistant",
          content: [
            expect.objectContaining({
              type: "output_text",
              text: "I will check the earlier note before answering.",
            }),
          ],
        }),
        expect.objectContaining({
          type: "function_call",
          call_id: firstCallId,
          name: "read_source",
        }),
        expect.objectContaining({
          type: "function_call_output",
          call_id: firstCallId,
          output: JSON.stringify(firstToolResult),
        }),
      ]),
    );
    expect(JSON.stringify(actualFirstRequest)).toContain(
      "What was the second suggestion?",
    );
    expect(JSON.stringify(actualFirstRequest)).not.toContain(
      "opaque-prior-frame-reasoning",
    );
    expect(JSON.stringify(actualFirstRequest)).not.toContain(
      "plaintext-prior-frame-reasoning",
    );
    expect(JSON.stringify(actualFirstRequest)).not.toContain(
      "raw-thinking-canary-not-for-wire",
    );
    expect(JSON.stringify(actualFirstRequest)).not.toContain(
      "A queued answer after the trigger.",
    );
    expect(
      actualFirstRequest.input.filter(
        (item) => item.type === "function_call" && item.call_id === firstCallId,
      ),
    ).toHaveLength(1);
    expect(
      actualContinuation.input.slice(0, actualFirstRequest.input.length),
    ).toEqual(actualFirstRequest.input);
    expect(JSON.stringify(actualContinuation)).toContain(
      "opaque-current-frame-reasoning",
    );
    expect(
      actualContinuation.input.filter(
        (item) => item.type === "function_call" && item.call_id === firstCallId,
      ),
    ).toHaveLength(1);
    expect(
      actualContinuation.input.filter(
        (item) =>
          item.type === "function_call_output" && item.call_id === firstCallId,
      ),
    ).toHaveLength(1);
    expect(
      actualContinuation.input.find(
        (item) =>
          item.type === "function_call" && item.call_id === secondCallId,
      ),
    ).toMatchObject({ name: "search_history" });
    expect(
      actualContinuation.input.find(
        (item) =>
          item.type === "function_call_output" && item.call_id === secondCallId,
      ),
    ).toMatchObject({
      output: JSON.stringify(
        successfulToolResult(secondCallId, [secondToolSource]),
      ),
    });
    expect(secondPreparedProposals[0]?.messages).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: "runtime-tool-assistant-3",
          role: "assistant",
          toolCalls: [expect.objectContaining({ callId: secondCallId })],
        }),
        expect.objectContaining({
          id: "runtime-tool-result-" + secondCallId,
          role: "tool",
          toolCallId: secondCallId,
        }),
      ]),
    );
    expect(secondPreviewObservations).toEqual([
      "attempt-loop-1",
      "attempt-compacted-frame-3",
    ]);
    expect(secondResult.observations.map(({ attemptId }) => attemptId)).toEqual(
      ["attempt-compacted-frame-3", "attempt-compacted-frame-4"],
    );
    expect(acceptedAttemptIds).toEqual([
      "attempt-compacted-frame-3",
      "attempt-compacted-frame-4",
    ]);
    expect(secondResult).toMatchObject({
      providerOutcomeKind: "reply",
      nativeReplyCandidate: {
        text: "The earlier note recommended a walk.",
      },
      core: {
        status: "completed",
        providerCallCount: 2,
        toolCallCount: 1,
      },
    });
    expect(firstReadSource).toHaveBeenCalledTimes(1);
    expect(rerunReadSource).not.toHaveBeenCalled();
    expect(secondSearchHistory).toHaveBeenCalledTimes(1);
    expect(firstFetch).toHaveBeenCalledTimes(1);
    expect(secondFetch).toHaveBeenCalledTimes(2);
  });

  it("allows a final reply when no tool calls remain", async () => {
    const conversation = personalWireInput();
    const readSource = vi.fn<ScopedReadTools["readSource"]>(async () => {
      throw new Error("a zero-tool budget must not execute read_source");
    });
    const captured: CapturedRequest[] = [];
    const fetch = fakeFetch(
      responseBody("Reply with no tools remaining."),
      captured,
    );

    const result = await runToolTurn(
      conversation,
      fetch,
      toolContinuationFor(readSource, { maxToolCalls: 0 }),
    );

    parseCapturedBody(captured);
    expect(result).toMatchObject({
      providerOutcomeKind: "reply",
      nativeReplyCandidate: { text: "Reply with no tools remaining." },
      core: {
        status: "completed",
        providerCallCount: 1,
        toolCallCount: 0,
      },
    });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(readSource).not.toHaveBeenCalled();
  });

  it("stops a new tool call before execution when no tool calls remain", async () => {
    const conversation = personalWireInput();
    const readSource = vi.fn<ScopedReadTools["readSource"]>(async () => {
      throw new Error("a zero-tool budget must stop before the callback");
    });
    const captured: CapturedRequest[] = [];
    const fetch = fakeFetch(readSourceToolResponse(), captured);

    const result = await runToolTurn(
      conversation,
      fetch,
      toolContinuationFor(readSource, { maxToolCalls: 0 }),
    );

    parseCapturedBody(captured);
    expect(result).toMatchObject({
      providerOutcomeKind: "tool_continuation",
      nativeReplyCandidate: null,
      observations: [{ attemptId: "attempt-loop-1", outcome: "completed" }],
      core: {
        status: "stopped",
        providerCallCount: 1,
        toolCallCount: 0,
        stopReason: "loop_guard",
      },
    });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(readSource).not.toHaveBeenCalled();
  });

  it.each([
    ["negative", -1],
    ["fractional", 0.5],
    ["unsafe", Number.MAX_SAFE_INTEGER + 1],
  ])(
    "rejects %s remaining-tool limit before provider I/O",
    async (_kind, maxToolCalls) => {
      const conversation = personalWireInput();
      const readSource = vi.fn<ScopedReadTools["readSource"]>(async () => {
        throw new Error("invalid limits must not execute tools");
      });
      const captured: CapturedRequest[] = [];
      const fetch = fakeFetch(responseBody("must not run"), captured);

      await expect(
        runToolTurn(
          conversation,
          fetch,
          toolContinuationFor(readSource, { maxToolCalls }),
        ),
      ).rejects.toThrow("maxToolCalls must be a non-negative safe integer.");
      expect(fetch).not.toHaveBeenCalled();
      expect(readSource).not.toHaveBeenCalled();
    },
  );
});
