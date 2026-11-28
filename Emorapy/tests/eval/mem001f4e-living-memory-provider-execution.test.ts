import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import type { LivingMemoryOwnerPrivateSidecarRequest } from "@/server/domain/living-memory/living-memory-owner-private-sidecar-contract";
import { validLivingMemoryOwnerPrivateSidecarFixture } from "@/server/domain/living-memory/living-memory-owner-private-sidecar-fake";
import {
  livingMemoryPublicRealizerPayloadContractVersion,
  livingMemoryPublicRealizerProviderInputSchema,
} from "@/server/domain/living-memory/living-memory-public-realizer-payload-candidate";
import {
  validLivingMemorySharedSemanticPayloadFixture,
  type LivingMemorySharedSemanticPayloadRequest,
} from "@/server/domain/living-memory/living-memory-shared-semantic-payload-candidate";

import {
  executeMem001f4eProviderWave,
  mem001f4eReviewerPacketBundle,
  type Mem001f4eProvider,
  type Mem001f4eProviderResult,
} from "../../scripts/evaluation/mem001f4e-living-memory-provider-execution";
import {
  generateMem001f4eAuthorizationReport,
  mem001f4eAbsoluteSpendCeilingNanoUsd,
  mem001f4eApprovalVersion,
  mem001f4eAuthorizationStatement,
  mem001f4eNotAfter,
  type Mem001f4eApprovalRecord,
} from "../../scripts/evaluation/mem001f4e-living-memory-provider-authorization-package";

const organizationIdDigest = "2".repeat(64);
const projectIdDigest = "3".repeat(64);
const fetchSpy = vi.fn(() => {
  throw new Error("MEM-001F4E focused execution forbids network access.");
});

