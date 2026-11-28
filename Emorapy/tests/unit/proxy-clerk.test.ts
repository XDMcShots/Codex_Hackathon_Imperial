import type { ClerkMiddlewareOptions } from "@clerk/nextjs/server";
import { NextRequest, NextResponse, type NextFetchEvent } from "next/server";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

type ClerkHandler = (
  auth: unknown,
  request: NextRequest,
  event: NextFetchEvent,
) => unknown | Promise<unknown>;

const clerkHarness = vi.hoisted(() => ({
  handler: undefined as ClerkHandler | undefined,
  auth: undefined as unknown,
  request: undefined as NextRequest | undefined,
  options: undefined as ClerkMiddlewareOptions | undefined,
}));

vi.mock("@clerk/nextjs/server", () => ({
  clerkMiddleware: (handler: unknown, options?: ClerkMiddlewareOptions) => {
    clerkHarness.handler = handler as ClerkHandler;
    return async (request: NextRequest, event: NextFetchEvent) => {
      if (!clerkHarness.handler) {
        throw new Error("Clerk handler was not installed.");
      }
      clerkHarness.request = request;
      clerkHarness.options = options;
      const accept = request.headers.get("accept");
      const secFetchDest = request.headers.get("sec-fetch-dest");
      const isDocumentRequest =
        request.method === "GET" &&
        (secFetchDest === "document" ||
          secFetchDest === "iframe" ||
          (!secFetchDest && accept?.startsWith("text/html")));
      if (request.nextUrl.pathname.startsWith("/api") && isDocumentRequest) {
        return NextResponse.redirect(
          new URL("https://clerk.example/v1/client/handshake"),
        );
      }
      return clerkHarness.handler(clerkHarness.auth, request, event);
    };
  },
}));

let proxy: typeof import("@/proxy").proxy;

beforeAll(async () => {
  ({ proxy } = await import("@/proxy"));
});

