import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ApplicationError } from "@/shared/contracts/application-error";

const mocks = vi.hoisted(() => ({
  principal: vi.fn(),
  getRoom: vi.fn(),
  getRoomById: vi.fn(),
  getRepairPlan: vi.fn(),
  resolveCaseIdForRoom: vi.fn(),
  getSafety: vi.fn(),
  getLifecycleForCase: vi.fn(),
  getLifecycle: vi.fn(),
  getMemory: vi.fn(),
  getConversationOverview: vi.fn(),
  readRepairPlanDesign: vi.fn(),
}));

vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => undefined }),
}));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
  redirect: (url: string) => {
    throw new Error(`NEXT_REDIRECT:${url}`);
  },
}));
vi.mock("@/server/auth/current-principal", () => ({
  resolveCurrentPrincipal: mocks.principal,
}));
vi.mock("@/server/config/auth-environment", () => ({
  getAuthEnvironment: () => ({ provider: "demo" }),
}));
vi.mock("@/server/domain/room/room-runtime", () => ({
  getRoomRuntime: () => ({
    service: {
      getRoom: mocks.getRoom,
      getRoomById: mocks.getRoomById,
      getRepairPlan: mocks.getRepairPlan,
      resolveCaseIdForRoom: mocks.resolveCaseIdForRoom,
    },
    repairPlanDesignService: { read: mocks.readRepairPlanDesign },
  }),
}));
vi.mock("@/server/domain/safety/safety-runtime", () => ({
  getSafetyRuntime: () => ({ service: { getSafety: mocks.getSafety } }),
}));
vi.mock("@/server/domain/relationship/relationship-runtime", () => ({
  getRelationshipRuntime: () => ({
    lifecycleService: {
      getLifecycleForCase: mocks.getLifecycleForCase,
      getLifecycle: mocks.getLifecycle,
    },
  }),
}));
vi.mock("@/server/domain/memory/shared-memory-runtime", () => ({
  getSharedMemoryRuntime: () => ({ service: { getMemory: mocks.getMemory } }),
}));
vi.mock("@/server/domain/navigation/conversation-overview", () => ({
  getConversationOverview: mocks.getConversationOverview,
}));
vi.mock("@/features/navigation/authenticated-header", () => ({
  AuthenticatedHeader: () => null,
}));
vi.mock("@/features/session/authenticated-page-freshness-guard", () => ({
  AuthenticatedPageFreshnessGuard: () => "FRESHNESS_GUARD",
}));
vi.mock("@/features/room/room-authority-unavailable", () => ({
  RoomAuthorityUnavailable: () => "LIFECYCLE_UNAVAILABLE",
}));
vi.mock("@/features/safety/safety-hold-unavailable", () => ({
  SafetyHoldUnavailable: () => "SAFETY_HOLD",
}));

import RoomPage from "@/app/rooms/[roomId]/page";
import CaseRoomPage from "@/app/cases/[caseId]/room/page";
import RepairPlanPage from "@/app/cases/[caseId]/repair-plan/page";

const caseId = "00000000-0000-4000-8000-000000000001";
const roomId = "00000000-0000-4000-8000-000000000002";
const pages = [
  {
    name: "Room",
    render: () => RoomPage({ params: Promise.resolve({ roomId }) }),
    read: mocks.getRoomById,
    id: roomId,
  },
  {
    name: "Case Room entry",
    render: () => CaseRoomPage({ params: Promise.resolve({ caseId }) }),
    read: mocks.getRoom,
    id: caseId,
  },
  {
    name: "Repair Plan",
    render: () => RepairPlanPage({ params: Promise.resolve({ caseId }) }),
    read: mocks.getRepairPlan,
    id: caseId,
  },
] as const;

beforeEach(() => {
  vi.clearAllMocks();
  mocks.principal.mockResolvedValue({
    id: "synthetic-maya",
    displayName: "Maya",
    authProvider: "demo",
  });
  mocks.resolveCaseIdForRoom.mockResolvedValue(caseId);
  mocks.getSafety.mockResolvedValue({});
  mocks.getLifecycleForCase.mockResolvedValue({});
  mocks.getLifecycle.mockResolvedValue({ status: "linked" });
  mocks.getMemory.mockResolvedValue({});
  mocks.getConversationOverview.mockResolvedValue({});
  mocks.readRepairPlanDesign.mockResolvedValue(null);
});

