import { expect } from "@playwright/test";
import { test } from "./support/isolated-fictional-app";
import { Pool } from "pg";
import { startSession } from "./support/active-room";

test("[ACTIVE-082] late New Conversation 401 cannot hide a new Private mount", async ({
  browser,
  isolatedFixture,
}) => {
  test.setTimeout(60_000);
  const { origin: baseURL, databaseUrl, namespace } = isolatedFixture;
  const pool = new Pool({ connectionString: databaseUrl });
  const context = await browser.newContext({ baseURL });
  const page = await context.newPage();
  let release = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  try {
    await startSession(page, "Maya");
    const id = `new_conversation_late_${Date.now()}`;
    const created = await context.request.post("/api/private/threads", {
      headers: { "Idempotency-Key": `${id}_thread` },
    });
    expect(created.status()).toBe(200);
    const thread = (await created.json()).data;
    await page.getByRole("link", { name: "New private chat" }).first().click();
    await expect(page).toHaveURL(/\/private/);
    const composer = page.getByLabel("Message your companion");
    await composer.evaluate((node) => {
      (
        window as unknown as {
          originalComposer: Element;
          oldDocumentMarker: string;
        }
      ).originalComposer = node;
      (
        window as unknown as {
          originalComposer: Element;
          oldDocumentMarker: string;
        }
      ).oldDocumentMarker = "same-document";
    });
    const path = "/api/private/threads";
    const before = await pool.query(
      "SELECT id, owner_user_id, status, version FROM private_threads WHERE fixture_namespace=$1",
      [namespace],
    );
    expect(before.rows).toHaveLength(1);
    expect(before.rows[0].status).toBe("active");
    await page.evaluate((messagePath) => {
      const originalFetch = window.fetch.bind(window);
      window.fetch = async (...args) => {
        const response = await originalFetch(...args);
        const requestUrl =
          typeof args[0] === "string"
            ? args[0]
            : args[0] instanceof Request
              ? args[0].url
              : args[0].href;
        if (
          new URL(requestUrl, window.location.href).pathname === messagePath &&
          args[1]?.method === "POST"
        ) {
          const status = response.status;
          Object.defineProperty(response, "status", {
            get() {
              (
                window as unknown as { oldResponseObserved: boolean }
              ).oldResponseObserved = true;
              return status;
            },
          });
        }
        return response;
      };
    }, path);
    let obtained401 = false;
    let attempts = 0;
    let runPosts = 0;
    page.on("request", (request) => {
      if (
        request.method() === "POST" &&
        new URL(request.url()).pathname ===
          `/api/private/threads/${thread.id}/runs`
      )
        runPosts++;
    });
    await page.route(`**${path}`, async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      expect(route.request().postDataJSON().command).toBe("new_conversation");
      attempts++;
      const response = await route.fetch({
        headers: { ...route.request().headers(), cookie: "" },
      });
      expect(response.status()).toBe(401);
      obtained401 = true;
      await gate;
      return route.fulfill({ response });
    });
    const details = page.getByRole("dialog", { name: "Conversation details" });
    await expect(details).toBeVisible();
    await details
      .getByRole("button", { name: "New conversation", exact: true })
      .click();
    await page.getByRole("button", { name: "Start new conversation" }).click();
    await expect.poll(() => obtained401).toBe(true);
    await page.goBack();
    await expect(page).toHaveURL(/\/home$/);
    await page.getByRole("link", { name: "New private chat" }).first().click();
    await expect(page).toHaveURL(/\/private/);
    await expect(composer).toBeVisible();
    expect(
      await composer.evaluate(
        (node) =>
          node !==
          (window as unknown as { originalComposer: Element }).originalComposer,
      ),
    ).toBe(true);
    expect(
      await page.evaluate(
        () =>
          (window as unknown as { oldDocumentMarker?: string })
            .oldDocumentMarker,
      ),
    ).toBe("same-document");
    const freshDraft = "Fictional new mount draft";
    await composer.fill(freshDraft);
    const late = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname === path,
    );
    release();
    expect((await late).status()).toBe(401);
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            (window as unknown as { oldResponseObserved?: boolean })
              .oldResponseObserved,
        ),
      )
      .toBe(true);
    await expect(
      page.getByRole("heading", { name: "Sign in to continue" }),
    ).toHaveCount(0);
    await expect(composer).toBeVisible();
    await expect(composer).toHaveValue(freshDraft);
    await expect(
      page.locator("header").filter({ hasText: "Maya" }).first(),
    ).toBeVisible();
    const after = await pool.query(
      "SELECT id, owner_user_id, status, version FROM private_threads WHERE fixture_namespace=$1",
      [namespace],
    );
    expect(after.rows).toEqual(before.rows);
    const messages = await pool.query(
      "SELECT id FROM private_messages WHERE fixture_namespace=$1 AND thread_id=$2",
      [namespace, thread.id],
    );
    const runs = await pool.query(
      "SELECT id FROM private_model_runs WHERE fixture_namespace=$1 AND thread_id=$2",
      [namespace, thread.id],
    );
    expect(messages.rowCount).toBe(0);
    expect(runs.rowCount).toBe(0);
    expect(attempts).toBe(1);
    expect(runPosts).toBe(0);
    console.log(
      JSON.stringify({
        obtained401,
        late401Delivered: true,
        newMountVisible: true,
        draftPreserved: true,
        lifecycleMutation: false,
        messageWrites: messages.rowCount,
        runWrites: runs.rowCount,
        attempts,
        runPosts,
      }),
    );
  } finally {
    release();
    await Promise.all([context.close(), pool.end()]);
  }
});
