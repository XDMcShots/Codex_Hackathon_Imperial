import {
  countAssistedAdmissionDecisionVersion,
  type CountAssistedBranchDecision,
  type CountAssistedPostCountDecision,
  type CountAssistedPreCountDecision,
} from "@/server/ai/provider-control/count-assisted-admission-policy";
import { contentFreeCanonicalDigest } from "@/server/ai/provider-control/provider-execution-profile";
import type { ProviderRecoveryDisposition } from "@/shared/contracts/application-error";

export const countAssistedRecoverySourceVersion =
  "count_assisted_recovery_source.v1" as const;
export const countAssistedRecoveryAuthoritySnapshotVersion =
  "count_assisted_recovery_authority_snapshot.v1" as const;
export const countAssistedRecoveryProjectionVersion =
  "count_assisted_recovery_projection.v1" as const;

export type ProviderRecoveryApplicationErrorClass =
  | "request_too_large"
  | "rate_limited"
  | "model_budget_exhausted"
  | "model_unavailable"
  | "retryable_failure"
  | "delivery_unknown";

export type CountAssistedRecoveryCountAttemptTruth =
  | Readonly<{
      state: "not_attempted";
      costPosture: "not_exposed";
    }>
  | Readonly<{
      state: "count_completed";
      costPosture: "retained_unknown";
    }>
  | Readonly<{
      state: "failed" | "delivery_unknown";
      failureClass: string;
      costPosture: "retained_unknown";
    }>;

export type CountAssistedRecoverySourceInput = Readonly<{
  version: typeof countAssistedRecoverySourceVersion;
  decision: CountAssistedPreCountDecision | CountAssistedBranchDecision;
  countAttempt: CountAssistedRecoveryCountAttemptTruth;
}>;

export type FrozenCountAssistedRecoverySource = Readonly<{
  version: typeof countAssistedRecoverySourceVersion;
  decision: CountAssistedPreCountDecision | CountAssistedBranchDecision;
  countAttempt: CountAssistedRecoveryCountAttemptTruth;
  sourceDigest: string;
}>;

export type CountAssistedRecoveryAuthoritySnapshotInput = Readonly<{
  version: typeof countAssistedRecoveryAuthoritySnapshotVersion;
  futureGenerationAuthorized: boolean;
  inputChangingActionAvailable: boolean;
  originalTriggerIsLatest: boolean;
  visibleReplyExists: boolean;
  laterHumanTriggerExists: boolean;
  countGateAvailable: boolean;
  countBreakerClosed: boolean;
  budgetAuthorized: boolean;
}>;

export type FrozenCountAssistedRecoveryAuthoritySnapshot = Readonly<
  CountAssistedRecoveryAuthoritySnapshotInput & {
    snapshotDigest: string;
  }
>;

export type CountAssistedRecoveryProjection = Readonly<{
  version: typeof countAssistedRecoveryProjectionVersion;
  scope: "attempt" | "parent_run";
  applicationErrorClass: ProviderRecoveryApplicationErrorClass | null;
  recoveryDisposition: ProviderRecoveryDisposition;
  mayCauseAdditionalProviderExposure: boolean;
  restrictedDecisionDigest: string;
}>;

export class CountAssistedRecoveryProjectionError extends Error {
  readonly code: string;

  constructor(code: string) {
    super(code);
    this.name = "CountAssistedRecoveryProjectionError";
    this.code = code;
  }
}

const digestPattern = /^[a-f0-9]{64}$/;
const contentSafeCodePattern = /^[a-z0-9]+(?:_[a-z0-9]+)*$/;

