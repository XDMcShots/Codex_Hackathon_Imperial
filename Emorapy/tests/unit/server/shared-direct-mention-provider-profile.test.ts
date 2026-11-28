import { describe, expect, it } from "vitest";
import type { Response as OpenAIResponse } from "openai/resources/responses/responses";

import { modelTaskRegistry } from "@/server/ai/contracts/task-registry";
import { modelTaskRequestFixture } from "../../fixtures/model-task-request";
import {
  assertResponsesRequestMatchesProviderExecutionProfile,
  evaluateProviderSemanticEvidence,
  extractProviderSemanticEvidence,
  freezeProviderExecutionProfile,
} from "@/server/ai/provider-control/provider-execution-profile";
import {
  buildSharedDirectMentionProviderRequest,
  createSharedDirectMentionProviderProfile,
} from "@/server/ai/provider-control/shared-direct-mention-provider-profile";
import { deriveOpenAIProjectKeyDigest } from "@/server/ai/openai/openai-provider-identity-binding";
import { hardenedOpenAISDKVersion } from "@/server/ai/openai/hardened-openai-responses-boundary";
import type { ModelTaskRequest } from "@/server/ai/contracts/model-task-request";
import type { OpenAIEnvironment } from "@/server/config/openai-environment";
import { standaloneAlphaV1BudgetProfile } from "@/server/runtime-budget/budget-profiles";

const configuration: OpenAIEnvironment = {
  OPENAI_API_KEY: "synthetic-test-key-shared-profile",
  OPENAI_CREDENTIAL_PROFILE_KEY: "openai_primary_v1",
  OPENAI_ATTESTED_ORGANIZATION: "org_synthetic_shared_profile",
  OPENAI_ATTESTED_PROJECT: "proj_synthetic_shared_profile",
  OPENAI_SAFETY_IDENTIFIER_SECRET:
    "synthetic-shared-profile-safety-secret-32-characters",
  OPENAI_MODEL_PRIVATE: "gpt-5.6-luna",
  OPENAI_MODEL_SHARED: "gpt-5.6-sol",
  OPENAI_REASONING_EFFORT: "high",
  OPENAI_STORE: false,
  MODEL_TIMEOUT_MS: 30_000,
};

const projectKeyDigest = deriveOpenAIProjectKeyDigest({
  organizationId: configuration.OPENAI_ATTESTED_ORGANIZATION,
  projectId: configuration.OPENAI_ATTESTED_PROJECT,
});

const boundaryIdentity = {
  version: "hardened_openai_responses_boundary.v1" as const,
  sdkVersion: hardenedOpenAISDKVersion,
  credentialProfileKey: configuration.OPENAI_CREDENTIAL_PROFILE_KEY,
  projectKeyDigest,
};

const pricing = standaloneAlphaV1BudgetProfile.model.pricing;

function directMentionRequest(): ModelTaskRequest {
  const fixture = modelTaskRequestFixture("AI-SHR-CONVERSE-001", {
    principalScope: "owner:shared-profile-private-marker",
  });
  const sourceManifest = fixture.sourceManifest.filter(
    (source) =>
      source.authority === "shared_human_message" ||
      source.authority === "shared_ai_message_context",
  );
  const sourceIdByOriginalId = new Map(
    sourceManifest.map(
      (source, index) =>
        [source.sourceId, `shared-message:${index + 1}`] as const,
    ),
  );
  const humanEvidenceSourceIds =
    fixture.requestedIntervention!.evidenceSourceIds.map((sourceId) =>
      sourceIdByOriginalId.get(sourceId)!,
    );

  return {
    ...fixture,
    conversationContext: {
      version: "shared_speakers_v1",
      currentSpeaker: "participant_a",
      currentSourceId: humanEvidenceSourceIds.at(-1)!,
      sourceSpeakers: sourceManifest.map((source) => ({
        sourceId: sourceIdByOriginalId.get(source.sourceId)!,
        speaker:
          source.authority === "shared_ai_message_context"
            ? "facilitator"
            : "participant_a",
      })),
    },
    sourceManifest: sourceManifest.map((source) => ({
      ...source,
      sourceId: sourceIdByOriginalId.get(source.sourceId)!,
    })),
    content: fixture.content
      .filter((source) => sourceIdByOriginalId.has(source.sourceId))
      .map((source) => ({
        ...source,
        sourceId: sourceIdByOriginalId.get(source.sourceId)!,
      })),
    requestedIntervention: {
      ...fixture.requestedIntervention!,
      evidenceSourceIds: humanEvidenceSourceIds,
    },
    constraints: {
      allowedProposedActions: ["continue_without_ai"],
      prohibitedEffects: [
        "authorize",
        "consent",
        "share",
        "diagnose",
        "transition_state",
        "notify",
      ],
    },
  };
}

