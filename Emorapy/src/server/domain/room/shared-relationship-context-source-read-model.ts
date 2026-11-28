import { and, asc, eq } from "drizzle-orm";

import type { EmorapyDatabase } from "@/server/data/database";
import {
  livingMemorySharedContextShadowDependencies,
  livingMemorySharedContextShadowReceipts,
  sharedMemoryItems,
  sharedMemoryItemVersions,
  users,
} from "@/server/data/schema";
import { hashLivingMemoryContent } from "@/server/domain/living-memory/living-memory-policy";
import { ApplicationError } from "@/shared/contracts/application-error";

type SharedRelationshipContextReadDatabase =
  | EmorapyDatabase
  | Parameters<Parameters<EmorapyDatabase["transaction"]>[0]>[0];

export async function readCandidateSharedMemorySourcesUsing(
  database: SharedRelationshipContextReadDatabase,
  input: Readonly<{
    fixtureNamespace: string;
    interventionId: string;
  }>,
) {
  const publications = await database
    .select({
      attemptNumber: livingMemorySharedContextShadowReceipts.attemptNumber,
      requestDigest: livingMemorySharedContextShadowReceipts.requestDigest,
      evidenceSelectedCount:
        livingMemorySharedContextShadowReceipts.evidenceSelectedCount,
      supportSelectedCount:
        livingMemorySharedContextShadowReceipts.supportSelectedCount,
    })
    .from(livingMemorySharedContextShadowReceipts)
    .where(
      and(
        eq(
          livingMemorySharedContextShadowReceipts.fixtureNamespace,
          input.fixtureNamespace,
        ),
        eq(
          livingMemorySharedContextShadowReceipts.interventionId,
          input.interventionId,
        ),
        eq(livingMemorySharedContextShadowReceipts.phase, "publication"),
        eq(livingMemorySharedContextShadowReceipts.outcome, "matched"),
      ),
    );
  if (
    publications.length !== 1 ||
    publications[0]!.evidenceSelectedCount +
      publications[0]!.supportSelectedCount ===
      0
  ) {
    throw new ApplicationError("internal_failure");
  }
  const publication = publications[0]!;
  const [selection] = await database
    .select({ id: livingMemorySharedContextShadowReceipts.id })
    .from(livingMemorySharedContextShadowReceipts)
    .where(
      and(
        eq(
          livingMemorySharedContextShadowReceipts.fixtureNamespace,
          input.fixtureNamespace,
        ),
        eq(
          livingMemorySharedContextShadowReceipts.interventionId,
          input.interventionId,
        ),
        eq(
          livingMemorySharedContextShadowReceipts.attemptNumber,
          publication.attemptNumber,
        ),
        eq(livingMemorySharedContextShadowReceipts.phase, "selection"),
        eq(livingMemorySharedContextShadowReceipts.outcome, "compiled"),
        eq(
          livingMemorySharedContextShadowReceipts.requestDigest,
          publication.requestDigest,
        ),
      ),
    )
    .limit(1);
  if (!selection) throw new ApplicationError("internal_failure");

  const rows = await database
    .select({
      ordinal: livingMemorySharedContextShadowDependencies.ordinal,
      sourceId: livingMemorySharedContextShadowDependencies.sourceId,
      sourceVersion: livingMemorySharedContextShadowDependencies.sourceVersion,
      sourceContentHash:
        livingMemorySharedContextShadowDependencies.sourceContentHash,
      sourceUserId: sharedMemoryItems.sourceUserId,
      sourceDisplayName: users.displayName,
      exactText: sharedMemoryItemVersions.exactText,
      authority: sharedMemoryItemVersions.authority,
    })
    .from(livingMemorySharedContextShadowDependencies)
    .innerJoin(
      sharedMemoryItems,
      eq(
        sharedMemoryItems.id,
        livingMemorySharedContextShadowDependencies.sourceId,
      ),
    )
    .innerJoin(
      sharedMemoryItemVersions,
      and(
        eq(
          sharedMemoryItemVersions.itemId,
          livingMemorySharedContextShadowDependencies.sourceId,
        ),
        eq(
          sharedMemoryItemVersions.version,
          livingMemorySharedContextShadowDependencies.sourceVersion,
        ),
        eq(sharedMemoryItemVersions.fixtureNamespace, input.fixtureNamespace),
      ),
    )
    .innerJoin(
      users,
      and(
        eq(users.id, sharedMemoryItems.sourceUserId),
        eq(users.fixtureNamespace, input.fixtureNamespace),
      ),
    )
    .where(
      and(
        eq(livingMemorySharedContextShadowDependencies.receiptId, selection.id),
        eq(livingMemorySharedContextShadowDependencies.lane, "shared_evidence"),
        eq(
          livingMemorySharedContextShadowDependencies.sourceAuthority,
          "legacy_shared_memory",
        ),
        eq(sharedMemoryItems.fixtureNamespace, input.fixtureNamespace),
      ),
    )
    .orderBy(asc(livingMemorySharedContextShadowDependencies.ordinal));
  if (rows.length !== publication.evidenceSelectedCount) {
    throw new ApplicationError("internal_failure");
  }
  return rows.map((row) => {
    if (
      hashLivingMemoryContent({
        exactText: row.exactText,
        authority: row.authority,
      }) !== row.sourceContentHash ||
      !row.sourceDisplayName
    ) {
      throw new ApplicationError("internal_failure");
    }
    return {
      sourceId: `shared_memory:${row.sourceId}:v${row.sourceVersion}`,
      sourceVersion: row.sourceVersion,
      sourceUserId: row.sourceUserId,
      sourceDisplayName: row.sourceDisplayName,
      authority: row.authority,
      label: `Shared memory by ${row.sourceDisplayName}`,
      text: row.exactText,
    } as const;
  });
}
