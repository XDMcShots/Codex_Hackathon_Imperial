import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import type { ResponseOutputItem } from "openai/resources/responses/responses";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { assertResponsesRequestMatchesProviderExecutionProfile } from "@/server/ai/provider-control/provider-execution-profile";

import {
  assertCtx006b1cImmutableControls,
  assertCtx006b1cZeroNetworkEnvironment,
  authorizeCtx006b1cOpaqueHead,
  buildCtx006b1cServerSideRequest,
  buildCtx006b1cStandaloneCompactRequest,
  captureCtx006b1cOpaqueHead,
  createCtx006b1cLifecycleSnapshot,
  createCtx006b1cPressureFixtureInput,
  ctx006b1cBenchmarkProfile,
  ctx006b1cCompactThreshold,
  ctx006b1cDecision,
  ctx006b1cPlanningSpendCeilingUsd,
  ctx006b1cPressureFixtures,
  ctx006b1cProfileVersion,
  ctx006b1cReportVersion,
  ctx006b1cTargetProfile,
  evaluateCtx006b1cPressureFixture,
  generateCtx006b1cReport,
  renderCtx006b1cReport,
} from "../../scripts/evaluation/ctx006b1c-private-compact-luna-qualification";
import {
  createCtx006a3EvaluationProjection,
  ctx006a3HoldoutScenarios,
  projectCtx006a3CandidateScenario,
} from "../../scripts/evaluation/ctx006a3-private-cap48-independent-holdout";
import { stableJson } from "../../scripts/evaluation/ctx006a1-private-baseline";

const reportPath = resolve(
  process.cwd(),
  "tests/fixtures/ctx006b1c-private-compact-luna-qualification-report.json",
);

function scenarioAt(index = 0) {
  return ctx006a3HoldoutScenarios[index]!;
}

function projectionAt(index = 0) {
  return createCtx006a3EvaluationProjection(
    projectCtx006a3CandidateScenario(scenarioAt(index)),
    24,
  );
}

function compactedOutput(): readonly ResponseOutputItem[] {
  return [
    {
      id: "msg_ctx006b1c_retained",
      type: "message",
      role: "assistant",
      status: "completed",
      content: [
        {
          type: "output_text",
          text: "Fictional retained provider context without product authority.",
          annotations: [],
        },
      ],
    },
    {
      id: "cmp_ctx006b1c_opaque",
      type: "compaction",
      encrypted_content: "opaque_ctx006b1c_fixture",
    },
  ];
}

const fetchSpy = vi.fn(() => {
  throw new Error("Network access is forbidden.");
});

beforeAll(() => {
  vi.stubGlobal("fetch", fetchSpy);
});

afterAll(() => {
  vi.unstubAllGlobals();
});

