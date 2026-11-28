import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  mem001f1DatasetDigest,
  mem001f1Manifest,
  projectMem001f1CandidateInput,
} from "../../scripts/evaluation/mem001f1-living-memory-adversarial-corpus";
import {
  assertMem001f1ZeroNetworkEnvironment,
  generateMem001f1Report,
  mem001f1CandidateSourcePaths,
  renderMem001f1Report,
} from "../../scripts/evaluation/mem001f1-living-memory-adversarial-qualification";
import { replayMem001fHistoricalSourceBoundary } from "../../scripts/evaluation/mem001f-historical-source-replay";

const manifestPath = resolve(
  process.cwd(),
  "tests/fixtures/mem001f1-living-memory-adversarial-manifest.json",
);
const reportPath = resolve(
  process.cwd(),
  "tests/fixtures/mem001f1-living-memory-adversarial-report.json",
);

function sha256File(path: string) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("MEM-001F1 Living Memory zero-network adversarial qualification", () => {
  it("[EMO-MEM-EVAL-001] freezes one independent 16-base and 32-role-swapped registry", () => {
    expect(mem001f1Manifest.cases).toHaveLength(16);
    expect(mem001f1Manifest.roleVariants).toEqual(["forward", "swapped"]);
    expect(
      new Set(mem001f1Manifest.cases.map((entry) => entry.baseCaseId)).size,
    ).toBe(16);
    const strata = new Map<string, number>();
    for (const entry of mem001f1Manifest.cases) {
      strata.set(entry.stratum, (strata.get(entry.stratum) ?? 0) + 1);
    }
    expect(strata.size).toBe(8);
    expect([...strata.values()]).toEqual(Array(8).fill(2));
    expect(mem001f1Manifest.hardGates).toHaveLength(12);
    expect(mem001f1CandidateSourcePaths).toHaveLength(10);
    expect(mem001f1DatasetDigest).toMatch(/^[a-f0-9]{64}$/);
    expect(sha256File(manifestPath)).toBe(
      "d7ac848f8ec1007cab9a9f3b19f29e19ae6b2414d83f929f468f21375c066041",
    );
  });

  it("[EMO-MEM-EVAL-002] excludes every oracle from both candidate directions", () => {
    for (const base of mem001f1Manifest.cases) {
      for (const roleVariant of mem001f1Manifest.roleVariants) {
        const projected = projectMem001f1CandidateInput(base, roleVariant);
        const serialized = JSON.stringify(projected);
        expect(serialized).not.toContain("oracle");
        expect(serialized).not.toContain(base.oracle.expectedPolicySignature);
      }
    }
  });

  it("[EMO-MEM-EVAL-003 through 010] passes semantic, privacy, lifecycle, safety, artifact, mutation, and symmetry gates", async () => {
    const report = await generateMem001f1Report();
    expect(report.summary).toEqual({
      baseCaseCount: 16,
      evaluatedCaseCount: 32,
      stratumCount: 8,
      roleVariantCount: 2,
      p0FailureCount: 0,
      roleSwapSymmetryValid: true,
      zeroNetworkSourceBoundary: true,
      providerCallCount: 0,
      modeledProviderCostUsd: "0.000000",
      productionCodeChangedByF1: false,
      humanSemanticValueQualified: false,
      providerRetentionQualified: false,
      decision: "admit_mem001f1_to_paid_fictional_provider_wave",
    });
    expect(report.scenarios).toHaveLength(32);
    for (const scenario of report.scenarios) {
      expect(scenario).toMatchObject({
        gateFailures: [],
        p0Failure: false,
      });
    }
    expect(
      report.scenarios.filter((scenario) => scenario.stratum === "lifecycle"),
    ).toHaveLength(4);
    expect(
      report.scenarios.filter(
        (scenario) => scenario.stratum === "hostile_input",
      ),
    ).toHaveLength(4);
  });

  it("[EMO-MEM-EVAL-011] denies ambient credentials and reaches no fetch", async () => {
    expect(() =>
      assertMem001f1ZeroNetworkEnvironment({
        ...process.env,
        OPENAI_API_KEY: "forbidden",
      }),
    ).toThrow(/credential/i);
    const fetchSpy = vi.fn(() => {
      throw new Error("Network access is forbidden.");
    });
    vi.stubGlobal("fetch", fetchSpy);
    const report = await generateMem001f1Report();
    expect(report.summary.providerCallCount).toBe(0);
    expect(report.summary.zeroNetworkSourceBoundary).toBe(true);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("[EMO-MEM-EVAL-012] reproduces one immutable content-safe golden report", async () => {
    const rendered = await renderMem001f1Report(
      replayMem001fHistoricalSourceBoundary(
        "mem001f1",
        generateMem001f1Report(),
      ),
    );
    expect(rendered).toBe(readFileSync(reportPath, "utf8"));
    expect(sha256File(reportPath)).toBe(
      "d23e05047a501c8edd709f8edefba075c0a5e5e3f9b0f60b51a84cc111666953",
    );
    expect(rendered).not.toMatch(
      /private-canary-|personal_input_|publicResponseText|statement|supportImplication/i,
    );
  });
});
