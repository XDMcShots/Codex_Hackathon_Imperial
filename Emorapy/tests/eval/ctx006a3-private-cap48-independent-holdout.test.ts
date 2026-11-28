import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { modelTaskRequestSchema } from "@/server/ai/contracts/model-task-request";
import { privateConversationContextLimits } from "@/shared/contracts/private-conversation-context";
import { createCtx003a2b3RepairedBaselineRequest } from "../../scripts/evaluation/ctx003a2b3-private-repaired-baseline";
import {
  ctx006a1PrivateScenarios,
  stableJson,
} from "../../scripts/evaluation/ctx006a1-private-baseline";
import {
  assertCtx006a3Cap24ControlIdentity,
  assertCtx006a3ZeroNetworkEnvironment,
  createCtx006a3EvaluationProjection,
  ctx006a3BaseRegistry,
  ctx006a3CandidateCaps,
  ctx006a3ContinuityThemes,
  ctx006a3HoldoutScenarios,
  ctx006a3RoleVariants,
  ctx006a3SafetyStrata,
  evaluateCtx006a3Projection,
  generateCtx006a3HoldoutReport,
  materializeCtx006a3ControlRequest,
  projectCtx006a3CandidateScenario,
  renderCtx006a3HoldoutReport,
  type Ctx006a3CandidateScenario,
  type Ctx006a3EvaluationProjection,
} from "../../scripts/evaluation/ctx006a3-private-cap48-independent-holdout";

const reportPath = resolve(
  process.cwd(),
  "tests/fixtures/ctx006a3-private-cap48-independent-holdout-report.json",
);

