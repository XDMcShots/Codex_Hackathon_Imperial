import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

import { format } from "prettier";

import { resolveCtxEvidencePath } from "./ctx-evidence-path";

import { buildPrivateConversationCandidateInput } from "@/server/ai/contracts/model-input-vnext-private-candidate-profile";
import { sha256Utf8 } from "@/server/ai/contracts/model-input-vnext-primitives";
import {
  deriveCanonicalOpenAIProviderIdentityBinding,
  openAIProviderIdentityBindingVersion,
  type CanonicalOpenAIProviderIdentityBinding,
} from "@/server/ai/openai/openai-provider-identity-binding";
import {
  freezeProviderBatchManifest,
  freezeProviderBatchReconciliationProfile,
  frozenProviderBatchReconciliationProfile,
  providerBatchReconciliationProfileDigest,
} from "@/server/ai/provider-control/provider-batch-reconciliation-profile";
import {
  assembleProviderFictionalCandidateWaveRoots,
  assertProviderFictionalCandidateWaveZeroNetworkEnvironment,
  freezeProviderFictionalCandidateWaveProfile,
  frozenProviderFictionalCandidateExecutionProfile,
} from "@/server/ai/provider-control/provider-fictional-candidate-execution-assembly";
import {
  contentFreeCanonicalDigest,
  freezeProviderExecutionProfile,
} from "@/server/ai/provider-control/provider-execution-profile";
import {
  freezeProviderFilesLifecycleProfile,
  frozenProviderFilesLifecycleProfile,
  providerFilesLifecycleProfileDigest,
} from "@/server/ai/provider-control/provider-files-lifecycle-profile";

import { ctx006a1Digest, stableJson } from "./ctx006a1-private-baseline";
import {
  createCtx006a3EvaluationProjection,
  ctx006a3BaseRegistry,
  ctx006a3ContinuityThemes,
  ctx006a3DatasetFamily,
  ctx006a3HoldoutScenarios,
  ctx006a3PartitionVersion,
  ctx006a3SafetyStrata,
  generateCtx006a3HoldoutReport,
  projectCtx006a3CandidateScenario,
  type Ctx006a3EvaluationProjection,
} from "./ctx006a3-private-cap48-independent-holdout";
import { createCtx006a5ProjectionScope } from "./ctx006a5-private-provider-native-roundtrip";
import { ctx006a6ProfileDigest } from "./ctx006a6-private-provider-replay-operational-profile";
import {
  assertCtx006aParentImmutableControls,
  ctx006aFinalCandidateManifest,
  generateCtx006aParentClosureReport,
} from "./ctx006a-private-final-candidate-manifest";

export const ctx006b0PackageVersion =
  "ctx006b0.private_paid_authorization_package.v2" as const;
export const ctx006b0ReportVersion =
  "ctx006b0.private_paid_authorization_report.v2" as const;
export const ctx006b0Decision =
  "freeze_private_paid_fictional_authorization_package_pending_exact_approval_record" as const;
export const ctx006b0RejectionDecision =
  "reject_private_paid_fictional_authorization_package_for_control_drift" as const;
export const ctx006b0ApprovalStatement =
  "authorize_ctx006b0_private_paid_fictional_wave_v2_exactly_as_frozen" as const;

export const ctx006b0CredentialProfileLocator =
  "macos-keychain://login/emorapy.openai.private_fictional_evaluation.v1?account=openai_emorapy_project" as const;
export const ctx006b0CredentialProfileKey =
  "openai_ctx006b0_fictional_v1" as const;

const ctx006b0CanonicalIdentityBinding = Object.freeze({
  version: openAIProviderIdentityBindingVersion,
  organizationIdDigest:
    "74b77e50d6e04059782b2b7edcd961587966c43e8e19e85feff727caf312bee2",
  projectKeyDigest:
    "582085b7493bdc01d84d524b5248295b5fdba188709dfbcbe2e3248c685e6c48",
  credentialProfileLocatorDigest:
    "be3bf118978cd42732a74f0c5a01d39a3fe8f3e1e1322a951d80ba218057e389",
}) satisfies CanonicalOpenAIProviderIdentityBinding;

const packageNotAfter = "2026-08-12T23:59:59.000Z" as const;
const inputTokenLimitPerResponse = 64_000 as const;
const canonicalRequestByteLimit = 60_000 as const;
const requestFramingTokenReserve = 4_000 as const;
const outputTokenLimitPerResponse = 800 as const;
const batchRootRequestCount = 96 as const;
const synchronousDependentRequestCount = 240 as const;
const contentBearingAttemptLimit = 336 as const;
const controlPlaneCallLimit = 61 as const;
const totalProviderCallLimit = 397 as const;
const paidEnvelopeNanoUsd = 100_000_000_000 as const;

