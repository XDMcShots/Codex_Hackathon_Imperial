import type { PoolConfig } from "pg";

import type { DatabaseConnectionEnvironment } from "@/server/config/database-environment";
import { EnvironmentConfigurationError } from "@/server/config/environment";

export function databaseConnectionOptions(
  environment: DatabaseConnectionEnvironment,
): PoolConfig & { sslnegotiation?: "postgres" } {
  const usageSettlement = environment.DATABASE_ACCESS === "usage_settlement";
  const base = {
    application_name: `emorapy-${environment.APP_ENV}${
      usageSettlement ? "-usage-settlement" : ""
    }`,
    max: 5,
  };
  if (!environment.DATABASE_TARGET) {
    return { ...base, connectionString: environment.DATABASE_URL };
  }
  if (!environment.DATABASE_CA_CERT) {
    throw new EnvironmentConfigurationError(["DATABASE_CA_CERT"]);
  }
  const url = new URL(environment.DATABASE_URL);
  // No connectionString: pg URL options must never replace verified TLS.
  return {
    ...base,
    host: url.hostname,
    port: Number(url.port),
    database: url.pathname.slice(1),
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    ssl: {
      ca: environment.DATABASE_CA_CERT,
      rejectUnauthorized: true,
      minVersion: "TLSv1.2",
    },
    sslnegotiation: "postgres",
    options: usageSettlement
      ? "-c search_path=pg_catalog,pg_temp"
      : "-c search_path=public",
    connectionTimeoutMillis: 5_000,
    statement_timeout:
      environment.DATABASE_ACCESS === "migration" ? 120_000 : 30_000,
    // Server deadlines cannot reach the client across a stalled socket.
    // Leave transport margin; never automatically retry an ambiguous write.
    query_timeout:
      environment.DATABASE_ACCESS === "migration" ? 125_000 : 35_000,
    lock_timeout: 5_000,
    idle_in_transaction_session_timeout: 30_000,
    keepAlive: true,
  };
}
