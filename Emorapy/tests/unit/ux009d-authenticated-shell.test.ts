import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import NotFound from "@/app/not-found";

const appRoot = join(process.cwd(), "src/app");

// Session entry routes resolve a principal only to route the visitor onward.
const entryRoutes = new Set(["start/page.tsx", "local/session/page.tsx"]);

// Freshness enforcement stays exactly where it was before the shared shell.
const freshnessGuardedRoutes = new Set([
  "cases/[caseId]/outcome/page.tsx",
  "cases/[caseId]/repair-plan/page.tsx",
  "home/page.tsx",
  "chats/page.tsx",
  "memory/page.tsx",
  "plans/page.tsx",
  "private/page.tsx",
  "private/usage/page.tsx",
  "rooms/[roomId]/page.tsx",
]);

function pageFiles(directory: string): string[] {
  return readdirSync(directory).flatMap((entry) => {
    const path = join(directory, entry);
    if (statSync(path).isDirectory()) {
      return entry === "api" ? [] : pageFiles(path);
    }
    return entry === "page.tsx" ? [path] : [];
  });
}

const authenticatedPages = pageFiles(appRoot)
  .map((path) => ({
    route: relative(appRoot, path),
    source: readFileSync(path, "utf8"),
  }))
  .filter(
    ({ route, source }) =>
      source.includes("resolveCurrentPrincipal") && !entryRoutes.has(route),
  );

describe("[EMO-TASK-UX-009][X1-01][X1-04][RR-01] one authenticated shell", () => {
  it("finds every authenticated page", () => {
    expect(authenticatedPages.map(({ route }) => route).sort()).toEqual([
      "cases/[caseId]/closure/page.tsx",
      "cases/[caseId]/invite/page.tsx",
      "cases/[caseId]/outcome/page.tsx",
      "cases/[caseId]/prepare/page.tsx",
      "cases/[caseId]/repair-plan/page.tsx",
      "cases/[caseId]/room/page.tsx",
      "cases/[caseId]/safety/page.tsx",
      "cases/new/page.tsx",
      "chats/page.tsx",
      "home/page.tsx",
      "invites/[invitationId]/page.tsx",
      "memory/page.tsx",
      "plans/page.tsx",
      "private/context/page.tsx",
      "private/page.tsx",
      "private/usage/page.tsx",
      "relationship/page.tsx",
      "rooms/[roomId]/page.tsx",
    ]);
  });

  it.each(authenticatedPages)(
    "$route renders the shared authenticated header",
    ({ source }) => {
      expect(source).toContain("<AuthenticatedHeader");
      expect(source).not.toMatch(/className=\{styles\.wordmark\}/);
    },
  );

  it.each(authenticatedPages)(
    "$route keeps its freshness enforcement unchanged",
    ({ route, source }) => {
      expect(
        source.includes("<AuthenticatedPageFreshnessGuard") ||
          (route === "private/page.tsx" &&
            source.includes("<PrivateConversationFreshnessGuard")),
      ).toBe(freshnessGuardedRoutes.has(route));
    },
  );

  it("brands the not-found page and offers a way home", () => {
    const markup = renderToStaticMarkup(createElement(NotFound));

    expect(markup).toContain('id="main-content"');
    expect(markup).toContain(">EMORAPY<");
    expect(markup).toContain("<h1");
    expect(markup).toContain("This page isn’t available.");
    expect(markup).toContain('href="/home"');
    expect(markup).not.toContain("could not be found");
  });
});
