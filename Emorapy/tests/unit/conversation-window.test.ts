import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";

import { selectBoundedConversationWindow } from "@/server/ai/context/conversation-window";

function message(
  index: number,
  overrides: Partial<{
    messageId: string;
    content: string;
    createdAt: Date;
    order: number;
    version: number;
  }> = {},
) {
  return {
    messageId:
      overrides.messageId ?? `message-${String(index).padStart(2, "0")}`,
    messageVersion: overrides.version ?? 1,
    content: overrides.content ?? `message ${index}`,
    order: overrides.order ?? index + 1,
    createdAt:
      overrides.createdAt ??
      new Date(`2026-07-21T10:${String(index).padStart(2, "0")}:00.000Z`),
  };
}

describe("bounded conversation window", () => {
  it("[EMO-PRI-CHAT-008] keeps the current message and seven most recent predecessors in stable order", () => {
    const messages = Array.from({ length: 10 }, (_, index) => message(index));
    const selected = selectBoundedConversationWindow(
      [...messages].reverse(),
      "message-09",
    );

    expect(selected.map((item) => item.messageId)).toEqual([
      "message-02",
      "message-03",
      "message-04",
      "message-05",
      "message-06",
      "message-07",
      "message-08",
      "message-09",
    ]);
    expect(selected.map((item) => item.ordinal)).toEqual([
      0, 1, 2, 3, 4, 5, 6, 7,
    ]);
  });

  it("supports a task-specific 16-message ceiling without increasing the character budget", () => {
    const messages = Array.from({ length: 20 }, (_, index) => message(index));
    const selected = selectBoundedConversationWindow(messages, "message-19", {
      maxMessages: 16,
      maxCharacters: 16_000,
    });

    expect(selected).toHaveLength(16);
    expect(selected[0]?.messageId).toBe("message-04");
    expect(selected.at(-1)?.messageId).toBe("message-19");
  });

  it("[EMO-PRI-CHAT-008] drops oldest prior turns first at the character ceiling", () => {
    const messages = Array.from({ length: 5 }, (_, index) =>
      message(index, { content: String(index).repeat(4_000) }),
    );
    const selected = selectBoundedConversationWindow(messages, "message-04");

    expect(selected.map((item) => item.messageId)).toEqual([
      "message-01",
      "message-02",
      "message-03",
      "message-04",
    ]);
    expect(
      selected.reduce((total, item) => total + item.content.length, 0),
    ).toBe(16_000);
  });

  it("[EMO-PRI-CHAT-008] uses durable order when clocks and identifiers disagree", () => {
    const sameTime = new Date("2026-07-21T11:00:00.000Z");
    const selected = selectBoundedConversationWindow(
      [
        message(1, { messageId: "z", createdAt: sameTime, order: 1 }),
        message(2, {
          messageId: "a",
          createdAt: new Date("2026-07-21T10:00:00.000Z"),
          order: 2,
        }),
        message(3, { messageId: "c", createdAt: sameTime, order: 3 }),
        message(4, {
          messageId: "later",
          createdAt: new Date("2026-07-21T09:00:00.000Z"),
          order: 4,
        }),
      ],
      "c",
    );

    expect(selected.map((item) => item.messageId)).toEqual(["z", "a", "c"]);
    expect(selected.at(-1)).toMatchObject({
      messageId: "c",
      contentHash: createHash("sha256")
        .update("message 3", "utf8")
        .digest("hex"),
    });
  });

  it("[EMO-PRI-CHAT-008] rejects a missing or oversized current message", () => {
    expect(() =>
      selectBoundedConversationWindow([message(0)], "missing"),
    ).toThrow("Current conversation message is unavailable.");
    expect(() =>
      selectBoundedConversationWindow(
        [message(0, { content: "x".repeat(16_001) })],
        "message-00",
      ),
    ).toThrow("Current conversation message exceeds the context budget.");
  });
});