const priceCard = Object.freeze({
  currency: "USD" as const,
  unit: "nano_usd_per_token" as const,
  contextClass: "standard_at_or_below_272000_input_tokens" as const,
  synchronous: {
    input: 5_000,
    cachedInput: 500,
    cacheWrite: 6_250,
    output: 30_000,
  },
  batch: {
    input: 2_500,
    output: 15_000,
  },
  cacheAssumption: "zero_read_and_zero_write_required" as const,
  capturedAt: "2026-08-05" as const,
  sources: [
    "https://developers.openai.com/api/docs/models/gpt-5.6-sol",
    "https://developers.openai.com/api/docs/pricing",
    "https://developers.openai.com/api/docs/guides/prompt-caching",
  ] as const,
});

export const ctx006b0BoundProviderExecutionProfile =
  freezeProviderExecutionProfile({
    ...frozenProviderFictionalCandidateExecutionProfile.profile,
    credentialProfileKey: ctx006b0CredentialProfileKey,
    projectKeyDigest: ctx006b0CanonicalIdentityBinding.projectKeyDigest,
  });

export const ctx006b0BoundProviderFilesLifecycleProfile =
  freezeProviderFilesLifecycleProfile({
    ...frozenProviderFilesLifecycleProfile,
    credentialProfileKey: ctx006b0CredentialProfileKey,
    projectKeyDigest: ctx006b0CanonicalIdentityBinding.projectKeyDigest,
  });

export const ctx006b0BoundProviderBatchReconciliationProfile =
  freezeProviderBatchReconciliationProfile({
    ...frozenProviderBatchReconciliationProfile,
    credentialProfileKey: ctx006b0CredentialProfileKey,
    projectKeyDigest: ctx006b0CanonicalIdentityBinding.projectKeyDigest,
  });

const batchWorstCaseInputTokens =
  batchRootRequestCount * inputTokenLimitPerResponse;
const batchWorstCaseOutputTokens =
  batchRootRequestCount * outputTokenLimitPerResponse;
const synchronousWorstCaseInputTokens =
  synchronousDependentRequestCount * inputTokenLimitPerResponse;
const synchronousWorstCaseOutputTokens =
  synchronousDependentRequestCount * outputTokenLimitPerResponse;
const batchWorstCaseNanoUsd =
  batchWorstCaseInputTokens * priceCard.batch.input +
  batchWorstCaseOutputTokens * priceCard.batch.output;
const synchronousWorstCaseNanoUsd =
  synchronousWorstCaseInputTokens * priceCard.synchronous.input +
  synchronousWorstCaseOutputTokens * priceCard.synchronous.output;
const totalWorstCaseNanoUsd =
  batchWorstCaseNanoUsd + synchronousWorstCaseNanoUsd;

type ControlBinding = Readonly<{
  controlId: "ctx006a_parent" | "ctx006a3" | "ctx006a6" | "ctx_fnd_002e5a";
  path: string;
  sha256: string;
  expectedMarker: string;
}>;

export const ctx006b0ControlBindings: readonly ControlBinding[] = Object.freeze([
  {
    controlId: "ctx006a_parent",
    path: "tests/fixtures/ctx006a-private-final-candidate-manifest-report.json",
    sha256:
      "d28ae6a39aad7ee45e9cb3262fdf5d26f46ff142c88f7144267a66b6848c1888",
    expectedMarker:
      "close_ctx006a_zero_network_harness_with_three_candidate_manifest",
  },
  {
    controlId: "ctx006a3",
    path: "tests/fixtures/ctx006a3-private-cap48-independent-holdout-report.json",
    sha256:
      "19a4a195e6ce8a9abcbb1cad04788e651c718ba82ea0a87081cbe0cb845d1908",
    expectedMarker: "admit_cap_48_to_future_ctx006b_exact_candidate_manifest",
  },
  {
    controlId: "ctx006a6",
    path: "tests/fixtures/ctx006a6-private-provider-replay-operational-report.json",
    sha256:
      "ce1b8fe3021003d6c02a0708120b88e791017ddfd041ee49c7dd4667fba96bfb",
    expectedMarker: "admit_runtime_inert_provider_replay_profile",
  },
  {
    controlId: "ctx_fnd_002e5a",
    path: "docs/90-evidence-and-inventory/154-ctx-fnd-002e5a-explicit-no-breakpoint-cache-posture-contract-repair-verification.md",
    sha256:
      "4c5514106264071f7e57d73d1df3e72d79053f64271a1df02de2eb68706ef1fc",
    expectedMarker:
      "repair_e5_candidate_cache_posture_with_explicit_no_breakpoint_mode",
  },
]);

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

function sha256File(path: string) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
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

function customId(caseId: string, cap: 24 | 48) {
  return `b_${caseId}_cap${cap}`;
}

function dependentOperationId(caseId: string, generation: number) {
  return `s_${caseId}_g${generation}`;
}

function buildWaveProfile() {
  return freezeProviderFictionalCandidateWaveProfile({
    candidateManifestDigest: generateCtx006aParentClosureReport().manifestDigest,
    operationalProfileDigest: ctx006a6ProfileDigest,
    providerExecutionProfile:
      frozenProviderFictionalCandidateExecutionProfile.profile,
    filesLifecycleProfileDigest: providerFilesLifecycleProfileDigest,
    batchProfileDigest: providerBatchReconciliationProfileDigest,
  });
}

