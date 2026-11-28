import { afterEach, describe, expect, it, vi } from "vitest";
import { recordPublicDocumentRequest } from "@/server/analytics/server-request-analytics";

const source = {
  APP_ENV: "production",
  AUTH_PROVIDER: "clerk",
  ANALYTICS_PAGE_TRAFFIC_V1: "enabled",
  ANALYTICS_PROVIDER: "posthog",
  ANALYTICS_POSTHOG_PROJECT_TOKEN: "phc_synthetic",
  ANALYTICS_PUBLIC_VISITOR_POLICY_PROFILE: "qualified-no-consent",
  ANALYTICS_PUBLIC_VISITOR_POLICY_VERSION: "page-traffic-v1",
  ANALYTICS_COUNTRY_GEOIP_V1: "enabled",
};
function request(ip = "8.8.8.8", choice?: string) {
  const headers = new Headers({
    "sec-fetch-dest": "document",
    accept: "text/html",
    "x-real-ip": ip,
    "x-forwarded-for": "1.1.1.1",
    "cf-ipcountry": "ZZ",
    cookie: `private-session=never-export${choice ? `; emorapy.public-request-analytics.v1=${choice}` : ""}`,
  });
  return {
    method: "GET",
    url: "https://emorapy.com/?secret=never-export",
    headers,
  };
}
function capture() {
  const fetcher = vi.fn<typeof fetch>(
    async () => new Response(null, { status: 202 }),
  );
  vi.stubGlobal("fetch", fetcher);
  return {
    fetcher,
    wire: () => JSON.parse(String(fetcher.mock.calls[0]?.[1]?.body)),
  };
}
afterEach(() => vi.unstubAllGlobals());

describe("country-only GeoIP transport admission", () => {
  it.each(["8.8.8.8", "2606:4700:4700::1111"])(
    "passes only a valid ingress IP to the country-only pipeline: %s",
    async (ip) => {
      const { wire } = capture();
      await expect(
        recordPublicDocumentRequest(request(ip), { source }),
      ).resolves.toEqual({ status: "sent" });
      expect(wire().properties).toMatchObject({
        $ip: ip,
        emorapy_country_geoip: "v1",
        $geoip_disable: true,
        $process_person_profile: false,
      });
      expect(JSON.stringify(wire().properties)).not.toMatch(
        /never-export|1\.1\.1\.1|ZZ|city|latitude|longitude/,
      );
    },
  );
  it("never reads or sends IP while the separate rollout switch is off", async () => {
    const { wire } = capture();
    const input = request();
    const originalGet = input.headers.get.bind(input.headers);
    input.headers.get = (key) => {
      if (key === "x-real-ip") throw new Error("IP must not be accessed");
      return originalGet(key);
    };
    await recordPublicDocumentRequest(input, {
      source: { ...source, ANALYTICS_COUNTRY_GEOIP_V1: "disabled" },
    });
    expect(wire().properties).not.toHaveProperty("$ip");
    expect(wire().properties).not.toHaveProperty("emorapy_country_geoip");
    expect(wire().properties.$geoip_disable).toBe(true);
  });
  it.each(["denied", "invalid"])(
    "rejects %s before accessing IP or calling PostHog",
    async (choice) => {
      const { fetcher } = capture();
      const input = request("8.8.8.8", choice);
      const get = vi.spyOn(input.headers, "get");
      await recordPublicDocumentRequest(input, { source });
      expect(get).not.toHaveBeenCalledWith("x-real-ip");
      expect(fetcher).not.toHaveBeenCalled();
    },
  );
  it.each([
    "",
    "garbage",
    "8.8.8.8, 1.1.1.1",
    "127.0.0.1",
    "192.168.1.1",
    "10.0.0.1",
    "169.254.1.1",
    "100.64.0.1",
    "192.0.2.1",
    "::1",
    "fe80::1%en0",
    "fd00::1",
    "2001:db8::1",
    "::ffff:127.0.0.1",
  ])("keeps page counts but does not infer a location from %s", async (ip) => {
    const { wire } = capture();
    await recordPublicDocumentRequest(request(ip), { source });
    expect(wire().event).toBe("$pageview");
    expect(wire().properties).not.toHaveProperty("$ip");
    expect(wire().properties.$geoip_disable).toBe(true);
  });
  it("contains provider failures without logging IP or interrupting the page", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("8.8.8.8")));
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(
      recordPublicDocumentRequest(request(), { source }),
    ).resolves.toEqual({ status: "not_sent" });
    expect(log).not.toHaveBeenCalled();
  });
});
