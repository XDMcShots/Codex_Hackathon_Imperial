import { and, asc, eq, inArray } from "drizzle-orm";

import type { EmorapyDatabase } from "@/server/data/database";
import { privateMemoryItems } from "@/server/data/schema/memory";
import { privateOutcomes } from "@/server/data/schema/outcome";

type Transaction = Parameters<Parameters<EmorapyDatabase["transaction"]>[0]>[0];

// Acquire only the rows that supplied this invocation, in the same Outcome →
// Memory order used by current writers. Keep them until publication commits.
export async function lockPrivateReflectionMemorySources(
  transaction: Transaction,
  fixtureNamespace: string,
  ownerUserId: string,
  selected: readonly Readonly<{ id: string }>[],
  lockOptions: { noWait?: true } = {},
): Promise<boolean> {
  if (selected.length === 0) return true;
  const itemIds = selected.map(({ id }) => id);
  if (new Set(itemIds).size !== itemIds.length) return false;

  const readMappings = () =>
    transaction
      .select({
        itemId: privateMemoryItems.id,
        outcomeId: privateMemoryItems.sourceOutcomeId,
      })
      .from(privateMemoryItems)
      .where(
        and(
          eq(privateMemoryItems.fixtureNamespace, fixtureNamespace),
          eq(privateMemoryItems.ownerUserId, ownerUserId),
          inArray(privateMemoryItems.id, itemIds),
        ),
      );
  const mappings = await readMappings();
  if (mappings.length !== itemIds.length) return false;
  const outcomeIds = [...new Set(mappings.map(({ outcomeId }) => outcomeId))];
  const outcomes = await transaction
    .select({ id: privateOutcomes.id })
    .from(privateOutcomes)
    .where(
      and(
        eq(privateOutcomes.fixtureNamespace, fixtureNamespace),
        eq(privateOutcomes.ownerUserId, ownerUserId),
        inArray(privateOutcomes.id, outcomeIds),
      ),
    )
    .orderBy(asc(privateOutcomes.id))
    .for("share", lockOptions);
  if (outcomes.length !== outcomeIds.length) return false;
  const items = await transaction
    .select({
      itemId: privateMemoryItems.id,
      outcomeId: privateMemoryItems.sourceOutcomeId,
    })
    .from(privateMemoryItems)
    .where(
      and(
        eq(privateMemoryItems.fixtureNamespace, fixtureNamespace),
        eq(privateMemoryItems.ownerUserId, ownerUserId),
        inArray(privateMemoryItems.id, itemIds),
      ),
    )
    .orderBy(asc(privateMemoryItems.id))
    .for("share", lockOptions);
  return (
    items.length === mappings.length &&
    items.every((item) =>
      mappings.some(
        (original) =>
          original.itemId === item.itemId &&
          original.outcomeId === item.outcomeId,
      ),
    )
  );
}
