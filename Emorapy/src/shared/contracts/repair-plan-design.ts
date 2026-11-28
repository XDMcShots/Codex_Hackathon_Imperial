import type {
  ActivityCandidateReadModel,
  ActivitySourceBasisReadModel,
} from "@/shared/contracts/room";
import type {
  RepairPlanFitDisposition,
  RepairPlanSessionFit,
} from "@/shared/contracts/repair-plan-contextual-selection";

export const repairPlanDesignSessionStates = [
  "repair_fit_open",
  "ballot_open",
  "overlap_resolved",
  "refinement_requested",
  "draft_open",
  "awaiting_bilateral_confirmation",
  "activated",
  "continued_without_plan",
  "expired",
  "invalidated",
] as const;

export type RepairPlanDesignSessionState =
  (typeof repairPlanDesignSessionStates)[number];

export type RepairPlanDesignBallotReadModel = Readonly<{
  version: number;
  preferredCandidateId: string;
  openToCandidateId: string | null;
  submittedAt: string;
}>;

export type RepairPlanDesignFitReadModel = Readonly<{
  version: number;
  disposition: RepairPlanFitDisposition["disposition"];
  fit: RepairPlanSessionFit | null;
  publicEffectNoticeVersion: "repair_plan_fit_public_effect_notice_v1";
  authorizedAt: string;
}>;

export type RepairPlanDesignRefinementReadModel = Readonly<{
  version: number;
  candidateSetVersion: number;
  requestedAt: string;
}>;

export type RepairPlanDesignResolutionReadModel = Readonly<{
  kind: "overlap" | "no_overlap";
  candidateIds: readonly string[];
  resolvedAt: string;
}>;

export type RepairPlanDraftRole = Readonly<{
  participantUserId: string;
  action: string;
}>;

export type RepairPlanDraftContent = Readonly<{
  objective: string;
  actionSequence: readonly string[];
  voluntaryRoles: readonly RepairPlanDraftRole[];
  timeBand: string;
  locationMode: string;
  stopCondition: string;
  fallback: string;
  reviewCondition: string;
  evidenceLimitation: string;
}>;

export type RepairPlanDesignDraftReadModel = RepairPlanDraftContent &
  Readonly<{
    version: number;
    selectedCandidateId: string;
    actorConfirmed: boolean;
    createdAt: string;
  }>;

export type RepairPlanDesignActivatedPlanReadModel = Readonly<{
  id: string;
  version: number;
  status: "active" | "cancelled" | "superseded_for_replacement";
  origin: "legacy_activity_round" | "co_design_session";
  draftVersion: number | null;
  candidate: ActivityCandidateReadModel;
  draft: RepairPlanDraftContent | null;
  createdAt: string;
}>;

export type RepairPlanDesignSessionReadModel = Readonly<{
  id: string;
  version: number;
  state: RepairPlanDesignSessionState;
  candidateSetVersion: number | null;
  candidateSourceVersion:
    "activity_catalog_v1" | "repair_mechanism_registry_v1" | null;
  selectionRegistryVersion:
    "activity_catalog_v1" | "repair_mechanism_registry_v1" | null;
  selectionPolicyVersion:
    | "repair_plan_fixed_catalog_selection_v1"
    | "repair_plan_contextual_selection_v1"
    | null;
  selectionOutcome: "reviewed_general_set" | "contextual_candidate_set" | null;
  portfolioSlot: "initial" | "single_alternative" | null;
  sourceBasis: ActivitySourceBasisReadModel;
  candidates: readonly ActivityCandidateReadModel[];
  actorFit: RepairPlanDesignFitReadModel | null;
  actorBallot: RepairPlanDesignBallotReadModel | null;
  actorRefinement: RepairPlanDesignRefinementReadModel | null;
  resolution: RepairPlanDesignResolutionReadModel | null;
  draft: RepairPlanDesignDraftReadModel | null;
  activatedPlan: RepairPlanDesignActivatedPlanReadModel | null;
  createdAt: string;
  expiresAt: string;
  availableActions: readonly (
    | "set_repair_plan_fit"
    | "replace_repair_plan_fit"
    | "withdraw_repair_plan_fit"
    | "finalize_repair_plan_candidates"
    | "submit_repair_plan_ballot"
    | "replace_repair_plan_ballot"
    | "request_repair_plan_refinement"
    | "finalize_repair_plan_alternative"
    | "propose_repair_plan_draft"
    | "revise_repair_plan_draft"
    | "confirm_repair_plan_draft"
    | "continue_without_repair_plan"
  )[];
}>;

export type RepairPlanDesignHistoryReadModel = Readonly<{
  id: string;
  version: number;
  state: "activated" | "continued_without_plan" | "expired" | "invalidated";
  resolution: RepairPlanDesignResolutionReadModel | null;
  activatedPlanId: string | null;
  createdAt: string;
  resolvedAt: string;
}>;

export type RepairPlanDesignStartCommandContext = Readonly<{
  expectedRoomVersion: number;
  expectedCatalogVersion: "activity_catalog_v1";
  expectedLatestAgreementVersion: number;
  expectedActiveAgreementVersion: number | null;
  expectedUnresolvedId: string | null;
  expectedReplacedPlanId: string | null;
  expectedReplacedPlanVersion: number | null;
}>;

export type RepairPlanDesignReadModel = Readonly<{
  caseId: string;
  roomId: string;
  relationshipId: string;
  readiness:
    | "co_design_available"
    | "shared_source_not_ready"
    | "temporarily_unavailable";
  currentSession: RepairPlanDesignSessionReadModel | null;
  history: readonly RepairPlanDesignHistoryReadModel[];
  activePlan: RepairPlanDesignActivatedPlanReadModel | null;
  startContext: RepairPlanDesignStartCommandContext | null;
  roomHref: string;
}>;
