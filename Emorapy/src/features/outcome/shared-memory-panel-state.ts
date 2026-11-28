import type { SharedMemoryActorReadModel } from "@/shared/contracts/memory";

export const sharedMemoryAuthorityUnavailableCodes = [
  "relationship_paused",
  "relationship_unlinked",
  "safety_hold",
] as const;

export type SharedMemoryAuthorityUnavailableCode =
  (typeof sharedMemoryAuthorityUnavailableCodes)[number];

export type SharedMemoryPanelState =
  | Readonly<{
      status: "not_loaded";
    }>
  | Readonly<{
      status: "available";
      memory: SharedMemoryActorReadModel;
    }>
  | Readonly<{
      status: "shared_access_unavailable";
    }>
  | Readonly<{
      status: "verification_failed";
    }>;

export function isSharedMemoryAuthorityUnavailableCode(
  code: unknown,
): code is SharedMemoryAuthorityUnavailableCode {
  return sharedMemoryAuthorityUnavailableCodes.includes(
    code as SharedMemoryAuthorityUnavailableCode,
  );
}
