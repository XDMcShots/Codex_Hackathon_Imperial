import { describe, expect, it } from "vitest";

import {
  decodeRoomEventCursor,
  encodeRoomEventCursor,
} from "@/server/domain/room/room-event-cursor";

const secret = "room-event-cursor-test-secret-with-sufficient-entropy";
const actorUserId = "00000000-0000-4000-8000-000000000101";
const roomId = "00000000-0000-4000-8000-000000000201";
const eventId = "00000000-0000-4000-8000-000000000301";

describe("room event cursor", () => {
  it("[EMO-ROOM-CHAT-003] round-trips one typed actor-and-Room event position", () => {
    const cursor = encodeRoomEventCursor(secret, {
      actorUserId,
      roomId,
      streamKind: "room_events",
      eventSequence: 12,
      boundaryEventId: eventId,
      issuedAt: "2026-07-20T00:00:00.000Z",
    });

    expect(decodeRoomEventCursor(secret, actorUserId, roomId, cursor)).toEqual({
      actorUserId,
      roomId,
      streamKind: "room_events",
      eventSequence: 12,
      boundaryEventId: eventId,
      issuedAt: "2026-07-20T00:00:00.000Z",
    });
  });

  it("[EMO-ROOM-CHAT-005] rejects tampering and cross-principal or cross-Room reuse", () => {
    const cursor = encodeRoomEventCursor(secret, {
      actorUserId,
      roomId,
      streamKind: "room_events",
      eventSequence: 12,
      boundaryEventId: null,
      issuedAt: "2026-07-20T00:00:00.000Z",
    });

    expect(() =>
      decodeRoomEventCursor(secret, actorUserId, roomId, `${cursor}x`),
    ).toThrowError(expect.objectContaining({ code: "forbidden" }));
    expect(() =>
      decodeRoomEventCursor(
        secret,
        "00000000-0000-4000-8000-000000000102",
        roomId,
        cursor,
      ),
    ).toThrowError(expect.objectContaining({ code: "forbidden" }));
    expect(() =>
      decodeRoomEventCursor(
        secret,
        actorUserId,
        "00000000-0000-4000-8000-000000000202",
        cursor,
      ),
    ).toThrowError(expect.objectContaining({ code: "forbidden" }));
    expect(() =>
      decodeRoomEventCursor(secret, actorUserId, roomId, "not-a-cursor"),
    ).toThrowError(expect.objectContaining({ code: "invalid_request" }));
  });
});
