"use client";

import type { AnalyticsPublicConfiguration } from "@/shared/contracts/analytics-public-configuration";
import { PublicRequestPreferences } from "@/features/analytics/public-request-preferences";
import { useRuntimeAnalyticsSnapshot } from "@/features/analytics/runtime-analytics";

export function AnalyticsPrivacyDisclosure() {
  const snapshot = useRuntimeAnalyticsSnapshot();
  if (!snapshot || snapshot.pathname !== "/privacy") return null;
  return (
    <AnalyticsPrivacyDisclosureContent configuration={snapshot.configuration} />
  );
}

export function AnalyticsPrivacyDisclosureContent({
  configuration,
}: Readonly<{ configuration: AnalyticsPublicConfiguration }>) {
  const countryGeoipEnabled =
    configuration.publicRequestsEnabled && configuration.countryGeoipEnabled;
  return (
    <>
      <section aria-labelledby="analytics-privacy-disclosure">
        <h2 id="analytics-privacy-disclosure">Analytics and privacy</h2>
        <p>
          Page-request analytics is{" "}
          {configuration.publicRequestsEnabled
            ? "configured"
            : "not currently configured"}{" "}
          for this environment. When page-request statistics are active,
          eligible requests are counted unless you reject them here. Your choice
          applies to six fixed page categories: Brand Home, Product Entry,
          About, Bridge story, and the signed-in Home and Chats pages.
        </p>
        <p>
          We use these limited page-request statistics to understand which pages
          are requested and improve our website and service. Where this involves
          personal data, our basis is our legitimate interests in making those
          improvements. We do not use these counts to make decisions about
          individuals or for advertising.
        </p>
        {configuration.publicRequestsEnabled ? (
          <p>
            If enabled in this environment, eligible page-request counts are
            sent to PostHog Cloud EU. The service also receives connection
            details when EMORAPY sends these counts. EU hosting does not mean
            every processing step stays in the EU.
          </p>
        ) : null}
        {countryGeoipEnabled ? (
          <p>
            To understand which countries our page requests come from and
            improve our service, we send your IP address with eligible counts to
            the analytics provider. It uses the address to estimate the country,
            then removes the IP address before storing the analytics event. We
            retain only the country as location information, not the city,
            postal code or coordinates. This is an estimate based on your
            internet connection; VPNs and proxies can change the result. We do
            not request your device&apos;s location permission. Rejecting
            page-request analytics below also stops this country lookup.
          </p>
        ) : null}
        <p>
          These are page-request counts, not unique people, sessions,
          registrations or engagement. Reloads can count again. Some page
          activity may not produce a count, and automated traffic can affect
          totals.
        </p>
        <p>
          We do not link these counts to your account or a unique visitor, or
          build individual profiles. We do not include{" "}
          {countryGeoipEnabled ? "" : "your IP address, "}browser information,
          the page you came from, link details, cookie values or conversation
          content. We do not record sessions or use heatmaps.
        </p>
        <p>
          Reports cover up to one year. While page-request statistics are
          active, we review every 90 days whether they are still needed. This is
          not an automatic deletion deadline for the provider or its backups.
          Rejecting page-request analytics stops new eligible counts after your
          choice is saved, but does not delete earlier records. Your choice is
          saved in a cookie in your browser for up to 180 days. The cookie
          stores only your choice; we do not set it simply because you visit,
          and it is not used to identify an account or visitor. Your choice does
          not limit use of EMORAPY. For questions, objections or data requests,
          see our <a href="#support">Contact section</a>.
        </p>
        <PublicRequestPreferences />
      </section>
    </>
  );
}
