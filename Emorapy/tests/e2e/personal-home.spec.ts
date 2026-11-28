import { expect, test, type Page } from "@playwright/test";
import { openAccountMenu } from "./support/account-menu";
import { homeHeading } from "./support/home";

async function expectNoHorizontalOverflow(page: Page) {
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
}

test("[EMO-UX-001A] presents Personal Home as an action-oriented product entry across supported viewports", async ({
  page,
}) => {
  await page.goto("/local/session");
  await page.getByRole("button", { name: "Open Maya's account" }).click();
  await expect(page).toHaveURL(/\/home$/);

  for (const viewport of [
    { width: 1440, height: 1024 },
    { width: 1024, height: 768 },
    { width: 390, height: 844 },
    { width: 360, height: 800 },
    { width: 320, height: 720 },
  ]) {
    await page.setViewportSize(viewport);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto("/home");

    // UX-010B: viewer-local greeting; New private chat is in the top bar and
    // private conversations sit under "Just you".
    await expect(homeHeading(page, "Maya")).toBeVisible();
    await expect(
      page.getByRole("link", { name: "New private chat" }),
    ).toBeVisible();
    await expect(
      page.getByRole("heading", { level: 2, name: "Just you" }),
    ).toBeVisible();
    await expect(
      page.getByRole("navigation", { name: "Primary" }),
    ).toBeVisible();
    await expect(
      page.getByRole("link", { name: "Home", exact: true }),
    ).toHaveAttribute("aria-current", "page");
    await expect(
      page.getByRole("link", { name: "Repair", exact: true }),
    ).toBeVisible();

    for (const internalCopy of [
      "Fictional participant account",
      "Clerk identity",
      "server-controlled principal",
      "Session boundary",
      "Server resolved",
    ]) {
      await expect(page.getByText(internalCopy, { exact: false })).toHaveCount(
        0,
      );
    }

    const primaryAction = page.getByRole("link", { name: "New private chat" });
    const primaryBounds = await primaryAction.boundingBox();
    expect(primaryBounds).not.toBeNull();
    expect(primaryBounds!.height).toBeGreaterThanOrEqual(44);
    if (viewport.width >= 360) {
      expect(primaryBounds!.y + primaryBounds!.height).toBeLessThanOrEqual(
        viewport.height,
      );
    }

    // UX-010A (X1-05): account utilities and Sign out are in the account menu.
    await openAccountMenu(page);
    const signOut = page.getByRole("button", { name: "Sign out" });
    const signOutBounds = await signOut.boundingBox();
    expect(signOutBounds).not.toBeNull();
    expect(signOutBounds!.height).toBeGreaterThanOrEqual(44);
    await expectNoHorizontalOverflow(page);
  }
});
