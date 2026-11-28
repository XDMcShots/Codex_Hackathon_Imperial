import { expect } from "@playwright/test";
import { test } from "./support/isolated-fictional-app";
import { Pool } from "pg";
import { startSession } from "./support/active-room";

for (const mode of [
  "mismatched-source-can-structure",
  "mismatched-source-author",
  "mismatched-source-content",
] as const) {
  test(`[ACTIVE-102] withdrawal result ${mode}`, async ({
    browser,
    isolatedFixture,
  }) => {
    test.setTimeout(60_000);
    const { origin: baseURL, databaseUrl, namespace } = isolatedFixture;
    const pool = new Pool({ connectionString: databaseUrl });
    const context = await browser.newContext({
        baseURL,
        viewport: { width: 1280, height: 900 },
      }),
      page = await context.newPage();
    page.setDefaultTimeout(5000);
    try {
      await startSession(page, "Maya");
      const actor = (await (await context.request.get("/api/me")).json()).data
        .id as string;
      const created = await context.request.post("/api/private/threads", {
        headers: { "Idempotency-Key": `withdraw-char-${mode}-${Date.now()}` },
      });
      expect(created.status()).toBe(200);
      const thread = (await created.json()).data;
      const sourceText = "Fictional eligible private source for withdrawal.";
      const saved = await context.request.post(
        `/api/private/threads/${thread.id}/messages`,
        {
          headers: { "X-Emorapy-Expected-Principal": actor },
          data: {
            text: sourceText,
            clientMessageId: `withdraw-char-source-${mode}-${Date.now()}`,
            expectedThreadVersion: thread.version,
          },
        },
      );
      expect(saved.status()).toBe(200);
      const messageId = (await saved.json()).data.messageId as string;
      const snapshot = async () => {
        const r = await pool.query(
          "SELECT m.owner_user_id,m.version,m.future_model_use_state,m.future_model_use_version,a.eligibility_epoch,a.authority_version,a.continuity_epoch,a.current_context_segment_id FROM private_messages m JOIN private_thread_context_authorities a ON a.thread_id=m.thread_id AND a.fixture_namespace=m.fixture_namespace WHERE m.fixture_namespace=$1 AND m.id=$2 AND m.owner_user_id=$3",
          [namespace, messageId, actor],
        );
        expect(r.rowCount).toBe(1);
        return r.rows[0];
      };
      const runs = async () =>
        (
          await pool.query(
            "SELECT id,started_at FROM private_model_runs WHERE fixture_namespace=$1 AND owner_user_id=$2 AND thread_id=$3 ORDER BY id",
            [namespace, actor, thread.id],
          )
        ).rows;
      const receipts = async () =>
        pool.query(
          "SELECT actor_user_id,target_id,resulting_version FROM operation_receipts WHERE fixture_namespace=$1 AND actor_user_id=$2 AND target_id=$3 AND command_type='private_message.withdraw_future_use'",
          [namespace, actor, messageId],
        );
      const before = await snapshot(),
        beforeRuns = await runs();
      expect(before.future_model_use_state).toBe("eligible");
      expect(beforeRuns.every((run) => run.started_at === null)).toBe(true);
      await page.goto(`/private?thread=${thread.id}`);
      const composer = page.locator("#private-message"),
        draft = `Fictional unsent withdrawal ${mode}`;
      await composer.fill(draft);
      const article = page.locator("article").filter({ hasText: sourceText });
      await expect(article).toBeVisible();
      await article.locator('summary[aria-label="Message actions"]').click();
      await article
        .getByRole("button", { name: "Stop future AI use", exact: true })
        .click();
      const group = article.getByRole("group", {
        name: "Stop future AI use of this message?",
      });
      const path = `/api/private/messages/${messageId}/future-use-withdrawals`;
      let writes = 0,
        firstStatus = 0,
        runPosts = 0,
        messagePosts = 0;
      page.on("request", (request) => {
        if (
          request.method() === "POST" &&
          /\/messages$/.test(new URL(request.url()).pathname)
        )
          messagePosts++;
      });
      await page.route("**/api/private/threads/*/runs", (route) => {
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
      await page.route(`**${path}`, async (route) => {
        if (route.request().method() !== "POST") return route.continue();
        writes++;
        expect(route.request().headers()["idempotency-key"]).toBeTruthy();
        expect(route.request().headers()["x-emorapy-expected-principal"]).toBe(
          actor,
        );
        const response = await route.fetch();
        firstStatus = response.status();
        expect(firstStatus).toBe(200);
        const payload = await response.json();
        const source = payload.data.thread.messages.find(
          (message: { id: string }) => message.id === messageId,
        );
        expect(source).toMatchObject({
          id: messageId,
          authorType: "human",
          content: sourceText,
          futureModelUseState: "withdrawn",
          canStructure: false,
        });
        if (mode === "mismatched-source-can-structure")
          source.canStructure = true;
        if (mode === "mismatched-source-author")
          source.authorType = "private_ai";
        if (mode === "mismatched-source-content")
          source.content = "Fictional altered source text.";
        return route.fulfill({ response, json: payload });
      });
      await group
        .getByRole("button", { name: "Stop future AI use", exact: true })
        .click();
      await expect.poll(() => writes).toBe(1);
      await expect.poll(() => firstStatus).toBe(200);
      const after = await snapshot(),
        afterReceipts = await receipts();
      expect(after.future_model_use_state).toBe("withdrawn");
      expect(Number(after.future_model_use_version)).toBe(
        Number(before.future_model_use_version) + 1,
      );
      expect(Number(after.eligibility_epoch)).toBe(
        Number(before.eligibility_epoch) + 1,
      );
      expect(Number(after.authority_version)).toBe(
        Number(before.authority_version) + 1,
      );
      expect(after.version).toBe(before.version);
      expect(afterReceipts.rows).toEqual([
        expect.objectContaining({
          actor_user_id: actor,
          target_id: messageId,
          resulting_version: String(Number(after.future_model_use_version)),
        }),
      ]);
      expect(await runs()).toEqual(beforeRuns);
      expect(messagePosts).toBe(0);
      expect(runPosts).toBe(0);
      await expect(
        page.getByRole("heading", {
          name: "Future AI use could not be confirmed",
        }),
      ).toBeVisible();
      await expect(
        page.getByText(/withdrawal may have completed/i),
      ).toBeVisible();
      await expect(page.getByLabel("Unsent private draft")).toHaveValue(draft);
      await expect(page.getByLabel("Unsent private draft")).toHaveJSProperty(
        "readOnly",
        true,
      );
      await expect(
        page.getByRole("button", { name: "Send privately" }),
      ).toHaveCount(0);
      await expect(
        page.getByRole("button", { name: "Stop future AI use", exact: true }),
      ).toHaveCount(0);
      expect(writes).toBe(1);
    } finally {
      await Promise.all([context.close(), pool.end()]);
    }
  });
}
