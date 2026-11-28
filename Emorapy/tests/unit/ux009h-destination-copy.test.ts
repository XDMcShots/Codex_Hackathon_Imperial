import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getCurrent: vi.fn(),
  getHistory: vi.fn(),
}));

vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => undefined }),
}));
vi.mock("@/server/auth/current-principal", () => ({
  resolveCurrentPrincipal: async () => ({
    id: "synthetic-maya",
    displayName: "Maya",
    authProvider: "demo",
  }),
}));
vi.mock("@/server/config/auth-environment", () => ({
  getAuthEnvironment: () => ({ provider: "demo" }),
}));
vi.mock("@/server/domain/room/repair-plan-hub-runtime", () => ({
  getRepairPlanHubRuntime: () => ({
    service: { getCurrent: mocks.getCurrent, getHistory: mocks.getHistory },
  }),
}));
vi.mock("@/features/navigation/authenticated-header", () => ({
  AuthenticatedHeader: () => null,
}));
vi.mock("@/features/session/authenticated-page-freshness-guard", () => ({
  AuthenticatedPageFreshnessGuard: () => null,
}));

import RepairPlanHubError from "@/app/plans/error";
import RepairPlanHubPage from "@/app/plans/page";
import RelationshipRoomLoading from "@/app/rooms/[roomId]/loading";
import { emptyConversationMessage } from "@/features/chats/conversation-empty-state";

const systemTerms =
  /safe overview|stale record|permitted|could not be verified|existing Room process|Active describes|Go to Rooms/;

async function renderPlans(parameters: Record<string, string> = {}) {
  return renderToStaticMarkup(
    await RepairPlanHubPage({ searchParams: Promise.resolve(parameters) }),
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getCurrent.mockResolvedValue({
    status: "available",
    planning: [],
    plans: [],
  });
});

describe("[EMO-TASK-UX-009][X3-09][R-02][R-03][R-04] Repair Plans copy", () => {
  it("explains an empty view in plain words and points to Home", async () => {
    // UX-010A2 (R-01): with Repair co-design disabled (the default), the empty
    // view states how a Repair Plan starts.
    const html = await renderPlans();
    expect(html).toContain("No Repair Plan yet.");
    expect(html).toContain(
      "A Repair Plan can start in a Room after you both agree on something there, and then appears here.",
    );
    expect(html).toContain('href="/home"');
    expect(html).not.toMatch(systemTerms);
  });

  it("keeps the co-design empty view when Repair co-design is enabled", async () => {
    vi.stubEnv("REPAIR_PLAN_CO_DESIGN_V1", "enabled");
    try {
      const html = await renderPlans();
      expect(html).toContain(
        "When you and your partner choose a next step together in a Room, it appears here.",
      );
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("says plainly when not every plan can be shown", async () => {
    mocks.getCurrent.mockResolvedValue({ status: "unavailable" });
    const html = await renderPlans();
    expect(html).toContain("We couldn&#x27;t show all your plans here.");
    expect(html).toContain('href="/chats"');
    expect(html).not.toMatch(systemTerms);
  });

  it("asks to start History again without system terms", async () => {
    const html = await renderPlans({
      view: "history",
      cursor: "x".repeat(5000),
    });
    expect(html).toContain("Restart History");
    expect(html).not.toMatch(systemTerms);
  });

  it("keeps the page-level failure plain and reachable", () => {
    const html = renderToStaticMarkup(
      createElement(RepairPlanHubError, {
        error: Object.assign(new Error("x"), { digest: "d" }),
        reset: () => undefined,
      }),
    );
    expect(html).toContain("Your plans couldn&#x27;t load right now.");
    expect(html).toContain('href="/chats"');
    expect(html).not.toMatch(systemTerms);
  });
});

describe("[EMO-TASK-UX-009][X3-11] Room loading copy", () => {
  it("does not call the shared Room private or verified", () => {
    const html = renderToStaticMarkup(createElement(RelationshipRoomLoading));
    expect(html).toContain("Opening your Room…");
    expect(html).not.toMatch(/private Room|verified|permitted/);
  });
});

describe("[EMO-TASK-UX-009][C-10][P-11] Chats empty line", () => {
  it.each([
    ["all", "No conversations yet."],
    ["private", "No private conversations yet."],
    ["shared", "No shared Rooms yet."],
    ["archived", "Nothing archived."],
  ] as const)("names the %s filter", (filter, message) => {
    expect(emptyConversationMessage(filter)).toBe(message);
  });
});
