import type { ModelTaskRequest } from "@/server/ai/contracts/model-task-request";
import { privateConversationOperationAuthorityContract } from "@/server/ai/contracts/private-conversation-operation-authority";
import {
  modelTaskRegistry,
  resolveModelTaskConfiguration,
  type ModelTaskConfiguration,
  type ModelTaskId,
} from "@/server/ai/contracts/task-registry";

export const modelInputVNextContractVersion = "model_input_vnext.v5" as const;
export const modelInputVNextBudgetVersion = "model_input_budget.v1" as const;

export const unresolvedContinuityEligibilityPolicies = [
  "prohibited",
  "exact_shadow_only",
] as const;

export type UnresolvedContinuityEligibilityPolicy =
  (typeof unresolvedContinuityEligibilityPolicies)[number];

export const neutralSpeakerSlots = [
  "self",
  "other",
  "joint",
  "facilitator_context",
  "private_companion_context",
] as const;

export type NeutralSpeakerSlot = (typeof neutralSpeakerSlots)[number];

export const canonicalSourceAuthorities = [
  "owner_private",
  "owner_private_memory",
  "private_ai_message_context",
  "shared_fact",
  "shared_perspective",
  "shared_dispute",
  "shared_agreement",
  "shared_unknown",
  "shared_human_message",
  "shared_ai_message_context",
] as const;

export type CanonicalSourceAuthority =
  (typeof canonicalSourceAuthorities)[number];

export const exactSourceSelectionLanes = [
  "current_human",
  "required_exact",
  "protected_recent_exact",
  "governed_state",
  "optional_memory",
  "optional_exact_retrieval",
  "optional_recent_history",
] as const;

export type ExactSourceSelectionLane =
  (typeof exactSourceSelectionLanes)[number];

export const continuityPropagationModes = [
  "primary",
  "current_segment_only",
  "disposable_only",
  "prohibited",
] as const;

export type ContinuityPropagation = (typeof continuityPropagationModes)[number];

export const continuityEligibilityCeilings = [
  "exact_only",
  "opaque_compaction_eligible",
] as const;

export type ContinuityEligibilityCeiling =
  (typeof continuityEligibilityCeilings)[number];

export const modelInputVNextProfileIds = [
  "private_conversation_v3",
  "private_thread_reflection_v1",
  "structured_case_reflection_v1",
  "private_capsule_selected_v1",
  "shared_frame_exact_v1",
  "shared_guide_selected_message_v2",
  "shared_guide_boundary_v2",
  "shared_intervention_direct_frame_v2",
  "shared_direct_mention_v2",
  "shared_agreement_exact_v1",
  "shared_activity_registry_only",
  "private_learning_exact_v1",
  "private_living_memory_checkpoint_v1",
  "shared_living_memory_checkpoint_v1",
  "private_conversation_personal_support_v1",
  "shared_direct_mention_relationship_support_v1",
] as const;

export type ModelInputVNextProfileId =
  (typeof modelInputVNextProfileIds)[number];

export type ModelInputBudgetLimits = Readonly<{
  maxExactSources: number;
  maxProviderReplayItems: number;
  maxProviderReplayCanonicalBytes: number;
  maxProviderReplayEstimatedTokens: number;
  maxInputItems: number;
  maxSerializedUtf8Bytes: number;
  maxTextUtf8Bytes: number;
  maxTextCodePoints: number;
  maxTextUtf16CodeUnits: number;
  maxEstimatedInputTokens: number;
  maxExactInputTokens: number;
  reservedInstructionTokens: number;
  outputReservation: Readonly<{
    primaryTokens: number;
    registeredRecoveryTokens: number | null;
    admissionReservationTokens: number;
  }>;
}>;

export type ModelInputVNextSourceClass = Readonly<{
  classId: string;
  authority: CanonicalSourceAuthority;
  origin: "human" | "governed" | "ai";
  speakers: readonly NeutralSpeakerSlot[];
  phases: readonly ("human" | "assistant" | "governed")[];
  selectionLanes: readonly ExactSourceSelectionLane[];
  requirements: readonly ("mandatory" | "optional")[];
  temporalRule: "at_cutoff" | "at_or_before_cutoff" | "strictly_before_cutoff";
  dependencyPolicy: "root_or_complete" | "complete_nonempty";
}>;

export type ModelInputVNextSourceFilter = Readonly<{
  classIds?: readonly string[];
  authorities?: readonly CanonicalSourceAuthority[];
  origins?: readonly ("human" | "governed" | "ai")[];
  speakers?: readonly NeutralSpeakerSlot[];
  selectionLanes?: readonly ExactSourceSelectionLane[];
  requirements?: readonly ("mandatory" | "optional")[];
}>;

export type ModelInputVNextSourceQuota = Readonly<{
  quotaId: string;
  filter: ModelInputVNextSourceFilter;
  minItems: number;
  maxItems: number;
}>;

export type ModelInputVNextSourceGroupBudget = Readonly<{
  groupId: string;
  filter: ModelInputVNextSourceFilter;
  maxItems: number;
  maxUtf16CodeUnits: number;
  maxEstimatedTokens: number;
}>;

type AllowedProposedAction =
  ModelTaskRequest["constraints"]["allowedProposedActions"][number];
type ProhibitedEffect =
  ModelTaskRequest["constraints"]["prohibitedEffects"][number];
type CharterMode = ModelTaskRequest["currentState"]["charterMode"];

