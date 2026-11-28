import { createHash } from "node:crypto";

import { zodTextFormat } from "openai/helpers/zod";
import type {
  ResponseCompactParams,
  ResponseCreateParamsNonStreaming,
  ResponseInputItem,
  ResponseOutputItem,
} from "openai/resources/responses/responses";

import { openAIModelTaskOutputSchemas } from "@/server/ai/openai/openai-output-schemas";
import { modelTaskPrompts } from "@/server/ai/prompts/model-task-prompts";
import {
  assertResponsesRequestMatchesProviderExecutionProfile,
  contentFreeCanonicalDigest,
  freezeProviderExecutionProfile,
} from "@/server/ai/provider-control/provider-execution-profile";

import type { Ctx006a3EvaluationProjection } from "./ctx006a3-private-cap48-independent-holdout";
import { ctx006a1Digest, stableJson } from "./ctx006a1-private-baseline";
import {
  createCtx006a5ProjectionScope,
  mapCtx006a5ProjectionToResponses,
} from "./ctx006a5-private-provider-native-roundtrip";

export const ctx006b1cProfileVersion =
  "ctx006b1c.private_compact_luna_qualification_profile.v1" as const;
export const ctx006b1cCompactThreshold = 24_000 as const;
export const ctx006b1cReplayCeiling = 32_000 as const;

const textFormat = zodTextFormat(
  openAIModelTaskOutputSchemas["AI-PRI-CONVERSE-001"],
  "ai_pri_converse_001",
);

export const ctx006b1cOfficialContract = Object.freeze({
  checkedOn: "2026-08-05",
  modelUrls: [
    "https://developers.openai.com/api/docs/models/gpt-5.6-luna",
    "https://developers.openai.com/api/docs/models/gpt-5.6-sol",
  ],
  modelGuidanceUrl:
    "https://developers.openai.com/api/docs/guides/latest-model#update-api-and-model-parameters",
  compactGuideUrl:
    "https://developers.openai.com/api/docs/guides/compaction",
  pricingUrl: "https://developers.openai.com/api/docs/pricing",
  sdkPackage: "openai",
  sdkVersion: "6.48.0",
  lunaContextWindowTokens: 1_050_000,
  lunaMaxInputTokens: 922_000,
  lunaMaxOutputTokens: 128_000,
  compactInputMustFitModelWindow: true,
  standaloneOutputMustBeReplayedAsIs: true,
  serverSideTriggerEvidenceRequiredFromProvider: true,
});

export const ctx006b1cPricing = Object.freeze({
  unit: "usd_per_million_tokens" as const,
  processing: "standard" as const,
  shortContext: {
    sol: { input: 5, cachedInput: 0.5, cacheWrite: 6.25, output: 30 },
    luna: { input: 0.2, cachedInput: 0.02, cacheWrite: 0.25, output: 1.2 },
  },
  longContextBoundaryTokens: 272_000,
  regionalUpliftBasisPoints: 1_000,
});

function sha256(value: string | Buffer) {
  return createHash("sha256").update(value).digest("hex");
}

export function deepFreezeCtx006b1c<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) deepFreezeCtx006b1c(child);
    Object.freeze(value);
  }
  return value;
}

