"use client";

import { useMemo, useSyncExternalStore } from "react";

import {
  createMessageTimeFormatter,
  describeViewerInstant,
  formatViewerDate,
} from "./viewer-time-format";

function subscribeToViewerTimeZone(onStoreChange: () => void) {
  window.addEventListener("focus", onStoreChange);
  return () => window.removeEventListener("focus", onStoreChange);
}

function getBrowserTimeZone() {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
}

function getServerTimeZone(): null {
  return null;
}

// UTC while server rendering and hydrating; the browser zone afterwards.
export function useViewerTimeZone() {
  return useSyncExternalStore<string | null>(
    subscribeToViewerTimeZone,
    getBrowserTimeZone,
    getServerTimeZone,
  );
}

export function LocalDate({
  value,
  year = "auto",
}: Readonly<{ value: string; year?: "auto" | "always" }>) {
  const timeZone = useViewerTimeZone();
  return (
    <time dateTime={value} title={describeViewerInstant(value, timeZone)}>
      {formatViewerDate(value, timeZone, new Date(), { year })}
    </time>
  );
}

export function MessageTime({
  value,
  className,
}: Readonly<{ value: string; className?: string | undefined }>) {
  const timeZone = useViewerTimeZone();
  const format = useMemo(
    () => createMessageTimeFormatter(timeZone),
    [timeZone],
  );
  const formatted = format(value);
  return (
    <time
      className={className}
      dateTime={value}
      title={formatted.description}
      aria-label={formatted.description}
    >
      {formatted.label}
    </time>
  );
}
