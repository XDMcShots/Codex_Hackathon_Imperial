import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it, vi } from "vitest";

import type { ModelTokenUsage } from "@/server/ai/adapter/model-adapter";

import { ctx006b0CredentialProfileKey } from "../../scripts/evaluation/ctx006b0-private-paid-authorization-package";
import {
  ctx006b4cAbsoluteSpendCeilingNanoUsd,
  ctx006b4cApprovalStatement,
  ctx006b4cApprovalVersion,
  ctx006b4cModeledWorstCaseCostNanoUsd,
  ctx006b4cPackageNotAfter,
  generateCtx006b4cAuthorizationReport,
  materializeCtx006b4cContentOperations,
  type Ctx006b4cApprovalRecord,
} from "../../scripts/evaluation/ctx006b4c-private-fictional-canary-authorization-package";
import {
  calculateCtx006b4dMaximumPerCallExposureNanoUsd,
  calculateCtx006b4dSettledCostNanoUsd,
  ctx006b4dCompleteDecision,
  ctx006b4dHoldDecision,
  ctx006b4dOfficialRevalidationVersion,
  ctx006b4dStopDecision,
  evaluateCtx006b4dExecutionGate,
  executeCtx006b4dCanary,
  type Ctx006b4dExecutionContext,
  type Ctx006b4dOfficialRevalidation,
  type Ctx006b4dProvider,
} from "../../scripts/evaluation/ctx006b4d-private-fictional-canary-execution";

const exactSource = "1".repeat(40);

