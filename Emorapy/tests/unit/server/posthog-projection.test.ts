import { describe, expect, it } from "vitest";

import {
  deriveAccountAnalyticsId,
  deriveAnalyticsDedupeToken,
  deriveVisitorAnalyticsId,
} from "@/server/analytics/analytics-identity";
import { projectPostHogAnalyticsEvent } from "@/server/analytics/posthog-projection";
import {
  productAnalyticsEventSchema,
  type ProductAnalyticsEventName,
} from "@/shared/contracts/product-analytics";

const identity = {
  // Public synthetic fixture, never a provider or application credential.
  secret: "ANA001_PUBLIC_SYNTHETIC_IDENTITY_SECRET_32",
  namespace: "ana001:projection:test",
  canonicalIdentity: "synthetic-account-A",
};
const occurredAt = "2026-10-22T20:15:30.125Z";
const pageOccurredAt = "2026-10-22T20:15:00.000Z";

function logicalEvent(
  event: ProductAnalyticsEventName,
  properties: Record<string, string> = {},
  sourceKey = "synthetic-operation-001",
) {
  return productAnalyticsEventSchema.parse({
    event,
    occurredAt,
    distinctId:
      event === "public_page_viewed" || event === "account_entry_clicked"
        ? deriveVisitorAnalyticsId(identity)
        : deriveAccountAnalyticsId(identity),
    dedupeToken: deriveAnalyticsDedupeToken({
      ...identity,
      eventName: event,
      sourceKey,
    }),
    properties,
  });
}

function serverRequestPageEvent() {
  return productAnalyticsEventSchema.parse({
    event: "public_page_viewed",
    occurredAt,
    distinctId: `pa_request_v1_${"r".repeat(42)}A`,
    dedupeToken: deriveAnalyticsDedupeToken({
      ...identity,
      eventName: "public_page_viewed",
      sourceKey: "synthetic-document-request",
    }),
    properties: {
      pageCategory: "brand_home",
      collectionVersion: "server_requests_v1",
    },
  });
}

function pageRequestEvent(
  pageCategory: string,
  dedupeToken = `pa_event_v1_${"d".repeat(42)}A`,
) {
  return {
    event: "page_request_observed",
    occurredAt: pageOccurredAt,
    distinctId: `pa_request_v1_${"r".repeat(42)}A`,
    dedupeToken,
    properties: { pageCategory, collectionVersion: "page_traffic_v1" },
  };
}

describe("PostHog allowlisted projection [EMO-ANA-WIRE-001][NFR-PRIV-002]", () => {
  it.each([
    ["brand_home", "https://emorapy.com/"],
    ["product_entry", "https://emorapy.com/start"],
    ["about", "https://emorapy.com/about"],
    ["bridge_story", "https://emorapy.com/stories/the-bridge"],
    ["home", "https://emorapy.com/home"],
    ["conversation_index", "https://emorapy.com/chats"],
  ])("maps %s to one native pageview", (pageCategory, canonicalUrl) => {
    const input = pageRequestEvent(pageCategory);
    const output = projectPostHogAnalyticsEvent(input);

    expect(output?.event).toBe("$pageview");
    expect(output?.distinctId).toBe(input.distinctId);
    expect(output?.properties).toEqual({
      page_category: pageCategory,
      measurement_unit: "document_request",
      collection_version: "page_traffic_v1",
      $current_url: canonicalUrl,
      $geoip_disable: true,
      $process_person_profile: false,
    });
    expect(output?.timestamp.toISOString()).toBe(pageOccurredAt);
  });

  it("rejects all legacy schemas from projection while preserving parsing", () => {
    const legacyEvents = [
      logicalEvent("public_page_viewed", { pageCategory: "brand_home" }),
      logicalEvent("account_entry_clicked", {
        action: "sign_up",
        pageCategory: "brand_home",
        placement: "hero",
      }),
      logicalEvent("account_created"),
      logicalEvent("product_entered", { pageCategory: "home" }),
      logicalEvent("human_message_saved", { surface: "private" }),
      logicalEvent("ai_reply_published", {
        surface: "shared",
        latencyBucket: "unknown",
        capabilityState: "unavailable",
      }),
      logicalEvent("product_operation_failed", {
        operation: "private_ai_run",
        errorCategory: "temporarily_unavailable",
        surface: "private",
        capabilityState: "unavailable",
      }),
      logicalEvent("relationship_linked"),
      logicalEvent("room_invitation_sent"),
      logicalEvent("room_invitation_accepted"),
      serverRequestPageEvent(),
    ];

    for (const input of legacyEvents) {
      expect(productAnalyticsEventSchema.safeParse(input).success).toBe(true);
      expect(projectPostHogAnalyticsEvent(input)).toBeNull();
    }
  });

  it("preserves a stable opaque UUID across replay without exposing its dedupe token", () => {
    const input = pageRequestEvent("brand_home");
    const first = projectPostHogAnalyticsEvent(input);
    const replay = projectPostHogAnalyticsEvent(input);
    const next = projectPostHogAnalyticsEvent(
      pageRequestEvent("brand_home", `pa_event_v1_${"f".repeat(42)}A`),
    );

    expect(first).not.toBeNull();
    expect(replay).not.toBeNull();
    expect(next).not.toBeNull();
    if (first === null || replay === null || next === null) return;

    expect(first?.uuid).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
    expect(replay?.uuid).toBe(first?.uuid);
    expect(next?.uuid).not.toBe(first?.uuid);
    expect(first && Object.keys(first).sort()).toEqual([
      "distinctId",
      "event",
      "properties",
      "timestamp",
      "uuid",
    ]);
    const serialized = JSON.stringify(first);
    for (const forbidden of [
      identity.secret,
      identity.namespace,
      identity.canonicalIdentity,
      input.dedupeToken,
    ]) {
      expect(serialized).not.toContain(forbidden);
    }
  });

  it("rejects unexpected properties, identities, locations and timestamps", () => {
    const valid = pageRequestEvent("brand_home");
    for (const input of [
      null,
      { ...valid, event: "$pageview" },
      { ...valid, occurredAt: "2026-02-30T00:00:00.000Z" },
      { ...valid, distinctId: deriveAccountAnalyticsId(identity) },
      { ...valid, privateText: "ANA001_PRIVATE_CANARY" },
      {
        ...valid,
        properties: {
          ...valid.properties,
          url: "https://emorapy.com/rooms/private-id?token=canary",
        },
      },
      {
        ...valid,
        properties: { ...valid.properties, sourceCategory: "raw-referrer" },
      },
    ]) {
      expect(projectPostHogAnalyticsEvent(input)).toBeNull();
    }
  });

  it("withholds a hostile non-JSON object without leaking its thrown text", () => {
    const input = Object.defineProperty({}, "event", {
      get() {
        throw new Error("ANA001_PRIVATE_GETTER_CANARY");
      },
    });
    expect(() => projectPostHogAnalyticsEvent(input)).not.toThrow();
    expect(projectPostHogAnalyticsEvent(input)).toBeNull();
  });
});
