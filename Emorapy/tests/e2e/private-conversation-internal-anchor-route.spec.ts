import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { attestTestDatabaseTarget } from "../../scripts/database/postgresql-major-attestation";
import { parseDemoSessionEnvironment } from "@/server/config/demo-session-environment";
import { createDatabaseConnection } from "@/server/data/database";
import { seedFictionalPrincipals } from "@/server/data/fixtures/fictional-principals";
import { createPrivateConversationService } from "@/server/domain/private/private-conversation-service";
import { startSession } from "./support/active-room";

test("[ACTIVE-036] direct HTTP new-key admission holds a fictional internal-anchor failure", async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(60000);
  const environment = parseDemoSessionEnvironment(process.env);
  const namespace = environment.DEMO_FIXTURE_NAMESPACE;
  if (
    !baseURL ||
    !/^active036-[a-z0-9-]+$/.test(namespace) ||
    namespace !== process.env.ACTIVE036_TEST_NAMESPACE ||
    process.env.APP_ENV !== "test" ||
    process.env.MODEL_PROVIDER !== "fake"
  )
    throw new Error("isolated fictional profile required");
  await attestTestDatabaseTarget(environment.DATABASE_URL);
  const connection = createDatabaseConnection(environment);
  const context = await browser.newContext({ baseURL });
  const page = await context.newPage();
  try {
    const identity = await connection.pool.query<{
      database_name: string;
      system_identifier: string;
    }>(
      "SELECT current_database() AS database_name, system_identifier::text AS system_identifier FROM pg_control_system()",
    );
    const journal = await connection.pool.query<{ count: string }>(
      "SELECT count(*)::text AS count FROM drizzle.__drizzle_migrations",
    );
    if (
      identity.rows[0]?.database_name !== "emorapy_test" ||
      identity.rows[0]?.system_identifier !==
        process.env.ACTIVE036_TEST_SYSTEM_ID ||
      journal.rows[0]?.count !== process.env.ACTIVE036_TEST_JOURNAL_COUNT
    )
      throw new Error("fictional DB identity mismatch");
    const tables = await connection.pool.query<{ table_name: string }>(
      "SELECT table_name FROM information_schema.columns WHERE table_schema='public' AND column_name='fixture_namespace'",
    );
    for (const table of tables.rows) {
      const name = table.table_name.replaceAll('"', '""');
      const row = await connection.pool.query(
        `SELECT EXISTS (SELECT 1 FROM public."${name}" WHERE fixture_namespace=$1) AS present`,
        [namespace],
      );
      if (row.rows[0]?.present)
        throw new Error("fixture namespace already used");
    }
    const [actor] = await seedFictionalPrincipals(
      connection.database,
      namespace,
    );
    if (!actor) throw new Error("missing fictional actor");
    const service = createPrivateConversationService({
      database: connection.database,
      fixtureNamespace: namespace,
      cursorSecret: environment.SESSION_SIGNING_SECRET,
    });
    const thread = await service.getOrCreateDailyThread(actor.id);
    const message = await service.appendHumanMessage(actor.id, thread.id, {
      text: "Fictional saved human message.",
      clientMessageId: "anchor-http-message",
      expectedThreadVersion: thread.version,
    });
    const runId = randomUUID();
    await connection.pool.query(
      `INSERT INTO private_model_runs (id,thread_id,owner_user_id,source_message_id,task_id,task_version,prompt_version,schema_version,idempotency_key,input_manifest_hash,status,failure_kind,started_at,completed_at,fixture_namespace) VALUES ($1,$2,$3,$4,'AI-PRI-CONVERSE-001','3.0.0','p1','1','anchor-http-original',$5,'withheld','private_source_anchor_invalid',now(),now(),$6)`,
      [
        runId,
        thread.id,
        actor.id,
        message.messageId,
        "a".repeat(64),
        namespace,
      ],
    );
    const countQuery =
      "SELECT (SELECT count(*)::text FROM private_model_runs WHERE fixture_namespace=$1 AND source_message_id=$2) AS runs,(SELECT count(*)::text FROM model_execution_receipts WHERE fixture_namespace=$1) AS receipts";
    const before = await connection.pool.query<{
      runs: string;
      receipts: string;
    }>(countQuery, [namespace, message.messageId]);
    expect(before.rows[0]).toEqual({ runs: "2", receipts: "0" });
    await startSession(page, "Maya");
    const currentActor = (await (await context.request.get("/api/me")).json())
      .data.id;
    expect(currentActor).toBe(actor.id);
    const api = `/api/private/threads/${thread.id}/runs`;
    const body = {
      sourceMessageId: message.messageId,
      taskId: "AI-PRI-CONVERSE-001",
    };
    const headers = { "X-Emorapy-Expected-Principal": actor.id };
    const read = await context.request.get(
      `/api/private/threads/${thread.id}`,
      { headers },
    );
    expect(read.status()).toBe(200);
    const projected = (await read.json()).data.conversationStatusRun;
    expect(projected).toMatchObject({
      id: runId,
      failureKind: "private_source_anchor_invalid",
      retryable: false,
    });
    const replay = await context.request.post(api, {
      headers: { ...headers, "Idempotency-Key": "anchor-http-original" },
      data: body,
    });
    expect(replay.status()).toBe(200);
    expect((await replay.json()).receipt).toMatchObject({
      operationId: runId,
      idempotencyStatus: "replayed",
    });
    const retry = await context.request.post(api, {
      headers: { ...headers, "Idempotency-Key": "anchor-http-new-key" },
      data: body,
    });
    expect(retry.status()).toBe(409);
    expect((await retry.json()).error.code).toBe("invalid_transition");
    const counts = await connection.pool.query<{
      runs: string;
      receipts: string;
    }>(countQuery, [namespace, message.messageId]);
    expect(counts.rows[0]).toEqual(before.rows[0]);
  } finally {
    await context.close();
    await connection.close();
  }
});
