import { describe, expect, it } from "vitest";

import nextConfig from "../../next.config";

describe("compiler environment persistence boundary", () => {
  it.each([
    "turbopackFileSystemCacheForDev",
    "turbopackFileSystemCacheForBuild",
  ] as const)("disables %s for process-injected credentials", (setting) => {
    expect(nextConfig.experimental?.[setting]).toBe(false);
  });
});
