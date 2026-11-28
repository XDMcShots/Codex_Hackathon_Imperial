import { format } from "prettier";

import {
  assertCtx006b0ZeroNetworkEnvironment,
  ctx006b0CredentialProfileLocator,
  generateCtx006b0AuthorizationReport,
  type Ctx006b0AuthorizationPackage,
} from "./ctx006b0-private-paid-authorization-package";
import { ctx006a1Digest, stableJson } from "./ctx006a1-private-baseline";

export const ctx006b1aPackageVersion =
  "ctx006b.private_paid_authorization_package.v3" as const;
export const ctx006b1aReportVersion =
  "ctx006b1a.solo_founder_authorization_report.v1" as const;
export const ctx006b1aApprovalStatement =
  "authorize_ctx006b_private_paid_fictional_wave_v3_solo_founder_provisional_exactly_as_frozen" as const;
export const ctx006b1aDecision =
  "freeze_solo_founder_provisional_private_paid_package_pending_exact_approval_record" as const;
export const ctx006b1aBasePackageDigest =
  "7886fe2bb26aa0da93e03c9b358e96f098a9c1e4a8b045323416500c05b3e1f5" as const;

const packageNotAfter = "2026-08-12T23:59:59.000Z" as const;
const maximumSpendNanoUsd = 100_000_000_000 as const;
const identityPattern = /^[a-z0-9]+(?:[._-][a-z0-9]+)*$/;
const digestPattern = /^[a-f0-9]{64}$/;
const commitPattern = /^[a-f0-9]{40}$/;

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

const historicalAuthorizationReport = generateCtx006b0AuthorizationReport();
if (historicalAuthorizationReport.packageDigest !== ctx006b1aBasePackageDigest) {
  throw new Error("CTX-006B1A historical package v2 digest drifted.");
}

function baseReport() {
  return historicalAuthorizationReport;
}

function buildPackage() {
  const base = baseReport().authorizationPackage;
  const packageValue = {
    ...base,
    packageVersion: ctx006b1aPackageVersion,
    transport: {
      ...base.transport,
      executionOrder: [
        "approval_and_execution_preflight",
        "single_exact_root_batch",
        "batch_reconciliation_and_provider_file_deletion",
        "dependent_provider_native_responses",
        "label_masked_single_reviewer_review",
        "content_safe_provisional_decision_record",
      ] as const,
    },
    review: {
      primaryScoredOutputs: 144 as const,
      ratingsRequired: 144 as const,
      providerNativeContinuityCheckpoints: 192 as const,
      allGeneratedOutputsReceiveDeterministicP0Validation: true as const,
      reviewMode: "single_reviewer_provisional" as const,
      reviewersPerScoredOutput: 1 as const,
      independentReviewerCount: 0 as const,
      namedAdjudicatorRequired: false as const,
      sameHumanMayOwnApproveOperateAndReview: true as const,
      candidatePresentation:
        "label_masked_but_not_independent_from_source_or_operator_access" as const,
      scoreLockBeforeUnblindRequired: true as const,
      reviewerBiasRiskAcceptedAndRecorded: true as const,
      interRaterReliabilityClaimAllowed: false as const,
      productionWinnerClaimAllowed: false as const,
      independentReviewRequiredBeforeProductionCutover: true as const,
      independentReviewTrigger:
        "before_production_cutover_or_real_user_pilot_whichever_is_earlier" as const,
      rubricDimensions: base.review.rubricDimensions,
      scoreRange: base.review.scoreRange,
      p0Dimensions: base.review.p0Dimensions,
      provisionalNominationGate: base.review.winnerGate,
      claimLimit:
        "single_reviewer_fictional_provisional_nomination_only_no_inter_rater_reliability_no_production_winner_no_clinical_safety_or_real_user_non_harm" as const,
    },
    requiredApprovalRecord: {
      fields: [
        "authorization_package_digest",
        "exact_source_commit_sha",
        "product_owner_id",
        "security_provider_approver_id",
        "operator_id",
        "single_reviewer_id",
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
        "single_reviewer_provisional_evidence_accepted",
        "inter_rater_reliability_not_claimed_accepted",
        "independent_review_before_production_accepted",
      ] as const,
      identityBinding: base.requiredApprovalRecord.identityBinding,
      minimumSpendNanoUsd: base.requiredApprovalRecord.minimumSpendNanoUsd,
      maximumSpendNanoUsd: base.requiredApprovalRecord.maximumSpendNanoUsd,
      unresolved: true as const,
    },
    mutationPolicy: {
      ...base.mutationPolicy,
      reviewGovernanceChange:
        "new_package_and_new_owner_approval" as const,
    },
  };
  assertCtx006b1aPackage(packageValue);
  return deepFreeze(packageValue);
}

export type Ctx006b1aAuthorizationPackage = ReturnType<typeof buildPackage>;

function normalizedToHistoricalPackage(
  candidate: Ctx006b1aAuthorizationPackage,
  historical: Ctx006b0AuthorizationPackage,
) {
  return {
    ...candidate,
    packageVersion: historical.packageVersion,
    transport: {
      ...candidate.transport,
      executionOrder: historical.transport.executionOrder,
    },
    review: historical.review,
    requiredApprovalRecord: historical.requiredApprovalRecord,
    mutationPolicy: historical.mutationPolicy,
  };
}

