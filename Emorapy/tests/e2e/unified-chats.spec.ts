import { randomUUID } from "node:crypto";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { openAccountMenu, signOut } from "./support/account-menu";

async function signIn(page: Page, name: "Maya" | "Daniel") {
  await page.goto("/local/session");
  await page.getByRole("button", { name: `Open ${name}'s account` }).click();
  await expect(page).toHaveURL(/\/home$/);
}

test("[EMO-UX-006A] unified entry preserves exact owner access, drafts and archive state", async ({
  browser,
  baseURL,
}) => {
  if (!baseURL) throw new Error("Playwright base URL is required.");
  const maya = await browser.newContext({ baseURL });
  const daniel = await browser.newContext({ baseURL });
  const page = await maya.newPage(),
    otherPage = await daniel.newPage();
  try {
    await Promise.all([signIn(page, "Maya"), signIn(otherPage, "Daniel")]);
    const own = (
      await (
        await maya.request.post("/api/private/threads", {
          headers: { "Idempotency-Key": `ux006-own-${randomUUID()}` },
        })
      ).json()
    ).data as { id: string; version: number };
    const foreign = (
      await (
        await daniel.request.post("/api/private/threads", {
          headers: { "Idempotency-Key": `ux006-other-${randomUUID()}` },
        })
      ).json()
    ).data as { id: string };
    await page.goto("/chats");
    await expect(
      page.getByRole("navigation", { name: "Primary" }).getByRole("link"),
    ).toHaveText(["Home", "Chats", "AI Memory", "Repair"]);
    await page.getByRole("button", { name: "Only you", exact: true }).click();
    await expect(page.locator(`[data-thread-id="${foreign.id}"]`)).toHaveCount(
      0,
    );
    await page.locator(`[data-thread-id="${own.id}"]`).click();
    await expect(page).toHaveURL(new RegExp(`/private\\?thread=${own.id}$`));
    const composer = page.getByLabel("Message your companion");
    await composer.fill("UX006_UNSENT_PRIVATE_CANARY");
    page.once("dialog", (dialog) => dialog.dismiss());
    await page
      .getByRole("navigation", { name: "Primary" })
      .getByRole("link", { name: "Chats", exact: true })
      .click();
    await expect(composer).toHaveValue("UX006_UNSENT_PRIVATE_CANARY");
    await expect(page).toHaveURL(new RegExp(`/private\\?thread=${own.id}$`));
    page.once("dialog", (dialog) => dialog.accept());
    await page
      .getByRole("navigation", { name: "Primary" })
      .getByRole("link", { name: "Chats", exact: true })
      .click();
    await expect(page).toHaveURL(/\/chats$/);
    await expect(page.getByText("UX006_UNSENT_PRIVATE_CANARY")).toHaveCount(0);
    const stored = (
      await (await maya.request.get(`/api/private/threads/${own.id}`)).json()
    ).data;
    const started = await maya.request.post("/api/private/threads", {
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": `ux006-next-${randomUUID()}`,
      },
      data: {
        command: "new_conversation",
        expectedActiveThreadId: own.id,
        expectedActiveThreadVersion: stored.version,
      },
    });
    expect(started.ok()).toBe(true);
    await page.goto(`/private?thread=${own.id}`);
    await expect(
      page.getByRole("heading", { name: "Archived conversation", exact: true }),
    ).toBeVisible();
    await expect(page.getByLabel("Message your companion")).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "Reopen conversation", exact: true }),
    ).toHaveCount(0);
    await expect(
      page.getByRole("button", {
        name: "Return to current conversation",
        exact: true,
      }),
    ).toBeVisible();
    for (const query of [
      `thread=${foreign.id}`,
      `thread=${randomUUID()}`,
      `thread=invalid`,
      `thread=${own.id}&thread=${own.id}`,
    ]) {
      const response = await page.goto(`/private?${query}`);
      expect(response?.status()).toBe(404);
      await expect(page.getByLabel("Message your companion")).toHaveCount(0);
    }
    await otherPage.goto("/chats");
    await expect(otherPage.locator(`[data-thread-id="${own.id}"]`)).toHaveCount(
      0,
    );
  } finally {
    await maya.close();
    await daniel.close();
  }
});

