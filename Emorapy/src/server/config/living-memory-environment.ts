import { z } from "zod";

import { EnvironmentConfigurationError } from "@/server/config/environment";
import { livingMemoryKernelRevision } from "@/shared/contracts/living-memory";

type EnvironmentSource = Readonly<Record<string, string | undefined>>;

export type LivingMemoryEnvironment = Readonly<{
  enabled: boolean;
  kernelRevision: typeof livingMemoryKernelRevision;
}>;

export function parseLivingMemoryEnvironment(
  source: EnvironmentSource,
): LivingMemoryEnvironment {
  const enabled = z
    .enum(["false", "true"])
    .safeParse(source.EMORAPY_LIVING_MEMORY_V1_ENABLED ?? "false");
  if (!enabled.success) {
    throw new EnvironmentConfigurationError([
      "EMORAPY_LIVING_MEMORY_V1_ENABLED",
    ]);
  }
  return {
    enabled: enabled.data === "true",
    kernelRevision: livingMemoryKernelRevision,
  };
}

export const disabledLivingMemoryEnvironment = parseLivingMemoryEnvironment({});

let livingMemoryEnvironment: LivingMemoryEnvironment | undefined;

export function getLivingMemoryEnvironment() {
  livingMemoryEnvironment ??= parseLivingMemoryEnvironment(process.env);
  return livingMemoryEnvironment;
}
