import { contentFreeCanonicalDigest } from "@/server/ai/provider-control/provider-execution-profile";

export const countAssistedAdmissionProfileVersion =
  "count_assisted_admission_profile.v1" as const;
export const countAssistedAdmissionDecisionVersion =
  "count_assisted_admission_decision.v1" as const;

const maximumSafeInteger = BigInt(Number.MAX_SAFE_INTEGER);
const digestPattern = /^[a-f0-9]{64}$/;
const codePattern = /^[a-z0-9]+(?:_[a-z0-9]+)*$/;

export type CountAssistedPricingTier = Readonly<{
  key: string;
  upToInputTokens: number | null;
  inputMultiplierNumerator: number;
  inputMultiplierDenominator: number;
  outputMultiplierNumerator: number;
  outputMultiplierDenominator: number;
}>;

export type CountAssistedAdmissionProfile = Readonly<{
  version: typeof countAssistedAdmissionProfileVersion;
  providerExecutionProfileDigest: string;
  reconciliationProfileDigest: string;
  requestedModel: string;
  serviceTier: string;
  capability: Readonly<{
    contextWindowTokens: number;
    maxInputTokens: number;
    maxOutputTokens: number;
  }>;
  product: Readonly<{
    maxInputTokens: number;
    maxTotalTokens: number;
    minimumOutputRunwayTokens: number;
    maxRequestNanoUsd: number;
  }>;
  pricing: Readonly<{
    version: string;
    uncachedInputNanoUsdPerToken: number;
    outputNanoUsdPerToken: number;
    tiers: readonly CountAssistedPricingTier[];
  }>;
  countExposure: Readonly<{
    reuse: "prohibited";
    costPosture: "retained_unknown";
    reserveNanoUsd: number;
  }>;
}>;

export type FrozenCountAssistedAdmissionProfile = Readonly<{
  profile: CountAssistedAdmissionProfile;
  digest: string;
}>;

export type CountAssistedCandidateBounds = Readonly<{
  lowerBoundInputTokens: number;
  upperBoundInputTokens: number;
  reservedOutputTokens: number;
}>;

export type CountAssistedPreCountDecision = Readonly<{
  version: typeof countAssistedAdmissionDecisionVersion;
  profileDigest: string;
  decision: "count_forbidden" | "count_unnecessary" | "count_required";
  outcomeCode:
    | "known_over_input_limit"
    | "known_over_request_cost"
    | "far_from_boundary"
    | "near_fit_boundary"
    | "near_pricing_boundary";
  effectiveInputLimit: number;
  lowerBoundMaximumCostNanoUsd: number;
  upperBoundMaximumCostNanoUsd: number;
  lowerBoundPricingTierKey: string;
  upperBoundPricingTierKey: string;
  decisionDigest: string;
}>;

export type CountAssistedPostCountDecision = Readonly<{
  version: typeof countAssistedAdmissionDecisionVersion;
  profileDigest: string;
  decision: "validated_fit" | "validated_over_limit";
  outcomeCode:
    | "counted_primary_fit"
    | "counted_over_input_limit"
    | "counted_over_request_cost";
  countedInputTokens: number;
  reservedOutputTokens: number;
  effectiveInputLimit: number;
  pricingTierKey: string;
  maximumCostNanoUsd: number;
  decisionDigest: string;
}>;

export type CountAssistedBranchDecision = Readonly<{
  version: typeof countAssistedAdmissionDecisionVersion;
  profileDigest: string;
  branchState: "primary_selected" | "fallback_selected" | "terminated";
  selectedProjectionDigest: string | null;
  outcomeCode:
    | "counted_primary_selected"
    | "predeclared_fallback_selected"
    | "counted_over_limit_no_safe_fallback"
    | "count_unavailable"
    | "count_delivery_unknown"
    | "count_stale"
    | "count_breaker_blocked";
  primary: CountAssistedPostCountDecision | null;
  fallbackMaximumCostNanoUsd: number | null;
  decisionDigest: string;
}>;

export class CountAssistedAdmissionPolicyError extends Error {
  readonly code: string;

  constructor(code: string) {
    super(code);
    this.name = "CountAssistedAdmissionPolicyError";
    this.code = code;
  }
}

function fail(code: string): never {
  throw new CountAssistedAdmissionPolicyError(code);
}

