import { describe, expect, it, vi } from "vitest";

import {
  createOptionalProductAnalyticsCapture,
  type ProductAnalyticsCaptureRequest,
} from "@/server/analytics/analytics-capture";
import {
  productAnalyticsEventSchema,
  type ProductAnalyticsEvent,
} from "@/shared/contracts/product-analytics";

const accountId = `pa_account_v1_${"a".repeat(42)}A`;
const visitorId = `pa_visitor_v1_${"v".repeat(42)}A`;
const firstToken = `pa_event_v1_${"1".repeat(42)}A`;
const secondToken = `pa_event_v1_${"2".repeat(42)}A`;
const thirdToken = `pa_event_v1_${"3".repeat(42)}A`;
const occurredAt = "2026-10-22T08:30:45.123Z";
const pageOccurredAt = "2026-10-22T08:30:00.000Z";

const accountEvent: ProductAnalyticsEvent = {
  event: "human_message_saved",
  occurredAt,
  distinctId: accountId,
  dedupeToken: firstToken,
  properties: { surface: "private" },
};

const visitorEvent: ProductAnalyticsEvent = {
  event: "public_page_viewed",
  occurredAt,
  distinctId: visitorId,
  dedupeToken: secondToken,
  properties: { pageCategory: "brand_home" },
};

const pageRequestEvent = {
  event: "page_request_observed",
  occurredAt: pageOccurredAt,
  distinctId: `pa_request_v1_${"r".repeat(42)}A`,
  dedupeToken: secondToken,
  properties: {
    pageCategory: "brand_home",
    collectionVersion: "page_traffic_v1",
  },
} as const;

const accountEntryEvent: ProductAnalyticsEvent = {
  event: "account_entry_clicked",
  occurredAt,
  distinctId: visitorId,
  dedupeToken: `pa_event_v1_${"3".repeat(42)}A`,
  properties: {
    action: "sign_up",
    pageCategory: "brand_home",
    placement: "hero",
  },
};

const accountAuthority = {
  status: "qualified",
  profile: "account_activity",
  basis: "consent_granted",
} as const;

const visitorAuthority = {
  status: "qualified",
  profile: "public_visitor",
  basis: "qualified_no_consent",
} as const;

function request(
  event: unknown = pageRequestEvent,
  authority: unknown = visitorAuthority,
  sourceOutcome: string = "observed",
) {
  return { event, authority, sourceOutcome } as const;
}

