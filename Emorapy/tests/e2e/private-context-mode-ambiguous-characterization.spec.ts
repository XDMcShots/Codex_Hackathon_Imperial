import { expect } from "@playwright/test";
import { Pool } from "pg";
import { startSession } from "./support/active-room";
import { test } from "./support/isolated-fictional-app";

for (const mode of [
  "committed-500",
  "committed-abort",
  "no-forward-500",
  "controlled-403",
  "same-200",
] as const) {
  test(`[ACTIVE-082] characterize Private context mode ${mode}`, async ({
    browser,
    isolatedFixture,
  }) => {
    test.setTimeout(60_000);
    const { origin: baseURL, databaseUrl, namespace } = isolatedFixture;
    const pool = new Pool({ connectionString: databaseUrl });
    const context = await browser.newContext({ baseURL });
    const page = await context.newPage();
    page.setDefaultTimeout(5_000);
    try {
      await startSession(page, "Maya");
      const actor = (await (await context.request.get("/api/me")).json()).data
        .id as string;
      const created = await context.request.post("/api/private/threads", {
        headers: {
          "Idempotency-Key": `context-ambiguous-${mode}-${Date.now()}`,
        },
      });
      expect(created.status()).toBe(200);
      const thread = (await created.json()).data;
      const snapshot = async () => {
        const result = await pool.query(
          "SELECT t.status,t.version,a.context_mode,a.context_mode_version,a.continuity_epoch,a.eligibility_epoch,a.current_context_segment_id,a.authority_version FROM private_threads t JOIN private_thread_context_authorities a ON a.thread_id=t.id AND a.fixture_namespace=t.fixture_namespace WHERE t.fixture_namespace=$1 AND t.id=$2 AND t.owner_user_id=$3",
          [namespace, thread.id, actor],
        );
        expect(result.rowCount).toBe(1);
        return result.rows[0];
      };
      const before = await snapshot();
      expect(before.context_mode).toBe("ordinary");
      await page.goto(`/private?thread=${thread.id}`);
      const composer = page.locator("#private-message");
      const draft = `Fictional unsent context mode ${mode}`;
      await composer.fill(draft);
      await page
        .getByRole("button", { name: "Conversation details", exact: true })
        .click();
      const drawer = page.getByRole("dialog", { name: "Conversation details" });
      await drawer
        .getByRole("button", {
          name: "Use current conversation only",
          exact: true,
        })
        .click();
      const group = page.getByRole("group", {
        name: "Use current conversation only?",
      });
      const path = `/api/private/threads/${thread.id}/context-modes/current-segment-only`;
      const messagePath = `/api/private/threads/${thread.id}/messages`;
      const runPath = `/api/private/threads/${thread.id}/runs`;
      let writes = 0,
        trueStatus = 0,
        messagePosts = 0,
        runPosts = 0;
      await page.route(`**${runPath}`, (route) => {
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
      await page.route(`**${messagePath}`, (route) => {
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
                message: "Fictional context refusal.",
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
                message: "Fictional response loss.",
              },
            },
          });
        return route.fulfill({ response: actual });
      });
      await group
        .getByRole("button", {
          name: "Use current conversation only",
          exact: true,
        })
        .click();
      await expect.poll(() => writes).toBe(1);
      const committed =
        mode === "committed-500" ||
        mode === "committed-abort" ||
        mode === "same-200";
      if (committed) await expect.poll(() => trueStatus).toBe(200);
      if (mode === "same-200")
        await expect(
          page
            .getByRole("status")
            .filter({ hasText: "Current conversation only" }),
        ).toBeVisible();
      else if (mode === "controlled-403")
        await expect(drawer.getByRole("alert")).toBeVisible();
      else
        await expect(
          page.getByRole("heading", {
            name: "Context change could not be confirmed",
          }),
        ).toBeVisible();
      const after = await snapshot();
      const receipts = await pool.query(
        "SELECT actor_user_id,target_id,resulting_version FROM operation_receipts WHERE fixture_namespace=$1 AND actor_user_id=$2 AND command_type='private_thread.enter_current_segment_only'",
        [namespace, actor],
      );
      expect(receipts.rowCount).toBe(committed ? 1 : 0);
      if (committed) {
        expect(receipts.rows[0]).toMatchObject({
          actor_user_id: actor,
          target_id: thread.id,
        });
        expect(after.context_mode).toBe("current_segment_only");
        expect(Number(after.context_mode_version)).toBe(
          Number(before.context_mode_version) + 1,
        );
        expect(Number(after.continuity_epoch)).toBe(
          Number(before.continuity_epoch) + 1,
        );
        expect(Number(after.eligibility_epoch)).toBe(
          Number(before.eligibility_epoch) + 1,
        );
      } else expect(after).toEqual(before);
      if (mode === "same-200") await expect(composer).toHaveValue(draft);
      else if (mode === "controlled-403") {
        await expect(drawer.getByRole("alert")).toBeVisible();
        await expect(
          group.getByRole("button", { name: "Cancel", exact: true }),
        ).toBeEnabled();
        await expect(composer).toHaveValue(draft);
      } else {
        const heldDraft = page.getByLabel("Unsent private draft");
        await expect(heldDraft).toHaveValue(draft);
        await expect(heldDraft).toHaveJSProperty("readOnly", true);
        await expect(
          page.getByRole("button", { name: "Send privately" }),
        ).toHaveCount(0);
        await expect(
          page.getByRole("button", {
            name: "Use current conversation only",
            exact: true,
          }),
        ).toHaveCount(0);
        await expect(
          page.getByRole("button", { name: "Reload", exact: true }),
        ).toBeVisible();
      }
      const messages = await pool.query(
        "SELECT id FROM private_messages WHERE fixture_namespace=$1 AND owner_user_id=$2 AND thread_id=$3",
        [namespace, actor, thread.id],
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
