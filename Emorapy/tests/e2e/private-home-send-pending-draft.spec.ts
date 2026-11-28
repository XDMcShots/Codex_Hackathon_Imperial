import { expect } from "@playwright/test";
import { Pool } from "pg";

import { startSession } from "./support/active-room";
import { test } from "./support/isolated-fictional-app";

for (const mode of ["edited", "unchanged"] as const) {
  test(`[ACTIVE-091] Home carried send ${mode} tracks submitted draft`, async ({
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
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    try {
      await startSession(page, "Maya");
      const actor = (await (await context.request.get("/api/me")).json()).data
        .id as string;
      const created = await context.request.post("/api/private/threads", {
        headers: { "Idempotency-Key": `home-send-${mode}-${Date.now()}` },
      });
      expect(created.status()).toBe(200);
      const thread = (await created.json()).data;
      await page.goto("/home");
      const original = "Fictional Home carried message.";
      const later = "Fictional later private draft.";
      const launcher = page.getByRole("region", {
        name: "Start a private chat",
      });
      await launcher
        .getByLabel("Start a private chat", { exact: true })
        .fill(original);
      await launcher.getByRole("button", { name: "Open private chat" }).click();
      const composer = page.getByLabel("Message your companion");
      await expect(composer).toHaveValue(original);
      await expect(
        page.getByText("From Home. Nothing is sent until you press Send."),
      ).toBeVisible();
      let writes = 0,
        trueStatus = 0,
        runPosts = 0;
      const messagePath = `/api/private/threads/${thread.id}/messages`;
      await page.route(`**${messagePath}`, async (route) => {
        if (route.request().method() !== "POST") return route.continue();
        writes++;
        const actual = await route.fetch();
        trueStatus = actual.status();
        await gate;
        return route.fulfill({ response: actual });
      });
      await page.route(
        `**/api/private/threads/${thread.id}/runs`,
        async (route) => {
          if (route.request().method() !== "POST") return route.continue();
          runPosts++;
          return route.fulfill({
            status: 503,
            json: {
              error: {
                code: "internal_failure",
                message: "Fictional run unavailable.",
              },
            },
          });
        },
      );
      await page.getByRole("button", { name: "Send privately" }).click();
      await expect.poll(() => trueStatus).toBe(200);
      const rows = await pool.query(
        "SELECT owner_user_id,content FROM private_messages WHERE fixture_namespace=$1 AND thread_id=$2 AND author_type='human'",
        [namespace, thread.id],
      );
      expect(rows.rowCount).toBe(1);
      expect(rows.rows[0].owner_user_id).toBe(actor);
      expect(rows.rows[0].content).toBe(original);
      if (mode === "edited") await composer.fill(later);
      const response = page.waitForResponse(
        (r) =>
          r.request().method() === "POST" &&
          new URL(r.url()).pathname === messagePath,
      );
      release();
      expect((await response).status()).toBe(200);
      await expect.poll(() => runPosts).toBe(1);
      await expect(
        page.getByRole("button", { name: "Send privately" }),
      ).toBeVisible();
      console.log(
        JSON.stringify({
          mode,
          trueStatus,
          writes,
          runPosts,
          originalCommitted: rows.rows[0].content === original,
          composerValue: await composer.inputValue(),
          carriedNotice: await page
            .getByText("From Home. Nothing is sent until you press Send.")
            .isVisible(),
        }),
      );
      await expect(composer).toHaveValue(mode === "edited" ? later : "");
      await expect(
        page.getByText("From Home. Nothing is sent until you press Send."),
      ).toHaveCount(0);
      expect(writes).toBe(1);
      if (mode === "edited") {
        await expect(
          page.getByRole("button", { name: "Send privately" }),
        ).toBeEnabled();
        let confirmation = "";
        page.once("dialog", (dialog) => {
          confirmation = dialog.message();
          void dialog.dismiss();
        });
        const details = page.getByRole("dialog", {
          name: "Conversation details",
        });
        if (!(await details.isVisible()))
          await page
            .getByRole("button", { name: "Conversation details", exact: true })
            .click();
        await details
          .getByRole("button", { name: "New conversation", exact: true })
          .click();
        expect(confirmation).toMatch(/discard your unsent private message/i);
        await expect(composer).toHaveValue(later);
        await expect(
          page.getByRole("button", {
            name: "Start new conversation",
            exact: true,
          }),
        ).toHaveCount(0);
      }
    } finally {
      release();
      await Promise.all([context.close(), pool.end()]);
    }
  });
}
