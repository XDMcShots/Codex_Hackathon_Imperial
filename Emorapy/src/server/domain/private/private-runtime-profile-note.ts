import { and, eq } from "drizzle-orm";

import type { TurnIdentity } from "@/server/ai/conversation-runtime/contracts/turn";
import { privateThreadContextAuthorities } from "@/server/data/schema/private";
import { getSupportWorkspace } from "@/server/domain/support-workspace/support-workspace";
import {
  personalProfileNoteSchema,
  type PersonalProfileNote,
} from "@/shared/contracts/profile-chat";

import type { PrivateContextAuthorityDatabase } from "./private-context-authority-read-model";
import { privateRuntimeMemoryFeatureRevision } from "./private-runtime-capabilities";

export async function loadPrivateRuntimeProfileNote(
  database: PrivateContextAuthorityDatabase,
  fixtureNamespace: string,
  principalId: string,
  turn: Readonly<
    Pick<
      TurnIdentity,
      "runtimeRevision" | "mode" | "actorId" | "threadId" | "epoch"
    > & { participants: readonly string[] }
  >,
): Promise<PersonalProfileNote | undefined> {
  if (
    turn.runtimeRevision !== privateRuntimeMemoryFeatureRevision ||
    turn.mode !== "personal" ||
    turn.actorId !== principalId ||
    turn.participants.length !== 1 ||
    turn.participants[0] !== principalId
  ) {
    return undefined;
  }

  try {
    const [authority] = await database
      .select({
        contextMode: privateThreadContextAuthorities.contextMode,
        continuityEpoch: privateThreadContextAuthorities.continuityEpoch,
      })
      .from(privateThreadContextAuthorities)
      .where(
        and(
          eq(
            privateThreadContextAuthorities.fixtureNamespace,
            fixtureNamespace,
          ),
          eq(privateThreadContextAuthorities.ownerUserId, principalId),
          eq(privateThreadContextAuthorities.threadId, turn.threadId),
        ),
      )
      .for("share")
      .limit(1);
    if (
      authority?.contextMode !== "ordinary" ||
      authority.continuityEpoch.toString() !== turn.epoch
    ) {
      return undefined;
    }

    const permission = await getSupportWorkspace({
      id: principalId,
    }).readProfileChatPermission();
    if (!permission.selection) return undefined;

    return personalProfileNoteSchema.parse({
      ownerId: principalId,
      purpose: "personal_chat_background",
      source: "saved_profile_note",
      profileRevision: permission.selection.profileRevision,
      grantId: permission.revision,
      text: permission.selection.text,
    });
  } catch {
    // The optional workspace may be disabled or unreadable. Chat can proceed
    // without the note. A check against an already projected note fails closed.
    return undefined;
  }
}
