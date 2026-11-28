import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const deps = vi.hoisted(() => ({
  principal: vi.fn(),
  runtime: vi.fn(),
  read: vi.fn(),
  write: vi.fn(),
  ready: vi.fn(),
  schedule: vi.fn(),
}));
vi.mock("@/server/http/authenticated-route", () => ({
  authenticatedRoutePrincipal: deps.principal,
}));
vi.mock("@/server/analytics/analytics-runtime", () => ({
  getAnalyticsPreferenceRuntime: deps.runtime,
  isAccountAnalyticsConfigured: deps.ready,
  scheduleAccountAnalytics: deps.schedule,
}));
import { GET, PUT } from "@/app/api/analytics/preferences/route";
import { POST } from "@/app/api/analytics/entry/route";
function req(path: string, body?: unknown, origin = "https://emorapy.com") {
  return new NextRequest(`https://emorapy.com/api/analytics/${path}`, {
    method: body === undefined ? "GET" : path === "entry" ? "POST" : "PUT",
    headers: { origin, "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}
const choice = { choice: "unset", policyVersion: null, updatedAt: null };
afterEach(() => vi.unstubAllEnvs());
function polluteLegacyAnalyticsConfiguration() {
  vi.stubEnv("ANALYTICS_PROVIDER", "posthog");
  vi.stubEnv("ANALYTICS_POSTHOG_HOST", "https://eu.i.posthog.com");
  vi.stubEnv("ANALYTICS_POSTHOG_PROJECT_TOKEN", "phc_test-only");
  vi.stubEnv(
    "ANALYTICS_ACCOUNT_ACTIVITY_POLICY_PROFILE",
    "qualified-no-consent",
  );
  vi.stubEnv("ANALYTICS_ACCOUNT_ACTIVITY_POLICY_VERSION", "legacy.v1");
  vi.stubEnv("ANALYTICS_IDENTITY_SECRET", "x".repeat(32));
  vi.stubEnv("ANALYTICS_IDENTITY_NAMESPACE", "legacy");
}

function expectNoPreferenceWork() {
  expect(deps.principal).not.toHaveBeenCalled();
  expect(deps.runtime).not.toHaveBeenCalled();
  expect(deps.read).not.toHaveBeenCalled();
  expect(deps.write).not.toHaveBeenCalled();
  expect(deps.ready).not.toHaveBeenCalled();
  expect(deps.schedule).not.toHaveBeenCalled();
}

describe("[EMO-ANA-DECOUPLE-001] dormant analytics preference routes", () => {
  beforeEach(() => {
    vi.stubEnv("APP_BASE_URL", "https://emorapy.com");
    vi.clearAllMocks();
    deps.principal.mockResolvedValue({ id: "current-owner" });
    deps.runtime.mockReturnValue({
      readChoice: deps.read,
      setChoice: deps.write,
    });
    deps.read.mockResolvedValue(choice);
    deps.write.mockResolvedValue({
      ...choice,
      choice: "denied",
      policyVersion: "a.v1",
    });
    deps.ready.mockReturnValue(true);
  });

  it("returns no-store 404 for GET before identity or preference access", async () => {
    polluteLegacyAnalyticsConfiguration();

    const response = await GET(req("preferences"));

    expect(response.status).toBe(404);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expectNoPreferenceWork();
  });

  it("returns no-store 404 for malformed and cross-origin PUT without reading the body", async () => {
    polluteLegacyAnalyticsConfiguration();
    const requests = [
      new NextRequest("https://emorapy.com/api/analytics/preferences", {
        method: "PUT",
        headers: {
          origin: "https://emorapy.com",
          "content-type": "application/json",
        },
        body: "{",
      }),
      new NextRequest("https://emorapy.com/api/analytics/preferences", {
        method: "PUT",
        headers: {
          origin: "https://foreign.invalid",
          "content-type": "application/json",
        },
        body: JSON.stringify({ choice: "granted", policyVersion: "legacy.v1" }),
      }),
    ];

    for (const request of requests) {
      const response = await PUT(request);

      expect(response.status).toBe(404);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(request.bodyUsed).toBe(false);
    }
    expectNoPreferenceWork();
  });
  it("retires the legacy entry beacon without reading identity or scheduling an event", async () => {
    const body = {
      pageCategory: "home",
      observationId: "00000000-0000-4000-8000-000000000001",
    };
    expect((await POST(req("entry", body))).status).toBe(204);
    expect(deps.principal).not.toHaveBeenCalled();
    expect(deps.schedule).not.toHaveBeenCalled();
    expect(
      (await POST(req("entry", { ...body, url: "/private/secret" }))).status,
    ).toBe(204);
    expect(
      (await POST(req("entry", { ...body, pageCategory: "private" }))).status,
    ).toBe(204);
    expect(deps.schedule).not.toHaveBeenCalled();
  });
  it("does no optional work when entry collection is disabled", async () => {
    deps.ready.mockReturnValue(false);
    expect((await POST(req("entry", {}))).status).toBe(204);
    expect(deps.principal).not.toHaveBeenCalled();
    expect(deps.schedule).not.toHaveBeenCalled();
  });
});
