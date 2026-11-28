import { z } from "zod";

import {
  EnvironmentConfigurationError,
  parseCoreEnvironment,
  type CoreEnvironment,
} from "@/server/config/environment";

type EnvironmentSource = Readonly<Record<string, string | undefined>>;

const localHosts = new Set(["127.0.0.1", "localhost", "[::1]"]);
const supportedSslModes = new Set(["disable", "require", "verify-full"]);
const standaloneHostedDatabaseHost = "emorapy-v2-postgres.railway.internal";
const hostedDatabaseNames = new Set(["railway"]);

function isRailwayPrivateHost(hostname: string) {
  return (
    hostname === "railway.internal" || hostname.endsWith(".railway.internal")
  );
}

const databaseEnvironmentSchema = z
  .object({
    DATABASE_URL: z.url(),
    DEMO_FIXTURE_NAMESPACE: z
      .string()
      .min(3)
      .max(64)
      .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
  })
  .readonly();

export type DatabaseEnvironment = Readonly<{
  APP_ENV: CoreEnvironment["APP_ENV"];
  DATABASE_URL: string;
  DEMO_FIXTURE_NAMESPACE: string;
  DATABASE_TARGET?: "development" | "production";
  DATABASE_CA_CERT?: string;
  DATABASE_ACCESS?: "runtime" | "migration" | "usage_settlement";
}>;

export type UsageSettlementDatabaseEnvironment = Readonly<{
  APP_ENV: CoreEnvironment["APP_ENV"];
  DATABASE_URL: string;
  DATABASE_TARGET: "development" | "production";
  DATABASE_CA_CERT: string;
  DATABASE_ACCESS: "usage_settlement";
}>;

export type DatabaseConnectionEnvironment = Pick<
  DatabaseEnvironment,
  | "APP_ENV"
  | "DATABASE_URL"
  | "DATABASE_TARGET"
  | "DATABASE_CA_CERT"
  | "DATABASE_ACCESS"
>;

type RemoteDatabaseAccess = "runtime" | "migration" | "usage_settlement";

function remoteDatabaseUrlKey(access: RemoteDatabaseAccess) {
  if (access === "migration") return "MIGRATION_DATABASE_URL";
  if (access === "usage_settlement") return "USAGE_SETTLEMENT_DATABASE_URL";
  return "DATABASE_URL";
}

function remoteDatabaseRoleSuffix(access: RemoteDatabaseAccess) {
  if (access === "migration") return "migrator";
  return access === "usage_settlement" ? "usage_runtime" : "runtime";
}

