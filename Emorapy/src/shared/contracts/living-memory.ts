export const livingMemoryKernelRevision = "living_memory_kernel.v1" as const;
export const livingMemoryConsentContractVersion =
  "living_memory_service_consent.v1" as const;
export const livingMemoryRelationshipDecisionContractVersion =
  "living_memory_relationship_decision.v1" as const;
export const livingMemoryProjectionPolicyVersion =
  "living_memory_projection.v1" as const;

export const livingMemoryScopes = ["owner_private", "relationship"] as const;
export const livingMemoryStates = [
  "provisional",
  "active",
  "rejected",
  "withdrawn",
  "invalidated",
  "expired",
] as const;
export const livingMemoryVersionOriginKinds = [
  "owner_direct",
  "private_model_extracted",
  "shared_model_extracted",
] as const;
export const livingMemoryTimeHorizons = ["episodic", "semantic"] as const;
export const livingMemoryClasses = [
  "communication_preference",
  "support_preference",
  "value",
  "goal",
  "need",
  "boundary",
  "sensitivity",
  "strength",
  "coping_strategy",
  "owner_attributed_perspective",
  "relationship_support_pattern",
  "unresolved_hypothesis",
] as const;
export const directOwnerPrivateMemoryClasses = [
  "communication_preference",
  "support_preference",
  "value",
  "goal",
  "need",
  "boundary",
  "sensitivity",
  "strength",
  "coping_strategy",
  "owner_attributed_perspective",
] as const;
export const livingMemorySensitivities = [
  "low",
  "moderate",
  "high",
  "restricted",
] as const;
export const livingMemoryAssertionAuthorities = [
  "owner_self_statement",
  "owner_attributed_perspective",
  "provisional_inference",
  "shared_visible_observation",
  "bilateral_shared_fact",
  "bilateral_shared_agreement",
] as const;
export const livingMemoryPurposes = [
  "private_support",
  "personal_model_maintenance",
  "relationship_model_maintenance",
  "shared_support_adaptation",
  "owner_private_shared_sidecar",
] as const;
export const livingMemoryConsumers = [
  "private_support_compiler",
  "personal_model_compiler",
  "relationship_model_compiler",
  "shared_relationship_support_compiler",
  "participant_support_advisor",
  "relationship_support_advisor",
  "owner_private_sidecar",
] as const;
export const livingMemorySourceKinds = [
  "owner_entry",
  "private_message",
  "room_message",
  "legacy_personal_context",
  "legacy_private_memory",
  "legacy_shared_memory",
  "context_capsule",
] as const;
export const livingMemoryDependencyRoles = [
  "primary_source",
  "corroborating_source",
  "owner_confirmation",
] as const;
export const livingMemoryProjectionKinds = [
  "personal_model",
  "relationship_model",
] as const;
export const livingMemoryProjectionStates = ["current", "stale"] as const;

export type LivingMemoryScope = (typeof livingMemoryScopes)[number];
export type LivingMemoryState = (typeof livingMemoryStates)[number];
export type LivingMemoryVersionOriginKind =
  (typeof livingMemoryVersionOriginKinds)[number];
export type LivingMemoryTimeHorizon = (typeof livingMemoryTimeHorizons)[number];
export type LivingMemoryClass = (typeof livingMemoryClasses)[number];
export type LivingMemorySensitivity =
  (typeof livingMemorySensitivities)[number];
export type LivingMemoryAssertionAuthority =
  (typeof livingMemoryAssertionAuthorities)[number];
export type LivingMemoryPurpose = (typeof livingMemoryPurposes)[number];
export type LivingMemoryConsumer = (typeof livingMemoryConsumers)[number];
export type LivingMemorySourceKind = (typeof livingMemorySourceKinds)[number];
export type LivingMemoryDependencyRole =
  (typeof livingMemoryDependencyRoles)[number];
export type LivingMemoryProjectionKind =
  (typeof livingMemoryProjectionKinds)[number];
export type LivingMemoryProjectionState =
  (typeof livingMemoryProjectionStates)[number];

export type LivingMemoryTarget =
  | Readonly<{
      scope: "owner_private";
      ownerUserId: string;
      subjectUserId: string;
      relationshipId: null;
    }>
  | Readonly<{
      scope: "relationship";
      ownerUserId: null;
      subjectUserId: string | null;
      relationshipId: string;
    }>;

export type LivingMemoryDependency = Readonly<{
  sourceKind: LivingMemorySourceKind;
  sourceId: string;
  sourceVersion: number;
  sourceContentHash: string;
  sourceOwnerUserId: string | null;
  relationshipId: string | null;
  role: LivingMemoryDependencyRole;
}>;

