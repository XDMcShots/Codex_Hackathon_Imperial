import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";

import {
  capturePrivateCandidateRawReplayEnvelope,
  type PrivateCandidateRawReplayEnvelope,
} from "@/server/ai/contracts/private-candidate-responses-projection";
import {
  freezeProviderContinuityCompatibilityProfile,
  freezeProviderContinuityLifecycleEvidence,
  providerContinuityEvidenceDigest,
  providerContinuityEvidenceVersion,
  providerContinuityLifecycleEvidenceVersion,
  evaluateProviderContinuityEvidence,
  type ProviderContinuityEvidence,
} from "@/server/ai/provider-control/provider-continuity-compatibility-profile";
import {
  contentFreeCanonicalDigest,
  evaluateProviderSemanticEvidence,
  freezeProviderExecutionProfile,
  type ProviderSemanticEvidence,
} from "@/server/ai/provider-control/provider-execution-profile";

function digest(value: string) {
  return createHash("sha256").update(value).digest("hex");
}

const execution = freezeProviderExecutionProfile({
  version: "provider_execution_profile.v1",
  credentialProfileKey: "ctx006a6_no_credential",
  projectKeyDigest: digest("ctx006a6:no-provider-project"),
  endpointClass: "responses",
  endpointUrl: "https://api.openai.com/v1/responses",
  approvedModelMapping: {
    version: "gpt_5_6_sol_exact_v1",
    requestedModel: "gpt-5.6-sol",
    allowedReturnedModels: ["gpt-5.6-sol"],
  },
  sdk: { packageName: "openai", version: "6.48.0" },
  boundaryVersion: "hardened_openai_responses_boundary.v1",
  configFamily: { key: "ctx006a6_private_replay", version: "v1" },
  pricingFamily: {
    key: "ctx006b_pending",
    version: "v1",
    digest: digest("ctx006a6:pricing-not-evaluated"),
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
        { type: "registered_structured_output" },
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
    maxOutputTokens: 800,
    safetyIdentifier: "required_sha256",
  },
});

const continuity = freezeProviderContinuityCompatibilityProfile({
  providerExecutionProfile: execution.profile,
  operationalProfileDigest:
    "e33c1c224ab8c4e97f24b9825dd9ad41224c9f91188c97455e1cfbfc33ab4d9a",
});

function semanticEvidence(
  overrides: Partial<ProviderSemanticEvidence> = {},
): ProviderSemanticEvidence {
  return {
    version: "provider_semantic_evidence.v1",
    providerExecutionProfileDigest: execution.digest,
    returnedModel: "gpt-5.6-sol",
    effectiveServiceTier: "default",
    store: "not_returned_by_endpoint_contract",
    conversation: "null",
    previousResponseId: "null",
    background: "false",
    truncation: "disabled",
    reasoningContext: "current_turn",
    reasoningMode: "standard",
    reasoningEffort: "medium",
    reasoningSummary: "null",
    textVerbosity: "medium",
    returnedTextFormatDigest: "not_returned_by_endpoint",
    returnedToolsCount: 0,
    returnedToolsDigest:
      execution.profile.requestPosture.tools.definitionsDigest,
    returnedToolChoiceDigest:
      execution.profile.requestPosture.tools.toolChoiceDigest,
    parallelToolCalls: "false",
    maxOutputTokens: 800,
    safetyIdentifierPosture: "sha256",
    promptCacheKey: "absent_or_null",
    promptCacheOptions: "absent_or_null",
    promptCacheRetention: "absent_or_null",
    temperature: "absent_or_null",
    topP: "absent_or_null",
    user: "absent_or_null",
    inputTokens: 100,
    outputTokens: 20,
    totalTokens: 120,
    cachedInputTokens: 0,
    cacheWriteTokens: 0,
    reasoningTokens: 10,
    ...overrides,
  };
}

const scope = {
  principalScopeDigest: digest("principal"),
  contextSegmentDigest: digest("segment"),
  continuityEpoch: 3,
  eligibilityEpoch: 5,
};

function rawReplayEnvelope(): PrivateCandidateRawReplayEnvelope {
  return capturePrivateCandidateRawReplayEnvelope(scope, {
    id: "resp_ctx006a6_e2",
    status: "completed",
    output: [
      {
        id: "rs_ctx006a6_e2",
        type: "reasoning",
        status: "completed",
        summary: [],
        encrypted_content: "opaque_ctx006a6_e2",
      },
      {
        id: "msg_ctx006a6_e2",
        type: "message",
        role: "assistant",
        status: "completed",
        phase: "final_answer",
        content: [
          {
            type: "output_text",
            text: "Fictional provider continuity output.",
            annotations: [],
          },
        ],
      },
    ],
  });
}

