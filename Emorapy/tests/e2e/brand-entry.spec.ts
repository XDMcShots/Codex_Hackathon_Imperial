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

test("keeps source-width navigation on one row with readable native controls", async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 796, height: 900 });
  await page.goto("/start");
  await expect(
    page.getByRole("heading", {
      level: 1,
      name: "Find the words. Understand each other. Choose a way forward.",
    }),
  ).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  const positions = await page.locator("header a").evaluateAll((elements) =>
    elements.map((element) => {
      const box = element.getBoundingClientRect();
      return { centerY: box.y + box.height / 2, x: box.x, right: box.right };
    }),
  );
  expect(positions.length).toBeGreaterThanOrEqual(5);
  expect(
    Math.max(...positions.map((box) => box.centerY)) -
      Math.min(...positions.map((box) => box.centerY)),
  ).toBeLessThan(2);
  for (const box of positions) {
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.right).toBeLessThanOrEqual(796);
  }
  const example = await page.locator("#example").boundingBox();
  expect(example).not.toBeNull();
  // The selected illustration begins at y=419; minimum touch sizes remain intact.
  expect(Math.abs(example!.y - 419)).toBeLessThan(32);
  const signup = await page
    .locator("header")
    .getByRole("link", { name: "Begin privately", exact: true })
    .boundingBox();
  expect(signup).not.toBeNull();
  expect(signup!.height).toBeGreaterThanOrEqual(44);
  const summary = page.locator("#questions summary").first();
  await expect(summary).toBeVisible();
  expect((await summary.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await expectNoHorizontalOverflow(page);
  await testInfo.attach("product-source-geometry", {
    body: JSON.stringify(
      await page
        .locator("main > header, main > section, main > footer, main > div")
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
  await testInfo.attach("product-source-width", {
    body: await page.screenshot({ fullPage: true }),
    contentType: "image/png",
  });
});

test("renders the universal Product Entry without exposing test principals", async ({
  page,
}) => {
  await page.goto("/start");

  await expect(
    page.getByRole("heading", {
      level: 1,
      name: "Find the words. Understand each other. Choose a way forward.",
    }),
  ).toBeVisible();
  await expect(page.getByText("Separate accounts")).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Private by default" }),
  ).toBeVisible();
  await expect(page.getByText("Shared by explicit choice")).toBeVisible();
  await expect(page.getByText("AI under visible rules")).toBeVisible();
  await expect(
    page.getByText(
      "EMORAPY is not therapy, diagnosis, crisis response, or professional support.",
    ),
  ).toBeVisible();
  await expect(
    page
      .locator("#account-access")
      .getByRole("link", { name: "Sign in", exact: true }),
  ).toBeVisible();
  await expect(
    page
      .locator("header")
      .getByRole("link", { name: "Begin privately", exact: true }),
  ).toBeVisible();
  await expect(
    page
      .locator("#account-access")
      .getByRole("link", { name: "Sign in", exact: true }),
  ).toHaveAttribute("href", "/local/session?intent=sign-in");
  await expect(
    page
      .locator("header")
      .getByRole("link", { name: "Begin privately", exact: true }),
  ).toHaveAttribute("href", "/local/session?intent=create-account");
  await expect(
    page.getByRole("button", { name: "Open Maya's account" }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Open Daniel's account" }),
  ).toHaveCount(0);
  await expectNoBlockingAxeViolations(page);

  await page.goto("/");
  await expect(
    page.getByRole("heading", {
      level: 1,
      name: "Care in the everyday. Understanding in the difficult moments.",
    }),
  ).toBeVisible();
});

test("keeps the primary preview action usable across narrow and enlarged-text layouts", async ({
  page,
}) => {
  for (const viewport of [
    { width: 1280, height: 720 },
    { width: 768, height: 900 },
    { width: 390, height: 844 },
    { width: 320, height: 800 },
  ]) {
    await page.setViewportSize(viewport);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto("/start");

    const primaryAction = page
      .locator("#account-access")
      .getByRole("link", { name: "Sign in", exact: true });
    await expect(primaryAction).toBeVisible();
    await expectNoHorizontalOverflow(page);

    await page.evaluate(() => {
      document.documentElement.style.fontSize = "200%";
    });
    await expect(primaryAction).toBeVisible();
    await expectNoHorizontalOverflow(page);
    const box = await primaryAction.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(viewport.width);
    await expectNoBlockingAxeViolations(page);
  }
});

test("direct account actions and FAQs remain keyboard operable without an account panel", async ({
  page,
}) => {
  for (const [region, intent] of [
    ["header", "sign-in"],
    ["header", "create-account"],
    ['section[aria-labelledby="product-entry-title"]', "create-account"],
    ['section[aria-labelledby="final-product-title"]', "create-account"],
    ['section[aria-labelledby="final-product-title"]', "sign-in"],
  ] as const) {
    await page.goto("/start");
    await expect(
      page.getByRole("heading", { name: "Account access", exact: true }),
    ).toHaveCount(0);
    const action = page.locator(region).getByRole("link", {
      name: intent === "create-account" ? "Begin privately" : /Sign in/i,
    });
    await expect(action).toHaveAttribute(
      "href",
      `/local/session?intent=${intent}`,
    );
    await action.focus();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(
      new RegExp(`/local/session\\?intent=${intent}$`),
    );
    await expect(
      page.getByRole("heading", {
        name:
          intent === "sign-in"
            ? "Internal test sign-in"
            : "Account creation is not active in this local profile",
      }),
    ).toBeVisible();
  }
  await page.goto("/start");
  const answer = page
    .locator("#questions details")
    .filter({ hasText: "What will my partner see?" });
  const summary = answer.locator("summary");
  await expect(summary).toBeVisible();
  await expect(answer).not.toHaveAttribute("open");
  await summary.focus();
  await expect(summary).toBeFocused();
  await summary.press("Enter");
  await expect(answer).toHaveAttribute("open", "");
  await expect(
    answer.getByText(
      /Connecting accounts does not itself share private history/,
    ),
  ).toBeVisible();
});

test("ignores caller-controlled return paths and sends anonymous product routes to the Product Entry", async ({
  baseURL,
  browser,
  page,
}) => {
  if (!baseURL) {
    throw new Error("Playwright base URL is required.");
  }

  await page.goto("/start?returnTo=/rooms/private-room");
  await expect(
    page
      .locator("#account-access")
      .getByRole("link", { name: "Sign in", exact: true }),
  ).toHaveAttribute("href", "/local/session?intent=sign-in");
  await page
    .locator("header")
    .getByRole("link", { name: "Begin privately", exact: true })
    .click();
  await expect(
    page.getByRole("heading", {
      name: "Account creation is not active in this local profile",
    }),
  ).toBeVisible();
  await expect(
    page.getByText(
      "No email, password, or real account is created by this local harness.",
    ),
  ).toBeVisible();
  await page.getByRole("link", { name: "EMORAPY" }).click();
  await expect(page).toHaveURL(/\/start$/);

  await page
    .locator("#account-access")
    .getByRole("link", { name: "Sign in", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "Internal test sign-in" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Open Maya's account" }).click();
  await expect(page).toHaveURL(/\/home$/);

  const anonymousContext = await browser.newContext({ baseURL });
  const anonymousPage = await anonymousContext.newPage();

  try {
    for (const path of ["/home", "/private", "/relationship", "/cases/new"]) {
      await anonymousPage.goto(path);
      await expect(anonymousPage).toHaveURL(/\/start$/);
    }
  } finally {
    await anonymousContext.close();
  }
});
