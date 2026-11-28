import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { relative, resolve } from "node:path";

import { describe, expect, it } from "vitest";

import {
  buildPrivateConversationCandidateInput,
  privateConversationCandidateInputProfile,
  privateConversationCandidateInputProfileId,
  privateConversationCandidateInputSchema,
  privateConversationProductionProfileDigest,
  type PrivateConversationCandidateInputOptions,
} from "@/server/ai/contracts/model-input-vnext-private-candidate-profile";
import {
  modelInputVNextContractVersion,
  modelInputVNextProfileIds,
  modelInputVNextTaskProfiles,
} from "@/server/ai/contracts/model-input-vnext-task-profiles";
import { modelInputVNextTaskStateSchema } from "@/server/ai/contracts/model-input-vnext-task-state";
import type { ProviderReplayItemReference } from "@/server/ai/contracts/model-input-vnext-replay";

import {
  createCtx006a3EvaluationProjection,
  ctx006a3CandidateCaps,
  ctx006a3HoldoutScenarios,
  materializeCtx006a3ControlRequest,
  projectCtx006a3CandidateScenario,
} from "../../scripts/evaluation/ctx006a3-private-cap48-independent-holdout";
import {
  ctx006a5MapperVersion,
  ctx006a5ReplayVersion,
  mapCtx006a5ProjectionToResponses,
} from "../../scripts/evaluation/ctx006a5-private-provider-native-roundtrip";
import {
  ctx006a6OperationalProfile,
  ctx006a6ProfileVersion,
} from "../../scripts/evaluation/ctx006a6-private-provider-replay-operational-profile";

const sha = "a".repeat(64);
const evidenceBindings = [
  {
    reportPath:
      "tests/fixtures/ctx006a3-private-cap48-independent-holdout-report.json",
    reportSha256:
      "19a4a195e6ce8a9abcbb1cad04788e651c718ba82ea0a87081cbe0cb845d1908",
  },
  {
    reportPath:
      "tests/fixtures/ctx006a5-private-provider-native-roundtrip-report.json",
    reportSha256:
      "3e08e331b57ec037f6b2fb49195bd0f9527538e65d73594ab0f2df2fe71285c4",
  },
  {
    reportPath:
      "tests/fixtures/ctx006a6-private-provider-replay-operational-report.json",
    reportSha256:
      "ce1b8fe3021003d6c02a0708120b88e791017ddfd041ee49c7dd4667fba96bfb",
  },
] as const;

function fileSha256(path: string) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function projection(messageCap: 24 | 48) {
  return createCtx006a3EvaluationProjection(
    projectCtx006a3CandidateScenario(ctx006a3HoldoutScenarios[0]!),
    messageCap,
  );
}

function replayReference(
  replayOrdinal: number,
  overrides: Partial<ProviderReplayItemReference> = {},
): ProviderReplayItemReference {
  return {
    formatVersion: "provider_replay_artifact.v1",
    artifactId: "replay.ctxfnd001c1",
    artifactHash: sha,
    envelopeDigest: "b".repeat(64),
    producingCompatibilityDigest: "c".repeat(64),
    principalScopeKind: "owner_private",
    principalScopeDigest: "d".repeat(64),
    contextSegmentDigest: "e".repeat(64),
    continuityEpoch: 1,
    eligibilityEpoch: 1,
    causalCutoff: { kind: "private_trigger_ordinal", value: 1 },
    headSourceId: "private.ai.ctxfnd001c1",
    propagationCeiling: "primary",
    itemHandle: `item.ctxfnd001c1.${replayOrdinal}`,
    replayOrdinal,
    itemClass: replayOrdinal === 0 ? "reasoning" : "assistant_message",
    itemHash: replayOrdinal === 0 ? "f".repeat(64) : "1".repeat(64),
    canonicalByteLength: 100,
    estimatedTokens: 100,
    coverageDigest: "2".repeat(64),
    ...overrides,
  };
}

function options(
  messageCap: 24 | 48,
  providerReplayItems: readonly ProviderReplayItemReference[] = [],
): PrivateConversationCandidateInputOptions {
  const candidate = projection(messageCap);
  return {
    exactProjectionId: candidate.candidateProfile,
    messageCap,
    operationId: candidate.operationId,
    currentSourceId: candidate.currentSourceId,
    transcript: candidate.transcript,
    memory: candidate.memory,
    providerReplayItems,
  };
}

