import { describe, expect, it } from "vitest";

import { homeHero } from "@/features/home/home-layout";
import type { HomeRelationshipSummary } from "@/features/home/home-overview";
import type { InvitationNotificationReadModel } from "@/shared/contracts/invitation";
import type { RepairPlanHubPlanningItem } from "@/shared/contracts/repair-plan-hub";

const linked: HomeRelationshipSummary = {
  state: "linked",
  name: "Daniel",
  status: "Linked",
  note: null,
  action: null,
  nextStep: null,
  canStartRoom: true,
};

const invitation = {
  id: "a",
  targetId: "invite-a",
  createdAt: "2026-10-25T08:00:00.000Z",
} as InvitationNotificationReadModel;

describe("[EMO-TASK-UX-010][O4] hero private-first draft", () => {
  it("offers a draft that names the inviter, never the topic, for a Room invitation", () => {
    const hero = homeHero({
      relationship: linked,
      invitations: [invitation],
      planning: [],
    });
    expect(hero?.privateFirstDraft).toBe(
      "Help me think about Daniel's Room invitation.",
    );
  });

  it("falls back to a nameless draft without a linked name", () => {
    const hero = homeHero({
      relationship: { ...linked, name: null },
      invitations: [invitation],
      planning: [],
    });
    expect(hero?.privateFirstDraft).toBe(
      "Help me think about this Room invitation.",
    );
  });

  it("keeps one action for relationship requests and Repair", () => {
    const request = homeHero({
      relationship: {
        ...linked,
        nextStep: {
          title: "Daniel asked to connect with you.",
          actionLabel: "Review request",
          href: "/relationship",
        },
      },
      invitations: [],
      planning: [],
    });
    const repair = homeHero({
      relationship: linked,
      invitations: [],
      planning: [
        {
          roundId: "r1",
          candidateTitle: null,
          statusLabel: "Your private choice is open",
          primaryActionLabel: "Choose privately",
          planHref: "/cases/c/repair-plan",
        } as unknown as RepairPlanHubPlanningItem,
      ],
    });
    expect(request?.privateFirstDraft).toBeNull();
    expect(repair?.privateFirstDraft).toBeNull();
  });
});
