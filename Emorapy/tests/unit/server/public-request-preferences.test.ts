import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { GET, PUT } from "@/app/api/analytics/public-request-preferences/route";

const url = "https://emorapy.com/api/analytics/public-request-preferences";
beforeEach(() => vi.stubEnv("APP_BASE_URL", "https://emorapy.com"));
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});
describe("[EMO-ANA-B-PREFERENCE-001] anonymous request-statistics objection", () => {
  it("uses the configured public origin behind an internal reverse-proxy URL", async () => {
    const response = await PUT(
      new NextRequest(
        "http://localhost:3000/api/analytics/public-request-preferences",
        {
          method: "PUT",
          headers: {
            origin: "https://emorapy.com",
            "content-type": "application/json",
            host: "untrusted.invalid",
            "x-forwarded-host": "untrusted.invalid",
          },
          body: JSON.stringify({ choice: "denied" }),
        },
      ),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("set-cookie")).toContain("=denied");
  });
  it.each([undefined, "invalid", "http://emorapy.com"])(
    "fails closed for unsafe production base configuration %s",
    async (base) => {
      vi.stubEnv("APP_ENV", "production");
      vi.stubEnv("APP_BASE_URL", base);
      const response = await PUT(
        new NextRequest(url, {
          method: "PUT",
          headers: {
            origin: "https://emorapy.com",
            "content-type": "application/json",
          },
          body: JSON.stringify({ choice: "denied" }),
        }),
      );
      expect(response.status).toBe(403);
      expect(response.headers.get("set-cookie")).toBeNull();
    },
  );
  it("reads an absent choice without creating a cookie or contacting a provider", async () => {
    const fetch = vi
      .spyOn(globalThis, "fetch")
      .mockRejectedValue(new Error("No network allowed"));
    const response = await GET(new NextRequest(url));
    expect(response.status).toBe(200);
    expect((await response.json()).data).toEqual({ choice: "unset" });
    expect(response.headers.get("set-cookie")).toBeNull();
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(fetch).not.toHaveBeenCalled();
  });
  it("persists only an explicit choice with bounded secure first-party preference attributes", async () => {
    const response = await PUT(
      new NextRequest(url, {
        method: "PUT",
        headers: {
          origin: "https://emorapy.com",
          "content-type": "application/json",
        },
        body: JSON.stringify({ choice: "denied" }),
      }),
    );
    expect(response.status).toBe(200);
    const cookie = response.headers.get("set-cookie")!;
    expect(cookie).toContain("emorapy.public-request-analytics.v1=denied");
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=lax/i);
    expect(cookie).toMatch(/Secure/i);
    expect(cookie).toContain("Max-Age=15552000");
    expect(cookie).not.toMatch(/Domain=|visitor|account|phc_/i);
    const read = await GET(
      new NextRequest(url, {
        headers: { cookie: "emorapy.public-request-analytics.v1=denied" },
      }),
    );
    expect((await read.json()).data.choice).toBe("denied");
  });
  it("rejects cross-origin writes and unreviewed payload fields", async () => {
    for (const [origin, body] of [
      ["https://other.invalid", { choice: "denied" }],
      ["https://emorapy.com", { choice: "denied", visitorId: "forbidden" }],
    ] as const) {
      const response = await PUT(
        new NextRequest(url, {
          method: "PUT",
          headers: { origin, "content-type": "application/json" },
          body: JSON.stringify(body),
        }),
      );
      expect(response.status).toBeGreaterThanOrEqual(400);
      expect(response.headers.get("set-cookie")).toBeNull();
    }
  });
  it("does not accept a forged Host or forwarding header as origin authority", async () => {
    const response = await PUT(
      new NextRequest(url, {
        method: "PUT",
        headers: {
          origin: "https://foreign.invalid",
          host: "foreign.invalid",
          "x-forwarded-host": "foreign.invalid",
          "x-forwarded-proto": "https",
          "content-type": "application/json",
        },
        body: JSON.stringify({ choice: "denied" }),
      }),
    );
    expect(response.status).toBe(403);
    expect(response.headers.get("set-cookie")).toBeNull();
  });
  it("does not interpret a malformed or duplicate cookie as permission", async () => {
    const response = await GET(
      new NextRequest(url, {
        headers: {
          cookie:
            "emorapy.public-request-analytics.v1=allowed; emorapy.public-request-analytics.v1=denied",
        },
      }),
    );
    expect((await response.json()).data.choice).toBe("unknown");
  });
});
