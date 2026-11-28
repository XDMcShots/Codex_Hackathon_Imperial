import { describe, expect, it, vi } from "vitest";

import {
  isRuntimeAnalyticsPath,
  requestRuntimeAnalyticsConfiguration,
} from "@/features/analytics/runtime-analytics";
import {
  disabledAnalyticsPublicConfiguration,
  type AnalyticsPublicConfiguration,
} from "@/shared/contracts/analytics-public-configuration";

function configuredPublicResponse(): AnalyticsPublicConfiguration {
  return {
    publicVisitor: disabledAnalyticsPublicConfiguration.publicVisitor,
    publicRequestsEnabled: true,
    accountActivityEnabled: false,
    accountControlsAvailable: true,
  };
}

function response(data: unknown, status = 200) {
  return new Response(JSON.stringify({ data }), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("[EMO-ANA-RUNTIME-CONFIG-001][NFR-PRIV-002] runtime analytics configuration admission", () => {
  it("allows configuration metadata only on privacy", () => {
    expect(isRuntimeAnalyticsPath("/privacy")).toBe(true);
    for (const pathname of [
      "/",
      "/start",
      "/about",
      "/stories/the-bridge",
      "/home",
      "/chats",
      "/private",
      "/privacy/",
      "/start?campaign=private",
      "/stories/the-bridge/",
      "/invites/opaque-id",
    ]) {
      expect(isRuntimeAnalyticsPath(pathname)).toBe(false);
    }
    expect(isRuntimeAnalyticsPath(null)).toBe(false);
  });

  it("requests only no-store metadata on privacy without credentials or page data", async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValue(response(configuredPublicResponse()));

    await expect(
      requestRuntimeAnalyticsConfiguration(
        "/privacy",
        fetch,
        new AbortController().signal,
      ),
    ).resolves.toEqual(configuredPublicResponse());

    expect(fetch).toHaveBeenCalledOnce();
    expect(fetch).toHaveBeenCalledWith(
      "/api/analytics/public-config",
      expect.objectContaining({
        method: "GET",
        cache: "no-store",
        credentials: "omit",
        referrerPolicy: "no-referrer",
        redirect: "error",
      }),
    );
    const [, init] = fetch.mock.calls[0] ?? [];
    expect(init?.body).toBeUndefined();
    expect(JSON.stringify(init)).not.toContain("campaign");
  });

  it("does no config request work outside privacy", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>();

    for (const pathname of [
      "/",
      "/start",
      "/about",
      "/stories/the-bridge",
      "/home",
      "/private/thread-id",
      "/privacy/",
      "/start?campaign=private",
      "/stories/the-bridge/extra",
    ]) {
      await expect(
        requestRuntimeAnalyticsConfiguration(pathname, fetch),
      ).resolves.toBeNull();
    }

    expect(fetch).not.toHaveBeenCalled();
  });

  it("fails closed on HTTP, envelope, schema, and network failures", async () => {
    const httpFailure = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValue(response({ detail: "PRIVATE_CANARY" }, 503));
    const malformedEnvelope = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValue(
        response({ ...configuredPublicResponse(), private: true }),
      );
    const schemaFailure = vi.fn<typeof globalThis.fetch>().mockResolvedValue(
      response({
        ...disabledAnalyticsPublicConfiguration,
        privateField: "PRIVATE_CANARY",
      }),
    );
    const legacyCapture = vi.fn<typeof globalThis.fetch>().mockResolvedValue(
      response({
        ...configuredPublicResponse(),
        publicVisitor: {
          enabled: true,
          policyProfile: "qualified-no-consent",
          policyVersion: "public.v1",
          provider: "posthog",
          host: "https://eu.i.posthog.com",
          projectToken: "phc_private-canary",
        },
      }),
    );
    const networkFailure = vi
      .fn<typeof globalThis.fetch>()
      .mockRejectedValue(new Error("PRIVATE_NETWORK_CANARY"));

    for (const fetch of [
      httpFailure,
      malformedEnvelope,
      schemaFailure,
      legacyCapture,
      networkFailure,
    ]) {
      await expect(
        requestRuntimeAnalyticsConfiguration("/privacy", fetch),
      ).resolves.toBeNull();
    }
    expect(JSON.stringify(networkFailure.mock.calls)).not.toContain(
      "PRIVATE_NETWORK_CANARY",
    );
  });
});
