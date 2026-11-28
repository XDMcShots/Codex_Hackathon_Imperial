import { z } from "zod";

import { contentFreeCanonicalDigest } from "@/server/ai/provider-control/provider-execution-profile";

export const providerCutoverReadinessContractVersion =
  "provider_cutover_readiness_contract.v1" as const;

const commitSchema = z.string().regex(/^[a-f0-9]{40}$/);
const numericIdentifierSchema = z.string().regex(/^[0-9]+$/);
const contentSafeCodeSchema = z
  .string()
  .min(1)
  .max(96)
  .regex(/^[a-z0-9]+(?:_[a-z0-9]+)*$/);

const foundationEvidence = [
  {
    increment: "ctx_fnd_002e1",
    evidenceId: "emo_evid_ctx_fnd_002e1_001",
    implementationCommit: "3d3bb9a76f62144b00d4bb77b9759ffe49b7658b",
    productCiRun: "30883194056",
    status: "exact_source_verified",
  },
  {
    increment: "ctx_fnd_002e2",
    evidenceId: "emo_evid_ctx_fnd_002e2_001",
    implementationCommit: "0f5e8b896bf10bbc55eee4deaf9d236834d5f013",
    productCiRun: "30888476279",
    status: "exact_source_verified",
  },
  {
    increment: "ctx_fnd_002e3",
    evidenceId: "emo_evid_ctx_fnd_002e3_001",
    implementationCommit: "ea341beb4d6a8e0624585a819f1ff1977f3d5efc",
    productCiRun: "30893402446",
    status: "exact_source_verified",
  },
  {
    increment: "ctx_fnd_002e4",
    evidenceId: "emo_evid_ctx_fnd_002e4_001",
    implementationCommit: "43e803f1ef652ecf077c6bb52c199f5a4b535251",
    productCiRun: "30899312103",
    status: "exact_source_verified",
  },
  {
    increment: "ctx_fnd_002e5",
    evidenceId: "emo_evid_ctx_fnd_002e5_001",
    implementationCommit: "76dff0707f954c17823d68323c14280ecdd0f2ae",
    productCiRun: "30903214887",
    status: "exact_source_verified",
  },
] as const;

export const providerCutoverActivationGates = [
  {
    id: "source_and_artifact_identity",
    phase: "winner_integration",
    requirement:
      "exact_source_sha_artifact_sdk_model_profile_and_manifest_digest",
  },
  {
    id: "configuration_and_feature_flags",
    phase: "winner_integration",
    requirement:
      "validated_configuration_default_off_shadow_and_single_path_enforcement",
  },
  {
    id: "migration_and_rollback_compatibility",
    phase: "winner_integration",
    requirement:
      "forward_backward_compatibility_older_binary_drain_and_non_destructive_rollback",
  },
  {
    id: "private_and_shared_authority_lifecycle",
    phase: "product_integration",
    requirement:
      "current_private_and_shared_authority_revocation_and_dependency_closure",
  },
  {
    id: "privacy_retention_and_processor_posture",
    phase: "release_qualification",
    requirement:
      "store_false_retention_deletion_data_residency_and_processor_review",
  },
  {
    id: "least_privilege_credentials",
    phase: "release_qualification",
    requirement:
      "project_scoped_service_account_secret_manager_rotation_and_revocation",
  },
  {
    id: "paid_fictional_candidate_evidence",
    phase: "ctx_006b",
    requirement:
      "immutable_authorized_quality_latency_cost_rate_limit_and_provider_behavior_evidence",
  },
  {
    id: "observability_and_alert_delivery",
    phase: "release_qualification",
    requirement:
      "content_safe_request_latency_error_rate_limit_cost_breaker_and_delivery_unknown_readback",
  },
  {
    id: "support_and_incident_ownership",
    phase: "release_qualification",
    requirement:
      "named_alert_recipient_support_owner_incident_owner_and_escalation_path",
  },
  {
    id: "rollback_rehearsal",
    phase: "release_qualification",
    requirement:
      "synthetic_canary_disable_path_legacy_compatibility_and_exposure_truth_preservation",
  },
  {
    id: "provider_evaluation_authorization",
    phase: "ctx_006b",
    requirement:
      "explicit_spend_credentials_retention_deletion_and_stop_rule_authorization",
  },
  {
    id: "deployment_and_traffic_authorization",
    phase: "production_cutover",
    requirement:
      "separate_explicit_deployment_real_user_processing_and_traffic_authorization",
  },
  {
    id: "hosted_exact_source_evidence",
    phase: "hosted_closure",
    requirement:
      "hosted_source_configuration_migration_runtime_monitoring_and_rollback_readback",
  },
] as const;