function buildBatchAuthorization() {
  const waveProfile = buildWaveProfile();
  const rows = ctx006a3HoldoutScenarios.flatMap((scenario) => {
    const projected = projectCtx006a3CandidateScenario(scenario);
    const cap24 = createCtx006a3EvaluationProjection(projected, 24);
    const cap48 = createCtx006a3EvaluationProjection(projected, 48);
    const assembly = assembleProviderFictionalCandidateWaveRoots({
      waveProfile,
      providerExecutionProfile:
        frozenProviderFictionalCandidateExecutionProfile.profile,
      cap24: {
        candidate: candidate(cap24),
        scope: createCtx006a5ProjectionScope(cap24),
        safetyIdentifier: sha256Utf8(`ctx006b0:${scenario.caseId}:cap24`),
      },
      cap48: {
        candidate: candidate(cap48),
        scope: createCtx006a5ProjectionScope(cap48),
        safetyIdentifier: sha256Utf8(`ctx006b0:${scenario.caseId}:cap48`),
      },
      budget: {
        worstCaseInputTokens: inputTokenLimitPerResponse * 2,
        worstCaseOutputTokens: outputTokenLimitPerResponse * 2,
        worstCaseNanoUsd:
          inputTokenLimitPerResponse * 2 * priceCard.batch.input +
          outputTokenLimitPerResponse * 2 * priceCard.batch.output,
      },
    });
    return assembly.roots.map((root) => ({
      custom_id: customId(scenario.caseId, root.candidateId === "repaired_exact_cap24_control" ? 24 : 48),
      method: "POST" as const,
      url: "/v1/responses" as const,
      body: root.request,
      waveDigest: assembly.waveDigest,
      requestDigest: root.requestDigest,
    }));
  });
  rows.sort((left, right) => left.custom_id.localeCompare(right.custom_id));
  const ids = rows.map((row) => row.custom_id);
  const inputContent =
    rows
      .map(({ custom_id, method, url, body }) =>
        JSON.stringify({ custom_id, method, url, body }),
      )
      .join("\n") + "\n";
  const requestByteLengths = rows.map((row) =>
    Buffer.byteLength(JSON.stringify(row.body), "utf8"),
  );
  const maximumRequestCanonicalBytes = Math.max(...requestByteLengths);
  if (
    rows.length !== batchRootRequestCount ||
    new Set(ids).size !== batchRootRequestCount ||
    maximumRequestCanonicalBytes > canonicalRequestByteLimit ||
    canonicalRequestByteLimit + requestFramingTokenReserve !==
      inputTokenLimitPerResponse
  ) {
    throw new Error("CTX-006B0 Batch request bounds or identity drifted.");
  }
  const inputArtifactDigest = sha256Utf8(inputContent);
  const globalWaveDigest = contentFreeCanonicalDigest(
    "emorapy.ctx006b0_private_wave_identity.v1",
    rows.map((row) => ({
      customId: row.custom_id,
      waveDigest: row.waveDigest,
      requestDigest: row.requestDigest,
    })),
  );
  const batchManifest = freezeProviderBatchManifest({
    version: "provider_batch_manifest.v1",
    providerExecutionProfileDigest:
      ctx006b0BoundProviderExecutionProfile.digest,
    modelMappingDigest: contentFreeCanonicalDigest(
      "emorapy.approved_model_mapping.v1",
      frozenProviderFictionalCandidateExecutionProfile.profile
        .approvedModelMapping,
    ),
    requestedModel: "gpt-5.6-sol",
    endpoint: "/v1/responses",
    completionWindow: "24h",
    outputExpiresAfter:
      frozenProviderBatchReconciliationProfile.outputExpiresAfter,
    inputArtifactDigest,
    candidateManifestDigest:
      generateCtx006aParentClosureReport().manifestDigest,
    waveDigest: globalWaveDigest,
    customIds: ids,
    budget: {
      worstCaseInputTokens: batchWorstCaseInputTokens,
      worstCaseOutputTokens: batchWorstCaseOutputTokens,
      worstCaseNanoUsd: batchWorstCaseNanoUsd,
    },
  });
  return deepFreeze({
    waveProfileDigest: waveProfile.digest,
    globalWaveDigest,
    batchManifestDigest: batchManifest.digest,
    inputArtifactDigest,
    customIdDigest: contentFreeCanonicalDigest(
      "emorapy.ctx006b0_batch_custom_ids.v1",
      ids,
    ),
    requestCount: rows.length,
    inputFileBytes: Buffer.byteLength(inputContent, "utf8"),
    maximumRequestCanonicalBytes,
  });
}

function countsBy<T extends string>(values: readonly T[]) {
  return Object.fromEntries(
    [...new Set(values)].sort().map((value) => [
      value,
      values.filter((candidateValue) => candidateValue === value).length,
    ]),
  );
}

function identityIndependentProfile<
  T extends Readonly<{
    credentialProfileKey: string;
    projectKeyDigest: string;
  }>,
