import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { relative, resolve } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  buildPrivateConversationCandidateInput,
  privateConversationCandidateInputProfile,
  privateConversationCandidateProviderProjectionIds,
  type PrivateConversationCandidateInput,
} from "@/server/ai/contracts/model-input-vnext-private-candidate-profile";
import {
  assertPrivateCandidateResponsesProjectionClosure,
  capturePrivateCandidateRawReplayEnvelope,
  privateCandidateRawReplayVersion,
  privateCandidateResponsesProjectionVersion,
  projectPrivateCandidateToResponses,
  type PrivateCandidateProviderReplayMaterial,
  type PrivateCandidateResponsesScope,
} from "@/server/ai/contracts/private-candidate-responses-projection";
import {
  providerReplayItemReferenceSchema,
  type ProviderReplayItemReference,
} from "@/server/ai/contracts/model-input-vnext-replay";
import {
  canonicalDigest,
  canonicalJson,
  sha256Utf8,
} from "@/server/ai/contracts/model-input-vnext-primitives";

import {
  createCtx006a3EvaluationProjection,
  ctx006a3CandidateCaps,
  ctx006a3HoldoutScenarios,
  projectCtx006a3CandidateScenario,
  type Ctx006a3EvaluationProjection,
} from "../../scripts/evaluation/ctx006a3-private-cap48-independent-holdout";

const fixtureBindings = [
  [
    "tests/fixtures/ctx006a3-private-cap48-independent-holdout-report.json",
    "19a4a195e6ce8a9abcbb1cad04788e651c718ba82ea0a87081cbe0cb845d1908",
  ],
  [
    "tests/fixtures/ctx006a5-private-provider-native-roundtrip-report.json",
    "3e08e331b57ec037f6b2fb49195bd0f9527538e65d73594ab0f2df2fe71285c4",
  ],
  [
    "tests/fixtures/ctx006a6-private-provider-replay-operational-report.json",
    "ce1b8fe3021003d6c02a0708120b88e791017ddfd041ee49c7dd4667fba96bfb",
  ],
] as const;

const scope: PrivateCandidateResponsesScope = {
  principalScopeDigest: sha256Utf8("ctxfnd001c2a:principal"),
  contextSegmentDigest: sha256Utf8("ctxfnd001c2a:segment"),
  continuityEpoch: 7,
  eligibilityEpoch: 11,
};

function projection(messageCap: 24 | 48 = 48) {
  return createCtx006a3EvaluationProjection(
    projectCtx006a3CandidateScenario(ctx006a3HoldoutScenarios[0]!),
    messageCap,
  );
}

function candidate(
  exact: Ctx006a3EvaluationProjection,
  references: readonly ProviderReplayItemReference[] = [],
): PrivateConversationCandidateInput {
  return buildPrivateConversationCandidateInput({
    exactProjectionId: exact.candidateProfile,
    messageCap: exact.messageCap,
    operationId: exact.operationId,
    currentSourceId: exact.currentSourceId,
    transcript: exact.transcript,
    memory: exact.memory,
    providerReplayItems: references,
  });
}

function rawReplay() {
  return capturePrivateCandidateRawReplayEnvelope(scope, {
    id: "resp_ctxfnd001c2a",
    status: "completed",
    output: [
      {
        id: "rs_ctxfnd001c2a",
        type: "reasoning",
        status: "completed",
        summary: [],
        encrypted_content: "opaque_ctxfnd001c2a",
      },
      {
        id: "msg_ctxfnd001c2a",
        type: "message",
        role: "assistant",
        status: "completed",
        phase: "final_answer",
        content: [
          {
            type: "output_text",
            text: "Fictional provider output for C2A: café 👩🏽‍💻",
            annotations: [],
          },
        ],
      },
    ],
  });
}

