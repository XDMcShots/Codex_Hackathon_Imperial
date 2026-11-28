import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  database: vi.fn(),
  clerkAuth: vi.fn(),
  clerkUser: vi.fn(),
}));
vi.mock("@/server/data/database", () => ({
  getDatabaseConnection: mocks.database,
}));
vi.mock("@clerk/nextjs/server", () => ({
  auth: mocks.clerkAuth,
  currentUser: mocks.clerkUser,
}));

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("disabled authentication at direct server entry points", () => {
  it.each(["local", "production"])(
    "%s resolves no principal and admits no demo session operation",
    async (APP_ENV) => {
      vi.resetModules();
      vi.clearAllMocks();
      vi.stubEnv("APP_ENV", APP_ENV);
      vi.stubEnv("AUTH_PROVIDER", "disabled");
      vi.stubEnv("APP_BASE_URL", "https://emorapy.com");
      vi.stubEnv("LOG_LEVEL", "error");
      vi.stubEnv(
        "DATABASE_URL",
        "postgresql://emorapy:synthetic-value@127.0.0.1:54329/emorapy_local",
      );
      vi.stubEnv("DEMO_FIXTURE_NAMESPACE", "env002-hold");
      vi.stubEnv(
        "SESSION_SIGNING_SECRET",
        "synthetic-env002-session-secret-32-characters",
      );
      vi.spyOn(process.stdout, "write").mockReturnValue(true);
      const { signSessionReference } =
        await import("@/server/auth/session-cookie");
      const cookie = signSessionReference(
        "00000000-0000-4000-8000-000000000201",
        APP_ENV,
        process.env.SESSION_SIGNING_SECRET!,
      );
      const principal = await import("@/server/auth/current-principal");
      expect(await principal.resolveCurrentSession(cookie)).toBeNull();
      await expect(
        principal.requireCurrentSession(cookie),
      ).rejects.toMatchObject({ code: "unauthenticated" });
      const { POST } = await import("@/app/api/demo/session/route");
      const { DELETE } = await import("@/app/api/session/route");
      const post = await POST(
        new NextRequest("https://emorapy.com/api/demo/session", {
          method: "POST",
          body: JSON.stringify({ fictionalPrincipalKey: "maya" }),
          headers: { "content-type": "application/json" },
        }),
      );
      const remove = await DELETE(
        new NextRequest("https://emorapy.com/api/session", {
          method: "DELETE",
          headers: { cookie: `emorapy_session=${cookie}` },
        }),
      );
      expect(post.status).toBe(404);
      expect(remove.status).toBe(404);
      if (APP_ENV === "production") {
        const health = await import("@/app/api/health/route");
        const ready = await import("@/app/api/ready/route");
        const liveness = await health.GET();
        const readiness = await ready.GET();
        expect(liveness.status).toBe(200);
        expect(readiness.status).toBe(503);
        expect(await readiness.json()).toEqual({ status: "unavailable" });
      }
      expect(mocks.database).not.toHaveBeenCalled();
      expect(mocks.clerkAuth).not.toHaveBeenCalled();
      expect(mocks.clerkUser).not.toHaveBeenCalled();
    },
  );
});
