import { createRequire } from "node:module";
import path from "node:path";

import { expect, test, type Page } from "@playwright/test";

type EsbuildApi = Readonly<{
  build(options: Record<string, unknown>): Promise<{
    outputFiles: readonly Readonly<{ text: string }>[];
  }>;
}>;

type EsbuildPluginSetup = Readonly<{
  onResolve(
    options: Readonly<{ filter: RegExp }>,
    callback: (
      args: Readonly<{ path: string }>,
    ) => Readonly<{ path: string; namespace: string }> | null,
  ): void;
  onLoad(
    options: Readonly<{ filter: RegExp; namespace: string }>,
    callback: () => Readonly<{ contents: string; loader: "js" }>,
  ): void;
}>;

type HarnessControls = Readonly<{
  setPathname(pathname: string): void;
  setEntryEnabled(enabled: boolean): void;
  setEntryCategory(category: "home" | "conversation_index"): void;
  unmountEntryObserver(): void;
  mountEntryObserver(): void;
}>;

type RuntimeHarnessControls = Readonly<{
  setPathname(pathname: string): void;
}>;

declare global {
  interface Window {
    __ana001Controls?: HarnessControls;
    __ana001RuntimeControls?: RuntimeHarnessControls;
    __ana001CtaClicks?: number;
    __ana001EntropyCalls?: number;
    __ana001EntropySpyInstalled?: boolean;
  }
}

const fixtureSource = String.raw`
import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import { PublicAnalytics } from "@/features/analytics/public-analytics";
import { ProductEntryObserver } from "@/features/analytics/product-entry-observer";

function Harness() {
  const [pathname, setPathname] = useState("/start");
  const [entryEnabled, setEntryEnabled] = useState(true);
  const [entryCategory, setEntryCategory] = useState("home");
  const [entryMounted, setEntryMounted] = useState(true);
  if (window.__ana001CtaClicks === undefined) window.__ana001CtaClicks = 0;
  window.__ana001Controls = {
    setPathname,
    setEntryEnabled,
    setEntryCategory,
    unmountEntryObserver: () => setEntryMounted(false),
    mountEntryObserver: () => setEntryMounted(true),
  };

  const descriptor = {
    enabled: true,
    policyProfile: "consent-required",
    policyVersion: "legacy-browser-v1",
    provider: "posthog",
    host: "https://eu.i.posthog.com",
    projectToken: "phc_legacy_browser_fixture",
  };

  return (
    <PathnameContext.Provider value={pathname}>
      <output id="current-path">{pathname}</output>
      <PublicAnalytics descriptor={descriptor}>
        <main>
          <a
            id="account-entry"
            href="#cta-activated"
            data-public-analytics-action="sign_up"
            data-public-analytics-placement="hero"
            onClick={() => {
              window.__ana001CtaClicks = (window.__ana001CtaClicks ?? 0) + 1;
            }}
          >
            Create an account
          </a>
        </main>
      </PublicAnalytics>
      <output id="entry-observer-state">
        {entryMounted ? String(entryEnabled) + ":" + entryCategory : "unmounted"}
      </output>
      {entryMounted ? (
        <ProductEntryObserver
          enabled={entryEnabled}
          pageCategory={entryCategory}
        />
      ) : null}
    </PathnameContext.Provider>
  );
}

createRoot(document.getElementById("root")).render(
  <React.StrictMode>
    <Harness />
  </React.StrictMode>,
);
`;