function replayClosure(exact: Ctx006a3EvaluationProjection) {
  const envelope = rawReplay();
  const binding = {
    artifactId: "replay.ctxfnd001c2a",
    artifactHash: envelope.outputSha256,
    envelopeDigest: sha256Utf8("ctxfnd001c2a:envelope"),
    producingCompatibilityDigest: sha256Utf8("ctxfnd001c2a:compatibility"),
    principalScopeKind: "owner_private" as const,
    principalScopeDigest: scope.principalScopeDigest,
    contextSegmentDigest: scope.contextSegmentDigest,
    continuityEpoch: scope.continuityEpoch,
    eligibilityEpoch: scope.eligibilityEpoch,
    causalCutoff: {
      kind: "private_trigger_ordinal" as const,
      value: exact.transcript.at(-1)!.order - 1,
    },
    headSourceId: "private.ai.ctxfnd001c2a",
    propagationCeiling: "primary" as const,
    coverageDigest: sha256Utf8("ctxfnd001c2a:coverage"),
  };
  const references = envelope.items.map((item, replayOrdinal) => {
    const canonicalByteLength = Buffer.byteLength(canonicalJson(item), "utf8");
    return providerReplayItemReferenceSchema.parse({
      formatVersion: "provider_replay_artifact.v1",
      ...binding,
      itemHandle: (item as { id: string }).id,
      replayOrdinal,
      itemClass: item.type === "reasoning" ? "reasoning" : "assistant_message",
      itemHash: canonicalDigest(item),
      canonicalByteLength,
      estimatedTokens: canonicalByteLength,
    });
  });
  const material: PrivateCandidateProviderReplayMaterial = {
    envelope,
    binding,
  };
  return { material, references };
}

