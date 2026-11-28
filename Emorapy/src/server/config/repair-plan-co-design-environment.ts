import { z } from "zod";

import { EnvironmentConfigurationError } from "@/server/config/environment";

type EnvironmentSource = Readonly<Record<string, string | undefined>>;

export const repairPlanCoDesignContractRevision =
  "repair_plan_co_design.contextual_runtime.v2" as const;

export type RepairPlanCoDesignMode =
  "disabled" | "fixed_catalog" | "contextual_v1";

export type RepairPlanCoDesignEnvironment = Readonly<{
  mode: RepairPlanCoDesignMode;
  enabled: boolean;
  contextualSelectionEnabled: boolean;
  contractRevision: typeof repairPlanCoDesignContractRevision;
}>;

export function parseRepairPlanCoDesignEnvironment(
  source: EnvironmentSource,
): RepairPlanCoDesignEnvironment {
  const mode = z
    .enum(["disabled", "enabled", "contextual"])
    .safeParse(source.REPAIR_PLAN_CO_DESIGN_V1 ?? "disabled");
  if (!mode.success) {
    throw new EnvironmentConfigurationError(["REPAIR_PLAN_CO_DESIGN_V1"]);
  }
  const resolvedMode: RepairPlanCoDesignMode =
    mode.data === "enabled"
      ? "fixed_catalog"
      : mode.data === "contextual"
        ? "contextual_v1"
        : "disabled";
  return {
    mode: resolvedMode,
    enabled: resolvedMode !== "disabled",
    contextualSelectionEnabled: resolvedMode === "contextual_v1",
    contractRevision: repairPlanCoDesignContractRevision,
  };
}

export const disabledRepairPlanCoDesignEnvironment =
  parseRepairPlanCoDesignEnvironment({});
