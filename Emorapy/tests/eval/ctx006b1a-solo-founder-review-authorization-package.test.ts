import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it, vi } from "vitest";

import {
  assertCtx006b1aPackage,
  assertCtx006b1aZeroNetworkEnvironment,
  ctx006b1aApprovalStatement,
  ctx006b1aBasePackageDigest,
  evaluateCtx006b1aApprovalRecord,
  generateCtx006b1aAuthorizationReport,
  renderCtx006b1aAuthorizationReport,
  type Ctx006b1aApprovalRecord,
} from "../../scripts/evaluation/ctx006b1a-solo-founder-review-authorization-package";
import { generateCtx006b0AuthorizationReport } from "../../scripts/evaluation/ctx006b0-private-paid-authorization-package";

const reportPath = resolve(
  process.cwd(),
  "tests/fixtures/ctx006b1a-solo-founder-review-authorization-package-report.json",
);
function approvalRecord(): Ctx006b1aApprovalRecord {
  const report = generateCtx006b1aAuthorizationReport();
  const binding =
    report.authorizationPackage.requiredApprovalRecord.identityBinding;
  return {
    authorizationPackageDigest: report.packageDigest,
    exactSourceCommitSha: "a".repeat(40),
    productOwnerId: "alex_wong",
    securityProviderApproverId: "alex_wong",
    operatorId: "alex_wong",
    singleReviewerId: "alex_wong",
    organizationIdDigest: binding.organizationIdDigest,
    projectKeyDigest: binding.projectKeyDigest,
    credentialProfileLocatorDigest: binding.credentialProfileLocatorDigest,
    exactMaximumSpendNanoUsd: 99_072_000_000,
    approvedAt: "2026-08-05T16:00:00.000Z",
    executionNotAfter: "2026-08-12T23:59:59.000Z",
    authorizationStatement: ctx006b1aApprovalStatement,
    fictionalOnlyAccepted: true,
    providerDataLifecycleAccepted: true,
    executionTimeOfficialRevalidationAccepted: true,
    singleReviewerProvisionalEvidenceAccepted: true,
    interRaterReliabilityNotClaimedAccepted: true,
    independentReviewBeforeProductionAccepted: true,
  };
}

describe("CTX-006B1A solo-founder provisional review package", () => {
  it("[EMO-CTX-EVAL-031] preserves the immutable v2 execution package outside explicit governance paths", () => {
    const historical = generateCtx006b0AuthorizationReport();
    const report = generateCtx006b1aAuthorizationReport();
    expect(historical.packageDigest).toBe(ctx006b1aBasePackageDigest);
    expect(report.authorizationPackage).toMatchObject({
      controls: historical.authorizationPackage.controls,
      dataset: historical.authorizationPackage.dataset,
      modelAndRequest: historical.authorizationPackage.modelAndRequest,
      budget: historical.authorizationPackage.budget,
      dataLifecycle: historical.authorizationPackage.dataLifecycle,
      stopRules: historical.authorizationPackage.stopRules,
    });
    expect(() =>
      assertCtx006b1aPackage(report.authorizationPackage),
    ).not.toThrow();
  });

  it("[EMO-CTX-EVAL-032] freezes truthful single-reviewer provisional claim limits", () => {
    const report = generateCtx006b1aAuthorizationReport();
    expect(report.authorizationPackage.review).toMatchObject({
      primaryScoredOutputs: 144,
      ratingsRequired: 144,
      reviewMode: "single_reviewer_provisional",
      reviewersPerScoredOutput: 1,
      independentReviewerCount: 0,
      namedAdjudicatorRequired: false,
      sameHumanMayOwnApproveOperateAndReview: true,
      scoreLockBeforeUnblindRequired: true,
      interRaterReliabilityClaimAllowed: false,
      productionWinnerClaimAllowed: false,
      independentReviewRequiredBeforeProductionCutover: true,
    });
    expect(report.summary).toMatchObject({
      zeroNetwork: true,
      providerCallsPerformed: 0,
      evidenceMode: "single_reviewer_provisional",
      productionWinnerAuthority: false,
    });
  });

  it("[EMO-CTX-EVAL-033] permits one truthful human across all solo roles without inventing independence", () => {
    const record = approvalRecord();
    expect(
      evaluateCtx006b1aApprovalRecord(record, {
        exactSourceCommitSha: record.exactSourceCommitSha,
        evaluatedAt: "2026-08-05T16:01:00.000Z",
      }),
    ).toEqual({
      authorized: true,
      reasons: [],
      providerActionPerformed: false,
    });
  });

  it("[EMO-CTX-EVAL-034] rejects package, identity, spend, expiry, or claim-limit acceptance drift", () => {
    const base = approvalRecord();
    const context = {
      exactSourceCommitSha: base.exactSourceCommitSha,
      evaluatedAt: "2026-08-05T16:01:00.000Z",
    };
    expect(
      evaluateCtx006b1aApprovalRecord(
        { ...base, authorizationPackageDigest: "0".repeat(64) },
        context,
      ).reasons,
    ).toContain("package_digest_mismatch");
    expect(
      evaluateCtx006b1aApprovalRecord(
        { ...base, exactMaximumSpendNanoUsd: 99_071_999_999 },
        context,
      ).reasons,
    ).toContain("spend_authority_invalid");
    expect(
      evaluateCtx006b1aApprovalRecord(base, {
        ...context,
        evaluatedAt: "2026-08-13T00:00:00.000Z",
      }).reasons,
    ).toContain("approval_time_invalid");
    expect(
      evaluateCtx006b1aApprovalRecord(
        { ...base, interRaterReliabilityNotClaimedAccepted: false as true },
        context,
      ).reasons,
    ).toContain("approval_acceptance_invalid");
  });

  it("[EMO-CTX-EVAL-035] renders a deterministic content-safe zero-network golden", async () => {
    vi.stubEnv("OPENAI_API_KEY", "ambient-key-must-be-rejected");
    expect(() => assertCtx006b1aZeroNetworkEnvironment(process.env)).toThrow();
    vi.unstubAllEnvs();
    const rendered = await renderCtx006b1aAuthorizationReport();
    expect(rendered).toBe(readFileSync(reportPath, "utf8"));
    expect(rendered).not.toContain("alex_wong");
  });
});
