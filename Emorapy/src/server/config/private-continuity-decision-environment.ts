import { z } from "zod";

import { EnvironmentConfigurationError } from "@/server/config/environment";

type EnvironmentSource = Readonly<Record<string, string | undefined>>;

export type PrivateContinuityDecisionEnvironment = Readonly<{
  writerEnabled: boolean;
}>;

export function parsePrivateContinuityDecisionEnvironment(
  source: EnvironmentSource,
): PrivateContinuityDecisionEnvironment {
  const writerEnabled = z
    .enum(["false", "true"])
    .safeParse(source.CTX_PRIVATE_CONTINUITY_DECISIONS_V1_ENABLED ?? "false");

  if (!writerEnabled.success) {
    throw new EnvironmentConfigurationError([
      "CTX_PRIVATE_CONTINUITY_DECISIONS_V1_ENABLED",
    ]);
  }

  return { writerEnabled: writerEnabled.data === "true" };
}
