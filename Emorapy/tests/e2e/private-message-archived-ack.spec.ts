import { expect, test } from "@playwright/test";
import { Pool } from "pg";
import { attestTestDatabaseTarget } from "../../scripts/database/postgresql-major-attestation";
import { parseTestDatabaseEnvironment } from "../../src/server/config/database-environment";
import { startSession } from "./support/active-room";

test("[ACTIVE-094] a synthetic archived acknowledgment must not launch AI or discard the later draft", async ({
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
      headers: { "Idempotency-Key": `active094-archived-ack-${Date.now()}` },
    });
    expect(created.status()).toBe(200);
    const thread = (await created.json()).data as { id: string };
    const path = `/api/private/threads/${thread.id}/messages`;
    const original = `Fictional archived-ack original ${Date.now()}`;
    const later = `Fictional archived-ack later draft ${Date.now()}`;
    let committed = false;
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
      const actual = await route.fetch();
      expect(actual.status()).toBe(200);
      const envelope = await actual.json();
      committed = true;
      await gate;
      // The service committed the real fictional message; only this projection
      // is synthetic. It does not assert that the thread was actually archived.
      return route.fulfill({
        status: 200,
        json: {
          ...envelope,
          data: {
            ...envelope.data,
            thread: { ...envelope.data.thread, status: "archived" },
          },
        },
      });
    });
    await page.goto(`/private?thread=${thread.id}`);
    const composer = page.locator("#private-message");
    await composer.fill(original);
    await page.getByRole("button", { name: "Send privately" }).click();
    await expect.poll(() => committed).toBe(true);
    await composer.fill(later);
    release();
    await expect(
      page
        .getByText(
          /AI response could not be confirmed|original message is unconfirmed/i,
        )
        .first(),
    ).toBeVisible();
    expect(runPosts).toBe(0);
    await expect(
      page.getByRole("button", { name: "Retry original message" }),
    ).toBeVisible();
    await expect(composer).toHaveValue(later);
    expect(runPosts).toBe(0);
    const saved = await pool.query(
      "SELECT id FROM private_messages WHERE fixture_namespace=$1 AND thread_id=$2 AND content=$3",
      [db.DEMO_FIXTURE_NAMESPACE, thread.id, original],
    );
    expect(saved.rowCount).toBe(1);
  } finally {
    release();
    await Promise.all([context.close(), pool.end()]);
  }
});
