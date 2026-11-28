import { z } from "zod";

const projectIdSchema = z
  .number()
  .int()
  .positive()
  .refine(Number.isSafeInteger);
const utcTimestampSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/)
  .refine((value) => {
    const date = new Date(value);
    return (
      Number.isFinite(date.getTime()) &&
      date.getUTCFullYear() > 0 &&
      date.toISOString() === value
    );
  });

const findingDate = "\\d{4}-\\d{2}-\\d{2}";
const findingCount = "(?:0|[1-9]\\d{0,14})";
const findingTimestamp = "\\d{8}T\\d{6}\\.\\d{3}Z";
const partialBucket = `(?::partial:(${findingTimestamp}):(${findingTimestamp}))?`;
const pageCategories = [
  "brand_home",
  "product_entry",
  "about",
  "bridge_story",
  "home",
  "conversation_index",
] as const;
const pageCategoryPattern = `(?:${pageCategories.join("|")})`;
const pageCountFindingKey = new RegExp(
  `^page_request_count:${pageCategoryPattern}:(${findingDate})${partialBucket}:${findingCount}$`,
);
const runFindingKey = new RegExp(
  `^(?:query_unavailable|query_stale|owner_action_required):(${findingDate})$`,
);

function isCalendarDay(value: string | undefined) {
  if (!value) return false;
  const timestamp = new Date(`${value}T00:00:00.000Z`);
  return (
    Number.isFinite(timestamp.getTime()) &&
    timestamp.getUTCFullYear() > 0 &&
    timestamp.toISOString().slice(0, 10) === value
  );
}

function isSafeAggregateFindingKey(value: string) {
  const pageMatch = pageCountFindingKey.exec(value);
  if (pageMatch) {
    const day = pageMatch[1];
    const baselineStart = pageMatch[2];
    const baselineEnd = pageMatch[3];
    if (!day || !isCalendarDay(day)) return false;
    if (baselineStart === undefined && baselineEnd === undefined) return true;
    if (baselineStart === undefined || baselineEnd === undefined) return false;

    const start = timestampFromFindingKey(baselineStart);
    const end = timestampFromFindingKey(baselineEnd);
    if (
      !utcTimestampSchema.safeParse(start).success ||
      !utcTimestampSchema.safeParse(end).success
    ) {
      return false;
    }
    const startMs = Date.parse(start);
    const endMs = Date.parse(end);
    const dayStartMs = Date.parse(`${day}T00:00:00.000Z`);
    return (
      endMs > startMs && startMs >= dayStartMs && endMs <= dayStartMs + dayMs
    );
  }

  const runMatch = runFindingKey.exec(value);
  return runMatch !== null && isCalendarDay(runMatch[1]);
}

function timestampFromFindingKey(value: string) {
  return `${value.slice(0, 4)}-${value.slice(4, 6)}-${value.slice(6, 8)}T${value.slice(9, 11)}:${value.slice(11, 13)}:${value.slice(13, 15)}.${value.slice(16, 19)}Z`;
}

const findingKeySchema = z.string().max(256).refine(isSafeAggregateFindingKey);

export const analyticsMonitorCheckpointSchema = z
  .object({
    projectId: projectIdSchema,
    lastSuccessfulTo: utcTimestampSchema,
    findingKeys: z
      .array(findingKeySchema)
      .max(128)
      .superRefine((keys, context) => {
        if (new Set(keys).size !== keys.length) {
          context.addIssue({
            code: "custom",
            message: "Finding keys must be unique.",
          });
        }
      }),
  })
  .strict();

export type AnalyticsMonitorCheckpoint = z.infer<
  typeof analyticsMonitorCheckpointSchema
>;

const planInputSchema = z
  .object({
    projectId: projectIdSchema,
    start: utcTimestampSchema,
    end: utcTimestampSchema,
    now: utcTimestampSchema,
    activationStart: utcTimestampSchema.optional(),
    checkpoint: analyticsMonitorCheckpointSchema.optional(),
  })
  .strict();

type PlanInput = z.infer<typeof planInputSchema>;

type GapCause = "one_calendar_year" | "activation_start";

export type AnalyticsMonitorPlan = Readonly<{
  projectId: number;
  queries: readonly Readonly<{
    name: string;
    query: Readonly<{ kind: "HogQLQuery"; query: string }>;
  }>[];
  window: Readonly<{
    start: string;
    end: string;
    partialUtcDayBuckets: readonly Readonly<{
      utcDay: string;
      start: string;
      end: string;
    }>[];
  }>;
  gap: Readonly<{
    start: string;
    end: string;
    causes: readonly GapCause[];
  }> | null;
}>;

const dayMs = 24 * 60 * 60 * 1000;

function subtractOneCalendarYear(value: Date) {
  const target = new Date(value);
  const day = target.getUTCDate();
  const targetYear = target.getUTCFullYear() - 1;
  const month = target.getUTCMonth();
  const daysInMonth =
    month === 1
      ? targetYear % 4 === 0 &&
        (targetYear % 100 !== 0 || targetYear % 400 === 0)
        ? 29
        : 28
      : [3, 5, 8, 10].includes(month)
        ? 30
        : 31;

  target.setUTCDate(1);
  target.setUTCFullYear(targetYear);
  target.setUTCDate(Math.min(day, daysInMonth));
  return target;
}

