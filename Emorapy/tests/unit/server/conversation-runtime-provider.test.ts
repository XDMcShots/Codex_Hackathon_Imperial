import { describe, expect, it, vi } from "vitest";

import { createHardenedOpenAIResponsesRawBoundary } from "@/server/ai/openai/hardened-openai-responses-boundary";
import {
  attemptObservationSchema,
  conversationProviderOutcomeSchema,
  replyCandidateSchema,
} from "@/server/ai/conversation-runtime/contracts/outcome";
import { executeOpenAIConversation } from "@/server/ai/conversation-runtime/openai-provider";
import {
  personalWireInput,
  sharedWireInput,
} from "../../fixtures/conversation-runtime/wire";

const syntheticApiKey = "synthetic-openai-provider-canary-key";
const responsesUrl = "https://api.openai.com/v1/responses";
const observedAt = () => "2026-11-08T16:00:00.000Z";

type FetchResponse = Readonly<{
  status?: number;
  body?: unknown;
  rawBody?: string;
}>;
type CapturedRequest = Readonly<{ url: string; body: string }>;

function responseBody(overrides: Record<string, unknown> = {}) {
  return {
    id: "resp_synthetic_provider",
    object: "response",
    status: "completed",
    model: "gpt-5.6-sol",
    output: [
      {
        id: "msg_synthetic_provider",
        type: "message",
        role: "assistant",
        status: "completed",
        content: [
          { type: "output_text", text: "A concise answer.", annotations: [] },
        ],
      },
    ],
    usage: {
      input_tokens: 21,
      input_tokens_details: { cached_tokens: 5, cache_write_tokens: 0 },
      output_tokens: 8,
      output_tokens_details: { reasoning_tokens: 2 },
      total_tokens: 29,
    },
    ...overrides,
  };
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
  responses: readonly FetchResponse[],
  captured: CapturedRequest[],
) {
  let next = 0;
  return vi.fn<typeof globalThis.fetch>(async (input, init) => {
    let body = typeof init?.body === "string" ? init.body : "";
    if (body.length === 0 && input instanceof Request) {
      body = await input.clone().text();
    }
    captured.push({
      url: input instanceof Request ? input.url : String(input),
      body,
    });
    const item = responses[next++];
    if (!item) throw new Error("unexpected fake fetch call");
    return new Response(
      item.rawBody ?? JSON.stringify(item.body ?? responseBody()),
      {
        status: item.status ?? 200,
        headers: {
          "content-type": "application/json",
          "x-request-id": "req_synthetic_provider",
        },
      },
    );
  });
}

function execute(
  request: ReturnType<typeof personalWireInput>,
  fetch: typeof globalThis.fetch,
  options: Readonly<{
    attemptId?: string;
    ordinal?: number;
    purpose?: "reply" | "tool_continuation";
    allowedReturnedModels?: readonly string[];
    observedAt?: () => string;
    abortSignal?: AbortSignal;
  }> = {},
) {
  return executeOpenAIConversation({
    ...request,
    attempt: {
      attemptId: options.attemptId ?? "attempt-provider-1",
      ordinal: options.ordinal ?? 1,
      purpose: options.purpose ?? "reply",
    },
    allowedReturnedModels: options.allowedReturnedModels ?? ["gpt-5.6-sol"],
    boundary: boundaryFor(fetch),
    observedAt: options.observedAt ?? observedAt,
    ...(options.abortSignal ? { abortSignal: options.abortSignal } : {}),
  });
}

function typedPersonalWireInput() {
  const input = personalWireInput();
  return {
    ...input,
    profile: {
      ...input.profile,
      responseFormat: "emorapy_private_result_v1" as const,
    },
  };
}

function expectStrictOutcome(value: unknown) {
  const parsed = conversationProviderOutcomeSchema.safeParse(value);
  expect(parsed.success).toBe(true);
  if (!parsed.success) return;
  expect(
    conversationProviderOutcomeSchema.safeParse({
      ...parsed.data,
      unexpectedCanary: true,
    }).success,
  ).toBe(false);
}

