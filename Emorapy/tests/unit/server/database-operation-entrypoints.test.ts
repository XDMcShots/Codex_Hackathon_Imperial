import { existsSync } from "node:fs";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  connect: vi.fn(),
  close: vi.fn(),
  migrate: vi.fn(),
  seed: vi.fn(),
  timeControl: vi.fn(),
  preflight: vi.fn(),
  poolConnect: vi.fn(),
  release: vi.fn(),
}));

vi.mock(
  "../../../scripts/database/production-runtime-preflight",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("../../../scripts/database/production-runtime-preflight")
    >()),
    assertProductionRuntimeDatabase: mocks.preflight,
  }),
);

vi.mock("@/server/data/database", () => ({
  createDatabaseConnection: mocks.connect,
}));
vi.mock("drizzle-orm/node-postgres/migrator", () => ({
  migrate: mocks.migrate,
}));
vi.mock("@/server/data/fixtures/fictional-principals", () => ({
  seedFictionalPrincipals: mocks.seed,
}));
vi.mock("@/server/domain/room/shared-ai-source-time-authority", () => ({
  setSharedAiSourceTimeControlUsing: mocks.timeControl,
}));

const testUrl =
  "postgresql://emorapy:private-value@127.0.0.1:54329/emorapy_test";
const hostedUrl =
  "postgresql://postgres:private-value@emorapy-v2-postgres.railway.internal:5432/railway";
let previousExitCode: typeof process.exitCode;

beforeEach(() => {
  vi.resetModules();
  vi.resetAllMocks();
  previousExitCode = process.exitCode;
  process.exitCode = undefined;
  vi.stubEnv("APP_ENV", "test");
  vi.stubEnv("APP_BASE_URL", "http://127.0.0.1:3000");
  vi.stubEnv("LOG_LEVEL", "warn");
  vi.stubEnv("DATABASE_URL", testUrl);
  vi.stubEnv("DEMO_FIXTURE_NAMESPACE", "env001-cli-test");
  mocks.close.mockResolvedValue(undefined);
  mocks.connect.mockReturnValue({ database: {}, close: mocks.close });
  mocks.migrate.mockResolvedValue(undefined);
  mocks.seed.mockResolvedValue([{}, {}]);
  mocks.timeControl.mockResolvedValue(undefined);
});

