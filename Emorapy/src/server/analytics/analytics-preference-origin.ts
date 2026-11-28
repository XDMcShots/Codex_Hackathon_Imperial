/** Preference-only CSRF boundary; never trust client forwarding headers. */
export function hasAnalyticsPreferenceOrigin(
  request: { url: string; headers: Pick<Headers, "get"> },
  source: Readonly<Record<string, string | undefined>> = process.env,
): boolean {
  try {
    const configured = source.APP_BASE_URL;
    if (source.APP_ENV === "production" && configured === undefined)
      return false;
    const base = new URL(configured ?? request.url);
    if (
      !["http:", "https:"].includes(base.protocol) ||
      base.username !== "" ||
      base.password !== "" ||
      (source.APP_ENV === "production" && base.protocol !== "https:")
    )
      return false;
    return request.headers.get("origin") === base.origin;
  } catch {
    return false;
  }
}
