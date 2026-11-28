import { expect, type Page } from "@playwright/test";

// Since EMO-TASK-UX-010A the account utilities and Sign out live in the
// account menu (desktop) or the one-row Menu (chat routes at phone width).
export async function openAccountMenu(page: Page) {
  await page
    .locator("summary[aria-label='Account menu']")
    .filter({ visible: true })
    .or(page.locator("summary").filter({ hasText: /^Menu$/, visible: true }))
    .first()
    .click();
}

export async function signOut(page: Page) {
  await openAccountMenu(page);
  const button = page
    .getByRole("button", { name: "Sign out", exact: true })
    .filter({ visible: true })
    .first();
  await expect(button).toBeVisible();
  await button.click();
}
