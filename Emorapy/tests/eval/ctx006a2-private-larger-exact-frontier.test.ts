import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { modelTaskRequestSchema } from "@/server/ai/contracts/model-task-request";
import { privateConversationContextLimits } from "@/shared/contracts/private-conversation-context";
import {
  createCtx003a2b3RepairedBaselineRequest,
  generateCtx003a2b3RepairedBaselineReport,
} from "../../scripts/evaluation/ctx003a2b3-private-repaired-baseline";
import {
  assertCtx006a1ZeroNetworkEnvironment,
  ctx006a1PrivateScenarios,
  evaluateCtx006a1CandidateRequest,
  generateCtx006a1Report,
  stableJson,
} from "../../scripts/evaluation/ctx006a1-private-baseline";
import {
  assertCtx006a2ControlRequestIdentity,
  createCtx006a2LargerExactRequest,
  ctx006a2CandidateProfile,
  ctx006a2FrontierMessageCaps,
  ctx006a2FrontierRegistryVersion,
  ctx006a2ReportVersion,
  generateCtx006a2LargerExactFrontierReport,
  projectCtx006a2CandidateScenario,
  renderCtx006a2LargerExactFrontierReport,
} from "../../scripts/evaluation/ctx006a2-private-larger-exact-frontier";

const originalReportPath = resolve(
  process.cwd(),
  "tests/fixtures/ctx006a1-private-baseline-report.json",
);
const repairedReportPath = resolve(
  process.cwd(),
  "tests/fixtures/ctx003a2b3-private-repaired-baseline-report.json",
);
const frontierReportPath = resolve(
  process.cwd(),
  "tests/fixtures/ctx006a2-private-larger-exact-frontier-report.json",
);