function fail(code: string): never {
  throw new CountAssistedRecoveryProjectionError(code);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function requireExactKeys(
  value: unknown,
  expected: readonly string[],
  code: string,
): asserts value is Record<string, unknown> {
  if (!isRecord(value)) fail(code);
  const actual = Object.keys(value).sort();
  const wanted = [...expected].sort();
  if (
    actual.length !== wanted.length ||
    actual.some((key, index) => key !== wanted[index])
  ) {
    fail(code);
  }
}

function requireDigest(value: unknown, code: string): asserts value is string {
  if (typeof value !== "string" || !digestPattern.test(value)) fail(code);
}

function requireCode(value: unknown, code: string): asserts value is string {
  if (
    typeof value !== "string" ||
    value.length > 64 ||
    !contentSafeCodePattern.test(value)
  ) {
    fail(code);
  }
}

function requireSafeNonnegativeInteger(value: unknown, code: string): void {
  if (!Number.isSafeInteger(value) || (value as number) < 0) fail(code);
}

function requireBoolean(value: unknown, code: string): void {
  if (typeof value !== "boolean") fail(code);
}

function cloneValue<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map((entry) => cloneValue(entry)) as T;
  }
  if (isRecord(value)) {
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [key, cloneValue(entry)]),
    ) as T;
  }
  return value;
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const nested of Object.values(value)) deepFreeze(nested);
    Object.freeze(value);
  }
  return value;
}

function requireDeepFrozen(value: unknown, code: string): void {
  if (value !== null && typeof value === "object") {
    if (!Object.isFrozen(value)) fail(code);
    for (const nested of Object.values(value)) requireDeepFrozen(nested, code);
  }
}

function digestWithout<T extends Record<string, unknown>>(
  namespace: string,
  value: T,
  excludedKey: keyof T,
): string {
  return contentFreeCanonicalDigest(
    namespace,
    Object.fromEntries(
      Object.entries(value).filter(([key]) => key !== excludedKey),
    ),
  );
}

function validatePostCountDecision(
  decision: CountAssistedPostCountDecision,
): void {
  requireExactKeys(
    decision,
    [
      "version",
      "profileDigest",
      "decision",
      "outcomeCode",
      "countedInputTokens",
      "reservedOutputTokens",
      "effectiveInputLimit",
      "pricingTierKey",
      "maximumCostNanoUsd",
      "decisionDigest",
    ],
    "count_recovery_post_count_fields_invalid",
  );
  if (decision.version !== countAssistedAdmissionDecisionVersion) {
    fail("count_recovery_decision_version_invalid");
  }
  requireDigest(
    decision.profileDigest,
    "count_recovery_profile_digest_invalid",
  );
  requireDigest(
    decision.decisionDigest,
    "count_recovery_decision_digest_invalid",
  );
  requireCode(decision.pricingTierKey, "count_recovery_pricing_tier_invalid");
  for (const value of [
    decision.countedInputTokens,
    decision.reservedOutputTokens,
    decision.effectiveInputLimit,
    decision.maximumCostNanoUsd,
  ]) {
    requireSafeNonnegativeInteger(value, "count_recovery_post_count_invalid");
  }
  const validOutcome =
    (decision.decision === "validated_fit" &&
      decision.outcomeCode === "counted_primary_fit") ||
    (decision.decision === "validated_over_limit" &&
      ["counted_over_input_limit", "counted_over_request_cost"].includes(
        decision.outcomeCode,
      ));
  if (!validOutcome) fail("count_recovery_post_count_state_invalid");
  if (
    digestWithout(
      "emorapy.count_assisted_post_count_decision.v1",
      decision,
      "decisionDigest",
    ) !== decision.decisionDigest
  ) {
    fail("count_recovery_decision_digest_mismatch");
  }
}

