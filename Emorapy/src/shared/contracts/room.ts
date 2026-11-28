export const roomFacilitatorRequestKinds = [
  "direct_conversation",
  "selected_message_clarification",
] as const;

export type RoomFacilitatorRequestKind =
  (typeof roomFacilitatorRequestKinds)[number];

export type RoomParticipantReadModel = Readonly<{
  id: string;
  displayName: string;
  avatarKey: string;
  isCurrentUser: boolean;
}>;

export type RoomAiOperationAvailabilityReadModel =
  | Readonly<{ state: "available"; reason: null }>
  | Readonly<{
      state: "not_authorized";
      reason: "room_rules" | "context_required";
    }>
  | Readonly<{
      state: "not_available";
      reason: "execution_path_unavailable";
    }>;

export type DirectMentionRequestStatus =
  | "not_started"
  | "pending"
  | "withheld"
  | "delivery_unknown"
  | "published"
  | "unavailable";

export type RoomAiRequestStatusReadModel = Readonly<{
  roomId: string;
  caseId: string;
  roomVersion: number;
  statuses: readonly Readonly<{
    messageId: string;
    messageVersion: number;
    status: DirectMentionRequestStatus;
  }>[];
}>;

export type HumanRoomMessageReadModel = Readonly<{
  id: string;
  authorType: "human";
  authorUserId: string;
  authorDisplayName: string;
  authorAvatarKey: string;
  isCurrentUser: boolean;
  messageType: "human";
  facilitatorRequested: boolean;
  facilitatorRequestRecoverable?: boolean;
  facilitatorRequestStopped?: true;
  facilitatorRequestCheckAvailable?: true;
  facilitatorRequestHandledInBackground?: true;
  facilitatorRequestStatus?: DirectMentionRequestStatus;
  facilitatorRequestKind?: RoomFacilitatorRequestKind | null;
  text: string;
  status: "saved";
  version: number;
  createdAt: string;
  exactContextLinks?: readonly Readonly<{
    kind: "reply" | "correction" | "dispute" | "quote" | "referent";
    messageId: string;
    messageVersion: number;
    availability: "available" | "unavailable";
    authorDisplayName: string | null;
    text: string | null;
  }>[];
  selectedMessageClarification?: RoomAiOperationAvailabilityReadModel;
}>;

export type FacilitatorSourceReadModel = Readonly<{
  sourceId: string;
  sourceVersion: number;
  sourceUserId: string | null;
  sourceDisplayName: string;
  authority:
    | "shared_perspective"
    | "shared_human_message"
    | "shared_ai_message_context"
    | "shared_dispute"
    | "shared_fact"
    | "shared_agreement"
    | "shared_unknown";
  label: string;
  text: string;
  usedInResponse: boolean;
}>;

export type FacilitatorRoomMessageReadModel = Readonly<{
  id: string;
  authorType: "shared_facilitator";
  authorUserId: null;
  authorDisplayName: "Shared Facilitator";
  authorAvatarKey: "emorapy";
  isCurrentUser: false;
  messageType: "facilitator_intervention";
  text: string;
  status: "saved";
  version: number;
  createdAt: string;
  intervention: Readonly<{
    id: string;
    triggerId:
      | "explicit_mention"
      | "clarify_fact_perspective_boundary"
      | "offer_perspective_exchange";
    triggerLabel: string;
    charterRuleId:
      "direct_mention_v1" | "guide_trigger_v1" | "guide_selected_message_v1";
    charterVersion: number;
    charterMode: "mention" | "guide";
    timing:
      "direct_request" | "participant_request" | "conversational_boundary";
    requestedByDisplayName: string | null;
    outputType:
      | "reflection"
      | "clarification"
      | "neutral_question"
      | "wording_suggestion"
      | "boundary_reminder"
      | "conversation_reply";
    rationale: string;
    sources: readonly FacilitatorSourceReadModel[];
    contextBoundary: string;
    uncertainties: readonly string[];
    proposedSummary: Readonly<{
      sourceIds: readonly string[];
      text: string;
    }> | null;
    moduleOffer: Readonly<{
      moduleId: "perspective_exchange";
      purpose: string;
    }> | null;
  }>;
}>;