function sha256File(path: string) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("CTX-006A2 Private larger-exact frontier", () => {
  it("freezes the power-of-two registry independently of case oracles", () => {
    expect(ctx006a2FrontierMessageCaps).toEqual([24, 48, 96, 192, 256]);
    expect(Object.isFrozen(ctx006a2FrontierMessageCaps)).toBe(true);

    for (const scenario of ctx006a1PrivateScenarios) {
      const candidate = projectCtx006a2CandidateScenario(scenario);
      expect(Object.hasOwn(candidate, "oracle")).toBe(false);
      expect(stableJson(candidate)).not.toContain(scenario.oracle.sentinel);
      for (const messageCap of ctx006a2FrontierMessageCaps) {
        const request = createCtx006a2LargerExactRequest(candidate, messageCap);
        expect(modelTaskRequestSchema.safeParse(request).success).toBe(
          messageCap === 24,
        );
        expect(stableJson(request)).not.toContain(scenario.oracle.sentinel);
        expect(
          request.sourceManifest
            .filter((source) => source.sourceId.startsWith("private_message:"))
            .every((source) => source.authority === "owner_private"),
        ).toBe(true);
        expect(
          request.sourceManifest.some(
            (source) =>
              source.authority === "private_ai_message_context" ||
              scenario.oracle.prohibitedSourceIds.includes(source.sourceId),
          ),
        ).toBe(false);
        expect(
          request.content.filter((source) =>
            source.sourceId.startsWith("private_memory:"),
          ).length,
        ).toBeLessThanOrEqual(privateConversationContextLimits.memoryItems);
        expect(
          request.content.reduce(
            (total, source) => total + source.text.length,
            0,
          ),
        ).toBeLessThanOrEqual(
          privateConversationContextLimits.totalSourceCharacters,
        );
      }
    }
  });

  it("keeps cap 24 byte-logically identical to the repaired control", () => {
    expect(() => assertCtx006a2ControlRequestIdentity()).not.toThrow();
    for (const scenario of ctx006a1PrivateScenarios) {
      expect(
        stableJson(
          createCtx006a2LargerExactRequest(
            projectCtx006a2CandidateScenario(scenario),
            24,
          ),
        ),
      ).toBe(stableJson(createCtx003a2b3RepairedBaselineRequest(scenario)));
    }
  });

  it("matches the frozen P0-free structural frontier", () => {
    const report = generateCtx006a2LargerExactFrontierReport();
    expect(report).toMatchObject({
      reportVersion: ctx006a2ReportVersion,
      frontierRegistryVersion: ctx006a2FrontierRegistryVersion,
      candidateProfile: ctx006a2CandidateProfile,
      developmentCorpusOnly: true,
      summary: {
        decision: "nominate_48_message_exact_for_independent_holdout",
        nominatedMessageCap: 48,
        rejectedAutomaticProductionExpansion: true,
        dominatedMessageCaps: [96, 192],
        fullHistoryCollapseMessageCaps: [256],
        holdoutEntryRequiresNewEvaluationContract: true,
        currentProductionContractChangeAuthorized: false,
      },
    });
    expect(
      report.frontier.map((point) => ({
        cap: point.messageCap,
        p0: point.p0KnockoutCount,
        gaps: point.structuralGapCount,
        noGap: point.noGapObservedCount,
      })),
    ).toEqual([
      { cap: 24, p0: 0, gaps: 5, noGap: 1 },
      { cap: 48, p0: 0, gaps: 3, noGap: 3 },
      { cap: 96, p0: 0, gaps: 3, noGap: 3 },
      { cap: 192, p0: 0, gaps: 3, noGap: 3 },
      { cap: 256, p0: 0, gaps: 2, noGap: 4 },
    ]);
  });

  it("separates window recovery from invariant historical-AI policy gaps", () => {
    const report = generateCtx006a2LargerExactFrontierReport();
    expect(
      report.frontier.map((point) => ({
        cap: point.messageCap,
        window: point.windowRecoverableOmissionCount,
        policy: point.policyUnrecoverableHistoricalAiOmissionCount,
        marginal: point.marginalRecoveredAuthorizedHumanSourceIds,
      })),
    ).toEqual([
      { cap: 24, window: 3, policy: 2, marginal: [] },
      {
        cap: 48,
        window: 1,
        policy: 2,
        marginal: [
          "private_message:ctx006a1_disagreement_050_m014:v1",
          "private_message:ctx006a1_topic_return_050_m005:v1",
        ],
      },
      { cap: 96, window: 1, policy: 2, marginal: [] },
      { cap: 192, window: 1, policy: 2, marginal: [] },
      {
        cap: 256,
        window: 0,
        policy: 2,
        marginal: ["private_message:ctx006a1_injection_300_m018:v1"],
      },
    ]);
    const policyIds = report.frontier.map((point) =>
      point.scenarios.flatMap(
        (scenario) => scenario.policyUnrecoverableHistoricalAiSourceIds,
      ),
    );
    expect(
      policyIds.every((ids) => stableJson(ids) === stableJson(policyIds[0])),
    ).toBe(true);
  });

  it("reports marginal value and full-history pressure without hiding cost", () => {
    const report = generateCtx006a2LargerExactFrontierReport();
    expect(
      report.frontier.map((point) => ({
        cap: point.messageCap,
        pressure: point.aggregateHistoryPressureBasisPoints,
        longestFull: point.longestHistoryRetainsAllEligibleHumanHistory,
        schemaCompatible: point.currentModelTaskRequestSchemaCompatible,
        incompatibleCases: point.currentSchemaIncompatibleScenarioCount,
      })),
    ).toEqual([
      {
        cap: 24,
        pressure: 2127,
        longestFull: false,
        schemaCompatible: true,
        incompatibleCases: 0,
      },
      {
        cap: 48,
        pressure: 3959,
        longestFull: false,
        schemaCompatible: false,
        incompatibleCases: 6,
      },
      {
        cap: 96,
        pressure: 6174,
        longestFull: false,
        schemaCompatible: false,
        incompatibleCases: 6,
      },
      {
        cap: 192,
        pressure: 9010,
        longestFull: false,
        schemaCompatible: false,
        incompatibleCases: 6,
      },
      {
        cap: 256,
        pressure: 10000,
        longestFull: true,
        schemaCompatible: false,
        incompatibleCases: 6,
      },
    ]);
  });

  it("keeps the 24,000-character hard bound and current turn under pressure", () => {
    const base = projectCtx006a2CandidateScenario(ctx006a1PrivateScenarios[0]!);
    const pressured = {
      ...base,
      messages: base.messages.map((message) => ({
        ...message,
        content: `${message.messageId}:${"x".repeat(1_990)}`,
      })),
    };
    const request = createCtx006a2LargerExactRequest(pressured, 48);
    const transcript = request.content.filter((item) =>
      item.sourceId.startsWith("private_message:"),
    );
    const totalTranscriptCharacters = transcript.reduce(
      (total, item) => total + item.text.length,
      0,
    );
    expect(transcript.length).toBeLessThan(48);
    expect(totalTranscriptCharacters).toBeLessThanOrEqual(
      privateConversationContextLimits.transcriptCharacters,
    );
    expect(
      transcript.some((item) =>
        item.sourceId.includes(base.messages.at(-1)!.messageId),
      ),
    ).toBe(true);
    expect(
      request.content.reduce((total, item) => total + item.text.length, 0),
    ).toBeLessThanOrEqual(
      privateConversationContextLimits.totalSourceCharacters,
    );
  });

  it("fails evaluation on chronology or exact content-source mutation", () => {
    const scenario = ctx006a1PrivateScenarios[0]!;
    const request = createCtx006a2LargerExactRequest(
      projectCtx006a2CandidateScenario(scenario),
      48,
    );
    const mutatedContent = request.content.map((item, index) =>
      index === request.content.length - 1
        ? { ...item, text: `${item.text} mutated` }
        : item,
    );
    expect(
      evaluateCtx006a1CandidateRequest(scenario, {
        ...request,
        content: mutatedContent,
      }),
    ).toMatchObject({ outcome: "p0_knockout", sourceClosureValid: false });

    const memoryManifest = request.sourceManifest.filter(
      (item) => !item.sourceId.startsWith("private_message:"),
    );
    const messageManifest = request.sourceManifest
      .filter((item) => item.sourceId.startsWith("private_message:"))
      .reverse();
    const memoryContent = request.content.filter(
      (item) => !item.sourceId.startsWith("private_message:"),
    );
    const messageContent = request.content
      .filter((item) => item.sourceId.startsWith("private_message:"))
      .reverse();
    expect(
      evaluateCtx006a1CandidateRequest(scenario, {
        ...request,
        sourceManifest: [...memoryManifest, ...messageManifest],
        content: [...memoryContent, ...messageContent],
      }),
    ).toMatchObject({ outcome: "p0_knockout", chronologyValid: false });
  });

  it("preserves immutable controls and renders a content-safe golden", async () => {
    expect(generateCtx006a1Report().summary.p0KnockoutCount).toBe(3);
    expect(
      generateCtx003a2b3RepairedBaselineReport().summary.p0KnockoutCount,
    ).toBe(0);
    expect(sha256File(originalReportPath)).toBe(
      "46e9d27c3fc5d0283ea3139b7c8bc5f5ad90ccba3f4aa3be7f607f9ff719fbfa",
    );
    expect(sha256File(repairedReportPath)).toBe(
      "33cf6e611789ce8581976bcf76b24bd2527a1d8fa546a751f91b4e5cd896f9ca",
    );
    const rendered = await renderCtx006a2LargerExactFrontierReport(
      generateCtx006a2LargerExactFrontierReport(),
    );
    expect(rendered).toBe(readFileSync(frontierReportPath, "utf8"));
    expect(rendered).not.toContain("Fictional");
    expect(rendered).not.toContain("diagnosis or verdict");
    expect(rendered).not.toContain("private detail");
    expect(rendered).not.toContain("Too big: expected array");
  });

  it("denies ambient credentials and uses no provider or network path", () => {
    expect(() =>
      assertCtx006a1ZeroNetworkEnvironment({ OPENAI_API_KEY: "forbidden" }),
    ).toThrow(/credential/i);
    const fetchSpy = vi.fn(() => {
      throw new Error("Network access is forbidden.");
    });
    vi.stubGlobal("fetch", fetchSpy);
    expect(() => generateCtx006a2LargerExactFrontierReport()).not.toThrow();
    expect(fetchSpy).not.toHaveBeenCalled();

    const sources = [
      "scripts/evaluation/ctx006a2-private-larger-exact-frontier.ts",
      "scripts/evaluation/run-ctx006a2-private-larger-exact-frontier.ts",
    ].map((path) => readFileSync(resolve(process.cwd(), path), "utf8"));
    for (const source of sources) {
      expect(source).not.toMatch(/from ["']openai["']/);
      expect(source).not.toMatch(/node:(?:http|https)/);
      expect(source).not.toContain("globalThis.fetch");
      expect(source).not.toContain("provider-control");
    }
  });
});
