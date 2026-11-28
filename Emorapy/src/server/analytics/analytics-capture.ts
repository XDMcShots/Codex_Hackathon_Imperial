import { z } from "zod";

import {
  productAnalyticsEventSchema,
  productAnalyticsFirstBatchEventNames,
  productAnalyticsIdentityLane,
  type ProductAnalyticsEvent,
} from "@/shared/contracts/product-analytics";

const profileSchema = z.enum(["public_visitor", "account_activity"]);
const authoritySchema = z.discriminatedUnion("status", [
  z
    .object({
      status: z.literal("qualified"),
      profile: profileSchema,
      basis: z.enum(["qualified_no_consent", "consent_granted"]),
    })
    .strict(),
  z
    .object({
      status: z.enum(["disabled", "unknown", "denied", "unqualified"]),
      profile: profileSchema,
    })
    .strict(),
]);

const sourceOutcomeSchema = z.enum([
  "observed",
  "committed",
  "confirmed_failure",
  "replayed",
  "uncommitted",
  "stale",
]);

export type ProductAnalyticsCollectionAuthority = z.infer<
  typeof authoritySchema
>;

export type ProductAnalyticsSourceOutcome = z.infer<typeof sourceOutcomeSchema>;

export type ProductAnalyticsCaptureRequest = Readonly<{
  event: unknown;
  authority: unknown;
  sourceOutcome: unknown;
}>;

export type ProductAnalyticsCaptureSink = (
  event: ProductAnalyticsEvent,
) => void | Promise<void>;

export type ProductAnalyticsCaptureResult =
  /** Scheduled in this process; this does not mean the sink received the event. */
  | Readonly<{ status: "scheduled" }>
  | Readonly<{
      status: "suppressed";
      reason:
        | "disabled"
        | "authority_not_qualified"
        | "profile_mismatch"
        | "event_not_in_first_batch"
        | "source_outcome_not_eligible"
        | "invalid_event"
        | "duplicate";
    }>;

type CaptureOptions = Readonly<{
  enabled?: boolean;
  maxDedupeEntries?: number;
  sink: ProductAnalyticsCaptureSink;
}>;

const defaultMaxDedupeEntries = 256;
const maxDedupeEntriesLimit = 4096;
const firstBatchEventNames = new Set<string>(
  productAnalyticsFirstBatchEventNames,
);

function suppress(
  reason: Extract<
    ProductAnalyticsCaptureResult,
    { status: "suppressed" }
  >["reason"],
): ProductAnalyticsCaptureResult {
  return { status: "suppressed", reason };
}

function eligibleSourceOutcome(
  event: ProductAnalyticsEvent,
  sourceOutcome: ProductAnalyticsSourceOutcome,
) {
  if (
    sourceOutcome === "replayed" ||
    sourceOutcome === "uncommitted" ||
    sourceOutcome === "stale"
  ) {
    return false;
  }

  if (
    event.event === "page_request_observed" ||
    event.event === "public_page_viewed" ||
    event.event === "account_entry_clicked" ||
    event.event === "product_entered"
  ) {
    return sourceOutcome === "observed";
  }

  if (event.event === "product_operation_failed") {
    return sourceOutcome === "confirmed_failure";
  }

  return sourceOutcome === "committed";
}

export function createOptionalProductAnalyticsCapture(options: CaptureOptions) {
  const enabled = options.enabled ?? false;
  const maxDedupeEntries = options.maxDedupeEntries ?? defaultMaxDedupeEntries;
  if (
    !Number.isSafeInteger(maxDedupeEntries) ||
    maxDedupeEntries < 1 ||
    maxDedupeEntries > maxDedupeEntriesLimit
  ) {
    throw new TypeError("Invalid analytics deduplication window.");
  }

  const seenTokens = new Set<string>();
  const tokenOrder: string[] = [];

  /** Best-effort local gate only; no durable delivery or exactly-once guarantee. */
  return Object.freeze({
    capture(
      request: ProductAnalyticsCaptureRequest,
    ): ProductAnalyticsCaptureResult {
      if (!enabled) return suppress("disabled");

      try {
        const authority = authoritySchema.safeParse(request.authority);
        if (!authority.success || authority.data.status !== "qualified") {
          return suppress("authority_not_qualified");
        }

        const event = productAnalyticsEventSchema.safeParse(request.event);
        const sourceOutcome = sourceOutcomeSchema.safeParse(
          request.sourceOutcome,
        );
        if (!event.success || !sourceOutcome.success) {
          return suppress("invalid_event");
        }
        if (!firstBatchEventNames.has(event.data.event)) {
          return suppress("event_not_in_first_batch");
        }

        const expectedProfile =
          productAnalyticsIdentityLane(event.data.event) === "public_visitor"
            ? "public_visitor"
            : "account_activity";
        if (authority.data.profile !== expectedProfile) {
          return suppress("profile_mismatch");
        }
        if (!eligibleSourceOutcome(event.data, sourceOutcome.data)) {
          return suppress("source_outcome_not_eligible");
        }

        if (seenTokens.has(event.data.dedupeToken)) {
          return suppress("duplicate");
        }
        seenTokens.add(event.data.dedupeToken);
        tokenOrder.push(event.data.dedupeToken);
        if (tokenOrder.length > maxDedupeEntries) {
          const oldestToken = tokenOrder.shift();
          if (oldestToken !== undefined) seenTokens.delete(oldestToken);
        }

        const reviewedEvent = event.data;
        queueMicrotask(() => {
          try {
            const delivery = options.sink(reviewedEvent);
            if (delivery !== undefined) {
              void Promise.resolve(delivery).catch(() => undefined);
            }
          } catch {
            // Optional analytics delivery cannot affect a committed product action.
          }
        });

        return { status: "scheduled" };
      } catch {
        return suppress("invalid_event");
      }
    },
  });
}
