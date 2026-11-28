import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  cookies: vi.fn(),
  principal: vi.fn(),
  relationship: vi.fn(),
  cases: vi.fn(),
}));

vi.mock("next/headers", () => ({ cookies: mocks.cookies }));
vi.mock("@/server/auth/current-principal", () => ({
  resolveCurrentPrincipal: mocks.principal,
}));
vi.mock("@/server/config/auth-environment", () => ({
  getAuthEnvironment: () => ({ provider: "demo" }),
}));
vi.mock("@/server/domain/relationship/relationship-overview", () => ({
  getRelationshipOverview: mocks.relationship,
}));
vi.mock("@/server/domain/case/private-case-runtime", () => ({
  getPrivateCaseRuntime: () => ({
    service: { listActiveCaseSummaries: mocks.cases },
  }),
}));
vi.mock("@/features/navigation/authenticated-header", () => ({
  AuthenticatedHeader: () => null,
}));

import ContextMemoryPage from "@/app/memory/page";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.cookies.mockResolvedValue({ get: () => undefined });
  mocks.principal.mockResolvedValue({
    id: "synthetic-maya",
    displayName: "Maya",
    authProvider: "demo",
  });
  mocks.relationship.mockResolvedValue({ lifecycle: null });
  mocks.cases.mockResolvedValue([]);
});

describe("Context & memory independent orientation reads", () => {
  it.each(["Maya", "Daniel"])(
    "keeps %s's Private entries and withholds all Shared identity/destinations after either failed dependency",
    async (name) => {
      mocks.principal.mockResolvedValue({
        id: `synthetic-${name.toLowerCase()}`,
        displayName: name,
        authProvider: "demo",
      });
      for (const failedRead of [mocks.relationship, mocks.cases]) {
        mocks.relationship.mockResolvedValue({
          lifecycle: {
            status: "linked",
            otherParticipant: { displayName: "Undisclosed partner canary" },
          },
        });
        mocks.cases.mockResolvedValue([
          { roomId: "undisclosed-room-canary", archivedAt: null },
        ]);
        failedRead.mockRejectedValue(new Error("Undisclosed source error"));

        const html = renderToStaticMarkup(await ContextMemoryPage());
        expect(html).toContain(`Private to ${name}`);
        expect(html).toContain('href="/private/context"');
        expect(html).toContain('href="/private"');
        expect(html).toContain("Shared context could not be verified.");
        expect(html).toContain("Check Shared context again");
        expect(html).toContain('href="/memory"');
        expect(html).not.toContain("Undisclosed");
        expect(html).not.toContain("undisclosed-room-canary");
        expect(html).not.toContain('href="/relationship"');
        expect(mocks.relationship).toHaveBeenLastCalledWith(
          `synthetic-${name.toLowerCase()}`,
        );
        expect(mocks.cases).toHaveBeenLastCalledWith(
          `synthetic-${name.toLowerCase()}`,
        );
      }
    },
  );

  it("does not present a successfully read absent Relationship as a failure", async () => {
    const html = renderToStaticMarkup(await ContextMemoryPage());
    expect(html).toContain('href="/relationship"');
    expect(html).toContain("Review relationship");
    expect(html).not.toContain("could not be verified");
  });

  it("recovers authoritative identity and Room navigation on a fresh successful read", async () => {
    mocks.relationship.mockRejectedValueOnce(new Error("Synthetic failure"));
    expect(renderToStaticMarkup(await ContextMemoryPage())).toContain(
      "Shared context could not be verified.",
    );
    mocks.relationship.mockResolvedValue({
      lifecycle: {
        status: "linked",
        otherParticipant: { displayName: "Daniel" },
      },
    });
    mocks.cases.mockResolvedValue([
      { roomId: "archived", archivedAt: "2026-09-01T00:00:00Z" },
      { roomId: "current", archivedAt: null },
    ]);
    const html = renderToStaticMarkup(await ContextMemoryPage());
    expect(html).toContain("Shared with Daniel");
    expect(html).toContain(
      'href="/rooms/current#mobile-room-support-context-panel"',
    );
    expect(html).not.toContain("/rooms/archived");
    expect(html).not.toContain("could not be verified");
  });

  it.each(["paused", "unlinked"])(
    "retains neutral Shared wording for %s authority",
    async (status) => {
      mocks.relationship.mockResolvedValue({
        lifecycle: {
          status,
          otherParticipant: { displayName: "Former identity canary" },
        },
      });
      const html = renderToStaticMarkup(await ContextMemoryPage());
      expect(html).toContain("Review relationship");
      expect(html).not.toContain("Former identity canary");
    },
  );

  it("keeps failed authentication outside the settled Shared-read boundary", async () => {
    mocks.principal.mockRejectedValue(new Error("Synthetic auth failure"));
    await expect(ContextMemoryPage()).rejects.toThrow("Synthetic auth failure");
    expect(mocks.relationship).not.toHaveBeenCalled();
    expect(mocks.cases).not.toHaveBeenCalled();
  });

  it("redirects anonymous actors without querying Shared orientation", async () => {
    mocks.principal.mockResolvedValue(null);
    await expect(ContextMemoryPage()).rejects.toThrow("NEXT_REDIRECT");
    expect(mocks.relationship).not.toHaveBeenCalled();
    expect(mocks.cases).not.toHaveBeenCalled();
  });
});
