import { describe, expect, it } from "vitest";

import { createMessageTimeFormatter } from "@/features/time/viewer-time-format";

describe("Shared Room message time", () => {
  it("labels the stable server/hydration fallback as UTC", () => {
    const result = createMessageTimeFormatter(null)("2026-10-19T17:46:49.545Z");
    expect(result.label).toBe("5:46 PM UTC");
    expect(result.description).toContain("Oct 19, 2026");
    expect(result.description).toContain("(UTC)");
  });

  it.each([
    ["2026-10-19T17:46:49.545Z", "Europe/London", "6:46 PM", "Oct 19, 2026"],
    ["2026-12-19T17:46:49.545Z", "Europe/London", "5:46 PM", "Dec 19, 2026"],
    [
      "2026-10-19T00:15:00.000Z",
      "America/Los_Angeles",
      "5:15 PM",
      "Oct 18, 2026",
    ],
    [
      "2026-12-19T00:15:00.000Z",
      "America/Los_Angeles",
      "4:15 PM",
      "Dec 18, 2026",
    ],
    ["2026-10-19T17:46:49.545Z", "Asia/Kolkata", "11:16 PM", "Oct 19, 2026"],
    ["2026-10-19T17:46:49.545Z", "UTC", "5:46 PM", "Oct 19, 2026"],
  ])(
    "formats %s in %s without using the server timezone",
    (instant, zone, label, date) => {
      const result = createMessageTimeFormatter(zone)(instant);
      expect(result.label).toBe(label);
      expect(result.description).toContain(date);
      expect(result.description).toContain(`(${zone})`);
    },
  );

  it("disambiguates the repeated local hour at the end of daylight saving", () => {
    const format = createMessageTimeFormatter("Europe/London");
    const before = format("2026-10-25T00:30:00.000Z");
    const after = format("2026-10-25T01:30:00.000Z");
    expect(before.label).toBe("1:30 AM");
    expect(after.label).toBe("1:30 AM");
    expect(before.description).toContain("GMT+01:00");
    expect(after.description).toMatch(/GMT(?:\+00:00)? \(Europe\/London\)/);
    expect(before.description).not.toBe(after.description);
  });
});
