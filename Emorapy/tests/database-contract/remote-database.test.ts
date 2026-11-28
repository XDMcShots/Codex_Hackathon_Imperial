import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { createServer, type Socket } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  parseDatabaseEnvironment,
  parseDatabaseMigrationEnvironment,
  parseDatabaseSeedEnvironment,
} from "@/server/config/database-environment";
import { createDatabaseConnection } from "@/server/data/database";
import { databaseConnectionOptions } from "@/server/data/database-connection-options";
import { seedFictionalPrincipals } from "@/server/data/fixtures/fictional-principals";
import { remoteRolePolicy } from "../../scripts/database/remote-role-policy";
import { bootstrapDatabase } from "../../scripts/database/bootstrap-database";
import { assertProductionRuntimeDatabase } from "../../scripts/database/production-runtime-preflight";
import { createDemoSessionService } from "@/server/auth/demo-session-service";
import { parseDemoSessionEnvironment } from "@/server/config/demo-session-environment";

const label = `env002-${randomUUID()}`;
let container: string | undefined;
let certificateDirectory: string | undefined;
let ca = "";
let wrongCa = "";
let port = 0;
const credentials = {
  development: {
    runtime: "synthetic-development-runtime",
    migrator: "synthetic-development-migrator",
  },
  production: {
    runtime: "synthetic-production-runtime",
    migrator: "synthetic-production-migrator",
  },
};
const migrationsFolder = fileURLToPath(
  new URL("../../drizzle", import.meta.url),
);
const clients: Client[] = [];

function docker(args: string[]) {
  return execFileSync("docker", args, {
    encoding: "utf8",
    timeout: 30_000,
    stdio: ["pipe", "pipe", "pipe"],
  }).trim();
}

function source(target: "development" | "production") {
  const host =
    target === "development"
      ? "development.proxy.rlwy.net"
      : "production.railway.internal";
  const targetPort = target === "development" ? port : 5432;
  const database = `emorapy_${target}`;
  return {
    APP_ENV: target === "development" ? "local" : "production",
    APP_BASE_URL:
      target === "development"
        ? "http://localhost:3000"
        : "https://emorapy.com",
    AUTH_PROVIDER: target === "development" ? "demo" : "disabled",
    LOG_LEVEL: "warn",
    DATABASE_TARGET: target,
    DATABASE_URL: `postgresql://${database}_runtime:${credentials[target].runtime}@${host}:${targetPort}/${database}`,
    MIGRATION_DATABASE_URL: `postgresql://${database}_migrator:${credentials[target].migrator}@${host}:${targetPort}/${database}`,
    DATABASE_CA_CERT: ca,
    DEMO_FIXTURE_NAMESPACE: "env002-contract",
  };
}

// Only the fixture redirects transport to loopback; admission and TLS settings
// come from the real parser. No production configuration contains this mapping.
function fixtureOptions(
  target: "development" | "production",
  access: "runtime" | "migration" = "runtime",
) {
  const environment =
    access === "runtime"
      ? parseDatabaseEnvironment(source(target))
      : parseDatabaseMigrationEnvironment(source(target));
  const options = databaseConnectionOptions(environment);
  return {
    ...options,
    host: "127.0.0.1",
    port,
    ssl: {
      ...(options.ssl as object),
      servername:
        target === "development"
          ? "development.proxy.rlwy.net"
          : "production.railway.internal",
    },
  };
}

async function connect(options: ConstructorParameters<typeof Client>[0]) {
  const client = new Client(options);
  clients.push(client);
  await client.connect();
  return client;
}