export type RoomMessageReadModel =
  HumanRoomMessageReadModel | FacilitatorRoomMessageReadModel;

export type RoomCharterMode = "listen" | "mention" | "guide";
export type RoomCharterTriggerId =
  "clarify_fact_perspective_boundary" | "offer_perspective_exchange";

export type RoomCharterDecisionReadModel = Readonly<{
  participantUserId: string;
  participantDisplayName: string;
  decision: "approve" | "reject";
  decidedAt: string;
}>;

export type RoomCharterReadModel = Readonly<{
  version: number;
  policyVersion: 1;
  mode: RoomCharterMode;
  triggers: readonly Readonly<{
    id: RoomCharterTriggerId;
    description: string;
  }>[];
  status: "effective" | "pending";
  resolutionKind:
    | "default"
    | "pending_bilateral"
    | "bilateral_approval"
    | "unilateral_reduction";
  proposerUserId: string;
  proposerDisplayName: string;
  decisions: readonly RoomCharterDecisionReadModel[];
  ordinaryAiOutputEnabled: false;
  outputAvailability:
    | "unavailable_until_shared_ai"
    | "shared_frame_only"
    | "shared_frame_and_direct_mention"
    | "shared_frame_direct_mention_and_guide";
  boundary: string;
  createdAt: string;
}>;

export type RoomTrustLedgerReadModel = Readonly<{
  schemaVersion: 1;
  aiAuthority: Readonly<{
    mode: RoomCharterMode;
    status: "effective";
    sourceLabel: string;
    ordinaryAiOutputEnabled: false;
    boundary: string;
  }>;
  context: Readonly<{
    status: "not_assembled" | "assembled_for_shared_frame" | "unavailable";
    continuousRoomHistory?: true;
    eligibleSharedSources: readonly Readonly<{
      key:
        | "shared_human_conversation"
        | "effective_room_charter"
        | "source_approved_context_capsules";
      label: string;
      ownership: string;
      scope: "This Room only";
      currentUse: string;
    }>[];
  }>;
  privateBoundary: Readonly<{
    categories: readonly string[];
    explanation: string;
  }>;
  decisionCore: Readonly<{
    status: "not_assembled" | "assembled" | "unavailable";
    explanation: string;
    manifestHash?: string;
    sourceCount?: number;
  }>;
  consent: Readonly<{
    scope: "case_limited";
    privateSourceStatus:
      | "no_private_source_in_use"
      | "exact_source_approved_capsules_in_use"
      | "unavailable";
    explanation: string;
  }>;
}>;

export type RoomSupportArea =
  | "shared_frame"
  | "shared_source_history"
  | "facilitator_history"
  | "perspective_exchange"
  | "agreement"
  | "activity"
  | "repair_plan"
  | "safety"
  | "shared_memory"
  | "relationship";

export type SharedFrameSourceReadModel = Readonly<{
  claimId: string;
  sourceId: string;
  sourceVersion: number;
  sourceCapsuleVersion: number;
  sourceUserId: string;
  sourceDisplayName: string;
  claimType:
    | "observation"
    | "perspective"
    | "feeling"
    | "need"
    | "boundary"
    | "request"
    | "constraint"
    | "unknown";
  text: string;
  authority: "shared_perspective";
}>;

export type SharedFrameMemorySourceReadModel = Readonly<{
  memoryItemId: string;
  sourceId: string;
  sourceVersion: number;
  sourceUserId: string;
  sourceDisplayName: string;
  claimType: "source_perspective" | "fact" | "agreement";
  target:
    | "case_limited_perspective"
    | "durable_shared_perspective"
    | "durable_shared_fact"
    | "durable_shared_agreement";
  text: string;
  authority:
    | "shared_perspective"
    | "shared_dispute"
    | "shared_fact"
    | "shared_agreement";
}>;

