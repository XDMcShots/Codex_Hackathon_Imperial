import { test } from "./support/isolated-fictional-app";
import { expect } from "@playwright/test";
import { Pool } from "pg";

import { attestTestDatabaseTarget } from "../../scripts/database/postgresql-major-attestation";
import { parseTestDatabaseEnvironment } from "@/server/config/database-environment";
import { startSession } from "./support/active-room";

for (const mode of [
  "committed-500",
  "committed-abort",
  "no-forward-500",
  "controlled-403",
  "same-200",
] as const) {
  test(`[ACTIVE-092] characterize Private archive ${mode}`, async ({
    browser,
    baseURL,
    isolatedFixture,
  }) => {
    test.setTimeout(60_000);
    if (
      !baseURL ||
      process.env.APP_ENV !== "test" ||
      process.env.MODEL_PROVIDER !== "fake"
    )
      throw new Error("Isolated fake required.");
    const database = parseTestDatabaseEnvironment({
      ...process.env,
      DEMO_FIXTURE_NAMESPACE: isolatedFixture.namespace,
    });
    await attestTestDatabaseTarget(database.DATABASE_URL);
    const pool = new Pool({ connectionString: database.DATABASE_URL });
    const context = await browser.newContext({ baseURL });
    const page = await context.newPage();
    page.setDefaultTimeout(5_000);
    try {
      await startSession(page, "Maya");
      const actor = (await (await context.request.get("/api/me")).json()).data
        .id as string;
      const created = await context.request.post("/api/private/threads", {
        headers: {
          "Idempotency-Key": `archive-ambiguous-${mode}-${Date.now()}`,
        },
      });
      expect(created.status()).toBe(200);
      const thread = (await created.json()).data;
      await page.goto(`/private?thread=${thread.id}`);
      const composer = page.locator("#private-message");
      const draft = `Fictional unsent archive ${mode}`;
      await composer.fill(draft);
      await page
        .getByRole("button", { name: "Conversation details", exact: true })
        .click();
      const drawer = page.getByRole("dialog", { name: "Conversation details" });
      await drawer
        .getByRole("button", { name: "Archive conversation", exact: true })
        .click();
      const group = page.getByRole("group", {
        name: "Archive this conversation?",
      });
      const path = `/api/private/threads/${thread.id}/archive`;
      const messagePath = `/api/private/threads/${thread.id}/messages`;
      const runPath = `/api/private/threads/${thread.id}/runs`;
      let writes = 0,
        trueStatus = 0,
        messagePosts = 0,
        runPosts = 0;
      await page.route(`**${runPath}`, async (route) => {
        if (route.request().method() !== "POST") return route.continue();
        runPosts++;
        return route.fulfill({
          status: 503,
          json: {
            error: {
              code: "model_unavailable",
              message: "Fictional provider disabled.",
            },
          },
        });
      });
      await page.route(`**${messagePath}`, async (route) => {
        if (route.request().method() !== "POST") return route.continue();
        messagePosts++;
        return route.continue();
      });
      await page.route(`**${path}`, async (route) => {
        if (route.request().method() !== "POST") return route.continue();
        writes++;
        expect(route.request().headers()["x-emorapy-expected-principal"]).toBe(
          actor,
        );
        if (mode === "controlled-403" || mode === "no-forward-500")
          return route.fulfill({
            status: mode === "controlled-403" ? 403 : 500,
            json: {
              error: {
                code:
                  mode === "controlled-403" ? "forbidden" : "internal_failure",
                message: "Fictional archive refusal.",
              },
            },
          });
        const actual = await route.fetch();
        trueStatus = actual.status();
        expect(trueStatus).toBe(200);
        if (mode === "committed-abort") return route.abort();
        if (mode === "committed-500")
          return route.fulfill({
            status: 500,
            json: {
              error: {
                code: "internal_failure",
                message: "Fictional lost archive response.",
              },
            },
          });
        return route.fulfill({ response: actual });
      });
      await group
        .getByRole("button", { name: "Archive conversation", exact: true })
        .click();
      await expect.poll(() => writes).toBe(1);
      const committed =
        mode === "committed-500" ||
        mode === "committed-abort" ||
        mode === "same-200";
      if (committed) await expect.poll(() => trueStatus).toBe(200);
      const unknown = mode.startsWith("committed") || mode === "no-forward-500";
      if (mode === "same-200") await expect(composer).toHaveCount(0);
      else if (mode === "controlled-403")
        await expect(drawer.getByRole("alert")).toBeVisible();
      else
        await expect(
          page.getByRole("heading", { name: "Archive could not be confirmed" }),
        ).toBeVisible();
      const rows = await pool.query(
        "SELECT status,version FROM private_threads WHERE fixture_namespace=$1 AND owner_user_id=$2 AND id=$3",
        [database.DEMO_FIXTURE_NAMESPACE, actor, thread.id],
      );
      const receipts = await pool.query(
        "SELECT actor_user_id,target_id,resulting_version FROM operation_receipts WHERE fixture_namespace=$1 AND actor_user_id=$2 AND command_type='private_thread.archive'",
        [database.DEMO_FIXTURE_NAMESPACE, actor],
      );
      expect(rows.rowCount).toBe(1);
      expect(rows.rows[0].status).toBe(committed ? "archived" : "active");
      expect(receipts.rowCount).toBe(committed ? 1 : 0);
      if (committed)
        expect(receipts.rows[0]).toMatchObject({
          actor_user_id: actor,
          target_id: thread.id,
        });
      if (mode === "controlled-403") {
        await expect(
          group.getByRole("button", { name: "Cancel", exact: true }),
        ).toBeEnabled();
        await expect(composer).toHaveValue(draft);
      } else if (unknown) {
        const heldDraft = page.getByLabel("Unsent private draft");
        await expect(heldDraft).toHaveValue(draft);
        await expect(heldDraft).toHaveJSProperty("readOnly", true);
        await expect(
          page.getByRole("button", { name: "Send privately" }),
        ).toHaveCount(0);
        await expect(
          page.getByRole("button", {
            name: "Archive conversation",
            exact: true,
          }),
        ).toHaveCount(0);
        await expect(
          page.getByRole("button", { name: "Reload", exact: true }),
        ).toBeVisible();
      }
      const messages = await pool.query(
        "SELECT id FROM private_messages WHERE fixture_namespace=$1 AND owner_user_id=$2 AND thread_id=$3",
        [database.DEMO_FIXTURE_NAMESPACE, actor, thread.id],
      );
      expect(messages.rowCount).toBe(0);
      expect(writes).toBe(1);
      expect(messagePosts).toBe(0);
      expect(runPosts).toBe(0);
    } finally {
      await Promise.all([context.close(), pool.end()]);
    }
  });
}
