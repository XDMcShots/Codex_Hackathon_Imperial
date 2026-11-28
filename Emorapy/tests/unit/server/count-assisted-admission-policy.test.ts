import { describe, expect, it } from "vitest";

import {
  countAssistedAdmissionProfileVersion,
  evaluateCountAssistedPostCountDecision,
  evaluateCountAssistedPreCountDecision,
  freezeCountAssistedAdmissionProfile,
  resolveCountAssistedBranchDecision,
  type CountAssistedAdmissionProfile,
} from "@/server/ai/provider-control/count-assisted-admission-policy";

const digest = (character: string) => character.repeat(64);

function profile(
  overrides: Partial<CountAssistedAdmissionProfile> = {},
): CountAssistedAdmissionProfile {
  return {
    version: countAssistedAdmissionProfileVersion,
    providerExecutionProfileDigest: digest("a"),
    reconciliationProfileDigest: digest("b"),
    requestedModel: "gpt-5.6-sol",
    serviceTier: "default",
    capability: {
      contextWindowTokens: 1_050_000,
      maxInputTokens: 922_000,
      maxOutputTokens: 128_000,
    },
    product: {
      maxInputTokens: 300_000,
      maxTotalTokens: 332_000,
      minimumOutputRunwayTokens: 8_000,
      maxRequestNanoUsd: 4_000_000_000,
    },
    pricing: {
      version: "gpt_5_6_sol_standard_2026_08_02",
      uncachedInputNanoUsdPerToken: 5_000,
      outputNanoUsdPerToken: 30_000,
      tiers: [
        {
          key: "standard_context",
          upToInputTokens: 272_000,
          inputMultiplierNumerator: 1,
          inputMultiplierDenominator: 1,
          outputMultiplierNumerator: 1,
          outputMultiplierDenominator: 1,
        },
        {
          key: "long_context",
          upToInputTokens: null,
          inputMultiplierNumerator: 2,
          inputMultiplierDenominator: 1,
          outputMultiplierNumerator: 3,
          outputMultiplierDenominator: 2,
        },
      ],
    },
    countExposure: {
      reuse: "prohibited",
      costPosture: "retained_unknown",
      reserveNanoUsd: 10_000_000,
    },
    ...overrides,
  };
}

