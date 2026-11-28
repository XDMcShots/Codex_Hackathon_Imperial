import { expect, test } from "@playwright/test";
import { Pool } from "pg";
import { attestTestDatabaseTarget } from "../../scripts/database/postgresql-major-attestation";
import { parseTestDatabaseEnvironment } from "../../src/server/config/database-environment";
import { startSession } from "./support/active-room";

for (const order of ["original-first", "retry-first", "conflict"] as const) {
  test(`[ACTIVE-094] pre-admission ${order} retains one exact operation`, async ({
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
    let releaseFirst = () => {};
    let releaseRetry = () => {};
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const retryGate = new Promise<void>((resolve) => {
      releaseRetry = resolve;
    });
    try {
      await startSession(page, "Maya");
      const created = await context.request.post("/api/private/threads", {
        headers: {
          "Idempotency-Key": `active094-relay-${order}-${Date.now()}`,
        },
      });
      expect(created.status()).toBe(200);
      const thread = (await created.json()).data as {
        id: string;
        version: number;
      };
      const path = `/api/private/threads/${thread.id}/messages`;
      const original = `Fictional pre-admission A ${order}-${Date.now()}`;
      const later = `Fictional pre-admission draft B ${order}-${Date.now()}`;
      const other = `Fictional competing human message ${order}-${Date.now()}`;
      const bodies: unknown[] = [];
      const statuses: number[] = [];
      const receipts: string[] = [];
      let runs = 0;
      page.on("request", (request) => {
        if (
          request.method() === "POST" &&
          new URL(request.url()).pathname ===
            `/api/private/threads/${thread.id}/runs`
        )
          runs++;
      });
      await page.route(`**${path}`, async (route) => {
        if (route.request().method() !== "POST") return route.continue();
        const index = bodies.push(route.request().postDataJSON()) - 1;
        await (index === 0 ? firstGate : retryGate);
        const actual = await route.fetch();
        statuses[index] = actual.status();
        if (actual.status() === 200)
          receipts[index] = (await actual.json()).receipt.idempotencyStatus;
        return route.fulfill({ response: actual });
      });
      await page.goto(`/private?thread=${thread.id}`);
      await page.clock.install();
      const composer = page.locator("#private-message");
      await composer.fill(original);
      await page.getByRole("button", { name: "Send privately" }).click();
      await expect.poll(() => bodies.length).toBe(1);
      await composer.fill(later);
      await page.clock.fastForward(10_001);
      const retry = page.getByRole("button", {
        name: "Retry original message",
      });
      await expect(retry).toBeVisible();
      if (order === "conflict") {
        const competing = await context.request.post(path, {
          data: {
            text: other,
            clientMessageId: `active094-competitor-${Date.now()}`,
            expectedThreadVersion: thread.version,
          },
        });
        expect(competing.status()).toBe(200);
      }
      await retry.click();
      await expect.poll(() => bodies.length).toBe(2);
      expect(bodies[1]).toEqual(bodies[0]);
      if (order === "original-first") {
        releaseFirst();
        await expect.poll(() => statuses[0]).toBe(200);
        await expect(composer).toHaveValue(later);
        await expect(retry).toBeVisible();
        releaseRetry();
        await expect.poll(() => statuses[1]).toBe(200);
      } else {
        releaseRetry();
        await expect
          .poll(() => statuses[1])
          .toBe(order === "conflict" ? 409 : 200);
        if (order === "conflict")
          await expect(
            page.getByRole("button", { name: "Review latest messages" }),
          ).toBeEnabled();
        else await expect(retry).toHaveCount(0);
        releaseFirst();
        await expect
          .poll(() => statuses[0])
          .toBe(order === "conflict" ? 409 : 200);
      }
      if (order !== "conflict") {
        await expect(retry).toHaveCount(0);
        expect(receipts.sort()).toEqual(["created", "replayed"]);
      } else {
        await expect(retry).toHaveCount(0);
        await page
          .getByRole("button", { name: "Review latest messages" })
          .click();
        await expect(
          page.getByRole("button", { name: "Send privately" }),
        ).toBeEnabled();
        expect(bodies).toHaveLength(2);
      }
      await expect(composer).toHaveValue(later);
      expect(runs).toBe(0);
      const saved = await pool.query(
        "SELECT id FROM private_messages WHERE fixture_namespace=$1 AND thread_id=$2 AND content=$3",
        [db.DEMO_FIXTURE_NAMESPACE, thread.id, original],
      );
      expect(saved.rowCount).toBe(order === "conflict" ? 0 : 1);
      if (order !== "conflict") {
        const intent = await pool.query(
          "SELECT started_at,failure_kind FROM private_model_runs WHERE fixture_namespace=$1 AND source_message_id=$2 AND task_id='AI-PRI-CONVERSE-001'",
          [db.DEMO_FIXTURE_NAMESPACE, saved.rows[0].id],
        );
        expect(intent.rows).toEqual([
          { started_at: null, failure_kind: "pending_execution" },
        ]);
      }
    } finally {
      releaseFirst();
      releaseRetry();
      await Promise.all([context.close(), pool.end()]);
    }
  });
}
