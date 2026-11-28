import { afterEach, describe, expect, it, vi } from "vitest";

import { buildPrivateConversationCandidateInput } from "@/server/ai/contracts/model-input-vnext-private-candidate-profile";
import { sha256Utf8 } from "@/server/ai/contracts/model-input-vnext-primitives";
import { providerBatchReconciliationProfileDigest } from "@/server/ai/provider-control/provider-batch-reconciliation-profile";
import {
  assertResponsesRequestMatchesProviderExecutionProfile,
  ProviderExecutionProfileMismatchError,
} from "@/server/ai/provider-control/provider-execution-profile";
import {
  assembleProviderFictionalCandidateWaveRoots,
  assertProviderFictionalCandidateWaveZeroNetworkEnvironment,
  deriveProviderFictionalDependentCandidate,
  freezeProviderFictionalCandidateWaveProfile,
  frozenProviderFictionalCandidateExecutionProfile,
  parseProviderBatchInputContent,
  providerFictionalCandidateIds,
  ProviderFictionalCandidateWaveError,
  reconcileProviderFictionalCandidateWaveRoots,
  reconcileProviderFictionalDependentCandidate,
} from "@/server/ai/provider-control/provider-fictional-candidate-execution-assembly";
import { providerFilesLifecycleProfileDigest } from "@/server/ai/provider-control/provider-files-lifecycle-profile";

import {
  createCtx006a3EvaluationProjection,
  ctx006a3HoldoutScenarios,
  projectCtx006a3CandidateScenario,
  type Ctx006a3EvaluationProjection,
} from "../../../scripts/evaluation/ctx006a3-private-cap48-independent-holdout";
import { generateCtx006a4ReadinessReport } from "../../../scripts/evaluation/ctx006a4-private-candidate-manifest-readiness";
import {
  createCtx006a5NextProjection,
  createCtx006a5ProjectionScope,
} from "../../../scripts/evaluation/ctx006a5-private-provider-native-roundtrip";
import { ctx006a6ProfileDigest } from "../../../scripts/evaluation/ctx006a6-private-provider-replay-operational-profile";

function exact(messageCap: 24 | 48) {
  return createCtx006a3EvaluationProjection(
    projectCtx006a3CandidateScenario(ctx006a3HoldoutScenarios[0]!),
    messageCap,
  );
}

function candidate(projection: Ctx006a3EvaluationProjection) {
  return buildPrivateConversationCandidateInput({
    exactProjectionId: projection.candidateProfile,
    messageCap: projection.messageCap,
    operationId: projection.operationId,
    currentSourceId: projection.currentSourceId,
    transcript: projection.transcript,
    memory: projection.memory,
    providerReplayItems: [],
  });
}

function assistant(label: string) {
  return {
    id: `msg_${label}`,
    type: "message",
    role: "assistant",
    status: "completed",
    phase: "final_answer",
    content: [
      {
        type: "output_text",
        text: `Fictional ${label} response: café 👩🏽‍💻`,
        annotations: [],
      },
    ],
  } as const;
}

function providerResponse(label: string) {
  return {
    id: `resp_${label}`,
    object: "response",
    created_at: 1_785_840_000,
    status: "completed",
    error: null,
    incomplete_details: null,
    model: "gpt-5.6-sol",
    output: [assistant(label)],
    parallel_tool_calls: false,
    previous_response_id: null,
    reasoning: {
      context: "current_turn",
      mode: "standard",
      effort: "medium",
      summary: null,
    },
    service_tier: "default",
    store: false,
    temperature: null,
    text: { format: null, verbosity: "medium" },
    tool_choice: "none",
    tools: [],
    top_p: null,
    truncation: "disabled",
    background: false,
    max_output_tokens: 800,
    safety_identifier: sha256Utf8(`safety:${label}`),
    prompt_cache_key: null,
    prompt_cache_options: { mode: "explicit" },
    prompt_cache_retention: null,
    user: null,
    usage: {
      input_tokens: 100,
      input_tokens_details: { cached_tokens: 0, cache_write_tokens: 0 },
      output_tokens: 20,
      output_tokens_details: { reasoning_tokens: 10 },
      total_tokens: 120,
    },
  } as const;
}

