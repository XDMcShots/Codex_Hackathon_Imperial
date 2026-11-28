import { describe, expect, it } from "vitest";

import { preserveExchangeDecision } from "@/features/room/preserve-exchange-decision";
import type {
  PerspectiveExchangeReadModel,
  RoomReadModel,
} from "@/shared/contracts/room";

const actor = "fictional-actor";
const other = "fictional-other";
const decisionActions = [
  "accept_perspective_exchange",
  "decline_perspective_exchange",
] as const;

function exchange(
  overrides: Partial<PerspectiveExchangeReadModel> = {},
): PerspectiveExchangeReadModel {
  return {
    id: "fictional-module",
    status: "offered",
    proposalVersion: 1,
    stateVersion: 1,
    actorDecision: "accept",
    availableActions: [],
    ...overrides,
  } as PerspectiveExchangeReadModel;
}

function room(overrides: Partial<RoomReadModel> = {}): RoomReadModel {
  return {
    roomId: "fictional-room",
    caseId: "fictional-case",
    interaction: "active",
    participants: [
      {
        id: actor,
        displayName: "Fictional actor",
        avatarKey: "actor",
        isCurrentUser: true,
      },
    ],
    perspectiveExchange: exchange(),
    unavailableSupport: [],
    neutralTopic: "old Room state",
    ...overrides,
  } as RoomReadModel;
}

function pending(): RoomReadModel {
  return room({
    neutralTopic: "new Room state",
    perspectiveExchange: exchange({
      actorDecision: null,
      availableActions: [...decisionActions, "leave_perspective_exchange"],
    }),
  });
}

describe("[ACTIVE-080] preserve the same actor's offered exchange acceptance", () => {
  it("preserves only the private decision while keeping newer fields and removing decision actions", () => {
    const current = room();
    const next = pending();
    const result = preserveExchangeDecision(current, next, actor, true);
    expect(result).toEqual({
      ...next,
      perspectiveExchange: {
        ...next.perspectiveExchange,
        actorDecision: "accept",
        availableActions: ["leave_perspective_exchange"],
      },
    });
    expect(result?.neutralTopic).toBe("new Room state");
    expect(next.perspectiveExchange?.actorDecision).toBeNull();
    expect(next.perspectiveExchange?.availableActions).toEqual([
      ...decisionActions,
      "leave_perspective_exchange",
    ]);
    expect(current.perspectiveExchange?.actorDecision).toBe("accept");
  });

  it.each([
    ["missing authority", room(), pending(), actor, false],
    ["missing actor", room(), pending(), null, true],
    [
      "current actor mismatch",
      room({
        participants: [
          {
            id: other,
            displayName: "Fictional other",
            avatarKey: "other",
            isCurrentUser: true,
          },
        ],
      }),
      pending(),
      actor,
      true,
    ],
    [
      "next actor mismatch",
      room(),
      room({
        participants: [
          {
            id: other,
            displayName: "Fictional other",
            avatarKey: "other",
            isCurrentUser: true,
          },
        ],
        perspectiveExchange: exchange({
          actorDecision: null,
          availableActions: [...decisionActions],
        }),
      }),
      actor,
      true,
    ],
  ] as const)(
    "fails closed for same-scope regression with %s",
    (_name, current, next, currentActor, authority) => {
      expect(
        preserveExchangeDecision(current, next, currentActor, authority),
      ).toBeNull();
    },
  );

  it.each([
    ["room", { roomId: "other-room" }],
    ["case", { caseId: "other-case" }],
    ["inactive Room", { interaction: "read_only" }],
    ["unavailable exchange", { unavailableSupport: ["perspective_exchange"] }],
    ["missing exchange", { perspectiveExchange: null }],
  ] as const)(
    "does not inject into a next projection with different %s",
    (_name, change) => {
      const next = { ...pending(), ...change } as RoomReadModel;
      expect(preserveExchangeDecision(room(), next, actor, true)).toBe(next);
    },
  );

  it.each([
    ["module", { id: "other-module" }],
    ["proposal", { proposalVersion: 2 }],
    ["state", { stateVersion: 2 }],
    ["active exchange", { status: "active" }],
    ["terminal exchange", { status: "declined" }],
    ["new acceptance", { actorDecision: "accept" }],
    ["new decline", { actorDecision: "decline" }],
  ] as const)("does not inject across a changed next %s", (_name, change) => {
    const next = room({
      perspectiveExchange: exchange({ actorDecision: null, ...change }),
    });
    expect(preserveExchangeDecision(room(), next, actor, true)).toBe(next);
  });

  it.each([
    ["inactive current Room", { interaction: "read_only" }],
    [
      "unavailable current exchange",
      { unavailableSupport: ["perspective_exchange"] },
    ],
    ["missing current exchange", { perspectiveExchange: null }],
    [
      "no current acceptance",
      { perspectiveExchange: exchange({ actorDecision: null }) },
    ],
    [
      "terminal current exchange",
      { perspectiveExchange: exchange({ status: "left" }) },
    ],
  ] as const)("does not inject from %s", (_name, change) => {
    const next = pending();
    expect(
      preserveExchangeDecision(
        { ...room(), ...change } as RoomReadModel,
        next,
        actor,
        true,
      ),
    ).toBe(next);
  });
});