function formatQueryTimestamp(value: string) {
  return `${value.slice(0, 10)} ${value.slice(11, 23)}`;
}

function sqlList(values: readonly string[]) {
  return values.map((value) => `'${value}'`).join(", ");
}

function utcDayStart(timestampMs: number) {
  const date = new Date(timestampMs);
  date.setUTCHours(0, 0, 0, 0);
  return date.getTime();
}

function partialUtcDayBuckets(start: string, end: string) {
  const startMs = Date.parse(start);
  const endMs = Date.parse(end);
  const firstDayStart = utcDayStart(startMs);
  const lastDayStart = utcDayStart(endMs - 1);
  const dayStarts =
    firstDayStart === lastDayStart
      ? [firstDayStart]
      : [firstDayStart, lastDayStart];

  return Object.freeze(
    dayStarts.flatMap((dayStart) => {
      const bucketStart = Math.max(startMs, dayStart);
      const bucketEnd = Math.min(endMs, dayStart + dayMs);
      if (bucketStart === dayStart && bucketEnd === dayStart + dayMs) {
        return [];
      }
      return [
        Object.freeze({
          utcDay: new Date(dayStart).toISOString().slice(0, 10),
          start: new Date(bucketStart).toISOString(),
          end: new Date(bucketEnd).toISOString(),
        }),
      ];
    }),
  );
}

function hogqlQuery(name: string, query: string) {
  return Object.freeze({
    name,
    query: Object.freeze({ kind: "HogQLQuery" as const, query }),
  });
}

function queryCatalog(start: string, end: string) {
  const startSql = formatQueryTimestamp(start);
  const endSql = formatQueryTimestamp(end);
  const timePredicate = `timestamp >= toDateTime64('${startSql}', 3, 'UTC')\n  AND timestamp < toDateTime64('${endSql}', 3, 'UTC')`;

  return Object.freeze([
    hogqlQuery(
      "page_request_counts_and_recency",
      `SELECT\n  toDate(timestamp, 'UTC') AS utc_day,\n  properties.page_category AS page_category,\n  count() AS request_count,\n  max(toStartOfMinute(timestamp, 'UTC')) AS latest_event_minute\nFROM events\nWHERE ${timePredicate}\n  AND event = '$pageview'\n  AND properties.collection_version = 'page_traffic_v1'\n  AND properties.measurement_unit = 'document_request'\n  AND properties.page_category IN (${sqlList(pageCategories)})\nGROUP BY utc_day, page_category\nORDER BY utc_day ASC, page_category ASC`,
    ),
  ]);
}

function invalidPlanInput(): never {
  throw new TypeError("Invalid analytics monitor plan input.");
}

function safeParsePlanInput(input: unknown) {
  try {
    return planInputSchema.safeParse(input);
  } catch {
    return null;
  }
}

export function createAnalyticsMonitorPlan(
  input: unknown,
): AnalyticsMonitorPlan {
  const parsed = safeParsePlanInput(input);
  if (!parsed?.success) return invalidPlanInput();

  const values: PlanInput = parsed.data;
  const startMs = Date.parse(values.start);
  const endMs = Date.parse(values.end);
  const nowDate = new Date(values.now);
  const nowMs = nowDate.getTime();
  const activationMs = values.activationStart
    ? Date.parse(values.activationStart)
    : Number.NEGATIVE_INFINITY;
  const checkpoint = values.checkpoint;
  const checkpointMs = checkpoint
    ? Date.parse(checkpoint.lastSuccessfulTo)
    : Number.NEGATIVE_INFINITY;

  if (
    endMs <= startMs ||
    endMs > nowMs ||
    activationMs > nowMs ||
    (checkpoint &&
      (checkpoint.projectId !== values.projectId ||
        checkpointMs > nowMs ||
        checkpointMs > endMs ||
        checkpointMs < startMs))
  ) {
    return invalidPlanInput();
  }

  const retentionFloor = subtractOneCalendarYear(nowDate);
  const retentionFloorMs = retentionFloor.getTime();
  const queryableStartMs = Math.max(startMs, retentionFloorMs, activationMs);
  const resumeStartMs = checkpoint
    ? Math.max(queryableStartMs, utcDayStart(checkpointMs - dayMs))
    : queryableStartMs;

  if (resumeStartMs >= endMs) return invalidPlanInput();

  const causes: GapCause[] = [];
  if (retentionFloorMs > startMs) causes.push("one_calendar_year");
  if (activationMs > startMs && activationMs >= retentionFloorMs) {
    causes.push("activation_start");
  }

  const queryStart = new Date(resumeStartMs).toISOString();
  const window = Object.freeze({
    start: queryStart,
    end: values.end,
    partialUtcDayBuckets: partialUtcDayBuckets(queryStart, values.end),
  });
  const gap =
    queryableStartMs > startMs
      ? Object.freeze({
          start: values.start,
          end: new Date(queryableStartMs).toISOString(),
          causes: Object.freeze(causes),
        })
      : null;

  return Object.freeze({
    projectId: values.projectId,
    queries: queryCatalog(window.start, window.end),
    window,
    gap,
  });
}
