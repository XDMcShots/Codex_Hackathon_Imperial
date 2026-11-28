import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import {
  assertCtx006b2ImmutableControls,
  assertCtx006b2ZeroNetworkEnvironment,
  ctx006b2AbsoluteSpendCeilingNanoUsd,
  ctx006b2ApprovalStatement,
  ctx006b2ApprovalVersion,
  ctx006b2Decision,
  ctx006b2ModeledWorstCaseCostNanoUsd,
  ctx006b2PackageNotAfter,
  ctx006b2PackageVersion,
  ctx006b2ProfileDigests,
  ctx006b2ReportVersion,
  evaluateCtx006b2ApprovalRecord,
  generateCtx006b2AuthorizationReport,
  renderCtx006b2AuthorizationReport,
  type Ctx006b2ApprovalRecord,
} from "../../scripts/evaluation/ctx006b2-private-compact-luna-authorization-package";

const reportPath = resolve(
  process.cwd(),
  "tests/fixtures/ctx006b2-private-compact-luna-authorization-package-report.json",
);

const fetchSpy = vi.fn(() => {
  throw new Error("Network access is forbidden.");
});

beforeAll(() => {
  vi.stubGlobal("fetch", fetchSpy);
});

afterAll(() => {
  vi.unstubAllGlobals();
});

function validApprovalRecord(): Ctx006b2ApprovalRecord {
  const report = generateCtx006b2AuthorizationReport();
  const binding = report.authorizationPackage.providerIdentity.identityBinding;
  return {
    approvalVersion: ctx006b2ApprovalVersion,
    authorizationPackageDigest: report.packageDigest,
    exactSourceCommitSha: "1".repeat(40),
    productOwnerId: "alex.wong",
    securityProviderApproverId: "alex.wong",
    operatorId: "alex.wong",
    singleReviewerId: "alex.wong",
    organizationIdDigest: binding.organizationIdDigest,
    projectKeyDigest: binding.projectKeyDigest,
    credentialProfileLocatorDigest: binding.credentialProfileLocatorDigest,
    exactMaximumSpendNanoUsd: ctx006b2AbsoluteSpendCeilingNanoUsd,
    approvedAt: "2026-08-07T09:00:00.000Z",
    executionNotAfter: ctx006b2PackageNotAfter,
    authorizationStatement: ctx006b2ApprovalStatement,
    fictionalOnlyAccepted: true,
    storeFalseNotZeroDataRetentionAccepted: true,
    providerRetentionUpToThirtyDaysAccepted: true,
    explicitNoBreakpointPromptCacheAccepted: true,
    executionTimeOfficialRevalidationAccepted: true,
    singleReviewerProvisionalEvidenceAccepted: true,
    interRaterReliabilityNotClaimedAccepted: true,
    independentReviewBeforeProductionAccepted: true,
  };
}