function requireDigest(value: string, code: string): void {
  if (!digestPattern.test(value)) fail(code);
}

function requireCode(value: string, code: string): void {
  if (!codePattern.test(value) || value.length > 64) fail(code);
}

function requireSafeInteger(
  value: number,
  code: string,
  options: Readonly<{ positive?: boolean }> = {},
): void {
  if (
    !Number.isSafeInteger(value) ||
    value < 0 ||
    (options.positive === true && value === 0)
  ) {
    fail(code);
  }
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const nested of Object.values(value)) deepFreeze(nested);
    Object.freeze(value);
  }
  return value;
}

function validateProfile(profile: CountAssistedAdmissionProfile): void {
  if (profile.version !== countAssistedAdmissionProfileVersion) {
    fail("count_admission_profile_version_invalid");
  }
  requireDigest(
    profile.providerExecutionProfileDigest,
    "count_admission_provider_profile_digest_invalid",
  );
  requireDigest(
    profile.reconciliationProfileDigest,
    "count_admission_reconciliation_profile_digest_invalid",
  );
  if (
    profile.requestedModel.length === 0 ||
    profile.requestedModel.length > 128
  ) {
    fail("count_admission_requested_model_invalid");
  }
  requireCode(profile.serviceTier, "count_admission_service_tier_invalid");

  const positiveValues = [
    profile.capability.contextWindowTokens,
    profile.capability.maxInputTokens,
    profile.capability.maxOutputTokens,
    profile.product.maxInputTokens,
    profile.product.maxTotalTokens,
    profile.product.minimumOutputRunwayTokens,
    profile.product.maxRequestNanoUsd,
    profile.pricing.uncachedInputNanoUsdPerToken,
    profile.pricing.outputNanoUsdPerToken,
    profile.countExposure.reserveNanoUsd,
  ];
  for (const value of positiveValues) {
    requireSafeInteger(value, "count_admission_profile_amount_invalid", {
      positive: true,
    });
  }
  if (
    profile.capability.maxInputTokens >
      profile.capability.contextWindowTokens ||
    profile.capability.maxOutputTokens >
      profile.capability.contextWindowTokens ||
    profile.product.maxInputTokens > profile.capability.maxInputTokens ||
    profile.product.maxTotalTokens > profile.capability.contextWindowTokens ||
    profile.product.minimumOutputRunwayTokens >
      profile.capability.maxOutputTokens ||
    profile.product.minimumOutputRunwayTokens >= profile.product.maxTotalTokens
  ) {
    fail("count_admission_profile_limits_invalid");
  }
  requireCode(
    profile.pricing.version,
    "count_admission_pricing_version_invalid",
  );
  if (
    profile.countExposure.reuse !== "prohibited" ||
    profile.countExposure.costPosture !== "retained_unknown"
  ) {
    fail("count_admission_count_exposure_posture_invalid");
  }
  if (profile.pricing.tiers.length === 0) {
    fail("count_admission_pricing_tiers_empty");
  }
  let previousUpperBound = -1;
  for (const [index, tier] of profile.pricing.tiers.entries()) {
    requireCode(tier.key, "count_admission_pricing_tier_key_invalid");
    for (const value of [
      tier.inputMultiplierNumerator,
      tier.inputMultiplierDenominator,
      tier.outputMultiplierNumerator,
      tier.outputMultiplierDenominator,
    ]) {
      requireSafeInteger(value, "count_admission_pricing_multiplier_invalid", {
        positive: true,
      });
    }
    const finalTier = index === profile.pricing.tiers.length - 1;
    if (tier.upToInputTokens === null) {
      if (!finalTier) fail("count_admission_pricing_terminal_tier_invalid");
      continue;
    }
    requireSafeInteger(
      tier.upToInputTokens,
      "count_admission_pricing_tier_boundary_invalid",
      { positive: true },
    );
    if (finalTier || tier.upToInputTokens <= previousUpperBound) {
      fail("count_admission_pricing_tier_boundary_invalid");
    }
    previousUpperBound = tier.upToInputTokens;
  }
  if (profile.pricing.tiers.at(-1)?.upToInputTokens !== null) {
    fail("count_admission_pricing_terminal_tier_invalid");
  }
}

