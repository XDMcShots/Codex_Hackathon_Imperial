import { describe, expect, it } from "vitest";

import {
  openSafetyCheckRequestSchema,
  safetyCheckActionRequestSchema,
} from "@/server/domain/safety/safety-request-schemas";

describe("safety request schemas", () => {
  it("accepts exact open and action commands", () => {
    expect(
      openSafetyCheckRequestSchema.safeParse({ expectedCaseVersion: 4 })
        .success,
    ).toBe(true);
    expect(
      safetyCheckActionRequestSchema.safeParse({
        expectedCheckVersion: 1,
        expectedCaseVersion: 4,
        action: "activate_hold",
      }).success,
    ).toBe(true);
    expect(
      safetyCheckActionRequestSchema.safeParse({
        expectedCheckVersion: 1,
        expectedCaseVersion: 4,
        action: "dismiss",
      }).success,
    ).toBe(true);
  });

  it("rejects unknown fields, invalid versions, and a resume action", () => {
    expect(
      openSafetyCheckRequestSchema.safeParse({
        expectedCaseVersion: 1,
        reason: "private content",
      }).success,
    ).toBe(false);
    expect(
      safetyCheckActionRequestSchema.safeParse({
        expectedCheckVersion: 0,
        expectedCaseVersion: 1,
        action: "activate_hold",
      }).success,
    ).toBe(false);
    expect(
      safetyCheckActionRequestSchema.safeParse({
        expectedCheckVersion: 1,
        expectedCaseVersion: 1,
        action: "resume",
      }).success,
    ).toBe(false);
  });
});
