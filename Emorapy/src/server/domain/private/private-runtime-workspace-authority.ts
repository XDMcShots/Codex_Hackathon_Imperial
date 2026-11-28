import { and, eq } from "drizzle-orm";

import type { TurnIdentity } from "@/server/ai/conversation-runtime/contracts/turn";
import { privateThreadContextAuthorities } from "@/server/data/schema/private";

import type { PrivateContextAuthorityDatabase } from "./private-context-authority-read-model";
import { privateRuntimeMemoryFeatureRevision } from "./private-runtime-capabilities";

export async function allowsPrivateRuntimeWorkspaceRead(
  database: PrivateContextAuthorityDatabase,
  fixtureNamespace: string,
  principalId: string,
  turn: Readonly<
    Pick<
      TurnIdentity,
      "runtimeRevision" | "mode" | "actorId" | "threadId" | "epoch"
    > & { participants: readonly string[] }
  >,
): Promise<boolean> {
  if (
    turn.runtimeRevision !== privateRuntimeMemoryFeatureRevision ||
    turn.mode !== "personal" ||
    turn.actorId !== principalId ||
    turn.participants.length !== 1 ||
    turn.participants[0] !== principalId
  ) {
    return false;
  }

  const [authority] = await database
    .select({
      contextMode: privateThreadContextAuthorities.contextMode,
      continuityEpoch: privateThreadContextAuthorities.continuityEpoch,
    })
    .from(privateThreadContextAuthorities)
    .where(
      and(
        eq(privateThreadContextAuthorities.fixtureNamespace, fixtureNamespace),
        eq(privateThreadContextAuthorities.ownerUserId, principalId),
        eq(privateThreadContextAuthorities.threadId, turn.threadId),
      ),
    )
    .for("share")
    .limit(1);
  return (
    authority?.contextMode === "ordinary" &&
    authority.continuityEpoch.toString() === turn.epoch
  );
}
