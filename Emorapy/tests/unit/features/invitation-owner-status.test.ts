import { describe, expect, it } from "vitest";

import { invitationOwnerStatus } from "@/features/invitation/invitation-owner-status";
import type { InvitationOwnerReadModel } from "@/shared/contracts/invitation";

function invitation(
  overrides: Partial<InvitationOwnerReadModel> = {},
): InvitationOwnerReadModel {
  return {
    id: "invitation-1",
    caseId: "case-1",
    version: 1,
    status: "sent",
    neutralTopic: "A plan that changed",
    recipient: { displayName: "Daniel" },
    expiresAt: "2026-10-30T21:00:00.000Z",
    processCopyVersion: "invitation-process-v1",
    privacyCopyVersion: "invitation-privacy-v1",
    deliveryStatus: "sent",
    reminderStatus: "not_sent",
    relationshipStatus: "linked",
    availableActions: [],
    ...overrides,
  };
}

describe("[EMO-TASK-UX-009][IV-01][IV-02] invitation owner status", () => {
  it("describes a waiting invitation without raw state values", () => {
    expect(invitationOwnerStatus(invitation())).toEqual({
      heading: "Invitation sent.",
      status: "Waiting for Daniel to respond",
      delivery: "Visible in Daniel's EMORAPY",
      relationship: null,
      reminder: null,
      showExpiry: true,
      openRoom: false,
    });
  });

  it("turns a joined invitation into a path to the Room", () => {
    expect(
      invitationOwnerStatus(
        invitation({ status: "joined", deliveryStatus: "expired" }),
      ),
    ).toEqual({
      heading: "Daniel joined the Room.",
      status: "Daniel joined",
      delivery: null,
      relationship: null,
      reminder: null,
      showExpiry: false,
      openRoom: true,
    });
  });

  it.each([
    ["declined", "Daniel declined this invitation.", "Declined"],
    ["expired", "This invitation expired.", "Expired"],
    ["withdrawn", "You withdrew this invitation.", "Withdrawn"],
  ] as const)("closes a %s invitation truthfully", (status, heading, label) => {
    const view = invitationOwnerStatus(
      invitation({ status, deliveryStatus: "expired" }),
    );
    expect(view.heading).toBe(heading);
    expect(view.status).toBe(label);
    expect(view.delivery).toBeNull();
    expect(view.showExpiry).toBe(false);
    expect(view.openRoom).toBe(false);
  });

  it("names a paused relationship and keeps invitation history wording", () => {
    const view = invitationOwnerStatus(
      invitation({ relationshipStatus: "paused" }),
    );
    expect(view.heading).toBe("Invitation history is available.");
    expect(view.relationship).toBe("Shared activity paused");
  });

  it("explains delivery and reminder states in plain words", () => {
    const view = invitationOwnerStatus(
      invitation({
        deliveryStatus: "failed_retryable",
        reminderStatus: "sent",
      }),
    );
    expect(view.delivery).toBe("Delivery delayed; it will be retried");
    expect(view.reminder).toBe("One reminder sent");
  });

  it("never exposes an underscore or lower-case enum value", () => {
    const values = (
      ["sent", "joined", "declined", "expired", "withdrawn"] as const
    ).flatMap((status) =>
      (
        [
          "pending",
          "sent",
          "failed_retryable",
          "failed_final",
          "suppressed",
          "expired",
        ] as const
      ).flatMap((deliveryStatus) =>
        (
          ["pending", "sent", "failed_retryable", "suppressed"] as const
        ).flatMap((reminderStatus) =>
          Object.values(
            invitationOwnerStatus(
              invitation({ status, deliveryStatus, reminderStatus }),
            ),
          ),
        ),
      ),
    );
    for (const value of values) {
      if (typeof value !== "string") continue;
      expect(value).not.toMatch(/_/);
      expect(value).not.toMatch(
        /^(sent|joined|declined|expired|withdrawn|linked|paused)$/,
      );
    }
  });
});