function batchOutput(
  customId: string,
  label: string,
  body = providerResponse(label),
) {
  return JSON.stringify({
    id: `batch_req_${label}`,
    custom_id: customId,
    response: {
      status_code: 200,
      request_id: `req_${label}`,
      body,
    },
    error: null,
  });
}

function batchError(customId: string) {
  return JSON.stringify({
    id: "batch_req_error",
    custom_id: customId,
    response: null,
    error: {
      code: "fictional_rejected",
      message: "Fictional provider error.",
    },
  });
}

function waveProfile() {
  return freezeProviderFictionalCandidateWaveProfile({
    candidateManifestDigest: generateCtx006a4ReadinessReport().manifestDigest,
    operationalProfileDigest: ctx006a6ProfileDigest,
    providerExecutionProfile:
      frozenProviderFictionalCandidateExecutionProfile.profile,
    filesLifecycleProfileDigest: providerFilesLifecycleProfileDigest,
    batchProfileDigest: providerBatchReconciliationProfileDigest,
  });
}

function roots() {
  const cap24 = exact(24);
  const cap48 = exact(48);
  const profile = waveProfile();
  const assembly = assembleProviderFictionalCandidateWaveRoots({
    waveProfile: profile,
    providerExecutionProfile:
      frozenProviderFictionalCandidateExecutionProfile.profile,
    cap24: {
      candidate: candidate(cap24),
      scope: createCtx006a5ProjectionScope(cap24),
      safetyIdentifier: sha256Utf8("fictional:cap24:safety"),
    },
    cap48: {
      candidate: candidate(cap48),
      scope: createCtx006a5ProjectionScope(cap48),
      safetyIdentifier: sha256Utf8("fictional:cap48:safety"),
    },
    budget: {
      worstCaseInputTokens: 16_000,
      worstCaseOutputTokens: 1_600,
      worstCaseNanoUsd: 500_000_000,
    },
  });
  return { cap24, cap48, profile, assembly };
}

function validatedRoots() {
  const state = roots();
  const rootResult = reconcileProviderFictionalCandidateWaveRoots({
    assembly: state.assembly,
    providerExecutionProfile:
      frozenProviderFictionalCandidateExecutionProfile.profile,
    status: "completed",
    completedCount: 2,
    failedCount: 0,
    outputContent: `${batchOutput("private_cap48_root", "cap48")}\n${batchOutput("private_cap24_root", "cap24")}\n`,
    errorContent: "",
  });
  return { ...state, rootResult };
}