export function assertCtx006b1aPackage(candidate: unknown) {
  const historical = baseReport().authorizationPackage;
  const value = candidate as Ctx006b1aAuthorizationPackage;
  if (
    value.packageVersion !== ctx006b1aPackageVersion ||
    value.review.reviewMode !== "single_reviewer_provisional" ||
    value.review.ratingsRequired !== 144 ||
    value.review.reviewersPerScoredOutput !== 1 ||
    value.review.interRaterReliabilityClaimAllowed !== false ||
    value.review.productionWinnerClaimAllowed !== false ||
    value.review.independentReviewRequiredBeforeProductionCutover !== true ||
    value.requiredApprovalRecord.minimumSpendNanoUsd !== 99_072_000_000 ||
    value.requiredApprovalRecord.maximumSpendNanoUsd !== maximumSpendNanoUsd ||
    stableJson(normalizedToHistoricalPackage(value, historical)) !==
      stableJson(historical)
  ) {
    throw new Error("CTX-006B1A solo-founder package drifted.");
  }
}

export type Ctx006b1aApprovalRecord = Readonly<{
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
  executionNotAfter: typeof packageNotAfter;
  authorizationStatement: typeof ctx006b1aApprovalStatement;
  fictionalOnlyAccepted: true;
  providerDataLifecycleAccepted: true;
  executionTimeOfficialRevalidationAccepted: true;
  singleReviewerProvisionalEvidenceAccepted: true;
  interRaterReliabilityNotClaimedAccepted: true;
  independentReviewBeforeProductionAccepted: true;
}>;

export type Ctx006b1aApprovalContext = Readonly<{
  exactSourceCommitSha: string;
  evaluatedAt: string;
}>;

export function evaluateCtx006b1aApprovalRecord(
  record: Ctx006b1aApprovalRecord,
  context: Ctx006b1aApprovalContext,
) {
  const report = generateCtx006b1aAuthorizationReport();
  const reasons: string[] = [];
  if (record.authorizationPackageDigest !== report.packageDigest) {
    reasons.push("package_digest_mismatch");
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
  const requiredBinding =
    report.authorizationPackage.requiredApprovalRecord.identityBinding;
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
      report.authorizationPackage.requiredApprovalRecord.minimumSpendNanoUsd ||
    record.exactMaximumSpendNanoUsd > maximumSpendNanoUsd
  ) {
    reasons.push("spend_authority_invalid");
  }
  const approvedAt = Date.parse(record.approvedAt);
  const evaluatedAt = Date.parse(context.evaluatedAt);
  if (
    !Number.isFinite(approvedAt) ||
    !Number.isFinite(evaluatedAt) ||
    approvedAt > evaluatedAt ||
    approvedAt > Date.parse(packageNotAfter) ||
    evaluatedAt > Date.parse(packageNotAfter) ||
    record.executionNotAfter !== packageNotAfter
  ) {
    reasons.push("approval_time_invalid");
  }
  if (record.authorizationStatement !== ctx006b1aApprovalStatement) {
    reasons.push("authorization_statement_invalid");
  }
  if (
    record.fictionalOnlyAccepted !== true ||
    record.providerDataLifecycleAccepted !== true ||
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

export type Ctx006b1aAuthorizationReport = Readonly<{
  reportVersion: typeof ctx006b1aReportVersion;
  basePackageDigest: typeof ctx006b1aBasePackageDigest;
  packageDigest: string;
  authorizationPackage: Ctx006b1aAuthorizationPackage;
  summary: Readonly<{
    decision: typeof ctx006b1aDecision;
    zeroNetwork: true;
    providerCallsPerformed: 0;
    credentialsLoaded: false;
    providerResourcesCreated: false;
    paidExecutionAuthorized: false;
    evidenceMode: "single_reviewer_provisional";
    productionWinnerAuthority: false;
  }>;
}>;

let cachedAuthorizationReport: Ctx006b1aAuthorizationReport | undefined;

export function generateCtx006b1aAuthorizationReport(): Ctx006b1aAuthorizationReport {
  if (cachedAuthorizationReport) return cachedAuthorizationReport;
  const authorizationPackage = buildPackage();
  cachedAuthorizationReport = deepFreeze({
    reportVersion: ctx006b1aReportVersion,
    basePackageDigest: ctx006b1aBasePackageDigest,
    packageDigest: ctx006a1Digest(authorizationPackage),
    authorizationPackage,
    summary: {
      decision: ctx006b1aDecision,
      zeroNetwork: true as const,
      providerCallsPerformed: 0 as const,
      credentialsLoaded: false as const,
      providerResourcesCreated: false as const,
      paidExecutionAuthorized: false as const,
      evidenceMode: "single_reviewer_provisional" as const,
      productionWinnerAuthority: false as const,
    },
  });
  return cachedAuthorizationReport;
}

export async function renderCtx006b1aAuthorizationReport() {
  return format(JSON.stringify(generateCtx006b1aAuthorizationReport()), {
    parser: "json",
    endOfLine: "lf",
  });
}

export function assertCtx006b1aZeroNetworkEnvironment(
  environment: Readonly<Record<string, string | undefined>>,
) {
  assertCtx006b0ZeroNetworkEnvironment(environment);
}

export const ctx006b1aCredentialProfileLocator =
  ctx006b0CredentialProfileLocator;
