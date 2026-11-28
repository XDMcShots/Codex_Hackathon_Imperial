import { describe, expect, it } from "vitest";

import { homeRelationshipSummary } from "@/features/home/home-overview";
import type {
  RelationshipOverview,
  RelationshipProposalReadModel,
} from "@/shared/contracts/relationship";

const maya = { id: "maya", displayName: "Maya", avatarKey: "m" };
const daniel = { id: "daniel", displayName: "Daniel", avatarKey: "d" };

function proposal(
  overrides: Partial<RelationshipProposalReadModel> = {},
): RelationshipProposalReadModel {
  return {
    id: "proposal",
    version: 1,
    status: "proposed",
    neutralLabel: "Working through things together",
    expiresAt: "2099-01-01T00:00:00.000Z",
    initiator: maya,
    invitee: daniel,
    currentActorDecision: null,
    acceptanceCount: 0,
    relationshipId: null,
    availableActions: ["accept", "decline"],
    ...overrides,
  };
}

function overview(
  value: Partial<RelationshipOverview> = {},
): RelationshipOverview {
  return {
    proposal: null,
    lifecycle: null,
    candidate: null,
    ...value,
  } as RelationshipOverview;
}

describe("[EMO-TASK-UX-009][H-01][H-06][H-07] Home relationship summary", () => {
  it("prompts the invited person to review an incoming request", () => {
    const summary = homeRelationshipSummary(
      overview({ proposal: proposal() }),
      "daniel",
      false,
    );
    expect(summary.nextStep).toEqual({
      title: "Maya asked to connect with you.",
      actionLabel: "Review request",
      href: "/relationship",
    });
    expect(summary.status).toBe("Your confirmation is needed");
    expect(summary.canStartRoom).toBe(false);
  });

  it("asks the initiator to confirm their own request while it is open", () => {
    const summary = homeRelationshipSummary(
      overview({ proposal: proposal() }),
      "maya",
      false,
    );
    expect(summary.nextStep?.title).toBe(
      "Confirm your request to connect with Daniel.",
    );
  });

  it("says who is waiting once this person has confirmed", () => {
    const summary = homeRelationshipSummary(
      overview({
        proposal: proposal({
          status: "accepted_by_one",
          currentActorDecision: "accept",
          acceptanceCount: 1,
          availableActions: [],
        }),
      }),
      "maya",
      false,
    );
    expect(summary.nextStep).toBeNull();
    expect(summary.status).toBe("Waiting for Daniel to confirm");
    // UX-010D: one sentence and one action replace the room gate.
    expect(summary.note).toBe("Nothing is shared until you both confirm.");
    expect(summary.action).toEqual({
      label: "View request",
      href: "/relationship",
      style: "link",
    });
  });

  it("lets a linked person start a Room and names the partner", () => {
    const summary = homeRelationshipSummary(
      overview({
        lifecycle: {
          status: "linked",
          otherParticipant: daniel,
        } as RelationshipOverview["lifecycle"],
      }),
      "maya",
      false,
    );
    expect(summary).toMatchObject({
      name: "Daniel",
      status: "Linked",
      canStartRoom: true,
      note: null,
      action: null,
      nextStep: null,
    });
  });

  it("gives a person without a partner a clickable way to connect", () => {
    const summary = homeRelationshipSummary(overview(), "maya", false);
    expect(summary).toMatchObject({
      name: null,
      status: "Not linked yet",
      note: "Linking lets you invite your partner into a shared Room. Your private conversations stay private.",
      action: {
        label: "Connect with your partner",
        href: "/relationship",
        style: "button",
      },
    });
  });

  it("explains paused and ended links without implying the other person's reason", () => {
    for (const [status, label] of [
      ["paused", "Shared activity paused"],
      ["unlinked", "No longer linked"],
    ] as const) {
      const summary = homeRelationshipSummary(
        overview({
          lifecycle: {
            status,
            otherParticipant: daniel,
          } as RelationshipOverview["lifecycle"],
        }),
        "maya",
        false,
      );
      expect(summary.status).toBe(label);
      expect(summary.canStartRoom).toBe(false);
      expect(summary.action?.label).toBe("View relationship");
    }
  });

  it("prompts a new request even after an earlier link ended", () => {
    const summary = homeRelationshipSummary(
      overview({
        proposal: proposal(),
        lifecycle: {
          status: "unlinked",
          otherParticipant: maya,
        } as RelationshipOverview["lifecycle"],
      }),
      "daniel",
      false,
    );
    expect(summary.nextStep?.title).toBe("Maya asked to connect with you.");
  });

  it("[H-14] uses plain words when the relationship cannot be read", () => {
    const summary = homeRelationshipSummary(null, "maya", true);
    // UX-010D: the failure is one sentence, worded like the private column's.
    expect(summary.status).toBeNull();
    expect(summary.note).toBe("Shared conversations couldn't load right now.");
    expect(summary.action).toEqual({
      label: "Try again",
      href: "/home",
      style: "link",
    });
    expect(summary.nextStep).toBeNull();
  });
});

describe("[EMO-TASK-UX-010] Home shared column states", () => {
  const linkedAs = (status: "linked" | "paused" | "unlinked") =>
    overview({
      lifecycle: {
        status,
        otherParticipant: daniel,
      } as RelationshipOverview["lifecycle"],
    });

  it("gives each state one title, one sentence that does not repeat it, and at most one action", () => {
    const cases = [
      [linkedAs("linked"), "maya", "linked", "Linked", null, null],
      [
        overview({ proposal: proposal() }),
        "daniel",
        "needs_you",
        "Your confirmation is needed",
        "Nothing is shared until you both confirm.",
        null,
      ],
      [
        overview({
          proposal: proposal({
            status: "accepted_by_one",
            currentActorDecision: "accept",
            acceptanceCount: 1,
            availableActions: [],
          }),
        }),
        "maya",
        "waiting",
        "Waiting for Daniel to confirm",
        "Nothing is shared until you both confirm.",
        "View request",
      ],
      [
        linkedAs("paused"),
        "maya",
        "paused",
        "Shared activity paused",
        "A new Room can't start until it resumes.",
        "View relationship",
      ],
      [
        overview(),
        "maya",
        "not_linked",
        "Not linked yet",
        "Linking lets you invite your partner into a shared Room. Your private conversations stay private.",
        "Connect with your partner",
      ],
      [
        linkedAs("unlinked"),
        "maya",
        "unlinked",
        "No longer linked",
        "Link again to start a shared Room.",
        "View relationship",
      ],
    ] as const;
    for (const [read, principal, state, title, note, action] of cases) {
      const summary = homeRelationshipSummary(read, principal, false);
      expect(summary.state).toBe(state);
      expect(summary.status).toBe(title);
      expect(summary.note).toBe(note);
      expect(summary.action?.label ?? null).toBe(action);
      if (note) expect(note).not.toContain(title);
    }
  });

  it("never names a former partner", () => {
    const summary = homeRelationshipSummary(
      linkedAs("unlinked"),
      "maya",
      false,
    );
    expect(summary.name).toBeNull();
    expect(JSON.stringify(summary)).not.toContain("Daniel");
  });

  it("reports a failed shared read on its own", () => {
    expect(homeRelationshipSummary(null, "maya", true).state).toBe(
      "unavailable",
    );
  });
});
