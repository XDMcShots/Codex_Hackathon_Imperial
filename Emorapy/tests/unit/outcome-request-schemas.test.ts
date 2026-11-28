import { describe, expect, it } from "vitest";

import {
  privateOutcomeSkipRequestSchema,
  privateOutcomeWriteRequestSchema,
  repairPlanCompletionReportRequestSchema,
} from "@/server/domain/outcomes/outcome-request-schemas";

const answers = {
  feltHeard: "partly",
  accurateRepresentation: "yes",
  agreementRealistic: "no",
  activityEffect: "mixed",
  communicationBehavior: "partly",
  privateReflection: "I need more time before drawing a conclusion.",
  shareableInsightDraft: null,
  privateSupportRequested: true,
} as const;

describe("private outcome request schemas", () => {
  it("[EMO-OUT-CHECKIN-001] accepts exact private save and submit shapes", () => {
    expect(
      privateOutcomeWriteRequestSchema.safeParse({
        action: "save",
        expectedOutcomeVersion: 1,
        expectedPromptSchemaVersion: "private_outcome_v1",
        answers,
      }).success,
    ).toBe(true);
    expect(
      privateOutcomeWriteRequestSchema.safeParse({
        action: "submit",
        expectedOutcomeVersion: 2,
        expectedPromptSchemaVersion: "private_outcome_v1",
        answers,
      }).success,
    ).toBe(true);
  });

  it("[EMO-OUT-CHECKIN-002,003] rejects caller-selected authority and shared effects", () => {
    expect(
      privateOutcomeWriteRequestSchema.safeParse({
        action: "submit",
        expectedOutcomeVersion: 1,
        expectedPromptSchemaVersion: "private_outcome_v1",
        answers,
        ownerUserId: "00000000-0000-4000-8000-000000000001",
        partnerStatus: "submitted",
        classification: "matched",
        shareWithPartner: true,
        closeCase: true,
        safetyFinding: "safe",
        learningEligible: true,
      }).success,
    ).toBe(false);
    expect(
      privateOutcomeWriteRequestSchema.safeParse({
        action: "submit",
        expectedOutcomeVersion: 1,
        expectedPromptSchemaVersion: "private_outcome_v2",
        answers,
      }).success,
    ).toBe(false);
  });

  it("[EMO-OUT-CHECKIN-004] keeps skip reason-free and version-bound", () => {
    expect(
      privateOutcomeSkipRequestSchema.safeParse({ expectedOutcomeVersion: 2 })
        .success,
    ).toBe(true);
    expect(
      privateOutcomeSkipRequestSchema.safeParse({
        expectedOutcomeVersion: 2,
        reason: "PRIVATE_CANARY",
        partnerNotified: true,
      }).success,
    ).toBe(false);
  });

  it("[EMO-MOD-ACTIVITY-003,005] accepts only an owner-private completion report", () => {
    expect(
      repairPlanCompletionReportRequestSchema.safeParse({
        expectedOutcomeVersion: 1,
        expectedPlanVersion: 1,
        expectedReportVersion: 0,
        completion: "uncertain",
      }).success,
    ).toBe(true);
    expect(
      repairPlanCompletionReportRequestSchema.safeParse({
        expectedOutcomeVersion: 1,
        expectedPlanVersion: 1,
        expectedReportVersion: 0,
        completion: "completed",
        ownerUserId: "00000000-0000-4000-8000-000000000001",
        markPlanCompleted: true,
        effectivenessScore: 10,
      }).success,
    ).toBe(false);
  });
});