beforeAll(async () => {
  certificateDirectory = mkdtempSync(join(tmpdir(), "emorapy-env002-tls-"));
  for (const name of ["server", "wrong"]) {
    execFileSync(
      "openssl",
      [
        "req",
        "-x509",
        "-newkey",
        "rsa:2048",
        "-nodes",
        "-days",
        "1",
        "-subj",
        "/CN=env002-test-only",
        "-addext",
        "subjectAltName=DNS:development.proxy.rlwy.net,DNS:production.railway.internal",
        "-keyout",
        join(certificateDirectory, `${name}.key`),
        "-out",
        join(certificateDirectory, `${name}.crt`),
      ],
      { stdio: "ignore" },
    );
  }
  ca = readFileSync(join(certificateDirectory, "server.crt"), "utf8");
  wrongCa = readFileSync(join(certificateDirectory, "wrong.crt"), "utf8");
  container = docker([
    "create",
    "--label",
    `emorapy.fixture=${label}`,
    "--name",
    label,
    "--tmpfs",
    "/var/lib/postgresql",
    "-p",
    "127.0.0.1::5432",
    "-e",
    "POSTGRES_PASSWORD=synthetic-admin-env002",
    "--entrypoint",
    "sh",
    "postgres:18-alpine",
    "-c",
    "chown postgres:postgres /tmp/env002-tls /tmp/env002-tls/server.key && chmod 600 /tmp/env002-tls/server.key && exec docker-entrypoint.sh postgres -c ssl=on -c ssl_cert_file=/tmp/env002-tls/server.crt -c ssl_key_file=/tmp/env002-tls/server.key",
  ]);
  docker(["cp", certificateDirectory, `${container}:/tmp/env002-tls`]);
  docker(["start", container]);
  port = Number(docker(["port", container, "5432/tcp"]).split(":").at(-1));
  let ready = false;
  for (let attempt = 0; attempt < 100; attempt++) {
    try {
      docker([
        "exec",
        container,
        "pg_isready",
        "-h",
        "127.0.0.1",
        "-U",
        "postgres",
      ]);
      ready = true;
      break;
    } catch {
      if (
        docker(["inspect", "--format", "{{.State.Running}}", container]) !==
        "true"
      ) {
        const logs = execFileSync(
          "docker",
          ["logs", "--tail", "12", container],
          { encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] },
        );
        throw new Error(`Isolated PostgreSQL fixture exited: ${logs}`);
      }
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
  }
  if (!ready)
    throw new Error("Isolated PostgreSQL fixture did not become TCP-ready");
  const admin = await connect({
    host: "127.0.0.1",
    port,
    user: "postgres",
    password: "synthetic-admin-env002",
    database: "postgres",
    ssl: {
      ca,
      rejectUnauthorized: true,
      servername: "development.proxy.rlwy.net",
    },
    connectionTimeoutMillis: 5_000,
  });
  for (const target of ["development", "production"] as const) {
    const database = `emorapy_${target}`;
    await bootstrapDatabase(admin, target, (database) =>
      connect({
        host: "127.0.0.1",
        port,
        user: "postgres",
        password: "synthetic-admin-env002",
        database,
        ssl: {
          ca,
          rejectUnauthorized: true,
          servername: "development.proxy.rlwy.net",
        },
      }),
    );
    await expect(
      bootstrapDatabase(admin, target, async () => {
        throw new Error("Duplicate bootstrap must not connect to target");
      }),
    ).rejects.toThrow("Bootstrap target already exists");
    const locked = await admin.query(
      "SELECT rolcanlogin, rolpassword IS NULL AS no_password FROM pg_authid WHERE rolname = ANY($1::text[])",
      [[`${database}_runtime`, `${database}_migrator`]],
    );
    expect(locked.rows).toEqual([
      { rolcanlogin: false, no_password: true },
      { rolcanlogin: false, no_password: true },
    ]);
    await expect(connect(fixtureOptions(target))).rejects.toBeDefined();
    // Fixture-only credential activation. Real credentials are installed by the
    // approved secure operator channel, never plaintext application SQL.
    for (const role of ["runtime", "migrator"] as const) {
      await admin.query(
        `ALTER ROLE ${database}_${role} LOGIN PASSWORD '${credentials[target][role]}'`,
      );
    }
    const provisioning = await connect({
      host: "127.0.0.1",
      port,
      user: "postgres",
      password: "synthetic-admin-env002",
      database,
      ssl: {
        ca,
        rejectUnauthorized: true,
        servername: "development.proxy.rlwy.net",
      },
    });
    await provisioning.query(remoteRolePolicy(target));
    await provisioning.end();
  }
  await admin.end();
});

afterAll(async () => {
  await Promise.all(clients.map((client) => client.end().catch(() => {})));
  if (container) {
    const observed = docker([
      "inspect",
      "--format",
      '{{index .Config.Labels "emorapy.fixture"}}',
      container,
    ]);
    if (observed !== label)
      throw new Error("Refusing fixture cleanup: ownership mismatch");
    docker(["rm", "-f", container]);
  }
  if (certificateDirectory) rmSync(certificateDirectory, { recursive: true });
});

