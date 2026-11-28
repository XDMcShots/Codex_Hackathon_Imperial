import { describe, expect, it } from "vitest";

import { EnvironmentConfigurationError } from "@/server/config/environment";
import { parseRepairPlanCoDesignEnvironment } from "@/server/config/repair-plan-co-design-environment";

describe("Repair Plan co-design environment", () => {
  it("[EMO-RP-CO-DESIGN-001] is default-off and distinguishes fixed rollback from contextual mode", () => {
    expect(parseRepairPlanCoDesignEnvironment({})).toEqual({
      mode: "disabled",
      enabled: false,
      contextualSelectionEnabled: false,
      contractRevision: "repair_plan_co_design.contextual_runtime.v2",
    });
    expect(
      parseRepairPlanCoDesignEnvironment({
        REPAIR_PLAN_CO_DESIGN_V1: "enabled",
      }),
    ).toMatchObject({
      mode: "fixed_catalog",
      enabled: true,
      contextualSelectionEnabled: false,
    });
    expect(
      parseRepairPlanCoDesignEnvironment({
        REPAIR_PLAN_CO_DESIGN_V1: "contextual",
      }),
    ).toMatchObject({
      mode: "contextual_v1",
      enabled: true,
      contextualSelectionEnabled: true,
    });
    expect(() =>
      parseRepairPlanCoDesignEnvironment({
        REPAIR_PLAN_CO_DESIGN_V1: "true",
      }),
    ).toThrow(EnvironmentConfigurationError);
  });
});
