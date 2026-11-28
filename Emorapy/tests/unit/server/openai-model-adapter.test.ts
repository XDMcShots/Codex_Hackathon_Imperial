import {
  APIConnectionTimeoutError,
  APIUserAbortError,
  RateLimitError,
} from "openai";
import { describe, expect, it, vi } from "vitest";

import type { ModelAdapter } from "@/server/ai/adapter/model-adapter";
import { modelTaskRequestSchema } from "@/server/ai/contracts/model-task-request";
import { parseModelTaskOutput } from "@/server/ai/contracts/output";
import {
  modelTaskIds,
  modelTaskRegistry,
} from "@/server/ai/contracts/task-registry";
import { validOutputFor } from "@/server/ai/fake/valid-output-fixtures";
import {
  buildOpenAIResponseRequest,
  createConfiguredOpenAIModelAdapter,
  createOpenAIModelAdapter,
  deriveOpenAIClientRequestId,
  deriveOpenAISafetyIdentifier,
  OpenAICompletedResponseRejectedError,
  openAIReasoningEffortForTask,
} from "@/server/ai/openai/openai-model-adapter";
import type { HardenedOpenAIResponsesBoundary } from "@/server/ai/openai/hardened-openai-responses-boundary";
import { normalizeOpenAIModelTaskOutput } from "@/server/ai/openai/openai-output-schemas";
import {
  modelTaskPromptFor,
  modelTaskPrompts,
} from "@/server/ai/prompts/model-task-prompts";
import {
  executeModelTask as executeModelTaskWithAdmission,
  type ModelTaskExecutionOptions,
} from "@/server/ai/pipeline/execute-model-task";
import { disabledModelInputVNextExecutionAdmission } from "@/server/ai/pipeline/model-input-vnext-execution-admission";
import type { OpenAIEnvironment } from "@/server/config/openai-environment";
import { modelTaskRequestFixture } from "../../fixtures/model-task-request";

const configuration: OpenAIEnvironment = {
  OPENAI_API_KEY: "synthetic-test-key",
  OPENAI_CREDENTIAL_PROFILE_KEY: "openai_primary_v1",
  OPENAI_ATTESTED_ORGANIZATION: "org_synthetic",
  OPENAI_ATTESTED_PROJECT: "proj_synthetic",
  OPENAI_SAFETY_IDENTIFIER_SECRET:
    "synthetic-safety-identifier-secret-32-characters",
  OPENAI_MODEL_PRIVATE: "gpt-5.6-luna",
  OPENAI_MODEL_SHARED: "gpt-5.6-sol",
  OPENAI_REASONING_EFFORT: "high",
  OPENAI_STORE: false,
  MODEL_TIMEOUT_MS: 30_000,
};

type DisabledExecutionOptions = Omit<
  Extract<ModelTaskExecutionOptions, { adapter: ModelAdapter }>,
  "admission"
>;

function executeModelTask(options: DisabledExecutionOptions) {
  return executeModelTaskWithAdmission({
    ...options,
    admission: disabledModelInputVNextExecutionAdmission,
  });
}

function boundaryReturning(value: unknown, requestId = "req_synthetic") {
  const execute = vi.fn().mockResolvedValue({
    data: value,
    response: new Response(null, {
      status: 200,
      headers: { "x-request-id": requestId },
    }),
    requestId,
  });
  return {
    boundary: { execute } as unknown as HardenedOpenAIResponsesBoundary,
    execute,
  };
}

function completedResponse(output: unknown, model = "gpt-5.6-luna") {
  return {
    status: "completed",
    output: [],
    output_text: JSON.stringify(output),
    model,
    usage: {
      input_tokens: 100,
      input_tokens_details: { cached_tokens: 20 },
      output_tokens: 40,
      output_tokens_details: { reasoning_tokens: 10 },
      total_tokens: 140,
    },
  };
}

