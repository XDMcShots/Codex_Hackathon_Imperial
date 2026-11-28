import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ApplicationError } from "@/shared/contracts/application-error";

const dependencies = vi.hoisted(() => ({
  principal: vi.fn(),
  getRuntime: vi.fn(),
  read: vi.fn(),
  databaseEnvironment: vi.fn(),
  transaction: vi.fn(),
}));

vi.mock("@/server/http/authenticated-route", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/server/http/authenticated-route")
  >()),
  authenticatedRoutePrincipal: dependencies.principal,
}));

vi.mock("@/server/usage-metering/account-display-runtime", () => ({
  getAccountUsageDisplayRuntime: dependencies.getRuntime,
}));

vi.mock("@/server/config/database-environment", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/server/config/database-environment")
  >()),
  getDatabaseEnvironment: dependencies.databaseEnvironment,
}));

vi.mock("@/server/data/database", () => ({
  getDatabaseConnection: () => ({
    database: { transaction: dependencies.transaction },
  }),
}));

import { GET } from "@/app/api/private/usage/route";

const actorId = "00000000-0000-4000-8000-000000000001";
const otherActorId = "00000000-0000-4000-8000-000000000002";
const outsidePilotActorId = "00000000-0000-4000-8000-000000000003";

const available = {
  status: "available",
  displayRevision: "visible-revision",
  display: {
    remainingPercent: "77.00",
    resetAt: "2026-12-01T00:00:00.000Z",
    capacityState: "available",
    notice: null,
  },
};

function request(path = "/api/private/usage", expectedPrincipal?: string) {
  const headers = new Headers();
  if (expectedPrincipal !== undefined) {
    headers.set("X-Emorapy-Expected-Principal", expectedPrincipal);
  }
  return new NextRequest(new URL(path, "http://localhost"), { headers });
}

beforeEach(() => {
  vi.unstubAllEnvs();
  vi.resetAllMocks();
  dependencies.principal.mockResolvedValue({ id: actorId });
  dependencies.read.mockResolvedValue({ status: "unavailable" });
  dependencies.getRuntime.mockReturnValue({ read: dependencies.read });
});

function configureProductionUsageFixture(actors: string | undefined) {
  vi.stubEnv("APP_ENV", "production");
  vi.stubEnv("AUTH_PROVIDER", "clerk");
  vi.stubEnv("DATABASE_TARGET", "production");
  vi.stubEnv("D7_USAGE_DISPLAY_QA_ACTOR_IDS", actors);
  dependencies.databaseEnvironment.mockReturnValue({
    APP_ENV: "production",
    DATABASE_TARGET: "production",
    DATABASE_ACCESS: "runtime",
    DEMO_FIXTURE_NAMESPACE: "d7-unit-fixtures",
  });
}

describe("GET /api/private/usage", () => {
  it("rejects anonymous requests before accessing the runtime", async () => {
    dependencies.principal.mockRejectedValue(
      new ApplicationError("unauthenticated"),
    );

    const response = await GET(request());

    expect(response.status).toBe(401);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(dependencies.getRuntime).not.toHaveBeenCalled();
  });

  it("rejects a stale expected principal before reading usage", async () => {
    const response = await GET(request("/api/private/usage", otherActorId));

    expect(response.status).toBe(401);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(dependencies.read).not.toHaveBeenCalled();
  });

  it("defaults to the private pool and allows the explicitly selected shared pool", async () => {
    dependencies.read.mockResolvedValue(available);

    for (const [path, kind] of [
      ["/api/private/usage", "private"],
      ["/api/private/usage?pool=shared", "shared"],
    ] as const) {
      const response = await GET(request(path, actorId));

      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toBe("private, no-store");
      const payload = await response.json();
      expect(payload.data).toEqual(available);
      expect(payload.data).not.toHaveProperty("actorId");
      expect(dependencies.read).toHaveBeenLastCalledWith(actorId, kind);
    }
  });

  it("rejects invalid, repeated, or identity-bearing query parameters", async () => {
    for (const path of [
      "/api/private/usage?pool=other",
      "/api/private/usage?pool=private&pool=shared",
      `/api/private/usage?pool=private&actorId=${otherActorId}`,
    ]) {
      const response = await GET(request(path));
      expect(response.status).toBe(400);
      expect(response.headers.get("cache-control")).toBe("private, no-store");
    }

    expect(dependencies.read).not.toHaveBeenCalled();
  });

  it("uses unavailable when the default runtime has no trusted entitlement source", async () => {
    const actualRuntime = await vi.importActual<
      typeof import("@/server/usage-metering/account-display-runtime")
    >("@/server/usage-metering/account-display-runtime");
    dependencies.getRuntime.mockReturnValue(
      actualRuntime.getAccountUsageDisplayRuntime(),
    );

    const response = await GET(request());

    expect(response.status).toBe(200);
    expect((await response.json()).data).toEqual({ status: "unavailable" });
  });

  it("keeps the hosted read closed by default and with a malformed pilot scope", async () => {
    const runtime = await vi.importActual<
      typeof import("@/server/usage-metering/account-display-runtime")
    >("@/server/usage-metering/account-display-runtime");
    for (const value of [
      undefined,
      actorId,
      `${actorId},${actorId}`,
      `${actorId},${otherActorId},${outsidePilotActorId}`,
    ]) {
      configureProductionUsageFixture(value);
      dependencies.getRuntime.mockImplementation(
        runtime.getAccountUsageDisplayRuntime,
      );
      const response = await GET(request());
      expect((await response.json()).data).toEqual({ status: "unavailable" });
    }
    expect(dependencies.databaseEnvironment).not.toHaveBeenCalled();
    expect(dependencies.transaction).not.toHaveBeenCalled();
  });

  it("keeps a retired actor allowlist closed without a registered D7 pilot", async () => {
    const runtime = await vi.importActual<
      typeof import("@/server/usage-metering/account-display-runtime")
    >("@/server/usage-metering/account-display-runtime");
    configureProductionUsageFixture(`${actorId},${otherActorId}`);
    dependencies.getRuntime.mockImplementation(
      runtime.getAccountUsageDisplayRuntime,
    );

    expect((await (await GET(request())).json()).data).toEqual({
      status: "unavailable",
    });
    expect(dependencies.transaction).not.toHaveBeenCalled();
  });
});
