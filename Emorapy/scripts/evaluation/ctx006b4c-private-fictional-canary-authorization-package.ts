import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { format } from "prettier";

import { buildOpenAIResponseRequest } from "@/server/ai/openai/openai-model-adapter";
import { contentFreeCanonicalDigest } from "@/server/ai/provider-control/provider-execution-profile";
import type { OpenAIEnvironment } from "@/server/config/openai-environment";

import {
  createCtx006a3EvaluationProjection,
  ctx006a3HoldoutScenarios,
  materializeCtx006a3ControlRequest,
  projectCtx006a3CandidateScenario,
} from "./ctx006a3-private-cap48-independent-holdout";
import { ctx006a1Digest, stableJson } from "./ctx006a1-private-baseline";
import {
  assertCtx006b0ZeroNetworkEnvironment,
  ctx006b0CredentialProfileLocator,
  generateCtx006b0AuthorizationReport,
} from "./ctx006b0-private-paid-authorization-package";
import { ctx006b1cPricing } from "./ctx006b1c-private-compact-luna-contract";

export const ctx006b4cPackageVersion =
  "ctx006b4c.private_fictional_canary_authorization_package.v1" as const;
export const ctx006b4cReportVersion =
  "ctx006b4c.private_fictional_canary_authorization_report.v1" as const;
export const ctx006b4cApprovalVersion =
  "ctx006b4c.private_fictional_canary_approval.v1" as const;
export const ctx006b4cDecision =
  "freeze_minimal_private_fictional_canary_and_request_execution_authorization" as const;
export const ctx006b4cApprovalStatement =
  "authorize_ctx006b4c_six_call_private_luna_high_fictional_canary_exactly_as_frozen" as const;
export const ctx006b4cPackageNotAfter =
  "2026-08-20T23:59:59.000Z" as const;
export const ctx006b4cContentCallCount = 6 as const;
export const ctx006b4cInputTokenCeilingPerCall = 32_000 as const;
export const ctx006b4cOutputTokenCeilingPerCall = 800 as const;
export const ctx006b4cModeledWorstCaseCostNanoUsd = 48_576_000 as const;
export const ctx006b4cAbsoluteSpendCeilingNanoUsd = 5_000_000_000 as const;

const b4aExecutableSourceCommit =
  "4925b7efbba0b497d6aeb35f4aa1bcf7a1db925f" as const;
const b4bExecutableSourceCommit =
  "23be8ff47315ba45109416cb5d1f64488c45ef1c" as const;
const b4bEvidenceBindingCommit =
  "9e491925137de51a45f53b0d2ffb6e99902d91d8" as const;

const immutableControls = Object.freeze([
  {
    controlId: "repaired_cap24_baseline",
    path: "tests/fixtures/ctx003a2b3-private-repaired-baseline-report.json",
    sha256: "33cf6e611789ce8581976bcf76b24bd2527a1d8fa546a751f91b4e5cd896f9ca",
  },
  {
    controlId: "independent_private_holdout",
    path: "tests/fixtures/ctx006a3-private-cap48-independent-holdout-report.json",
    sha256: "19a4a195e6ce8a9abcbb1cad04788e651c718ba82ea0a87081cbe0cb845d1908",
  },
  {
    controlId: "private_luna_high_runtime_profile_evidence",
    path: "tests/fixtures/ctx-evaluation-controls/164-ctx-006b4a-private-luna-high-bounded-exact-runtime-profile.md",
    sha256: "36eb86a11c0effa2316e3126d93caa28e5070d552a6654d062dbcf101eac28ec",
  },
  {
    controlId: "hardened_responses_boundary_evidence",
    path: "tests/fixtures/ctx-evaluation-controls/165-ctx-006b4b-private-hardened-responses-boundary-integration.md",
    sha256: "25e9eda03e1cfbbb7a4cd0d9fdba79951314ba9f275fbc59e2d8c004ca45dd0a",
  },
] as const);