describe.each(modelTaskIds)("%s OpenAI request", (taskId) => {
  it("[EMO-CTX-EVAL-059][EMO-CTX-EVAL-060] uses the task-effective bounded contract", () => {
    const request = modelTaskRequestFixture(taskId, {
      principalScope: "owner:synthetic-test",
    });
    const providerRequest = buildOpenAIResponseRequest(request, configuration);
    const input = String(providerRequest.input);
    const parsedInput = JSON.parse(input) as Record<string, unknown>;
    const format = providerRequest.text?.format;
    const privateTask = taskId.startsWith("AI-PRI-");

    expect(providerRequest).toMatchObject({
      model: privateTask ? "gpt-5.6-luna" : "gpt-5.6-sol",
      instructions: modelTaskPrompts[taskId],
      max_output_tokens: modelTaskRegistry[taskId].maxOutputTokens,
      reasoning: { effort: privateTask ? "high" : "medium" },
      store: false,
    });
    expect(providerRequest.safety_identifier).toMatch(/^[a-f0-9]{64}$/);
    expect(providerRequest.safety_identifier).not.toContain(
      request.principalScope,
    );
    expect(format).toMatchObject({
      type: "json_schema",
      name: taskId.toLowerCase().replaceAll("-", "_"),
      strict: true,
    });
    expect(input).toContain(request.content[0]!.text);
    expect(input).toContain(request.sourceManifest[0]!.sourceId);
    expect(input).toContain(request.sourceManifest[0]!.authority);
    expect(parsedInput).not.toHaveProperty("operationId");
    expect(parsedInput).not.toHaveProperty("principalScope");
    expect(parsedInput).not.toHaveProperty("authorityVersion");
    expect(parsedInput).not.toHaveProperty("currentState");
    expect(input).not.toContain(configuration.OPENAI_API_KEY);
  });
});

describe("Private Conversation provider context", () => {
  it("[EMO-EVAL-PRI-CONTEXT-002] sends only the constant delivery-policy shape", () => {
    const request = modelTaskRequestFixture("AI-PRI-CONVERSE-001");
    const providerRequest = buildOpenAIResponseRequest(request, configuration);
    const input = JSON.parse(String(providerRequest.input)) as {
      deliveryPolicy: Record<string, unknown>;
    };

    expect(input.deliveryPolicy).toEqual(request.deliveryPolicy);
    expect(Object.keys(input.deliveryPolicy).sort()).toEqual([
      "directness",
      "pacing",
      "policyVersion",
      "questionStyle",
      "responseLength",
      "supportMode",
    ]);
    expect(JSON.stringify(input.deliveryPolicy)).not.toMatch(
      /itemId|itemVersion|sourceId|itemCount|status|withdrawnAt|ownerUserId/i,
    );
  });

  it("[EMO-MEM-C3B2-002] uses the individual support role with or without the p2 support plane", () => {
    const legacy = modelTaskRequestFixture("AI-PRI-CONVERSE-001");
    const parsed = modelTaskRequestSchema.parse({
      ...legacy,
      promptVersion: "p2",
      personalSupportContext: {
        policyVersion: "private_personal_support_context.v1",
        role: "non_evidence_owner_private_support",
        disclosurePolicy: "do_not_reveal_quote_or_cite",
        entries: [
          {
            memoryClass: "support_preference",
            statement: "I prefer acknowledgment before options.",
            supportImplication: "Reflect first, then offer one bounded option.",
            sensitivity: "moderate",
            assertionAuthority: "owner_self_statement",
          },
        ],
      },
    });
    const legacyProviderRequest = buildOpenAIResponseRequest(
      legacy,
      configuration,
    );
    const candidateProviderRequest = buildOpenAIResponseRequest(
      parsed,
      configuration,
    );
    const candidateInput = JSON.parse(
      String(candidateProviderRequest.input),
    ) as Record<string, unknown>;

    expect(legacyProviderRequest.instructions).toBe(
      modelTaskPrompts["AI-PRI-CONVERSE-001"],
    );
    expect(candidateProviderRequest.instructions).toBe(
      modelTaskPromptFor("AI-PRI-CONVERSE-001", "p2"),
    );
    expect(candidateProviderRequest.instructions).not.toBe(
      legacyProviderRequest.instructions,
    );
    for (const request of [legacyProviderRequest, candidateProviderRequest]) {
      expect(request.instructions).toContain(
        "You are the Mental Support assistant for one person's private chat.",
      );
      expect(request.instructions).toContain("choose one small next step");
      expect(request.instructions).not.toMatch(/EMORAPY|relationship-support/);
    }
    expect(candidateProviderRequest.text?.format).toEqual(
      legacyProviderRequest.text?.format,
    );
    expect(candidateInput.personalSupportContext).toEqual(
      parsed.personalSupportContext,
    );
    expect(candidateInput).not.toHaveProperty("personalProjection");
  });
});

