import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { PublicAnalytics } from "@/features/analytics/public-analytics";
import {
  createPublicAnalyticsClient,
  isPublicAnalyticsConfigured,
  resolvePublicPage,
  type PublicAccountEntryAction,
  type PublicAccountEntryPlacement,
  type PublicAnalyticsDependencies,
  type PublicAnalyticsStorage,
} from "@/features/analytics/public-analytics-client";

vi.mock("next/navigation", () => ({ usePathname: () => "/start" }));

type LegacyPublicAnalyticsDescriptor = Readonly<{
  enabled: boolean;
  policyProfile: "unqualified" | "consent-required" | "qualified-no-consent";
  policyVersion: string | null;
  provider: "posthog" | null;
  host: "https://eu.i.posthog.com" | null;
  projectToken: string | null;
}>;

type FetchMock = ReturnType<typeof vi.fn<typeof globalThis.fetch>>;

function descriptor(
  policyProfile: LegacyPublicAnalyticsDescriptor["policyProfile"] = "qualified-no-consent",
): LegacyPublicAnalyticsDescriptor {
  return {
    enabled: true,
    policyProfile,
    policyVersion: "public-v1",
    provider: "posthog",
    host: "https://eu.i.posthog.com",
    projectToken: "phc_public_test_token",
  };
}

function inertDependencies() {
  const fetch = vi.fn<typeof globalThis.fetch>();
  const storage: PublicAnalyticsStorage = {
    getItem: vi.fn(() => null),
    setItem: vi.fn(),
  };
  const randomBytes = vi.fn(() => new Uint8Array(32));
  const now = vi.fn(() => new Date("2026-10-23T10:20:30.000Z"));
  const uuid = vi.fn(() => "synthetic-observation-id");
  const dependencies: PublicAnalyticsDependencies = {
    fetch,
    storage,
    randomBytes,
    now,
    uuid,
  };
  return { dependencies, fetch, storage, randomBytes, now, uuid };
}

function publicAnalyticsElement(
  legacyDescriptor?: LegacyPublicAnalyticsDescriptor,
) {
  return createElement(PublicAnalytics, {
    ...(legacyDescriptor ? { descriptor: legacyDescriptor } : {}),
    children: createElement("main", { id: "page-content" }, "Product content"),
  } as never);
}

describe("retired public browser analytics compatibility [EMO-ANA-PUBLIC-001][NFR-PRIV-002]", () => {
  it("preserves the exact public-page resolver and CTA type exports", () => {
    const action: PublicAccountEntryAction = "sign_up";
    const placement: PublicAccountEntryPlacement = "hero";

    expect(resolvePublicPage("/")).toEqual({
      pageCategory: "brand_home",
      canonicalUrl: "https://emorapy.com/",
    });
    expect(resolvePublicPage("/start")).toEqual({
      pageCategory: "product_entry",
      canonicalUrl: "https://emorapy.com/start",
    });
    expect(resolvePublicPage("/about")).toEqual({
      pageCategory: "about",
      canonicalUrl: "https://emorapy.com/about",
    });
    expect(resolvePublicPage("/stories/the-bridge")).toEqual({
      pageCategory: "bridge_story",
      canonicalUrl: "https://emorapy.com/stories/the-bridge",
    });
    expect(resolvePublicPage("/privacy")).toBeNull();
    expect(resolvePublicPage("/start?campaign=PRIVATE_CANARY")).toBeNull();
    expect([action, placement]).toEqual(["sign_up", "hero"]);
  });

  it("keeps the legacy client inert even for an enabled descriptor", async () => {
    const config = descriptor();
    const spies = inertDependencies();
    const client = createPublicAnalyticsClient(config, spies.dependencies);

    expect(isPublicAnalyticsConfigured(config)).toBe(false);
    expect(client.readDecision()).toEqual({
      allowed: false,
      status: "disabled",
    });
    expect(client.choose("allowed")).toBe(false);
    expect(client.nextObservationId()).toBe("");
    await expect(client.capturePageView("/about")).resolves.toMatchObject({
      status: "suppressed",
    });
    await expect(
      client.captureAccountEntry({
        action: "sign_in",
        placement: "navigation",
      }),
    ).resolves.toMatchObject({ status: "suppressed" });

    expect(spies.fetch).not.toHaveBeenCalled();
    expect(spies.storage.getItem).not.toHaveBeenCalled();
    expect(spies.storage.setItem).not.toHaveBeenCalled();
    expect(spies.randomBytes).not.toHaveBeenCalled();
    expect(spies.now).not.toHaveBeenCalled();
    expect(spies.uuid).not.toHaveBeenCalled();
  });

  it("renders children without legacy public analytics controls", () => {
    const withoutDescriptor = renderToStaticMarkup(publicAnalyticsElement());
    const withEnabledLegacyDescriptor = renderToStaticMarkup(
      publicAnalyticsElement(descriptor("consent-required")),
    );

    for (const html of [withoutDescriptor, withEnabledLegacyDescriptor]) {
      expect(html).toContain('<main id="page-content">Product content</main>');
      expect(html).not.toContain("Optional public analytics preferences");
      expect(html).not.toContain("Allow analytics");
      expect(html).not.toContain("Decline");
      expect(html).not.toContain("pa_visitor_v1_");
    }
  });

  it("does not POST or consume entropy from an enabled ProductEntryObserver", async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValue(new Response(null, { status: 204 }));
    const randomUUID = vi.fn(() => "synthetic-entry-observation-id");
    vi.stubGlobal("fetch", fetch as FetchMock);
    vi.stubGlobal("crypto", { randomUUID });
    vi.doMock("react", () => ({
      useEffect: (effect: () => void) => effect(),
      useRef: <T>(current: T) => ({ current }),
    }));

    try {
      const { ProductEntryObserver } =
        await import("@/features/analytics/product-entry-observer");
      expect(
        ProductEntryObserver({ enabled: true, pageCategory: "home" }),
      ).toBeNull();
      expect(fetch).not.toHaveBeenCalled();
      expect(randomUUID).not.toHaveBeenCalled();
    } finally {
      vi.doUnmock("react");
      vi.unstubAllGlobals();
      vi.resetModules();
    }
  });

  it("does not inspect a hostile legacy descriptor", async () => {
    const hostileDescriptor = {
      get enabled() {
        throw new Error("PRIVATE_DESCRIPTOR_CANARY");
      },
    } as unknown as LegacyPublicAnalyticsDescriptor;
    const spies = inertDependencies();
    const client = createPublicAnalyticsClient(
      hostileDescriptor,
      spies.dependencies,
    );

    expect(() => client.readDecision()).not.toThrow();
    await expect(client.capturePageView("/")).resolves.toMatchObject({
      status: "suppressed",
    });
    expect(spies.fetch).not.toHaveBeenCalled();
    expect(spies.randomBytes).not.toHaveBeenCalled();
  });
});
