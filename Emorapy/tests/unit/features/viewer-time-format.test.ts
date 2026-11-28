import { describe, expect, it } from "vitest";

import { formatViewerDate } from "@/features/time/viewer-time-format";

const lateUtcEvening = "2026-10-23T23:30:00.000Z";
const now = new Date("2026-10-24T12:00:00.000Z");

describe("[EMO-TASK-UX-009][X3-14][C-11] viewer-local display dates", () => {
  it("shows the viewer's own day rather than the UTC day", () => {
    expect(formatViewerDate(lateUtcEvening, "Asia/Taipei", now)).toBe("24 Oct");
    expect(formatViewerDate(lateUtcEvening, "Pacific/Pago_Pago", now)).toBe(
      "23 Oct",
    );
  });

  it("falls back to UTC before the browser zone is known", () => {
    expect(formatViewerDate(lateUtcEvening, null, now)).toBe("23 Oct");
  });

  it("adds the year only when it is not the viewer's current year", () => {
    expect(
      formatViewerDate(
        "2025-12-31T20:00:00.000Z",
        "UTC",
        new Date("2026-01-02T00:00:00.000Z"),
      ),
    ).toBe("31 Dec 2025");
    expect(
      formatViewerDate(
        "2025-12-31T20:00:00.000Z",
        "Asia/Taipei",
        new Date("2026-01-02T00:00:00.000Z"),
      ),
    ).toBe("1 Jan");
  });

  it("can always include the year", () => {
    expect(
      formatViewerDate(lateUtcEvening, "Asia/Taipei", now, { year: "always" }),
    ).toBe("24 Oct 2026");
  });
});
