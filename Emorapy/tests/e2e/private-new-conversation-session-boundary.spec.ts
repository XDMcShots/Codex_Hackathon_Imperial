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
  test(`[ACTIVE-082] Private New Conversation ${mode} workspace boundary`, async ({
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
          "Idempotency-Key": `new-conversation-session-${mode}-${Date.now()}`,
        },
      });
      expect(created.status()).toBe(200);
      const old = (await created.json()).data;
      const before = await pool.query(
        "SELECT status, version FROM private_threads WHERE fixture_namespace=$1 AND id=$2 AND owner_user_id=$3",
        [namespace, old.id, actor],
      );
      expect(before.rows[0].status).toBe("active");
      await page.goto("/home");
      const draft = `Fictional carried new conversation draft ${mode}`;
      const launcher = page.getByRole("region", {
        name: "Start a private chat",
      });
      await launcher
        .getByLabel("Start a private chat", { exact: true })
        .fill(draft);
      await launcher.getByRole("button", { name: "Open private chat" }).click();
      const composer = page.locator("#private-message");
      await expect(composer).toHaveValue(draft);
      await expect(
        page.getByText("From Home. Nothing is sent until you press Send."),
      ).toBeVisible();
      const header = page.locator("header").filter({ hasText: "Maya" }).first();
      await expect(header).toBeVisible();
      const details = page.getByRole("dialog", {
        name: "Conversation details",
      });
      // Home targets #new-conversation; the drawer opens after freshness revalidation.
      await expect(page).toHaveURL(/#new-conversation$/);
      await expect(details).toBeVisible();
      await details
        .getByRole("button", { name: "New conversation", exact: true })
        .click();
      await expect(composer).toHaveValue(draft);
      let writes = 0,
        messagePosts = 0,
        runPosts = 0,
        actualStatus = 0;
      const other401: string[] = [];
      page.on("request", (request) => {
        const path = new URL(request.url()).pathname;
        if (request.method() !== "POST") return;
        if (path === "/api/private/threads") writes++;
        if (/\/messages$/.test(path)) messagePosts++;
        if (/\/runs$/.test(path)) runPosts++;
      });
      page.on("response", (response) => {
        if (
          response.status() === 401 &&
          !(
            response.request().method() === "POST" &&
            new URL(response.url()).pathname === "/api/private/threads"
          )
        )
          other401.push(new URL(response.url()).pathname);
      });
      await page.route("**/api/private/threads", async (route) => {
        if (route.request().method() !== "POST") return route.continue();
        expect(route.request().postDataJSON().command).toBe("new_conversation");
        if (mode === "controlled-403" || mode === "controlled-500")
          return route.fulfill({
            status: mode === "controlled-403" ? 403 : 500,
            json: {
              error: {
                code:
                  mode === "controlled-403" ? "forbidden" : "internal_failure",
                message: "Fictional lifecycle error.",
              },
            },
          });
        const actual = await route.fetch();
        actualStatus = actual.status();
        return route.fulfill({ response: actual });
      });
      if (mode === "real-401") await context.clearCookies();
      const target = page.waitForResponse(
        (r) =>
          r.request().method() === "POST" &&
          new URL(r.url()).pathname === "/api/private/threads",
      );
      await page
        .getByRole("button", { name: "Start new conversation", exact: true })
        .click();
      const response = await target;
      expect(response.status()).toBe(
        mode === "real-401"
          ? 401
          : mode === "controlled-403"
            ? 403
            : mode === "controlled-500"
              ? 500
              : 200,
      );
      const neutral = page.getByRole("heading", {
        name: "Sign in to continue",
      });
      if (mode === "same-actor-200") {
        await expect(
          page.getByRole("button", {
            name: "Start new conversation",
            exact: true,
          }),
        ).toHaveCount(0);
        await expect(composer).toHaveJSProperty("readOnly", false);
      } else if (mode === "controlled-500") {
        await expect(
          page.getByRole("heading", {
            name: "New conversation could not be confirmed",
          }),
        ).toBeVisible();
      } else await expect(details.getByRole("alert").or(neutral)).toBeVisible();
      const threads = await pool.query(
        "SELECT id,owner_user_id,status,version FROM private_threads WHERE fixture_namespace=$1 AND owner_user_id=$2 ORDER BY status",
        [namespace, actor],
      );
      const saved = await pool.query(
        "SELECT id FROM private_messages WHERE fixture_namespace=$1 AND owner_user_id=$2",
        [namespace, actor],
      );
      const runs = await pool.query(
        "SELECT id FROM private_model_runs WHERE fixture_namespace=$1 AND owner_user_id=$2",
        [namespace, actor],
      );
      const oldAfter = threads.rows.find((row) => row.id === old.id);
      expect(writes).toBe(1);
      expect(messagePosts).toBe(0);
      expect(runPosts).toBe(0);
      expect(saved.rowCount).toBe(0);
      expect(runs.rowCount).toBe(0);
      expect(other401).toEqual([]);
      if (mode === "same-actor-200") {
        expect(actualStatus).toBe(200);
        expect(threads.rowCount).toBe(2);
        expect(oldAfter?.status).toBe("archived");
        expect(
          threads.rows.filter((row) => row.status === "active"),
        ).toHaveLength(1);
      } else {
        expect(threads.rowCount).toBe(1);
        expect(oldAfter?.status).toBe("active");
        expect(Number(oldAfter?.version)).toBe(Number(before.rows[0].version));
      }
      console.log(
        JSON.stringify({
          mode,
          response: response.status(),
          actualStatus,
          writes,
          messagePosts,
          runPosts,
          threadCount: threads.rowCount,
          oldStatus: oldAfter?.status,
          oldVersion: Number(oldAfter?.version),
          priorVersion: Number(before.rows[0].version),
          saved: saved.rowCount,
          modelRuns: runs.rowCount,
          other401,
          headerVisible: await header.isVisible(),
          draftVisible: await composer.isVisible(),
          draftValue:
            mode === "controlled-500"
              ? await page.getByLabel("Unsent private draft").inputValue()
              : await composer.inputValue(),
        }),
      );
      if (mode === "real-401") {
        await expect(neutral).toBeVisible();
        await expect(header).toBeHidden();
        await expect(composer).toBeHidden();
        await expect(composer).toHaveValue(draft);
        await expect(
          page.getByText(/unsaved private text will be lost/i),
        ).toBeVisible();
      } else if (mode === "controlled-500") {
        await expect(neutral).toHaveCount(0);
        await expect(header).toBeVisible();
        await expect(page.getByLabel("Unsent private draft")).toHaveValue(
          draft,
        );
        await expect(
          page.getByText(/unsaved private text will be lost/i),
        ).toBeVisible();
        await expect(
          page.getByRole("button", { name: "Reload", exact: true }),
        ).toBeVisible();
        await expect(
          page.getByRole("button", {
            name: "Start new conversation",
            exact: true,
          }),
        ).toHaveCount(0);
      } else {
        await expect(neutral).toHaveCount(0);
        await expect(header).toBeVisible();
        await expect(composer).toHaveValue(draft);
        await expect(
          page.getByText("From Home. Nothing is sent until you press Send."),
        ).toBeVisible();
        if (mode !== "same-actor-200")
          await expect(
            page.getByText("Fictional lifecycle error."),
          ).toBeVisible();
      }
    } finally {
      await Promise.all([context.close(), pool.end()]);
    }
  });
}