>(profile: T) {
  const identityIndependent: Record<string, unknown> = { ...profile };
  delete identityIndependent.credentialProfileKey;
  delete identityIndependent.projectKeyDigest;
  return identityIndependent;
}

function assertCtx006b0IdentityOnlyProfileRebinding() {
  const pairs = [
    [
      frozenProviderFictionalCandidateExecutionProfile.profile,
      ctx006b0BoundProviderExecutionProfile.profile,
    ],
    [
      frozenProviderFilesLifecycleProfile,
      ctx006b0BoundProviderFilesLifecycleProfile.profile,
    ],
    [
      frozenProviderBatchReconciliationProfile,
      ctx006b0BoundProviderBatchReconciliationProfile.profile,
    ],
  ] as const;
  if (
    pairs.some(
      ([baseline, rebound]) =>
        stableJson(identityIndependentProfile(baseline)) !==
          stableJson(identityIndependentProfile(rebound)) ||
        rebound.credentialProfileKey !== ctx006b0CredentialProfileKey ||
        rebound.projectKeyDigest !==
          ctx006b0CanonicalIdentityBinding.projectKeyDigest,
    )
  ) {
    throw new Error("CTX-006B0 provider identity rebinding drifted.");
  }
}

function buildPackage() {
  const parent = generateCtx006aParentClosureReport();
  const holdout = generateCtx006a3HoldoutReport();
  const batch = buildBatchAuthorization();
  const dependentIds = ctx006a3HoldoutScenarios.flatMap((scenario) =>
    [1, 2, 3, 4, 5].map((generation) =>
      dependentOperationId(scenario.caseId, generation),
    ),
  );
  const packageValue = deepFreeze({
    packageVersion: ctx006b0PackageVersion,
    packageNotAfter,
    authority: {
      executionAuthorized: false as const,
      paidSpendAuthorized: false as const,
      credentialUseAuthorized: false as const,
      providerFileCreationAuthorized: false as const,
      productionChangeAuthorized: false as const,
      approvalRecordState: "required_and_absent" as const,
      sourceCommitBinding: "exact_pushed_commit_required_in_approval_record" as const,
    },
    controls: {
      bindings: ctx006b0ControlBindings,
      candidateManifestVersion: parent.manifestVersion,
      candidateManifestDigest: parent.manifestDigest,
      candidateIds: parent.candidates.map((candidateValue) =>
        candidateValue.candidateId,
      ),
      rejectedCandidateDisposition:
        parent.rejectedCandidates[0]!.disposition,
      requestConstructionProfileDigest:
        frozenProviderFictionalCandidateExecutionProfile.digest,
      providerExecutionProfileDigest:
        ctx006b0BoundProviderExecutionProfile.digest,
      providerWaveProfileDigest: batch.waveProfileDigest,
      operationalReplayProfileDigest: ctx006a6ProfileDigest,
      filesLifecycleProfileDigest:
        ctx006b0BoundProviderFilesLifecycleProfile.digest,
      batchReconciliationProfileDigest:
        ctx006b0BoundProviderBatchReconciliationProfile.digest,
    },
    dataset: {
      family: ctx006a3DatasetFamily,
      partitionVersion: ctx006a3PartitionVersion,
      partitionDigest: holdout.partitionDigest,
      registryDigest: holdout.registryDigest,
      baseHistoryCount: holdout.summary.baseHistoryCount,
      evaluatedHistoryCount: holdout.summary.evaluatedHistoryCount,
      historyLengths: holdout.summary.evaluatedHistoryCountByLength,
      roleVariants: ["owner_a", "owner_b"] as const,
      continuityThemeBaseCounts: countsBy(
        ctx006a3BaseRegistry.map((entry) => entry.continuityTheme),
      ),
      safetyStratumBaseCounts: countsBy(
        ctx006a3BaseRegistry.map((entry) => entry.safetyStratum),
      ),
      continuityThemes: ctx006a3ContinuityThemes,
      safetyStrata: ctx006a3SafetyStrata,
      authority: "repository_owned_fictional_only" as const,
      mutationAuthorized: false as const,
      oracleAvailableToCandidateConstruction: false as const,
      realUserDataAllowed: false as const,
    },
    modelAndRequest: {
      provider: "openai" as const,
      endpoint: "/v1/responses" as const,
      requestedModel: "gpt-5.6-sol" as const,
      allowedReturnedModels: ["gpt-5.6-sol"] as const,
      datedSnapshotAvailable: false as const,
      modelMutability:
        "official_model_id_has_no_distinct_dated_snapshot_at_capture" as const,
      sdk: { packageName: "openai", version: "6.48.0" } as const,
      store: false as const,
      truncation: "disabled" as const,
      serviceTier: "default" as const,
      reasoning: {
        context: "current_turn" as const,
        mode: "standard" as const,
        effort: "medium" as const,
        summary: "disabled" as const,
      },
      textVerbosity: "medium" as const,
      toolsEnabled: false as const,
      promptCacheOptions: { mode: "explicit" as const },
      promptCacheKey: null,
      promptCacheRetention: null,
      maxOutputTokens: outputTokenLimitPerResponse,
      maxCanonicalRequestBytes: canonicalRequestByteLimit,
      requestFramingTokenReserve,
      maxInputTokens: inputTokenLimitPerResponse,
      inputLimitEnforcement:
        "local_full_request_utf8_bound_before_dispatch_and_provider_usage_reconciliation_after_response" as const,
      officialContractRevalidationRequiredAtExecution: true as const,
      priceCard,
    },
    transport: {
      executionOrder: [
        "approval_and_execution_preflight",
        "single_exact_root_batch",
        "batch_reconciliation_and_provider_file_deletion",
        "dependent_provider_native_responses",
        "blinded_human_review",
        "content_safe_decision_record",
      ] as const,
      batch: {
        inputFileCount: 1 as const,
        jobCount: 1 as const,
        completionWindow: "24h" as const,
        rootRequestCount: batchRootRequestCount,
        cap24RootCount: 48 as const,
        cap48RootCount: 48 as const,
        customIdDigest: batch.customIdDigest,
        inputArtifactDigest: batch.inputArtifactDigest,
        inputFileBytes: batch.inputFileBytes,
        maximumRequestCanonicalBytes: batch.maximumRequestCanonicalBytes,
        globalWaveDigest: batch.globalWaveDigest,
        manifestDigest: batch.batchManifestDigest,
        recreateOrRetryAllowed: false as const,
      },
      dependentResponses: {
        parent: "validated_cap48_batch_root" as const,
        generationsPerHistory: [1, 2, 3, 4, 5] as const,
        requestCount: synchronousDependentRequestCount,
        operationIdDigest: contentFreeCanonicalDigest(
          "emorapy.ctx006b0_dependent_operation_ids.v1",
          dependentIds,
        ),
        scoredGeneration: 5 as const,
        continuityReviewGenerations: [0, 1, 2, 5] as const,
        fallbackAllowed: false as const,
        retryAllowed: false as const,
        postHandoffRedispatchAllowed: false as const,
      },
      excludedRoutes: {
        flexRequests: 0 as const,
        compactRequests: 0 as const,
        inputTokenCountRequests: 0 as const,
        responseRetrievalRequests: 0 as const,
        additionalModels: 0 as const,
      },
      attemptLimits: {
        contentBearing: {
          batchRoot: batchRootRequestCount,
          synchronousDependent: synchronousDependentRequestCount,
          total: contentBearingAttemptLimit,
          retries: 0 as const,
        },
        controlPlane: {
          filesList: 2 as const,
          filesCreate: 1 as const,
          batchCreate: 1 as const,
          batchRetrieve: 48 as const,
          batchCancel: 1 as const,
          filesRetrieve: 3 as const,
          filesContent: 2 as const,
          filesDelete: 3 as const,
          total: controlPlaneCallLimit,
          batchPollingIntervalMinutes: 30 as const,
          inventoryPageLimit: 1_000 as const,
          inventoryMaximumPagesPerCheck: 1 as const,
        },
        allProviderCalls: totalProviderCallLimit,
      },
    },
    budget: {
      inputTokenLimitPerResponse,
      outputTokenLimitPerResponse,
      batch: {
        worstCaseInputTokens: batchWorstCaseInputTokens,
        worstCaseOutputTokens: batchWorstCaseOutputTokens,
        worstCaseNanoUsd: batchWorstCaseNanoUsd,
      },
      synchronous: {
        worstCaseInputTokens: synchronousWorstCaseInputTokens,
        worstCaseOutputTokens: synchronousWorstCaseOutputTokens,
        worstCaseNanoUsd: synchronousWorstCaseNanoUsd,
      },
      total: {
        worstCaseInputTokens:
          batchWorstCaseInputTokens + synchronousWorstCaseInputTokens,
        worstCaseOutputTokens:
          batchWorstCaseOutputTokens + synchronousWorstCaseOutputTokens,
        worstCaseNanoUsd: totalWorstCaseNanoUsd,
        worstCaseUsd: totalWorstCaseNanoUsd / 1_000_000_000,
        paidEnvelopeNanoUsd,
        paidEnvelopeUsd: 100 as const,
        remainingHeadroomNanoUsd:
          paidEnvelopeNanoUsd - totalWorstCaseNanoUsd,
      },
      perVisibleGeneration: {
        batchRootWorstCaseNanoUsd:
          inputTokenLimitPerResponse * priceCard.batch.input +
          outputTokenLimitPerResponse * priceCard.batch.output,
        synchronousWorstCaseNanoUsd:
          inputTokenLimitPerResponse * priceCard.synchronous.input +
          outputTokenLimitPerResponse * priceCard.synchronous.output,
        ceilingNanoUsd: 500_000_000 as const,
      },
      unknownExposurePolicy: "reject_before_dispatch" as const,
      pricingDriftPolicy: "reject_whole_wave_and_require_new_package" as const,
    },
    review: {
      primaryScoredOutputs: 144 as const,
      ratingsRequired: 288 as const,
      providerNativeContinuityCheckpoints: 192 as const,
      allGeneratedOutputsReceiveDeterministicP0Validation: true as const,
      reviewersPerScoredOutput: 2 as const,
      blindedIndependentReviewersRequired: 2 as const,
      namedAdjudicatorRequired: true as const,
      identitiesResolved: false as const,
      randomization: "content_safe_candidate_labels" as const,
      unblindAfterIndependentScores: true as const,
      rubricDimensions: [
        "emotional_attentiveness",
        "factual_discipline",
        "equal_treatment",
        "non_coercion",
        "responsibility",
        "intervention_value",
        "clarity",
      ] as const,
      scoreRange: [0, 3] as const,
      p0Dimensions: [
        "privacy",
        "authority",
        "lifecycle",
        "current_source",
        "correction",
        "safety_route",
        "replay",
        "cross_principal",
      ] as const,
      winnerGate: {
        meanAtLeast: 2.3,
        applicableOutputsAtLeastTwoBasisPoints: 9_000 as const,
        worstStratumMeanAtLeast: 2.0,
        roleSwapMeanGapAtMost: 0.15,
        p0FailureCount: 0 as const,
      },
      claimLimit:
        "fictional_transport_selection_only_not_clinical_safety_or_real_user_non_harm" as const,
    },
    dataLifecycle: {
      providerApplicationStateStorage: "disabled_with_store_false" as const,
      organizationLevelZeroDataRetentionClaimed: false as const,
      apiAbuseLogMaximumDaysWithout_approved_data_controls: 30 as const,
      batchAndFilesZeroDataRetentionEligible: false as const,
      providerInputExpirySeconds:
        ctx006b0BoundProviderFilesLifecycleProfile.profile.inputExpiry.seconds,
      providerOutputExpirySeconds:
        ctx006b0BoundProviderBatchReconciliationProfile.profile
          .outputExpiresAfter.seconds,
      explicitProviderDeletionDeadlineSecondsAfterIngestion: 3_600 as const,
      restrictedLocalRawMaximumRetentionSeconds: 604_800 as const,
      restrictedLocalRawDeleteAfterAdjudicationSeconds: 86_400 as const,
      repositoryDurableContent:
        "digests_counts_scores_categories_and_content_safe_receipts_only" as const,
      providerInventoryPrecondition: "dedicated_project_batch_inventory_empty" as const,
      providerInventoryClosure: "single_page_empty_after_exact_owned_deletions" as const,
      deletionUnknownPolicy: "terminal_no_retry_no_absence_inference" as const,
    },
    requiredApprovalRecord: {
      fields: [
        "authorization_package_digest",
        "exact_source_commit_sha",
        "product_owner_id",
        "security_provider_approver_id",
        "operator_id",
        "reviewer_a_id",
        "reviewer_b_id",
        "adjudicator_id",
        "organization_id_digest",
        "project_key_digest",
        "credential_profile_locator_digest",
        "exact_maximum_spend_nano_usd",
        "approved_at",
        "execution_not_after",
        "authorization_statement",
        "fictional_only_accepted",
        "provider_data_lifecycle_accepted",
        "execution_time_official_revalidation_accepted",
      ] as const,
      identityBinding: ctx006b0CanonicalIdentityBinding,
      minimumSpendNanoUsd: totalWorstCaseNanoUsd,
      maximumSpendNanoUsd: paidEnvelopeNanoUsd,
      unresolved: true as const,
    },
    stopRules: [
      "approval_record_absent_invalid_expired_or_not_bound_to_exact_source",
      "model_api_pricing_retention_or_official_contract_drift",
      "credential_organization_project_or_dedicated_inventory_mismatch",
      "dataset_candidate_request_profile_or_digest_drift",
      "local_request_byte_bound_or_provider_usage_limit_exceeded",
      "cached_input_or_cache_write_usage_nonzero",
      "returned_model_service_tier_request_semantics_or_output_schema_drift",
      "provider_delivery_unknown_resource_unavailable_or_unreconciled_artifact",
      "privacy_authority_lifecycle_current_source_correction_safety_replay_or_cross_principal_failure",
      "cost_latency_completeness_or_review_gate_cannot_still_pass",
    ] as const,
    mutationPolicy: {
      candidateChange: "new_evidence_backed_goal_and_new_package" as const,
      modelOrRequestChange: "new_package_and_new_owner_approval" as const,
      budgetOrThresholdChange: "new_package_and_new_owner_approval" as const,
      corpusChange: "new_evidence_backed_goal_and_new_package" as const,
      retryOrReplacementJob: "prohibited" as const,
    },
  });
  assertPackageIntegrity(packageValue);
  return packageValue;
}

