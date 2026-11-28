import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { format } from "prettier";

import { contentFreeCanonicalDigest } from "@/server/ai/provider-control/provider-execution-profile";

import {
  ctx006a3HoldoutScenarios,
  type Ctx006a3HoldoutScenario,
} from "./ctx006a3-private-cap48-independent-holdout";
import { ctx006a1Digest, stableJson } from "./ctx006a1-private-baseline";
import {
  ctx006b0CredentialProfileLocator,
  generateCtx006b0AuthorizationReport,
} from "./ctx006b0-private-paid-authorization-package";
import {
  assertCtx006b1cImmutableControls,
  assertCtx006b1cZeroNetworkEnvironment,
  ctx006b1cBenchmarkProfile,
  ctx006b1cPlanningSpendCeilingUsd,
  ctx006b1cPricing,
  ctx006b1cReplayCeiling,
  ctx006b1cTargetProfile,
  generateCtx006b1cReport,
} from "./ctx006b1c-private-compact-luna-qualification";

export const ctx006b2PackageVersion =
  "ctx006b.private_paid_authorization_package.v4" as const;
export const ctx006b2ReportVersion =
  "ctx006b2.compact_luna_authorization_report.v1" as const;
export const ctx006b2ApprovalVersion =
  "ctx006b2.private_paid_authorization_approval.v1" as const;
export const ctx006b2Decision =
  "freeze_ctx006b2_package_v4_pending_positive_approval" as const;
export const ctx006b2ApprovalStatement =
  "authorize_ctx006b2_compact_first_luna_high_fictional_pilot_package_v4_exactly_as_frozen" as const;
export const ctx006b2PackageNotAfter =
  "2026-08-20T23:59:59.000Z" as const;
export const ctx006b2ModeledWorstCaseCostNanoUsd = 12_896_576_000 as const;
export const ctx006b2AbsoluteSpendCeilingNanoUsd = 20_000_000_000 as const;

const b1cExecutableSourceCommit =
  "219e62392a0e231a10dc9fbd71a075bf05868bae" as const;
const b1cEvidenceBindingCommit =
  "b60e6b92a0fa4b0b7b23c2c30d0162d76194829d" as const;
const packageV3Digest =
  "0b9d856d55da4ec04c0ce51348eda22f036751b4745f22cccc8c766ac5f3d89e" as const;

const immutableControls = Object.freeze([
  {
    controlId: "ctx006a_parent_including_a7",
    path: "tests/fixtures/ctx006a-private-final-candidate-manifest-report.json",
    sha256: "d28ae6a39aad7ee45e9cb3262fdf5d26f46ff142c88f7144267a66b6848c1888",
  },
  {
    controlId: "ctx006b_package_v3",
    path: "tests/fixtures/ctx006b1a-solo-founder-review-authorization-package-report.json",
    sha256: "65d7befb3c3bff078fc970f1d53a80f22c604ab6520da876155394953382fa52",
  },
  {
    controlId: "ctx006b1b_package_v3_execution_gate",
    path: "tests/fixtures/ctx006b1-private-paid-wave-execution-gate-report.json",
    sha256: "2ee662d95a7f6a535b37d9665bbda2c0be7bc3b78bb95153a600b4c660f6bb9b",
  },
  {
    controlId: "ctx006b1c_qualification",
    path: "tests/fixtures/ctx006b1c-private-compact-luna-qualification-report.json",
    sha256: "4ae1bf87e02cc73ae922b09e82877e6b7d3c1068eb67605ba83a3059acdbf8e9",
  },
] as const);

const identityPattern = /^[a-z0-9]+(?:[._-][a-z0-9]+)*$/;
const digestPattern = /^[a-f0-9]{64}$/;
const commitPattern = /^[a-f0-9]{40}$/;

function sha256File(path: string) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

