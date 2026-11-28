import { expect, test } from "@playwright/test";

test("[EMO-ANA-DECOUPLE-001][EMO-ANA-DECOUPLE-003] keeps deferred account preferences unavailable and exposes the approved page choice", async ({
  page,
}) => {
  await page.goto("/local/session");
  await page.getByRole("button", { name: "Open Maya's account" }).click();
  await expect(page).toHaveURL(/\/home$/);

  const read = await page.request.get("/api/analytics/preferences");
  expect(read.status()).toBe(404);
  expect(read.headers()["cache-control"]).toBe("no-store");

  const write = await page.request.put("/api/analytics/preferences", {
    headers: { "content-type": "application/json" },
    data: "{malformed",
  });
  expect(write.status()).toBe(404);
  expect(write.headers()["cache-control"]).toBe("no-store");

  await page.goto("/privacy");
  await expect(
    page.getByText("EMORAPY is operated by ATM COMMERCE LTD.", {
      exact: true,
    }),
  ).toBeVisible();
  await expect(page.getByText(/our legitimate interests/)).toBeVisible();
  await expect(
    page.getByText(/eligible requests are counted unless you reject them/),
  ).toBeVisible();
  await expect(page.getByText(/not currently configured/)).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Reject page-request analytics" }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Account analytics choice" }),
  ).toHaveCount(0);

  const metadata = await page.request.get("/api/analytics/public-config");
  expect(metadata.status()).toBe(200);
  expect(await metadata.json()).toMatchObject({
    data: {
      publicRequestsEnabled: false,
      accountActivityEnabled: false,
      accountControlsAvailable: false,
    },
  });
});
