import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const dependencies = vi.hoisted(() => ({
  auth: vi.fn(),
  currentUser: vi.fn(),
  authEnvironment: vi.fn(),
  databaseEnvironment: vi.fn(),
  databaseConnection: vi.fn(),
  clerkService: vi.fn(),
  resolveExisting: vi.fn(),
  provision: vi.fn(),
  demoEnvironment: vi.fn(),
  demoService: vi.fn(),
  verifySessionReference: vi.fn(),
}));

vi.mock("@clerk/nextjs/server", () => ({
  auth: dependencies.auth,
  currentUser: dependencies.currentUser,
}));
vi.mock("@/server/config/auth-environment", () => ({
  getAuthEnvironment: dependencies.authEnvironment,
}));
vi.mock("@/server/config/database-environment", () => ({
  getDatabaseEnvironment: dependencies.databaseEnvironment,
}));
vi.mock("@/server/data/database", () => ({
  getDatabaseConnection: dependencies.databaseConnection,
}));
vi.mock("@/server/auth/clerk-principal-service", () => ({
  createClerkPrincipalService: dependencies.clerkService,
}));
vi.mock("@/server/config/demo-session-environment", () => ({
  getDemoSessionEnvironment: dependencies.demoEnvironment,
}));
vi.mock("@/server/auth/demo-session-service", () => ({
  createDemoSessionService: dependencies.demoService,
}));
vi.mock("@/server/auth/session-cookie", () => ({
  verifySessionReference: dependencies.verifySessionReference,
}));

import { resolveCurrentSession } from "@/server/auth/current-principal";
import type { CurrentPrincipal } from "@/server/auth/current-principal-contract";

const now = Date.parse("2026-09-20T12:00:00Z");
const expirySeconds = now / 1000 + 60;
const principal: CurrentPrincipal = {
  id: "00000000-0000-4000-8000-000000000201",
  displayName: "Synthetic participant",
  avatarKey: "synthetic",
  fictional: false,
  authProvider: "clerk",
  connectionCode: null,
  sessionExpiresAt: null,
  availableActions: ["sign_out"],
};

function verifiedAuth() {
  return {
    userId: "user_synthetic",
    sessionId: "sess_synthetic",
    sessionClaims: { exp: expirySeconds },
  };
}

function expectNoDemoFallback() {
  expect(dependencies.demoEnvironment).not.toHaveBeenCalled();
  expect(dependencies.demoService).not.toHaveBeenCalled();
  expect(dependencies.verifySessionReference).not.toHaveBeenCalled();
}

function expectNoPrincipalAccess() {
  expect(dependencies.databaseEnvironment).not.toHaveBeenCalled();
  expect(dependencies.databaseConnection).not.toHaveBeenCalled();
  expect(dependencies.clerkService).not.toHaveBeenCalled();
  expect(dependencies.resolveExisting).not.toHaveBeenCalled();
  expect(dependencies.currentUser).not.toHaveBeenCalled();
  expect(dependencies.provision).not.toHaveBeenCalled();
  expectNoDemoFallback();
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.spyOn(Date, "now").mockReturnValue(now);
  dependencies.authEnvironment.mockReturnValue({
    provider: "clerk",
    principalMode: "production",
    mayaUserId: null,
    danielUserId: null,
  });
  dependencies.auth.mockResolvedValue(verifiedAuth());
  dependencies.databaseEnvironment.mockReturnValue({
    DEMO_FIXTURE_NAMESPACE: "synthetic-session-expiry",
  });
  dependencies.databaseConnection.mockReturnValue({ database: {} });
  dependencies.clerkService.mockReturnValue({
    resolveExisting: dependencies.resolveExisting,
    provision: dependencies.provision,
  });
  dependencies.resolveExisting.mockResolvedValue(principal);
  dependencies.provision.mockResolvedValue(principal);
  dependencies.currentUser.mockResolvedValue({
    firstName: "Synthetic",
    lastName: "participant",
    username: null,
  });
});

afterEach(() => vi.restoreAllMocks());

describe("Clerk request-token expiry capture", () => {
  it("binds the existing principal and session to the verified expiry in milliseconds", async () => {
    const session = await resolveCurrentSession("untrusted-demo-cookie");

    expect(session).toEqual({
      sessionId: "sess_synthetic",
      principal,
      authenticationExpiresAt: now + 60_000,
    });
    expect(session?.principal).toBe(principal);
    expect(principal.sessionExpiresAt).toBeNull();
    expect(dependencies.resolveExisting).toHaveBeenCalledExactlyOnceWith(
      "user_synthetic",
    );
    expect(dependencies.currentUser).not.toHaveBeenCalled();
    expect(dependencies.provision).not.toHaveBeenCalled();
    expectNoDemoFallback();
  });

  it("does not extend an old session when the SDK object changes or a fresh request has a newer token", async () => {
    const sdkAuth = verifiedAuth();
    dependencies.auth.mockResolvedValue(sdkAuth);
    const original = await resolveCurrentSession(undefined);

    sdkAuth.sessionClaims.exp += 120;
    sdkAuth.sessionId = "sess_replacement";
    const replacement = await resolveCurrentSession(undefined);

    expect(original).toEqual({
      sessionId: "sess_synthetic",
      principal,
      authenticationExpiresAt: now + 60_000,
    });
    expect(replacement).toEqual({
      sessionId: "sess_replacement",
      principal,
      authenticationExpiresAt: now + 180_000,
    });
    expectNoDemoFallback();
  });

  it.each([
    ["missing claims", undefined],
    ["null claims", null],
    ["missing expiry", {}],
    ["string expiry", { exp: String(expirySeconds) }],
    ["NaN expiry", { exp: Number.NaN }],
    ["infinite expiry", { exp: Number.POSITIVE_INFINITY }],
    ["negative expiry", { exp: -1 }],
    ["expired token", { exp: now / 1000 - 1 }],
    ["expiry at the current instant", { exp: now / 1000 }],
    ["unsafe expiry", { exp: Number.MAX_SAFE_INTEGER }],
    ["non-integral millisecond expiry", { exp: expirySeconds + 0.0001 }],
  ])(
    "denies %s before any principal lookup or provisioning",
    async (_name, sessionClaims) => {
      dependencies.auth.mockResolvedValue({ ...verifiedAuth(), sessionClaims });

      await expect(
        resolveCurrentSession("untrusted-demo-cookie"),
      ).resolves.toBeNull();
      expectNoPrincipalAccess();
    },
  );

  it("preserves the same captured deadline when a validated subject needs normal provisioning", async () => {
    dependencies.resolveExisting.mockResolvedValue(null);

    await expect(resolveCurrentSession(undefined)).resolves.toEqual({
      sessionId: "sess_synthetic",
      principal,
      authenticationExpiresAt: now + 60_000,
    });
    expect(dependencies.currentUser).toHaveBeenCalledOnce();
    expect(dependencies.provision).toHaveBeenCalledExactlyOnceWith(
      "user_synthetic",
      "Synthetic participant",
    );
    expectNoDemoFallback();
  });

  it("does not fall back to a demo identity when the Clerk SDK fails", async () => {
    dependencies.auth.mockRejectedValue(new Error("Synthetic auth failure"));

    await expect(
      resolveCurrentSession("untrusted-demo-cookie"),
    ).rejects.toThrow("Synthetic auth failure");
    expectNoPrincipalAccess();
  });
});
