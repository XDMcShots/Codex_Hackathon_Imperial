import { z } from "zod";

import {
  runtimeBudgetProfileIds,
  type RuntimeBudgetProfileId,
} from "@/server/runtime-budget/budget-profiles";
import { EnvironmentConfigurationError } from "@/server/config/environment";

type EnvironmentSource = Readonly<Record<string, string | undefined>>;

const environmentNameSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[a-z0-9][a-z0-9_-]*$/);

export type RuntimeBudgetEnvironment = Readonly<
  | { profileId: "disabled" }
  | {
      [Profile in Exclude<RuntimeBudgetProfileId, "disabled">]: {
        profileId: Profile;
        environmentName: string;
        hashSecret: string;
      };
    }[Exclude<RuntimeBudgetProfileId, "disabled">]
>;

export function parseRuntimeBudgetEnvironment(
  source: EnvironmentSource,
): RuntimeBudgetEnvironment {
  const hostedEnvironment =
    source.APP_ENV === "preview" ||
    source.APP_ENV === "hosted_demo" ||
    source.APP_ENV === "production";
  const profile = z
    .enum(runtimeBudgetProfileIds)
    .safeParse(source.RUNTIME_BUDGET_PROFILE ?? "disabled");
  const invalidVariables: string[] = [];

  if (!profile.success) {
    invalidVariables.push("RUNTIME_BUDGET_PROFILE");
  }

  if (!profile.success || profile.data === "disabled") {
    if (profile.success && hostedEnvironment) {
      invalidVariables.push("RUNTIME_BUDGET_PROFILE");
    }
    if (invalidVariables.length > 0) {
      throw new EnvironmentConfigurationError(invalidVariables);
    }
    return { profileId: "disabled" };
  }

  const environmentName = environmentNameSchema.safeParse(
    source.RUNTIME_BUDGET_ENVIRONMENT,
  );
  const hashSecret = z
    .string()
    .min(32)
    .safeParse(source.RUNTIME_BUDGET_HASH_SECRET);

  if (!environmentName.success) {
    invalidVariables.push("RUNTIME_BUDGET_ENVIRONMENT");
  }
  if (!hashSecret.success) {
    invalidVariables.push("RUNTIME_BUDGET_HASH_SECRET");
  }
  if (invalidVariables.length > 0) {
    throw new EnvironmentConfigurationError(invalidVariables.sort());
  }

  if (!environmentName.success || !hashSecret.success) {
    throw new EnvironmentConfigurationError([
      "RUNTIME_BUDGET_ENVIRONMENT",
      "RUNTIME_BUDGET_HASH_SECRET",
    ]);
  }

  return {
    profileId: profile.data,
    environmentName: environmentName.data,
    hashSecret: hashSecret.data,
  };
}

let runtimeBudgetEnvironment: RuntimeBudgetEnvironment | undefined;

export function getRuntimeBudgetEnvironment(): RuntimeBudgetEnvironment {
  runtimeBudgetEnvironment ??= parseRuntimeBudgetEnvironment(process.env);
  return runtimeBudgetEnvironment;
}
