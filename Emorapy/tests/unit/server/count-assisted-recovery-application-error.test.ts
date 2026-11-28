import { describe, expect, it } from "vitest";

import {
  countAssistedAdmissionProfileVersion,
  evaluateCountAssistedPreCountDecision,
  freezeCountAssistedAdmissionProfile,
  resolveCountAssistedBranchDecision,
} from "@/server/ai/provider-control/count-assisted-admission-policy";
import {
  applicationErrorForCountAssistedAttemptRecovery,
  applicationErrorForCountAssistedParentRunRecovery,
} from "@/server/ai/provider-control/count-assisted-recovery-application-error";
import {
  countAssistedRecoveryAuthoritySnapshotVersion,
  countAssistedRecoverySourceVersion,
  freezeCountAssistedRecoveryAuthoritySnapshot,
  freezeCountAssistedRecoverySource,
} from "@/server/ai/provider-control/count-assisted-recovery-projection";
import { errorResponse } from "@/server/http/api-envelope";

const digest = (character: string) => character.repeat(64);

function profile() {
  return freezeCountAssistedAdmissionProfile({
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
  });
}

function deliveryUnknownSource() {
  return freezeCountAssistedRecoverySource({
    version: countAssistedRecoverySourceVersion,
    decision: resolveCountAssistedBranchDecision(profile(), {
      kind: "count_delivery_unknown",
    }),
    countAttempt: {
      state: "delivery_unknown",
      failureClass: "provider_deadline",
      costPosture: "retained_unknown",
    },
  });
}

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

describe("count-assisted public recovery application error", () => {
  it("[EMO-CTX-PROVIDER-063] exposes terminal attempt receipt replay without new exposure", async () => {
    const error = applicationErrorForCountAssistedAttemptRecovery(
      deliveryUnknownSource(),
    );

    expect(error).toMatchObject({
      code: "delivery_unknown",
      retryable: false,
      recoveryContractVersion: "provider_recovery.v1",
      recoveryScope: "attempt",
      recoveryDisposition: "receipt_replay_only",
      mayCauseAdditionalProviderExposure: false,
    });
    expect(await errorResponse(error, "attempt-reference").json()).toEqual({
      error: {
        code: "delivery_unknown",
        message:
          "AI processing could not be confirmed. No AI result was added to the conversation.",
        retryable: false,
        recoveryContractVersion: "provider_recovery.v1",
        recoveryScope: "attempt",
        recoveryDisposition: "receipt_replay_only",
        mayCauseAdditionalProviderExposure: false,
        requestId: "attempt-reference",
      },
    });
  });

  it("[EMO-CTX-PROVIDER-064] keeps parent-run new exposure separate and authority-derived", () => {
    expect(
      applicationErrorForCountAssistedParentRunRecovery(
        deliveryUnknownSource(),
        authority(),
      ),
    ).toMatchObject({
      code: "delivery_unknown",
      retryable: false,
      recoveryScope: "parent_run",
      recoveryDisposition: "new_generation_same_trigger",
      mayCauseAdditionalProviderExposure: true,
    });

    expect(
      applicationErrorForCountAssistedParentRunRecovery(
        deliveryUnknownSource(),
        authority({ visibleReplyExists: true }),
      ),
    ).toMatchObject({
      recoveryScope: "parent_run",
      recoveryDisposition: "new_trigger_required",
      mayCauseAdditionalProviderExposure: true,
    });

    expect(
      applicationErrorForCountAssistedParentRunRecovery(
        deliveryUnknownSource(),
        authority({ futureGenerationAuthorized: false }),
      ),
    ).toMatchObject({
      recoveryDisposition: "none",
      mayCauseAdditionalProviderExposure: false,
    });
  });

  it("[EMO-CTX-PROVIDER-065] returns no application error for a no-error decision", () => {
    const source = freezeCountAssistedRecoverySource({
      version: countAssistedRecoverySourceVersion,
      decision: evaluateCountAssistedPreCountDecision(profile(), {
        lowerBoundInputTokens: 100_000,
        upperBoundInputTokens: 200_000,
        reservedOutputTokens: 10_000,
      }),
      countAttempt: {
        state: "not_attempted",
        costPosture: "not_exposed",
      },
    });

    expect(applicationErrorForCountAssistedAttemptRecovery(source)).toBeNull();
    expect(
      applicationErrorForCountAssistedParentRunRecovery(source, authority()),
    ).toBeNull();
  });

  it("[EMO-CTX-PROVIDER-066] reruns canonical source validation and exposes no restricted truth", () => {
    const source = deliveryUnknownSource();

    expect(() =>
      applicationErrorForCountAssistedAttemptRecovery({ ...source }),
    ).toThrow("count_recovery_source_not_immutable");

    const error = applicationErrorForCountAssistedParentRunRecovery(
      source,
      authority(),
    );
    expect(Object.keys(error ?? {}).sort()).not.toContain(
      "restrictedDecisionDigest",
    );
    expect(JSON.stringify(error)).not.toMatch(
      /sourceDigest|snapshotDigest|inputTokens|pricingTier|providerRequest|clientRequest|graphId|nodeId/i,
    );
  });
});