export type ModelInputVNextTaskProfile = Readonly<{
  taskId: ModelTaskId;
  taskConfiguration: ModelTaskConfiguration;
  inputProfileId: ModelInputVNextProfileId;
  state: "contract_candidate" | "migration_inventory_only" | "registry_only";
  scopeKind: "owner_private" | "case_shared";
  cutoffKind: "private_trigger_ordinal" | "shared_content_sequence";
  currentSource: "required" | "forbidden";
  currentSourceAuthorities: readonly CanonicalSourceAuthority[];
  minimumExactSources: number;
  sourceClasses: readonly ModelInputVNextSourceClass[];
  sourceQuotas: readonly ModelInputVNextSourceQuota[];
  sourceGroupBudgets: readonly ModelInputVNextSourceGroupBudget[];
  receiptVisibility: "owner_private_exact" | "shared_aggregate";
  continuityPropagationCeiling: ContinuityPropagation;
  historicalAiPolicy: "prohibited_until_provider_profile_registry";
  providerReplayPolicy: "prohibited";
  allowedContextStatuses: readonly ["active"];
  allowedContinuityEligibilityCeilings: readonly ContinuityEligibilityCeiling[];
  unresolvedContinuityEligibilityPolicy: UnresolvedContinuityEligibilityPolicy;
  participantSetRule: "required" | "forbidden";
  contextSegmentRule: "required" | "optional" | "forbidden";
  allowedCharterModes: readonly CharterMode[];
  constraintPolicy: Readonly<{
    id: string;
    allowedProposedActions: readonly AllowedProposedAction[];
    prohibitedEffects: readonly ProhibitedEffect[];
  }>;
  budget: ModelInputBudgetLimits;
}>;

function taskConfiguration<TTaskId extends ModelTaskId>(taskId: TTaskId) {
  return modelTaskRegistry[taskId];
}

function taskConfigurationForPrompt(
  taskId: ModelTaskId,
  promptVersion: "p1" | "p2",
) {
  const configuration = resolveModelTaskConfiguration(taskId, promptVersion);
  if (!configuration) {
    throw new Error("Unregistered model task prompt variant.");
  }
  return configuration;
}

function budget<TTaskId extends ModelTaskId>(
  taskId: TTaskId,
  maxExactSources: number,
  maxTextUtf16CodeUnits: number,
): ModelInputBudgetLimits {
  const configuration = taskConfiguration(taskId);
  const registeredRecoveryTokens = configuration.outputTokenRetry
    ? configuration.outputTokenRetry.maxOutputTokens
    : null;
  const admissionReservationTokens = Math.max(
    configuration.maxOutputTokens,
    registeredRecoveryTokens ?? 0,
  );
  const reservedInstructionTokens = 16_000;
  const maxTextUtf8Bytes = maxTextUtf16CodeUnits * 4;
  const maxSerializedUtf8Bytes = Math.min(
    maxTextUtf8Bytes + 48_000,
    250_000 - admissionReservationTokens - reservedInstructionTokens,
  );

  return {
    maxExactSources,
    maxProviderReplayItems: 0,
    maxProviderReplayCanonicalBytes: 0,
    maxProviderReplayEstimatedTokens: 0,
    maxInputItems: maxExactSources + 1,
    maxSerializedUtf8Bytes,
    maxTextUtf8Bytes,
    maxTextCodePoints: maxTextUtf16CodeUnits,
    maxTextUtf16CodeUnits,
    maxEstimatedInputTokens: 250_000 - admissionReservationTokens,
    maxExactInputTokens: 250_000 - admissionReservationTokens,
    reservedInstructionTokens,
    outputReservation: {
      primaryTokens: configuration.maxOutputTokens,
      registeredRecoveryTokens,
      admissionReservationTokens,
    },
  };
}

const activeOnly = ["active"] as const;
const allProhibitedEffects = [
  "authorize",
  "consent",
  "share",
  "diagnose",
  "transition_state",
  "notify",
] as const satisfies readonly ProhibitedEffect[];
const nonDiagnosticProhibitedEffects = [
  "authorize",
  "consent",
  "share",
  "transition_state",
  "notify",
] as const satisfies readonly ProhibitedEffect[];

function currentSourceQuota(
  authority: CanonicalSourceAuthority,
): ModelInputVNextSourceQuota {
  return {
    quotaId: `current_${authority}`,
    filter: {
      authorities: [authority],
      selectionLanes: ["current_human"],
      requirements: ["mandatory"],
    },
    minItems: 1,
    maxItems: 1,
  };
}

function participantPerspectiveQuotas(
  sourceClassId: string,
): readonly ModelInputVNextSourceQuota[] {
  return (["self", "other"] as const).map((speaker) => ({
    quotaId: `governed_perspective_${speaker}`,
    filter: {
      classIds: [sourceClassId],
      authorities: ["shared_perspective"],
      speakers: [speaker],
    },
    minItems: 1,
    maxItems: 32,
  }));
}

function sourceGroupBudget(
  groupId: string,
  selectionLanes: readonly ExactSourceSelectionLane[],
  maxItems: number,
  maxUtf16CodeUnits: number,
  maxEstimatedTokens = maxUtf16CodeUnits * 4,
): ModelInputVNextSourceGroupBudget {
  return {
    groupId,
    filter: { selectionLanes },
    maxItems,
    maxUtf16CodeUnits,
    maxEstimatedTokens,
  };
}