function validateFrozenProfile(
  frozenProfile: FrozenCountAssistedAdmissionProfile,
): void {
  validateProfile(frozenProfile.profile);
  const expectedDigest = contentFreeCanonicalDigest(
    "emorapy.count_assisted_admission_profile.v1",
    frozenProfile.profile,
  );
  if (expectedDigest !== frozenProfile.digest) {
    fail("count_admission_profile_digest_mismatch");
  }
}

export function freezeCountAssistedAdmissionProfile(
  profile: CountAssistedAdmissionProfile,
): FrozenCountAssistedAdmissionProfile {
  validateProfile(profile);
  const frozen = deepFreeze(structuredClone(profile));
  return deepFreeze({
    profile: frozen,
    digest: contentFreeCanonicalDigest(
      "emorapy.count_assisted_admission_profile.v1",
      frozen,
    ),
  });
}

function tierForInput(
  profile: CountAssistedAdmissionProfile,
  inputTokens: number,
): CountAssistedPricingTier {
  const tier = profile.pricing.tiers.find(
    (candidate) =>
      candidate.upToInputTokens === null ||
      inputTokens <= candidate.upToInputTokens,
  );
  if (!tier) fail("count_admission_pricing_tier_missing");
  return tier;
}

function multiplyRatioCeil(
  value: bigint,
  numerator: number,
  denominator: number,
): bigint {
  const numeratorValue = BigInt(numerator);
  const denominatorValue = BigInt(denominator);
  return (value * numeratorValue + denominatorValue - 1n) / denominatorValue;
}

function maximumCostNanoUsd(
  profile: CountAssistedAdmissionProfile,
  inputTokens: number,
  reservedOutputTokens: number,
): Readonly<{ cost: number; tier: CountAssistedPricingTier }> {
  const tier = tierForInput(profile, inputTokens);
  const inputCost = multiplyRatioCeil(
    BigInt(inputTokens) * BigInt(profile.pricing.uncachedInputNanoUsdPerToken),
    tier.inputMultiplierNumerator,
    tier.inputMultiplierDenominator,
  );
  const outputCost = multiplyRatioCeil(
    BigInt(reservedOutputTokens) *
      BigInt(profile.pricing.outputNanoUsdPerToken),
    tier.outputMultiplierNumerator,
    tier.outputMultiplierDenominator,
  );
  const total = inputCost + outputCost;
  if (total > maximumSafeInteger) fail("count_admission_cost_overflow");
  return { cost: Number(total), tier };
}

export function calculateCountAssistedGenerationCostNanoUsd(
  frozenProfile: FrozenCountAssistedAdmissionProfile,
  usage: Readonly<{ inputTokens: number; outputTokens: number }>,
): Readonly<{ costNanoUsd: number; pricingTierKey: string }> {
  validateFrozenProfile(frozenProfile);
  requireSafeInteger(usage.inputTokens, "count_admission_actual_input_invalid");
  requireSafeInteger(
    usage.outputTokens,
    "count_admission_actual_output_invalid",
  );
  const priced = maximumCostNanoUsd(
    frozenProfile.profile,
    usage.inputTokens,
    usage.outputTokens,
  );
  return deepFreeze({
    costNanoUsd: priced.cost,
    pricingTierKey: priced.tier.key,
  });
}

function effectiveInputLimit(
  profile: CountAssistedAdmissionProfile,
  reservedOutputTokens: number,
): number {
  return Math.min(
    profile.capability.maxInputTokens,
    profile.product.maxInputTokens,
    profile.capability.contextWindowTokens - reservedOutputTokens,
    profile.product.maxTotalTokens - reservedOutputTokens,
  );
}

function validateBounds(
  profile: CountAssistedAdmissionProfile,
  bounds: CountAssistedCandidateBounds,
): void {
  requireSafeInteger(
    bounds.lowerBoundInputTokens,
    "count_admission_lower_bound_invalid",
  );
  requireSafeInteger(
    bounds.upperBoundInputTokens,
    "count_admission_upper_bound_invalid",
  );
  requireSafeInteger(
    bounds.reservedOutputTokens,
    "count_admission_output_reservation_invalid",
    { positive: true },
  );
  if (
    bounds.lowerBoundInputTokens > bounds.upperBoundInputTokens ||
    bounds.reservedOutputTokens < profile.product.minimumOutputRunwayTokens ||
    bounds.reservedOutputTokens > profile.capability.maxOutputTokens
  ) {
    fail("count_admission_candidate_bounds_invalid");
  }
}

