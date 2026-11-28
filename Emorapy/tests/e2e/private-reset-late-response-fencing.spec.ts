import { expect } from "@playwright/test";
import { Pool } from "pg";
import { startSession } from "./support/active-room";
import { test } from "./support/isolated-fictional-app";

for (const mode of ["late-200", "late-401", "same-mount-401"] as const) {
  test(`[ACTIVE-100] reset response fencing ${mode}`, async ({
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
      const actor = (await (await context.request.get("/api/me")).json()).data
        .id as string;
      const created = await context.request.post("/api/private/threads", {
        headers: { "Idempotency-Key": `reset-late-${mode}-${Date.now()}` },
      });
      expect(created.status()).toBe(200);
      const thread = (await created.json()).data;
      await page
        .getByRole("link", { name: "New private chat" })
        .first()
        .click();
      await expect(page).toHaveURL(/\/private/);
      const composer = page.getByLabel("Message your companion");
      await expect(composer).toBeVisible();
      await composer.fill("Fictional original private draft");
      await composer.evaluate((node) => {
        Object.assign(window, {
          resetOriginalComposer: node,
          resetDocumentMarker: "same-document",
        });
      });
      const path = `/api/private/threads/${thread.id}/reset-continuity`;
      await page.evaluate((resetPath) => {
        const original = window.fetch.bind(window);
        window.fetch = async (...args) => {
          const url =
            typeof args[0] === "string"
              ? args[0]
              : args[0] instanceof Request
                ? args[0].url
                : args[0].href;
          if (
            new URL(url, window.location.href).pathname ===
              "/api/private/threads" &&
            (!args[1]?.method || args[1].method === "GET") &&
            Reflect.get(window, "resetOldResponseReturned") === true
          ) {
            Reflect.set(window, "resetListAfterOldResponse", true);
          }
          const response = await original(...args);
          if (
            new URL(url, window.location.href).pathname === resetPath &&
            args[1]?.method === "POST"
          ) {
            Reflect.set(window, "resetOldResponseReturned", true);
            const status = response.status;
            Object.defineProperty(response, "status", {
              get() {
                Reflect.set(window, "resetOldResponseObserved", true);
                return status;
              },
            });
          }
          return response;
        };
      }, path);
      let obtained = false,
        resetPosts = 0,
        listGetsAfterRelease = 0,
        runPosts = 0,
        released = false;
      page.on("request", (request) => {
        const pathName = new URL(request.url()).pathname;
        if (
          released &&
          request.method() === "GET" &&
          pathName === "/api/private/threads"
        )
          listGetsAfterRelease++;
        if (
          request.method() === "POST" &&
          pathName === `/api/private/threads/${thread.id}/runs`
        )
          runPosts++;
      });
      await page.route(`**${path}`, async (route) => {
        if (route.request().method() !== "POST") return route.continue();
        resetPosts++;
        expect(route.request().headers()["x-emorapy-expected-principal"]).toBe(
          actor,
        );
        const response = await route.fetch(
          mode === "late-200"
            ? {}
            : { headers: { ...route.request().headers(), cookie: "" } },
        );
        expect(response.status()).toBe(mode === "late-200" ? 200 : 401);
        obtained = true;
        await gate;
        return route.fulfill({ response });
      });
      const drawer = page.getByRole("dialog", { name: "Conversation details" });
      if (!(await drawer.isVisible()))
        await page
          .getByRole("button", { name: "Conversation details", exact: true })
          .click();
      await drawer
        .getByRole("button", { name: "Reset continuity", exact: true })
        .click();
      const group = page.getByRole("group", {
        name: "Reset conversation continuity?",
      });
      await group
        .getByRole("button", { name: "Reset continuity", exact: true })
        .click();
      await expect.poll(() => obtained).toBe(true);
      if (mode !== "same-mount-401") {
        await page.goBack();
        await expect(page).toHaveURL(/\/home$/);
        await page
          .getByRole("link", { name: "New private chat" })
          .first()
          .click();
        await expect(page).toHaveURL(/\/private/);
        await expect(composer).toBeVisible();
        expect(
          await composer.evaluate(
            (node) => node !== Reflect.get(window, "resetOriginalComposer"),
          ),
        ).toBe(true);
        expect(
          await page.evaluate(() => Reflect.get(window, "resetDocumentMarker")),
        ).toBe("same-document");
        await composer.fill("Fictional new mount draft");
      }
      const late = page.waitForResponse(
        (response) =>
          response.request().method() === "POST" &&
          new URL(response.url()).pathname === path,
      );
      released = true;
      release();
      expect((await late).status()).toBe(mode === "late-200" ? 200 : 401);
      await expect
        .poll(() =>
          page.evaluate(() => Reflect.get(window, "resetOldResponseReturned")),
        )
        .toBe(true);
      if (mode === "same-mount-401") {
        await expect(
          page.getByRole("heading", { name: "Sign in to continue" }),
        ).toBeVisible();
      } else {
        await expect(
          page.getByRole("heading", { name: "Sign in to continue" }),
        ).toHaveCount(0);
        await expect(composer).toBeVisible();
        await expect(composer).toHaveValue("Fictional new mount draft");
        await expect(
          page.locator("header").filter({ hasText: "Maya" }).first(),
        ).toBeVisible();
        await page.evaluate(
          () =>
            new Promise<void>((resolve) =>
              requestAnimationFrame(() =>
                requestAnimationFrame(() => resolve()),
              ),
            ),
        );
      }
      const rows = await pool.query(
        "SELECT t.version, a.continuity_epoch FROM private_threads t JOIN private_thread_context_authorities a ON a.thread_id=t.id AND a.fixture_namespace=t.fixture_namespace WHERE t.fixture_namespace=$1 AND t.id=$2 AND t.owner_user_id=$3",
        [namespace, thread.id, actor],
      );
      const receipt = await pool.query(
        "SELECT id FROM operation_receipts WHERE fixture_namespace=$1 AND actor_user_id=$2 AND target_id=$3 AND command_type='private_thread.reset_continuity'",
        [namespace, actor, thread.id],
      );
      expect(rows.rowCount).toBe(1);
      expect(Number(rows.rows[0].version)).toBe(mode === "late-200" ? 2 : 1);
      expect(Number(rows.rows[0].continuity_epoch)).toBe(
        mode === "late-200" ? 2 : 1,
      );
      expect(receipt.rowCount).toBe(mode === "late-200" ? 1 : 0);
      expect(resetPosts).toBe(1);
      expect(runPosts).toBe(0);
      if (mode !== "same-mount-401") {
        expect(
          await page.evaluate(
            () => Reflect.get(window, "resetListAfterOldResponse") === true,
          ),
        ).toBe(false);
        expect(listGetsAfterRelease).toBe(0);
      }
    } finally {
      release();
      await Promise.all([context.close(), pool.end()]);
    }
  });
}
