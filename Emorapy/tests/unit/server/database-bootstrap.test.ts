import { describe, expect, it, vi } from "vitest";
import {
  parseBootstrapEnvironment,
  bootstrapDatabase,
} from "../../../scripts/database/bootstrap-database";

const source = {
  APP_ENV: "local",
  APP_BASE_URL: "http://localhost:3000",
  LOG_LEVEL: "warn",
  DATABASE_TARGET: "development",
  DEMO_FIXTURE_NAMESPACE: "env002-bootstrap",
  DATABASE_CA_CERT:
    "-----BEGIN CERTIFICATE-----\nsynthetic\n-----END CERTIFICATE-----",
  ADMIN_DATABASE_URL:
    "postgresql://postgres:synthetic@development.proxy.rlwy.net:15432/postgres",
  PROVISION_DATABASE_CONFIRM: "emorapy_development",
};

describe("create-only database bootstrap", () => {
  it("requires an explicit target and retains strict transport settings", () => {
    const parsed = parseBootstrapEnvironment(source);
    expect(parsed.target).toBe("development");
    expect(parsed.options).toMatchObject({
      user: "postgres",
      database: "postgres",
      ssl: { rejectUnauthorized: true },
    });
    expect(parsed.options).not.toHaveProperty("connectionString");
  });
  it.each([
    { PROVISION_DATABASE_CONFIRM: undefined },
    { PROVISION_DATABASE_CONFIRM: "emorapy_production" },
    { DATABASE_TARGET: "production" },
    { DATABASE_CA_CERT: undefined },
    { ADMIN_DATABASE_URL: undefined },
    {
      ADMIN_DATABASE_URL: source.ADMIN_DATABASE_URL.replace(
        "/postgres",
        "/railway",
      ),
    },
    {
      ADMIN_DATABASE_URL: source.ADMIN_DATABASE_URL.replace(
        "postgres:",
        "other:",
      ),
    },
    { ADMIN_DATABASE_URL: source.ADMIN_DATABASE_URL + "?sslmode=disable" },
    {
      ADMIN_DATABASE_URL: source.ADMIN_DATABASE_URL.replace(
        "development.proxy.rlwy.net",
        "127.0.0.1",
      ),
    },
  ])("rejects unsupported configuration before connection %#", (override) => {
    expect(() =>
      parseBootstrapEnvironment({ ...source, ...override }),
    ).toThrow();
  });
  it("refuses existing names without executing a mutation", async () => {
    const query = vi
      .fn()
      .mockResolvedValueOnce({ rows: [{ safe: true }] })
      .mockResolvedValueOnce({ rows: [{ locked: true }] })
      .mockResolvedValueOnce({ rows: [{ occupied: true }] })
      .mockResolvedValue({ rows: [] });
    const connectTarget = vi.fn();
    await expect(
      bootstrapDatabase({ query }, "development", connectTarget),
    ).rejects.toThrow();
    expect(query.mock.calls.map(([sql]) => sql).join("\n")).not.toMatch(
      /CREATE |ALTER |REVOKE |GRANT /,
    );
    expect(connectTarget).not.toHaveBeenCalled();
  });
  it("leaves partial new resources locked instead of automatically dropping them", async () => {
    const query = vi
      .fn()
      .mockResolvedValueOnce({ rows: [{ safe: true }] })
      .mockResolvedValueOnce({ rows: [{ locked: true }] })
      .mockResolvedValueOnce({ rows: [{ occupied: false }] })
      .mockResolvedValue({ rows: [] });
    await expect(
      bootstrapDatabase({ query }, "production", async () => {
        throw new Error("synthetic transport failure");
      }),
    ).rejects.toThrow("synthetic transport failure");
    const sql = query.mock.calls.map(([text]) => text).join("\n");
    expect(sql).toContain("NOLOGIN");
    expect(sql).toContain("ALLOW_CONNECTIONS false");
    expect(sql).toContain("pg_advisory_unlock");
    expect(sql).not.toMatch(/DROP |PASSWORD |TRUNCATE |\bLOGIN\b/);
    expect(sql.indexOf("REVOKE ALL ON DATABASE")).toBeLessThan(
      sql.indexOf("ALLOW_CONNECTIONS true"),
    );
  });
});