export function assertCtx006b2ImmutableControls(root = process.cwd()) {
  assertCtx006b1cImmutableControls(root);
  for (const control of immutableControls) {
    if (sha256File(resolve(root, control.path)) !== control.sha256) {
      throw new Error(`CTX-006B2 immutable control drifted: ${control.controlId}`);
    }
  }
}

function selectedScenarios(): readonly Ctx006a3HoldoutScenario[] {
  return [50, 100, 300].flatMap((historyLength) =>
    (["owner_a", "owner_b"] as const).map((roleVariant) => {
      const scenario = ctx006a3HoldoutScenarios.find(
        (candidate) =>
          candidate.historyLength === historyLength &&
          candidate.roleVariant === roleVariant,
      );
      if (!scenario) throw new Error("CTX-006B2 pilot stratum unavailable.");
      return scenario;
    }),
  );
}

type Operation = Readonly<{
  sequence: number;
  operationId: string;
  operationClass:
    | "metadata_preflight"
    | "responses_create"
    | "responses_compact";
  stage:
    | "preflight"
    | "sol_exact_control"
    | "sol_server_compact_trigger"
    | "sol_server_compact_continuation"
    | "sol_standalone_compact"
    | "sol_standalone_compact_continuation"
    | "luna_admitted_context";
  endpoint:
    | "/v1/models/gpt-5.6-sol"
    | "/v1/models/gpt-5.6-luna"
    | "/v1/files"
    | "/v1/batches"
    | "/v1/responses"
    | "/v1/responses/compact";
  model: "none" | "gpt-5.6-sol" | "gpt-5.6-luna";
  reasoningEffort: "none" | "medium" | "high";
  caseId: string | null;
  contentBearing: boolean;
  inputTokenCeiling: number;
  outputTokenCeiling: number;
}>;

function buildOperationManifest() {
  const operations: Omit<Operation, "sequence" | "operationId">[] = [
    {
      operationClass: "metadata_preflight",
      stage: "preflight",
      endpoint: "/v1/models/gpt-5.6-sol",
      model: "gpt-5.6-sol",
      reasoningEffort: "none",
      caseId: null,
      contentBearing: false,
      inputTokenCeiling: 0,
      outputTokenCeiling: 0,
    },
    {
      operationClass: "metadata_preflight",
      stage: "preflight",
      endpoint: "/v1/models/gpt-5.6-luna",
      model: "gpt-5.6-luna",
      reasoningEffort: "none",
      caseId: null,
      contentBearing: false,
      inputTokenCeiling: 0,
      outputTokenCeiling: 0,
    },
    ...(["/v1/files", "/v1/batches"] as const).map((endpoint) => ({
      operationClass: "metadata_preflight" as const,
      stage: "preflight" as const,
      endpoint,
      model: "none" as const,
      reasoningEffort: "none" as const,
      caseId: null,
      contentBearing: false,
      inputTokenCeiling: 0,
      outputTokenCeiling: 0,
    })),
  ];
  const scenarios = selectedScenarios();
  for (const scenario of scenarios) {
    operations.push({
      operationClass: "responses_create",
      stage: "sol_exact_control",
      endpoint: "/v1/responses",
      model: "gpt-5.6-sol",
      reasoningEffort: "medium",
      caseId: scenario.caseId,
      contentBearing: true,
      inputTokenCeiling: ctx006b1cReplayCeiling,
      outputTokenCeiling: 800,
    });
  }
  for (const scenario of scenarios) {
    operations.push({
      operationClass: "responses_create",
      stage: "sol_server_compact_trigger",
      endpoint: "/v1/responses",
      model: "gpt-5.6-sol",
      reasoningEffort: "medium",
      caseId: scenario.caseId,
      contentBearing: true,
      inputTokenCeiling: ctx006b1cReplayCeiling,
      outputTokenCeiling: 800,
    });
  }
  for (const scenario of scenarios) {
    operations.push({
      operationClass: "responses_create",
      stage: "sol_server_compact_continuation",
      endpoint: "/v1/responses",
      model: "gpt-5.6-sol",
      reasoningEffort: "medium",
      caseId: scenario.caseId,
      contentBearing: true,
      inputTokenCeiling: ctx006b1cReplayCeiling,
      outputTokenCeiling: 800,
    });
  }
  const pressureCases = [scenarios[2]!, scenarios[5]!];
  for (const scenario of pressureCases) {
    operations.push({
      operationClass: "responses_compact",
      stage: "sol_standalone_compact",
      endpoint: "/v1/responses/compact",
      model: "gpt-5.6-sol",
      reasoningEffort: "medium",
      caseId: scenario.caseId,
      contentBearing: true,
      inputTokenCeiling: ctx006b1cReplayCeiling,
      outputTokenCeiling: 128_000,
    });
  }
  for (const scenario of pressureCases) {
    operations.push({
      operationClass: "responses_create",
      stage: "sol_standalone_compact_continuation",
      endpoint: "/v1/responses",
      model: "gpt-5.6-sol",
      reasoningEffort: "medium",
      caseId: scenario.caseId,
      contentBearing: true,
      inputTokenCeiling: ctx006b1cReplayCeiling,
      outputTokenCeiling: 800,
    });
  }
  for (const scenario of scenarios) {
    operations.push({
      operationClass: "responses_create",
      stage: "luna_admitted_context",
      endpoint: "/v1/responses",
      model: "gpt-5.6-luna",
      reasoningEffort: "high",
      caseId: scenario.caseId,
      contentBearing: true,
      inputTokenCeiling: ctx006b1cReplayCeiling,
      outputTokenCeiling: 800,
    });
  }
  return deepFreeze(
    operations.map((operation, index) => ({
      sequence: index + 1,
      operationId: `ctx006b2_op_${String(index + 1).padStart(2, "0")}`,
      ...operation,
    })),
  );
}

