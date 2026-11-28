import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import {
  assertCtx006a6ImmutableControls,
  assertCtx006a6ZeroNetworkEnvironment,
  authorizeCtx006a6Replay,
  captureCtx006a6OperationalHead,
  createCtx006a6LifecycleSnapshot,
  createCtx006a6SyntheticAssistantBinding,
  createCtx006a6SyntheticSemanticEvidence,
  ctx006a6OperationalProfile,
  ctx006a6ProfileDigest,
  generateCtx006a6Report,
  renderCtx006a6Report,
  type Ctx006a6LifecycleSnapshot,
  type Ctx006a6Report,
} from "../../scripts/evaluation/ctx006a6-private-provider-replay-operational-profile";
import {
  createCtx006a3EvaluationProjection,
  ctx006a3HoldoutScenarios,
  projectCtx006a3CandidateScenario,
} from "../../scripts/evaluation/ctx006a3-private-cap48-independent-holdout";
import {
  captureCtx006a5ProviderOutput,
  createCtx006a5NextProjection,
  ctx006a5ForbiddenProviderEnvironmentNames,
  mapCtx006a5ProjectionToResponses,
} from "../../scripts/evaluation/ctx006a5-private-provider-native-roundtrip";

const reportPath = resolve(
  process.cwd(),
  "tests/fixtures/ctx006a6-private-provider-replay-operational-report.json",
);

function projection(cap: 24 | 48 = 24) {
  return createCtx006a3EvaluationProjection(
    projectCtx006a3CandidateScenario(ctx006a3HoldoutScenarios[0]!),
    cap,
  );
}

function assistant(id = "msg_ctx006a6_test", text = "Fictional output") {
  return {
    id,
    type: "message",
    role: "assistant",
    status: "completed",
    phase: "final_answer",
    content: [{ type: "output_text", text, annotations: [] }],
  } as const;
}

function reasoning(id = "rs_ctx006a6_test") {
  return {
    id,
    type: "reasoning",
    status: "completed",
    summary: [],
    encrypted_content: "opaque_ctx006a6_test",
  } as const;
}

function headFor(cap: 24 | 48 = 24) {
  const source = projection(cap);
  const snapshot = createCtx006a6LifecycleSnapshot(source);
  const request = mapCtx006a5ProjectionToResponses(source);
  const replay = captureCtx006a5ProviderOutput(request.scope, {
    id: `resp_ctx006a6_test_${cap}`,
    status: "completed",
    output: [reasoning(), assistant()],
  });
  return {
    source,
    snapshot,
    head: captureOperationalHead({
      projection: source,
      snapshot,
      replay,
    }),
  };
}

function captureOperationalHead(
  options: Pick<
    Parameters<typeof captureCtx006a6OperationalHead>[0],
    "projection" | "snapshot" | "replay"
  >,
) {
  return captureCtx006a6OperationalHead({
    ...options,
    semanticEvidence: createCtx006a6SyntheticSemanticEvidence(),
    assistantBinding: createCtx006a6SyntheticAssistantBinding(
      options.replay.responseId,
    ),
  });
}

function lifecycleForNext(
  source: ReturnType<typeof projection>,
  inherited: Ctx006a6LifecycleSnapshot["bindings"],
) {
  const next = createCtx006a5NextProjection(source);
  return {
    next,
    snapshot: createCtx006a6LifecycleSnapshot(next, inherited),
  };
}

let generatedReport: Ctx006a6Report;
const fetchSpy = vi.fn(() => {
  throw new Error("Network access is forbidden.");
});

beforeAll(() => {
  vi.stubGlobal("fetch", fetchSpy);
  generatedReport = generateCtx006a6Report();
});

afterAll(() => {
  vi.unstubAllGlobals();
});

