import { z } from "zod";

/** Logical ANA-001 outcomes; provider wire names and page-view mapping stay separate. */
export const productAnalyticsEventNames = [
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
] as const;

export const productAnalyticsEventNameSchema = z.enum(
  productAnalyticsEventNames,
);

const opaqueDigest = "[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]";

export const productAnalyticsAccountIdSchema = z
  .string()
  .regex(new RegExp(`^pa_account_v1_${opaqueDigest}$`));

export const productAnalyticsVisitorIdSchema = z
  .string()
  .regex(new RegExp(`^pa_visitor_v1_${opaqueDigest}$`));

export const productAnalyticsRequestIdSchema = z
  .string()
  .regex(new RegExp(`^pa_request_v1_${opaqueDigest}$`));

export const productAnalyticsFirstBatchEventNames = [
  "page_request_observed",
] as const;

export const productAnalyticsDedupeTokenSchema = z
  .string()
  .regex(new RegExp(`^pa_event_v1_${opaqueDigest}$`));

export const productAnalyticsOccurredAtSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/)
  .refine((value) => {
    const timestamp = new Date(value);
    return (
      Number.isFinite(timestamp.getTime()) && timestamp.toISOString() === value
    );
  });

export const productAnalyticsMinuteOccurredAtSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00\.000Z$/)
  .refine((value) => {
    const timestamp = new Date(value);
    return (
      Number.isFinite(timestamp.getTime()) && timestamp.toISOString() === value
    );
  });

export const productAnalyticsPublicPageCategorySchema = z.enum([
  "brand_home",
  "product_entry",
  "about",
  "bridge_story",
]);

export const productAnalyticsProductPageCategorySchema = z.enum([
  "home",
  "conversation_index",
]);

export const productAnalyticsPageCategorySchema = z.enum([
  "brand_home",
  "product_entry",
  "about",
  "bridge_story",
  "home",
  "conversation_index",
]);

export const productAnalyticsSurfaceSchema = z.enum(["private", "shared"]);