describe("[EMO-ACTIVE-057] ended Room page boundaries", () => {
  it.each(pages)(
    "$name shows a neutral exit after the actor-scoped read denies history",
    async ({ render, read, id, name }) => {
      read.mockRejectedValueOnce(new ApplicationError("case_closed"));

      const html = renderToStaticMarkup(await render());

      expect(read).toHaveBeenCalledWith("synthetic-maya", id);
      expect(html).toContain('id="main-content"');
      expect(html).toContain("This Room is unavailable.");
      expect(html).toContain('href="/chats"');
      expect(html).not.toMatch(/closed|no history|closure|private/i);
      expect(mocks.getSafety).not.toHaveBeenCalled();
      if (name === "Room") expect(html).toContain("FRESHNESS_GUARD");
    },
  );

  it.each(pages)(
    "$name keeps foreign or missing resources undisclosed",
    async ({ render, read }) => {
      read.mockRejectedValueOnce(new ApplicationError("not_found"));
      await expect(render()).rejects.toThrow("NEXT_NOT_FOUND");
    },
  );

  it.each([pages[0], pages[2]])(
    "$name keeps ended Relationship access undisclosed",
    async ({ render, read }) => {
      read.mockRejectedValueOnce(new ApplicationError("relationship_unlinked"));
      await expect(render()).rejects.toThrow("NEXT_NOT_FOUND");
    },
  );

  it("keeps the Case Room entry's existing lifecycle state for unlinked access", async () => {
    mocks.getRoom.mockRejectedValueOnce(
      new ApplicationError("relationship_unlinked"),
    );
    const html = renderToStaticMarkup(await pages[1].render());
    expect(html).toContain("LIFECYCLE_UNAVAILABLE");
    expect(mocks.getLifecycleForCase).toHaveBeenCalledWith(
      "synthetic-maya",
      caseId,
    );
    expect(html).not.toContain("This Room is unavailable.");
  });

  it("redirects the Case Room entry to an authorized active Room", async () => {
    mocks.getRoom.mockResolvedValueOnce({ roomId });
    await expect(pages[1].render()).rejects.toThrow(
      `NEXT_REDIRECT:/rooms/${roomId}`,
    );
  });

  it("rejects a malformed Repair Plan identifier before the protected read", async () => {
    await expect(
      RepairPlanPage({ params: Promise.resolve({ caseId: "not-a-uuid" }) }),
    ).rejects.toThrow("NEXT_NOT_FOUND");
    expect(mocks.getRepairPlan).not.toHaveBeenCalled();
  });

  it("renders the same neutral state when the lifecycle reread loses history authority", async () => {
    mocks.getRoomById
      .mockResolvedValueOnce({
        interaction: "active",
        caseId,
        relationshipId: "relationship-a",
      })
      .mockRejectedValueOnce(new ApplicationError("case_closed"));
    mocks.getLifecycle.mockResolvedValueOnce({ status: "paused" });

    const html = renderToStaticMarkup(await pages[0].render());

    expect(mocks.getRoomById).toHaveBeenCalledTimes(2);
    expect(html).toContain("This Room is unavailable.");
    expect(html).toContain('href="/chats"');
    expect(html).toContain("FRESHNESS_GUARD");
    expect(html).not.toMatch(/closed|no history|closure|private/i);
  });

  it("does not relabel an unrelated lifecycle reread failure", async () => {
    mocks.getRoomById
      .mockResolvedValueOnce({
        interaction: "active",
        caseId,
        relationshipId: "relationship-a",
      })
      .mockRejectedValueOnce(new Error("synthetic reread failure"));
    mocks.getLifecycle.mockResolvedValueOnce({ status: "paused" });

    await expect(pages[0].render()).rejects.toThrow("synthetic reread failure");
  });

  it("keeps the safety-hold state when the lifecycle reread loses authority", async () => {
    mocks.getRoomById
      .mockResolvedValueOnce({
        interaction: "active",
        caseId,
        relationshipId: "relationship-a",
      })
      .mockRejectedValueOnce(new ApplicationError("safety_hold"));
    mocks.getLifecycle.mockResolvedValueOnce({ status: "paused" });

    const html = renderToStaticMarkup(await pages[0].render());

    expect(html).toContain("SAFETY_HOLD");
    expect(mocks.getSafety).toHaveBeenCalledWith("synthetic-maya", caseId);
    expect(html).not.toContain("This Room is unavailable.");
  });

  it("keeps unlinked access undisclosed on the lifecycle reread", async () => {
    mocks.getRoomById
      .mockResolvedValueOnce({
        interaction: "active",
        caseId,
        relationshipId: "relationship-a",
      })
      .mockRejectedValueOnce(new ApplicationError("relationship_unlinked"));
    mocks.getLifecycle.mockResolvedValueOnce({ status: "unlinked" });

    await expect(pages[0].render()).rejects.toThrow("NEXT_NOT_FOUND");
  });

  it.each(pages)(
    "$name redirects a signed-out visitor before the protected read",
    async ({ render, read }) => {
      mocks.principal.mockResolvedValueOnce(null);
      await expect(render()).rejects.toThrow("NEXT_REDIRECT:/start");
      expect(read).not.toHaveBeenCalled();
    },
  );

  it.each(pages)(
    "$name propagates unrelated failures instead of relabeling them",
    async ({ render, read }) => {
      read.mockRejectedValueOnce(new Error("synthetic unexpected failure"));
      await expect(render()).rejects.toThrow("synthetic unexpected failure");
    },
  );

  it.each(pages)(
    "$name preserves the existing safety-hold presentation",
    async ({ render, read, name }) => {
      read.mockRejectedValueOnce(new ApplicationError("safety_hold"));
      const html = renderToStaticMarkup(await render());
      if (name === "Repair Plan") {
        expect(html).toContain("Shared artifacts are hidden");
      } else {
        expect(html).toContain("SAFETY_HOLD");
      }
      expect(html).not.toContain("This Room is unavailable.");
    },
  );
});
