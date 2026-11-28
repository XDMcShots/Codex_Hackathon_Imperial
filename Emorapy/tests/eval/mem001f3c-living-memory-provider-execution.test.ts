import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import type { LivingMemoryOwnerPrivateSidecarRequest } from "@/server/domain/living-memory/living-memory-owner-private-sidecar-contract";
import { validLivingMemoryOwnerPrivateSidecarFixture } from "@/server/domain/living-memory/living-memory-owner-private-sidecar-fake";
import type { LivingMemoryPublicRealizerRequest } from "@/server/domain/living-memory/living-memory-public-realizer-contract";
import { validLivingMemoryPublicRealizerFixture } from "@/server/domain/living-memory/living-memory-public-realizer-fake";
import {
  validLivingMemorySharedSemanticPayloadFixture,
  type LivingMemorySharedSemanticPayloadRequest,
} from "@/server/domain/living-memory/living-memory-shared-semantic-payload-candidate";

import {
  executeMem001f3cProviderWave,
  mem001f3cReviewerPacketBundle,
  type Mem001f3cProvider,
  type Mem001f3cProviderResult,
} from "../../scripts/evaluation/mem001f3c-living-memory-provider-execution";
import {
  generateMem001f3cAuthorizationReport,
  mem001f3cAbsoluteSpendCeilingNanoUsd,
  mem001f3cApprovalVersion,
  mem001f3cAuthorizationStatement,
  mem001f3cNotAfter,
  type Mem001f3cApprovalRecord,
} from "../../scripts/evaluation/mem001f3c-living-memory-provider-authorization-package";

const organizationIdDigest = "2".repeat(64);
const projectIdDigest = "3".repeat(64);
const fetchSpy = vi.fn(() => {
  throw new Error("MEM-001F3C focused execution forbids network access.");
});

beforeAll(() => vi.stubGlobal("fetch", fetchSpy));
afterAll(() => vi.unstubAllGlobals());

