import { describe, expect, it } from "vitest";

import {
  analyticsMonitorCheckpointSchema,
  createAnalyticsMonitorPlan,
} from "@/server/analytics/analytics-monitor-plan";

const base = {
  projectId: 417,
  start: "2026-10-20T00:00:00.000Z",
  end: "2026-10-21T00:00:00.000Z",
  now: "2026-10-23T12:00:00.000Z",
} as const;
const pageCategories = [
  "brand_home",
  "product_entry",
  "about",
  "bridge_story",
  "home",
  "conversation_index",
] as const;

describe("[EMO-ANA-MONITOR-001][NFR-PRIV-002] fixed aggregate monitoring plan", () => {
  it("returns one project-pinned page-request SELECT with a half-open UTC window", () => {
    const plan = createAnalyticsMonitorPlan(base);

    expect(Object.keys(plan).sort()).toEqual([
      "gap",
      "projectId",
      "queries",
      "window",
    ]);
    expect(plan.projectId).toBe(417);
    expect(plan.window).toEqual({
      start: base.start,
      end: base.end,
      partialUtcDayBuckets: [],
    });
    expect(plan.gap).toBeNull();
    expect(plan.queries).toHaveLength(1);
    expect(plan.queries.map(({ name }) => name)).toEqual([
      "page_request_counts_and_recency",
    ]);
    const query = plan.queries[0]!.query.query;
    expect(plan.queries[0]!.query.kind).toBe("HogQLQuery");
    expect(query.trimStart()).toMatch(/^SELECT\b/i);
    expect(query).not.toMatch(/\b(insert|update|delete|drop|alter)\b/i);
    expect(query).toContain(
      "toDateTime64('2026-10-20 00:00:00.000', 3, 'UTC')",
    );
    expect(query).toContain(
      "toDateTime64('2026-10-21 00:00:00.000', 3, 'UTC')",
    );
    expect(query).toMatch(
      /timestamp >= toDateTime64\('2026-10-20 00:00:00\.000', 3, 'UTC'\)\s+AND timestamp < toDateTime64\('2026-10-21 00:00:00\.000', 3, 'UTC'\)/,
    );
    expect(Object.isFrozen(plan)).toBe(true);
    expect(Object.isFrozen(plan.queries)).toBe(true);
    expect(Object.isFrozen(plan.queries[0]?.query)).toBe(true);
  });

  it("groups only native page requests by UTC day and static page category", () => {
    const query = createAnalyticsMonitorPlan(base).queries[0]!.query.query;

    expect(query).toContain("toDate(timestamp, 'UTC') AS utc_day");
    expect(query).toContain("properties.page_category AS page_category");
    expect(query).toContain("count() AS request_count");
    expect(query).toContain(
      "max(toStartOfMinute(timestamp, 'UTC')) AS latest_event_minute",
    );
    expect(query).toContain("event = '$pageview'");
    expect(query).toContain(
      "properties.collection_version = 'page_traffic_v1'",
    );
    expect(query).toContain("properties.measurement_unit = 'document_request'");
    expect(query).toContain(
      "properties.page_category IN ('brand_home', 'product_entry', 'about', 'bridge_story', 'home', 'conversation_index')",
    );
    expect(query).toContain("GROUP BY utc_day, page_category");

    for (const forbidden of [
      "distinct_id",
      "countDistinct",
      "account_created",
      "product_entered",
      "human_message_saved",
      "ai_reply_published",
      "product_operation_failed",
      "relationship_linked",
      "room_invitation_sent",
      "room_invitation_accepted",
      "$current_url",
    ]) {
      expect(query).not.toContain(forbidden);
    }
  });

  it("clips an expired prefix to one UTC calendar year and reports the gap", () => {
    const plan = createAnalyticsMonitorPlan({
      ...base,
      start: "2025-01-01T00:00:00.000Z",
      end: "2026-10-23T12:00:00.000Z",
    });

    expect(plan.window).toEqual({
      start: "2025-10-23T12:00:00.000Z",
      end: "2026-10-23T12:00:00.000Z",
      partialUtcDayBuckets: [
        {
          utcDay: "2025-10-23",
          start: "2025-10-23T12:00:00.000Z",
          end: "2025-10-24T00:00:00.000Z",
        },
        {
          utcDay: "2026-10-23",
          start: "2026-10-23T00:00:00.000Z",
          end: "2026-10-23T12:00:00.000Z",
        },
      ],
    });
    expect(plan.gap).toEqual({
      start: "2025-01-01T00:00:00.000Z",
      end: "2025-10-23T12:00:00.000Z",
      causes: ["one_calendar_year"],
    });
  });

  it("clamps leap-day retention to the prior year's last valid day", () => {
    const plan = createAnalyticsMonitorPlan({
      projectId: 417,
      start: "2023-01-01T00:00:00.000Z",
      end: "2024-02-29T12:00:00.000Z",
      now: "2024-02-29T12:00:00.000Z",
    });

    expect(plan.window.start).toBe("2023-02-28T12:00:00.000Z");
    expect(plan.gap?.causes).toEqual(["one_calendar_year"]);
  });

  it("uses UTC across London daylight-saving boundaries and clips to activation", () => {
    const plan = createAnalyticsMonitorPlan({
      ...base,
      start: "2026-03-28T23:30:00.000Z",
      end: "2026-03-29T02:30:00.000Z",
      now: "2026-03-29T03:00:00.000Z",
      activationStart: "2026-03-29T00:30:00.000Z",
    });

    expect(plan.window).toEqual({
      start: "2026-03-29T00:30:00.000Z",
      end: "2026-03-29T02:30:00.000Z",
      partialUtcDayBuckets: [
        {
          utcDay: "2026-03-29",
          start: "2026-03-29T00:30:00.000Z",
          end: "2026-03-29T02:30:00.000Z",
        },
      ],
    });
    expect(plan.gap).toEqual({
      start: "2026-03-28T23:30:00.000Z",
      end: "2026-03-29T00:30:00.000Z",
      causes: ["activation_start"],
    });
    expect(plan.queries[0]!.query.query).toContain("toDate(timestamp, 'UTC')");
  });

  it("resumes from the last successful end with a UTC-day-aligned overlap under 48 hours", () => {
    const plan = createAnalyticsMonitorPlan({
      ...base,
      start: "2026-10-01T00:00:00.000Z",
      end: "2026-10-23T12:00:00.000Z",
      checkpoint: {
        projectId: 417,
        lastSuccessfulTo: "2026-10-20T12:00:00.000Z",
        findingKeys: [],
      },
    });

    expect(plan.window.start).toBe("2026-10-19T00:00:00.000Z");
    expect(plan.window.end).toBe("2026-10-23T12:00:00.000Z");
    expect(plan.window.partialUtcDayBuckets).toEqual([
      {
        utcDay: "2026-10-23",
        start: "2026-10-23T00:00:00.000Z",
        end: "2026-10-23T12:00:00.000Z",
      },
    ]);
    const overlapMs =
      Date.parse("2026-10-20T12:00:00.000Z") - Date.parse(plan.window.start);
    expect(overlapMs).toBe(36 * 60 * 60 * 1000);
    expect(overlapMs).toBeLessThan(48 * 60 * 60 * 1000);
    expect(plan.gap).toBeNull();
  });

  it("rejects a request with no queryable interval", () => {
    expect(() =>
      createAnalyticsMonitorPlan({
        ...base,
        start: "2024-01-01T00:00:00.000Z",
        end: "2024-02-01T00:00:00.000Z",
      }),
    ).toThrow("Invalid analytics monitor plan input.");
    expect(() =>
      createAnalyticsMonitorPlan({
        ...base,
        activationStart: base.end,
      }),
    ).toThrow("Invalid analytics monitor plan input.");
  });

  it.each([
    { projectId: 0 },
    { projectId: -1 },
    { projectId: 1.5 },
    { projectId: "417" },
    { end: "2026-10-23T12:00:00.001Z" },
    { activationStart: "2026-10-23T12:00:00.001Z" },
    { start: "2026-10-21T00:00:00+01:00" },
    { start: "2026-02-30T00:00:00.000Z" },
    { end: "2026-10-20T00:00:00.000Z" },
    { query: "SELECT * FROM events" },
    { start: "2026-10-20T00:00:00.000Z'); DROP TABLE events;--" },
  ])("rejects malformed, future, or hostile plan input: %#", (overrides) => {
    expect(() => createAnalyticsMonitorPlan({ ...base, ...overrides })).toThrow(
      "Invalid analytics monitor plan input.",
    );
  });

  it("does not expose a hostile getter's error text", () => {
    const hostile = new Proxy(
      { ...base },
      {
        get(target, property, receiver) {
          if (property === "start") throw new Error("private content");
          return Reflect.get(target, property, receiver);
        },
      },
    );

    expect(() => createAnalyticsMonitorPlan(hostile)).toThrow(
      "Invalid analytics monitor plan input.",
    );
  });

  it("rejects cross-project, future, out-of-order, and pre-baseline checkpoints", () => {
    for (const checkpoint of [
      {
        projectId: 418,
        lastSuccessfulTo: "2026-10-20T12:00:00.000Z",
        findingKeys: [],
      },
      {
        projectId: 417,
        lastSuccessfulTo: "2026-10-24T12:00:00.000Z",
        findingKeys: [],
      },
      {
        projectId: 417,
        lastSuccessfulTo: "2026-10-22T00:00:00.000Z",
        findingKeys: [],
      },
      {
        projectId: 417,
        lastSuccessfulTo: "2026-09-30T00:00:00.000Z",
        findingKeys: [],
      },
    ]) {
      expect(() => createAnalyticsMonitorPlan({ ...base, checkpoint })).toThrow(
        "Invalid analytics monitor plan input.",
      );
    }
  });

  it("accepts bounded page-count keys for static categories and run errors", () => {
    const valid = {
      projectId: 417,
      lastSuccessfulTo: "2026-10-20T12:00:00.000Z",
      findingKeys: [
        ...pageCategories.map(
          (category) => `page_request_count:${category}:2026-10-20:2`,
        ),
        "page_request_count:brand_home:2026-10-20:partial:20261020T003000.000Z:20261021T000000.000Z:1",
        "query_unavailable:2026-10-20",
        "query_stale:2026-10-20",
        "owner_action_required:2026-10-20",
      ],
    };
    expect(analyticsMonitorCheckpointSchema.safeParse(valid).success).toBe(
      true,
    );
    expect(
      analyticsMonitorCheckpointSchema.safeParse({
        ...valid,
        findingKeys: Array.from(
          { length: 128 },
          (_, index) => `page_request_count:brand_home:2026-10-20:${index}`,
        ),
      }).success,
    ).toBe(true);

    for (const findingKeys of [
      ["account_created:2026-10-20:1"],
      [
        "product_operation_failed:private_ai_run:temporarily_unavailable:private:2026-10-20:1",
      ],
      ["page_request_count:private:2026-10-20:1"],
      ["page_request_count:unknown_page:2026-10-20:1"],
      ["page_request_count:brand_home:user_private_123:1"],
      [
        "page_request_count:brand_home:2026-10-20:partial:20261021T003000.000Z:20261021T000000.000Z:1",
      ],
      [
        "page_request_count:brand_home:2026-10-20:partial:20260230T003000.000Z:20260301T000000.000Z:1",
      ],
      [
        "page_request_count:brand_home:2026-10-20:2",
        "page_request_count:brand_home:2026-10-20:2",
      ],
      Array.from(
        { length: 129 },
        (_, index) => `page_request_count:brand_home:2026-10-20:${index}`,
      ),
      ["conversation text content"],
    ]) {
      expect(
        analyticsMonitorCheckpointSchema.safeParse({
          ...valid,
          findingKeys,
        }).success,
      ).toBe(false);
    }
  });

  it("rejects an old account checkpoint instead of using it for page catch-up", () => {
    expect(() =>
      createAnalyticsMonitorPlan({
        ...base,
        start: "2026-10-01T00:00:00.000Z",
        checkpoint: {
          projectId: 417,
          lastSuccessfulTo: "2026-10-20T12:00:00.000Z",
          findingKeys: ["account_created:2026-10-20:2"],
        },
      }),
    ).toThrow("Invalid analytics monitor plan input.");
  });
});
