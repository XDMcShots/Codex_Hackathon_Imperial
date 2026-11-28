import { expect, test } from "@playwright/test";
import { signOut } from "./support/account-menu";
import { homeHeading } from "./support/home";

test("[EMO-SEC-SESSION-004][FR-REL-001][NFR-PRIV-001][NFR-SEC-001] enters and ends one server-resolved fictional session", async ({
  baseURL,
  browser,
  page,
}) => {
  if (!baseURL) {
    throw new Error("Playwright base URL is required.");
  }

  await page.goto("/start");

  await expect(page).toHaveTitle(
    "EMORAPY — Find the words. Choose a way forward.",
  );
  await expect(
    page.getByRole("heading", {
      level: 1,
      name: "Find the words. Understand each other. Choose a way forward.",
    }),
  ).toBeVisible();
  await expect(page.getByText("Separate accounts")).toBeVisible();

  await expect(
    page
      .locator("#account-access")
      .getByRole("link", { name: "Sign in", exact: true }),
  ).toBeVisible();
  await page
    .locator("header")
    .getByRole("link", { name: "Sign in", exact: true })
    .click();
  await page.getByRole("button", { name: "Open Maya's account" }).click();

  await expect(page).toHaveURL(/\/home$/);
  await expect(homeHeading(page, "Maya")).toBeVisible();
  // UX-010A (X1-05): account utilities and Sign out are in the account menu.
  await expect(
    page.locator("summary[aria-label='Account menu']").first(),
  ).toBeVisible();

  const sessionCookies = (await page.context().cookies()).filter(
    (cookie) => cookie.name === "emorapy_session",
  );
  expect(sessionCookies).toHaveLength(1);
  expect(sessionCookies[0]).toMatchObject({
    httpOnly: true,
    sameSite: "Lax",
  });
  expect(await page.evaluate(() => window.localStorage.length)).toBe(0);

  await signOut(page);
  await expect(page).toHaveURL(/\/$/);

  const anonymousContext = await browser.newContext({ baseURL });
  const anonymousPage = await anonymousContext.newPage();

  try {
    await anonymousPage.goto("/home");
    await expect(anonymousPage).toHaveURL(/\/start$/);
  } finally {
    await anonymousContext.close();
  }
});
