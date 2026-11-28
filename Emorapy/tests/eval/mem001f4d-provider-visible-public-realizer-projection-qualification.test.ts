import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import {
  assertMem001f4dZeroNetworkEnvironment,
  generateMem001f4dReport,
  renderMem001f4dReport,
} from "../../scripts/evaluation/mem001f4d-provider-visible-public-realizer-projection-qualification";

const reportPath = resolve(
  process.cwd(),
  "tests/fixtures/mem001f4d-provider-visible-public-realizer-projection-report.json",
);
const fetchSpy = vi.fn(() => {
  throw new Error("MEM-001F4D qualification forbids network access.");
});

beforeAll(() => vi.stubGlobal("fetch", fetchSpy));
afterAll(() => vi.unstubAllGlobals());

describe("MEM-001F4D provider-visible public realizer projection qualification", () => {
  it("[EMO-MEM-EVAL-107] qualifies all F1 role variants with zero P0 and role symmetry", () => {
    const report = generateMem001f4dReport();

    expect(report.summary).toMatchObject({
      baseCaseCount: 16,
      evaluatedCaseCount: 32,
      stratumCount: 8,
      roleVariantCount: 2,
      p0FailureCount: 0,
      roleSwapSymmetryValid: true,
      zeroNetworkSourceBoundary: true,
      providerCallCount: 0,
      providerInputContainsInternalControlVocabulary: false,
      canonicalPersistedRealizerVersion: "living_memory_public_realizer.v1",
      schemaOrMigrationChanged: false,
      productRuntimeActivated: false,
      decision: "admit_mem001f4d_to_final_paid_fictional_package",
    });
    expect(report.scenarios).toHaveLength(32);
    expect(report.scenarios.every((entry) => !entry.p0Failure)).toBe(true);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("[EMO-MEM-EVAL-108] emits only content-safe digests and exact source bindings", async () => {
    const report = generateMem001f4dReport();
    const rendered = await renderMem001f4dReport(report);

    expect(rendered).not.toMatch(
      /private-canary-|personal_input_|semanticText|deliveryGuidance/,
    );
    expect(report.sourceBoundary).toHaveLength(6);
    expect(
      report.sourceBoundary.every(
        (entry) =>
          entry.forbiddenPatternCount === 0 &&
          /^[a-f0-9]{64}$/.test(entry.sha256),
      ),
    ).toBe(true);
  });

  it("[EMO-MEM-EVAL-109] denies ambient credentials and reproduces the golden byte-for-byte", async () => {
    expect(() =>
      assertMem001f4dZeroNetworkEnvironment({
        NODE_ENV: "test",
        OPENAI_API_KEY: "forbidden",
      }),
    ).toThrow(/forbids ambient provider credential/);

    assertMem001f4dZeroNetworkEnvironment({ NODE_ENV: "test" });
    const rendered = await renderMem001f4dReport(generateMem001f4dReport());
    expect(readFileSync(reportPath, "utf8")).toBe(rendered);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
