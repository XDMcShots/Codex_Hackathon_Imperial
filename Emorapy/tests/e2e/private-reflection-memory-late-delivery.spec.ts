import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { attestTestDatabaseTarget } from "../../scripts/database/postgresql-major-attestation";
import { parseTestDatabaseEnvironment } from "@/server/config/database-environment";
import { createDatabaseConnection } from "@/server/data/database";
import { createActive107MemoryFixture } from "../integration/support/active107-private-memory-fixture";
import { startSession } from "./support/active-room";

function barrier() {
  let release = () => {};
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

test("[ACTIVE-107] real committed Reflection response delivered after Memory withdrawal", async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(90_000);
  const environment = parseTestDatabaseEnvironment(process.env);
  const namespace = environment.DEMO_FIXTURE_NAMESPACE;
  if (
    !baseURL ||
    process.env.APP_ENV !== "test" ||
    process.env.MODEL_PROVIDER !== "fake" ||
    !/^active063-[a-z0-9-]+$/.test(namespace) ||
    namespace !== process.env.ACTIVE063_TEST_NAMESPACE ||
    !/^\d+$/.test(process.env.ACTIVE063_TEST_SYSTEM_ID ?? "") ||
    !/^\d+$/.test(process.env.ACTIVE063_TEST_JOURNAL_COUNT ?? "")
  )
    throw new Error("Attested isolated fictional target required");
  await attestTestDatabaseTarget(environment.DATABASE_URL);
  const first = createDatabaseConnection(environment);
  const second = createDatabaseConnection(environment);
  const context = await browser.newContext({ baseURL });
  const partner = await browser.newContext({ baseURL });
  const page = await context.newPage();
  const partnerPage = await partner.newPage();
  const held = barrier();
  const release = barrier();
  try {
    const identity = await first.pool.query<{
      database_name: string;
      system_identifier: string;
    }>(
      "SELECT current_database() AS database_name, system_identifier::text FROM pg_control_system()",
    );
    const journal = await first.pool.query<{ count: string }>(
      "SELECT count(*)::text AS count FROM drizzle.__drizzle_migrations",
    );
    if (
      identity.rows[0]?.database_name !== "emorapy_test" ||
      identity.rows[0]?.system_identifier !==
        process.env.ACTIVE063_TEST_SYSTEM_ID ||
      journal.rows[0]?.count !== process.env.ACTIVE063_TEST_JOURNAL_COUNT
    )
      throw new Error("Fictional target mismatch");
    const tables = await first.pool.query<{ table_name: string }>(
      "SELECT table_name FROM information_schema.columns WHERE table_schema='public' AND column_name='fixture_namespace'",
    );
    for (const row of tables.rows) {
      const name = row.table_name.replaceAll('"', '""');
      const existing = await first.pool.query(
        `SELECT EXISTS (SELECT 1 FROM public."${name}" WHERE fixture_namespace=$1) AS present`,
        [namespace],
      );
      if (existing.rows[0]?.present) throw new Error("Namespace already used");
    }
    const { harness, memory } = await createActive107MemoryFixture(
      first,
      second,
      namespace,
    );
    await startSession(page, "Maya");
    const actor = (await (await context.request.get("/api/me")).json()).data
      .id as string;
    expect(actor).toBe(harness.maya.id);
    await startSession(partnerPage, "Daniel");
    const created = await context.request.post("/api/private/threads", {
      headers: { "Idempotency-Key": `active107-relay-thread-${randomUUID()}` },
    });
    expect(created.status()).toBe(200);
    const thread = (await created.json()).data;
    const sourceIds: string[] = [];
    let version = thread.version as number;
    for (const label of [
      "Prior visible fictional source",
      "Delayed fictional source",
    ]) {
      const saved = await context.request.post(
        `/api/private/threads/${thread.id}/messages`,
        {
          data: {
            text: label,
            clientMessageId: `active107-relay-message-${randomUUID()}`,
            expectedThreadVersion: version,
          },
        },
      );
      expect(saved.status()).toBe(200);
      const payload = (await saved.json()).data;
      version = payload.thread.version;
      sourceIds.push(payload.messageId);
    }
    await page.goto(`/private?thread=${thread.id}`);
    const action = async (label: string) => {
      const article = page.locator("article").filter({ hasText: label });
      await article.locator('summary[aria-label="Message actions"]').click();
      await article
        .getByRole("button", { name: "Organize my thoughts" })
        .click();
    };
    const replyText =
      "The impact is clear, while the other person's intent remains unknown.";
    const replies = page.locator("article").filter({ hasText: replyText });
    await action("Prior visible fictional source");
    await expect(replies).toHaveCount(1);
    const draft = "Fictional draft remains in the composer.";
    await page.locator("#private-message").fill(draft);
    let heldStatus = 0;
    let operationId = "";
    let runPosts = 0;
    await page.route(
      `**/api/private/threads/${thread.id}/runs`,
      async (route) => {
        if (
          route.request().method() !== "POST" ||
          route.request().postDataJSON().sourceMessageId !== sourceIds[1]
        )
          return route.continue();
        runPosts++;
        const response = await route.fetch();
        heldStatus = response.status();
        const envelope = await response.json();
        operationId = envelope.receipt.operationId;
        held.release();
        await release.promise;
        await route.fulfill({ response });
      },
    );
    await action("Delayed fictional source");
    await Promise.race([
      held.promise,
      new Promise<never>((_, reject) =>
        setTimeout(
          () => reject(new Error("Reflection did not reach relay")),
          15000,
        ),
      ),
    ]);
    expect(heldStatus).toBe(200);
    expect(await replies.count()).toBe(1);
    const dependencies = await first.pool.query(
      "SELECT item_id FROM private_model_memory_dependencies WHERE fixture_namespace=$1 AND run_id=$2",
      [namespace, operationId],
    );
    expect(dependencies.rows.map((row) => row.item_id)).toContain(memory.id);
    const withdrawal = await context.request.post(
      `/api/cases/${harness.caseId}/learning/memories/${memory.id}/withdraw`,
      {
        headers: {
          "Idempotency-Key": `active107-relay-withdraw-${randomUUID()}`,
          "X-Emorapy-Expected-Principal": actor,
        },
        data: { expectedMemoryVersion: memory.version },
      },
    );
    expect(withdrawal.status()).toBe(200);
    const ownerRead = await context.request.get(
      `/api/private/threads/${thread.id}`,
    );
    expect(ownerRead.status()).toBe(200);
    const readData = (await ownerRead.json()).data;
    expect(
      readData.messages.filter(
        (message: { authorType: string }) =>
          message.authorType === "private_ai",
      ),
    ).toHaveLength(2);
    const partnerRead = await partner.request.get(
      `/api/private/threads/${thread.id}`,
    );
    expect(partnerRead.status()).toBe(404);
    release.release();
    await expect(replies).toHaveCount(2);
    await expect(page.locator("#private-message")).toHaveValue(draft);
    expect(runPosts).toBe(1);
  } finally {
    release.release();
    await Promise.all([
      context.close(),
      partner.close(),
      first.close(),
      second.close(),
    ]);
  }
});
