import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import {
  assertCtx006b4cImmutableControls,
  assertCtx006b4cZeroNetworkEnvironment,
  ctx006b4cAbsoluteSpendCeilingNanoUsd,
  ctx006b4cApprovalStatement,
  ctx006b4cApprovalVersion,
  ctx006b4cContentCallCount,
  ctx006b4cDecision,
  ctx006b4cModeledWorstCaseCostNanoUsd,
  ctx006b4cPackageNotAfter,
  ctx006b4cPackageVersion,
  ctx006b4cReportVersion,
  evaluateCtx006b4cApprovalRecord,
  generateCtx006b4cAuthorizationReport,
  renderCtx006b4cAuthorizationReport,
  type Ctx006b4cApprovalRecord,
} from "../../scripts/evaluation/ctx006b4c-private-fictional-canary-authorization-package";

const reportPath = resolve(
  process.cwd(),
  "tests/fixtures/ctx006b4c-private-fictional-canary-authorization-package-report.json",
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

function validApprovalRecord(): Ctx006b4cApprovalRecord {
  const report = generateCtx006b4cAuthorizationReport();
  const binding = report.authorizationPackage.providerIdentity.identityBinding;
  return {
    approvalVersion: ctx006b4cApprovalVersion,
    authorizationPackageDigest: report.packageDigest,
    exactExecutionSourceCommitSha: "1".repeat(40),
    productOwnerId: "alex.wong",
    securityProviderApproverId: "alex.wong",
    operatorId: "alex.wong",
    organizationIdDigest: binding.organizationIdDigest,
    projectKeyDigest: binding.projectKeyDigest,
    credentialProfileLocatorDigest: binding.credentialProfileLocatorDigest,
    exactMaximumSpendNanoUsd: ctx006b4cAbsoluteSpendCeilingNanoUsd,
    approvedAt: "2026-08-07T09:00:00.000Z",
    executionNotAfter: ctx006b4cPackageNotAfter,
    authorizationStatement: ctx006b4cApprovalStatement,
    fictionalOnlyAccepted: true,
    storeFalseNotZeroDataRetentionAccepted: true,
    providerRetentionUpToThirtyDaysAccepted: true,
    zeroAutomaticRetryAccepted: true,
    terminalUnknownDeliveryAccepted: true,
    executionTimeOfficialRevalidationAccepted: true,
    noQualityComparisonOrWinnerClaimAccepted: true,
  };
}

describe("CTX-006B4C minimal Private fictional canary authorization package", () => {
  it("[EMO-CTX-EVAL-071] binds the exact B4A/B4B and repaired-source prerequisites", () => {
    expect(() => assertCtx006b4cImmutableControls()).not.toThrow();
    expect(generateCtx006b4cAuthorizationReport()).toMatchObject({
      reportVersion: ctx006b4cReportVersion,
      authorizationPackage: {
        packageVersion: ctx006b4cPackageVersion,
        formalOutcome: ctx006b4cDecision,
        immutableInputs: {
          b4aExecutableSourceCommit: "4925b7efbba0b497d6aeb35f4aa1bcf7a1db925f",
          b4bExecutableSourceCommit: "23be8ff47315ba45109416cb5d1f64488c45ef1c",
          b4bEvidenceBindingCommit: "9e491925137de51a45f53b0d2ffb6e99902d91d8",
        },
      },
    });
  });

  it("[EMO-CTX-EVAL-072] freezes only Luna-High bounded exact and excludes comparison scope", () => {
    const packageValue =
      generateCtx006b4cAuthorizationReport().authorizationPackage;
    expect(packageValue.officialContract).toMatchObject({
      model: "gpt-5.6-luna",
      reasoningEffort: "high",
      endpoint: "/v1/responses",
      store: false,
      zeroDataRetentionClaimed: false,
    });
    expect(packageValue.purpose).toEqual({
      decisionQuestion:
        "can_the_selected_private_luna_high_bounded_exact_runtime_reach_and_complete_the_provider_contract_safely",
      qualityComparisonAllowed: false,
      contextCandidateComparisonAllowed: false,
      productionWinnerClaimAllowed: false,
    });
    expect(packageValue.exclusions).toMatchObject({
      compact: true,
      solComparison: true,
      files: true,
      batch: true,
      deployment: true,
      realUserProcessing: true,
    });
  });

  it("[EMO-CTX-EVAL-073] freezes six role-balanced content calls and one metadata preflight", () => {
    const canary =
      generateCtx006b4cAuthorizationReport().authorizationPackage.canary;
    expect(canary.callCounts).toEqual({
      metadataPreflight: 1,
      contentBearing: ctx006b4cContentCallCount,
      total: 7,
      contentBearingCeiling: 8,
    });
    expect(canary.roleBalance).toEqual({ ownerA: 3, ownerB: 3 });
    expect(canary.historyLengthBalance).toEqual({
      messages50: 2,
      messages100: 2,
      messages300: 2,
    });
    expect(canary.operationManifest.map(({ sequence }) => sequence)).toEqual([
      1, 2, 3, 4, 5, 6, 7,
    ]);
    expect(
      new Set(canary.operationManifest.map(({ operationId }) => operationId))
        .size,
    ).toBe(7);
  });

  it("[EMO-CTX-EVAL-074] binds content-free exact-source and provider-request digests", () => {
    const contentOperations =
      generateCtx006b4cAuthorizationReport().authorizationPackage.canary.operationManifest.filter(
        (operation) => operation.contentBearing,
      );
    expect(contentOperations).toHaveLength(6);
    for (const operation of contentOperations) {
      expect(operation).toMatchObject({
        endpoint: "/v1/responses",
        selectedSourceCount: 32,
        inputTokenCeiling: 32_000,
        outputTokenCeiling: 800,
      });
      expect(operation.modelTaskRequestDigest).toMatch(/^[a-f0-9]{64}$/);
      expect(operation.exactProjectionDigest).toMatch(/^[a-f0-9]{64}$/);
      expect(operation.nonSecretProviderRequestDigest).toMatch(
        /^[a-f0-9]{64}$/,
      );
      expect(operation.selectedSourceCharacters).toBeLessThanOrEqual(32_000);
    }
  });

  it("[EMO-CTX-EVAL-075] enforces six calls, conservative cost, zero retry, and terminal stop", () => {
    const packageValue =
      generateCtx006b4cAuthorizationReport().authorizationPackage;
    expect(packageValue.pricingAndSpend).toMatchObject({
      modeledWorstCaseCostNanoUsd: ctx006b4cModeledWorstCaseCostNanoUsd,
      absoluteSpendCeilingNanoUsd: ctx006b4cAbsoluteSpendCeilingNanoUsd,
      spendAuthorized: false,
    });
    expect(ctx006b4cModeledWorstCaseCostNanoUsd).toBe(48_576_000);
    expect(ctx006b4cModeledWorstCaseCostNanoUsd).toBeLessThan(
      ctx006b4cAbsoluteSpendCeilingNanoUsd,
    );
    expect(packageValue.evidenceContract).toMatchObject({
      retryPolicy: "zero_automatic_retry",
      deliveryUnknownPolicy:
        "count_spend_and_stop_without_replay_until_reconciled",
      stopOnMissingProviderRequestId: true,
      stopOnMissingOrMalformedUsage: true,
      stopOnReturnedModelDrift: true,
      stopOnStructuredOutputFailure: true,
    });
  });

  it("[EMO-CTX-EVAL-076] freezes fictional-only privacy, retention, and non-production limits", () => {
    const packageValue =
      generateCtx006b4cAuthorizationReport().authorizationPackage;
    expect(packageValue.dataLifecycle).toEqual({
      responsesStoredByProvider: false,
      filesOrBatchesCreated: false,
      rawFictionalLocalEvidenceRetentionHours: 24,
      deleteRawFictionalLocalEvidenceAfterReconciliation: true,
      contentSafeAggregateEvidenceRetention: "repository_history",
      providerAbuseLogRetentionAcceptedUpToDays: 30,
      realUserDataAllowed: false,
      sharedTaskAllowed: false,
    });
    expect(packageValue.activation).toEqual({
      providerPreflightAuthorized: false,
      paidExecutionAuthorized: false,
      productionRuntimeChanged: false,
      productionSchemaChanged: false,
      deploymentAuthorized: false,
      realUserProcessingAuthorized: false,
    });
  });

  it("[EMO-CTX-EVAL-077] evaluates exact approval without performing a provider action", () => {
    const record = validApprovalRecord();
    const context = {
      exactExecutionSourceCommitSha: record.exactExecutionSourceCommitSha,
      evaluatedAt: "2026-08-07T09:01:00.000Z",
    };
    expect(evaluateCtx006b4cApprovalRecord(record, context)).toEqual({
      authorized: true,
      reasons: [],
      providerActionPerformed: false,
    });
    expect(
      evaluateCtx006b4cApprovalRecord(
        {
          ...record,
          authorizationPackageDigest: "0".repeat(64),
          exactMaximumSpendNanoUsd: ctx006b4cAbsoluteSpendCeilingNanoUsd + 1,
          terminalUnknownDeliveryAccepted: false as never,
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

  it("[EMO-CTX-EVAL-078] denies ambient credentials and contains no provider execution surface", () => {
    expect(() =>
      assertCtx006b4cZeroNetworkEnvironment({ OPENAI_API_KEY: "forbidden" }),
    ).toThrow("fictional_wave_ambient_provider_credential_forbidden");
    const sources = [
      "scripts/evaluation/ctx006b4c-private-fictional-canary-authorization-package.ts",
      "scripts/evaluation/run-ctx006b4c-private-fictional-canary-authorization-package.ts",
    ].map((path) => readFileSync(resolve(process.cwd(), path), "utf8"));
    for (const source of sources) {
      expect(source).not.toContain("new OpenAI");
      expect(source).not.toContain(".responses.create(");
      expect(source).not.toContain("fetch(");
      expect(source).not.toContain("OPENAI_API_KEY: process.env");
    }
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("[EMO-CTX-EVAL-079] reproduces one immutable content-safe golden", async () => {
    const rendered = await renderCtx006b4cAuthorizationReport();
    expect(rendered).toBe(readFileSync(reportPath, "utf8"));
    expect(rendered).not.toContain("sk-");
    expect(rendered).not.toContain('"oracle":');
    expect(rendered).not.toContain("fictional private message");
  });
});
