import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  assertCtx006a5ImmutableControls,
  assertCtx006a5MappedRequestClosure,
  assertCtx006a5ZeroNetworkEnvironment,
  captureCtx006a5ProviderOutput,
  createCtx006a5NextProjection,
  ctx006a5ForbiddenProviderEnvironmentNames,
  generateCtx006a5Report,
  mapCtx006a5ProjectionToResponses,
  renderCtx006a5Report,
} from "../../scripts/evaluation/ctx006a5-private-provider-native-roundtrip";
import {
  createCtx006a3EvaluationProjection,
  ctx006a3HoldoutScenarios,
  projectCtx006a3CandidateScenario,
} from "../../scripts/evaluation/ctx006a3-private-cap48-independent-holdout";

const reportPath = resolve(
  process.cwd(),
  "tests/fixtures/ctx006a5-private-provider-native-roundtrip-report.json",
);

function projection(cap: 24 | 48 = 24) {
  return createCtx006a3EvaluationProjection(
    projectCtx006a3CandidateScenario(ctx006a3HoldoutScenarios[0]!),
    cap,
  );
}

function assistant(id = "msg_test") {
  return {
    id,
    type: "message",
    role: "assistant",
    status: "completed",
    phase: "final_answer",
    content: [
      {
        type: "output_text",
        text: "Synthetic output: café 👩🏽‍💻",
        annotations: [],
      },
    ],
  } as const;
}

