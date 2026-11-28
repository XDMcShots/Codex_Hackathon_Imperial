import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import {
  APIConnectionError,
  APIConnectionTimeoutError,
  APIUserAbortError,
  AuthenticationError,
  BadRequestError,
  InternalServerError,
  PermissionDeniedError,
  RateLimitError,
} from "openai";
import type { ResponseCreateParamsNonStreaming } from "openai/resources/responses/responses";
import { afterEach, describe, expect, expectTypeOf, it, vi } from "vitest";

import {
  createHardenedOpenAIResponsesBoundary,
  createHardenedOpenAIResponsesRawBoundary,
  HardenedOpenAIProviderConfigurationError,
  HardenedOpenAIResponseBoundaryError,
} from "@/server/ai/openai/hardened-openai-responses-boundary";
import type {
  HardenedOpenAIResponsesBoundary,
  HardenedOpenAIResponsesRawBoundary,
} from "@/server/ai/openai/hardened-openai-responses-boundary";
import {
  classifyOpenAIResponsesFailure,
  createOpenAIResponsesTransport,
} from "@/server/ai/provider-control/openai-responses-transport";
import type { ProviderTransport } from "@/server/ai/provider-control/deterministic-provider-fake-transport";
import {
  contentFreeCanonicalDigest,
  freezeProviderExecutionProfile,
} from "@/server/ai/provider-control/provider-execution-profile";

const approvedOrigin = "https://api.openai.com/v1";
const canaryApiKey = "synthetic-secret-api-key-canary";
const requestCanary = "private-request-body-canary";
const responseCanary = "private-response-body-canary";

function profile() {
  return {
    credentialProfileKey: "openai_primary_v1",
    apiKey: canaryApiKey,
    organization: "org_synthetic",
    project: "proj_synthetic",
    timeoutMs: 5_000,
  } as const;
}

function responseRequest(): ResponseCreateParamsNonStreaming {
  return {
    model: "gpt-5.6-sol",
    input: requestCanary,
    store: false,
    truncation: "disabled",
    service_tier: "default",
    background: false,
    reasoning: {
      context: "current_turn",
      mode: "standard",
      effort: "medium",
      summary: null,
    },
    text: { format: { type: "text" }, verbosity: "medium" },
    tools: [],
    tool_choice: "none",
    parallel_tool_calls: false,
    include: [],
    max_output_tokens: 20,
    safety_identifier: "a".repeat(64),
  };
}

function executionProfile(projectKeyDigest: string) {
  const request = responseRequest();
  return freezeProviderExecutionProfile({
    version: "provider_execution_profile.v1",
    credentialProfileKey: "openai_primary_v1",
    projectKeyDigest,
    endpointClass: "responses",
    endpointUrl: "https://api.openai.com/v1/responses",
    approvedModelMapping: {
      version: "gpt_5_6_sol_exact_v1",
      requestedModel: "gpt-5.6-sol",
      allowedReturnedModels: ["gpt-5.6-sol"],
    },
    sdk: { packageName: "openai", version: "6.48.0" },
    boundaryVersion: "hardened_openai_responses_boundary.v1",
    configFamily: { key: "responses_exact_v1", version: "v1" },
    pricingFamily: {
      key: "synthetic_pricing",
      version: "v1",
      digest: contentFreeCanonicalDigest(
        "test.pricing.v1",
        "synthetic-pricing",
      ),
    },
    requestPosture: {
      store: false,
      conversation: "absent",
      previousResponseId: "absent",
      truncation: "disabled",
      serviceTier: "default",
      background: false,
      personality: "absent",
      reasoning: {
        context: "current_turn",
        mode: "standard",
        effort: "medium",
        summary: "disabled",
      },
      text: {
        formatDigest: contentFreeCanonicalDigest(
          "emorapy.responses_text_format.v1",
          request.text!.format,
        ),
        verbosity: "medium",
      },
      tools: {
        definitionsDigest: contentFreeCanonicalDigest(
          "emorapy.responses_tools.v1",
          request.tools,
        ),
        count: 0,
        toolChoiceDigest: contentFreeCanonicalDigest(
          "emorapy.responses_tool_choice.v1",
          request.tool_choice,
        ),
        parallelToolCalls: false,
      },
      includeDigest: contentFreeCanonicalDigest(
        "emorapy.responses_include.v1",
        request.include,
      ),
      promptCacheKey: "absent",
      promptCacheOptionsDigest: contentFreeCanonicalDigest(
        "emorapy.responses_prompt_cache_options.v1",
        null,
      ),
      promptCacheRetention: "absent",
      maxOutputTokens: 20,
      safetyIdentifier: "required_sha256",
    },
  }).profile;
}