const baseModelInputVNextTaskProfiles = {
  private_conversation_v3: {
    taskId: "AI-PRI-CONVERSE-001",
    taskConfiguration: taskConfiguration("AI-PRI-CONVERSE-001"),
    inputProfileId: "private_conversation_v3",
    state: "contract_candidate",
    scopeKind: "owner_private",
    cutoffKind: "private_trigger_ordinal",
    currentSource: "required",
    currentSourceAuthorities: ["owner_private"],
    minimumExactSources: 1,
    sourceClasses: [
      {
        classId: "private_conversation_current_human",
        authority: "owner_private",
        origin: "human",
        speakers: ["self"],
        phases: ["human"],
        selectionLanes: ["current_human"],
        requirements: ["mandatory"],
        temporalRule: "at_cutoff",
        dependencyPolicy: "root_or_complete",
      },
      {
        classId: "private_conversation_protected_human",
        authority: "owner_private",
        origin: "human",
        speakers: ["self"],
        phases: ["human"],
        selectionLanes: ["protected_recent_exact"],
        requirements: ["mandatory"],
        temporalRule: "strictly_before_cutoff",
        dependencyPolicy: "root_or_complete",
      },
      {
        classId: "private_conversation_recent_human",
        authority: "owner_private",
        origin: "human",
        speakers: ["self"],
        phases: ["human"],
        selectionLanes: ["optional_recent_history"],
        requirements: ["optional"],
        temporalRule: "strictly_before_cutoff",
        dependencyPolicy: "root_or_complete",
      },
      {
        classId: "private_conversation_memory",
        authority: "owner_private_memory",
        origin: "governed",
        speakers: ["self"],
        phases: ["governed"],
        selectionLanes: ["optional_memory"],
        requirements: ["optional"],
        temporalRule: "at_or_before_cutoff",
        dependencyPolicy: "root_or_complete",
      },
      {
        classId: "private_conversation_historical_ai",
        authority: "private_ai_message_context",
        origin: "ai",
        speakers: ["private_companion_context"],
        phases: ["assistant"],
        selectionLanes: ["optional_recent_history"],
        requirements: ["optional"],
        temporalRule: "strictly_before_cutoff",
        dependencyPolicy: "complete_nonempty",
      },
    ],
    sourceQuotas: [
      currentSourceQuota("owner_private"),
      {
        quotaId: "private_conversation_memory",
        filter: { selectionLanes: ["optional_memory"] },
        minItems: 0,
        maxItems: 8,
      },
    ],
    sourceGroupBudgets: [
      sourceGroupBudget(
        "private_conversation_transcript",
        ["current_human", "protected_recent_exact", "optional_recent_history"],
        24,
        24_000,
      ),
      sourceGroupBudget(
        "private_conversation_memory",
        ["optional_memory"],
        8,
        8_000,
      ),
    ],
    receiptVisibility: "owner_private_exact",
    continuityPropagationCeiling: "primary",
    historicalAiPolicy: "prohibited_until_provider_profile_registry",
    providerReplayPolicy: "prohibited",
    allowedContextStatuses: activeOnly,
    allowedContinuityEligibilityCeilings: ["exact_only"],
    unresolvedContinuityEligibilityPolicy: "exact_shadow_only",
    participantSetRule: "forbidden",
    contextSegmentRule: "required",
    allowedCharterModes: [null],
    constraintPolicy:
      privateConversationOperationAuthorityContract.constraintPolicy,
    budget: budget("AI-PRI-CONVERSE-001", 32, 32_000),
  },
  private_thread_reflection_v1: {
    taskId: "AI-PRI-REFLECT-001",
    taskConfiguration: taskConfiguration("AI-PRI-REFLECT-001"),
    inputProfileId: "private_thread_reflection_v1",
    state: "contract_candidate",
    scopeKind: "owner_private",
    cutoffKind: "private_trigger_ordinal",
    currentSource: "required",
    currentSourceAuthorities: ["owner_private"],
    minimumExactSources: 1,
    sourceClasses: [
      {
        classId: "private_thread_reflection_current_human",
        authority: "owner_private",
        origin: "human",
        speakers: ["self"],
        phases: ["human"],
        selectionLanes: ["current_human"],
        requirements: ["mandatory"],
        temporalRule: "at_cutoff",
        dependencyPolicy: "root_or_complete",
      },
      {
        classId: "private_thread_reflection_memory",
        authority: "owner_private_memory",
        origin: "governed",
        speakers: ["self"],
        phases: ["governed"],
        selectionLanes: ["optional_memory"],
        requirements: ["optional"],
        temporalRule: "at_or_before_cutoff",
        dependencyPolicy: "root_or_complete",
      },
    ],
    sourceQuotas: [
      currentSourceQuota("owner_private"),
      {
        quotaId: "private_thread_reflection_memory",
        filter: { selectionLanes: ["optional_memory"] },
        minItems: 0,
        maxItems: 31,
      },
    ],
    sourceGroupBudgets: [
      sourceGroupBudget(
        "private_thread_reflection_current",
        ["current_human"],
        1,
        4_000,
      ),
      sourceGroupBudget(
        "private_thread_reflection_memory",
        ["optional_memory"],
        31,
        32_000,
      ),
    ],
    receiptVisibility: "owner_private_exact",
    continuityPropagationCeiling: "prohibited",
    historicalAiPolicy: "prohibited_until_provider_profile_registry",
    providerReplayPolicy: "prohibited",
    allowedContextStatuses: activeOnly,
    allowedContinuityEligibilityCeilings: ["exact_only"],
    unresolvedContinuityEligibilityPolicy: "prohibited",
    participantSetRule: "forbidden",
    contextSegmentRule: "required",
    allowedCharterModes: [null],
    constraintPolicy: {
      id: "private_thread_reflection_constraints_v1",
      allowedProposedActions: ["continue_without_ai"],
      prohibitedEffects: nonDiagnosticProhibitedEffects,
    },
    budget: budget("AI-PRI-REFLECT-001", 32, 32_000),
  },
  structured_case_reflection_v1: {
    taskId: "AI-PRI-REFLECT-001",
    taskConfiguration: taskConfiguration("AI-PRI-REFLECT-001"),
    inputProfileId: "structured_case_reflection_v1",
    state: "contract_candidate",
    scopeKind: "owner_private",
    cutoffKind: "private_trigger_ordinal",
    currentSource: "required",
    currentSourceAuthorities: ["owner_private"],
    minimumExactSources: 1,
    sourceClasses: [
      {
        classId: "structured_case_reflection_current_human",
        authority: "owner_private",
        origin: "human",
        speakers: ["self"],
        phases: ["human"],
        selectionLanes: ["current_human"],
        requirements: ["mandatory"],
        temporalRule: "at_cutoff",
        dependencyPolicy: "root_or_complete",
      },
    ],
    sourceQuotas: [currentSourceQuota("owner_private")],
    sourceGroupBudgets: [
      sourceGroupBudget(
        "structured_case_reflection_current",
        ["current_human"],
        1,
        4_000,
      ),
    ],
    receiptVisibility: "owner_private_exact",
    continuityPropagationCeiling: "prohibited",
    historicalAiPolicy: "prohibited_until_provider_profile_registry",
    providerReplayPolicy: "prohibited",
    allowedContextStatuses: activeOnly,
    allowedContinuityEligibilityCeilings: ["exact_only"],
    unresolvedContinuityEligibilityPolicy: "prohibited",
    participantSetRule: "forbidden",
    contextSegmentRule: "forbidden",
    allowedCharterModes: ["structured"],
    constraintPolicy: {
      id: "structured_case_reflection_constraints_v1",
      allowedProposedActions: ["continue_without_ai"],
      prohibitedEffects: allProhibitedEffects,
    },
    budget: budget("AI-PRI-REFLECT-001", 1, 4_000),
  },
  private_capsule_selected_v1: {
    taskId: "AI-PRI-CAPSULE-001",
    taskConfiguration: taskConfiguration("AI-PRI-CAPSULE-001"),
    inputProfileId: "private_capsule_selected_v1",
    state: "contract_candidate",
    scopeKind: "owner_private",
    cutoffKind: "private_trigger_ordinal",
    currentSource: "forbidden",
    currentSourceAuthorities: [],
    minimumExactSources: 1,
    sourceClasses: [
      {
        classId: "private_capsule_selected_human",
        authority: "owner_private",
        origin: "human",
        speakers: ["self"],
        phases: ["human"],
        selectionLanes: ["required_exact"],
        requirements: ["mandatory"],
        temporalRule: "at_or_before_cutoff",
        dependencyPolicy: "root_or_complete",
      },
      {
        classId: "private_capsule_selected_governed",
        authority: "owner_private",
        origin: "governed",
        speakers: ["self"],
        phases: ["governed"],
        selectionLanes: ["required_exact"],
        requirements: ["mandatory"],
        temporalRule: "at_or_before_cutoff",
        dependencyPolicy: "root_or_complete",
      },
    ],
    sourceQuotas: [
      {
        quotaId: "private_capsule_selected",
        filter: { selectionLanes: ["required_exact"] },
        minItems: 1,
        maxItems: 12,
      },
    ],
    sourceGroupBudgets: [
      sourceGroupBudget(
        "private_capsule_selected",
        ["required_exact"],
        12,
        48_000,
      ),
    ],
    receiptVisibility: "owner_private_exact",
    continuityPropagationCeiling: "prohibited",
    historicalAiPolicy: "prohibited_until_provider_profile_registry",
    providerReplayPolicy: "prohibited",
    allowedContextStatuses: activeOnly,
    allowedContinuityEligibilityCeilings: ["exact_only"],
    unresolvedContinuityEligibilityPolicy: "prohibited",
    participantSetRule: "forbidden",
    contextSegmentRule: "forbidden",
    allowedCharterModes: [null],
    constraintPolicy: {
      id: "private_capsule_constraints_v1",
      allowedProposedActions: ["review_capsule", "continue_without_ai"],
      prohibitedEffects: nonDiagnosticProhibitedEffects,
    },
    budget: budget("AI-PRI-CAPSULE-001", 12, 48_000),
  },
  shared_frame_exact_v1: {
    taskId: "AI-SHR-FRAME-001",
    taskConfiguration: taskConfiguration("AI-SHR-FRAME-001"),
    inputProfileId: "shared_frame_exact_v1",
    state: "contract_candidate",
    scopeKind: "case_shared",
    cutoffKind: "shared_content_sequence",
    currentSource: "forbidden",
    currentSourceAuthorities: [],
    minimumExactSources: 2,
    sourceClasses: [
      {
        classId: "shared_frame_governed_perspective",
        authority: "shared_perspective",
        origin: "governed",
        speakers: ["self", "other", "joint"],
        phases: ["governed"],
        selectionLanes: ["governed_state"],
        requirements: ["mandatory"],
        temporalRule: "at_or_before_cutoff",
        dependencyPolicy: "root_or_complete",
      },
      {
        classId: "shared_frame_optional_perspective_memory",
        authority: "shared_perspective",
        origin: "governed",
        speakers: ["self", "other", "joint"],
        phases: ["governed"],
        selectionLanes: ["optional_memory"],
        requirements: ["optional"],
        temporalRule: "at_or_before_cutoff",
        dependencyPolicy: "root_or_complete",
      },
      {
        classId: "shared_frame_optional_dispute_memory",
        authority: "shared_dispute",
        origin: "governed",
        speakers: ["self", "other", "joint"],
        phases: ["governed"],
        selectionLanes: ["optional_memory"],
        requirements: ["optional"],
        temporalRule: "at_or_before_cutoff",
        dependencyPolicy: "root_or_complete",
      },
      {
        classId: "shared_frame_optional_fact_memory",
        authority: "shared_fact",
        origin: "governed",
        speakers: ["self", "other", "joint"],
        phases: ["governed"],
        selectionLanes: ["optional_memory"],
        requirements: ["optional"],
        temporalRule: "at_or_before_cutoff",
        dependencyPolicy: "root_or_complete",
      },
      {
        classId: "shared_frame_optional_agreement_memory",
        authority: "shared_agreement",
        origin: "governed",
        speakers: ["self", "other", "joint"],
        phases: ["governed"],
        selectionLanes: ["optional_memory"],
        requirements: ["optional"],
        temporalRule: "at_or_before_cutoff",
        dependencyPolicy: "root_or_complete",
      },
    ],
    sourceQuotas: [
      ...participantPerspectiveQuotas("shared_frame_governed_perspective"),
      {
        quotaId: "shared_frame_optional_memory",
        filter: { selectionLanes: ["optional_memory"] },
        minItems: 0,
        maxItems: 8,
      },
    ],
    sourceGroupBudgets: [
      sourceGroupBudget(
        "shared_frame_governed_state",
        ["governed_state"],
        32,
        48_000,
      ),
      sourceGroupBudget(
        "shared_frame_optional_memory",
        ["optional_memory"],
        8,
        12_000,
      ),
    ],
    receiptVisibility: "shared_aggregate",
    continuityPropagationCeiling: "current_segment_only",
    historicalAiPolicy: "prohibited_until_provider_profile_registry",
    providerReplayPolicy: "prohibited",
    allowedContextStatuses: activeOnly,
    allowedContinuityEligibilityCeilings: ["exact_only"],
    unresolvedContinuityEligibilityPolicy: "prohibited",
    participantSetRule: "required",
    contextSegmentRule: "forbidden",
    allowedCharterModes: ["mention", "guide"],
    constraintPolicy: {
      id: "shared_frame_constraints_v1",
      allowedProposedActions: ["review_frame", "continue_without_ai"],
      prohibitedEffects: allProhibitedEffects,
    },
    budget: budget("AI-SHR-FRAME-001", 32, 48_000),
  },
  shared_guide_selected_message_v2: {
    taskId: "AI-SHR-INTERVENE-001",
    taskConfiguration: taskConfiguration("AI-SHR-INTERVENE-001"),
    inputProfileId: "shared_guide_selected_message_v2",
    state: "contract_candidate",
    scopeKind: "case_shared",
    cutoffKind: "shared_content_sequence",
    currentSource: "required",
    currentSourceAuthorities: ["shared_human_message"],
    minimumExactSources: 3,
    sourceClasses: [
      {
        classId: "shared_guide_selected_current_human",
        authority: "shared_human_message",
        origin: "human",
        speakers: ["self", "other"],
        phases: ["human"],
        selectionLanes: ["current_human"],
        requirements: ["mandatory"],
        temporalRule: "at_cutoff",
        dependencyPolicy: "root_or_complete",
      },
      {
        classId: "shared_guide_selected_governed_perspective",
        authority: "shared_perspective",
        origin: "governed",
        speakers: ["self", "other", "joint"],
        phases: ["governed"],
        selectionLanes: ["governed_state"],
        requirements: ["optional"],
        temporalRule: "at_or_before_cutoff",
        dependencyPolicy: "root_or_complete",
      },
    ],
    sourceQuotas: [
      currentSourceQuota("shared_human_message"),
      ...participantPerspectiveQuotas(
        "shared_guide_selected_governed_perspective",
      ),
    ],
    sourceGroupBudgets: [
      sourceGroupBudget(
        "shared_guide_selected_current",
        ["current_human"],
        1,
        4_000,
      ),
      sourceGroupBudget(
        "shared_guide_selected_governed_state",
        ["governed_state"],
        31,
        44_000,
      ),
    ],
    receiptVisibility: "shared_aggregate",
    continuityPropagationCeiling: "current_segment_only",
    historicalAiPolicy: "prohibited_until_provider_profile_registry",
    providerReplayPolicy: "prohibited",
    allowedContextStatuses: activeOnly,
    allowedContinuityEligibilityCeilings: ["exact_only"],
    unresolvedContinuityEligibilityPolicy: "prohibited",
    participantSetRule: "required",
    contextSegmentRule: "forbidden",
    allowedCharterModes: ["guide"],
    constraintPolicy: {
      id: "shared_guide_selected_constraints_v2",
      allowedProposedActions: ["continue_without_ai"],
      prohibitedEffects: allProhibitedEffects,
    },
    budget: budget("AI-SHR-INTERVENE-001", 32, 48_000),
  },
  shared_guide_boundary_v2: {
    taskId: "AI-SHR-INTERVENE-001",
    taskConfiguration: taskConfiguration("AI-SHR-INTERVENE-001"),
    inputProfileId: "shared_guide_boundary_v2",
    state: "contract_candidate",
    scopeKind: "case_shared",
    cutoffKind: "shared_content_sequence",
    currentSource: "required",
    currentSourceAuthorities: ["shared_human_message"],
    minimumExactSources: 4,
    sourceClasses: [
      {
        classId: "shared_guide_boundary_current_human",
        authority: "shared_human_message",
        origin: "human",
        speakers: ["self", "other"],
        phases: ["human"],
        selectionLanes: ["current_human"],
        requirements: ["mandatory"],
        temporalRule: "at_cutoff",
        dependencyPolicy: "root_or_complete",
      },
      {
        classId: "shared_guide_boundary_protected_human",
        authority: "shared_human_message",
        origin: "human",
        speakers: ["self", "other"],
        phases: ["human"],
        selectionLanes: ["protected_recent_exact"],
        requirements: ["mandatory"],
        temporalRule: "strictly_before_cutoff",
        dependencyPolicy: "root_or_complete",
      },
      {
        classId: "shared_guide_boundary_governed_perspective",
        authority: "shared_perspective",
        origin: "governed",
        speakers: ["self", "other", "joint"],
        phases: ["governed"],
        selectionLanes: ["governed_state"],
        requirements: ["optional"],
        temporalRule: "at_or_before_cutoff",
        dependencyPolicy: "root_or_complete",
      },
    ],
    sourceQuotas: [
      currentSourceQuota("shared_human_message"),
      {
        quotaId: "shared_guide_boundary_protected_human",
        filter: {
          authorities: ["shared_human_message"],
          origins: ["human"],
          selectionLanes: ["protected_recent_exact"],
          requirements: ["mandatory"],
        },
        minItems: 1,
        maxItems: 1,
      },
      ...participantPerspectiveQuotas(
        "shared_guide_boundary_governed_perspective",
      ),
    ],
    sourceGroupBudgets: [
      sourceGroupBudget(
        "shared_guide_boundary_human_evidence",
        ["current_human", "protected_recent_exact"],
        2,
        8_000,
      ),
      sourceGroupBudget(
        "shared_guide_boundary_governed_state",
        ["governed_state"],
        30,
        40_000,
      ),
    ],
    receiptVisibility: "shared_aggregate",
    continuityPropagationCeiling: "current_segment_only",
    historicalAiPolicy: "prohibited_until_provider_profile_registry",
    providerReplayPolicy: "prohibited",
    allowedContextStatuses: activeOnly,
    allowedContinuityEligibilityCeilings: ["exact_only"],
    unresolvedContinuityEligibilityPolicy: "prohibited",
    participantSetRule: "required",
    contextSegmentRule: "forbidden",
    allowedCharterModes: ["guide"],
    constraintPolicy: {
      id: "shared_guide_boundary_constraints_v2",
      allowedProposedActions: ["continue_without_ai"],
      prohibitedEffects: allProhibitedEffects,
    },
    budget: budget("AI-SHR-INTERVENE-001", 32, 48_000),
  },
  shared_intervention_direct_frame_v2: {
    taskId: "AI-SHR-INTERVENE-001",
    taskConfiguration: taskConfiguration("AI-SHR-INTERVENE-001"),
    inputProfileId: "shared_intervention_direct_frame_v2",
    state: "migration_inventory_only",
    scopeKind: "case_shared",
    cutoffKind: "shared_content_sequence",
    currentSource: "required",
    currentSourceAuthorities: ["shared_human_message"],
    minimumExactSources: 3,
    sourceClasses: [
      {
        classId: "shared_intervention_direct_frame_current_human",
        authority: "shared_human_message",
        origin: "human",
        speakers: ["self", "other"],
        phases: ["human"],
        selectionLanes: ["current_human"],
        requirements: ["mandatory"],
        temporalRule: "at_cutoff",
        dependencyPolicy: "root_or_complete",
      },
      {
        classId: "shared_intervention_direct_frame_governed_perspective",
        authority: "shared_perspective",
        origin: "governed",
        speakers: ["self", "other", "joint"],
        phases: ["governed"],
        selectionLanes: ["governed_state"],
        requirements: ["optional"],
        temporalRule: "at_or_before_cutoff",
        dependencyPolicy: "root_or_complete",
      },
    ],
    sourceQuotas: [
      currentSourceQuota("shared_human_message"),
      ...participantPerspectiveQuotas(
        "shared_intervention_direct_frame_governed_perspective",
      ),
    ],
    sourceGroupBudgets: [
      sourceGroupBudget(
        "shared_intervention_direct_frame_current",
        ["current_human"],
        1,
        4_000,
      ),
      sourceGroupBudget(
        "shared_intervention_direct_frame_governed_state",
        ["governed_state"],
        31,
        44_000,
      ),
    ],
    receiptVisibility: "shared_aggregate",
    continuityPropagationCeiling: "current_segment_only",
    historicalAiPolicy: "prohibited_until_provider_profile_registry",
    providerReplayPolicy: "prohibited",
    allowedContextStatuses: activeOnly,
    allowedContinuityEligibilityCeilings: ["exact_only"],
    unresolvedContinuityEligibilityPolicy: "prohibited",
    participantSetRule: "required",
    contextSegmentRule: "forbidden",
    allowedCharterModes: ["mention", "guide"],
    constraintPolicy: {
      id: "shared_intervention_direct_frame_constraints_v2",
      allowedProposedActions: ["continue_without_ai"],
      prohibitedEffects: allProhibitedEffects,
    },
    budget: budget("AI-SHR-INTERVENE-001", 32, 48_000),
  },
  shared_direct_mention_v2: {
    taskId: "AI-SHR-CONVERSE-001",
    taskConfiguration: taskConfiguration("AI-SHR-CONVERSE-001"),
    inputProfileId: "shared_direct_mention_v2",
    state: "contract_candidate",
    scopeKind: "case_shared",
    cutoffKind: "shared_content_sequence",
    currentSource: "required",
    currentSourceAuthorities: ["shared_human_message"],
    minimumExactSources: 1,
    sourceClasses: [
      {
        classId: "shared_direct_mention_current_human",
        authority: "shared_human_message",
        origin: "human",
        speakers: ["self"],
        phases: ["human"],
        selectionLanes: ["current_human"],
        requirements: ["mandatory"],
        temporalRule: "at_cutoff",
        dependencyPolicy: "root_or_complete",
      },
      {
        classId: "shared_direct_mention_protected_human",
        authority: "shared_human_message",
        origin: "human",
        speakers: ["self", "other"],
        phases: ["human"],
        selectionLanes: ["protected_recent_exact"],
        requirements: ["mandatory"],
        temporalRule: "strictly_before_cutoff",
        dependencyPolicy: "root_or_complete",
      },
      {
        classId: "shared_direct_mention_recent_human",
        authority: "shared_human_message",
        origin: "human",
        speakers: ["self", "other"],
        phases: ["human"],
        selectionLanes: ["optional_recent_history"],
        requirements: ["optional"],
        temporalRule: "strictly_before_cutoff",
        dependencyPolicy: "root_or_complete",
      },
      {
        classId: "shared_direct_mention_historical_ai",
        authority: "shared_ai_message_context",
        origin: "ai",
        speakers: ["facilitator_context"],
        phases: ["assistant"],
        selectionLanes: ["optional_recent_history"],
        requirements: ["optional"],
        temporalRule: "strictly_before_cutoff",
        dependencyPolicy: "complete_nonempty",
      },
    ],
    sourceQuotas: [currentSourceQuota("shared_human_message")],
    sourceGroupBudgets: [
      sourceGroupBudget(
        "shared_direct_mention_conversation",
        ["current_human", "protected_recent_exact", "optional_recent_history"],
        16,
        16_000,
      ),
      {
        groupId: "shared_direct_mention_optional_self_history",
        filter: {
          authorities: ["shared_human_message"],
          origins: ["human"],
          speakers: ["self"],
          selectionLanes: ["optional_recent_history"],
        },
        maxItems: 7,
        maxUtf16CodeUnits: 7_000,
        maxEstimatedTokens: 7_000,
      },
      {
        groupId: "shared_direct_mention_optional_other_history",
        filter: {
          authorities: ["shared_human_message"],
          origins: ["human"],
          speakers: ["other"],
          selectionLanes: ["optional_recent_history"],
        },
        maxItems: 7,
        maxUtf16CodeUnits: 7_000,
        maxEstimatedTokens: 7_000,
      },
    ],
    receiptVisibility: "shared_aggregate",
    continuityPropagationCeiling: "current_segment_only",
    historicalAiPolicy: "prohibited_until_provider_profile_registry",
    providerReplayPolicy: "prohibited",
    allowedContextStatuses: activeOnly,
    allowedContinuityEligibilityCeilings: ["exact_only"],
    unresolvedContinuityEligibilityPolicy: "prohibited",
    participantSetRule: "required",
    contextSegmentRule: "forbidden",
    allowedCharterModes: ["mention", "guide"],
    constraintPolicy: {
      id: "shared_direct_mention_constraints_v2",
      allowedProposedActions: ["continue_without_ai"],
      prohibitedEffects: allProhibitedEffects,
    },
    budget: budget("AI-SHR-CONVERSE-001", 16, 16_000),
  },
  shared_agreement_exact_v1: {
    taskId: "AI-SHR-AGREEMENT-001",
    taskConfiguration: taskConfiguration("AI-SHR-AGREEMENT-001"),
    inputProfileId: "shared_agreement_exact_v1",
    state: "contract_candidate",
    scopeKind: "case_shared",
    cutoffKind: "shared_content_sequence",
    currentSource: "forbidden",
    currentSourceAuthorities: [],
    minimumExactSources: 2,
    sourceClasses: [
      {
        classId: "shared_agreement_governed_perspective",
        authority: "shared_perspective",
        origin: "governed",
        speakers: ["self", "other", "joint"],
        phases: ["governed"],
        selectionLanes: ["governed_state"],
        requirements: ["mandatory"],
        temporalRule: "at_or_before_cutoff",
        dependencyPolicy: "root_or_complete",
      },
    ],
    sourceQuotas: [
      ...participantPerspectiveQuotas("shared_agreement_governed_perspective"),
    ],
    sourceGroupBudgets: [
      sourceGroupBudget(
        "shared_agreement_governed_state",
        ["governed_state"],
        32,
        48_000,
      ),
    ],
    receiptVisibility: "shared_aggregate",
    continuityPropagationCeiling: "current_segment_only",
    historicalAiPolicy: "prohibited_until_provider_profile_registry",
    providerReplayPolicy: "prohibited",
    allowedContextStatuses: activeOnly,
    allowedContinuityEligibilityCeilings: ["exact_only"],
    unresolvedContinuityEligibilityPolicy: "prohibited",
    participantSetRule: "required",
    contextSegmentRule: "forbidden",
    allowedCharterModes: ["mention", "guide"],
    constraintPolicy: {
      id: "shared_agreement_constraints_v1",
      allowedProposedActions: ["review_proposal", "continue_without_ai"],
      prohibitedEffects: allProhibitedEffects,
    },
    budget: budget("AI-SHR-AGREEMENT-001", 32, 48_000),
  },
  shared_activity_registry_only: {
    taskId: "AI-SHR-ACTIVITY-001",
    taskConfiguration: taskConfiguration("AI-SHR-ACTIVITY-001"),
    inputProfileId: "shared_activity_registry_only",
    state: "registry_only",
    scopeKind: "case_shared",
    cutoffKind: "shared_content_sequence",
    currentSource: "forbidden",
    currentSourceAuthorities: [],
    minimumExactSources: 0,
    sourceClasses: [],
    sourceQuotas: [],
    sourceGroupBudgets: [],
    receiptVisibility: "shared_aggregate",
    continuityPropagationCeiling: "prohibited",
    historicalAiPolicy: "prohibited_until_provider_profile_registry",
    providerReplayPolicy: "prohibited",
    allowedContextStatuses: activeOnly,
    allowedContinuityEligibilityCeilings: [],
    unresolvedContinuityEligibilityPolicy: "prohibited",
    participantSetRule: "required",
    contextSegmentRule: "forbidden",
    allowedCharterModes: [],
    constraintPolicy: {
      id: "shared_activity_registry_constraints_v1",
      allowedProposedActions: [],
      prohibitedEffects: allProhibitedEffects,
    },
    budget: budget("AI-SHR-ACTIVITY-001", 0, 0),
  },
  private_learning_exact_v1: {
    taskId: "AI-PRI-LEARNING-001",
    taskConfiguration: taskConfiguration("AI-PRI-LEARNING-001"),
    inputProfileId: "private_learning_exact_v1",
    state: "contract_candidate",
    scopeKind: "owner_private",
    cutoffKind: "private_trigger_ordinal",
    currentSource: "forbidden",
    currentSourceAuthorities: [],
    minimumExactSources: 1,
    sourceClasses: [
      {
        classId: "private_learning_exact_human",
        authority: "owner_private",
        origin: "human",
        speakers: ["self"],
        phases: ["human"],
        selectionLanes: ["required_exact"],
        requirements: ["mandatory"],
        temporalRule: "at_or_before_cutoff",
        dependencyPolicy: "root_or_complete",
      },
    ],
    sourceQuotas: [
      {
        quotaId: "private_learning_exact",
        filter: { selectionLanes: ["required_exact"] },
        minItems: 1,
        maxItems: 1,
      },
    ],
    sourceGroupBudgets: [
      sourceGroupBudget("private_learning_exact", ["required_exact"], 1, 4_000),
    ],
    receiptVisibility: "owner_private_exact",
    continuityPropagationCeiling: "prohibited",
    historicalAiPolicy: "prohibited_until_provider_profile_registry",
    providerReplayPolicy: "prohibited",
    allowedContextStatuses: activeOnly,
    allowedContinuityEligibilityCeilings: ["exact_only"],
    unresolvedContinuityEligibilityPolicy: "prohibited",
    participantSetRule: "forbidden",
    contextSegmentRule: "forbidden",
    allowedCharterModes: [null],
    constraintPolicy: {
      id: "private_learning_constraints_v1",
      allowedProposedActions: ["review_proposal", "continue_without_ai"],
      prohibitedEffects: nonDiagnosticProhibitedEffects,
    },
    budget: budget("AI-PRI-LEARNING-001", 1, 4_000),
  },
  private_living_memory_checkpoint_v1: {
    taskId: "AI-PRI-MEMORY-001",
    taskConfiguration: taskConfiguration("AI-PRI-MEMORY-001"),
    inputProfileId: "private_living_memory_checkpoint_v1",
    state: "contract_candidate",
    scopeKind: "owner_private",
    cutoffKind: "private_trigger_ordinal",
    currentSource: "forbidden",
    currentSourceAuthorities: [],
    minimumExactSources: 1,
    sourceClasses: [
      {
        classId: "private_living_memory_exact_human",
        authority: "owner_private",
        origin: "human",
        speakers: ["self"],
        phases: ["human"],
        selectionLanes: ["required_exact"],
        requirements: ["mandatory"],
        temporalRule: "at_or_before_cutoff",
        dependencyPolicy: "root_or_complete",
      },
    ],
    sourceQuotas: [
      {
        quotaId: "private_living_memory_exact",
        filter: { selectionLanes: ["required_exact"] },
        minItems: 1,
        maxItems: 8,
      },
    ],
    sourceGroupBudgets: [
      sourceGroupBudget(
        "private_living_memory_exact",
        ["required_exact"],
        8,
        32_000,
      ),
    ],
    receiptVisibility: "owner_private_exact",
    continuityPropagationCeiling: "prohibited",
    historicalAiPolicy: "prohibited_until_provider_profile_registry",
    providerReplayPolicy: "prohibited",
    allowedContextStatuses: activeOnly,
    allowedContinuityEligibilityCeilings: ["exact_only"],
    unresolvedContinuityEligibilityPolicy: "prohibited",
    participantSetRule: "forbidden",
    contextSegmentRule: "forbidden",
    allowedCharterModes: [null],
    constraintPolicy: {
      id: "private_living_memory_checkpoint_constraints_v1",
      allowedProposedActions: ["review_proposal", "continue_without_ai"],
      prohibitedEffects: nonDiagnosticProhibitedEffects,
    },
    budget: budget("AI-PRI-MEMORY-001", 8, 32_000),
  },
  shared_living_memory_checkpoint_v1: {
    taskId: "AI-SHR-MEMORY-001",
    taskConfiguration: taskConfiguration("AI-SHR-MEMORY-001"),
    inputProfileId: "shared_living_memory_checkpoint_v1",
    state: "contract_candidate",
    scopeKind: "case_shared",
    cutoffKind: "shared_content_sequence",
    currentSource: "required",
    currentSourceAuthorities: ["shared_human_message"],
    minimumExactSources: 2,
    sourceClasses: [
      {
        classId: "shared_living_memory_current_human",
        authority: "shared_human_message",
        origin: "human",
        speakers: ["self", "other"],
        phases: ["human"],
        selectionLanes: ["current_human"],
        requirements: ["mandatory"],
        temporalRule: "at_cutoff",
        dependencyPolicy: "root_or_complete",
      },
      {
        classId: "shared_living_memory_exact_human",
        authority: "shared_human_message",
        origin: "human",
        speakers: ["self", "other"],
        phases: ["human"],
        selectionLanes: ["required_exact"],
        requirements: ["mandatory"],
        temporalRule: "strictly_before_cutoff",
        dependencyPolicy: "root_or_complete",
      },
    ],
    sourceQuotas: [
      currentSourceQuota("shared_human_message"),
      {
        quotaId: "shared_living_memory_exact",
        filter: { authorities: ["shared_human_message"] },
        minItems: 2,
        maxItems: 8,
      },
      ...(["self", "other"] as const).map((speaker) => ({
        quotaId: `shared_living_memory_${speaker}`,
        filter: {
          authorities: ["shared_human_message"] as const,
          speakers: [speaker],
        },
        minItems: 1,
        maxItems: 8,
      })),
    ],
    sourceGroupBudgets: [
      sourceGroupBudget(
        "shared_living_memory_exact",
        ["current_human", "required_exact"],
        8,
        16_000,
      ),
    ],
    receiptVisibility: "shared_aggregate",
    continuityPropagationCeiling: "prohibited",
    historicalAiPolicy: "prohibited_until_provider_profile_registry",
    providerReplayPolicy: "prohibited",
    allowedContextStatuses: activeOnly,
    allowedContinuityEligibilityCeilings: ["exact_only"],
    unresolvedContinuityEligibilityPolicy: "prohibited",
    participantSetRule: "required",
    contextSegmentRule: "forbidden",
    allowedCharterModes: [null],
    constraintPolicy: {
      id: "shared_living_memory_checkpoint_constraints_v1",
      allowedProposedActions: ["review_proposal", "continue_without_ai"],
      prohibitedEffects: allProhibitedEffects,
    },
    budget: budget("AI-SHR-MEMORY-001", 8, 16_000),
  },
} as const satisfies Record<
  Exclude<
    ModelInputVNextProfileId,
    | "private_conversation_personal_support_v1"
    | "shared_direct_mention_relationship_support_v1"
  >,
  ModelInputVNextTaskProfile
