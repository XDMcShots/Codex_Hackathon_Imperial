import { describe, expect, it } from "vitest";

import { demoSessionRequestSchema } from "@/server/auth/demo-session-service";

describe("demoSessionRequestSchema", () => {
  it("[EMO-SEC-SESSION-003][FR-REL-001][NFR-PRIV-001] accepts only the fixture selector field", () => {
    expect(
      demoSessionRequestSchema.safeParse({ fictionalPrincipalKey: "maya" })
        .success,
    ).toBe(true);
    expect(
      demoSessionRequestSchema.safeParse({
        fictionalPrincipalKey: "maya",
        ownerUserId: "caller-selected-owner",
      }).success,
    ).toBe(false);
  });
});
