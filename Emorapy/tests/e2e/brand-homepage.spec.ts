import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";

async function expectNoHorizontalOverflow(page: Page) {
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
}

async function expectNoBlockingAxeViolations(page: Page) {
  const results = await new AxeBuilder({ page }).analyze();
  const blockingViolations = results.violations.filter(
    (violation) =>
      violation.impact === "critical" || violation.impact === "serious",
  );

  expect(
    blockingViolations,
    JSON.stringify(blockingViolations, null, 2),
  ).toEqual([]);
}

async function expectImagesToLoad(page: Page) {
  const images = page.locator("img");
  const sources = await images.evaluateAll((elements) =>
    elements.map((element) => (element as HTMLImageElement).src),
  );

  expect(sources.length).toBeGreaterThan(0);
  const artworkSources = await page
    .locator("svg image")
    .evaluateAll((elements) =>
      elements.map((element) => element.getAttribute("href")),
    );
  expect(artworkSources.length).toBeGreaterThan(0);
  for (const source of new Set([...sources, ...artworkSources])) {
    expect(source).toBeTruthy();
    const response = await page.request.get(source!);
    expect(response.ok(), `${source} returned ${response.status()}`).toBe(true);
  }
  await expect(page.locator('link[rel="preload"][as="image"]')).toHaveAttribute(
    "href",
    "/brand-assets/brand003/01-brand-home.png",
  );
}

test("keeps the source-width hero and product cards aligned in normal flow", async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 940, height: 900 });
  await page.goto("/");
  await expect(page.locator("#products")).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  const hero = await page
    .getByRole("region", {
      name: "Care in the everyday. Understanding in the difficult moments.",
    })
    .boundingBox();
  const products = await page.locator("#products").boundingBox();
  const cards = await page
    .locator("#products article")
    .evaluateAll((elements) =>
      elements.map((element) => {
        const box = element.getBoundingClientRect();
        return { x: box.x, y: box.y, width: box.width, height: box.height };
      }),
    );
  expect(hero).not.toBeNull();
  expect(products).not.toBeNull();
  // The selected image starts its product section at y=463 and cards at y=572.
  expect(Math.abs(products!.y - 463)).toBeLessThan(20);
  expect(Math.abs(hero!.y + hero!.height - products!.y)).toBeLessThan(2);
  expect(cards).toHaveLength(2);
  expect(Math.abs(cards[0]!.y - 572)).toBeLessThan(20);
  expect(Math.abs(cards[0]!.y - cards[1]!.y)).toBeLessThan(2);
  expect(cards[0]!.x + cards[0]!.width).toBeLessThan(cards[1]!.x);
  await expectNoHorizontalOverflow(page);
  await testInfo.attach("brand-source-geometry", {
    body: JSON.stringify(
      await page
        .locator("main > header, main > section, main > details, main > footer")
        .evaluateAll((elements) =>
          elements.map((element) => {
            const box = element.getBoundingClientRect();
            return {
              name: element.getAttribute("aria-labelledby") ?? element.tagName,
              y: box.y + window.scrollY,
              height: box.height,
              width: box.width,
            };
          }),
        ),
      null,
      2,
    ),
    contentType: "application/json",
  });
  await testInfo.attach("brand-source-width", {
    body: await page.screenshot({ fullPage: true }),
    contentType: "image/png",
  });
});