function validatePreCountDecision(
  decision: CountAssistedPreCountDecision,
): void {
  requireExactKeys(
    decision,
    [
      "version",
      "profileDigest",
      "decision",
      "outcomeCode",
      "effectiveInputLimit",
      "lowerBoundMaximumCostNanoUsd",
      "upperBoundMaximumCostNanoUsd",
      "lowerBoundPricingTierKey",
      "upperBoundPricingTierKey",
      "decisionDigest",
    ],
    "count_recovery_pre_count_fields_invalid",
  );
  if (decision.version !== countAssistedAdmissionDecisionVersion) {
    fail("count_recovery_decision_version_invalid");
  }
  requireDigest(
    decision.profileDigest,
    "count_recovery_profile_digest_invalid",
  );
  requireDigest(
    decision.decisionDigest,
    "count_recovery_decision_digest_invalid",
  );
  requireCode(
    decision.lowerBoundPricingTierKey,
    "count_recovery_pricing_tier_invalid",
  );
  requireCode(
    decision.upperBoundPricingTierKey,
    "count_recovery_pricing_tier_invalid",
  );
  for (const value of [
    decision.effectiveInputLimit,
    decision.lowerBoundMaximumCostNanoUsd,
    decision.upperBoundMaximumCostNanoUsd,
  ]) {
    requireSafeNonnegativeInteger(value, "count_recovery_pre_count_invalid");
  }
  const validOutcome =
    (decision.decision === "count_forbidden" &&
      ["known_over_input_limit", "known_over_request_cost"].includes(
        decision.outcomeCode,
      )) ||
    (decision.decision === "count_unnecessary" &&
      decision.outcomeCode === "far_from_boundary") ||
    (decision.decision === "count_required" &&
      ["near_fit_boundary", "near_pricing_boundary"].includes(
        decision.outcomeCode,
      ));
  if (!validOutcome) fail("count_recovery_pre_count_state_invalid");
  if (decision.decision === "count_required") {
    fail("count_recovery_source_decision_nonterminal");
  }
  if (
    digestWithout(
      "emorapy.count_assisted_pre_count_decision.v1",
      decision,
      "decisionDigest",
    ) !== decision.decisionDigest
  ) {
    fail("count_recovery_decision_digest_mismatch");
  }
}

function validateBranchDecision(decision: CountAssistedBranchDecision): void {
  requireExactKeys(
    decision,
    [
      "version",
      "profileDigest",
      "branchState",
      "selectedProjectionDigest",
      "outcomeCode",
      "primary",
      "fallbackMaximumCostNanoUsd",
      "decisionDigest",
    ],
    "count_recovery_branch_fields_invalid",
  );
  if (decision.version !== countAssistedAdmissionDecisionVersion) {
    fail("count_recovery_decision_version_invalid");
  }
  requireDigest(
    decision.profileDigest,
    "count_recovery_profile_digest_invalid",
  );
  requireDigest(
    decision.decisionDigest,
    "count_recovery_decision_digest_invalid",
  );
  if (decision.primary !== null) validatePostCountDecision(decision.primary);

  const selectedPrimary =
    decision.branchState === "primary_selected" &&
    decision.outcomeCode === "counted_primary_selected" &&
    decision.primary?.decision === "validated_fit" &&
    decision.selectedProjectionDigest !== null &&
    decision.fallbackMaximumCostNanoUsd === null;
  const selectedFallback =
    decision.branchState === "fallback_selected" &&
    decision.outcomeCode === "predeclared_fallback_selected" &&
    decision.primary?.decision === "validated_over_limit" &&
    decision.selectedProjectionDigest !== null &&
    Number.isSafeInteger(decision.fallbackMaximumCostNanoUsd) &&
    (decision.fallbackMaximumCostNanoUsd ?? -1) >= 0;
  const terminatedNoFallback =
    decision.branchState === "terminated" &&
    decision.outcomeCode === "counted_over_limit_no_safe_fallback" &&
    decision.primary?.decision === "validated_over_limit" &&
    decision.selectedProjectionDigest === null &&
    (decision.fallbackMaximumCostNanoUsd === null ||
      (Number.isSafeInteger(decision.fallbackMaximumCostNanoUsd) &&
        decision.fallbackMaximumCostNanoUsd >= 0));
  const terminatedWithoutPrimary =
    decision.branchState === "terminated" &&
    [
      "count_unavailable",
      "count_delivery_unknown",
      "count_stale",
      "count_breaker_blocked",
    ].includes(decision.outcomeCode) &&
    decision.primary === null &&
    decision.selectedProjectionDigest === null &&
    decision.fallbackMaximumCostNanoUsd === null;
  if (
    !selectedPrimary &&
    !selectedFallback &&
    !terminatedNoFallback &&
    !terminatedWithoutPrimary
  ) {
    fail("count_recovery_branch_state_invalid");
  }
  if (decision.selectedProjectionDigest !== null) {
    requireDigest(
      decision.selectedProjectionDigest,
      "count_recovery_selected_projection_invalid",
    );
  }
  if (
    digestWithout(
      "emorapy.count_assisted_branch_decision.v1",
      decision,
      "decisionDigest",
    ) !== decision.decisionDigest
  ) {
    fail("count_recovery_decision_digest_mismatch");
  }
}