const runtimeFixtureSource = String.raw`
import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import { AnalyticsPrivacyDisclosure } from "@/features/analytics/analytics-privacy-disclosure";
import { RuntimeAnalyticsProvider } from "@/features/analytics/runtime-analytics";
import { PublicAnalytics } from "@/features/analytics/public-analytics";
import { ProductEntryObserver } from "@/features/analytics/product-entry-observer";

function Harness() {
  const [pathname, setPathname] = useState("/start");
  window.__ana001RuntimeControls = { setPathname };
  const maliciousLegacyDescriptor = {
    enabled: true,
    policyProfile: "qualified-no-consent",
    policyVersion: "legacy-runtime-v1",
    provider: "posthog",
    host: "https://eu.i.posthog.com",
    projectToken: "phc_malicious_legacy_fixture",
  };

  return (
    <PathnameContext.Provider value={pathname}>
      <output id="current-path">{pathname}</output>
      <RuntimeAnalyticsProvider>
        <main>
          <AnalyticsPrivacyDisclosure />
          <a href="#entry">Create an account</a>
        </main>
        <PublicAnalytics descriptor={maliciousLegacyDescriptor}>{null}</PublicAnalytics>
        <ProductEntryObserver enabled={true} pageCategory="home" />
      </RuntimeAnalyticsProvider>
    </PathnameContext.Provider>
  );
}

createRoot(document.getElementById("root")).render(
  <React.StrictMode>
    <Harness />
  </React.StrictMode>,
);
`;

const requireFromTest = createRequire(path.join(process.cwd(), "package.json"));
const requireFromTsx = createRequire(requireFromTest.resolve("tsx"));
const esbuild = requireFromTsx("esbuild") as EsbuildApi;
const pathnameContextPlugin = {
  name: "ana001-next-pathname-context",
  setup(build: EsbuildPluginSetup) {
    build.onResolve(
      { filter: /^next\/navigation$/ },
      ({ path: modulePath }) => ({
        path: modulePath,
        namespace: "ana001-next-navigation",
      }),
    );
    build.onLoad({ filter: /.*/, namespace: "ana001-next-navigation" }, () => ({
      contents: `
        import { useContext } from "react";
        import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
        export function usePathname() {
          return useContext(PathnameContext);
        }
      `,
      loader: "js",
      resolveDir: process.cwd(),
    }));
  },
};

async function buildComponentBundle(source: string) {
  const result = await esbuild.build({
    stdin: {
      contents: source,
      resolveDir: process.cwd(),
      sourcefile: "ana001-analytics-components.fixture.tsx",
      loader: "tsx",
    },
    alias: { "@": path.join(process.cwd(), "src") },
    bundle: true,
    define: { "process.env.NODE_ENV": '"development"' },
    format: "iife",
    jsx: "automatic",
    platform: "browser",
    plugins: [pathnameContextPlugin],
    target: "es2022",
    write: false,
  });
  const bundle = result.outputFiles[0]?.text;
  if (!bundle)
    throw new Error("The analytics component fixture did not bundle.");
  return bundle;
}

async function installEntropySpy(page: Page) {
  await page.addInitScript(() => {
    window.__ana001EntropyCalls = 0;
    try {
      const originalRandomUUID = crypto.randomUUID.bind(crypto);
      Object.defineProperty(crypto, "randomUUID", {
        configurable: true,
        value: () => {
          window.__ana001EntropyCalls = (window.__ana001EntropyCalls ?? 0) + 1;
          return originalRandomUUID();
        },
      });
      const originalGetRandomValues = crypto.getRandomValues.bind(crypto);
      Object.defineProperty(crypto, "getRandomValues", {
        configurable: true,
        value: (bytes: Uint8Array) => {
          window.__ana001EntropyCalls = (window.__ana001EntropyCalls ?? 0) + 1;
          return originalGetRandomValues(bytes);
        },
      });
      window.__ana001EntropySpyInstalled = true;
    } catch {
      window.__ana001EntropySpyInstalled = false;
    }
  });
}

async function waitForClientEffects(page: Page) {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );
}

