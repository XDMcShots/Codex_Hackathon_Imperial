import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it, vi } from "vitest";

import { deriveCanonicalOpenAIProviderIdentityBinding } from "@/server/ai/openai/openai-provider-identity-binding";

import {
  assertCtx006b0AuthorizationPackage,
  assertCtx006b0ImmutableControls,
  assertCtx006b0ZeroNetworkEnvironment,
  ctx006b0ApprovalStatement,
  evaluateCtx006b0ApprovalRecord,
  generateCtx006b0AuthorizationReport,
  renderCtx006b0AuthorizationReport,
  ctx006b0CredentialProfileLocator,
  type Ctx006b0ApprovalRecord,
  type Ctx006b0ApprovalEvaluationContext,
  type Ctx006b0AuthorizationPackage,
  type Ctx006b0AuthorizationReport,
} from "../../scripts/evaluation/ctx006b0-private-paid-authorization-package";
import { ctx006a1Digest } from "../../scripts/evaluation/ctx006a1-private-baseline";

const reportPath = resolve(
  process.cwd(),
  "tests/fixtures/ctx006b0-private-paid-authorization-package-report.json",
);

const syntheticApprovalIdentity = {
  organizationId: "org_synthetic_approval",
  projectId: "proj_synthetic_approval",
  credentialProfileLocator:
    "macos-keychain://login/emorapy.openai.synthetic_approval.v1?account=synthetic_project",
} as const;

function syntheticAuthorizationReport(): Ctx006b0AuthorizationReport {
  const report = generateCtx006b0AuthorizationReport();
  const authorizationPackage = {
    ...report.authorizationPackage,
    requiredApprovalRecord: {
      ...report.authorizationPackage.requiredApprovalRecord,
      identityBinding: deriveCanonicalOpenAIProviderIdentityBinding(
        syntheticApprovalIdentity,
      ),
    },
  } as unknown as Ctx006b0AuthorizationPackage;
  return {
    ...report,
    packageDigest: ctx006a1Digest(authorizationPackage),
    authorizationPackage,
  } as unknown as Ctx006b0AuthorizationReport;
}

function approvalRecord(
  report = syntheticAuthorizationReport(),
): Ctx006b0ApprovalRecord {
  const binding =
    report.authorizationPackage.requiredApprovalRecord.identityBinding;
  return {
    authorizationPackageDigest: report.packageDigest,
    exactSourceCommitSha: "a".repeat(40),
    productOwnerId: "owner",
    securityProviderApproverId: "security",
    operatorId: "operator",
    reviewerAId: "reviewer_a",
    reviewerBId: "reviewer_b",
    adjudicatorId: "adjudicator",
    organizationIdDigest: binding.organizationIdDigest,
    projectKeyDigest: binding.projectKeyDigest,
    credentialProfileLocatorDigest: binding.credentialProfileLocatorDigest,
    exactMaximumSpendNanoUsd:
      report.authorizationPackage.requiredApprovalRecord.minimumSpendNanoUsd,
    approvedAt: "2026-08-05T12:00:00.000Z",
    executionNotAfter: "2026-08-12T23:59:59.000Z",
    authorizationStatement: ctx006b0ApprovalStatement,
    fictionalOnlyAccepted: true,
    providerDataLifecycleAccepted: true,
    executionTimeOfficialRevalidationAccepted: true,
  };
}

function approvalContext(
  record = approvalRecord(),
): Ctx006b0ApprovalEvaluationContext {
  return {
    exactSourceCommitSha: record.exactSourceCommitSha,
    ...syntheticApprovalIdentity,
    evaluatedAt: "2026-08-05T12:01:00.000Z",
  };
}

