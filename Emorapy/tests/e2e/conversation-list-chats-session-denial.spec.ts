import { expect, test, type BrowserContext } from "@playwright/test";

import { startSession } from "./support/active-room";

async function prepareOlderThreads(context: BrowserContext, identity: string) {
  const existing = await context.request.post("/api/private/threads", {
    headers: { "Idempotency-Key": `${identity}_existing` },
  });
  expect(existing.status()).toBe(200);
  let thread = (await existing.json()).data as { id: string; version: number };
  for (let index = 0; index < 21; index++) {
    const next = await context.request.post("/api/private/threads", {
      headers: { "Idempotency-Key": `${identity}_thread_${index}` },
      data: {
        command: "new_conversation",
        expectedActiveThreadId: thread.id,
        expectedActiveThreadVersion: thread.version,
      },
    });
    expect(next.status()).toBe(200);
    thread = (await next.json()).data as { id: string; version: number };
  }
}

function requireFake(baseURL: string | undefined): asserts baseURL is string {
  if (
    !baseURL ||
    process.env.APP_ENV !== "test" ||
    process.env.MODEL_PROVIDER !== "fake"
  ) {
    throw new Error("An isolated fictional fake environment is required.");
  }
}

test("[ACTIVE-063/068] Chats list neutralizes real session loss but not action-specific failures", async ({
  baseURL,
  browser,
}) => {
  test.setTimeout(90_000);
  requireFake(baseURL);
  const identity = `chats_list_401_${Date.now()}`;
  const context = await browser.newContext({ baseURL });
  const page = await context.newPage();
  try {
    await startSession(page, "Maya");
    await prepareOlderThreads(context, identity);
    await page.goto("/chats");
    const oldList = page.getByRole("navigation", {
      name: "Conversation history",
    });
    const oldMetadata = oldList.locator("[data-thread-id]").first();
    await expect(oldMetadata).toBeVisible();
    const older = page.getByRole("button", {
      name: "Load older conversations",
    });
    await expect(older).toBeVisible();
    let posts = 0;
    page.on("request", (request) => {
      if (request.method() === "POST") posts++;
    });
    for (const status of [403, 500] as const) {
      await page.route(
        "**/api/private/threads?*",
        (route) =>
          route.fulfill({
            status,
            json: {
              error: {
                code: status === 403 ? "forbidden" : "internal_failure",
                message: "Fictional control",
              },
            },
          }),
        { times: 1 },
      );
      const response = page.waitForResponse(
        (candidate) =>
          candidate.request().method() === "GET" &&
          new URL(candidate.url()).pathname === "/api/private/threads",
      );
      await older.click();
      expect((await response).status()).toBe(status);
      await expect(
        page.getByRole("alert").filter({
          hasText: "Older private conversations could not be loaded",
        }),
      ).toBeVisible();
      await expect(oldMetadata).toBeVisible();
      await expect(
        page.getByRole("heading", { name: "Sign in to continue" }),
      ).toHaveCount(0);
    }
    await context.clearCookies();
    const response = page.waitForResponse(
      (candidate) =>
        candidate.request().method() === "GET" &&
        new URL(candidate.url()).pathname === "/api/private/threads",
    );
    await older.click();
    expect((await response).status()).toBe(401);
    await expect
      .soft(page.getByRole("heading", { name: "Sign in to continue" }))
      .toBeVisible({ timeout: 2_000 });
    await expect
      .soft(page.getByRole("button", { name: "Reload and sign in" }))
      .toBeVisible({ timeout: 2_000 });
    await expect.soft(oldMetadata).toBeHidden({ timeout: 2_000 });
    expect(posts).toBe(0);
  } finally {
    await context.close();
  }
});

test("[ACTIVE-063/068] a late real Chats list 401 cannot replace a newer page", async ({
  baseURL,
  browser,
}) => {
  test.setTimeout(90_000);
  requireFake(baseURL);
  const identity = `chats_late_401_${Date.now()}`;
  const context = await browser.newContext({ baseURL });
  const page = await context.newPage();
  let release = () => {};
  try {
    await startSession(page, "Maya");
    await prepareOlderThreads(context, identity);
    await page.goto("/chats");
    const older = page.getByRole("button", {
      name: "Load older conversations",
    });
    await expect(older).toBeVisible();
    await page.evaluate(() => {
      (
        window as unknown as { fictionalDocumentMarker: string }
      ).fictionalDocumentMarker = "same-document";
    });
    let denied = false;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route(
      "**/api/private/threads?*",
      async (route) => {
        const response = await route.fetch();
        expect(response.status()).toBe(401);
        denied = true;
        await gate;
        await route.fulfill({ response });
      },
      { times: 1 },
    );
    await context.clearCookies();
    await older.click();
    await expect.poll(() => denied).toBe(true);
    const restored = await context.request.post("/api/demo/session", {
      data: { fictionalPrincipalKey: "maya" },
    });
    expect(restored.status()).toBe(200);
    await page.getByRole("link", { name: "Home", exact: true }).first().click();
    await expect(page).toHaveURL(/\/home$/);
    expect(
      await page.evaluate(
        () =>
          (window as unknown as { fictionalDocumentMarker?: string })
            .fictionalDocumentMarker,
      ),
    ).toBe("same-document");
    const response = page.waitForResponse(
      (candidate) =>
        candidate.request().method() === "GET" &&
        new URL(candidate.url()).pathname === "/api/private/threads",
      { timeout: 5_000 },
    );
    release();
    expect((await response).status()).toBe(401);
    await expect(
      page.getByRole("heading", { name: "Sign in to continue" }),
    ).toHaveCount(0);
    await expect(page.locator("main")).toBeVisible();
    await expect(page).toHaveURL(/\/home$/);
  } finally {
    release();
    await context.close();
  }
});