export type SharedSourceChangeReadModel = Readonly<{
  operationId: string;
  claimId: string;
  claimVersion: number;
  sourceCapsuleVersion: number;
  sourceUserId: string;
  sourceDisplayName: string;
  action: "corrected" | "withdrawn";
  invalidatedFrame: boolean;
  invalidatedInterventionCount: number;
  changedAt: string;
}>;

export const sharedFrameRepresentationQuestionIds = [
  "check_each_perspective",
  "identify_missing_shared_context",
  "name_unresolved_difference",
] as const;

export type SharedFrameRepresentationQuestionId =
  (typeof sharedFrameRepresentationQuestionIds)[number];

export type SharedFrameReadModel = Readonly<{
  id: string;
  version: number;
  status: "current";
  generatedAt: string;
  manifestHash: string;
  sources: readonly SharedFrameSourceReadModel[];
  memorySources: readonly SharedFrameMemorySourceReadModel[];
  frame: Readonly<{
    summary: string;
    facts: readonly Readonly<{
      sourceIds: readonly string[];
      text: string;
      attribution: string;
    }>[];
    perspectives: readonly Readonly<{
      sourceIds: readonly string[];
      text: string;
      attribution: string;
    }>[];
    disputes: readonly Readonly<{
      sourceIds: readonly string[];
      text: string;
      attribution: string;
    }>[];
    unknowns: readonly Readonly<{
      sourceIds: readonly string[];
      text: string;
      attribution: string;
    }>[];
    synthesis: Readonly<{
      sourceIds: readonly string[];
      text: string;
      limitations: readonly string[];
    }> | null;
    representationQuestions: readonly Readonly<{
      questionId: SharedFrameRepresentationQuestionId;
      text: string;
    }>[];
  }>;
}>;

export type PerspectiveExchangeStep =
  | "awaiting_decisions"
  | "first_perspective"
  | "first_restatement"
  | "first_review"
  | "first_restatement_correction"
  | "second_perspective"
  | "second_restatement"
  | "second_review"
  | "second_restatement_correction"
  | "complete";

export type PerspectiveExchangeReviewOutcome =
  "accurate_enough" | "correction_requested" | "disputed" | "unknown";

export type PerspectiveExchangeEntryReadModel = Readonly<{
  id: string;
  stateVersion: number;
  authorUserId: string;
  authorDisplayName: string;
  subjectUserId: string;
  subjectDisplayName: string;
  phase: "first" | "second";
  entryType:
    "perspective" | "restatement" | "correction_request" | "review_resolution";
  text: string | null;
  reviewOutcome: PerspectiveExchangeReviewOutcome | null;
  supersedesEntryId: string | null;
  createdAt: string;
}>;

export type PerspectiveExchangeReadModel = Readonly<{
  id: string;
  moduleType: "perspective_exchange";
  rulesVersion: 1;
  proposalVersion: number;
  stateVersion: number;
  status: "offered" | "active" | "declined" | "left" | "completed";
  currentStep: PerspectiveExchangeStep | null;
  currentStepLabel: string | null;
  proposerUserId: string;
  proposerDisplayName: string;
  firstSpeakerUserId: string;
  firstSpeakerDisplayName: string;
  currentTurnUserId: string | null;
  currentTurnDisplayName: string | null;
  actorDecision: "accept" | "decline" | null;
  rules: Readonly<{
    purpose: string;
    sequence: readonly string[];
    visibility: string;
    exitBoundary: string;
    effect: string;
  }>;
  entries: readonly PerspectiveExchangeEntryReadModel[];
  privateDraft: Readonly<{
    step: PerspectiveExchangeStep;
    text: string;
    version: number;
    submitted: boolean;
  }> | null;
  availableActions: readonly (
    | "accept_perspective_exchange"
    | "decline_perspective_exchange"
    | "save_perspective_exchange_draft"
    | "submit_perspective"
    | "submit_restatement"
    | "review_restatement"
    | "leave_perspective_exchange"
  )[];
  createdAt: string;
  updatedAt: string;
}>;