describe("[EMO-CTX-MODEL-INPUT-014..017] CTX-FND-001C1 Private candidate input profile", () => {
  it("preserves Model Input v5, prior profiles, and immutable evidence controls", () => {
    expect(modelInputVNextContractVersion).toBe("model_input_vnext.v5");
    expect(modelInputVNextProfileIds).toHaveLength(16);
    expect(modelInputVNextProfileIds).toContain(
      "private_conversation_personal_support_v1",
    );
    expect(modelInputVNextProfileIds).not.toContain(
      privateConversationCandidateInputProfileId,
    );
    expect(
      modelInputVNextTaskStateSchema.safeParse({
        inputProfileId: privateConversationCandidateInputProfileId,
      }).success,
    ).toBe(false);
    expect(modelInputVNextTaskProfiles.private_conversation_v3).toMatchObject({
      inputProfileId: "private_conversation_v3",
      providerReplayPolicy: "prohibited",
      budget: { maxExactSources: 32, maxProviderReplayItems: 0 },
    });
    expect(privateConversationProductionProfileDigest).toBe(
      "5320286fe6d6b3a49b26af9f30c1e54b6f63485da8e545d473450673f5d0e5f9",
    );
    expect(Object.isFrozen(privateConversationCandidateInputProfile)).toBe(
      true,
    );
    expect(
      Object.isFrozen(
        privateConversationCandidateInputProfile.limits.providerReplay,
      ),
    ).toBe(true);
    for (const binding of evidenceBindings) {
      expect(fileSha256(resolve(binding.reportPath))).toBe(
        binding.reportSha256,
      );
    }
  });

  it("binds every A3 cap projection without changing the current schema boundary", () => {
    for (const messageCap of ctx006a3CandidateCaps) {
      for (const scenario of ctx006a3HoldoutScenarios) {
        const exact = createCtx006a3EvaluationProjection(
          projectCtx006a3CandidateScenario(scenario),
          messageCap,
        );
        const candidate = buildPrivateConversationCandidateInput({
          exactProjectionId: exact.candidateProfile,
          messageCap,
          operationId: exact.operationId,
          currentSourceId: exact.currentSourceId,
          transcript: exact.transcript,
          memory: exact.memory,
          providerReplayItems: [],
        });
        expect(candidate.currentSourceId).toBe(
          candidate.transcript.at(-1)?.sourceId,
        );
        expect(candidate.state).toBe("evaluation_candidate_only");
        expect(candidate.runtimeReachability).toEqual({
          registeredModelInputProfile: false,
          selectableModes: [],
          providerProjectionImplemented: false,
          productionDispatchAuthorized: false,
        });
        expect(Object.isFrozen(candidate)).toBe(true);
        expect(Object.isFrozen(candidate.transcript)).toBe(true);
        if (messageCap === 24) {
          expect(() => materializeCtx006a3ControlRequest(exact)).not.toThrow();
        } else {
          expect(exact.currentModelTaskRequestSchemaCompatible).toBe(false);
          expect(() => materializeCtx006a3ControlRequest(exact)).toThrow(
            /evaluation-only/,
          );
        }
      }
    }
  });

  it("binds the A5/A6 identity and admits only bounded non-Compact replay references", () => {
    expect(ctx006a5MapperVersion).toBe(
      privateConversationCandidateInputProfile.operationalReplayBinding
        .mapperVersion,
    );
    expect(ctx006a5ReplayVersion).toBe(
      privateConversationCandidateInputProfile.operationalReplayBinding
        .replayVersion,
    );
    expect(ctx006a6ProfileVersion).toBe(
      privateConversationCandidateInputProfile.operationalReplayBinding
        .profileVersion,
    );
    expect(ctx006a6OperationalProfile.limits).toMatchObject({
      maxSemanticDependencyDepth:
        privateConversationCandidateInputProfile.limits.providerReplay
          .maxSemanticDependencyDepth,
      maxCoverageEntries:
        privateConversationCandidateInputProfile.limits.providerReplay
          .maxCoverageEntries,
      maxReplayItems:
        privateConversationCandidateInputProfile.limits.providerReplay.maxItems,
      maxReplayCanonicalBytes:
        privateConversationCandidateInputProfile.limits.providerReplay
          .maxCanonicalBytes,
      maxReplayEstimatedTokens:
        privateConversationCandidateInputProfile.limits.providerReplay
          .maxEstimatedTokens,
    });

    const candidate = buildPrivateConversationCandidateInput(
      options(48, [replayReference(0), replayReference(1)]),
    );
    expect(candidate.providerReplayItems.map((item) => item.itemClass)).toEqual(
      ["reasoning", "assistant_message"],
    );
    expect(mapCtx006a5ProjectionToResponses(projection(48)).profile).toBe(
      privateConversationCandidateInputProfile.providerProjectionIds[48],
    );

    expect(() =>
      buildPrivateConversationCandidateInput(
        options(48, [replayReference(0, { itemClass: "compaction" })]),
      ),
    ).toThrow(/sequence|item classes/);
    expect(() =>
      buildPrivateConversationCandidateInput(
        options(48, [replayReference(1), replayReference(0)]),
      ),
    ).toThrow(/sequence|identity, order, scope, or causality/);
    expect(() =>
      buildPrivateConversationCandidateInput(
        options(48, [
          replayReference(0),
          replayReference(1, { principalScopeDigest: "3".repeat(64) }),
        ]),
      ),
    ).toThrow(/identity, order, scope, or causality/);
    expect(() =>
      buildPrivateConversationCandidateInput(
        options(48, [
          replayReference(0, { canonicalByteLength: 20_000 }),
          replayReference(1, { canonicalByteLength: 20_000 }),
        ]),
      ),
    ).toThrow(/growth limits/);
  });

  it("rejects lane, cap, chronology, content, digest, and production-consumer drift", () => {
    const base = options(24);
    expect(() =>
      buildPrivateConversationCandidateInput({
        ...base,
        exactProjectionId:
          privateConversationCandidateInputProfile.exactProjectionIds[48],
      }),
    ).toThrow(/message cap/);
    expect(() =>
      buildPrivateConversationCandidateInput({
        ...base,
        transcript: base.transcript.map((source, index) =>
          index === 0
            ? { ...source, authority: "owner_private_memory" }
            : source,
        ),
      }),
    ).toThrow(/authority lanes/);
    expect(() =>
      buildPrivateConversationCandidateInput({
        ...base,
        transcript: [...base.transcript].reverse(),
      }),
    ).toThrow(/strictly increasing/);
    expect(() =>
      buildPrivateConversationCandidateInput({
        ...base,
        transcript: base.transcript.map((source) => ({
          ...source,
          text: "x".repeat(2_000),
        })),
      }),
    ).toThrow(/text budgets/);

    const candidate = buildPrivateConversationCandidateInput(base);
    expect(
      privateConversationCandidateInputSchema.safeParse({
        ...candidate,
        candidateDigest: "0".repeat(64),
      }).success,
    ).toBe(false);

    const srcRoot = resolve("src");
    const consumers = readdirSync(srcRoot, {
      recursive: true,
      withFileTypes: true,
    })
      .filter(
        (entry) =>
          entry.isFile() &&
          (entry.name.endsWith(".ts") || entry.name.endsWith(".tsx")),
      )
      .map((entry) => resolve(entry.parentPath, entry.name))
      .filter((path) =>
        readFileSync(path, "utf8").includes(
          "model-input-vnext-private-candidate-profile",
        ),
      )
      .map((path) => relative(process.cwd(), path))
      .sort();
    expect(consumers).toEqual([
      "src/server/ai/contracts/private-candidate-responses-projection.ts",
      "src/server/ai/provider-control/provider-continuity-compatibility-profile.ts",
      "src/server/ai/provider-control/provider-fictional-candidate-execution-assembly.ts",
    ]);
    const projectionConsumers = readdirSync(srcRoot, {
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
          !path.endsWith("private-candidate-responses-projection.ts") &&
          readFileSync(path, "utf8").includes(
            "private-candidate-responses-projection",
          ),
      )
      .map((path) => relative(process.cwd(), path))
      .sort();
    expect(projectionConsumers).toEqual([
      "src/server/ai/provider-control/provider-continuity-compatibility-profile.ts",
      "src/server/ai/provider-control/provider-fictional-candidate-execution-assembly.ts",
    ]);
  });
});
