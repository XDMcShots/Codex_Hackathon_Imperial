import { buildConversationResponseRequest } from "@/server/ai/conversation-runtime/openai-wire";
import {
  buildConversationInputCountProjection,
  buildSummaryInputCountProjection,
} from "@/server/ai/conversation-runtime/conversation-request-preflight";
import { buildOpenAISummaryResponseRequest } from "@/server/ai/conversation-runtime/openai-summary-wire";
import { createInitialConversationRequestPreview } from "@/server/ai/conversation-runtime/openai-conversation-replay";
import { createConversationInputTokenCounter } from "@/server/ai/conversation-runtime/conversation-input-token-counter";
import {
  createHardenedOpenAIInputTokenCountBoundary,
  hardenedOpenAISDKVersion,
} from "@/server/ai/openai/hardened-openai-responses-boundary";
import { personalWireInput } from "../../fixtures/conversation-runtime/wire";
import { afterEach, describe, expect, it, vi } from "vitest";

const approvedInputTokensURL =
  "https://api.openai.com/v1/responses/input_tokens";
const canaryApiKey = "synthetic-count-only-api-key";
const opaqueCanary = "opaque-encrypted-reasoning-count-canary";

function profile() {
  return {
    credentialProfileKey: "openai_primary_v1",
    apiKey: canaryApiKey,
    organization: "org_synthetic",
    project: "proj_synthetic",
    timeoutMs: 5_000,
  } as const;
}

function conversationProjection() {
  const nativeRequest = buildConversationResponseRequest(personalWireInput());
  const initial = createInitialConversationRequestPreview(nativeRequest);
  const actual = JSON.parse(initial.serializedRequest) as Record<
    string,
    unknown
  >;
  const input = actual.input as Record<string, unknown>[];
  input.push(
    {
      id: "rs_count_synthetic",
      type: "reasoning",
      status: "completed",
      summary: [],
      encrypted_content: opaqueCanary,
    },
    {
      id: "fc_count_synthetic",
      type: "function_call",
      status: "completed",
      call_id: "call_count_synthetic",
      name: "read_source",
      arguments: '{"sourceId":"source-count-synthetic"}',
    },
    {
      type: "function_call_output",
      call_id: "call_count_synthetic",
      output: '{"status":"ok","items":[]}',
    },
  );
  return buildConversationInputCountProjection({
    ...initial,
    serializedRequest: JSON.stringify(actual),
  });
}

function summaryProjection() {
  const input = personalWireInput();
  const request = buildOpenAISummaryResponseRequest(
    {
      systemPrompt: "Summarize only the supplied source text.",
      messages: [
        {
          role: "user",
          timestamp: 1,
          content: [{ type: "text", text: "A synthetic source to summarize." }],
        },
      ],
    },
    input.profile,
    20,
    input.safetyIdentifier,
  );
  return buildSummaryInputCountProjection({
    schemaVersion: "provider_request_preview/1",
    serializedRequest: JSON.stringify(request),
    priorObservations: [],
  });
}

function syntheticResponse(body: unknown, status = 200): Response {
  const response = new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
  Object.defineProperty(response, "url", {
    configurable: true,
    value: approvedInputTokensURL,
  });
  return response;
}

