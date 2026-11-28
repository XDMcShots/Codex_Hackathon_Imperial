import type { Client } from "pg";
import { parseDatabaseEnvironment } from "../../src/server/config/database-environment";
import { EnvironmentConfigurationError } from "../../src/server/config/environment";
import { databaseConnectionOptions } from "../../src/server/data/database-connection-options";
import { remoteRolePolicy } from "./remote-role-policy";

type Target = "development" | "production";
type QueryClient = Pick<Client, "query">;

export function parseBootstrapEnvironment(
  source: Readonly<Record<string, string | undefined>>,
) {
  const target = source.DATABASE_TARGET;
  if (
    (target !== "development" && target !== "production") ||
    source.PROVISION_DATABASE_CONFIRM !== `emorapy_${target}`
  ) {
    throw new EnvironmentConfigurationError([
      "DATABASE_TARGET",
      "PROVISION_DATABASE_CONFIRM",
    ]);
  }
  let url: URL;
  try {
    url = new URL(source.ADMIN_DATABASE_URL ?? "");
    if (
      decodeURIComponent(url.username) !== "postgres" ||
      url.pathname !== "/postgres"
    )
      throw new Error();
  } catch {
    throw new EnvironmentConfigurationError(["ADMIN_DATABASE_URL"]);
  }
  // Reuse strict remote endpoint/TLS admission; only the administrator identity
  // and maintenance database differ. Never use ambient pg connection defaults.
  url.username = `emorapy_${target}_runtime`;
  url.pathname = `/emorapy_${target}`;
  const environment = parseDatabaseEnvironment({
    ...source,
    DATABASE_URL: url.toString(),
    DEMO_FIXTURE_NAMESPACE: "database-bootstrap",
  });
  return {
    target,
    options: {
      ...databaseConnectionOptions(environment),
      user: "postgres",
      database: "postgres",
      application_name: "emorapy-database-bootstrap",
    },
  } as const;
}

/** Create-only: leaves new roles locked, and never repairs/deletes existing resources. */
export async function bootstrapDatabase(
  admin: QueryClient,
  target: Target,
  connectTarget: (
    database: string,
  ) => Promise<QueryClient & Pick<Client, "end">>,
) {
  if (target !== "development" && target !== "production")
    throw new Error("Invalid bootstrap target");
  const database = `emorapy_${target}`;
  const roles = [`${database}_runtime`, `${database}_migrator`];
  const identity = await admin.query(`SELECT current_database() = 'postgres'
    AND current_user = 'postgres' AND session_user = 'postgres'
    AND current_setting('server_version_num')::int / 10000 = 18
    AND rolsuper AND EXISTS (SELECT 1 FROM pg_stat_ssl WHERE pid = pg_backend_pid()
      AND ssl AND version IN ('TLSv1.2', 'TLSv1.3')) AS safe
    FROM pg_roles WHERE rolname = current_user`);
  if (identity.rows[0]?.safe !== true)
    throw new Error("Bootstrap administrator preflight failed");
  const lock = await admin.query(
    "SELECT pg_try_advisory_lock(hashtext($1)) AS locked",
    [`emorapy-bootstrap-${target}`],
  );
  if (lock.rows[0]?.locked !== true)
    throw new Error("Bootstrap target is busy");
  try {
    const occupied = await admin.query(
      `SELECT
      EXISTS (SELECT 1 FROM pg_database WHERE datname = $1)
      OR EXISTS (SELECT 1 FROM pg_roles WHERE rolname = ANY($2::text[])) AS occupied`,
      [database, roles],
    );
    if (occupied.rows[0]?.occupied !== false)
      throw new Error("Bootstrap target already exists");
    await admin.query("BEGIN");
    try {
      for (const role of roles) {
        await admin.query(
          `CREATE ROLE "${role}" NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS`,
        );
      }
      await admin.query("COMMIT");
    } catch (error) {
      await admin.query("ROLLBACK").catch(() => {});
      throw error;
    }
    // CREATE DATABASE cannot run in a transaction. A later failure intentionally
    // leaves partial locked resources for explicit operator review, not a DROP.
    await admin.query(
      `CREATE DATABASE "${database}" OWNER "${database}_migrator" TEMPLATE template0 ALLOW_CONNECTIONS false`,
    );
    await admin.query(`REVOKE ALL ON DATABASE "${database}" FROM PUBLIC`);
    await admin.query(`ALTER DATABASE "${database}" ALLOW_CONNECTIONS true`);
    const targetClient = await connectTarget(database);
    try {
      await targetClient.query(remoteRolePolicy(target, "locked"));
      const readback = await targetClient.query(
        `SELECT count(*)::int AS locked
        FROM pg_authid WHERE rolname = ANY($1::text[])
        AND NOT rolcanlogin AND rolpassword IS NULL`,
        [roles],
      );
      if (readback.rows[0]?.locked !== 2)
        throw new Error("Bootstrap locked-role readback failed");
    } finally {
      await targetClient.end();
    }
  } finally {
    await admin.query("SELECT pg_advisory_unlock(hashtext($1))", [
      `emorapy-bootstrap-${target}`,
    ]);
  }
}
