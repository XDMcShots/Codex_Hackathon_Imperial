import { expect, test } from "@playwright/test";

import { startSession } from "./support/active-room";

// Regression: RP001D-HUB-FAILURE-RECOVERY — an invalid History cursor must
// not render stale records and must offer an explicit recovery path.
// Added during RP-001D incremental verification on 2026-09-15
test("[RP-001D][NFR-PRIV-001] recovers the Repair Plan Hub from an invalid History request", async ({
  page,
}) => {
  await startSession(page, "Maya");

  const invalidCursor = "x".repeat(4_097);
  await page.goto(`/plans?view=history&cursor=${invalidCursor}`);

  await expect(
    page.getByRole("heading", {
      level: 2,
      name: "This history page changed.",
    }),
  ).toBeVisible();
  await expect(page.getByText("Nothing out of date is shown.")).toBeVisible();
  await expect(
    page.getByRole("link", { name: "Restart History", exact: true }),
  ).toHaveAttribute("href", "/plans?view=history");
  await expect(
    page
      .getByRole("navigation", { name: "Primary" })
      .getByRole("link", { name: "Chats", exact: true }),
  ).toHaveAttribute("href", "/chats");

  await page.getByRole("link", { name: /Restart History/ }).click();
  await expect(page).toHaveURL(/\/plans\?view=history$/);
  await expect(
    page.getByRole("heading", {
      level: 2,
      name: /History|No Plan history yet\./,
    }),
  ).toBeVisible();
  await expect(
    page
      .getByRole("navigation", { name: "Repair Plan views" })
      .getByRole("link", { name: "History", exact: true }),
  ).toHaveAttribute("aria-current", "page");
});
