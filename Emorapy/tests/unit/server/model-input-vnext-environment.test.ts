import { describe, expect, it } from "vitest";

import { EnvironmentConfigurationError } from "@/server/config/environment";
import { parseModelInputVNextEnvironment } from "@/server/config/model-input-vnext-environment";

describe("[EMO-CTX-MODEL-INPUT-005][NFR-AI-003][NFR-AI-004] parseModelInputVNextEnvironment", () => {
  it("defaults to disabled", () => {
    expect(parseModelInputVNextEnvironment({})).toEqual({ mode: "disabled" });
  });

  it.each(["disabled", "shadow", "enforced"] as const)(
    "accepts the registered %s mode",
    (mode) => {
      expect(
        parseModelInputVNextEnvironment({
          CTX_MODEL_INPUT_VNEXT_MODE: mode,
          UNRELATED_SECRET: "must-not-be-read",
        }),
      ).toEqual({ mode });
    },
  );

  it("fails closed without exposing an invalid value", () => {
    const invalidValue = "experimental-private-value";
    const source = { CTX_MODEL_INPUT_VNEXT_MODE: invalidValue };

    expect(() => parseModelInputVNextEnvironment(source)).toThrow(
      EnvironmentConfigurationError,
    );

    try {
      parseModelInputVNextEnvironment(source);
    } catch (error) {
      expect((error as Error).message).toContain("CTX_MODEL_INPUT_VNEXT_MODE");
      expect((error as Error).message).not.toContain(invalidValue);
    }
  });
});
