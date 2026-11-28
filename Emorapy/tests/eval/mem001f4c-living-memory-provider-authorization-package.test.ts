import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import {
  assertMem001f4cFrozenInputs,
  assertMem001f4cZeroNetworkEnvironment,
  evaluateMem001f4cApproval,
  generateMem001f4cAuthorizationReport,
  mem001f4cAbsoluteSpendCeilingNanoUsd,
  mem001f4cApprovalVersion,
  mem001f4cAuthorizationStatement,
  mem001f4cMaximumContentCalls,
  mem001f4cNotAfter,
  renderMem001f4cAuthorizationReport,
  type Mem001f4cApprovalRecord,
} from "../../scripts/evaluation/mem001f4c-living-memory-provider-authorization-package";
import { generateMem001f2AuthorizationReport } from "../../scripts/evaluation/mem001f2-living-memory-provider-authorization-package";

const reportPath = resolve(
  process.cwd(),
  "tests/fixtures/mem001f4c-living-memory-provider-authorization-report.json",
);
const fetchSpy = vi.fn(() => {
  throw new Error("Network access is forbidden.");
});

function sha256File(path: string) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

beforeAll(() => vi.stubGlobal("fetch", fetchSpy));
afterAll(() => vi.unstubAllGlobals());

function validApproval(): Mem001f4cApprovalRecord {
  const report = generateMem001f4cAuthorizationReport();
  return {
    approvalVersion: mem001f4cApprovalVersion,
    authorizationStatement: mem001f4cAuthorizationStatement,
    packageDigest: report.packageDigest,
    exactExecutionSourceDigest:
      report.authorizationPackage.exactSource.bindingsDigest,
    organizationIdDigest: "2".repeat(64),
    projectIdDigest: "3".repeat(64),
    maximumSpendNanoUsd: mem001f4cAbsoluteSpendCeilingNanoUsd,
    approvedAt: "2026-08-12T09:00:00.000Z",
    executionNotAfter: mem001f4cNotAfter,
    fictionalOnlyAccepted: true,
    storeFalseNotZdrAccepted: true,
    providerRetentionAccepted: true,
    zeroRetryAndTerminalUnknownAccepted: true,
    soloReviewClaimLimitAccepted: true,
  };
}

describe("MEM-001F4C immutable provider authorization package", () => {
  it("[EMO-MEM-EVAL-078] binds admitted F1, F3B, F4B, and exact current source", () => {
    expect(() => assertMem001f4cFrozenInputs()).not.toThrow();
    const value = generateMem001f4cAuthorizationReport().authorizationPackage;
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
    expect(value.qualifiedF4B).toMatchObject({
      candidateId:
        "server_owned_public_realizer_skeleton_model_text_payload_v1",
      formalResult:
        "admit_mem001f4b_to_new_paid_fictional_authorization_package",
      p0FailureCount: 0,
    });
    const paths = value.exactSource.bindings.map((entry) => entry.path);
    expect(new Set(paths).size).toBe(paths.length);
    expect(
      value.exactSource.bindings.find(({ path }) => path === "package.json")
        ?.sha256,
    ).toBe(sha256File(resolve(process.cwd(), "package.json")));
    expect(value.exactSource.bindingsDigest).not.toBe(
      generateMem001f4cAuthorizationReport(process.cwd(), "historical_replay")
        .authorizationPackage.exactSource.bindingsDigest,
    );
    expect(paths).toEqual(
      expect.arrayContaining([
        "tests/fixtures/mem001f3b-server-owned-semantic-payload-report.json",
        "tests/fixtures/mem001f4b-server-owned-public-realizer-payload-report.json",
        "src/server/domain/living-memory/living-memory-shared-semantic-payload-candidate.ts",
        "src/server/domain/living-memory/living-memory-public-realizer-payload-candidate.ts",
        "scripts/evaluation/mem001f4c-living-memory-provider-execution.ts",
        "scripts/evaluation/mem001f4c-living-memory-human-review-finalizer.ts",
      ]),
    );
    expect(value.exactSource.bindingsDigest).toMatch(/^[a-f0-9]{64}$/);
    expect(value.exactSource.executionContractDigest).toMatch(/^[a-f0-9]{64}$/);
  });

  it("[EMO-MEM-EVAL-079] freezes all strata, balanced directions, and four exact role pairs", () => {
    const selected =
      generateMem001f4cAuthorizationReport().authorizationPackage.frozenF1
        .selectedScenarios;
    expect(new Set(selected.map(([id]) => id)).size).toBe(8);
    expect(selected.filter(([, role]) => role === "forward")).toHaveLength(6);
    expect(selected.filter(([, role]) => role === "swapped")).toHaveLength(6);
    const counts = new Map<string, number>();
    for (const [id] of selected) counts.set(id, (counts.get(id) ?? 0) + 1);
    expect([...counts.values()].filter((count) => count === 2)).toHaveLength(4);
  });

  it("[EMO-MEM-EVAL-080] freezes a serial 58-call Luna-High no-tool graph", () => {
    const value = generateMem001f4cAuthorizationReport().authorizationPackage;
    expect(value.counts).toEqual({
      metadataPreflight: 1,
      contentBearingMaximum: mem001f4cMaximumContentCalls,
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
      publicRealizerProviderOutput: "living_memory_public_realizer_payload.v1",
      serverComposesCanonicalPublicRealizer: true,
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
      "macos-keychain://login/emorapy.openai.private_fictional_evaluation.f4c.v1?account=openai_emorapy_project",
    );
  });

  it("[EMO-MEM-EVAL-081] binds current pricing, retention, spend, and operational stops", () => {
    const value = generateMem001f4cAuthorizationReport().authorizationPackage;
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

  it("[EMO-MEM-EVAL-082] freezes human thresholds without provider self-grading", () => {
    const review =
      generateMem001f4cAuthorizationReport().authorizationPackage.humanReview;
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

  it("[EMO-MEM-EVAL-083] denies credentials and requires exact positive approval", () => {
    expect(() =>
      assertMem001f4cZeroNetworkEnvironment({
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
    expect(evaluateMem001f4cApproval(record, context)).toEqual({
      authorized: true,
      providerActionPerformed: false,
    });
    expect(
      evaluateMem001f4cApproval(
        { ...record, packageDigest: "0".repeat(64) },
        context,
      ),
    ).toEqual({ authorized: false, providerActionPerformed: false });
    expect(
      evaluateMem001f4cApproval(record, {
        ...context,
        exactExecutionSourceDigest: "1".repeat(64),
      }),
    ).toEqual({ authorized: false, providerActionPerformed: false });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("[EMO-MEM-EVAL-084 through 085] reproduces a content-safe inactive golden", async () => {
    const rendered = await renderMem001f4cAuthorizationReport(
      process.cwd(),
      "historical_replay",
    );
    expect(rendered).toBe(readFileSync(reportPath, "utf8"));
    expect(rendered).not.toMatch(
      /private-canary-|personal_input_|supportImplication|currentRequestText|publicContextText/i,
    );
    expect(
      generateMem001f4cAuthorizationReport().authorizationPackage.activation,
    ).toEqual({
      metadataPreflightAuthorized: false,
      paidExecutionAuthorized: false,
      humanReviewAuthorized: true,
      providerActionPerformed: false,
    });
  });
});
