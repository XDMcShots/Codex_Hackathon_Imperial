import { z } from "zod";

import { EnvironmentConfigurationError } from "@/server/config/environment";

type EnvironmentSource = Readonly<Record<string, string | undefined>>;

export const privateLivingMemoryConsumerModes = [
  "legacy_only",
  "shadow",
  "projection_candidate",
] as const;

export type PrivateLivingMemoryConsumerMode =
  (typeof privateLivingMemoryConsumerModes)[number];

export type PrivateLivingMemoryConsumerEnvironment = Readonly<{
  mode: PrivateLivingMemoryConsumerMode;
}>;

export function parsePrivateLivingMemoryConsumerEnvironment(
  source: EnvironmentSource,
  livingMemoryEnabled: boolean,
): PrivateLivingMemoryConsumerEnvironment {
  const mode = z
    .enum(privateLivingMemoryConsumerModes)
    .safeParse(
      source.EMORAPY_PRIVATE_LIVING_MEMORY_CONSUMER_MODE ?? "legacy_only",
    );
  if (!mode.success || (mode.data !== "legacy_only" && !livingMemoryEnabled)) {
    throw new EnvironmentConfigurationError([
      "EMORAPY_PRIVATE_LIVING_MEMORY_CONSUMER_MODE",
    ]);
  }
  return { mode: mode.data };
}
