export const capsuleClaimTypes = [
  "observation",
  "perspective",
  "feeling",
  "need",
  "boundary",
  "request",
  "constraint",
  "unknown",
] as const;

export type CapsuleClaimType = (typeof capsuleClaimTypes)[number];

export const currentCaseCapsuleEffect = {
  audience: "case_participants",
  purpose: "repair_conversation",
  scope: "current_case",
  duration: "until_case_closure",
  expectedEffect:
    "Makes this exact source-labeled perspective available to the current case after approval and later participation gates.",
} as const;

export type CapsuleSourceReadModel = Readonly<{
  id: string;
  version: number;
  itemType: string;
  content: string;
  uncertaintyLabel: "direct" | "tentative" | "unknown";
}>;

export type ContextCapsuleReadModel = Readonly<{
  id: string;
  version: number;
  displayOrder: number;
  exactText: string;
  claimType: CapsuleClaimType;
  audience: "case_participants";
  purpose: "repair_conversation";
  scope: "current_case";
  duration: "until_case_closure";
  expectedEffect: string;
  authorType: "private_ai" | "owner";
  sourceItemIds: readonly string[];
  decisionState:
    "proposed_for_share" | "source_approved" | "rejected" | "withdrawn";
  eligibleForFutureCaseUse: boolean;
  ineligibilityReasons: readonly (
    "not_approved" | "rejected" | "withdrawn" | "source_changed"
  )[];
  availableActions: readonly ("edit" | "approve" | "reject" | "withdraw")[];
}>;

export type ContextCapsuleRunReadModel = Readonly<{
  id: string;
  status: "validated" | "withheld";
  failureKind: string | null;
  retryable: boolean;
}>;

export type ContextCapsuleReviewReadModel = Readonly<{
  caseId: string;
  caseVersion: number;
  effect: typeof currentCaseCapsuleEffect;
  eligibleSources: readonly CapsuleSourceReadModel[];
  capsules: readonly ContextCapsuleReadModel[];
  eligibleCapsuleIds: readonly string[];
  latestRun: ContextCapsuleRunReadModel | null;
  availableActions: readonly (
    "generate_draft" | "write_without_ai" | "keep_all_private"
  )[];
}>;
