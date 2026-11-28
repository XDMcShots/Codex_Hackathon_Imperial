import { describe, expect, it } from "vitest";

import { closureRecordSummary } from "@/features/closure/closure-record-summary";

describe("[EMO-TASK-UX-009][CL-03][CL-04] closure record summary", () => {
  it("states what a conversation-only Room left behind in plain sentences", () => {
    expect(
      closureRecordSummary({
        room: "present",
        sharedFrame: "absent",
        agreement: "absent",
        repairPlan: "absent",
        sharedMemory: "absent",
      }),
    ).toEqual([
      "Your conversation history stays readable.",
      "No agreement or shared next step was made.",
    ]);
  });

  it("names every recorded stage without raw state values", () => {
    expect(
      closureRecordSummary({
        room: "present",
        sharedFrame: "present",
        agreement: "unresolved",
        repairPlan: "cancelled",
        sharedMemory: "present",
      }),
    ).toEqual([
      "Your conversation history stays readable.",
      "A shared summary of the issue was made.",
      "An agreement was proposed but not settled.",
      "A shared next step was cancelled.",
      "Some wording was saved to shared memory.",
    ]);
  });

  it("does not claim an agreement or plan means repair", () => {
    const summary = closureRecordSummary({
      room: "present",
      sharedFrame: "absent",
      agreement: "active",
      repairPlan: "active",
      sharedMemory: "absent",
    });
    expect(summary).toContain("An agreement was in place.");
    expect(summary).toContain("A shared next step was in place.");
    expect(summary.join(" ")).not.toMatch(/repaired|resolved|fixed|_/i);
  });
});
