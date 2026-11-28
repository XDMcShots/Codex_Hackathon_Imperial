import { describe, expect, it } from "vitest";

import { createDeterministicProviderFilesFakeTransport } from "@/server/ai/provider-control/deterministic-provider-files-fake-transport";
import {
  freezeProviderFilesLifecycleProfile,
  frozenProviderFilesLifecycleProfile,
  providerFilesLifecycleProfileDigest,
  validateProviderFileMetadata,
} from "@/server/ai/provider-control/provider-files-lifecycle-profile";

describe("provider Files lifecycle profile", () => {
  it("[EMO-CTX-PROVIDER-081] freezes one deterministic fictional Batch-only profile", () => {
    expect(
      freezeProviderFilesLifecycleProfile(frozenProviderFilesLifecycleProfile),
    ).toEqual({
      profile: frozenProviderFilesLifecycleProfile,
      digest: providerFilesLifecycleProfileDigest,
    });
    expect(frozenProviderFilesLifecycleProfile).toMatchObject({
      purpose: "batch",
      inputExpiry: { anchor: "created_at", seconds: 172_800 },
      dataAuthority: "repository_owned_fictional_only",
      durableContent: "digest_and_counts_only",
      deliveryUnknown: "terminal_no_automatic_replay",
    });
  });

  it("[EMO-CTX-PROVIDER-082] rejects profile drift and over-retained input/output metadata", () => {
    expect(() =>
      freezeProviderFilesLifecycleProfile({
        ...frozenProviderFilesLifecycleProfile,
        purpose: "assistants" as "batch",
      }),
    ).toThrow();
    const createdAt = new Date("2026-08-04T12:00:00.000Z");
    const metadata = {
      providerFileId: "file-fixture001",
      purpose: "batch" as const,
      filename: "fixture.input.jsonl",
      bytes: 12,
      createdAt,
      expiresAt: new Date(createdAt.getTime() + 172_801_000),
    };
    expect(() => validateProviderFileMetadata(metadata, "input")).toThrow(
      "provider_file_retention_exceeds_profile",
    );
    expect(() =>
      validateProviderFileMetadata(
        {
          ...metadata,
          expiresAt: new Date(createdAt.getTime() + 2_592_001_000),
        },
        "output",
      ),
    ).toThrow("provider_file_retention_exceeds_profile");
  });

  it("[EMO-CTX-PROVIDER-083] provides deterministic zero-network create/list/content/delete behavior", async () => {
    const first = createDeterministicProviderFilesFakeTransport();
    const second = createDeterministicProviderFilesFakeTransport();
    const input = {
      artifactKey: "private_wave_fixture",
      filename: "private.wave.jsonl",
      content: '{"custom_id":"fictional-001"}\n',
      expiresAfterSeconds: 172_800,
    };
    const [created, repeated] = await Promise.all([
      first.transport.create(input),
      second.transport.create(input),
    ]);
    expect(created).toEqual(repeated);
    expect(await first.transport.content(created.providerFileId)).toBe(
      input.content,
    );
    expect(await first.transport.retrieve(created.providerFileId)).toEqual(
      created,
    );
    expect(await first.transport.list({ after: null, limit: 1 })).toEqual({
      data: [created],
      hasMore: false,
      lastId: created.providerFileId,
    });
    expect(await first.transport.delete(created.providerFileId)).toEqual({
      providerFileId: created.providerFileId,
      deleted: true,
    });
    expect(await first.transport.list({ after: null, limit: 1 })).toEqual({
      data: [],
      hasMore: false,
      lastId: null,
    });
    expect(first.calls.map((call) => call.endpointClass)).toEqual([
      "files_create",
      "files_content",
      "files_retrieve",
      "files_list",
      "files_delete",
      "files_list",
    ]);
  });
});
