import { expect } from "@playwright/test";
import { Pool } from "pg";
import { startSession } from "./support/active-room";
import { test } from "./support/isolated-fictional-app";

for (const mode of ["success", "list-500", "list-real-401"] as const) {
  test(`[ACTIVE-100] real reset list ${mode}`, async ({
    browser,
    isolatedFixture,
  }) => {
    test.setTimeout(60_000);
    const { origin: baseURL, databaseUrl, namespace } = isolatedFixture;
    const pool = new Pool({ connectionString: databaseUrl });
    const context = await browser.newContext({ baseURL });
    const page = await context.newPage();
    try {
      await startSession(page, "Maya");
      const actor = (await (await context.request.get("/api/me")).json()).data
        .id as string;
      const created = await context.request.post("/api/private/threads", {
        headers: { "Idempotency-Key": `reset-list-${mode}-${Date.now()}` },
      });
      expect(created.status()).toBe(200);
      const thread = (await created.json()).data;
      const snapshot = async () =>
        (
          await pool.query(
            "SELECT t.status,t.version,a.continuity_epoch,a.eligibility_epoch,a.current_context_segment_id FROM private_threads t JOIN private_thread_context_authorities a ON a.thread_id=t.id AND a.fixture_namespace=t.fixture_namespace WHERE t.fixture_namespace=$1 AND t.id=$2 AND t.owner_user_id=$3",
            [namespace, thread.id, actor],
          )
        ).rows[0];
      const before = await snapshot();
      await page.goto(`/private?thread=${thread.id}`);
      const draft = `Fictional reset list draft ${mode}`;
      const composer = page.locator("#private-message");
      await composer.fill(draft);
      await page
        .getByRole("button", { name: "Conversation details", exact: true })
        .click();
      const drawer = page.getByRole("dialog", { name: "Conversation details" });
      await drawer
        .getByRole("button", { name: "Reset continuity", exact: true })
        .click();
      const group = page.getByRole("group", {
        name: "Reset conversation continuity?",
      });
      let resetPosts = 0,
        resetStatus = 0,
        listReads = 0,
        listStatus = 0,
        runPosts = 0,
        messagePosts = 0;
      await page.route(`**/api/private/threads/${thread.id}/runs`, (route) => {
        if (route.request().method() === "POST") {
          runPosts++;
          return route.abort();
        }
        return route.continue();
      });
      await page.route(
        `**/api/private/threads/${thread.id}/messages`,
        (route) => {
          if (route.request().method() === "POST") {
            messagePosts++;
            return route.abort();
          }
          return route.continue();
        },
      );
      await page.route("**/api/private/threads?status=all", async (route) => {
        listReads++;
        expect(route.request().headers()["x-emorapy-expected-principal"]).toBe(
          actor,
        );
        if (mode === "list-500") {
          listStatus = 500;
          return route.fulfill({
            status: 500,
            json: {
              error: {
                code: "internal_failure",
                message: "Fictional list failure",
              },
            },
          });
        }
        const actual = await route.fetch();
        listStatus = actual.status();
        return route.fulfill({ response: actual });
      });
      await page.route(
        `**/api/private/threads/${thread.id}/reset-continuity`,
        async (route) => {
          resetPosts++;
          expect(
            route.request().headers()["x-emorapy-expected-principal"],
          ).toBe(actor);
          const actual = await route.fetch();
          resetStatus = actual.status();
          if (mode === "list-real-401") await context.clearCookies();
          return route.fulfill({ response: actual });
        },
      );
      await group
        .getByRole("button", { name: "Reset continuity", exact: true })
        .click();
      await expect.poll(() => resetStatus).toBe(200);
      await expect
        .poll(() => listStatus)
        .toBe(mode === "success" ? 200 : mode === "list-500" ? 500 : 401);
      if (mode === "list-real-401") {
        await expect(
          page.getByRole("heading", { name: "Sign in to continue" }),
        ).toBeVisible();
        await expect(composer).toBeHidden();
      } else {
        await expect(drawer).toHaveCount(0);
        await expect(composer).toHaveValue(draft);
        await expect(
          page.getByRole("button", { name: "Send privately" }),
        ).toBeEnabled();
        if (mode === "list-500")
          await expect(
            page.getByText(
              /reset, but conversation history could not be refreshed/i,
            ),
          ).toBeVisible();
        else
          await expect(
            page.getByText(
              /reset, but conversation history could not be refreshed/i,
            ),
          ).toHaveCount(0);
      }
      const after = await snapshot();
      expect(Number(after.version)).toBe(Number(before.version) + 1);
      expect(Number(after.continuity_epoch)).toBe(
        Number(before.continuity_epoch) + 1,
      );
      expect(Number(after.eligibility_epoch)).toBe(
        Number(before.eligibility_epoch) + 1,
      );
      expect(after.current_context_segment_id).not.toBe(
        before.current_context_segment_id,
      );
      const receipts = await pool.query(
        "SELECT actor_user_id,target_id,resulting_version FROM operation_receipts WHERE fixture_namespace=$1 AND command_type='private_thread.reset_continuity'",
        [namespace],
      );
      expect(receipts.rows).toEqual([
        expect.objectContaining({
          actor_user_id: actor,
          target_id: thread.id,
          resulting_version: after.version,
        }),
      ]);
      expect(resetPosts).toBe(1);
      expect(listReads).toBe(1);
      expect(runPosts).toBe(0);
      expect(messagePosts).toBe(0);
      console.log(
        JSON.stringify({
          mode,
          resetStatus,
          listStatus,
          resetPosts,
          listReads,
          runPosts,
          messagePosts,
          receiptCount: receipts.rowCount,
        }),
      );
    } finally {
      await Promise.all([context.close(), pool.end()]);
    }
  });
}
