import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET } from "@/app/api/analytics/public-config/route";
import { disabledAnalyticsPublicConfiguration } from "@/shared/contracts/analytics-public-configuration";
const values = {
  APP_ENV: "production",
  AUTH_PROVIDER: "clerk",
  ANALYTICS_PAGE_TRAFFIC_V1: "enabled",
  ANALYTICS_PROVIDER: "posthog",
  ANALYTICS_POSTHOG_HOST: "https://eu.i.posthog.com",
  ANALYTICS_POSTHOG_PROJECT_TOKEN: "phc_synthetic",
  ANALYTICS_PUBLIC_VISITOR_POLICY_PROFILE: "qualified-no-consent",
  ANALYTICS_PUBLIC_VISITOR_POLICY_VERSION: "page-traffic-v1",
  ANALYTICS_SERVER_REQUESTS_V1: "enabled",
  ANALYTICS_ACCOUNT_ACTIVITY_POLICY_PROFILE: "qualified-no-consent",
  ANALYTICS_ACCOUNT_ACTIVITY_POLICY_VERSION: "legacy-v1",
  ANALYTICS_IDENTITY_SECRET: "synthetic-old-account-secret-of-32-bytes",
  ANALYTICS_IDENTITY_NAMESPACE: "legacy:account",
  ANALYTICS_EXCLUDED_CLERK_SUBJECTS: "qa_old_subject",
};
beforeEach(() => {
  for (const [key, value] of Object.entries(values)) vi.stubEnv(key, value);
});
afterEach(() => vi.unstubAllEnvs());
async function read() {
  const response = await GET();
  return { response, data: (await response.json()).data };
}
describe("[EMO-ANA-PAGE-004][NFR-SEC-001] page-only metadata", () => {
  it("reports country lookup only when both page analytics and its rollout switch are configured", async () => {
    vi.stubEnv("ANALYTICS_COUNTRY_GEOIP_V1", "enabled");
    expect((await read()).data.countryGeoipEnabled).toBe(true);
    vi.stubEnv("ANALYTICS_PAGE_TRAFFIC_V1", "disabled");
    expect((await read()).data.countryGeoipEnabled).not.toBe(true);
  });
  it("reports only page readiness with no account controls even if legacy account settings are populated", async () => {
    const { response, data } = await read();
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(data).toEqual({
      ...disabledAnalyticsPublicConfiguration,
      publicRequestsEnabled: true,
    });
    expect(JSON.stringify(data)).not.toMatch(
      /phc_|legacy|qa_old|posthog.com|namespace|identitySecret/,
    );
  });
  it("keeps legacy settings from enabling either source when the new revision is missing", async () => {
    vi.stubEnv("ANALYTICS_PAGE_TRAFFIC_V1", undefined);
    expect((await read()).data).toEqual(disabledAnalyticsPublicConfiguration);
  });
  it("returns inert non-production metadata regardless of synthetic positive settings", async () => {
    vi.stubEnv("APP_ENV", "test");
    expect((await read()).data).toEqual(disabledAnalyticsPublicConfiguration);
  });
  it("does not borrow a qualified account profile for unqualified pages", async () => {
    vi.stubEnv("ANALYTICS_PUBLIC_VISITOR_POLICY_PROFILE", "unqualified");
    expect((await read()).data).toEqual(disabledAnalyticsPublicConfiguration);
  });
  it("fails closed for invalid provider input and unsupported page consent without exposing it", async () => {
    for (const [key, value] of [
      ["ANALYTICS_POSTHOG_HOST", "https://untrusted.example"],
      ["ANALYTICS_POSTHOG_PROJECT_TOKEN", "bad"],
      ["ANALYTICS_PUBLIC_VISITOR_POLICY_PROFILE", "consent-required"],
    ]) {
      const old = process.env[key!];
      vi.stubEnv(key!, value);
      expect((await read()).data).toEqual(disabledAnalyticsPublicConfiguration);
      vi.stubEnv(key!, old);
    }
  });
  it("uses runtime flag changes rather than freezing the initial positive result", async () => {
    expect((await read()).data.publicRequestsEnabled).toBe(true);
    vi.stubEnv("ANALYTICS_PAGE_TRAFFIC_V1", "disabled");
    expect((await read()).data.publicRequestsEnabled).toBe(false);
  });
});
