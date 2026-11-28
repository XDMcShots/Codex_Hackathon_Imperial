import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";

const deps = vi.hoisted(() => ({ verify: vi.fn() }));
vi.mock("@clerk/nextjs/webhooks", () => ({ verifyWebhook: deps.verify }));
import { POST } from "@/app/api/webhooks/clerk-analytics/route";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});
describe("[EMO-ANA-PAGE-003] legacy Clerk source denial", () => {
  it("keeps the mounted endpoint inert without reading the body or verifying an identity", async () => {
    for (const [key, value] of Object.entries({
      APP_ENV: "production",
      AUTH_PROVIDER: "clerk",
      ANALYTICS_PROVIDER: "posthog",
      ANALYTICS_POSTHOG_PROJECT_TOKEN: "phc_synthetic",
      ANALYTICS_PAGE_TRAFFIC_V1: "enabled",
      ANALYTICS_SERVER_REQUESTS_V1: "enabled",
      ANALYTICS_ACCOUNT_ACTIVITY_POLICY_PROFILE: "qualified-no-consent",
      ANALYTICS_ACCOUNT_ACTIVITY_POLICY_VERSION: "legacy-v1",
      ANALYTICS_IDENTITY_SECRET: "synthetic-legacy-account-secret-of-32-bytes",
      ANALYTICS_IDENTITY_NAMESPACE: "legacy",
      ANALYTICS_EXCLUDED_CLERK_SUBJECTS: "qa_owner",
      ANALYTICS_CLERK_WEBHOOK_SIGNING_SECRET: "whsec_synthetic",
    }))
      vi.stubEnv(key, value);
    const request = new NextRequest(
      "https://emorapy.com/api/webhooks/clerk-analytics",
      { method: "POST", body: "must-not-read-private-account-fields" },
    );
    const bodyRead = vi.spyOn(request, "body", "get").mockImplementation(() => {
      throw new Error("Body must not be read");
    });
    const response = await POST(request);
    expect(response.status).toBe(404);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(bodyRead).not.toHaveBeenCalled();
    expect(deps.verify).not.toHaveBeenCalled();
  });
});