test("both mobile product choices are discoverable before the first illustration", async ({
  page,
}, testInfo) => {
  for (const viewport of [
    { width: 320, height: 800 },
    { width: 390, height: 844 },
  ]) {
    await page.setViewportSize(viewport);
    await page.goto("/");
    const choices = page.getByRole("navigation", { name: "Product choices" });
    const emorapy = choices.getByRole("link", { name: "EMORAPY", exact: true });
    const ally = choices.getByRole("link", {
      name: "Emorapy Ally · In development",
      exact: true,
    });
    await expect(emorapy).toBeVisible();
    await expect(ally).toBeVisible();
    const illustration = await page
      .locator("#products article")
      .first()
      .locator("svg")
      .last()
      .boundingBox();
    expect(illustration).not.toBeNull();
    for (const action of [emorapy, ally]) {
      const box = await action.boundingBox();
      expect(box).not.toBeNull();
      expect(box!.height).toBeGreaterThanOrEqual(44);
      expect(box!.y + box!.height).toBeLessThanOrEqual(viewport.height);
      expect(box!.y + box!.height).toBeLessThan(illustration!.y);
    }
    await expectNoHorizontalOverflow(page);
    await testInfo.attach(`brand-mobile-${viewport.width}`, {
      body: await page.screenshot(),
      contentType: "image/png",
    });
    await ally.focus();
    await ally.press("Enter");
    await expect(page).toHaveURL(/\/#ally-information$/);
    await expect(page.locator("#ally-information")).toContainText(
      "In development.",
    );
    await page.goto("/");
    await choices.getByRole("link", { name: "EMORAPY", exact: true }).click();
    await expect(page).toHaveURL(/\/start$/);
  }
});

test("renders the public brand story with exact navigation and product destinations", async ({
  page,
}) => {
  await page.goto("/");

  await expect(page).toHaveTitle("EMORAPY — Care in the everyday");
  const canonicalHref = await page
    .locator('link[rel="canonical"]')
    .getAttribute("href");
  expect(canonicalHref).not.toBeNull();
  expect(new URL(canonicalHref!).pathname).toBe("/");
  await expect(page.locator('meta[property="og:type"]')).toHaveAttribute(
    "content",
    "website",
  );
  await expect(page.locator('meta[property="og:image"]')).toHaveAttribute(
    "content",
    /\/brand-assets\/hero-watercolor\.webp$/,
  );
  await expect(page.locator('meta[name="twitter:card"]')).toHaveAttribute(
    "content",
    "summary_large_image",
  );

  await expect(
    page.getByRole("heading", {
      level: 1,
      name: "Care in the everyday. Understanding in the difficult moments.",
    }),
  ).toBeVisible();
  await expect(page.getByRole("heading", { level: 1 })).toHaveCount(1);
  await expect(page.getByRole("main")).toHaveAttribute("id", "main-content");

  await expect(
    page.getByRole("link", { name: "Our products", exact: true }),
  ).toHaveAttribute("href", "#products");
  await expect(
    page.getByRole("link", { name: "Our approach", exact: true }),
  ).toHaveAttribute("href", "#approach");
  await expect(
    page.getByRole("link", { name: "More About Us", exact: true }),
  ).toHaveAttribute("href", "/about");
  await expect(
    page
      .getByRole("navigation", { name: "Homepage sections" })
      .getByRole("link", { name: "About Us", exact: true }),
  ).toHaveAttribute("href", "/about");
  await expect(
    page.getByRole("link", { name: "Explore EMORAPY" }).first(),
  ).toHaveAttribute("href", "/start");
  await expect(
    page.getByRole("link", { name: "Discover Ally" }).first(),
  ).toHaveAttribute("href", "#ally-information");
  for (const id of ["mission", "journey", "products", "principles"])
    await expect(page.locator(`[id="${id}"]`)).toHaveCount(1);
  await expect(
    page.getByRole("link", { name: "Terms of Use", exact: true }),
  ).toHaveAttribute("href", "/terms");
  await expect(
    page.getByRole("link", { name: "Privacy and support", exact: true }),
  ).toHaveAttribute("href", "/privacy");
  await expect(page.getByText("Emorapy Ally is in development.")).toBeVisible();
  await expect(page.getByText("Build Week prototype")).toHaveCount(0);

  await expectNoBlockingAxeViolations(page);
});

test("preserves the brand composition without broken images or horizontal overflow", async ({
  page,
}) => {
  for (const viewport of [
    { width: 1440, height: 900 },
    { width: 1024, height: 768 },
    { width: 768, height: 900 },
    { width: 390, height: 844 },
    { width: 320, height: 800 },
  ]) {
    await page.setViewportSize(viewport);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto("/");

    await expectNoHorizontalOverflow(page);
    await expectImagesToLoad(page);
  }
});

test("keeps the homepage usable at two hundred percent text size", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 800 });
  await page.goto("/");
  await page.evaluate(() => {
    document.documentElement.style.fontSize = "200%";
  });

  await expect(
    page.getByRole("link", { name: "Explore EMORAPY" }).first(),
  ).toBeVisible();
  await expectNoHorizontalOverflow(page);
});

test("preserves old process anchors and semantic actions when artwork is unavailable", async ({
  page,
}) => {
  await page.route("**/brand-assets/**", (route) => route.abort());
  await page.goto("/#journey");
  await expect(page.locator("#principles")).toHaveAttribute("open", "");
  await expect(page.locator("#journey")).toBeVisible();
  await expect(
    page.getByRole("link", { name: "Explore EMORAPY" }).first(),
  ).toBeVisible();
  await page.getByRole("link", { name: "Discover Ally" }).first().click();
  await expect(page.locator("#ally-information")).toBeVisible();
});

test("keeps root product-state-neutral after a fictional session is established", async ({
  page,
}) => {
  await page.goto("/local/session");
  await page.getByRole("button", { name: "Open Maya's account" }).click();
  await expect(page).toHaveURL(/\/home$/);
  await page.goto("/");
  await expect(page).toHaveURL(/\/$/);
  await expect(
    page.getByRole("heading", {
      level: 1,
      name: "Care in the everyday. Understanding in the difficult moments.",
    }),
  ).toBeVisible();
  await expect(
    page.getByText(/Signed in as|Welcome, Maya|Open Maya/),
  ).toHaveCount(0);
  await expect(
    page.getByRole("link", { name: "Explore EMORAPY" }).first(),
  ).toHaveAttribute("href", "/start");
});