function completedResponse() {
  return {
    id: "resp_synthetic_completed",
    object: "response",
    created_at: 1,
    status: "completed",
    error: null,
    incomplete_details: null,
    instructions: null,
    max_output_tokens: 20,
    model: "gpt-5.6-sol",
    output: [
      {
        id: "msg_synthetic",
        type: "message",
        status: "completed",
        role: "assistant",
        content: [
          {
            type: "output_text",
            text: responseCanary,
            annotations: [],
          },
        ],
      },
    ],
    parallel_tool_calls: false,
    temperature: null,
    previous_response_id: null,
    service_tier: "default",
    background: false,
    reasoning: {
      context: "current_turn",
      mode: "standard",
      effort: "medium",
      summary: null,
    },
    store: false,
    text: { format: { type: "text" }, verbosity: "medium" },
    tool_choice: "none",
    tools: [],
    top_p: null,
    truncation: "disabled",
    usage: {
      input_tokens: 12,
      input_tokens_details: { cached_tokens: 0, cache_write_tokens: 0 },
      output_tokens: 8,
      output_tokens_details: { reasoning_tokens: 2 },
      total_tokens: 20,
    },
    metadata: {},
  };
}

function syntheticResponse(
  body: unknown,
  options: Readonly<{
    status?: number;
    headers?: HeadersInit;
    url?: string;
  }> = {},
) {
  const response = new Response(JSON.stringify(body), {
    status: options.status ?? 200,
    headers: {
      "content-type": "application/json",
      ...(options.headers ?? {}),
    },
  });
  Object.defineProperty(response, "url", {
    configurable: true,
    value: options.url ?? `${approvedOrigin}/responses`,
  });
  return response;
}

function transportFor(fetch: typeof globalThis.fetch) {
  const boundary = createHardenedOpenAIResponsesBoundary({
    environment: {},
    profile: profile(),
    fetch,
  });
  return createOpenAIResponsesTransport({
    boundary,
    providerExecutionProfile: executionProfile(boundary.projectKeyDigest),
    request: responseRequest(),
    calculateNanoUsd: ({ inputTokens, outputTokens }) =>
      inputTokens * 2 + outputTokens * 8,
  });
}

function findBoundaryFailure(error: unknown) {
  const seen = new Set<unknown>();
  let current = error;
  while (current && !seen.has(current)) {
    if (current instanceof HardenedOpenAIResponseBoundaryError) {
      return current;
    }
    seen.add(current);
    current =
      typeof current === "object" && "cause" in current
        ? (current as { cause?: unknown }).cause
        : undefined;
  }
  return undefined;
}

const envelope = {
  attemptId: "00000000-0000-4000-8000-000000000001",
  graphId: "00000000-0000-4000-8000-000000000002",
  nodeId: "00000000-0000-4000-8000-000000000003",
  clientRequestId: "00000000-0000-4000-8000-000000000004",
} as const;

afterEach(() => {
  vi.restoreAllMocks();
});