function isBranchDecision(
  decision: CountAssistedPreCountDecision | CountAssistedBranchDecision,
): decision is CountAssistedBranchDecision {
  return "branchState" in decision;
}

function validateCountAttempt(
  attempt: CountAssistedRecoveryCountAttemptTruth,
): void {
  if (attempt.state === "not_attempted") {
    requireExactKeys(
      attempt,
      ["state", "costPosture"],
      "count_recovery_attempt_fields_invalid",
    );
    if (attempt.costPosture !== "not_exposed") {
      fail("count_recovery_attempt_cost_posture_invalid");
    }
    return;
  }
  if (attempt.state === "count_completed") {
    requireExactKeys(
      attempt,
      ["state", "costPosture"],
      "count_recovery_attempt_fields_invalid",
    );
  } else {
    requireExactKeys(
      attempt,
      ["state", "failureClass", "costPosture"],
      "count_recovery_attempt_fields_invalid",
    );
    requireCode(
      attempt.failureClass,
      "count_recovery_attempt_failure_class_invalid",
    );
  }
  if (attempt.costPosture !== "retained_unknown") {
    fail("count_recovery_attempt_cost_posture_invalid");
  }
}

function validateSourceCompatibility(
  decision: CountAssistedPreCountDecision | CountAssistedBranchDecision,
  attempt: CountAssistedRecoveryCountAttemptTruth,
): void {
  if (!isBranchDecision(decision)) {
    if (attempt.state !== "not_attempted") {
      fail("count_recovery_source_attempt_incompatible");
    }
    return;
  }
  const allowedStates: Readonly<
    Record<
      CountAssistedBranchDecision["outcomeCode"],
      readonly CountAssistedRecoveryCountAttemptTruth["state"][]
    >
  > = {
    counted_primary_selected: ["count_completed"],
    predeclared_fallback_selected: ["count_completed"],
    counted_over_limit_no_safe_fallback: ["count_completed"],
    count_unavailable: ["not_attempted", "failed"],
    count_delivery_unknown: ["delivery_unknown"],
    count_stale: ["not_attempted", "count_completed"],
    count_breaker_blocked: ["not_attempted", "count_completed"],
  };
  if (!allowedStates[decision.outcomeCode].includes(attempt.state)) {
    fail("count_recovery_source_attempt_incompatible");
  }
}

function validateRecoveryDecision(
  decision: CountAssistedPreCountDecision | CountAssistedBranchDecision,
): void {
  if (isBranchDecision(decision)) validateBranchDecision(decision);
  else validatePreCountDecision(decision);
}

export function freezeCountAssistedRecoverySource(
  input: CountAssistedRecoverySourceInput,
): FrozenCountAssistedRecoverySource {
  requireExactKeys(
    input,
    ["version", "decision", "countAttempt"],
    "count_recovery_source_fields_invalid",
  );
  if (input.version !== countAssistedRecoverySourceVersion) {
    fail("count_recovery_source_version_invalid");
  }
  validateRecoveryDecision(input.decision);
  validateCountAttempt(input.countAttempt);
  validateSourceCompatibility(input.decision, input.countAttempt);
  const identity = cloneValue({
    version: countAssistedRecoverySourceVersion,
    decision: input.decision,
    countAttempt: input.countAttempt,
  });
  return deepFreeze({
    ...identity,
    sourceDigest: contentFreeCanonicalDigest(
      "emorapy.count_assisted_recovery_source.v1",
      identity,
    ),
  });
}

function validateFrozenSource(source: FrozenCountAssistedRecoverySource): void {
  requireDeepFrozen(source, "count_recovery_source_not_immutable");
  requireExactKeys(
    source,
    ["version", "decision", "countAttempt", "sourceDigest"],
    "count_recovery_source_fields_invalid",
  );
  requireDigest(source.sourceDigest, "count_recovery_source_digest_invalid");
  validateRecoveryDecision(source.decision);
  validateCountAttempt(source.countAttempt);
  validateSourceCompatibility(source.decision, source.countAttempt);
  const identity = Object.fromEntries(
    Object.entries(source).filter(([key]) => key !== "sourceDigest"),
  );
  if (
    contentFreeCanonicalDigest(
      "emorapy.count_assisted_recovery_source.v1",
      identity,
    ) !== source.sourceDigest
  ) {
    fail("count_recovery_source_digest_mismatch");
  }
}

