import { createHmac, timingSafeEqual } from "node:crypto";

import { z } from "zod";

import { ApplicationError } from "@/shared/contracts/application-error";

const roomEventCursorPayloadSchema = z
  .object({
    kind: z.literal("room_events_v2"),
    actorUserId: z.string().uuid(),
    roomId: z.string().uuid(),
    streamKind: z.literal("room_events"),
    eventSequence: z.number().int().nonnegative(),
    boundaryEventId: z.string().uuid().nullable(),
    issuedAt: z.string().datetime({ offset: true }),
  })
  .strict();

export type RoomEventCursorPosition = Readonly<
  Omit<z.infer<typeof roomEventCursorPayloadSchema>, "kind">
>;

function signature(secret: string, body: string) {
  return createHmac("sha256", secret).update(body).digest("base64url");
}

export function encodeRoomEventCursor(
  secret: string,
  position: RoomEventCursorPosition,
) {
  const payload = roomEventCursorPayloadSchema.parse({
    kind: "room_events_v2",
    ...position,
  });
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return `${body}.${signature(secret, body)}`;
}

export function decodeRoomEventCursor(
  secret: string,
  actorUserId: string,
  roomId: string,
  cursor: string,
): RoomEventCursorPosition {
  const [body, providedSignature, extra] = cursor.split(".");
  if (!body || !providedSignature || extra) {
    throw new ApplicationError("invalid_request");
  }

  const expected = Buffer.from(signature(secret, body));
  const provided = Buffer.from(providedSignature);
  if (
    expected.length !== provided.length ||
    !timingSafeEqual(expected, provided)
  ) {
    throw new ApplicationError("forbidden");
  }

  try {
    const parsed = roomEventCursorPayloadSchema.parse(
      JSON.parse(Buffer.from(body, "base64url").toString("utf8")),
    );
    if (parsed.actorUserId !== actorUserId || parsed.roomId !== roomId) {
      throw new ApplicationError("forbidden");
    }
    return {
      actorUserId: parsed.actorUserId,
      roomId: parsed.roomId,
      streamKind: parsed.streamKind,
      eventSequence: parsed.eventSequence,
      boundaryEventId: parsed.boundaryEventId,
      issuedAt: parsed.issuedAt,
    };
  } catch (error) {
    if (error instanceof ApplicationError) throw error;
    throw new ApplicationError("invalid_request", { cause: error });
  }
}
