import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));

import { InvitationResponse } from "@/features/invitation/invitation-response";
import { relationshipProposalHeading } from "@/features/relationship/relationship-copy";
import type { InvitationRecipientReadModel } from "@/shared/contracts/invitation";
import type { RelationshipProposalReadModel } from "@/shared/contracts/relationship";

const sent: InvitationRecipientReadModel = {
  id: "invitation",
  caseId: "case",
  version: 1,
  status: "sent",
  neutralTopic: "A plan that changed",
  inviter: { displayName: "Maya" },
  expiresAt: "2099-01-01T00:00:00.000Z",
  processCopyVersion: "invitation-process-v1",
  privacyCopyVersion: "invitation-privacy-v1",
  relationshipStatus: "linked",
  availableActions: ["join", "decline"],
  initialRoomMode: "mention",
};

function render(initial: InvitationRecipientReadModel) {
  return renderToStaticMarkup(createElement(InvitationResponse, { initial }));
}

describe("[EMO-TASK-UX-009][IN-02][IN-04][IN-06] invitee review", () => {
  it("keeps every disclosure and puts each choice's meaning beside it", () => {
    const html = render(sent);
    expect(html).toContain("Maya invited you to talk in a shared Room.");
    expect(html).toContain(
      "Looking at this page does not join the Room or approve anything.",
    );
    expect(html).toContain(
      "Approves this Room&#x27;s starting setting: either of you can ask Emorapy by writing @Emorapy.",
    );
    expect(html).toContain("Starts without Emorapy replies.");
    expect(html).toContain(
      "Neither choice shares anything private or approves later changes.",
    );
    expect(html).toContain("Decline without a reason");
    expect(html).not.toMatch(
      /repair process|Return home|No participation decision/,
    );
  });

  it("[IN-07] leads with Open Room once joined", () => {
    const html = render({ ...sent, status: "joined", availableActions: [] });
    expect(html).toContain("You joined the Room.");
    expect(html).toContain(">Open Room<");
    expect(html).not.toContain("Looking at this page");
    expect(html).not.toContain("Expires");
  });

  it("[EMO-ACTIVE-042] keeps the full disclosure on history that can no longer be joined", () => {
    const html = render({ ...sent, status: "expired", availableActions: [] });
    expect(html).toContain(
      "Looking at this page does not join the Room or approve anything. Choosing Join with Emorapy on request approves this Room&#x27;s starting setting: either of you can ask Emorapy by writing @Emorapy. Choosing Join, just the two of us starts without Emorapy replies. Neither choice shares anything private or approves later changes, and you can decline without giving a reason.",
    );
    expect(html).not.toMatch(/<button/);
  });

  it("keeps legacy participation-only and paused-history leads", () => {
    expect(render({ ...sent, initialRoomMode: undefined })).toContain(
      "Reviewing this page does not join the case or approve any private sharing.",
    );
    expect(
      render({ ...sent, relationshipStatus: "paused", availableActions: [] }),
    ).toContain(
      "Reviewing this history does not resume shared activity or change participation.",
    );
  });
});

const maya = { id: "maya", displayName: "Maya", avatarKey: "m" };
const daniel = { id: "daniel", displayName: "Daniel", avatarKey: "d" };
const proposal: RelationshipProposalReadModel = {
  id: "p",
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
};

describe("[EMO-TASK-UX-009][RL-08] relationship heading by turn", () => {
  it("tells the invited person who wants to connect", () => {
    expect(relationshipProposalHeading(proposal, "daniel", maya)).toBe(
      "Maya wants to connect.",
    );
  });
  it("asks the inviter to confirm their own request", () => {
    expect(relationshipProposalHeading(proposal, "maya", daniel)).toBe(
      "Confirm your request to connect with Daniel.",
    );
  });
  it("says who is waiting once this person confirmed", () => {
    expect(
      relationshipProposalHeading(
        { ...proposal, currentActorDecision: "accept", availableActions: [] },
        "maya",
        daniel,
      ),
    ).toBe("Waiting for Daniel to confirm.");
  });
  it("does not say the other participant is still pending after confirmation", () => {
    expect(
      relationshipProposalHeading(
        {
          ...proposal,
          status: "confirmed",
          acceptanceCount: 2,
          currentActorDecision: "accept",
          availableActions: [],
        },
        "daniel",
        maya,
      ),
    ).toBe("Your confirmations are recorded.");
  });
  it("invites when there is no request yet", () => {
    expect(relationshipProposalHeading(null, "maya", daniel)).toBe(
      "Invite Daniel to connect.",
    );
  });
});