function parseRemoteDatabaseEnvironment(
  source: EnvironmentSource,
  access: "runtime" | "migration",
): DatabaseEnvironment;
function parseRemoteDatabaseEnvironment(
  source: EnvironmentSource,
  access: "usage_settlement",
): UsageSettlementDatabaseEnvironment;
function parseRemoteDatabaseEnvironment(
  source: EnvironmentSource,
  access: RemoteDatabaseAccess,
): DatabaseEnvironment | UsageSettlementDatabaseEnvironment {
  const core = parseCoreEnvironment(source);
  const target = source.DATABASE_TARGET;
  if (!(
    (target === "development" && core.APP_ENV === "local") ||
    (target === "production" && core.APP_ENV === "production")
  )) {
    throw new EnvironmentConfigurationError(["DATABASE_TARGET"]);
  }
  const key = remoteDatabaseUrlKey(access);
  const result =
    access === "usage_settlement"
      ? z.object({ DATABASE_URL: z.url() }).safeParse({
          DATABASE_URL: source[key],
        })
      : databaseEnvironmentSchema.safeParse({
          DATABASE_URL: source[key],
          DEMO_FIXTURE_NAMESPACE: source.DEMO_FIXTURE_NAMESPACE,
        });
  if (!result.success) {
    throw new EnvironmentConfigurationError(
      result.error.issues.map((issue) =>
        issue.path[0] === "DATABASE_URL" ? key : String(issue.path[0]),
      ),
    );
  }
  try {
    const url = new URL(result.data.DATABASE_URL);
    const role = `emorapy_${target}_${remoteDatabaseRoleSuffix(access)}`;
    const allowedHost =
      target === "development"
        ? /^[a-z0-9-]+\.proxy\.rlwy\.net$/.test(url.hostname)
        : /^[a-z0-9-]+\.railway\.internal$/.test(url.hostname);
    if (
      !["postgres:", "postgresql:"].includes(url.protocol) ||
      !allowedHost ||
      !url.port ||
      Number(url.port) < 1 ||
      Number(url.port) > 65535 ||
      (target === "production" && url.port !== "5432") ||
      url.pathname !== `/emorapy_${target}` ||
      decodeURIComponent(url.username) !== role ||
      !decodeURIComponent(url.password) ||
      url.search ||
      url.hash
    )
      throw new Error("invalid target");
  } catch {
    throw new EnvironmentConfigurationError([key]);
  }
  const certificate = source.DATABASE_CA_CERT?.trim();
  if (
    !certificate ||
    !/^-----BEGIN CERTIFICATE-----\n[\s\S]+\n-----END CERTIFICATE-----$/.test(
      certificate,
    ) ||
    certificate.includes("PRIVATE KEY")
  ) {
    throw new EnvironmentConfigurationError(["DATABASE_CA_CERT"]);
  }
  const remote = {
    APP_ENV: core.APP_ENV,
    DATABASE_URL: result.data.DATABASE_URL,
    DATABASE_TARGET: target,
    DATABASE_CA_CERT: certificate,
  } as const;
  if (access === "usage_settlement") {
    return Object.freeze({ ...remote, DATABASE_ACCESS: access });
  }
  if (!("DEMO_FIXTURE_NAMESPACE" in result.data)) {
    throw new EnvironmentConfigurationError(["DEMO_FIXTURE_NAMESPACE"]);
  }
  return Object.freeze({
    ...remote,
    DEMO_FIXTURE_NAMESPACE: result.data.DEMO_FIXTURE_NAMESPACE,
    DATABASE_ACCESS: access,
  });
}

export function parseUsageSettlementDatabaseEnvironment(
  source: EnvironmentSource,
): UsageSettlementDatabaseEnvironment {
  return parseRemoteDatabaseEnvironment(source, "usage_settlement");
}

