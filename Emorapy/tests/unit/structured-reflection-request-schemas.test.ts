import { describe, expect, it } from "vitest";

import {
  addStructuredReflectionItemRequestSchema,
  decideStructuredReflectionItemRequestSchema,
  generateStructuredReflectionRequestSchema,
} from "@/server/domain/case/structured-reflection-request-schemas";

describe("structured reflection request schemas", () => {
  it("[EMO-PRI-STRUCTURE-001][NFR-SEC-001] rejects caller-supplied owner, source, and eligibility authority", () => {
    expect(
      generateStructuredReflectionRequestSchema.safeParse({
        expectedCaseVersion: 1,
        ownerUserId: "00000000-0000-4000-8000-000000000001",
      }).success,
    ).toBe(false);
    expect(
      addStructuredReflectionItemRequestSchema.safeParse({
        expectedCaseVersion: 1,
        itemType: "observation",
        content: "The plan did not happen.",
        uncertaintyLabel: "direct",
        eligibleForCapsule: true,
      }).success,
    ).toBe(false);
  });

  it("requires exact action-specific owner decisions", () => {
    expect(
      decideStructuredReflectionItemRequestSchema.safeParse({
        action: "correct",
        expectedVersion: 1,
        itemType: "interpretation",
        content: "I took the missed plan to mean I was not a priority.",
        uncertaintyLabel: "tentative",
        confirmationStatus: "uncertain",
      }).success,
    ).toBe(true);
    expect(
      decideStructuredReflectionItemRequestSchema.safeParse({
        action: "confirm",
        expectedVersion: 1,
        content: "Caller cannot replace content during confirmation.",
      }).success,
    ).toBe(false);
    expect(
      decideStructuredReflectionItemRequestSchema.safeParse({
        action: "correct",
        expectedVersion: 1,
        itemType: "fact",
        content: "Unsupported authority.",
        uncertaintyLabel: "direct",
        confirmationStatus: "confirmed",
      }).success,
    ).toBe(false);
  });
});
