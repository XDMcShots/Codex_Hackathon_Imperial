import type { ClosureStageManifestReadModel } from "@/shared/contracts/closure";

// Plain-language summary of what a closed shared case recorded. It reports
// presence only and never implies repair, agreement quality or feelings.
export function closureRecordSummary(
  manifest: ClosureStageManifestReadModel,
): string[] {
  const lines = [
    manifest.room === "present"
      ? "Your conversation history stays readable."
      : "No shared conversation took place.",
  ];
  if (manifest.sharedFrame === "present") {
    lines.push("A shared summary of the issue was made.");
  }
  if (manifest.agreement === "active") {
    lines.push("An agreement was in place.");
  } else if (manifest.agreement === "unresolved") {
    lines.push("An agreement was proposed but not settled.");
  }
  if (manifest.repairPlan === "active") {
    lines.push("A shared next step was in place.");
  } else if (manifest.repairPlan === "cancelled") {
    lines.push("A shared next step was cancelled.");
  }
  if (manifest.sharedMemory === "present") {
    lines.push("Some wording was saved to shared memory.");
  }
  if (manifest.agreement === "absent" && manifest.repairPlan === "absent") {
    lines.push("No agreement or shared next step was made.");
  }
  return lines;
}
