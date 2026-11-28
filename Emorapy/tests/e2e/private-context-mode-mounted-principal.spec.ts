import { expect } from "@playwright/test";
import { Pool } from "pg";

import { startSession } from "./support/active-room";
import { test } from "./support/isolated-fictional-app";

for (const mode of ["switched", "controlled-403", "same-actor-200"] as const) {
  test(`[ACTIVE-092] Private Current Conversation Only ${mode} workspace boundary`, async ({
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
        headers: { "Idempotency-Key": `context-session-${mode}-${Date.now()}` },
      });
      expect(created.status()).toBe(200);
      const thread = (await created.json()).data;
      const snapshot = async () => {
        const result = await pool.query(
          "SELECT t.status,t.version,a.context_mode,a.context_mode_version,a.continuity_epoch,a.eligibility_epoch,a.current_context_segment_id,a.authority_version,a.lifecycle_version,(SELECT count(*) FROM private_context_segments s WHERE s.fixture_namespace=t.fixture_namespace AND s.thread_id=t.id) AS segments FROM private_threads t JOIN private_thread_context_authorities a ON a.thread_id=t.id AND a.fixture_namespace=t.fixture_namespace WHERE t.fixture_namespace=$1 AND t.id=$2 AND t.owner_user_id=$3",
          [namespace, thread.id, actor],
        );
        expect(result.rowCount).toBe(1);
        return result.rows[0];
      };
      const before = await snapshot();
      expect(before.context_mode).toBe("ordinary");
      await page.goto(`/private?thread=${thread.id}`);
      const composer = page.locator("#private-message");
      const draft = `Fictional context mode draft ${mode}`;
      await composer.fill(draft);
      const header = page.locator("header").filter({ hasText: "Maya" }).first();
      await expect(header).toBeVisible();
      await page
        .getByRole("button", { name: "Conversation details", exact: true })
        .click();
      await page
        .getByRole("dialog", { name: "Conversation details" })
        .getByRole("button", {
          name: "Use current conversation only",
          exact: true,
        })
        .click();
      const path = `/api/private/threads/${thread.id}/context-modes/current-segment-only`;
      let writes = 0,
        realStatus = 0,
        messagePosts = 0,
        runPosts = 0;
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
                message: "Fictional context denial.",
              },
            },
          });
        const actual = await route.fetch();
        realStatus = actual.status();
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
      await page
        .getByRole("group", { name: "Use current conversation only?" })
        .getByRole("button", {
          name: "Use current conversation only",
          exact: true,
        })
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
        await expect(
          page
            .getByRole("status")
            .filter({ hasText: "Current conversation only" }),
        ).toBeVisible();
      else if (mode === "switched") await expect(neutral).toBeVisible();
      else
        await expect(
          page
            .getByRole("dialog", { name: "Conversation details" })
            .getByRole("alert"),
        ).toHaveText("Fictional context denial.");
      const receipts = await pool.query(
        "SELECT actor_user_id,command_type,target_id,resulting_version FROM operation_receipts WHERE fixture_namespace=$1 AND command_type='private_thread.enter_current_segment_only'",
        [namespace],
      );
      const after = await snapshot();
      const runs = await pool.query(
        "SELECT id FROM private_model_runs WHERE fixture_namespace=$1 AND owner_user_id=$2 AND thread_id=$3",
        [namespace, actor, thread.id],
      );
      const messages = await pool.query(
        "SELECT id FROM private_messages WHERE fixture_namespace=$1 AND owner_user_id=$2 AND thread_id=$3",
        [namespace, actor, thread.id],
      );
      expect(runs.rowCount).toBe(0);
      expect(messages.rowCount).toBe(0);
      expect(writes).toBe(1);
      expect(messagePosts).toBe(0);
      expect(runPosts).toBe(0);
      expect(other401).toEqual([]);
      if (mode === "same-actor-200") {
        expect(realStatus).toBe(200);
        expect(receipts.rowCount).toBe(1);
        expect(receipts.rows[0]).toMatchObject({
          actor_user_id: actor,
          command_type: "private_thread.enter_current_segment_only",
          target_id: thread.id,
        });
        expect(after.status).toBe("active");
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
          modelRuns: runs.rowCount,
          messages: messages.rowCount,
          other401,
          headerVisible: await header.isVisible(),
          draftVisible: await composer.isVisible(),
          draftValue: await composer.inputValue(),
        }),
      );
      if (mode === "switched") {
        await expect(neutral).toBeVisible();
        await expect(header).toBeHidden();
        await expect(composer).toBeHidden();
        await expect(composer).toHaveValue(draft);
        await expect(
          page.getByText(/unsaved private text will be lost/i),
        ).toBeVisible();
      } else {
        await expect(neutral).toHaveCount(0);
        await expect(header).toBeVisible();
        await expect(composer).toHaveValue(draft);
        if (mode === "controlled-403")
          await expect(
            page.getByText("Fictional context denial."),
          ).toBeVisible();
      }
    } finally {
      await Promise.all([context.close(), pool.end()]);
    }
  });
}
