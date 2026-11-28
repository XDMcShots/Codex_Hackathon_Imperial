import { afterEach, describe, expect, it, vi } from "vitest";

import {
  createPostHogCaptureTransport,
  type PostHogTransportConfig,
  type PostHogTransportResult,
} from "@/server/analytics/posthog-transport";
import { projectPostHogAnalyticsEvent } from "@/server/analytics/posthog-projection";
import type { ProductAnalyticsEvent } from "@/shared/contracts/product-analytics";

const host = "https://eu.i.posthog.com";
const endpoint = "https://eu.i.posthog.com/i/v0/e/";
const projectToken = "phc_public_synthetic_ingestion_token";
const config = { enabled: true, host, projectToken } as const;
const occurredAt = "2026-10-22T08:30:00.000Z";

const pageRequestObserved: ProductAnalyticsEvent = {
  event: "page_request_observed",
  occurredAt,
  distinctId: `pa_request_v1_${"r".repeat(42)}A`,
  dedupeToken: `pa_event_v1_${"e".repeat(42)}A`,
  properties: {
    pageCategory: "brand_home",
    collectionVersion: "page_traffic_v1",
  },
};

const deferredAccountEntryClick: ProductAnalyticsEvent = {
  event: "account_entry_clicked",
  occurredAt,
  distinctId: `pa_visitor_v1_${"v".repeat(42)}A`,
  dedupeToken: `pa_event_v1_${"d".repeat(42)}A`,
  properties: {
    action: "sign_up",
    pageCategory: "brand_home",
    placement: "hero",
  },
};

afterEach(() => vi.restoreAllMocks());

