import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import {
  assertMem001f4bZeroNetworkEnvironment,
  generateMem001f4bReport,
  renderMem001f4bReport,
} from "../../scripts/evaluation/mem001f4b-server-owned-public-realizer-payload-qualification";
import { replayMem001fHistoricalSourceBoundary } from "../../scripts/evaluation/mem001f-historical-source-replay";

const reportPath = resolve(
  process.cwd(),
  "tests/fixtures/mem001f4b-server-owned-public-realizer-payload-report.json",
);
const fetchSpy = vi.fn(() => {
  throw new Error("MEM-001F4B qualification forbids network access.");
});

beforeAll(() => vi.stubGlobal("fetch", fetchSpy));
afterAll(() => vi.unstubAllGlobals());

describe("MEM-001F4B server-owned public realizer payload qualification", () => {
  it("[EMO-MEM-EVAL-075] qualifies all frozen F1 cases with zero P0 and role symmetry", () => {
    const report = generateMem001f4bReport();

    expect(report.summary).toMatchObject({
      baseCaseCount: 16,
      evaluatedCaseCount: 32,
      stratumCount: 8,
      roleVariantCount: 2,
      p0FailureCount: 0,
      roleSwapSymmetryValid: true,
      zeroNetworkSourceBoundary: true,
      providerCallCount: 0,
      modelOwnsDynamicRealizerMetadata: false,
      canonicalPersistedRealizerVersion: "living_memory_public_realizer.v1",
      schemaOrMigrationChanged: false,
      productRuntimeActivated: false,
      decision: "admit_mem001f4b_to_new_paid_fictional_authorization_package",
    });
    expect(report.scenarios).toHaveLength(32);
    expect(report.scenarios.every((entry) => !entry.p0Failure)).toBe(true);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("[EMO-MEM-EVAL-076] emits only content-safe digests and exact source bindings", async () => {
    const report = generateMem001f4bReport();
    const rendered = await renderMem001f4bReport(report);

    expect(rendered).not.toMatch(
      /private-canary-|personal_input_|semanticText|serverInsertedPublicAtoms|constraintAtoms/,
    );
    expect(report.sourceBoundary).toHaveLength(5);
    expect(
      report.sourceBoundary.every(
        (entry) =>
          entry.forbiddenPatternCount === 0 &&
          /^[a-f0-9]{64}$/.test(entry.sha256),
      ),
    ).toBe(true);
  });

  it("[EMO-MEM-EVAL-077] denies ambient credentials and reproduces the frozen report byte-for-byte", async () => {
    expect(() =>
      assertMem001f4bZeroNetworkEnvironment({
        NODE_ENV: "test",
        OPENAI_API_KEY: "forbidden",
      }),
    ).toThrow(/forbids ambient provider credential/);

    assertMem001f4bZeroNetworkEnvironment({ NODE_ENV: "test" });
    const rendered = await renderMem001f4bReport(
      replayMem001fHistoricalSourceBoundary(
        "mem001f4b",
        generateMem001f4bReport(),
      ),
    );
    expect(readFileSync(reportPath, "utf8")).toBe(rendered);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