export function freezeCountAssistedRecoveryAuthoritySnapshot(
  input: CountAssistedRecoveryAuthoritySnapshotInput,
): FrozenCountAssistedRecoveryAuthoritySnapshot {
  requireExactKeys(
    input,
    [
      "version",
      "futureGenerationAuthorized",
      "inputChangingActionAvailable",
      "originalTriggerIsLatest",
      "visibleReplyExists",
      "laterHumanTriggerExists",
      "countGateAvailable",
      "countBreakerClosed",
      "budgetAuthorized",
    ],
    "count_recovery_authority_fields_invalid",
  );
  if (input.version !== countAssistedRecoveryAuthoritySnapshotVersion) {
    fail("count_recovery_authority_version_invalid");
  }
  for (const value of [
    input.futureGenerationAuthorized,
    input.inputChangingActionAvailable,
    input.originalTriggerIsLatest,
    input.visibleReplyExists,
    input.laterHumanTriggerExists,
    input.countGateAvailable,
    input.countBreakerClosed,
    input.budgetAuthorized,
  ]) {
    requireBoolean(value, "count_recovery_authority_value_invalid");
  }
  const identity = cloneValue(input);
  return deepFreeze({
    ...identity,
    snapshotDigest: contentFreeCanonicalDigest(
      "emorapy.count_assisted_recovery_authority_snapshot.v1",
      identity,
    ),
  });
}

function validateAuthoritySnapshot(
  snapshot: FrozenCountAssistedRecoveryAuthoritySnapshot,
): void {
  requireDeepFrozen(snapshot, "count_recovery_authority_not_immutable");
  requireExactKeys(
    snapshot,
    [
      "version",
      "futureGenerationAuthorized",
      "inputChangingActionAvailable",
      "originalTriggerIsLatest",
      "visibleReplyExists",
      "laterHumanTriggerExists",
      "countGateAvailable",
      "countBreakerClosed",
      "budgetAuthorized",
      "snapshotDigest",
    ],
    "count_recovery_authority_fields_invalid",
  );
  requireDigest(
    snapshot.snapshotDigest,
    "count_recovery_authority_digest_invalid",
  );
  if (snapshot.version !== countAssistedRecoveryAuthoritySnapshotVersion) {
    fail("count_recovery_authority_version_invalid");
  }
  for (const value of [
    snapshot.futureGenerationAuthorized,
    snapshot.inputChangingActionAvailable,
    snapshot.originalTriggerIsLatest,
    snapshot.visibleReplyExists,
    snapshot.laterHumanTriggerExists,
    snapshot.countGateAvailable,
    snapshot.countBreakerClosed,
    snapshot.budgetAuthorized,
  ]) {
    requireBoolean(value, "count_recovery_authority_value_invalid");
  }
  const identity = Object.fromEntries(
    Object.entries(snapshot).filter(([key]) => key !== "snapshotDigest"),
  );
  if (
    contentFreeCanonicalDigest(
      "emorapy.count_assisted_recovery_authority_snapshot.v1",
      identity,
    ) !== snapshot.snapshotDigest
  ) {
    fail("count_recovery_authority_digest_mismatch");
  }
}

function applicationErrorClass(
  source: FrozenCountAssistedRecoverySource,
): ProviderRecoveryApplicationErrorClass | null {
  const { decision, countAttempt } = source;
  if (!isBranchDecision(decision)) {
    if (decision.outcomeCode === "far_from_boundary") return null;
    return decision.outcomeCode === "known_over_input_limit"
      ? "request_too_large"
      : "model_budget_exhausted";
  }
  switch (decision.outcomeCode) {
    case "counted_primary_selected":
    case "predeclared_fallback_selected":
      return null;
    case "counted_over_limit_no_safe_fallback":
      return decision.primary?.outcomeCode === "counted_over_input_limit"
        ? "request_too_large"
        : "model_budget_exhausted";
    case "count_unavailable":
      return countAttempt.state === "failed" &&
        countAttempt.failureClass === "provider_rate_limit"
        ? "rate_limited"
        : "model_unavailable";
    case "count_delivery_unknown":
      return "delivery_unknown";
    case "count_stale":
      return "retryable_failure";
    case "count_breaker_blocked":
      return "model_unavailable";
  }
}