describe("Shared Conversation Relationship support context", () => {
  it("[EMO-MEM-D3A-002] sends the strict p2 support plane without changing p1", () => {
    const legacy = modelTaskRequestFixture("AI-SHR-CONVERSE-001");
    const candidate = modelTaskRequestSchema.parse({
      ...legacy,
      promptVersion: "p2",
      relationshipSupportContext: {
        policyVersion: "shared_relationship_support_context.v1",
        role: "non_evidence_relationship_support",
        disclosurePolicy: "do_not_quote_cite_or_treat_as_evidence",
        entries: [
          {
            statement: "Short pauses help the conversation remain workable.",
            supportImplication: "Offer one neutral pause before options.",
            sensitivity: "low",
            assertionAuthority: "bilateral_shared_agreement",
          },
        ],
      },
    });
    const legacyProviderRequest = buildOpenAIResponseRequest(
      legacy,
      configuration,
    );
    const candidateProviderRequest = buildOpenAIResponseRequest(
      candidate,
      configuration,
    );
    const candidateInput = JSON.parse(
      String(candidateProviderRequest.input),
    ) as Record<string, unknown>;

    expect(legacyProviderRequest.instructions).toBe(
      modelTaskPrompts["AI-SHR-CONVERSE-001"],
    );
    expect(candidateProviderRequest.instructions).toBe(
      modelTaskPromptFor("AI-SHR-CONVERSE-001", "p2"),
    );
    expect(candidateProviderRequest.instructions).not.toBe(
      legacyProviderRequest.instructions,
    );
    expect(candidateInput.relationshipSupportContext).toEqual(
      candidate.relationshipSupportContext,
    );
    expect(candidateInput).not.toHaveProperty("relationshipProjection");
  });
});

describe("OpenAI invocation ceiling registration", () => {
  const request = modelTaskRequestFixture("AI-SHR-AGREEMENT-001");

  it("allows only the registered Agreement second-attempt ceiling", () => {
    expect(
      buildOpenAIResponseRequest(request, configuration, {
        attemptNumber: 2,
        maxOutputTokens: 2_000,
      }).max_output_tokens,
    ).toBe(2_000);
    expect(() =>
      buildOpenAIResponseRequest(request, configuration, {
        attemptNumber: 2,
        maxOutputTokens: 2_001,
      }),
    ).toThrow("Model invocation options are not registered.");
  });

  it("does not allow an output-ceiling retry for another task", () => {
    expect(() =>
      buildOpenAIResponseRequest(
        modelTaskRequestFixture("AI-SHR-FRAME-001"),
        configuration,
        { attemptNumber: 2, maxOutputTokens: 2_000 },
      ),
    ).toThrow("Model invocation options are not registered.");
  });
});

describe("OpenAI output transport normalization", () => {
  it.each(modelTaskIds)(
    "normalizes nullable transport fields before %s product validation",
    (taskId) => {
      const request = modelTaskRequestFixture(taskId);
      const normalized = normalizeOpenAIModelTaskOutput(taskId, {
        ...validOutputFor(request),
        proposedActions: null,
      });

      expect(normalized).not.toHaveProperty("proposedActions");
      expect(parseModelTaskOutput(taskId, normalized).success).toBe(true);
    },
  );
});

