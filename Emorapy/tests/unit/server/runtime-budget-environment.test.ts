import { describe, expect, it } from "vitest";

import { EnvironmentConfigurationError } from "@/server/config/environment";
import { parseRuntimeBudgetEnvironment } from "@/server/config/runtime-budget-environment";

describe("parseRuntimeBudgetEnvironment", () => {
  it("defaults to an isolated disabled profile", () => {
    expect(parseRuntimeBudgetEnvironment({})).toEqual({
      profileId: "disabled",
    });
  });

  it("returns the exact active profile configuration", () => {
    expect(
      parseRuntimeBudgetEnvironment({
        RUNTIME_BUDGET_PROFILE: "standalone_alpha_v1",
        RUNTIME_BUDGET_ENVIRONMENT: "production-alpha",
        RUNTIME_BUDGET_HASH_SECRET:
          "synthetic-runtime-budget-secret-32-characters",
        UNRELATED_SECRET: "must-not-be-read",
      }),
    ).toEqual({
      profileId: "standalone_alpha_v1",
      environmentName: "production-alpha",
      hashSecret: "synthetic-runtime-budget-secret-32-characters",
    });
  });

  it.each([
    ["missing Production enforcement", { APP_ENV: "production" }],
    [
      "disabled Production enforcement",
      { APP_ENV: "production", RUNTIME_BUDGET_PROFILE: "disabled" },
    ],
    ["unknown profile", { RUNTIME_BUDGET_PROFILE: "alpha_latest" }],
    [
      "missing environment name",
      {
        RUNTIME_BUDGET_PROFILE: "standalone_alpha_v1",
        RUNTIME_BUDGET_HASH_SECRET:
          "synthetic-runtime-budget-secret-32-characters",
      },
    ],
    [
      "short hash secret",
      {
        RUNTIME_BUDGET_PROFILE: "standalone_alpha_v1",
        RUNTIME_BUDGET_ENVIRONMENT: "production-alpha",
        RUNTIME_BUDGET_HASH_SECRET: "too-short",
      },
    ],
    [
      "disabled hosted enforcement",
      {
        APP_ENV: "hosted_demo",
        RUNTIME_BUDGET_PROFILE: "disabled",
      },
    ],
  ])("fails closed for %s", (_, source) => {
    expect(() => parseRuntimeBudgetEnvironment(source)).toThrow(
      EnvironmentConfigurationError,
    );
    try {
      parseRuntimeBudgetEnvironment(source);
    } catch (error) {
      expect((error as Error).message).not.toContain("too-short");
      expect((error as Error).message).not.toContain(
        "synthetic-runtime-budget-secret",
      );
    }
  });
});