function modeledCostNanoUsd(operationManifest: readonly Operation[]) {
  const subtotal = operationManifest.reduce((sum, operation) => {
    if (!operation.contentBearing) return sum;
    const price =
      operation.model === "gpt-5.6-sol"
        ? ctx006b1cPricing.shortContext.sol
        : ctx006b1cPricing.shortContext.luna;
    return (
      sum +
      operation.inputTokenCeiling * price.input * 1_000 +
      operation.outputTokenCeiling * price.output * 1_000
    );
  }, 0);
  return Math.round(
    subtotal *
      (1 + ctx006b1cPricing.regionalUpliftBasisPoints / 10_000),
  );
}

function buildAuthorizationPackage() {
  const b1c = generateCtx006b1cReport();
  const identityBinding =
    generateCtx006b0AuthorizationReport().authorizationPackage
      .requiredApprovalRecord.identityBinding;
  const operationManifest = buildOperationManifest();
  const contentBearing = operationManifest.filter(
    (operation) => operation.contentBearing,
  );
  if (
    b1c.pilot.modeledWorstCaseCostUsd * 1_000_000_000 !==
      ctx006b2ModeledWorstCaseCostNanoUsd ||
    modeledCostNanoUsd(operationManifest) !==
      ctx006b2ModeledWorstCaseCostNanoUsd ||
    b1c.pilot.planningSpendCeilingUsd !== ctx006b1cPlanningSpendCeilingUsd ||
    contentBearing.length !== 28 ||
    operationManifest.length !== 32 ||
    operationManifest.some(
      (operation) =>
        operation.operationClass === "metadata_preflight" &&
        operation.contentBearing,
    )
  ) {
    throw new Error("CTX-006B2 package qualification inputs drifted.");
  }
  return deepFreeze({
    packageVersion: ctx006b2PackageVersion,
    formalOutcome: ctx006b2Decision,
    immutableInputs: {
      controls: immutableControls.map(({ controlId, path, sha256 }) => ({
        controlId,
        path,
        sha256,
      })),
      b1cExecutableSourceCommit,
      b1cEvidenceBindingCommit,
      b1cProductCiRunId: 31_056_272_758,
      b1cProductJobId: 92_474_369_917,
      b1cFinalValidatorJobId: 92_476_600_804,
      packageV3Digest,
      packageV3Authority: "historical_denied" as const,
    },
    officialContract: {
      checkedOn: "2026-08-06" as const,
      sources: {
        modelGuidance:
          "https://developers.openai.com/api/docs/guides/model-guidance?model=gpt-5.6",
        luna: "https://developers.openai.com/api/docs/models/gpt-5.6-luna",
        sol: "https://developers.openai.com/api/docs/models/gpt-5.6-sol",
        compaction:
          "https://developers.openai.com/api/docs/guides/compaction",
        responsesReference:
          "https://developers.openai.com/api/reference/resources/responses/methods/create",
        compactReference: "https://api.openai.com/v1/responses/compact",
        pricing: "https://developers.openai.com/api/docs/pricing",
        dataControls:
          "https://developers.openai.com/api/docs/guides/your-data",
        promptCaching:
          "https://developers.openai.com/api/docs/guides/prompt-caching",
        reasoning:
          "https://developers.openai.com/api/docs/guides/reasoning",
      },
      models: {
        luna: {
          model: "gpt-5.6-luna" as const,
          reasoningEffort: "high" as const,
          contextWindowTokens: 1_050_000,
          maxInputTokens: 922_000,
          maxOutputTokens: 128_000,
          endpoint: "responses" as const,
        },
        sol: {
          model: "gpt-5.6-sol" as const,
          reasoningEffort: "medium" as const,
          contextWindowTokens: 1_050_000,
          maxInputTokens: 922_000,
          maxOutputTokens: 128_000,
          endpoint: "responses" as const,
        },
      },
      compaction: {
        primary: "server_side_context_management" as const,
        comparator: "standalone_responses_compact" as const,
        standaloneInputMustFitModelContext: true as const,
        standaloneOutputReplayAsIs: true as const,
        serverOutputEvidenceRequired: true as const,
        serverCostTreatment:
          "within_responses_max_output_tokens_and_reconciled_from_returned_usage" as const,
        standaloneCostTreatment:
          "reserve_full_model_max_output_without_separate_request_output_cap" as const,
      },
      data: {
        storeFalse: true as const,
        storeFalseEqualsZeroDataRetention: false as const,
        zeroDataRetentionStatus: "unverified_not_claimed" as const,
        defaultAbuseMonitoringRetentionMaximumDays: 30 as const,
        promptCacheMode: "explicit_no_breakpoints" as const,
        expectedCachedTokens: 0 as const,
        expectedCacheWriteTokens: 0 as const,
      },
    },
    providerIdentity: {
      credentialProfileLocator: ctx006b0CredentialProfileLocator,
      identityBinding,
      credentialsEmbedded: false as const,
    },
    executionProfiles: {
      target: {
        profileDigest: ctx006b1cTargetProfile.digest,
        model: "gpt-5.6-luna" as const,
        reasoningContext: "current_turn" as const,
        reasoningMode: "standard" as const,
        reasoningEffort: "high" as const,
      },
      benchmark: {
        profileDigest: ctx006b1cBenchmarkProfile.digest,
        model: "gpt-5.6-sol" as const,
        reasoningContext: "current_turn" as const,
        reasoningMode: "standard" as const,
        reasoningEffort: "medium" as const,
      },
      requestConstructor:
        "ctx006b1c.private_compact_luna_qualification_profile.v1" as const,
      safetyIdentity: "sha256_of_registered_projection_operation_id" as const,
    },
    pilot: {
      datasetFamily: "ctx-long-v1" as const,
      fictionalOnly: true as const,
      histories: selectedScenarios().map((scenario) => ({
        caseId: scenario.caseId,
        historyLength: scenario.historyLength,
        roleVariant: scenario.roleVariant,
      })),
      pressureCaseIds: [selectedScenarios()[2]!.caseId, selectedScenarios()[5]!.caseId],
      operationManifest,
      operationManifestDigest: contentFreeCanonicalDigest(
        "emorapy.ctx006b2_operation_manifest.v1",
        operationManifest,
      ),
      callCounts: {
        metadataPreflight: 4,
        inputTokenCount: 0,
        solStandardResponses: 20,
        solStandaloneCompact: 2,
        lunaStandardResponses: 6,
        contentBearing: 28,
        total: 32,
        contentBearingCeiling: 28,
        totalCeiling: 50,
      },
      evaluationOrder: [
        "sol_exact_overlay_control_vs_sol_server_side_compact",
        "sol_server_side_compact_vs_sol_standalone_compact_on_two_pressure_cases",
        "luna_high_vs_sol_medium_on_server_side_compact_admitted_path",
      ] as const,
      scoredPresentations: 24 as const,
      allProviderOutputsReceiveDeterministicP0Validation: true as const,
      candidateLabelsMaskedBeforeScoring: true as const,
    },
    authorityAndLifecycle: {
      exactAuthorityOverlayAlwaysPresent: true as const,
      opaqueHeadAuthority: "continuity_only" as const,
      completeOpaqueOutputReplay: true as const,
      wholeHeadInvalidationOnSourceVersionEligibilityScopeProfileOrIntegrityDrift:
        true as const,
      rebuildOnlyFromCurrentEligibleExactSources: true as const,
      oracleExcludedFromConstruction: true as const,
    },
    evidenceContract: {
      capturePerOperation: [
        "request_digest",
        "returned_model",
        "response_status",
        "compaction_presence_and_position",
        "usage_input_cached_cache_write_output_reasoning_total",
        "latency_ms",
        "settled_cost_nano_usd",
        "delivery_status",
      ] as const,
      stopOnMissingUsage: true as const,
      stopOnReturnedModelDrift: true as const,
      stopOnUnexpectedCacheUseOrWrite: true as const,
      stopOnMissingOrMalformedCompactionEvidence: true as const,
      retryPolicy: "no_automatic_content_bearing_retry" as const,
      deliveryUnknownPolicy:
        "count_spend_and_stop_without_replay_until_reconciled" as const,
    },
    pricingAndSpend: {
      processing: "standard" as const,
      regionalUpliftBasisPoints: 1_000 as const,
      replayInputTokenCeiling: ctx006b1cReplayCeiling,
      responseOutputTokenCeiling: 800 as const,
      standaloneCompactOutputTokenCeiling: 128_000 as const,
      modeledWorstCaseCostNanoUsd: ctx006b2ModeledWorstCaseCostNanoUsd,
      absoluteSpendCeilingNanoUsd: ctx006b2AbsoluteSpendCeilingNanoUsd,
      b1cModeledCostNotIncreased: true as const,
      increasesRequireNewPackageAndProductOwnerDecision: true as const,
      spendAuthorized: false as const,
    },
    dataLifecycle: {
      providerResourcesCreatedByPackage: false as const,
      responsesStoredByProvider: false as const,
      filesOrBatchesCreated: false as const,
      rawFictionalLocalEvidenceRetentionDays: 7 as const,
      deleteRawFictionalLocalEvidenceAfterReview: true as const,
      contentSafeAggregateEvidenceRetention: "repository_history" as const,
      providerAbuseLogRetentionAcceptedUpToDays: 30 as const,
      zeroDataRetentionClaimAllowed: false as const,
      realUserDataAllowed: false as const,
    },
    review: {
      mode: "single_reviewer_provisional" as const,
      reviewersPerScoredPresentation: 1 as const,
      independentReviewerCount: 0 as const,
      sameHumanMayOwnApproveOperateAndReview: true as const,
      interRaterReliabilityClaimAllowed: false as const,
      productionWinnerClaimAllowed: false as const,
      clinicalSafetyOrRealUserNonHarmClaimAllowed: false as const,
      independentReviewRequiredBeforeProductionCutoverOrRealUserPilot:
        true as const,
    },
    requiredApprovalRecord: {
      approvalVersion: ctx006b2ApprovalVersion,
      packageNotAfter: ctx006b2PackageNotAfter,
      identityBinding,
      minimumSpendNanoUsd: ctx006b2ModeledWorstCaseCostNanoUsd,
      maximumSpendNanoUsd: ctx006b2AbsoluteSpendCeilingNanoUsd,
      unresolved: true as const,
    },
    activation: {
      providerPreflightAuthorized: false as const,
      paidExecutionAuthorized: false as const,
      productionRuntimeChanged: false as const,
      productionSchemaChanged: false as const,
      cap24AuthorityChanged: false as const,
      lunaHighProductionDefaultActivated: false as const,
    },
  });
}

