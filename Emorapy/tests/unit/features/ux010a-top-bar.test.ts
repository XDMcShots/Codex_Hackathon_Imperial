import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { AuthenticatedHeader } from "@/features/navigation/authenticated-header";

function render(props: Partial<Parameters<typeof AuthenticatedHeader>[0]>) {
  return renderToStaticMarkup(
    createElement(AuthenticatedHeader, {
      authProvider: "demo",
      clerkPublishableKey: null,
      displayName: "Maya",
      current: "home",
      ...props,
    }),
  );
}

function accountMenu(markup: string) {
  const start = markup.indexOf('aria-label="Account menu"');
  expect(start).toBeGreaterThan(-1);
  return markup.slice(start, markup.indexOf("</details>", start));
}

describe("[EMO-TASK-UX-010][X1-05] top bar", () => {
  it("offers New private chat and one account menu with every utility", () => {
    const markup = render({});
    expect(markup).toContain('href="/private#new-conversation"');
    expect(markup).toContain(">New private chat<");

    const menu = accountMenu(markup);
    for (const href of [
      "/relationship",
      "/private/context",
      'privacy"',
      "/privacy#support",
    ]) {
      expect(menu).toContain(href);
    }
    expect(menu).toContain(">Get support now<");
    expect(menu.indexOf(">Get support now<")).toBeLessThan(
      menu.indexOf(">Sign out<"),
    );
  });

  it("drops the account link that duplicated AI Memory and the standing Sign out", () => {
    const markup = render({});
    expect(markup).not.toContain("Context &amp; memory");
    expect(markup).not.toContain("Open Context &amp; memory");
    expect(markup.match(/href="\/memory"/g)).toHaveLength(1);
    expect(markup.match(/>Sign out</g)).toHaveLength(1);
  });

  it("gives the focus variant's Menu the same support entry", () => {
    const markup = render({ variant: "focus" });
    expect(markup).toContain(">Get support now<");
    expect(markup).toContain('href="/privacy#support"');
  });
});
