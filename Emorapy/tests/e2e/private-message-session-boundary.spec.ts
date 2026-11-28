import { expect } from "@playwright/test";
import { Pool } from "pg";

import { startSession } from "./support/active-room";
import { test } from "./support/isolated-fictional-app";

for (const mode of [
  "real-401",
  "controlled-403",
  "controlled-500",
  "same-actor-200",
] as const) {
  test(`[ACTIVE-082] Private human message ${mode} respects workspace boundary`, async ({
    browser,
    isolatedFixture,
  }) => {
    test.setTimeout(90_000);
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
          "Idempotency-Key": `private-message-boundary-${mode}-${Date.now()}`,
        },
      });
      expect(created.status()).toBe(200);
      const thread = (await created.json()).data;
      const oldText = "Fictional previously saved private message.";
      const previous = await context.request.post(
        `/api/private/threads/${thread.id}/messages`,
        {
          data: {
            text: oldText,
            clientMessageId: `private-previous-${mode}-${Date.now()}`,
            expectedThreadVersion: thread.version,
          },
        },
      );
      expect(previous.status()).toBe(200);
      await page.goto(`/private?thread=${thread.id}`);
      await expect(page.getByText(oldText)).toBeVisible();
      const draft = "Fictional unsent private message under session test.";
      const composer = page.locator("#private-message");
      await composer.fill(draft);
      const header = page.locator("header").filter({ hasText: "Maya" }).first();
      await expect(header).toBeVisible();
      const path = `/api/private/threads/${thread.id}/messages`;
      let writes = 0;
      let runs = 0;
      const other401: string[] = [];
      page.on("request", (request) => {
        const target = new URL(request.url()).pathname;
        if (request.method() === "POST" && target === path) writes++;
        if (
          request.method() === "POST" &&
          target === `/api/private/threads/${thread.id}/runs`
        )
          runs++;
      });
      page.on("response", (response) => {
        const target = new URL(response.url()).pathname;
        if (response.status() === 401 && target !== path) other401.push(target);
      });
      if (mode === "controlled-403" || mode === "controlled-500") {
        await page.route(`**${path}`, async (route) => {
          if (route.request().method() !== "POST") return route.continue();
          return route.fulfill({
            status: mode === "controlled-403" ? 403 : 500,
            json: {
              error: {
                code:
                  mode === "controlled-403" ? "forbidden" : "internal_failure",
                message: "Fictional message error.",
              },
            },
          });
        });
      }
      if (mode === "real-401") await context.clearCookies();
      const result = page.waitForResponse(
        (response) =>
          response.request().method() === "POST" &&
          new URL(response.url()).pathname === path,
      );
      await page.getByRole("button", { name: "Send privately" }).click();
      const response = await result;
      expect(response.status()).toBe(
        mode === "real-401"
          ? 401
          : mode === "controlled-403"
            ? 403
            : mode === "controlled-500"
              ? 500
              : 200,
      );
      if (mode === "real-401") {
        await expect(
          page.getByRole("heading", { name: "Sign in to continue" }),
        ).toBeVisible();
      } else if (mode !== "same-actor-200") {
        await expect(
          page.getByText("Your original message is unconfirmed.", {
            exact: true,
          }),
        ).toBeVisible();
      }
      if (mode === "same-actor-200") await expect.poll(() => runs).toBe(1);
      if (mode === "same-actor-200")
        await expect
          .poll(
            async () =>
              (
                await pool.query(
                  "SELECT r.id FROM private_model_runs r JOIN private_messages m ON m.id = r.source_message_id WHERE r.fixture_namespace = $1 AND r.thread_id = $2 AND m.content = $3",
                  [namespace, thread.id, draft],
                )
              ).rowCount,
          )
          .toBe(1);
      const messages = await pool.query(
        "SELECT owner_user_id, author_type, content FROM private_messages WHERE fixture_namespace = $1 AND thread_id = $2 ORDER BY thread_sequence",
        [namespace, thread.id],
      );
      const modelRuns = await pool.query(
        "SELECT r.owner_user_id FROM private_model_runs r JOIN private_messages m ON m.id = r.source_message_id WHERE r.fixture_namespace = $1 AND r.thread_id = $2 AND m.content = $3",
        [namespace, thread.id, draft],
      );
      const ownHuman = messages.rows.filter(
        (row) => row.author_type === "human",
      );
      expect(ownHuman.every((row) => row.owner_user_id === actor)).toBe(true);
      expect(ownHuman.map((row) => row.content)).toEqual(
        mode === "same-actor-200" ? [oldText, draft] : [oldText],
      );
      expect(modelRuns.rowCount).toBe(mode === "same-actor-200" ? 1 : 0);
      expect(runs).toBe(mode === "same-actor-200" ? 1 : 0);
      expect(writes).toBe(1);
      expect(other401).toEqual([]);
      console.log(
        JSON.stringify({
          mode,
          status: response.status(),
          writes,
          runs,
          humanMessages: ownHuman.length,
          modelRuns: modelRuns.rowCount,
          draftVisible: await composer.isVisible(),
          draftValue: await composer.inputValue(),
          oldTranscriptVisible: await page.getByText(oldText).isVisible(),
          headerVisible: await header.isVisible(),
          other401,
        }),
      );
      if (mode === "real-401") {
        await expect(
          page.getByRole("heading", { name: "Sign in to continue" }),
        ).toBeVisible();
        await expect(header).toBeHidden();
        await expect(page.getByText(oldText)).toBeHidden();
        await expect(composer).toBeHidden();
        await expect(composer).toHaveValue(draft);
        await expect(
          page.getByText(/unsaved private text will be lost/i),
        ).toBeVisible();
      } else if (mode !== "same-actor-200") {
        await expect(header).toBeVisible();
        await expect(page.getByText(oldText)).toBeVisible();
        await expect(composer).toHaveValue(draft);
        await expect(
          page.getByRole("button", { name: "Send privately" }),
        ).toBeDisabled();
        await expect(
          page.getByRole("heading", { name: "Sign in to continue" }),
        ).toHaveCount(0);
      } else {
        await expect(header).toBeVisible();
        await expect(page.getByText(draft)).toBeVisible();
      }
    } finally {
      await Promise.all([context.close(), pool.end()]);
    }
  });
}
