import { describe, expect, it } from "vitest";

import {
  nextReviewStep,
  nextTextStep,
  perspectiveExchangeRules,
  perspectiveExchangeRulesVersion,
} from "@/server/domain/room/perspective-exchange-policy";
import {
  perspectiveExchangeActionRequestSchema,
  perspectiveExchangeDecisionRequestSchema,
  perspectiveExchangeDraftRequestSchema,
  perspectiveExchangeProposalRequestSchema,
} from "@/server/domain/room/perspective-exchange-request-schemas";

describe("perspective exchange contracts", () => {
  it("publishes one exact server-owned rules catalog without agreement pressure", () => {
    expect(perspectiveExchangeRulesVersion).toBe(1);
    expect(perspectiveExchangeRules.effect).toContain("not factual agreement");
    expect(perspectiveExchangeRules.exitBoundary).toContain(
      "without giving a reason",
    );
    expect(perspectiveExchangeRules.visibility).toContain(
      "Drafts and pending decisions remain private",
    );
  });

  it("owns the complete bilateral sequence and role reversal on the server", () => {
    const first = "first-user";
    const second = "second-user";

    expect(nextTextStep("first_perspective", first, second)).toEqual({
      step: "first_restatement",
      currentTurnUserId: second,
    });
    expect(nextTextStep("first_restatement", first, second)).toEqual({
      step: "first_review",
      currentTurnUserId: first,
    });
    expect(
      nextReviewStep("first_review", "correction_requested", first, second),
    ).toEqual({
      status: "active",
      step: "first_restatement_correction",
      currentTurnUserId: second,
    });
    expect(nextReviewStep("first_review", "disputed", first, second)).toEqual({
      status: "active",
      step: "second_perspective",
      currentTurnUserId: second,
    });
    expect(nextTextStep("second_perspective", first, second)).toEqual({
      step: "second_restatement",
      currentTurnUserId: first,
    });
    expect(nextTextStep("second_restatement", first, second)).toEqual({
      step: "second_review",
      currentTurnUserId: second,
    });
    expect(nextReviewStep("second_review", "unknown", first, second)).toEqual({
      status: "completed",
      step: "complete",
      currentTurnUserId: null,
    });
  });

  it("keeps command bodies strict and requires correction text only for correction", () => {
    expect(
      perspectiveExchangeProposalRequestSchema.safeParse({
        expectedRoomVersion: 1,
        accept: true,
      }).success,
    ).toBe(false);
    expect(
      perspectiveExchangeDecisionRequestSchema.safeParse({
        decision: "decline",
        expectedProposalVersion: 1,
        expectedStateVersion: 1,
        reason: "not required",
      }).success,
    ).toBe(false);
    expect(
      perspectiveExchangeDraftRequestSchema.safeParse({
        step: "first_perspective",
        exactText: "A private draft.",
        expectedDraftVersion: 0,
        expectedProposalVersion: 1,
        expectedStateVersion: 2,
      }).success,
    ).toBe(true);
    expect(
      perspectiveExchangeActionRequestSchema.safeParse({
        action: "review_restatement",
        outcome: "correction_requested",
        expectedProposalVersion: 1,
        expectedStateVersion: 4,
      }).success,
    ).toBe(false);
    expect(
      perspectiveExchangeActionRequestSchema.safeParse({
        action: "review_restatement",
        outcome: "unknown",
        correctionText: "This field is not permitted for unknown.",
        expectedProposalVersion: 1,
        expectedStateVersion: 4,
      }).success,
    ).toBe(false);
  });
});
