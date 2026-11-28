import type {
  RelationshipParticipantSummary,
  RelationshipProposalReadModel,
} from "@/shared/contracts/relationship";

// Says whose turn it is on an open connection request; grants no action.
export function relationshipProposalHeading(
  proposal: RelationshipProposalReadModel | null,
  currentUserId: string,
  other: RelationshipParticipantSummary,
) {
  if (!proposal) return `Invite ${other.displayName} to connect.`;
  if (proposal.status === "confirmed")
    return "Your confirmations are recorded.";
  if (proposal.status === "rejected") return "This request was declined.";
  const needsThisPerson =
    proposal.currentActorDecision === null &&
    proposal.availableActions.includes("accept");
  if (!needsThisPerson) return `Waiting for ${other.displayName} to confirm.`;
  return proposal.initiator.id === currentUserId
    ? `Confirm your request to connect with ${other.displayName}.`
    : `${other.displayName} wants to connect.`;
}
