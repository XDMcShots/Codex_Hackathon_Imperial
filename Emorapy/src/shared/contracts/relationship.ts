export type RelationshipProposalDecision = "accept" | "decline";

export type RelationshipParticipantSummary = Readonly<{
  id: string;
  displayName: string;
  avatarKey: string;
}>;

export type RelationshipProposalReadModel = Readonly<{
  id: string;
  version: number;
  status:
    | "proposed"
    | "accepted_by_one"
    | "confirmed"
    | "rejected"
    | "expired"
    | "superseded";
  neutralLabel: string;
  expiresAt: string;
  initiator: RelationshipParticipantSummary;
  invitee: RelationshipParticipantSummary;
  currentActorDecision: RelationshipProposalDecision | null;
  acceptanceCount: number;
  relationshipId: string | null;
  availableActions: readonly (
    "accept" | "decline" | "edit" | "open_relationship"
  )[];
}>;

export type RelationshipCandidate = RelationshipParticipantSummary;

export type RelationshipLifecycleStatus = "linked" | "paused" | "unlinked";

export type RelationshipResumeProposalReadModel = Readonly<{
  id: string;
  version: number;
  relationshipVersion: number;
  status:
    | "proposed"
    | "accepted_by_one"
    | "confirmed"
    | "rejected"
    | "expired"
    | "withdrawn"
    | "superseded";
  effectCopy: string;
  expiresAt: string;
  currentActorDecision: RelationshipProposalDecision | null;
  acceptanceCount: number;
}>;

export type RelationshipLifecycleAction =
  | "pause"
  | "create_resume_proposal"
  | "accept_resume"
  | "decline_resume"
  | "withdraw_resume"
  | "unlink";

export type RelationshipLifecycleReadModel = Readonly<{
  id: string;
  version: number;
  status: RelationshipLifecycleStatus;
  otherParticipant: RelationshipParticipantSummary;
  pausedAt: string | null;
  unlinkedAt: string | null;
  resumeProposal: RelationshipResumeProposalReadModel | null;
  availableActions: readonly RelationshipLifecycleAction[];
}>;

export type RelationshipOverview = Readonly<{
  proposal: RelationshipProposalReadModel | null;
  candidate: RelationshipCandidate | null;
  lifecycle: RelationshipLifecycleReadModel | null;
}>;
