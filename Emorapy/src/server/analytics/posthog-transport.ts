import { z } from "zod";
import { validCountryGeoipIp } from "@/server/analytics/country-geoip";

import { projectPostHogAnalyticsEvent } from "@/server/analytics/posthog-projection";

export type PostHogTransportResult = Readonly<{
  /** A 2xx Capture API response only; it is not a durability guarantee. */
  status: "sent" | "not_sent";
}>;

export type PostHogTransportConfig = Readonly<{
  enabled: boolean;
  host: string;
  projectToken: string;
}>;

const euHost = "https://eu.i.posthog.com";
const captureEndpoint = `${euHost}/i/v0/e/`;
const captureTimeoutMs = 1500;

const configSchema = z
  .object({
    enabled: z.boolean(),
    host: z.literal(euHost),
    projectToken: z.string().regex(/^phc_[A-Za-z0-9_-]+$/),
  })
  .strict();

function configuredProjectToken(config: unknown): string | null {
  try {
    const parsed = configSchema.safeParse(config);
    if (!parsed.success || !parsed.data.enabled) return null;
    return parsed.data.projectToken;
  } catch {
    return null;
  }
}

const notSent = Object.freeze({ status: "not_sent" } as const);
const sent = Object.freeze({ status: "sent" } as const);

/**
 * Creates a one-shot, best-effort PostHog Capture API transport. The only
 * configured host is EU; credentials, redirects and retries are excluded.
 * Country-only IP context is ephemeral and never part of the product event.
 */
export function createPostHogCaptureTransport(
  config: PostHogTransportConfig | null | undefined,
  fetchImpl: typeof globalThis.fetch = globalThis.fetch,
) {
  const apiKey = configuredProjectToken(config);
  const request = typeof fetchImpl === "function" ? fetchImpl : null;

  return Object.freeze({
    async send(
      event: unknown,
      context?: { countryGeoipIp: string },
    ): Promise<PostHogTransportResult> {
      if (apiKey === null || request === null) return notSent;

      try {
        const projection = projectPostHogAnalyticsEvent(event);
        if (projection === null) return notSent;
        const countryGeoipIp = validCountryGeoipIp(context?.countryGeoipIp);

        // The projection UUID stays local; the raw Capture API wire has no
        // documented event UUID or deduplication field.
        const body = JSON.stringify({
          api_key: apiKey,
          event: projection.event,
          distinct_id: projection.distinctId,
          timestamp: projection.timestamp.toISOString(),
          properties: {
            ...projection.properties,
            ...(countryGeoipIp
              ? { $ip: countryGeoipIp, emorapy_country_geoip: "v1" }
              : {}),
          },
        });

        const response = await request(captureEndpoint, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body,
          credentials: "omit",
          redirect: "error",
          signal: AbortSignal.timeout(captureTimeoutMs),
        });

        return response.ok ? sent : notSent;
      } catch {
        // Optional analytics must not affect a committed product action.
        return notSent;
      }
    },
  });
}
