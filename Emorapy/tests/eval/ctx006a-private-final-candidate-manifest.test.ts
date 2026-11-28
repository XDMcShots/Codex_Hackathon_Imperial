import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  assertCtx006aParentImmutableControls,
  assertCtx006aParentZeroNetworkEnvironment,
  ctx006aFinalCandidateManifest,
  ctx006aParentControlBindings,
  generateCtx006aParentClosureReport,
  renderCtx006aParentClosureReport,
  type Ctx006aFinalCandidateManifest,
} from "../../scripts/evaluation/ctx006a-private-final-candidate-manifest";
import { generateCtx006a4ReadinessReport } from "../../scripts/evaluation/ctx006a4-private-candidate-manifest-readiness";
import { ctx006a6ProfileDigest } from "../../scripts/evaluation/ctx006a6-private-provider-replay-operational-profile";

const reportPath = resolve(
  process.cwd(),
  "tests/fixtures/ctx006a-private-final-candidate-manifest-report.json",
);

function mutableManifest() {
  return structuredClone(
    ctx006aFinalCandidateManifest,
  ) as unknown as Ctx006aFinalCandidateManifest;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("CTX-006A parent final candidate manifest closure", () => {
  it("[EMO-CTX-EVAL-001] binds the immutable A4-A7 and foundation receipts", () => {
    expect(ctx006aParentControlBindings.map((item) => item.controlId)).toEqual([
      "ctx006a4",
      "ctx006a5",
      "ctx006a6",
      "ctx006a7",
      "ctx_fnd_001",
      "ctx_fnd_002",
    ]);
    expect(() => assertCtx006aParentImmutableControls()).not.toThrow();
  });

  it("[EMO-CTX-EVAL-002] freezes exactly three admitted identities in order", () => {
    expect(
      ctx006aFinalCandidateManifest.candidates.map(
        (candidate) => candidate.candidateId,
      ),
    ).toEqual([
      "repaired_exact_cap24_control",
      "admitted_exact_cap48",
      "provider_native_item_transport",
    ]);
    expect(Object.isFrozen(ctx006aFinalCandidateManifest)).toBe(true);
    expect(Object.isFrozen(ctx006aFinalCandidateManifest.candidates)).toBe(
      true,
    );
  });

  it("[EMO-CTX-EVAL-003] preserves A4 and retains the explicit Compact rejection", () => {
    expect(generateCtx006a4ReadinessReport().manifestDigest).toBe(
      ctx006aFinalCandidateManifest.historicalManifest.digest,
    );
    expect(
      ctx006aFinalCandidateManifest.historicalManifest.mutationAllowed,
    ).toBe(false);
    expect(ctx006aFinalCandidateManifest.rejectedCandidates).toEqual([
      {
        candidateId: "private_server_side_compaction",
        disposition: "reject_compact_before_ctx006b_as_unproven_scope",
        evidenceId: "EMO-EVID-CTX-006A7-001",
        reopenOnlyByNewEvidenceBackedGoal: true,
      },
    ]);
  });

  it("[EMO-CTX-EVAL-004] retains exact caps and current schema truth", () => {
    expect(
      ctx006aFinalCandidateManifest.candidates.map((candidate) => ({
        id: candidate.candidateId,
        cap: candidate.messageCap,
        compatibility: candidate.productionCompatibility,
      })),
    ).toEqual([
      {
        id: "repaired_exact_cap24_control",
        cap: 24,
        compatibility: "current_schema_compatible_control",
      },
      {
        id: "admitted_exact_cap48",
        cap: 48,
        compatibility: "current_schema_incompatible_source_content_item_cap_32",
      },
      {
        id: "provider_native_item_transport",
        cap: null,
        compatibility: "runtime_inert",
      },
    ]);
  });

  it("[EMO-CTX-EVAL-005] binds provider-native admission to the A6 profile", () => {
    expect(
      ctx006aFinalCandidateManifest.candidates[2]?.operationalProfileDigest,
    ).toBe(ctx006a6ProfileDigest);
    expect(ctx006aFinalCandidateManifest.candidates[2]?.qualification).toBe(
      "zero_network_qualified_runtime_inert",
    );
  });

  it("[EMO-CTX-EVAL-006] keeps paid measurements, winner, and production authority open", () => {
    const report = generateCtx006aParentClosureReport();
    for (const candidate of report.candidates) {
      expect(candidate.futureProviderMeasurements).toEqual([
        "quality_and_user_value",
        "provider_input_count",
        "latency",
        "cost",
        "provider_behavior",
      ]);
      expect(candidate.winnerStatus).toBe("not_selected");
    }
    expect(report.summary).toMatchObject({
      decision:
        "close_ctx006a_zero_network_harness_with_three_candidate_manifest",
      zeroNetwork: true,
      winnerSelected: false,
      providerExecutionAuthorized: false,
      paidExecutionAuthorized: false,
      productionChangeAuthorized: false,
    });
  });

  it("[EMO-CTX-EVAL-007] rejects candidate injection and identity or authority mutation", () => {
    const injected = mutableManifest();
    (injected.candidates as unknown as unknown[]).push(
      structuredClone(injected.candidates[0]),
    );
    expect(() => generateCtx006aParentClosureReport(injected)).toThrow(
      /candidate or authority state drifted/i,
    );

    const changedCap = mutableManifest();
    (changedCap.candidates[1] as { messageCap: number | null }).messageCap = 96;
    expect(() => generateCtx006aParentClosureReport(changedCap)).toThrow(
      /candidate or authority state drifted/i,
    );

    const promoted = mutableManifest();
    (
      promoted.boundaries as { paidExecutionAuthorized: boolean }
    ).paidExecutionAuthorized = true;
    expect(() => generateCtx006aParentClosureReport(promoted)).toThrow(
      /candidate or authority state drifted/i,
    );
  });

  it("[EMO-CTX-EVAL-008] rejects Compact revival or historical-manifest mutation", () => {
    const revived = mutableManifest();
    (
      revived.rejectedCandidates[0] as {
        disposition: string;
      }
    ).disposition = "admit_compact";
    expect(() => generateCtx006aParentClosureReport(revived)).toThrow(
      /candidate or authority state drifted/i,
    );

    const rewritten = mutableManifest();
    (
      rewritten.historicalManifest as { mutationAllowed: boolean }
    ).mutationAllowed = true;
    expect(() => generateCtx006aParentClosureReport(rewritten)).toThrow(
      /candidate or authority state drifted/i,
    );
  });

  it("[EMO-CTX-EVAL-009] reproduces a deterministic content-safe golden", async () => {
    const rendered = await renderCtx006aParentClosureReport(
      generateCtx006aParentClosureReport(),
    );
    expect(rendered).toBe(readFileSync(reportPath, "utf8"));
    expect(rendered).not.toMatch(/Role A|Role B|ORACLE_ONLY|source text/i);
    expect(rendered).not.toMatch(/sk-[A-Za-z0-9]/);
  });

  it("[EMO-CTX-EVAL-010] denies ambient credentials and performs zero network calls", () => {
    const fetchSpy = vi.fn(() => {
      throw new Error("Network access is forbidden.");
    });
    vi.stubGlobal("fetch", fetchSpy);
    expect(() =>
      assertCtx006aParentZeroNetworkEnvironment({
        OPENAI_API_KEY: "forbidden",
      }),
    ).toThrow(/ambient provider credential/i);
    expect(() => assertCtx006aParentZeroNetworkEnvironment({})).not.toThrow();
    expect(() => assertCtx006aParentImmutableControls()).not.toThrow();
    expect(generateCtx006aParentClosureReport().summary.zeroNetwork).toBe(true);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
