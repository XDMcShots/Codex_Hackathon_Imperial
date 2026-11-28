import { describe, expect, it } from "vitest";

import {
  homeAgreement,
  homeGreeting,
  homeHero,
  homePrivateRows,
  homeSharedRows,
} from "@/features/home/home-layout";
import type { HomeRelationshipSummary } from "@/features/home/home-overview";
import type { ConversationIndexItem } from "@/shared/contracts/conversation-index";
import type { InvitationNotificationReadModel } from "@/shared/contracts/invitation";
import type {
  RepairPlanHubCurrentPlanItem,
  RepairPlanHubPlanningItem,
} from "@/shared/contracts/repair-plan-hub";

const linked: HomeRelationshipSummary = {
  state: "linked",
  name: "Daniel",
  status: "Linked",
  note: null,
  action: null,
  nextStep: null,
  canStartRoom: true,
};

const invitation = (id: string, createdAt: string) =>
  ({
    id,
    targetId: `invite-${id}`,
    createdAt,
  }) as InvitationNotificationReadModel;

const planning = (roundId: string) =>
  ({
    roundId,
    candidateTitle: null,
    statusLabel: "Your private choice is open",
    primaryActionLabel: "Choose privately",
    planHref: `/cases/case-${roundId}/repair-plan`,
  }) as unknown as RepairPlanHubPlanningItem;

const item = (
  kind: ConversationIndexItem["kind"],
  title: string,
  extra: Partial<ConversationIndexItem> = {},
) =>
  ({
    key: `${kind}:${title}`,
    id: title,
    scope: kind === "shared_room" ? "shared" : "private",
    kind,
    title,
    audience: "",
    status: "",
    updatedAt: "2026-10-25T10:00:00.000Z",
    archived: false,
    href:
      kind === "shared_room" ? `/rooms/${title}` : `/private?thread=${title}`,
    ...extra,
  }) as ConversationIndexItem;

describe("[EMO-TASK-UX-010] Home greeting", () => {
  it("follows the viewer's time of day", () => {
    expect(homeGreeting(5)).toBe("Good morning");
    expect(homeGreeting(11)).toBe("Good morning");
    expect(homeGreeting(12)).toBe("Good afternoon");
    expect(homeGreeting(17)).toBe("Good afternoon");
    expect(homeGreeting(18)).toBe("Good evening");
    expect(homeGreeting(2)).toBe("Good evening");
  });
});

describe("[EMO-TASK-UX-010][H-15] Home hero", () => {
  it("puts a relationship request first", () => {
    const hero = homeHero({
      relationship: {
        ...linked,
        nextStep: {
          title: "Daniel asked to connect with you.",
          actionLabel: "Review request",
          href: "/relationship",
        },
      },
      invitations: [invitation("a", "2026-10-25T08:00:00.000Z")],
      planning: [planning("r1")],
    });
    expect(hero?.kind).toBe("relationship_request");
    expect(hero?.action).toEqual({
      label: "Review request",
      href: "/relationship",
    });
  });

  it("then names the newest Room invitation from the linked partner, without a topic", () => {
    const hero = homeHero({
      relationship: linked,
      invitations: [
        invitation("old", "2026-10-24T08:00:00.000Z"),
        invitation("new", "2026-10-25T08:00:00.000Z"),
      ],
      planning: [planning("r1")],
    });
    expect(hero).toMatchObject({
      kind: "room_invitation",
      meta: "From Daniel",
      title: "Daniel invited you to a Room",
      action: { label: "Open invitation", href: "/invites/invite-new" },
    });
    expect(hero?.body).toContain("Nothing from your private space is shared");
  });

  it("then offers the first Repair planning item, and nothing when nothing waits", () => {
    const hero = homeHero({
      relationship: linked,
      invitations: [],
      planning: [planning("r1"), planning("r2")],
    });
    expect(hero).toMatchObject({
      kind: "repair",
      meta: "Repair, with Daniel",
      title: "Choose a shared next step",
      action: { label: "Choose privately", href: "/cases/case-r1/repair-plan" },
      roundId: "r1",
    });
    expect(
      homeHero({ relationship: linked, invitations: [], planning: [] }),
    ).toBeNull();
  });
});

describe("[EMO-TASK-UX-010] Home columns", () => {
  it("lists up to three private items in plain words", () => {
    const rows = homePrivateRows([
      item("private_thread", "t1"),
      item("shared_room", "room-1"),
      item("preparation", "prep", {
        href: "/cases/case-1/prepare",
        caseSummary: { neutralTopic: "A plan that changed" },
      } as unknown as Partial<ConversationIndexItem>),
      item("private_thread", "t2"),
      item("private_thread", "t3"),
    ]);
    expect(rows).toHaveLength(3);
    expect(rows[0]).toMatchObject({
      title: "Private conversation",
      subtitle: "With your companion",
    });
    expect(rows[1]).toMatchObject({
      title: "Getting ready for a Room",
      subtitle: "A plan that changed",
    });
  });

  it("lists Repair turns first, skips the hero's item, then shared Rooms", () => {
    const rows = homeSharedRows({
      planning: [planning("r1"), planning("r2")],
      items: [item("private_thread", "t1"), item("shared_room", "room-1")],
      heroRoundId: "r1",
    });
    expect(rows.map((row) => row.title)).toEqual([
      "Choose a shared next step",
      "room-1",
    ]);
    expect(rows[0]).toMatchObject({ badge: "Your turn", subtitle: "Repair" });
    expect(rows[1]?.subtitle).toBe("Shared Room");
  });

  it("shows the newest active plan as the agreement", () => {
    const plans = [
      { state: "paused_read_only", candidateTitle: "Paused" },
      {
        state: "active",
        candidateTitle: "Pause for 20 minutes",
        planHref: "/cases/c/repair-plan",
      },
    ] as unknown as RepairPlanHubCurrentPlanItem[];
    expect(homeAgreement(plans)).toEqual({
      title: "Pause for 20 minutes",
      href: "/cases/c/repair-plan",
    });
    expect(homeAgreement([])).toBeNull();
  });
});
