import { describe, expect, it } from "vitest";

import {
  productAnalyticsAccountIdSchema,
  productAnalyticsDedupeTokenSchema,
  productAnalyticsEventNames,
  productAnalyticsEventSchema,
  productAnalyticsFirstBatchEventNames,
  productAnalyticsVisitorIdSchema,
} from "@/shared/contracts/product-analytics";

const accountId = `pa_account_v1_${"a".repeat(42)}A`;
const visitorId = `pa_visitor_v1_${"v".repeat(42)}A`;
const eventId = `pa_event_v1_${"e".repeat(42)}A`;
const occurredAt = "2026-10-22T08:30:45.123Z";
const pageOccurredAt = "2026-10-22T08:30:00.000Z";
const requestId = `pa_request_v1_${"r".repeat(42)}A`;

const allowedEvents = [
  {
    event: "public_page_viewed",
    occurredAt,
    distinctId: visitorId,
    dedupeToken: eventId,
    properties: { pageCategory: "brand_home", sourceCategory: "direct" },
  },
  {
    event: "account_entry_clicked",
    occurredAt,
    distinctId: visitorId,
    dedupeToken: eventId,
    properties: {
      action: "sign_up",
      pageCategory: "brand_home",
      placement: "navigation",
    },
  },
  {
    event: "account_created",
    occurredAt,
    distinctId: accountId,
    dedupeToken: eventId,
    properties: {},
  },
  {
    event: "product_entered",
    occurredAt,
    distinctId: accountId,
    dedupeToken: eventId,
    properties: { pageCategory: "home" },
  },
  {
    event: "human_message_saved",
    occurredAt,
    distinctId: accountId,
    dedupeToken: eventId,
    properties: { surface: "private" },
  },
  {
    event: "ai_reply_published",
    occurredAt,
    distinctId: accountId,
    dedupeToken: eventId,
    properties: {
      surface: "shared",
      latencyBucket: "1_to_3s",
      capabilityState: "available",
    },
  },
  {
    event: "product_operation_failed",
    occurredAt,
    distinctId: accountId,
    dedupeToken: eventId,
    properties: {
      operation: "private_ai_run",
      errorCategory: "temporarily_unavailable",
      surface: "private",
      capabilityState: "unavailable",
    },
  },
  {
    event: "relationship_linked",
    occurredAt,
    distinctId: accountId,
    dedupeToken: eventId,
    properties: {},
  },
  {
    event: "room_invitation_sent",
    occurredAt,
    distinctId: accountId,
    dedupeToken: eventId,
    properties: {},
  },
  {
    event: "room_invitation_accepted",
    occurredAt,
    distinctId: accountId,
    dedupeToken: eventId,
    properties: {},
  },
] as const;