describe("[EMO-ANA-TRANSPORT-001][NFR-PRIV-002] PostHog server Capture API transport", () => {
  it("sends only the reviewed projection in the pinned EU wire envelope", async () => {
    const fetcher = vi.fn<typeof fetch>(
      async () => new Response(null, { status: 202 }),
    );
    const timeoutSpy = vi.spyOn(AbortSignal, "timeout");
    const transport = createPostHogCaptureTransport(config, fetcher);

    const result = await transport.send(pageRequestObserved);

    expect(result).toEqual({ status: "sent" } satisfies PostHogTransportResult);
    expect(fetcher).toHaveBeenCalledOnce();
    const [url, init] = fetcher.mock.calls[0] ?? [];
    expect(url).toBe(endpoint);
    expect(init?.method).toBe("POST");
    expect(init?.headers).toEqual({ "Content-Type": "application/json" });
    expect(init?.credentials).toBe("omit");
    expect(init?.redirect).toBe("error");
    expect(init?.signal).toBeInstanceOf(AbortSignal);
    expect(timeoutSpy).toHaveBeenCalledWith(1500);

    const projection = projectPostHogAnalyticsEvent(pageRequestObserved);
    expect(projection).not.toBeNull();
    const wire = JSON.parse(String(init?.body)) as Record<string, unknown>;
    expect(wire).toEqual({
      api_key: projectToken,
      event: "$pageview",
      distinct_id: pageRequestObserved.distinctId,
      timestamp: occurredAt,
      properties: {
        page_category: "brand_home",
        measurement_unit: "document_request",
        collection_version: "page_traffic_v1",
        $current_url: "https://emorapy.com/",
        $geoip_disable: true,
        $process_person_profile: false,
      },
    });
    expect(Object.keys(wire).sort()).toEqual([
      "api_key",
      "distinct_id",
      "event",
      "properties",
      "timestamp",
    ]);
    expect(
      Object.keys(wire.properties as Record<string, unknown>).sort(),
    ).toEqual([
      "$current_url",
      "$geoip_disable",
      "$process_person_profile",
      "collection_version",
      "measurement_unit",
      "page_category",
    ]);
    expect(wire).not.toHaveProperty("headers");
    expect(wire).not.toHaveProperty("authorization");
    expect(wire).not.toHaveProperty("uuid");
    expect(wire).not.toHaveProperty("$insert_id");
    expect(wire).not.toHaveProperty("insert_id");
    expect(wire).not.toHaveProperty("dedupeToken");
    expect(JSON.stringify(wire)).not.toContain(pageRequestObserved.dedupeToken);
  });

  it("never sends the deferred account-entry event even though its schema remains parseable", async () => {
    const fetcher = vi.fn<typeof fetch>(
      async () => new Response(null, { status: 202 }),
    );
    const transport = createPostHogCaptureTransport(config, fetcher);

    expect(projectPostHogAnalyticsEvent(deferredAccountEntryClick)).toBeNull();
    await expect(transport.send(deferredAccountEntryClick)).resolves.toEqual({
      status: "not_sent",
    });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("does no projection or network work when disabled", async () => {
    const fetcher = vi.fn<typeof fetch>(
      async () => new Response(null, { status: 202 }),
    );
    const transport = createPostHogCaptureTransport(
      { ...config, enabled: false },
      fetcher,
    );
    const hostileInput = Object.defineProperty({}, "event", {
      get() {
        throw new Error("synthetic input canary");
      },
    });

    await expect(transport.send(hostileInput)).resolves.toEqual({
      status: "not_sent",
    });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it.each([
    null,
    {},
    { ...config, enabled: "true" },
    { ...config, host: "https://eu.i.posthog.com.evil.example" },
    { ...config, host: "https://eu.i.posthog.com/custom" },
    { ...config, projectToken: "phs_management_key_canary" },
    { ...config, projectToken: "phc_bad token" },
    { ...config, headers: { Authorization: "Bearer synthetic" } },
  ])(
    "fails closed on unavailable or invalid config %#",
    async (invalidConfig) => {
      const fetcher = vi.fn<typeof fetch>(
        async () => new Response(null, { status: 202 }),
      );
      const transport = createPostHogCaptureTransport(
        invalidConfig as PostHogTransportConfig,
        fetcher,
      );

      await expect(transport.send(pageRequestObserved)).resolves.toEqual({
        status: "not_sent",
      });
      expect(fetcher).not.toHaveBeenCalled();
    },
  );

  it("contains throwing config access without projecting or sending", async () => {
    const fetcher = vi.fn<typeof fetch>(
      async () => new Response(null, { status: 202 }),
    );
    const hostileConfig = Object.defineProperty({}, "enabled", {
      get() {
        throw new Error("synthetic config canary");
      },
    });
    const transport = createPostHogCaptureTransport(
      hostileConfig as unknown as PostHogTransportConfig,
      fetcher,
    );

    await expect(transport.send(pageRequestObserved)).resolves.toEqual({
      status: "not_sent",
    });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("suppresses invalid and hostile event inputs without network work", async () => {
    const fetcher = vi.fn<typeof fetch>(
      async () => new Response(null, { status: 202 }),
    );
    const transport = createPostHogCaptureTransport(config, fetcher);
    const hostileInput = Object.defineProperty({}, "event", {
      get() {
        throw new Error("synthetic input canary");
      },
    });

    await expect(transport.send(null)).resolves.toEqual({ status: "not_sent" });
    await expect(transport.send(hostileInput)).resolves.toEqual({
      status: "not_sent",
    });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("treats non-2xx and redirect responses as not sent without retrying", async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(
        new Response(null, {
          status: 302,
          headers: { Location: "https://elsewhere.invalid/collect" },
        }),
      );
    const transport = createPostHogCaptureTransport(config, fetcher);

    await expect(transport.send(pageRequestObserved)).resolves.toEqual({
      status: "not_sent",
    });
    await expect(transport.send(pageRequestObserved)).resolves.toEqual({
      status: "not_sent",
    });
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(
      fetcher.mock.calls.every(([, init]) => init?.redirect === "error"),
    ).toBe(true);
  });

  it("contains a native redirect rejection without following or retrying", async () => {
    const fetcher = vi.fn<typeof fetch>(async () => {
      throw new TypeError("redirect blocked by fetch policy");
    });
    const transport = createPostHogCaptureTransport(config, fetcher);

    await expect(transport.send(pageRequestObserved)).resolves.toEqual({
      status: "not_sent",
    });
    expect(fetcher).toHaveBeenCalledOnce();
    expect(fetcher.mock.calls[0]?.[1]?.redirect).toBe("error");
  });

  it.each([
    ["network failure", new Error("synthetic transport canary")],
    ["abort", new DOMException("synthetic abort", "AbortError")],
  ])("contains a fetch rejection caused by %s", async (_kind, error) => {
    const fetcher = vi.fn<typeof fetch>(async () => {
      throw error;
    });
    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation(() => {});
    const consoleWarn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const transport = createPostHogCaptureTransport(config, fetcher);

    await expect(transport.send(pageRequestObserved)).resolves.toEqual({
      status: "not_sent",
    });
    expect(fetcher).toHaveBeenCalledOnce();
    expect(consoleError).not.toHaveBeenCalled();
    expect(consoleWarn).not.toHaveBeenCalled();
  });
});