afterEach(() => {
  process.exitCode = previousExitCode;
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

async function run(operation: "migrate" | "seed") {
  if (operation === "migrate")
    await import("../../../scripts/database/migrate");
  else await import("../../../scripts/database/seed");
}

describe("database CLI guard wiring", () => {
  it.each([
    "success",
    "unsafe-config",
    "connect-failure",
    "query-failure",
  ] as const)(
    "Production preflight CLI is read-only and closes resources: %s",
    async (mode) => {
      vi.stubEnv("APP_ENV", "production");
      vi.stubEnv("APP_BASE_URL", "https://emorapy.com");
      vi.stubEnv("DATABASE_TARGET", "production");
      vi.stubEnv("AUTH_PROVIDER", "disabled");
      vi.stubEnv(
        "DATABASE_URL",
        "postgresql://emorapy_production_runtime:secret@production.railway.internal:5432/emorapy_production",
      );
      vi.stubEnv(
        "DATABASE_CA_CERT",
        "-----BEGIN CERTIFICATE-----\nsynthetic\n-----END CERTIFICATE-----",
      );
      vi.stubEnv("RUNTIME_BUDGET_PROFILE", "standalone_alpha_v1");
      vi.stubEnv("RUNTIME_BUDGET_ENVIRONMENT", "production");
      vi.stubEnv(
        "RUNTIME_BUDGET_HASH_SECRET",
        "synthetic-budget-secret-at-least-32",
      );
      vi.stubEnv(
        "MIGRATION_DATABASE_URL",
        mode === "unsafe-config" ? "secret" : undefined,
      );
      const client = { release: mocks.release };
      mocks.poolConnect.mockResolvedValue(client);
      mocks.preflight.mockResolvedValue(undefined);
      if (mode === "connect-failure")
        mocks.poolConnect.mockRejectedValue(new Error("secret"));
      if (mode === "query-failure")
        mocks.preflight.mockRejectedValue(new Error("secret"));
      mocks.connect.mockReturnValue({
        pool: { connect: mocks.poolConnect },
        close: mocks.close,
      });
      const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
      const stderr = vi.spyOn(process.stderr, "write").mockReturnValue(true);
      await import("../../../scripts/database/assert-production-runtime");
      await vi.waitFor(() =>
        mode === "success"
          ? expect(stdout).toHaveBeenCalled()
          : expect(process.exitCode).toBe(1),
      );
      expect(mocks.migrate).not.toHaveBeenCalled();
      expect(mocks.seed).not.toHaveBeenCalled();
      expect(mocks.close).toHaveBeenCalledTimes(
        mode === "unsafe-config" ? 0 : 1,
      );
      expect(mocks.release).toHaveBeenCalledTimes(
        ["success", "query-failure"].includes(mode) ? 1 : 0,
      );
      if (mode === "unsafe-config")
        expect(mocks.connect).not.toHaveBeenCalled();
      expect(String(stderr.mock.calls)).not.toContain("secret");
      if (mode === "success") expect(process.exitCode).toBeUndefined();
    },
  );

  it.each([true, false])(
    "remote migration requires its own credential (present=%s)",
    async (present) => {
      vi.stubEnv("APP_ENV", "local");
      vi.stubEnv("DATABASE_TARGET", "development");
      vi.stubEnv(
        "DATABASE_CA_CERT",
        "-----BEGIN CERTIFICATE-----\nsynthetic\n-----END CERTIFICATE-----",
      );
      vi.stubEnv(
        "DATABASE_URL",
        "postgresql://emorapy_development_runtime:synthetic-runtime@development.proxy.rlwy.net:15432/emorapy_development",
      );
      vi.stubEnv(
        "MIGRATION_DATABASE_URL",
        present
          ? "postgresql://emorapy_development_migrator:synthetic-migrator@development.proxy.rlwy.net:15432/emorapy_development"
          : undefined,
      );
      vi.spyOn(process.stdout, "write").mockReturnValue(true);
      vi.spyOn(process.stderr, "write").mockReturnValue(true);
      await run("migrate");
      if (present) {
        await vi.waitFor(() => expect(mocks.close).toHaveBeenCalledOnce());
        expect(mocks.connect).toHaveBeenCalledWith(
          expect.objectContaining({
            DATABASE_ACCESS: "migration",
            DATABASE_URL: process.env.MIGRATION_DATABASE_URL,
          }),
        );
        expect(mocks.seed).not.toHaveBeenCalled();
      } else {
        await vi.waitFor(() => expect(process.exitCode).toBe(1));
        expect(mocks.connect).not.toHaveBeenCalled();
      }
    },
  );

  it("rejects Production seed even with otherwise valid remote configuration", async () => {
    vi.stubEnv("APP_ENV", "production");
    vi.stubEnv("APP_BASE_URL", "https://emorapy.com");
    vi.stubEnv("DATABASE_TARGET", "production");
    vi.stubEnv(
      "DATABASE_CA_CERT",
      "-----BEGIN CERTIFICATE-----\nsynthetic\n-----END CERTIFICATE-----",
    );
    vi.stubEnv(
      "DATABASE_URL",
      "postgresql://emorapy_production_runtime:synthetic-runtime@production.railway.internal:5432/emorapy_production",
    );
    vi.spyOn(process.stderr, "write").mockReturnValue(true);
    await run("seed");
    await vi.waitFor(() => expect(process.exitCode).toBe(1));
    expect(mocks.connect).not.toHaveBeenCalled();
  });

  it.each([
    ["migrate", "local", testUrl],
    [
      "migrate",
      "hosted_demo",
      hostedUrl.replace("emorapy-v2-postgres", "other"),
    ],
    ["migrate", "preview", hostedUrl],
    ["seed", "hosted_demo", hostedUrl],
    ["seed", "preview", hostedUrl],
    ["seed", "test", testUrl.replace("emorapy_test", "emorapy_local")],
    ["seed", "test", `${testUrl}?host=remote.example.com`],
  ] as const)(
    "%s rejects %s before creating a connection %#",
    async (operation, APP_ENV, url) => {
      vi.stubEnv("APP_ENV", APP_ENV);
      vi.stubEnv("DATABASE_URL", url);
      const stderr = vi.spyOn(process.stderr, "write").mockReturnValue(true);
      await run(operation);
      await vi.waitFor(() => expect(process.exitCode).toBe(1));
      expect(mocks.connect).not.toHaveBeenCalled();
      expect(mocks.migrate).not.toHaveBeenCalled();
      expect(mocks.seed).not.toHaveBeenCalled();
      expect(String(stderr.mock.calls)).not.toContain("private-value");
      expect(String(stderr.mock.calls)).toContain(
        `database_${operation === "migrate" ? "migration" : "seed"}_failed`,
      );
    },
  );

  it.each(["migrate", "seed"] as const)(
    "%s still supports the isolated test workflow",
    async (operation) => {
      const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
      await run(operation);
      await vi.waitFor(() => expect(mocks.close).toHaveBeenCalledOnce());
      expect(mocks.connect).toHaveBeenCalledOnce();
      expect(
        operation === "migrate" ? mocks.migrate : mocks.seed,
      ).toHaveBeenCalledOnce();
      expect(
        operation === "migrate" ? mocks.seed : mocks.migrate,
      ).not.toHaveBeenCalled();
      expect(process.exitCode).toBeUndefined();
      expect(String(stdout.mock.calls)).toContain(
        `database_${operation === "migrate" ? "migration" : "seed"}_completed`,
      );
    },
  );

  it("closes the connection and sanitizes a migration failure", async () => {
    mocks.migrate.mockRejectedValue(new Error("private-value"));
    const stderr = vi.spyOn(process.stderr, "write").mockReturnValue(true);
    await run("migrate");
    await vi.waitFor(() => expect(process.exitCode).toBe(1));
    expect(mocks.close).toHaveBeenCalledOnce();
    expect(String(stderr.mock.calls)).not.toContain("private-value");
  });

  it.each([
    "../../../railway.json",
    "../../../deploy/railway/ingress/railway.json",
    "../../../deploy/railway/runtime-budget-settlement/railpack.json",
  ])("omits the inherited deployment entry %s", (relative) => {
    expect(existsSync(new URL(relative, import.meta.url))).toBe(false);
  });
});
