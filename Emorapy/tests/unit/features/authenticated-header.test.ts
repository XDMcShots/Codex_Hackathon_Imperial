import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import { AuthenticatedHeader } from "@/features/navigation/authenticated-header";

const identity = {
  authProvider: "demo",
  clerkPublishableKey: null,
  displayName: "Maya",
} as const;

function render(props: Partial<Parameters<typeof AuthenticatedHeader>[0]>) {
  return renderToStaticMarkup(
    createElement(AuthenticatedHeader, {
      ...identity,
      current: null,
      ...props,
    }),
  );
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("[EMO-TASK-UX-009][X1-01][X1-02][X1-03] authenticated header", () => {
  it("keeps the full variant's primary destinations and account utilities", () => {
    const markup = render({ current: "home" });

    expect(markup).toContain('aria-label="Primary"');
    for (const href of ["/home", "/chats", "/memory", "/plans"]) {
      expect(markup).toContain(`href="${href}"`);
    }
    expect(markup).toContain('href="/relationship"');
    expect(markup).toContain('href="/private/context"');
    expect(markup).toContain(">Sign out<");
  });

  it("shows the audience label in either variant", () => {
    expect(render({ audience: "Visible to both participants" })).toContain(
      "Visible to both participants",
    );
    expect(render({ variant: "focus", audience: "Private to Maya" })).toContain(
      "Private to Maya",
    );
  });

  it("gives the focus variant one return path and a menu out of the flow", () => {
    const markup = render({
      variant: "focus",
      back: { href: "/cases/case-1/room", label: "Return to Room" },
    });

    expect(markup).toContain('href="/cases/case-1/room"');
    expect(markup).toContain("← Return to Room");
    expect(markup).toContain(">Menu<");
    for (const href of [
      "/home",
      "/chats",
      "/memory",
      "/relationship",
      "/private/context",
    ]) {
      expect(markup).toContain(`href="${href}"`);
    }
    expect(markup).toContain(">Sign out<");
    expect(markup).not.toContain("Context &amp; memory");
  });

  it("returns home by default from a focus page", () => {
    const markup = render({ variant: "focus" });

    expect(markup).toContain("← Return home");
  });

  it("marks the open account destination as current", () => {
    expect(render({ current: "relationship" })).toMatch(
      /aria-current="page"[^>]*href="\/relationship"|href="\/relationship"[^>]*aria-current="page"/,
    );
    expect(render({ current: "support" })).toMatch(
      /aria-current="page"[^>]*href="\/private\/context"|href="\/private\/context"[^>]*aria-current="page"/,
    );
  });

  it("[UX-009E][P-05][RM-04] gives chat routes a one-row phone menu without dropping the desktop header", () => {
    const markup = render({ current: "chats", compactOnNarrow: true });

    expect(markup).toContain(">Menu<");
    expect(markup.match(/aria-label="Primary"/g)).toHaveLength(2);
    expect(markup.match(/>Sign out</g)).toHaveLength(2);
    // UX-010A (X1-05): the desktop part keeps one account menu instead of the
    // account link to AI Memory.
    expect(markup).toContain('aria-label="Account menu"');
    expect(markup).not.toContain("Context &amp; memory");
    expect(markup).not.toContain("← Return");
  });

  it("[UX-009E] keeps other full-variant pages without a phone menu", () => {
    expect(render({ current: "home" })).not.toContain(">Menu<");
  });

  it("leaves freshness enforcement to the page", () => {
    expect(render({ current: "home" })).not.toContain(
      "data-authenticated-page-freshness",
    );
  });

  it("shows Usage only for the local demo without a database target", () => {
    vi.stubEnv("APP_ENV", "local");
    vi.stubEnv("AUTH_PROVIDER", "demo");
    vi.stubEnv("DATABASE_TARGET", undefined);
    expect(render({ current: "home" })).toContain('href="/private/usage"');

    vi.stubEnv("APP_ENV", "production");
    vi.stubEnv("AUTH_PROVIDER", "clerk");
    vi.stubEnv("DATABASE_TARGET", "production");
    expect(render({ current: "home" })).not.toContain('href="/private/usage"');

    vi.stubEnv("APP_ENV", "local");
    vi.stubEnv("AUTH_PROVIDER", "demo");
    vi.stubEnv("DATABASE_TARGET", "development");
    expect(render({ current: "home" })).not.toContain('href="/private/usage"');
  });
});