describe("conversation runtime OpenAI provider outcome", () => {
  it("parses normal Personal typed output into reply/1 text", async () => {
    const captured: CapturedRequest[] = [];
    const text = JSON.stringify({
      userVisibleText: "A typed answer.",
      safetyCheckRequested: false,
    });
    const fetch = fakeFetch(
      [
        {
          body: responseBody({
            output: [
              {
                id: "msg_typed_normal",
                type: "message",
                role: "assistant",
                status: "completed",
                content: [{ type: "output_text", text, annotations: [] }],
              },
            ],
          }),
        },
      ],
      captured,
    );

    const outcome = await execute(typedPersonalWireInput(), fetch);

    expect(outcome).toMatchObject({
      kind: "reply",
      reply: { text: "A typed answer." },
    });
    expect(captured).toHaveLength(1);
    expect(JSON.parse(captured[0]!.body)).toMatchObject({
      text: {
        format: {
          type: "json_schema",
          name: "emorapy_private_result_v1",
          strict: true,
        },
      },
    });
  });

  it("returns a content-free safety signal for a valid Personal typed result", async () => {
    const captured: CapturedRequest[] = [];
    const fetch = fakeFetch(
      [
        {
          body: responseBody({
            output: [
              {
                id: "msg_typed_signal",
                type: "message",
                role: "assistant",
                status: "completed",
                content: [
                  {
                    type: "output_text",
                    text: JSON.stringify({
                      userVisibleText: "Private signal canary.",
                      safetyCheckRequested: true,
                    }),
                    annotations: [],
                  },
                ],
              },
              {
                id: "fc_ignored_by_signal",
                type: "function_call",
                call_id: "call_ignored_by_signal",
                name: "search_history",
                arguments: '{"query":"private canary","cursor":null}',
                status: "completed",
              },
            ],
          }),
        },
      ],
      captured,
    );

    const outcome = await execute(typedPersonalWireInput(), fetch);

    expect(outcome).toMatchObject({
      kind: "safety_signal",
      signal: "private_safety_check_requested",
      observation: {
        purpose: "reply",
        sendState: "sent",
        outcome: "completed",
      },
    });
    expect(JSON.stringify(outcome)).not.toContain("Private signal canary.");
    expect(captured).toHaveLength(1);
  });

  it("keeps natural-language prelude run-local when a typed response calls a tool", async () => {
    const captured: CapturedRequest[] = [];
    const fetch = fakeFetch(
      [
        {
          body: responseBody({
            output: [
              {
                id: "msg_tool_prelude",
                type: "message",
                role: "assistant",
                status: "completed",
                content: [
                  {
                    type: "output_text",
                    text: "I will check that.",
                    annotations: [],
                  },
                ],
              },
              {
                id: "fc_typed_lookup",
                type: "function_call",
                call_id: "call_typed_lookup",
                name: "search_history",
                arguments: '{"query":"earlier suggestion","cursor":null}',
                status: "completed",
              },
            ],
          }),
        },
      ],
      captured,
    );

    const outcome = await execute(typedPersonalWireInput(), fetch, {
      purpose: "tool_continuation",
    });

    expect(outcome).toMatchObject({
      kind: "tool_continuation",
      calls: [{ callId: "call_typed_lookup", name: "search_history" }],
    });
    expect(outcome).not.toHaveProperty("reply");
    expect(captured).toHaveLength(1);
  });

  it("does not interpret JSON-looking plain-profile text as a safety signal", async () => {
    const outputText = JSON.stringify({
      userVisibleText: "Ordinary quoted JSON.",
      safetyCheckRequested: true,
    });
    const fetch = fakeFetch(
      [
        {
          body: responseBody({
            output: [
              {
                id: "msg_plain_json",
                type: "message",
                role: "assistant",
                status: "completed",
                content: [
                  { type: "output_text", text: outputText, annotations: [] },
                ],
              },
            ],
          }),
        },
      ],
      [],
    );

    const outcome = await execute(personalWireInput(), fetch);

    expect(outcome).toMatchObject({
      kind: "reply",
      reply: { text: outputText },
    });
  });

  it("rejects malformed typed JSON as a provider response failure", async () => {
    const fetch = fakeFetch(
      [
        {
          body: responseBody({
            output: [
              {
                id: "msg_bad_typed_json",
                type: "message",
                role: "assistant",
                status: "completed",
                content: [
                  {
                    type: "output_text",
                    text: '{"userVisibleText":"missing boolean"}',
                    annotations: [],
                  },
                ],
              },
            ],
          }),
        },
      ],
      [],
    );

    const outcome = await execute(typedPersonalWireInput(), fetch);

    expect(outcome).toMatchObject({
      kind: "failed_known",
      reason: "provider_invalid_response",
    });
  });

  it("returns a Personal reply with server-bound identity and actual usage", async () => {
    const captured: CapturedRequest[] = [];
    const fetch = fakeFetch([{}], captured);

    const outcome = await execute(personalWireInput(), fetch);

    expect(outcome.kind).toBe("reply");
    if (outcome.kind !== "reply") throw new Error("expected reply outcome");
    expect(outcome.reply).toEqual({
      schemaVersion: "reply/1",
      operationId: "operation-personal-1",
      attemptId: "attempt-provider-1",
      snapshotId: "snapshot-personal-1",
      replyToTriggerId: "message-trigger",
      text: "A concise answer.",
      citedSourceRefs: [],
      proposedCaseDelta: null,
    });
    expectStrictOutcome(outcome);
    expect(outcome.observation).toMatchObject({
      schemaVersion: "attempt/2",
      effectiveServiceTier: null,
      operationId: "operation-personal-1",
      attemptId: "attempt-provider-1",
      purpose: "reply",
      ordinal: 1,
      snapshotId: "snapshot-personal-1",
      provider: "openai",
      modelProfileRevision: "model-profile-1",
      returnedModel: "gpt-5.6-sol",
      providerRequestId: "req_synthetic_provider",
      httpStatus: 200,
      sendState: "sent",
      outcome: "completed",
      usage: {
        inputTokens: 21,
        cachedInputTokens: 5,
        cacheWriteTokens: 0,
        cacheWrite30mTokens: null,
        cacheWrite12hTokens: null,
        outputTokens: 8,
        reasoningTokens: 2,
        totalTokens: 29,
        final: true,
        tokenSemanticsRevision: "openai_responses_tokens/2",
        rateRevision: null,
      },
      observedAt: observedAt(),
    });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(captured[0]?.url).toBe(responsesUrl);
    expect(JSON.parse(captured[0]!.body)).toMatchObject({
      model: "gpt-5.6-sol",
      store: false,
      stream: false,
    });
  });

  it("records actual service tier and cache-write TTLs from one SDK response", async () => {
    const captured: CapturedRequest[] = [];
    const fetch = fakeFetch(
      [
        {
          body: responseBody({
            service_tier: "priority",
            usage: {
              input_tokens: 21,
              input_tokens_details: {
                cached_tokens: 5,
                cache_write_tokens: 9,
                cache_write_tokens_details: {
                  ttl_30m_tokens: 4,
                  ttl_12h_tokens: 2,
                },
              },
              output_tokens: 8,
              output_tokens_details: { reasoning_tokens: 2 },
              total_tokens: 29,
            },
          }),
        },
      ],
      captured,
    );

    const outcome = await execute(personalWireInput(), fetch);

    expect(outcome.kind).toBe("reply");
    expect(outcome.observation).toMatchObject({
      schemaVersion: "attempt/2",
      effectiveServiceTier: "priority",
      usage: {
        cacheWriteTokens: 9,
        cacheWrite30mTokens: 4,
        cacheWrite12hTokens: 2,
        tokenSemanticsRevision: "openai_responses_tokens/2",
      },
    });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(captured).toHaveLength(1);
    const request = JSON.parse(captured[0]!.body) as Record<string, unknown>;
    expect(request).toMatchObject({ model: "gpt-5.6-sol", store: false });
    expect(request).not.toHaveProperty("cache_write_tokens");
    expect(request).not.toHaveProperty("cache_write_tokens_details");
  });

  it("keeps missing and malformed cache metadata null while preserving zero", async () => {
    const fetch = fakeFetch(
      [
        { body: responseBody({ service_tier: null }) },
        {
          body: responseBody({
            service_tier: 17,
            usage: {
              input_tokens: 21,
              input_tokens_details: {
                cached_tokens: 5,
                cache_write_tokens: Number.MAX_SAFE_INTEGER + 1,
                cache_write_tokens_details: {
                  ttl_30m_tokens: -1,
                  ttl_12h_tokens: "5",
                },
              },
              output_tokens: 8,
              output_tokens_details: { reasoning_tokens: 2 },
              total_tokens: 29,
            },
          }),
        },
      ],
      [],
    );

    const missing = await execute(personalWireInput(), fetch);
    const invalid = await execute(personalWireInput(), fetch, {
      attemptId: "attempt-provider-invalid-cache-1",
      ordinal: 2,
    });

    expect(missing.observation).toMatchObject({
      schemaVersion: "attempt/2",
      effectiveServiceTier: null,
      usage: {
        cacheWriteTokens: 0,
        cacheWrite30mTokens: null,
        cacheWrite12hTokens: null,
      },
    });
    expect(invalid.observation).toMatchObject({
      schemaVersion: "attempt/2",
      effectiveServiceTier: null,
      usage: {
        cacheWriteTokens: null,
        cacheWrite30mTokens: null,
        cacheWrite12hTokens: null,
      },
    });
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("keeps attempt v1 readable and rejects mixed v1/v2 fields", () => {
    const common = {
      operationId: "operation-versioned-observation",
      attemptId: "attempt-versioned-observation",
      purpose: "reply",
      ordinal: 1,
      snapshotId: "snapshot-versioned-observation",
      provider: "openai",
      modelProfileRevision: "profile-versioned-observation",
      returnedModel: null,
      providerRequestId: null,
      httpStatus: null,
      sendState: "not_sent",
      outcome: "failed_known",
      observedAt: "2026-11-09T13:00:00.000Z",
    };
    const usageV1 = {
      inputTokens: null,
      cachedInputTokens: null,
      outputTokens: null,
      reasoningTokens: null,
      totalTokens: null,
      final: false,
      tokenSemanticsRevision: "openai_responses_tokens/1",
      rateRevision: null,
    };
    const observationV1 = {
      ...common,
      schemaVersion: "attempt/1",
      usage: usageV1,
    };
    const observationV2 = {
      ...common,
      schemaVersion: "attempt/2",
      effectiveServiceTier: null,
      usage: {
        ...usageV1,
        cacheWriteTokens: null,
        cacheWrite30mTokens: null,
        cacheWrite12hTokens: null,
        tokenSemanticsRevision: "openai_responses_tokens/2",
      },
    };

    expect(attemptObservationSchema.safeParse(observationV1).success).toBe(
      true,
    );
    expect(attemptObservationSchema.safeParse(observationV2).success).toBe(
      true,
    );
    expect(
      attemptObservationSchema.safeParse({
        ...observationV1,
        effectiveServiceTier: null,
      }).success,
    ).toBe(false);
    expect(
      attemptObservationSchema.safeParse({
        ...observationV2,
        usage: usageV1,
      }).success,
    ).toBe(false);
    const v2WithoutTier: Record<string, unknown> = { ...observationV2 };
    delete v2WithoutTier.effectiveServiceTier;
    expect(attemptObservationSchema.safeParse(v2WithoutTier).success).toBe(
      false,
    );
    const missingRequiredV2Usage: Record<string, unknown> = {
      ...observationV2.usage,
    };
    delete missingRequiredV2Usage.cacheWrite12hTokens;
    expect(
      attemptObservationSchema.safeParse({
        ...observationV2,
        usage: missingRequiredV2Usage,
      }).success,
    ).toBe(false);
  });

  it("binds a Shared reply to its own operation, snapshot, and trigger", async () => {
    const fetch = fakeFetch([{}], []);

    const outcome = await execute(sharedWireInput(), fetch, {
      attemptId: "attempt-shared-1",
    });

    expect(outcome.kind).toBe("reply");
    if (outcome.kind !== "reply") throw new Error("expected reply outcome");
    expect(outcome.reply).toMatchObject({
      operationId: "operation-shared-1",
      attemptId: "attempt-shared-1",
      snapshotId: "snapshot-shared-1",
      replyToTriggerId: "shared-message-trigger",
    });
  });

  it("accepts only typed CaseDelta shapes on a ReplyCandidate", () => {
    const issue = {
      id: "issue-1",
      summary: "A shared concern.",
      status: "open",
      perspectives: [
        { actorId: "person-1", statement: "I feel unsure.", sourceRefs: [] },
      ],
      hypotheses: [],
      sourceRefs: [],
      supersedes: [],
    };
    const validDelta = {
      baseRevision: "1",
      epoch: "2",
      throughSeq: "5",
      scopeDigest: "b".repeat(64),
      sourceRefs: [],
      changes: [{ op: "upsert_issue", targetId: "issue-1", value: issue }],
    };
    const reply = {
      schemaVersion: "reply/1",
      operationId: "operation-personal-1",
      attemptId: "attempt-provider-1",
      snapshotId: "snapshot-personal-1",
      replyToTriggerId: "message-trigger",
      text: "A concise answer.",
      citedSourceRefs: [],
      proposedCaseDelta: validDelta,
    };

    expect(replyCandidateSchema.safeParse(reply).success).toBe(true);
    expect(
      replyCandidateSchema.safeParse({
        ...reply,
        proposedCaseDelta: {
          ...validDelta,
          changes: [
            {
              op: "patch",
              targetId: "issue-1",
              value: { summary: "arbitrary" },
            },
          ],
        },
      }).success,
    ).toBe(false);
    expect(
      replyCandidateSchema.safeParse({
        ...reply,
        proposedCaseDelta: {
          ...validDelta,
          changes: [
            {
              op: "upsert_issue",
              targetId: "issue-1",
              value: {
                ...issue,
                perspectives: [
                  ...issue.perspectives,
                  {
                    actorId: "person-1",
                    statement: "A duplicate actor.",
                    sourceRefs: [],
                  },
                ],
              },
            },
          ],
        },
      }).success,
    ).toBe(false);
  });

  it("captures reply identity before handing the request to the SDK", async () => {
    const input = personalWireInput();
    const captured: CapturedRequest[] = [];
    const baseFetch = fakeFetch([{}], captured);
    const mutatingFetch = vi.fn<typeof globalThis.fetch>(
      async (request, init) => {
        input.turn.trigger.source.sourceId = "changed-after-send";
        return baseFetch(request, init);
      },
    );

    const outcome = await execute(input, mutatingFetch);

    expect(outcome.kind).toBe("reply");
    if (outcome.kind !== "reply") throw new Error("expected reply outcome");
    expect(outcome.reply.replyToTriggerId).toBe("message-trigger");
    expect(input.turn.trigger.source.sourceId).toBe("changed-after-send");
  });

  it.each([
    { label: "Shared", shared: true, enabled: false, arguments: "{}" },
    {
      label: "Personal without outside context",
      shared: false,
      enabled: false,
      arguments: "{}",
    },
    {
      label: "an owner override",
      shared: false,
      enabled: true,
      arguments: '{"owner":"other"}',
    },
    {
      label: "a prototype override",
      shared: false,
      enabled: true,
      arguments: '{"__proto__":{}}',
    },
  ])("rejects read_todo with $label", async (testCase) => {
    const base = testCase.shared ? sharedWireInput() : typedPersonalWireInput();
    const request: ReturnType<typeof personalWireInput> = {
      ...base,
      policy: { ...base.policy, personalTodoRead: "owner_todo_v1" },
      scope: testCase.enabled
        ? { ...base.scope, personalTodoRead: true }
        : base.scope,
    };
    const captured: CapturedRequest[] = [];
    const outcome = await execute(
      request,
      fakeFetch(
        [
          {
            body: responseBody({
              output: [
                {
                  type: "function_call",
                  call_id: "call_todo",
                  name: "read_todo",
                  arguments: testCase.arguments,
                  status: "completed",
                },
              ],
            }),
          },
        ],
        captured,
      ),
    );
    expect(outcome).toMatchObject({
      kind: "failed_known",
      reason: "provider_invalid_response",
    });
    const wire = JSON.parse(captured[0]!.body);
    expect(wire.tools.map(({ name }: { name: string }) => name)).toEqual(
      testCase.enabled
        ? ["search_history", "read_source", "read_todo"]
        : ["search_history", "read_source"],
    );
  });

  it("returns tool calls as a continuation even when text is also present", async () => {
    const captured: CapturedRequest[] = [];
    const fetch = fakeFetch(
      [
        {
          body: responseBody({
            output: [
              responseBody().output[0],
              {
                id: "fc_synthetic_provider",
                type: "function_call",
                call_id: "call_synthetic_1",
                name: "search_history",
                arguments: '{"query":"walk","cursor":null}',
                status: "completed",
              },
            ],
          }),
        },
      ],
      captured,
    );

    const outcome = await execute(personalWireInput(), fetch, {
      purpose: "tool_continuation",
    });

    expect(outcome.kind).toBe("tool_continuation");
    if (outcome.kind !== "tool_continuation") {
      throw new Error("expected tool continuation");
    }
    expect(outcome.calls).toEqual([
      {
        callId: "call_synthetic_1",
        operationId: "operation-personal-1",
        attemptId: "attempt-provider-1",
        name: "search_history",
        arguments: { query: "walk", cursor: null },
        scopeDigest: "b".repeat(64),
      },
    ]);
    expect(outcome).not.toHaveProperty("reply");
    expect(outcome.observation.purpose).toBe("tool_continuation");
    expect(captured).toHaveLength(1);
    expectStrictOutcome(outcome);
  });

  it("concatenates output text in order and never returns reasoning content", async () => {
    const reasoningCanary = "raw-reasoning-private-canary";
    const fetch = fakeFetch(
      [
        {
          body: responseBody({
            output: [
              {
                id: "reasoning-1",
                type: "reasoning",
                summary: [{ type: "summary_text", text: reasoningCanary }],
              },
              {
                id: "msg-1",
                type: "message",
                role: "assistant",
                status: "completed",
                content: [
                  { type: "output_text", text: "First ", annotations: [] },
                  { type: "output_text", text: "second.", annotations: [] },
                ],
              },
            ],
          }),
        },
      ],
      [],
    );

    const outcome = await execute(personalWireInput(), fetch);

    expect(outcome.kind).toBe("reply");
    if (outcome.kind !== "reply") throw new Error("expected reply outcome");
    expect(outcome.reply.text).toBe("First second.");
    expect(JSON.stringify(outcome)).not.toContain(reasoningCanary);
  });

  it.each([
    [
      "refusal",
      "provider_refusal",
      [{ type: "refusal", refusal: "private refusal canary" }],
    ],
    [
      "incomplete message",
      "provider_incomplete",
      [{ type: "output_text", text: "partial", annotations: [] }],
    ],
  ])(
    "withholds %s while retaining terminal usage",
    async (label, reason, content) => {
      const fetch = fakeFetch(
        [
          {
            body: responseBody({
              status:
                label === "incomplete message" ? "incomplete" : "completed",
              output: [
                {
                  id: "msg_synthetic_provider",
                  type: "message",
                  role: "assistant",
                  status:
                    label === "incomplete message" ? "incomplete" : "completed",
                  content,
                },
              ],
            }),
          },
        ],
        [],
      );

      const outcome = await execute(typedPersonalWireInput(), fetch);

      expect(outcome.kind).toBe("failed_known");
      if (outcome.kind !== "failed_known")
        throw new Error("expected known failure");
      expect(outcome.reason).toBe(reason);
      expect(outcome.observation.usage).toMatchObject({
        inputTokens: 21,
        outputTokens: 8,
        final: true,
      });
    },
  );

  it("preserves each valid usage count and leaves missing or unsafe counts null", async () => {
    const fetch = fakeFetch(
      [
        {
          body: responseBody({
            usage: {
              input_tokens: 21,
              input_tokens_details: {
                cached_tokens: Number.MAX_SAFE_INTEGER + 1,
              },
              output_tokens: -1,
              output_tokens_details: { reasoning_tokens: "2" },
            },
          }),
        },
      ],
      [],
    );

    const outcome = await execute(personalWireInput(), fetch);

    expect(outcome.kind).toBe("reply");
    expect(outcome.observation.usage).toMatchObject({
      inputTokens: 21,
      cachedInputTokens: null,
      outputTokens: null,
      reasoningTokens: null,
      totalTokens: null,
      final: true,
    });
  });

  it("keeps usage unknown when the usage object is absent", async () => {
    const fetch = fakeFetch(
      [
        {
          body: responseBody({ usage: undefined }),
        },
      ],
      [],
    );

    const outcome = await execute(personalWireInput(), fetch);

    expect(outcome.observation.usage).toMatchObject({
      inputTokens: null,
      cachedInputTokens: null,
      outputTokens: null,
      reasoningTokens: null,
      totalTokens: null,
      final: false,
    });
  });

  it("rejects a non-allowlisted returned model but records the actual model", async () => {
    const fetch = fakeFetch(
      [
        {
          body: responseBody({ model: "gpt-synthetic-unapproved" }),
        },
      ],
      [],
    );

    const outcome = await execute(personalWireInput(), fetch);

    expect(outcome.kind).toBe("failed_known");
    expect(outcome.observation.returnedModel).toBe("gpt-synthetic-unapproved");
    expect(outcome).not.toHaveProperty("reply");
  });

  it.each([
    [
      "unknown output",
      [
        {
          type: "message",
          role: "assistant",
          status: "completed",
          content: [
            {
              type: "output_text",
              text: "partial-text-private-canary",
              annotations: [],
            },
          ],
        },
        { type: "web_search_call", id: "private-output-canary" },
      ],
    ],
    [
      "invalid tool JSON",
      [
        {
          id: "fc_synthetic_provider",
          type: "function_call",
          call_id: "call_synthetic_1",
          name: "search_history",
          arguments: "{invalid-json",
          status: "completed",
        },
      ],
    ],
    [
      "duplicate call ids",
      [
        {
          type: "function_call",
          call_id: "duplicate-call-id",
          name: "search_history",
          arguments: "{}",
        },
        {
          type: "function_call",
          call_id: "duplicate-call-id",
          name: "read_source",
          arguments: "{}",
        },
      ],
    ],
  ])("does not publish %s", async (_label, output) => {
    const fetch = fakeFetch(
      [
        {
          body: responseBody({ output }),
        },
      ],
      [],
    );

    const outcome = await execute(personalWireInput(), fetch);

    expect(outcome.kind).toBe("failed_known");
    expect(outcome).not.toHaveProperty("reply");
    expect(JSON.stringify(outcome)).not.toContain("private-output-canary");
    expect(JSON.stringify(outcome)).not.toContain(
      "partial-text-private-canary",
    );
    expect(JSON.stringify(outcome)).not.toContain("invalid-json");
  });

  it("does not call the provider for a pre-aborted request", async () => {
    const captured: CapturedRequest[] = [];
    const fetch = fakeFetch([{}], captured);
    const abortController = new AbortController();
    abortController.abort();

    const outcome = await execute(personalWireInput(), fetch, {
      abortSignal: abortController.signal,
    });

    expect(outcome.kind).toBe("not_sent");
    expect(outcome.observation.sendState).toBe("not_sent");
    expect(outcome.observation).toMatchObject({
      schemaVersion: "attempt/2",
      effectiveServiceTier: null,
      usage: {
        cacheWriteTokens: null,
        cacheWrite30mTokens: null,
        cacheWrite12hTokens: null,
        tokenSemanticsRevision: "openai_responses_tokens/2",
      },
    });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("returns not_sent when the hardened request contract rejects a snapshot", async () => {
    const input = personalWireInput();
    input.snapshot.gaps.push({
      kind: "withdrawn",
      sourceIds: ["message-3"],
      disposition: "stop",
    });
    const fetch = fakeFetch([{}], []);

    const outcome = await execute(input, fetch);

    expect(outcome.kind).toBe("not_sent");
    expect(outcome.observation).toMatchObject({
      sendState: "not_sent",
      outcome: "failed_known",
    });
    expectStrictOutcome(outcome);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("rejects invalid attempt metadata with paths only and no provider call", async () => {
    const fetch = fakeFetch([{}], []);

    await expect(
      execute(personalWireInput(), fetch, { attemptId: "bad\nrequest-id" }),
    ).rejects.toMatchObject({
      name: "ConversationRuntimeProviderConfigurationError",
      code: "invalid_attempt",
      paths: [["attempt", "attemptId"]],
    });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("rejects an invalid injected clock before the provider call", async () => {
    const fetch = fakeFetch([{}], []);

    await expect(
      execute(personalWireInput(), fetch, { observedAt: () => "not-a-time" }),
    ).rejects.toMatchObject({
      code: "invalid_observed_at",
      paths: [["observedAt"]],
    });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("rejects a malformed output while retaining available terminal usage", async () => {
    const fetch = fakeFetch([{ body: responseBody({ output: null }) }], []);

    const outcome = await execute(personalWireInput(), fetch);

    expect(outcome.kind).toBe("failed_known");
    expect(outcome.observation.sendState).toBe("sent");
    expect(outcome.observation.usage).toMatchObject({
      inputTokens: 21,
      outputTokens: 8,
      final: true,
    });
    expect(outcome).not.toHaveProperty("reply");
  });

  it("keeps a nonterminal response outcome unknown and preserves its usage", async () => {
    const fetch = fakeFetch(
      [{ body: responseBody({ status: "in_progress" }) }],
      [],
    );

    const outcome = await execute(personalWireInput(), fetch);

    expect(outcome.kind).toBe("outcome_unknown");
    if (outcome.kind !== "outcome_unknown") {
      throw new Error("expected nonterminal outcome to remain unknown");
    }
    expect(outcome.reason).toBe("provider_nonterminal");
    expect(outcome.observation).toMatchObject({
      sendState: "sent",
      outcome: "outcome_unknown",
      returnedModel: "gpt-5.6-sol",
      providerRequestId: "req_synthetic_provider",
      httpStatus: 200,
      usage: { inputTokens: 21, outputTokens: 8, final: false },
    });
    expect(outcome).not.toHaveProperty("reply");
  });

  it("keeps malformed JSON as an unknown sent outcome with request id", async () => {
    const fetch = fakeFetch([{ rawBody: "{invalid-json" }], []);

    const outcome = await execute(personalWireInput(), fetch);

    expect(outcome.kind).toBe("outcome_unknown");
    expect(outcome.observation).toMatchObject({
      sendState: "sent",
      outcome: "outcome_unknown",
      returnedModel: null,
      providerRequestId: "req_synthetic_provider",
      httpStatus: 200,
      usage: {
        inputTokens: null,
        cachedInputTokens: null,
        outputTokens: null,
        reasoningTokens: null,
        totalTokens: null,
        final: false,
      },
    });
  });

  it.each([429, 500])(
    "classifies HTTP %i as known failure without leaking body",
    async (status) => {
      const privateCanary = "provider-error-body-private-canary";
      const fetch = fakeFetch(
        [{ status, body: { error: { message: privateCanary } } }],
        [],
      );

      const outcome = await execute(personalWireInput(), fetch);

      expect(outcome.kind).toBe("failed_known");
      expect(outcome.observation.sendState).toBe("sent");
      expect(outcome.observation.outcome).toBe("failed_known");
      expect(outcome.observation.providerRequestId).toBe(
        "req_synthetic_provider",
      );
      expect(outcome.observation.httpStatus).toBe(status);
      expectStrictOutcome(outcome);
      expect(outcome.observation.usage).toMatchObject({
        inputTokens: null,
        cachedInputTokens: null,
        outputTokens: null,
        reasoningTokens: null,
        totalTokens: null,
        final: false,
      });
      expect(JSON.stringify(outcome)).not.toContain(privateCanary);
      expect(fetch).toHaveBeenCalledTimes(1);
    },
  );

  it("classifies transport failure after handoff as outcome unknown without leaking message", async () => {
    const privateCanary = "transport-error-private-canary";
    const captured: CapturedRequest[] = [];
    const fetch = vi.fn<typeof globalThis.fetch>(async (input, init) => {
      let body = typeof init?.body === "string" ? init.body : "";
      if (!body && input instanceof Request) body = await input.clone().text();
      captured.push({ url: String(input), body });
      throw new Error(privateCanary);
    });

    const outcome = await execute(personalWireInput(), fetch);

    expect(outcome.kind).toBe("outcome_unknown");
    expect(outcome.observation.sendState).toBe("unknown");
    expect(outcome.observation.outcome).toBe("outcome_unknown");
    expect(outcome.observation.httpStatus).toBeNull();
    expectStrictOutcome(outcome);
    expect(JSON.stringify(outcome)).not.toContain(privateCanary);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("does not retry after an abort during the fetch handoff", async () => {
    const captured: CapturedRequest[] = [];
    const abortController = new AbortController();
    const fetch = vi.fn<typeof globalThis.fetch>((input, init) => {
      const body = typeof init?.body === "string" ? init.body : "";
      captured.push({ url: String(input), body });
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener(
          "abort",
          () => reject(new DOMException("aborted", "AbortError")),
          { once: true },
        );
        queueMicrotask(() => abortController.abort());
      });
    });

    const outcome = await execute(personalWireInput(), fetch, {
      abortSignal: abortController.signal,
    });

    expect(outcome.kind).toBe("outcome_unknown");
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(captured).toHaveLength(1);
  });

  it("keeps usage but withholds a reply when cancellation follows a returned response", async () => {
    const captured: CapturedRequest[] = [];
    const fetch = fakeFetch([{}], captured);
    const actualBoundary = boundaryFor(fetch);
    const abortController = new AbortController();
    const boundary = {
      ...actualBoundary,
      execute: async (...args: Parameters<typeof actualBoundary.execute>) => {
        const result = await actualBoundary.execute(...args);
        abortController.abort();
        return result;
      },
    };

    const outcome = await executeOpenAIConversation({
      ...personalWireInput(),
      attempt: {
        attemptId: "attempt-provider-cancelled",
        ordinal: 1,
        purpose: "reply",
      },
      allowedReturnedModels: ["gpt-5.6-sol"],
      boundary,
      observedAt,
      abortSignal: abortController.signal,
    });

    expect(outcome.kind).toBe("failed_known");
    if (outcome.kind !== "failed_known")
      throw new Error("expected known failure");
    expect(outcome.reason).toBe("provider_abort");
    expect(outcome.observation.usage).toMatchObject({
      inputTokens: 21,
      outputTokens: 8,
      final: true,
    });
    expect(outcome).not.toHaveProperty("reply");
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
