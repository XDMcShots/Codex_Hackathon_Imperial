import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";

import {
  carryPrivateDraft,
  clearCarriedPrivateDraft,
} from "@/features/private-conversation/carried-draft";
import { PrivateChat } from "@/features/private-conversation/private-chat";

afterEach(() => clearCarriedPrivateDraft());

function renderPrivate(principalId: string) {
  return renderToStaticMarkup(
    createElement(PrivateChat, {
      principal: { id: principalId, displayName: "Participant" },
      initialThread: null,
      initialThreadList: { threads: [], olderCursor: null },
      modelProvider: "fake",
    }),
  );
}

describe("[PB-001B] Home-to-Private draft ownership", () => {
  it.each([
    ["maya", "daniel"],
    ["daniel", "maya"],
  ])("does not attach %s's draft to %s", (writer, reader) => {
    const draft = `PRIVATE_CANARY_${writer}`;
    carryPrivateDraft(draft, writer);

    const html = renderPrivate(reader);

    expect(html).not.toContain(draft);
    expect(html).not.toContain("From Home.");
  });

  it("keeps the unsent draft for the same principal", () => {
    carryPrivateDraft("PRIVATE_CANARY_MAYA", "maya");
    const html = renderPrivate("maya");
    expect(html).toContain("PRIVATE_CANARY_MAYA");
    expect(html).toContain("From Home.");
  });
});
