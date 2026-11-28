import { describe, expect, it } from "vitest";
import { parseApplicationRuntimeEnvironment } from "@/server/config/application-runtime-environment";
import { parseDemoSessionEnvironment } from "@/server/config/demo-session-environment";

const production = {
  APP_ENV: "production",
  APP_BASE_URL: "https://emorapy.com",
  LOG_LEVEL: "warn",
  AUTH_PROVIDER: "clerk",
  NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: "pk_live_synthetic",
  CLERK_SECRET_KEY: "sk_live_synthetic",
  DATABASE_TARGET: "production",
  DATABASE_URL:
    "postgresql://emorapy_production_runtime:synthetic@production.railway.internal:5432/emorapy_production",
  DATABASE_CA_CERT:
    "-----BEGIN CERTIFICATE-----\nsynthetic\n-----END CERTIFICATE-----",
  DEMO_FIXTURE_NAMESPACE: "production-users",
  SESSION_SIGNING_SECRET: "synthetic-cursor-signing-secret-at-least-32",
};

describe("application runtime configuration", () => {
  it("admits live Production domain services without enabling demo sessions", () => {
    expect(parseApplicationRuntimeEnvironment(production)).toMatchObject({
      DATABASE_TARGET: "production",
      DEMO_FIXTURE_NAMESPACE: "production-users",
    });
    expect(() => parseDemoSessionEnvironment(production)).toThrow();
  });
  it.each([
    { AUTH_PROVIDER: "disabled" },
    { AUTH_PROVIDER: "demo" },
    { DATABASE_TARGET: undefined },
    { SESSION_SIGNING_SECRET: undefined },
    { CLERK_SECRET_KEY: "sk_test_synthetic" },
  ])("rejects unsafe production runtime %#", (override) => {
    expect(() =>
      parseApplicationRuntimeEnvironment({ ...production, ...override }),
    ).toThrow();
  });
});
