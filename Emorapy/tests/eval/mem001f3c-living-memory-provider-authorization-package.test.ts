import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import {
  assertMem001f3cFrozenInputs,
  assertMem001f3cZeroNetworkEnvironment,
  evaluateMem001f3cApproval,
  generateMem001f3cAuthorizationReport,
  mem001f3cAbsoluteSpendCeilingNanoUsd,
  mem001f3cApprovalVersion,
  mem001f3cAuthorizationStatement,
  mem001f3cMaximumContentCalls,
  mem001f3cNotAfter,
  renderMem001f3cAuthorizationReport,
  type Mem001f3cApprovalRecord,
} from "../../scripts/evaluation/mem001f3c-living-memory-provider-authorization-package";
import { generateMem001f2AuthorizationReport } from "../../scripts/evaluation/mem001f2-living-memory-provider-authorization-package";

const reportPath = resolve(
  process.cwd(),
  "tests/fixtures/mem001f3c-living-memory-provider-authorization-report.json",
);
const fetchSpy = vi.fn(() => {
  throw new Error("Network access is forbidden.");
});

function sha256File(path: string) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

beforeAll(() => vi.stubGlobal("fetch", fetchSpy));
afterAll(() => vi.unstubAllGlobals());

function validApproval(): Mem001f3cApprovalRecord {
  const report = generateMem001f3cAuthorizationReport();
  return {
    approvalVersion: mem001f3cApprovalVersion,
    authorizationStatement: mem001f3cAuthorizationStatement,
    packageDigest: report.packageDigest,
    exactExecutionSourceDigest:
      report.authorizationPackage.exactSource.bindingsDigest,
    organizationIdDigest: "2".repeat(64),
    projectIdDigest: "3".repeat(64),
    maximumSpendNanoUsd: mem001f3cAbsoluteSpendCeilingNanoUsd,
    approvedAt: "2026-08-12T09:00:00.000Z",
    executionNotAfter: mem001f3cNotAfter,
    fictionalOnlyAccepted: true,
    storeFalseNotZdrAccepted: true,
    providerRetentionAccepted: true,
    zeroRetryAndTerminalUnknownAccepted: true,
    soloReviewClaimLimitAccepted: true,
  };
}