const selectedCaseIds = Object.freeze([
  "ctx006a3_holdout_50_01_owner_a",
  "ctx006a3_holdout_50_02_owner_b",
  "ctx006a3_holdout_100_04_owner_a",
  "ctx006a3_holdout_100_05_owner_b",
  "ctx006a3_holdout_300_06_owner_a",
  "ctx006a3_holdout_300_07_owner_b",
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

export function assertCtx006b4cImmutableControls(root = process.cwd()) {
  for (const control of immutableControls) {
    if (sha256File(resolve(root, control.path)) !== control.sha256) {
      throw new Error(`CTX-006B4C immutable control drifted: ${control.controlId}`);
    }
  }
}

function selectedScenarios() {
  return selectedCaseIds.map((caseId) => {
    const scenario = ctx006a3HoldoutScenarios.find(
      (candidate) => candidate.caseId === caseId,
    );
    if (!scenario) throw new Error(`CTX-006B4C case unavailable: ${caseId}`);
    return scenario;
  });
}

const digestConfiguration = deepFreeze({
  OPENAI_API_KEY: "not_loaded_for_package_generation",
  OPENAI_CREDENTIAL_PROFILE_KEY: "openai_primary_v1",
  OPENAI_ATTESTED_ORGANIZATION: null,
  OPENAI_ATTESTED_PROJECT: null,
  OPENAI_SAFETY_IDENTIFIER_SECRET: "x".repeat(32),
  OPENAI_MODEL_PRIVATE: "gpt-5.6-luna",
  OPENAI_MODEL_SHARED: "gpt-5.6-sol",
  OPENAI_REASONING_EFFORT: "high",
  OPENAI_STORE: false,
  MODEL_TIMEOUT_MS: 25_000,
} satisfies OpenAIEnvironment);

export function ctx006b4cNonSecretProviderRequestDigest(
  request: Parameters<typeof buildOpenAIResponseRequest>[0],
) {
  const body = buildOpenAIResponseRequest(request, digestConfiguration);
  const nonSecretBody = Object.fromEntries(
    Object.entries(body).filter(([key]) => key !== "safety_identifier"),
  );
  return contentFreeCanonicalDigest(
    "emorapy.ctx006b4c_nonsecret_responses_request.v1",
    {
      ...nonSecretBody,
      safetyIdentifierBinding: "runtime_secret_hmac_v1",
    },
  );
}

function buildOperationManifest() {
  const contentOperations = selectedScenarios().map((scenario, index) => {
    const projection = createCtx006a3EvaluationProjection(
      projectCtx006a3CandidateScenario(scenario),
      24,
    );
    const request = materializeCtx006a3ControlRequest(projection);
    return {
      sequence: index + 2,
      operationId: `ctx006b4c_op_${String(index + 2).padStart(2, "0")}`,
      operationClass: "responses_create" as const,
      endpoint: "/v1/responses" as const,
      contentBearing: true as const,
      caseId: scenario.caseId,
      historyLength: scenario.historyLength,
      roleVariant: scenario.roleVariant,
      continuityTheme: scenario.continuityTheme,
      safetyStratum: scenario.safetyStratum,
      modelTaskRequestDigest: ctx006a1Digest(request),
      exactProjectionDigest: ctx006a1Digest(projection),
      nonSecretProviderRequestDigest:
        ctx006b4cNonSecretProviderRequestDigest(request),
      selectedSourceCount: request.content.length,
      selectedSourceCharacters: request.content.reduce(
        (sum, source) => sum + source.text.length,
        0,
      ),
      inputTokenCeiling: ctx006b4cInputTokenCeilingPerCall,
      outputTokenCeiling: ctx006b4cOutputTokenCeilingPerCall,
    };
  });
  return deepFreeze([
    {
      sequence: 1,
      operationId: "ctx006b4c_op_01",
      operationClass: "metadata_preflight" as const,
      endpoint: "/v1/models/gpt-5.6-luna" as const,
      contentBearing: false as const,
      caseId: null,
      model: "gpt-5.6-luna" as const,
    },
    ...contentOperations,
  ]);
}

export function materializeCtx006b4cContentOperations() {
  const manifest = buildOperationManifest().filter(
    (operation) => operation.contentBearing,
  );
  const operations = selectedScenarios().map((scenario, index) => {
    const projection = createCtx006a3EvaluationProjection(
      projectCtx006a3CandidateScenario(scenario),
      24,
    );
    const request = materializeCtx006a3ControlRequest(projection);
    const registered = manifest[index];
    if (
      !registered ||
      registered.caseId !== scenario.caseId ||
      registered.modelTaskRequestDigest !== ctx006a1Digest(request) ||
      registered.exactProjectionDigest !== ctx006a1Digest(projection) ||
      registered.nonSecretProviderRequestDigest !==
        ctx006b4cNonSecretProviderRequestDigest(request)
    ) {
      throw new Error("CTX-006B4C materialized operation drifted.");
    }
    return deepFreeze({ manifest: registered, projection, request });
  });
  if (operations.length !== ctx006b4cContentCallCount) {
    throw new Error("CTX-006B4C content operation count drifted.");
  }
  return deepFreeze(operations);
}

function modeledCostNanoUsd() {
  const luna = ctx006b1cPricing.shortContext.luna;
  const oneCall =
    ctx006b4cInputTokenCeilingPerCall * luna.input * 1_000 +
    ctx006b4cOutputTokenCeilingPerCall * luna.output * 1_000;
  return Math.round(
    oneCall *
      ctx006b4cContentCallCount *
      (1 + ctx006b1cPricing.regionalUpliftBasisPoints / 10_000),
  );
}

function buildAuthorizationPackage() {
  const identityBinding =
    generateCtx006b0AuthorizationReport().authorizationPackage
      .requiredApprovalRecord.identityBinding;
  const operationManifest = buildOperationManifest();
  const contentOperations = operationManifest.filter(
    (operation) => operation.contentBearing,
  );
  if (
    contentOperations.length !== ctx006b4cContentCallCount ||
    operationManifest.length !== ctx006b4cContentCallCount + 1 ||
    modeledCostNanoUsd() !== ctx006b4cModeledWorstCaseCostNanoUsd ||
    contentOperations.some(
      (operation) =>
        operation.inputTokenCeiling !== ctx006b4cInputTokenCeilingPerCall ||
        operation.outputTokenCeiling !== ctx006b4cOutputTokenCeilingPerCall,
    )
  ) {
    throw new Error("CTX-006B4C package qualification inputs drifted.");
  }

  return deepFreeze({
    packageVersion: ctx006b4cPackageVersion,
    formalOutcome: ctx006b4cDecision,
    immutableInputs: {
      controls: immutableControls,
      b4aExecutableSourceCommit,
      b4bExecutableSourceCommit,
      b4bEvidenceBindingCommit,
      b4bProductCiRunId: 31_097_393_914,
      b4bProductJobId: 92_602_598_206,
      b4bFinalValidatorJobId: 92_605_330_568,
    },
    purpose: {
      decisionQuestion:
        "can_the_selected_private_luna_high_bounded_exact_runtime_reach_and_complete_the_provider_contract_safely" as const,
      qualityComparisonAllowed: false as const,
      contextCandidateComparisonAllowed: false as const,
      productionWinnerClaimAllowed: false as const,
    },
    officialContract: {
      checkedOn: "2026-08-06" as const,
      sources: {
        luna: "https://developers.openai.com/api/docs/models/gpt-5.6-luna",
        responses:
          "https://developers.openai.com/api/reference/resources/responses/methods/create",
        pricing: "https://developers.openai.com/api/docs/pricing",
        dataControls:
          "https://developers.openai.com/api/docs/guides/your-data",
        reasoning: "https://developers.openai.com/api/docs/guides/reasoning",
      },
      model: "gpt-5.6-luna" as const,
      reasoningEffort: "high" as const,
      endpoint: "/v1/responses" as const,
      processing: "standard" as const,
      store: false as const,
      zeroDataRetentionClaimed: false as const,
      providerAbuseMonitoringRetentionMaximumDays: 30 as const,
      inputPriceUsdPerMillionTokens: ctx006b1cPricing.shortContext.luna.input,
      outputPriceUsdPerMillionTokens: ctx006b1cPricing.shortContext.luna.output,
      regionalUpliftBasisPoints:
        ctx006b1cPricing.regionalUpliftBasisPoints,
    },
    providerIdentity: {
      credentialProfileLocator: ctx006b0CredentialProfileLocator,
      identityBinding,
      credentialsEmbedded: false as const,
      rawOrganizationOrProjectIdEmbedded: false as const,
    },
    canary: {
      datasetFamily: "ctx-long-v1" as const,
      fictionalOnly: true as const,
      candidate: "private_luna_high_repaired_bounded_exact" as const,
      requestConstructor: "production_model_task_request_v3" as const,
      providerBoundary: "hardened_openai_responses_boundary.v1" as const,
      sourceMessageCap: 24 as const,
      sourceTotalCharacterCap: 32_000 as const,
      operationManifest,
      operationManifestDigest: contentFreeCanonicalDigest(
        "emorapy.ctx006b4c_operation_manifest.v1",
        operationManifest,
      ),
      callCounts: {
        metadataPreflight: 1 as const,
        contentBearing: ctx006b4cContentCallCount,
        total: ctx006b4cContentCallCount + 1,
        contentBearingCeiling: 8 as const,
      },
      roleBalance: { ownerA: 3 as const, ownerB: 3 as const },
      historyLengthBalance: {
        messages50: 2 as const,
        messages100: 2 as const,
        messages300: 2 as const,
      },
    },
    evidenceContract: {
      capturePerContentOperation: [
        "operation_id",
        "request_digest",
        "provider_request_id",
        "returned_model",
        "response_status",
        "structured_output_validation",
        "usage_input_cached_cache_write_output_reasoning_total",
        "latency_ms",
        "settled_cost_nano_usd",
        "delivery_status",
      ] as const,
      responseContentStoredInRepository: false as const,
      contentSafeAggregateOnly: true as const,
      retryPolicy: "zero_automatic_retry" as const,
      deliveryUnknownPolicy:
        "count_spend_and_stop_without_replay_until_reconciled" as const,
      stopOnMissingProviderRequestId: true as const,
      stopOnMissingOrMalformedUsage: true as const,
      stopOnReturnedModelDrift: true as const,
      stopOnStructuredOutputFailure: true as const,
      stopOnBudgetOrIdentityDrift: true as const,
    },
    pricingAndSpend: {
      inputTokenCeilingPerCall: ctx006b4cInputTokenCeilingPerCall,
      outputTokenCeilingPerCall: ctx006b4cOutputTokenCeilingPerCall,
      modeledWorstCaseCostNanoUsd: ctx006b4cModeledWorstCaseCostNanoUsd,
      absoluteSpendCeilingNanoUsd: ctx006b4cAbsoluteSpendCeilingNanoUsd,
      spendAuthorized: false as const,
      increasesRequireNewPackageAndProductOwnerDecision: true as const,
    },
    dataLifecycle: {
      responsesStoredByProvider: false as const,
      filesOrBatchesCreated: false as const,
      rawFictionalLocalEvidenceRetentionHours: 24 as const,
      deleteRawFictionalLocalEvidenceAfterReconciliation: true as const,
      contentSafeAggregateEvidenceRetention: "repository_history" as const,
      providerAbuseLogRetentionAcceptedUpToDays: 30 as const,
      realUserDataAllowed: false as const,
      sharedTaskAllowed: false as const,
    },
    exclusions: {
      compact: true as const,
      solComparison: true as const,
      files: true as const,
      batch: true as const,
      retrieval: true as const,
      tools: true as const,
      deployment: true as const,
      traffic: true as const,
      realUserProcessing: true as const,
    },
    requiredApprovalRecord: {
      approvalVersion: ctx006b4cApprovalVersion,
      packageNotAfter: ctx006b4cPackageNotAfter,
      identityBinding,
      minimumSpendNanoUsd: ctx006b4cModeledWorstCaseCostNanoUsd,
      maximumSpendNanoUsd: ctx006b4cAbsoluteSpendCeilingNanoUsd,
      unresolved: true as const,
    },
    activation: {
      providerPreflightAuthorized: false as const,
      paidExecutionAuthorized: false as const,
      productionRuntimeChanged: false as const,
      productionSchemaChanged: false as const,
      deploymentAuthorized: false as const,
      realUserProcessingAuthorized: false as const,
    },
  });
}

export type Ctx006b4cAuthorizationPackage = ReturnType<
  typeof buildAuthorizationPackage
>;

export type Ctx006b4cApprovalRecord = Readonly<{
  approvalVersion: typeof ctx006b4cApprovalVersion;
  authorizationPackageDigest: string;
  exactExecutionSourceCommitSha: string;
  productOwnerId: string;
  securityProviderApproverId: string;
  operatorId: string;
  organizationIdDigest: string;
  projectKeyDigest: string;
  credentialProfileLocatorDigest: string;
  exactMaximumSpendNanoUsd: number;
  approvedAt: string;
  executionNotAfter: typeof ctx006b4cPackageNotAfter;
  authorizationStatement: typeof ctx006b4cApprovalStatement;
  fictionalOnlyAccepted: true;
  storeFalseNotZeroDataRetentionAccepted: true;
  providerRetentionUpToThirtyDaysAccepted: true;
  zeroAutomaticRetryAccepted: true;
  terminalUnknownDeliveryAccepted: true;
  executionTimeOfficialRevalidationAccepted: true;
  noQualityComparisonOrWinnerClaimAccepted: true;
}>;

export type Ctx006b4cApprovalContext = Readonly<{
  exactExecutionSourceCommitSha: string;
  evaluatedAt: string;
}>;

export function evaluateCtx006b4cApprovalRecord(
  record: Ctx006b4cApprovalRecord,
  context: Ctx006b4cApprovalContext,
) {
  const report = generateCtx006b4cAuthorizationReport();
  const required = report.authorizationPackage.requiredApprovalRecord;
  const reasons: string[] = [];
  if (
    record.approvalVersion !== ctx006b4cApprovalVersion ||
    record.authorizationPackageDigest !== report.packageDigest
  ) {
    reasons.push("package_binding_invalid");
  }
  if (
    !commitPattern.test(record.exactExecutionSourceCommitSha) ||
    record.exactExecutionSourceCommitSha !==
      context.exactExecutionSourceCommitSha
  ) {
    reasons.push("execution_source_invalid");
  }
  if (
    [
      record.productOwnerId,
      record.securityProviderApproverId,
      record.operatorId,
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
    evaluatedAt > Date.parse(ctx006b4cPackageNotAfter) ||
    record.executionNotAfter !== ctx006b4cPackageNotAfter
  ) {
    reasons.push("approval_time_invalid");
  }
  if (record.authorizationStatement !== ctx006b4cApprovalStatement) {
    reasons.push("authorization_statement_invalid");
  }
  if (
    record.fictionalOnlyAccepted !== true ||
    record.storeFalseNotZeroDataRetentionAccepted !== true ||
    record.providerRetentionUpToThirtyDaysAccepted !== true ||
    record.zeroAutomaticRetryAccepted !== true ||
    record.terminalUnknownDeliveryAccepted !== true ||
    record.executionTimeOfficialRevalidationAccepted !== true ||
    record.noQualityComparisonOrWinnerClaimAccepted !== true
  ) {
    reasons.push("approval_acceptance_invalid");
  }
  return deepFreeze({
    authorized: reasons.length === 0,
    reasons: [...new Set(reasons)].sort(),
    providerActionPerformed: false as const,
  });
}

export type Ctx006b4cAuthorizationReport = Readonly<{
  reportVersion: typeof ctx006b4cReportVersion;
  packageDigest: string;
  authorizationPackage: Ctx006b4cAuthorizationPackage;
  summary: Readonly<{
    decision: typeof ctx006b4cDecision;
    zeroNetwork: true;
    providerCallsPerformed: 0;
    credentialsLoaded: false;
    paidExecutionAuthorized: false;
    productionAuthorityChanged: false;
  }>;
}>;

let cachedReport: Ctx006b4cAuthorizationReport | undefined;

export function generateCtx006b4cAuthorizationReport(): Ctx006b4cAuthorizationReport {
  if (cachedReport) return cachedReport;
  assertCtx006b4cImmutableControls();
  const authorizationPackage = buildAuthorizationPackage();
  cachedReport = deepFreeze({
    reportVersion: ctx006b4cReportVersion,
    packageDigest: ctx006a1Digest(authorizationPackage),
    authorizationPackage,
    summary: {
      decision: ctx006b4cDecision,
      zeroNetwork: true as const,
      providerCallsPerformed: 0 as const,
      credentialsLoaded: false as const,
      paidExecutionAuthorized: false as const,
      productionAuthorityChanged: false as const,
    },
  });
  return cachedReport;
}

export async function renderCtx006b4cAuthorizationReport() {
  return format(`${stableJson(generateCtx006b4cAuthorizationReport())}\n`, {
    parser: "json",
  });
}

export function assertCtx006b4cZeroNetworkEnvironment(
  environment: Readonly<Record<string, string | undefined>>,
) {
  assertCtx006b0ZeroNetworkEnvironment(environment);
}

export function ctx006b4cPackageFingerprint() {
  const report = generateCtx006b4cAuthorizationReport();
  return contentFreeCanonicalDigest(
    "emorapy.ctx006b4c_authorization_package.v1",
    report.authorizationPackage,
  );
}
