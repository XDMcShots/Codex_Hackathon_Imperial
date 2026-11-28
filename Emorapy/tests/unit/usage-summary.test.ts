import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { UsageSummary } from "@/features/usage/usage-summary";
import type { UsageDisplay } from "@/shared/contracts/usage-display";

function render(state: Parameters<typeof UsageSummary>[0]["state"]) {
  return renderToStaticMarkup(createElement(UsageSummary, { state }));
}

const resetAt = "2026-12-02T00:00:00.000Z";

function display(overrides: Partial<UsageDisplay> = {}): UsageDisplay {
  return {
    remainingPercent: "80.00",
    resetAt,
    capacityState: "available",
    notice: null,
    ...overrides,
  };
}

describe("UsageSummary", () => {
  it("shows the remaining share, UTC reset date, and updating notice", () => {
    const html = render({
      status: "available",
      display: display({ notice: "usage_updating" }),
    });

    expect(html).toContain("80.00% remaining");
    expect(html).toContain('dateTime="2026-12-02T00:00:00.000Z"');
    expect(html).toContain("2 Dec 2026");
    expect(html).toContain("(UTC)");
    expect(html).toContain("Usage is updating.");
  });

  it("shows a settled lower percentage", () => {
    const html = render({
      status: "available",
      display: display({ remainingPercent: "77.00" }),
    });

    expect(html).toContain("77.00% remaining");
  });

  it("keeps positive balance visible while usage is held", () => {
    const html = render({
      status: "available",
      display: display({
        remainingPercent: "13.42",
        capacityState: "held",
        notice: "work_in_progress",
      }),
    });

    expect(html).toContain("13.42% remaining");
    expect(html).toContain("temporarily held");
  });

  it("shows a reconciliation notice", () => {
    const html = render({
      status: "available",
      display: display({
        remainingPercent: "13.42",
        capacityState: "held",
        notice: "usage_reconciliation_required",
      }),
    });

    expect(html).toContain("13.42% remaining");
    expect(html).toContain("Usage needs review.");
    expect(html).not.toContain("temporarily held");
  });

  it("distinguishes actual exhaustion from a rounded zero percent", () => {
    const exhausted = render({
      status: "available",
      display: display({
        remainingPercent: "0.00",
        capacityState: "exhausted",
      }),
    });
    const rounded = render({
      status: "available",
      display: display({
        remainingPercent: "0.00",
        capacityState: "available",
      }),
    });

    expect(exhausted).toContain("Allowance exhausted");
    expect(rounded).toContain("0.00% remaining");
    expect(rounded).not.toContain("Allowance exhausted");
  });

  it("does not show a percentage for a zero grant", () => {
    const html = render({
      status: "available",
      display: display({ remainingPercent: null, capacityState: "zero_grant" }),
    });

    expect(html).toContain("No usage allowance is available");
    expect(html).not.toContain("% remaining");
  });

  it("keeps unsubscribed and unavailable states distinct", () => {
    const unsubscribed = render({ status: "unsubscribed" });
    const unavailable = render({ status: "unavailable" });

    expect(unsubscribed).toContain("No active subscription");
    expect(unavailable).toContain("Usage is currently unavailable");
    expect(unavailable).not.toContain("No active subscription");
  });
});
