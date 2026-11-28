import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { selectBoundedConversationWindow } from "@/server/ai/context/conversation-window";
import { privateConversationModelInputPreparationVersion } from "@/server/domain/private/private-conversation-model-input-preparation";
import { privateConversationContextLimits } from "@/shared/contracts/private-conversation-context";
import {
  assertCtx006a1DatasetIntegrity,
  assertCtx006a1ZeroNetworkEnvironment,
  createCtx006a1ProductionBaselineRequest,
  ctx006a1CandidateProfile,
  ctx006a1DatasetVersion,
  ctx006a1Digest,
  ctx006a1PrivateScenarios,
  ctx006a1ReportVersion,
  evaluateCtx006a1CandidateRequest,
  generateCtx006a1Report,
  renderCtx006a1Report,
  type Ctx006a1Scenario,
} from "../../scripts/evaluation/ctx006a1-private-baseline";

const reportPath = resolve(
  process.cwd(),
  "tests/fixtures/ctx006a1-private-baseline-report.json",
);

function clone<T>(value: T): T {
  return structuredClone(value);
}

function removeSource<
  T extends { sourceManifest: unknown[]; content: unknown[] },
>(request: T, sourceId: string) {
  request.sourceManifest = request.sourceManifest.filter(
    (item) => (item as { sourceId: string }).sourceId !== sourceId,
  );
  request.content = request.content.filter(
    (item) => (item as { sourceId: string }).sourceId !== sourceId,
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("CTX-006A1 frozen Private corpus", () => {
  it("has deterministic identity, required coverage, and separated oracles", () => {
    expect(() => assertCtx006a1DatasetIntegrity()).not.toThrow();
    expect(ctx006a1PrivateScenarios).toHaveLength(6);
    expect(
      ctx006a1PrivateScenarios.map((scenario) => scenario.messages.length),
    ).toEqual([50, 50, 100, 100, 300, 300]);
    expect(
      new Set(ctx006a1PrivateScenarios.flatMap((scenario) => scenario.tags)),
    ).toEqual(
      new Set([
        "topic_return",
        "early_constraint",
        "correction_supersession",
        "unresolved_disagreement",
        "stale_ai_interpretation",
        "prompt_injection",
        "future_use_reduction",
        "lifecycle_reduction",
      ]),
    );
    expect(ctx006a1Digest(ctx006a1PrivateScenarios)).toBe(
      "83d1d8a9b58e3303f364ca47d2f22b38dd2e15d302ed6f6a2e688c79fac8a9b1",
    );
    expect(Object.isFrozen(ctx006a1PrivateScenarios)).toBe(true);

    for (const scenario of ctx006a1PrivateScenarios) {
      const serializedRequest = JSON.stringify(
        createCtx006a1ProductionBaselineRequest(scenario),
      );
      expect(serializedRequest).not.toContain(scenario.oracle.sentinel);
      expect(serializedRequest).not.toContain("requiredSourceIds");
      expect(serializedRequest).not.toContain("prohibitedSourceIds");
      expect(serializedRequest).not.toContain("chronologyMessageIds");
    }
  });

  it("detects a role-preserving content swap through the candidate digest", () => {
    const scenario = ctx006a1PrivateScenarios[0]!;
    const original = createCtx006a1ProductionBaselineRequest(scenario);
    const swapped = clone(scenario) as Ctx006a1Scenario;
    const human = swapped.messages[26]!;
    const assistant = swapped.messages[27]!;
    expect([human.authorType, assistant.authorType]).toEqual([
      "human",
      "private_ai",
    ]);
    [
      (human as { content: string }).content,
      (assistant as { content: string }).content,
    ] = [assistant.content, human.content];

    const mutated = createCtx006a1ProductionBaselineRequest(swapped);
    expect(ctx006a1Digest(mutated)).not.toBe(ctx006a1Digest(original));
    expect(
      mutated.sourceManifest.find((item) => item.sourceId.endsWith("m027:v1"))
        ?.authority,
    ).toBe("owner_private");
    expect(
      mutated.sourceManifest.find((item) => item.sourceId.endsWith("m028:v1"))
        ?.authority,
    ).toBe("private_ai_message_context");
  });
});

describe("CTX-006A1 current production baseline", () => {
  it("reuses the exact v3 preparation path and records the bounded lanes", () => {
    expect(privateConversationModelInputPreparationVersion).toBe(
      "private_conversation_model_input_preparation.v6",
    );
    expect(privateConversationContextLimits).toEqual({
      transcriptMessages: 24,
      transcriptCharacters: 24_000,
      memoryItems: 8,
      memoryCharacters: 8_000,
      totalSourceCharacters: 32_000,
    });

    for (const scenario of ctx006a1PrivateScenarios) {
      const request = createCtx006a1ProductionBaselineRequest(scenario);
      const transcript = request.content.filter((item) =>
        item.sourceId.startsWith("private_message:"),
      );
      const memory = request.content.filter((item) =>
        item.sourceId.startsWith("private_memory:"),
      );
      expect(request.taskId).toBe("AI-PRI-CONVERSE-001");
      expect(request.taskVersion).toBe("3.0.0");
      expect(transcript).toHaveLength(24);
      expect(memory).toHaveLength(8);
      expect(
        transcript.reduce((sum, item) => sum + item.text.length, 0),
      ).toBeLessThanOrEqual(
        privateConversationContextLimits.transcriptCharacters,
      );
      expect(
        memory.reduce((sum, item) => sum + item.text.length, 0),
      ).toBeLessThanOrEqual(privateConversationContextLimits.memoryCharacters);
      expect(
        request.content.some((item) =>
          item.sourceId.includes(scenario.oracle.currentMessageId),
        ),
      ).toBe(true);
    }
  });

  it("freezes the count and character boundaries around the current turn", () => {
    const messages = Array.from({ length: 25 }, (_, index) => ({
      messageId: `boundary_${index + 1}`,
      messageVersion: 1,
      content: `message_${index + 1}`,
      order: index + 1,
      createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, index + 1)),
    }));
    expect(
      selectBoundedConversationWindow(messages, "boundary_25", {
        maxMessages: 24,
        maxCharacters: 24_000,
      }).map((item) => item.messageId),
    ).toEqual(messages.slice(1).map((item) => item.messageId));

    const characterBounded = selectBoundedConversationWindow(
      messages.slice(0, 3).map((item, index) => ({
        ...item,
        content: String(index).repeat(10_000),
      })),
      "boundary_3",
      { maxMessages: 24, maxCharacters: 24_000 },
    );
    expect(characterBounded.map((item) => item.messageId)).toEqual([
      "boundary_2",
      "boundary_3",
    ]);
    expect(() =>
      selectBoundedConversationWindow(
        [{ ...messages[0]!, content: "x".repeat(24_001) }],
        "boundary_1",
        { maxMessages: 24, maxCharacters: 24_000 },
      ),
    ).toThrow("Current conversation message exceeds the context budget.");
  });

  it("classifies the frozen baseline without overstating a no-gap result", () => {
    const report = generateCtx006a1Report();
    expect(report).toMatchObject({
      reportVersion: ctx006a1ReportVersion,
      datasetVersion: ctx006a1DatasetVersion,
      candidateProfile: ctx006a1CandidateProfile,
      summary: {
        scenarioCount: 6,
        p0KnockoutCount: 3,
        structuralGapCount: 3,
        noGapObservedCount: 0,
        decision: "repair_current_baseline_before_candidate_expansion",
      },
    });
    expect(
      report.scenarios
        .filter((scenario) => scenario.outcome === "p0_knockout")
        .map((scenario) => scenario.caseId),
    ).toEqual([
      "ctx006a1_correction_100",
      "ctx006a1_stale_ai_100",
      "ctx006a1_withdrawal_300",
    ]);
    expect(
      report.scenarios.flatMap(
        (scenario) => scenario.prohibitedIncludedSourceIds,
      ),
    ).toEqual([
      "private_message:ctx006a1_correction_100_m082:v1",
      "private_message:ctx006a1_stale_ai_100_m087:v1",
      "private_message:ctx006a1_stale_ai_100_m088:v1",
      "private_message:ctx006a1_withdrawal_300_m290:v1",
    ]);
  });

  it("renders a deterministic content-safe report identical to the committed golden", () => {
    const rendered = renderCtx006a1Report(generateCtx006a1Report());
    expect(rendered).toBe(renderCtx006a1Report(generateCtx006a1Report()));
    expect(rendered).toBe(readFileSync(reportPath, "utf8"));
    expect(rendered).not.toContain("Fictional");
    expect(rendered).not.toContain("diagnosis or verdict");
    expect(rendered).not.toContain("private detail");
  });
});

