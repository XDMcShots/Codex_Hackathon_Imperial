import { describe, expect, it } from "vitest";

import {
  roomActivationRequestSchema,
  roomActivityConfirmationRequestSchema,
  roomActivityPreferenceRequestSchema,
  roomActivityStartRequestSchema,
  roomCharterDecisionRequestSchema,
  roomCharterProposalRequestSchema,
  roomEventQuerySchema,
  roomMessageFutureAiUseWithdrawalRequestSchema,
  roomMessageRequestSchema,
  roomRepairPlanCancellationRequestSchema,
  roomRepairPlanCandidateSetRequestSchema,
  roomRepairPlanDesignBallotRequestSchema,
  roomRepairPlanDesignContinueRequestSchema,
  roomRepairPlanDesignFitRequestSchema,
  roomRepairPlanDesignStartRequestSchema,
  roomRepairPlanRefinementRequestSchema,
} from "@/server/domain/room/room-request-schemas";

describe("shared room request schemas", () => {
  it("[EMO-ROOM-CHAT-001] accepts only exact activation authority", () => {
    expect(
      roomActivationRequestSchema.safeParse({
        expectedSelfReadinessVersion: 1,
      }).success,
    ).toBe(true);
    expect(
      roomActivationRequestSchema.safeParse({
        expectedSelfReadinessVersion: 1,
        expectedCaseVersion: 8,
        expectedPartnerReadinessVersion: 2,
        mode: "guide",
        authorUserId: "00000000-0000-4000-8000-000000000001",
        sharedSource: "PRIVATE_CANARY",
      }).success,
    ).toBe(false);
  });

  it("[EMO-ROOM-CHAT-004] binds one human message to an exact room version", () => {
    expect(
      roomMessageRequestSchema.safeParse({
        text: "I want to understand what happened.",
        clientMessageId: "00000000-0000-4000-8000-000000000001",
        expectedRoomVersion: 9,
      }).success,
    ).toBe(true);
    expect(
      roomMessageRequestSchema.safeParse({
        text: "I want to understand what happened.",
        clientMessageId: "00000000-0000-4000-8000-000000000001",
        expectedRoomVersion: 9,
        authorUserId: "00000000-0000-4000-8000-000000000002",
        authorType: "ai",
      }).success,
    ).toBe(false);
  });

  it("[EMO-CTX-SHR-SOURCE-004] accepts only an exact future-use reduction fence", () => {
    const exactRequest = {
      expectedMessageVersion: 1,
      expectedFutureUseVersion: 2,
      expectedFutureUseState: "eligible" as const,
      expectedCompatibilityRevision: 1,
    };

    expect(
      roomMessageFutureAiUseWithdrawalRequestSchema.safeParse(exactRequest)
        .success,
    ).toBe(true);
    expect(
      roomMessageFutureAiUseWithdrawalRequestSchema.safeParse({
        ...exactRequest,
        expectedCompatibilityRevision: 2,
      }).success,
    ).toBe(false);
    expect(
      roomMessageFutureAiUseWithdrawalRequestSchema.safeParse({
        ...exactRequest,
        sourceAuthorUserId: "00000000-0000-4000-8000-000000000001",
      }).success,
    ).toBe(false);
  });

  it("[EMO-ROOM-CHAT-003] accepts only one opaque event cursor", () => {
    expect(
      roomEventQuerySchema.safeParse({
        cursor: "opaque-event-cursor-with-safe-length",
      }).success,
    ).toBe(true);
    expect(roomEventQuerySchema.safeParse({}).success).toBe(false);
    expect(
      roomEventQuerySchema.safeParse({
        cursor: "opaque-event-cursor-with-safe-length",
        includePrivate: true,
      }).success,
    ).toBe(false);
  });

  it("[EMO-ROOM-CHARTER-003..005] binds charter actions to exact server state", () => {
    expect(
      roomCharterProposalRequestSchema.safeParse({
        mode: "guide",
        triggerIds: ["clarify_fact_perspective_boundary"],
        expectedRoomVersion: 12,
        expectedEffectiveCharterVersion: 1,
        expectedPendingCharterVersion: null,
      }).success,
    ).toBe(true);
    expect(
      roomCharterProposalRequestSchema.safeParse({
        mode: "guide",
        triggerIds: ["unknown_trigger"],
        expectedRoomVersion: 12,
        expectedEffectiveCharterVersion: 1,
        expectedPendingCharterVersion: null,
        proposerUserId: "00000000-0000-4000-8000-000000000001",
      }).success,
    ).toBe(false);
    expect(
      roomCharterProposalRequestSchema.safeParse({
        mode: "guide",
        triggerIds: ["offer_perspective_exchange"],
        expectedRoomVersion: 12,
        expectedEffectiveCharterVersion: 1,
        expectedPendingCharterVersion: null,
      }).success,
    ).toBe(false);
    expect(
      roomCharterDecisionRequestSchema.safeParse({
        decision: "approve",
        expectedRoomVersion: 13,
        expectedEffectiveCharterVersion: 1,
        expectedPendingCharterVersion: 2,
      }).success,
    ).toBe(true);
    expect(
      roomCharterDecisionRequestSchema.safeParse({
        decision: "approve",
        expectedRoomVersion: 13,
        expectedEffectiveCharterVersion: 1,
        expectedPendingCharterVersion: 2,
        reason: "PRIVATE_CANARY",
      }).success,
    ).toBe(false);
  });

  it("[EMO-MOD-ACTIVITY-001..005] rejects caller-selected activity authority and effects", () => {
    expect(
      roomActivityStartRequestSchema.safeParse({
        expectedRoomVersion: 12,
        expectedCatalogVersion: "activity_catalog_v1",
        expectedLatestAgreementVersion: 1,
        expectedActiveAgreementVersion: 1,
        expectedUnresolvedId: null,
      }).success,
    ).toBe(true);
    expect(
      roomActivityStartRequestSchema.safeParse({
        expectedRoomVersion: 12,
        expectedCatalogVersion: "activity_catalog_v1",
        expectedLatestAgreementVersion: 1,
        expectedActiveAgreementVersion: 1,
        expectedUnresolvedId: null,
        participantUserIds: ["00000000-0000-4000-8000-000000000001"],
        candidateIds: ["private_canary"],
      }).success,
    ).toBe(false);
    expect(
      roomActivityPreferenceRequestSchema.safeParse({
        expectedRoundVersion: 1,
        expectedCatalogVersion: "activity_catalog_v1",
        preference: "select",
        candidateId: "cook_simple_meal",
      }).success,
    ).toBe(true);
    expect(
      roomActivityPreferenceRequestSchema.safeParse({
        expectedRoundVersion: 1,
        expectedCatalogVersion: "activity_catalog_v1",
        preference: "decline",
        candidateId: null,
      }).success,
    ).toBe(true);
    for (const legacyPreference of [
      "maybe",
      "request_alternatives",
      "skip_activity_stage",
    ]) {
      expect(
        roomActivityPreferenceRequestSchema.safeParse({
          expectedRoundVersion: 1,
          expectedCatalogVersion: "activity_catalog_v1",
          preference: legacyPreference,
          candidateId: legacyPreference === "maybe" ? "cook_simple_meal" : null,
        }).success,
      ).toBe(false);
    }
    expect(
      roomActivityPreferenceRequestSchema.safeParse({
        expectedRoundVersion: 1,
        expectedCatalogVersion: "activity_catalog_v1",
        preference: "select",
        candidateId: "cook_simple_meal",
        partnerPreference: "decline",
        matched: true,
      }).success,
    ).toBe(false);
    expect(
      roomActivityConfirmationRequestSchema.safeParse({
        expectedRoundVersion: 2,
        expectedCatalogVersion: "activity_catalog_v1",
        candidateId: "cook_simple_meal",
      }).success,
    ).toBe(true);
    expect(
      roomActivityConfirmationRequestSchema.safeParse({
        expectedRoundVersion: 2,
        expectedCatalogVersion: "activity_catalog_v1",
        candidateId: "cook_simple_meal",
        activatePlan: true,
      }).success,
    ).toBe(false);
    expect(
      roomRepairPlanCancellationRequestSchema.safeParse({
        expectedRoundVersion: 3,
        expectedPlanVersion: 1,
      }).success,
    ).toBe(true);
    expect(
      roomRepairPlanCancellationRequestSchema.safeParse({
        expectedRoundVersion: 3,
        expectedPlanVersion: 1,
        reason: "PRIVATE_CANARY",
        completed: true,
      }).success,
    ).toBe(false);
  });

  it("[EMO-RP-CO-DESIGN-002] accepts exact pre-activation commands and rejects caller authority or duplicate ballot choices", () => {
    expect(
      roomRepairPlanDesignStartRequestSchema.safeParse({
        expectedRoomVersion: 12,
        expectedCatalogVersion: "activity_catalog_v1",
        expectedLatestAgreementVersion: 1,
        expectedActiveAgreementVersion: 1,
        expectedUnresolvedId: null,
      }).success,
    ).toBe(true);
    expect(
      roomRepairPlanDesignStartRequestSchema.safeParse({
        expectedRoomVersion: 12,
        expectedCatalogVersion: "activity_catalog_v1",
        expectedLatestAgreementVersion: 1,
        expectedActiveAgreementVersion: 1,
        expectedUnresolvedId: null,
        participantUserIds: ["00000000-0000-4000-8000-000000000001"],
        candidateIds: ["private_canary"],
      }).success,
    ).toBe(false);
    const ballot = {
      expectedSessionVersion: 1,
      expectedCandidateSetVersion: 1,
      expectedBallotVersion: 0,
      preferredCandidateId: "cook_simple_meal",
      openToCandidateId: "short_parallel_walk",
    };
    expect(
      roomRepairPlanDesignBallotRequestSchema.safeParse(ballot).success,
    ).toBe(true);
    expect(
      roomRepairPlanDesignBallotRequestSchema.safeParse({
        ...ballot,
        openToCandidateId: ballot.preferredCandidateId,
      }).success,
    ).toBe(false);
    expect(
      roomRepairPlanDesignBallotRequestSchema.safeParse({
        ...ballot,
        overlapCandidateIds: ["cook_simple_meal"],
      }).success,
    ).toBe(false);
    expect(
      roomRepairPlanDesignContinueRequestSchema.safeParse({
        expectedSessionVersion: 2,
      }).success,
    ).toBe(true);
  });

  it("[EMO-RP-FIT-001..003] accepts only reason-free owner fit, candidate finalization, and refinement fences", () => {
    const fit = {
      action: "set" as const,
      expectedSessionVersion: 1,
      expectedFitVersion: 0,
      expectedPublicEffectNoticeVersion:
        "repair_plan_fit_public_effect_notice_v1" as const,
      fitDisposition: {
        disposition: "use_fit" as const,
        fit: {
          time: "thirty_minutes" as const,
          purchase: "no_purchase" as const,
          participation: "either" as const,
          intensity: "light" as const,
          access: "home" as const,
          novelty: "small_new_idea" as const,
        },
      },
    };
    expect(roomRepairPlanDesignFitRequestSchema.safeParse(fit).success).toBe(
      true,
    );
    expect(
      roomRepairPlanDesignFitRequestSchema.safeParse({
        ...fit,
        reason: "PRIVATE_CANARY",
        participantUserId: "00000000-0000-4000-8000-000000000001",
      }).success,
    ).toBe(false);
    expect(
      roomRepairPlanDesignFitRequestSchema.safeParse({
        action: "withdraw",
        expectedSessionVersion: 1,
        expectedFitVersion: 0,
      }).success,
    ).toBe(false);
    expect(
      roomRepairPlanCandidateSetRequestSchema.safeParse({
        expectedSessionVersion: 1,
        expectedCandidateSetVersion: null,
      }).success,
    ).toBe(true);
    expect(
      roomRepairPlanCandidateSetRequestSchema.safeParse({
        expectedSessionVersion: 1,
        expectedCandidateSetVersion: null,
        candidateIds: ["private_canary"],
      }).success,
    ).toBe(false);
    expect(
      roomRepairPlanRefinementRequestSchema.safeParse({
        expectedSessionVersion: 3,
        expectedCandidateSetVersion: 1,
        expectedRefinementVersion: 0,
      }).success,
    ).toBe(true);
  });
});
