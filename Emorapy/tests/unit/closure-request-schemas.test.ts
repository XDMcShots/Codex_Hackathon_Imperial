import { describe, expect, it } from "vitest";

import { closeCaseRequestSchema } from "@/server/domain/closure/closure-request-schemas";

describe("closure request schemas", () => {
  it("[EMO-OUT-CLOSE-001] accepts only the expected case version", () => {
    expect(
      closeCaseRequestSchema.safeParse({ expectedCaseVersion: 12 }).success,
    ).toBe(true);
  });

  it("[EMO-OUT-CLOSE-003,005] rejects caller-authored closure meaning and hidden includes", () => {
    expect(
      closeCaseRequestSchema.safeParse({
        expectedCaseVersion: 12,
        reason: "completed_process",
        summary: "Everything was repaired.",
        partnerOutcome: "positive",
        includePrivate: true,
        export: true,
      }).success,
    ).toBe(false);
    expect(
      closeCaseRequestSchema.safeParse({ expectedCaseVersion: 0 }).success,
    ).toBe(false);
  });
});