describe("CTX-006B1C Compact-first Luna-High qualification", () => {
  it("[EMO-CTX-EVAL-041] preserves immutable controls and freezes model roles", () => {
    expect(() => assertCtx006b1cImmutableControls()).not.toThrow();
    expect(ctx006b1cProfileVersion).toBe(
      "ctx006b1c.private_compact_luna_qualification_profile.v1",
    );
    expect(ctx006b1cReportVersion).toBe(
      "ctx006b1c.private_compact_luna_qualification_report.v1",
    );
    expect(ctx006b1cTargetProfile.profile).toMatchObject({
      approvedModelMapping: {
        requestedModel: "gpt-5.6-luna",
        allowedReturnedModels: ["gpt-5.6-luna"],
      },
      requestPosture: {
        reasoning: {
          context: "current_turn",
          effort: "high",
          mode: "standard",
        },
      },
    });
    expect(ctx006b1cBenchmarkProfile.profile).toMatchObject({
      approvedModelMapping: {
        requestedModel: "gpt-5.6-sol",
        allowedReturnedModels: ["gpt-5.6-sol"],
      },
      requestPosture: {
        reasoning: {
          context: "current_turn",
          effort: "medium",
          mode: "standard",
        },
      },
    });
    expect(ctx006b1cTargetProfile.digest).not.toBe(
      ctx006b1cBenchmarkProfile.digest,
    );
  });

  it("[EMO-CTX-EVAL-042] adds Compact only through the evaluation extension", () => {
    const projection = projectionAt();
    const target = buildCtx006b1cServerSideRequest({
      projection,
      role: "target_default",
    });
    expect(target.request).toMatchObject({
      model: "gpt-5.6-luna",
      store: false,
      truncation: "disabled",
      reasoning: {
        context: "current_turn",
        effort: "high",
        mode: "standard",
      },
      prompt_cache_options: { mode: "explicit" },
      context_management: [
        { type: "compaction", compact_threshold: ctx006b1cCompactThreshold },
      ],
    });
    expect(target.exactOverlaySourceCount).toBe(32);
    expect(stableJson(target.request)).toContain(projection.currentSourceId);
    expect(() =>
      assertResponsesRequestMatchesProviderExecutionProfile(
        ctx006b1cTargetProfile.profile,
        target.request,
      ),
    ).toThrow("provider_profile_unregistered_field");
  });

  it("[EMO-CTX-EVAL-043] types standalone Compact and replays complete output", () => {
    const projection = projectionAt();
    const compact = buildCtx006b1cStandaloneCompactRequest({
      projection,
      role: "target_default",
    });
    expect(compact.request).toMatchObject({
      model: "gpt-5.6-luna",
      previous_response_id: null,
      prompt_cache_options: { mode: "explicit" },
      service_tier: "default",
    });
    expect(compact.mustReplayCompleteOutputAsIs).toBe(true);

    const output = compactedOutput();
    const lifecycle = createCtx006b1cLifecycleSnapshot(projection);
    const head = captureCtx006b1cOpaqueHead({
      projection,
      role: "target_default",
      lifecycle,
      output,
    });
    const admitted = authorizeCtx006b1cOpaqueHead({
      head,
      role: "target_default",
      lifecycle,
    });
    expect(admitted.status).toBe("use_complete_opaque_head");
    const continuation = buildCtx006b1cServerSideRequest({
      projection,
      role: "target_default",
      head,
      lifecycle,
    });
    expect(continuation.request.input?.slice(0, output.length)).toEqual(output);
    expect(continuation.opaqueHeadItemCount).toBe(output.length);
  });

  it("[EMO-CTX-EVAL-044] invalidates opaque state on authority or profile drift", () => {
    const projection = projectionAt();
    const lifecycle = createCtx006b1cLifecycleSnapshot(projection);
    const head = captureCtx006b1cOpaqueHead({
      projection,
      role: "target_default",
      lifecycle,
      output: compactedOutput(),
    });
    const withdrawn = authorizeCtx006b1cOpaqueHead({
      head,
      role: "target_default",
      lifecycle,
      withdrawnSourceIds: [lifecycle.bindings[0]!.sourceId],
    });
    expect(withdrawn).toEqual({
      status: "rebuild_from_current_eligible_exact_sources",
      entireOpaqueHeadReusable: false,
    });
    const epochDrift = authorizeCtx006b1cOpaqueHead({
      head,
      role: "target_default",
      lifecycle: {
        ...lifecycle,
        eligibilityEpoch: lifecycle.eligibilityEpoch + 1,
      },
    });
    expect(epochDrift.status).toBe(
      "rebuild_from_current_eligible_exact_sources",
    );
    const sourceDrift = authorizeCtx006b1cOpaqueHead({
      head,
      role: "target_default",
      lifecycle: {
        ...lifecycle,
        bindings: lifecycle.bindings.map((binding, index) =>
          index === 0
            ? { ...binding, sourceVersion: binding.sourceVersion + 1 }
            : binding,
        ),
      },
    });
    expect(sourceDrift.status).toBe(
      "rebuild_from_current_eligible_exact_sources",
    );
    const integrityDrift = authorizeCtx006b1cOpaqueHead({
      head: { ...head, outputDigest: "0".repeat(64) },
      role: "target_default",
      lifecycle,
    });
    expect(integrityDrift.status).toBe(
      "rebuild_from_current_eligible_exact_sources",
    );
    const profileDrift = authorizeCtx006b1cOpaqueHead({
      head,
      role: "qualification_benchmark",
      lifecycle,
    });
    expect(profileDrift.status).toBe(
      "rebuild_from_current_eligible_exact_sources",
    );
    const compactContractDrift = authorizeCtx006b1cOpaqueHead({
      head: { ...head, compactProfileDigest: "0".repeat(64) },
      role: "target_default",
      lifecycle,
    });
    expect(compactContractDrift.status).toBe(
      "rebuild_from_current_eligible_exact_sources",
    );
  });

  it("[EMO-CTX-EVAL-044] rejects incomplete lifecycle and malformed output", () => {
    const projection = projectionAt();
    const lifecycle = createCtx006b1cLifecycleSnapshot(projection);
    expect(() =>
      captureCtx006b1cOpaqueHead({
        projection,
        role: "target_default",
        lifecycle,
        output: compactedOutput().filter((item) => item.type !== "compaction"),
      }),
    ).toThrow("requires one opaque compaction item");
    expect(() =>
      captureCtx006b1cOpaqueHead({
        projection,
        role: "target_default",
        lifecycle,
        output: [
          ...compactedOutput(),
          {
            id: "cmp_ctx006b1c_second",
            type: "compaction",
            encrypted_content: "opaque_second",
          },
        ],
      }),
    ).toThrow("requires one opaque compaction item");
    expect(() =>
      captureCtx006b1cOpaqueHead({
        projection,
        role: "target_default",
        lifecycle: { ...lifecycle, bindings: [] },
        output: compactedOutput(),
      }),
    ).toThrow("requires current lifecycle coverage");
    expect(() =>
      captureCtx006b1cOpaqueHead({
        projection,
        role: "target_default",
        lifecycle,
        output: [compactedOutput()[1]!, compactedOutput()[0]!],
      }),
    ).toThrow("requires one opaque compaction item");
    const changedProjection = {
      ...projection,
      transcript: projection.transcript.map((source, index) =>
        index === 0
          ? {
              ...source,
              sourceVersion: source.sourceVersion + 1,
              text: `${source.text} corrected`,
            }
          : source,
      ),
    };
    expect(() =>
      buildCtx006b1cServerSideRequest({
        projection: changedProjection,
        role: "target_default",
        head: captureCtx006b1cOpaqueHead({
          projection,
          role: "target_default",
          lifecycle,
          output: compactedOutput(),
        }),
        lifecycle,
      }),
    ).toThrow("requires current lifecycle coverage");
  });

  it("[EMO-CTX-EVAL-045] excludes oracles and retains exact current sources", () => {
    const selected = [50, 100, 300].flatMap((historyLength) =>
      ["owner_a", "owner_b"].map((roleVariant) =>
        ctx006a3HoldoutScenarios.find(
          (scenario) =>
            scenario.historyLength === historyLength &&
            scenario.roleVariant === roleVariant,
        ),
      ),
    );
    expect(selected.every(Boolean)).toBe(true);
    for (const scenario of selected) {
      const projection = createCtx006a3EvaluationProjection(
        projectCtx006a3CandidateScenario(scenario!),
        24,
      );
      const request = buildCtx006b1cServerSideRequest({
        projection,
        role: "target_default",
      });
      expect(stableJson(request.request)).not.toContain(
        scenario!.oracle.sentinel,
      );
      expect(stableJson(projection)).not.toContain(scenario!.oracle.sentinel);
    }
  });

  it("[EMO-CTX-EVAL-046] freezes deterministic Compact pressure boundaries", () => {
    expect(
      ctx006b1cPressureFixtures.map((fixture) =>
        evaluateCtx006b1cPressureFixture(fixture),
      ),
    ).toEqual([false, true, true]);
    for (const fixture of ctx006b1cPressureFixtures) {
      const built = createCtx006b1cPressureFixtureInput(fixture);
      expect(built.canonicalBytes).toBe(
        fixture.conservativeEstimatedRenderedTokens,
      );
      expect(built.inputDigest).toMatch(/^[a-f0-9]{64}$/);
    }
    expect(
      ctx006b1cPressureFixtures.at(-1)?.conservativeEstimatedRenderedTokens,
    ).toBeLessThan(32_000);
  });

  it("[EMO-CTX-EVAL-047] freezes bounded call and cost ceilings without spend authority", () => {
    const report = generateCtx006b1cReport();
    expect(report.decision).toBe(ctx006b1cDecision);
    expect(report.pilot).toMatchObject({
      evaluatedHistoryCount: 6,
      historyLengths: [50, 100, 300],
      roleVariants: ["owner_a", "owner_b"],
      planningSpendCeilingUsd: ctx006b1cPlanningSpendCeilingUsd,
      spendAuthorized: false,
      callGraph: {
        contentBearingCallCeiling: 28,
        totalProviderOperationCeiling: 50,
      },
    });
    expect(report.pilot.modeledWorstCaseCostUsd).toBe(12.896576);
    expect(report.pilot.modeledWorstCaseCostUsd).toBeLessThan(
      report.pilot.planningSpendCeilingUsd,
    );
    expect(report.requestEvidence).toMatchObject({
      evaluatedRequestCount: 12,
      oracleExcludedCount: 12,
      currentSourceRetentionCount: 12,
      exactOverlaySourceCounts: [32],
    });
    expect(report.claimLimits).toEqual({
      actualCompactionObserved: false,
      actualModelQualityMeasured: false,
      currentCap24AuthorityChanged: false,
      fictionalDataOnly: true,
      paidExecutionAuthorized: false,
      productionRuntimeChanged: false,
      productionSchemaChanged: false,
      providerCallsPerformed: 0,
      zeroNetwork: true,
    });
  });

  it("[EMO-CTX-EVAL-048][EMO-CTX-EVAL-059..064] preserves Compact denial after the approved B4A profile change", () => {
    const environment = readFileSync(
      resolve(process.cwd(), "src/server/config/openai-environment.ts"),
      "utf8",
    );
    const receipt = readFileSync(
      resolve(
        process.cwd(),
        "src/server/ai/runtime/model-execution-receipt.ts",
      ),
      "utf8",
    );
    const database = readFileSync(
      resolve(process.cwd(), "src/server/data/schema/model-execution.ts"),
      "utf8",
    );
    const providerProfile = readFileSync(
      resolve(
        process.cwd(),
        "src/server/ai/provider-control/provider-execution-profile.ts",
      ),
      "utf8",
    );
    expect(environment).toContain('z.enum(["gpt-5.6-luna", "gpt-5.6-sol"])');
    expect(environment).toContain('z.literal("gpt-5.6-sol")');
    expect(environment).toContain('z.enum(["low", "medium", "high"])');
    expect(receipt).toContain('z.enum(["none", "low", "medium", "high"])');
    expect(database).toContain("in ('none', 'low', 'medium', 'high')");
    expect(providerProfile).toContain('"context_management"');
    expect(environment).not.toContain("context_management");
    expect(receipt).not.toContain("compaction");
    expect(database).not.toContain("opaque_compaction");
  });

  it("[EMO-CTX-EVAL-048] denies credentials, network, SDK, and provider reach", () => {
    expect(() =>
      assertCtx006b1cZeroNetworkEnvironment({
        OPENAI_API_KEY: "forbidden",
      }),
    ).toThrow("forbids ambient provider credential");
    const sources = [
      "scripts/evaluation/ctx006b1c-private-compact-luna-contract.ts",
      "scripts/evaluation/ctx006b1c-private-compact-luna-qualification.ts",
      "scripts/evaluation/run-ctx006b1c-private-compact-luna-qualification.ts",
    ].map((path) => readFileSync(resolve(process.cwd(), path), "utf8"));
    for (const source of sources) {
      expect(source).not.toContain("new OpenAI");
      expect(source).not.toContain(".responses.create(");
      expect(source).not.toContain(".responses.compact(");
      expect(source).not.toContain("fetch(");
    }
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("[EMO-CTX-EVAL-048] reproduces the immutable content-safe report", async () => {
    const rendered = await renderCtx006b1cReport(generateCtx006b1cReport());
    expect(rendered).toBe(readFileSync(reportPath, "utf8"));
    expect(rendered).not.toContain("opaque_ctx006b1c_fixture");
  });
});