function sha256File(path: string) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("[EMO-CTX-MODEL-INPUT-018..021] CTX-FND-001C2A Private candidate Responses projection", () => {
  it("projects every cap-24 and cap-48 holdout candidate losslessly", () => {
    let count = 0;
    for (const messageCap of ctx006a3CandidateCaps) {
      for (const scenario of ctx006a3HoldoutScenarios) {
        const exact = createCtx006a3EvaluationProjection(
          projectCtx006a3CandidateScenario(scenario),
          messageCap,
        );
        const input = candidate(exact);
        const mapped = projectPrivateCandidateToResponses({
          candidate: input,
          scope,
        });
        expect(() =>
          assertPrivateCandidateResponsesProjectionClosure(input, mapped),
        ).not.toThrow();
        expect(mapped.mapperVersion).toBe(
          privateCandidateResponsesProjectionVersion,
        );
        expect(mapped.profile).toBe(
          privateConversationCandidateProviderProjectionIds[messageCap],
        );
        expect(mapped.sourceManifest.at(-1)).toMatchObject({
          sourceId: exact.currentSourceId,
          isCurrent: true,
          ordinal: mapped.input.length - 1,
        });
        expect(mapped.replayManifest).toEqual([]);
        expect(Object.isFrozen(mapped)).toBe(true);
        count += 1;
      }
    }
    expect(count).toBe(96);
  });

  it("closes authorized raw replay bytes and references before projection", () => {
    const exact = projection();
    const closure = replayClosure(exact);
    const input = candidate(exact, closure.references);
    const mapped = projectPrivateCandidateToResponses({
      candidate: input,
      scope,
      replayMaterial: closure.material,
    });
    expect(() =>
      assertPrivateCandidateResponsesProjectionClosure(
        input,
        mapped,
        closure.material,
      ),
    ).not.toThrow();
    expect(mapped.replayManifest.map((item) => item.itemType)).toEqual([
      "reasoning",
      "message",
    ]);
    expect(mapped.replayManifest.at(-1)!.ordinal).toBeLessThan(
      mapped.sourceManifest.at(-1)!.ordinal,
    );
    expect(mapped.input[mapped.replayManifest[0]!.ordinal]).toEqual(
      closure.material.envelope.items[0],
    );
    expect(privateCandidateRawReplayVersion).toBe(
      privateConversationCandidateInputProfile.operationalReplayBinding
        .replayVersion,
    );
  });

  it("fails closed on missing, mutated, reordered, or stale replay closure", () => {
    const exact = projection();
    const closure = replayClosure(exact);
    const input = candidate(exact, closure.references);
    expect(() =>
      projectPrivateCandidateToResponses({ candidate: input, scope }),
    ).toThrow(/requires raw replay material/i);
    expect(() =>
      projectPrivateCandidateToResponses({
        candidate: candidate(exact),
        scope,
        replayMaterial: closure.material,
      }),
    ).toThrow(/without candidate references/i);

    for (const mutate of [
      (value: PrivateCandidateProviderReplayMaterial) => {
        (value.binding as { artifactId: string }).artifactId =
          "replay.ctxfnd001c2a.drift";
      },
      (value: PrivateCandidateProviderReplayMaterial) => {
        (
          value.binding as { producingCompatibilityDigest: string }
        ).producingCompatibilityDigest = "0".repeat(64);
      },
      (value: PrivateCandidateProviderReplayMaterial) => {
        (value.binding as { coverageDigest: string }).coverageDigest =
          "1".repeat(64);
      },
      (value: PrivateCandidateProviderReplayMaterial) => {
        (value.binding as { eligibilityEpoch: number }).eligibilityEpoch += 1;
      },
      (value: PrivateCandidateProviderReplayMaterial) => {
        const items = value.envelope.items as unknown as unknown[];
        [items[0], items[1]] = [items[1], items[0]];
      },
      (value: PrivateCandidateProviderReplayMaterial) => {
        const item = value.envelope.items[1] as {
          content: Array<{ text: string }>;
        };
        item.content[0]!.text = "mutated";
      },
    ]) {
      const mutated = structuredClone(closure.material);
      mutate(mutated);
      expect(() =>
        projectPrivateCandidateToResponses({
          candidate: input,
          scope,
          replayMaterial: mutated,
        }),
      ).toThrow(/rejects/i);
    }

    const driftedReferences = closure.references.map((reference, index) =>
      index === 0 ? { ...reference, itemHash: "2".repeat(64) } : reference,
    );
    expect(() =>
      projectPrivateCandidateToResponses({
        candidate: candidate(exact, driftedReferences),
        scope,
        replayMaterial: closure.material,
      }),
    ).toThrow(/item\/reference identity/i);
  });

  it("preserves immutable controls, zero-network behavior, and direct-import isolation", () => {
    for (const [path, expected] of fixtureBindings) {
      expect(sha256File(resolve(path))).toBe(expected);
    }
    const fetchSpy = vi.fn(() => {
      throw new Error("Network access is forbidden.");
    });
    vi.stubGlobal("fetch", fetchSpy);
    expect(() =>
      projectPrivateCandidateToResponses({
        candidate: candidate(projection(24)),
        scope,
      }),
    ).not.toThrow();
    expect(fetchSpy).not.toHaveBeenCalled();

    const contractPath = resolve(
      "src/server/ai/contracts/private-candidate-responses-projection.ts",
    );
    const contractSource = readFileSync(contractPath, "utf8");
    expect(contractSource).not.toMatch(/from ["']openai["']/);
    expect(contractSource).not.toContain("provider-control/");
    expect(contractSource).not.toMatch(/node:(?:http|https)/);
    expect(contractSource).not.toContain("globalThis.fetch");
    expect(contractSource).not.toMatch(/\.responses\.(?:create|compact)/);

    const consumers = readdirSync(resolve("src"), {
      recursive: true,
      withFileTypes: true,
    })
      .filter(
        (entry) =>
          entry.isFile() &&
          (entry.name.endsWith(".ts") || entry.name.endsWith(".tsx")),
      )
      .map((entry) => resolve(entry.parentPath, entry.name))
      .filter(
        (path) =>
          path !== contractPath &&
          readFileSync(path, "utf8").includes(
            "private-candidate-responses-projection",
          ),
      )
      .map((path) => relative(process.cwd(), path));
    expect(consumers).toEqual([
      "src/server/ai/provider-control/provider-continuity-compatibility-profile.ts",
      "src/server/ai/provider-control/provider-fictional-candidate-execution-assembly.ts",
    ]);
    expect(
      privateConversationCandidateInputProfile.runtimeReachability,
    ).toEqual({
      registeredModelInputProfile: false,
      selectableModes: [],
      providerProjectionImplemented: false,
      productionDispatchAuthorized: false,
    });
  });
});
