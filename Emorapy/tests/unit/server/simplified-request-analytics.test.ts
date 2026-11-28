import { describe, expect, it, vi } from "vitest";

import { createPublicAnalyticsClient } from "@/features/analytics/public-analytics-client";
import { projectPostHogAnalyticsEvent } from "@/server/analytics/posthog-projection";
import { productAnalyticsEventSchema } from "@/shared/contracts/product-analytics";

const digest = "A".repeat(43);
const common = {
  occurredAt: "2026-10-23T12:00:00.000Z",
  dedupeToken: `pa_event_v1_${digest}`,
};

describe("[EMO-ANA-B-001] simplified server-request collection boundary", () => {
  it("never permits legacy browser collection even under a configured no-consent profile", async () => {
    const fetch = vi.fn();
    const storage = { getItem: vi.fn(() => null), setItem: vi.fn() };
    const randomBytes = vi.fn(() => new Uint8Array(32));
    const client = createPublicAnalyticsClient(
      {
        enabled: true,
        policyProfile: "qualified-no-consent",
        policyVersion: "synthetic-v1",
        provider: "posthog",
        host: "https://eu.i.posthog.com",
        projectToken: "phc_synthetic",
      },
      {
        fetch,
        storage,
        randomBytes,
        now: () => new Date(),
        uuid: () => "synthetic",
      },
    );
    expect(client.readDecision().allowed).toBe(false);
    expect(await client.capturePageView("/")).toMatchObject({
      status: "suppressed",
    });
    expect(
      await client.captureAccountEntry({
        action: "sign_up",
        placement: "hero",
      }),
    ).toMatchObject({ status: "suppressed" });
    expect(fetch).not.toHaveBeenCalled();
    expect(randomBytes).not.toHaveBeenCalled();
  });

  it("cannot project the deferred account-entry click to the provider", () => {
    expect(
      projectPostHogAnalyticsEvent({
        ...common,
        event: "account_entry_clicked",
        distinctId: `pa_visitor_v1_${digest}`,
        properties: {
          action: "sign_up",
          pageCategory: "brand_home",
          placement: "hero",
        },
      }),
    ).toBeNull();
  });

  it("accepts the page-only request contract and maps it to the reviewed native pageview", () => {
    const event = {
      ...common,
      event: "page_request_observed",
      distinctId: `pa_request_v1_${digest}`,
      properties: {
        pageCategory: "brand_home",
        collectionVersion: "page_traffic_v1",
      },
    };
    expect(productAnalyticsEventSchema.safeParse(event).success).toBe(true);
    expect(projectPostHogAnalyticsEvent(event)).toMatchObject({
      event: "$pageview",
      distinctId: event.distinctId,
      timestamp: new Date(common.occurredAt),
      properties: {
        page_category: "brand_home",
        $current_url: "https://emorapy.com/",
        measurement_unit: "document_request",
        collection_version: "page_traffic_v1",
        $process_person_profile: false,
        $geoip_disable: true,
      },
    });
  });

  it("does not project historical browser observations even when their old request schema parses", () => {
    const event = {
      ...common,
      event: "public_page_viewed",
      distinctId: `pa_request_v1_${digest}`,
      properties: {
        pageCategory: "brand_home",
        collectionVersion: "server_requests_v1",
      },
    };
    expect(productAnalyticsEventSchema.safeParse(event).success).toBe(true);
    expect(projectPostHogAnalyticsEvent(event)).toBeNull();
  });

  it("requires new page request IDs and the new measurement revision together", () => {
    for (const [distinctId, properties] of [
      [`pa_request_v1_${digest}`, { pageCategory: "brand_home" }],
      [
        `pa_visitor_v1_${digest}`,
        { pageCategory: "brand_home", collectionVersion: "page_traffic_v1" },
      ],
      [
        `pa_request_v1_${digest}`,
        { pageCategory: "brand_home", collectionVersion: "server_requests_v1" },
      ],
    ])
      expect(
        productAnalyticsEventSchema.safeParse({
          ...common,
          event: "page_request_observed",
          distinctId,
          properties,
        }).success,
      ).toBe(false);
  });

  it("keeps the old client event schemas from entering the new page projector", () => {
    const oldEvent = {
      ...common,
      event: "public_page_viewed",
      distinctId: `pa_visitor_v1_${digest}`,
      properties: { pageCategory: "brand_home" },
    };
    expect(productAnalyticsEventSchema.safeParse(oldEvent).success).toBe(true);
    expect(projectPostHogAnalyticsEvent(oldEvent)).toBeNull();
  });
});