export const productAnalyticsEventSchema = z.discriminatedUnion("event", [
  z
    .object({
      event: z.literal("page_request_observed"),
      occurredAt: productAnalyticsMinuteOccurredAtSchema,
      distinctId: productAnalyticsRequestIdSchema,
      dedupeToken: productAnalyticsDedupeTokenSchema,
      properties: z
        .object({
          pageCategory: productAnalyticsPageCategorySchema,
          collectionVersion: z.literal("page_traffic_v1"),
        })
        .strict(),
    })
    .strict(),
  z
    .object({
      event: z.literal("public_page_viewed"),
      occurredAt: productAnalyticsOccurredAtSchema,
      distinctId: z.union([
        productAnalyticsVisitorIdSchema,
        productAnalyticsRequestIdSchema,
      ]),
      dedupeToken: productAnalyticsDedupeTokenSchema,
      properties: z
        .object({
          pageCategory: productAnalyticsPublicPageCategorySchema,
          collectionVersion: z.literal("server_requests_v1").optional(),
          sourceCategory: z
            .enum([
              "direct",
              "search",
              "social",
              "referral",
              "email",
              "campaign",
              "unknown",
            ])
            .optional(),
          // Campaign codes stay absent until an exact approved allowlist exists.
        })
        .strict(),
    })
    .strict()
    .refine(
      (event) =>
        event.distinctId.startsWith("pa_request_v1_") ===
        (event.properties.collectionVersion === "server_requests_v1"),
      "Request identity and measurement revision must match.",
    ),
  z
    .object({
      event: z.literal("account_entry_clicked"),
      occurredAt: productAnalyticsOccurredAtSchema,
      distinctId: productAnalyticsVisitorIdSchema,
      dedupeToken: productAnalyticsDedupeTokenSchema,
      properties: z
        .object({
          action: z.enum(["sign_up", "sign_in"]),
          pageCategory: productAnalyticsPublicPageCategorySchema,
          placement: z.enum(["navigation", "hero", "footer"]),
        })
        .strict(),
    })
    .strict(),
  z
    .object({
      event: z.literal("account_created"),
      occurredAt: productAnalyticsOccurredAtSchema,
      distinctId: productAnalyticsAccountIdSchema,
      dedupeToken: productAnalyticsDedupeTokenSchema,
      properties: z.object({}).strict(),
    })
    .strict(),
  z
    .object({
      event: z.literal("product_entered"),
      occurredAt: productAnalyticsOccurredAtSchema,
      distinctId: productAnalyticsAccountIdSchema,
      dedupeToken: productAnalyticsDedupeTokenSchema,
      properties: z
        .object({
          pageCategory: productAnalyticsProductPageCategorySchema,
          collectionVersion: z.literal("server_requests_v1").optional(),
        })
        .strict(),
    })
    .strict(),
  z
    .object({
      event: z.literal("human_message_saved"),
      occurredAt: productAnalyticsOccurredAtSchema,
      distinctId: productAnalyticsAccountIdSchema,
      dedupeToken: productAnalyticsDedupeTokenSchema,
      properties: z.object({ surface: productAnalyticsSurfaceSchema }).strict(),
    })
    .strict(),
  z
    .object({
      event: z.literal("ai_reply_published"),
      occurredAt: productAnalyticsOccurredAtSchema,
      distinctId: productAnalyticsAccountIdSchema,
      dedupeToken: productAnalyticsDedupeTokenSchema,
      properties: z
        .object({
          surface: productAnalyticsSurfaceSchema,
          latencyBucket: z.enum([
            "under_1s",
            "1_to_3s",
            "3_to_10s",
            "over_10s",
            "unknown",
          ]),
          capabilityState: z.enum(["available", "unavailable"]),
        })
        .strict(),
    })
    .strict(),
  z
    .object({
      event: z.literal("product_operation_failed"),
      occurredAt: productAnalyticsOccurredAtSchema,
      distinctId: productAnalyticsAccountIdSchema,
      dedupeToken: productAnalyticsDedupeTokenSchema,
      properties: z
        .object({
          operation: z.enum([
            "private_message_save",
            "private_ai_run",
            "shared_message_save",
            "shared_ai_run",
            "relationship_link",
            "room_invitation_send",
            "room_invitation_accept",
          ]),
          errorCategory: z.enum([
            "invalid_input",
            "stale_or_conflict",
            "temporarily_unavailable",
            "internal_failure",
          ]),
          surface: productAnalyticsSurfaceSchema,
          capabilityState: z.enum(["available", "unavailable"]),
        })
        .strict(),
    })
    .strict(),
  z
    .object({
      event: z.literal("relationship_linked"),
      occurredAt: productAnalyticsOccurredAtSchema,
      distinctId: productAnalyticsAccountIdSchema,
      dedupeToken: productAnalyticsDedupeTokenSchema,
      properties: z.object({}).strict(),
    })
    .strict(),
  z
    .object({
      event: z.literal("room_invitation_sent"),
      occurredAt: productAnalyticsOccurredAtSchema,
      distinctId: productAnalyticsAccountIdSchema,
      dedupeToken: productAnalyticsDedupeTokenSchema,
      properties: z.object({}).strict(),
    })
    .strict(),
  z
    .object({
      event: z.literal("room_invitation_accepted"),
      occurredAt: productAnalyticsOccurredAtSchema,
      distinctId: productAnalyticsAccountIdSchema,
      dedupeToken: productAnalyticsDedupeTokenSchema,
      properties: z.object({}).strict(),
    })
    .strict(),
]);

export type ProductAnalyticsEvent = z.infer<typeof productAnalyticsEventSchema>;
export type ProductAnalyticsEventName = z.infer<
  typeof productAnalyticsEventNameSchema
>;
export type ProductAnalyticsAccountId = z.infer<
  typeof productAnalyticsAccountIdSchema
>;
export type ProductAnalyticsVisitorId = z.infer<
  typeof productAnalyticsVisitorIdSchema
>;
export type ProductAnalyticsDedupeToken = z.infer<
  typeof productAnalyticsDedupeTokenSchema
>;
export type ProductAnalyticsIdentityLane =
  "public_visitor" | "account_activity";

export function productAnalyticsIdentityLane(
  event: ProductAnalyticsEventName,
): ProductAnalyticsIdentityLane {
  return event === "page_request_observed" ||
    event === "public_page_viewed" ||
    event === "account_entry_clicked"
    ? "public_visitor"
    : "account_activity";
}
