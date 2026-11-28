import { expect } from "@playwright/test";
import { Pool } from "pg";

import { startSession } from "./support/active-room";
import { test } from "./support/isolated-fictional-app";

for (const mode of ["switched", "controlled-403", "same-actor-200"] as const) {
  test(`[ACTIVE-092] Private future-use withdrawal ${mode} workspace boundary`, async ({
    browser,
    isolatedFixture,
  }) => {
    test.setTimeout(60_000);
    const { origin: baseURL, databaseUrl, namespace } = isolatedFixture;
    const pool = new Pool({ connectionString: databaseUrl });
    const context = await browser.newContext({
      baseURL,
      viewport: { width: 1280, height: 900 },
    });
    const page = await context.newPage();
    page.setDefaultTimeout(5_000);
    try {
      await startSession(page, "Maya");
      const actor = (await (await context.request.get("/api/me")).json()).data
        .id as string;
      const created = await context.request.post("/api/private/threads", {
        headers: {
          "Idempotency-Key": `withdraw-session-${mode}-${Date.now()}`,
        },
      });
      expect(created.status()).toBe(200);
      const thread = (await created.json()).data;
      const sourceText = "Fictional eligible private source.";
      const saved = await context.request.post(
        `/api/private/threads/${thread.id}/messages`,
        {
          data: {
            text: sourceText,
            clientMessageId: `withdraw-source-${mode}-${Date.now()}`,
            expectedThreadVersion: thread.version,
          },
        },
      );
      expect(saved.status()).toBe(200);
      const messageId = (await saved.json()).data.messageId as string;
      const snapshot = async () => {
        const result = await pool.query(
          "SELECT m.owner_user_id,m.version,m.future_model_use_state,m.future_model_use_version,a.eligibility_epoch,a.continuity_epoch,a.current_context_segment_id FROM private_messages m JOIN private_thread_context_authorities a ON a.thread_id=m.thread_id AND a.fixture_namespace=m.fixture_namespace WHERE m.fixture_namespace=$1 AND m.id=$2 AND m.owner_user_id=$3",
          [namespace, messageId, actor],
        );
        expect(result.rowCount).toBe(1);
        return result.rows[0];
      };
      const before = await snapshot();
      expect(before.future_model_use_state).toBe("eligible");
      const runSnapshot = async () =>
        (
          await pool.query(
            "SELECT id,started_at FROM private_model_runs WHERE fixture_namespace=$1 AND owner_user_id=$2 AND thread_id=$3 ORDER BY id",
            [namespace, actor, thread.id],
          )
        ).rows;
      const beforeRuns = await runSnapshot();
      expect(beforeRuns.every((run) => run.started_at === null)).toBe(true);
      await page.goto(`/private?thread=${thread.id}`);
      const composer = page.locator("#private-message");
      const draft = `Fictional unsent withdrawal draft ${mode}`;
      await composer.fill(draft);
      const header = page.locator("header").filter({ hasText: "Maya" }).first();
      const article = page.locator("article").filter({ hasText: sourceText });
      await expect(article).toBeVisible();
      await article.locator('summary[aria-label="Message actions"]').click();
      await article
        .getByRole("button", { name: "Stop future AI use", exact: true })
        .click();
      const path = `/api/private/messages/${messageId}/future-use-withdrawals`;
      let writes = 0,
        realStatus = 0,
        messagePosts = 0,
        runPosts = 0;
      let receipt: {
        commandType?: string;
        targetId?: string;
        resultingVersion?: number;
      } | null = null;
      const other401: string[] = [];
      page.on("request", (request) => {
        const name = new URL(request.url()).pathname;
        if (request.method() !== "POST") return;
        if (name === path) writes++;
        if (/\/messages$/.test(name)) messagePosts++;
        if (/\/runs$/.test(name)) runPosts++;
      });
      page.on("response", (response) => {
        if (
          response.status() === 401 &&
          new URL(response.url()).pathname !== path
        )
          other401.push(new URL(response.url()).pathname);
      });
      await page.route(`**${path}`, async (route) => {
        if (route.request().method() !== "POST") return route.continue();
        if (mode === "controlled-403")
          return route.fulfill({
            status: 403,
            json: {
              error: {
                code: "forbidden",
                message: "Fictional withdrawal denial.",
              },
            },
          });
        const actual = await route.fetch();
        realStatus = actual.status();
        if (realStatus === 200) receipt = (await actual.json()).receipt;
        return route.fulfill({ response: actual });
      });
      if (mode === "switched")
        expect(
          (
            await context.request.post("/api/demo/session", {
              data: { fictionalPrincipalKey: "daniel" },
            })
          ).status(),
        ).toBe(200);
      const target = page.waitForResponse(
        (response) =>
          response.request().method() === "POST" &&
          new URL(response.url()).pathname === path,
      );
      await article
        .getByRole("group", { name: "Stop future AI use of this message?" })
        .getByRole("button", { name: "Stop future AI use", exact: true })
        .click();
      const response = await target;
      expect(response.status()).toBe(
        mode === "switched" ? 401 : mode === "controlled-403" ? 403 : 200,
      );
      expect(response.request().headers()["x-emorapy-expected-principal"]).toBe(
        actor,
      );
      const neutral = page.getByRole("heading", {
        name: "Sign in to continue",
      });
      if (mode === "same-actor-200")
        await expect(article.getByRole("status")).toHaveText(
          "Not used for future AI",
        );
      else
        await expect(
          page.locator('div[class*="errorSlot"] p').or(neutral),
        ).toBeVisible();
      const after = await snapshot();
      const afterRuns = await runSnapshot();
      const receipts = await pool.query(
        "SELECT actor_user_id,command_type,target_id,resulting_version FROM operation_receipts WHERE fixture_namespace=$1 AND command_type='private_message.withdraw_future_use' AND target_id=$2",
        [namespace, messageId],
      );
      expect(writes).toBe(1);
      expect(messagePosts).toBe(0);
      expect(runPosts).toBe(0);
      expect(other401).toEqual([]);
      expect(afterRuns).toEqual(beforeRuns);
      expect(afterRuns.every((run) => run.started_at === null)).toBe(true);
      if (mode === "same-actor-200") {
        expect(realStatus).toBe(200);
        expect(after.future_model_use_state).toBe("withdrawn");
        expect(Number(after.future_model_use_version)).toBe(
          Number(before.future_model_use_version) + 1,
        );
        expect(Number(after.eligibility_epoch)).toBe(
          Number(before.eligibility_epoch) + 1,
        );
        expect(after.version).toBe(before.version);
        expect(receipts.rowCount).toBe(1);
        expect(receipts.rows[0]).toMatchObject({
          actor_user_id: actor,
          target_id: messageId,
          command_type: "private_message.withdraw_future_use",
        });
        expect(Number(receipts.rows[0].resulting_version)).toBe(
          Number(after.future_model_use_version),
        );
        expect(receipt).toMatchObject({
          commandType: "private_message.withdraw_future_use",
          targetId: messageId,
          resultingVersion: Number(after.future_model_use_version),
        });
      } else {
        expect(after).toEqual(before);
        expect(receipts.rowCount).toBe(0);
        if (mode === "switched") expect(realStatus).toBe(401);
      }
      console.log(
        JSON.stringify({
          mode,
          response: response.status(),
          realStatus,
          writes,
          messagePosts,
          runPosts,
          before,
          after,
          baselineRunRows: beforeRuns.length,
          unstartedRuns: afterRuns.every((run) => run.started_at === null),
          receiptCount: receipts.rowCount,
          other401,
          headerVisible: await header.isVisible(),
          sourceVisible: await article.isVisible(),
          draftVisible: await composer.isVisible(),
          draftValue: await composer.inputValue(),
        }),
      );
      if (mode === "switched") {
        await expect(neutral).toBeVisible();
        await expect(header).toBeHidden();
        await expect(article).toBeHidden();
        await expect(composer).toBeHidden();
        await expect(composer).toHaveValue(draft);
        await expect(
          page.getByText(/unsaved private text will be lost/i),
        ).toBeVisible();
      } else {
        await expect(neutral).toHaveCount(0);
        await expect(header).toBeVisible();
        await expect(article).toBeVisible();
        await expect(composer).toHaveValue(draft);
        if (mode === "controlled-403")
          await expect(
            page.getByText("Fictional withdrawal denial."),
          ).toBeVisible();
      }
    } finally {
      await Promise.all([context.close(), pool.end()]);
    }
  });
}
