import { z } from "zod";

import {
  type DatabaseEnvironment,
  parseDatabaseEnvironment,
} from "@/server/config/database-environment";
import { EnvironmentConfigurationError } from "@/server/config/environment";

type EnvironmentSource = Readonly<Record<string, string | undefined>>;

const demoSessionEnvironmentSchema = z
  .object({
    SESSION_SIGNING_SECRET: z.string().min(32).max(256),
  })
  .readonly();

export type DemoSessionEnvironment = DatabaseEnvironment &
  Readonly<{
    SESSION_SIGNING_SECRET: string;
  }>;

export function parseDemoSessionEnvironment(
  source: EnvironmentSource,
): DemoSessionEnvironment {
  if (source.APP_ENV === "production" || source.AUTH_PROVIDER === "disabled") {
    throw new EnvironmentConfigurationError(["AUTH_PROVIDER"]);
  }
  const databaseEnvironment = parseDatabaseEnvironment(source);
  const result = demoSessionEnvironmentSchema.safeParse({
    SESSION_SIGNING_SECRET: source.SESSION_SIGNING_SECRET,
  });

  if (!result.success) {
    throw new EnvironmentConfigurationError(["SESSION_SIGNING_SECRET"]);
  }

  return Object.freeze({
    ...databaseEnvironment,
    SESSION_SIGNING_SECRET: result.data.SESSION_SIGNING_SECRET,
  });
}

let demoSessionEnvironment: DemoSessionEnvironment | undefined;

export function getDemoSessionEnvironment(): DemoSessionEnvironment {
  demoSessionEnvironment ??= parseDemoSessionEnvironment(process.env);
  return demoSessionEnvironment;
}