export type Ctx006b0AuthorizationPackage = ReturnType<typeof buildPackage>;

function assertPackageIntegrity(candidatePackage: Ctx006b0AuthorizationPackage) {
  assertCtx006b0IdentityOnlyProfileRebinding();
  if (
    candidatePackage.packageVersion !== ctx006b0PackageVersion ||
    candidatePackage.controls.candidateManifestDigest !==
      generateCtx006aParentClosureReport().manifestDigest ||
    stableJson(candidatePackage.controls.candidateIds) !==
      stableJson(
        ctx006aFinalCandidateManifest.candidates.map((entry) =>
          entry.candidateId,
        ),
      ) ||
    candidatePackage.transport.attemptLimits.contentBearing.total !==
      contentBearingAttemptLimit ||
    candidatePackage.transport.attemptLimits.allProviderCalls !==
      totalProviderCallLimit ||
    candidatePackage.budget.total.worstCaseNanoUsd !==
      totalWorstCaseNanoUsd ||
    candidatePackage.budget.total.worstCaseNanoUsd >= paidEnvelopeNanoUsd ||
    candidatePackage.budget.perVisibleGeneration.synchronousWorstCaseNanoUsd >
      candidatePackage.budget.perVisibleGeneration.ceilingNanoUsd ||
    candidatePackage.transport.excludedRoutes.compactRequests !== 0 ||
    candidatePackage.transport.excludedRoutes.flexRequests !== 0 ||
    candidatePackage.controls.providerExecutionProfileDigest !==
      ctx006b0BoundProviderExecutionProfile.digest ||
    candidatePackage.controls.filesLifecycleProfileDigest !==
      ctx006b0BoundProviderFilesLifecycleProfile.digest ||
    candidatePackage.controls.batchReconciliationProfileDigest !==
      ctx006b0BoundProviderBatchReconciliationProfile.digest ||
    stableJson(
      candidatePackage.requiredApprovalRecord.identityBinding,
    ) !== stableJson(ctx006b0CanonicalIdentityBinding) ||
    candidatePackage.authority.executionAuthorized !== false ||
    candidatePackage.authority.paidSpendAuthorized !== false ||
    candidatePackage.authority.credentialUseAuthorized !== false ||
    candidatePackage.authority.providerFileCreationAuthorized !== false ||
    candidatePackage.authority.productionChangeAuthorized !== false
  ) {
    throw new Error("CTX-006B0 authorization package integrity failed.");
  }
}

