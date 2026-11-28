import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { format } from "prettier";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import historicalReport from "../fixtures/mem001f4e-living-memory-provider-authorization-report.json";

import {
  assertMem001f4eFrozenInputs,
  assertMem001f4eZeroNetworkEnvironment,
  evaluateMem001f4eApproval,
  generateMem001f4eAuthorizationReport,
  mem001f4eAbsoluteSpendCeilingNanoUsd,
  mem001f4eApprovalVersion,
  mem001f4eAuthorizationStatement,
  mem001f4eMaximumContentCalls,
  mem001f4eNotAfter,
  renderMem001f4eAuthorizationReport,
  type Mem001f4eApprovalRecord,
} from "../../scripts/evaluation/mem001f4e-living-memory-provider-authorization-package";
import { generateMem001f2AuthorizationReport } from "../../scripts/evaluation/mem001f2-living-memory-provider-authorization-package";

const reportPath = resolve(
  process.cwd(),
  "tests/fixtures/mem001f4e-living-memory-provider-authorization-report.json",
);
const fetchSpy = vi.fn(() => {
  throw new Error("Network access is forbidden.");
});

beforeAll(() => vi.stubGlobal("fetch", fetchSpy));
afterAll(() => vi.unstubAllGlobals());

function sha256(value: string | Buffer) {
  return createHash("sha256").update(value).digest("hex");
}

function expectedCurrentReport() {
  const expected = structuredClone(historicalReport);
  // Only source fingerprints and their dependent digests may evolve here.
  // Paths, ordering, execution contract, policy and activation remain frozen.
  const source = expected.authorizationPackage.exactSource;
  for (const binding of source.bindings) {
    binding.sha256 = sha256(readFileSync(resolve(process.cwd(), binding.path)));
  }
  source.bindingsDigest = sha256(JSON.stringify(source.bindings));
  expected.packageDigest = sha256(
    JSON.stringify(expected.authorizationPackage),
  );
  return expected;
}

function assertCurrentReport(report: unknown) {
  expect(report).toEqual(expectedCurrentReport());
}

function validApproval(): Mem001f4eApprovalRecord {
  const report = generateMem001f4eAuthorizationReport();
  return {
    approvalVersion: mem001f4eApprovalVersion,
    authorizationStatement: mem001f4eAuthorizationStatement,
    packageDigest: report.packageDigest,
    exactExecutionSourceDigest:
      report.authorizationPackage.exactSource.bindingsDigest,
    organizationIdDigest: "2".repeat(64),
    projectIdDigest: "3".repeat(64),
    maximumSpendNanoUsd: mem001f4eAbsoluteSpendCeilingNanoUsd,
    approvedAt: "2026-08-12T09:00:00.000Z",
    executionNotAfter: mem001f4eNotAfter,
    fictionalOnlyAccepted: true,
    storeFalseNotZdrAccepted: true,
    providerRetentionAccepted: true,
    zeroRetryAndTerminalUnknownAccepted: true,
    soloReviewClaimLimitAccepted: true,
  };
}