export function parseDatabaseEnvironment(
  source: EnvironmentSource,
): DatabaseEnvironment {
  if (source.DATABASE_TARGET !== undefined) {
    return parseRemoteDatabaseEnvironment(source, "runtime");
  }
  const core = parseCoreEnvironment(source);
  const result = databaseEnvironmentSchema.safeParse({
    DATABASE_URL: source.DATABASE_URL,
    DEMO_FIXTURE_NAMESPACE: source.DEMO_FIXTURE_NAMESPACE,
  });
  const invalidVariables = new Set<string>();

  if (!result.success) {
    for (const issue of result.error.issues) {
      invalidVariables.add(String(issue.path[0] ?? "database_environment"));
    }
  } else {
    const databaseUrl = new URL(result.data.DATABASE_URL);
    const databaseName = databaseUrl.pathname.replace(/^\//, "");

    const usesPostgres =
      databaseUrl.protocol === "postgres:" ||
      databaseUrl.protocol === "postgresql:";
    const usesLocalDatabase =
      localHosts.has(databaseUrl.hostname) &&
      ((core.APP_ENV === "local" && databaseName === "emorapy_local") ||
        (core.APP_ENV === "test" && databaseName === "emorapy_test"));
    const usesHostedDatabase =
      (core.APP_ENV === "preview" || core.APP_ENV === "hosted_demo") &&
      isRailwayPrivateHost(databaseUrl.hostname) &&
      hostedDatabaseNames.has(databaseName) &&
      (databaseUrl.port === "" || databaseUrl.port === "5432");

    // pg accepts query-string overrides for host, port and credentials.
    // Keep the driver's effective target identical to the URL checked here.
    const queryEntries = [...databaseUrl.searchParams.entries()];
    const usesSupportedQuery =
      queryEntries.length === 0 ||
      (queryEntries.length === 1 &&
        queryEntries[0]?.[0] === "sslmode" &&
        supportedSslModes.has(queryEntries[0][1]));

    if (
      !usesPostgres ||
      (!usesLocalDatabase && !usesHostedDatabase) ||
      !usesSupportedQuery ||
      databaseUrl.hash !== "" ||
      databaseUrl.username === "" ||
      databaseUrl.password === ""
    ) {
      invalidVariables.add("DATABASE_URL");
    }
  }

  if (invalidVariables.size > 0 || !result.success) {
    throw new EnvironmentConfigurationError([...invalidVariables].sort());
  }

  return Object.freeze({
    APP_ENV: core.APP_ENV,
    DATABASE_URL: result.data.DATABASE_URL,
    DEMO_FIXTURE_NAMESPACE: result.data.DEMO_FIXTURE_NAMESPACE,
  });
}

export function parseTestDatabaseEnvironment(
  source: EnvironmentSource,
): DatabaseEnvironment {
  const environment = parseDatabaseEnvironment(source);
  const databaseUrl = new URL(environment.DATABASE_URL);
  const databaseName = databaseUrl.pathname.replace(/^\//, "");
  const invalidVariables = new Set<string>();

  if (environment.APP_ENV !== "test") {
    invalidVariables.add("APP_ENV");
  }

  if (
    !localHosts.has(databaseUrl.hostname) ||
    databaseName !== "emorapy_test"
  ) {
    invalidVariables.add("DATABASE_URL");
  }

  if (invalidVariables.size > 0) {
    throw new EnvironmentConfigurationError([...invalidVariables].sort());
  }

  return environment;
}

export function parseStandaloneHostedMigrationEnvironment(
  source: EnvironmentSource,
): DatabaseEnvironment {
  const environment = parseDatabaseEnvironment(source);
  const databaseUrl = new URL(environment.DATABASE_URL);
  const databaseName = databaseUrl.pathname.replace(/^\//, "");
  const invalidVariables = new Set<string>();

  if (environment.APP_ENV !== "hosted_demo") {
    invalidVariables.add("APP_ENV");
  }

  if (
    databaseUrl.hostname !== standaloneHostedDatabaseHost ||
    databaseName !== "railway"
  ) {
    invalidVariables.add("DATABASE_URL");
  }

  if (invalidVariables.size > 0) {
    throw new EnvironmentConfigurationError([...invalidVariables].sort());
  }

  return environment;
}

export function parseDatabaseMigrationEnvironment(
  source: EnvironmentSource,
): DatabaseEnvironment {
  const environment = parseDatabaseEnvironment(source);
  if (environment.DATABASE_TARGET) {
    const migration = parseRemoteDatabaseEnvironment(source, "migration");
    const runtimeUrl = new URL(environment.DATABASE_URL);
    const migrationUrl = new URL(migration.DATABASE_URL);
    if (
      runtimeUrl.host !== migrationUrl.host ||
      runtimeUrl.pathname !== migrationUrl.pathname ||
      decodeURIComponent(runtimeUrl.password) ===
        decodeURIComponent(migrationUrl.password)
    ) {
      throw new EnvironmentConfigurationError(["MIGRATION_DATABASE_URL"]);
    }
    return migration;
  }
  if (environment.APP_ENV === "local" || environment.APP_ENV === "test") {
    return environment;
  }
  // Direct CLI invocation must not bypass the deployment preflight.
  return parseStandaloneHostedMigrationEnvironment(source);
}

export function parseDatabaseSeedEnvironment(
  source: EnvironmentSource,
): DatabaseEnvironment {
  const environment = parseDatabaseEnvironment(source);
  if (environment.APP_ENV !== "local" && environment.APP_ENV !== "test") {
    throw new EnvironmentConfigurationError(["APP_ENV"]);
  }
  return environment;
}

let databaseEnvironment: DatabaseEnvironment | undefined;

export function getDatabaseEnvironment(): DatabaseEnvironment {
  databaseEnvironment ??= parseDatabaseEnvironment(process.env);
  return databaseEnvironment;
}
