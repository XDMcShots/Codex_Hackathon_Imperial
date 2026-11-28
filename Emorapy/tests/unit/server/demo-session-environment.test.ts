import { describe, expect, it } from "vitest";

import { parseDemoSessionEnvironment } from "@/server/config/demo-session-environment";
import { EnvironmentConfigurationError } from "@/server/config/environment";

const validEnvironment = {
  APP_ENV: "test",
  APP_BASE_URL: "http://127.0.0.1:3000",
  LOG_LEVEL: "info",
  DATABASE_URL:
    "postgresql://emorapy:emorapy-local-only@127.0.0.1:54329/emorapy_test",
  DEMO_FIXTURE_NAMESPACE: "build-week-session",
  SESSION_SIGNING_SECRET: "test-signing-secret-with-at-least-32-characters",
};

describe("parseDemoSessionEnvironment", () => {
  it("accepts the complete guarded session environment", () => {
    expect(parseDemoSessionEnvironment(validEnvironment)).toEqual({
      APP_ENV: "test",
      DATABASE_URL: validEnvironment.DATABASE_URL,
      DEMO_FIXTURE_NAMESPACE: "build-week-session",
      SESSION_SIGNING_SECRET: validEnvironment.SESSION_SIGNING_SECRET,
    });
  });

  it("fails closed when the signing secret is absent or too short", () => {
    expect(() =>
      parseDemoSessionEnvironment({
        ...validEnvironment,
        SESSION_SIGNING_SECRET: "short",
      }),
    ).toThrow(EnvironmentConfigurationError);
  });
});
