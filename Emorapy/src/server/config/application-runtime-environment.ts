import { z } from "zod";

import { parseAuthEnvironment } from "@/server/config/auth-environment";
import { parseDatabaseEnvironment } from "@/server/config/database-environment";
import { parseDemoSessionEnvironment } from "@/server/config/demo-session-environment";
import { EnvironmentConfigurationError } from "@/server/config/environment";

type EnvironmentSource = Readonly<Record<string, string | undefined>>;

// Domain services need a database namespace and signed cursors, not demo login.
export function parseApplicationRuntimeEnvironment(source: EnvironmentSource) {
  if (source.APP_ENV !== "production")
    return parseDemoSessionEnvironment(source);
  if (parseAuthEnvironment(source).provider !== "clerk") {
    throw new EnvironmentConfigurationError(["AUTH_PROVIDER"]);
  }
  const database = parseDatabaseEnvironment(source);
  const secret = z
    .string()
    .min(32)
    .max(256)
    .safeParse(source.SESSION_SIGNING_SECRET);
  if (!secret.success)
    throw new EnvironmentConfigurationError(["SESSION_SIGNING_SECRET"]);
  return Object.freeze({ ...database, SESSION_SIGNING_SECRET: secret.data });
}

let environment:
  ReturnType<typeof parseApplicationRuntimeEnvironment> | undefined;

export function getApplicationRuntimeEnvironment() {
  environment ??= parseApplicationRuntimeEnvironment(process.env);
  return environment;
}