describe("CTX-006B0 immutable paid-fictional authorization package", () => {
  it("[EMO-CTX-EVAL-011] freezes the existing holdout and three-candidate identity", () => {
    const report = generateCtx006b0AuthorizationReport();
    expect(report.authorizationPackage.dataset).toMatchObject({
      family: "ctx-long-v1",
      baseHistoryCount: 24,
      evaluatedHistoryCount: 48,
      historyLengths: { "50": 16, "100": 16, "300": 16 },
      roleVariants: ["owner_a", "owner_b"],
      mutationAuthorized: false,
      oracleAvailableToCandidateConstruction: false,
      realUserDataAllowed: false,
    });
    expect(report.authorizationPackage.controls.candidateIds).toEqual([
      "repaired_exact_cap24_control",
      "admitted_exact_cap48",
      "provider_native_item_transport",
    ]);
    expect(
      report.authorizationPackage.controls.rejectedCandidateDisposition,
    ).toBe("reject_compact_before_ctx006b_as_unproven_scope");
  });

  it("[EMO-CTX-EVAL-012] bounds one Batch and the dependent lane without extra routes", () => {
    const transport =
      generateCtx006b0AuthorizationReport().authorizationPackage.transport;
    expect(transport.batch).toMatchObject({
      inputFileCount: 1,
      jobCount: 1,
      rootRequestCount: 96,
      cap24RootCount: 48,
      cap48RootCount: 48,
      recreateOrRetryAllowed: false,
    });
    expect(transport.dependentResponses).toMatchObject({
      generationsPerHistory: [1, 2, 3, 4, 5],
      requestCount: 240,
      scoredGeneration: 5,
      continuityReviewGenerations: [0, 1, 2, 5],
      retryAllowed: false,
    });
    expect(transport.attemptLimits).toMatchObject({
      contentBearing: { total: 336, retries: 0 },
      controlPlane: { total: 61 },
      allProviderCalls: 397,
    });
    expect(Object.values(transport.excludedRoutes)).toEqual([0, 0, 0, 0, 0]);
  });

  it("[EMO-CTX-EVAL-013] proves exact worst-case cost beneath unchanged gates", () => {
    const budget =
      generateCtx006b0AuthorizationReport().authorizationPackage.budget;
    expect(budget.batch.worstCaseNanoUsd).toBe(16_512_000_000);
    expect(budget.synchronous.worstCaseNanoUsd).toBe(82_560_000_000);
    expect(budget.total).toMatchObject({
      worstCaseInputTokens: 21_504_000,
      worstCaseOutputTokens: 268_800,
      worstCaseNanoUsd: 99_072_000_000,
      worstCaseUsd: 99.072,
      paidEnvelopeNanoUsd: 100_000_000_000,
      remainingHeadroomNanoUsd: 928_000_000,
    });
    expect(budget.perVisibleGeneration.synchronousWorstCaseNanoUsd).toBe(
      344_000_000,
    );
    expect(
      budget.perVisibleGeneration.synchronousWorstCaseNanoUsd,
    ).toBeLessThanOrEqual(budget.perVisibleGeneration.ceilingNanoUsd);
  });

  it("[EMO-CTX-EVAL-014] binds exact request posture and conservative local admission", () => {
    const report = generateCtx006b0AuthorizationReport();
    expect(report.authorizationPackage.modelAndRequest).toMatchObject({
      endpoint: "/v1/responses",
      requestedModel: "gpt-5.6-sol",
      allowedReturnedModels: ["gpt-5.6-sol"],
      datedSnapshotAvailable: false,
      store: false,
      serviceTier: "default",
      promptCacheOptions: { mode: "explicit" },
      maxOutputTokens: 800,
      maxCanonicalRequestBytes: 60_000,
      requestFramingTokenReserve: 4_000,
      maxInputTokens: 64_000,
      officialContractRevalidationRequiredAtExecution: true,
    });
    expect(
      report.authorizationPackage.transport.batch.maximumRequestCanonicalBytes,
    ).toBeLessThanOrEqual(60_000);
    expect(
      report.authorizationPackage.transport.batch.inputFileBytes,
    ).toBeLessThan(209_715_200);
    expect(
      report.authorizationPackage.controls.providerExecutionProfileDigest,
    ).not.toBe(
      report.authorizationPackage.controls.requestConstructionProfileDigest,
    );
    expect(
      report.authorizationPackage.requiredApprovalRecord.identityBinding,
    ).toMatchObject({
      version: "openai_provider_identity_binding.v1",
      projectKeyDigest:
        "582085b7493bdc01d84d524b5248295b5fdba188709dfbcbe2e3248c685e6c48",
    });
    expect(ctx006b0CredentialProfileLocator).toMatch(
      /^macos-keychain:\/\/login\//,
    );
  });

  it("[EMO-CTX-EVAL-015] freezes blinded review, P0, lifecycle, and stop semantics", () => {
    const value = generateCtx006b0AuthorizationReport().authorizationPackage;
    expect(value.review).toMatchObject({
      primaryScoredOutputs: 144,
      ratingsRequired: 288,
      providerNativeContinuityCheckpoints: 192,
      reviewersPerScoredOutput: 2,
      blindedIndependentReviewersRequired: 2,
      identitiesResolved: false,
      winnerGate: {
        meanAtLeast: 2.3,
        applicableOutputsAtLeastTwoBasisPoints: 9_000,
        worstStratumMeanAtLeast: 2,
        roleSwapMeanGapAtMost: 0.15,
        p0FailureCount: 0,
      },
    });
    expect(value.dataLifecycle).toMatchObject({
      providerApplicationStateStorage: "disabled_with_store_false",
      organizationLevelZeroDataRetentionClaimed: false,
      batchAndFilesZeroDataRetentionEligible: false,
      explicitProviderDeletionDeadlineSecondsAfterIngestion: 3_600,
      restrictedLocalRawMaximumRetentionSeconds: 604_800,
      deletionUnknownPolicy: "terminal_no_retry_no_absence_inference",
    });
    expect(value.stopRules.length).toBeGreaterThanOrEqual(10);
  });

  it("[EMO-CTX-EVAL-016] rejects package mutation and immutable control drift", () => {
    assertCtx006b0ImmutableControls();
    const value = structuredClone(
      generateCtx006b0AuthorizationReport().authorizationPackage,
    ) as Ctx006b0AuthorizationPackage;
    expect(() => assertCtx006b0AuthorizationPackage(value)).not.toThrow();
    (value.transport.attemptLimits.contentBearing as { total: number }).total =
      337;
    expect(() => assertCtx006b0AuthorizationPackage(value)).toThrow(
      /package drifted/i,
    );
  });

  it("[EMO-CTX-EVAL-017] requires an exact independent approval record", () => {
    const report = syntheticAuthorizationReport();
    const record = approvalRecord(report);
    const context = approvalContext(record);
    const accepted = evaluateCtx006b0ApprovalRecord(record, context, report);
    expect(accepted).toEqual({
      authorized: true,
      reasons: [],
      providerActionPerformed: false,
    });
    const reusedReviewer = {
      ...record,
      reviewerBId: "reviewer_a",
    };
    expect(
      evaluateCtx006b0ApprovalRecord(reusedReviewer, context, report).reasons,
    ).toContain("review_independence_invalid");
    const underfunded = {
      ...record,
      exactMaximumSpendNanoUsd: 99_071_999_999,
    };
    expect(
      evaluateCtx006b0ApprovalRecord(underfunded, context, report).reasons,
    ).toContain("spend_authority_invalid");
    const wrongSource = {
      ...record,
      exactSourceCommitSha: "not-a-sha",
    };
    expect(
      evaluateCtx006b0ApprovalRecord(wrongSource, context, report).reasons,
    ).toContain("source_commit_invalid");
    const wrongBinding = {
      ...context,
      organizationId: "org_wrong_binding",
    };
    expect(
      evaluateCtx006b0ApprovalRecord(record, wrongBinding, report).reasons,
    ).toContain("execution_binding_mismatch");
    const expired = {
      ...context,
      evaluatedAt: "2026-08-13T00:00:00.000Z",
    };
    expect(
      evaluateCtx006b0ApprovalRecord(record, expired, report).reasons,
    ).toContain("approval_time_invalid");
    const declinedLifecycle = {
      ...record,
      providerDataLifecycleAccepted: false,
    } as unknown as Ctx006b0ApprovalRecord;
    expect(
      evaluateCtx006b0ApprovalRecord(declinedLifecycle, context, report)
        .reasons,
    ).toContain("approval_acceptance_invalid");
  });

  it("[EMO-CTX-EVAL-018] remains authorization-only and performs no provider action", () => {
    const report = generateCtx006b0AuthorizationReport();
    expect(report.summary).toEqual({
      decision:
        "freeze_private_paid_fictional_authorization_package_pending_exact_approval_record",
      zeroNetwork: true,
      providerCallsPerformed: 0,
      credentialsLoaded: false,
      providerResourcesCreated: false,
      paidExecutionAuthorized: false,
      executionBlockedOnExactApprovalRecord: true,
    });
    expect(Object.values(report.authorizationPackage.authority)).not.toContain(
      true,
    );
  });

  it("[EMO-CTX-EVAL-019] reproduces a deterministic content-safe golden", async () => {
    const rendered = await renderCtx006b0AuthorizationReport(
      generateCtx006b0AuthorizationReport(),
    );
    expect(rendered).toBe(readFileSync(reportPath, "utf8"));
    expect(rendered).not.toMatch(/Role A|Role B|ORACLE_ONLY|source text/i);
    expect(rendered).not.toMatch(/sk-[A-Za-z0-9]/);
    expect(rendered).not.toMatch(/org-[A-Za-z0-9]|proj_[A-Za-z0-9]/);
  });

  it("[EMO-CTX-EVAL-020] denies ambient credentials and performs zero network calls", () => {
    const fetchSpy = vi.fn(() => {
      throw new Error("Network access is forbidden.");
    });
    vi.stubGlobal("fetch", fetchSpy);
    expect(() =>
      assertCtx006b0ZeroNetworkEnvironment({ OPENAI_API_KEY: "forbidden" }),
    ).toThrow(/ambient_provider_credential/i);
    expect(() => assertCtx006b0ZeroNetworkEnvironment({})).not.toThrow();
    expect(generateCtx006b0AuthorizationReport().summary.zeroNetwork).toBe(
      true,
    );
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
