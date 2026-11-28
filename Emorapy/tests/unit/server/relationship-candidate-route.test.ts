import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const dependencies = vi.hoisted(() => ({
  principal: vi.fn(),
  budget: vi.fn(),
  lookup: vi.fn(),
  log: vi.fn(),
  database: { synthetic: true },
  environment: { synthetic: true },
}));

vi.mock("@/server/auth/current-principal", () => ({
  requireCurrentPrincipal: dependencies.principal,
}));
vi.mock("@/server/auth/session-cookie", () => ({
  sessionCookieName: "emorapy_session",
}));
vi.mock("@/server/data/database", () => ({
  getDatabaseConnection: () => ({ database: dependencies.database }),
}));
vi.mock("@/server/config/runtime-budget-environment", () => ({
  getRuntimeBudgetEnvironment: () => dependencies.environment,
}));
vi.mock("@/server/runtime-budget/api-admission", () => ({
  admitAuthenticatedApiRequest: dependencies.budget,
}));
vi.mock("@/server/domain/relationship/relationship-overview", () => ({
  findRelationshipCandidateByCode: dependencies.lookup,
}));
vi.mock(
  "@/server/observability/content-safe-logger",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/server/observability/content-safe-logger")
      >();
    return {
      ...actual,
      createContentSafeLogger: () =>
        actual.createContentSafeLogger({ sink: dependencies.log }),
    };
  },
);

import { GET } from "@/app/api/relationships/candidate/route";
import { ApplicationError } from "@/shared/contracts/application-error";

const principalId = "00000000-0000-4000-8000-000000000001";
const connectionCode = "ABCD2345EFGH";
const candidate = {
  id: "00000000-0000-4000-8000-000000000002",
  displayName: "Synthetic participant",
  avatarKey: "synthetic",
};

function request(query = `connectionCode=${connectionCode}`) {
  return new NextRequest(
    `http://localhost/api/relationships/candidate?${query}`,
    {
      headers: { cookie: "emorapy_session=synthetic-cookie-secret" },
    },
  );
}

beforeEach(() => {
  vi.resetAllMocks();
  dependencies.principal.mockResolvedValue({ id: principalId });
  dependencies.budget.mockResolvedValue(undefined);
  dependencies.lookup.mockResolvedValue(candidate);
});

describe("relationship candidate HTTP boundary", () => {
  it("resolves only after authentication and the authenticated API budget", async () => {
    const response = await GET(request());
    expect(response.status).toBe(200);
    expect((await response.json()).data).toEqual(candidate);
    expect(dependencies.principal).toHaveBeenCalledExactlyOnceWith(
      "synthetic-cookie-secret",
    );
    expect(dependencies.budget).toHaveBeenCalledExactlyOnceWith({
      database: dependencies.database,
      environment: dependencies.environment,
      actorId: principalId,
    });
    expect(dependencies.lookup).toHaveBeenCalledExactlyOnceWith(
      principalId,
      connectionCode,
    );
    expect(dependencies.principal.mock.invocationCallOrder[0]).toBeLessThan(
      dependencies.budget.mock.invocationCallOrder[0]!,
    );
    expect(dependencies.budget.mock.invocationCallOrder[0]).toBeLessThan(
      dependencies.lookup.mock.invocationCallOrder[0]!,
    );
    expect(JSON.stringify(dependencies.log.mock.calls)).not.toContain(
      connectionCode,
    );
  });

  it.each(["", `connectionCode=${connectionCode}&connectionCode=ZYXW8765VUTS`])(
    "rejects absent or repeated query values before lookup: %s",
    async (query) => {
      const response = await GET(request(query));
      expect(response.status).toBe(400);
      expect((await response.json()).error.code).toBe("invalid_request");
      expect(dependencies.lookup).not.toHaveBeenCalled();
      expect(dependencies.budget).toHaveBeenCalledOnce();
    },
  );

  it("returns a neutral no-match response without echoing the code or identity", async () => {
    dependencies.lookup.mockResolvedValue(null);
    const response = await GET(request());
    expect(response.status).toBe(404);
    const body = await response.json();
    expect(body.error).toMatchObject({
      code: "not_found",
      message: "The requested item was not found.",
    });
    const exposed = JSON.stringify([body, dependencies.log.mock.calls]);
    for (const value of [connectionCode, principalId, candidate.id]) {
      expect(exposed).not.toContain(value);
    }
  });

  it("treats one empty value as a no-match lookup rather than a missing query", async () => {
    dependencies.lookup.mockResolvedValue(null);
    const response = await GET(request("connectionCode="));
    expect(response.status).toBe(404);
    expect(dependencies.lookup).toHaveBeenCalledExactlyOnceWith(
      principalId,
      "",
    );
  });

  it("waits for the budget decision before querying any candidate", async () => {
    const admission = Promise.withResolvers<void>();
    const budgetEntered = Promise.withResolvers<void>();
    dependencies.budget.mockImplementation(() => {
      budgetEntered.resolve();
      return admission.promise;
    });
    const response = GET(request());
    await budgetEntered.promise;
    expect(dependencies.lookup).not.toHaveBeenCalled();

    admission.reject(new ApplicationError("rate_limited"));
    expect((await response).status).toBe(429);
    expect(dependencies.lookup).not.toHaveBeenCalled();
  });

  it("denies unauthenticated requests before budget or lookup and disables caching", async () => {
    dependencies.principal.mockRejectedValue(
      new ApplicationError("unauthenticated"),
    );
    const response = await GET(request());
    expect(response.status).toBe(401);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(dependencies.budget).not.toHaveBeenCalled();
    expect(dependencies.lookup).not.toHaveBeenCalled();
  });

  it("returns rate limiting before any candidate lookup", async () => {
    dependencies.budget.mockRejectedValue(new ApplicationError("rate_limited"));
    const response = await GET(request());
    expect(response.status).toBe(429);
    expect((await response.json()).error).toMatchObject({
      code: "rate_limited",
      retryable: true,
    });
    expect(dependencies.lookup).not.toHaveBeenCalled();
  });

  it("does not expose provider or database error content in the response or logs", async () => {
    const secret = "synthetic-private-provider-detail";
    dependencies.lookup.mockRejectedValue(
      new Error(`${secret}: ${connectionCode}`),
    );
    const response = await GET(request());
    expect(response.status).toBe(500);
    const body = await response.json();
    expect(body.error).toMatchObject({
      code: "internal_failure",
      message: "The request could not be completed.",
    });
    const exposed = JSON.stringify([body, dependencies.log.mock.calls]);
    for (const value of [secret, connectionCode, "synthetic-cookie-secret"]) {
      expect(exposed).not.toContain(value);
    }
  });
});
