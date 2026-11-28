import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { openAccountMenu, signOut } from "./support/account-menu";

async function expectNoBlockingAxeViolations(page: Page) {
  if (new URL(page.url()).pathname === "/private") {
    await expect(
      page.getByRole("region", { name: "Private messages", exact: true }),
    ).toBeVisible();
  }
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

async function expectNoHorizontalOverflow(page: Page) {
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
}

test("Product Entry keeps a truthful start action inside supported first folds", async ({
  page,
}) => {
  for (const viewport of [
    { width: 1280, height: 720 },
    { width: 360, height: 800 },
  ]) {
    await page.setViewportSize(viewport);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto("/start");

    await expect(
      page.getByRole("heading", {
        level: 1,
        name: "Find the words. Understand each other. Choose a way forward.",
      }),
    ).toBeVisible();
    await expect(page.getByText("Separate accounts")).toBeVisible();
    await expect(page.getByText("Build Week prototype")).toHaveCount(0);
    await expect(
      page.getByText("Deterministic prototype foundation ready"),
    ).toHaveCount(0);

    const primaryStart = page
      .locator('section[aria-labelledby="product-entry-title"]')
      .getByRole("link", { name: "Begin privately", exact: true })
      .first();
    await expect(primaryStart).toHaveAttribute(
      "href",
      "/local/session?intent=create-account",
    );
    await expect(primaryStart).toBeVisible();
    const startBounds = await primaryStart.boundingBox();
    expect(startBounds).not.toBeNull();
    expect(startBounds!.y + startBounds!.height).toBeLessThanOrEqual(
      viewport.height,
    );
    await expectNoHorizontalOverflow(page);
    await primaryStart.click();
    await expect(page).toHaveURL(/\/local\/session\?intent=create-account$/);
    await expect(
      page.getByRole("heading", {
        name: "Account creation is not active in this local profile",
      }),
    ).toBeVisible();
  }
});

test("entry, home, private chat, and relationship setup pass the automated accessibility lane", async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/start");

  await page.keyboard.press("Tab");
  const skipLink = page.getByRole("link", { name: "Skip to main content" });
  await expect(skipLink).toBeFocused();
  await expect(skipLink).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/#main-content$/);

  await expectNoBlockingAxeViolations(page);
  await expectNoHorizontalOverflow(page);

  await page.goto("/local/session");
  await page.getByRole("button", { name: "Open Maya's account" }).click();
  await expect(page).toHaveURL(/\/home$/);
  await expectNoBlockingAxeViolations(page);
  await expectNoHorizontalOverflow(page);

  await page
    .getByRole("navigation", { name: "Primary" })
    .getByRole("link", { name: "Repair", exact: true })
    .click();
  await expect(page).toHaveURL(/\/plans$/);
  await expectNoBlockingAxeViolations(page);
  await expectNoHorizontalOverflow(page);

  await page
    .getByRole("navigation", { name: "Repair Plan views" })
    .getByRole("link", { name: "History", exact: true })
    .click();
  await expect(page).toHaveURL(/\/plans\?view=history$/);
  await expectNoBlockingAxeViolations(page);
  await expectNoHorizontalOverflow(page);

  await page.getByRole("link", { name: "EMORAPY" }).click();
  await expect(page).toHaveURL(/\/home$/);

  // UX-010B: New private chat is in the top bar, not on Home.
  await page.getByRole("link", { name: "New private chat" }).click();
  await expect(page).toHaveURL(/\/private#new-conversation$/);
  await expectNoBlockingAxeViolations(page);
  await expectNoHorizontalOverflow(page);

  await page.getByText("Menu", { exact: true }).click();
  await page.getByRole("link", { name: "How I want support" }).click();
  await expect(page).toHaveURL(/\/private\/context$/);
  await expectNoBlockingAxeViolations(page);
  await expectNoHorizontalOverflow(page);

  await page.getByRole("link", { name: "EMORAPY" }).click();
  await expect(page).toHaveURL(/\/home$/);
  // UX-010A (X1-05): account utilities and Sign out are in the account menu.
  await openAccountMenu(page);
  await page.getByRole("link", { name: "Relationship", exact: true }).click();
  await expect(page).toHaveURL(/\/relationship$/);
  await expectNoBlockingAxeViolations(page);
  await expectNoHorizontalOverflow(page);

  await page.getByRole("link", { name: "EMORAPY" }).click();
  await expect(page).toHaveURL(/\/home$/);

  await signOut(page);
});
