export const privateRuntimePreferenceLegacyRevision =
  "ecr_personal_runtime_v1" as const;
export const privateRuntimePreferenceFeatureRevision =
  "ecr_personal_runtime_v2" as const;
export const privateRuntimeMemoryFeatureRevision =
  "ecr_personal_runtime_v3" as const;

export function supportsPrivateRuntimePreferences(
  runtimeRevision: string,
): boolean {
  return (
    runtimeRevision === privateRuntimePreferenceFeatureRevision ||
    runtimeRevision === privateRuntimeMemoryFeatureRevision
  );
}

export function supportsPrivateRuntimeMemory(runtimeRevision: string): boolean {
  return runtimeRevision === privateRuntimeMemoryFeatureRevision;
}
