import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

test("offers the public origin and seven-source story without an account", async ({
  page,
}) => {
  const about = await page.goto("/about");
  expect(about?.status()).toBe(200);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(
    "Care deservesa way forward.",
  );
  await expect(page.locator('link[rel="canonical"]')).toHaveAttribute(
    "href",
    /\/about$/,
  );
  await page
    .getByRole("link", { name: "Read the research behind the bridge" })
    .click();
  await expect(page).toHaveURL(/\/stories\/the-bridge$/);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(
    "Why support should carry your story forward.",
  );
  await expect(page.locator('link[rel="canonical"]')).toHaveAttribute(
    "href",
    /\/stories\/the-bridge$/,
  );
  await expect(page.locator('li[id^="source-"]')).toHaveCount(7);
  await expect(page.locator("#opening-up")).toContainText("US ages 12–21");
  await expect(page.locator("#professional-time")).toContainText(
    "This is not an EMORAPY saving",
  );
  await expect(page.locator("#handoff-demo")).toContainText(
    "Illustrative future concept",
  );
  const image = page.locator('img[alt^="Watercolour of one adult"]');
  await expect(image).toHaveAttribute("src", /\/_next\/image\?/);
  await expect(image).toHaveJSProperty("complete", true);
  await page
    .getByRole("link", { name: "JAMA Pediatrics", exact: false })
    .first()
    .click();
  await expect(page).toHaveURL(/#source-3$/);
});

test("keeps the fictional brief selectable and each person's boundary independent", async ({
  page,
}) => {
  const posts: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST") posts.push(request.url());
  });
  await page.goto("/stories/the-bridge");
  const history = page.locator('input[data-fragment="history"]');
  const historyPreview = page.locator('[data-preview-fragment="history"]');
  await expect(historyPreview).toBeHidden();
  await history.check();
  await expect(historyPreview).toBeVisible();
  await expect(historyPreview).toContainText(
    "I noticed this during a stressful move.",
  );
  await history.press("Space");
  await expect(historyPreview).toBeHidden();
  await page.getByRole("radio", { name: "Two people", exact: true }).check();
  await expect(page.locator("[data-couple-only]")).toBeVisible();
  await expect(page.locator("[data-couple-only]")).toContainText(
    "You cannot select their private history for them.",
  );
  await expect(page.locator("[data-couple-only] input")).toHaveCount(0);
  for (const checkbox of await page.locator("input[data-fragment]").all())
    await checkbox.uncheck();
  await expect(page.locator("#demo-selection-status")).toContainText("0 of 4");
  await expect(
    page.getByText(
      "You have chosen no fragments. Your history can remain private.",
    ),
  ).toBeVisible();
  await page.getByRole("radio", { name: "One person", exact: true }).check();
  await expect(page.locator("[data-couple-only]")).toBeHidden();
  expect(posts).toEqual([]);
  await expect(
    page.locator("#handoff-demo textarea, #handoff-demo input[type=text]"),
  ).toHaveCount(0);
});

for (const width of [320, 390, 768, 1280]) {
  test(`retains a readable ${width}px public layout`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    for (const route of ["/about", "/stories/the-bridge"]) {
      await page.goto(route);
      await page.evaluate(() => document.fonts.ready);
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= window.innerWidth,
        ),
      ).toBe(true);
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    }
  });
}

test("keeps mobile menu and chapter navigation keyboard operable", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/stories/the-bridge");
  const menu = page.getByRole("button", {
    name: "Open navigation",
    exact: true,
  });
  await menu.click();
  await expect(
    page.getByRole("navigation", { name: "Mobile navigation" }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(menu).toBeFocused();
  await expect(menu).toHaveAttribute("aria-expanded", "false");
  await page.locator("summary").filter({ hasText: "In this story" }).click();
  await page
    .getByRole("navigation", { name: "In this story", exact: true })
    .getByRole("link", { name: "The bridge" })
    .click();
  await expect(page).toHaveURL(/#the-bridge$/);
  await expect(
    page.locator("details").filter({ hasText: "In this story" }),
  ).not.toHaveAttribute("open", "");
});

test("renders honest chart scales and accessible public content", async ({
  page,
}) => {
  for (const route of ["/about", "/stories/the-bridge"]) {
    await page.goto(route);
    const result = await new AxeBuilder({ page }).analyze();
    expect(
      result.violations.filter(
        (v) => v.impact === "critical" || v.impact === "serious",
      ),
      JSON.stringify(result.violations, null, 2),
    ).toEqual([]);
  }
  const ratios = await page
    .locator('figure[aria-labelledby="barrier-visual-title"] dd > span')
    .evaluateAll((tracks) =>
      tracks.map(
        (track) =>
          track.firstElementChild!.getBoundingClientRect().width /
          track.getBoundingClientRect().width,
      ),
    );
  expect(ratios).toHaveLength(3);
  for (const [index, percent] of [72.9, 61.4, 47.7].entries())
    expect(ratios[index]).toBeCloseTo(percent / 100, 3);
  await expect(page.locator("#getting-there")).toContainText("100%");
  await expect(page.locator("#professional-time")).toContainText("60 min");
});
