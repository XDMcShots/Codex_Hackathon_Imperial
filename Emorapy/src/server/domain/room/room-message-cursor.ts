import { createHmac, timingSafeEqual } from "node:crypto";

import { z } from "zod";

import { ApplicationError } from "@/shared/contracts/application-error";

const roomMessageCursorPayloadSchema = z
  .object({
    kind: z.literal("room_messages_v2"),
    actorUserId: z.string().uuid(),
    roomId: z.string().uuid(),
    direction: z.literal("older"),
    messageSequence: z.number().int().positive(),
    boundaryMessageId: z.string().uuid(),
  })
  .strict();

export type RoomMessageCursorPosition = Readonly<
  Omit<z.infer<typeof roomMessageCursorPayloadSchema>, "kind" | "direction">
>;

function signature(secret: string, body: string) {
  return createHmac("sha256", secret).update(body).digest("base64url");
}

export function encodeRoomMessageCursor(
  secret: string,
  position: RoomMessageCursorPosition,
) {
  const payload = roomMessageCursorPayloadSchema.parse({
    kind: "room_messages_v2",
    direction: "older",
    ...position,
  });
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return `${body}.${signature(secret, body)}`;
}

export function decodeRoomMessageCursor(
  secret: string,
  actorUserId: string,
  roomId: string,
  cursor: string,
): RoomMessageCursorPosition {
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
    const parsed = roomMessageCursorPayloadSchema.parse(
      JSON.parse(Buffer.from(body, "base64url").toString("utf8")),
    );
    if (parsed.actorUserId !== actorUserId || parsed.roomId !== roomId) {
      throw new ApplicationError("forbidden");
    }
    return {
      actorUserId: parsed.actorUserId,
      roomId: parsed.roomId,
      messageSequence: parsed.messageSequence,
      boundaryMessageId: parsed.boundaryMessageId,
    };
  } catch (error) {
    if (error instanceof ApplicationError) throw error;
    throw new ApplicationError("invalid_request", { cause: error });
  }
}
