export function formatSharedLongHistoryAuthorityDate(value: string) {
  return `${new Date(value).toLocaleString("en-GB", {
    dateStyle: "long",
    timeStyle: "short",
    timeZone: "UTC",
  })} UTC`;
}
