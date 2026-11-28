import { describe, expect, it } from "vitest";

import {
  countAssistedAdmissionProfileVersion,
  evaluateCountAssistedPreCountDecision,
  freezeCountAssistedAdmissionProfile,
  resolveCountAssistedBranchDecision,
  type CountAssistedAdmissionProfile,
} from "@/server/ai/provider-control/count-assisted-admission-policy";
import {
  countAssistedRecoveryAuthoritySnapshotVersion,
  countAssistedRecoverySourceVersion,
  freezeCountAssistedRecoveryAuthoritySnapshot,
  freezeCountAssistedRecoverySource,
  projectCountAssistedAttemptRecovery,
  projectCountAssistedParentRunRecovery,
} from "@/server/ai/provider-control/count-assisted-recovery-projection";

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

const frozenProfile = () => freezeCountAssistedAdmissionProfile(profile());

function authority(
  overrides: Partial<
    Parameters<typeof freezeCountAssistedRecoveryAuthoritySnapshot>[0]
  > = {},
) {
  return freezeCountAssistedRecoveryAuthoritySnapshot({
    version: countAssistedRecoveryAuthoritySnapshotVersion,
    futureGenerationAuthorized: true,
    inputChangingActionAvailable: true,
    originalTriggerIsLatest: true,
    visibleReplyExists: false,
    laterHumanTriggerExists: false,
    countGateAvailable: true,
    countBreakerClosed: true,
    budgetAuthorized: true,
    ...overrides,
  });
}

function farFromBoundarySource() {
  const decision = evaluateCountAssistedPreCountDecision(frozenProfile(), {
    lowerBoundInputTokens: 100_000,
    upperBoundInputTokens: 200_000,
    reservedOutputTokens: 10_000,
  });
  return freezeCountAssistedRecoverySource({
    version: countAssistedRecoverySourceVersion,
    decision,
    countAttempt: {
      state: "not_attempted",
      costPosture: "not_exposed",
    },
  });
}

function branchSource(
  outcome:
    | "count_unavailable"
    | "count_delivery_unknown"
    | "count_stale"
    | "count_breaker_blocked",
  countAttempt:
    | Readonly<{ state: "not_attempted"; costPosture: "not_exposed" }>
    | Readonly<{
        state: "failed" | "delivery_unknown";
        failureClass: string;
        costPosture: "retained_unknown";
      }>,
) {
  const frozen = frozenProfile();
  return freezeCountAssistedRecoverySource({
    version: countAssistedRecoverySourceVersion,
    decision: resolveCountAssistedBranchDecision(frozen, { kind: outcome }),
    countAttempt,
  });
}