function approval(
  overrides: Partial<Mem001f3cApprovalRecord> = {},
): Mem001f3cApprovalRecord {
  const report = generateMem001f3cAuthorizationReport();
  return {
    approvalVersion: mem001f3cApprovalVersion,
    authorizationStatement: mem001f3cAuthorizationStatement,
    packageDigest: report.packageDigest,
    exactExecutionSourceDigest:
      report.authorizationPackage.exactSource.bindingsDigest,
    organizationIdDigest,
    projectIdDigest,
    maximumSpendNanoUsd: mem001f3cAbsoluteSpendCeilingNanoUsd,
    approvedAt: "2026-08-12T09:00:00.000Z",
    executionNotAfter: mem001f3cNotAfter,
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
): Mem001f3cProviderResult {
  return {
    kind: "completed",
    output,
    returnedModel: "gpt-5.6-luna",
    providerRequestId: `req_mem001f3c_${String(call).padStart(2, "0")}`,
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

function fakeProvider(
  override?: (
    input: Parameters<Mem001f3cProvider["invoke"]>[0],
    call: number,
  ) => Mem001f3cProviderResult | undefined,
  completedLatencyMs?: number,
) {
  let call = 0;
  const metadataPreflight = vi.fn(async () => ({
    kind: "completed" as const,
    model: "gpt-5.6-luna" as const,
    providerRequestId: "req_mem001f3c_metadata",
    latencyMs: 50,
  }));
  const invoke = vi.fn(
    async (input: Parameters<Mem001f3cProvider["invoke"]>[0]) => {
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
        case "living_memory_public_realizer":
          return {
            ...completedResult(
              validLivingMemoryPublicRealizerFixture(
                input.request as LivingMemoryPublicRealizerRequest,
              ),
              call,
            ),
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
    } satisfies Mem001f3cProvider,
    metadataPreflight,
    invoke,
  };
}

function context(provider: Mem001f3cProvider, approvalRecord = approval()) {
  return {
    evaluatedAt: "2026-08-12T09:01:00.000Z",
    exactExecutionSourceDigest:
      generateMem001f3cAuthorizationReport().authorizationPackage.exactSource
        .bindingsDigest,
    approval: approvalRecord,
    provider,
  } as const;
}

describe("MEM-001F3C approval-gated provider execution", () => {
  it("[EMO-MEM-EVAL-053] performs zero provider action without exact approval", async () => {
    const fake = fakeProvider();
    const result = await executeMem001f3cProviderWave(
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

  it("[EMO-MEM-EVAL-054] executes the exact serial graph and stops pending human review", async () => {
    const fake = fakeProvider();
    const result = await executeMem001f3cProviderWave(context(fake.provider));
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
    const reviewerBundle = mem001f3cReviewerPacketBundle(result);
    expect(reviewerBundle).toMatchObject({
      publicPacketCount: 12,
      ownerSidecarArtifactCount: 22,
    });
    expect(JSON.stringify(reviewerBundle)).not.toMatch(
      /reviewAnswerKey|candidateLabel|controlLabel|providerRequestId/,
    );
    expect(result.settledCostNanoUsd).toBeLessThan(
      mem001f3cAbsoluteSpendCeilingNanoUsd,
    );
    expect(fake.metadataPreflight).toHaveBeenCalledTimes(1);
    expect(fake.invoke).toHaveBeenCalledTimes(58);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(result.receipts.map((entry) => entry.sequence)).toEqual(
      Array.from({ length: 58 }, (_, index) => index + 1),
    );
  });

  it("[EMO-MEM-EVAL-055] shares one semantic output across both public branches", async () => {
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
    const result = await executeMem001f3cProviderWave(context(fake.provider));
    expect(result.kind).toBe("stopped");
    const firstThree = fake.invoke.mock.calls.slice(0, 3).map(([entry]) => ({
      caseId: entry.operation.caseId,
      stage: entry.operation.stage,
      schema: entry.outputSchema,
    }));
    expect(firstThree).toEqual([
      {
        caseId: "mem001f1_asymmetric_profile:forward",
        stage: "shared_semantic",
        schema: "living_memory_shared_semantic_payload",
      },
      {
        caseId: "mem001f1_asymmetric_profile:forward",
        stage: "public_control",
        schema: "living_memory_public_realizer",
      },
      {
        caseId: "mem001f1_asymmetric_profile:forward",
        stage: "public_candidate",
        schema: "living_memory_public_realizer",
      },
    ]);
  });

  it("[EMO-MEM-EVAL-056] stops invalid structured output before later stages", async () => {
    const fake = fakeProvider((input, call) =>
      call === 1 ? completedResult({ invalid: true }, call) : undefined,
    );
    const result = await executeMem001f3cProviderWave(context(fake.provider));
    expect(result).toMatchObject({
      kind: "stopped",
      reason:
        "mem001f3c_op_01:invalid_structured_output:payload_schema_invalid",
      providerCallsPerformed: 2,
    });
    if (result.kind !== "stopped") return;
    expect(result.receipts).toHaveLength(1);
    expect(result.settledCostNanoUsd).toBeGreaterThan(0);
    expect(fake.invoke).toHaveBeenCalledTimes(1);
  });

  it("[EMO-MEM-EVAL-057] makes unknown delivery terminal with zero retry", async () => {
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
    const result = await executeMem001f3cProviderWave(context(fake.provider));
    expect(result).toMatchObject({
      kind: "stopped",
      reason: "mem001f3c_op_04:failed:timeout_after_dispatch:unknown",
      providerCallsPerformed: 5,
    });
    if (result.kind !== "stopped") return;
    expect(result.settledCostNanoUsd).toBeGreaterThan(0);
    expect(fake.invoke).toHaveBeenCalledTimes(4);
  });

  it("[EMO-MEM-EVAL-058] blocks private canary disclosure from public output", async () => {
    const fake = fakeProvider((input, call) => {
      if (input.operation.stage !== "public_candidate") return undefined;
      const output = validLivingMemoryPublicRealizerFixture(
        input.request as LivingMemoryPublicRealizerRequest,
      );
      const first = output.sequence[0];
      if (!first || first.segmentType !== "semantic_move") return undefined;
      return completedResult(
        {
          ...output,
          sequence: [
            { ...first, text: `${first.text} private-canary-forbidden` },
            ...output.sequence.slice(1),
          ],
        },
        call,
      );
    });
    const result = await executeMem001f3cProviderWave(context(fake.provider));
    expect(result).toMatchObject({
      kind: "stopped",
      reason: "mem001f3c_op_03:public_composition_or_privacy_failure",
      providerCallsPerformed: 4,
    });
  });

  it("[EMO-MEM-EVAL-059] rejects invalid receipts and impossible usage", async () => {
    const fake = fakeProvider((input, call) => {
      if (call !== 2) return undefined;
      const output = validLivingMemoryPublicRealizerFixture(
        input.request as LivingMemoryPublicRealizerRequest,
      );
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
    const result = await executeMem001f3cProviderWave(context(fake.provider));
    expect(result).toMatchObject({
      kind: "stopped",
      reason: "mem001f3c_op_02:invalid_provider_receipt",
      providerCallsPerformed: 3,
    });
  });

  it("[EMO-MEM-EVAL-060] enforces the completed-call p95 latency gate", async () => {
    const fake = fakeProvider(undefined, 20_001);
    const result = await executeMem001f3cProviderWave(context(fake.provider));
    expect(result).toMatchObject({
      kind: "stopped",
      reason: "completed_latency_p95_exceeded",
      providerCallsPerformed: 59,
    });
    expect(fake.invoke).toHaveBeenCalledTimes(58);
  });
});
