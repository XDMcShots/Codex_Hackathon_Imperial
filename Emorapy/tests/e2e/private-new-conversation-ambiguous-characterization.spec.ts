import { expect } from "@playwright/test";
import { Pool } from "pg";

import { startSession } from "./support/active-room";
import { test } from "./support/isolated-fictional-app";

for (const mode of [
  "committed-abort",
  "committed-500",
  "no-forward-403",
  "no-forward-500",
  "same-200",
] as const) {
  test(`[ACTIVE-091] characterize New Conversation ${mode}`, async ({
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
          "Idempotency-Key": `ambiguous-conversation-${mode}-${Date.now()}`,
        },
      });
      expect(created.status()).toBe(200);
      const original = (await created.json()).data;
      await page.goto("/home");
      const draft = `Fictional Home unsent draft ${mode}`;
      const launcher = page.getByRole("region", {
        name: "Start a private chat",
      });
      await launcher
        .getByLabel("Start a private chat", { exact: true })
        .fill(draft);
      await launcher.getByRole("button", { name: "Open private chat" }).click();
      const composer = page.locator("#private-message");
      await expect(composer).toHaveValue(draft);
      const dialog = page.getByRole("dialog", { name: "Conversation details" });
      await expect(dialog).toBeVisible();
      await dialog
        .getByRole("button", { name: "New conversation", exact: true })
        .click();
      const group = dialog.getByRole("group", {
        name: "Start a new conversation?",
      });
      let writes = 0,
        trueStatus = 0,
        messagePosts = 0,
        runPosts = 0,
        messageStatus = 0;
      let newId = "";
      const responseCapture: {
        receipt: {
          operationId?: string;
          commandType?: string;
          targetId?: string;
          resultingVersion?: number;
        } | null;
      } = { receipt: null };
      const other401: string[] = [];
      page.on("request", (request) => {
        if (request.method() !== "POST") return;
        const path = new URL(request.url()).pathname;
        if (path === "/api/private/threads") writes++;
        if (/\/messages$/.test(path)) messagePosts++;
        if (/\/runs$/.test(path)) runPosts++;
      });
      page.on("response", (response) => {
        if (response.status() === 401)
          other401.push(new URL(response.url()).pathname);
      });
      await page.route("**/api/private/threads", async (route) => {
        if (route.request().method() !== "POST") return route.continue();
        expect(route.request().postDataJSON().command).toBe("new_conversation");
        if (mode.startsWith("no-forward"))
          return route.fulfill({
            status: mode === "no-forward-403" ? 403 : 500,
            json: {
              error: {
                code:
                  mode === "no-forward-403" ? "forbidden" : "internal_failure",
                message: "Fictional lifecycle failure.",
              },
            },
          });
        const actual = await route.fetch();
        trueStatus = actual.status();
        if (trueStatus === 200) {
          const body = await actual.json();
          newId = body.data.id;
          responseCapture.receipt = body.receipt;
        }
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
      await page.route(
        `**/api/private/threads/${original.id}/messages`,
        async (route) => {
          if (route.request().method() !== "POST") return route.continue();
          const actual = await route.fetch();
          messageStatus = actual.status();
          return route.fulfill({ response: actual });
        },
      );
      await page.route("**/api/private/threads/*/runs", async (route) =>
        route.fulfill({
          status: 503,
          json: {
            error: {
              code: "internal_failure",
              message: "Fictional run disabled.",
            },
          },
        }),
      );
      await group
        .getByRole("button", { name: "Start new conversation", exact: true })
        .click();
      const unknown = mode.startsWith("committed") || mode === "no-forward-500";
      if (unknown) {
        await expect(
          page.getByRole("heading", {
            name: /conversation.*(?:unconfirmed|could not be confirmed)/i,
          }),
        ).toBeVisible();
        await expect(page.getByLabel("Unsent private draft")).toHaveValue(
          draft,
        );
        await expect(page.getByLabel("Unsent private draft")).toHaveJSProperty(
          "readOnly",
          true,
        );
        await expect(
          page.getByRole("button", { name: "Send privately", exact: true }),
        ).toHaveCount(0);
        await expect(
          page.getByRole("button", {
            name: "Start new conversation",
            exact: true,
          }),
        ).toHaveCount(0);
        await expect(
          page.getByRole("button", { name: "Cancel", exact: true }),
        ).toHaveCount(0);
        await expect(
          page.getByRole("button", { name: /reload/i }),
        ).toBeVisible();
      } else if (mode === "same-200") {
        await expect(composer).toHaveJSProperty("readOnly", false);
      } else await expect(dialog.getByRole("alert")).toBeVisible();
      const threads = await pool.query(
        "SELECT id,status,version FROM private_threads WHERE fixture_namespace=$1 AND owner_user_id=$2 ORDER BY id",
        [namespace, actor],
      );
      const receipts = await pool.query(
        "SELECT id,actor_user_id,command_type,target_id,resulting_version FROM operation_receipts WHERE fixture_namespace=$1 AND actor_user_id=$2 AND command_type='private_thread.new_conversation'",
        [namespace, actor],
      );
      const committed = mode.startsWith("committed") || mode === "same-200";
      expect(threads.rowCount).toBe(committed ? 2 : 1);
      expect(threads.rows.find((row) => row.id === original.id)?.status).toBe(
        committed ? "archived" : "active",
      );
      expect(receipts.rowCount).toBe(committed ? 1 : 0);
      if (committed) {
        expect(trueStatus).toBe(200);
        expect(newId).not.toBe(original.id);
        expect(threads.rows.find((row) => row.id === newId)?.status).toBe(
          "active",
        );
        expect(receipts.rows[0]).toMatchObject({
          actor_user_id: actor,
          command_type: "private_thread.new_conversation",
          target_id: newId,
        });
        expect(Number(receipts.rows[0].resulting_version)).toBe(1);
        expect(responseCapture.receipt).toMatchObject({
          operationId: receipts.rows[0].id,
          commandType: "private_thread.new_conversation",
          targetId: newId,
          resultingVersion: 1,
        });
      }
      expect(writes).toBe(1);
      expect(runPosts).toBe(0);
      expect(other401).toEqual([]);
      let canceled = false;
      if (mode === "no-forward-403") {
        await expect(composer).toHaveValue(draft);
        const cancel = group.getByRole("button", {
          name: "Cancel",
          exact: true,
        });
        canceled = await cancel.isEnabled();
        await cancel.click();
        await expect(composer).toHaveJSProperty("readOnly", false);
      } else if (mode === "same-200") await expect(composer).toHaveValue(draft);
      const messages = await pool.query(
        "SELECT id FROM private_messages WHERE fixture_namespace=$1 AND owner_user_id=$2",
        [namespace, actor],
      );
      console.log(
        JSON.stringify({
          mode,
          trueStatus,
          writes,
          messagePosts,
          messageStatus,
          runPosts,
          other401,
          originalStatus: threads.rows.find((row) => row.id === original.id)
            ?.status,
          newStatus:
            threads.rows.find((row) => row.id === newId)?.status ?? null,
          receiptCount: receipts.rowCount,
          responseReceiptMatches: committed
            ? responseCapture.receipt?.operationId === receipts.rows[0].id
            : null,
          canceled,
          draftPreserved:
            (await (
              unknown ? page.getByLabel("Unsent private draft") : composer
            ).inputValue()) === draft,
          savedMessages: messages.rowCount,
        }),
      );
      expect(messages.rowCount).toBe(0);
      expect(messagePosts).toBe(0);
      expect(runPosts).toBe(0);
    } finally {
      await Promise.all([context.close(), pool.end()]);
    }
  });
}