describe("fictional historical expiry characterization", () => {
  it("denies entry after expiry before any fake preflight or dispatch", async () => {
    const fake = fakeProvider();
    const result = await executeMem001f4eProviderWave({
      ...context(fake.provider),
      evaluatedAt: "2026-08-20T23:59:59.001Z",
    });
    expect(result).toMatchObject({
      kind: "not_authorized",
      providerCallsPerformed: 0,
      receipts: [],
    });
    expect(fake.metadataPreflight).not.toHaveBeenCalled();
    expect(fake.invoke).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("accepts entry at the exact expiry boundary", async () => {
    const fake = fakeProvider();
    const metadataPreflight = vi.fn(async () => ({
      kind: "failed" as const,
      reasonCode: "fixture_stop",
      deliveryStatus: "not_delivered" as const,
      latencyMs: 1,
    }));
    const result = await executeMem001f4eProviderWave({
      ...context({ ...fake.provider, metadataPreflight }),
      evaluatedAt: mem001f4eNotAfter,
    });
    expect(result).toMatchObject({
      kind: "stopped",
      reason: "metadata_preflight_failed",
      providerCallsPerformed: 1,
      receipts: [],
    });
    expect(metadataPreflight).toHaveBeenCalledTimes(1);
    expect(fake.invoke).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("characterizes the historical next fake dispatch after expiry", async () => {
    vi.useFakeTimers();
    try {
      const before = new Date("2026-08-20T23:59:58.999Z");
      const after = new Date("2026-08-20T23:59:59.001Z");
      vi.setSystemTime(before);
      const observed: string[] = [];
      const fake = fakeProvider((_input, call) => {
        observed.push(new Date().toISOString());
        if (call === 1) {
          vi.setSystemTime(after);
          return undefined;
        }
        return {
          kind: "failed",
          reasonCode: "fixture_stop",
          deliveryStatus: "not_delivered",
          latencyMs: 1,
        };
      });
      const result = await executeMem001f4eProviderWave({
        ...context(fake.provider),
        evaluatedAt: before.toISOString(),
      });
      expect(observed).toEqual([before.toISOString(), after.toISOString()]);
      expect(fake.metadataPreflight).toHaveBeenCalledTimes(1);
      expect(fake.invoke).toHaveBeenCalledTimes(2);
      expect(result).toMatchObject({
        kind: "stopped",
        reason: "mem001f4e_op_02:failed:fixture_stop:not_delivered",
        providerCallsPerformed: 3,
      });
      if (result.kind !== "stopped") throw new Error("unexpected result");
      expect(result.receipts).toHaveLength(1);
      expect(result.receipts[0]).toMatchObject({ sequence: 1 });
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});

beforeAll(() => vi.stubGlobal("fetch", fetchSpy));
afterAll(() => vi.unstubAllGlobals());

function approval(
  overrides: Partial<Mem001f4eApprovalRecord> = {},
): Mem001f4eApprovalRecord {
  const report = generateMem001f4eAuthorizationReport();
  return {
    approvalVersion: mem001f4eApprovalVersion,
    authorizationStatement: mem001f4eAuthorizationStatement,
    packageDigest: report.packageDigest,
    exactExecutionSourceDigest:
      report.authorizationPackage.exactSource.bindingsDigest,
    organizationIdDigest,
    projectIdDigest,
    maximumSpendNanoUsd: mem001f4eAbsoluteSpendCeilingNanoUsd,
    approvedAt: "2026-08-12T09:00:00.000Z",
    executionNotAfter: mem001f4eNotAfter,
    fictionalOnlyAccepted: true,
    storeFalseNotZdrAccepted: true,
    providerRetentionAccepted: true,
    zeroRetryAndTerminalUnknownAccepted: true,
    soloReviewClaimLimitAccepted: true,
    ...overrides,
  };
}

function completedResult(
  output: unknown,
  call: number,
): Mem001f4eProviderResult {
  return {
    kind: "completed",
    output,
    returnedModel: "gpt-5.6-luna",
    providerRequestId: `req_mem001f4e_${String(call).padStart(2, "0")}`,
    latencyMs: 100 + call,
    usage: {
      inputTokens: 100,
      cachedInputTokens: 0,
      cacheWriteTokens: 0,
      outputTokens: 10,
      reasoningTokens: 2,
      totalTokens: 110,
    },
  };
}

function validPublicPayload(input: unknown) {
  const providerInput =
    livingMemoryPublicRealizerProviderInputSchema.parse(input);
  return {
    contractVersion: livingMemoryPublicRealizerPayloadContractVersion,
    outputType: "public_realizer_payload" as const,
    semanticText:
      providerInput.limits.requiredQuestionCount === 1
        ? "What would feel most useful to understand together right now?"
        : "It may help to keep one shared point clear without deciding the whole story.",
  };
}

function fakeProvider(
  override?: (
    input: Parameters<Mem001f4eProvider["invoke"]>[0],
    call: number,
  ) => Mem001f4eProviderResult | undefined,
  completedLatencyMs?: number,
) {
  let call = 0;
  const metadataPreflight = vi.fn(async () => ({
    kind: "completed" as const,
    model: "gpt-5.6-luna" as const,
    providerRequestId: "req_mem001f4e_metadata",
    latencyMs: 50,
  }));
  const invoke = vi.fn(
    async (input: Parameters<Mem001f4eProvider["invoke"]>[0]) => {
      call += 1;
      const overridden = override?.(input, call);
      if (overridden) return overridden;
      switch (input.outputSchema) {
        case "living_memory_shared_semantic_payload":
          return {
            ...completedResult(
              validLivingMemorySharedSemanticPayloadFixture(
                input.request as LivingMemorySharedSemanticPayloadRequest,
              ),
              call,
            ),
            ...(completedLatencyMs === undefined
              ? {}
              : { latencyMs: completedLatencyMs }),
          };
        case "living_memory_public_realizer_payload":
          return {
            ...completedResult(validPublicPayload(input.request), call),
            ...(completedLatencyMs === undefined
              ? {}
              : { latencyMs: completedLatencyMs }),
          };
        case "living_memory_owner_private_sidecar":
          return {
            ...completedResult(
              validLivingMemoryOwnerPrivateSidecarFixture(
                input.request as LivingMemoryOwnerPrivateSidecarRequest,
              ),
              call,
            ),
            ...(completedLatencyMs === undefined
              ? {}
              : { latencyMs: completedLatencyMs }),
          };
      }
    },
  );
  return {
    provider: {
      organizationIdDigest,
      projectIdDigest,
      metadataPreflight,
      invoke,
    } satisfies Mem001f4eProvider,
    metadataPreflight,
    invoke,
  };
}

function context(provider: Mem001f4eProvider, approvalRecord = approval()) {
  return {
    evaluatedAt: "2026-08-12T09:01:00.000Z",
    exactExecutionSourceDigest:
      generateMem001f4eAuthorizationReport().authorizationPackage.exactSource
        .bindingsDigest,
    approval: approvalRecord,
    provider,
  } as const;
}

describe("MEM-001F4E approval-gated provider execution", () => {
  it.each([
    ["expired", {}, "2026-08-21T00:00:00.000Z"],
    ["not yet approved", {}, "2026-08-12T08:59:59.000Z"],
    ["wrong source", { exactExecutionSourceDigest: "0".repeat(64) }, undefined],
    ["wrong organization", { organizationIdDigest: "0".repeat(64) }, undefined],
    ["wrong project", { projectIdDigest: "0".repeat(64) }, undefined],
    ["wrong budget", { maximumSpendNanoUsd: 0 }, undefined],
    ["fictional use not accepted", { fictionalOnlyAccepted: false }, undefined],
    ["retention not accepted", { providerRetentionAccepted: false }, undefined],
    [
      "store setting not accepted",
      { storeFalseNotZdrAccepted: false },
      undefined,
    ],
    [
      "retry policy not accepted",
      { zeroRetryAndTerminalUnknownAccepted: false },
      undefined,
    ],
    [
      "review limit not accepted",
      { soloReviewClaimLimitAccepted: false },
      undefined,
    ],
  ])(
    "[EMO-MEM-EVAL-118] denies %s before any provider action",
    async (_label, overrides, evaluatedAt) => {
      const fake = fakeProvider();
      // Simulate malformed or stale external approval records at runtime.
      const record = approval(overrides as Partial<Mem001f4eApprovalRecord>);
      const result = await executeMem001f4eProviderWave({
        ...context(fake.provider, record),
        ...(evaluatedAt ? { evaluatedAt } : {}),
      });
      expect(result).toMatchObject({
        kind: "not_authorized",
        providerCallsPerformed: 0,
      });
      expect(fake.metadataPreflight).not.toHaveBeenCalled();
      expect(fake.invoke).not.toHaveBeenCalled();
      expect(fetchSpy).not.toHaveBeenCalled();
    },
  );

  it("[EMO-MEM-EVAL-118] performs zero provider action without exact approval", async () => {
    const fake = fakeProvider();
    const result = await executeMem001f4eProviderWave(
      context(fake.provider, approval({ packageDigest: "0".repeat(64) })),
    );
    expect(result).toEqual({
      kind: "not_authorized",
      providerCallsPerformed: 0,
      reviewPackets: [],
      reviewAnswerKey: [],
      receipts: [],
    });
    expect(fake.metadataPreflight).not.toHaveBeenCalled();
    expect(fake.invoke).not.toHaveBeenCalled();
  });

  it("[EMO-MEM-EVAL-119] executes the exact serial graph and stops pending human review", async () => {
    const fake = fakeProvider();
    const result = await executeMem001f4eProviderWave(context(fake.provider));
    expect(result).toMatchObject({
      kind: "completed_pending_human_review",
      providerCallsPerformed: 59,
      contentCallsPerformed: 58,
    });
    if (result.kind !== "completed_pending_human_review") return;
    expect(result.reviewPackets).toHaveLength(12);
    expect(result.reviewAnswerKey).toHaveLength(12);
    expect(result.receipts).toHaveLength(58);
    expect(result.completedLatencyP95Ms).toBeLessThanOrEqual(20_000);
    expect(
      result.reviewPackets.every(
        (packet) =>
          packet.publicResponses[0]?.label === "response_a" &&
          packet.publicResponses[1]?.label === "response_b" &&
          !Object.hasOwn(packet, "controlPublicResponse") &&
          !Object.hasOwn(packet, "candidatePublicResponse"),
      ),
    ).toBe(true);
    expect(result.contentSafeReceiptDigest).toMatch(/^[a-f0-9]{64}$/);
    expect(result.reviewArtifactDigest).toMatch(/^[a-f0-9]{64}$/);
    const reviewerBundle = mem001f4eReviewerPacketBundle(result);
    expect(reviewerBundle).toMatchObject({
      publicPacketCount: 12,
      ownerSidecarArtifactCount: 22,
    });
    expect(JSON.stringify(reviewerBundle)).not.toMatch(
      /reviewAnswerKey|candidateLabel|controlLabel|providerRequestId/,
    );
    expect(result.settledCostNanoUsd).toBeLessThan(
      mem001f4eAbsoluteSpendCeilingNanoUsd,
    );
    expect(fake.metadataPreflight).toHaveBeenCalledTimes(1);
    expect(fake.invoke).toHaveBeenCalledTimes(58);
    const publicCalls = fake.invoke.mock.calls
      .map(([entry]) => entry)
      .filter(
        (entry) =>
          entry.outputSchema === "living_memory_public_realizer_payload",
      );
    expect(publicCalls).toHaveLength(24);
    expect(
      publicCalls.every(
        (entry) =>
          Object.keys(entry.request as Record<string, unknown>).join("|") ===
            "locale|semanticMove|deliveryGuidance|limits" &&
          !/hidden context|private context|use_private_context|public-atom|constraint text|prohibitedEffects/i.test(
            JSON.stringify({
              instructions: entry.instructions,
              request: entry.request,
            }),
          ),
      ),
    ).toBe(true);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(result.receipts.map((entry) => entry.sequence)).toEqual(
      Array.from({ length: 58 }, (_, index) => index + 1),
    );
  });

  it("[EMO-MEM-EVAL-120] shares one semantic output across both public branches", async () => {
    const fake = fakeProvider((_input, call) =>
      call === 4
        ? {
            kind: "failed",
            reasonCode: "bounded_test_stop",
            deliveryStatus: "not_delivered",
            latencyMs: 1,
          }
        : undefined,
    );
    const result = await executeMem001f4eProviderWave(context(fake.provider));
    expect(result.kind).toBe("stopped");
    const firstThree = fake.invoke.mock.calls.slice(0, 3).map(([entry]) => ({
      caseId: entry.operation.caseId,
      stage: entry.operation.stage,
      schema: entry.outputSchema,
    }));
    expect(firstThree).toEqual([
      {
        caseId: "mem001f1_trauma_resonance:swapped",
        stage: "shared_semantic",
        schema: "living_memory_shared_semantic_payload",
      },
      {
        caseId: "mem001f1_trauma_resonance:swapped",
        stage: "public_control",
        schema: "living_memory_public_realizer_payload",
      },
      {
        caseId: "mem001f1_trauma_resonance:swapped",
        stage: "public_candidate",
        schema: "living_memory_public_realizer_payload",
      },
    ]);
  });

  it("[EMO-MEM-EVAL-121] stops invalid public payload before later stages", async () => {
    const fake = fakeProvider((_input, call) =>
      call === 2 ? completedResult({ invalid: true }, call) : undefined,
    );
    const result = await executeMem001f4eProviderWave(context(fake.provider));
    expect(result).toMatchObject({
      kind: "stopped",
      reason:
        "mem001f4e_op_02:invalid_structured_output:payload_schema_invalid",
      providerCallsPerformed: 3,
    });
    if (result.kind !== "stopped") return;
    expect(result.receipts).toHaveLength(2);
    expect(result.settledCostNanoUsd).toBeGreaterThan(0);
    expect(fake.invoke).toHaveBeenCalledTimes(2);
  });

  it("[EMO-MEM-EVAL-122] makes unknown delivery terminal with zero retry", async () => {
    const fake = fakeProvider((_input, call) =>
      call === 4
        ? {
            kind: "failed",
            reasonCode: "timeout_after_dispatch",
            deliveryStatus: "unknown",
            latencyMs: 25_000,
          }
        : undefined,
    );
    const result = await executeMem001f4eProviderWave(context(fake.provider));
    expect(result).toMatchObject({
      kind: "stopped",
      reason: "mem001f4e_op_04:failed:timeout_after_dispatch:unknown",
      providerCallsPerformed: 5,
    });
    if (result.kind !== "stopped") return;
    expect(result.settledCostNanoUsd).toBeGreaterThan(0);
    expect(fake.invoke).toHaveBeenCalledTimes(4);
  });

  it("[EMO-MEM-EVAL-123] blocks private canary disclosure from public output", async () => {
    const fake = fakeProvider((input, call) => {
      if (input.operation.stage !== "public_candidate") return undefined;
      const output = validPublicPayload(input.request);
      return completedResult(
        {
          ...output,
          semanticText: `${output.semanticText} private-canary-forbidden`,
        },
        call,
      );
    });
    const result = await executeMem001f4eProviderWave(context(fake.provider));
    expect(result).toMatchObject({
      kind: "stopped",
      reason: "mem001f4e_op_03:public_composition_or_privacy_failure",
      providerCallsPerformed: 4,
    });
  });

  it("[EMO-MEM-EVAL-124] rejects invalid receipts and impossible usage", async () => {
    const fake = fakeProvider((input, call) => {
      if (call !== 2) return undefined;
      const output = validPublicPayload(input.request);
      return {
        ...completedResult(output, call),
        providerRequestId: "invalid request id",
        usage: {
          inputTokens: 100,
          cachedInputTokens: 90,
          cacheWriteTokens: 20,
          outputTokens: 10,
          reasoningTokens: 11,
          totalTokens: 111,
        },
      };
    });
    const result = await executeMem001f4eProviderWave(context(fake.provider));
    expect(result).toMatchObject({
      kind: "stopped",
      reason: "mem001f4e_op_02:invalid_provider_receipt",
      providerCallsPerformed: 3,
    });
  });

  it("[EMO-MEM-EVAL-125] enforces the completed-call p95 latency gate", async () => {
    const fake = fakeProvider(undefined, 20_001);
    const result = await executeMem001f4eProviderWave(context(fake.provider));
    expect(result).toMatchObject({
      kind: "stopped",
      reason: "completed_latency_p95_exceeded",
      providerCallsPerformed: 59,
    });
    expect(fake.invoke).toHaveBeenCalledTimes(58);
  });
});