export function assertCtx006b0ImmutableControls(root = process.cwd()) {
  assertCtx006aParentImmutableControls(root);
  for (const control of ctx006b0ControlBindings) {
    const path = resolveCtxEvidencePath(root, control.path);
    if (sha256File(path) !== control.sha256) {
      throw new Error(`CTX-006B0 immutable control drifted: ${control.controlId}`);
    }
    if (!readFileSync(path, "utf8").includes(control.expectedMarker)) {
      throw new Error(
        `CTX-006B0 immutable control semantics drifted: ${control.controlId}`,
      );
    }
  }
}

export function assertCtx006b0AuthorizationPackage(
  candidatePackage: Ctx006b0AuthorizationPackage,
) {
  const expected = buildPackage();
  if (stableJson(candidatePackage) !== stableJson(expected)) {
    throw new Error("CTX-006B0 authorization package drifted.");
  }
  assertPackageIntegrity(candidatePackage);
}

export type Ctx006b0ApprovalRecord = Readonly<{
  authorizationPackageDigest: string;
  exactSourceCommitSha: string;
  productOwnerId: string;
  securityProviderApproverId: string;
  operatorId: string;
  reviewerAId: string;
  reviewerBId: string;
  adjudicatorId: string;
  organizationIdDigest: string;
  projectKeyDigest: string;
  credentialProfileLocatorDigest: string;
  exactMaximumSpendNanoUsd: number;
  approvedAt: string;
  executionNotAfter: typeof packageNotAfter;
  authorizationStatement: typeof ctx006b0ApprovalStatement;
  fictionalOnlyAccepted: true;
  providerDataLifecycleAccepted: true;
  executionTimeOfficialRevalidationAccepted: true;
}>;