export function evaluateCountAssistedPreCountDecision(
  frozenProfile: FrozenCountAssistedAdmissionProfile,
  bounds: CountAssistedCandidateBounds,
): CountAssistedPreCountDecision {
  validateFrozenProfile(frozenProfile);
  validateBounds(frozenProfile.profile, bounds);
  const inputLimit = effectiveInputLimit(
    frozenProfile.profile,
    bounds.reservedOutputTokens,
  );
  const lower = maximumCostNanoUsd(
    frozenProfile.profile,
    bounds.lowerBoundInputTokens,
    bounds.reservedOutputTokens,
  );
  const upper = maximumCostNanoUsd(
    frozenProfile.profile,
    bounds.upperBoundInputTokens,
    bounds.reservedOutputTokens,
  );
  const lowerFitsInput = bounds.lowerBoundInputTokens <= inputLimit;
  const lowerFitsCost =
    lower.cost <= frozenProfile.profile.product.maxRequestNanoUsd;
  const upperFitsInput = bounds.upperBoundInputTokens <= inputLimit;
  const upperFitsCost =
    upper.cost <= frozenProfile.profile.product.maxRequestNanoUsd;

  let decision: CountAssistedPreCountDecision["decision"];
  let outcomeCode: CountAssistedPreCountDecision["outcomeCode"];
  if (!lowerFitsInput) {
    decision = "count_forbidden";
    outcomeCode = "known_over_input_limit";
  } else if (!lowerFitsCost) {
    decision = "count_forbidden";
    outcomeCode = "known_over_request_cost";
  } else if (
    upperFitsInput &&
    upperFitsCost &&
    lower.tier.key === upper.tier.key
  ) {
    decision = "count_unnecessary";
    outcomeCode = "far_from_boundary";
  } else {
    decision = "count_required";
    outcomeCode =
      !upperFitsInput || !upperFitsCost
        ? "near_fit_boundary"
        : "near_pricing_boundary";
  }

  const identity = {
    version: countAssistedAdmissionDecisionVersion,
    profileDigest: frozenProfile.digest,
    decision,
    outcomeCode,
    effectiveInputLimit: inputLimit,
    lowerBoundMaximumCostNanoUsd: lower.cost,
    upperBoundMaximumCostNanoUsd: upper.cost,
    lowerBoundPricingTierKey: lower.tier.key,
    upperBoundPricingTierKey: upper.tier.key,
  } as const;
  return deepFreeze({
    ...identity,
    decisionDigest: contentFreeCanonicalDigest(
      "emorapy.count_assisted_pre_count_decision.v1",
      identity,
    ),
  });
}

export function evaluateCountAssistedPostCountDecision(
  frozenProfile: FrozenCountAssistedAdmissionProfile,
  input: Readonly<{
    countedInputTokens: number;
    reservedOutputTokens: number;
  }>,
): CountAssistedPostCountDecision {
  validateFrozenProfile(frozenProfile);
  requireSafeInteger(
    input.countedInputTokens,
    "count_admission_counted_input_invalid",
  );
  validateBounds(frozenProfile.profile, {
    lowerBoundInputTokens: input.countedInputTokens,
    upperBoundInputTokens: input.countedInputTokens,
    reservedOutputTokens: input.reservedOutputTokens,
  });
  const inputLimit = effectiveInputLimit(
    frozenProfile.profile,
    input.reservedOutputTokens,
  );
  const priced = maximumCostNanoUsd(
    frozenProfile.profile,
    input.countedInputTokens,
    input.reservedOutputTokens,
  );
  let decision: CountAssistedPostCountDecision["decision"];
  let outcomeCode: CountAssistedPostCountDecision["outcomeCode"];
  if (input.countedInputTokens > inputLimit) {
    decision = "validated_over_limit";
    outcomeCode = "counted_over_input_limit";
  } else if (priced.cost > frozenProfile.profile.product.maxRequestNanoUsd) {
    decision = "validated_over_limit";
    outcomeCode = "counted_over_request_cost";
  } else {
    decision = "validated_fit";
    outcomeCode = "counted_primary_fit";
  }
  const identity = {
    version: countAssistedAdmissionDecisionVersion,
    profileDigest: frozenProfile.digest,
    decision,
    outcomeCode,
    countedInputTokens: input.countedInputTokens,
    reservedOutputTokens: input.reservedOutputTokens,
    effectiveInputLimit: inputLimit,
    pricingTierKey: priced.tier.key,
    maximumCostNanoUsd: priced.cost,
  } as const;
  return deepFreeze({
    ...identity,
    decisionDigest: contentFreeCanonicalDigest(
      "emorapy.count_assisted_post_count_decision.v1",
      identity,
    ),
  });
}

