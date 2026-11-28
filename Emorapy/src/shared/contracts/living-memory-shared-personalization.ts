export const sharedPersonalizationContractVersion =
  "shared_personalization.v1" as const;
export const sharedPersonalizationDataClassPolicyVersion =
  "shared_personalization_data_classes.v1" as const;
export const sharedPersonalizationProviderPolicyVersion =
  "shared_personalization_provider_policy.v1" as const;
export const sharedPersonalizationPurpose =
  "shared_support_adaptation" as const;
export const livingMemorySupportEnvelopePolicyVersion =
  "living_memory_support_envelope.v1" as const;
export const livingMemoryRoomSupportPolicyVersion =
  "living_memory_room_support_policy.v1" as const;

export const sharedPersonalizationEligibleParticipantMemoryClasses = [
  "communication_preference",
  "support_preference",
  "value",
  "need",
  "boundary",
  "sensitivity",
  "strength",
  "coping_strategy",
] as const;

export type LivingMemorySupportEnvelope = Readonly<{
  policyVersion: typeof livingMemorySupportEnvelopePolicyVersion;
  role: "non_evidence_support_envelope";
  pacing: "standard" | "one_step";
  acknowledgementOrder: "standard" | "impact_before_explanation";
  questionLoad: "standard" | "at_most_one";
  resolutionPressure: "standard" | "no_immediate_resolution";
  wordingDirectness: "balanced" | "gentle";
}>;

export type LivingMemoryRoomSupportPolicy = Readonly<{
  policyVersion: typeof livingMemoryRoomSupportPolicyVersion;
  role: "actor_free_non_evidence_room_policy";
  pacing: LivingMemorySupportEnvelope["pacing"];
  acknowledgementOrder: LivingMemorySupportEnvelope["acknowledgementOrder"];
  questionLoad: LivingMemorySupportEnvelope["questionLoad"];
  resolutionPressure: LivingMemorySupportEnvelope["resolutionPressure"];
  wordingDirectness: LivingMemorySupportEnvelope["wordingDirectness"];
}>;

export type SharedPersonalizationAuthorityView = Readonly<{
  relationshipId: string;
  ownerUserId: string;
  version: number;
  state: "granted" | "withdrawn";
  contractVersion: typeof sharedPersonalizationContractVersion;
  purpose: typeof sharedPersonalizationPurpose;
  dataClassPolicyVersion: typeof sharedPersonalizationDataClassPolicyVersion;
  providerPolicyVersion: typeof sharedPersonalizationProviderPolicyVersion;
  relationshipVersion: number;
  participantVersion: number;
  memoryAuthorityVersion: number;
  grantedAt: string;
  withdrawnAt: string | null;
}>;

export type SharedPersonalizationAuthorityCompilation = Readonly<{
  relationshipId: string;
  relationshipVersion: number;
  contractVersion: typeof sharedPersonalizationContractVersion;
  purpose: typeof sharedPersonalizationPurpose;
  dataClassPolicyVersion: typeof sharedPersonalizationDataClassPolicyVersion;
  providerPolicyVersion: typeof sharedPersonalizationProviderPolicyVersion;
  authorityDigest: string;
  participants: readonly [
    Readonly<{
      ownerUserId: string;
      participantVersion: number;
      memoryAuthorityId: string;
      memoryAuthorityVersion: number;
      sharedPersonalizationAuthorityId: string;
      sharedPersonalizationAuthorityVersion: number;
    }>,
    Readonly<{
      ownerUserId: string;
      participantVersion: number;
      memoryAuthorityId: string;
      memoryAuthorityVersion: number;
      sharedPersonalizationAuthorityId: string;
      sharedPersonalizationAuthorityVersion: number;
    }>,
  ];
}>;
