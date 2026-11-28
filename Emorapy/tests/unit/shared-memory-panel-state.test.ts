import { describe, expect, it } from "vitest";

import { isSharedMemoryAuthorityUnavailableCode } from "@/features/outcome/shared-memory-panel-state";

describe("shared-memory outcome panel state", () => {
  it.each([
    "relationship_paused",
    "relationship_unlinked",
    "safety_hold",
  ] as const)("maps %s to the neutral shared-authority state", (code) => {
    expect(isSharedMemoryAuthorityUnavailableCode(code)).toBe(true);
  });

  it.each([
    "not_found",
    "internal_failure",
    "stale_version",
    undefined,
  ] as const)("does not hide %s as an authority reduction", (code) => {
    expect(isSharedMemoryAuthorityUnavailableCode(code)).toBe(false);
  });
});