beforeEach(() => {
  vi.stubEnv("APP_ENV", "hosted_demo");
  vi.stubEnv("AUTH_PROVIDER", "clerk");
  vi.stubEnv("NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY", "pk_test_synthetic");
  vi.stubEnv("CLERK_SECRET_KEY", "sk_test_synthetic");
  vi.stubEnv("CLERK_JUDGE_MAYA_USER_ID", "user_syntheticMaya");
  vi.stubEnv("CLERK_JUDGE_DANIEL_USER_ID", "user_syntheticDaniel");
  clerkHarness.request = undefined;
  clerkHarness.options = undefined;
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

function authenticatedState(isAuthenticated: boolean) {
  const protect = vi.fn().mockResolvedValue({ isAuthenticated });
  const auth = Object.assign(vi.fn().mockResolvedValue({ isAuthenticated }), {
    protect,
  });
  return { auth, protect };
}

async function runProxy(
  pathname: string,
  headers?: HeadersInit,
  init?: Pick<RequestInit, "body" | "method">,
) {
  const request = headers
    ? new NextRequest(`https://emorapy.com${pathname}`, { headers, ...init })
    : new NextRequest(`https://emorapy.com${pathname}`, init);

  return (await proxy(request, {} as NextFetchEvent)) as NextResponse;
}

function configureProductionClerk(baseUrl: string | undefined) {
  vi.stubEnv("APP_ENV", "production");
  vi.stubEnv("APP_BASE_URL", baseUrl);
  vi.stubEnv("LOG_LEVEL", "info");
  vi.stubEnv("NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY", "pk_live_synthetic");
  vi.stubEnv("CLERK_SECRET_KEY", "sk_live_synthetic");
  vi.stubEnv("CLERK_JUDGE_MAYA_USER_ID", undefined);
  vi.stubEnv("CLERK_JUDGE_DANIEL_USER_ID", undefined);
}

describe("Production Clerk authorized parties", () => {
  it("passes only the configured HTTPS origin and preserves signed-out API handling", async () => {
    configureProductionClerk("https://trusted.example.test:8443/entry");
    const { auth } = authenticatedState(false);
    clerkHarness.auth = auth;

    const response = await runProxy("/api/private/threads", {
      host: "untrusted.example.test",
      "x-forwarded-host": "forwarded.example.test",
      origin: "https://another.example.test",
    });

    expect(clerkHarness.options?.authorizedParties).toEqual([
      "https://trusted.example.test:8443",
    ]);
    expect(response.status).toBe(401);
    expect(response.headers.get("content-type")).toBe("application/json");
    expect(auth).toHaveBeenCalledOnce();
  });

  it("keeps sign-in public with a valid origin", async () => {
    configureProductionClerk("https://emorapy.com");
    const { auth, protect } = authenticatedState(false);
    clerkHarness.auth = auth;

    expect((await runProxy("/sign-in")).status).toBe(200);
    expect(clerkHarness.options?.authorizedParties).toEqual([
      "https://emorapy.com",
    ]);
    expect(auth).not.toHaveBeenCalled();
    expect(protect).not.toHaveBeenCalled();
  });

  it.each([
    ["missing", undefined],
    ["malformed", "not a URL"],
    ["non-HTTPS", "http://emorapy.com"],
  ])("fails closed when the configured origin is %s", async (_label, url) => {
    configureProductionClerk(url);
    const { auth } = authenticatedState(true);
    clerkHarness.auth = auth;

    const response = await runProxy("/api/private/threads");
    expect(response.status).toBe(503);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(clerkHarness.request).toBeUndefined();
    expect(auth).not.toHaveBeenCalled();
    expect((await runProxy("/about")).status).toBe(200);
  });

  it("preserves disabled authentication ahead of production origin validation", async () => {
    configureProductionClerk(undefined);
    vi.stubEnv("AUTH_PROVIDER", "disabled");
    const response = await runProxy("/private");
    expect(response.status).toBe(503);
    expect(await response.text()).toContain("Authentication is inactive");
    expect(clerkHarness.request).toBeUndefined();
  });

  it.each(["local", "hosted_demo"])(
    "leaves %s Clerk without a production origin restriction",
    async (profile) => {
      vi.stubEnv("APP_ENV", profile);
      vi.stubEnv("APP_BASE_URL", "http://localhost:3000");
      const { auth } = authenticatedState(true);
      clerkHarness.auth = auth;

      expect((await runProxy("/api/private/threads")).status).toBe(200);
      expect(clerkHarness.options).toBeUndefined();
      expect(auth).toHaveBeenCalledOnce();
    },
  );
});

describe("Clerk API authentication transport", () => {
  it("admits only exact GET/PUT public preference controls without widening API access", async () => {
    const { auth } = authenticatedState(false);
    clerkHarness.auth = auth;
    expect(
      (await runProxy("/api/analytics/public-request-preferences")).status,
    ).toBe(200);
    expect(
      (
        await runProxy("/api/analytics/public-request-preferences", undefined, {
          method: "PUT",
          body: '{"choice":"denied"}',
        })
      ).status,
    ).toBe(200);
    expect(auth).not.toHaveBeenCalled();
    for (const [path, method] of [
      ["/api/analytics/public-request-preferences", "POST"],
      ["/api/analytics/public-request-preferences/nested", "GET"],
      ["/api/analytics/preferences", "GET"],
    ] as const) {
      expect((await runProxy(path, undefined, { method })).status).toBe(401);
    }
  });
  it("observes independent ordinary document requests before route handling without altering responses", async () => {
    for (const [key, value] of Object.entries({
      APP_ENV: "production",
      AUTH_PROVIDER: "clerk",
      ANALYTICS_PAGE_TRAFFIC_V1: "enabled",
      ANALYTICS_PROVIDER: "posthog",
      ANALYTICS_POSTHOG_PROJECT_TOKEN: "phc_synthetic",
      ANALYTICS_PUBLIC_VISITOR_POLICY_PROFILE: "qualified-no-consent",
      ANALYTICS_PUBLIC_VISITOR_POLICY_VERSION: "page-traffic-v1",
    }))
      vi.stubEnv(key, value);
    const fetch = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response(null, { status: 200 }));
    const work: Promise<unknown>[] = [];
    const event = {
      waitUntil: (promise: Promise<unknown>) => work.push(promise),
    } as unknown as NextFetchEvent;
    for (let i = 0; i < 2; i++) {
      const request = new NextRequest(
        "https://emorapy.com/about?never=export",
        {
          headers: {
            accept: "text/html",
            "sec-fetch-dest": "document",
            "user-agent": "Synthetic browser",
          },
        },
      );
      expect((await proxy(request, event))?.status).toBe(200);
    }
    await Promise.all(work);
    expect(fetch).toHaveBeenCalledTimes(2);
    const bodies = fetch.mock.calls.map(([, init]) =>
      JSON.parse(String(init?.body)),
    );
    expect(bodies[0].distinct_id).not.toBe(bodies[1].distinct_id);
    expect(bodies[0].properties).toMatchObject({
      page_category: "about",
      measurement_unit: "document_request",
      collection_version: "page_traffic_v1",
      $process_person_profile: false,
    });
    expect(JSON.stringify(bodies)).not.toMatch(
      /never=|Synthetic browser|user-agent|cookie/,
    );
  });
  it("exempts only GET on the exact public analytics configuration path", async () => {
    const { auth } = authenticatedState(false);
    clerkHarness.auth = auth;

    expect((await runProxy("/api/analytics/public-config")).status).toBe(200);
    expect(auth).not.toHaveBeenCalled();

    expect(
      (
        await runProxy("/api/analytics/public-config", undefined, {
          method: "POST",
        })
      ).status,
    ).toBe(401);
    expect(
      (
        await runProxy("/api/analytics/public-config", undefined, {
          method: "HEAD",
        })
      ).status,
    ).toBe(401);
    expect((await runProxy("/api/analytics/public-config/nested")).status).toBe(
      401,
    );
    expect((await runProxy("/api/analytics/preferences")).status).toBe(401);
    expect(auth).toHaveBeenCalledTimes(4);
  });

  it("[EMO-ANA-CLERK-002] exempts only POST on the exact signature-verified analytics webhook", async () => {
    const { auth } = authenticatedState(false);
    clerkHarness.auth = auth;
    expect(
      (
        await runProxy("/api/webhooks/clerk-analytics", undefined, {
          method: "POST",
          body: "signed-body",
        })
      ).status,
    ).toBe(200);
    expect(auth).not.toHaveBeenCalled();
    expect((await runProxy("/api/webhooks/clerk-analytics")).status).toBe(401);
    expect(
      (
        await runProxy("/api/webhooks/clerk-analytics/other", undefined, {
          method: "POST",
        })
      ).status,
    ).toBe(401);
  });
  it("rejects Production Clerk configuration before invoking the provider", async () => {
    vi.stubEnv("APP_ENV", "production");
    const { auth, protect } = authenticatedState(true);
    clerkHarness.auth = auth;
    clerkHarness.request = undefined;

    const response = await runProxy("/api/private/threads");

    expect(response.status).toBe(503);
    expect(response.headers.get("location")).toBeNull();
    expect(clerkHarness.request).toBeUndefined();
    expect(auth).not.toHaveBeenCalled();
    expect(protect).not.toHaveBeenCalled();
  });

  it.each([
    ["absent Accept", undefined],
    ["wildcard Accept", { accept: "*/*" }],
    ["JSON Accept", { accept: "application/json" }],
    ["browser Accept", { accept: "text/html" }],
  ])(
    "[EMO-SEC-002-API-001] returns JSON 401 for a signed-out API request with %s",
    async (_label, headers) => {
      const { auth } = authenticatedState(false);
      clerkHarness.auth = auth;

      const response = await runProxy("/api/private/threads", headers);

      expect(response.status).toBe(401);
      expect(response.headers.get("content-type")).toBe("application/json");
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(response.headers.get("location")).toBeNull();
      expect(response.headers.get("x-middleware-rewrite")).toBeNull();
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
      expect(auth).toHaveBeenCalledOnce();
    },
  );

  it("[EMO-SEC-002-API-002] admits a signed-in API request without falling back to page protection", async () => {
    const { auth, protect } = authenticatedState(true);
    clerkHarness.auth = auth;

    const response = await runProxy("/api/private/threads", {
      accept: "application/json",
    });

    expect(response.status).toBe(200);
    expect(auth).toHaveBeenCalledOnce();
    expect(protect).not.toHaveBeenCalled();
  });

  it("[EMO-SEC-002-API-003] retains Clerk page protection for non-API navigation", async () => {
    const { auth, protect } = authenticatedState(false);
    clerkHarness.auth = auth;

    const response = await runProxy("/private", { accept: "text/html" });

    expect(response.status).toBe(200);
    expect(auth).not.toHaveBeenCalled();
    expect(protect).toHaveBeenCalledOnce();
  });

  it("[EMO-SEC-002-API-004] keeps provider failure distinct from a signed-out API response", async () => {
    const protect = vi.fn();
    const auth = Object.assign(
      vi.fn().mockRejectedValue(new Error("provider unavailable")),
      { protect },
    );
    clerkHarness.auth = auth;

    const response = await runProxy("/api/private/threads");

    expect(response.status).toBe(503);
    expect(response.headers.get("content-type")).toBe(
      "text/plain; charset=utf-8",
    );
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(protect).not.toHaveBeenCalled();
  });

  it("[EMO-SEC-002-API-008] prevents Clerk document handshakes from preempting API auth", async () => {
    const { auth } = authenticatedState(false);
    clerkHarness.auth = auth;

    await runProxy("/api/private/threads", {
      accept: "text/html",
      "sec-fetch-dest": "document",
    });

    expect(clerkHarness.request?.headers.get("accept")).toBe(
      "application/json",
    );
    expect(clerkHarness.request?.headers.get("sec-fetch-dest")).toBe("empty");
  });

  it("[EMO-SEC-002-API-009] blocks an unauthenticated API mutation before the handler", async () => {
    const { auth } = authenticatedState(false);
    clerkHarness.auth = auth;

    const response = await runProxy(
      "/api/private/threads",
      {
        accept: "application/json",
        "content-type": "application/json",
      },
      { body: "{}", method: "POST" },
    );

    expect(response.status).toBe(401);
    expect(response.headers.get("content-type")).toBe("application/json");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("location")).toBeNull();
    expect(auth).toHaveBeenCalledOnce();
  });

  it("[EMO-SEC-002-API-005] keeps only exact operational paths public", async () => {
    const { auth } = authenticatedState(false);
    clerkHarness.auth = auth;

    const health = await runProxy("/api/health");
    const nestedHealth = await runProxy("/api/health/details");

    expect(health.status).toBe(200);
    expect(nestedHealth.status).toBe(401);
    expect(auth).toHaveBeenCalledOnce();
  });
});
