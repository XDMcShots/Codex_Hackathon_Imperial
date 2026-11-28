import { describe, expect, it } from "vitest";

import { EnvironmentConfigurationError } from "@/server/config/environment";
import { parsePrivateLifecycleEnvironment } from "@/server/config/private-lifecycle-environment";

describe("[EMO-CTX-PRI-005][EMO-CTX-PRI-019] parsePrivateLifecycleEnvironment", () => {
  it("defaults to disabled", () => {
    expect(parsePrivateLifecycleEnvironment({})).toEqual({ enabled: false });
  });

  it.each([
    ["false", false],
    ["true", true],
  ] as const)("accepts the exact %s value", (value, enabled) => {
    expect(
      parsePrivateLifecycleEnvironment({
        CTX_PRIVATE_LIFECYCLE_V1_ENABLED: value,
        UNRELATED_SECRET: "must-not-be-read",
      }),
    ).toEqual({ enabled });
  });

  it.each(["", "TRUE", "1", "enabled"])(
    "fails closed for the invalid value %j",
    (invalidValue) => {
      const source = {
        CTX_PRIVATE_LIFECYCLE_V1_ENABLED: invalidValue,
      };

      expect(() => parsePrivateLifecycleEnvironment(source)).toThrow(
        EnvironmentConfigurationError,
      );

      try {
        parsePrivateLifecycleEnvironment(source);
      } catch (error) {
        expect((error as Error).message).toContain(
          "CTX_PRIVATE_LIFECYCLE_V1_ENABLED",
        );
      }
    },
  );

  it("does not expose an invalid value", () => {
    const invalidValue = "experimental-private-value";
    const source = {
      CTX_PRIVATE_LIFECYCLE_V1_ENABLED: invalidValue,
    };

    expect(() => parsePrivateLifecycleEnvironment(source)).toThrow(
      EnvironmentConfigurationError,
    );

    try {
      parsePrivateLifecycleEnvironment(source);
    } catch (error) {
      expect(error).toBeInstanceOf(EnvironmentConfigurationError);
      expect((error as Error).message).not.toContain(invalidValue);
    }
  });
});
