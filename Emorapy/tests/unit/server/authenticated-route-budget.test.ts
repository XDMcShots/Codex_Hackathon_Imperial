import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const dependencies = vi.hoisted(() => ({
  requireCurrentPrincipal: vi.fn(),
  requireCurrentSession: vi.fn(),
  admitAuthenticatedApiRequest: vi.fn(),
  database: { synthetic: "database" },
  environment: {
    profileId: "standalone_alpha_v1",
    environmentName: "test-alpha",
    hashSecret: "synthetic-runtime-budget-secret-32-characters",
  },
}));

vi.mock("@/server/auth/current-principal", () => ({
  requireCurrentPrincipal: dependencies.requireCurrentPrincipal,
  requireCurrentSession: dependencies.requireCurrentSession,
}));
vi.mock("@/server/auth/session-cookie", () => ({
  sessionCookieName: "emorapy_session",
}));
vi.mock("@/server/config/runtime-budget-environment", () => ({
  getRuntimeBudgetEnvironment: () => dependencies.environment,
}));
vi.mock("@/server/data/database", () => ({
  getDatabaseConnection: () => ({ database: dependencies.database }),
}));
vi.mock("@/server/runtime-budget/api-admission", () => ({
  admitAuthenticatedApiRequest: dependencies.admitAuthenticatedApiRequest,
}));

import {
  authenticatedRoutePrincipal,
  authenticatedRouteSession,
} from "@/server/http/authenticated-route";
import { relationshipRoutePrincipal } from "@/server/http/relationship-route";

const principal = {
  id: "00000000-0000-4000-8000-000000000001",
  displayName: "Synthetic principal",
  avatarKey: "synthetic",
};

function request() {
  return new NextRequest("http://localhost/api/me", {
    headers: { cookie: "emorapy_session=synthetic-session" },
  });
}

beforeEach(() => {
  dependencies.requireCurrentPrincipal.mockReset().mockResolvedValue(principal);
  dependencies.requireCurrentSession.mockReset().mockResolvedValue({
    sessionId: "synthetic-session",
    principal,
  });
  dependencies.admitAuthenticatedApiRequest
    .mockReset()
    .mockResolvedValue(undefined);
});

describe("authenticated route budget admission", () => {
  it("admits the server-resolved principal after authentication", async () => {
    await expect(authenticatedRoutePrincipal(request())).resolves.toBe(
      principal,
    );

    expect(dependencies.requireCurrentPrincipal).toHaveBeenCalledWith(
      "synthetic-session",
    );
    expect(dependencies.admitAuthenticatedApiRequest).toHaveBeenCalledWith({
      database: dependencies.database,
      environment: dependencies.environment,
      actorId: principal.id,
    });
    expect(
      dependencies.requireCurrentPrincipal.mock.invocationCallOrder[0],
    ).toBeLessThan(
      dependencies.admitAuthenticatedApiRequest.mock.invocationCallOrder[0]!,
    );
  });

  it("uses the session principal for one streamed-request admission", async () => {
    await expect(authenticatedRouteSession(request())).resolves.toMatchObject({
      principal,
    });
    expect(dependencies.admitAuthenticatedApiRequest).toHaveBeenCalledOnce();
    expect(dependencies.admitAuthenticatedApiRequest).toHaveBeenCalledWith(
      expect.objectContaining({ actorId: principal.id }),
    );
  });

  it("keeps the relationship helper delegated to authenticated admission", async () => {
    await expect(relationshipRoutePrincipal(request())).resolves.toBe(
      principal,
    );

    expect(dependencies.requireCurrentPrincipal).toHaveBeenCalledOnce();
    expect(dependencies.admitAuthenticatedApiRequest).toHaveBeenCalledOnce();
    expect(dependencies.admitAuthenticatedApiRequest).toHaveBeenCalledWith(
      expect.objectContaining({ actorId: principal.id }),
    );
  });

  it("does not touch a budget before authentication succeeds", async () => {
    dependencies.requireCurrentPrincipal.mockRejectedValue(
      new Error("unauthenticated"),
    );

    await expect(authenticatedRoutePrincipal(request())).rejects.toThrow(
      "unauthenticated",
    );
    expect(dependencies.admitAuthenticatedApiRequest).not.toHaveBeenCalled();
  });
});