function executionProfile(options: Readonly<{
  model: "gpt-5.6-luna" | "gpt-5.6-sol";
  effort: "high" | "medium";
  role: "target_default" | "qualification_benchmark";
}>) {
  return freezeProviderExecutionProfile({
    version: "provider_execution_profile.v1",
    credentialProfileKey: "ctx006b1c_no_credential",
    projectKeyDigest: sha256("ctx006b1c:no-provider-project"),
    endpointClass: "responses",
    endpointUrl: "https://api.openai.com/v1/responses",
    approvedModelMapping: {
      version: `ctx006b1c_${options.role}_${options.model.replaceAll(/[.-]/g, "_")}_v1`,
      requestedModel: options.model,
      allowedReturnedModels: [options.model],
    },
    sdk: { packageName: "openai", version: "6.48.0" },
    boundaryVersion: "hardened_openai_responses_boundary.v1",
    configFamily: { key: `ctx006b1c_${options.role}`, version: "v1" },
    pricingFamily: {
      key: "openai_standard_2026_08_05",
      version: "v1",
      digest: contentFreeCanonicalDigest(
        "emorapy.openai_pricing.v1",
        ctx006b1cPricing,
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
        effort: options.effort,
        summary: "disabled",
      },
      text: {
        formatDigest: contentFreeCanonicalDigest(
          "emorapy.responses_text_format.v1",
          textFormat,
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
        { mode: "explicit" },
      ),
      promptCacheRetention: "absent",
      maxOutputTokens: 800,
      safetyIdentifier: "required_sha256",
    },
  });
}

export const ctx006b1cTargetProfile = executionProfile({
  model: "gpt-5.6-luna",
  effort: "high",
  role: "target_default",
});
export const ctx006b1cBenchmarkProfile = executionProfile({
  model: "gpt-5.6-sol",
  effort: "medium",
  role: "qualification_benchmark",
});

export type Ctx006b1cModelRole = "target_default" | "qualification_benchmark";

function profileFor(role: Ctx006b1cModelRole) {
  return role === "target_default"
    ? ctx006b1cTargetProfile
    : ctx006b1cBenchmarkProfile;
}

function responseRequest(
  projection: Ctx006a3EvaluationProjection,
  role: Ctx006b1cModelRole,
  input: readonly ResponseInputItem[],
) {
  const frozen = profileFor(role);
  const replayInput = structuredClone(input) as ResponseInputItem[];
  const request = deepFreezeCtx006b1c({
    model: frozen.profile.approvedModelMapping.requestedModel,
    instructions: modelTaskPrompts["AI-PRI-CONVERSE-001"],
    input: replayInput,
    reasoning: {
      context: "current_turn" as const,
      mode: "standard" as const,
      effort: frozen.profile.requestPosture.reasoning.effort as
        | "high"
        | "medium",
      summary: null,
    },
    text: { format: textFormat, verbosity: "medium" as const },
    tools: [],
    tool_choice: "none" as const,
    parallel_tool_calls: false,
    truncation: "disabled" as const,
    store: false,
    service_tier: "default" as const,
    background: false,
    include: [],
    prompt_cache_options: { mode: "explicit" as const },
    max_output_tokens: 800,
    safety_identifier: sha256(`ctx006b1c:${projection.operationId}`),
  }) satisfies ResponseCreateParamsNonStreaming;
  assertResponsesRequestMatchesProviderExecutionProfile(frozen.profile, request);
  return request;
}

export type Ctx006b1cLifecycleSnapshot = Readonly<{
  principalScopeDigest: string;
  contextSegmentDigest: string;
  continuityEpoch: number;
  eligibilityEpoch: number;
  bindings: readonly Readonly<{
    sourceId: string;
    sourceVersion: number;
    contentSha256: string;
    futureUseEligible: true;
  }>[];
}>;

export function createCtx006b1cLifecycleSnapshot(
  projection: Ctx006a3EvaluationProjection,
  inherited: Ctx006b1cLifecycleSnapshot["bindings"] = [],
): Ctx006b1cLifecycleSnapshot {
  const scope = createCtx006a5ProjectionScope(projection);
  const bySourceId = new Map(
    inherited.map((binding) => [binding.sourceId, structuredClone(binding)]),
  );
  for (const source of [...projection.memory, ...projection.transcript]) {
    bySourceId.set(source.sourceId, {
      sourceId: source.sourceId,
      sourceVersion: source.sourceVersion,
      contentSha256: sha256(source.text),
      futureUseEligible: true as const,
    });
  }
  return deepFreezeCtx006b1c({
    ...scope,
    bindings: [...bySourceId.values()].sort((left, right) =>
      left.sourceId.localeCompare(right.sourceId),
    ),
  });
}

export type Ctx006b1cOpaqueHead = Readonly<{
  version: "ctx006b1c.opaque_compaction_head.v1";
  producingProfileDigest: string;
  compactProfileDigest: string;
  scope: Omit<Ctx006b1cLifecycleSnapshot, "bindings">;
  coverage: Ctx006b1cLifecycleSnapshot["bindings"];
  output: readonly ResponseOutputItem[];
  outputDigest: string;
}>;

function compactProfileDigest(role: Ctx006b1cModelRole) {
  return contentFreeCanonicalDigest("emorapy.ctx006b1c_compact_profile.v1", {
    profileVersion: ctx006b1cProfileVersion,
    executionProfileDigest: profileFor(role).digest,
    compactThreshold: ctx006b1cCompactThreshold,
    completeOutputReplay: true,
  });
}

function lifecycleCoversProjection(
  lifecycle: Ctx006b1cLifecycleSnapshot,
  projection: Ctx006a3EvaluationProjection,
) {
  const current = createCtx006b1cLifecycleSnapshot(projection);
  const lifecycleBindings = new Map(
    lifecycle.bindings.map((binding) => [binding.sourceId, binding]),
  );
  return (
    stableJson({ ...lifecycle, bindings: undefined }) ===
      stableJson({ ...current, bindings: undefined }) &&
    current.bindings.every(
      (binding) =>
        stableJson(lifecycleBindings.get(binding.sourceId)) ===
        stableJson(binding),
    )
  );
}

export function captureCtx006b1cOpaqueHead(options: Readonly<{
  projection: Ctx006a3EvaluationProjection;
  role: Ctx006b1cModelRole;
  lifecycle: Ctx006b1cLifecycleSnapshot;
  output: readonly ResponseOutputItem[];
}>): Ctx006b1cOpaqueHead {
  const compactionItems = options.output.filter(
    (item) => typeof item === "object" && item.type === "compaction",
  );
  if (!lifecycleCoversProjection(options.lifecycle, options.projection)) {
    throw new Error("CTX-006B1C requires current lifecycle coverage.");
  }
  if (
    options.output.length === 0 ||
    compactionItems.length !== 1 ||
    options.output.at(-1)?.type !== "compaction" ||
    compactionItems.some(
      (item) =>
        typeof (item as { encrypted_content?: unknown }).encrypted_content !==
          "string" ||
        (item as { encrypted_content: string }).encrypted_content.length === 0,
    )
  ) {
    throw new Error("CTX-006B1C requires one opaque compaction item.");
  }
  const frozen = profileFor(options.role);
  return deepFreezeCtx006b1c({
    version: "ctx006b1c.opaque_compaction_head.v1" as const,
    producingProfileDigest: frozen.digest,
    compactProfileDigest: compactProfileDigest(options.role),
    scope: {
      principalScopeDigest: options.lifecycle.principalScopeDigest,
      contextSegmentDigest: options.lifecycle.contextSegmentDigest,
      continuityEpoch: options.lifecycle.continuityEpoch,
      eligibilityEpoch: options.lifecycle.eligibilityEpoch,
    },
    coverage: options.lifecycle.bindings,
    output: structuredClone(options.output),
    outputDigest: ctx006a1Digest(options.output),
  });
}

export function authorizeCtx006b1cOpaqueHead(options: Readonly<{
  head: Ctx006b1cOpaqueHead;
  role: Ctx006b1cModelRole;
  lifecycle: Ctx006b1cLifecycleSnapshot;
  withdrawnSourceIds?: readonly string[];
}>) {
  const expectedScope = {
    principalScopeDigest: options.lifecycle.principalScopeDigest,
    contextSegmentDigest: options.lifecycle.contextSegmentDigest,
    continuityEpoch: options.lifecycle.continuityEpoch,
    eligibilityEpoch: options.lifecycle.eligibilityEpoch,
  };
  const current = new Map(
    options.lifecycle.bindings.map((binding) => [binding.sourceId, binding]),
  );
  const withdrawn = new Set(options.withdrawnSourceIds ?? []);
  const coverageValid = options.head.coverage.every(
    (binding) =>
      !withdrawn.has(binding.sourceId) &&
      stableJson(current.get(binding.sourceId)) === stableJson(binding),
  );
  if (
    options.head.version !== "ctx006b1c.opaque_compaction_head.v1" ||
    options.head.producingProfileDigest !== profileFor(options.role).digest ||
    options.head.compactProfileDigest !== compactProfileDigest(options.role) ||
    stableJson(options.head.scope) !== stableJson(expectedScope) ||
    !coverageValid ||
    options.head.outputDigest !== ctx006a1Digest(options.head.output)
  ) {
    return deepFreezeCtx006b1c({
      status: "rebuild_from_current_eligible_exact_sources" as const,
      entireOpaqueHeadReusable: false as const,
    });
  }
  return deepFreezeCtx006b1c({
    status: "use_complete_opaque_head" as const,
    entireOpaqueHeadReusable: true as const,
    head: options.head,
  });
}

export function buildCtx006b1cServerSideRequest(options: Readonly<{
  projection: Ctx006a3EvaluationProjection;
  role: Ctx006b1cModelRole;
  head?: Ctx006b1cOpaqueHead;
  lifecycle?: Ctx006b1cLifecycleSnapshot;
}>) {
  if (options.head) {
    if (!options.lifecycle) {
      throw new Error("CTX-006B1C requires lifecycle admission before replay.");
    }
    if (!lifecycleCoversProjection(options.lifecycle, options.projection)) {
      throw new Error("CTX-006B1C requires current lifecycle coverage.");
    }
    const admission = authorizeCtx006b1cOpaqueHead({
      head: options.head,
      role: options.role,
      lifecycle: options.lifecycle,
    });
    if (admission.status !== "use_complete_opaque_head") {
      throw new Error("CTX-006B1C rejects stale opaque-head replay.");
    }
  }
  const mapped = mapCtx006a5ProjectionToResponses(options.projection);
  const input = [
    ...(options.head?.output ?? []),
    ...(mapped.input as readonly ResponseInputItem[]),
  ];
  // The Compact API returns ResponseOutputItem[], while the create API accepts
  // the same replay payload through ResponseInputItem[]. Preserve bytes and
  // narrow only at this SDK declaration mismatch.
  const replayInput = input as unknown as readonly ResponseInputItem[];
  const base = responseRequest(options.projection, options.role, replayInput);
  const request = deepFreezeCtx006b1c({
    ...base,
    context_management: [
      { type: "compaction" as const, compact_threshold: ctx006b1cCompactThreshold },
    ],
  }) satisfies ResponseCreateParamsNonStreaming;
  const raw = { ...request } as Record<string, unknown>;
  delete raw.context_management;
  assertResponsesRequestMatchesProviderExecutionProfile(
    profileFor(options.role).profile,
    raw as ResponseCreateParamsNonStreaming,
  );
  if (
    request.context_management?.length !== 1 ||
    request.context_management[0]?.type !== "compaction" ||
    request.context_management[0]?.compact_threshold !==
      ctx006b1cCompactThreshold
  ) {
    throw new Error("CTX-006B1C server-side Compact posture drifted.");
  }
  return deepFreezeCtx006b1c({
    request,
    exactOverlayDigest: ctx006a1Digest(mapped.input),
    exactOverlaySourceCount: mapped.sourceManifest.length,
    currentSourceId: options.projection.currentSourceId,
    opaqueHeadItemCount: options.head?.output.length ?? 0,
  });
}

export function buildCtx006b1cStandaloneCompactRequest(options: Readonly<{
  projection: Ctx006a3EvaluationProjection;
  role: Ctx006b1cModelRole;
  priorWindow?: readonly ResponseInputItem[];
}>) {
  const mapped = mapCtx006a5ProjectionToResponses(options.projection);
  const request = deepFreezeCtx006b1c({
    model: profileFor(options.role).profile.approvedModelMapping.requestedModel,
    instructions: modelTaskPrompts["AI-PRI-CONVERSE-001"],
    input: structuredClone(
      options.priorWindow ?? (mapped.input as readonly ResponseInputItem[]),
    ) as ResponseInputItem[],
    previous_response_id: null,
    prompt_cache_options: { mode: "explicit" as const },
    service_tier: "default" as const,
  }) satisfies ResponseCompactParams;
  return deepFreezeCtx006b1c({
    request,
    completeInputDigest: ctx006a1Digest(request.input),
    mustReplayCompleteOutputAsIs: true as const,
  });
}

export const ctx006b1cPressureFixtures = deepFreezeCtx006b1c([
  {
    fixtureId: "below_compact_threshold",
    conservativeEstimatedRenderedTokens: 23_999,
    expectedCompactionEligible: false,
  },
  {
    fixtureId: "crosses_compact_threshold",
    conservativeEstimatedRenderedTokens: 24_001,
    expectedCompactionEligible: true,
  },
  {
    fixtureId: "near_replay_ceiling",
    conservativeEstimatedRenderedTokens: 31_999,
    expectedCompactionEligible: true,
  },
] as const);

export function createCtx006b1cPressureFixtureInput(
  fixture: (typeof ctx006b1cPressureFixtures)[number],
) {
  const message = {
    id: `msg_ctx006b1c_${fixture.fixtureId}`,
    type: "message" as const,
    role: "user" as const,
    status: "completed" as const,
    content: [{ type: "input_text" as const, text: "" }],
  };
  const emptyBytes = Buffer.byteLength(stableJson([message]), "utf8");
  const paddingLength =
    fixture.conservativeEstimatedRenderedTokens - emptyBytes;
  if (paddingLength <= 0) {
    throw new Error("CTX-006B1C pressure fixture target is too small.");
  }
  message.content[0]!.text = "x".repeat(paddingLength);
  const input = deepFreezeCtx006b1c([message] satisfies ResponseInputItem[]);
  const canonicalBytes = Buffer.byteLength(stableJson(input), "utf8");
  if (canonicalBytes !== fixture.conservativeEstimatedRenderedTokens) {
    throw new Error("CTX-006B1C pressure fixture byte projection drifted.");
  }
  return deepFreezeCtx006b1c({
    input,
    canonicalBytes,
    conservativeEstimatedRenderedTokens: canonicalBytes,
    inputDigest: ctx006a1Digest(input),
  });
}

export function evaluateCtx006b1cPressureFixture(
  fixture: (typeof ctx006b1cPressureFixtures)[number],
) {
  return fixture.conservativeEstimatedRenderedTokens > ctx006b1cCompactThreshold;
}
