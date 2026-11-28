import { afterEach, describe, expect, it, vi } from "vitest";

import { formatSharedLongHistoryAuthorityDate } from "@/features/room/shared-long-history-date";

const cases = [
  ["2026-01-01T00:15:30.000Z", "1 January 2026 at 00:15 UTC"],
  ["2026-10-25T00:30:00.000Z", "25 October 2026 at 00:30 UTC"],
  ["2026-10-25T01:30:00.000Z", "25 October 2026 at 01:30 UTC"],
  ["2026-12-31T23:59:59.999Z", "31 December 2026 at 23:59 UTC"],
  ["2027-01-01T00:00:00.000Z", "1 January 2027 at 00:00 UTC"],
  ["2026-10-21T08:30:00+08:00", "21 October 2026 at 00:30 UTC"],
] as const;

afterEach(() => {
  vi.unstubAllEnvs();
});

describe.each(["UTC", "Asia/Hong_Kong", "America/Los_Angeles"])(
  "Shared Long History authority dates in a %s runtime",
  (runtimeTimeZone) => {
    it.each(cases)("renders %s as %s", (instant, expected) => {
      vi.stubEnv("TZ", runtimeTimeZone);
      expect(formatSharedLongHistoryAuthorityDate(instant)).toBe(expected);
    });
  },
);