function evidence(
  overrides: Partial<ProviderContinuityEvidence> = {},
): ProviderContinuityEvidence {
  return {
    version: providerContinuityEvidenceVersion,
    continuityProfileDigest: continuity.digest,
    providerExecutionProfileDigest: execution.digest,
    operationalProfileDigest: continuity.profile.operationalProfileDigest,
    semanticEvidence: semanticEvidence(),
    rawReplayEnvelope: rawReplayEnvelope(),
    lifecycleEvidence: freezeProviderContinuityLifecycleEvidence({
      version: providerContinuityLifecycleEvidenceVersion,
      continuityProfileDigest: continuity.digest,
      providerExecutionProfileDigest: execution.digest,
      operationalProfileDigest: continuity.profile.operationalProfileDigest,
      ...scope,
      sourceVersionClosureDigest: digest("source-version-closure"),
      dependencyClosureDigest: digest("dependency-closure"),
      chronologyClosureDigest: digest("chronology-closure"),
      invalidationDecision: "validated",
    }),
    dependencyDepth: 3,
    coverageEntries: 20,
    ...overrides,
  };
}

describe("provider-native continuity compatibility profile", () => {
  it("[EMO-CTX-PROVIDER-069] freezes one A6-bound profile and rejects an incompatible requested posture", () => {
    expect(Object.isFrozen(continuity.profile)).toBe(true);
    expect(continuity.profile.providerExecutionProfileDigest).toBe(
      execution.digest,
    );
    expect(continuity.profile.limits.maxSemanticDependencyDepth).toBe(8);

    expect(() =>
      freezeProviderContinuityCompatibilityProfile({
        providerExecutionProfile: {
          ...execution.profile,
          requestPosture: {
            ...execution.profile.requestPosture,
            reasoning: {
              ...execution.profile.requestPosture.reasoning,
              context: "all_turns",
            },
          },
        },
        operationalProfileDigest: continuity.profile.operationalProfileDigest,
      }),
    ).toThrow("provider_continuity_request_posture_invalid");
  });

  it("[EMO-CTX-PROVIDER-070] validates exact effective posture, ordered raw replay, growth, and lifecycle closure", () => {
    expect(
      evaluateProviderContinuityEvidence(
        execution.profile,
        continuity.profile,
        evidence(),
      ),
    ).toEqual({
      decision: "validated",
      outcomeCode: "continuity_profile_validated",
      faultDomain: "continuity_profile",
    });
  });

  it("[EMO-CTX-PROVIDER-071] delegates continuity-only effective drift without weakening exact base validation", () => {
    const drift = semanticEvidence({ reasoningContext: "all_turns" });
    expect(evaluateProviderSemanticEvidence(execution.profile, drift)).toEqual({
      decision: "rejected",
      outcomeCode: "semantic_reasoning_context_mismatch",
    });
    expect(
      evaluateProviderContinuityEvidence(
        execution.profile,
        continuity.profile,
        evidence({ semanticEvidence: drift }),
      ),
    ).toEqual({
      decision: "rejected",
      outcomeCode: "continuity_effective_posture_mismatch",
      faultDomain: "continuity_profile",
    });
  });

  it("[EMO-CTX-PROVIDER-072] preserves common model and unsupported-item drift in the base fault domain", () => {
    expect(
      evaluateProviderContinuityEvidence(
        execution.profile,
        continuity.profile,
        evidence({
          semanticEvidence: semanticEvidence({ returnedModel: "x" }),
        }),
      ),
    ).toMatchObject({
      decision: "rejected",
      outcomeCode: "semantic_returned_model_mismatch",
      faultDomain: "base_transport",
    });

    const raw = rawReplayEnvelope();
    const unsupported = {
      ...raw,
      completeOutputItemCount: 1,
      items: [{ id: "tool_1", type: "web_search_call" }],
      manifest: [],
    } as unknown as PrivateCandidateRawReplayEnvelope;
    expect(
      evaluateProviderContinuityEvidence(
        execution.profile,
        continuity.profile,
        evidence({ rawReplayEnvelope: unsupported }),
      ),
    ).toMatchObject({
      decision: "rejected",
      faultDomain: "base_transport",
    });
  });

  it("[EMO-CTX-PROVIDER-073] rejects malformed ordering, growth, and invalidation in the continuity fault domain", () => {
    const raw = rawReplayEnvelope();
    const reversed = {
      ...raw,
      items: [...raw.items].reverse(),
    } as PrivateCandidateRawReplayEnvelope;
    expect(
      evaluateProviderContinuityEvidence(
        execution.profile,
        continuity.profile,
        evidence({ rawReplayEnvelope: reversed }),
      ),
    ).toMatchObject({
      decision: "rejected",
      faultDomain: "continuity_profile",
    });
    expect(
      evaluateProviderContinuityEvidence(
        execution.profile,
        continuity.profile,
        evidence({ dependencyDepth: 9 }),
      ).outcomeCode,
    ).toBe("continuity_growth_limit_exceeded");
    expect(
      evaluateProviderContinuityEvidence(
        execution.profile,
        continuity.profile,
        evidence({
          lifecycleEvidence: {
            ...evidence().lifecycleEvidence,
            invalidationDecision: "rejected",
          },
        }),
      ).outcomeCode,
    ).toBe("continuity_lifecycle_evidence_rejected");
  });

  it("[EMO-CTX-PROVIDER-074] retains only domain-separated digests outside the raw evaluation input", () => {
    const input = evidence();
    const retained = providerContinuityEvidenceDigest(input);

    expect(retained).toMatch(/^[a-f0-9]{64}$/);
    expect(retained).not.toContain("Fictional provider continuity output");
    expect(providerContinuityEvidenceDigest(input)).toBe(retained);
  });
});
