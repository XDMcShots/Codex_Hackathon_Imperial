import { expect, test, type Page } from "@playwright/test";

async function expectNoHorizontalOverflow(page: Page) {
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
}

test("[EMO-UX-002B] keeps the actor-relative Repair Plan Hub truthful and usable across supported viewports", async ({
  page,
}) => {
  await page.goto("/local/session");
  await page.getByRole("button", { name: "Open Maya's account" }).click();
  await expect(page).toHaveURL(/\/home$/);

  for (const viewport of [
    { width: 1440, height: 1024 },
    { width: 1024, height: 768 },
    { width: 390, height: 844 },
    { width: 320, height: 720 },
  ]) {
    await page.setViewportSize(viewport);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto("/plans");

    await expect(
      page.getByRole("heading", {
        level: 1,
        name: "Your shared next steps.",
      }),
    ).toBeVisible();
    await expect(
      page
        .getByRole("navigation", { name: "Primary" })
        .getByRole("link", { name: "Repair", exact: true }),
    ).toHaveAttribute("aria-current", "page");

    const viewNavigation = page.getByRole("navigation", {
      name: "Repair Plan views",
    });
    const current = viewNavigation.getByRole("link", {
      name: "Current",
      exact: true,
    });
    const history = viewNavigation.getByRole("link", {
      name: "History",
      exact: true,
    });
    await expect(current).toHaveAttribute("aria-current", "page");
    for (const link of [current, history]) {
      const bounds = await link.boundingBox();
      expect(bounds).not.toBeNull();
      expect(bounds!.height).toBeGreaterThanOrEqual(44);
    }

    for (const prohibitedCopy of [
      "private outcome",
      "completion report",
      "partner confirmed",
      "relationship score",
      "success rate",
    ]) {
      await expect(
        page.getByText(prohibitedCopy, { exact: false }),
      ).toHaveCount(0);
    }
    await expectNoHorizontalOverflow(page);

    await history.click();
    await expect(page).toHaveURL(/\/plans\?view=history$/);
    await expect(history).toHaveAttribute("aria-current", "page");
    await expect(
      page.getByRole("heading", {
        level: 2,
        name: /History|No Plan history yet\./,
      }),
    ).toBeVisible();
    await expectNoHorizontalOverflow(page);
  }
});
