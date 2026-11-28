import { describe, expect, it, vi } from "vitest";

import { createHardenedOpenAIResponsesBoundary } from "@/server/ai/openai/hardened-openai-responses-boundary";
import type { InputTokenCountProjection } from "@/server/ai/provider-control/input-token-count-projection";
import { createOpenAIInputTokenCountTransport } from "@/server/ai/provider-control/openai-input-token-count-transport";
import {
  contentFreeCanonicalDigest,
  freezeProviderExecutionProfile,
} from "@/server/ai/provider-control/provider-execution-profile";

const inputTokensURL = "https://api.openai.com/v1/responses/input_tokens";
const canaryApiKey = "synthetic-count-api-key-canary";
const requestCanary = "private-count-request-canary";

function profile() {
  return {
    credentialProfileKey: "openai_primary_v1",
    apiKey: canaryApiKey,
    organization: "org_synthetic",
    project: "proj_synthetic",
    timeoutMs: 5_000,
  } as const;
}

function executionProfile(projectKeyDigest: string) {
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
          { type: "text" },
        ),
        verbosity: "medium",
      },
      tools: {
        definitionsDigest: contentFreeCanonicalDigest(
          "emorapy.responses_tools.v1",
          [],
        ),
        count: 0,
        toolChoiceDigest: contentFreeCanonicalDigest(
          "emorapy.responses_tool_choice.v1",
          "none",
        ),
        parallelToolCalls: false,
      },
      includeDigest: contentFreeCanonicalDigest(
        "emorapy.responses_include.v1",
        [],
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
  });
}

function projection(profileDigest: string): InputTokenCountProjection {
  const request = Object.freeze({
    model: "gpt-5.6-sol",
    instructions: "Synthetic count instructions",
    input: requestCanary,
    reasoning: {
      context: "current_turn" as const,
      mode: "standard" as const,
      effort: "medium" as const,
      summary: null,
    },
    text: { format: { type: "text" as const }, verbosity: "medium" as const },
    tools: [],
    tool_choice: "none" as const,
    parallel_tool_calls: false,
    truncation: "disabled" as const,
  });
  return Object.freeze({
    version: "input_token_count_projection.v1",
    providerProjectionHash: "1".repeat(64),
    authorityInputHash: "2".repeat(64),
    sourceManifestDigest: "3".repeat(64),
    providerExecutionProfileDigest: profileDigest,
    requestDigest: contentFreeCanonicalDigest(
      "emorapy.input_token_count_request.v1",
      request,
    ),
    projectionDigest: "4".repeat(64),
    request,
  });
}

const envelope = {
  attemptId: "00000000-0000-4000-8000-000000000001",
  graphId: "00000000-0000-4000-8000-000000000002",
  nodeId: "00000000-0000-4000-8000-000000000003",
  clientRequestId: "00000000-0000-4000-8000-000000000004",
} as const;

function syntheticResponse(body: unknown, status = 200, url = inputTokensURL) {
  const response = new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json",
      "x-request-id": "req_synthetic_count",
    },
  });
  Object.defineProperty(response, "url", { configurable: true, value: url });
  return response;
}

function transportFor(fetch: typeof globalThis.fetch) {
  const boundary = createHardenedOpenAIResponsesBoundary({
    environment: {},
    profile: profile(),
    fetch,
  });
  const frozenProfile = executionProfile(boundary.projectKeyDigest);
  return {
    boundary,
    frozenProfile,
    transport: createOpenAIInputTokenCountTransport({
      boundary,
      providerExecutionProfile: frozenProfile.profile,
      projection: projection(frozenProfile.digest),
    }),
  };
}

describe("hardened OpenAI input-token count transport", () => {
  it("uses the exact endpoint once and returns a strict provider count", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async (input, init) => {
      expect(String(input)).toBe(inputTokensURL);
      expect(init?.redirect).toBe("manual");
      expect(new Headers(init?.headers).get("x-client-request-id")).toBe(
        envelope.clientRequestId,
      );
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      expect(body).toMatchObject({
        model: "gpt-5.6-sol",
        input: requestCanary,
        truncation: "disabled",
      });
      expect(body).not.toHaveProperty("conversation");
      expect(body).not.toHaveProperty("previous_response_id");
      return syntheticResponse({
        object: "response.input_tokens",
        input_tokens: 321,
      });
    });
    const { transport } = transportFor(fetch);

    await expect(transport.handoff(envelope)).resolves.toMatchObject({
      kind: "completed",
      providerRequestId: "req_synthetic_count",
      responseObject: "response.input_tokens",
      inputTokens: 321,
      metadata: { httpStatus: 200 },
    });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(transport.handoffCount()).toBe(1);
  });

  it.each([
    {},
    { object: "response", input_tokens: 1 },
    { object: "response.input_tokens", input_tokens: -1 },
    { object: "response.input_tokens", input_tokens: 1.5 },
    {
      object: "response.input_tokens",
      input_tokens: Number.MAX_SAFE_INTEGER + 1,
    },
    { object: "response.input_tokens", input_tokens: "1" },
  ])("rejects malformed count response %#", async (body) => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () =>
      syntheticResponse(body),
    );
    const { transport } = transportFor(fetch);

    await expect(transport.handoff(envelope)).resolves.toMatchObject({
      kind: "failed",
      failureClass: "provider_invalid_response",
    });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("rejects redirects without retrying or following them", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () =>
      syntheticResponse({}, 307, inputTokensURL),
    );
    const { transport } = transportFor(fetch);

    await expect(transport.handoff(envelope)).resolves.toMatchObject({
      kind: "failed",
      failureClass: "provider_configuration",
    });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(transport.handoffCount()).toBe(1);
  });

  it("rejects a projection bound to another provider profile before handoff", () => {
    const fetch = vi.fn<typeof globalThis.fetch>();
    const boundary = createHardenedOpenAIResponsesBoundary({
      environment: {},
      profile: profile(),
      fetch,
    });
    const frozenProfile = executionProfile(boundary.projectKeyDigest);

    expect(() =>
      createOpenAIInputTokenCountTransport({
        boundary,
        providerExecutionProfile: frozenProfile.profile,
        projection: projection("f".repeat(64)),
      }),
    ).toThrow("input_count_boundary_identity_mismatch");
    expect(fetch).not.toHaveBeenCalled();
  });
});