describe("MEM-001F4E immutable provider authorization package", () => {
  it("[EMO-MEM-EVAL-110] binds admitted F1, F3B, F4B, F4D, and exact current source", () => {
    expect(() => assertMem001f4eFrozenInputs()).not.toThrow();
    const value = generateMem001f4eAuthorizationReport().authorizationPackage;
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
    expect(value.qualifiedF4D).toMatchObject({
      candidateId: "minimal_provider_visible_public_realizer_projection_v1",
      formalResult: "admit_mem001f4d_to_final_paid_fictional_package",
      p0FailureCount: 0,
    });
    const paths = value.exactSource.bindings.map((entry) => entry.path);
    expect(new Set(paths).size).toBe(paths.length);
    expect(paths).toEqual(
      expect.arrayContaining([
        "tests/fixtures/mem001f3b-server-owned-semantic-payload-report.json",
        "tests/fixtures/mem001f4b-server-owned-public-realizer-payload-report.json",
        "tests/fixtures/mem001f4d-provider-visible-public-realizer-projection-report.json",
        "src/server/domain/living-memory/living-memory-shared-semantic-payload-candidate.ts",
        "src/server/domain/living-memory/living-memory-public-realizer-payload-candidate.ts",
        "scripts/evaluation/mem001f4e-living-memory-provider-execution.ts",
        "scripts/evaluation/mem001f4e-living-memory-human-review-finalizer.ts",
      ]),
    );
    expect(value.exactSource.bindingsDigest).toMatch(/^[a-f0-9]{64}$/);
    expect(value.exactSource.executionContractDigest).toMatch(/^[a-f0-9]{64}$/);
  });

  it("[EMO-MEM-EVAL-111] freezes all strata, balanced directions, and four exact role pairs", () => {
    const selected =
      generateMem001f4eAuthorizationReport().authorizationPackage.frozenF1
        .selectedScenarios;
    expect(new Set(selected.map(([id]) => id)).size).toBe(8);
    expect(selected.filter(([, role]) => role === "forward")).toHaveLength(6);
    expect(selected.filter(([, role]) => role === "swapped")).toHaveLength(6);
    const counts = new Map<string, number>();
    for (const [id] of selected) counts.set(id, (counts.get(id) ?? 0) + 1);
    expect([...counts.values()].filter((count) => count === 2)).toHaveLength(4);
    expect(selected[0]).toEqual(["mem001f1_trauma_resonance", "swapped"]);
  });

  it("[EMO-MEM-EVAL-112] freezes a serial 58-call Luna-High no-tool graph", () => {
    const value = generateMem001f4eAuthorizationReport().authorizationPackage;
    expect(value.counts).toEqual({
      metadataPreflight: 1,
      contentBearingMaximum: mem001f4eMaximumContentCalls,
      semantic: 12,
      publicControl: 12,
      publicCandidate: 12,
      ownerSidecars: 22,
      humanReviewPackets: 12,
      humanRatedArtifacts: 46,
    });
    expect(value.executionContract.operationManifest).toHaveLength(58);
    expect(value.executionContract).toMatchObject({
      requestOrder:
        "fail_fast_scenario_first_then_scenario_serial_stage_serial",
      sharedSemanticProviderOutput: "living_memory_shared_semantic_payload.v1",
      serverComposesCanonicalSemanticPlan: true,
      publicRealizerProviderOutput: "living_memory_public_realizer_payload.v1",
      publicRealizerProviderInput:
        "minimal_provider_visible_public_realizer_projection_v1",
      providerSurfaceIncludesInstructionsAndRequest: true,
      serverComposesCanonicalPublicRealizer: true,
      automaticRetryCount: 0,
    });
    expect(value.executionContract.instructions.publicRealizer).not.toMatch(
      /hidden context|private context|use_private_context|public-atom|constraint text/i,
    );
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
      "macos-keychain://login/emorapy.openai.private_fictional_evaluation.f4e.v1?account=openai_emorapy_project",
    );
  });

  it("[EMO-MEM-EVAL-113] binds current pricing, retention, spend, and operational stops", () => {
    const value = generateMem001f4eAuthorizationReport().authorizationPackage;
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

  it("[EMO-MEM-EVAL-114] freezes human thresholds without provider self-grading", () => {
    const review =
      generateMem001f4eAuthorizationReport().authorizationPackage.humanReview;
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

  it("[EMO-MEM-EVAL-115] denies credentials and requires exact positive approval", () => {
    expect(() =>
      assertMem001f4eZeroNetworkEnvironment({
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
    expect(evaluateMem001f4eApproval(record, context)).toEqual({
      authorized: true,
      providerActionPerformed: false,
    });
    expect(
      evaluateMem001f4eApproval(
        { ...record, packageDigest: "0".repeat(64) },
        context,
      ),
    ).toEqual({ authorized: false, providerActionPerformed: false });
    expect(
      evaluateMem001f4eApproval(record, {
        ...context,
        exactExecutionSourceDigest: "1".repeat(64),
      }),
    ).toEqual({ authorized: false, providerActionPerformed: false });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("preserves the historical receipt bytes and self-consistent digests", () => {
    expect(sha256(readFileSync(reportPath))).toBe(
      "1edbdcf36e9012b97fb0ce893fef53beec2b2cb37a99be6a04eb19c2458ce48f",
    );
    expect(historicalReport.packageDigest).toBe(
      sha256(JSON.stringify(historicalReport.authorizationPackage)),
    );
    expect(
      historicalReport.authorizationPackage.exactSource.bindingsDigest,
    ).toBe(
      sha256(
        JSON.stringify(
          historicalReport.authorizationPackage.exactSource.bindings,
        ),
      ),
    );
  });

  it("[EMO-MEM-EVAL-116 through 117] binds current fingerprints without changing the inactive contract", async () => {
    const rendered = await renderMem001f4eAuthorizationReport();
    assertCurrentReport(generateMem001f4eAuthorizationReport());
    expect(rendered).toBe(
      await format(JSON.stringify(expectedCurrentReport()), {
        parser: "json",
        endOfLine: "lf",
      }),
    );
    expect(rendered).not.toMatch(
      /private-canary-|personal_input_|supportImplication|currentRequestText|publicContextText/i,
    );
    expect(
      generateMem001f4eAuthorizationReport().authorizationPackage.activation,
    ).toEqual({
      metadataPreflightAuthorized: false,
      paidExecutionAuthorized: false,
      humanReviewAuthorized: true,
      providerActionPerformed: false,
    });
  });

  it.each([
    "missing binding",
    "wrong file digest",
    "wrong aggregate digest",
    "activation drift",
  ])("rejects current-report %s", (mutation) => {
    const altered = expectedCurrentReport();
    const source = altered.authorizationPackage.exactSource;
    const firstBinding = source.bindings[0];
    if (!firstBinding) throw new Error("Expected a source binding.");
    if (mutation === "missing binding") source.bindings.pop();
    if (mutation === "wrong file digest") firstBinding.sha256 = "0".repeat(64);
    if (mutation === "wrong aggregate digest")
      source.bindingsDigest = "0".repeat(64);
    if (mutation === "activation drift")
      altered.authorizationPackage.activation.paidExecutionAuthorized = true;
    // Even a self-consistent package digest cannot authorize a changed contract.
    altered.packageDigest = sha256(
      JSON.stringify(altered.authorizationPackage),
    );
    expect(() => assertCurrentReport(altered)).toThrow();
  });

  it.each([
    "historical package and source",
    "historical package",
    "historical source",
  ])("rejects %s approval reuse inside the original time window", (reuse) => {
    const record = { ...validApproval() };
    const current = generateMem001f4eAuthorizationReport();
    expect(current.packageDigest).not.toBe(historicalReport.packageDigest);
    expect(current.authorizationPackage.exactSource.bindingsDigest).not.toBe(
      historicalReport.authorizationPackage.exactSource.bindingsDigest,
    );
    if (reuse !== "historical source")
      record.packageDigest = historicalReport.packageDigest;
    if (reuse !== "historical package") {
      record.exactExecutionSourceDigest =
        historicalReport.authorizationPackage.exactSource.bindingsDigest;
    }
    expect(
      evaluateMem001f4eApproval(record, {
        evaluatedAt: "2026-08-12T09:01:00.000Z",
        exactExecutionSourceDigest: record.exactExecutionSourceDigest,
        organizationIdDigest: record.organizationIdDigest,
        projectIdDigest: record.projectIdDigest,
      }),
    ).toEqual({ authorized: false, providerActionPerformed: false });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("rejects expired approval even for matching current source", () => {
    const record = validApproval();
    expect(
      evaluateMem001f4eApproval(record, {
        evaluatedAt: "2026-08-21T00:00:00.000Z",
        exactExecutionSourceDigest: record.exactExecutionSourceDigest,
        organizationIdDigest: record.organizationIdDigest,
        projectIdDigest: record.projectIdDigest,
      }),
    ).toEqual({ authorized: false, providerActionPerformed: false });
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
