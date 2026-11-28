import { createHash } from "node:crypto";

export const conversationWindowLimits = {
  maxMessages: 8,
  maxCharacters: 16_000,
} as const;

export type ConversationWindowLimits = Readonly<{
  maxMessages: number;
  maxCharacters: number;
}>;

export type ConversationWindowInput = Readonly<{
  messageId: string;
  messageVersion: number;
  content: string;
  order: number;
  createdAt: Date;
}>;

export type ConversationWindowItem = ConversationWindowInput &
  Readonly<{
    ordinal: number;
    contentHash: string;
  }>;

function compareMessages(
  left: ConversationWindowInput,
  right: ConversationWindowInput,
) {
  const orderDifference = left.order - right.order;
  return orderDifference === 0
    ? left.messageId.localeCompare(right.messageId)
    : orderDifference;
}

export function selectBoundedConversationWindow(
  messages: readonly ConversationWindowInput[],
  currentMessageId: string,
  limits: ConversationWindowLimits = conversationWindowLimits,
): readonly ConversationWindowItem[] {
  const current = messages.find(
    (message) => message.messageId === currentMessageId,
  );
  if (!current) {
    throw new Error("Current conversation message is unavailable.");
  }
  if (current.content.length > limits.maxCharacters) {
    throw new Error("Current conversation message exceeds the context budget.");
  }

  const eligible = messages
    .filter((message) => compareMessages(message, current) <= 0)
    .sort(compareMessages);
  const currentIndex = eligible.findIndex(
    (message) => message.messageId === currentMessageId,
  );
  if (currentIndex < 0) {
    throw new Error("Current conversation message is unavailable.");
  }

  const selected = eligible.slice(
    Math.max(0, currentIndex - limits.maxMessages + 1),
    currentIndex + 1,
  );
  let characterCount = selected.reduce(
    (total, message) => total + message.content.length,
    0,
  );
  while (selected.length > 1 && characterCount > limits.maxCharacters) {
    const removed = selected.shift();
    characterCount -= removed?.content.length ?? 0;
  }

  return selected.map((message, ordinal) => ({
    ...message,
    ordinal,
    contentHash: createHash("sha256")
      .update(message.content, "utf8")
      .digest("hex"),
  }));
}