function sharedProfile(
  currentConfiguration: OpenAIEnvironment = configuration,
) {
  return createSharedDirectMentionProviderProfile({
    configuration: currentConfiguration,
    boundary: boundaryIdentity,
    pricing,
  });
}

function endpointResponse() {
  const request = buildSharedDirectMentionProviderRequest(
    directMentionRequest(),
    configuration,
  );
  const format = JSON.parse(JSON.stringify(request.text!.format));
  const schema = Object.fromEntries(
    Object.entries(format.schema).filter(([key]) => key !== "$schema"),
  );
  return {
    model: "gpt-5.6-sol",
    service_tier: "default",
    background: false,
    previous_response_id: null,
    truncation: "disabled",
    reasoning: request.reasoning,
    text: {
      verbosity: "medium",
      format: { ...format, schema, description: null },
    },
    tools: [],
    tool_choice: "none",
    parallel_tool_calls: false,
    max_output_tokens: 800,
    safety_identifier: "a".repeat(64),
    prompt_cache_key: null,
    prompt_cache_options: { mode: "explicit", ttl: "30m" },
    prompt_cache_retention: "24h",
    temperature: 1,
    top_p: 0.98,
    user: null,
    usage: {
      input_tokens: 798,
      output_tokens: 225,
      total_tokens: 1023,
      input_tokens_details: { cached_tokens: 0, cache_write_tokens: 0 },
      output_tokens_details: { reasoning_tokens: 0 },
    },
  };
}

function evaluateResponse(response: ReturnType<typeof endpointResponse>) {
  const { profile, digest } = sharedProfile();
  const evidence = extractProviderSemanticEvidence(
    response as unknown as OpenAIResponse,
    digest,
    profile.responseCompatibility,
  );
  expect(evidence).toBeDefined();
  return evaluateProviderSemanticEvidence(profile, evidence!);
}

function setResponseField(
  response: ReturnType<typeof endpointResponse>,
  field: "temperature" | "top_p" | "user",
  value: unknown,
) {
  (response as unknown as Record<typeof field, unknown>)[field] = value;
}

function deleteResponseField(
  response: ReturnType<typeof endpointResponse>,
  field: "temperature" | "top_p",
) {
  delete (response as unknown as Record<typeof field, unknown>)[field];
}