export type AgreementVersionReadModel = Readonly<{
  agreementId: string;
  version: number;
  status:
    | "proposed"
    | "revision_requested"
    | "active"
    | "rejected"
    | "unresolved"
    | "retired"
    | "superseded"
    | "invalidated";
  exactText: string;
  purpose: string;
  responsibility: Readonly<{
    kind: "both" | "participant";
    participantUserId: string | null;
    participantDisplayName: string | null;
    details: readonly string[];
  }>;
  expectedAction: string;
  trigger: string;
  exceptions: readonly string[];
  fallback: string;
  reviewCondition: string;
  unresolvedItems: readonly string[];
  sourceFrame: Readonly<{
    id: string;
    version: number;
    manifestHash: string;
  }>;
  authorKind: "participant" | "ai_draft" | "participant_from_ai_draft";
  proposerUserId: string | null;
  proposerDisplayName: string | null;
  supersedesVersion: number | null;
  actorDecision: "accept" | "request_revision" | "reject" | null;
  createdAt: string;
  resolvedAt: string | null;
}>;

export type AgreementUnresolvedReadModel = Readonly<{
  id: string;
  agreementId: string | null;
  agreementVersion: number | null;
  issueText: string;
  resolutionKind: "skipped" | "revision_requested" | "rejected";
  unresolvedItems: readonly string[];
  createdAt: string;
}>;

export type AgreementReadModel = Readonly<{
  id: string | null;
  latestVersion: number;
  pending: AgreementVersionReadModel | null;
  active: AgreementVersionReadModel | null;
  latestUnresolved: AgreementUnresolvedReadModel | null;
  availableActions: readonly (
    | "propose_agreement"
    | "generate_agreement_draft"
    | "decide_agreement"
    | "skip_agreement"
    | "retire_agreement"
  )[];
}>;

export type ActivityCandidateReadModel = Readonly<{
  id: string;
  version: 1;
  title: string;
  description: string;
  repairPurpose: string;
  conversationStructure: string;
  duration: string;
  costBand: string;
  locationMode: string;
  accessibility: string;
  preparation: readonly string[];
  cancellationRule: string;
  evidenceLimitation: string;
}>;

export type ActivityPreferenceReadModel = Readonly<{
  // Legacy values remain owner-readable but are not valid new request writes.
  preference:
    | "select"
    | "maybe"
    | "decline"
    | "request_alternatives"
    | "skip_activity_stage";
  candidateId: string | null;
}>;

export type RepairPlanReadModel = Readonly<{
  id: string;
  version: number;
  status: "active" | "cancelled" | "superseded_for_replacement";
  candidate: ActivityCandidateReadModel;
  sharedTiming: string | null;
  sharedLocationMode: string | null;
  createdAt: string;
  cancelledAt: string | null;
}>;

export type ActivitySourceBasisReadModel =
  | Readonly<{
      kind: "active_agreement";
      latestAgreementVersion: number;
      activeAgreementVersion: number;
    }>
  | Readonly<{
      kind: "unresolved";
      latestAgreementVersion: number;
    }>;

export type ActivityRoundReadModel = Readonly<{
  id: string;
  version: number;
  catalogVersion: "activity_catalog_v1";
  sourceBasis: ActivitySourceBasisReadModel;
  status:
    | "open"
    | "awaiting_confirmation"
    | "no_plan"
    | "plan_active"
    | "cancelled"
    | "superseded_for_replacement";
  candidates: readonly ActivityCandidateReadModel[];
  actorPreference: ActivityPreferenceReadModel | null;
  matchedCandidate: ActivityCandidateReadModel | null;
  actorConfirmed: boolean;
  plan: RepairPlanReadModel | null;
  neutralResult: string | null;
  availableActions: readonly (
    | "submit_activity_preference"
    | "confirm_activity_match"
    | "cancel_repair_plan"
    | "open_private_follow_up"
  )[];
}>;

export type RepairPlanSurfaceState =
  | "not_started"
  | "selecting_privately"
  | "awaiting_private_resolution"
  | "awaiting_confirmation"
  | "no_plan"
  | "active"
  | "cancelled"
  | "superseded"
  | "read_only";

