import type { FullConfig, Suite } from "@playwright/test/reporter";
import { describe, expect, it, vi } from "vitest";

import RepairPlanProfileReporter from "../../scripts/repair-plan-profile-reporter";

async function completeLane(
  outcomes: readonly string[],
  status = "passed",
  expectedStatus = "passed",
) {
  const reporter = new RepairPlanProfileReporter();
  const suite = {
    allTests: () =>
      outcomes.map((outcome) => ({
        outcome: () => outcome,
        expectedStatus,
        results: [{ status: expectedStatus }],
      })),
  } as unknown as Suite;
  reporter.onBegin({} as FullConfig, suite);
  return reporter.onEnd({
    status: status as "passed" | "failed" | "timedout" | "interrupted",
    startTime: new Date(0),
    duration: 0,
  });
}

describe("Repair Plan profile completion", () => {
  it("allows a nonempty lane only when every test ran as expected", async () => {
    expect(await completeLane(["expected", "expected"])).toBeUndefined();
  });

  it.each([
    { outcomes: [] },
    { outcomes: ["expected", "skipped"] },
    { outcomes: ["flaky"] },
  ])(
    "fails an empty, skipped or flaky profile: $outcomes",
    async ({ outcomes }) => {
      const error = vi.spyOn(console, "error").mockImplementation(() => {});
      try {
        expect(await completeLane(outcomes)).toEqual({ status: "failed" });
        expect(error).toHaveBeenCalledOnce();
      } finally {
        error.mockRestore();
      }
    },
  );

  it("does not replace an existing failed or interrupted result", async () => {
    expect(await completeLane(["unexpected"], "failed")).toBeUndefined();
    expect(await completeLane([], "interrupted")).toBeUndefined();
  });

  it("rejects an expected failure even when Playwright considers it expected", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(await completeLane(["expected"], "passed", "failed")).toEqual({
        status: "failed",
      });
    } finally {
      error.mockRestore();
    }
  });
});
