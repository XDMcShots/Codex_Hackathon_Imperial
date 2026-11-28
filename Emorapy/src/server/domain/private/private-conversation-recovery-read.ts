import { and, eq } from "drizzle-orm";

import type { EmorapyDatabase } from "@/server/data/database";
import { privateMessages } from "@/server/data/schema/private";

type PrivateDatabase =
  | EmorapyDatabase
  | Parameters<Parameters<EmorapyDatabase["transaction"]>[0]>[0];

export async function hasVisiblePrivateReply(
  database: PrivateDatabase,
  scope: Readonly<{
    fixtureNamespace: string;
    ownerUserId: string;
    threadId: string;
    continuityEpoch: number;
    triggerOrdinal: number;
  }>,
) {
  const [reply] = await database
    .select({ id: privateMessages.id })
    .from(privateMessages)
    .where(
      and(
        eq(privateMessages.fixtureNamespace, scope.fixtureNamespace),
        eq(privateMessages.ownerUserId, scope.ownerUserId),
        eq(privateMessages.threadId, scope.threadId),
        eq(privateMessages.authorType, "private_ai"),
        eq(privateMessages.status, "committed"),
        eq(privateMessages.continuityEpoch, scope.continuityEpoch),
        eq(privateMessages.replyToTriggerOrdinal, scope.triggerOrdinal),
      ),
    )
    .limit(1);
  return reply !== undefined;
}
