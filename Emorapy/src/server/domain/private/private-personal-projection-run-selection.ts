import { and, asc, eq } from "drizzle-orm";

import type { EmorapyDatabase } from "@/server/data/database";
import {
  privateProjectionRunSelectionEntries,
  privateProjectionRunSelections,
} from "@/server/data/schema";
import type { PrivatePersonalProjectionCompilation } from "@/server/domain/private/private-personal-projection-compiler";

type Transaction = Parameters<Parameters<EmorapyDatabase["transaction"]>[0]>[0];
type Database = EmorapyDatabase | Transaction;

type SelectionScope = Readonly<{
  fixtureNamespace: string;
  runId: string;
  ownerUserId: string;
}>;

type InsertInput = SelectionScope &
  Readonly<{ compilation: PrivatePersonalProjectionCompilation }>;

export async function privateProjectionRunSelectionExistsUsing(
  database: Database,
  input: SelectionScope,
) {
  const [selection] = await database
    .select({ runId: privateProjectionRunSelections.runId })
    .from(privateProjectionRunSelections)
    .where(
      and(
        eq(privateProjectionRunSelections.runId, input.runId),
        eq(
          privateProjectionRunSelections.fixtureNamespace,
          input.fixtureNamespace,
        ),
        eq(privateProjectionRunSelections.ownerUserId, input.ownerUserId),
      ),
    )
    .limit(1);
  return selection !== undefined;
}

export async function insertPrivateProjectionRunSelectionUsing(
  database: Transaction,
  input: InsertInput,
) {
  const selection = input.compilation;
  await database.insert(privateProjectionRunSelections).values({
    runId: input.runId,
    ownerUserId: input.ownerUserId,
    projectionId: selection.projectionId,
    projectionVersion: selection.projectionVersion,
    projectionContentHash: selection.projectionContentHash,
    selectionPolicyVersion: selection.policyVersion,
    selectionDigest: selection.selectionDigest,
    selectedCharacters: selection.selectedCharacters,
    selectedEntryCount: selection.entries.length,
    eligibleEntryCount: selection.eligibleEntryCount,
    omittedByBudgetCount: selection.omittedByBudgetCount,
    fixtureNamespace: input.fixtureNamespace,
  });
  if (selection.entries.length === 0) return;
  await database.insert(privateProjectionRunSelectionEntries).values(
    selection.entries.map((entry) => ({
      runId: input.runId,
      ordinal: entry.ordinal,
      projectionId: selection.projectionId,
      projectionVersion: selection.projectionVersion,
      sourceAuthority: entry.sourceAuthority,
      sourceId: entry.sourceId,
      sourceVersion: entry.sourceVersion,
      sourceContentHash: entry.sourceContentHash,
      fixtureNamespace: input.fixtureNamespace,
    })),
  );
}

export async function privateProjectionRunSelectionMatchesUsing(
  database: Database,
  input: InsertInput,
) {
  const [header] = await database
    .select()
    .from(privateProjectionRunSelections)
    .where(
      and(
        eq(privateProjectionRunSelections.runId, input.runId),
        eq(
          privateProjectionRunSelections.fixtureNamespace,
          input.fixtureNamespace,
        ),
        eq(privateProjectionRunSelections.ownerUserId, input.ownerUserId),
      ),
    )
    .limit(1);
  const expected = input.compilation;
  if (
    !header ||
    header.projectionId !== expected.projectionId ||
    header.projectionVersion !== expected.projectionVersion ||
    header.projectionContentHash !== expected.projectionContentHash ||
    header.selectionPolicyVersion !== expected.policyVersion ||
    header.selectionDigest !== expected.selectionDigest ||
    header.selectedCharacters !== expected.selectedCharacters ||
    header.selectedEntryCount !== expected.entries.length ||
    header.eligibleEntryCount !== expected.eligibleEntryCount ||
    header.omittedByBudgetCount !== expected.omittedByBudgetCount
  ) {
    return false;
  }

  const entries = await database
    .select()
    .from(privateProjectionRunSelectionEntries)
    .where(
      and(
        eq(privateProjectionRunSelectionEntries.runId, input.runId),
        eq(
          privateProjectionRunSelectionEntries.fixtureNamespace,
          input.fixtureNamespace,
        ),
      ),
    )
    .orderBy(asc(privateProjectionRunSelectionEntries.ordinal));
  return (
    entries.length === expected.entries.length &&
    entries.every((stored, index) => {
      const current = expected.entries[index];
      return (
        current !== undefined &&
        stored.ordinal === current.ordinal &&
        stored.projectionId === expected.projectionId &&
        stored.projectionVersion === expected.projectionVersion &&
        stored.sourceAuthority === current.sourceAuthority &&
        stored.sourceId === current.sourceId &&
        stored.sourceVersion === current.sourceVersion &&
        stored.sourceContentHash === current.sourceContentHash
      );
    })
  );
}
