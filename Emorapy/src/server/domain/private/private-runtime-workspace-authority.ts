import { and, eq } from "drizzle-orm";

import type { TurnIdentity } from "@/server/ai/conversation-runtime/contracts/turn";
import { privateThreadContextAuthorities } from "@/server/data/schema/private";
import { getSupportWorkspace } from "@/server/domain/support-workspace/support-workspace";
import {
  personalWorkspaceExcerptSchema,
  type PersonalWorkspaceExcerpt,
} from "@/shared/contracts/workspace-chat";

import type { PrivateContextAuthorityDatabase } from "./private-context-authority-read-model";
import { privateRuntimeMemoryFeatureRevision } from "./private-runtime-capabilities";

type WorkspaceTurn = Readonly<
  Pick<
    TurnIdentity,
    "runtimeRevision" | "mode" | "actorId" | "threadId" | "epoch"
  > & { participants: readonly string[] }
>;

export async function allowsPrivateRuntimeWorkspaceRead(
  database: PrivateContextAuthorityDatabase,
  fixtureNamespace: string,
  principalId: string,
  turn: WorkspaceTurn,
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

export async function loadPrivateRuntimeWorkspaceExcerpt(
  database: PrivateContextAuthorityDatabase,
  fixtureNamespace: string,
  principalId: string,
  turn: WorkspaceTurn,
): Promise<PersonalWorkspaceExcerpt | undefined> {
  try {
    if (
      !(await allowsPrivateRuntimeWorkspaceRead(
        database,
        fixtureNamespace,
        principalId,
        turn,
      ))
    )
      return undefined;

    const { selection, revision } = await getSupportWorkspace({
      id: principalId,
    }).readWorkspaceChatPermission();
    if (!selection) return undefined;

    return personalWorkspaceExcerptSchema.parse({
      ownerId: principalId,
      purpose: "personal_chat_background",
      grantId: revision,
      ref: selection.ref,
      documentRevision: selection.documentRevision,
      text: selection.text,
    });
  } catch {
    // An unavailable optional workspace source is ineligible.
    return undefined;
  }
}
