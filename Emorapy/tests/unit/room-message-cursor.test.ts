import { describe, expect, it } from "vitest";

import {
  decodeRoomMessageCursor,
  encodeRoomMessageCursor,
} from "@/server/domain/room/room-message-cursor";

const secret = "room-message-cursor-test-secret-with-sufficient-entropy";
const actorUserId = "00000000-0000-4000-8000-000000000001";
const roomId = "00000000-0000-4000-8000-000000000002";

describe("Room message cursor", () => {
  it("round-trips one actor- and Room-bound older-history position", () => {
    const cursor = encodeRoomMessageCursor(secret, {
      actorUserId,
      roomId,
      messageSequence: 51,
      boundaryMessageId: "00000000-0000-4000-8000-000000000003",
    });

    expect(
      decodeRoomMessageCursor(secret, actorUserId, roomId, cursor),
    ).toEqual({
      actorUserId,
      roomId,
      messageSequence: 51,
      boundaryMessageId: "00000000-0000-4000-8000-000000000003",
    });
  });

  it("rejects tampering, actor replay, Room replay, and malformed payloads", () => {
    const cursor = encodeRoomMessageCursor(secret, {
      actorUserId,
      roomId,
      messageSequence: 51,
      boundaryMessageId: "00000000-0000-4000-8000-000000000003",
    });

    expect(() =>
      decodeRoomMessageCursor(secret, actorUserId, roomId, `${cursor}x`),
    ).toThrow();
    expect(() =>
      decodeRoomMessageCursor(
        secret,
        "00000000-0000-4000-8000-000000000004",
        roomId,
        cursor,
      ),
    ).toThrow();
    expect(() =>
      decodeRoomMessageCursor(
        secret,
        actorUserId,
        "00000000-0000-4000-8000-000000000005",
        cursor,
      ),
    ).toThrow();
    expect(() =>
      decodeRoomMessageCursor(secret, actorUserId, roomId, "not-a-cursor"),
    ).toThrow();
  });
});
