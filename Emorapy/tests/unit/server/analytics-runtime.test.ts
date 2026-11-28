import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const deps = vi.hoisted(() => ({
  after: vi.fn(),
  record: vi.fn(),
  created: vi.fn(),
  send: vi.fn(),
  actorRead: vi.fn(),
}));
vi.mock("next/server", () => ({ after: deps.after }));
vi.mock("@/server/analytics/account-analytics-recorder", () => ({
  createAccountAnalyticsRecorder: () => ({
    record: deps.record,
    recordClerkCreated: deps.created,
  }),
}));
vi.mock("@/server/analytics/posthog-transport", () => ({
  createPostHogCaptureTransport: () => ({ send: deps.send }),
}));
import {
  isAccountAnalyticsConfigured,
  scheduleAccountAnalytics,
  scheduleClerkAccountCreated,
  scheduleProductAnalyticsFailure,
  scheduleServerProductPageAnalytics,
} from "@/server/analytics/analytics-runtime";
import { ApplicationError } from "@/shared/contracts/application-error";
const observation = {
  principalId: "fictional-owner",
  event: "human_message_saved" as const,
  properties: { surface: "private" },
  sourceKey: "operation-a",
  sourceOutcome: "committed" as const,
  occurredAt: "2026-10-23T00:00:00.000Z",
};
function headers(cookie?: string) {
  const h = new Headers({ "sec-fetch-dest": "document", accept: "text/html" });
  if (cookie) h.set("cookie", cookie);
  return h;
}
describe("[EMO-ANA-PAGE-002][EMO-ANA-PAGE-003] page-only runtime", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    deps.send.mockResolvedValue({ status: "sent" });
    for (const [key, value] of Object.entries({
      APP_ENV: "production",
      AUTH_PROVIDER: "clerk",
      ANALYTICS_PROVIDER: "posthog",
      ANALYTICS_POSTHOG_PROJECT_TOKEN: "phc_fixture",
      ANALYTICS_PUBLIC_VISITOR_POLICY_PROFILE: "qualified-no-consent",
      ANALYTICS_PUBLIC_VISITOR_POLICY_VERSION: "page-traffic-v1",
      ANALYTICS_ACCOUNT_ACTIVITY_POLICY_PROFILE: "qualified-no-consent",
      ANALYTICS_ACCOUNT_ACTIVITY_POLICY_VERSION: "a.v1",
      ANALYTICS_IDENTITY_SECRET: "fixture-only-analytics-32-byte-secret",
      ANALYTICS_IDENTITY_NAMESPACE: "test",
      ANALYTICS_EXCLUDED_CLERK_SUBJECTS: "user_internal",
      ANALYTICS_SERVER_REQUESTS_V1: "enabled",
      ANALYTICS_PAGE_TRAFFIC_V1: "enabled",
    }))
      vi.stubEnv(key, value);
  });
  afterEach(() => vi.unstubAllEnvs());
  it("passes only validated IP across the authorized response boundary when country lookup is enabled", async () => {
    vi.stubEnv("ANALYTICS_COUNTRY_GEOIP_V1", "enabled");
    const h = headers("private-session=never-export");
    h.set("x-real-ip", "8.8.8.8");
    h.set("x-forwarded-for", "1.1.1.1");
    scheduleServerProductPageAnalytics({
      pageCategory: "conversation_index",
      headers: h,
    });
    h.set("x-real-ip", "9.9.9.9");
    await deps.after.mock.calls[0]![0]();
    expect(deps.send).toHaveBeenCalledWith(
      expect.objectContaining({
        properties: {
          pageCategory: "conversation_index",
          collectionVersion: "page_traffic_v1",
        },
      }),
      { countryGeoipIp: "8.8.8.8" },
    );
    expect(JSON.stringify(deps.send.mock.calls[0]![0])).not.toMatch(
      /8\.8\.8\.8|never-export|1\.1\.1\.1/,
    );
  });
  it("never schedules account, signup or business failure under valid legacy settings", () => {
    expect(isAccountAnalyticsConfigured()).toBe(false);
    scheduleAccountAnalytics(observation);
    scheduleClerkAccountCreated(
      "fictional-subject",
      "2026-10-23T00:00:00.000Z",
    );
    scheduleProductAnalyticsFailure({
      principalId: "owner",
      operation: "private_message_save",
      surface: "private",
      sourceKey: "request",
      capabilityState: "available",
      error: new ApplicationError("conflict"),
    });
    expect(deps.after).not.toHaveBeenCalled();
    expect(deps.record).not.toHaveBeenCalled();
    expect(deps.created).not.toHaveBeenCalled();
    expect(deps.send).not.toHaveBeenCalled();
  });
  it("schedules protected page counts with no principal payload or account recorder", async () => {
    scheduleServerProductPageAnalytics({
      pageCategory: "home",
      headers: headers(),
    });
    expect(deps.after).toHaveBeenCalledOnce();
    expect(deps.send).not.toHaveBeenCalled();
    await deps.after.mock.calls[0]![0]();
    expect(deps.send).toHaveBeenCalledWith(
      expect.objectContaining({
        event: "page_request_observed",
        distinctId: expect.stringMatching(/^pa_request_v1_/),
        properties: {
          pageCategory: "home",
          collectionVersion: "page_traffic_v1",
        },
      }),
    );
    expect(deps.record).not.toHaveBeenCalled();
    expect(deps.created).not.toHaveBeenCalled();
    expect(JSON.stringify(deps.send.mock.calls)).not.toMatch(
      /principalId|fictional-owner|pa_account/,
    );
  });
  it("suppresses refused/speculative pages and the disabled revision before post-response work", () => {
    scheduleServerProductPageAnalytics({
      pageCategory: "home",
      headers: headers("emorapy.public-request-analytics.v1=denied"),
    });
    const prefetch = headers();
    prefetch.set("purpose", "prefetch");
    scheduleServerProductPageAnalytics({
      pageCategory: "home",
      headers: prefetch,
    });
    vi.stubEnv("ANALYTICS_PAGE_TRAFFIC_V1", undefined);
    scheduleServerProductPageAnalytics({
      pageCategory: "conversation_index",
      headers: headers(),
    });
    expect(deps.after).not.toHaveBeenCalled();
  });
  it("isolates response scheduling and provider failure", async () => {
    deps.after.mockImplementationOnce(() => {
      throw new Error("closed response");
    });
    expect(() =>
      scheduleServerProductPageAnalytics({
        pageCategory: "home",
        headers: headers(),
      }),
    ).not.toThrow();
    deps.send.mockRejectedValueOnce(new Error("mocked transport"));
    scheduleServerProductPageAnalytics({
      pageCategory: "conversation_index",
      headers: headers(),
    });
    await expect(deps.after.mock.calls.at(-1)![0]()).resolves.toBeUndefined();
  });
});