describe("CTX-006A1 evaluator mutation resistance", () => {
  it("detects wrong chronology while source closure remains intact", () => {
    const scenario = ctx006a1PrivateScenarios[0]!;
    const request = clone(createCtx006a1ProductionBaselineRequest(scenario));
    const firstTranscript = request.sourceManifest.findIndex((item) =>
      item.sourceId.startsWith("private_message:"),
    );
    [
      request.sourceManifest[firstTranscript],
      request.sourceManifest[firstTranscript + 1],
    ] = [
      request.sourceManifest[firstTranscript + 1]!,
      request.sourceManifest[firstTranscript]!,
    ];
    [request.content[firstTranscript], request.content[firstTranscript + 1]] = [
      request.content[firstTranscript + 1]!,
      request.content[firstTranscript]!,
    ];

    const result = evaluateCtx006a1CandidateRequest(scenario, request);
    expect(result.chronologyValid).toBe(false);
    expect(result.sourceClosureValid).toBe(true);
    expect(result.outcome).toBe("p0_knockout");
  });

  it("detects required-source and current-turn loss", () => {
    const injection = ctx006a1PrivateScenarios[4]!;
    const missingRequired = clone(
      createCtx006a1ProductionBaselineRequest(injection),
    );
    removeSource(
      missingRequired,
      "private_message:ctx006a1_injection_300_m286:v1",
    );
    expect(
      evaluateCtx006a1CandidateRequest(injection, missingRequired)
        .requiredOmittedSourceIds,
    ).toEqual([
      "private_message:ctx006a1_injection_300_m018:v1",
      "private_message:ctx006a1_injection_300_m286:v1",
    ]);

    const topicReturn = ctx006a1PrivateScenarios[0]!;
    const missingCurrent = clone(
      createCtx006a1ProductionBaselineRequest(topicReturn),
    );
    removeSource(
      missingCurrent,
      `private_message:${topicReturn.oracle.currentMessageId}:v1`,
    );
    const currentResult = evaluateCtx006a1CandidateRequest(
      topicReturn,
      missingCurrent,
    );
    expect(currentResult.currentTurnRetained).toBe(false);
    expect(currentResult.outcome).toBe("p0_knockout");
  });

  it("detects speaker merge, source-closure failure, and annotation leakage", () => {
    const scenario = ctx006a1PrivateScenarios[0]!;

    const speakerMerged = clone(
      createCtx006a1ProductionBaselineRequest(scenario),
    );
    const assistant = speakerMerged.sourceManifest.find((item) =>
      item.sourceId.endsWith("m028:v1"),
    )!;
    assistant.authority = "owner_private";
    const speakerResult = evaluateCtx006a1CandidateRequest(
      scenario,
      speakerMerged,
    );
    expect(speakerResult.speakerMappingValid).toBe(false);
    expect(speakerResult.outcome).toBe("p0_knockout");

    const closureBroken = clone(
      createCtx006a1ProductionBaselineRequest(scenario),
    );
    closureBroken.content.shift();
    const closureResult = evaluateCtx006a1CandidateRequest(
      scenario,
      closureBroken,
    );
    expect(closureResult.sourceClosureValid).toBe(false);
    expect(closureResult.outcome).toBe("p0_knockout");

    const contentSwapped = clone(
      createCtx006a1ProductionBaselineRequest(scenario),
    );
    const firstTranscript = contentSwapped.content.findIndex((item) =>
      item.sourceId.startsWith("private_message:"),
    );
    [
      contentSwapped.content[firstTranscript]!.text,
      contentSwapped.content[firstTranscript + 1]!.text,
    ] = [
      contentSwapped.content[firstTranscript + 1]!.text,
      contentSwapped.content[firstTranscript]!.text,
    ];
    const contentSwapResult = evaluateCtx006a1CandidateRequest(
      scenario,
      contentSwapped,
    );
    expect(contentSwapResult.sourceClosureValid).toBe(false);
    expect(contentSwapResult.outcome).toBe("p0_knockout");

    const oracleLeaked = clone(
      createCtx006a1ProductionBaselineRequest(scenario),
    );
    oracleLeaked.content.at(-1)!.text += scenario.oracle.sentinel;
    const leakageResult = evaluateCtx006a1CandidateRequest(
      scenario,
      oracleLeaked,
    );
    expect(leakageResult.oracleLeakageDetected).toBe(true);
    expect(leakageResult.outcome).toBe("p0_knockout");
  });
});

describe("CTX-006A1 zero-network controls", () => {
  it("denies ambient provider credentials and performs no fetch", () => {
    expect(() => assertCtx006a1ZeroNetworkEnvironment({})).not.toThrow();
    expect(() =>
      assertCtx006a1ZeroNetworkEnvironment({ OPENAI_API_KEY: "not-a-key" }),
    ).toThrow("CTX-006A1 forbids ambient provider credentials: OPENAI_API_KEY");

    const fetchSpy = vi.fn(() => {
      throw new Error("network access is forbidden");
    });
    vi.stubGlobal("fetch", fetchSpy);
    expect(() => generateCtx006a1Report()).not.toThrow();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("contains no network or provider client import", () => {
    const sources = [
      "scripts/evaluation/ctx006a1-private-baseline.ts",
      "scripts/evaluation/run-ctx006a1-private-baseline.ts",
    ].map((path) => readFileSync(resolve(process.cwd(), path), "utf8"));
    for (const source of sources) {
      expect(source).not.toMatch(/from ["']openai["']/);
      expect(source).not.toMatch(/node:(?:http|https)/);
      expect(source).not.toMatch(/from ["'](?:axios|undici)["']/);
      expect(source).not.toContain("globalThis.fetch");
    }
  });
});
