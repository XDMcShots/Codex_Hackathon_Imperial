import type {
  HumanRoomMessageReadModel,
  RoomFacilitatorRequestKind,
  RoomReadModel,
} from "@/shared/contracts/room";

export type MessageAttempt = Readonly<{
  actorId: string;
  roomId: string;
  caseId: string;
  key: string;
  composerRevision: number;
  body: Readonly<{
    clientMessageId: string;
    text: string;
    facilitatorRequested: boolean;
    requestKind: RoomFacilitatorRequestKind | null;
    replyTo: Readonly<{ messageId: string; messageVersion: number }> | null;
  }>;
}>;

type ConfirmedMessageReceipt = Readonly<{
  room: RoomReadModel;
  message: HumanRoomMessageReadModel | null;
  resultingVersion: number;
  idempotencyStatus: "created" | "replayed";
}>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isPositiveInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function isUuid(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      value,
    )
  );
}

function isCanonicalTimestamp(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const timestamp = new Date(value);
  return (
    Number.isFinite(timestamp.getTime()) && timestamp.toISOString() === value
  );
}

function matchesReply(
  value: unknown,
  reply: MessageAttempt["body"]["replyTo"],
) {
  if (value === undefined && reply === null) return true;
  if (!Array.isArray(value) || !value.every(isRecord)) return false;
  const replies = value.filter((link) => link.kind === "reply");
  if (reply === null) return replies.length === 0;
  return (
    replies.length === 1 &&
    replies[0]?.messageId === reply.messageId &&
    replies[0]?.messageVersion === reply.messageVersion
  );
}

function matchesMessage(
  value: Record<string, unknown>,
  attempt: MessageAttempt,
): boolean {
  return (
    value.id === attempt.body.clientMessageId &&
    value.authorType === "human" &&
    value.authorUserId === attempt.actorId &&
    typeof value.authorDisplayName === "string" &&
    typeof value.authorAvatarKey === "string" &&
    value.isCurrentUser === true &&
    value.messageType === "human" &&
    value.status === "saved" &&
    isPositiveInteger(value.version) &&
    isCanonicalTimestamp(value.createdAt) &&
    value.text === attempt.body.text &&
    value.facilitatorRequested === attempt.body.facilitatorRequested &&
    value.facilitatorRequestKind === attempt.body.requestKind &&
    matchesReply(value.exactContextLinks, attempt.body.replyTo)
  );
}

/**
 * Validates the command receipt and its actor/Room/message boundary. The Room
 * projection has additional fields: this is not a full Room schema validator
 * and an earlier response does not prove the browser's current session.
 */
export function readConfirmedMessageReceipt(
  payload: unknown,
  attempt: MessageAttempt,
): ConfirmedMessageReceipt | null {
  if (
    !isRecord(payload) ||
    !isRecord(payload.data) ||
    !isRecord(payload.receipt)
  ) {
    return null;
  }
  const room = payload.data;
  const receipt = payload.receipt;
  if (
    !isUuid(attempt.actorId) ||
    !isUuid(attempt.roomId) ||
    !isUuid(attempt.caseId) ||
    !isUuid(attempt.body.clientMessageId) ||
    !/^[A-Za-z0-9_-]{8,128}$/.test(attempt.key) ||
    !Number.isSafeInteger(attempt.composerRevision) ||
    attempt.composerRevision < 0 ||
    !isUuid(receipt.operationId) ||
    receipt.commandType !== "room_message.send" ||
    receipt.targetId !== attempt.body.clientMessageId ||
    !isPositiveInteger(receipt.resultingVersion) ||
    (receipt.idempotencyStatus !== "created" &&
      receipt.idempotencyStatus !== "replayed") ||
    !isCanonicalTimestamp(receipt.committedAt) ||
    room.roomId !== attempt.roomId ||
    room.caseId !== attempt.caseId ||
    !isPositiveInteger(room.roomVersion) ||
    room.roomVersion < receipt.resultingVersion ||
    !Array.isArray(room.participants) ||
    !room.participants.every(isRecord) ||
    !Array.isArray(room.messages) ||
    !room.messages.every(
      (message: unknown) => isRecord(message) && typeof message.id === "string",
    )
  ) {
    return null;
  }
  const currentActors = room.participants.filter(
    (participant) => participant.isCurrentUser === true,
  );
  if (currentActors.length !== 1 || currentActors[0]?.id !== attempt.actorId) {
    return null;
  }
  const matchingMessages = room.messages.filter(
    (message) => message.id === attempt.body.clientMessageId,
  );
  if (
    matchingMessages.length > 1 ||
    (matchingMessages.length === 1 &&
      !matchesMessage(matchingMessages[0], attempt))
  ) {
    return null;
  }
  return {
    room: room as RoomReadModel,
    message:
      matchingMessages.length === 1
        ? (matchingMessages[0] as HumanRoomMessageReadModel)
        : null,
    resultingVersion: receipt.resultingVersion,
    idempotencyStatus: receipt.idempotencyStatus,
  };
}
