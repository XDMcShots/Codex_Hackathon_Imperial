import { describe, expect, it } from "vitest";

import { caseReadinessCommandSchema } from "@/server/domain/case/case-readiness-request-schemas";

describe("case readiness request schema", () => {
  it("accepts only server-derivable readiness commands", () => {
    expect(
      caseReadinessCommandSchema.safeParse({
        action: "mark_ready",
        expectedReadinessVersion: 0,
        expectedPreparationVersion: 2,
      }).success,
    ).toBe(true);
    expect(
      caseReadinessCommandSchema.safeParse({
        action: "return_to_preparation",
        expectedReadinessVersion: 1,
      }).success,
    ).toBe(true);
  });

  it("rejects client-supplied truth, owner, partner, capsule, and room fields", () => {
    for (const injected of [
      { ready: true },
      { ownerUserId: "00000000-0000-4000-8000-000000000001" },
      { partnerState: "ready" },
      { capsuleIds: ["00000000-0000-4000-8000-000000000001"] },
      { roomState: "room_ready" },
      { sharedCapsuleText: "private payload" },
    ]) {
      expect(
        caseReadinessCommandSchema.safeParse({
          action: "mark_ready",
          expectedReadinessVersion: 0,
          expectedPreparationVersion: 2,
          ...injected,
        }).success,
      ).toBe(false);
    }
  });

  it("requires exact nonnegative readiness and positive preparation versions", () => {
    expect(
      caseReadinessCommandSchema.safeParse({
        action: "mark_ready",
        expectedReadinessVersion: -1,
        expectedPreparationVersion: 0,
      }).success,
    ).toBe(false);
    expect(
      caseReadinessCommandSchema.safeParse({
        action: "return_to_preparation",
        expectedReadinessVersion: 0,
      }).success,
    ).toBe(false);
  });
});
