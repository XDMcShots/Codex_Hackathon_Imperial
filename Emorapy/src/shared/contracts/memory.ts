export const privateLearningEffect = {
  proposedTarget: "private_profile",
  audience: "self",
  purpose: "future_private_support",
  scope: "private_profile",
  duration: "until_owner_withdraws",
  expectedEffect: "May inform future owner-private reflections after approval.",
} as const;

export const privateMemoryClaimTypes = [
  "observation",
  "interpretation",
  "feeling",
  "need",
  "goal",
  "unknown",
] as const;

// One current human message always occupies the first model-request source.
export const privateReflectionMemoryLimit = 31;

export type PrivateMemoryClaimType = (typeof privateMemoryClaimTypes)[number];

export type PrivateLearningReadModel = Readonly<{
  caseId: string;
  sourceOutcomeId: string | null;
  sourceOutcomeVersion: number;
  eligibility: "unavailable" | "eligible" | "learning_route_unavailable";
  proposal: Readonly<{
    id: string;
    version: number;
    status: "draft" | "approved" | "rejected" | "invalidated";
    exactText: string;
    claimType: PrivateMemoryClaimType;
    sourceOutcomeVersion: number;
    effect: typeof privateLearningEffect;
    authorType: "private_ai" | "owner";
    createdAt: string;
  }> | null;
  memory: Readonly<{
    id: string;
    version: number;
    status: "active" | "withdrawn" | "invalidated";
    exactText: string;
    claimType: PrivateMemoryClaimType;
    sourceOutcomeVersion: number;
    effect: typeof privateLearningEffect;
    updatedAt: string;
  }> | null;
  latestRun: Readonly<{
    id: string;
    status: "validated" | "withheld";
    failureKind: string | null;
    retryable: boolean;
  }> | null;
  privacyBoundary: string;
  availableActions: readonly (
    | "generate_proposal"
    | "edit_proposal"
    | "approve_proposal"
    | "reject_proposal"
    | "withdraw_memory"
  )[];
}>;

export type PrivateMemoryCompilerItem = Readonly<{
  id: string;
  version: number;
  exactText: string;
  claimType: PrivateMemoryClaimType;
  purpose: typeof privateLearningEffect.purpose;
}>;

export const sharedMemoryTargets = [
  "case_limited_perspective",
  "durable_shared_perspective",
  "durable_shared_fact",
  "durable_shared_agreement",
] as const;

export const sharedMemoryAuthorities = [
  "shared_perspective",
  "shared_dispute",
  "shared_fact",
  "shared_agreement",
] as const;

export const sharedMemoryContextLimit = 8;

export type SharedMemoryTarget = (typeof sharedMemoryTargets)[number];
export type SharedMemoryAuthority = (typeof sharedMemoryAuthorities)[number];

export type SharedMemoryEffect = Readonly<{
  audience: "case_participants" | "relationship_participants";
  purpose: "repair_conversation" | "future_relationship_support";
  scope: "current_case" | "current_relationship";
  duration: "30_days_or_case_end" | "90_days";
  expectedEffect: string;
  reviewAt: string | null;
  expiresAt: string;
}>;

export type SharedMemoryProposalStatus =
  | "draft"
  | "awaiting_partner"
  | "active"
  | "rejected"
  | "invalidated"
  | "correction_pending";

export type SharedMemoryItemStatus =
  "active" | "correction_pending" | "withdrawn" | "invalidated" | "expired";

export type SharedMemoryPrivateReadModel = Readonly<{
  caseId: string;
  source: Readonly<{
    privateProposalId: string;
    privateProposalVersion: number;
    sourceOutcomeVersion: number;
    exactText: string;
    claimType: PrivateMemoryClaimType;
  }> | null;
  proposal: Readonly<{
    id: string;
    version: number;
    status: SharedMemoryProposalStatus;
    correctionBlock?: "withdrawn" | "invalidated" | "unavailable" | undefined;
    decisionExpired: boolean;
    target: SharedMemoryTarget;
    exactText: string;
    claimType: "source_perspective" | "fact" | "agreement";
    effect: SharedMemoryEffect;
    sourceOutcomeVersion: number;
    createdAt: string;
  }> | null;
  availableActions: readonly (
    "create_proposal" | "edit_proposal" | "approve_proposal" | "reject_proposal"
  )[];
  privacyBoundary: string;
}>;

export type SharedMemoryPublicProposalReadModel = Readonly<{
  id: string;
  decisionToken?: string | undefined;
  projection?: "own_submitted_correction" | undefined;
  status: "awaiting_partner" | "active" | "correction_pending";
  decisionExpired: boolean;
  target: SharedMemoryTarget;
  sourceUserId: string;
  sourceDisplayName: string;
  exactText: string;
  claimType: "source_perspective" | "fact" | "agreement";
  effect: SharedMemoryEffect;
  requiredDecision: "acknowledge_or_dispute" | "accept_or_decline";
  activeItem: Readonly<{ id: string; version: number }> | null;
  availableActions: readonly (
    "acknowledge" | "dispute" | "dispute_and_store" | "accept" | "decline"
  )[];
}>;

export type SharedMemoryItemReadModel = Readonly<{
  id: string;
  version: number;
  status: SharedMemoryItemStatus;
  target: SharedMemoryTarget;
  authority: SharedMemoryAuthority;
  sourceUserId: string;
  sourceDisplayName: string;
  exactText: string;
  claimType: "source_perspective" | "fact" | "agreement";
  effect: SharedMemoryEffect;
  acknowledgment: "pending" | "acknowledged" | "disputed" | "accepted";
  availableActions: readonly ("correct" | "withdraw")[];
  updatedAt: string;
}>;

export type SharedMemoryReadModel = Readonly<{
  caseId: string;
  relationshipId: string;
  proposals: readonly SharedMemoryPublicProposalReadModel[];
  items: readonly SharedMemoryItemReadModel[];
  boundary: string;
}>;

export type SharedMemoryActorReadModel = Readonly<{
  private: SharedMemoryPrivateReadModel;
  shared: SharedMemoryReadModel;
}>;

export type SharedMemoryCompilerItem = Readonly<{
  id: string;
  version: number;
  sourceUserId: string;
  exactText: string;
  claimType: "source_perspective" | "fact" | "agreement";
  authority: SharedMemoryAuthority;
  target: SharedMemoryTarget;
}>;
