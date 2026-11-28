import { describe, expect, it } from "vitest";

import {
  hasCanonicalEmorapyAddress,
  insertCanonicalEmorapyAddress,
  restoreRoomDraft,
  serializeRoomDraft,
} from "@/features/room/room-draft-storage";

describe("Room draft storage", () => {
  it("migrates a legacy string without inferring AI intent", () => {
    expect(restoreRoomDraft("@Emorapy please help")).toEqual({
      envelope: {
        version: 3,
        text: "@Emorapy please help",
        requestKind: null,
        replyTo: null,
      },
      restoredWithoutIntent: true,
    });
  });

  it("round-trips exact structured intent and Reply identity", () => {
    const envelope = {
      version: 3,
      text: "@Emorapy help us separate observation from intent.",
      requestKind: "direct_conversation",
      replyTo: { messageId: "message-1", messageVersion: 3 },
    } as const;

    expect(restoreRoomDraft(serializeRoomDraft(envelope))).toEqual({
      envelope,
      restoredWithoutIntent: false,
    });
  });

  it("upgrades v2 drafts and preserves their exact direct intent", () => {
    expect(
      restoreRoomDraft(
        JSON.stringify({
          version: 2,
          text: "@Emorapy please help",
          requestKind: "direct_conversation",
          replyTo: null,
        }),
      ),
    ).toEqual({
      envelope: {
        version: 3,
        text: "@Emorapy please help",
        requestKind: "direct_conversation",
        replyTo: null,
      },
      restoredWithoutIntent: false,
    });
  });

  it("preserves text but clears authority from a future structured envelope", () => {
    expect(
      restoreRoomDraft(
        JSON.stringify({
          version: 99,
          text: "Keep this exact draft",
          requestKind: "future_ai_action",
          replyTo: { messageId: "future-message", messageVersion: 9 },
        }),
      ),
    ).toEqual({
      envelope: {
        version: 3,
        text: "Keep this exact draft",
        requestKind: null,
        replyTo: null,
      },
      restoredWithoutIntent: true,
    });
  });

  it("round-trips selected-message intent only with its exact Reply", () => {
    const envelope = {
      version: 3,
      text: "@Emorapy, help us clarify this selected message.",
      requestKind: "selected_message_clarification",
      replyTo: { messageId: "message-2", messageVersion: 4 },
    } as const;

    expect(restoreRoomDraft(serializeRoomDraft(envelope))).toEqual({
      envelope,
      restoredWithoutIntent: false,
    });
  });

  it("never infers structured intent from typed, pasted, or differently cased text", () => {
    expect(hasCanonicalEmorapyAddress("@emorapy please help")).toBe(false);
    expect(hasCanonicalEmorapyAddress(" @Emorapy please help")).toBe(false);
    expect(hasCanonicalEmorapyAddress("@Emorapy，please help")).toBe(true);
    expect(
      hasCanonicalEmorapyAddress('Maya wrote "@Emorapy please help"'),
    ).toBe(false);
    expect(
      hasCanonicalEmorapyAddress('Maya wrote "@Emorapy，please help"'),
    ).toBe(false);
    expect(hasCanonicalEmorapyAddress("@EmorapyHelper please help")).toBe(
      false,
    );
    expect(hasCanonicalEmorapyAddress("@Emorapy please help")).toBe(true);
  });

  it("inserts one canonical visible address without duplicating a typed address", () => {
    expect(insertCanonicalEmorapyAddress("Please help")).toBe(
      "@Emorapy Please help",
    );
    expect(insertCanonicalEmorapyAddress("@emorapy, please help")).toBe(
      "@Emorapy, please help",
    );
    expect(insertCanonicalEmorapyAddress("@Emorapy please help")).toBe(
      "@Emorapy please help",
    );
    expect(insertCanonicalEmorapyAddress("  @eMORAPY，please help")).toBe(
      "@Emorapy，please help",
    );
  });
});