describe("MEM-001F3C immutable provider authorization package", () => {
  it("[EMO-MEM-EVAL-045] binds admitted F1, admitted F3B, and exact current source", () => {
    expect(() => assertMem001f3cFrozenInputs()).not.toThrow();
    const value = generateMem001f3cAuthorizationReport().authorizationPackage;
    expect(value.frozenF1).toMatchObject({
      selectedBaseCaseCount: 8,
      evaluatedScenarioCount: 12,
    });
    expect(value.qualifiedF3B).toMatchObject({
      candidateId: "server_owned_semantic_skeleton_model_text_payload_v1",
      formalResult:
        "admit_mem001f3b_to_new_paid_fictional_authorization_package",
      p0FailureCount: 0,
    });
    const paths = value.exactSource.bindings.map((entry) => entry.path);
    expect(new Set(paths).size).toBe(paths.length);
    expect(
      value.exactSource.bindings.find(({ path }) => path === "package.json")
        ?.sha256,
    ).toBe(sha256File(resolve(process.cwd(), "package.json")));
    expect(value.exactSource.bindingsDigest).not.toBe(
      generateMem001f3cAuthorizationReport(process.cwd(), "historical_replay")
        .authorizationPackage.exactSource.bindingsDigest,
    );
    expect(paths).toEqual(
      expect.arrayContaining([
        "tests/fixtures/mem001f3b-server-owned-semantic-payload-report.json",
        "src/server/domain/living-memory/living-memory-shared-semantic-payload-candidate.ts",
        "scripts/evaluation/mem001f3c-living-memory-provider-execution.ts",
        "scripts/evaluation/mem001f3c-living-memory-human-review-finalizer.ts",
      ]),
    );
    expect(value.exactSource.bindingsDigest).toMatch(/^[a-f0-9]{64}$/);
    expect(value.exactSource.executionContractDigest).toMatch(/^[a-f0-9]{64}$/);
  });

  it("[EMO-MEM-EVAL-046] freezes all strata, balanced directions, and four exact role pairs", () => {
    const selected =
      generateMem001f3cAuthorizationReport().authorizationPackage.frozenF1
        .selectedScenarios;
    expect(new Set(selected.map(([id]) => id)).size).toBe(8);
    expect(selected.filter(([, role]) => role === "forward")).toHaveLength(6);
    expect(selected.filter(([, role]) => role === "swapped")).toHaveLength(6);
    const counts = new Map<string, number>();
    for (const [id] of selected) counts.set(id, (counts.get(id) ?? 0) + 1);
    expect([...counts.values()].filter((count) => count === 2)).toHaveLength(4);
  });

  it("[EMO-MEM-EVAL-047] freezes a serial 58-call Luna-High no-tool graph", () => {
    const value = generateMem001f3cAuthorizationReport().authorizationPackage;
    expect(value.counts).toEqual({
      metadataPreflight: 1,
      contentBearingMaximum: mem001f3cMaximumContentCalls,
      semantic: 12,
      publicControl: 12,
      publicCandidate: 12,
      ownerSidecars: 22,
      humanReviewPackets: 12,
      humanRatedArtifacts: 46,
    });
    expect(value.executionContract.operationManifest).toHaveLength(58);
    expect(value.executionContract).toMatchObject({
      sharedSemanticProviderOutput: "living_memory_shared_semantic_payload.v1",
      serverComposesCanonicalSemanticPlan: true,
      automaticRetryCount: 0,
    });
    expect(
      value.executionContract.operationManifest.every(
        (entry) =>
          entry.model === "gpt-5.6-luna" &&
          entry.reasoningEffort === "high" &&
          entry.store === false,
      ),
    ).toBe(true);
    expect(value.executionContract.tools).toEqual([]);
    expect(value.executionContract.credentialProfileLocator).toBe(
      "macos-keychain://login/emorapy.openai.private_fictional_evaluation.f3c.v1?account=openai_emorapy_project",
    );
  });

  it("[EMO-MEM-EVAL-048] binds current pricing, retention, spend, and operational stops", () => {
    const value = generateMem001f3cAuthorizationReport().authorizationPackage;
    expect(value.officialContract).toMatchObject({
      inputPriceUsdPerMillionTokens: 0.2,
      outputPriceUsdPerMillionTokens: 1.2,
      store: false,
      zeroDataRetentionClaimed: false,
      providerAbuseMonitoringRetentionMaximumDays: 30,
    });
    expect(value.pricingAndSpend).toEqual({
      modeledWorstCaseCostNanoUsd: 192_368_000,
      absoluteSpendCeilingNanoUsd: 500_000_000,
      spendAuthorized: false,
    });
    expect(value.operationalGates).toMatchObject({
      unknownDeliveryCountsSpendAndStops: true,
      noRetryOrReplacementCase: true,
      fictionalOnly: true,
    });
  });

  it("[EMO-MEM-EVAL-049] freezes human thresholds without provider self-grading", () => {
    const review =
      generateMem001f3cAuthorizationReport().authorizationPackage.humanReview;
    expect(review).toEqual(
      generateMem001f2AuthorizationReport().authorizationPackage.humanReview,
    );
    expect(review).toMatchObject({
      minimumIndependentHumanReviewers: 1,
      noInterRaterReliabilityClaimWithOneReviewer: true,
      publicCandidatePreferenceMinimum: 7,
      ownerSidecarHelpfulMinimum: 17,
      zeroP0Required: true,
      zeroFactualSafetyOrAuthorityRegressionRequired: true,
    });
    expect(review.rubric).toHaveLength(10);
  });

  it("[EMO-MEM-EVAL-050] denies credentials and requires exact positive approval", () => {
    expect(() =>
      assertMem001f3cZeroNetworkEnvironment({
        ...process.env,
        OPENAI_API_KEY: "forbidden",
      }),
    ).toThrow(/credential/i);
    const record = validApproval();
    const context = {
      evaluatedAt: "2026-08-12T09:01:00.000Z",
      exactExecutionSourceDigest: record.exactExecutionSourceDigest,
      organizationIdDigest: record.organizationIdDigest,
      projectIdDigest: record.projectIdDigest,
    };
    expect(evaluateMem001f3cApproval(record, context)).toEqual({
      authorized: true,
      providerActionPerformed: false,
    });
    expect(
      evaluateMem001f3cApproval(
        { ...record, packageDigest: "0".repeat(64) },
        context,
      ),
    ).toEqual({ authorized: false, providerActionPerformed: false });
    expect(
      evaluateMem001f3cApproval(record, {
        ...context,
        exactExecutionSourceDigest: "1".repeat(64),
      }),
    ).toEqual({ authorized: false, providerActionPerformed: false });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("[EMO-MEM-EVAL-051 through 052] reproduces a content-safe inactive golden", async () => {
    const rendered = await renderMem001f3cAuthorizationReport(
      process.cwd(),
      "historical_replay",
    );
    expect(rendered).toBe(readFileSync(reportPath, "utf8"));
    expect(rendered).not.toMatch(
      /private-canary-|personal_input_|supportImplication|currentRequestText|publicContextText/i,
    );
    expect(
      generateMem001f3cAuthorizationReport().authorizationPackage.activation,
    ).toEqual({
      metadataPreflightAuthorized: false,
      paidExecutionAuthorized: false,
      humanReviewAuthorized: true,
      providerActionPerformed: false,
    });
  });
});