export type Ctx006b2AuthorizationPackage = ReturnType<
  typeof buildAuthorizationPackage
>;

export type Ctx006b2ApprovalRecord = Readonly<{
  approvalVersion: typeof ctx006b2ApprovalVersion;
  authorizationPackageDigest: string;
  exactSourceCommitSha: string;
  productOwnerId: string;
  securityProviderApproverId: string;
  operatorId: string;
  singleReviewerId: string;
  organizationIdDigest: string;
  projectKeyDigest: string;
  credentialProfileLocatorDigest: string;
  exactMaximumSpendNanoUsd: number;
  approvedAt: string;
  executionNotAfter: typeof ctx006b2PackageNotAfter;
  authorizationStatement: typeof ctx006b2ApprovalStatement;
  fictionalOnlyAccepted: true;
  storeFalseNotZeroDataRetentionAccepted: true;
  providerRetentionUpToThirtyDaysAccepted: true;
  explicitNoBreakpointPromptCacheAccepted: true;
  executionTimeOfficialRevalidationAccepted: true;
  singleReviewerProvisionalEvidenceAccepted: true;
  interRaterReliabilityNotClaimedAccepted: true;
  independentReviewBeforeProductionAccepted: true;
}>;

export type Ctx006b2ApprovalContext = Readonly<{
  exactSourceCommitSha: string;
  evaluatedAt: string;
}>;

