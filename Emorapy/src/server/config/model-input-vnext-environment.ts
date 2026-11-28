import { z } from "zod";

import { EnvironmentConfigurationError } from "@/server/config/environment";

type EnvironmentSource = Readonly<Record<string, string | undefined>>;

export const modelInputVNextModes = ["disabled", "shadow", "enforced"] as const;

export type ModelInputVNextMode = (typeof modelInputVNextModes)[number];

export type ModelInputVNextEnvironment = Readonly<{
  mode: ModelInputVNextMode;
}>;

export function parseModelInputVNextEnvironment(
  source: EnvironmentSource,
): ModelInputVNextEnvironment {
  const mode = z
    .enum(modelInputVNextModes)
    .safeParse(source.CTX_MODEL_INPUT_VNEXT_MODE ?? "disabled");

  if (!mode.success) {
    throw new EnvironmentConfigurationError(["CTX_MODEL_INPUT_VNEXT_MODE"]);
  }

  return { mode: mode.data };
}
