import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApplicationError } from "@/shared/contracts/application-error";

const mocks = vi.hoisted(() => ({
  private: vi.fn(),
  cases: vi.fn(),
  relationship: vi.fn(),
}));
vi.mock("@/server/domain/private/private-conversation-runtime", () => ({
  getPrivateConversationRuntime: () => ({
    service: { listThreadPages: mocks.private },
  }),
}));
vi.mock("@/server/domain/case/private-case-runtime", () => ({
  getPrivateCaseRuntime: () => ({
    service: { listActiveCaseSummaries: mocks.cases },
  }),
}));
vi.mock("@/server/domain/relationship/relationship-overview", () => ({
  getRelationshipOverview: mocks.relationship,
}));
import { getConversationOverview } from "@/server/domain/navigation/conversation-overview";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.private.mockResolvedValue({
    threads: [{ id: "actor-private" }],
    olderCursor: null,
  });
  mocks.cases.mockResolvedValue([{ id: "authorized-room" }]);
  mocks.relationship.mockResolvedValue({
    lifecycle: { otherParticipant: { displayName: "Partner canary" } },
  });
});

describe("[EMO-UX-006A] independent actor-scoped overview reads", () => {
  it.each(["Maya", "Daniel"])(
    "keeps %s's private navigation and withholds Shared identifiers/names after either failed dependency",
    async (actor) => {
      for (const source of [mocks.cases, mocks.relationship]) {
        source.mockRejectedValueOnce(new Error("Non-public detail"));
        const result = await getConversationOverview(actor);
        expect(result.privatePage.threads).toEqual([{ id: "actor-private" }]);
        expect(result.sharedUnavailable).toBe(true);
        expect(result.cases).toEqual([]);
        expect(result.relationship).toBeNull();
        expect(JSON.stringify(result)).not.toContain("Partner canary");
        expect(JSON.stringify(result)).not.toContain("Non-public detail");
        expect(mocks.private).toHaveBeenLastCalledWith(actor, "all");
        expect(mocks.cases).toHaveBeenLastCalledWith(actor);
        expect(mocks.relationship).toHaveBeenLastCalledWith(actor);
      }
    },
  );
  it("keeps verified Shared discovery when the Private read fails", async () => {
    mocks.private.mockImplementationOnce(() => {
      throw new Error("Private source detail");
    });
    const result = await getConversationOverview("Maya");
    expect(result.privateUnavailable).toBe(true);
    expect(result.privatePage.threads).toEqual([]);
    expect(result.cases).toEqual([{ id: "authorized-room" }]);
    expect(result.sharedUnavailable).toBe(false);
  });
  it.each(["private", "cases", "relationship"] as const)(
    "propagates authentication failure from %s instead of displaying stale authorized data",
    async (source) => {
      mocks[source].mockRejectedValueOnce(
        new ApplicationError("unauthenticated"),
      );
      await expect(
        getConversationOverview("expired-actor"),
      ).rejects.toMatchObject({ code: "unauthenticated" });
    },
  );
});
