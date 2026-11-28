import { sql } from "drizzle-orm";

import type { EmorapyDatabase } from "@/server/data/database";
import { readContextCapsuleRegistryUsing } from "@/server/domain/consent/context-capsule-registry";
import {
  decodeRegistryCursor,
  encodeRegistryCursor,
  registryWitness,
} from "@/server/domain/context-registry/registry-cursor";
import type {
  RegistryReadInput,
  RegistryRow,
} from "@/server/domain/context-registry/registry-read-contract";
import { readPrivateMemoryRegistryUsing } from "@/server/domain/memory/private-memory-registry";
import { readSharedMemoryRegistryUsing } from "@/server/domain/memory/shared-memory-registry";
import { readPersonalContextRegistryUsing } from "@/server/domain/personal-context/personal-context-registry";
import { readRegistryRelationshipAuthorityUsing } from "@/server/domain/relationship/relationship-registry-authority";
import { readSharedLongHistoryRegistryUsing } from "@/server/domain/room/shared-long-history-registry";
import { ApplicationError } from "@/shared/contracts/application-error";
import {
  registryCollectionCopy,
  type RegistryCollection,
  type RegistryPage,
} from "@/shared/contracts/context-registry";

export const registryPageSize = 6;
export const registryFreshnessMs = 60_000;

export async function readContextRegistryUsing(
  options: Readonly<{
    database: EmorapyDatabase;
    fixtureNamespace: string;
    actorUserId: string;
    secret: string;
    collection: RegistryCollection;
    cursor?: string | null;
    longHistoryRuntimeEnabled: boolean;
    now?: Date;
  }>,
): Promise<RegistryPage> {
  const now = options.now ?? new Date();
  const scope = { ...options };
  const cursor = options.cursor
    ? decodeRegistryCursor(scope, options.cursor, now)
    : null;
  if (cursor && options.collection === "preferences")
    throw new ApplicationError("invalid_request");
  return options.database.transaction(
    async (database) => {
      // Bounded execution also turns a costly plan into an unavailable section;
      // timeout cannot fabricate empty/complete inventory.
      await database.execute(sql`set local statement_timeout = '1500ms'`);
      const relationship = registryCollectionCopy[options.collection].shared
        ? await readRegistryRelationshipAuthorityUsing(
            database,
            options.fixtureNamespace,
            options.actorUserId,
          )
        : null;
      const authority = registryWitness(scope, relationship ?? "owner_private");
      const unavailable: RegistryPage = {
        collection: options.collection,
        state: "unavailable",
        records: [],
        nextCursor: null,
        verifiedAt: now.toISOString(),
        freshForMs: registryFreshnessMs,
      };
      if (registryCollectionCopy[options.collection].shared && !relationship)
        return unavailable;
      if (cursor && cursor.authority !== authority)
        throw new ApplicationError("stale_version");
      const input: RegistryReadInput = {
        fixtureNamespace: options.fixtureNamespace,
        actorUserId: options.actorUserId,
        now,
        through: cursor?.through ?? now.toISOString(),
        after: cursor?.after ?? null,
        onlyId: null,
        limit: registryPageSize + 1,
      };
      const read = (readInput: RegistryReadInput): Promise<RegistryRow[]> => {
        switch (options.collection) {
          case "preferences":
            return readPersonalContextRegistryUsing(database, readInput);
          case "private_memories":
            return readPrivateMemoryRegistryUsing(database, readInput, false);
          case "private_proposals":
            return readPrivateMemoryRegistryUsing(database, readInput, true);
          case "capsules":
            return readContextCapsuleRegistryUsing(
              database,
              readInput,
              relationship!,
            );
          case "shared_memories":
            return readSharedMemoryRegistryUsing(
              database,
              readInput,
              relationship!,
              false,
            );
          case "shared_proposals":
            return readSharedMemoryRegistryUsing(
              database,
              readInput,
              relationship!,
              true,
            );
          case "long_history":
            return readSharedLongHistoryRegistryUsing(
              database,
              readInput,
              relationship!,
              options.longHistoryRuntimeEnabled,
            );
        }
      };
      if (cursor) {
        const [boundary] = await read({
          ...input,
          after: null,
          onlyId: cursor.after.id,
          limit: 1,
        });
        if (!boundary || registryWitness(scope, boundary) !== cursor.witness)
          throw new ApplicationError("stale_version");
      }
      const rows = await read(input);
      const page = rows.slice(0, registryPageSize);
      const expiryEdges = page.flatMap(({ record }) =>
        record.expiresAt && new Date(record.expiresAt) > now
          ? [new Date(record.expiresAt).getTime() - now.getTime()]
          : [],
      );
      const freshForMs = Math.min(registryFreshnessMs, ...expiryEdges);
      const last = page.at(-1);
      const nextCursor =
        rows.length > registryPageSize && last
          ? encodeRegistryCursor(scope, {
              kind: "context_registry.v1",
              through: input.through,
              after: { createdAt: last.createdAt, id: last.record.id },
              witness: registryWitness(scope, last),
              authority,
              expiresAt:
                cursor?.expiresAt ?? now.getTime() + registryFreshnessMs,
            })
          : null;
      return {
        collection: options.collection,
        state: "verified",
        records: page.map(({ record }) => record),
        nextCursor,
        verifiedAt: now.toISOString(),
        freshForMs,
      };
    },
    { isolationLevel: "repeatable read", accessMode: "read only" },
  );
}