function inputTokenResponse(inputTokens: unknown) {
  return { object: "response.input_tokens", input_tokens: inputTokens };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("ECR conversation input token counter", () => {
  it("uses the SDK count endpoint for actual conversation and summary projections only", async () => {
    const captured: Array<{
      url: string;
      body: string;
      headers: Headers;
    }> = [];
    const fetch = vi.fn<typeof globalThis.fetch>(async (input, init) => {
      captured.push({
        url: String(input),
        body: String(init?.body ?? ""),
        headers: new Headers(init?.headers),
      });
      return syntheticResponse(inputTokenResponse(captured.length * 17));
    });
    const boundary = createHardenedOpenAIInputTokenCountBoundary({
      environment: {},
      profile: profile(),
      fetch,
    });
    const mutableModelIds = ["gpt-5.6-sol"];
    const countInput = createConversationInputTokenCounter({
      boundary,
      modelIds: mutableModelIds,
    });
    mutableModelIds[0] = "unapproved-after-capture";

    const conversation = conversationProjection();
    const summary = summaryProjection();
    const conversationResult = await countInput(conversation);
    const summaryResult = await countInput(summary);

    expect(boundary.sdkVersion).toBe(hardenedOpenAISDKVersion);
    expect(boundary).not.toHaveProperty("execute");
    expect(boundary).not.toHaveProperty("responses");
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(captured.map((request) => request.url)).toEqual([
      approvedInputTokensURL,
      approvedInputTokensURL,
    ]);
    expect(JSON.parse(captured[0]!.body)).toEqual(conversation.request);
    expect(JSON.parse(captured[1]!.body)).toEqual(summary.request);
    expect(JSON.stringify(captured[0]!.body)).toContain(opaqueCanary);
    expect(
      captured.map((request) => request.headers.get("x-client-request-id")),
    ).toEqual([
      expect.stringMatching(/^[0-9a-f-]{36}$/),
      expect.stringMatching(/^[0-9a-f-]{36}$/),
    ]);
    expect(captured[0]!.headers.get("x-client-request-id")).not.toBe(
      captured[1]!.headers.get("x-client-request-id"),
    );
    expect(captured[0]!.headers.get("authorization")).toBe(
      `Bearer ${canaryApiKey}`,
    );

    expect(conversationResult).toEqual({
      status: "counted",
      requestDigest: conversation.requestDigest,
      projectionDigest: conversation.projectionDigest,
      inputTokens: 17,
      method: "provider_input_tokens",
    });
    expect(summaryResult).toEqual({
      status: "counted",
      requestDigest: summary.requestDigest,
      projectionDigest: summary.projectionDigest,
      inputTokens: 34,
      method: "provider_input_tokens",
    });
  });

  it("rejects unsupported models and altered projections before network I/O", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () =>
      syntheticResponse(inputTokenResponse(1)),
    );
    const boundary = createHardenedOpenAIInputTokenCountBoundary({
      environment: {},
      profile: profile(),
      fetch,
    });
    const countInput = createConversationInputTokenCounter({
      boundary,
      modelIds: ["gpt-5.6-sol"],
    });
    const original = conversationProjection();
    const wrongModel = structuredClone(original) as unknown as Record<
      string,
      unknown
    >;
    const wrongModelRequest = wrongModel.request as Record<string, unknown>;
    wrongModelRequest.model = "gpt-unapproved";
    wrongModel.projectionDigest = createHash("sha256")
      .update(JSON.stringify(wrongModelRequest), "utf8")
      .digest("hex");

    const wrongDigest = structuredClone(original) as unknown as Record<
      string,
      unknown
    >;
    wrongDigest.projectionDigest = "0".repeat(64);

    const malformedRequestDigest = structuredClone(
      original,
    ) as unknown as Record<string, unknown>;
    malformedRequestDigest.requestDigest = "not-a-sha256-digest";

    const unsupportedField = structuredClone(original) as unknown as Record<
      string,
      unknown
    >;
    const unsupportedRequest = unsupportedField.request as Record<
      string,
      unknown
    >;
    unsupportedRequest.previous_response_id = "server-owned-response-id";
    unsupportedField.projectionDigest = createHash("sha256")
      .update(JSON.stringify(unsupportedRequest), "utf8")
      .digest("hex");

    await expect(countInput(wrongModel as never)).resolves.toEqual({
      status: "unavailable",
    });
    await expect(countInput(wrongDigest as never)).resolves.toEqual({
      status: "unavailable",
    });
    await expect(countInput(malformedRequestDigest as never)).resolves.toEqual({
      status: "unavailable",
    });
    await expect(countInput(unsupportedField as never)).resolves.toEqual({
      status: "unavailable",
    });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("returns unavailable for malformed SDK data, rate limits, throws, and pre-abort without retry", async () => {
    const responses: Array<() => Promise<Response>> = [
      async () =>
        syntheticResponse({ object: "wrong.object", input_tokens: 2 }),
      async () => syntheticResponse(inputTokenResponse(-1)),
      async () => syntheticResponse(inputTokenResponse(2.5)),
      async () =>
        syntheticResponse(inputTokenResponse(Number.MAX_SAFE_INTEGER + 1)),
      async () =>
        syntheticResponse(
          { error: { message: "synthetic failure canary" } },
          429,
        ),
      async () => {
        throw new Error("synthetic private failure canary");
      },
    ];

    for (const response of responses) {
      const fetch = vi.fn<typeof globalThis.fetch>(async () => response());
      const boundary = createHardenedOpenAIInputTokenCountBoundary({
        environment: {},
        profile: profile(),
        fetch,
      });
      const countInput = createConversationInputTokenCounter({
        boundary,
        modelIds: ["gpt-5.6-sol"],
      });

      await expect(countInput(conversationProjection())).resolves.toEqual({
        status: "unavailable",
      });
      expect(fetch).toHaveBeenCalledTimes(1);
    }

    const abortedFetch = vi.fn<typeof globalThis.fetch>();
    const boundary = createHardenedOpenAIInputTokenCountBoundary({
      environment: {},
      profile: profile(),
      fetch: abortedFetch,
    });
    const countInput = createConversationInputTokenCounter({
      boundary,
      modelIds: ["gpt-5.6-sol"],
    });
    const abortController = new AbortController();
    abortController.abort();

    await expect(
      countInput(conversationProjection(), abortController.signal),
    ).resolves.toEqual({ status: "unavailable" });
    expect(abortedFetch).not.toHaveBeenCalled();
  });

  it("captures the projected body before caller mutation", async () => {
    let requestBody = "";
    const fetch = vi.fn<typeof globalThis.fetch>(async (_input, init) => {
      requestBody = String(init?.body ?? "");
      return syntheticResponse(inputTokenResponse(7));
    });
    const boundary = createHardenedOpenAIInputTokenCountBoundary({
      environment: {},
      profile: profile(),
      fetch,
    });
    const countInput = createConversationInputTokenCounter({
      boundary,
      modelIds: ["gpt-5.6-sol"],
    });
    const projection = structuredClone(conversationProjection()) as unknown as {
      schemaVersion: string;
      requestDigest: string;
      projectionDigest: string;
      request: Record<string, unknown>;
    };
    const originalRequest = structuredClone(projection.request);

    const pending = countInput(projection as never);
    const input = projection.request.input as Array<Record<string, unknown>>;
    input.splice(0, input.length, {
      type: "message",
      role: "user",
      content: "mutated-after-capture",
    });
    const result = await pending;

    expect(result.status).toBe("counted");
    expect(JSON.parse(requestBody)).toEqual(originalRequest);
  });
});
import { createHash } from "node:crypto";
