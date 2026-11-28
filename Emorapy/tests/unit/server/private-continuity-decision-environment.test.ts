import { describe, expect, it } from "vitest";

import { parsePrivateContinuityDecisionEnvironment } from "@/server/config/private-continuity-decision-environment";
import { EnvironmentConfigurationError } from "@/server/config/environment";

describe("[EMO-CTX-PRI-014] private continuity decision environment", () => {
  it("defaults the writer to disabled", () => {
    expect(parsePrivateContinuityDecisionEnvironment({})).toEqual({
      writerEnabled: false,
    });
  });

  it.each(["false", "true"] as const)("accepts exact %s", (value) => {
    expect(
      parsePrivateContinuityDecisionEnvironment({
        CTX_PRIVATE_CONTINUITY_DECISIONS_V1_ENABLED: value,
      }),
    ).toEqual({ writerEnabled: value === "true" });
  });

  it.each(["TRUE", "1", "yes", ""])("rejects invalid %j", (value) => {
    const source = {
      CTX_PRIVATE_CONTINUITY_DECISIONS_V1_ENABLED: value,
    };
    expect(() => parsePrivateContinuityDecisionEnvironment(source)).toThrow(
      EnvironmentConfigurationError,
    );
    try {
      parsePrivateContinuityDecisionEnvironment(source);
    } catch (error) {
      expect(error).toMatchObject({
        invalidVariables: ["CTX_PRIVATE_CONTINUITY_DECISIONS_V1_ENABLED"],
      });
    }
  });
});
