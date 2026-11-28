import { describe, expect, it } from "vitest";

import { createDeterministicProviderBatchFakeTransport } from "@/server/ai/provider-control/deterministic-provider-batch-fake-transport";
import {
  freezeProviderBatchManifest,
  freezeProviderBatchReconciliationProfile,
  frozenProviderBatchReconciliationProfile,
  providerBatchReconciliationProfileDigest,
} from "@/server/ai/provider-control/provider-batch-reconciliation-profile";

const digest = (value: string) => value.repeat(64).slice(0, 64);

function manifest() {
  return {
    version: "provider_batch_manifest.v1" as const,
    providerExecutionProfileDigest: digest("a"),
    modelMappingDigest: digest("b"),
    requestedModel: "gpt-fictional-2026-08-04",
    endpoint: "/v1/responses" as const,
    completionWindow: "24h" as const,
    outputExpiresAfter: {
      anchor: "created_at" as const,
      seconds: 259_200 as const,
    },
    inputArtifactDigest: digest("c"),
    candidateManifestDigest: digest("d"),
    waveDigest: digest("e"),
    customIds: ["fictional_001", "fictional_002"],
    budget: {
      worstCaseInputTokens: 100,
      worstCaseOutputTokens: 20,
      worstCaseNanoUsd: 1_000,
    },
  };
}

describe("provider Batch reconciliation profile", () => {
  it("[EMO-CTX-PROVIDER-089] freezes the bounded fictional Batch-only contract", () => {
    expect(
      freezeProviderBatchReconciliationProfile(
        frozenProviderBatchReconciliationProfile,
      ),
    ).toEqual({
      profile: frozenProviderBatchReconciliationProfile,
      digest: providerBatchReconciliationProfileDigest,
    });
    expect(frozenProviderBatchReconciliationProfile).toMatchObject({
      endpoint: "/v1/responses",
      completionWindow: "24h",
      outputExpiresAfter: { anchor: "created_at", seconds: 259_200 },
      resultJoin: "custom_id_not_file_order",
      deliveryUnknown: "terminal_no_automatic_replay",
    });
  });

  it("[EMO-CTX-PROVIDER-090] rejects unsorted, duplicate, or drifted manifests", () => {
    expect(() =>
      freezeProviderBatchManifest({
        ...manifest(),
        customIds: ["fictional_002", "fictional_001"],
      }),
    ).toThrow();
    expect(() =>
      freezeProviderBatchManifest({
        ...manifest(),
        customIds: ["fictional_001", "fictional_001"],
      }),
    ).toThrow();
    expect(() =>
      freezeProviderBatchManifest({
        ...manifest(),
        completionWindow: "48h" as "24h",
      }),
    ).toThrow();
  });

  it("[EMO-CTX-PROVIDER-091] provides deterministic zero-network create/read/cancel observations", async () => {
    const first = createDeterministicProviderBatchFakeTransport();
    const second = createDeterministicProviderBatchFakeTransport();
    const frozen = freezeProviderBatchManifest(manifest());
    const input = {
      inputFileId: "file-fictional001",
      requestedModel: frozen.manifest.requestedModel,
      manifestDigest: frozen.digest,
      expectedItemCount: frozen.manifest.customIds.length,
      createdAt: new Date("2026-08-04T12:00:00.000Z"),
    };
    const [created, repeated] = await Promise.all([
      first.create(input),
      second.create(input),
    ]);
    expect(created).toEqual(repeated);
    expect(
      await first.retrieve(created.providerBatchId, "completed", {
        total: 2,
        completed: 1,
        failed: 1,
      }),
    ).toMatchObject({
      status: "completed",
      requestCounts: { total: 2, completed: 1, failed: 1 },
    });
    expect(await second.cancel(repeated.providerBatchId)).toMatchObject({
      status: "cancelling",
    });
    expect(first.calls.map((call) => call.endpointClass)).toEqual([
      "batches_create",
      "batches_retrieve",
    ]);
  });
});
