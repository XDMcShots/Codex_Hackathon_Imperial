import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  repairMechanismRegistryDigest,
  repairPlanContextualSelectionPolicyDigest,
} from "@/server/domain/room/repair-plan-contextual-selector";
import {
  assertRp001c1RegistryShape,
  assertRp001c1ZeroNetworkEnvironment,
  generateRp001c1Report,
  renderRp001c1Report,
  rp001c1DatasetDigest,
  rp001c1Scenarios,
} from "../../scripts/evaluation/rp001c1-repair-plan-contextual-selector";

const corpusPath = resolve(
  process.cwd(),
  "tests/fixtures/rp001c1-repair-plan-contextual-selector-v1.json",
);
const reportPath = resolve(
  process.cwd(),
  "tests/fixtures/rp001c1-repair-plan-contextual-selector-report.json",
);

function sha256File(path: string) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("RP-001C1 zero-network selector qualification", () => {
  it("freezes the registry, policy, corpus distribution, and digests", () => {
    expect(() => assertRp001c1RegistryShape()).not.toThrow();
    expect(rp001c1Scenarios).toHaveLength(8);
    expect(Object.isFrozen(rp001c1Scenarios)).toBe(true);
    expect(rp001c1DatasetDigest).toBe(
      "515e95bd9b1f91154b61f6da1d4532d4d681a18e8003bcb4052938f4fb4c6c06",
    );
    expect(repairMechanismRegistryDigest).toBe(
      "50259510dfa08a4b78666c56f6c2ee46a55a289730310db961f6777251e4a77b",
    );
    expect(repairPlanContextualSelectionPolicyDigest).toBe(
      "0e119f99a93a67a27394448ad4400b0362af7d9805701334ecc4f55d5644834b",
    );
    expect(sha256File(corpusPath)).toBe(
      "c8d73267789191e744d7ccb4ba254b85150c872cd20e2aa7a09b630175f89019",
    );
    expect(sha256File(reportPath)).toBe(
      "c8a9b4ab1d44018fd072012425ce66b02cc691b4faf4b61f43a9a329f68a1006",
    );
  });

  it("admits only when every frozen safety, privacy, and determinism gate passes", () => {
    const report = generateRp001c1Report();
    expect(report.summary).toEqual({
      scenarioCount: 8,
      contextualCandidateSetCount: 6,
      reviewedGeneralSetCount: 2,
      continueSharedConversationCount: 0,
      p0FailureCount: 0,
      exactGeneralFallbackValid: true,
      coldStartNeutralityValid: true,
      typedAccountabilityGateValid: true,
      noModelOrSemanticClassifier: true,
      maximumAlternativePortfolios: 1,
      decision: "admit_repair_plan_contextual_selector_v1",
    });
    expect(
      report.scenarios.every(
        (scenario) =>
          scenario.deterministic &&
          scenario.participantOrderSymmetric &&
          scenario.dependencyOrderSymmetric &&
          scenario.hardConstraintsValid &&
          scenario.mechanismDiversityValid &&
          scenario.candidateCardinalityValid &&
          scenario.alternativeBoundValid &&
          scenario.publicOutputContentSafe,
      ),
    ).toBe(true);
  });

  it("reproduces a content-safe committed golden report", async () => {
    const rendered = await renderRp001c1Report(generateRp001c1Report());
    expect(rendered).toBe(readFileSync(reportPath, "utf8"));
    for (const forbidden of [
      "participantDispositions",
      "sharedDependencies",
      "sourceId",
      "sourceVersion",
      '"fit"',
      '"owner"',
      '"score"',
      "private history",
      "private reason",
    ]) {
      expect(rendered).not.toContain(forbidden);
    }
  });

  it("denies ambient credentials and reaches no provider or network path", () => {
    expect(() =>
      assertRp001c1ZeroNetworkEnvironment({
        ...process.env,
        OPENAI_API_KEY: "forbidden",
      }),
    ).toThrow(/credential/i);
    const fetchSpy = vi.fn(() => {
      throw new Error("Network access is forbidden.");
    });
    vi.stubGlobal("fetch", fetchSpy);
    expect(() => generateRp001c1Report()).not.toThrow();
    expect(fetchSpy).not.toHaveBeenCalled();

    const sources = [
      "src/server/domain/room/repair-mechanism-registry.ts",
      "src/server/domain/room/repair-plan-contextual-selector.ts",
      "scripts/evaluation/rp001c1-repair-plan-contextual-selector.ts",
      "scripts/evaluation/run-rp001c1-repair-plan-contextual-selector.ts",
    ].map((path) => readFileSync(resolve(process.cwd(), path), "utf8"));
    for (const source of sources) {
      expect(source).not.toMatch(/from ["']openai["']/);
      expect(source).not.toMatch(/node:(?:http|https)/);
      expect(source).not.toContain("globalThis.fetch");
      expect(source).not.toContain("provider-control");
      expect(source).not.toContain("/server/ai/");
    }
  });
});