export type LivingMemoryAtom = Readonly<{
  statement: string;
  supportImplication: string;
  memoryClass: LivingMemoryClass;
  sensitivity: LivingMemorySensitivity;
  assertionAuthority: LivingMemoryAssertionAuthority;
  timeHorizon: LivingMemoryTimeHorizon;
  confidencePermille: number;
  sourceDiversity: number;
  purposes: readonly LivingMemoryPurpose[];
  consumers: readonly LivingMemoryConsumer[];
  providerExposure: "eligible" | "withheld";
  reviewAt: string | null;
  expiresAt: string | null;
}>;

export type LivingMemoryVersionOrigin =
  | Readonly<{
      kind: "owner_direct";
      privateModelRunId: null;
    }>
  | Readonly<{
      kind: "private_model_extracted";
      privateModelRunId: string;
    }>
  | Readonly<{
      kind: "shared_model_extracted";
      privateModelRunId: null;
      sharedModelRunId: string;
    }>;

export type LivingMemoryItemView = LivingMemoryTarget &
  Readonly<{
    id: string;
    version: number;
    state: LivingMemoryState;
    versionOrigin: LivingMemoryVersionOrigin;
    atom: LivingMemoryAtom;
    dependencies: readonly LivingMemoryDependency[];
    createdAt: string;
    updatedAt: string;
    withdrawnAt: string | null;
    invalidatedAt: string | null;
  }>;

export type LivingMemoryAuthorityView = Readonly<{
  ownerUserId: string;
  contractVersion: typeof livingMemoryConsentContractVersion;
  version: number;
  state: "granted" | "withdrawn";
  grantedAt: string;
  withdrawnAt: string | null;
}>;

export type LivingMemoryRelationshipDecisionView = Readonly<{
  id: string;
  itemId: string;
  itemVersion: number;
  relationshipId: string;
  actorUserId: string;
  decision: "accept" | "decline";
  relationshipVersion: number;
  participantVersion: number;
  memoryAuthorityVersion: number | null;
  contractVersion: typeof livingMemoryRelationshipDecisionContractVersion;
  createdAt: string;
}>;

export type LivingMemoryRelationshipResolutionView = Readonly<{
  itemId: string;
  proposalVersion: number;
  resultingVersion: number;
  relationshipId: string;
  outcome: "accepted" | "declined";
  decisionIds: readonly string[];
  resolvedAt: string;
}>;

export type LivingMemoryRelationshipGovernanceView = Readonly<{
  item: LivingMemoryItemView;
  decisions: readonly LivingMemoryRelationshipDecisionView[];
  resolution: LivingMemoryRelationshipResolutionView | null;
}>;

export type LivingMemoryProjectionEntry = Readonly<{
  sourceAuthority:
    | "living_memory"
    | "legacy_personal_context"
    | "legacy_private_memory"
    | "legacy_shared_memory";
  sourceId: string;
  sourceVersion: number;
  sourceContentHash: string;
  memoryClass: LivingMemoryClass;
  statement: string;
  supportImplication: string;
  sensitivity: LivingMemorySensitivity;
  assertionAuthority: LivingMemoryAssertionAuthority;
}>;

export type LivingMemoryProjectionSnapshot = Readonly<{
  policyVersion: typeof livingMemoryProjectionPolicyVersion;
  kind: LivingMemoryProjectionKind;
  ownerUserId: string | null;
  relationshipId: string | null;
  entries: readonly LivingMemoryProjectionEntry[];
}>;

export type LivingMemoryProjectionView = Readonly<{
  id: string;
  version: number;
  state: LivingMemoryProjectionState;
  snapshot: LivingMemoryProjectionSnapshot;
  createdAt: string;
  updatedAt: string;
}>;

export type LegacyMemoryAdapterEntry = LivingMemoryProjectionEntry &
  Readonly<{
    ownerUserId: string | null;
    relationshipId: string | null;
  }>;

export type LivingMemoryActorReadModel = Readonly<{
  kernelRevision: typeof livingMemoryKernelRevision;
  authority: LivingMemoryAuthorityView | null;
  items: readonly LivingMemoryItemView[];
  personalProjection: LivingMemoryProjectionView | null;
  relationshipProjections: readonly LivingMemoryProjectionView[];
  legacyEntries: readonly LegacyMemoryAdapterEntry[];
  featureState: "disabled" | "enabled";
}>;
