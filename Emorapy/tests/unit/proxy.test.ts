import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  isApiRequestPath,
  isPublicClerkPath,
  isPublicHostedPath,
  proxy,
} from "@/proxy";

function hostedEnvironment() {
  vi.stubEnv("APP_ENV", "hosted_demo");
  vi.stubEnv("APP_BASE_URL", "https://emorapy.com");
  vi.stubEnv("LOG_LEVEL", "info");
  vi.stubEnv("JUDGE_ACCESS_USERNAME", "build-week-judge");
  vi.stubEnv("JUDGE_ACCESS_PASSWORD", "a-private-password-with-24-chars");
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("hosted judge access proxy", () => {
  it.each([
    "/start",
    "/sign-in",
    "/sign-up",
    "/local/session",
    "/home",
    "/api/demo/session",
    "/api/session",
    "/api/health/details",
  ])(
    "holds Production path %s even with Basic credentials and an old cookie",
    async (path) => {
      hostedEnvironment();
      vi.stubEnv("APP_ENV", "production");
      vi.stubEnv("AUTH_PROVIDER", "disabled");
      const response = proxy(
        new NextRequest(`https://emorapy.com${path}`, {
          method: path.startsWith("/api/") ? "POST" : "GET",
          headers: {
            authorization: `Basic ${Buffer.from("build-week-judge:a-private-password-with-24-chars").toString("base64")}`,
            cookie: "emorapy_session=old-session",
          },
        }),
      );
      expect(response.status).toBe(503);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(response.headers.get("location")).toBeNull();
      expect(response.headers.get("www-authenticate")).toBeNull();
      expect(await response.text()).toContain("Authentication is inactive");
    },
  );

  it.each([
    "/",
    "/about",
    "/stories/the-bridge",
    "/privacy",
    "/terms",
    "/api/health",
    "/api/ready",
    "/brand-assets/hero-watercolor.webp",
  ])("preserves the public Production path %s", (path) => {
    vi.stubEnv("APP_ENV", "production");
    vi.stubEnv("AUTH_PROVIDER", "disabled");
    expect(proxy(new NextRequest(`https://emorapy.com${path}`)).status).toBe(
      200,
    );
  });
  it("keeps the Brand Homepage, health, and framework assets outside the judge gate", () => {
    expect(isPublicHostedPath("/api/health")).toBe(true);
    expect(isPublicHostedPath("/api/ready")).toBe(true);
    expect(isPublicHostedPath("/api/health/details")).toBe(false);
    expect(isPublicHostedPath("/api/ready/details")).toBe(false);
    expect(isPublicHostedPath("/brand-assets/hero-watercolor.webp")).toBe(true);
    expect(isPublicHostedPath("/_next/static/chunk.js")).toBe(true);
    expect(isPublicHostedPath("/")).toBe(true);
    expect(isPublicHostedPath("/about")).toBe(true);
    expect(isPublicHostedPath("/stories/the-bridge")).toBe(true);
    expect(isPublicHostedPath("/start")).toBe(false);
    expect(isPublicHostedPath("/privacy")).toBe(true);
    expect(isPublicHostedPath("/privacy/private")).toBe(false);
    expect(isPublicHostedPath("/terms")).toBe(true);
    expect(isPublicHostedPath("/terms/private")).toBe(false);
    expect(isPublicHostedPath("/api/terms")).toBe(false);
    expect(isPublicHostedPath("/api/privacy")).toBe(false);
    expect(isPublicHostedPath("/api/cases")).toBe(false);
  });

  it.each([
    "/about/private",
    "/stories",
    "/stories/the-bridge/export",
    "/stories/the-bridge/private",
    "/stories/another-story",
    "/api/stories/the-bridge",
  ])("keeps unregistered story path %s behind the existing gate", (path) => {
    expect(isPublicHostedPath(path)).toBe(false);
    expect(isPublicClerkPath(path)).toBe(false);
    vi.stubEnv("APP_ENV", "production");
    vi.stubEnv("AUTH_PROVIDER", "disabled");
    expect(proxy(new NextRequest(`https://emorapy.com${path}`)).status).toBe(
      503,
    );
  });

  it("selects API transport by path rather than Accept", () => {
    expect(isApiRequestPath("/api")).toBe(true);
    expect(isApiRequestPath("/api/private/threads")).toBe(true);
    expect(isApiRequestPath("/apiary")).toBe(false);
    expect(isApiRequestPath("/home")).toBe(false);
  });

  it("admits the product entry only through the Clerk public boundary", () => {
    expect(isPublicClerkPath("/")).toBe(true);
    expect(isPublicClerkPath("/start")).toBe(true);
    expect(isPublicClerkPath("/terms")).toBe(true);
    expect(isPublicClerkPath("/terms/private")).toBe(false);
    expect(isPublicClerkPath("/start/extra")).toBe(false);
    expect(isPublicClerkPath("/home")).toBe(false);
    expect(isPublicClerkPath("/private")).toBe(false);
  });

  it("challenges unauthenticated hosted-demo traffic", () => {
    hostedEnvironment();

    const response = proxy(new NextRequest("https://emorapy.com/start"));

    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toContain(
      "EMORAPY Judge Demo",
    );
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it("fails closed when hosted credentials are incomplete", () => {
    hostedEnvironment();
    vi.stubEnv("JUDGE_ACCESS_PASSWORD", "");

    const response = proxy(new NextRequest("https://emorapy.com/start"));

    expect(response.status).toBe(503);
    expect(response.headers.get("www-authenticate")).toBeNull();
  });

  it.each([
    ["missing Basic credentials", undefined],
    ["invalid Basic credentials", "Basic bmFkOmNyZWRz"],
  ])(
    "[EMO-SEC-002-API-006] returns the API JSON authentication contract for %s",
    async (_label, authorization) => {
      hostedEnvironment();

      const response = proxy(
        new NextRequest("https://emorapy.com/api/private/threads", {
          headers: {
            accept: "text/html",
            ...(authorization ? { authorization } : {}),
          },
        }),
      );

      expect(response.status).toBe(401);
      expect(response.headers.get("content-type")).toBe("application/json");
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(response.headers.get("location")).toBeNull();
      expect(response.headers.get("www-authenticate")).toBeNull();
      expect(await response.json()).toMatchObject({
        error: {
          code: "unauthenticated",
          message: "Sign in to continue.",
          retryable: false,
          recoveryContractVersion: "provider_recovery.v1",
          recoveryScope: "application",
          recoveryDisposition: "none",
          mayCauseAdditionalProviderExposure: false,
        },
      });
    },
  );

  it("allows an exact hosted credential and the public health route", () => {
    hostedEnvironment();
    const authorization = `Basic ${Buffer.from(
      "build-week-judge:a-private-password-with-24-chars",
      "utf8",
    ).toString("base64")}`;

    const authorized = proxy(
      new NextRequest("https://emorapy.com/start", {
        headers: { authorization },
      }),
    );
    const homepage = proxy(new NextRequest("https://emorapy.com/"));
    const health = proxy(new NextRequest("https://emorapy.com/api/health"));
    const readiness = proxy(new NextRequest("https://emorapy.com/api/ready"));

    expect(authorized.status).toBe(200);
    expect(homepage.status).toBe(200);
    expect(health.status).toBe(200);
    expect(readiness.status).toBe(200);
  });
});