function projection(
  source: FrozenCountAssistedRecoverySource,
  scope: CountAssistedRecoveryProjection["scope"],
  recoveryDisposition: ProviderRecoveryDisposition,
  authoritySnapshotDigest?: string,
): CountAssistedRecoveryProjection {
  const errorClass = applicationErrorClass(source);
  const mayCauseAdditionalProviderExposure = [
    "new_generation_same_trigger",
    "new_trigger_required",
  ].includes(recoveryDisposition);
  const identity = {
    version: countAssistedRecoveryProjectionVersion,
    scope,
    sourceDigest: source.sourceDigest,
    authoritySnapshotDigest: authoritySnapshotDigest ?? null,
    applicationErrorClass: errorClass,
    recoveryDisposition,
    mayCauseAdditionalProviderExposure,
  } as const;
  return deepFreeze({
    version: countAssistedRecoveryProjectionVersion,
    scope,
    applicationErrorClass: errorClass,
    recoveryDisposition,
    mayCauseAdditionalProviderExposure,
    restrictedDecisionDigest: contentFreeCanonicalDigest(
      "emorapy.count_assisted_recovery_projection.v1",
      identity,
    ),
  });
}

export function projectCountAssistedAttemptRecovery(
  source: FrozenCountAssistedRecoverySource,
): CountAssistedRecoveryProjection {
  validateFrozenSource(source);
  const decision = source.decision;
  let disposition: ProviderRecoveryDisposition = "none";
  if (isBranchDecision(decision)) {
    if (
      decision.outcomeCode === "count_delivery_unknown" ||
      decision.outcomeCode === "counted_over_limit_no_safe_fallback" ||
      (decision.outcomeCode === "count_unavailable" &&
        source.countAttempt.state === "failed")
    ) {
      disposition = "receipt_replay_only";
    }
  }
  return projection(source, "attempt", disposition);
}

function sameTriggerGenerationAllowed(
  snapshot: FrozenCountAssistedRecoveryAuthoritySnapshot,
): boolean {
  return (
    snapshot.futureGenerationAuthorized &&
    snapshot.originalTriggerIsLatest &&
    !snapshot.visibleReplyExists &&
    !snapshot.laterHumanTriggerExists &&
    snapshot.countGateAvailable &&
    snapshot.countBreakerClosed &&
    snapshot.budgetAuthorized
  );
}

function originalTriggerIdentityEligible(
  snapshot: FrozenCountAssistedRecoveryAuthoritySnapshot,
): boolean {
  return (
    snapshot.originalTriggerIsLatest &&
    !snapshot.visibleReplyExists &&
    !snapshot.laterHumanTriggerExists
  );
}

export function projectCountAssistedParentRunRecovery(
  source: FrozenCountAssistedRecoverySource,
  authoritySnapshot: FrozenCountAssistedRecoveryAuthoritySnapshot,
): CountAssistedRecoveryProjection {
  validateFrozenSource(source);
  validateAuthoritySnapshot(authoritySnapshot);
  const errorClass = applicationErrorClass(source);
  let disposition: ProviderRecoveryDisposition = "none";

  if (errorClass === "request_too_large") {
    if (
      authoritySnapshot.futureGenerationAuthorized &&
      authoritySnapshot.inputChangingActionAvailable
    ) {
      disposition = "new_trigger_required";
    }
  } else if (
    errorClass === "model_unavailable" ||
    errorClass === "rate_limited" ||
    errorClass === "retryable_failure"
  ) {
    if (sameTriggerGenerationAllowed(authoritySnapshot)) {
      disposition = "new_generation_same_trigger";
    }
  } else if (errorClass === "delivery_unknown") {
    if (sameTriggerGenerationAllowed(authoritySnapshot)) {
      disposition = "new_generation_same_trigger";
    } else if (
      authoritySnapshot.futureGenerationAuthorized &&
      !originalTriggerIdentityEligible(authoritySnapshot)
    ) {
      disposition = "new_trigger_required";
    }
  }

  return projection(
    source,
    "parent_run",
    disposition,
    authoritySnapshot.snapshotDigest,
  );
}