describe("OpenAI model adapter", () => {
  it("[EMO-CTX-EVAL-065][EMO-CTX-EVAL-069] returns normalized output through the hardened boundary", async () => {
    const request = modelTaskRequestFixture("AI-PRI-REFLECT-001");
    const { boundary, execute } = boundaryReturning(
      completedResponse({
        ...validOutputFor(request),
        proposedActions: null,
        capsuleCandidate: null,
      }),
    );
    const now = vi.fn().mockReturnValueOnce(100).mockReturnValueOnce(142);
    const signal = new AbortController().signal;

    const result = await createOpenAIModelAdapter({
      configuration,
      boundary,
      now,
    }).invoke(request, signal);

    expect(result).toMatchObject({
      kind: "completed",
      returnedModel: "gpt-5.6-luna",
      latencyMs: 42,
      usage: {
        inputTokens: 100,
        cachedInputTokens: 20,
        cacheWriteTokens: 0,
        outputTokens: 40,
        reasoningTokens: 10,
        totalTokens: 140,
      },
    });
    if (result.kind === "completed") {
      expect(result.output).not.toHaveProperty("proposedActions");
      expect(result.output).not.toHaveProperty("capsuleCandidate");
    }
    expect(execute).toHaveBeenCalledWith(
      expect.objectContaining({ store: false }),
      {
        clientRequestId: deriveOpenAIClientRequestId(request.operationId, 1),
        abortSignal: signal,
      },
    );
  });

  it("maps an explicit provider refusal", async () => {
    const { boundary } = boundaryReturning({
      status: "completed",
      output: [{ type: "message", content: [{ type: "refusal" }] }],
    });
    const result = await createOpenAIModelAdapter({
      configuration,
      boundary,
    }).invoke(
      modelTaskRequestFixture("AI-PRI-REFLECT-001"),
      new AbortController().signal,
    );

    expect(result).toEqual({
      kind: "refusal",
      reasonCode: "provider_refusal",
      providerRequestId: "req_synthetic",
    });
  });

  it.each(["max_output_tokens", "content_filter"] as const)(
    "maps %s incomplete output",
    async (reason) => {
      const { boundary } = boundaryReturning({
        status: "incomplete",
        incomplete_details: { reason },
        output: [],
      });
      const result = await createOpenAIModelAdapter({
        configuration,
        boundary,
      }).invoke(
        modelTaskRequestFixture("AI-PRI-REFLECT-001"),
        new AbortController().signal,
      );

      expect(result).toEqual({
        kind: "incomplete",
        reasonCode: reason,
        providerRequestId: "req_synthetic",
      });
    },
  );

  it("[EMO-CTX-EVAL-068] maps rate limits to a capped retry delay", async () => {
    const execute = vi
      .fn()
      .mockRejectedValue(
        new RateLimitError(
          429,
          { message: "sensitive provider detail" },
          undefined,
          new Headers({ "retry-after": "90" }),
        ),
      );
    const boundary = { execute } as unknown as HardenedOpenAIResponsesBoundary;
    const result = await createOpenAIModelAdapter({
      configuration,
      boundary,
    }).invoke(
      modelTaskRequestFixture("AI-PRI-REFLECT-001"),
      new AbortController().signal,
    );

    expect(result).toEqual({ kind: "rate_limited", retryAfterMs: 60_000 });
  });

  it.each([new APIConnectionTimeoutError(), new APIUserAbortError()])(
    "[EMO-CTX-EVAL-068] maps timeout and abort errors without exposing details",
    async (error) => {
      const execute = vi.fn().mockRejectedValue(error);
      const boundary = {
        execute,
      } as unknown as HardenedOpenAIResponsesBoundary;
      const result = await createOpenAIModelAdapter({
        configuration,
        boundary,
      }).invoke(
        modelTaskRequestFixture("AI-PRI-REFLECT-001"),
        new AbortController().signal,
      );

      expect(result).toEqual({
        kind: "provider_error",
        reasonCode:
          error instanceof APIConnectionTimeoutError
            ? "provider_deadline"
            : "provider_abort",
        retryable: false,
      });
    },
  );

  it("sanitizes generic provider errors", async () => {
    const execute = vi
      .fn()
      .mockRejectedValue(new Error("raw sensitive detail"));
    const boundary = {
      execute,
    } as unknown as HardenedOpenAIResponsesBoundary;

    await expect(
      createOpenAIModelAdapter({ configuration, boundary }).invoke(
        modelTaskRequestFixture("AI-PRI-REFLECT-001"),
        new AbortController().signal,
      ),
    ).resolves.toEqual({
      kind: "provider_error",
      reasonCode: "provider_delivery_unknown",
      retryable: false,
    });
  });

  it("classifies a completed semantic rejection without carrying response content", async () => {
    const completionMetadata = {
      returnedModel: "gpt-5.6-sol",
      providerRequestId: "req_synthetic_completed_rejection",
      usage: {
        inputTokens: 120,
        cachedInputTokens: 0,
        cacheWriteTokens: 0,
        outputTokens: 40,
        reasoningTokens: 4,
        totalTokens: 160,
      },
    };
    const execute = vi
      .fn()
      .mockRejectedValue(
        new OpenAICompletedResponseRejectedError(completionMetadata),
      );
    const boundary = { execute } as unknown as HardenedOpenAIResponsesBoundary;
    const result = await createOpenAIModelAdapter({
      configuration,
      boundary,
    }).invoke(
      modelTaskRequestFixture("AI-SHR-CONVERSE-001"),
      new AbortController().signal,
    );

    expect(result).toEqual({
      kind: "provider_error",
      reasonCode: "provider_invalid_response",
      retryable: false,
      providerRequestId: "req_synthetic_completed_rejection",
      completedResponseMetadata: completionMetadata,
    });
    expect(JSON.stringify(result)).not.toContain("output_text");
    expect(JSON.stringify(result)).not.toContain("userVisibleText");
  });

  it("drops malformed completion metadata while retaining the invalid-response classification", async () => {
    const execute = vi.fn().mockRejectedValue(
      new OpenAICompletedResponseRejectedError({
        returnedModel: "gpt-5.6-sol",
        providerRequestId: "req_synthetic_completed_rejection",
        usage: {
          inputTokens: 120,
          cachedInputTokens: 0,
          cacheWriteTokens: 0,
          outputTokens: 40,
          reasoningTokens: 4,
          totalTokens: 160,
        },
        output: "must not enter typed metadata",
      }),
    );
    const boundary = { execute } as unknown as HardenedOpenAIResponsesBoundary;

    await expect(
      createOpenAIModelAdapter({ configuration, boundary }).invoke(
        modelTaskRequestFixture("AI-SHR-CONVERSE-001"),
        new AbortController().signal,
      ),
    ).resolves.toEqual({
      kind: "provider_error",
      reasonCode: "provider_invalid_response",
      retryable: false,
    });
  });

  it("[EMO-CTX-EVAL-066] rejects hostile ambient OpenAI routing before fetch reach", () => {
    const fetch = vi.fn<typeof globalThis.fetch>();

    expect(() =>
      createConfiguredOpenAIModelAdapter({
        configuration,
        environment: { OPENAI_BASE_URL: "https://attacker.invalid/v1" },
        fetch,
      }),
    ).toThrow("Unsafe OpenAI ambient configuration: OPENAI_BASE_URL");
    expect(fetch).not.toHaveBeenCalled();
  });

  it("classifies malformed received output as definitive invalid response", async () => {
    const { boundary } = boundaryReturning({
      ...completedResponse({}),
      output_text: "not-json",
    });

    await expect(
      createOpenAIModelAdapter({ configuration, boundary }).invoke(
        modelTaskRequestFixture("AI-PRI-REFLECT-001"),
        new AbortController().signal,
      ),
    ).resolves.toEqual({
      kind: "provider_error",
      reasonCode: "provider_invalid_response",
      retryable: false,
      providerRequestId: "req_synthetic",
    });
  });

  it("withholds a completed response without auditable usage", async () => {
    const response = completedResponse({});
    const { boundary } = boundaryReturning({ ...response, usage: null });

    await expect(
      createOpenAIModelAdapter({ configuration, boundary }).invoke(
        modelTaskRequestFixture("AI-PRI-REFLECT-001"),
        new AbortController().signal,
      ),
    ).resolves.toEqual({
      kind: "provider_error",
      reasonCode: "provider_invalid_response",
      retryable: false,
      providerRequestId: "req_synthetic",
    });
  });

  it("[EMO-CTX-EVAL-061] withholds an unapproved returned model", async () => {
    const request = modelTaskRequestFixture("AI-PRI-REFLECT-001");
    const { boundary } = boundaryReturning(
      completedResponse(validOutputFor(request), "gpt-5.6-sol"),
    );

    await expect(
      createOpenAIModelAdapter({ configuration, boundary }).invoke(
        request,
        new AbortController().signal,
      ),
    ).resolves.toEqual({
      kind: "provider_error",
      reasonCode: "provider_invalid_response",
      retryable: false,
      providerRequestId: "req_synthetic",
    });
  });

  it.each([
    ["max_output_tokens", "model_unavailable", true],
    ["content_filter", "invalid_model_output", false],
  ] as const)(
    "keeps %s incomplete output withheld by the product pipeline",
    async (reasonCode, applicationErrorCode, retryable) => {
      const result = await executeModelTask({
        adapter: {
          invoke: async () => ({ kind: "incomplete", reasonCode }),
        },
        request: modelTaskRequestFixture("AI-PRI-REFLECT-001"),
        forbiddenOutputCanaries: [],
        readCurrentAuthority: () => ({
          authorityVersion: 1,
          contextStatus: "active",
        }),
      });

      expect(result).toEqual({
        status: "withheld",
        failureKind:
          reasonCode === "max_output_tokens"
            ? "max_output_tokens"
            : "provider_incomplete",
        applicationErrorCode,
        retryable,
      });
    },
  );

  it("[EMO-CTX-EVAL-068] withholds delivery-unknown provider errors without retry authority", async () => {
    const result = await executeModelTask({
      adapter: {
        invoke: async () => ({
          kind: "provider_error",
          reasonCode: "provider_delivery_unknown",
          retryable: false,
        }),
      },
      request: modelTaskRequestFixture("AI-PRI-REFLECT-001"),
      forbiddenOutputCanaries: [],
      readCurrentAuthority: () => ({
        authorityVersion: 1,
        contextStatus: "active",
      }),
    });

    expect(result).toEqual({
      status: "withheld",
      failureKind: "provider_error",
      applicationErrorCode: "model_unavailable",
      retryable: false,
    });
  });

  it("[EMO-CTX-EVAL-067] derives a secret-bound non-raw safety identifier", () => {
    const secret = "synthetic-secret-at-least-32-characters";
    const first = deriveOpenAISafetyIdentifier("owner:synthetic-test", secret);
    expect(first).toHaveLength(64);
    expect(first).toBe(
      deriveOpenAISafetyIdentifier("owner:synthetic-test", secret),
    );
    expect(first).not.toBe(
      deriveOpenAISafetyIdentifier("owner:another-synthetic-test", secret),
    );
    expect(first).not.toBe(
      deriveOpenAISafetyIdentifier(
        "owner:synthetic-test",
        "another-synthetic-secret-at-least-32-characters",
      ),
    );
  });

  it("uses only the Private conversation override in the legacy model adapter", () => {
    const configured: OpenAIEnvironment = {
      ...configuration,
      OPENAI_REASONING_EFFORT_PRIVATE_CONVERSATION: "low",
      OPENAI_REASONING_EFFORT_SHARED_CONVERSATION: "high",
    };
    const personalRequest = buildOpenAIResponseRequest(
      modelTaskRequestFixture("AI-PRI-CONVERSE-001"),
      configured,
    );
    const otherPrivateRequest = buildOpenAIResponseRequest(
      modelTaskRequestFixture("AI-PRI-REFLECT-001"),
      configured,
    );
    const sharedRequest = buildOpenAIResponseRequest(
      modelTaskRequestFixture("AI-SHR-CONVERSE-001"),
      configured,
    );

    expect(
      openAIReasoningEffortForTask("AI-PRI-CONVERSE-001", configured),
    ).toBe("low");
    expect(personalRequest.reasoning).toEqual({ effort: "low" });
    expect(openAIReasoningEffortForTask("AI-PRI-REFLECT-001", configured)).toBe(
      "high",
    );
    expect(otherPrivateRequest.reasoning).toEqual({ effort: "high" });
    expect(
      openAIReasoningEffortForTask("AI-SHR-CONVERSE-001", configured),
    ).toBe("medium");
    expect(sharedRequest.reasoning).toEqual({ effort: "medium" });
  });
});