function validApproval(): Ctx006b4cApprovalRecord {
  const report = generateCtx006b4cAuthorizationReport();
  const binding = report.authorizationPackage.providerIdentity.identityBinding;
  return {
    approvalVersion: ctx006b4cApprovalVersion,
    authorizationPackageDigest: report.packageDigest,
    exactExecutionSourceCommitSha: exactSource,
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

function validOfficialRevalidation(): Ctx006b4dOfficialRevalidation {
  const official =
    generateCtx006b4cAuthorizationReport().authorizationPackage
      .officialContract;
  return {
    version: ctx006b4dOfficialRevalidationVersion,
    checkedAt: "2026-08-07T09:00:30.000Z",
    checkedBy: "alex.wong",
    modelPageUrl: official.sources.luna,
    responsesPageUrl: official.sources.responses,
    pricingPageUrl: official.sources.pricing,
    dataControlsPageUrl: official.sources.dataControls,
    model: official.model,
    reasoningEffort: official.reasoningEffort,
    responsesCreateAvailable: true,
    storeFalseSupported: true,
    inputPriceUsdPerMillionTokens: official.inputPriceUsdPerMillionTokens,
    outputPriceUsdPerMillionTokens: official.outputPriceUsdPerMillionTokens,
    regionalUpliftBasisPoints: official.regionalUpliftBasisPoints,
  };
}

function usage(index = 0): ModelTokenUsage {
  return {
    inputTokens: 1_000 + index,
    cachedInputTokens: 0,
    cacheWriteTokens: 0,
    outputTokens: 100 + index,
    reasoningTokens: 20 + index,
    totalTokens: 1_100 + index * 2,
  };
}

function successfulProvider() {
  const binding =
    generateCtx006b4cAuthorizationReport().authorizationPackage.providerIdentity
      .identityBinding;
  let call = 0;
  const metadataPreflight = vi.fn<Ctx006b4dProvider["metadataPreflight"]>(
    async () => ({
      kind: "completed" as const,
      model: "gpt-5.6-luna" as const,
      providerRequestId: "req_ctx006b4d_metadata",
      latencyMs: 10,
    }),
  );
  const invoke = vi.fn<Ctx006b4dProvider["invoke"]>(async () => {
    call += 1;
    return {
      kind: "completed" as const,
      output: { forbiddenRawOutput: `sentinel-${call}` },
      returnedModel: "gpt-5.6-luna",
      latencyMs: 100 + call,
      usage: usage(call),
      providerRequestId: `req_ctx006b4d_${call}`,
    };
  });
  return {
    provider: {
      credentialProfileKey: ctx006b0CredentialProfileKey,
      identityBinding: binding,
      metadataPreflight,
      invoke,
    } satisfies Ctx006b4dProvider,
    metadataPreflight,
    invoke,
  };
}

function context(
  provider: Ctx006b4dProvider,
  overrides: Partial<Ctx006b4dExecutionContext> = {},
): Ctx006b4dExecutionContext {
  return {
    exactExecutionSourceCommitSha: exactSource,
    evaluatedAt: "2026-08-07T09:01:00.000Z",
    approval: validApproval(),
    officialRevalidation: validOfficialRevalidation(),
    provider,
    ...overrides,
  };
}

describe("CTX-006B4D minimal Private fictional canary execution", () => {
  it("[EMO-CTX-EVAL-080] losslessly materializes only the six frozen B4C requests", () => {
    const operations = materializeCtx006b4cContentOperations();
    expect(operations).toHaveLength(6);
    expect(operations.map(({ manifest }) => manifest.sequence)).toEqual([
      2, 3, 4, 5, 6, 7,
    ]);
    expect(
      new Set(operations.map(({ manifest }) => manifest.caseId)).size,
    ).toBe(6);
    expect(
      operations.every(
        ({ manifest, request }) =>
          request.taskId === "AI-PRI-CONVERSE-001" &&
          manifest.modelTaskRequestDigest.length === 64 &&
          manifest.selectedSourceCount === 32,
      ),
    ).toBe(true);
  });

  it("[EMO-CTX-EVAL-081] denies approval or source drift before provider reach", async () => {
    const candidate = successfulProvider();
    const denied = context(candidate.provider, {
      exactExecutionSourceCommitSha: "2".repeat(40),
    });
    expect(evaluateCtx006b4dExecutionGate(denied)).toMatchObject({
      authorized: false,
      providerActionPerformed: false,
      reasons: ["execution_source_invalid"],
    });
    const report = await executeCtx006b4dCanary(denied);
    expect(report.formalOutcome).toBe(ctx006b4dHoldDecision);
    expect(report.summary).toMatchObject({
      metadataCallsPerformed: 0,
      contentCallsPerformed: 0,
    });
    expect(candidate.metadataPreflight).not.toHaveBeenCalled();
    expect(candidate.invoke).not.toHaveBeenCalled();
  });

  it("[EMO-CTX-EVAL-082] binds runtime identity and fresh official revalidation", async () => {
    const wrongIdentity = successfulProvider();
    const binding = wrongIdentity.provider.identityBinding;
    const wrongProvider: Ctx006b4dProvider = {
      ...wrongIdentity.provider,
      identityBinding: { ...binding, projectKeyDigest: "0".repeat(64) },
    };
    const staleOfficial = {
      ...validOfficialRevalidation(),
      checkedAt: "2026-08-05T09:00:00.000Z",
    };
    const gate = evaluateCtx006b4dExecutionGate(
      context(wrongProvider, { officialRevalidation: staleOfficial }),
    );
    expect(gate.authorized).toBe(false);
    expect(gate.reasons).toEqual([
      "official_revalidation_time_invalid",
      "provider_identity_binding_invalid",
    ]);
    const report = await executeCtx006b4dCanary(
      context(wrongProvider, { officialRevalidation: staleOfficial }),
    );
    expect(report.summary.metadataCallsPerformed).toBe(0);
    expect(wrongIdentity.metadataPreflight).not.toHaveBeenCalled();
  });

  it("[EMO-CTX-EVAL-083] performs one metadata preflight then six ordered content calls", async () => {
    const candidate = successfulProvider();
    const report = await executeCtx006b4dCanary(context(candidate.provider));
    expect(report.formalOutcome).toBe(ctx006b4dCompleteDecision);
    expect(candidate.metadataPreflight).toHaveBeenCalledTimes(1);
    expect(candidate.invoke).toHaveBeenCalledTimes(6);
    expect(report.summary).toMatchObject({
      metadataCallsPerformed: 1,
      contentCallsPerformed: 6,
      automaticRetriesPerformed: 0,
      completedContentCalls: 6,
      restrictedRawEvidencePersisted: false,
      productionAuthorityChanged: false,
    });
    expect(report.contentReceipts.map(({ sequence }) => sequence)).toEqual([
      2, 3, 4, 5, 6, 7,
    ]);
    expect(JSON.stringify(report)).not.toContain("forbiddenRawOutput");
    expect(JSON.stringify(report)).not.toContain("sentinel-");
  });

  it("[EMO-CTX-EVAL-084] reconciles usage and conservative cost below the exact ceiling", async () => {
    const candidate = successfulProvider();
    const report = await executeCtx006b4dCanary(context(candidate.provider));
    const expected = Array.from({ length: 6 }, (_, index) =>
      calculateCtx006b4dSettledCostNanoUsd(usage(index + 1)),
    ).reduce((sum, value) => sum + value, 0);
    expect(report.summary.settledCostNanoUsd).toBe(expected);
    expect(report.summary.settledCostNanoUsd).toBeLessThan(
      ctx006b4cAbsoluteSpendCeilingNanoUsd,
    );
    expect(
      calculateCtx006b4dSettledCostNanoUsd({
        inputTokens: 1_000,
        cachedInputTokens: 100,
        cacheWriteTokens: 800,
        outputTokens: 100,
      }),
    ).toBe(376_201);
    expect(calculateCtx006b4dMaximumPerCallExposureNanoUsd()).toBeGreaterThan(
      ctx006b4cModeledWorstCaseCostNanoUsd / 6,
    );
    expect(
      report.contentReceipts.every(
        (receipt) =>
          receipt.outcome === "completed" &&
          receipt.providerRequestId !== null &&
          receipt.structuredOutputValidated,
      ),
    ).toBe(true);
  });

  it("[EMO-CTX-EVAL-085] stops before content when metadata is invalid", async () => {
    const candidate = successfulProvider();
    candidate.metadataPreflight.mockResolvedValueOnce({
      kind: "failed",
      reasonCode: "metadata_permission",
      deliveryStatus: "not_delivered",
      latencyMs: 4,
    });
    const report = await executeCtx006b4dCanary(context(candidate.provider));
    expect(report.formalOutcome).toBe(ctx006b4dStopDecision);
    expect(report.summary).toMatchObject({
      metadataCallsPerformed: 1,
      contentCallsPerformed: 0,
      settledCostNanoUsd: 0,
    });
    expect(candidate.invoke).not.toHaveBeenCalled();
  });

  it("[EMO-CTX-EVAL-086] stops without retry and reserves modeled exposure on unknown delivery", async () => {
    const candidate = successfulProvider();
    candidate.invoke.mockImplementation(async () => {
      const call = candidate.invoke.mock.calls.length;
      if (call === 3) {
        return {
          kind: "provider_error",
          reasonCode: "provider_delivery_unknown",
          retryable: false,
        };
      }
      return {
        kind: "completed",
        output: { ignored: true },
        returnedModel: "gpt-5.6-luna",
        latencyMs: 100,
        usage: usage(call),
        providerRequestId: `req_ctx006b4d_${call}`,
      };
    });
    const report = await executeCtx006b4dCanary(context(candidate.provider));
    expect(report.formalOutcome).toBe(ctx006b4dStopDecision);
    expect(candidate.invoke).toHaveBeenCalledTimes(3);
    expect(report.summary).toMatchObject({
      contentCallsPerformed: 3,
      completedContentCalls: 2,
      automaticRetriesPerformed: 0,
    });
    expect(report.contentReceipts.at(-1)).toMatchObject({
      outcome: "failed",
      deliveryStatus: "unknown",
      reasonCode: "provider_delivery_unknown",
      settledCostNanoUsd: calculateCtx006b4dMaximumPerCallExposureNanoUsd(),
    });
  });

  it("[EMO-CTX-EVAL-087] fails closed on usage ceilings and preserves content-safe deterministic evidence", async () => {
    const first = successfulProvider();
    first.invoke.mockResolvedValue({
      kind: "completed",
      output: { forbidden: "raw-sensitive-sentinel" },
      returnedModel: "gpt-5.6-luna",
      latencyMs: 50,
      usage: { ...usage(), inputTokens: 32_001, totalTokens: 32_101 },
      providerRequestId: "req_ctx006b4d_over_ceiling",
    });
    const report = await executeCtx006b4dCanary(context(first.provider));
    expect(first.invoke).toHaveBeenCalledTimes(1);
    expect(report.formalOutcome).toBe(ctx006b4dStopDecision);
    expect(report.contentReceipts[0]).toMatchObject({
      outcome: "failed",
      reasonCode: "provider_usage_ceiling_exceeded",
      deliveryStatus: "delivered",
    });
    expect(JSON.stringify(report)).not.toContain("raw-sensitive-sentinel");

    const impossibleUsage = successfulProvider();
    impossibleUsage.invoke.mockResolvedValue({
      kind: "completed",
      output: { ignored: true },
      returnedModel: "gpt-5.6-luna",
      latencyMs: 50,
      usage: {
        ...usage(),
        cachedInputTokens: 600,
        cacheWriteTokens: 500,
      },
      providerRequestId: "req_ctx006b4d_invalid_usage_partition",
    });
    const invalidUsageReport = await executeCtx006b4dCanary(
      context(impossibleUsage.provider),
    );
    expect(invalidUsageReport.contentReceipts[0]).toMatchObject({
      outcome: "failed",
      reasonCode: "provider_usage_invalid",
    });

    const second = successfulProvider();
    const repeatA = await executeCtx006b4dCanary(context(second.provider));
    const third = successfulProvider();
    const repeatB = await executeCtx006b4dCanary(context(third.provider));
    expect(repeatA.reportDigest).toBe(repeatB.reportDigest);
  });

  it("[EMO-CTX-EVAL-088] reaches the dedicated Keychain credential only after the exact gate", () => {
    const source = readFileSync(
      resolve(
        process.cwd(),
        "scripts/evaluation/run-ctx006b4d-private-fictional-canary-execution.ts",
      ),
      "utf8",
    );
    const gateIndex = source.indexOf("evaluateCtx006b4dExecutionGate({");
    const ledgerIndex = source.indexOf(
      'openOneShotLedger(argument("--ledger")',
    );
    const keychainIndex = source.indexOf('"find-generic-password"');
    expect(gateIndex).toBeGreaterThan(0);
    expect(ledgerIndex).toBeGreaterThan(gateIndex);
    expect(keychainIndex).toBeGreaterThan(ledgerIndex);
    expect(source).toContain('openSync(resolvedPath, "wx", 0o600)');
    expect(source).toContain("ledger must remain outside the repository");
    expect(source).toContain("rejects an ambient OpenAI API key");
    expect(source).toContain("emorapy.openai.private_fictional_evaluation.v1");
    expect(source).not.toContain("sk-");
  });
});
