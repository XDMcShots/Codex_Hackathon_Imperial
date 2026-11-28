import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { signOut } from "./support/account-menu";
import { homeHeading } from "./support/home";

async function expectNoHorizontalOverflow(page: Page) {
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
}

async function expectNoBlockingAxeViolations(page: Page) {
  const results = await new AxeBuilder({ page }).analyze();
  expect(
    results.violations.filter(
      (violation) =>
        violation.impact === "critical" || violation.impact === "serious",
    ),
  ).toEqual([]);
}

test("[EMO-UX-004A][EMO-UX-004B] explains the actor-relative Private and Shared boundary without a universal inventory claim", async ({
  page,
}) => {
  await page.goto("/local/session");
  await page.getByRole("button", { name: "Open Maya's account" }).click();
  await expect(page).toHaveURL(/\/home$/);

  const prefetchedMemoryRequests: string[] = [];
  page.on("request", (request) => {
    if (request.url().includes("/memory")) {
      prefetchedMemoryRequests.push(request.url());
    }
  });
  // UX-010A (X1-05): AI Memory is reached from the module navigation; no
  // account link duplicates it.
  const accountUtility = page
    .getByRole("navigation", { name: "Primary" })
    .getByRole("link", { name: "AI Memory", exact: true });
  const homeEntry = page.getByRole("link", {
    // UX-009N (M-11): the Home shortcut uses the navigation name.
    name: "Review AI Memory",
  });
  await expect(accountUtility).toBeVisible();
  await expect(homeEntry).toBeVisible();
  expect(
    (await accountUtility.boundingBox())?.height ?? 0,
  ).toBeGreaterThanOrEqual(44);
  await page.waitForTimeout(500);
  expect(prefetchedMemoryRequests).toEqual([]);
  await homeEntry.click();
  await expect(page).toHaveURL(/\/memory$/);
  const relationshipResponse = await page
    .context()
    .request.get("/api/relationships");
  expect(relationshipResponse.ok()).toBe(true);
  const relationship = await relationshipResponse.json();
  const expectedSharedHeading =
    relationship.data.lifecycle?.status === "linked"
      ? `Shared with ${relationship.data.lifecycle.otherParticipant.displayName}`
      : "Shared context";

  for (const viewport of [
    { width: 1440, height: 1024 },
    { width: 390, height: 844 },
    { width: 360, height: 800 },
    { width: 320, height: 720 },
  ]) {
    await page.setViewportSize(viewport);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.reload();

    await expect(
      page.getByRole("heading", {
        level: 1,
        name: "What shapes your conversations",
      }),
    ).toBeVisible();
    await expect(
      page.getByRole("heading", { level: 3, name: "Private to Maya" }),
    ).toBeVisible();
    await expect(
      page.getByRole("heading", {
        level: 3,
        name: "Only by explicit choice",
      }),
    ).toBeVisible();
    await expect(
      page.getByRole("heading", {
        level: 3,
        name: expectedSharedHeading,
        exact: true,
      }),
    ).toBeVisible();
    await expect(
      page.getByRole("navigation", { name: "Primary" }).getByRole("link", {
        name: "Chats",
        exact: true,
      }),
    ).not.toHaveAttribute("aria-current", "page");
    await expect(
      page
        .getByRole("navigation", { name: "Primary" })
        .getByRole("link", { name: "AI Memory", exact: true }),
    ).toHaveAttribute("aria-current", "page");

    for (const action of ["Review privately", "See where context comes from"]) {
      const link = page.getByRole("link", { name: new RegExp(action) });
      await expect(link).toBeVisible();
      expect((await link.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(
        44,
      );
    }
    const sharedEntry = page.getByRole("link", {
      name: /Review relationship|Open Trust Ledger/,
    });
    await expect(sharedEntry).toBeVisible();
    expect(await sharedEntry.getAttribute("href")).toMatch(
      /^\/relationship$|^\/rooms\/[a-f0-9-]+#mobile-room-support-context-panel$/,
    );

    // UX-009N (M-07): the coverage limit is stated in plain words.
    await expect(
      page.getByText("This is not a full list of everything stored.", {
        exact: false,
      }),
    ).toBeVisible();
    await expectNoHorizontalOverflow(page);
    await expectNoBlockingAxeViolations(page);
  }

  await page.setViewportSize({ width: 320, height: 720 });
  await page.goto("/memory");
  await page.addStyleTag({
    content: "html { font-size: 200% !important; }",
  });
  await expect(
    page.getByRole("heading", {
      level: 1,
      name: "What shapes your conversations",
    }),
  ).toBeVisible();
  await expect(
    page.getByRole("link", { name: /Review privately/ }),
  ).toBeVisible();
  await expectNoHorizontalOverflow(page);
  await expectNoBlockingAxeViolations(page);

  prefetchedMemoryRequests.length = 0;
  await page.goto("/private");
  await expect(
    page.getByRole("link", { name: "Context & memory", exact: true }),
  ).toHaveCount(0);
  await page
    .getByRole("button", { name: "Conversation details", exact: true })
    .click();
  const privateEntry = page.getByRole("link", {
    name: "Review what may shape replies",
  });
  await expect(privateEntry).toBeVisible();
  await page.waitForTimeout(500);
  expect(prefetchedMemoryRequests).toEqual([]);
  await privateEntry.click();
  await expect(page).toHaveURL(/\/memory$/);
});

test("[EMO-UX-004B][NFR-PRIV-001] replaces principal-bound orientation across account switch, history, and sign-out", async ({
  baseURL,
  browser,
  page,
}) => {
  if (!baseURL) throw new Error("Playwright base URL is required.");
  await page.goto("/local/session");
  await page.getByRole("button", { name: "Open Maya's account" }).click();
  await expect(page).toHaveURL(/\/home$/);
  await page.goto("/memory");
  await expect(
    page.getByText("Private to Maya", { exact: true }),
  ).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute(
    "data-authenticated-page-freshness-ready",
    "true",
  );

  await page.goto("/local/session");
  await page
    .getByRole("button", { name: "Switch to Daniel's account" })
    .click();
  await expect(page).toHaveURL(/\/home$/);
  await page.goBack();
  await expect(page).toHaveURL(/\/memory$/);
  await expect(
    page.getByText("Private to Daniel", { exact: true }),
  ).toBeVisible();
  await expect(page.getByText("Private to Maya", { exact: true })).toHaveCount(
    0,
  );
  await page.goForward();
  await expect(page).toHaveURL(/\/home$/);
  await expect(homeHeading(page, "Daniel")).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL(/\/memory$/);
  await expect(
    page.getByText("Private to Daniel", { exact: true }),
  ).toBeVisible();

  // UX-010A (X1-05): account utilities and Sign out are in the account menu.
  await signOut(page);
  await expect(page).toHaveURL(/\/$/);
  await page.goto("/memory");
  await expect(page).toHaveURL(/\/start$/);

  const anonymousContext = await browser.newContext({ baseURL });
  try {
    const anonymousPage = await anonymousContext.newPage();
    await anonymousPage.goto("/memory");
    await expect(anonymousPage).toHaveURL(/\/start$/);
  } finally {
    await anonymousContext.close();
  }
});
