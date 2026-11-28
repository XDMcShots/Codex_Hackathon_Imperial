import { describe, expect, it } from "vitest";

import { preserveExchangeDraft } from "@/features/room/preserve-exchange-draft";
import type {
  PerspectiveExchangeReadModel,
  RoomReadModel,
} from "@/shared/contracts/room";

const actor = "fictional-actor";
const oldDraft = {
  step: "first_perspective",
  text: "older",
  version: 1,
  submitted: false,
} as const;
const newDraft = { ...oldDraft, text: "newer", version: 2 };

function exchange(
  overrides: Partial<PerspectiveExchangeReadModel> = {},
): PerspectiveExchangeReadModel {
  return {
    id: "fictional-module",
    status: "active",
    proposalVersion: 1,
    stateVersion: 3,
    currentStep: "first_perspective",
    currentTurnUserId: actor,
    privateDraft: newDraft,
    ...overrides,
  } as PerspectiveExchangeReadModel;
}

function room(overrides: Partial<RoomReadModel> = {}): RoomReadModel {
  return {
    roomId: "fictional-room",
    interaction: "active",
    participants: [{ id: actor, isCurrentUser: true }],
    perspectiveExchange: exchange(),
    unavailableSupport: [],
    neutralTopic: "before",
    ...overrides,
  } as RoomReadModel;
}

describe("[ACTIVE-080] preserve same-turn exchange drafts", () => {
  it.each([oldDraft, null])(
    "preserves version 2 over older draft %s while retaining next Room fields",
    (draft) => {
      const current = room();
      const next = room({
        neutralTopic: "new Room state",
        perspectiveExchange: exchange({ privateDraft: draft }),
      });
      const result = preserveExchangeDraft(current, next, actor, true);
      expect(result?.perspectiveExchange?.privateDraft).toEqual(newDraft);
      expect(result?.neutralTopic).toBe("new Room state");
      expect(next.perspectiveExchange?.privateDraft).toEqual(draft);
    },
  );

  it.each([
    ["module", { id: "new-module" }],
    ["proposal", { proposalVersion: 2 }],
    ["state", { stateVersion: 4 }],
    ["step", { currentStep: "first_restatement" }],
    ["turn", { currentTurnUserId: "other-actor" }],
    ["status", { status: "left" }],
  ] as const)("does not carry a draft across a changed %s", (_name, change) => {
    const next = room({
      perspectiveExchange: exchange({ ...change, privateDraft: null }),
    });
    expect(preserveExchangeDraft(room(), next, actor, true)).toBe(next);
  });

  it.each([
    room({
      interaction: "read_only",
      perspectiveExchange: exchange({ privateDraft: null }),
    }),
    room({
      unavailableSupport: ["perspective_exchange"],
      perspectiveExchange: exchange({ privateDraft: null }),
    }),
    room({ perspectiveExchange: null }),
  ])(
    "does not inject private text into a reduced or unavailable projection",
    (next) => {
      expect(preserveExchangeDraft(room(), next, actor, true)).toBe(next);
    },
  );

  it("rejects a same-scope regression without current authority or with a different next actor", () => {
    const next = room({
      perspectiveExchange: exchange({ privateDraft: oldDraft }),
    });
    expect(preserveExchangeDraft(room(), next, actor, false)).toBeNull();
    const otherActor = room({
      participants: [
        {
          id: "other-actor",
          isCurrentUser: true,
        } as RoomReadModel["participants"][number],
      ],
      perspectiveExchange: exchange({ privateDraft: oldDraft }),
    });
    expect(preserveExchangeDraft(room(), otherActor, actor, true)).toBeNull();
  });

  it("does not replace equal/newer drafts or carry another actor's private draft", () => {
    const equal = room();
    expect(preserveExchangeDraft(room(), equal, actor, true)).toBe(equal);
    const next = room({
      perspectiveExchange: exchange({
        currentTurnUserId: "other-actor",
        privateDraft: null,
      }),
    });
    expect(preserveExchangeDraft(room(), next, "other-actor", true)).toBe(next);
  });
});