describe("shared direct-mention provider profile", () => {
  it("keeps the legacy medium identity by default and binds explicit conversation effort", () => {
    const commonHigh = sharedProfile(configuration);
    const commonLowConfiguration: OpenAIEnvironment = {
      ...configuration,
      OPENAI_REASONING_EFFORT: "low",
    };
    const commonLow = sharedProfile(commonLowConfiguration);
    const defaultWire = buildSharedDirectMentionProviderRequest(
      directMentionRequest(),
      commonLowConfiguration,
    );

    expect(commonHigh.profile.requestPosture.reasoning.effort).toBe("medium");
    expect(commonLow.profile.requestPosture.reasoning.effort).toBe("medium");
    expect(commonLow.digest).toBe(commonHigh.digest);
    expect(commonHigh.digest).toBe(
      "6b2a8e9b46af8d4b4f259c05b8392451d7c482ca510cb5cf5f1167119c0a961a",
    );
    expect(defaultWire.reasoning).toMatchObject({ effort: "medium" });

    const explicitMediumConfiguration: OpenAIEnvironment = {
      ...configuration,
      OPENAI_REASONING_EFFORT_SHARED_CONVERSATION: "medium",
    };
    const explicitMedium = sharedProfile(explicitMediumConfiguration);
    expect(explicitMedium.profile.requestPosture.reasoning.effort).toBe(
      "medium",
    );
    expect(
      buildSharedDirectMentionProviderRequest(
        directMentionRequest(),
        explicitMediumConfiguration,
      ).reasoning,
    ).toMatchObject({ effort: "medium" });
    expect(explicitMedium.digest).toBe(commonHigh.digest);

    const explicitHighConfiguration: OpenAIEnvironment = {
      ...configuration,
      OPENAI_REASONING_EFFORT_SHARED_CONVERSATION: "high",
    };
    const explicitHigh = sharedProfile(explicitHighConfiguration);
    expect(explicitHigh.profile.requestPosture.reasoning.effort).toBe("high");
    expect(
      buildSharedDirectMentionProviderRequest(
        directMentionRequest(),
        explicitHighConfiguration,
      ).reasoning,
    ).toMatchObject({ effort: "high" });
    expect(explicitHigh.digest).not.toBe(commonHigh.digest);
  });

  it("accepts observed provider-selected sampling under the v4 response policy", () => {
    const response = endpointResponse();
    expect(evaluateResponse(response).decision).toBe("validated");
    const { profile, digest } = sharedProfile();
    const old = freezeProviderExecutionProfile({
      ...profile,
      responseCompatibility: undefined,
      configFamily: { ...profile.configFamily, version: "v1" },
    });
    expect(old.digest).not.toBe(digest);
    const evidence = extractProviderSemanticEvidence(
      response as unknown as OpenAIResponse,
      old.digest,
    )!;
    expect(
      evaluateProviderSemanticEvidence(old.profile, evidence).outcomeCode,
    ).toBe("semantic_text_format_mismatch");
    expect(
      evaluateProviderSemanticEvidence(profile, evidence).outcomeCode,
    ).toBe("semantic_profile_digest_mismatch");
  });

  it.each([
    ["temperature", 0],
    ["temperature", 0.5],
    ["temperature", 1],
    ["temperature", 2],
    ["top_p", 0],
    ["top_p", 0.5],
    ["top_p", 0.98],
    ["top_p", 1],
  ] as const)("retains valid provider-selected %s value %s", (field, value) => {
    const response = endpointResponse();
    setResponseField(response, field, value);
    expect(evaluateResponse(response).decision).toBe("validated");
    const { profile, digest } = sharedProfile();
    const evidence = extractProviderSemanticEvidence(
      response as unknown as OpenAIResponse,
      digest,
      profile.responseCompatibility,
    )!;
    expect(evidence[field === "top_p" ? "topP" : "temperature"]).toBe(value);
  });

  it.each(["temperature", "top_p"] as const)(
    "preserves the existing nullable %s response contract",
    (field) => {
      const response = endpointResponse();
      setResponseField(response, field, null);
      expect(evaluateResponse(response).decision).toBe("validated");
    },
  );

  it.each([
    ["temperature", -0.01],
    ["temperature", 2.01],
    ["temperature", "1"],
    ["temperature", Number.NaN],
    ["temperature", Number.POSITIVE_INFINITY],
    ["temperature", true],
    ["temperature", {}],
    ["temperature", undefined],
    ["top_p", -0.01],
    ["top_p", 1.01],
    ["top_p", "0.98"],
    ["top_p", Number.NaN],
    ["top_p", Number.NEGATIVE_INFINITY],
    ["top_p", false],
    ["top_p", []],
    ["top_p", undefined],
  ] as const)("rejects invalid %s value %s", (field, value) => {
    const response = endpointResponse();
    setResponseField(response, field, value);
    expect(evaluateResponse(response).outcomeCode).toBe(
      "semantic_unregistered_wire_field",
    );
  });

  it("keeps historical v3 receipt interpretation and admission identity separate", () => {
    const current = sharedProfile();
    const old = freezeProviderExecutionProfile({
      ...current.profile,
      configFamily: { ...current.profile.configFamily, version: "v3" },
      responseCompatibility: {
        ...current.profile.responseCompatibility!,
        version: "shared_direct_mention_response_v3",
      },
    });
    expect(old.digest).not.toBe(current.digest);
    const response = endpointResponse();
    response.top_p = 1;
    const oldEvidence = extractProviderSemanticEvidence(
      response as unknown as OpenAIResponse,
      old.digest,
      old.profile.responseCompatibility,
    )!;
    expect(oldEvidence).toMatchObject({
      temperature: "endpoint_default_1",
      topP: "endpoint_default_1",
    });
    expect(
      evaluateProviderSemanticEvidence(old.profile, oldEvidence).decision,
    ).toBe("validated");
    expect(
      evaluateProviderSemanticEvidence(current.profile, oldEvidence)
        .outcomeCode,
    ).toBe("semantic_profile_digest_mismatch");
    response.top_p = 0.98;
    const rejectedOld = extractProviderSemanticEvidence(
      response as unknown as OpenAIResponse,
      old.digest,
      old.profile.responseCompatibility,
    )!;
    expect(
      evaluateProviderSemanticEvidence(old.profile, rejectedOld).outcomeCode,
    ).toBe("semantic_unregistered_wire_field");
    expect(() =>
      freezeProviderExecutionProfile({
        ...current.profile,
        configFamily: { ...current.profile.configFamily, version: "v3" },
      }),
    ).toThrow();
    expect(() =>
      freezeProviderExecutionProfile({
        ...old.profile,
        configFamily: { ...old.profile.configFamily, version: "v4" },
      }),
    ).toThrow();
  });

  it("rejects forged legacy or out-of-range evidence under v4", () => {
    const { profile, digest } = sharedProfile();
    const evidence = extractProviderSemanticEvidence(
      endpointResponse() as unknown as OpenAIResponse,
      digest,
      profile.responseCompatibility,
    )!;
    for (const topP of [
      "endpoint_default_1",
      -1,
      1.01,
      Infinity,
      NaN,
    ] as const) {
      expect(
        evaluateProviderSemanticEvidence(profile, { ...evidence, topP })
          .outcomeCode,
      ).toBe("semantic_unregistered_wire_field");
    }
  });

  it.each(["temperature", "top_p"] as const)(
    "keeps outbound %s controls forbidden despite valid response values",
    (field) => {
      const request = buildSharedDirectMentionProviderRequest(
        directMentionRequest(),
        configuration,
      );
      expect(request).not.toHaveProperty(field);
      expect(() =>
        assertResponsesRequestMatchesProviderExecutionProfile(
          sharedProfile().profile,
          { ...request, [field]: 0.98 },
        ),
      ).toThrow();
    },
  );

  it.each(["temperature", "top_p"] as const)(
    "rejects missing %s evidence",
    (field) => {
      const response = endpointResponse();
      deleteResponseField(response, field);
      const { profile, digest } = sharedProfile();
      expect(
        extractProviderSemanticEvidence(
          response as unknown as OpenAIResponse,
          digest,
          profile.responseCompatibility,
        ),
      ).toBeUndefined();
    },
  );

  it("rejects a forged missing sampling marker", () => {
    const response = endpointResponse();
    const { profile, digest } = sharedProfile();
    const evidence = extractProviderSemanticEvidence(
      response as unknown as OpenAIResponse,
      digest,
      profile.responseCompatibility,
    )!;
    const forged = {
      ...evidence,
      temperature: "not_returned_by_endpoint" as const,
    };
    expect(evaluateProviderSemanticEvidence(profile, forged).outcomeCode).toBe(
      "semantic_unregistered_wire_field",
    );
  });

  it("rejects an empty legacy user identifier", () => {
    const response = endpointResponse();
    setResponseField(response, "user", "");
    expect(evaluateResponse(response).outcomeCode).toBe(
      "semantic_unregistered_wire_field",
    );
  });

  it("does not accept sampling values outside the registered Shared v4 profile", () => {
    const { profile } = sharedProfile();
    const request = buildSharedDirectMentionProviderRequest(
      directMentionRequest(),
      configuration,
    );
    const response = endpointResponse() as unknown as Record<string, unknown>;
    delete response.prompt_cache_retention;
    const legacy = freezeProviderExecutionProfile({
      ...profile,
      responseCompatibility: undefined,
      configFamily: { ...profile.configFamily, version: "v1" },
    });
    const evidence = extractProviderSemanticEvidence(
      {
        ...response,
        text: request.text,
        prompt_cache_options: { mode: "explicit" },
      } as unknown as OpenAIResponse,
      legacy.digest,
    );
    expect(evidence).toMatchObject({
      temperature: "present",
      topP: "present",
    });
    expect(
      evaluateProviderSemanticEvidence(legacy.profile, evidence!).outcomeCode,
    ).toBe("semantic_unregistered_wire_field");
    expect(() =>
      freezeProviderExecutionProfile({
        ...profile,
        configFamily: { key: "unrelated_family", version: "v3" },
      }),
    ).toThrow();
  });

  it("keeps outbound format matching exact despite response compatibility", () => {
    const request = buildSharedDirectMentionProviderRequest(
      directMentionRequest(),
      configuration,
    );
    const response = endpointResponse();
    expect(() =>
      assertResponsesRequestMatchesProviderExecutionProfile(
        sharedProfile().profile,
        {
          ...request,
          text: { ...request.text, format: response.text.format },
        },
      ),
    ).toThrow();
    const { profile } = sharedProfile();
    expect(() =>
      assertResponsesRequestMatchesProviderExecutionProfile(
        {
          ...profile,
          responseCompatibility: {
            ...profile.responseCompatibility!,
            textFormatDigest: "0".repeat(64),
          },
        },
        request,
      ),
    ).toThrow();
  });

  it.each([
    [
      "name",
      (r: ReturnType<typeof endpointResponse>) => {
        r.text.format.name = "different_task";
      },
    ],
    [
      "strictness",
      (r: ReturnType<typeof endpointResponse>) => {
        r.text.format.strict = false;
      },
    ],
    [
      "required fields",
      (r: ReturnType<typeof endpointResponse>) => {
        r.text.format.schema.required.pop();
      },
    ],
    [
      "additional properties",
      (r: ReturnType<typeof endpointResponse>) => {
        r.text.format.schema.additionalProperties = true;
      },
    ],
    [
      "description text",
      (r: ReturnType<typeof endpointResponse>) => {
        r.text.format.description = "unexpected_instruction";
      },
    ],
    [
      "dialect change",
      (r: ReturnType<typeof endpointResponse>) => {
        r.text.format.schema.$schema =
          "https://json-schema.org/draft/2020-12/schema";
      },
    ],
  ])("rejects format %s drift", (_label, mutate) => {
    const response = endpointResponse();
    mutate(response);
    expect(evaluateResponse(response).outcomeCode).toBe(
      "semantic_text_format_mismatch",
    );
  });

  it.each([
    [
      "mode",
      (r: ReturnType<typeof endpointResponse>) => {
        r.prompt_cache_options.mode = "implicit";
      },
    ],
    [
      "TTL",
      (r: ReturnType<typeof endpointResponse>) => {
        r.prompt_cache_options.ttl = "1h";
      },
    ],
    [
      "retention",
      (r: ReturnType<typeof endpointResponse>) => {
        r.prompt_cache_retention = "in_memory";
      },
    ],
  ])("rejects cache %s drift", (_label, mutate) => {
    const response = endpointResponse();
    mutate(response);
    expect(evaluateResponse(response).outcomeCode).toBe(
      "semantic_cache_posture_mismatch",
    );
  });

  it.each(["cached_tokens", "cache_write_tokens"] as const)(
    "rejects unexpected %s usage",
    (key) => {
      const response = endpointResponse();
      response.usage.input_tokens_details[key] = 1;
      expect(evaluateResponse(response).outcomeCode).toBe(
        "semantic_cache_usage_mismatch",
      );
    },
  );

  it("rejects unknown cache options instead of dropping them as defaults", () => {
    const response = endpointResponse();
    Object.assign(response.prompt_cache_options, { unknown_option: true });
    expect(evaluateResponse(response).outcomeCode).toBe(
      "semantic_cache_posture_mismatch",
    );
  });
  it("builds the exact bounded p1 request and matches its frozen profile", () => {
    const request = directMentionRequest();
    const providerRequest = buildSharedDirectMentionProviderRequest(
      request,
      configuration,
    );
    const { profile } = sharedProfile();

    expect(providerRequest).toMatchObject({
      model: "gpt-5.6-sol",
      max_output_tokens: 800,
      reasoning: {
        context: "current_turn",
        mode: "standard",
        effort: "medium",
        summary: null,
      },
      store: false,
      truncation: "disabled",
      service_tier: "default",
      background: false,
      text: { verbosity: "medium" },
      tools: [],
      tool_choice: "none",
      parallel_tool_calls: false,
      include: [],
      prompt_cache_options: { mode: "explicit" },
    });
    expect(Object.keys(providerRequest).sort()).toEqual(
      [
        "background",
        "include",
        "input",
        "instructions",
        "max_output_tokens",
        "model",
        "parallel_tool_calls",
        "prompt_cache_options",
        "reasoning",
        "safety_identifier",
        "service_tier",
        "store",
        "text",
        "tool_choice",
        "tools",
        "truncation",
      ].sort(),
    );
    expect(providerRequest).not.toHaveProperty("conversation");
    expect(providerRequest).not.toHaveProperty("previous_response_id");
    expect(providerRequest).not.toHaveProperty("prompt_cache_key");
    expect(providerRequest).not.toHaveProperty("prompt_cache_retention");
    expect(providerRequest).not.toHaveProperty("context_management");
    expect(providerRequest).not.toHaveProperty("temperature");
    expect(providerRequest.safety_identifier).toMatch(/^[a-f0-9]{64}$/);
    expect(providerRequest.safety_identifier).not.toContain(
      request.principalScope,
    );
    expect(() =>
      assertResponsesRequestMatchesProviderExecutionProfile(
        profile,
        providerRequest,
      ),
    ).not.toThrow();

    const input = JSON.parse(String(providerRequest.input)) as {
      taskId: string;
      purpose: string;
      locale: string;
      sources: Array<Record<string, unknown>>;
      requestedIntervention: Record<string, unknown>;
      charterMode: string;
      constraints: Record<string, unknown>;
    };
    expect(input).toEqual({
      taskId: "AI-SHR-CONVERSE-001",
      purpose: "shared_conversation",
      locale: "en",
      conversationContext: request.conversationContext,
      sources: request.content.map((content, index) => ({
        sourceId: content.sourceId,
        authority: request.sourceManifest[index]!.authority,
        text: content.text,
      })),
      requestedIntervention: request.requestedIntervention,
      charterMode: "mention",
      constraints: request.constraints,
    });
    expect(Object.keys(input).sort()).toEqual(
      [
        "charterMode",
        "constraints",
        "conversationContext",
        "locale",
        "purpose",
        "requestedIntervention",
        "sources",
        "taskId",
      ].sort(),
    );
    expect(
      input.sources.every((source) =>
        ["sourceId", "authority", "text"].every((key) => key in source),
      ),
    ).toBe(true);
    expect(String(providerRequest.input)).not.toContain(request.principalScope);
    expect(String(providerRequest.input)).not.toContain("authorityVersion");
    expect(String(providerRequest.input)).not.toContain("operationId");
    expect(String(providerRequest.input)).not.toContain("memory");
  });

  it("rejects Private, Guide, p2, memory, and relationship-support expansion", () => {
    expect(() =>
      buildSharedDirectMentionProviderRequest(
        modelTaskRequestFixture("AI-PRI-CONVERSE-001"),
        configuration,
      ),
    ).toThrow();
    expect(() =>
      buildSharedDirectMentionProviderRequest(
        modelTaskRequestFixture("AI-SHR-INTERVENE-001"),
        configuration,
      ),
    ).toThrow();
    expect(() =>
      buildSharedDirectMentionProviderRequest(
        modelTaskRequestFixture("AI-SHR-AGREEMENT-001"),
        configuration,
      ),
    ).toThrow();

    const request = directMentionRequest();
    expect(() =>
      buildSharedDirectMentionProviderRequest(
        { ...request, promptVersion: "p2" },
        configuration,
      ),
    ).toThrow();
    expect(() =>
      buildSharedDirectMentionProviderRequest(
        {
          ...request,
          requestedIntervention: {
            ...request.requestedIntervention!,
            triggerId: "clarify_fact_perspective_boundary",
            charterRuleId: "guide_trigger_v1",
            timing: "conversational_boundary",
          },
        },
        configuration,
      ),
    ).toThrow();
    expect(() =>
      buildSharedDirectMentionProviderRequest(
        {
          ...request,
          relationshipSupportContext: {
            policyVersion: "shared_relationship_support_context.v1",
            role: "non_evidence_relationship_support",
            disclosurePolicy: "do_not_quote_cite_or_treat_as_evidence",
            entries: [],
          },
        },
        configuration,
      ),
    ).toThrow();
    expect(() =>
      buildSharedDirectMentionProviderRequest(
        {
          ...request,
          requestedLivingMemoryEffect: {
            policyVersion: "relationship_memory_extraction.v1",
            target: "relationship",
            purpose: "relationship_model_maintenance",
            maxCandidates: 1,
          },
        },
        configuration,
      ),
    ).toThrow();
  });

  it("enforces recent-room bounds and the registered 800-token no-retry cap", () => {
    const request = directMentionRequest();
    const providerRequest = buildSharedDirectMentionProviderRequest(
      request,
      configuration,
    );
    expect(providerRequest.max_output_tokens).toBe(
      modelTaskRegistry["AI-SHR-CONVERSE-001"].maxOutputTokens,
    );
    expect(providerRequest.max_output_tokens).toBe(800);

    expect(() =>
      buildSharedDirectMentionProviderRequest(request, configuration, {
        attemptNumber: 2,
        maxOutputTokens: 2_000,
      }),
    ).toThrow();
    expect(() =>
      buildSharedDirectMentionProviderRequest(request, configuration, {
        attemptNumber: 1,
        maxOutputTokens: 801,
      }),
    ).toThrow();

    const oversize: ModelTaskRequest = {
      ...request,
      sourceManifest: Array.from({ length: 5 }, (_, index) => ({
        sourceId: `human:oversize:${index}`,
        sourceVersion: 1,
        authority: "shared_human_message" as const,
      })),
      content: Array.from({ length: 5 }, (_, index) => ({
        sourceId: `human:oversize:${index}`,
        text: "x".repeat(4_000),
      })),
      requestedIntervention: {
        ...request.requestedIntervention!,
        evidenceSourceIds: Array.from(
          { length: 5 },
          (_, index) => `human:oversize:${index}`,
        ),
      },
    };
    expect(() =>
      buildSharedDirectMentionProviderRequest(oversize, configuration),
    ).toThrow();

    const tooManyMessages: ModelTaskRequest = {
      ...oversize,
      sourceManifest: Array.from({ length: 17 }, (_, index) => ({
        sourceId: `human:too-many:${index}`,
        sourceVersion: 1,
        authority: "shared_human_message" as const,
      })),
      content: Array.from({ length: 17 }, (_, index) => ({
        sourceId: `human:too-many:${index}`,
        text: "recent room message",
      })),
      requestedIntervention: {
        ...request.requestedIntervention!,
        evidenceSourceIds: Array.from(
          { length: 17 },
          (_, index) => `human:too-many:${index}`,
        ),
      },
    };
    expect(() =>
      buildSharedDirectMentionProviderRequest(tooManyMessages, configuration),
    ).toThrow();
  });

  it("freezes and digests content-free runtime authority and rejects boundary drift", () => {
    const result = sharedProfile();
    const serializedProfile = JSON.stringify(result.profile);

    expect(result.digest).toMatch(/^[a-f0-9]{64}$/);
    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(result.profile)).toBe(true);
    expect(result.profile.configFamily).toEqual({
      key: "shared_direct_mention_v1",
      version: "v5",
    });
    expect(result.profile.approvedModelMapping).toEqual({
      version: "shared_direct_mention_gpt_5_6_sol_v1",
      requestedModel: "gpt-5.6-sol",
      allowedReturnedModels: ["gpt-5.6-sol"],
    });
    expect(result.profile.requestPosture.maxOutputTokens).toBe(800);
    expect(serializedProfile).not.toContain(configuration.OPENAI_API_KEY);
    expect(serializedProfile).not.toContain(
      configuration.OPENAI_SAFETY_IDENTIFIER_SECRET,
    );
    expect(serializedProfile).not.toContain(
      configuration.OPENAI_ATTESTED_ORGANIZATION!,
    );
    expect(serializedProfile).not.toContain(
      configuration.OPENAI_ATTESTED_PROJECT!,
    );
    expect(serializedProfile).not.toContain(
      "owner:shared-profile-private-marker",
    );

    expect(() =>
      createSharedDirectMentionProviderProfile({
        configuration,
        boundary: { ...boundaryIdentity, projectKeyDigest: "0".repeat(64) },
        pricing,
      }),
    ).toThrow();
  });
});