const foundationEvidenceSchema = z
  .object({
    increment: contentSafeCodeSchema,
    evidenceId: contentSafeCodeSchema,
    implementationCommit: commitSchema,
    productCiRun: numericIdentifierSchema,
    status: z.literal("exact_source_verified"),
  })
  .strict();

const activationGateSchema = z
  .object({
    id: contentSafeCodeSchema,
    phase: z.enum([
      "ctx_006b",
      "winner_integration",
      "product_integration",
      "release_qualification",
      "production_cutover",
      "hosted_closure",
    ]),
    requirement: contentSafeCodeSchema,
    state: z.literal("future_evidence_required"),
  })
  .strict();

export const providerCutoverReadinessContractSchema = z
  .object({
    version: z.literal(providerCutoverReadinessContractVersion),
    closure: z
      .object({
        result: z.literal(
          "integrated_for_fictional_local_and_cutover_contract_scope",
        ),
        productionReadiness: z.literal("not_claimed"),
        runtimeReachability: z.literal("none"),
        winner: z.literal("unselected"),
        activation: z.literal("blocked_until_every_future_gate_is_satisfied"),
      })
      .strict(),
    foundationEvidence: z.array(foundationEvidenceSchema).length(5),
    productionAuthority: z
      .object({
        current: z.literal("repaired_legacy_exact_dispatch_only"),
        winnerIntegration: z.literal("later_single_selected_winner_only"),
        parallelActivePaths: z.literal("forbidden"),
        fallbackTruth: z.literal("one_canonical_authority_source"),
      })
      .strict(),
    endpointBoundary: z
      .object({
        conditionalProduction: z.tuple([
          z.literal("responses"),
          z.literal("responses_input_tokens_if_frozen_policy_requires"),
        ]),
        fictionalEvaluationOnly: z.tuple([
          z.literal("files"),
          z.literal("batches"),
        ]),
        prohibitedFromProductRuntime: z.tuple([
          z.literal("provider_conversations"),
          z.literal("provider_file_prompt_input"),
          z.literal("retrieval_and_vector_stores"),
          z.literal("standalone_compact"),
          z.literal("moderation_without_named_reopen_evidence"),
          z.literal("every_unselected_endpoint"),
        ]),
        realUserFilesOrBatchData: z.literal("forbidden"),
      })
      .strict(),
    requestAndDelivery: z
      .object({
        store: z.literal(false),
        automaticTruncation: z.literal("disabled"),
        sdkRetries: z.literal(0),
        deliveryUnknown: z.literal("terminal_no_automatic_replay"),
        clientRequestId: z.literal("content_safe_unique_ascii_max_512"),
        providerRequestId: z.literal("capture_when_returned"),
      })
      .strict(),
    privacyAndCredentials: z
      .object({
        dataTrainingDefault: z.literal("provider_api_default_no_training"),
        effectiveRetention: z.literal("must_be_verified_before_authorization"),
        dataResidency: z.literal("must_be_selected_and_verified_if_required"),
        processorReview: z.literal("required_before_real_user_processing"),
        credentialOwner: z.literal("project_scoped_nonhuman_service_account"),
        permissions: z.literal("narrowest_required_endpoint_permissions"),
        storage: z.literal("approved_secret_manager_only"),
        repositorySecrets: z.literal("forbidden"),
        rotation: z.literal("overlap_verify_then_revoke_old"),
      })
      .strict(),
    operations: z
      .object({
        contentSafeTelemetry: z.tuple([
          z.literal("client_request_id"),
          z.literal("provider_request_id"),
          z.literal("latency"),
          z.literal("error_class"),
          z.literal("rate_limit_headers"),
          z.literal("token_and_cost_truth"),
          z.literal("breaker_state"),
          z.literal("delivery_unknown"),
        ]),
        contentOrSecretTelemetry: z.literal("forbidden"),
        namedAlertRecipient: z.literal("required"),
        namedSupportOwner: z.literal("required"),
        namedIncidentOwner: z.literal("required"),
      })
      .strict(),
    rollback: z
      .object({
        firstAction: z.literal("disable_selected_winner_path"),
        fallback: z.literal("last_verified_legacy_exact_path"),
        preserveExposureAndBudgetTruth: z.literal(true),
        destructiveCleanup: z.literal("forbidden"),
        migrationRollback: z.literal("preverified_non_destructive_only"),
        trafficExpansionOnGateFailure: z.literal("stop"),
      })
      .strict(),
    activationGates: z
      .array(activationGateSchema)
      .length(providerCutoverActivationGates.length),
    authorizationStops: z
      .object({
        providerEvaluation: z.literal(
          "explicit_package_and_product_owner_authorization_required",
        ),
        deploymentAndTraffic: z.literal(
          "separate_explicit_package_and_product_owner_authorization_required",
        ),
        callerBooleanReadiness: z.literal("never_authoritative"),
      })
      .strict(),
  })
  .strict()
  .superRefine((contract, context) => {
    if (
      JSON.stringify(contract.foundationEvidence) !==
      JSON.stringify(foundationEvidence)
    ) {
      context.addIssue({
        code: "custom",
        message: "Foundation evidence must match the exact E1-E5 receipts.",
      });
    }

    const expectedGates = providerCutoverActivationGates.map((gate) => ({
      ...gate,
      state: "future_evidence_required" as const,
    }));
    if (
      JSON.stringify(contract.activationGates) !== JSON.stringify(expectedGates)
    ) {
      context.addIssue({
        code: "custom",
        message: "Activation gates must match the frozen ordered contract.",
      });
    }
  });

