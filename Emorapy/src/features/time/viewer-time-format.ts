// Display formatting for times that are not shared authority dates. Authority
// dates keep their explicit UTC label under the language contract.

type DateParts = Readonly<{ day: string; month: string; year: string }>;

function dateParts(value: Date, timeZone: string): DateParts {
  const parts = new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone,
  }).formatToParts(value);
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((item) => item.type === type)?.value ?? "";
  return { day: part("day"), month: part("month"), year: part("year") };
}

export function formatViewerDate(
  value: string,
  timeZone: string | null,
  now: Date = new Date(),
  options: Readonly<{ year?: "auto" | "always" }> = {},
) {
  const zone = timeZone ?? "UTC";
  const date = dateParts(new Date(value), zone);
  const showYear =
    options.year === "always" || date.year !== dateParts(now, zone).year;
  return showYear
    ? `${date.day} ${date.month} ${date.year}`
    : `${date.day} ${date.month}`;
}

export function describeViewerInstant(value: string, timeZone: string | null) {
  const zone = timeZone ?? "UTC";
  return `${new Intl.DateTimeFormat("en-GB", {
    dateStyle: "long",
    timeStyle: "short",
    timeZone: zone,
  }).format(new Date(value))} (${zone})`;
}

export function createMessageTimeFormatter(timeZone: string | null) {
  const displayTimeZone = timeZone ?? "UTC";
  const labelFormatter = new Intl.DateTimeFormat("en-US", {
    hour: "numeric",
    minute: "2-digit",
    timeZone: displayTimeZone,
  });
  const descriptionFormatter = new Intl.DateTimeFormat("en-US", {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZone: displayTimeZone,
    timeZoneName: "longOffset",
  });

  return (value: string) => {
    const instant = new Date(value);
    const label = labelFormatter.format(instant);
    return {
      label: timeZone === null ? `${label} UTC` : label,
      description: `${descriptionFormatter.format(instant)} (${displayTimeZone})`,
    };
  };
}