>;

export const modelInputVNextTaskProfiles = {
  ...baseModelInputVNextTaskProfiles,
  private_conversation_personal_support_v1: {
    ...baseModelInputVNextTaskProfiles.private_conversation_v3,
    taskConfiguration: taskConfigurationForPrompt("AI-PRI-CONVERSE-001", "p2"),
    inputProfileId: "private_conversation_personal_support_v1",
    unresolvedContinuityEligibilityPolicy: "prohibited",
    constraintPolicy: {
      ...baseModelInputVNextTaskProfiles.private_conversation_v3
        .constraintPolicy,
      id: "private_conversation_personal_support_constraints_v1",
      prohibitedEffects: [
        ...baseModelInputVNextTaskProfiles.private_conversation_v3
          .constraintPolicy.prohibitedEffects,
        "diagnose",
      ],
    },
  },
  shared_direct_mention_relationship_support_v1: {
    ...baseModelInputVNextTaskProfiles.shared_direct_mention_v2,
    taskConfiguration: taskConfigurationForPrompt("AI-SHR-CONVERSE-001", "p2"),
    inputProfileId: "shared_direct_mention_relationship_support_v1",
    sourceClasses: [
      ...baseModelInputVNextTaskProfiles.shared_direct_mention_v2.sourceClasses,
      ...(
        [
          "shared_fact",
          "shared_perspective",
          "shared_dispute",
          "shared_agreement",
        ] as const
      ).map((authority) => ({
        classId: `shared_direct_mention_relationship_${authority}`,
        authority,
        origin: "governed" as const,
        speakers: ["self", "other", "joint"] as const,
        phases: ["governed"] as const,
        selectionLanes: ["governed_state"] as const,
        requirements: ["optional"] as const,
        temporalRule: "at_or_before_cutoff" as const,
        dependencyPolicy: "complete_nonempty" as const,
      })),
    ],
    sourceGroupBudgets: [
      ...baseModelInputVNextTaskProfiles.shared_direct_mention_v2
        .sourceGroupBudgets,
      sourceGroupBudget(
        "shared_direct_mention_relationship_evidence",
        ["governed_state"],
        8,
        8_000,
      ),
    ],
    constraintPolicy: {
      ...baseModelInputVNextTaskProfiles.shared_direct_mention_v2
        .constraintPolicy,
      id: "shared_direct_mention_relationship_support_constraints_v1",
    },
    budget: {
      ...budget("AI-SHR-CONVERSE-001", 24, 24_000),
      maxInputItems: 33,
    },
  },
} as const satisfies Record<
  ModelInputVNextProfileId,
  ModelInputVNextTaskProfile
>;
