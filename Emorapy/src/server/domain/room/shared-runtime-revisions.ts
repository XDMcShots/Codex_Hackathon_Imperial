export const sharedCaseMemoryRuntimeRevision = "ecr_shared_runtime_v2";
export const sharedCaseBriefRuntimeRevision = "ecr_shared_runtime_v3";
export const sharedCaseBriefMemoryRuntimeRevision = "ecr_shared_runtime_v4";

export function sharedRuntimeRequiresCaseMemory(
  runtimeRevision: string,
): boolean {
  return (
    runtimeRevision === sharedCaseMemoryRuntimeRevision ||
    runtimeRevision === sharedCaseBriefMemoryRuntimeRevision
  );
}

export function sharedRuntimeRequiresCaseBrief(
  runtimeRevision: string,
): boolean {
  return (
    runtimeRevision === sharedCaseBriefRuntimeRevision ||
    runtimeRevision === sharedCaseBriefMemoryRuntimeRevision
  );
}
