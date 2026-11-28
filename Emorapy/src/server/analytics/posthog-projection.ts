import {
  productAnalyticsEventSchema,
  type ProductAnalyticsEvent,
} from "@/shared/contracts/product-analytics";

export type PostHogAnalyticsProjection = Readonly<{
  event: "$pageview";
  distinctId: string;
  uuid: string;
  timestamp: Date;
  properties: Readonly<Record<string, string | boolean>>;
}>;

const canonicalPageUrls = {
  brand_home: "https://emorapy.com/",
  product_entry: "https://emorapy.com/start",
  about: "https://emorapy.com/about",
  bridge_story: "https://emorapy.com/stories/the-bridge",
  home: "https://emorapy.com/home",
  conversation_index: "https://emorapy.com/chats",
} as const;

function eventUuid(token: ProductAnalyticsEvent["dedupeToken"]) {
  const bytes = Buffer.from(token.slice("pa_event_v1_".length), "base64url");
  // This stable opaque UUID is a provider dedupe hint, not a delivery guarantee.
  bytes[6] = (bytes[6]! & 0x0f) | 0x40;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = bytes.subarray(0, 16).toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function propertiesFor(event: ProductAnalyticsEvent) {
  if (event.event !== "page_request_observed") return null;

  return Object.freeze({
    page_category: event.properties.pageCategory,
    measurement_unit: "document_request",
    collection_version: "page_traffic_v1",
    $current_url: canonicalPageUrls[event.properties.pageCategory],
    $geoip_disable: true,
    $process_person_profile: false,
  });
}

export function projectPostHogAnalyticsEvent(
  input: unknown,
): PostHogAnalyticsProjection | null {
  try {
    const parsed = productAnalyticsEventSchema.safeParse(input);
    if (!parsed.success) return null;
    const event = parsed.data;
    if (event.event !== "page_request_observed") return null;
    const properties = propertiesFor(event);
    if (properties === null) return null;
    return Object.freeze({
      event: "$pageview",
      distinctId: event.distinctId,
      uuid: eventUuid(event.dedupeToken),
      timestamp: new Date(event.occurredAt),
      properties,
    });
  } catch {
    // Hostile non-JSON inputs must not leak thrown text into diagnostics.
    return null;
  }
}
