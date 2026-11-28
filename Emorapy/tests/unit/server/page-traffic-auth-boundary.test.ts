import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

const deps = vi.hoisted(() => ({
  principal: vi.fn(),
  overview: vi.fn(),
  observe: vi.fn(),
  notifications: vi.fn(),
  repair: vi.fn(),
  order: [] as string[],
}));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => ({ value: "fictional-session" }) }),
  headers: async () =>
    new Headers({
      "sec-fetch-dest": "document",
      accept: "text/html",
      cookie: "fictional-auth=private-session",
    }),
}));
vi.mock("next/navigation", () => ({
  redirect: (path: string) => {
    throw new Error(`REDIRECT:${path}`);
  },
}));
vi.mock("@/server/auth/current-principal", () => ({
  resolveCurrentPrincipal: deps.principal,
}));
vi.mock("@/server/config/auth-environment", () => ({
  getAuthEnvironment: () => ({ provider: "demo" }),
}));
vi.mock("@/server/domain/navigation/conversation-overview", () => ({
  getConversationOverview: deps.overview,
}));
vi.mock("@/server/domain/invitation/invitation-runtime", () => ({
  getInvitationRuntime: () => ({
    service: { listNotifications: deps.notifications },
  }),
}));
vi.mock("@/server/domain/room/repair-plan-hub-runtime", () => ({
  getRepairPlanHubRuntime: () => ({ service: { getCurrent: deps.repair } }),
}));
vi.mock("@/server/analytics/analytics-runtime", () => ({
  scheduleServerProductPageAnalytics: deps.observe,
}));
vi.mock("@/features/navigation/authenticated-header", () => ({
  AuthenticatedHeader: () => null,
}));
vi.mock("@/features/chats/conversation-list", () => ({
  ConversationList: () => null,
}));
vi.mock("@/features/session/authenticated-page-freshness-guard", () => ({
  AuthenticatedPageFreshnessGuard: () => null,
}));
vi.mock("@/features/usage/account-usage-panel", () => ({
  AccountUsagePanel: () => null,
}));

import PersonalHomePage from "@/app/home/page";
import ChatsPage from "@/app/chats/page";
import UsagePage from "@/app/private/usage/page";
import { ApplicationError } from "@/shared/contracts/application-error";

beforeEach(() => {
  vi.clearAllMocks();
  deps.order.length = 0;
  deps.principal.mockImplementation(async () => {
    deps.order.push("auth");
    return {
      id: "private-principal",
      displayName: "Private name",
      authProvider: "demo",
    };
  });
  deps.overview.mockImplementation(async () => {
    deps.order.push("data");
    return {
      relationship: null,
      privatePage: { threads: [] },
      cases: [],
      privateUnavailable: false,
      sharedUnavailable: false,
    };
  });
  deps.notifications.mockResolvedValue([]);
  deps.repair.mockResolvedValue({ status: "unavailable" });
  deps.observe.mockImplementation(() => {
    deps.order.push("analytics");
  });
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("[EMO-ANA-PAGE-002][NFR-PRIV-001] protected page observation boundary", () => {
  for (const [name, page, category] of [
    ["Home", PersonalHomePage, "home"],
    ["Chats", ChatsPage, "conversation_index"],
  ] as const) {
    it(`${name} observes only after auth and page data, passing no principal`, async () => {
      await page();
      expect(deps.order).toEqual(["auth", "data", "analytics"]);
      expect(deps.observe).toHaveBeenCalledOnce();
      const payload = deps.observe.mock.calls[0]![0];
      expect(Object.keys(payload).sort()).toEqual(["headers", "pageCategory"]);
      expect(payload.pageCategory).toBe(category);
      expect(payload).not.toHaveProperty("principalId");
    });
    it(`${name} does not observe an unauthenticated redirect`, async () => {
      deps.principal.mockResolvedValue(null);
      await expect(page()).rejects.toThrow("REDIRECT");
      expect(deps.overview).not.toHaveBeenCalled();
      expect(deps.observe).not.toHaveBeenCalled();
    });
    it(`${name} does not observe failed owning-page data`, async () => {
      deps.overview.mockRejectedValue(new ApplicationError("forbidden"));
      await expect(page()).rejects.toThrow();
      expect(deps.observe).not.toHaveBeenCalled();
    });
    for (const unavailable of [
      "privateUnavailable",
      "sharedUnavailable",
    ] as const) {
      it(`${name} renders a degraded read without counting it as an admitted page`, async () => {
        deps.overview.mockResolvedValue({
          relationship: null,
          privatePage: { threads: [] },
          cases: [],
          privateUnavailable: false,
          sharedUnavailable: false,
          [unavailable]: true,
        });
        await expect(page()).resolves.toBeDefined();
        expect(deps.observe).not.toHaveBeenCalled();
      });
    }
  }
  it("Home does not observe a secondary data read that invalidates authentication", async () => {
    deps.notifications.mockRejectedValue(
      new ApplicationError("unauthenticated"),
    );
    await expect(PersonalHomePage()).rejects.toThrow();
    expect(deps.observe).not.toHaveBeenCalled();
  });

  it("keeps Usage inside the local demo boundary after authentication", async () => {
    vi.stubEnv("APP_ENV", "local");
    vi.stubEnv("AUTH_PROVIDER", "demo");
    vi.stubEnv("DATABASE_TARGET", undefined);
    const markup = renderToStaticMarkup(await UsagePage());
    expect(markup).toContain("<h1>Usage</h1>");

    vi.stubEnv("APP_ENV", "production");
    vi.stubEnv("AUTH_PROVIDER", "clerk");
    vi.stubEnv("DATABASE_TARGET", "production");
    await expect(UsagePage()).rejects.toThrow("REDIRECT:/home");
    expect(deps.principal).toHaveBeenCalledTimes(2);

    deps.principal.mockResolvedValue(null);
    await expect(UsagePage()).rejects.toThrow("REDIRECT:/start");
    expect(deps.principal).toHaveBeenCalledTimes(3);
  });
});