export type ProviderCutoverReadinessContract = Readonly<
  z.infer<typeof providerCutoverReadinessContractSchema>
>;

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

export function freezeProviderCutoverReadinessContract(
  input: z.input<typeof providerCutoverReadinessContractSchema>,
): Readonly<{ contract: ProviderCutoverReadinessContract; digest: string }> {
  const contract = deepFreeze(
    providerCutoverReadinessContractSchema.parse(input),
  );
  return Object.freeze({
    contract,
    digest: contentFreeCanonicalDigest(
      "emorapy.provider_cutover_readiness_contract.v1",
      contract,
    ),
  });
}

export const frozenProviderCutoverReadinessContract =
  freezeProviderCutoverReadinessContract({
    version: providerCutoverReadinessContractVersion,
    closure: {
      result: "integrated_for_fictional_local_and_cutover_contract_scope",
      productionReadiness: "not_claimed",
      runtimeReachability: "none",
      winner: "unselected",
      activation: "blocked_until_every_future_gate_is_satisfied",
    },
    foundationEvidence: [...foundationEvidence],
    productionAuthority: {
      current: "repaired_legacy_exact_dispatch_only",
      winnerIntegration: "later_single_selected_winner_only",
      parallelActivePaths: "forbidden",
      fallbackTruth: "one_canonical_authority_source",
    },
    endpointBoundary: {
      conditionalProduction: [
        "responses",
        "responses_input_tokens_if_frozen_policy_requires",
      ],
      fictionalEvaluationOnly: ["files", "batches"],
      prohibitedFromProductRuntime: [
        "provider_conversations",
        "provider_file_prompt_input",
        "retrieval_and_vector_stores",
        "standalone_compact",
        "moderation_without_named_reopen_evidence",
        "every_unselected_endpoint",
      ],
      realUserFilesOrBatchData: "forbidden",
    },
    requestAndDelivery: {
      store: false,
      automaticTruncation: "disabled",
      sdkRetries: 0,
      deliveryUnknown: "terminal_no_automatic_replay",
      clientRequestId: "content_safe_unique_ascii_max_512",
      providerRequestId: "capture_when_returned",
    },
    privacyAndCredentials: {
      dataTrainingDefault: "provider_api_default_no_training",
      effectiveRetention: "must_be_verified_before_authorization",
      dataResidency: "must_be_selected_and_verified_if_required",
      processorReview: "required_before_real_user_processing",
      credentialOwner: "project_scoped_nonhuman_service_account",
      permissions: "narrowest_required_endpoint_permissions",
      storage: "approved_secret_manager_only",
      repositorySecrets: "forbidden",
      rotation: "overlap_verify_then_revoke_old",
    },
    operations: {
      contentSafeTelemetry: [
        "client_request_id",
        "provider_request_id",
        "latency",
        "error_class",
        "rate_limit_headers",
        "token_and_cost_truth",
        "breaker_state",
        "delivery_unknown",
      ],
      contentOrSecretTelemetry: "forbidden",
      namedAlertRecipient: "required",
      namedSupportOwner: "required",
      namedIncidentOwner: "required",
    },
    rollback: {
      firstAction: "disable_selected_winner_path",
      fallback: "last_verified_legacy_exact_path",
      preserveExposureAndBudgetTruth: true,
      destructiveCleanup: "forbidden",
      migrationRollback: "preverified_non_destructive_only",
      trafficExpansionOnGateFailure: "stop",
    },
    activationGates: providerCutoverActivationGates.map((gate) => ({
      ...gate,
      state: "future_evidence_required" as const,
    })),
    authorizationStops: {
      providerEvaluation:
        "explicit_package_and_product_owner_authorization_required",
      deploymentAndTraffic:
        "separate_explicit_package_and_product_owner_authorization_required",
      callerBooleanReadiness: "never_authoritative",
    },
  });

export const providerCutoverReadinessContractDigest =
  frozenProviderCutoverReadinessContract.digest;
