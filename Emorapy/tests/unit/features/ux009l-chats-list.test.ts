import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));

import { ConversationList } from "@/features/chats/conversation-list";
import { conversationRowStatus } from "@/features/chats/conversation-row-status";
import type {
  ConversationIndex,
  ConversationIndexItem,
} from "@/shared/contracts/conversation-index";

const time = "2026-10-24T10:00:00.000Z";
const index = {
  privatePage: {
    olderCursor: "cursor",
    threads: [
      {
        id: "p1",
        purpose: "daily_reflection",
        status: "active",
        version: 1,
        createdAt: time,
        updatedAt: time,
      },
    ],
  },
  cases: [
    {
      id: "c1",
      roomId: "r1",
      version: 1,
      archiveVersion: 0,
      archivedAt: null,
      neutralTopic: "A plan that changed",
      publicStage: "Room active",
      nextAction: "Open Room",
      updatedAt: time,
      participantNames: ["Maya", "Daniel"],
    },
  ],
  relationship: null,
  privateUnavailable: false,
  sharedUnavailable: false,
} as unknown as ConversationIndex;

function item(status: string, archived = false): ConversationIndexItem {
  return { status, archived } as ConversationIndexItem;
}

describe("[EMO-TASK-UX-009][C-07][C-11] conversation row status", () => {
  it("hides statuses that say nothing new", () => {
    expect(conversationRowStatus(item("Room active"))).toBeNull();
    expect(conversationRowStatus(item("With your companion"))).toBeNull();
  });
  it("keeps statuses that need attention", () => {
    expect(conversationRowStatus(item("Awaiting partner"))).toBe(
      "Awaiting partner",
    );
  });
  it("names archived rows without repeating a quiet status", () => {
    expect(conversationRowStatus(item("Read-only", true))).toBe("Archived");
    expect(conversationRowStatus(item("Room closed", true))).toBe(
      "Room closed · Archived",
    );
  });
});

describe("[EMO-TASK-UX-009][C-03][C-06][C-08][C-09] both list forms", () => {
  for (const compact of [false, true]) {
    const html = renderToStaticMarkup(
      createElement(ConversationList, { index, compact }),
    );
    it(`${compact ? "compact" : "full"}: same rules and links`, () => {
      expect(html).not.toMatch(
        /Private message previews|Older private conversations are available|How I want support|Privacy &amp; support|Review relationship|All chats|>Room active<|>With your companion</,
      );
      expect(html).toContain('href="/relationship"');
      expect(html).toContain("Connect with your partner");
      expect(html).toContain(">More</summary>");
      expect(html).toContain("Only your list changes.");
      expect(html).toContain(">Archive for me<");
    });
  }
});