describe("hardened OpenAI Responses boundary", () => {
  it.each([
    "OPENAI_BASE_URL",
    "OPENAI_ORG_ID",
    "OPENAI_PROJECT_ID",
    "OPENAI_ADMIN_KEY",
    "OPENAI_WEBHOOK_SECRET",
    "OPENAI_CUSTOM_HEADERS",
    "OPENAI_LOG",
  ])("fails closed on the ungoverned ambient variable %s", (variable) => {
    const fetch = vi.fn<typeof globalThis.fetch>();
    const hostileValue = `hostile-${variable}-value`;

    expect(() =>
      createHardenedOpenAIResponsesBoundary({
        environment: { [variable]: hostileValue },
        profile: profile(),
        fetch,
      }),
    ).toThrowError(
      expect.objectContaining({
        code: "unsafe_openai_ambient_configuration",
        variables: [variable],
      }),
    );
    try {
      createHardenedOpenAIResponsesBoundary({
        environment: { [variable]: hostileValue },
        profile: profile(),
        fetch,
      });
    } catch (error) {
      expect(String(error)).not.toContain(hostileValue);
    }
    expect(fetch).not.toHaveBeenCalled();
  });

  it("pins exact request posture and captures only allowlisted response metadata", async () => {
    const captured: Array<{
      url: string;
      init: RequestInit | undefined;
    }> = [];
    const fetch = vi.fn<typeof globalThis.fetch>(async (input, init) => {
      captured.push({ url: String(input), init });
      return syntheticResponse(completedResponse(), {
        headers: {
          "x-request-id": "req_synthetic_001",
          "retry-after": "7",
          "x-ratelimit-limit-requests": "60",
          "x-ratelimit-remaining-requests": "59",
          "x-ratelimit-limit-tokens": "150000",
          "x-ratelimit-remaining-tokens": "149900",
          "x-ratelimit-reset-requests": "1s",
          "x-ratelimit-reset-tokens": "6m0s",
          "x-ratelimit-limit-project-tokens": "60000",
          "x-ratelimit-remaining-project-tokens": "57000",
          "x-ratelimit-reset-project-tokens": "3s",
          "x-private-response-header": "must-not-be-captured",
        },
      });
    });

    const outcome = await transportFor(fetch).providerHandoff(envelope);

    expect(fetch).toHaveBeenCalledTimes(1);
    expect(captured).toHaveLength(1);
    expect(captured[0]?.url).toBe(`${approvedOrigin}/responses`);
    expect(captured[0]?.init?.method).toBe("POST");
    expect(captured[0]?.init?.redirect).toBe("manual");
    const headers = new Headers(captured[0]?.init?.headers);
    expect(headers.get("authorization")).toBe(`Bearer ${canaryApiKey}`);
    expect(headers.get("openai-organization")).toBe("org_synthetic");
    expect(headers.get("openai-project")).toBe("proj_synthetic");
    expect(headers.get("x-client-request-id")).toBe(envelope.clientRequestId);
    expect(headers.get("x-stainless-retry-count")).toBe("0");
    expect(headers.get("x-hostile-custom-header")).toBeNull();
    expect(String(captured[0]?.init?.body)).toContain(requestCanary);
    expect(outcome).toMatchObject({
      kind: "completed",
      providerRequestId: "req_synthetic_001",
      usage: { inputTokens: 12, outputTokens: 8, nanoUsd: 88 },
      semanticEvidence: {
        version: "provider_semantic_evidence.v1",
        returnedModel: "gpt-5.6-sol",
        effectiveServiceTier: "default",
        store: "not_returned_by_endpoint_contract",
        conversation: "not_returned_by_endpoint",
        previousResponseId: "absent_or_null",
        background: "false",
        truncation: "disabled",
        reasoningContext: "current_turn",
        reasoningMode: "standard",
        reasoningEffort: "medium",
        reasoningSummary: "null",
        textVerbosity: "medium",
        returnedTextFormatDigest: contentFreeCanonicalDigest(
          "emorapy.responses_text_format.v1",
          { type: "text" },
        ),
        returnedToolsCount: 0,
        returnedToolsDigest: contentFreeCanonicalDigest(
          "emorapy.responses_tools.v1",
          [],
        ),
        returnedToolChoiceDigest: contentFreeCanonicalDigest(
          "emorapy.responses_tool_choice.v1",
          "none",
        ),
        parallelToolCalls: "false",
        maxOutputTokens: 20,
        safetyIdentifierPosture: "not_returned_by_endpoint",
        promptCacheKey: "not_returned_by_endpoint",
        promptCacheOptions: "not_returned_by_endpoint",
        promptCacheRetention: "not_returned_by_endpoint",
        temperature: "absent_or_null",
        topP: "absent_or_null",
        user: "not_returned_by_endpoint",
        inputTokens: 12,
        outputTokens: 8,
        totalTokens: 20,
        cachedInputTokens: 0,
        cacheWriteTokens: 0,
        reasoningTokens: 2,
      },
      metadata: {
        httpStatus: 200,
        retryAfterMs: 7_000,
        rateLimitLimitRequests: 60,
        rateLimitRemainingRequests: 59,
        rateLimitLimitTokens: 150_000,
        rateLimitRemainingTokens: 149_900,
        rateLimitResetRequestsMs: 1_000,
        rateLimitResetTokensMs: 360_000,
        rateLimitLimitProjectTokens: 60_000,
        rateLimitRemainingProjectTokens: 57_000,
        rateLimitResetProjectTokensMs: 3_000,
      },
    });
    expect(JSON.stringify(outcome)).not.toContain(responseCanary);
    expect(JSON.stringify(outcome)).not.toContain("must-not-be-captured");
  });

  it("rejects request/profile drift before the first fetch handoff", () => {
    const fetch = vi.fn<typeof globalThis.fetch>();
    const boundary = createHardenedOpenAIResponsesBoundary({
      environment: {},
      profile: profile(),
      fetch,
    });

    expect(() =>
      createOpenAIResponsesTransport({
        boundary,
        providerExecutionProfile: executionProfile(boundary.projectKeyDigest),
        request: { ...responseRequest(), service_tier: "flex" },
        calculateNanoUsd: () => 0,
      }),
    ).toThrowError(
      expect.objectContaining({
        code: "provider_profile_service_tier_mismatch",
      }),
    );
    expect(fetch).not.toHaveBeenCalled();
  });

  it("binds the future count-affecting personality posture to explicit absence", () => {
    const fetch = vi.fn<typeof globalThis.fetch>();
    const boundary = createHardenedOpenAIResponsesBoundary({
      environment: {},
      profile: profile(),
      fetch,
    });
    const request = {
      ...responseRequest(),
      personality: "friendly",
    } as ResponseCreateParamsNonStreaming;

    expect(() =>
      createOpenAIResponsesTransport({
        boundary,
        providerExecutionProfile: executionProfile(boundary.projectKeyDigest),
        request,
        calculateNanoUsd: () => 0,
      }),
    ).toThrowError(
      expect.objectContaining({
        code: "provider_profile_personality_mismatch",
      }),
    );
    expect(fetch).not.toHaveBeenCalled();
  });

  it("binds the profile to the boundary SDK version and deeply freezes its posture", () => {
    const fetch = vi.fn<typeof globalThis.fetch>();
    const boundary = createHardenedOpenAIResponsesBoundary({
      environment: {},
      profile: profile(),
      fetch,
    });
    const matching = executionProfile(boundary.projectKeyDigest);

    expect(Object.isFrozen(matching)).toBe(true);
    expect(Object.isFrozen(matching.requestPosture)).toBe(true);
    expect(Object.isFrozen(matching.requestPosture.reasoning)).toBe(true);
    expect(() =>
      createOpenAIResponsesTransport({
        boundary,
        providerExecutionProfile: freezeProviderExecutionProfile({
          ...matching,
          sdk: { packageName: "openai", version: "6.49.0" },
        }).profile,
        request: responseRequest(),
        calculateNanoUsd: () => 0,
      }),
    ).toThrowError(
      expect.objectContaining({
        code: "provider_profile_boundary_identity_mismatch",
      }),
    );
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([
    ["same-origin", `${approvedOrigin}/another-path`],
    ["cross-origin", "https://attacker.invalid/collect"],
  ])("rejects a %s redirect without following it", async (_, location) => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () =>
      syntheticResponse(
        {},
        {
          status: 302,
          headers: { location },
        },
      ),
    );

    const outcome = await transportFor(fetch).providerHandoff(envelope);

    expect(fetch).toHaveBeenCalledTimes(1);
    expect(outcome).toMatchObject({
      kind: "failed",
      failureClass: "provider_configuration",
      metadata: { httpStatus: 302 },
    });
  });

  it("rejects an unexpected final response origin", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () =>
      syntheticResponse(completedResponse(), {
        url: "https://attacker.invalid/v1/responses",
      }),
    );

    const outcome = await transportFor(fetch).providerHandoff(envelope);

    expect(fetch).toHaveBeenCalledTimes(1);
    expect(outcome).toMatchObject({
      kind: "failed",
      failureClass: "provider_configuration",
      metadata: { httpStatus: 200 },
    });
  });

  it("emits no SDK, console, request, response, header, or credential canary", async () => {
    const consoleSpies = ["debug", "info", "warn", "error"].map((method) =>
      vi.spyOn(console, method as "error").mockImplementation(() => undefined),
    );
    const fetch = vi.fn<typeof globalThis.fetch>(async () =>
      syntheticResponse(completedResponse(), {
        headers: { "x-request-id": "req_no_log" },
      }),
    );

    await transportFor(fetch).providerHandoff(envelope);

    for (const spy of consoleSpies) expect(spy).not.toHaveBeenCalled();
    const emitted = consoleSpies.flatMap((spy) => spy.mock.calls).join(" ");
    for (const canary of [
      canaryApiKey,
      requestCanary,
      responseCanary,
      "x-request-id",
    ]) {
      expect(emitted).not.toContain(canary);
    }
  });

  it("performs one handoff and zero SDK retries for an HTTP failure", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () =>
      syntheticResponse(
        {
          error: {
            code: "rate_limit_exceeded",
            type: "rate_limit_error",
            message: "temporary rate limit",
          },
        },
        {
          status: 429,
          headers: {
            "x-request-id": "req_rate_limited",
            "retry-after": "2",
          },
        },
      ),
    );

    const outcome = await transportFor(fetch).providerHandoff(envelope);

    expect(fetch).toHaveBeenCalledTimes(1);
    expect(outcome).toMatchObject({
      kind: "failed",
      failureClass: "provider_rate_limit",
      providerRequestId: "req_rate_limited",
      metadata: { httpStatus: 429, retryAfterMs: 2_000 },
    });
  });

  it.each([
    [500, "provider_overload"],
    [503, "provider_overload"],
  ])(
    "performs one handoff and zero SDK retries for HTTP %s",
    async (status, failureClass) => {
      const fetch = vi.fn<typeof globalThis.fetch>(async () =>
        syntheticResponse(
          {
            error: {
              code: "server_error",
              type: "server_error",
              message: "synthetic server failure",
            },
          },
          {
            status,
            headers: { "x-request-id": `req_${status}` },
          },
        ),
      );

      const outcome = await transportFor(fetch).providerHandoff(envelope);

      expect(fetch).toHaveBeenCalledTimes(1);
      expect(outcome).toMatchObject({
        kind: "failed",
        failureClass,
        providerRequestId: `req_${status}`,
        metadata: { httpStatus: status },
      });
    },
  );

  it("performs one handoff and makes a network fault delivery_unknown", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () => {
      throw new Error("synthetic network fault");
    });

    const outcome = await transportFor(fetch).providerHandoff(envelope);

    expect(fetch).toHaveBeenCalledTimes(1);
    expect(outcome).toEqual({
      kind: "delivery_unknown",
      failureClass: "provider_transport",
    });
  });

  it("makes an abort after handoff terminal delivery_unknown", async () => {
    const controller = new AbortController();
    const fetch = vi.fn<typeof globalThis.fetch>(async (_input, init) => {
      controller.abort();
      throw new DOMException(
        init?.signal?.aborted ? "aborted" : "unexpected",
        "AbortError",
      );
    });
    const boundary = createHardenedOpenAIResponsesBoundary({
      environment: {},
      profile: profile(),
      fetch,
    });
    const transport = createOpenAIResponsesTransport({
      boundary,
      providerExecutionProfile: executionProfile(boundary.projectKeyDigest),
      request: responseRequest(),
      abortSignal: controller.signal,
      calculateNanoUsd: () => 0,
    });

    const outcome = await transport.providerHandoff(envelope);

    expect(fetch).toHaveBeenCalledTimes(1);
    expect(outcome).toEqual({
      kind: "delivery_unknown",
      failureClass: "provider_abort",
    });
  });

  it.each([
    [
      new AuthenticationError(
        401,
        { code: "invalid_api_key" },
        "authentication failed",
        new Headers({ "x-request-id": "req_auth" }),
      ),
      "failed",
      "provider_authentication",
    ],
    [
      new PermissionDeniedError(
        403,
        { code: "permission_denied" },
        "permission failed",
        new Headers({ "x-request-id": "req_permission" }),
      ),
      "failed",
      "provider_permission",
    ],
    [
      new BadRequestError(
        400,
        { code: "invalid_request" },
        "invalid request",
        new Headers({ "x-request-id": "req_configuration" }),
      ),
      "failed",
      "provider_configuration",
    ],
    [
      new RateLimitError(
        429,
        { code: "credit_balance_exhausted", type: "insufficient_quota" },
        "credit exhausted",
        new Headers({ "x-request-id": "req_credit" }),
      ),
      "failed",
      "provider_credit_or_spend",
    ],
    [
      new RateLimitError(
        429,
        { code: "rate_limit_exceeded" },
        "rate limited",
        new Headers({ "x-request-id": "req_rate" }),
      ),
      "failed",
      "provider_rate_limit",
    ],
    [
      new InternalServerError(
        503,
        { code: "server_overloaded" },
        "overloaded",
        new Headers({ "x-request-id": "req_overload" }),
      ),
      "failed",
      "provider_overload",
    ],
    [new APIUserAbortError(), "delivery_unknown", "provider_abort"],
    [new APIConnectionTimeoutError(), "delivery_unknown", "provider_deadline"],
    [
      new APIConnectionError({ cause: new Error("synthetic socket fault") }),
      "delivery_unknown",
      "provider_transport",
    ],
    [new Error("unknown"), "delivery_unknown", "provider_delivery_unknown"],
  ])(
    "classifies %s without creating retry authority",
    (error, kind, failureClass) => {
      expect(classifyOpenAIResponsesFailure(error)).toMatchObject({
        kind,
        failureClass,
      });
      expect(classifyOpenAIResponsesFailure(error)).not.toHaveProperty(
        "retryAllowed",
      );
    },
  );

  it.each([
    "credit_balance_exhausted",
    "organization_spend_limit_exceeded",
    "project_spend_limit_exceeded",
    "organization_usage_limit_exceeded",
  ])(
    "classifies billing code %s separately from true rate limiting",
    (code) => {
      const error = new RateLimitError(
        429,
        { code, type: "insufficient_quota" },
        "synthetic billing failure",
        new Headers({ "x-request-id": "req_billing" }),
      );

      expect(classifyOpenAIResponsesFailure(error)).toMatchObject({
        kind: "failed",
        failureClass: "provider_credit_or_spend",
        providerRequestId: "req_billing",
      });
    },
  );

  it.each([
    [
      "refusal",
      {
        ...completedResponse(),
        output: [
          {
            id: "msg_refusal",
            type: "message",
            status: "completed",
            role: "assistant",
            content: [{ type: "refusal", refusal: "synthetic refusal" }],
          },
        ],
      },
      "req_refusal",
      "provider_refusal",
    ],
    [
      "incomplete",
      {
        ...completedResponse(),
        status: "incomplete",
        incomplete_details: { reason: "max_output_tokens" },
      },
      "req_incomplete",
      "provider_incomplete",
    ],
    [
      "missing request id",
      completedResponse(),
      null,
      "provider_invalid_response",
    ],
    [
      "missing usage",
      { ...completedResponse(), usage: null },
      "req_missing_usage",
      "provider_invalid_response",
    ],
    [
      "malformed usage details",
      {
        ...completedResponse(),
        usage: {
          ...completedResponse().usage,
          input_tokens_details: undefined,
        },
      },
      "req_malformed_usage",
      "provider_invalid_response",
    ],
    [
      "missing required parallel-tool posture",
      { ...completedResponse(), parallel_tool_calls: undefined },
      "req_missing_parallel_tools",
      "provider_invalid_response",
    ],
  ])(
    "classifies a %s response without retaining response content",
    async (_label, body, requestId, failureClass) => {
      const fetch = vi.fn<typeof globalThis.fetch>(async () =>
        syntheticResponse(body, {
          headers: requestId ? { "x-request-id": requestId } : {},
        }),
      );

      const outcome = await transportFor(fetch).providerHandoff(envelope);

      expect(fetch).toHaveBeenCalledTimes(1);
      expect(outcome).toMatchObject({ kind: "failed", failureClass });
      expect(JSON.stringify(outcome)).not.toContain(responseCanary);
      expect(JSON.stringify(outcome)).not.toContain("synthetic refusal");
    },
  );

  it("reports only ambient variable names for configuration failure", () => {
    const error = new HardenedOpenAIProviderConfigurationError([
      "OPENAI_BASE_URL",
    ]);

    expect(error.code).toBe("unsafe_openai_ambient_configuration");
    expect(error.variables).toEqual(["OPENAI_BASE_URL"]);
    expect(error.message).not.toContain("https://attacker.invalid");
  });

  it("keeps the new boundary unreachable from current runtime composition roots", () => {
    const runtimePaths = [
      "src/server/runtime/model-runtime.ts",
      "src/server/domain/private/private-conversation-runtime.ts",
      "src/server/domain/case/structured-reflection-runtime.ts",
      "src/server/domain/consent/context-capsule-runtime.ts",
      "src/server/domain/memory/private-learning-runtime.ts",
      "src/server/domain/room/room-runtime.ts",
    ];
    for (const path of runtimePaths) {
      const source = readFileSync(resolve(process.cwd(), path), "utf8");
      expect(source, path).not.toContain(
        "createHardenedOpenAIResponsesBoundary",
      );
      expect(source, path).not.toContain("createOpenAIResponsesTransport");
      expect(source, path).not.toContain("beginProviderDispatch");
      expect(source, path).not.toContain("registerSemanticBreaker");
      expect(source, path).not.toContain("providerExecutionProfile");
    }

    const providerTransportSource = readFileSync(
      resolve(
        process.cwd(),
        "src/server/ai/provider-control/openai-responses-transport.ts",
      ),
      "utf8",
    );
    expect(providerTransportSource).not.toContain("new OpenAI(");
    expect(providerTransportSource).toContain("providerHandoff(");
    expect(providerTransportSource).not.toMatch(/\n\s+async handoff\(/);

    const providerTransport = transportFor(vi.fn<typeof globalThis.fetch>());
    expectTypeOf(providerTransport).not.toMatchTypeOf<ProviderTransport>();
  });

  it("applies the same environment and profile guards to the raw boundary", () => {
    const fetch = vi.fn<typeof globalThis.fetch>();

    expect(() =>
      createHardenedOpenAIResponsesRawBoundary({
        environment: { OPENAI_BASE_URL: "https://attacker.invalid" },
        profile: profile(),
        fetch,
      }),
    ).toThrowError(
      expect.objectContaining({
        code: "unsafe_openai_ambient_configuration",
        variables: ["OPENAI_BASE_URL"],
      }),
    );
    expect(() =>
      createHardenedOpenAIResponsesRawBoundary({
        environment: {},
        profile: { ...profile(), timeoutMs: 4_999 },
        fetch,
      }),
    ).toThrowError(
      expect.objectContaining({
        code: "invalid_openai_attested_profile",
        fields: ["timeoutMs"],
      }),
    );
    expect(fetch).not.toHaveBeenCalled();
  });

  it("keeps raw and controlled boundaries type-incompatible", () => {
    expectTypeOf<HardenedOpenAIResponsesBoundary>().not.toMatchTypeOf<HardenedOpenAIResponsesRawBoundary>();
    expectTypeOf<HardenedOpenAIResponsesRawBoundary>().not.toMatchTypeOf<HardenedOpenAIResponsesBoundary>();
  });

  it.each([
    [
      "redirect",
      {
        status: 302,
        headers: { location: "https://attacker.invalid/responses" },
      },
      approvedOrigin + "/responses",
      "openai_redirect_rejected",
    ],
    [
      "response origin",
      { status: 200 },
      "https://attacker.invalid/responses",
      "openai_response_origin_rejected",
    ],
  ])(
    "keeps the raw boundary %s guard",
    async (_name, responseOptions, url, code) => {
      const fetch = vi.fn<typeof globalThis.fetch>(async () =>
        syntheticResponse(completedResponse(), {
          ...responseOptions,
          url,
        }),
      );
      const boundary = createHardenedOpenAIResponsesRawBoundary({
        environment: {},
        profile: profile(),
        fetch,
      });

      let thrown: unknown;
      try {
        await boundary.execute(responseRequest(), {
          clientRequestId: "raw-guard-test",
        });
      } catch (error) {
        thrown = error;
      }
      expect(findBoundaryFailure(thrown)?.code).toBe(code);
      expect(fetch).toHaveBeenCalledTimes(1);
    },
  );

  it("returns raw JSON without applying the SDK output_text transform", async () => {
    const body = { ...completedResponse(), output: null };
    const fetch = vi.fn<typeof globalThis.fetch>(async () =>
      syntheticResponse(body, {
        headers: { "x-request-id": "req_raw_boundary" },
      }),
    );
    const boundary = createHardenedOpenAIResponsesRawBoundary({
      environment: {},
      profile: profile(),
      fetch,
    });

    const result = await boundary.execute(responseRequest(), {
      clientRequestId: "raw-response-test",
    });

    expect(result).toMatchObject({
      data: body,
      requestId: "req_raw_boundary",
      bodyParseError: false,
    });
    expect(result.response.status).toBe(200);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("keeps raw-body parse failures content-free while preserving status and request id", async () => {
    const privateCanary = "raw-response-private-canary";
    const fetch = vi.fn<typeof globalThis.fetch>(async () => {
      const response = new Response(`{${privateCanary}`, {
        status: 200,
        headers: {
          "content-type": "application/json",
          "x-request-id": "req_raw_parse_error",
        },
      });
      Object.defineProperty(response, "url", {
        configurable: true,
        value: `${approvedOrigin}/responses`,
      });
      return response;
    });
    const boundary = createHardenedOpenAIResponsesRawBoundary({
      environment: {},
      profile: profile(),
      fetch,
    });

    const result = await boundary.execute(responseRequest(), {
      clientRequestId: "raw-parse-error-test",
    });

    expect(result).toMatchObject({
      data: null,
      requestId: "req_raw_parse_error",
      bodyParseError: true,
    });
    expect(result.response.status).toBe(200);
    expect(JSON.stringify(result)).not.toContain(privateCanary);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("preserves SDK-classified HTTP errors on the raw boundary", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () =>
      syntheticResponse(
        { error: { code: "rate_limit_exceeded", message: "private error" } },
        {
          status: 429,
          headers: { "x-request-id": "req_raw_rate_limit" },
        },
      ),
    );
    const boundary = createHardenedOpenAIResponsesRawBoundary({
      environment: {},
      profile: profile(),
      fetch,
    });

    await expect(
      boundary.execute(responseRequest(), { clientRequestId: "raw-429-test" }),
    ).rejects.toBeInstanceOf(RateLimitError);
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