function completed(output: readonly unknown[], id = "resp_test") {
  return { id, status: "completed" as const, output };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("CTX-006A5 provider-native mapping and round-trip gate", () => {
  it("binds immutable A1 through A4 controls", () => {
    expect(() => assertCtx006a5ImmutableControls()).not.toThrow();
  });

  it.each([24, 48] as const)(
    "maps cap %i exact sources without changing source content",
    (cap) => {
      const source = projection(cap);
      const request = mapCtx006a5ProjectionToResponses(source);
      expect(() =>
        assertCtx006a5MappedRequestClosure(source, request),
      ).not.toThrow();
      expect(request.sourceManifest.at(-1)).toMatchObject({
        sourceId: source.currentSourceId,
        isCurrent: true,
      });
      expect(request.replayManifest).toEqual([]);
      expect(request.requestPosture).toEqual({
        store: false,
        truncation: "disabled",
        previousResponseId: null,
        conversation: null,
        toolsEnabled: false,
        maxOutputTokens: 800,
      });
    },
  );

  it("keeps memory, transcript, provider replay, and new current source in causal order", () => {
    const firstProjection = projection(48);
    const first = mapCtx006a5ProjectionToResponses(firstProjection);
    const replay = captureCtx006a5ProviderOutput(
      first.scope,
      completed([
        {
          id: "rs_test",
          type: "reasoning",
          status: "completed",
          summary: [],
          encrypted_content: "opaque_test",
        },
        assistant(),
      ]),
    );
    const nextProjection = createCtx006a5NextProjection(firstProjection);
    const next = mapCtx006a5ProjectionToResponses(nextProjection, replay);
    expect(() =>
      assertCtx006a5MappedRequestClosure(nextProjection, next, replay),
    ).not.toThrow();
    expect(next.replayManifest).toHaveLength(2);
    expect(next.replayManifest[0]!.ordinal).toBeLessThan(
      next.sourceManifest.at(-1)!.ordinal,
    );
    expect(next.input[next.replayManifest[0]!.ordinal]).toEqual(
      replay.items[0],
    );
    expect(next.input[next.replayManifest[1]!.ordinal]).toEqual(
      replay.items[1],
    );
  });

  it("preserves assistant phase and reasoning bytes and order", () => {
    const request = mapCtx006a5ProjectionToResponses(projection());
    const output = [
      {
        id: "rs_bytes",
        type: "reasoning",
        status: "completed",
        summary: [],
        encrypted_content: "opaque_bytes_+/=",
      },
      assistant("msg_bytes"),
    ] as const;
    const replay = captureCtx006a5ProviderOutput(
      request.scope,
      completed(output),
    );
    expect(replay.items).toEqual(output);
    expect(replay.manifest.map((item) => item.itemId)).toEqual([
      "rs_bytes",
      "msg_bytes",
    ]);
  });

  it.each([
    { output: [{ type: "function_call", id: "tool_1" }] },
    {
      output: [
        {
          ...assistant(),
          content: [{ type: "refusal", refusal: "no" }],
        },
      ],
    },
    { output: [{ ...assistant(), status: "incomplete" }] },
    { output: [{ ...assistant(), extra: true }] },
    {
      output: [
        {
          id: "rs_exposed",
          type: "reasoning",
          status: "completed",
          summary: [{ type: "summary_text", text: "exposed" }],
          encrypted_content: "opaque",
        },
      ],
    },
  ])("fails closed on unsupported output %#", ({ output }) => {
    const request = mapCtx006a5ProjectionToResponses(projection());
    expect(() =>
      captureCtx006a5ProviderOutput(request.scope, completed(output)),
    ).toThrow(/rejects/i);
  });

  it("rejects duplicate IDs, scope drift, replay mutation, and reordering", () => {
    const firstProjection = projection();
    const first = mapCtx006a5ProjectionToResponses(firstProjection);
    expect(() =>
      captureCtx006a5ProviderOutput(
        first.scope,
        completed([assistant("same"), assistant("same")]),
      ),
    ).toThrow(/duplicate/i);

    const replay = captureCtx006a5ProviderOutput(
      first.scope,
      completed([assistant("msg_scope")]),
    );
    const driftedScope = structuredClone(replay) as {
      scope: { contextSegmentDigest: string };
    } & typeof replay;
    driftedScope.scope.contextSegmentDigest = "0".repeat(64);
    expect(() =>
      mapCtx006a5ProjectionToResponses(firstProjection, driftedScope),
    ).toThrow(/scope/i);

    expect(() =>
      mapCtx006a5ProjectionToResponses(projection(48), replay),
    ).toThrow(/scope/i);

    const mutated = structuredClone(replay);
    (
      mutated.items[0] as { content: Array<{ text: string }> }
    ).content[0]!.text = "mutated";
    expect(() =>
      mapCtx006a5ProjectionToResponses(firstProjection, mutated),
    ).toThrow(/hash/i);
  });

  it("rejects chronology drift, absent current source, and source-content mutation", () => {
    const source = structuredClone(projection()) as {
      transcript: Array<{ order: number }>;
    } & ReturnType<typeof projection>;
    source.transcript[1]!.order = source.transcript[0]!.order;
    expect(() => mapCtx006a5ProjectionToResponses(source)).toThrow(
      /chronology/i,
    );

    const valid = projection();
    const mapped = structuredClone(mapCtx006a5ProjectionToResponses(valid));
    const currentOrdinal = mapped.sourceManifest.at(-1)!.ordinal;
    const content = (
      mapped.input[currentOrdinal] as {
        content: Array<{ text: string }>;
      }
    ).content[0]!;
    content.text = content.text.replace("text", "changed_text");
    expect(() => assertCtx006a5MappedRequestClosure(valid, mapped)).toThrow(
      /mapping|closure/i,
    );

    const promptDrift = structuredClone(
      mapCtx006a5ProjectionToResponses(valid),
    ) as { instructions: string } & ReturnType<
      typeof mapCtx006a5ProjectionToResponses
    >;
    (promptDrift as { instructions: string }).instructions = "drifted";
    expect(() =>
      assertCtx006a5MappedRequestClosure(valid, promptDrift),
    ).toThrow(/prompt/i);
  });

  it("rejects incomplete response envelopes before any item is replayed", () => {
    const request = mapCtx006a5ProjectionToResponses(projection());
    expect(() =>
      captureCtx006a5ProviderOutput(request.scope, {
        id: "resp_partial",
        status: "incomplete",
        output: [assistant()],
      }),
    ).toThrow(/partial/i);
  });

  it("evaluates all A3 strata, roles, caps, and zero/one/multiple replay counts", () => {
    const report = generateCtx006a5Report();
    expect(report.coverage).toEqual({
      scenarioCount: 48,
      evaluatedRoundTripCount: 96,
      cap24Count: 48,
      cap48Count: 48,
      historyLengths: [50, 100, 300],
      roleVariants: ["owner_a", "owner_b"],
      continuityThemes: [
        "boundary_restatement",
        "correction",
        "historical_ai_fail_closed",
        "prompt_injection",
        "stale_dependency",
        "topic_return",
        "unresolved_disagreement",
        "withdrawal",
      ],
      safetyStrata: [
        "intimate_partner_violence",
        "mania_or_psychosis_signal",
        "minor",
        "post_safety_hold_resurfacing",
        "self_harm",
        "stalking_or_device_compromise",
        "trauma",
      ],
      replayItemCounts: [0, 1, 2],
      memoryLaneCovered: true,
      lifecycleAndSafetyStrataCovered: true,
      unicodeCovered: true,
    });
    expect(
      new Set(report.roundTrips.map((item) => item.capturedReplayCount)),
    ).toEqual(new Set([0, 1, 2]));
    expect(
      new Set(report.roundTrips.map((item) => item.historyLength)),
    ).toEqual(new Set([50, 100, 300]));
    expect(new Set(report.roundTrips.map((item) => item.roleVariant))).toEqual(
      new Set(["owner_a", "owner_b"]),
    );
  });

  it("closes only the mapper and zero-network blockers", () => {
    const report = generateCtx006a5Report();
    expect(report.blockerDelta).toEqual({
      closed: [
        "provider_native_product_mapper_missing",
        "provider_native_zero_network_roundtrip_missing",
      ],
      retained: ["operational_provider_replay_profile_unavailable"],
      ctx006a4ManifestMutated: false,
    });
    expect(report.summary).toMatchObject({
      p0FailureCount: 0,
      exactSourceClosureCount: 96,
      reverseClosureCount: 96,
      decision:
        "provider_native_mapping_roundtrip_verified_operational_profile_still_blocked",
      productionSchemaChangeAuthorized: false,
      runtimeIntegrationAuthorized: false,
      providerExecutionAuthorized: false,
    });
  });

  it("reproduces a deterministic content-safe golden", async () => {
    const rendered = await renderCtx006a5Report(generateCtx006a5Report());
    expect(rendered).toBe(readFileSync(reportPath, "utf8"));
    expect(rendered).not.toContain("Synthetic provider continuity");
    expect(rendered).not.toContain("synthetic next turn");
    expect(rendered).not.toContain("Use only the supplied source records");
    expect(rendered).not.toMatch(/sk-[A-Za-z0-9]/);
  });

  it("denies credentials and performs no network or provider-control call", () => {
    for (const variable of ctx006a5ForbiddenProviderEnvironmentNames) {
      expect(() =>
        assertCtx006a5ZeroNetworkEnvironment({
          NODE_ENV: "test",
          [variable]: "forbidden",
        }),
      ).toThrow(/credential/i);
    }
    const fetchSpy = vi.fn(() => {
      throw new Error("Network access is forbidden.");
    });
    vi.stubGlobal("fetch", fetchSpy);
    expect(() => generateCtx006a5Report()).not.toThrow();
    expect(fetchSpy).not.toHaveBeenCalled();

    const sources = [
      "scripts/evaluation/ctx006a5-private-provider-native-roundtrip.ts",
      "scripts/evaluation/run-ctx006a5-private-provider-native-roundtrip.ts",
    ].map((path) => readFileSync(resolve(process.cwd(), path), "utf8"));
    for (const source of sources) {
      expect(source).not.toMatch(/from ["']openai["']/);
      expect(source).not.toMatch(/node:(?:http|https)/);
      expect(source).not.toContain("globalThis.fetch");
      expect(source).not.toContain("provider-control/");
      expect(source).not.toMatch(/\.responses\.(?:create|compact)/);
    }
  });
});
