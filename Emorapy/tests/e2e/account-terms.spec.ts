import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

for (const width of [1280, 320]) {
  test(`public account terms and privacy remain readable before signup at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 800 });
    await page.goto("/");
    await page.getByRole("link", { name: "Terms of Use", exact: true }).click();
    await expect(page).toHaveURL(/\/terms$/);
    await expect(page).toHaveTitle("Terms of Use | EMORAPY");
    await expect(
      page.getByRole("heading", { name: "Terms of Use", level: 1 }),
    ).toBeVisible();
    await expect(
      page.getByText("Early access · Version 21 September 2026"),
    ).toBeVisible();
    await expect(
      page.getByText(/parent or legal guardian's permission/),
    ).toBeVisible();
    await expect(page.getByRole("textbox")).toHaveCount(0);

    for (const path of ["/terms", "/privacy"]) {
      await page.goto(path);
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= window.innerWidth,
        ),
      ).toBe(true);
      const results = await new AxeBuilder({ page }).analyze();
      expect(
        results.violations.filter(
          ({ impact }) => impact === "critical" || impact === "serious",
        ),
      ).toEqual([]);
    }

    await page.getByRole("link", { name: "Terms of Use", exact: true }).click();
    await page
      .getByRole("link", { name: "Privacy Notice", exact: true })
      .first()
      .click();
    await expect(page).toHaveURL(/\/privacy$/);
    await expect(
      page.getByText(/Clerk records the acceptance time/),
    ).toBeVisible();
    await page.getByRole("link", { name: "Back to EMORAPY" }).click();
    await expect(page).toHaveURL(/\/start$/);
    await expect(
      page
        .locator("header")
        .getByRole("link", { name: "Begin privately", exact: true }),
    ).toBeVisible();
  });
}
