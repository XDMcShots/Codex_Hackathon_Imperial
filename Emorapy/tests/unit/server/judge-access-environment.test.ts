import { describe, expect, it } from "vitest";

import { parseJudgeAccessEnvironment } from "@/server/config/judge-access-environment";
import { EnvironmentConfigurationError } from "@/server/config/environment";

const coreEnvironment = {
  APP_ENV: "hosted_demo",
  APP_BASE_URL: "https://emorapy.com",
  LOG_LEVEL: "info",
};

describe("parseJudgeAccessEnvironment", () => {
  it("does not require judge credentials outside the hosted demo", () => {
    expect(
      parseJudgeAccessEnvironment({
        ...coreEnvironment,
        APP_ENV: "test",
        APP_BASE_URL: "http://127.0.0.1:3000",
      }),
    ).toEqual({ enabled: false });
  });

  it("requires bounded credentials for the hosted demo", () => {
    expect(
      parseJudgeAccessEnvironment({
        ...coreEnvironment,
        JUDGE_ACCESS_USERNAME: "build-week-judge",
        JUDGE_ACCESS_PASSWORD: "a-private-password-with-24-chars",
      }),
    ).toEqual({
      enabled: true,
      username: "build-week-judge",
      password: "a-private-password-with-24-chars",
    });
  });

  it("reports missing variable names without exposing credential values", () => {
    const privateValue = "short-private-value";
    const source = {
      ...coreEnvironment,
      JUDGE_ACCESS_USERNAME: "Build Week Judge",
      JUDGE_ACCESS_PASSWORD: privateValue,
    };

    expect(() => parseJudgeAccessEnvironment(source)).toThrow(
      EnvironmentConfigurationError,
    );

    try {
      parseJudgeAccessEnvironment(source);
    } catch (error) {
      expect((error as Error).message).toContain("JUDGE_ACCESS_PASSWORD");
      expect((error as Error).message).toContain("JUDGE_ACCESS_USERNAME");
      expect((error as Error).message).not.toContain(privateValue);
    }
  });
});