describe("[EMO-ANA-CAPTURE-001][NFR-REL-001] optional best-effort capture", () => {
  it("defaults off and performs zero sink work", () => {
    const sink = vi.fn();
    const capture = createOptionalProductAnalyticsCapture({ sink });

    expect(capture.capture(request())).toMatchObject({
      status: "suppressed",
      reason: "disabled",
    });
    expect(sink).not.toHaveBeenCalled();
  });

  it("keeps the disabled gate ahead of hostile request access", () => {
    const sink = vi.fn();
    const readEvent = vi.fn(() => {
      throw new Error("PRIVATE_REQUEST_CANARY");
    });
    const hostileRequest = {};
    Object.defineProperty(hostileRequest, "event", { get: readEvent });
    const capture = createOptionalProductAnalyticsCapture({ sink });

    expect(
      capture.capture(hostileRequest as ProductAnalyticsCaptureRequest),
    ).toMatchObject({ status: "suppressed", reason: "disabled" });
    expect(readEvent).not.toHaveBeenCalled();
    expect(sink).not.toHaveBeenCalled();
  });

  it("suppresses null requests without throwing into the product action", () => {
    const sink = vi.fn();
    const capture = createOptionalProductAnalyticsCapture({
      enabled: true,
      sink,
    });
    const invalidRequest = null as unknown as ProductAnalyticsCaptureRequest;

    expect(() => capture.capture(invalidRequest)).not.toThrow();
    expect(capture.capture(invalidRequest)).toEqual({
      status: "suppressed",
      reason: "invalid_event",
    });
    expect(sink).not.toHaveBeenCalled();
  });

  it.each(["event", "authority", "sourceOutcome"] as const)(
    "suppresses a throwing %s accessor without logging its value",
    (field) => {
      const sink = vi.fn();
      const secretText = "PRIVATE_REQUEST_CANARY";
      const hostileRequest: Record<string, unknown> = {
        event: accountEvent,
        authority: accountAuthority,
        sourceOutcome: "committed",
      };
      Object.defineProperty(hostileRequest, field, {
        get() {
          throw new Error(secretText);
        },
      });
      const capture = createOptionalProductAnalyticsCapture({
        enabled: true,
        sink,
      });

      expect(() =>
        capture.capture(
          hostileRequest as unknown as ProductAnalyticsCaptureRequest,
        ),
      ).not.toThrow();
      expect(
        capture.capture(
          hostileRequest as unknown as ProductAnalyticsCaptureRequest,
        ),
      ).toEqual({ status: "suppressed", reason: "invalid_event" });
      expect(sink).not.toHaveBeenCalled();
      expect(JSON.stringify(sink.mock.calls)).not.toContain(secretText);
    },
  );

  it.each(["qualified_no_consent", "consent_granted"] as const)(
    "permits only an explicitly qualified synthetic profile with basis %s",
    async (basis) => {
      const sink = vi.fn();
      const capture = createOptionalProductAnalyticsCapture({
        enabled: true,
        sink,
      });
      const authority = { ...visitorAuthority, basis };

      expect(
        capture.capture(request(pageRequestEvent, authority, "observed")),
      ).toMatchObject({ status: "scheduled" });
      await Promise.resolve();
      expect(sink).toHaveBeenCalledOnce();
      expect(sink).toHaveBeenCalledWith(pageRequestEvent);
    },
  );

  it.each(["disabled", "unknown", "denied", "unqualified"] as const)(
    "does zero sink work for %s collection authority",
    (status) => {
      const sink = vi.fn();
      const capture = createOptionalProductAnalyticsCapture({
        enabled: true,
        sink,
      });

      expect(
        capture.capture(
          request(accountEvent, { status, profile: "account_activity" }),
        ).status,
      ).toBe("suppressed");
      expect(sink).not.toHaveBeenCalled();
    },
  );

  it("rejects mismatched profile and event identity lanes without sink work", () => {
    const sink = vi.fn();
    const capture = createOptionalProductAnalyticsCapture({
      enabled: true,
      sink,
    });

    expect(
      capture.capture(request(pageRequestEvent, accountAuthority, "observed"))
        .status,
    ).toBe("suppressed");
    expect(sink).not.toHaveBeenCalled();
  });

  it("never schedules the deferred account-entry event", async () => {
    const sink = vi.fn();
    const capture = createOptionalProductAnalyticsCapture({
      enabled: true,
      sink,
    });

    expect(
      capture.capture(request(accountEntryEvent, visitorAuthority, "observed")),
    ).toEqual({
      status: "suppressed",
      reason: "event_not_in_first_batch",
    });
    await Promise.resolve();
    expect(sink).not.toHaveBeenCalled();
  });

  it("rejects unknown events and forbidden properties without sink work", () => {
    const sink = vi.fn();
    const capture = createOptionalProductAnalyticsCapture({
      enabled: true,
      sink,
    });
    const forbidden = {
      ...accountEvent,
      properties: {
        surface: "private",
        messageText: "PRIVATE_MESSAGE_CANARY",
      },
    };

    expect(
      capture.capture(request({ ...forbidden, event: "unknown_event" })).status,
    ).toBe("suppressed");
    expect(capture.capture(request(forbidden)).status).toBe("suppressed");
    expect(sink).not.toHaveBeenCalled();
  });

  it.each(["replayed", "uncommitted", "stale"] as const)(
    "does zero sink work for a %s source outcome",
    (sourceOutcome) => {
      const sink = vi.fn();
      const capture = createOptionalProductAnalyticsCapture({
        enabled: true,
        sink,
      });

      expect(
        capture.capture(request(accountEvent, accountAuthority, sourceOutcome))
          .status,
      ).toBe("suppressed");
      expect(sink).not.toHaveBeenCalled();
    },
  );

  it("admits only observed page requests and applies the source-outcome gate", async () => {
    const sink = vi.fn();
    const capture = createOptionalProductAnalyticsCapture({
      enabled: true,
      sink,
    });

    expect(
      capture.capture(request(pageRequestEvent, visitorAuthority, "observed"))
        .status,
    ).toBe("scheduled");
    expect(
      capture.capture(
        request(
          { ...pageRequestEvent, dedupeToken: thirdToken },
          visitorAuthority,
          "committed",
        ),
      ).status,
    ).toBe("suppressed");
    expect(
      capture.capture(request(accountEvent, accountAuthority, "observed"))
        .status,
    ).toBe("suppressed");
    expect(
      capture.capture(
        request(
          { ...pageRequestEvent, dedupeToken: firstToken },
          visitorAuthority,
          "confirmed_failure",
        ),
      ),
    ).toEqual({
      status: "suppressed",
      reason: "source_outcome_not_eligible",
    });
    await Promise.resolve();
    expect(sink).toHaveBeenCalledOnce();
  });

  it.each([
    visitorEvent,
    accountEntryEvent,
    {
      event: "account_created",
      occurredAt,
      distinctId: accountId,
      dedupeToken: `pa_event_v1_${"4".repeat(42)}A`,
      properties: {},
    },
    accountEvent,
    {
      event: "product_entered",
      occurredAt,
      distinctId: accountId,
      dedupeToken: `pa_event_v1_${"5".repeat(42)}A`,
      properties: { pageCategory: "home" },
    },
    {
      event: "ai_reply_published",
      occurredAt,
      distinctId: accountId,
      dedupeToken: `pa_event_v1_${"6".repeat(42)}A`,
      properties: {
        surface: "shared",
        latencyBucket: "unknown",
        capabilityState: "unavailable",
      },
    },
    {
      event: "product_operation_failed",
      occurredAt,
      distinctId: accountId,
      dedupeToken: `pa_event_v1_${"7".repeat(42)}A`,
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
      dedupeToken: `pa_event_v1_${"8".repeat(42)}A`,
      properties: {},
    },
    {
      event: "room_invitation_sent",
      occurredAt,
      distinctId: accountId,
      dedupeToken: `pa_event_v1_${"9".repeat(42)}A`,
      properties: {},
    },
    {
      event: "room_invitation_accepted",
      occurredAt,
      distinctId: accountId,
      dedupeToken: `pa_event_v1_${"a".repeat(42)}A`,
      properties: {},
    },
  ])("suppresses valid legacy event %# before scheduling", (event) => {
    expect(productAnalyticsEventSchema.safeParse(event).success).toBe(true);
    const sink = vi.fn();
    const capture = createOptionalProductAnalyticsCapture({
      enabled: true,
      sink,
    });
    const authority =
      "distinctId" in event &&
      String(event.distinctId).startsWith("pa_account_v1_")
        ? accountAuthority
        : visitorAuthority;

    expect(capture.capture(request(event, authority, "committed"))).toEqual({
      status: "suppressed",
      reason: "event_not_in_first_batch",
    });
    expect(sink).not.toHaveBeenCalled();
  });

  it("deduplicates replays within a bounded process-local window", async () => {
    const sink = vi.fn();
    const capture = createOptionalProductAnalyticsCapture({
      enabled: true,
      maxDedupeEntries: 1,
      sink,
    });
    const anotherEvent: ProductAnalyticsEvent = {
      ...pageRequestEvent,
      dedupeToken: thirdToken,
    };

    expect(capture.capture(request()).status).toBe("scheduled");
    expect(capture.capture(request()).status).toBe("suppressed");
    expect(capture.capture(request(anotherEvent)).status).toBe("scheduled");
    expect(capture.capture(request()).status).toBe("scheduled");
    await Promise.resolve();
    expect(sink).toHaveBeenCalledTimes(3);
  });

  it("isolates synchronous and asynchronous sink failures without awaiting delivery", async () => {
    const syncSink = vi.fn(() => {
      throw new Error("synthetic sink failure");
    });
    const syncCapture = createOptionalProductAnalyticsCapture({
      enabled: true,
      sink: syncSink,
    });
    expect(() => syncCapture.capture(request())).not.toThrow();
    await Promise.resolve();
    expect(syncSink).toHaveBeenCalledOnce();

    let rejectSink: ((reason?: unknown) => void) | undefined;
    const asyncSink = vi.fn(
      () =>
        new Promise<void>((_resolve, reject) => {
          rejectSink = reject;
        }),
    );
    const asyncCapture = createOptionalProductAnalyticsCapture({
      enabled: true,
      sink: asyncSink,
    });
    expect(asyncCapture.capture(request()).status).toBe("scheduled");
    await Promise.resolve();
    expect(asyncSink).toHaveBeenCalledOnce();
    rejectSink?.(new Error("synthetic async sink failure"));
    await Promise.resolve();
  });
});
