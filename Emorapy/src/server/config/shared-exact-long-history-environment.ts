import { z } from "zod";

import { EnvironmentConfigurationError } from "@/server/config/environment";

type EnvironmentSource = Readonly<Record<string, string | undefined>>;

export const sharedExactLongHistoryIntegrationRevision =
  "ctx004b.runtime_integration.v1" as const;

export type SharedExactLongHistoryEnvironment = Readonly<{
  enabled: boolean;
  integrationRevision: typeof sharedExactLongHistoryIntegrationRevision;
}>;

export function parseSharedExactLongHistoryEnvironment(
  source: EnvironmentSource,
): SharedExactLongHistoryEnvironment {
  const enabled = z
    .enum(["false", "true"])
    .safeParse(source.CTX_SHARED_EXACT_LONG_HISTORY_ENABLED ?? "false");
  if (!enabled.success) {
    throw new EnvironmentConfigurationError([
      "CTX_SHARED_EXACT_LONG_HISTORY_ENABLED",
    ]);
  }
  return {
    enabled: enabled.data === "true",
    integrationRevision: sharedExactLongHistoryIntegrationRevision,
  };
}

export const disabledSharedExactLongHistoryEnvironment =
  parseSharedExactLongHistoryEnvironment({});
