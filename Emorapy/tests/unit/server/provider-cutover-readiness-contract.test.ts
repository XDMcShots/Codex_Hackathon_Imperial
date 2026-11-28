import { afterEach, describe, expect, it, vi } from "vitest";

import {
  freezeProviderCutoverReadinessContract,
  frozenProviderCutoverReadinessContract,
  providerCutoverActivationGates,
  providerCutoverReadinessContractDigest,
} from "@/server/ai/provider-control/provider-cutover-readiness-contract";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("CTX-FND-002E6 provider cutover readiness contract", () => {
  it("[EMO-CTX-PROVIDER-111] binds the exact E1-E5 foundation receipts and scoped parent result", () => {
    const { contract } = frozenProviderCutoverReadinessContract;

    expect(
      contract.foundationEvidence.map((receipt) => receipt.increment),
    ).toEqual([
      "ctx_fnd_002e1",
      "ctx_fnd_002e2",
      "ctx_fnd_002e3",
      "ctx_fnd_002e4",
      "ctx_fnd_002e5",
    ]);
    expect(
      contract.foundationEvidence.every(
        (receipt) => receipt.status === "exact_source_verified",
      ),
    ).toBe(true);
    expect(contract.closure).toEqual({
      result: "integrated_for_fictional_local_and_cutover_contract_scope",
      productionReadiness: "not_claimed",
      runtimeReachability: "none",
      winner: "unselected",
      activation: "blocked_until_every_future_gate_is_satisfied",
    });
  });

  it("[EMO-CTX-PROVIDER-112] separates possible winner endpoints from fictional-only Files and Batch", () => {
    const boundary =
      frozenProviderCutoverReadinessContract.contract.endpointBoundary;

    expect(boundary.conditionalProduction).toEqual([
      "responses",
      "responses_input_tokens_if_frozen_policy_requires",
    ]);
    expect(boundary.fictionalEvaluationOnly).toEqual(["files", "batches"]);
    expect(boundary.realUserFilesOrBatchData).toBe("forbidden");
    expect(boundary.prohibitedFromProductRuntime).toContain(
      "provider_conversations",
    );
    expect(boundary.prohibitedFromProductRuntime).toContain(
      "standalone_compact",
    );
  });

  it("[EMO-CTX-PROVIDER-113] retains one legacy authority and forbids parallel active production paths", () => {
    expect(
      frozenProviderCutoverReadinessContract.contract.productionAuthority,
    ).toEqual({
      current: "repaired_legacy_exact_dispatch_only",
      winnerIntegration: "later_single_selected_winner_only",
      parallelActivePaths: "forbidden",
      fallbackTruth: "one_canonical_authority_source",
    });
  });

  it("[EMO-CTX-PROVIDER-114] requires exact source, configuration, migration, lifecycle, and hosted gates", () => {
    const ids =
      frozenProviderCutoverReadinessContract.contract.activationGates.map(
        (gate) => gate.id,
      );

    for (const required of [
      "source_and_artifact_identity",
      "configuration_and_feature_flags",
      "migration_and_rollback_compatibility",
      "private_and_shared_authority_lifecycle",
      "hosted_exact_source_evidence",
    ]) {
      expect(ids).toContain(required);
    }
  });

  it("[EMO-CTX-PROVIDER-115] keeps effective retention and real-user processor posture unresolved", () => {
    const posture =
      frozenProviderCutoverReadinessContract.contract.privacyAndCredentials;

    expect(posture.dataTrainingDefault).toBe(
      "provider_api_default_no_training",
    );
    expect(posture.effectiveRetention).toBe(
      "must_be_verified_before_authorization",
    );
    expect(posture.dataResidency).toBe(
      "must_be_selected_and_verified_if_required",
    );
    expect(posture.processorReview).toBe(
      "required_before_real_user_processing",
    );
  });

  it("[EMO-CTX-PROVIDER-116] freezes least-privilege secret storage and safe rotation requirements", () => {
    const posture =
      frozenProviderCutoverReadinessContract.contract.privacyAndCredentials;

    expect(posture.credentialOwner).toBe(
      "project_scoped_nonhuman_service_account",
    );
    expect(posture.permissions).toBe("narrowest_required_endpoint_permissions");
    expect(posture.storage).toBe("approved_secret_manager_only");
    expect(posture.repositorySecrets).toBe("forbidden");
    expect(posture.rotation).toBe("overlap_verify_then_revoke_old");
  });

  it("[EMO-CTX-PROVIDER-117] requires content-safe telemetry plus named alert, support, and incident owners", () => {
    const operations =
      frozenProviderCutoverReadinessContract.contract.operations;

    expect(operations.contentSafeTelemetry).toEqual([
      "client_request_id",
      "provider_request_id",
      "latency",
      "error_class",
      "rate_limit_headers",
      "token_and_cost_truth",
      "breaker_state",
      "delivery_unknown",
    ]);
    expect(operations.contentOrSecretTelemetry).toBe("forbidden");
    expect(operations.namedAlertRecipient).toBe("required");
    expect(operations.namedSupportOwner).toBe("required");
    expect(operations.namedIncidentOwner).toBe("required");
  });

  it("[EMO-CTX-PROVIDER-118] preserves terminal delivery uncertainty and bounded non-destructive rollback", () => {
    const { requestAndDelivery, rollback } =
      frozenProviderCutoverReadinessContract.contract;

    expect(requestAndDelivery).toMatchObject({
      store: false,
      automaticTruncation: "disabled",
      sdkRetries: 0,
      deliveryUnknown: "terminal_no_automatic_replay",
      clientRequestId: "content_safe_unique_ascii_max_512",
      providerRequestId: "capture_when_returned",
    });
    expect(rollback).toEqual({
      firstAction: "disable_selected_winner_path",
      fallback: "last_verified_legacy_exact_path",
      preserveExposureAndBudgetTruth: true,
      destructiveCleanup: "forbidden",
      migrationRollback: "preverified_non_destructive_only",
      trafficExpansionOnGateFailure: "stop",
    });
  });

  it("[EMO-CTX-PROVIDER-119] keeps paid evaluation and deployment traffic behind separate authorization stops", () => {
    const { activationGates, authorizationStops } =
      frozenProviderCutoverReadinessContract.contract;

    expect(activationGates).toHaveLength(providerCutoverActivationGates.length);
    expect(
      activationGates.every(
        (gate) => gate.state === "future_evidence_required",
      ),
    ).toBe(true);
    expect(authorizationStops.providerEvaluation).toBe(
      "explicit_package_and_product_owner_authorization_required",
    );
    expect(authorizationStops.deploymentAndTraffic).toBe(
      "separate_explicit_package_and_product_owner_authorization_required",
    );
    expect(authorizationStops.callerBooleanReadiness).toBe(
      "never_authoritative",
    );
  });

  it("[EMO-CTX-PROVIDER-120] is immutable, digest-bound, zero-network, and rejects receipt or gate drift", () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    const frozen = frozenProviderCutoverReadinessContract;

    expect(Object.isFrozen(frozen)).toBe(true);
    expect(Object.isFrozen(frozen.contract)).toBe(true);
    expect(Object.isFrozen(frozen.contract.activationGates)).toBe(true);
    expect(frozen.digest).toBe(providerCutoverReadinessContractDigest);
    expect(fetch).not.toHaveBeenCalled();

    const receiptDrift = structuredClone(frozen.contract) as unknown as Record<
      string,
      unknown
    >;
    const receipts = receiptDrift.foundationEvidence as Array<
      Record<string, unknown>
    >;
    receipts[0]!.implementationCommit = "0".repeat(40);
    expect(() =>
      freezeProviderCutoverReadinessContract(receiptDrift as never),
    ).toThrow("Foundation evidence must match the exact E1-E5 receipts.");

    const gateDrift = structuredClone(frozen.contract) as unknown as Record<
      string,
      unknown
    >;
    const gates = gateDrift.activationGates as Array<Record<string, unknown>>;
    gates.reverse();
    expect(() =>
      freezeProviderCutoverReadinessContract(gateDrift as never),
    ).toThrow("Activation gates must match the frozen ordered contract.");
  });
});