test("[EMO-UX-006A] core discovery remains usable at narrow widths and with keyboard navigation", async ({
  page,
}, testInfo) => {
  test.setTimeout(60_000);
  await signIn(page, "Maya");
  for (const width of [1440, 1024, 768, 390, 360, 320]) {
    await page.setViewportSize({ width, height: 900 });
    for (const route of ["/home", "/chats", "/private"]) {
      await page.goto(route);
      // UX-009E: Private keeps its primary navigation in the phone Menu.
      const phoneMenu = route === "/private" && width <= 620;
      if (phoneMenu) await page.getByText("Menu", { exact: true }).click();
      await expect(
        page.getByRole("navigation", { name: "Primary" }),
      ).toBeVisible();
      if (phoneMenu) await page.getByText("Menu", { exact: true }).click();
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= window.innerWidth,
        ),
      ).toBe(true);
      if (width === 390 && route === "/private") {
        const history = page.getByRole("navigation", {
          name: "Conversation history",
        });
        await expect(history).not.toBeVisible();
        await page
          .getByRole("button", { name: "Show chats", exact: true })
          .click();
        await expect(history).toBeVisible();
        await page
          .getByRole("button", { name: "Hide chats", exact: true })
          .click();
        await expect(history).not.toBeVisible();
      }
      if (width === 1440 || width === 390)
        await page.screenshot({
          path: testInfo.outputPath(`${route.slice(1)}-${width}.png`),
          fullPage: true,
        });
    }
  }
  await page.goto("/chats");
  await page.getByRole("button", { name: "Shared", exact: true }).focus();
  await page.keyboard.press("Enter");
  await expect(
    page.getByRole("button", { name: "Shared", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  await page.addStyleTag({ content: "html { font-size: 200% !important; }" });
  // UX-010A (X1-05): account utilities and Sign out are in the account menu.
  await openAccountMenu(page);
  const utilities = page.locator("details[open]").getByRole("link");
  for (const link of await utilities.all()) {
    const box = await link.boundingBox();
    expect(box?.x).toBeGreaterThanOrEqual(0);
    expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(320);
    expect(box?.height).toBeGreaterThanOrEqual(44);
  }
  const results = await new AxeBuilder({ page }).analyze();
  expect(
    results.violations.filter(
      (item) => item.impact === "critical" || item.impact === "serious",
    ),
  ).toEqual([]);
});

test("[EMO-UX-006A] invalidation clears transient Private text and protected discovery", async ({
  browser,
  baseURL,
}) => {
  if (!baseURL) throw new Error("Playwright base URL is required.");
  const context = await browser.newContext({ baseURL });
  try {
    const page = await context.newPage();
    await signIn(page, "Maya");
    await context.request.post("/api/private/threads", {
      headers: { "Idempotency-Key": `ux006-invalid-${randomUUID()}` },
    });
    await page.goto("/private");
    await page
      .getByLabel("Message your companion")
      .fill("UX006_OLD_PRINCIPAL_DRAFT");
    const account = await context.newPage();
    await account.goto("/home");
    await signOut(account);
    await expect(account).toHaveURL(/\/$/);
    await page.bringToFront();
    await page
      .evaluate(() => window.dispatchEvent(new Event("focus")))
      .catch(() => undefined);
    await expect(page).toHaveURL(/\/start$/);
    await expect(page.locator("body")).not.toContainText(
      "UX006_OLD_PRINCIPAL_DRAFT",
    );
    await page.goto("/chats");
    await expect(page).toHaveURL(/\/start$/);
    await expect(
      page.getByRole("navigation", { name: "Conversation history" }),
    ).toHaveCount(0);
  } finally {
    await context.close();
  }
});
