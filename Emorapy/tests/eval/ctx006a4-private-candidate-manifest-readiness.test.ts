import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { assertCtx006a3Cap24ControlIdentity } from "../../scripts/evaluation/ctx006a3-private-cap48-independent-holdout";
import {
  assertCtx006a4ImmutableControls,
  assertCtx006a4ZeroNetworkEnvironment,
  ctx006a4CandidateIds,
  ctx006a4CandidateManifest,
  ctx006a4ControlBindings,
  ctx006a4CriterionIds,
  ctx006a4ForbiddenProviderEnvironmentNames,
  ctx006a4SharedRubric,
  generateCtx006a4ReadinessReport,
  renderCtx006a4ReadinessReport,
  type Ctx006a4Manifest,
} from "../../scripts/evaluation/ctx006a4-private-candidate-manifest-readiness";

const reportPath = resolve(
  process.cwd(),
  "tests/fixtures/ctx006a4-private-candidate-readiness-report.json",
);

function mutableManifest() {
  return structuredClone(
    ctx006a4CandidateManifest,
  ) as unknown as Ctx006a4Manifest;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("CTX-006A4 Private candidate manifest readiness", () => {
  it("freezes exactly four candidates and one complete ordered rubric", () => {
    expect(ctx006a4CandidateIds).toEqual([
      "repaired_exact_cap24_control",
      "admitted_exact_cap48",
      "provider_native_item_transport",
      "private_server_side_compaction",
    ]);
    expect(
      ctx006a4CandidateManifest.candidates.map((item) => item.candidateId),
    ).toEqual(ctx006a4CandidateIds);
    expect(
      ctx006a4CandidateManifest.candidates.map((item) => item.messageCap),
    ).toEqual([24, 48, null, null]);
    expect(ctx006a4SharedRubric.map((item) => item.criterionId)).toEqual(
      ctx006a4CriterionIds,
    );
    expect(ctx006a4SharedRubric).toHaveLength(12);
    expect(Object.isFrozen(ctx006a4CandidateManifest)).toBe(true);
    expect(Object.isFrozen(ctx006a4CandidateManifest.candidates[0])).toBe(true);
  });

  it("binds all four immutable reports to exact files and decisions", () => {
    expect(ctx006a4ControlBindings).toHaveLength(4);
    expect(() => assertCtx006a4ImmutableControls()).not.toThrow();
    expect(
      ctx006a4ControlBindings.map((item) => item.reportFileSha256),
    ).toEqual([
      "46e9d27c3fc5d0283ea3139b7c8bc5f5ad90ccba3f4aa3be7f607f9ff719fbfa",
      "33cf6e611789ce8581976bcf76b24bd2527a1d8fa546a751f91b4e5cd896f9ca",
      "25489b3745b0fb29504c999d38546025d096d7154a96336e1199488687d7761d",
      "19a4a195e6ce8a9abcbb1cad04788e651c718ba82ea0a87081cbe0cb845d1908",
    ]);
  });

  it("keeps cap 24 identical and cap 48 explicitly schema-incompatible", () => {
    expect(() => assertCtx006a3Cap24ControlIdentity()).not.toThrow();
    const report = generateCtx006a4ReadinessReport();
    expect(report.candidates[0]?.readiness).toMatchObject({
      zeroNetworkEvaluationReady: true,
      productionCompatibility: "current_schema_compatible_control",
    });
    expect(report.candidates[1]?.readiness).toMatchObject({
      zeroNetworkEvaluationReady: true,
      productionCompatibility:
        "current_schema_incompatible_source_content_item_cap_32",
    });
  });

  it("returns the truthful blocking decision without selecting a winner", () => {
    const report = generateCtx006a4ReadinessReport();
    expect(report.manifestDigest).toBe(
      "eac0d14193d42c820e65082ccf2cd0170afd4b07dad1a5c4da2e6a89d8b3ed35",
    );
    expect(report.summary).toEqual({
      candidateCount: 4,
      manifestIncludedCount: 4,
      zeroNetworkReadyCandidateIds: [
        "repaired_exact_cap24_control",
        "admitted_exact_cap48",
      ],
      ctx006bDesignEligibleCandidateIds: [
        "repaired_exact_cap24_control",
        "admitted_exact_cap48",
      ],
      blockingCandidateIds: [
        "provider_native_item_transport",
        "private_server_side_compaction",
      ],
      productionSchemaChangeAuthorized: false,
      paidExecutionAuthorized: false,
      winnerSelected: false,
      decision: "candidate_manifest_frozen_with_blocking_zero_network_gaps",
    });
  });

  it("records exact native and compaction blockers instead of synthetic pass", () => {
    const report = generateCtx006a4ReadinessReport();
    expect(report.candidates[2]?.blockerCodes).toEqual([
      "operational_provider_replay_profile_unavailable",
      "provider_native_product_mapper_missing",
      "provider_native_zero_network_roundtrip_missing",
    ]);
    expect(report.candidates[3]?.blockerCodes).toEqual([
      "compaction_artifact_replay_lifecycle_missing",
      "compaction_artifact_source_coverage_missing",
      "compaction_fake_transport_missing",
      "compaction_generation_matrix_missing",
      "opaque_compaction_eligibility_unreachable",
    ]);
    expect(
      report.candidates
        .slice(2)
        .every((item) => !item.readiness.zeroNetworkEvaluationReady),
    ).toBe(true);
  });

  it("leaves provider-only count, cost, and latency fields future-evidence-required", () => {
    for (const candidate of ctx006a4CandidateManifest.candidates) {
      for (const criterionId of [
        "provider_input_count_truth",
        "cost_truth",
        "latency_truth",
      ] as const) {
        expect(
          candidate.criterionResults.find(
            (result) => result.criterionId === criterionId,
          ),
        ).toMatchObject({
          status: "future_evidence_required",
          blockerCode: null,
        });
      }
    }
  });

  it("rejects candidate injection, stale controls, false promotion, and source-policy mutation", () => {
    const injected = mutableManifest();
    (injected.candidates as unknown as unknown[]).push(
      structuredClone(injected.candidates[0]),
    );
    expect(() => generateCtx006a4ReadinessReport(injected)).toThrow(
      /candidate count/i,
    );

    const stale = mutableManifest();
    (stale.controls[3] as { reportFileSha256: string }).reportFileSha256 =
      "0".repeat(64);
    expect(() => generateCtx006a4ReadinessReport(stale)).toThrow(/controls/i);

    const promoted = mutableManifest();
    (
      promoted.candidates[2]!.readiness as {
        zeroNetworkEvaluationReady: boolean;
        eligibleForSeparateCtx006bDesign: boolean;
      }
    ).zeroNetworkEvaluationReady = true;
    expect(() => generateCtx006a4ReadinessReport(promoted)).toThrow(
      /promoted independently/i,
    );

    const weakened = mutableManifest();
    const sourceClosure = weakened.candidates[2]!.criterionResults[0]! as {
      status: "satisfied" | "blocked" | "future_evidence_required";
      blockerCode: string | null;
    };
    sourceClosure.status = "satisfied";
    sourceClosure.blockerCode = null;
    expect(() => generateCtx006a4ReadinessReport(weakened)).toThrow(
      /blocker projection|frozen candidate evidence/i,
    );
  });

  it("reproduces a deterministic content-safe golden", async () => {
    const rendered = await renderCtx006a4ReadinessReport(
      generateCtx006a4ReadinessReport(),
    );
    expect(rendered).toBe(readFileSync(reportPath, "utf8"));
    expect(rendered).not.toMatch(
      /Role A|Role B|holdout disclosure|ORACLE_ONLY/,
    );
    expect(rendered).not.toMatch(/sk-[A-Za-z0-9]/);
  });

  it("denies ambient credentials and performs no network or provider operation", () => {
    expect(ctx006a4ForbiddenProviderEnvironmentNames).toEqual([
      "OPENAI_API_KEY",
      "OPENAI_BASE_URL",
      "OPENAI_ORG_ID",
      "OPENAI_ORGANIZATION",
      "OPENAI_PROJECT_ID",
      "OPENAI_PROJECT",
      "OPENAI_ADMIN_KEY",
      "OPENAI_ADMIN_API_KEY",
      "OPENAI_WEBHOOK_SECRET",
      "OPENAI_CUSTOM_HEADERS",
      "OPENAI_LOG",
      "AZURE_OPENAI_API_KEY",
      "AZURE_OPENAI_ENDPOINT",
      "AZURE_OPENAI_API_VERSION",
      "AZURE_OPENAI_DEPLOYMENT",
    ]);
    for (const variable of ctx006a4ForbiddenProviderEnvironmentNames) {
      expect(() =>
        assertCtx006a4ZeroNetworkEnvironment({
          NODE_ENV: "test",
          [variable]: "forbidden",
        }),
      ).toThrow(/credential/i);
    }
    const fetchSpy = vi.fn(() => {
      throw new Error("Network access is forbidden.");
    });
    vi.stubGlobal("fetch", fetchSpy);
    expect(() => generateCtx006a4ReadinessReport()).not.toThrow();
    expect(fetchSpy).not.toHaveBeenCalled();

    const sources = [
      "scripts/evaluation/ctx006a4-private-candidate-manifest-readiness.ts",
      "scripts/evaluation/run-ctx006a4-private-candidate-manifest-readiness.ts",
    ].map((path) => readFileSync(resolve(process.cwd(), path), "utf8"));
    for (const source of sources) {
      expect(source).not.toMatch(/from ["']openai["']/);
      expect(source).not.toMatch(/node:(?:http|https)/);
      expect(source).not.toContain("globalThis.fetch");
      expect(source).not.toContain("provider-control/");
      expect(source).not.toMatch(
        /\.responses\.(?:create|compact)|\.files\.|\.batches\./,
      );
    }
  });
});
