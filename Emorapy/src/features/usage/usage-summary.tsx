import type { ReactNode } from "react";

import { formatViewerDate } from "@/features/time/viewer-time-format";
import type { UsageDisplay } from "@/shared/contracts/usage-display";

export type UsageSummaryState =
  | Readonly<{ status: "available"; display: UsageDisplay }>
  | Readonly<{ status: "unsubscribed" }>
  | Readonly<{ status: "unavailable" }>;

type UsageSummaryProps = Readonly<{ state: UsageSummaryState }>;

function noticeText(display: UsageDisplay): string | null {
  if (display.notice === "usage_reconciliation_required") {
    return "Usage needs review.";
  }
  if (display.notice === "work_in_progress") {
    return "Some usage is temporarily held while work is in progress.";
  }
  if (display.notice === "usage_updating") return "Usage is updating.";
  return null;
}

export function UsageSummary({ state }: UsageSummaryProps) {
  const content: ReactNode =
    state.status === "unsubscribed" ? (
      <p>No active subscription.</p>
    ) : state.status === "unavailable" ? (
      <p>Usage is currently unavailable.</p>
    ) : (
      <AvailableUsage display={state.display} />
    );

  return (
    <section aria-label="Usage summary">
      <div aria-live="polite" aria-atomic="true">
        {content}
      </div>
    </section>
  );
}

function AvailableUsage({ display }: Readonly<{ display: UsageDisplay }>) {
  const notice = noticeText(display);

  return (
    <>
      {display.capacityState === "zero_grant" ? (
        <p>No usage allowance is available for this period.</p>
      ) : display.remainingPercent === null ? null : (
        <p>
          <strong>{display.remainingPercent}% remaining</strong>
        </p>
      )}
      <p>
        Reset date:{" "}
        <time dateTime={display.resetAt}>
          {formatViewerDate(display.resetAt, "UTC", new Date(), {
            year: "always",
          })}
        </time>{" "}
        (UTC)
      </p>
      {display.capacityState === "exhausted" ? (
        <p>Allowance exhausted for this period.</p>
      ) : null}
      {notice ? <p>{notice}</p> : null}
    </>
  );
}