function dependent() {
  const state = validatedRoots();
  const next = createCtx006a5NextProjection(state.cap48);
  const assembly = deriveProviderFictionalDependentCandidate({
    assembly: state.assembly,
    roots: state.rootResult,
    providerExecutionProfile:
      frozenProviderFictionalCandidateExecutionProfile.profile,
    nextCandidate: {
      exactProjectionId: next.candidateProfile,
      messageCap: next.messageCap,
      operationId: next.operationId,
      currentSourceId: next.currentSourceId,
      transcript: next.transcript,
      memory: next.memory,
    },
    scope: createCtx006a5ProjectionScope(next),
    safetyIdentifier: sha256Utf8("fictional:provider-native:safety"),
  });
  return { ...state, next, dependent: assembly };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("CTX-FND-002E5 fictional candidate execution assembly", () => {
  it("[EMO-CTX-PROVIDER-099] binds the frozen three-candidate authority without reviving Compact", () => {
    const profile = waveProfile();
    expect(profile.profile.activeCandidateIds).toEqual([
      "repaired_exact_cap24_control",
      "admitted_exact_cap48",
      "provider_native_item_transport",
    ]);
    expect(profile.profile.activeCandidateIds).toBe(
      providerFictionalCandidateIds,
    );
    expect(profile.profile.compactDecision).toBe(
      "reject_compact_before_ctx006b_as_unproven_scope",
    );
    expect(profile.profile.runtimeReachability).toBe("none");
  });

  it("[EMO-CTX-PROVIDER-100..102] emits two official exact-root Batch rows and keeps the dependent lane out", () => {
    const { assembly } = roots();
    const lines = parseProviderBatchInputContent(assembly.batchInputContent);
    expect(lines.map((line) => line.custom_id)).toEqual([
      "private_cap24_root",
      "private_cap48_root",
    ]);
    expect(new Set(lines.map((line) => line.body.model))).toEqual(
      new Set(["gpt-5.6-sol"]),
    );
    expect(
      lines.every(
        (line) => line.method === "POST" && line.url === "/v1/responses",
      ),
    ).toBe(true);
    expect(assembly.batchManifest.completionWindow).toBe("24h");
    expect(assembly.batchInputLineCount).toBe(2);
    expect(
      lines.every(
        (line) =>
          JSON.stringify(line.body.prompt_cache_options) ===
          JSON.stringify({ mode: "explicit" }),
      ),
    ).toBe(true);
    expect(assembly.batchInputContent).not.toContain(
      "provider_native_item_transport",
    );
    expect(assembly.dependentLane).toMatchObject({
      parentCustomId: "private_cap48_root",
      transport: "responses",
      state: "awaiting_validated_parent_output",
    });
  });

  it("[EMO-CTX-PROVIDER-103..105] joins official output envelopes by custom_id and validates provider-derived semantics", () => {
    const { rootResult } = validatedRoots();
    expect(rootResult).toMatchObject({
      decision: "validated",
      outcomeCode: "fictional_wave_roots_validated",
      publication: "withheld",
    });
    expect(rootResult.resultItems.map((item) => item.candidateId)).toEqual([
      "repaired_exact_cap24_control",
      "admitted_exact_cap48",
    ]);
    expect(rootResult.resultItems.every((item) => item.semanticEvidence)).toBe(
      true,
    );
    expect(rootResult.transientCap48Parent?.id).toBe("resp_cap48");
  });

  it("[EMO-CTX-PROVIDER-121] requires the exact explicit no-breakpoint cache request posture", () => {
    const { assembly } = roots();
    const request = assembly.roots[0]!.request;
    expect(request.prompt_cache_options).toEqual({ mode: "explicit" });
    expect(request.prompt_cache_key).toBeUndefined();
    expect(request.prompt_cache_retention).toBeUndefined();
    expect(() =>
      assertResponsesRequestMatchesProviderExecutionProfile(
        frozenProviderFictionalCandidateExecutionProfile.profile,
        request,
      ),
    ).not.toThrow();

    const missingCacheOptions = { ...request };
    Reflect.deleteProperty(missingCacheOptions, "prompt_cache_options");
    for (const alteredRequest of [
      missingCacheOptions,
      { ...request, prompt_cache_options: { mode: "implicit" as const } },
    ]) {
      expect(() =>
        assertResponsesRequestMatchesProviderExecutionProfile(
          frozenProviderFictionalCandidateExecutionProfile.profile,
          alteredRequest,
        ),
      ).toThrowError(ProviderExecutionProfileMismatchError);
    }
  });

  it("[EMO-CTX-PROVIDER-106] builds provider-native only from the exact validated parent replay", () => {
    const state = dependent();
    expect(state.dependent).toMatchObject({
      candidateId: "provider_native_item_transport",
      parentCustomId: "private_cap48_root",
      publication: "withheld",
    });
    expect(state.dependent.projection.replayManifest).toHaveLength(1);
    expect(state.dependent.request.input).toContainEqual(parentOutput(state));

    const driftedNext = {
      ...state.next,
      currentSourceId: "private.human.unrelated",
    };
    expect(() =>
      deriveProviderFictionalDependentCandidate({
        assembly: state.assembly,
        roots: state.rootResult,
        providerExecutionProfile:
          frozenProviderFictionalCandidateExecutionProfile.profile,
        nextCandidate: {
          exactProjectionId: driftedNext.candidateProfile,
          messageCap: driftedNext.messageCap,
          operationId: driftedNext.operationId,
          currentSourceId: driftedNext.currentSourceId,
          transcript: driftedNext.transcript,
          memory: driftedNext.memory,
        },
        scope: createCtx006a5ProjectionScope(state.next),
        safetyIdentifier: sha256Utf8("fictional:provider-native:safety"),
      }),
    ).toThrowError(ProviderFictionalCandidateWaveError);
  });

  it("[EMO-CTX-PROVIDER-107..109] validates dependent semantics and lifecycle while retaining cost and publication gates", () => {
    const state = dependent();
    const result = reconcileProviderFictionalDependentCandidate({
      waveProfile: state.profile,
      providerExecutionProfile:
        frozenProviderFictionalCandidateExecutionProfile.profile,
      dependent: state.dependent,
      responseBody: providerResponse("provider_native"),
      dependencyDepth: 2,
    });
    expect(result).toMatchObject({
      decision: "fictional_wave_validated_publication_withheld",
      outcomeCode: "fictional_wave_semantic_and_continuity_validated",
      usage: {
        inputTokens: 100,
        outputTokens: 20,
        totalTokens: 120,
        costTruth: "future_provider_evidence_required",
      },
      publication: "withheld",
    });
    expect(result.continuityEvidenceDigest).toMatch(/^[a-f0-9]{64}$/);
    expect(result.futureProviderEvidenceRequired).toContain("latency_truth");

    const drifted = {
      ...providerResponse("provider_native"),
      model: "unregistered-model",
    };
    expect(
      reconcileProviderFictionalDependentCandidate({
        waveProfile: state.profile,
        providerExecutionProfile:
          frozenProviderFictionalCandidateExecutionProfile.profile,
        dependent: state.dependent,
        responseBody: drifted,
        dependencyDepth: 2,
      }).decision,
    ).toBe("fictional_wave_rejected");
  });

  it("[EMO-CTX-PROVIDER-122] rejects returned cache-posture drift or nonzero cache usage", () => {
    const state = dependent();
    const implicitCache = {
      ...providerResponse("provider_native"),
      prompt_cache_options: { mode: "implicit" },
    };
    expect(
      reconcileProviderFictionalDependentCandidate({
        waveProfile: state.profile,
        providerExecutionProfile:
          frozenProviderFictionalCandidateExecutionProfile.profile,
        dependent: state.dependent,
        responseBody: implicitCache,
        dependencyDepth: 2,
      }).decision,
    ).toBe("fictional_wave_rejected");

    const baseline = providerResponse("provider_native");
    const cacheWrite = {
      ...baseline,
      usage: {
        ...baseline.usage,
        input_tokens_details: {
          ...baseline.usage.input_tokens_details,
          cache_write_tokens: 1,
        },
      },
    };
    expect(
      reconcileProviderFictionalDependentCandidate({
        waveProfile: state.profile,
        providerExecutionProfile:
          frozenProviderFictionalCandidateExecutionProfile.profile,
        dependent: state.dependent,
        responseBody: cacheWrite,
        dependencyDepth: 2,
      }).decision,
    ).toBe("fictional_wave_rejected");
  });

  it("[EMO-CTX-PROVIDER-110] fails closed on item error, profile mutation, and any network attempt", () => {
    const fetchSpy = vi.fn(() => {
      throw new Error("Network access is forbidden.");
    });
    vi.stubGlobal("fetch", fetchSpy);
    const state = roots();
    const rejected = reconcileProviderFictionalCandidateWaveRoots({
      assembly: state.assembly,
      providerExecutionProfile:
        frozenProviderFictionalCandidateExecutionProfile.profile,
      status: "completed",
      completedCount: 1,
      failedCount: 1,
      outputContent: `${batchOutput("private_cap24_root", "cap24")}\n`,
      errorContent: `${batchError("private_cap48_root")}\n`,
    });
    expect(rejected.decision).toBe("rejected");
    expect(rejected.transientCap48Parent).toBeNull();
    expect(() =>
      freezeProviderFictionalCandidateWaveProfile({
        candidateManifestDigest:
          generateCtx006a4ReadinessReport().manifestDigest,
        operationalProfileDigest: ctx006a6ProfileDigest,
        providerExecutionProfile:
          frozenProviderFictionalCandidateExecutionProfile.profile,
        filesLifecycleProfileDigest: providerFilesLifecycleProfileDigest,
        batchProfileDigest: sha256Utf8("wrong-batch-profile"),
      }),
    ).toThrowError(ProviderFictionalCandidateWaveError);
    expect(() =>
      assertProviderFictionalCandidateWaveZeroNetworkEnvironment({
        OPENAI_API_KEY: "fictional-ambient-key",
      }),
    ).toThrowError(ProviderFictionalCandidateWaveError);
    expect(() =>
      assertProviderFictionalCandidateWaveZeroNetworkEnvironment({}),
    ).not.toThrow();
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

function parentOutput(state: ReturnType<typeof dependent>) {
  return state.dependent.replayMaterial.envelope.items[0];
}
