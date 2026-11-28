import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import PrivacyPage from "@/app/privacy/page";
import { AnalyticsPrivacyDisclosureContent } from "@/features/analytics/analytics-privacy-disclosure";
import {
  PublicRequestPreferences,
  readPublicRequestChoice,
  writePublicRequestChoice,
} from "@/features/analytics/public-request-preferences";
import {
  disabledAnalyticsPublicConfiguration,
  type AnalyticsPublicConfiguration,
} from "@/shared/contracts/analytics-public-configuration";

function configuration(
  publicRequestsEnabled: boolean,
  accountActivityEnabled: boolean,
  accountControlsAvailable = accountActivityEnabled,
): AnalyticsPublicConfiguration {
  return {
    publicVisitor: disabledAnalyticsPublicConfiguration.publicVisitor,
    publicRequestsEnabled,
    accountActivityEnabled,
    accountControlsAvailable,
  };
}

describe("[EMO-ANA-NOTICE-001][NFR-PRIV-002] server analytics privacy disclosure", () => {
  it("discloses country lookup and IP processing without adding a new user control", () => {
    const html = renderToStaticMarkup(
      createElement(AnalyticsPrivacyDisclosureContent, {
        configuration: {
          ...configuration(true, false),
          countryGeoipEnabled: true,
        },
      }),
    );
    expect(html).toContain("send your IP address");
    expect(html).toContain(
      "removes the IP address before storing the analytics event",
    );
    expect(html).toContain("only the country");
    expect(html).not.toContain("We do not include your IP address");
    expect(html.match(/Reject page-request analytics/g)).toHaveLength(1);
    expect(html.match(/Allow page-request analytics/g)).toHaveLength(1);
    expect(html).toContain("Your choice does not limit use of EMORAPY");
  });
  it("describes the approved purpose, basis, default, six-page scope, and provider limits", () => {
    const html = renderToStaticMarkup(
      createElement(AnalyticsPrivacyDisclosureContent, {
        configuration: configuration(true, false),
      }),
    );
    expect(html).toContain(
      "We use these limited page-request statistics to understand which pages are requested and improve our website and service",
    );
    expect(html).toContain(
      "Where this involves personal data, our basis is our legitimate interests",
    );
    expect(html).toContain(
      "eligible requests are counted unless you reject them",
    );
    expect(html).toContain(
      "We do not use these counts to make decisions about individuals or for advertising",
    );
    expect(html).toContain("six fixed page categories");
    expect(html).toContain("Brand Home");
    expect(html).toContain("Product Entry");
    expect(html).toContain("About");
    expect(html).toContain("Bridge story");
    expect(html).toContain("Home and Chats");
    expect(html.match(/PostHog/g)).toHaveLength(1);
    expect(html).toContain(
      "If enabled in this environment, eligible page-request counts are sent to PostHog Cloud EU",
    );
    expect(html).toContain(
      "The service also receives connection details when EMORAPY sends these counts",
    );
    expect(html).toContain(
      "EU hosting does not mean every processing step stays in the EU",
    );
    expect(html).toContain(
      "We do not link these counts to your account or a unique visitor",
    );
    expect(html).toContain("build individual profiles");
    expect(html).toContain("Some page activity may not produce a count");
    expect(html).toContain("automated traffic can affect totals");
    expect(html).toContain("up to 180 days");
    expect(html).toContain('href="#support"');
    expect(html).not.toContain("random technical ID");
    expect(html).not.toContain("UTC minute");
    expect(html).not.toContain("server HTML document requests");
    expect(html).not.toContain("server-to-provider HTTPS requests");
    expect(html).not.toContain("account-entry clicks");
    expect(html).not.toContain("account pseudonym");
    expect(html).not.toContain("selected server-confirmed product outcomes");
    expect(html).not.toContain("legal anonymity");
    expect(html).not.toContain("provider processing terms");
  });

  it("identifies the existing operator and preserves the support anchor", () => {
    const html = renderToStaticMarkup(createElement(PrivacyPage));

    expect(html).toContain("EMORAPY is operated by ATM COMMERCE LTD.");
    expect(html).toContain('id="support"');
    expect(html).toContain("uk.alex.wong.uk@gmail.com");
  });

  it("never renders account controls from stale or malicious availability metadata", () => {
    const html = renderToStaticMarkup(
      createElement(AnalyticsPrivacyDisclosureContent, {
        configuration: configuration(false, true, true),
      }),
    );
    expect(html).not.toContain('id="account-analytics-choice"');
    expect(html).not.toContain("Account analytics choice");
    expect(html).not.toContain("account activity analytics");
  });

  it("keeps one page-request control visible while collection is off", () => {
    const html = renderToStaticMarkup(
      createElement(AnalyticsPrivacyDisclosureContent, {
        configuration: configuration(false, false, false),
      }),
    );
    expect(html).toContain("Allow page-request analytics");
    expect(html).toContain("Reject page-request analytics");
    expect(html).toContain("not currently configured");
    expect(html).not.toContain("PostHog");
    expect(html).not.toContain("separately qualified");
    expect(html).not.toContain("legal anonymity");
    expect(html).not.toContain("provider processing terms");
    expect(html).not.toContain("currently collecting");
    expect(html).not.toContain('id="account-analytics-choice"');
  });

  it("reads only the public choice from the anonymous same-origin endpoint", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(
      new Response(JSON.stringify({ data: { choice: "allowed" } }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );

    await expect(readPublicRequestChoice(fetch)).resolves.toBe("allowed");
    expect(fetch).toHaveBeenCalledOnce();
    expect(fetch).toHaveBeenCalledWith(
      "/api/analytics/public-request-preferences",
      expect.objectContaining({
        method: "GET",
        cache: "no-store",
        credentials: "same-origin",
        redirect: "error",
      }),
    );
  });

  it("returns unknown when the public choice response is invalid or unavailable", async () => {
    const invalid = vi.fn<typeof globalThis.fetch>().mockResolvedValue(
      new Response(JSON.stringify({ data: { choice: "person-id" } }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
    const unavailable = vi
      .fn<typeof globalThis.fetch>()
      .mockRejectedValue(new Error("private transport detail"));

    await expect(readPublicRequestChoice(invalid)).resolves.toBe("unknown");
    await expect(readPublicRequestChoice(unavailable)).resolves.toBe("unknown");
  });

  it("writes only an explicit public choice and sends no analytics payload", async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValue(new Response(null, { status: 204 }));

    await expect(writePublicRequestChoice("denied", fetch)).resolves.toBe(true);
    expect(fetch).toHaveBeenCalledWith(
      "/api/analytics/public-request-preferences",
      expect.objectContaining({
        method: "PUT",
        cache: "no-store",
        credentials: "same-origin",
        body: JSON.stringify({ choice: "denied" }),
      }),
    );
  });

  it("renders accessible preference controls without mounting on server render", () => {
    const html = renderToStaticMarkup(createElement(PublicRequestPreferences));

    expect(html).toContain("Page-request analytics choice");
    expect(html).toContain("Loading your page-request choice");
    expect(html).toContain("Allow page-request analytics");
    expect(html).toContain("Reject page-request analytics");
  });
});
