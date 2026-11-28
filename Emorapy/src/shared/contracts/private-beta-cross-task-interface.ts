export const privateBetaCrossTaskInterfaceVersion =
  "private_beta_cross_task_interface_v1" as const;

export const privateBetaAuthorityDimensions = [
  "session_access",
  "relationship_authority",
  "future_processing",
  "ordinary_shared_facilitation",
  "beta_eligibility",
] as const;

export const privateBetaReductionStates = [
  "session_access_denied",
  "relationship_authority_denied",
  "future_processing_denied",
  "ordinary_shared_facilitation_denied",
  "beta_eligibility_denied",
] as const;

const preserveEveryReduction = [...privateBetaReductionStates] as const;

export const privateBetaCrossTaskInterface = {
  version: privateBetaCrossTaskInterfaceVersion,
  runtimeAuthority: "none",
  authorityDimensions: privateBetaAuthorityDimensions,
  reductionStates: privateBetaReductionStates,
  transitions: [
    {
      id: "identity_recovery_completed",
      owner: "PB-001",
      establishes: [],
      preserves: preserveEveryReduction,
      permittedCreation: "new_verified_session_same_principal_only",
    },
    {
      id: "session_revoked",
      owner: "PB-001",
      establishes: ["session_access_denied"],
      preserves: preserveEveryReduction,
      permittedCreation: null,
    },
    {
      id: "relationship_unlinked",
      owner: "PB-001",
      establishes: [
        "relationship_authority_denied",
        "ordinary_shared_facilitation_denied",
      ],
      preserves: preserveEveryReduction,
      permittedCreation: null,
    },
    {
      id: "future_processing_withdrawn",
      owner: "PB-002",
      establishes: ["future_processing_denied"],
      preserves: preserveEveryReduction,
      permittedCreation: null,
    },
    {
      id: "account_deletion_requested",
      owner: "PB-002",
      establishes: ["future_processing_denied", "beta_eligibility_denied"],
      preserves: preserveEveryReduction,
      permittedCreation: null,
    },
    {
      id: "private_stop_activated",
      owner: "PB-003",
      establishes: ["ordinary_shared_facilitation_denied"],
      preserves: preserveEveryReduction,
      permittedCreation: null,
    },
    {
      id: "adult_eligibility_lost_or_unknown",
      owner: "PB-001",
      establishes: ["beta_eligibility_denied"],
      preserves: preserveEveryReduction,
      permittedCreation: null,
    },
  ],
  reentryRules: [
    { dimension: "session_access", rule: "new_verified_session_only" },
    {
      dimension: "relationship_authority",
      rule: "new_bilateral_relationship_authority_only",
    },
    {
      dimension: "future_processing",
      rule: "new_explicit_purpose_specific_authority_only",
    },
    {
      dimension: "ordinary_shared_facilitation",
      rule: "later_approved_exact_resume_contract_only",
    },
    {
      dimension: "beta_eligibility",
      rule: "new_verified_eligibility_evidence_only",
    },
  ],
  betaEligibility: {
    requiredState: "verified_adult",
    unknownState: "deny_beta_access",
    verificationMethod: "unselected_named_human_decision",
  },
  userVisibleNotification: {
    semantic: "neutral",
    forbiddenFacts: [
      "reducing_actor_identity",
      "private_reason",
      "private_content",
      "partner_private_data",
      "diagnosis_or_risk_inference",
    ],
  },
  auditReceipt: {
    contentPolicy: "content_free",
    requiredClasses: [
      "opaque_operation_identity",
      "opaque_subject_identity",
      "target_version_or_epoch",
      "resulting_state",
      "occurred_at",
    ],
    forbiddenClasses: [
      "raw_content",
      "display_name",
      "email_or_recovery_contact",
      "connection_code",
      "private_reason",
      "partner_private_data",
    ],
    retention: "unselected_named_human_decision",
  },
  unresolvedSelections: [
    { id: "identity_provider_and_recovery_contact", owner: "PB-001" },
    { id: "adult_verification_method", owner: "PB-001" },
    { id: "legal_basis_and_special_category_treatment", owner: "PB-002" },
    { id: "per_data_class_retention_deletion_and_backup", owner: "PB-002" },
    { id: "processor_notice_and_audit_retention", owner: "PB-002" },
    { id: "launch_locale_resources_and_limitations", owner: "PB-003" },
    { id: "support_response_target_and_incident_owner", owner: "PB-003" },
    { id: "moderation_and_guardrails_policy", owner: "PB-003" },
    { id: "monitoring_destination_and_spend_ceiling", owner: "REL-001" },
    { id: "rollback_window_and_domain_cutover", owner: "REL-001" },
  ].map((selection) => ({
    ...selection,
    state: "requires_named_human_decision" as const,
  })),
} as const;

export type PrivateBetaCrossTaskInterface =
  typeof privateBetaCrossTaskInterface;

export type PrivateBetaCrossTaskInterfaceEvaluation = Readonly<
  | { admitted: true; reason: "exact_runtime_inert_interface" }
  | { admitted: false; reason: "interface_drift" }
>;

export function evaluatePrivateBetaCrossTaskInterface(
  candidate: unknown,
): PrivateBetaCrossTaskInterfaceEvaluation {
  return JSON.stringify(candidate) ===
    JSON.stringify(privateBetaCrossTaskInterface)
    ? { admitted: true, reason: "exact_runtime_inert_interface" }
    : { admitted: false, reason: "interface_drift" };
}
