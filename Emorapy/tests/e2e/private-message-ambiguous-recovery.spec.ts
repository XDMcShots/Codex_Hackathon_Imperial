import { expect, test } from "@playwright/test";
import { Pool } from "pg";

import { attestTestDatabaseTarget } from "../../scripts/database/postgresql-major-attestation";
import { parseTestDatabaseEnvironment } from "../../src/server/config/database-environment";
import { startSession } from "./support/active-room";

for (const delivery of ["committed", "unforwarded"] as const) {
  test(`[ACTIVE-094] explicitly recovers the original ${delivery} message without losing a later draft`, async ({
    browser,
    baseURL,
  }) => {
    test.setTimeout(60_000);
    if (
      !baseURL ||
      process.env.APP_ENV !== "test" ||
      process.env.MODEL_PROVIDER !== "fake"
    ) {
      throw new Error("Isolated fake profile required.");
    }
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
      const actor = (await (await context.request.get("/api/me")).json()).data
        .id as string;
      const created = await context.request.post("/api/private/threads", {
        headers: {
          "Idempotency-Key": `active094-thread-${delivery}-${Date.now()}`,
        },
      });
      expect(created.status()).toBe(200);
      const thread = (await created.json()).data as {
        id: string;
        version: number;
      };
      const path = `/api/private/threads/${thread.id}/messages`;
      await page.goto(`/private?thread=${thread.id}`);
      const composer = page.locator("#private-message");
      const marker = `${delivery}-${Date.now()}`;
      const original = `Fictional original message ${marker} with uncertain delivery.`;
      const later = `Fictional later draft ${marker} remains editable and unsent.`;
      const intervening = `Fictional intervening message ${marker} in the current projection.`;
      const bodies: Array<{
        text: string;
        clientMessageId: string;
        expectedThreadVersion: number;
      }> = [];
      const principals: string[] = [];
      let firstArrived = false;
      let firstForwardedStatus: number | undefined;
      let retryEnvelope:
        | {
            data: {
              messageId: string;
              thread: { id: string; version: number };
            };
            receipt: {
              operationId: string;
              targetId: string;
              commandType: string;
              idempotencyStatus: string;
            };
          }
        | undefined;
      let runPosts = 0;
      page.on("request", (request) => {
        if (
          request.method() === "POST" &&
          new URL(request.url()).pathname ===
            `/api/private/threads/${thread.id}/runs`
        )
          runPosts++;
      });
      await page.route(`**/api/private/threads/${thread.id}/runs`, (route) =>
        route.fulfill({
          status: 503,
          json: {
            error: {
              code: "model_unavailable",
              message: "Fictional AI disabled.",
            },
          },
        }),
      );
      await page.route(`**${path}`, async (route) => {
        if (route.request().method() !== "POST") return route.continue();
        bodies.push(route.request().postDataJSON());
        principals.push(
          route.request().headers()["x-emorapy-expected-principal"] ?? "",
        );
        if (bodies.length === 1) {
          if (delivery === "committed") {
            const result = await route.fetch();
            firstForwardedStatus = result.status();
          }
          firstArrived = true;
          await gate;
          return route.fulfill({
            status: 500,
            json: {
              error: {
                code: "internal_failure",
                message: "Fictional lost acknowledgment.",
              },
            },
          });
        }
        const result = await route.fetch();
        if (result.status() === 200 && bodies.length === 2)
          retryEnvelope = await result.json();
        return route.fulfill({ response: result });
      });

      await composer.fill(original);
      await page.getByRole("button", { name: "Send privately" }).click();
      await expect.poll(() => firstArrived).toBe(true);
      if (delivery === "committed") expect(firstForwardedStatus).toBe(200);
      expect(bodies).toHaveLength(1);
      expect(bodies[0]).toMatchObject({
        text: original,
        expectedThreadVersion: thread.version,
      });
      expect(bodies[0]?.clientMessageId).toBeTruthy();
      expect(principals).toEqual([actor]);
      await composer.fill(later);
      release();
      await expect(composer).toHaveValue(later);
      await expect(page.getByText(/first time/i)).toBeVisible();
      await expect(
        page.getByRole("button", { name: "Send privately" }),
      ).toBeDisabled();
      const retry = page.getByRole("button", {
        name: "Retry original message",
      });
      await expect(retry).toBeVisible();
      expect(bodies).toHaveLength(1);
      expect(runPosts).toBe(0);

      // The replay must apply the current projection, not an old commit snapshot.
      // For the unforwarded case, leave the expected version intact so retry can create A.
      if (delivery === "committed") {
        const other = await context.request.post(path, {
          data: {
            text: intervening,
            clientMessageId: `active094-intervening-${Date.now()}`,
            expectedThreadVersion: thread.version + 1,
          },
        });
        expect(other.status()).toBe(200);
      }
      await retry.click();
      await expect.poll(() => retryEnvelope).toBeDefined();
      expect(bodies).toHaveLength(2);
      expect(bodies[1]).toEqual(bodies[0]);
      expect(principals).toEqual([actor, actor]);
      expect(retryEnvelope?.data.thread.id).toBe(thread.id);
      expect(retryEnvelope?.receipt).toMatchObject({
        commandType: "private_message.create",
        operationId: retryEnvelope?.data.messageId,
        targetId: retryEnvelope?.data.messageId,
        idempotencyStatus: delivery === "committed" ? "replayed" : "created",
      });
      await expect(composer).toHaveValue(later);
      await expect(page.getByText(original, { exact: true })).toBeVisible();
      if (delivery === "committed")
        await expect(
          page.getByText(intervening, { exact: true }),
        ).toBeVisible();
      expect(runPosts).toBe(0);
      const saved = await pool.query(
        "SELECT id, owner_user_id, content, client_message_id FROM private_messages WHERE fixture_namespace=$1 AND thread_id=$2 AND author_type='human' ORDER BY thread_sequence",
        [db.DEMO_FIXTURE_NAMESPACE, thread.id],
      );
      const savedOriginal = saved.rows.filter(
        (row) => row.content === original,
      );
      expect(savedOriginal).toHaveLength(1);
      expect(savedOriginal[0]).toMatchObject({
        id: retryEnvelope?.data.messageId,
        owner_user_id: actor,
        client_message_id: bodies[0]?.clientMessageId,
      });
      expect(saved.rows.some((row) => row.content === later)).toBe(false);
      const intent = await pool.query(
        "SELECT failure_kind, started_at FROM private_model_runs WHERE fixture_namespace=$1 AND source_message_id=$2 AND task_id='AI-PRI-CONVERSE-001'",
        [db.DEMO_FIXTURE_NAMESPACE, retryEnvelope?.data.messageId],
      );
      expect(intent.rows).toEqual([
        { failure_kind: "pending_execution", started_at: null },
      ]);
      const latest = await context.request.get(
        `/api/private/threads/${thread.id}`,
      );
      expect(latest.status()).toBe(200);
      const current = (await latest.json()).data as { version: number };
      await page.getByRole("button", { name: "Send privately" }).click();
      await expect.poll(() => bodies.length).toBe(3);
      expect(bodies[2]).toMatchObject({
        text: later,
        expectedThreadVersion: current.version,
      });
      expect(bodies[2]?.clientMessageId).not.toBe(bodies[0]?.clientMessageId);
      expect(principals[2]).toBe(actor);
      await expect.poll(() => runPosts).toBe(1);
      const savedLater = await pool.query(
        "SELECT owner_user_id, client_message_id FROM private_messages WHERE fixture_namespace=$1 AND thread_id=$2 AND content=$3",
        [db.DEMO_FIXTURE_NAMESPACE, thread.id, later],
      );
      expect(savedLater.rows).toEqual([
        { owner_user_id: actor, client_message_id: bodies[2]?.clientMessageId },
      ]);
    } finally {
      release();
      await Promise.all([context.close(), pool.end()]);
    }
  });
}

