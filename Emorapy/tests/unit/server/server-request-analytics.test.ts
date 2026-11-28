import { describe, expect, it, vi } from "vitest";
import {
  isPublicRequestAnalyticsConfigured,
  recordPublicDocumentRequest,
} from "@/server/analytics/server-request-analytics";
import type { ProductAnalyticsEvent } from "@/shared/contracts/product-analytics";

const source = {
  APP_ENV: "production",
  AUTH_PROVIDER: "clerk",
  ANALYTICS_PAGE_TRAFFIC_V1: "enabled",
  ANALYTICS_PROVIDER: "posthog",
  ANALYTICS_POSTHOG_PROJECT_TOKEN: "phc_synthetic",
  ANALYTICS_PUBLIC_VISITOR_POLICY_PROFILE: "qualified-no-consent",
  ANALYTICS_PUBLIC_VISITOR_POLICY_VERSION: "page-traffic-v1",
};
function request(path = "/", cookie?: string) {
  const headers = new Headers({
    "sec-fetch-dest": "document",
    accept: "text/html",
    "user-agent": "Synthetic ordinary browser",
  });
  if (cookie) headers.set("cookie", cookie);
  return {
    method: "GET",
    url: `https://emorapy.com${path}?private=never-export`,
    headers,
  };
}
describe("[EMO-ANA-PAGE-001][EMO-ANA-PAGE-003] page-only request admission", () => {
  it("requires the new revision and never falls back to the old request flag", () => {
    expect(isPublicRequestAnalyticsConfigured(source)).toBe(true);
    for (const override of [
      {
        ANALYTICS_PAGE_TRAFFIC_V1: undefined,
        ANALYTICS_SERVER_REQUESTS_V1: "enabled",
      },
      { ANALYTICS_PAGE_TRAFFIC_V1: "disabled" },
      { ANALYTICS_PUBLIC_VISITOR_POLICY_VERSION: "legacy-public-v1" },
      { APP_ENV: "test" },
      { AUTH_PROVIDER: "demo" },
      { ANALYTICS_PUBLIC_VISITOR_POLICY_PROFILE: "consent-required" },
      { ANALYTICS_PROVIDER: "disabled" },
    ])
      expect(
        isPublicRequestAnalyticsConfigured({ ...source, ...override }),
      ).toBe(false);
  });
  it("emits a new request key and UTC-minute time without client or actor metadata", async () => {
    const send = vi.fn(async (event: ProductAnalyticsEvent) => {
      void event;
      return { status: "sent" as const };
    });
    const options = {
      source,
      send,
      now: () => new Date("2026-10-23T12:34:56.789Z"),
    };
    await recordPublicDocumentRequest(request(), options);
    await recordPublicDocumentRequest(request(), options);
    expect(send).toHaveBeenCalledTimes(2);
    const first = send.mock.calls[0]![0],
      second = send.mock.calls[1]![0];
    expect(first).toMatchObject({
      event: "page_request_observed",
      occurredAt: "2026-10-23T12:34:00.000Z",
      properties: {
        pageCategory: "brand_home",
        collectionVersion: "page_traffic_v1",
      },
    });
    expect(first.distinctId).toMatch(/^pa_request_v1_/);
    expect(second.distinctId).not.toBe(first.distinctId);
    expect(JSON.stringify(first)).not.toMatch(
      /private=|user-agent|cookie|Synthetic ordinary|pa_account|principal/,
    );
  });
  it("never reads legacy account settings while admitting a page", async () => {
    const guarded = new Proxy(source, {
      get(target, property, receiver) {
        if (/ACCOUNT_ACTIVITY|IDENTITY_|EXCLUDED_CLERK/.test(String(property)))
          throw new Error("Account settings must not be read");
        return Reflect.get(target, property, receiver);
      },
    });
    const send = vi.fn(async (event: ProductAnalyticsEvent) => {
      void event;
      return { status: "sent" as const };
    });
    await recordPublicDocumentRequest(request(), { source: guarded, send });
    expect(send).toHaveBeenCalledOnce();
  });
  it("leaves protected routes to the post-auth boundary and excludes private/dynamic routes", async () => {
    const send = vi.fn(async (event: ProductAnalyticsEvent) => {
      void event;
      return { status: "sent" as const };
    });
    for (const path of [
      "/home",
      "/chats",
      "/private",
      "/room/private-id",
      "/privacy",
      "/terms",
    ])
      await recordPublicDocumentRequest(request(path), { source, send });
    expect(send).not.toHaveBeenCalled();
  });
  it("suppresses refusal, malformed choice, prefetch and wrong entropy before delivery", async () => {
    const send = vi.fn(async (event: ProductAnalyticsEvent) => {
      void event;
      return { status: "sent" as const };
    });
    for (const cookie of [
      "emorapy.public-request-analytics.v1=denied",
      "emorapy.public-request-analytics.v1=invalid",
      "emorapy.public-request-analytics.v1=allowed; emorapy.public-request-analytics.v1=denied",
    ])
      await recordPublicDocumentRequest(request("/", cookie), { source, send });
    const prefetch = request();
    prefetch.headers.set("purpose", "prefetch");
    await recordPublicDocumentRequest(prefetch, { source, send });
    await recordPublicDocumentRequest(request(), {
      source,
      send,
      entropy: () => new Uint8Array(1),
    });
    expect(send).not.toHaveBeenCalled();
  });
  it("isolates transport failure from page work", async () => {
    const send = vi.fn(async () => {
      throw new Error("synthetic provider failure");
    });
    await expect(
      recordPublicDocumentRequest(request(), { source, send }),
    ).resolves.toEqual({ status: "not_sent" });
    expect(send).toHaveBeenCalledOnce();
  });
});
