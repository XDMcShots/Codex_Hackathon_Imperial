import { describe, expect, it } from "vitest";

import { parseAuthEnvironment } from "@/server/config/auth-environment";
import { EnvironmentConfigurationError } from "@/server/config/environment";

describe("parseAuthEnvironment", () => {
  const live = {
    APP_ENV: "production",
    AUTH_PROVIDER: "clerk",
    NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: "pk_live_synthetic",
    CLERK_SECRET_KEY: "sk_live_synthetic",
  };

  it("accepts explicit live Production authentication without fixture mapping", () => {
    expect(parseAuthEnvironment(live)).toEqual({
      provider: "clerk",
      principalMode: "production",
      publishableKey: live.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY,
      secretKey: live.CLERK_SECRET_KEY,
      mayaUserId: null,
      danielUserId: null,
    });
  });

  it.each([
    { NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: "pk_test_example" },
    { CLERK_SECRET_KEY: "sk_test_example" },
    { NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: undefined },
    { CLERK_SECRET_KEY: undefined },
    { CLERK_JUDGE_MAYA_USER_ID: "user_preparedMaya" },
    { CLERK_JUDGE_DANIEL_USER_ID: "user_preparedDaniel" },
  ])(
    "rejects development credentials and fixture mappings in Production %#",
    (override) => {
      expect(() => parseAuthEnvironment({ ...live, ...override })).toThrow(
        EnvironmentConfigurationError,
      );
    },
  );

  it.each([undefined, "disabled"])(
    "holds Production when authentication is %s",
    (AUTH_PROVIDER) => {
      expect(
        parseAuthEnvironment({ APP_ENV: "production", AUTH_PROVIDER }),
      ).toEqual({ provider: "disabled" });
    },
  );

  it.each(["demo", "clerk", "", "unknown"])(
    "rejects Production authentication override %s",
    (AUTH_PROVIDER) => {
      expect(() =>
        parseAuthEnvironment({ APP_ENV: "production", AUTH_PROVIDER }),
      ).toThrow(EnvironmentConfigurationError);
    },
  );

  it("supports an explicit hold outside Production without enabling another adapter", () => {
    expect(
      parseAuthEnvironment({ APP_ENV: "local", AUTH_PROVIDER: "disabled" }),
    ).toEqual({ provider: "disabled" });
  });
  it("keeps the deterministic demo adapter as the default", () => {
    expect(parseAuthEnvironment({})).toEqual({ provider: "demo" });
  });

  it("accepts one complete Clerk judge mapping", () => {
    expect(
      parseAuthEnvironment({
        AUTH_PROVIDER: "clerk",
        NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: "pk_test_example",
        CLERK_SECRET_KEY: "sk_test_example",
        CLERK_JUDGE_MAYA_USER_ID: "user_maya123",
        CLERK_JUDGE_DANIEL_USER_ID: "user_daniel456",
      }),
    ).toEqual({
      provider: "clerk",
      publishableKey: "pk_test_example",
      secretKey: "sk_test_example",
      mayaUserId: "user_maya123",
      danielUserId: "user_daniel456",
    });
  });

  it("fails closed for incomplete or overlapping Clerk identities", () => {
    expect(() => parseAuthEnvironment({ AUTH_PROVIDER: "clerk" })).toThrow(
      EnvironmentConfigurationError,
    );
    expect(() =>
      parseAuthEnvironment({
        AUTH_PROVIDER: "clerk",
        NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: "pk_test_example",
        CLERK_SECRET_KEY: "sk_test_example",
        CLERK_JUDGE_MAYA_USER_ID: "user_same123",
        CLERK_JUDGE_DANIEL_USER_ID: "user_same123",
      }),
    ).toThrow(EnvironmentConfigurationError);
  });
});
