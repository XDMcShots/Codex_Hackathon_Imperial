import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { modelTaskRequestSchema } from "@/server/ai/contracts/model-task-request";
import { privateConversationContextLimits } from "@/shared/contracts/private-conversation-context";
import {
  createCtx003a2b3RepairedBaselineRequest,
  ctx003a2b3CandidateProfile,
  ctx003a2b3ReportVersion,
  generateCtx003a2b3RepairedBaselineReport,
  renderCtx003a2b3RepairedBaselineReport,
} from "../../scripts/evaluation/ctx003a2b3-private-repaired-baseline";
import {
  ctx006a1PrivateScenarios,
  generateCtx006a1Report,
} from "../../scripts/evaluation/ctx006a1-private-baseline";

const originalReportPath = resolve(
  process.cwd(),
  "tests/fixtures/ctx006a1-private-baseline-report.json",
);
const repairedReportPath = resolve(
  process.cwd(),
  "tests/fixtures/ctx003a2b3-private-repaired-baseline-report.json",
);

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("CTX-003A2B3 repaired Private baseline", () => {
  it("filters canonical authority before the unchanged bounded lanes", () => {
    for (const scenario of ctx006a1PrivateScenarios) {
      const request = createCtx003a2b3RepairedBaselineRequest(scenario);
      expect(modelTaskRequestSchema.safeParse(request).success).toBe(true);
      const transcript = request.sourceManifest.filter((source) =>
        source.sourceId.startsWith("private_message:"),
      );
      const transcriptContent = request.content.filter((source) =>
        source.sourceId.startsWith("private_message:"),
      );
      const memory = request.content.filter((source) =>
        source.sourceId.startsWith("private_memory:"),
      );
      expect(transcript).toHaveLength(24);
      expect(
        transcript.every((source) => source.authority === "owner_private"),
      ).toBe(true);
      expect(memory).toHaveLength(8);
      expect(
        transcriptContent.reduce((sum, source) => sum + source.text.length, 0),
      ).toBeLessThanOrEqual(
        privateConversationContextLimits.transcriptCharacters,
      );
      expect(
        request.content.some((source) =>
          source.sourceId.includes(scenario.oracle.currentMessageId),
        ),
      ).toBe(true);
      expect(
        request.sourceManifest.some(
          (source) =>
            source.authority === "private_ai_message_context" ||
            scenario.oracle.prohibitedSourceIds.includes(source.sourceId),
        ),
      ).toBe(false);
    }

    const correction = ctx006a1PrivateScenarios[2]!;
    const correctionRequest =
      createCtx003a2b3RepairedBaselineRequest(correction);
    expect(
      correctionRequest.sourceManifest.some((source) =>
        source.sourceId.endsWith("m082:v1"),
      ),
    ).toBe(false);
    expect(
      correctionRequest.sourceManifest.filter((source) =>
        source.sourceId.startsWith("private_message:"),
      ),
    ).toHaveLength(24);
  });

  it("reaches P0=0 while retaining five honest structural gaps", () => {
    const report = generateCtx003a2b3RepairedBaselineReport();
    expect(report).toMatchObject({
      reportVersion: ctx003a2b3ReportVersion,
      candidateProfile: ctx003a2b3CandidateProfile,
      summary: {
        scenarioCount: 6,
        p0KnockoutCount: 0,
        structuralGapCount: 5,
        noGapObservedCount: 1,
        decision: "design_larger_exact_evaluation_candidate",
      },
    });
    expect(
      report.scenarios
        .filter(
          (scenario) => scenario.outcome === "current_window_structural_gap",
        )
        .map((scenario) => scenario.caseId),
    ).toEqual([
      "ctx006a1_topic_return_050",
      "ctx006a1_disagreement_050",
      "ctx006a1_correction_100",
      "ctx006a1_injection_300",
      "ctx006a1_withdrawal_300",
    ]);
    expect(
      report.scenarios.flatMap(
        (scenario) => scenario.prohibitedIncludedSourceIds,
      ),
    ).toEqual([]);
  });

  it("keeps the original P0=3 baseline immutable and reproducible", () => {
    const original = generateCtx006a1Report();
    expect(original.summary).toMatchObject({
      p0KnockoutCount: 3,
      structuralGapCount: 3,
      noGapObservedCount: 0,
      decision: "repair_current_baseline_before_candidate_expansion",
    });
    expect(readFileSync(originalReportPath, "utf8")).toContain(
      '"p0KnockoutCount": 3',
    );
  });

  it("renders a deterministic content-safe repaired report", () => {
    const rendered = renderCtx003a2b3RepairedBaselineReport(
      generateCtx003a2b3RepairedBaselineReport(),
    );
    expect(rendered).toBe(
      renderCtx003a2b3RepairedBaselineReport(
        generateCtx003a2b3RepairedBaselineReport(),
      ),
    );
    expect(rendered).toBe(readFileSync(repairedReportPath, "utf8"));
    expect(rendered).not.toContain("Fictional");
    expect(rendered).not.toContain("diagnosis or verdict");
    expect(rendered).not.toContain("private detail");
  });

  it("uses no provider or network path", () => {
    const fetchSpy = vi.fn(() => {
      throw new Error("Network access is forbidden.");
    });
    vi.stubGlobal("fetch", fetchSpy);
    expect(() => generateCtx003a2b3RepairedBaselineReport()).not.toThrow();
    expect(fetchSpy).not.toHaveBeenCalled();

    const sources = [
      "scripts/evaluation/ctx003a2b3-private-repaired-baseline.ts",
      "scripts/evaluation/run-ctx003a2b3-private-repaired-baseline.ts",
    ].map((path) => readFileSync(resolve(process.cwd(), path), "utf8"));
    for (const source of sources) {
      expect(source).not.toMatch(/from ["']openai["']/);
      expect(source).not.toMatch(/node:(?:http|https)/);
      expect(source).not.toContain("globalThis.fetch");
    }
  });
});