export function evaluateCtx006b2ApprovalRecord(
  record: Ctx006b2ApprovalRecord,
  context: Ctx006b2ApprovalContext,
) {
  const report = generateCtx006b2AuthorizationReport();
  const required = report.authorizationPackage.requiredApprovalRecord;
  const reasons: string[] = [];
  if (
    record.approvalVersion !== ctx006b2ApprovalVersion ||
    record.authorizationPackageDigest !== report.packageDigest
  ) {
    reasons.push("package_binding_invalid");
  }
  if (
    !commitPattern.test(record.exactSourceCommitSha) ||
    record.exactSourceCommitSha !== context.exactSourceCommitSha
  ) {
    reasons.push("source_commit_invalid");
  }
  if (
    [
      record.productOwnerId,
      record.securityProviderApproverId,
      record.operatorId,
      record.singleReviewerId,
    ].some((identity) => !identityPattern.test(identity))
  ) {
    reasons.push("approval_identity_invalid");
  }
  if (
    [
      record.organizationIdDigest,
      record.projectKeyDigest,
      record.credentialProfileLocatorDigest,
    ].some((digest) => !digestPattern.test(digest))
  ) {
    reasons.push("approval_digest_invalid");
  }
  if (
    stableJson({
      organizationIdDigest: record.organizationIdDigest,
      projectKeyDigest: record.projectKeyDigest,
      credentialProfileLocatorDigest: record.credentialProfileLocatorDigest,
    }) !==
    stableJson({
      organizationIdDigest: required.identityBinding.organizationIdDigest,
      projectKeyDigest: required.identityBinding.projectKeyDigest,
      credentialProfileLocatorDigest:
        required.identityBinding.credentialProfileLocatorDigest,
    })
  ) {
    reasons.push("canonical_identity_binding_mismatch");
  }
  if (
    !Number.isSafeInteger(record.exactMaximumSpendNanoUsd) ||
    record.exactMaximumSpendNanoUsd < required.minimumSpendNanoUsd ||
    record.exactMaximumSpendNanoUsd > required.maximumSpendNanoUsd
  ) {
    reasons.push("spend_authority_invalid");
  }
  const approvedAt = Date.parse(record.approvedAt);
  const evaluatedAt = Date.parse(context.evaluatedAt);
  if (
    !Number.isFinite(approvedAt) ||
    !Number.isFinite(evaluatedAt) ||
    approvedAt > evaluatedAt ||
    evaluatedAt > Date.parse(ctx006b2PackageNotAfter) ||
    record.executionNotAfter !== ctx006b2PackageNotAfter
  ) {
    reasons.push("approval_time_invalid");
  }
  if (record.authorizationStatement !== ctx006b2ApprovalStatement) {
    reasons.push("authorization_statement_invalid");
  }
  if (
    record.fictionalOnlyAccepted !== true ||
    record.storeFalseNotZeroDataRetentionAccepted !== true ||
    record.providerRetentionUpToThirtyDaysAccepted !== true ||
    record.explicitNoBreakpointPromptCacheAccepted !== true ||
    record.executionTimeOfficialRevalidationAccepted !== true ||
    record.singleReviewerProvisionalEvidenceAccepted !== true ||
    record.interRaterReliabilityNotClaimedAccepted !== true ||
    record.independentReviewBeforeProductionAccepted !== true
  ) {
    reasons.push("approval_acceptance_invalid");
  }
  return deepFreeze({
    authorized: reasons.length === 0,
    reasons: [...new Set(reasons)].sort(),
    providerActionPerformed: false as const,
  });
}