export type ActivityStartCommandContext = Readonly<{
  expectedRoomVersion: number;
  expectedCatalogVersion: "activity_catalog_v1";
  expectedLatestAgreementVersion: number;
  expectedActiveAgreementVersion: number | null;
  expectedUnresolvedId: string | null;
}>;

export type RepairPlanSurfaceReadModel = Readonly<{
  caseId: string;
  roomId: string;
  relationshipId: string;
  neutralTopic: string;
  roomVersion: number;
  interaction: "active" | "read_only";
  readOnlyReason: RoomReadModel["readOnlyReason"];
  participants: readonly RoomParticipantReadModel[];
  state: RepairPlanSurfaceState;
  activity: ActivityRoundReadModel | null;
  sourceBasis: ActivitySourceBasisReadModel | null;
  startContext: ActivityStartCommandContext | null;
  roomHref: string;
}>;

export type RoomReadModel = Readonly<{
  roomId: string;
  caseId: string;
  relationshipId: string;
  neutralTopic: string;
  roomVersion: number;
  status: "room_active" | "paused" | "withdrawn" | "closed";
  interaction: "active" | "read_only";
  readOnlyReason: "relationship_paused" | "room_paused" | "case_closed" | null;
  participants: readonly RoomParticipantReadModel[];
  aiOperations: Readonly<{
    directConversation: RoomAiOperationAvailabilityReadModel;
    // Additive compatibility field; clients deny generation when absent.
    agreementDraft?: Readonly<{
      state: "available" | "not_available" | "pending" | "withheld" | "saved";
      recoveryDisposition: "none";
    }>;
  }>;
  charter: RoomCharterReadModel;
  pendingCharter: RoomCharterReadModel | null;
  sharedFrame: SharedFrameReadModel | null;
  latestSourceChange: SharedSourceChangeReadModel | null;
  perspectiveExchange: PerspectiveExchangeReadModel | null;
  agreement: AgreementReadModel | null;
  activity: ActivityRoundReadModel | null;
  unavailableSupport: readonly RoomSupportArea[];
  trustLedger: RoomTrustLedgerReadModel;
  messages: readonly RoomMessageReadModel[];
  olderCursor: string | null;
  /** Compatibility alias for olderCursor. */
  nextCursor: string | null;
  eventCursor: string;
  availableActions: readonly (
    | "send_message"
    | "propose_charter"
    | "decide_charter"
    | "generate_shared_frame"
    | "regenerate_shared_frame"
    | "request_direct_mention"
    | "request_guide_clarification"
    | "propose_perspective_exchange"
    | "propose_agreement"
    | "generate_agreement_draft"
    | "skip_agreement"
    | "start_activity"
  )[];
}>;

export type RoomMessageCommittedEvent = Readonly<{
  eventId: string;
  eventType: "room.message_committed";
  occurredAt: string;
  caseId: string;
  caseVersion: number;
  cursor: string;
  payloadSchemaVersion: 1;
  payload: Readonly<{ message: RoomMessageReadModel }>;
}>;

export type RoomResyncRequiredEvent = Readonly<{
  eventId: string;
  eventType: "stream.resync_required";
  occurredAt: string;
  caseId: string;
  caseVersion: number;
  cursor: string;
  payloadSchemaVersion: 1;
  payload: Readonly<{
    reason: "cursor_gap" | "authority_changed" | "transport_recovery";
  }>;
}>;

export type RoomSnapshotChangedEvent = Readonly<{
  eventId: string;
  eventType: "room.snapshot_changed";
  occurredAt: string;
  caseId: string;
  caseVersion: number;
  cursor: string;
  payloadSchemaVersion: 1;
  payload: Readonly<{
    reason:
      | "charter_changed"
      | "shared_frame_changed"
      | "shared_source_invalidated"
      | "shared_memory_changed"
      | "module_changed"
      | "agreement_changed"
      | "activity_changed"
      | "repair_plan_design_changed";
  }>;
}>;

export type RoomEventReadModel =
  | RoomMessageCommittedEvent
  | RoomSnapshotChangedEvent
  | RoomResyncRequiredEvent;
