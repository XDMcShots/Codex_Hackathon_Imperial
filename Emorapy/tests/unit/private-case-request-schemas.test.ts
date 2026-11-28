import { describe, expect, it } from "vitest";

import {
  createPrivateCaseRequestSchema,
  discardPrivateCaseRequestSchema,
  updatePrivateCaseRequestSchema,
} from "@/server/domain/case/private-case-request-schemas";
import { neutralTopicOptions } from "@/shared/contracts/neutral-topic";

describe("private case request schemas", () => {
  it("[EMO-INV-CASE-006][EMO-ACTIVE-011] accepts only exact server-owned recipient topics", () => {
    for (const neutralTopic of neutralTopicOptions) {
      expect(
        createPrivateCaseRequestSchema.safeParse({
          privateTitle: "A private title",
          neutralTopic,
          incidentPrompt: "Private unrestricted context.",
          desiredOutcome: "Understand what happened.",
          readiness: "drafting",
        }).success,
      ).toBe(true);
    }

    for (const neutralTopic of [
      "You always ruin our plans.",
      "Your narcissism is the problem.",
      'They said "I never cared about you."',
      "Join this conversation or else.",
      "I am afraid I may be in immediate danger.",
      "\u4f60\u7e3d\u662f\u6545\u610f\u50b7\u5bb3\u6211\u3002",
    ]) {
      expect(
        createPrivateCaseRequestSchema.safeParse({
          privateTitle: "A private title",
          neutralTopic,
          incidentPrompt: "Private unrestricted context.",
          desiredOutcome: "Understand what happened.",
          readiness: "drafting",
        }).success,
      ).toBe(false);
      expect(
        updatePrivateCaseRequestSchema.safeParse({
          expectedVersion: 1,
          neutralTopic,
        }).success,
      ).toBe(false);
    }
  });

  it("[EMO-PRI-CASE-006][NFR-SEC-001] rejects caller-supplied owner and relationship authority", () => {
    expect(
      createPrivateCaseRequestSchema.safeParse({
        privateTitle: "A private title",
        neutralTopic: "A plan that changed",
        incidentPrompt: "What happened from my perspective.",
        desiredOutcome: "Understand what happened.",
        readiness: "drafting",
        ownerUserId: "00000000-0000-4000-8000-000000000001",
      }).success,
    ).toBe(false);
    expect(
      updatePrivateCaseRequestSchema.safeParse({
        expectedVersion: 1,
        relationshipId: "00000000-0000-4000-8000-000000000002",
        privateTitle: "Changed",
      }).success,
    ).toBe(false);
  });

  it("requires an exact patch and explicit discard confirmation", () => {
    expect(
      updatePrivateCaseRequestSchema.safeParse({ expectedVersion: 1 }).success,
    ).toBe(false);
    expect(
      discardPrivateCaseRequestSchema.safeParse({
        expectedVersion: 1,
        confirmed: false,
      }).success,
    ).toBe(false);
    expect(
      discardPrivateCaseRequestSchema.safeParse({
        expectedVersion: 1,
        confirmed: true,
      }).success,
    ).toBe(true);
  });
});
