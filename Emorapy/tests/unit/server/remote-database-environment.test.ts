import { Client } from "pg";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  parseDatabaseEnvironment,
  parseDatabaseMigrationEnvironment,
  parseTestDatabaseEnvironment,
  parseDatabaseSeedEnvironment,
  parseUsageSettlementDatabaseEnvironment,
} from "@/server/config/database-environment";
import { databaseConnectionOptions } from "@/server/data/database-connection-options";
import { createDatabaseConnection } from "@/server/data/database";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const source = {
  APP_ENV: "local",
  APP_BASE_URL: "http://localhost:3000",
  LOG_LEVEL: "warn",
  DATABASE_TARGET: "development",
  DATABASE_URL:
    "postgresql://emorapy_development_runtime:synthetic-password@development.proxy.rlwy.net:15432/emorapy_development",
  MIGRATION_DATABASE_URL:
    "postgresql://emorapy_development_migrator:synthetic-other-password@development.proxy.rlwy.net:15432/emorapy_development",
  DATABASE_CA_CERT:
    "-----BEGIN CERTIFICATE-----\nsynthetic\n-----END CERTIFICATE-----",
  DEMO_FIXTURE_NAMESPACE: "env002-development",
};

describe("remote database admission", () => {
  const usageUrl = source.DATABASE_URL.replace(
    "emorapy_development_runtime:",
    "emorapy_development_usage_runtime:",
  );

  it("admits a dedicated settlement credential independently of App and migration", () => {
    const environment = parseUsageSettlementDatabaseEnvironment({
      ...source,
      DATABASE_URL: undefined,
      MIGRATION_DATABASE_URL: undefined,
      DEMO_FIXTURE_NAMESPACE: undefined,
      USAGE_SETTLEMENT_DATABASE_URL: usageUrl,
    });
    expect(environment).toMatchObject({
      DATABASE_URL: usageUrl,
      DATABASE_TARGET: "development",
      DATABASE_ACCESS: "usage_settlement",
    });
    expect(databaseConnectionOptions(environment)).toMatchObject({
      user: "emorapy_development_usage_runtime",
      application_name: "emorapy-local-usage-settlement",
      options: "-c search_path=pg_catalog,pg_temp",
      ssl: { rejectUnauthorized: true, minVersion: "TLSv1.2" },
    });
    expect(
      databaseConnectionOptions(parseDatabaseEnvironment(source)),
    ).toMatchObject({
      options: "-c search_path=public",
      application_name: "emorapy-local",
    });
  });

  it.each([
    undefined,
    source.DATABASE_URL,
    source.MIGRATION_DATABASE_URL,
    usageUrl + "?sslmode=disable",
    usageUrl.replace("development.proxy.rlwy.net", "127.0.0.1"),
  ])("rejects missing or mismatched settlement credentials", (url) => {
    expect(() =>
      parseUsageSettlementDatabaseEnvironment({
        ...source,
        USAGE_SETTLEMENT_DATABASE_URL: url,
      }),
    ).toThrow();
  });

  it("bounds client response waits beyond the server statement deadline", () => {
    const runtime = databaseConnectionOptions(parseDatabaseEnvironment(source));
    const migration = databaseConnectionOptions(
      parseDatabaseMigrationEnvironment(source),
    );
    expect(runtime.query_timeout).toBe(35_000);
    expect(migration.query_timeout).toBe(125_000);
    expect(runtime.query_timeout).toBeGreaterThan(
      Number(runtime.statement_timeout),
    );
    expect(migration.query_timeout).toBeGreaterThan(
      Number(migration.statement_timeout),
    );
  });
  it("handles an idle pool failure without leaking driver details or replaying work", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const connection = createDatabaseConnection(
      parseDatabaseEnvironment(source),
    );
    try {
      expect(() =>
        connection.pool.emit("error", new Error("synthetic-password")),
      ).not.toThrow();
      expect(log).toHaveBeenCalledOnce();
      expect(String(log.mock.calls)).toContain("database_connection_lost");
      expect(String(log.mock.calls)).not.toContain("synthetic-password");
      expect(connection.pool.totalCount).toBe(0);
    } finally {
      await connection.close();
    }
  });
  it("admits explicit Development separately from local fixture storage", () => {
    expect(parseDatabaseEnvironment(source)).toMatchObject({
      APP_ENV: "local",
      DATABASE_TARGET: "development",
    });
  });

  it("requires a distinct matching migrator credential", () => {
    expect(parseDatabaseMigrationEnvironment(source).DATABASE_URL).toBe(
      source.MIGRATION_DATABASE_URL,
    );
    expect(() =>
      parseDatabaseMigrationEnvironment({
        ...source,
        MIGRATION_DATABASE_URL: undefined,
      }),
    ).toThrow();
    expect(() =>
      parseDatabaseMigrationEnvironment({
        ...source,
        MIGRATION_DATABASE_URL: source.DATABASE_URL,
      }),
    ).toThrow();
  });

  it.each([
    { APP_ENV: "test" },
    { APP_ENV: "production", APP_BASE_URL: "https://emorapy.com" },
    { DATABASE_TARGET: "" },
    { DATABASE_TARGET: "unknown" },
    { DATABASE_CA_CERT: undefined },
    { DATABASE_URL: source.DATABASE_URL.replace("_runtime:", "_migrator:") },
    {
      DATABASE_URL: source.DATABASE_URL.replace(
        "emorapy_development",
        "emorapy_production",
      ),
    },
    {
      DATABASE_URL: source.DATABASE_URL.replace(
        "development.proxy.rlwy.net",
        "127.0.0.1",
      ),
    },
    { DATABASE_URL: source.DATABASE_URL + "?sslmode=no-verify" },
    { DATABASE_URL: source.DATABASE_URL + "?host=other.proxy.rlwy.net" },
    { DATABASE_URL: source.DATABASE_URL + "#fragment" },
  ])("rejects mismatched or weakened configuration %#", (override) => {
    expect(() =>
      parseDatabaseEnvironment({ ...source, ...override }),
    ).toThrow();
  });

  it("never admits remote Development as the automated test target", () => {
    expect(() => parseTestDatabaseEnvironment(source)).toThrow();
  });

  it("admits Production runtime and migration but never the demo seed", () => {
    const production = {
      ...source,
      APP_ENV: "production",
      APP_BASE_URL: "https://emorapy.com",
      DATABASE_TARGET: "production",
      DATABASE_URL: source.DATABASE_URL.replaceAll(
        "development",
        "production",
      ).replace("proxy.rlwy.net:15432", "railway.internal:5432"),
      MIGRATION_DATABASE_URL: source.MIGRATION_DATABASE_URL.replaceAll(
        "development",
        "production",
      ).replace("proxy.rlwy.net:15432", "railway.internal:5432"),
    };
    expect(parseDatabaseEnvironment(production).DATABASE_TARGET).toBe(
      "production",
    );
    expect(parseDatabaseMigrationEnvironment(production).DATABASE_ACCESS).toBe(
      "migration",
    );
    expect(() => parseDatabaseSeedEnvironment(production)).toThrow();
    expect(() =>
      parseDatabaseEnvironment({
        ...production,
        DATABASE_URL: production.DATABASE_URL.replace(
          "railway.internal",
          "proxy.rlwy.net",
        ),
      }),
    ).toThrow();
    expect(() =>
      parseDatabaseEnvironment({ ...production, APP_ENV: "local" }),
    ).toThrow();
  });

  it.each([
    "sslmode=disable",
    "sslrootcert=file",
    "sslcert=file",
    "sslkey=file",
    "ssl=true",
    "options=-c%20role=postgres",
    "user=postgres",
    "password=other",
    "port=123",
    "sslnegotiation=direct",
  ])("rejects remote driver override %s", (query) => {
    expect(() =>
      parseDatabaseEnvironment({
        ...source,
        DATABASE_URL: `${source.DATABASE_URL}?${query}`,
      }),
    ).toThrow();
  });

  it.each([
    source.MIGRATION_DATABASE_URL.replace(
      "synthetic-other-password",
      "synthetic-password",
    ),
    source.MIGRATION_DATABASE_URL.replace("development.proxy", "other.proxy"),
    source.MIGRATION_DATABASE_URL.replace("15432", "15433"),
    source.MIGRATION_DATABASE_URL.replace(
      "/emorapy_development",
      "/emorapy_production",
    ),
  ])("rejects mismatched migration target %#", (MIGRATION_DATABASE_URL) => {
    expect(() =>
      parseDatabaseMigrationEnvironment({ ...source, MIGRATION_DATABASE_URL }),
    ).toThrow();
  });

  it("keeps the real pg driver's target and verified TLS independent of ambient settings", () => {
    vi.stubEnv("PGHOST", "other.example");
    vi.stubEnv("PGPORT", "9999");
    vi.stubEnv("PGUSER", "postgres");
    vi.stubEnv("PGDATABASE", "other");
    vi.stubEnv("PGPASSWORD", "other");
    vi.stubEnv("PGSSLMODE", "no-verify");
    vi.stubEnv("PGOPTIONS", "-c role=postgres");
    vi.stubEnv("PGSSLNEGOTIATION", "direct");
    const options = databaseConnectionOptions(parseDatabaseEnvironment(source));
    expect(options.connectionString).toBeUndefined();
    expect(options.ssl).toMatchObject({
      rejectUnauthorized: true,
      ca: source.DATABASE_CA_CERT,
      minVersion: "TLSv1.2",
    });
    expect(options).toMatchObject({
      connectionTimeoutMillis: 5_000,
      statement_timeout: 30_000,
      lock_timeout: 5_000,
      sslnegotiation: "postgres",
      options: "-c search_path=public",
    });
    const client = new Client(options);
    expect(client).toMatchObject({
      host: "development.proxy.rlwy.net",
      port: 15432,
      user: "emorapy_development_runtime",
      database: "emorapy_development",
    });
    expect(
      databaseConnectionOptions(parseDatabaseMigrationEnvironment(source))
        .statement_timeout,
    ).toBe(120_000);
  });
});