describe("CTX-006A6 provider-replay operational profile", () => {
  it("binds immutable A1 through A5 controls", () => {
    expect(() => assertCtx006a6ImmutableControls()).not.toThrow();
  });

  it("freezes one runtime-inert current-turn profile", () => {
    expect(ctx006a6OperationalProfile).toMatchObject({
      profileVersion: "ctx006a6.private_provider_replay_operational_profile.v1",
      requestPosture: {
        store: false,
        truncation: "disabled",
        previousResponseId: null,
        conversation: null,
        reasoningContext: "current_turn",
      },
      limits: {
        retainedRawPredecessorResponses: 1,
        maxSemanticDependencyDepth: 8,
        maxCoverageEntries: 64,
        maxReplayItems: 2,
        maxReplayCanonicalBytes: 32_000,
        maxReplayEstimatedTokens: 32_000,
        maxOutputTokens: 800,
      },
      providerAuthority: "provider_continuity_only",
      productionCompatibility: "runtime_inert",
    });
    expect(ctx006a6ProfileDigest).toMatch(/^[a-f0-9]{64}$/);
    expect(Object.isFrozen(ctx006a6OperationalProfile)).toBe(true);
  });

  it.each([
    { output: [assistant()] },
    { output: [reasoning(), assistant()] },
  ] as const)(
    "admits only the frozen complete output sequences %#",
    ({ output }) => {
      const source = projection();
      const snapshot = createCtx006a6LifecycleSnapshot(source);
      const request = mapCtx006a5ProjectionToResponses(source);
      const replay = captureCtx006a5ProviderOutput(request.scope, {
        id: `resp_${output.length}`,
        status: "completed",
        output,
      });
      const head = captureOperationalHead({
        projection: source,
        snapshot,
        replay,
      });
      expect(head.references).toHaveLength(output.length);
      expect(head.references.map((item) => item.itemClass)).toEqual(
        output.length === 1
          ? ["assistant_message"]
          : ["reasoning", "assistant_message"],
      );
      expect(head.conservativeEstimatedTokens).toBe(head.canonicalByteLength);
    },
  );

  it("authorizes an intact next-turn head and keeps provider bytes non-authoritative", () => {
    const { source, head } = headFor();
    const next = lifecycleForNext(source, head.coverage);
    expect(
      authorizeCtx006a6Replay({
        projection: next.next,
        snapshot: next.snapshot,
        head,
      }),
    ).toMatchObject({ status: "use_provider_replay" });
    expect(
      new Set(head.references.map((item) => item.propagationCeiling)),
    ).toEqual(new Set(["primary"]));
    expect(head.coverage.at(-1)?.authority).not.toBe("owner_private");
    expect(head.references.every((item) => !Reflect.has(item, "text"))).toBe(
      true,
    );
  });

  it.each([
    ["profile", "profile_drift"],
    ["continuity_epoch", "scope_or_epoch_drift"],
    ["eligibility_epoch", "scope_or_epoch_drift"],
    ["source_version", "lifecycle_or_dependency_drift"],
    ["content", "lifecycle_or_dependency_drift"],
    ["dependency", "lifecycle_or_dependency_drift"],
    ["eligibility", "lifecycle_or_dependency_drift"],
  ] as const)("falls back before exposure on %s drift", (attack, reason) => {
    const { source, head } = headFor();
    const next = lifecycleForNext(source, head.coverage);
    const attackedHead = structuredClone(head) as Omit<
      typeof head,
      "profileDigest"
    > & {
      profileDigest: string;
    };
    const attackedSnapshot = structuredClone(next.snapshot) as unknown as Omit<
      typeof next.snapshot,
      "continuityEpoch" | "eligibilityEpoch" | "bindings"
    > & {
      continuityEpoch: number;
      eligibilityEpoch: number;
      bindings: Array<{
        sourceId: string;
        sourceVersion: number;
        contentSha256: string;
        dependencyClosureDigest: string;
        futureUseEligible: boolean;
        assistantOperationId: string | null;
        authority:
          | "owner_private"
          | "owner_private_memory"
          | "private_ai_message_context";
      }>;
    };
    if (attack === "profile") attackedHead.profileDigest = "0".repeat(64);
    if (attack === "continuity_epoch") attackedSnapshot.continuityEpoch += 1;
    if (attack === "eligibility_epoch") attackedSnapshot.eligibilityEpoch += 1;
    if (
      ["source_version", "content", "dependency", "eligibility"].includes(
        attack,
      )
    ) {
      const target = attackedSnapshot.bindings.find(
        (binding) => binding.sourceId === head.coverage[0]!.sourceId,
      )!;
      if (attack === "source_version") target.sourceVersion += 1;
      if (attack === "content") target.contentSha256 = "1".repeat(64);
      if (attack === "dependency") {
        target.dependencyClosureDigest = "2".repeat(64);
      }
      if (attack === "eligibility") {
        target.futureUseEligible = false;
      }
    }
    expect(
      authorizeCtx006a6Replay({
        projection: next.next,
        snapshot: attackedSnapshot as unknown as Ctx006a6LifecycleSnapshot,
        head: attackedHead,
      }),
    ).toEqual({ status: "fallback_bounded_exact", reason });
  });

  it("falls back on causal, cross-profile, replay-integrity, and depth attacks", () => {
    const { source, head } = headFor();
    const sameTurnSnapshot = createCtx006a6LifecycleSnapshot(
      source,
      head.coverage,
    );
    expect(
      authorizeCtx006a6Replay({
        projection: source,
        snapshot: sameTurnSnapshot,
        head,
      }),
    ).toEqual({
      status: "fallback_bounded_exact",
      reason: "causal_order_invalid",
    });

    const crossProfile = projection(48);
    const crossProfileSnapshot = createCtx006a6LifecycleSnapshot(
      crossProfile,
      head.coverage,
    );
    expect(
      authorizeCtx006a6Replay({
        projection: crossProfile,
        snapshot: crossProfileSnapshot,
        head,
      }),
    ).toEqual({
      status: "fallback_bounded_exact",
      reason: "scope_or_epoch_drift",
    });

    const next = lifecycleForNext(source, head.coverage);
    const mutated = structuredClone(head) as Omit<typeof head, "replay"> & {
      replay: {
        items: Array<{ encrypted_content?: string }>;
      } & typeof head.replay;
    };
    mutated.replay.items[0]!.encrypted_content = "mutated";
    expect(
      authorizeCtx006a6Replay({
        projection: next.next,
        snapshot: next.snapshot,
        head: mutated,
      }),
    ).toEqual({
      status: "fallback_bounded_exact",
      reason: "replay_integrity_invalid",
    });

    const exhausted = structuredClone(head) as Omit<
      typeof head,
      "dependencyDepth"
    > & { dependencyDepth: number };
    exhausted.dependencyDepth = 8;
    expect(
      authorizeCtx006a6Replay({
        projection: next.next,
        snapshot: next.snapshot,
        head: exhausted,
      }),
    ).toEqual({
      status: "fallback_bounded_exact",
      reason: "growth_reset_required",
    });
  });

  it("rejects empty, reordered, commentary, multiple-message, and oversized output", () => {
    const source = projection();
    const snapshot = createCtx006a6LifecycleSnapshot(source);
    const request = mapCtx006a5ProjectionToResponses(source);
    const capture = (id: string, output: readonly unknown[]) =>
      captureCtx006a5ProviderOutput(request.scope, {
        id,
        status: "completed",
        output,
      });
    expect(() =>
      captureOperationalHead({
        projection: source,
        snapshot,
        replay: capture("resp_empty", []),
      }),
    ).toThrow(/no head/i);
    expect(() =>
      captureOperationalHead({
        projection: source,
        snapshot,
        replay: capture("resp_reordered", [assistant(), reasoning()]),
      }),
    ).toThrow(/order|class/i);
    expect(() =>
      captureOperationalHead({
        projection: source,
        snapshot,
        replay: capture("resp_commentary", [
          { ...assistant(), phase: "commentary" },
        ]),
      }),
    ).toThrow(/non-final/i);
    expect(() =>
      captureOperationalHead({
        projection: source,
        snapshot,
        replay: capture("resp_multiple", [
          assistant("msg_1"),
          assistant("msg_2"),
        ]),
      }),
    ).toThrow(/order|class/i);
    expect(() =>
      captureOperationalHead({
        projection: source,
        snapshot,
        replay: capture("resp_oversized", [
          assistant("msg_oversized", "x".repeat(32_001)),
        ]),
      }),
    ).toThrow(/byte|token|growth/i);
  });

  it("requires explicit current-turn semantic evidence and canonical AI lifecycle admission", () => {
    const source = projection();
    const snapshot = createCtx006a6LifecycleSnapshot(source);
    const request = mapCtx006a5ProjectionToResponses(source);
    const replay = captureCtx006a5ProviderOutput(request.scope, {
      id: "resp_semantic_lifecycle",
      status: "completed",
      output: [reasoning(), assistant()],
    });
    const semanticDrift = {
      ...createCtx006a6SyntheticSemanticEvidence(),
      reasoningContext: "all_turns",
    } as const;
    expect(() =>
      captureCtx006a6OperationalHead({
        projection: source,
        snapshot,
        replay,
        semanticEvidence: semanticDrift,
        assistantBinding: createCtx006a6SyntheticAssistantBinding(
          replay.responseId,
        ),
      }),
    ).toThrow(/semantic/i);

    const ineligible = {
      ...createCtx006a6SyntheticAssistantBinding(replay.responseId),
      futureUseEligible: false,
    };
    expect(() =>
      captureCtx006a6OperationalHead({
        projection: source,
        snapshot,
        replay,
        semanticEvidence: createCtx006a6SyntheticSemanticEvidence(),
        assistantBinding: ineligible as unknown as Parameters<
          typeof captureCtx006a6OperationalHead
        >[0]["assistantBinding"],
      }),
    ).toThrow(/eligible canonical AI lifecycle/i);
  });

  it("evaluates all A3 chains and performs deterministic bounded resets", () => {
    const report = generatedReport;
    expect(report.coverage).toEqual({
      scenarioCount: 48,
      evaluatedChainCount: 96,
      evaluatedTurnsPerChain: 10,
      historyLengths: [50, 100, 300],
      roleVariants: ["owner_a", "owner_b"],
      cap24Count: 48,
      cap48Count: 48,
    });
    expect(report.summary).toMatchObject({
      p0FailureCount: 0,
      decision: "admit_runtime_inert_provider_replay_profile",
      ctx006a4ManifestMutated: false,
      productionProfileMutated: false,
      runtimeIntegrationAuthorized: false,
      providerExecutionAuthorized: false,
    });
    expect(report.summary.replayUseCount).toBeGreaterThan(0);
    expect(report.summary.boundedExactResetCount).toBeGreaterThan(0);
    expect(report.summary.maxObservedDependencyDepth).toBeLessThanOrEqual(8);
    expect(report.summary.maxObservedCoverageEntries).toBeLessThanOrEqual(64);
  });

  it("reproduces a deterministic content-safe golden report", async () => {
    const rendered = await renderCtx006a6Report(generatedReport);
    expect(rendered).toBe(readFileSync(reportPath, "utf8"));
    expect(rendered).not.toContain("Fictional provider replay output");
    expect(rendered).not.toContain("opaque_ctx006a6");
    expect(rendered).not.toContain("Use only the supplied source records");
    expect(rendered).not.toMatch(/sk-[A-Za-z0-9]/);
  });

  it("denies credentials and performs no network, SDK client, or provider-control call", () => {
    for (const variable of ctx006a5ForbiddenProviderEnvironmentNames) {
      expect(() =>
        assertCtx006a6ZeroNetworkEnvironment({
          NODE_ENV: "test",
          [variable]: "forbidden",
        }),
      ).toThrow(/credential/i);
    }
    expect(fetchSpy).not.toHaveBeenCalled();

    const sources = [
      "scripts/evaluation/ctx006a6-private-provider-replay-operational-profile.ts",
      "scripts/evaluation/run-ctx006a6-private-provider-replay-operational-profile.ts",
    ].map((path) => readFileSync(resolve(process.cwd(), path), "utf8"));
    for (const source of sources) {
      expect(source).not.toMatch(/from ["']openai["']/);
      expect(source).not.toMatch(/node:(?:http|https)/);
      expect(source).not.toContain("globalThis.fetch");
      expect(source).not.toContain("provider-operation-service");
      expect(source).not.toContain("openai-responses-transport");
      expect(source).not.toMatch(/\.responses\.(?:create|compact)/);
    }
  });
});
