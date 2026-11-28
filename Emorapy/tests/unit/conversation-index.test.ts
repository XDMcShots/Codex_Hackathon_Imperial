import { describe, expect, it } from "vitest";

import {
  conversationIndexItems,
  filterConversationItems,
} from "@/shared/contracts/conversation-index";
import type { PrivateCaseSummary } from "@/shared/contracts/private-case";

const time = "2026-10-02T12:00:00.000Z";
const page = {
  olderCursor: "bounded-owner-cursor",
  threads: [
    {
      id: "p1",
      purpose: "daily_reflection" as const,
      status: "active" as const,
      version: 1,
      createdAt: time,
      updatedAt: time,
    },
    {
      id: "p2",
      purpose: "daily_reflection" as const,
      status: "archived" as const,
      version: 2,
      createdAt: time,
      updatedAt: time,
    },
  ],
};
const shared: PrivateCaseSummary = {
  id: "c1",
  roomId: "r1",
  version: 1,
  archiveVersion: 1,
  archivedAt: null,
  neutralTopic: "A plan that changed",
  publicStage: "Shared activity paused",
  nextAction: "Open Room",
  updatedAt: time,
  participantNames: ["Maya", "Daniel"],
};

describe("[EMO-UX-006A] conversation discovery boundaries", () => {
  it("[UX-009G][X3-14] keeps UTC dates out of archived private titles", () => {
    const row = conversationIndexItems(page, []).find(
      (item) => item.id === "p2",
    );
    expect(row?.title).toBe("Archived conversation");
  });
  it("[UX-009F][H-05][C-02] titles the active private thread like the rest of the product", () => {
    const row = conversationIndexItems(page, []).find(
      (item) => item.id === "p1",
    );
    expect(row?.title).toBe("Private conversation");
  });
  it("keeps a paused room shared even when its roster contains only one visible name", () => {
    const row = conversationIndexItems(page, [
      { ...shared, participantNames: ["Maya"] },
    ]).find((item) => item.kind === "shared_room");
    expect(row).toMatchObject({
      scope: "shared",
      href: "/rooms/r1",
      audience: "Shared · Maya",
      status: "Shared activity paused",
    });
  });
  it("keeps Case preparation owner-only despite a Room identifier and participant labels", () => {
    const row = conversationIndexItems(page, [
      { ...shared, publicStage: "Room ready", nextAction: "Review readiness" },
    ]).find((item) => item.kind === "preparation");
    expect(row).toMatchObject({
      scope: "private",
      href: "/cases/c1/prepare",
      audience: "Only you · Room preparation",
    });
  });
  it("filters by authority class and archive state without changing the original rows", () => {
    const items = conversationIndexItems(page, [
      shared,
      { ...shared, id: "c2", roomId: "r2", archivedAt: time },
    ]);
    expect(
      filterConversationItems(items, "all")
        .map((x) => x.id)
        .sort(),
    ).toEqual(["p1", "r1"]);
    expect(filterConversationItems(items, "private").map((x) => x.id)).toEqual([
      "p1",
    ]);
    expect(filterConversationItems(items, "shared").map((x) => x.id)).toEqual([
      "r1",
    ]);
    expect(
      filterConversationItems(items, "archived").map((x) => [x.id, x.scope]),
    ).toEqual([
      ["r2", "shared"],
      ["p2", "private"],
    ]);
    expect(items.find((x) => x.id === "r2")?.scope).toBe("shared");
  });
  it("uses update time and stable scope/ID ties rather than principal order or message content", () => {
    const first = conversationIndexItems(page, [
      shared,
      { ...shared, id: "c0", roomId: "r0" },
    ]);
    const reversed = conversationIndexItems(
      { ...page, threads: [...page.threads].reverse() },
      [{ ...shared, id: "c0", roomId: "r0" }, shared],
    );
    expect(first.map((x) => x.key)).toEqual(reversed.map((x) => x.key));
    expect(first.map((x) => x.key)).toEqual([
      "case:c0",
      "case:c1",
      "private:p1",
      "private:p2",
    ]);
  });
  it("never substitutes a current Relationship name when the historical Room roster is unavailable", () => {
    expect(
      conversationIndexItems(page, [{ ...shared, participantNames: [] }])[0]
        ?.audience,
    ).toBe("Shared · Room participants");
  });
});
