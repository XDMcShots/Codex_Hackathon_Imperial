import type { RelationshipOverview } from "@/shared/contracts/relationship";

export type HomeRelationshipAction = Readonly<{
  label: string;
  href: "/relationship" | "/home";
  style: "button" | "link";
}>;

export type HomeNextStep = Readonly<{
  title: string;
  actionLabel: string;
  href: string;
}>;

// UX-010D: each situation is one title, one sentence that does not repeat it,
// and at most one action.
export type HomeRelationshipSummary = Readonly<{
  state:
    | "linked"
    | "needs_you"
    | "waiting"
    | "paused"
    | "not_linked"
    | "unlinked"
    | "unavailable";
  name: string | null;
  status: string | null;
  note: string | null;
  action: HomeRelationshipAction | null;
  nextStep: HomeNextStep | null;
  canStartRoom: boolean;
}>;

const viewRelationship: HomeRelationshipAction = {
  label: "View relationship",
  href: "/relationship",
  style: "link",
};

const nothingSharedYet = "Nothing is shared until you both confirm.";

// Presentation only: maps the existing relationship read model to what Home
// says about whose turn it is. It grants or hides no relationship action.
export function homeRelationshipSummary(
  relationship: RelationshipOverview | null,
  principalId: string,
  sharedUnavailable: boolean,
): HomeRelationshipSummary {
  if (sharedUnavailable) {
    return {
      state: "unavailable",
      name: null,
      status: null,
      note: "Shared conversations couldn't load right now.",
      action: { label: "Try again", href: "/home", style: "link" },
      nextStep: null,
      canStartRoom: false,
    };
  }

  const lifecycle = relationship?.lifecycle;
  if (lifecycle?.status === "linked") {
    return {
      state: "linked",
      name: lifecycle.otherParticipant.displayName,
      status: "Linked",
      note: null,
      action: null,
      nextStep: null,
      canStartRoom: true,
    };
  }
  if (lifecycle?.status === "paused") {
    return {
      state: "paused",
      name: lifecycle.otherParticipant.displayName,
      status: "Shared activity paused",
      note: "A new Room can't start until it resumes.",
      action: viewRelationship,
      nextStep: null,
      canStartRoom: false,
    };
  }
  const proposal = relationship?.proposal;
  if (proposal) {
    const isInitiator = proposal.initiator.id === principalId;
    const other = isInitiator ? proposal.invitee : proposal.initiator;
    const needsThisPerson =
      proposal.currentActorDecision === null &&
      proposal.availableActions.includes("accept");
    if (needsThisPerson) {
      // The hero carries Review request, so the column adds no action.
      return {
        state: "needs_you",
        name: other.displayName,
        status: "Your confirmation is needed",
        note: nothingSharedYet,
        action: null,
        nextStep: {
          title: isInitiator
            ? `Confirm your request to connect with ${other.displayName}.`
            : `${other.displayName} asked to connect with you.`,
          actionLabel: "Review request",
          href: "/relationship",
        },
        canStartRoom: false,
      };
    }
    return {
      state: "waiting",
      name: other.displayName,
      status: `Waiting for ${other.displayName} to confirm`,
      note: nothingSharedYet,
      action: { label: "View request", href: "/relationship", style: "link" },
      nextStep: null,
      canStartRoom: false,
    };
  }

  if (lifecycle?.status === "unlinked") {
    // An ended link does not keep the former partner's name on Home.
    return {
      state: "unlinked",
      name: null,
      status: "No longer linked",
      note: "Link again to start a shared Room.",
      action: viewRelationship,
      nextStep: null,
      canStartRoom: false,
    };
  }

  return {
    state: "not_linked",
    name: null,
    status: "Not linked yet",
    note: "Linking lets you invite your partner into a shared Room. Your private conversations stay private.",
    action: {
      label: "Connect with your partner",
      href: "/relationship",
      style: "button",
    },
    nextStep: null,
    canStartRoom: false,
  };
}
