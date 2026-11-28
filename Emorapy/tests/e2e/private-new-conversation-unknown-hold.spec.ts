import { expect } from "@playwright/test";
import { Pool } from "pg";

import { startSession } from "./support/active-room";
import { test } from "./support/isolated-fictional-app";

for (const mode of [
  "committed-abort",
  "committed-500",
  "committed-malformed",
  "no-forward-500",
  "no-forward-408",
  "no-forward-malformed",
  "controlled-403",
] as const) {
  test(`[ACTIVE-091] New Conversation ${mode} protects unknown state`, async ({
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
        headers: { "Idempotency-Key": `new-unknown-${mode}-${Date.now()}` },
      });
      expect(created.status()).toBe(200);
      const original = (await created.json()).data;
      await page.goto("/home");
      const draft = `Fictional unsent New Conversation draft ${mode}`;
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
        capturedKey = "",
        capturedBody = "",
        newId = "";
      const other401: string[] = [];
      page.on("request", (request) => {
        if (request.method() !== "POST") return;
        const path = new URL(request.url()).pathname;
        if (path === "/api/private/threads") {
          writes++;
          capturedKey = request.headers()["idempotency-key"] ?? "";
          capturedBody = request.postData() ?? "";
        }
        if (/\/messages$/.test(path)) messagePosts++;
        if (/\/runs$/.test(path)) runPosts++;
      });
      page.on("response", (response) => {
        if (response.status() === 401)
          other401.push(new URL(response.url()).pathname);
      });
      await page.route("**/api/private/threads", async (route) => {
        if (route.request().method() !== "POST") return route.continue();
        if (mode === "controlled-403")
          return route.fulfill({
            status: 403,
            json: {
              error: { code: "forbidden", message: "Fictional known denial." },
            },
          });
        if (mode === "no-forward-500" || mode === "no-forward-408")
          return route.fulfill({
            status: mode === "no-forward-408" ? 408 : 500,
            json: {
              error: {
                code: "internal_failure",
                message: "Fictional ambiguous response.",
              },
            },
          });
        if (mode === "no-forward-malformed")
          return route.fulfill({
            status: 200,
            json: { data: { id: original.id } },
          });
        const actual = await route.fetch();
        trueStatus = actual.status();
        if (trueStatus === 200) newId = (await actual.json()).data.id;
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
        return route.fulfill({
          status: 200,
          json: {
            data: { id: newId },
            receipt: {
              commandType: "private_thread.new_conversation",
              targetId: original.id,
              resultingVersion: 1,
            },
          },
        });
      });
      await group
        .getByRole("button", { name: "Start new conversation", exact: true })
        .click();
      if (mode.startsWith("committed"))
        await expect.poll(() => trueStatus).toBe(200);
      else await expect.poll(() => writes).toBe(1);
      const threads = await pool.query(
        "SELECT id,status FROM private_threads WHERE fixture_namespace=$1 AND owner_user_id=$2 ORDER BY id",
        [namespace, actor],
      );
      const receipts = await pool.query(
        "SELECT actor_user_id,target_id,resulting_version FROM operation_receipts WHERE fixture_namespace=$1 AND actor_user_id=$2 AND command_type='private_thread.new_conversation'",
        [namespace, actor],
      );
      const committed = mode.startsWith("committed");
      expect(threads.rowCount).toBe(committed ? 2 : 1);
      expect(threads.rows.find((row) => row.id === original.id)?.status).toBe(
        committed ? "archived" : "active",
      );
      expect(receipts.rowCount).toBe(committed ? 1 : 0);
      if (committed) {
        expect(threads.rows.find((row) => row.id === newId)?.status).toBe(
          "active",
        );
        expect(receipts.rows[0]).toMatchObject({
          actor_user_id: actor,
          target_id: newId,
        });
        expect(Number(receipts.rows[0].resulting_version)).toBe(1);
      }
      expect(capturedKey).toMatch(/^[A-Za-z0-9_-]{8,128}$/);
      expect(JSON.parse(capturedBody)).toMatchObject({
        command: "new_conversation",
        expectedActiveThreadId: original.id,
        expectedActiveThreadVersion: original.version,
      });
      expect(other401).toEqual([]);
      console.log(
        JSON.stringify({
          mode,
          trueStatus,
          writes,
          receiptCount: receipts.rowCount,
          originalStatus: threads.rows.find((row) => row.id === original.id)
            ?.status,
          newStatus:
            threads.rows.find((row) => row.id === newId)?.status ?? null,
          capturedKey: Boolean(capturedKey),
          capturedBodyMatches: true,
        }),
      );
      if (mode === "controlled-403") {
        await expect(dialog.getByRole("alert")).toHaveText(
          "Fictional known denial.",
        );
        await group
          .getByRole("button", { name: "Cancel", exact: true })
          .click();
        await expect(composer).toHaveValue(draft);
        await expect(composer).toHaveJSProperty("readOnly", false);
        await expect(
          page.getByRole("heading", {
            name: /conversation.*(?:unconfirmed|could not be confirmed)/i,
          }),
        ).toHaveCount(0);
      } else {
        await expect(
          page.getByRole("heading", {
            name: /conversation.*(?:unconfirmed|could not be confirmed)/i,
          }),
        ).toBeVisible();
        await expect(
          page.getByText(
            /unsaved private text.*lost.*reload|reload.*unsaved private text.*lost/i,
          ),
        ).toBeVisible();
        const heldDraft = page.getByLabel("Unsent private draft");
        await expect(heldDraft).toHaveValue(draft);
        await expect(heldDraft).toHaveJSProperty("readOnly", true);
        await expect(
          page.getByRole("button", { name: /reload/i }),
        ).toBeVisible();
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
      }
      expect(writes).toBe(1);
      expect(messagePosts).toBe(0);
      expect(runPosts).toBe(0);
    } finally {
      await Promise.all([context.close(), pool.end()]);
    }
  });
}