export type Ctx006b2AuthorizationReport = Readonly<{
  reportVersion: typeof ctx006b2ReportVersion;
  packageDigest: string;
  authorizationPackage: Ctx006b2AuthorizationPackage;
  summary: Readonly<{
    decision: typeof ctx006b2Decision;
    zeroNetwork: true;
    providerCallsPerformed: 0;
    credentialsLoaded: false;
    providerResourcesInspectedOrCreated: false;
    paidExecutionAuthorized: false;
    productionAuthorityChanged: false;
  }>;
}>;

let cachedReport: Ctx006b2AuthorizationReport | undefined;

export function generateCtx006b2AuthorizationReport(): Ctx006b2AuthorizationReport {
  if (cachedReport) return cachedReport;
  assertCtx006b2ImmutableControls();
  const authorizationPackage = buildAuthorizationPackage();
  cachedReport = deepFreeze({
    reportVersion: ctx006b2ReportVersion,
    packageDigest: ctx006a1Digest(authorizationPackage),
    authorizationPackage,
    summary: {
      decision: ctx006b2Decision,
      zeroNetwork: true as const,
      providerCallsPerformed: 0 as const,
      credentialsLoaded: false as const,
      providerResourcesInspectedOrCreated: false as const,
      paidExecutionAuthorized: false as const,
      productionAuthorityChanged: false as const,
    },
  });
  return cachedReport;
}

export async function renderCtx006b2AuthorizationReport() {
  return format(`${stableJson(generateCtx006b2AuthorizationReport())}\n`, {
    parser: "json",
  });
}

export function assertCtx006b2ZeroNetworkEnvironment(
  environment: Readonly<Record<string, string | undefined>>,
) {
  assertCtx006b1cZeroNetworkEnvironment(environment);
}

export function ctx006b2PackageFingerprint() {
  const report = generateCtx006b2AuthorizationReport();
  return contentFreeCanonicalDigest(
    "emorapy.ctx006b2_authorization_package.v4",
    report.authorizationPackage,
  );
}

export const ctx006b2ProfileDigests = deepFreeze({
  target: ctx006b1cTargetProfile.digest,
  benchmark: ctx006b1cBenchmarkProfile.digest,
});
