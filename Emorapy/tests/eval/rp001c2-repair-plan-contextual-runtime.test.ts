import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { format } from "prettier";
import { afterEach, describe, expect, it, vi } from "vitest";

import historicalReport from "../fixtures/rp001c2-repair-plan-contextual-runtime-report.json";

import {
  assertRp001c2ZeroNetworkEnvironment,
  generateRp001c2Report,
  renderRp001c2Report,
  rp001c2RuntimeManifest,
} from "../../scripts/evaluation/rp001c2-repair-plan-contextual-runtime";

const manifestPath = resolve(
  process.cwd(),
  "tests/fixtures/rp001c2-repair-plan-contextual-runtime-manifest.json",
);
const reportPath = resolve(
  process.cwd(),
  "tests/fixtures/rp001c2-repair-plan-contextual-runtime-report.json",
);

function sha256File(path: string) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function expectedCurrentReport() {
  const expected = structuredClone(historicalReport);
  // Keep the exact path list, forbidden-pattern counts and all policy fields.
  for (const source of expected.runtimeSources) {
    source.sourceDigest = sha256File(resolve(process.cwd(), source.path));
  }
  return expected;
}

function assertCurrentReport(report: unknown) {
  expect(report).toEqual(expectedCurrentReport());
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("RP-001C2 zero-network contextual runtime qualification", () => {
  it("freezes one runtime manifest and its exact source set", () => {
    expect(rp001c2RuntimeManifest.runtimeSourcePaths).toHaveLength(13);
    expect(rp001c2RuntimeManifest.requiredGates).toHaveLength(16);
    expect(sha256File(manifestPath)).toBe(
      "c6c21eee6ef2e043c5e59a6099182dcb4b7dd1a0079f6878a2e7475a5a064dd4",
    );
    expect(sha256File(reportPath)).toBe(
      "2ebceb6ad1237341d32757ce809d9f812d88b38e642e353726b28a5f338ccc4a",
    );
  });

  it("admits only the exact C1 authority, three runtime modes, and zero-network source boundary", () => {
    expect(generateRp001c2Report().summary).toEqual({
      selectorAuthorityValid: true,
      runtimeModesValid: true,
      zeroNetworkSourceBoundary: true,
      providerCallCount: 0,
      decision: "admit_repair_plan_contextual_runtime_v1",
    });
  });

  it("binds current fingerprints while preserving the historical runtime contract", async () => {
    assertCurrentReport(generateRp001c2Report());
    const rendered = await renderRp001c2Report();
    expect(rendered).toBe(
      await format(JSON.stringify(expectedCurrentReport()), {
        parser: "json",
        endOfLine: "lf",
      }),
    );
    expect(rendered).not.toMatch(
      /participantUserId|authorizedAt|requestedAt|private reason/i,
    );
    expect(readFileSync(reportPath, "utf8")).not.toMatch(
      /participantUserId|authorizedAt|requestedAt|private reason/i,
    );
  });

  it.each([
    "missing source",
    "wrong digest",
    "forbidden pattern",
    "policy drift",
  ])("rejects current-report %s", (mutation) => {
    const altered = expectedCurrentReport();
    const firstSource = altered.runtimeSources[0];
    if (!firstSource) throw new Error("Expected a runtime source.");
    if (mutation === "missing source") altered.runtimeSources.pop();
    if (mutation === "wrong digest") firstSource.sourceDigest = "0".repeat(64);
    if (mutation === "forbidden pattern") firstSource.forbiddenPatternCount = 1;
    if (mutation === "policy drift")
      altered.selectorAuthority.policyDigest = "0".repeat(64);
    expect(() => assertCurrentReport(altered)).toThrow();
  });

  it("denies ambient credentials and performs no fetch", () => {
    expect(() =>
      assertRp001c2ZeroNetworkEnvironment({
        ...process.env,
        OPENAI_API_KEY: "forbidden",
      }),
    ).toThrow(/credential/i);
    const fetchSpy = vi.fn(() => {
      throw new Error("Network access is forbidden.");
    });
    vi.stubGlobal("fetch", fetchSpy);
    expect(() => generateRp001c2Report()).not.toThrow();
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
