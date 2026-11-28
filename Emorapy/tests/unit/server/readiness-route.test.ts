import { beforeEach, describe, expect, it, vi } from "vitest";

const dependencies = vi.hoisted(() => ({
  query: vi.fn(),
  getCoreEnvironment: vi.fn(),
  getDatabaseEnvironment: vi.fn(),
  getModelProcessingProvider: vi.fn(),
  getRuntimeBudgetEnvironment: vi.fn(),
}));

vi.mock("@/server/config/environment", () => ({
  getCoreEnvironment: dependencies.getCoreEnvironment,
}));
vi.mock("@/server/config/database-environment", () => ({
  getDatabaseEnvironment: dependencies.getDatabaseEnvironment,
}));
vi.mock("@/server/config/runtime-budget-environment", () => ({
  getRuntimeBudgetEnvironment: dependencies.getRuntimeBudgetEnvironment,
}));
vi.mock("@/server/runtime/model-runtime", () => ({
  getModelProcessingProvider: dependencies.getModelProcessingProvider,
}));
vi.mock("@/server/data/database", () => ({
  getDatabaseConnection: () => ({ pool: { query: dependencies.query } }),
}));
vi.mock("@/server/observability/content-safe-logger", () => ({
  createContentSafeLogger: () => ({
    info: vi.fn(),
    error: vi.fn(),
  }),
}));

import { GET } from "@/app/api/ready/route";

beforeEach(() => {
  dependencies.query
    .mockReset()
    .mockResolvedValue({ rows: [{ "?column?": 1 }] });
  dependencies.getCoreEnvironment.mockReset().mockReturnValue({
    APP_ENV: "test",
    APP_BASE_URL: "http://127.0.0.1:3107",
    LOG_LEVEL: "warn",
  });
  dependencies.getDatabaseEnvironment.mockReset().mockReturnValue({});
  dependencies.getModelProcessingProvider.mockReset().mockReturnValue("fake");
  dependencies.getRuntimeBudgetEnvironment
    .mockReset()
    .mockReturnValue({ profileId: "disabled" });
});

describe("GET /api/ready", () => {
  it("returns ready only after configuration and database readback", async () => {
    const response = await GET();

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    await expect(response.json()).resolves.toEqual({
      status: "ready",
      environment: "test",
    });
    expect(dependencies.query).toHaveBeenCalledWith({
      text: "select 1",
      query_timeout: 2_000,
    });
    expect(dependencies.getRuntimeBudgetEnvironment).toHaveBeenCalledOnce();
  });

  it("fails closed without exposing the dependency error", async () => {
    dependencies.query.mockRejectedValue(
      new Error("database password must not escape"),
    );

    const response = await GET();

    expect(response.status).toBe(503);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const body = await response.text();
    expect(body).toBe('{"status":"unavailable"}');
    expect(body).not.toContain("password");
  });
});
