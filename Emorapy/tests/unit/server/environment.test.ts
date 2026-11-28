import { describe, expect, it } from "vitest";

import {
  EnvironmentConfigurationError,
  parseCoreEnvironment,
} from "@/server/config/environment";

describe("parseCoreEnvironment", () => {
  it("accepts the HTTPS Production core profile without implying DB readiness", () => {
    expect(
      parseCoreEnvironment({
        APP_ENV: "production",
        APP_BASE_URL: "https://emorapy.com",
        LOG_LEVEL: "warn",
      }).APP_ENV,
    ).toBe("production");
  });
  it("rejects an HTTP Production origin", () => {
    expect(() =>
      parseCoreEnvironment({
        APP_ENV: "production",
        APP_BASE_URL: "http://emorapy.com",
        LOG_LEVEL: "warn",
      }),
    ).toThrow(EnvironmentConfigurationError);
  });
  it("accepts the complete core environment without exposing unrelated values", () => {
    const environment = parseCoreEnvironment({
      APP_ENV: "test",
      APP_BASE_URL: "http://127.0.0.1:3000",
      LOG_LEVEL: "info",
      SESSION_SIGNING_SECRET: "must-not-enter-core-environment",
    });

    expect(environment).toEqual({
      APP_ENV: "test",
      APP_BASE_URL: "http://127.0.0.1:3000",
      LOG_LEVEL: "info",
    });
    expect(environment).not.toHaveProperty("SESSION_SIGNING_SECRET");
  });

  it("reports variable names without including invalid values", () => {
    const invalidValue = "javascript:private-value";

    expect(() =>
      parseCoreEnvironment({
        APP_ENV: "unknown",
        APP_BASE_URL: invalidValue,
      }),
    ).toThrow(EnvironmentConfigurationError);

    try {
      parseCoreEnvironment({
        APP_ENV: "unknown",
        APP_BASE_URL: invalidValue,
      });
    } catch (error) {
      expect(error).toBeInstanceOf(EnvironmentConfigurationError);
      expect((error as Error).message).toContain("APP_ENV");
      expect((error as Error).message).toContain("APP_BASE_URL");
      expect((error as Error).message).toContain("LOG_LEVEL");
      expect((error as Error).message).not.toContain(invalidValue);
    }
  });
});
