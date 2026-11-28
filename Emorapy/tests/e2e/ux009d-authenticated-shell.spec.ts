import { expect, test, type Page } from "@playwright/test";

import { startSession } from "./support/active-room";
import { openAccountMenu } from "./support/account-menu";

async function expectNoHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
}

test("[EMO-TASK-UX-009][X1-01][X1-03][RL-06][PC-03] account pages keep the primary navigation and their audience", async ({
  page,
}) => {
  await startSession(page, "Maya");

  await page.goto("/relationship");
  const primary = page.getByRole("navigation", { name: "Primary" });
  await expect(primary.getByRole("link", { name: "Home" })).toBeVisible();
  await expect(page.getByText("Visible to both participants")).toBeVisible();
  // UX-010A (X1-05): account utilities and Sign out are in the account menu.
  await openAccountMenu(page);
  await expect(
    page.getByRole("link", { name: "Relationship", exact: true }),
  ).toHaveAttribute("aria-current", "page");

  await page.goto("/private/context");
  await expect(
    page.getByText("Private to Maya", { exact: true }),
  ).toBeVisible();
  await primary.getByRole("link", { name: "Chats" }).click();
  await expect(page).toHaveURL(/\/chats$/);
});

test("[EMO-TASK-UX-009][X1-01][X1-02][CN-01] flow pages use the focus shell with one way back and a menu out", async ({
  page,
}) => {
  await startSession(page, "Maya");

  await page.goto("/cases/new");
  await expect(page.getByRole("link", { name: "← Return home" })).toBeVisible();
  await expect(
    page.getByText("Private to Maya", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("navigation", { name: "Primary" }),
  ).not.toBeVisible();

  await page.getByText("Menu", { exact: true }).click();
  const primary = page.getByRole("navigation", { name: "Primary" });
  await expect(primary.getByRole("link", { name: "AI Memory" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Sign out" })).toBeVisible();
  await primary.getByRole("link", { name: "Chats" }).click();
  await expect(page).toHaveURL(/\/chats$/);
});

test("[EMO-TASK-UX-009][X1-04] a missing authenticated page is branded and offers a way home", async ({
  page,
}) => {
  await startSession(page, "Maya");

  const response = await page.goto(
    "/cases/00000000-0000-4000-8000-000000000000/safety",
  );
  expect(response?.status()).toBe(404);
  await expect(
    page.getByRole("heading", { level: 1, name: "This page isn’t available." }),
  ).toBeVisible();
  await expect(page.getByText("could not be found")).toHaveCount(0);
  await page.getByRole("link", { name: "Go to Home" }).click();
  await expect(page).toHaveURL(/\/home$/);
});

test("[EMO-TASK-UX-009][X1-01] the focus shell fits a phone width", async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 780 });
  await startSession(page, "Maya");

  await page.goto("/cases/new");
  await expect(page.getByRole("link", { name: "← Return home" })).toBeVisible();
  await expectNoHorizontalScroll(page);
  await page.getByText("Menu", { exact: true }).click();
  await expect(
    page
      .getByRole("navigation", { name: "Primary" })
      .getByRole("link", { name: "Home" }),
  ).toBeInViewport();
  await expectNoHorizontalScroll(page);

  await page.goto("/relationship");
  await expectNoHorizontalScroll(page);
});