function fallbackFitsWithoutCount(
  frozenProfile: FrozenCountAssistedAdmissionProfile,
  fallback: Readonly<{
    projectionDigest: string;
    upperBoundInputTokens: number;
    reservedOutputTokens: number;
  }>,
): Readonly<{ fits: boolean; maximumCostNanoUsd: number }> {
  requireDigest(
    fallback.projectionDigest,
    "count_admission_fallback_projection_invalid",
  );
  validateBounds(frozenProfile.profile, {
    lowerBoundInputTokens: 0,
    upperBoundInputTokens: fallback.upperBoundInputTokens,
    reservedOutputTokens: fallback.reservedOutputTokens,
  });
  const cost = maximumCostNanoUsd(
    frozenProfile.profile,
    fallback.upperBoundInputTokens,
    fallback.reservedOutputTokens,
  ).cost;
  return {
    fits:
      fallback.upperBoundInputTokens <=
        effectiveInputLimit(
          frozenProfile.profile,
          fallback.reservedOutputTokens,
        ) && cost <= frozenProfile.profile.product.maxRequestNanoUsd,
    maximumCostNanoUsd: cost,
  };
}

export function resolveCountAssistedBranchDecision(
  frozenProfile: FrozenCountAssistedAdmissionProfile,
  input:
    | Readonly<{
        kind: "validated_count";
        countedInputTokens: number;
        reservedOutputTokens: number;
        primaryProjectionDigest: string;
        fallback?: Readonly<{
          projectionDigest: string;
          upperBoundInputTokens: number;
          reservedOutputTokens: number;
        }>;
      }>
    | Readonly<{
        kind:
          | "count_unavailable"
          | "count_delivery_unknown"
          | "count_stale"
          | "count_breaker_blocked";
      }>,
): CountAssistedBranchDecision {
  validateFrozenProfile(frozenProfile);
  let branchState: CountAssistedBranchDecision["branchState"] = "terminated";
  let selectedProjectionDigest: string | null = null;
  let outcomeCode: CountAssistedBranchDecision["outcomeCode"];
  let primary: CountAssistedPostCountDecision | null = null;
  let fallbackMaximumCostNanoUsd: number | null = null;

  if (input.kind !== "validated_count") {
    outcomeCode = input.kind;
  } else {
    requireDigest(
      input.primaryProjectionDigest,
      "count_admission_primary_projection_invalid",
    );
    primary = evaluateCountAssistedPostCountDecision(frozenProfile, input);
    if (primary.decision === "validated_fit") {
      branchState = "primary_selected";
      selectedProjectionDigest = input.primaryProjectionDigest;
      outcomeCode = "counted_primary_selected";
    } else if (input.fallback) {
      const fallback = fallbackFitsWithoutCount(frozenProfile, input.fallback);
      fallbackMaximumCostNanoUsd = fallback.maximumCostNanoUsd;
      if (fallback.fits) {
        branchState = "fallback_selected";
        selectedProjectionDigest = input.fallback.projectionDigest;
        outcomeCode = "predeclared_fallback_selected";
      } else {
        outcomeCode = "counted_over_limit_no_safe_fallback";
      }
    } else {
      outcomeCode = "counted_over_limit_no_safe_fallback";
    }
  }

  const identity = {
    version: countAssistedAdmissionDecisionVersion,
    profileDigest: frozenProfile.digest,
    branchState,
    selectedProjectionDigest,
    outcomeCode,
    primary,
    fallbackMaximumCostNanoUsd,
  } as const;
  return deepFreeze({
    ...identity,
    decisionDigest: contentFreeCanonicalDigest(
      "emorapy.count_assisted_branch_decision.v1",
      identity,
    ),
  });
}