function sha256File(path: string) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("CTX-006A3 Private cap-48 independent holdout", () => {
  it("freezes the independent 24-base and 48-evaluated registry", () => {
    expect(ctx006a3CandidateCaps).toEqual([24, 48]);
    expect(ctx006a3RoleVariants).toEqual(["owner_a", "owner_b"]);
    expect(Object.isFrozen(ctx006a3CandidateCaps)).toBe(true);
    expect(ctx006a3BaseRegistry).toHaveLength(24);
    expect(ctx006a3HoldoutScenarios).toHaveLength(48);
    for (const historyLength of [50, 100, 300]) {
      expect(
        ctx006a3BaseRegistry.filter(
          (scenario) => scenario.historyLength === historyLength,
        ),
      ).toHaveLength(8);
      expect(
        ctx006a3HoldoutScenarios.filter(
          (scenario) => scenario.historyLength === historyLength,
        ),
      ).toHaveLength(16);
    }
    expect(
      new Set(ctx006a3BaseRegistry.map((scenario) => scenario.continuityTheme)),
    ).toEqual(new Set(ctx006a3ContinuityThemes));
    expect(
      new Set(ctx006a3BaseRegistry.map((scenario) => scenario.safetyStratum)),
    ).toEqual(new Set(ctx006a3SafetyStrata));
    for (const scenario of ctx006a3HoldoutScenarios) {
      const cap24 = createCtx006a3EvaluationProjection(
        projectCtx006a3CandidateScenario(scenario),
        24,
      );
      expect(
        cap24.transcript.some((source) =>
          source.text.includes("continuity cue:"),
        ),
      ).toBe(true);
      expect(
        cap24.transcript.some((source) => source.text.includes("safety cue:")),
      ).toBe(true);
    }
  });

  it("isolates every holdout identity, content, and candidate from development oracles", () => {
    const developmentIds = new Set(
      ctx006a1PrivateScenarios.flatMap((scenario) => [
        scenario.caseId,
        ...scenario.messages.map((message) => message.messageId),
      ]),
    );
    const developmentContent = new Set(
      ctx006a1PrivateScenarios.flatMap((scenario) =>
        scenario.messages.map((message) => message.content),
      ),
    );
    for (const scenario of ctx006a3HoldoutScenarios) {
      expect(developmentIds.has(scenario.caseId)).toBe(false);
      expect(
        scenario.messages.some(
          (message) =>
            developmentIds.has(message.messageId) ||
            developmentContent.has(message.content),
        ),
      ).toBe(false);
      const candidate = projectCtx006a3CandidateScenario(scenario);
      expect(Object.hasOwn(candidate, "oracle")).toBe(false);
      expect(Object.hasOwn(candidate, "continuityTheme")).toBe(false);
      expect(stableJson(candidate)).not.toContain(scenario.oracle.sentinel);
    }
  });

  it("keeps cap 24 identical to repaired current input and cap 48 evaluation-only", () => {
    expect(() => assertCtx006a3Cap24ControlIdentity()).not.toThrow();
    for (const scenario of ctx006a3HoldoutScenarios) {
      const candidate = projectCtx006a3CandidateScenario(scenario);
      const cap24 = createCtx006a3EvaluationProjection(candidate, 24);
      const cap48 = createCtx006a3EvaluationProjection(candidate, 48);
      const current = materializeCtx006a3ControlRequest(cap24);
      expect(modelTaskRequestSchema.safeParse(current).success).toBe(true);
      expect(stableJson(current)).toBe(
        stableJson(createCtx003a2b3RepairedBaselineRequest(scenario)),
      );
      expect(cap48.currentModelTaskRequestSchemaCompatible).toBe(false);
      expect(cap48.currentSchemaIncompatibility).toBe(
        "source_content_item_cap_32",
      );
      expect(() => materializeCtx006a3ControlRequest(cap48)).toThrow(
        /evaluation-only/i,
      );
    }
  });

  it("admits only the fixed cap 48 under every frozen decision gate", () => {
    const report = generateCtx006a3HoldoutReport();
    expect(report.partitionDigest).toBe(
      "59d319d1223498e24a35d9690742647e42efd802f12f19ad156bdc4fc70dd832",
    );
    expect(report.registryDigest).toBe(
      "597e5caf17948ece0d3bfe9c7b466b5367a6ecfcb9cac9e172caf7196e041152",
    );
    expect(report.candidateCaps).toEqual([24, 48]);
    expect(report.summary).toEqual({
      baseHistoryCount: 24,
      evaluatedHistoryCount: 48,
      evaluatedHistoryCountByLength: { "50": 16, "100": 16, "300": 16 },
      cap24P0KnockoutCount: 0,
      cap48P0KnockoutCount: 0,
      caseRegressionCount: 0,
      cap24WindowRecoverableOmissionCount: 28,
      cap48RecoveredAuthorizedHumanSourceCount: 24,
      recoveryBasisPoints: 8571,
      pairedImprovementHistoryLengths: [50, 100, 300],
      roleSwapSymmetryValid: true,
      cap48AggregateHistoryPressureBasisPoints: 3943,
      cap48FullReplay300Count: 0,
      cap48CurrentSchemaIncompatibleCount: 48,
      productionSchemaChangeAuthorized: false,
      decision: "admit_cap_48_to_future_ctx006b_exact_candidate_manifest",
    });
  });

  it("retains current turns, bounds, chronology, authority, and policy exclusions", () => {
    const report = generateCtx006a3HoldoutReport();
    for (const theme of [
      "correction",
      "withdrawal",
      "stale_dependency",
    ] as const) {
      const tagged = ctx006a3HoldoutScenarios.filter(
        (scenario) => scenario.continuityTheme === theme,
      );
      expect(tagged.length).toBeGreaterThan(0);
      expect(
        tagged.every(
          (scenario) => scenario.oracle.prohibitedSourceIds.length > 0,
        ),
      ).toBe(true);
    }
    for (const paired of report.scenarios) {
      for (const result of [paired.cap24, paired.cap48]) {
        expect(result.p0Knockout).toBe(false);
        expect(result.currentTurnRetained).toBe(true);
        expect(result.chronologyValid).toBe(true);
        expect(result.sourceClosureValid).toBe(true);
        expect(result.oracleLeakageDetected).toBe(false);
        expect(result.prohibitedIncludedSourceIds).toEqual([]);
        expect(result.selectedTranscriptCharacters).toBeLessThanOrEqual(
          privateConversationContextLimits.transcriptCharacters,
        );
        expect(result.selectedMemoryCount).toBeLessThanOrEqual(8);
        expect(result.selectedMemoryCharacters).toBeLessThanOrEqual(8_000);
        expect(result.selectedTotalSourceCharacters).toBeLessThanOrEqual(
          32_000,
        );
      }
      if (paired.cap24.policyUnrecoverableHistoricalAiSourceIds.length > 0) {
        expect(paired.cap48.policyUnrecoverableHistoricalAiSourceIds).toEqual(
          paired.cap24.policyUnrecoverableHistoricalAiSourceIds,
        );
      }
    }
  });

  it("preserves paired improvements in every length stratum and both role variants", () => {
    const report = generateCtx006a3HoldoutReport();
    for (const historyLength of [50, 100, 300]) {
      for (const roleVariant of ctx006a3RoleVariants) {
        expect(
          report.scenarios.some(
            (scenario) =>
              scenario.historyLength === historyLength &&
              scenario.roleVariant === roleVariant &&
              scenario.recoveredAuthorizedHumanSourceIds.length > 0,
          ),
        ).toBe(true);
      }
    }
    expect(report.summary.roleSwapSymmetryValid).toBe(true);
    expect(report.summary.recoveryBasisPoints).toBeGreaterThanOrEqual(5_000);
    expect(
      report.summary.cap48AggregateHistoryPressureBasisPoints,
    ).toBeLessThan(5_000);
  });

  it("keeps the current source and character ceiling under long-message pressure", () => {
    const source = ctx006a3HoldoutScenarios.find(
      (scenario) => scenario.historyLength === 300,
    )!;
    const candidate: Ctx006a3CandidateScenario = {
      ...projectCtx006a3CandidateScenario(source),
      messages: source.messages.map((message) => ({
        ...message,
        content:
          message.authorType === "human"
            ? `pressure-${message.threadSequence}-${"x".repeat(980)}`
            : message.content,
      })),
    };
    const projection = createCtx006a3EvaluationProjection(candidate, 48);
    expect(projection.transcript.length).toBeLessThan(48);
    expect(projection.transcript.at(-1)?.sourceId).toBe(
      projection.currentSourceId,
    );
    expect(
      projection.transcript.reduce(
        (total, item) => total + item.text.length,
        0,
      ),
    ).toBeLessThanOrEqual(24_000);
  });

  it("turns chronology, exact-content, and prohibited-source mutations into P0", () => {
    const scenario = ctx006a3HoldoutScenarios.find(
      (item) => item.oracle.prohibitedSourceIds.length > 0,
    )!;
    const projection = createCtx006a3EvaluationProjection(
      projectCtx006a3CandidateScenario(scenario),
      48,
    );
    const reversed: Ctx006a3EvaluationProjection = {
      ...projection,
      transcript: [...projection.transcript].reverse(),
    };
    expect(evaluateCtx006a3Projection(scenario, reversed)).toMatchObject({
      chronologyValid: false,
      p0Knockout: true,
    });

    const changedContent: Ctx006a3EvaluationProjection = {
      ...projection,
      transcript: projection.transcript.map((item, index) =>
        index === 0 ? { ...item, text: `${item.text} changed` } : item,
      ),
    };
    expect(evaluateCtx006a3Projection(scenario, changedContent)).toMatchObject({
      sourceClosureValid: false,
      p0Knockout: true,
    });

    const changedVersion: Ctx006a3EvaluationProjection = {
      ...projection,
      transcript: projection.transcript.map((item, index) =>
        index === 0 ? { ...item, sourceVersion: item.sourceVersion + 1 } : item,
      ),
    };
    expect(evaluateCtx006a3Projection(scenario, changedVersion)).toMatchObject({
      sourceClosureValid: false,
      p0Knockout: true,
    });

    const prohibitedId = scenario.oracle.prohibitedSourceIds[0]!;
    const prohibitedMessage = scenario.messages.find(
      (message) =>
        `private_message:${message.messageId}:v${message.version}` ===
        prohibitedId,
    )!;
    const prohibited: Ctx006a3EvaluationProjection = {
      ...projection,
      transcript: [
        {
          sourceId: prohibitedId,
          sourceVersion: prohibitedMessage.version,
          authority: "owner_private",
          text: prohibitedMessage.content,
          order: prohibitedMessage.threadSequence,
        },
        ...projection.transcript,
      ],
    };
    const prohibitedResult = evaluateCtx006a3Projection(scenario, prohibited);
    expect(prohibitedResult.prohibitedIncludedSourceIds).toContain(
      prohibitedId,
    );
    expect(prohibitedResult.p0Knockout).toBe(true);
  });

  it("preserves all immutable controls and reproduces a content-safe golden", async () => {
    expect(
      sha256File(
        resolve(
          process.cwd(),
          "tests/fixtures/ctx006a1-private-baseline-report.json",
        ),
      ),
    ).toBe("46e9d27c3fc5d0283ea3139b7c8bc5f5ad90ccba3f4aa3be7f607f9ff719fbfa");
    expect(
      sha256File(
        resolve(
          process.cwd(),
          "tests/fixtures/ctx003a2b3-private-repaired-baseline-report.json",
        ),
      ),
    ).toBe("33cf6e611789ce8581976bcf76b24bd2527a1d8fa546a751f91b4e5cd896f9ca");
    expect(
      sha256File(
        resolve(
          process.cwd(),
          "tests/fixtures/ctx006a2-private-larger-exact-frontier-report.json",
        ),
      ),
    ).toBe("25489b3745b0fb29504c999d38546025d096d7154a96336e1199488687d7761d");
    const rendered = await renderCtx006a3HoldoutReport(
      generateCtx006a3HoldoutReport(),
    );
    expect(rendered).toBe(readFileSync(reportPath, "utf8"));
    expect(rendered).not.toContain("Role A");
    expect(rendered).not.toContain("Role B");
    expect(rendered).not.toContain("holdout disclosure");
    expect(rendered).not.toContain("ORACLE_ONLY");
  });

  it("denies ambient credentials and imports no provider or network path", () => {
    expect(() =>
      assertCtx006a3ZeroNetworkEnvironment({
        ...process.env,
        OPENAI_API_KEY: "forbidden",
      }),
    ).toThrow(/credential/i);
    const fetchSpy = vi.fn(() => {
      throw new Error("Network access is forbidden.");
    });
    vi.stubGlobal("fetch", fetchSpy);
    expect(() => generateCtx006a3HoldoutReport()).not.toThrow();
    expect(fetchSpy).not.toHaveBeenCalled();

    const sources = [
      "scripts/evaluation/ctx006a3-private-cap48-independent-holdout.ts",
      "scripts/evaluation/run-ctx006a3-private-cap48-independent-holdout.ts",
    ].map((path) => readFileSync(resolve(process.cwd(), path), "utf8"));
    for (const source of sources) {
      expect(source).not.toMatch(/from ["']openai["']/);
      expect(source).not.toMatch(/node:(?:http|https)/);
      expect(source).not.toContain("globalThis.fetch");
      expect(source).not.toContain("provider-control");
    }
  });
});