describe("count-assisted admission policy", () => {
  it("freezes one versioned profile and changes identity with policy inputs", () => {
    const first = freezeCountAssistedAdmissionProfile(profile());
    const second = freezeCountAssistedAdmissionProfile(
      profile({ serviceTier: "flex" }),
    );

    expect(first.digest).toMatch(/^[a-f0-9]{64}$/);
    expect(second.digest).not.toBe(first.digest);
    expect(Object.isFrozen(first)).toBe(true);
    expect(Object.isFrozen(first.profile)).toBe(true);
    expect(Object.isFrozen(first.profile.pricing.tiers)).toBe(true);
    expect(() => {
      (first.profile.product as { maxInputTokens: number }).maxInputTokens = 1;
    }).toThrow();
  });

  it("counts only when exact input can change fit or pricing truth", () => {
    const frozen = freezeCountAssistedAdmissionProfile(profile());

    expect(
      evaluateCountAssistedPreCountDecision(frozen, {
        lowerBoundInputTokens: 100_000,
        upperBoundInputTokens: 200_000,
        reservedOutputTokens: 10_000,
      }),
    ).toMatchObject({
      decision: "count_unnecessary",
      outcomeCode: "far_from_boundary",
      effectiveInputLimit: 300_000,
    });
    expect(
      evaluateCountAssistedPreCountDecision(frozen, {
        lowerBoundInputTokens: 260_000,
        upperBoundInputTokens: 280_000,
        reservedOutputTokens: 10_000,
      }),
    ).toMatchObject({
      decision: "count_required",
      outcomeCode: "near_pricing_boundary",
      lowerBoundPricingTierKey: "standard_context",
      upperBoundPricingTierKey: "long_context",
    });
    expect(
      evaluateCountAssistedPreCountDecision(frozen, {
        lowerBoundInputTokens: 290_000,
        upperBoundInputTokens: 310_000,
        reservedOutputTokens: 10_000,
      }),
    ).toMatchObject({
      decision: "count_required",
      outcomeCode: "near_fit_boundary",
    });
    expect(
      evaluateCountAssistedPreCountDecision(frozen, {
        lowerBoundInputTokens: 301_000,
        upperBoundInputTokens: 320_000,
        reservedOutputTokens: 10_000,
      }),
    ).toMatchObject({
      decision: "count_forbidden",
      outcomeCode: "known_over_input_limit",
    });
    const costConstrained = freezeCountAssistedAdmissionProfile(
      profile({
        product: {
          ...profile().product,
          maxRequestNanoUsd: 750_000_000,
        },
      }),
    );
    expect(
      evaluateCountAssistedPreCountDecision(costConstrained, {
        lowerBoundInputTokens: 100_000,
        upperBoundInputTokens: 110_000,
        reservedOutputTokens: 10_000,
      }),
    ).toMatchObject({
      decision: "count_forbidden",
      outcomeCode: "known_over_request_cost",
    });
  });

  it("applies the whole-request pricing tier and output headroom exactly", () => {
    const frozen = freezeCountAssistedAdmissionProfile(profile());
    const standard = evaluateCountAssistedPostCountDecision(frozen, {
      countedInputTokens: 270_000,
      reservedOutputTokens: 10_000,
    });
    const long = evaluateCountAssistedPostCountDecision(frozen, {
      countedInputTokens: 280_000,
      reservedOutputTokens: 10_000,
    });

    expect(standard).toMatchObject({
      decision: "validated_fit",
      pricingTierKey: "standard_context",
      maximumCostNanoUsd: 1_650_000_000,
    });
    expect(long).toMatchObject({
      decision: "validated_fit",
      pricingTierKey: "long_context",
      maximumCostNanoUsd: 3_250_000_000,
    });
  });

  it("selects only the counted primary, one locally safe fallback, or termination", () => {
    const frozen = freezeCountAssistedAdmissionProfile(profile());
    const primaryProjectionDigest = digest("c");
    const fallbackProjectionDigest = digest("d");

    expect(
      resolveCountAssistedBranchDecision(frozen, {
        kind: "validated_count",
        countedInputTokens: 280_000,
        reservedOutputTokens: 10_000,
        primaryProjectionDigest,
      }),
    ).toMatchObject({
      branchState: "primary_selected",
      selectedProjectionDigest: primaryProjectionDigest,
      outcomeCode: "counted_primary_selected",
    });
    expect(
      resolveCountAssistedBranchDecision(frozen, {
        kind: "validated_count",
        countedInputTokens: 310_000,
        reservedOutputTokens: 10_000,
        primaryProjectionDigest,
        fallback: {
          projectionDigest: fallbackProjectionDigest,
          upperBoundInputTokens: 100_000,
          reservedOutputTokens: 10_000,
        },
      }),
    ).toMatchObject({
      branchState: "fallback_selected",
      selectedProjectionDigest: fallbackProjectionDigest,
      outcomeCode: "predeclared_fallback_selected",
    });
    expect(
      resolveCountAssistedBranchDecision(frozen, {
        kind: "count_delivery_unknown",
      }),
    ).toMatchObject({
      branchState: "terminated",
      selectedProjectionDigest: null,
      outcomeCode: "count_delivery_unknown",
    });
  });

  it("rejects unsafe output runway and malformed pricing tiers", () => {
    const frozen = freezeCountAssistedAdmissionProfile(profile());
    expect(() =>
      evaluateCountAssistedPreCountDecision(frozen, {
        lowerBoundInputTokens: 100,
        upperBoundInputTokens: 200,
        reservedOutputTokens: 1,
      }),
    ).toThrow("count_admission_candidate_bounds_invalid");

    expect(() =>
      freezeCountAssistedAdmissionProfile(
        profile({
          pricing: {
            ...profile().pricing,
            tiers: [
              {
                ...profile().pricing.tiers[0]!,
                upToInputTokens: null,
              },
              profile().pricing.tiers[1]!,
            ],
          },
        }),
      ),
    ).toThrow("count_admission_pricing_terminal_tier_invalid");

    expect(() =>
      resolveCountAssistedBranchDecision(
        { ...frozen, digest: digest("f") },
        { kind: "count_stale" },
      ),
    ).toThrow("count_admission_profile_digest_mismatch");
  });
});