test("[ACTIVE-094] an actor switch before exact recovery returns real 401 without writing either actor's message", async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(60_000);
  if (
    !baseURL ||
    process.env.APP_ENV !== "test" ||
    process.env.MODEL_PROVIDER !== "fake"
  ) {
    throw new Error("Isolated fake profile required.");
  }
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
    const maya = (await (await context.request.get("/api/me")).json()).data
      .id as string;
    const created = await context.request.post("/api/private/threads", {
      headers: { "Idempotency-Key": `active094-switch-${Date.now()}` },
    });
    expect(created.status()).toBe(200);
    const thread = (await created.json()).data as { id: string };
    const path = `/api/private/threads/${thread.id}/messages`;
    await page.goto(`/private?thread=${thread.id}`);
    const composer = page.locator("#private-message");
    const original = `Fictional actor-scoped original ${Date.now()}`;
    const later = `Fictional actor-scoped later draft ${Date.now()}`;
    const bodies: unknown[] = [];
    const principals: string[] = [];
    let actualStatus: number | undefined;
    let daniel: string | undefined;
    let runPosts = 0;
    page.on("request", (request) => {
      if (
        request.method() === "POST" &&
        new URL(request.url()).pathname ===
          `/api/private/threads/${thread.id}/runs`
      )
        runPosts++;
    });
    await page.route(`**${path}`, async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      bodies.push(route.request().postDataJSON());
      principals.push(
        route.request().headers()["x-emorapy-expected-principal"] ?? "",
      );
      if (bodies.length === 1) {
        await gate;
        return route.fulfill({
          status: 500,
          json: {
            error: {
              code: "internal_failure",
              message: "Fictional unforwarded response.",
            },
          },
        });
      }
      const switched = await context.request.post("/api/demo/session", {
        data: { fictionalPrincipalKey: "daniel" },
      });
      expect(switched.status()).toBe(200);
      daniel = (await (await context.request.get("/api/me")).json()).data
        .id as string;
      const cookie = (await context.cookies())
        .map((item) => `${item.name}=${item.value}`)
        .join("; ");
      const actual = await route.fetch({
        headers: { ...route.request().headers(), cookie },
      });
      actualStatus = actual.status();
      return route.fulfill({ response: actual });
    });
    await composer.fill(original);
    await page.getByRole("button", { name: "Send privately" }).click();
    await expect.poll(() => bodies.length).toBe(1);
    await composer.fill(later);
    release();
    const retry = page.getByRole("button", { name: "Retry original message" });
    await expect(retry).toBeVisible();
    await retry.click();
    await expect.poll(() => actualStatus).toBe(401);
    expect(daniel).toBeTruthy();
    expect(daniel).not.toBe(maya);
    expect(bodies).toHaveLength(2);
    expect(bodies[1]).toEqual(bodies[0]);
    expect(principals).toEqual([maya, maya]);
    await expect(
      page.getByRole("heading", { name: "Sign in to continue" }),
    ).toBeVisible();
    await expect(composer).toBeHidden();
    await expect(composer).toHaveValue(later);
    expect(runPosts).toBe(0);
    const written = await pool.query(
      "SELECT id FROM private_messages WHERE fixture_namespace=$1 AND thread_id=$2 AND content IN ($3,$4)",
      [db.DEMO_FIXTURE_NAMESPACE, thread.id, original, later],
    );
    expect(written.rowCount).toBe(0);
  } finally {
    release();
    await Promise.all([context.close(), pool.end()]);
  }
});
