import { z } from "zod";

import { EnvironmentConfigurationError } from "@/server/config/environment";

type EnvironmentSource = Readonly<Record<string, string | undefined>>;

export const sharedAiSourceTimeCompatibilityRevision = 1 as const;
export const sharedAiSourceTimeSelectorRevision = "ctx004a.v1" as const;

export const sharedAiSourceTimeModes = [
  "disabled",
  "shadow",
  "enforced",
] as const;

export type SharedAiSourceTimeMode = (typeof sharedAiSourceTimeModes)[number];

export type SharedAiSourceTimeEnvironment = Readonly<{
  mode: SharedAiSourceTimeMode;
  expectedCompatibilityRevision: typeof sharedAiSourceTimeCompatibilityRevision;
  selectorRevision: typeof sharedAiSourceTimeSelectorRevision;
}>;

export function parseSharedAiSourceTimeEnvironment(
  source: EnvironmentSource,
): SharedAiSourceTimeEnvironment {
  const mode = z
    .enum(sharedAiSourceTimeModes)
    .safeParse(source.CTX_SHARED_AI_SOURCE_TIME_MODE ?? "disabled");
  if (!mode.success) {
    throw new EnvironmentConfigurationError(["CTX_SHARED_AI_SOURCE_TIME_MODE"]);
  }
  return {
    mode: mode.data,
    expectedCompatibilityRevision: sharedAiSourceTimeCompatibilityRevision,
    selectorRevision: sharedAiSourceTimeSelectorRevision,
  };
}

let cachedEnvironment: SharedAiSourceTimeEnvironment | undefined;

export function getSharedAiSourceTimeEnvironment() {
  cachedEnvironment ??= parseSharedAiSourceTimeEnvironment(process.env);
  return cachedEnvironment;
}