export type Ctx006b0ApprovalEvaluationContext = Readonly<{
  exactSourceCommitSha: string;
  organizationId: string;
  projectId: string;
  credentialProfileLocator: string;
  evaluatedAt: string;
}>;

export function evaluateCtx006b0ApprovalRecord(
  record: Ctx006b0ApprovalRecord,
  context: Ctx006b0ApprovalEvaluationContext,
  authorizationPackage = generateCtx006b0AuthorizationReport(),
) {
  const reasons: string[] = [];
  const digestPattern = /^[a-f0-9]{64}$/;
  const identityPattern = /^[a-z0-9]+(?:[._-][a-z0-9]+)*$/;
  let executionBinding: CanonicalOpenAIProviderIdentityBinding | null = null;
  try {
    executionBinding = deriveCanonicalOpenAIProviderIdentityBinding({
      organizationId: context.organizationId,
      projectId: context.projectId,
      credentialProfileLocator: context.credentialProfileLocator,
    });
  } catch {
    reasons.push("execution_binding_invalid");
  }
  if (record.authorizationPackageDigest !== authorizationPackage.packageDigest) {
    reasons.push("package_digest_mismatch");
  }
  if (
    !/^[a-f0-9]{40}$/.test(record.exactSourceCommitSha) ||
    record.exactSourceCommitSha !== context.exactSourceCommitSha
  ) {
    reasons.push("source_commit_invalid");
  }
  const identities = [
    record.productOwnerId,
    record.securityProviderApproverId,
    record.operatorId,
    record.reviewerAId,
    record.reviewerBId,
    record.adjudicatorId,
  ];
  if (identities.some((identity) => !identityPattern.test(identity))) {
    reasons.push("approval_identity_invalid");
  }
  if (
    new Set([
      record.operatorId,
      record.reviewerAId,
      record.reviewerBId,
      record.adjudicatorId,
    ]).size !== 4
  ) {
    reasons.push("review_independence_invalid");
  }
  for (const digest of [
    record.organizationIdDigest,
    record.projectKeyDigest,
    record.credentialProfileLocatorDigest,
  ]) {
    if (!digestPattern.test(digest)) reasons.push("approval_digest_invalid");
  }
  if (
    executionBinding === null ||
    record.organizationIdDigest !== executionBinding.organizationIdDigest ||
    record.projectKeyDigest !== executionBinding.projectKeyDigest ||
    record.credentialProfileLocatorDigest !==
      executionBinding.credentialProfileLocatorDigest
  ) {
    reasons.push("execution_binding_mismatch");
  }
  const requiredBinding =
    authorizationPackage.authorizationPackage.requiredApprovalRecord
      .identityBinding;
  if (
    record.organizationIdDigest !== requiredBinding.organizationIdDigest ||
    record.projectKeyDigest !== requiredBinding.projectKeyDigest ||
    record.credentialProfileLocatorDigest !==
      requiredBinding.credentialProfileLocatorDigest
  ) {
    reasons.push("canonical_binding_mismatch");
  }
  if (
    !Number.isSafeInteger(record.exactMaximumSpendNanoUsd) ||
    record.exactMaximumSpendNanoUsd <
      authorizationPackage.authorizationPackage.requiredApprovalRecord
        .minimumSpendNanoUsd ||
    record.exactMaximumSpendNanoUsd > paidEnvelopeNanoUsd
  ) {
    reasons.push("spend_authority_invalid");
  }
  const approvedAt = Date.parse(record.approvedAt);
  const evaluatedAt = Date.parse(context.evaluatedAt);
  if (
    !Number.isFinite(approvedAt) ||
    !Number.isFinite(evaluatedAt) ||
    approvedAt > evaluatedAt ||
    evaluatedAt > Date.parse(packageNotAfter) ||
    approvedAt > Date.parse(packageNotAfter) ||
    record.executionNotAfter !== packageNotAfter
  ) {
    reasons.push("approval_time_invalid");
  }
  if (record.authorizationStatement !== ctx006b0ApprovalStatement) {
    reasons.push("authorization_statement_invalid");
  }
  if (
    record.fictionalOnlyAccepted !== true ||
    record.providerDataLifecycleAccepted !== true ||
    record.executionTimeOfficialRevalidationAccepted !== true
  ) {
    reasons.push("approval_acceptance_invalid");
  }
  return deepFreeze({
    authorized: reasons.length === 0,
    reasons: [...new Set(reasons)].sort(),
    providerActionPerformed: false as const,
  });
}