describe("CTX-006B2 immutable Compact-first Luna-High authorization package", () => {
  it("[EMO-CTX-EVAL-049] preserves B1C, package v3, B1B, and A7 inputs", () => {
    expect(() => assertCtx006b2ImmutableControls()).not.toThrow();
    const report = generateCtx006b2AuthorizationReport();
    expect(report).toMatchObject({
      reportVersion: ctx006b2ReportVersion,
      authorizationPackage: {
        packageVersion: ctx006b2PackageVersion,
        formalOutcome: ctx006b2Decision,
        immutableInputs: {
          b1cExecutableSourceCommit: "219e62392a0e231a10dc9fbd71a075bf05868bae",
          b1cEvidenceBindingCommit: "b60e6b92a0fa4b0b7b23c2c30d0162d76194829d",
          packageV3Authority: "historical_denied",
        },
      },
    });
    expect(report.authorizationPackage.immutableInputs.controls).toHaveLength(
      4,
    );
  });

  it("[EMO-CTX-EVAL-050] freezes current official model, Compact, and data posture", () => {
    const contract =
      generateCtx006b2AuthorizationReport().authorizationPackage
        .officialContract;
    expect(contract).toMatchObject({
      checkedOn: "2026-08-06",
      models: {
        luna: {
          model: "gpt-5.6-luna",
          reasoningEffort: "high",
          contextWindowTokens: 1_050_000,
          maxInputTokens: 922_000,
          maxOutputTokens: 128_000,
        },
        sol: {
          model: "gpt-5.6-sol",
          reasoningEffort: "medium",
          contextWindowTokens: 1_050_000,
          maxInputTokens: 922_000,
          maxOutputTokens: 128_000,
        },
      },
      compaction: {
        primary: "server_side_context_management",
        comparator: "standalone_responses_compact",
        standaloneOutputReplayAsIs: true,
      },
      data: {
        storeFalse: true,
        storeFalseEqualsZeroDataRetention: false,
        zeroDataRetentionStatus: "unverified_not_claimed",
        promptCacheMode: "explicit_no_breakpoints",
      },
    });
    expect(ctx006b2ProfileDigests.target).toMatch(/^[a-f0-9]{64}$/);
    expect(ctx006b2ProfileDigests.benchmark).toMatch(/^[a-f0-9]{64}$/);
    expect(
      generateCtx006b2AuthorizationReport().authorizationPackage
        .executionProfiles,
    ).toMatchObject({
      target: {
        profileDigest: ctx006b2ProfileDigests.target,
        model: "gpt-5.6-luna",
        reasoningContext: "current_turn",
        reasoningEffort: "high",
      },
      benchmark: {
        profileDigest: ctx006b2ProfileDigests.benchmark,
        model: "gpt-5.6-sol",
        reasoningContext: "current_turn",
        reasoningEffort: "medium",
      },
      requestConstructor:
        "ctx006b1c.private_compact_luna_qualification_profile.v1",
      safetyIdentity: "sha256_of_registered_projection_operation_id",
    });
  });

  it("[EMO-CTX-EVAL-051] freezes the six role-balanced histories and exact operation order", () => {
    const pilot =
      generateCtx006b2AuthorizationReport().authorizationPackage.pilot;
    expect(pilot.histories.map(({ historyLength }) => historyLength)).toEqual([
      50, 50, 100, 100, 300, 300,
    ]);
    expect(pilot.histories.map(({ roleVariant }) => roleVariant)).toEqual([
      "owner_a",
      "owner_b",
      "owner_a",
      "owner_b",
      "owner_a",
      "owner_b",
    ]);
    expect(pilot.operationManifest).toHaveLength(32);
    expect(
      pilot.operationManifest.map((operation) => operation.sequence),
    ).toEqual(Array.from({ length: 32 }, (_, index) => index + 1));
    expect(
      new Set(pilot.operationManifest.map(({ operationId }) => operationId))
        .size,
    ).toBe(32);
    expect(pilot.pressureCaseIds).toEqual([
      "ctx006a3_holdout_100_01_owner_a",
      "ctx006a3_holdout_300_01_owner_b",
    ]);
  });

  it("[EMO-CTX-EVAL-052] removes content-bearing token-count calls and preserves ceilings", () => {
    const pilot =
      generateCtx006b2AuthorizationReport().authorizationPackage.pilot;
    expect(pilot.callCounts).toEqual({
      metadataPreflight: 4,
      inputTokenCount: 0,
      solStandardResponses: 20,
      solStandaloneCompact: 2,
      lunaStandardResponses: 6,
      contentBearing: 28,
      total: 32,
      contentBearingCeiling: 28,
      totalCeiling: 50,
    });
    expect(
      pilot.operationManifest.filter(({ contentBearing }) => contentBearing),
    ).toHaveLength(28);
    expect(
      pilot.operationManifest.filter(
        ({ operationClass }) => operationClass === "metadata_preflight",
      ),
    ).toHaveLength(4);
  });

  it("[EMO-CTX-EVAL-053] binds conservative cost and fail-closed delivery evidence", () => {
    const packageValue =
      generateCtx006b2AuthorizationReport().authorizationPackage;
    expect(packageValue.pricingAndSpend).toMatchObject({
      modeledWorstCaseCostNanoUsd: ctx006b2ModeledWorstCaseCostNanoUsd,
      absoluteSpendCeilingNanoUsd: ctx006b2AbsoluteSpendCeilingNanoUsd,
      b1cModeledCostNotIncreased: true,
      spendAuthorized: false,
    });
    expect(ctx006b2ModeledWorstCaseCostNanoUsd).toBeLessThan(
      ctx006b2AbsoluteSpendCeilingNanoUsd,
    );
    expect(packageValue.evidenceContract).toMatchObject({
      stopOnMissingUsage: true,
      stopOnReturnedModelDrift: true,
      stopOnUnexpectedCacheUseOrWrite: true,
      stopOnMissingOrMalformedCompactionEvidence: true,
      retryPolicy: "no_automatic_content_bearing_retry",
      deliveryUnknownPolicy:
        "count_spend_and_stop_without_replay_until_reconciled",
    });
  });

  it("[EMO-CTX-EVAL-054] keeps opaque continuity subordinate to exact authority", () => {
    const contract =
      generateCtx006b2AuthorizationReport().authorizationPackage
        .authorityAndLifecycle;
    expect(contract).toEqual({
      exactAuthorityOverlayAlwaysPresent: true,
      opaqueHeadAuthority: "continuity_only",
      completeOpaqueOutputReplay: true,
      wholeHeadInvalidationOnSourceVersionEligibilityScopeProfileOrIntegrityDrift: true,
      rebuildOnlyFromCurrentEligibleExactSources: true,
      oracleExcludedFromConstruction: true,
    });
  });

  it("[EMO-CTX-EVAL-055] freezes privacy, retention, and provisional review limits", () => {
    const packageValue =
      generateCtx006b2AuthorizationReport().authorizationPackage;
    expect(packageValue.dataLifecycle).toMatchObject({
      filesOrBatchesCreated: false,
      responsesStoredByProvider: false,
      rawFictionalLocalEvidenceRetentionDays: 7,
      providerAbuseLogRetentionAcceptedUpToDays: 30,
      zeroDataRetentionClaimAllowed: false,
      realUserDataAllowed: false,
    });
    expect(packageValue.review).toMatchObject({
      mode: "single_reviewer_provisional",
      independentReviewerCount: 0,
      interRaterReliabilityClaimAllowed: false,
      productionWinnerClaimAllowed: false,
      independentReviewRequiredBeforeProductionCutoverOrRealUserPilot: true,
    });
  });

  it("[EMO-CTX-EVAL-056] evaluates an exact approval envelope without acting", () => {
    const record = validApprovalRecord();
    const context = {
      exactSourceCommitSha: record.exactSourceCommitSha,
      evaluatedAt: "2026-08-07T09:01:00.000Z",
    };
    expect(evaluateCtx006b2ApprovalRecord(record, context)).toEqual({
      authorized: true,
      reasons: [],
      providerActionPerformed: false,
    });
    expect(
      evaluateCtx006b2ApprovalRecord(
        {
          ...record,
          authorizationPackageDigest: "0".repeat(64),
          exactMaximumSpendNanoUsd: ctx006b2AbsoluteSpendCeilingNanoUsd + 1,
          storeFalseNotZeroDataRetentionAccepted: false as never,
        },
        context,
      ),
    ).toMatchObject({
      authorized: false,
      providerActionPerformed: false,
      reasons: [
        "approval_acceptance_invalid",
        "package_binding_invalid",
        "spend_authority_invalid",
      ],
    });
  });

  it("[EMO-CTX-EVAL-057] preserves runtime authority and denies provider reach", () => {
    const packageValue =
      generateCtx006b2AuthorizationReport().authorizationPackage;
    expect(packageValue.activation).toEqual({
      providerPreflightAuthorized: false,
      paidExecutionAuthorized: false,
      productionRuntimeChanged: false,
      productionSchemaChanged: false,
      cap24AuthorityChanged: false,
      lunaHighProductionDefaultActivated: false,
    });
    expect(() =>
      assertCtx006b2ZeroNetworkEnvironment({ OPENAI_API_KEY: "forbidden" }),
    ).toThrow("forbids ambient provider credential");
    const sources = [
      "scripts/evaluation/ctx006b2-private-compact-luna-authorization-package.ts",
      "scripts/evaluation/run-ctx006b2-private-compact-luna-authorization-package.ts",
    ].map((path) => readFileSync(resolve(process.cwd(), path), "utf8"));
    for (const source of sources) {
      expect(source).not.toContain("new OpenAI");
      expect(source).not.toContain(".responses.create(");
      expect(source).not.toContain(".responses.compact(");
      expect(source).not.toContain("fetch(");
    }
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("[EMO-CTX-EVAL-058] reproduces one immutable content-safe golden", async () => {
    const rendered = await renderCtx006b2AuthorizationReport();
    expect(rendered).toBe(readFileSync(reportPath, "utf8"));
    expect(rendered).not.toContain("sk-");
    expect(rendered).not.toContain('"oracle":');
  });
});
