import { expect } from "@playwright/test";
import { Pool } from "pg";
import { startSession } from "./support/active-room";
import { test } from "./support/isolated-fictional-app";

for (const mode of [
  "committed-500",
  "committed-abort",
  "mismatched-receipt-target",
  "mismatched-receipt-command",
  "mismatched-receipt-version",
  "missing-source",
  "eligible-source",
  "mismatched-source-version",
  "mismatched-eligibility-epoch",
  "no-forward-500",
  "controlled-403",
  "same-200",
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
        retryStatus = 0,
        runPosts = 0,
        messagePosts = 0;
      const keys: string[] = [];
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
        const key = route.request().headers()["idempotency-key"];
        expect(key).toBeTruthy();
        if (!key) throw new Error("Missing operation key");
        keys.push(key);
        expect(route.request().headers()["x-emorapy-expected-principal"]).toBe(
          actor,
        );
        if (
          writes === 1 &&
          (mode === "controlled-403" || mode === "no-forward-500")
        )
          return route.fulfill({
            status: mode === "controlled-403" ? 403 : 500,
            json: {
              error: {
                code:
                  mode === "controlled-403" ? "forbidden" : "internal_failure",
                message: "Fictional withdrawal refusal.",
              },
            },
          });
        const response = await route.fetch();
        if (writes === 1) {
          firstStatus = response.status();
          expect(firstStatus).toBe(200);
          if (mode === "committed-abort") return route.abort();
          if (mode === "committed-500")
            return route.fulfill({
              status: 500,
              json: {
                error: {
                  code: "internal_failure",
                  message: "Fictional lost response.",
                },
              },
            });
          if (
            mode.startsWith("mismatched-") ||
            mode === "missing-source" ||
            mode === "eligible-source"
          ) {
            const payload = await response.json();
            const messages = payload.data.thread.messages as Array<{
              id: string;
              futureModelUseState: string;
              futureModelUseVersion: number;
            }>;
            const source = messages.find((message) => message.id === messageId);
            expect(source).toBeTruthy();
            if (!source)
              throw new Error(
                "Expected target source in withdrawal projection.",
              );
            if (mode === "mismatched-receipt-target")
              payload.receipt.targetId = crypto.randomUUID();
            else if (mode === "mismatched-receipt-command")
              payload.receipt.commandType = "private_thread.archive";
            else if (mode === "mismatched-receipt-version")
              payload.receipt.resultingVersion = Number(
                before.future_model_use_version,
              );
            else if (mode === "missing-source")
              payload.data.thread.messages = messages.filter(
                (message) => message.id !== messageId,
              );
            else if (mode === "eligible-source")
              source.futureModelUseState = "eligible";
            else if (mode === "mismatched-source-version")
              source.futureModelUseVersion = Number(
                before.future_model_use_version,
              );
            else if (mode === "mismatched-eligibility-epoch")
              payload.data.thread.eligibilityEpoch = Number(
                before.eligibility_epoch,
              );
            return route.fulfill({ response, json: payload });
          }
        } else retryStatus = response.status();
        return route.fulfill({ response });
      });
      await group
        .getByRole("button", { name: "Stop future AI use", exact: true })
        .click();
      await expect.poll(() => writes).toBe(1);
      const committed =
        mode === "committed-500" ||
        mode === "committed-abort" ||
        mode.startsWith("mismatched-") ||
        mode === "missing-source" ||
        mode === "eligible-source" ||
        mode === "same-200";
      if (committed) await expect.poll(() => firstStatus).toBe(200);
      const afterFirst = await snapshot(),
        initialReceipts = await receipts();
      expect(initialReceipts.rowCount).toBe(committed ? 1 : 0);
      if (committed) {
        expect(afterFirst.future_model_use_state).toBe("withdrawn");
        expect(Number(afterFirst.future_model_use_version)).toBe(
          Number(before.future_model_use_version) + 1,
        );
        expect(Number(afterFirst.eligibility_epoch)).toBe(
          Number(before.eligibility_epoch) + 1,
        );
        expect(Number(afterFirst.authority_version)).toBe(
          Number(before.authority_version) + 1,
        );
        expect(afterFirst.version).toBe(before.version);
        expect(initialReceipts.rows[0]).toMatchObject({
          actor_user_id: actor,
          target_id: messageId,
          resulting_version: String(
            Number(afterFirst.future_model_use_version),
          ),
        });
      } else expect(afterFirst).toEqual(before);
      if (mode === "same-200") {
        await expect(article.getByRole("status")).toHaveText(
          "Not used for future AI",
        );
        await expect(composer).toHaveValue(draft);
      } else if (mode === "controlled-403") {
        await expect(page.locator('div[class*="errorSlot"] p')).toBeVisible();
        await expect(
          group.getByRole("button", { name: "Cancel" }),
        ).toBeEnabled();
        await expect(composer).toHaveValue(draft);
        await group.getByRole("button", { name: "Cancel" }).click();
        await article
          .getByRole("button", { name: "Stop future AI use", exact: true })
          .click();
        await group
          .getByRole("button", { name: "Stop future AI use", exact: true })
          .click();
        await expect.poll(() => writes).toBe(2);
        await expect.poll(() => retryStatus).toBeGreaterThan(0);
        expect(keys[1]).not.toBe(keys[0]);
        expect(retryStatus).toBe(200);
        await expect(article.getByRole("status")).toHaveText(
          "Not used for future AI",
        );
      } else {
        await expect(
          page.getByRole("heading", {
            name: "Future AI use could not be confirmed",
          }),
        ).toBeVisible();
        await expect(
          page.getByText(/withdrawal may have completed/i),
        ).toBeVisible();
        await expect(
          page.getByText(/earlier request may still finish/i),
        ).toBeVisible();
        await expect(
          page.getByText(/unsaved private text.*lost/i),
        ).toBeVisible();
        const heldDraft = page.getByLabel("Unsent private draft");
        await expect(heldDraft).toHaveValue(draft);
        await expect(heldDraft).toHaveJSProperty("readOnly", true);
        await expect(
          page.getByRole("button", { name: "Send privately" }),
        ).toHaveCount(0);
        await expect(
          page.getByRole("button", { name: "Stop future AI use", exact: true }),
        ).toHaveCount(0);
        await expect(
          page.getByRole("button", { name: "Reload", exact: true }),
        ).toBeVisible();
      }
      const afterFinal = await snapshot(),
        finalReceipts = await receipts(),
        afterRuns = await runs();
      expect(afterRuns).toEqual(beforeRuns);
      expect(messagePosts).toBe(0);
      expect(runPosts).toBe(0);
      if (mode !== "controlled-403") {
        expect(writes).toBe(1);
        expect(afterFinal).toEqual(afterFirst);
        expect(finalReceipts.rows).toEqual(initialReceipts.rows);
      }
    } finally {
      await Promise.all([context.close(), pool.end()]);
    }
  });
}
