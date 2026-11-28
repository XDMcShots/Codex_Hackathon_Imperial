import { expect, test } from "@playwright/test";

import { startSession } from "./support/active-room";
import { openAccountMenu, signOut } from "./support/account-menu";

test("[EMO-TASK-UX-010][X1-05] one top bar with New private chat and one account menu", async ({
  page,
}) => {
  await startSession(page, "Maya");
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/home");
    const header = page.locator("main > header").first();
    await expect(
      header.getByRole("link", { name: "New private chat" }),
    ).toHaveAttribute("href", "/private#new-conversation");
    await expect(
      page.getByRole("link", { name: /Open Context & memory/ }),
    ).toHaveCount(0);
    await expect(header.getByText("Context & memory")).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "Sign out", exact: true }),
    ).not.toBeVisible();

    await openAccountMenu(page);
    for (const name of [
      "Relationship",
      "How I want support",
      "Privacy & support",
    ]) {
      await expect(
        header.getByRole("link", { name, exact: true }),
      ).toBeVisible();
    }
    await expect(
      header.getByRole("link", { name: "Get support now", exact: true }),
    ).toHaveAttribute("href", "/privacy#support");
    await expect(
      page.getByRole("button", { name: "Sign out", exact: true }),
    ).toBeVisible();
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    ).toBe(true);
  }

  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto("/home");
  await signOut(page);
  await expect(page).toHaveURL(/\/$/);
});
