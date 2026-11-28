import type { RoomFacilitatorRequestKind } from "@/shared/contracts/room";
import { hasDirectEmorapyMention } from "@/shared/contracts/direct-mention";

export const roomDraftStoragePrefix = "emorapy:room-draft:v1:";
export const canonicalEmorapyAddress = "@Emorapy";
export const canonicalGuideClarificationRequest =
  "@Emorapy, help us clarify this selected message.";

export type RoomDraftEnvelope = Readonly<{
  version: 3;
  text: string;
  requestKind: RoomFacilitatorRequestKind | null;
  replyTo: Readonly<{ messageId: string; messageVersion: number }> | null;
}>;

export type RestoredRoomDraft = Readonly<{
  envelope: RoomDraftEnvelope;
  restoredWithoutIntent: boolean;
}>;

export function hasCanonicalEmorapyAddress(text: string) {
  return (
    text.startsWith(canonicalEmorapyAddress) && hasDirectEmorapyMention(text)
  );
}

export function insertCanonicalEmorapyAddress(text: string) {
  const trimmedStart = text.trimStart();
  if (hasDirectEmorapyMention(trimmedStart)) {
    return trimmedStart.replace(/^@emorapy/i, canonicalEmorapyAddress);
  }
  return text
    ? `${canonicalEmorapyAddress} ${text}`
    : `${canonicalEmorapyAddress} `;
}

export function serializeRoomDraft(envelope: RoomDraftEnvelope) {
  return JSON.stringify(envelope);
}

export function restoreRoomDraft(value: string): RestoredRoomDraft {
  const withoutIntent = (text: string): RestoredRoomDraft => ({
    envelope: {
      version: 3,
      text,
      requestKind: null,
      replyTo: null,
    },
    restoredWithoutIntent: true,
  });
  const validReply = (candidate: unknown) =>
    candidate === null ||
    (typeof candidate === "object" &&
      candidate !== null &&
      "messageId" in candidate &&
      typeof candidate.messageId === "string" &&
      "messageVersion" in candidate &&
      typeof candidate.messageVersion === "number" &&
      Number.isInteger(candidate.messageVersion) &&
      candidate.messageVersion > 0);
  try {
    const candidate = JSON.parse(value) as unknown;
    if (
      typeof candidate === "object" &&
      candidate !== null &&
      "text" in candidate &&
      typeof candidate.text === "string"
    ) {
      const version = "version" in candidate ? candidate.version : undefined;
      const requestKind =
        "requestKind" in candidate ? candidate.requestKind : undefined;
      const replyTo = "replyTo" in candidate ? candidate.replyTo : undefined;
      if (
        version === 3 &&
        (requestKind === null ||
          requestKind === "direct_conversation" ||
          requestKind === "selected_message_clarification") &&
        validReply(replyTo)
      ) {
        return {
          envelope: candidate as RoomDraftEnvelope,
          restoredWithoutIntent: false,
        };
      }
      if (
        version === 2 &&
        (requestKind === null || requestKind === "direct_conversation") &&
        validReply(replyTo)
      ) {
        return {
          envelope: {
            version: 3,
            text: candidate.text,
            requestKind,
            replyTo: replyTo as RoomDraftEnvelope["replyTo"],
          },
          restoredWithoutIntent: false,
        };
      }
      return withoutIntent(candidate.text);
    }
  } catch {
    // Legacy values are plain text and intentionally restore without intent.
  }
  return withoutIntent(value);
}

export function roomDraftStorageKey(actorUserId: string, roomId: string) {
  return `${roomDraftStoragePrefix}${actorUserId}:${roomId}`;
}

export function clearRoomDraftStorage(storage: Storage) {
  const matchingKeys: string[] = [];
  for (let index = 0; index < storage.length; index += 1) {
    const key = storage.key(index);
    if (key?.startsWith(roomDraftStoragePrefix)) matchingKeys.push(key);
  }
  for (const key of matchingKeys) storage.removeItem(key);
}

export function clearBrowserRoomDraftStorage() {
  try {
    clearRoomDraftStorage(window.sessionStorage);
  } catch {
    // An unavailable storage surface cannot retain an app-readable draft.
  }
}

function openRoomDraftSessionChannel() {
  try {
    return new window.BroadcastChannel("emorapy-room-draft-session");
  } catch {
    return null;
  }
}

export function clearRoomDraftsAfterSessionChange() {
  clearBrowserRoomDraftStorage();
  const channel = openRoomDraftSessionChannel();
  if (!channel) return;
  try {
    channel.postMessage("session-changed");
  } finally {
    channel.close();
  }
}

export function onRoomDraftSessionChange(onChange: () => void) {
  const channel = openRoomDraftSessionChannel();
  if (!channel) return;
  channel.addEventListener("message", (event) => {
    if (event.data !== "session-changed") return;
    clearBrowserRoomDraftStorage();
    onChange();
  });
  return () => channel.close();
}
