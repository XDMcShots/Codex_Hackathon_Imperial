import { and, eq } from "drizzle-orm";

import type { EmorapyDatabase } from "@/server/data/database";
import {
  livingMemoryItems,
  livingMemoryItemVersions,
} from "@/server/data/schema";

type Transaction = Parameters<Parameters<EmorapyDatabase["transaction"]>[0]>[0];

export async function hasOpenSharedModelProposalUsing(
  database: EmorapyDatabase | Transaction,
  fixtureNamespace: string,
  relationshipId: string,
) {
  const [open] = await database
    .select({ id: livingMemoryItems.id })
    .from(livingMemoryItems)
    .innerJoin(
      livingMemoryItemVersions,
      and(
        eq(livingMemoryItemVersions.itemId, livingMemoryItems.id),
        eq(livingMemoryItemVersions.version, livingMemoryItems.currentVersion),
      ),
    )
    .where(
      and(
        eq(livingMemoryItems.fixtureNamespace, fixtureNamespace),
        eq(livingMemoryItems.relationshipId, relationshipId),
        eq(livingMemoryItems.currentState, "provisional"),
        eq(
          livingMemoryItemVersions.versionOriginKind,
          "shared_model_extracted",
        ),
      ),
    )
    .limit(1);
  return Boolean(open);
}
