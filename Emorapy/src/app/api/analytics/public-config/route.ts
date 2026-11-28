import { isPublicRequestAnalyticsConfigured } from "@/server/analytics/server-request-analytics";
import { queryResponse } from "@/server/http/api-envelope";
import {
  disabledAnalyticsPublicConfiguration,
  type AnalyticsPublicConfiguration,
} from "@/shared/contracts/analytics-public-configuration";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET() {
  let configuration: AnalyticsPublicConfiguration =
    disabledAnalyticsPublicConfiguration;
  if (process.env.APP_ENV === "production") {
    try {
      configuration = {
        ...disabledAnalyticsPublicConfiguration,
        publicRequestsEnabled: isPublicRequestAnalyticsConfigured({
          APP_ENV: process.env.APP_ENV,
          AUTH_PROVIDER: process.env.AUTH_PROVIDER,
          ANALYTICS_PAGE_TRAFFIC_V1: process.env.ANALYTICS_PAGE_TRAFFIC_V1,
          ANALYTICS_PROVIDER: process.env.ANALYTICS_PROVIDER,
          ANALYTICS_POSTHOG_HOST: process.env.ANALYTICS_POSTHOG_HOST,
          ANALYTICS_POSTHOG_PROJECT_TOKEN:
            process.env.ANALYTICS_POSTHOG_PROJECT_TOKEN,
          ANALYTICS_PUBLIC_VISITOR_POLICY_PROFILE:
            process.env.ANALYTICS_PUBLIC_VISITOR_POLICY_PROFILE,
          ANALYTICS_PUBLIC_VISITOR_POLICY_VERSION:
            process.env.ANALYTICS_PUBLIC_VISITOR_POLICY_VERSION,
        }),
      };
      if (
        configuration.publicRequestsEnabled &&
        process.env.ANALYTICS_COUNTRY_GEOIP_V1 === "enabled"
      ) {
        configuration = { ...configuration, countryGeoipEnabled: true };
      }
    } catch {
      /* Metadata is optional and fails closed without account lookup. */
    }
  }
  const response = queryResponse(configuration);
  response.headers.set("Cache-Control", "no-store");
  return response;
}
