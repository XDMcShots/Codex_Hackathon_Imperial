import { createHash } from "node:crypto";

import type {
  ProviderFileMetadata,
  ProviderFilesEndpointClass,
} from "@/server/ai/provider-control/provider-files-lifecycle-profile";

export type ProviderFilesTransport = Readonly<{
  create(
    input: Readonly<{
      artifactKey: string;
      filename: string;
      content: string;
      expiresAfterSeconds: number;
    }>,
  ): Promise<ProviderFileMetadata>;
  retrieve(providerFileId: string): Promise<ProviderFileMetadata | null>;
  content(providerFileId: string): Promise<string | null>;
  list(
    input: Readonly<{
      after: string | null;
      limit: number;
    }>,
  ): Promise<
    Readonly<{
      data: readonly ProviderFileMetadata[];
      hasMore: boolean;
      lastId: string | null;
    }>
  >;
  delete(
    providerFileId: string,
  ): Promise<Readonly<{ providerFileId: string; deleted: boolean }>>;
}>;

export type ProviderFilesFakeCall = Readonly<{
  endpointClass: ProviderFilesEndpointClass;
  providerFileId: string | null;
}>;

export function createDeterministicProviderFilesFakeTransport(
  options?: Readonly<{ now?: () => Date }> | undefined,
): Readonly<{
  transport: ProviderFilesTransport;
  calls: readonly ProviderFilesFakeCall[];
}> {
  const now = options?.now ?? (() => new Date("2026-08-04T12:00:00.000Z"));
  const resources = new Map<
    string,
    Readonly<{ metadata: ProviderFileMetadata; content: string }>
  >();
  const calls: ProviderFilesFakeCall[] = [];

  function stableFileId(artifactKey: string, content: string): string {
    return `file-${createHash("sha256")
      .update(`${artifactKey}\u0000${content}`)
      .digest("hex")
      .slice(0, 24)}`;
  }

  return {
    calls,
    transport: {
      async create(input) {
        calls.push({ endpointClass: "files_create", providerFileId: null });
        const providerFileId = stableFileId(input.artifactKey, input.content);
        const createdAt = now();
        const metadata: ProviderFileMetadata = {
          providerFileId,
          purpose: "batch",
          filename: input.filename,
          bytes: Buffer.byteLength(input.content, "utf8"),
          createdAt,
          expiresAt: new Date(
            createdAt.getTime() + input.expiresAfterSeconds * 1_000,
          ),
        };
        resources.set(providerFileId, { metadata, content: input.content });
        return metadata;
      },
      async retrieve(providerFileId) {
        calls.push({ endpointClass: "files_retrieve", providerFileId });
        return resources.get(providerFileId)?.metadata ?? null;
      },
      async content(providerFileId) {
        calls.push({ endpointClass: "files_content", providerFileId });
        return resources.get(providerFileId)?.content ?? null;
      },
      async list(input) {
        calls.push({ endpointClass: "files_list", providerFileId: null });
        const ordered = [...resources.values()]
          .map((resource) => resource.metadata)
          .sort(
            (left, right) =>
              left.createdAt.getTime() - right.createdAt.getTime() ||
              left.providerFileId.localeCompare(right.providerFileId),
          );
        const start =
          input.after === null
            ? 0
            : Math.max(
                0,
                ordered.findIndex(
                  (resource) => resource.providerFileId === input.after,
                ) + 1,
              );
        const data = ordered.slice(start, start + input.limit);
        return {
          data,
          hasMore: start + data.length < ordered.length,
          lastId: data.at(-1)?.providerFileId ?? null,
        };
      },
      async delete(providerFileId) {
        calls.push({ endpointClass: "files_delete", providerFileId });
        return {
          providerFileId,
          deleted: resources.delete(providerFileId),
        };
      },
    },
  };
}
