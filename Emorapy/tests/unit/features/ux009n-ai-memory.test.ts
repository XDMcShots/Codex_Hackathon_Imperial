import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { Route } from "next";
import { describe, expect, it } from "vitest";

import { ContextMemoryOverview } from "@/features/context-memory/context-memory-overview";

type Status = "room_available" | "relationship_only" | "unavailable";

function overview(status: Status) {
  return renderToStaticMarkup(
    createElement(ContextMemoryOverview, {
      displayName: "Maya",
      principalId: "synthetic-maya",
      sharedContext: {
        destination: "/relationship" as Route,
        label: "Review relationship",
        participantName: status === "unavailable" ? null : "Daniel",
        status,
      },
    }),
  );
}

const sharedTerms = ["Shared authority", "bilateral"];

describe("[EMO-TASK-UX-009][M-06] Shared zone", () => {
  it("explains Shared context in one sentence without a linked partner", () => {
    const html = overview("unavailable");
    expect(html).toContain(
      "Shared context needs a linked partner. Nothing becomes Shared unless you choose a Shared step.",
    );
    expect(html).not.toContain("Approved context capsules");
    expect(html).not.toContain("Long-history permission");
    for (const term of sharedTerms) expect(html).not.toContain(term);
  });

  it.each(["relationship_only", "room_available"] as const)(
    "keeps the Shared sources in plain words for %s",
    (status) => {
      const html = overview(status);
      expect(html).toContain("Shared with Daniel");
      expect(html).toContain("Long-history permission");
      for (const term of sharedTerms) expect(html).not.toContain(term);
    },
  );
});

describe("[EMO-TASK-UX-009][M-07][M-11] page name and coverage", () => {
  it("uses the navigation name and says where to change or remove something", () => {
    const html = overview("unavailable");
    expect(html).toContain(">AI Memory</p>");
    expect(html).not.toContain("Context &amp; memory");
    expect(html).toContain("This is not a full list of everything stored.");
    expect(html).toContain(
      "open the linked page to review its available controls",
    );
    expect(html).toContain("Some source reviews may be unavailable.");
    expect(html).toContain('href="/privacy#data-requests"');
    expect(html).toContain(
      "To request access to your data, a correction or deletion, see",
    );
    for (const removed of [
      "past-use receipts",
      "authorized Trust Ledger",
      "provider copies",
    ])
      expect(html).not.toContain(removed);
  });
});