describe("[EMO-ANA-SCHEMA-001][NFR-PRIV-002] logical event contract", () => {
  it("retains legacy schema names while selecting only the page-request event", () => {
    expect(productAnalyticsEventNames).toEqual([
      "public_page_viewed",
      "account_entry_clicked",
      "account_created",
      "product_entered",
      "human_message_saved",
      "ai_reply_published",
      "product_operation_failed",
      "relationship_linked",
      "room_invitation_sent",
      "room_invitation_accepted",
      "page_request_observed",
    ]);
    expect(new Set(productAnalyticsEventNames).size).toBe(11);
    expect(productAnalyticsFirstBatchEventNames).toEqual([
      "page_request_observed",
    ]);
    expect(productAnalyticsFirstBatchEventNames).toHaveLength(1);
  });

  it.each(allowedEvents)("accepts the reviewed $event shape", (event) => {
    expect(productAnalyticsEventSchema.safeParse(event).success).toBe(true);
  });

  it.each([
    "not-a-timestamp",
    "2026-10-23T12:00:00+01:00",
    "2026-10-23T12:00:00Z",
    "2026-13-23T12:00:00.000Z",
    "2026-02-30T12:00:00.000Z",
  ])("rejects malformed or non-UTC occurredAt values: %s", (timestamp) => {
    expect(
      productAnalyticsEventSchema.safeParse({
        ...allowedEvents[0],
        occurredAt: timestamp,
      }).success,
    ).toBe(false);
  });

  it.each([
    { pageCategory: "brand_home", placement: "navigation" },
    { pageCategory: "brand_home", placement: "hero" },
    { pageCategory: "about", placement: "footer" },
    { pageCategory: "bridge_story", placement: "footer" },
    { pageCategory: "product_entry", placement: "navigation" },
  ])("accepts a fixed account-entry location %#", (placement) => {
    expect(
      productAnalyticsEventSchema.safeParse({
        event: "account_entry_clicked",
        occurredAt,
        distinctId: visitorId,
        dedupeToken: eventId,
        properties: { action: "sign_in", ...placement },
      }).success,
    ).toBe(true);
  });

  it.each([
    {
      event: "conversation_text",
      occurredAt,
      distinctId: accountId,
      dedupeToken: eventId,
      properties: {},
    },
    {
      event: "human_message_saved",
      occurredAt,
      distinctId: visitorId,
      dedupeToken: eventId,
      properties: { surface: "private" },
    },
    {
      event: "public_page_viewed",
      occurredAt,
      distinctId: accountId,
      dedupeToken: eventId,
      properties: { pageCategory: "brand_home" },
    },
  ])("rejects unknown event names and identity-lane mismatches %#", (event) => {
    expect(productAnalyticsEventSchema.safeParse(event).success).toBe(false);
  });

  it("requires public request IDs and server-request versions to appear together", () => {
    const requestEvent = {
      ...allowedEvents[0],
      distinctId: requestId,
      properties: {
        pageCategory: "brand_home",
        collectionVersion: "server_requests_v1",
      },
    };

    expect(productAnalyticsEventSchema.safeParse(requestEvent).success).toBe(
      true,
    );
    expect(
      productAnalyticsEventSchema.safeParse({
        ...requestEvent,
        properties: { pageCategory: "brand_home" },
      }).success,
    ).toBe(false);
    expect(
      productAnalyticsEventSchema.safeParse({
        ...requestEvent,
        distinctId: visitorId,
      }).success,
    ).toBe(false);
  });

  it.each([
    "brand_home",
    "product_entry",
    "about",
    "bridge_story",
    "home",
    "conversation_index",
  ])("accepts only the page-traffic request shape for %s", (pageCategory) => {
    const event = {
      event: "page_request_observed",
      occurredAt: pageOccurredAt,
      distinctId: requestId,
      dedupeToken: eventId,
      properties: { pageCategory, collectionVersion: "page_traffic_v1" },
    };
    expect(productAnalyticsEventSchema.safeParse(event).success).toBe(true);
  });

  it.each([
    "2026-10-22T08:30:45.000Z",
    "2026-10-22T08:30:00.001Z",
    "2026-10-22T08:30:00+00:00",
  ])(
    "requires page request timestamps to be UTC-minute values: %s",
    (timestamp) => {
      expect(
        productAnalyticsEventSchema.safeParse({
          event: "page_request_observed",
          occurredAt: timestamp,
          distinctId: requestId,
          dedupeToken: eventId,
          properties: {
            pageCategory: "brand_home",
            collectionVersion: "page_traffic_v1",
          },
        }).success,
      ).toBe(false);
    },
  );

  it.each([
    { pageCategory: "private_room", collectionVersion: "page_traffic_v1" },
    { pageCategory: "brand_home", collectionVersion: "server_requests_v1" },
    {
      pageCategory: "brand_home",
      collectionVersion: "page_traffic_v1",
      url: "https://emorapy.com/private",
    },
  ])("rejects unapproved page request metadata %#", (properties) => {
    expect(
      productAnalyticsEventSchema.safeParse({
        event: "page_request_observed",
        occurredAt: pageOccurredAt,
        distinctId: requestId,
        dedupeToken: eventId,
        properties,
      }).success,
    ).toBe(false);
  });

  it.each([
    { email: "person@example.invalid" },
    { principalId: "internal-user-canary" },
    { messageText: "PRIVATE_MESSAGE_CANARY" },
    { occurredAt },
    { url: "https://emorapy.example/rooms/private-room-id?secret=canary" },
    { sourceCategory: "PRIVATE_MESSAGE_CANARY" },
  ])("rejects extra or unreviewed event fields %#", (extra) => {
    const event = {
      event: "human_message_saved",
      distinctId: accountId,
      dedupeToken: eventId,
      properties: { surface: "private", ...extra },
    };
    expect(productAnalyticsEventSchema.safeParse(event).success).toBe(false);
  });

  it("rejects raw identifiers where opaque analytics tokens are required", () => {
    const event = {
      event: "human_message_saved",
      distinctId: "user_internal_123",
      dedupeToken: "message-row-123",
      properties: { surface: "private" },
    };
    expect(productAnalyticsEventSchema.safeParse(event).success).toBe(false);
  });

  it("rejects a non-canonical base64url tail for opaque digest tokens", () => {
    const nonCanonicalAccountId = `pa_account_v1_${"a".repeat(42)}B`;
    const nonCanonicalVisitorId = `pa_visitor_v1_${"a".repeat(42)}B`;
    const nonCanonicalDedupeToken = `pa_event_v1_${"a".repeat(42)}B`;
    const event = {
      ...allowedEvents[4],
      distinctId: nonCanonicalAccountId,
    };

    expect(
      productAnalyticsAccountIdSchema.safeParse(nonCanonicalAccountId).success,
    ).toBe(false);
    expect(
      productAnalyticsVisitorIdSchema.safeParse(nonCanonicalVisitorId).success,
    ).toBe(false);
    expect(
      productAnalyticsDedupeTokenSchema.safeParse(nonCanonicalDedupeToken)
        .success,
    ).toBe(false);
    expect(productAnalyticsEventSchema.safeParse(event).success).toBe(false);
  });
});