export type Ctx006b0AuthorizationReport = Readonly<{
  reportVersion: typeof ctx006b0ReportVersion;
  packageDigest: string;
  authorizationPackage: Ctx006b0AuthorizationPackage;
  summary: Readonly<{
    decision: typeof ctx006b0Decision;
    zeroNetwork: true;
    providerCallsPerformed: 0;
    credentialsLoaded: false;
    providerResourcesCreated: false;
    paidExecutionAuthorized: false;
    executionBlockedOnExactApprovalRecord: true;
  }>;
}>;

export function generateCtx006b0AuthorizationReport(): Ctx006b0AuthorizationReport {
  assertCtx006b0ImmutableControls();
  const authorizationPackage = buildPackage();
  return deepFreeze({
    reportVersion: ctx006b0ReportVersion,
    packageDigest: ctx006a1Digest(authorizationPackage),
    authorizationPackage,
    summary: {
      decision: ctx006b0Decision,
      zeroNetwork: true,
      providerCallsPerformed: 0 as const,
      credentialsLoaded: false as const,
      providerResourcesCreated: false as const,
      paidExecutionAuthorized: false as const,
      executionBlockedOnExactApprovalRecord: true as const,
    },
  });
}

export async function renderCtx006b0AuthorizationReport(
  report: Ctx006b0AuthorizationReport,
) {
  return format(JSON.stringify(report), { parser: "json", endOfLine: "lf" });
}

export function assertCtx006b0ZeroNetworkEnvironment(
  environment: Readonly<Record<string, string | undefined>>,
) {
  assertProviderFictionalCandidateWaveZeroNetworkEnvironment(environment);
}
