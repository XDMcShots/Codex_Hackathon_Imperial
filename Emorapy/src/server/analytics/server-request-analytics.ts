import { randomBytes } from "node:crypto";
import { readCountryGeoipIp } from "@/server/analytics/country-geoip";
import {
  classifyDocumentAnalyticsRequest,
  publicRequestAnalyticsPreference,
} from "@/server/analytics/document-request-analytics";
import { createPostHogCaptureTransport } from "@/server/analytics/posthog-transport";
import { parsePageTrafficEnvironment } from "@/server/config/analytics-environment";
import {
  productAnalyticsEventSchema,
  type ProductAnalyticsEvent,
} from "@/shared/contracts/product-analytics";

type RequestInput = {
  method: string;
  url: string;
  headers: Pick<Headers, "get">;
};
type Options = {
  source?: Readonly<Record<string, string | undefined>>;
  send?: (
    event: ProductAnalyticsEvent,
    context?: { countryGeoipIp: string },
  ) => Promise<{ status: "sent" | "not_sent" }>;
  now?: () => Date;
  entropy?: () => Uint8Array;
};
export function isServerRequestObservationEnabled(
  source: Readonly<Record<string, string | undefined>> = process.env,
) {
  return (
    source.APP_ENV === "production" &&
    source.AUTH_PROVIDER === "clerk" &&
    source.ANALYTICS_PAGE_TRAFFIC_V1 === "enabled"
  );
}
export function isPublicRequestAnalyticsConfigured(
  source: Readonly<Record<string, string | undefined>> = process.env,
) {
  try {
    if (!isServerRequestObservationEnabled(source)) return false;
    const environment = parsePageTrafficEnvironment(source);
    return (
      environment.provider.status === "configured" &&
      environment.publicVisitor.status === "configured" &&
      environment.publicVisitor.policyProfile === "qualified-no-consent"
    );
  } catch {
    return false;
  }
}
async function recordDocumentRequest(
  request: RequestInput,
  expectedLane: "public_visitor" | "account_activity",
  options: Options,
) {
  const notSent = { status: "not_sent" as const };
  try {
    const source = options.source ?? process.env;
    if (!isPublicRequestAnalyticsConfigured(source)) return notSent;
    const observed = classifyDocumentAnalyticsRequest(request);
    if (!observed || observed.lane !== expectedLane) return notSent;
    const preference = publicRequestAnalyticsPreference(request.headers);
    if (preference !== "unset" && preference !== "allowed") return notSent;
    const environment = parsePageTrafficEnvironment(source);
    if (environment.provider.status !== "configured") return notSent;
    const entropy = options.entropy ?? (() => randomBytes(32));
    const token = () => {
      const bytes = entropy();
      if (!(bytes instanceof Uint8Array) || bytes.byteLength !== 32)
        throw new TypeError("Invalid request analytics entropy.");
      return Buffer.from(bytes).toString("base64url");
    };
    const observedAt = (options.now ?? (() => new Date()))();
    const event = productAnalyticsEventSchema.parse({
      event: "page_request_observed",
      occurredAt: new Date(
        Math.floor(observedAt.getTime() / 60_000) * 60_000,
      ).toISOString(),
      distinctId: `pa_request_v1_${token()}`,
      dedupeToken: `pa_event_v1_${token()}`,
      properties: {
        pageCategory: observed.pageCategory,
        collectionVersion: "page_traffic_v1",
      },
    });
    const send =
      options.send ??
      createPostHogCaptureTransport({
        enabled: true,
        host: environment.provider.host,
        projectToken: environment.provider.projectToken,
      }).send;
    const countryGeoipIp = readCountryGeoipIp(request.headers, source);
    return countryGeoipIp
      ? await send(event, { countryGeoipIp })
      : await send(event);
  } catch {
    return notSent;
  }
}
export function recordPublicDocumentRequest(
  request: RequestInput,
  options: Options = {},
) {
  return recordDocumentRequest(request, "public_visitor", options);
}
/** Internal call only, after the owning page has authorized and read its data. */
export function recordAuthorizedDocumentRequest(
  input: {
    pageCategory: "home" | "conversation_index";
    headers: Pick<Headers, "get">;
  },
  options: Options = {},
) {
  const pathname = input.pageCategory === "home" ? "/home" : "/chats";
  return recordDocumentRequest(
    {
      method: "GET",
      url: `https://emorapy.com${pathname}`,
      headers: input.headers,
    },
    "account_activity",
    options,
  );
}
export function schedulePublicDocumentRequest(
  request: RequestInput,
  lifetime?: { waitUntil: (promise: Promise<unknown>) => void },
) {
  try {
    const work = recordPublicDocumentRequest(request);
    if (lifetime) lifetime.waitUntil(work);
    else void work.catch(() => undefined);
  } catch {
    /* Optional observation must not change the response. */
  }
}