describe("real PostgreSQL role and verified TLS contract", () => {
  it.each(["plaintext", "timeout"] as const)(
    "fails closed on a %s endpoint without fallback",
    async (mode) => {
      const sockets = new Set<Socket>();
      const server = createServer((socket) => {
        sockets.add(socket);
        if (mode === "plaintext") socket.once("data", () => socket.end("N"));
      });
      await new Promise<void>((resolve) =>
        server.listen(0, "127.0.0.1", resolve),
      );
      const address = server.address();
      if (!address || typeof address === "string")
        throw new Error("No fixture TCP address");
      try {
        await expect(
          connect({
            ...fixtureOptions("development"),
            port: address.port,
            connectionTimeoutMillis: 100,
          }),
        ).rejects.toBeDefined();
        expect(sockets.size).toBe(1);
      } finally {
        for (const socket of sockets) socket.destroy();
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    },
  );

  it.each(["development", "production"] as const)(
    "%s migrates and runtime writes without schema authority",
    async (target) => {
      const migrationClient = await connect(
        fixtureOptions(target, "migration"),
      );
      // Use the same Drizzle adapter and full committed migration set, with only
      // the test transport endpoint remapped to the isolated container.
      const { drizzle } = await import("drizzle-orm/node-postgres");
      if (target === "production") {
        const empty = await connect(fixtureOptions(target));
        await expect(assertProductionRuntimeDatabase(empty)).rejects.toThrow(
          "Production runtime database preflight failed",
        );
        await empty.end();
      }
      await migrate(drizzle(migrationClient), { migrationsFolder });
      await migrate(drizzle(migrationClient), { migrationsFolder });
      const runtime = await connect(fixtureOptions(target));
      if (target === "production") {
        await assertProductionRuntimeDatabase(runtime);
        expect(
          (await runtime.query("SHOW transaction_read_only")).rows[0],
        ).toEqual({ transaction_read_only: "off" });
      }
      const first = await seedFictionalPrincipals(
        drizzle(runtime),
        "env002-contract",
      );
      const second = await seedFictionalPrincipals(
        drizzle(runtime),
        "env002-contract",
      );
      expect(first).toEqual(second);
      let sessionId: string | undefined;
      const sessionEnvironment =
        target === "development"
          ? parseDemoSessionEnvironment({
              ...source(target),
              SESSION_SIGNING_SECRET:
                "synthetic-session-secret-env002-at-least-32",
            })
          : undefined;
      if (sessionEnvironment) {
        const sessions = createDemoSessionService({
          database: drizzle(runtime),
          environment: sessionEnvironment,
        });
        const maya = await sessions.createSession("maya");
        const daniel = await sessions.createSession("daniel");
        expect(maya.principal.id).not.toBe(daniel.principal.id);
        sessionId = maya.sessionId;
      }
      const tls = await runtime.query(
        "SELECT ssl FROM pg_stat_ssl WHERE pid = pg_backend_pid()",
      );
      expect(tls.rows[0].ssl).toBe(true);
      for (const sql of [
        "CREATE TABLE forbidden (id int)",
        "CREATE SCHEMA forbidden",
        "CREATE TEMP TABLE forbidden (id int)",
        "TRUNCATE users",
        `SET ROLE emorapy_${target}_migrator`,
        "SELECT * FROM drizzle.__drizzle_migrations",
      ]) {
        await expect(runtime.query(sql)).rejects.toMatchObject({
          code: "42501",
        });
      }
      await migrationClient.query(
        "CREATE TABLE future_grant_probe (id integer PRIMARY KEY)",
      );
      await runtime.query("INSERT INTO future_grant_probe VALUES (1)");
      await runtime.query("UPDATE future_grant_probe SET id = 2 WHERE id = 1");
      await runtime.end();
      const restarted = await connect(fixtureOptions(target));
      if (sessionEnvironment && sessionId) {
        const sessions = createDemoSessionService({
          database: drizzle(restarted),
          environment: sessionEnvironment,
        });
        expect((await sessions.resolveSession(sessionId)).id).toBe(
          first[0]!.id,
        );
        await sessions.revokeSession(sessionId);
        await expect(sessions.resolveSession(sessionId)).rejects.toMatchObject({
          code: "unauthenticated",
        });
      }
      expect(
        (await restarted.query("SELECT id FROM future_grant_probe")).rows,
      ).toEqual([{ id: 2 }]);
      await restarted.query("DELETE FROM future_grant_probe");
      expect(
        (await restarted.query("SELECT count(*)::int AS count FROM users"))
          .rows[0].count,
      ).toBe(2);
      await restarted.end();
      await migrationClient.end();
    },
  );

  it("rejects wrong CA, wrong host and wrong password before SQL", async () => {
    const good = fixtureOptions("development");
    await expect(
      connect({ ...good, ssl: { ...(good.ssl as object), ca: wrongCa } }),
    ).rejects.toBeDefined();
    await expect(
      connect({
        ...good,
        ssl: { ...(good.ssl as object), servername: "wrong.example" },
      }),
    ).rejects.toMatchObject({ code: "ERR_TLS_CERT_ALTNAME_INVALID" });
    await expect(
      connect({ ...good, password: "incorrect" }),
    ).rejects.toMatchObject({ code: "28P01" });
  });

  it("page-only predeploy permits only the deferred preference table to be absent", async () => {
    const runtime = await connect(fixtureOptions("production"));
    const migrator = await connect(fixtureOptions("production", "migration"));
    await migrator.query(
      "ALTER TABLE analytics_preferences RENAME TO deferred_analytics_preferences_probe",
    );
    try {
      await assertProductionRuntimeDatabase(runtime);
      expect(
        (await runtime.query("SHOW transaction_read_only")).rows[0],
      ).toEqual({ transaction_read_only: "off" });
    } finally {
      await migrator.query(
        "ALTER TABLE deferred_analytics_preferences_probe RENAME TO analytics_preferences",
      );
    }
    await migrator.query(
      "ALTER TABLE analytics_preferences RENAME COLUMN choice TO missing_choice_probe",
    );
    try {
      await expect(assertProductionRuntimeDatabase(runtime)).rejects.toThrow(
        "Production runtime database preflight failed",
      );
      expect(
        (await runtime.query("SHOW transaction_read_only")).rows[0],
      ).toEqual({ transaction_read_only: "off" });
    } finally {
      await migrator.query(
        "ALTER TABLE analytics_preferences RENAME COLUMN missing_choice_probe TO choice",
      );
    }
    await assertProductionRuntimeDatabase(runtime);
  });

  it("predeploy rejects real permission/schema drift and leaves no open transaction", async () => {
    const runtime = await connect(fixtureOptions("production"));
    const migrator = await connect(fixtureOptions("production", "migration"));
    for (const [change, restore] of [
      [
        "GRANT TEMP ON DATABASE emorapy_production TO emorapy_production_runtime",
        "REVOKE TEMP ON DATABASE emorapy_production FROM emorapy_production_runtime",
      ],
      [
        "GRANT TRUNCATE ON users TO emorapy_production_runtime",
        "REVOKE TRUNCATE ON users FROM emorapy_production_runtime",
      ],
      [
        "GRANT TRUNCATE ON analytics_preferences TO emorapy_production_runtime",
        "REVOKE TRUNCATE ON analytics_preferences FROM emorapy_production_runtime",
      ],
      [
        "GRANT MAINTAIN ON users TO emorapy_production_runtime",
        "REVOKE MAINTAIN ON users FROM emorapy_production_runtime",
      ],
      [
        "REVOKE SELECT ON users FROM emorapy_production_runtime",
        "GRANT SELECT ON users TO emorapy_production_runtime",
      ],
      [
        "ALTER TABLE users RENAME TO missing_users_probe",
        "ALTER TABLE missing_users_probe RENAME TO users",
      ],
      [
        "ALTER TABLE users RENAME COLUMN id TO missing_id_probe",
        "ALTER TABLE users RENAME COLUMN missing_id_probe TO id",
      ],
    ]) {
      await migrator.query(change!);
      try {
        await expect(assertProductionRuntimeDatabase(runtime)).rejects.toThrow(
          "Production runtime database preflight failed",
        );
        expect(
          (await runtime.query("SHOW transaction_read_only")).rows[0],
        ).toEqual({ transaction_read_only: "off" });
      } finally {
        await migrator.query(restore!);
      }
      await assertProductionRuntimeDatabase(runtime);
    }
    await expect(assertProductionRuntimeDatabase(migrator)).rejects.toThrow();
    const development = await connect(fixtureOptions("development"));
    await expect(
      assertProductionRuntimeDatabase(development),
    ).rejects.toThrow();
  });

  it.each(["runtime", "migration"] as const)(
    "blocks crossed %s credentials at the database even without the parser",
    async (access) => {
      const role = access === "runtime" ? "runtime" : "migrator";
      await expect(
        connect({
          ...fixtureOptions("production", access),
          password: credentials.development[role],
        }),
      ).rejects.toMatchObject({ code: "28P01" });
      await expect(
        connect({
          ...fixtureOptions("development", access),
          database: "emorapy_production",
        }),
      ).rejects.toMatchObject({ code: "42501" });
      await expect(
        connect({
          ...fixtureOptions("production", access),
          database: "emorapy_development",
        }),
      ).rejects.toMatchObject({ code: "42501" });
    },
  );

  it("keeps ordinary Production seed denied before constructing the shared pool", () => {
    expect(() => parseDatabaseSeedEnvironment(source("production"))).toThrow();
    // This constructor remains lazy; no unremapped Railway host is contacted.
    const connection = createDatabaseConnection(
      parseDatabaseEnvironment(source("production")),
    );
    return connection.close();
  });
});
