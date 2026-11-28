import type {
  InvitationDeliveryStatus,
  InvitationOwnerReadModel,
} from "@/shared/contracts/invitation";

export type InvitationOwnerStatusView = Readonly<{
  heading: string;
  status: string;
  delivery: string | null;
  relationship: string | null;
  reminder: string | null;
  showExpiry: boolean;
  openRoom: boolean;
}>;

function deliveryLabel(
  deliveryStatus: InvitationDeliveryStatus,
  recipient: string,
) {
  switch (deliveryStatus) {
    case "sent":
      return `Visible in ${recipient}'s EMORAPY`;
    case "pending":
      return "Being delivered";
    case "failed_retryable":
      return "Delivery delayed; it will be retried";
    case "failed_final":
      return "Could not be delivered";
    case "suppressed":
      return "Not delivered while shared activity is paused";
    case "expired":
      return "No longer visible";
  }
}

const reminderLabels: Record<
  InvitationOwnerReadModel["reminderStatus"],
  string | null
> = {
  not_sent: null,
  pending: "Reminder being sent",
  sent: "One reminder sent",
  failed_retryable: "Reminder delayed; it will be retried",
  suppressed: "Reminder not sent",
};

// Owner-facing invitation status in plain words. Stored state values never
// reach the page; each row appears only when it still informs a decision.
export function invitationOwnerStatus(
  invitation: InvitationOwnerReadModel,
): InvitationOwnerStatusView {
  const recipient = invitation.recipient.displayName;
  const paused = invitation.relationshipStatus === "paused";
  const waiting = invitation.status === "sent";
  const outcome = {
    sent: {
      heading: "Invitation sent.",
      status: `Waiting for ${recipient} to respond`,
    },
    joined: {
      heading: `${recipient} joined the Room.`,
      status: `${recipient} joined`,
    },
    declined: {
      heading: `${recipient} declined this invitation.`,
      status: "Declined",
    },
    expired: { heading: "This invitation expired.", status: "Expired" },
    withdrawn: {
      heading: "You withdrew this invitation.",
      status: "Withdrawn",
    },
  }[invitation.status];

  return {
    heading: paused ? "Invitation history is available." : outcome.heading,
    status: outcome.status,
    delivery: waiting
      ? deliveryLabel(invitation.deliveryStatus, recipient)
      : null,
    relationship: paused ? "Shared activity paused" : null,
    reminder: waiting ? reminderLabels[invitation.reminderStatus] : null,
    showExpiry: waiting,
    openRoom: invitation.status === "joined" && !paused,
  };
}
