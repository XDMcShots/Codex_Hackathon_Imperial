import { z } from "zod";

import { EnvironmentConfigurationError } from "@/server/config/environment";

type EnvironmentSource = Readonly<Record<string, string | undefined>>;

const privateLifecycleEnabledValues = ["false", "true"] as const;

export type PrivateLifecycleEnvironment = Readonly<{
  enabled: boolean;
}>;

export function parsePrivateLifecycleEnvironment(
  source: EnvironmentSource,
): PrivateLifecycleEnvironment {
  const enabled = z
    .enum(privateLifecycleEnabledValues)
    .safeParse(source.CTX_PRIVATE_LIFECYCLE_V1_ENABLED ?? "false");

  if (!enabled.success) {
    throw new EnvironmentConfigurationError([
      "CTX_PRIVATE_LIFECYCLE_V1_ENABLED",
    ]);
  }

  return { enabled: enabled.data === "true" };
}