describe("count-assisted recovery projection", () => {
  it("[EMO-CTX-PROVIDER-054] gives successful and far-boundary decisions no count-layer error or recovery", () => {
    const far = farFromBoundarySource();
    const frozen = frozenProfile();
    const selected = freezeCountAssistedRecoverySource({
      version: countAssistedRecoverySourceVersion,
      decision: resolveCountAssistedBranchDecision(frozen, {
        kind: "validated_count",
        countedInputTokens: 200_000,
        reservedOutputTokens: 10_000,
        primaryProjectionDigest: digest("c"),
      }),
      countAttempt: {
        state: "count_completed",
        costPosture: "retained_unknown",
      },
    });

    for (const source of [far, selected]) {
      expect(projectCountAssistedAttemptRecovery(source)).toMatchObject({
        scope: "attempt",
        applicationErrorClass: null,
        recoveryDisposition: "none",
        mayCauseAdditionalProviderExposure: false,
      });
      expect(
        projectCountAssistedParentRunRecovery(source, authority()),
      ).toMatchObject({
        scope: "parent_run",
        applicationErrorClass: null,
        recoveryDisposition: "none",
        mayCauseAdditionalProviderExposure: false,
      });
    }
  });

  it("[EMO-CTX-PROVIDER-055] keeps input and cost denial distinct without unchanged retry", () => {
    const inputDenied = freezeCountAssistedRecoverySource({
      version: countAssistedRecoverySourceVersion,
      decision: evaluateCountAssistedPreCountDecision(frozenProfile(), {
        lowerBoundInputTokens: 301_000,
        upperBoundInputTokens: 320_000,
        reservedOutputTokens: 10_000,
      }),
      countAttempt: {
        state: "not_attempted",
        costPosture: "not_exposed",
      },
    });
    const costProfile = freezeCountAssistedAdmissionProfile(
      profile({
        product: {
          ...profile().product,
          maxRequestNanoUsd: 750_000_000,
        },
      }),
    );
    const costDenied = freezeCountAssistedRecoverySource({
      version: countAssistedRecoverySourceVersion,
      decision: evaluateCountAssistedPreCountDecision(costProfile, {
        lowerBoundInputTokens: 100_000,
        upperBoundInputTokens: 110_000,
        reservedOutputTokens: 10_000,
      }),
      countAttempt: {
        state: "not_attempted",
        costPosture: "not_exposed",
      },
    });

    expect(projectCountAssistedAttemptRecovery(inputDenied)).toMatchObject({
      applicationErrorClass: "request_too_large",
      recoveryDisposition: "none",
      mayCauseAdditionalProviderExposure: false,
    });
    expect(
      projectCountAssistedParentRunRecovery(inputDenied, authority()),
    ).toMatchObject({
      applicationErrorClass: "request_too_large",
      recoveryDisposition: "new_trigger_required",
      mayCauseAdditionalProviderExposure: true,
    });
    expect(
      projectCountAssistedParentRunRecovery(costDenied, authority()),
    ).toMatchObject({
      applicationErrorClass: "model_budget_exhausted",
      recoveryDisposition: "none",
      mayCauseAdditionalProviderExposure: false,
    });
  });

  it("[EMO-CTX-PROVIDER-056] derives unavailable, rate, stale, and breaker mapping without caller retry labels", () => {
    const unavailable = branchSource("count_unavailable", {
      state: "not_attempted",
      costPosture: "not_exposed",
    });
    const rateLimited = branchSource("count_unavailable", {
      state: "failed",
      failureClass: "provider_rate_limit",
      costPosture: "retained_unknown",
    });
    const stale = branchSource("count_stale", {
      state: "not_attempted",
      costPosture: "not_exposed",
    });
    const blocked = branchSource("count_breaker_blocked", {
      state: "not_attempted",
      costPosture: "not_exposed",
    });

    expect(projectCountAssistedAttemptRecovery(unavailable)).toMatchObject({
      applicationErrorClass: "model_unavailable",
      recoveryDisposition: "none",
    });
    expect(projectCountAssistedAttemptRecovery(rateLimited)).toMatchObject({
      applicationErrorClass: "rate_limited",
      recoveryDisposition: "receipt_replay_only",
    });
    expect(projectCountAssistedAttemptRecovery(stale)).toMatchObject({
      applicationErrorClass: "retryable_failure",
      recoveryDisposition: "none",
    });
    expect(projectCountAssistedAttemptRecovery(blocked)).toMatchObject({
      applicationErrorClass: "model_unavailable",
      recoveryDisposition: "none",
    });

    expect(() =>
      freezeCountAssistedRecoverySource({
        version: countAssistedRecoverySourceVersion,
        decision: unavailable.decision,
        countAttempt: unavailable.countAttempt,
        retryable: true,
      } as never),
    ).toThrow("count_recovery_source_fields_invalid");
    expect(() =>
      freezeCountAssistedRecoverySource({
        version: countAssistedRecoverySourceVersion,
        decision: unavailable.decision,
        countAttempt: unavailable.countAttempt,
        applicationErrorClass: "rate_limited",
      } as never),
    ).toThrow("count_recovery_source_fields_invalid");
    expect(() =>
      freezeCountAssistedRecoverySource({
        version: countAssistedRecoverySourceVersion,
        decision: {
          ...unavailable.decision,
          outcomeCode: "count_breaker_blocked",
        } as never,
        countAttempt: unavailable.countAttempt,
      }),
    ).toThrow("count_recovery_decision_digest_mismatch");
  });

  it("[EMO-CTX-PROVIDER-057] separates ambiguous attempt replay from a newly authorized parent operation", () => {
    const source = branchSource("count_delivery_unknown", {
      state: "delivery_unknown",
      failureClass: "provider_deadline",
      costPosture: "retained_unknown",
    });
    const attempt = projectCountAssistedAttemptRecovery(source);
    const parent = projectCountAssistedParentRunRecovery(source, authority());

    expect(attempt).toMatchObject({
      scope: "attempt",
      applicationErrorClass: "delivery_unknown",
      recoveryDisposition: "receipt_replay_only",
      mayCauseAdditionalProviderExposure: false,
    });
    expect(parent).toMatchObject({
      scope: "parent_run",
      applicationErrorClass: "delivery_unknown",
      recoveryDisposition: "new_generation_same_trigger",
      mayCauseAdditionalProviderExposure: true,
    });
    expect(parent.restrictedDecisionDigest).not.toBe(
      attempt.restrictedDecisionDigest,
    );
  });

  it("[EMO-CTX-PROVIDER-058] removes same-trigger generation when trigger or current authority is ineligible", () => {
    const source = branchSource("count_delivery_unknown", {
      state: "delivery_unknown",
      failureClass: "provider_transport",
      costPosture: "retained_unknown",
    });
    for (const change of [
      { originalTriggerIsLatest: false },
      { visibleReplyExists: true },
      { laterHumanTriggerExists: true },
    ]) {
      expect(
        projectCountAssistedParentRunRecovery(source, authority(change)),
      ).toMatchObject({
        recoveryDisposition: "new_trigger_required",
        mayCauseAdditionalProviderExposure: true,
      });
    }
    for (const change of [
      { futureGenerationAuthorized: false },
      { countGateAvailable: false },
      { countBreakerClosed: false },
      { budgetAuthorized: false },
    ]) {
      expect(
        projectCountAssistedParentRunRecovery(source, authority(change)),
      ).toMatchObject({
        recoveryDisposition: "none",
        mayCauseAdditionalProviderExposure: false,
      });
    }
    expect(() =>
      freezeCountAssistedRecoveryAuthoritySnapshot({
        ...authority(),
        retryable: true,
      } as never),
    ).toThrow("count_recovery_authority_fields_invalid");
  });

  it("[EMO-CTX-PROVIDER-059] emits no count, limit, cost, provider, graph, participant, or source detail", () => {
    const source = branchSource("count_delivery_unknown", {
      state: "delivery_unknown",
      failureClass: "provider_delivery_unknown",
      costPosture: "retained_unknown",
    });
    const projection = projectCountAssistedParentRunRecovery(
      source,
      authority(),
    );

    expect(Object.keys(projection).sort()).toEqual([
      "applicationErrorClass",
      "mayCauseAdditionalProviderExposure",
      "recoveryDisposition",
      "restrictedDecisionDigest",
      "scope",
      "version",
    ]);
    expect(JSON.stringify(projection)).not.toMatch(
      /inputTokens|effectiveLimit|maximumCost|pricingTier|providerRequest|clientRequest|graphId|nodeId|participant|threadId|roomId|sourceDigest/i,
    );
  });

  it("[EMO-CTX-PROVIDER-060] retains unknown count cost without projecting zero or usage truth", () => {
    const source = branchSource("count_unavailable", {
      state: "failed",
      failureClass: "provider_overload",
      costPosture: "retained_unknown",
    });
    const projection = projectCountAssistedAttemptRecovery(source);

    expect(source.countAttempt.costPosture).toBe("retained_unknown");
    expect(projection).not.toHaveProperty("costPosture");
    expect(projection).not.toHaveProperty("actualCost");
    expect(Object.isFrozen(source)).toBe(true);
    expect(Object.isFrozen(source.countAttempt)).toBe(true);
    expect(Object.isFrozen(projection)).toBe(true);
    expect(
      freezeCountAssistedRecoverySource({
        version: countAssistedRecoverySourceVersion,
        decision: source.decision,
        countAttempt: source.countAttempt,
      }).sourceDigest,
    ).toBe(source.sourceDigest);
    expect(() => projectCountAssistedAttemptRecovery({ ...source })).toThrow(
      "count_recovery_source_not_immutable",
    );
  });

  it("[EMO-CTX-PROVIDER-061] remains independent from continuity and preserves far-boundary generation", () => {
    const source = farFromBoundarySource();
    const projection = projectCountAssistedParentRunRecovery(
      source,
      authority({
        countGateAvailable: false,
        countBreakerClosed: false,
        budgetAuthorized: false,
      }),
    );

    expect(projection).toMatchObject({
      applicationErrorClass: null,
      recoveryDisposition: "none",
      mayCauseAdditionalProviderExposure: false,
    });
    expect(JSON.stringify({ source, projection })).not.toMatch(
      /continuity|compact|retrieval|files|batch/i,
    );
  });
});