test("retires legacy browser analytics UI, network, and entropy under StrictMode [EMO-ANA-BROWSER-001][NFR-PRIV-002][NFR-REL-001]", async ({
  page,
}) => {
  const bundle = await buildComponentBundle(fixtureSource);
  const posthogRequests: string[] = [];
  const entryRequests: string[] = [];
  const pageErrors: string[] = [];
  await installEntropySpy(page);
  await page.route("**/ana001-component-harness", (route) =>
    route.fulfill({
      status: 200,
      contentType: "text/html",
      body: '<!doctype html><html><body><div id="root"></div></body></html>',
    }),
  );
  await page.route("https://eu.i.posthog.com/i/v0/e/", async (route) => {
    posthogRequests.push(route.request().method());
    await route.fulfill({ status: 204 });
  });
  await page.route("**/api/analytics/entry", async (route) => {
    entryRequests.push(route.request().method());
    await route.fulfill({ status: 204 });
  });
  page.on("pageerror", (error) => pageErrors.push(error.message));

  await page.goto("/ana001-component-harness");
  await page.addScriptTag({ content: bundle });
  await expect(page.locator("#current-path")).toHaveText("/start");
  await expect(page.locator("#entry-observer-state")).toHaveText("true:home");
  await waitForClientEffects(page);

  const initialState = {
    legacyControls: await page
      .getByRole("complementary", {
        name: "Optional public analytics preferences",
      })
      .count(),
    posthogRequests: posthogRequests.length,
    entryRequests: entryRequests.length,
    entropyCalls: await page.evaluate(() => window.__ana001EntropyCalls ?? -1),
    entropySpyInstalled: await page.evaluate(
      () => window.__ana001EntropySpyInstalled ?? false,
    ),
  };
  expect(initialState).toEqual({
    legacyControls: 0,
    posthogRequests: 0,
    entryRequests: 0,
    entropyCalls: 0,
    entropySpyInstalled: true,
  });

  await page.locator("#account-entry").click();
  await expect(page).toHaveURL(/#cta-activated$/);
  await expect
    .poll(() => page.evaluate(() => window.__ana001CtaClicks ?? 0))
    .toBe(1);
  await page.evaluate(() => {
    window.__ana001Controls?.setPathname("/about");
    window.__ana001Controls?.setEntryEnabled(false);
    window.__ana001Controls?.setEntryCategory("conversation_index");
  });
  await expect(page.locator("#current-path")).toHaveText("/about");
  await expect(page.locator("#entry-observer-state")).toHaveText(
    "false:conversation_index",
  );
  await waitForClientEffects(page);
  await page.evaluate(() => {
    window.__ana001Controls?.setEntryEnabled(true);
    window.__ana001Controls?.unmountEntryObserver();
    window.__ana001Controls?.mountEntryObserver();
  });
  await expect(page.locator("#entry-observer-state")).toHaveText(
    "true:conversation_index",
  );
  await waitForClientEffects(page);

  expect(posthogRequests).toEqual([]);
  expect(entryRequests).toEqual([]);
  expect(await page.evaluate(() => window.__ana001EntropyCalls)).toBe(0);
  expect(
    await page
      .getByRole("complementary", {
        name: "Optional public analytics preferences",
      })
      .count(),
  ).toBe(0);
  expect(pageErrors).toEqual([]);
});

test("loads analytics metadata only on privacy and never resumes browser tracking [EMO-ANA-BROWSER-002][NFR-PRIV-002]", async ({
  page,
}) => {
  const bundle = await buildComponentBundle(runtimeFixtureSource);
  const disabledVisitor = {
    enabled: false,
    policyProfile: "unqualified",
    policyVersion: null,
    provider: null,
    host: null,
    projectToken: null,
  };
  const configurations = [
    {
      publicVisitor: disabledVisitor,
      publicRequestsEnabled: false,
      accountActivityEnabled: false,
      accountControlsAvailable: true,
    },
    {
      publicVisitor: disabledVisitor,
      publicRequestsEnabled: true,
      accountActivityEnabled: false,
      accountControlsAvailable: true,
    },
    {
      publicVisitor: {
        enabled: true,
        policyProfile: "qualified-no-consent",
        policyVersion: "legacy-enabled-v1",
        provider: "posthog",
        host: "https://eu.i.posthog.com",
        projectToken: "phc_malicious_legacy_fixture",
      },
      publicRequestsEnabled: false,
      accountActivityEnabled: true,
      accountControlsAvailable: true,
    },
  ];
  const configurationRequests: string[] = [];
  const publicPreferenceRequests: Readonly<{
    method: string;
    choice?: string;
  }>[] = [];
  const accountPreferenceRequests: string[] = [];
  const browserTrackingRequests: string[] = [];
  let publicChoice = "unset";
  await installEntropySpy(page);
  await page.route("**/ana001-runtime-component-harness", (route) =>
    route.fulfill({
      status: 200,
      contentType: "text/html",
      body: '<!doctype html><html><body><div id="root"></div></body></html>',
    }),
  );
  await page.route("**/api/analytics/public-config", async (route) => {
    configurationRequests.push(
      `${route.request().method()} ${new URL(route.request().url()).pathname}`,
    );
    const configuration = configurations[configurationRequests.length - 1];
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      headers: { "cache-control": "no-store" },
      body: JSON.stringify({
        data: configuration,
        meta: {
          schemaVersion: "v1",
          generatedAt: "2026-10-23T12:00:00.000Z",
        },
      }),
    });
  });
  await page.route(
    "**/api/analytics/public-request-preferences",
    async (route) => {
      const method = route.request().method();
      if (method === "PUT") {
        const body = route.request().postDataJSON() as { choice?: string };
        publicChoice = body.choice ?? "unknown";
        publicPreferenceRequests.push(
          body.choice === undefined
            ? { method }
            : { method, choice: body.choice },
        );
      } else {
        publicPreferenceRequests.push({ method });
      }
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ data: { choice: publicChoice } }),
      });
    },
  );
  await page.route("**/api/analytics/preferences", async (route) => {
    accountPreferenceRequests.push(route.request().method());
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        data: {
          policy: { available: false, version: null, mode: null },
          preference: {
            choice: "unset",
            policyVersion: null,
            updatedAt: null,
          },
        },
      }),
    });
  });
  await page.route("https://eu.i.posthog.com/**", async (route) => {
    browserTrackingRequests.push(
      `${route.request().method()} ${new URL(route.request().url()).pathname}`,
    );
    await route.fulfill({ status: 204 });
  });
  await page.route("**/api/analytics/entry", async (route) => {
    browserTrackingRequests.push(
      `${route.request().method()} ${new URL(route.request().url()).pathname}`,
    );
    await route.fulfill({ status: 204 });
  });

  await page.goto("/ana001-runtime-component-harness");
  await page.addScriptTag({ content: bundle });
  await expect(page.locator("#current-path")).toHaveText("/start");
  await waitForClientEffects(page);
  expect(configurationRequests).toEqual([]);
  expect(browserTrackingRequests).toEqual([]);

  for (const pathname of ["/", "/about", "/stories/the-bridge", "/home"]) {
    await page.evaluate((nextPath) => {
      window.__ana001RuntimeControls?.setPathname(nextPath);
    }, pathname);
    await expect(page.locator("#current-path")).toHaveText(pathname);
    await waitForClientEffects(page);
  }
  expect(configurationRequests).toEqual([]);
  expect(browserTrackingRequests).toEqual([]);

  await page.evaluate(() => {
    window.__ana001RuntimeControls?.setPathname("/privacy");
  });
  await expect(page.locator("#current-path")).toHaveText("/privacy");
  await expect.poll(() => configurationRequests.length).toBe(1);
  await expect(
    page.getByRole("button", { name: "Allow page-request analytics" }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Reject page-request analytics" }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Account analytics choice" }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("heading", { name: "Page-request analytics choice" }),
  ).toBeVisible();
  await expect(
    page.getByText(/your choice applies to six fixed page categories:/i),
  ).toBeVisible();
  await expect(page.getByText(/PostHog Cloud EU/)).toHaveCount(0);
  await expect(page.getByText(/not currently configured/)).toBeVisible();
  await expect(
    page.locator(
      '[aria-labelledby="public-request-analytics-choice"] [role="status"]',
    ),
  ).toContainText("Current page-request choice: Not set");
  await expect
    .poll(
      () =>
        publicPreferenceRequests.filter((request) => request.method === "GET")
          .length,
    )
    .toBeGreaterThan(0);
  expect(configurationRequests).toEqual(["GET /api/analytics/public-config"]);
  expect(accountPreferenceRequests).toEqual([]);
  expect(browserTrackingRequests).toEqual([]);

  await page
    .getByRole("button", { name: "Allow page-request analytics" })
    .click();
  await expect
    .poll(
      () =>
        publicPreferenceRequests.filter((item) => item.method === "PUT").length,
    )
    .toBe(1);
  expect(publicPreferenceRequests.at(-1)).toEqual({
    method: "PUT",
    choice: "allowed",
  });
  await page
    .getByRole("button", { name: "Reject page-request analytics" })
    .click();
  await expect
    .poll(
      () =>
        publicPreferenceRequests.filter((item) => item.method === "PUT").length,
    )
    .toBe(2);
  expect(publicPreferenceRequests.at(-1)).toEqual({
    method: "PUT",
    choice: "denied",
  });
  expect(browserTrackingRequests).toEqual([]);

  await page.evaluate(() => {
    window.__ana001RuntimeControls?.setPathname("/terms");
  });
  await expect(page.locator("#current-path")).toHaveText("/terms");
  await waitForClientEffects(page);
  expect(configurationRequests).toHaveLength(1);
  expect(
    await page
      .getByRole("button", { name: "Allow page-request analytics" })
      .count(),
  ).toBe(0);
  expect(
    await page
      .getByRole("heading", { name: "Account analytics choice" })
      .count(),
  ).toBe(0);
  expect(accountPreferenceRequests).toEqual([]);

  await page.evaluate(() => {
    window.__ana001RuntimeControls?.setPathname("/privacy");
  });
  await expect.poll(() => configurationRequests.length).toBe(2);
  await expect(
    page.getByRole("button", { name: "Allow page-request analytics" }),
  ).toBeVisible();
  await expect(
    page.getByText(/Page-request analytics is configured for this environment/),
  ).toBeVisible();
  await expect(
    page.getByText(/If enabled in this environment.*PostHog Cloud EU/),
  ).toBeVisible();
  expect(configurationRequests).toEqual([
    "GET /api/analytics/public-config",
    "GET /api/analytics/public-config",
  ]);
  expect(browserTrackingRequests).toEqual([]);

  await page.evaluate(() => {
    window.__ana001RuntimeControls?.setPathname("/about");
  });
  await expect(page.locator("#current-path")).toHaveText("/about");
  await waitForClientEffects(page);
  await page.evaluate(() => {
    window.__ana001RuntimeControls?.setPathname("/privacy");
  });
  await expect.poll(() => configurationRequests.length).toBe(3);
  await expect(
    page.getByRole("button", { name: "Allow page-request analytics" }),
  ).toBeVisible();
  await expect(page.getByText(/not currently configured/)).toBeVisible();
  expect(configurationRequests).toEqual([
    "GET /api/analytics/public-config",
    "GET /api/analytics/public-config",
    "GET /api/analytics/public-config",
  ]);
  expect(
    publicPreferenceRequests.every(
      (request) => request.method === "GET" || request.method === "PUT",
    ),
  ).toBe(true);
  expect(accountPreferenceRequests).toEqual([]);
  expect(browserTrackingRequests).toEqual([]);
  expect(await page.evaluate(() => window.__ana001EntropyCalls)).toBe(0);
});
