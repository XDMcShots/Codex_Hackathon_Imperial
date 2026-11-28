import { describe, expect, it } from "vitest";

import { selectSharedLongHistoryExactEligibleSet } from "@/server/domain/room/shared-long-history-exact-selection-policy";

type Message = Readonly<{
  messageId: string;
  messageSequence: number;
  authorUserId: string;
  exactText: string;
}>;

const messages: readonly Message[] = [
  {
    messageId: "slot-1-root",
    messageSequence: 1,
    authorUserId: "participant-1",
    exactText: "Slot one root.",
  },
  {
    messageId: "slot-2-root",
    messageSequence: 2,
    authorUserId: "participant-2",
    exactText: "Slot two root.",
  },
  {
    messageId: "slot-1-optional",
    messageSequence: 3,
    authorUserId: "participant-1",
    exactText: "Slot one optional.",
  },
  {
    messageId: "current",
    messageSequence: 4,
    authorUserId: "participant-2",
    exactText: "Current trigger.",
  },
];

const participantSlots = new Map([
  ["participant-1", "participant_slot_1" as const],
  ["participant-2", "participant_slot_2" as const],
]);

function fail(currentState: string): never {
  throw new Error(currentState);
}

describe("Shared exact long-history selection policy", () => {
  it("closes required roots transitively before optional allocation", () => {
    const result = selectSharedLongHistoryExactEligibleSet({
      eligibleMessages: messages,
      dependenciesByMessageId: new Map([
        ["current", [{ dependencyMessageId: "slot-1-optional" }]],
        ["slot-1-optional", [{ dependencyMessageId: "slot-1-root" }]],
      ]),
      participantSlots,
      currentMessageId: "current",
      requiredMessageIds: [],
      deny: fail,
    });

    expect(result.selectedMessages.map((message) => message.messageId)).toEqual(
      ["slot-1-root", "slot-2-root", "slot-1-optional", "current"],
    );
    expect(result.optionalSelectedIds).toEqual(new Set(["slot-2-root"]));
  });

  it("does not pull an unselected cross-slot dependency through optional quota", () => {
    const result = selectSharedLongHistoryExactEligibleSet({
      eligibleMessages: messages,
      dependenciesByMessageId: new Map([
        ["slot-1-optional", [{ dependencyMessageId: "slot-2-root" }]],
      ]),
      participantSlots,
      currentMessageId: "current",
      requiredMessageIds: [],
      deny: fail,
    });

    expect(result.optionalSelectedIds.has("slot-1-optional")).toBe(false);
    expect(result.optionalSelectedIds.has("slot-2-root")).toBe(true);
  });

  it("fails dependency cycles closed before budget", () => {
    expect(() =>
      selectSharedLongHistoryExactEligibleSet({
        eligibleMessages: messages,
        dependenciesByMessageId: new Map([
          ["slot-1-root", [{ dependencyMessageId: "current" }]],
          ["current", [{ dependencyMessageId: "slot-1-root" }]],
        ]),
        participantSlots,
        currentMessageId: "current",
        requiredMessageIds: [],
        deny: fail,
      }),
    ).toThrow("shared_exact_dependency_cycle");
  });
});
