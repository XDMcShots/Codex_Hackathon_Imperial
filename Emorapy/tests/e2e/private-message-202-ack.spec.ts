import { expect, test } from "@playwright/test";
import { Pool } from "pg";
import { attestTestDatabaseTarget } from "../../scripts/database/postgresql-major-attestation";
import { parseTestDatabaseEnvironment } from "../../src/server/config/database-environment";
import { startSession } from "./support/active-room";

for (const phase of ["initial", "retry"] as const) {
  test(`[ACTIVE-094] a synthetic 202 ${phase} acknowledgment remains unconfirmed`, async ({
    browser,
    baseURL,
  }) => {
    test.setTimeout(60_000);
    if (
      !baseURL ||
      process.env.APP_ENV !== "test" ||
      process.env.MODEL_PROVIDER !== "fake"
    )
      throw new Error("Isolated fake profile required.");
    const db = parseTestDatabaseEnvironment(process.env);
    await attestTestDatabaseTarget(db.DATABASE_URL);
    const pool = new Pool({ connectionString: db.DATABASE_URL });
    const context = await browser.newContext({ baseURL });
    const page = await context.newPage();
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    try {
      await startSession(page, "Maya");
      const created = await context.request.post("/api/private/threads", {
        headers: { "Idempotency-Key": `active094-202-${phase}-${Date.now()}` },
      });
      expect(created.status()).toBe(200);
      const thread = (await created.json()).data as { id: string };
      const path = `/api/private/threads/${thread.id}/messages`;
      const original = `Fictional 202 original ${phase}-${Date.now()}`;
      const later = `Fictional 202 later draft ${phase}-${Date.now()}`;
      let posts = 0;
      let actualStatus: number | undefined;
      let response202 = false;
      let runPosts = 0;
      await page.route(
        `**/api/private/threads/${thread.id}/runs`,
        async (route) => {
          runPosts++;
          return route.fulfill({
            status: 503,
            json: {
              error: {
                code: "model_unavailable",
                message: "Fictional AI disabled.",
              },
            },
          });
        },
      );
      await page.route(`**${path}`, async (route) => {
        if (route.request().method() !== "POST") return route.continue();
        posts++;
        const actual = await route.fetch();
        actualStatus = actual.status();
        expect(actualStatus).toBe(200);
        const envelope = await actual.json();
        if (posts === 1) await gate;
        if (phase === "retry" && posts === 1)
          return route.fulfill({
            status: 500,
            json: {
              error: {
                code: "internal_failure",
                message: "Fictional lost acknowledgment.",
              },
            },
          });
        response202 = true;
        // The service returned a real 200; only the delivery status is synthetic.
        return route.fulfill({ status: 202, json: envelope });
      });
      await page.goto(`/private?thread=${thread.id}`);
      const composer = page.locator("#private-message");
      await composer.fill(original);
      await page.getByRole("button", { name: "Send privately" }).click();
      await expect.poll(() => actualStatus).toBe(200);
      await composer.fill(later);
      release();
      const retry = page.getByRole("button", {
        name: "Retry original message",
      });
      if (phase === "retry") {
        await expect(retry).toBeVisible();
        await retry.click();
      }
      await expect.poll(() => response202).toBe(true);
      await expect(page.getByRole("button", { name: "Saving…" })).toHaveCount(
        0,
      );
      await expect(retry).toBeVisible();
      await expect(composer).toHaveValue(later);
      expect(runPosts).toBe(0);
      const saved = await pool.query(
        "SELECT id FROM private_messages WHERE fixture_namespace=$1 AND thread_id=$2 AND content=$3",
        [db.DEMO_FIXTURE_NAMESPACE, thread.id, original],
      );
      expect(saved.rowCount).toBe(1);
      expect(posts).toBe(phase === "initial" ? 1 : 2);
    } finally {
      release();
      await Promise.all([context.close(), pool.end()]);
    }
  });
}
