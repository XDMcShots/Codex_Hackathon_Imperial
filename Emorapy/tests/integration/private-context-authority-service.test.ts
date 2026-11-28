import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";

import { and, asc, eq } from "drizzle-orm";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { ModelAdapter } from "@/server/ai/adapter/model-adapter";
import type { ModelTaskRequest } from "@/server/ai/contracts/model-task-request";
import { createFakeModelAdapter } from "@/server/ai/fake/fake-model-adapter";
import { parsePrivateLifecycleEnvironment } from "@/server/config/private-lifecycle-environment";
import { parseDemoSessionEnvironment } from "@/server/config/demo-session-environment";
import {
  createDatabaseConnection,
  type DatabaseConnection,
} from "@/server/data/database";
import { seedFictionalPrincipals } from "@/server/data/fixtures/fictional-principals";
import {
  privateMessages,
  privateThreadContextAuthorities,
} from "@/server/data/schema";
import { createPrivateConversationService } from "@/server/domain/private/private-conversation-service";
import type { ApplicationError } from "@/shared/contracts/application-error";

const migrationsFolder = fileURLToPath(
  new URL("../../drizzle", import.meta.url),
);

async function withFreshAuthorityDatabase(
  environment: ReturnType<typeof parseDemoSessionEnvironment>,
  testBody: (target: DatabaseConnection) => Promise<void>,
) {
  const databaseName = `emorapy_ctx003a1_service_${randomUUID().replaceAll("-", "")}`;
  const databaseNamePattern = /^emorapy_ctx003a1_service_[0-9a-f]{32}$/;
  if (!databaseNamePattern.test(databaseName)) {
    throw new Error("Refusing to use an unexpected scratch database name.");
  }

  const adminUrl = new URL(environment.DATABASE_URL);
  adminUrl.pathname = "/postgres";
  const targetUrl = new URL(environment.DATABASE_URL);
  targetUrl.pathname = `/${databaseName}`;
  const admin = new Client({ connectionString: adminUrl.toString() });
  let target: DatabaseConnection | undefined;
  let databaseCreated = false;

  await admin.connect();
  try {
    await admin.query(`CREATE DATABASE "${databaseName}"`);
    databaseCreated = true;
    target = createDatabaseConnection({
      ...environment,
      DATABASE_URL: targetUrl.toString(),
    });
    await migrate(target.database, { migrationsFolder });
    await testBody(target);
  } finally {
    await target?.close();
    if (databaseCreated) {
      await admin.query(
        "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()",
        [databaseName],
      );
      await admin.query(`DROP DATABASE "${databaseName}"`);
    }
    await admin.end();
  }
}

describe("private context authority writes", () => {
  let connection: DatabaseConnection;
  const environment = parseDemoSessionEnvironment(process.env);
  const runNamespace = `${environment.DEMO_FIXTURE_NAMESPACE}-authority-service-${randomUUID()}`;

  beforeAll(async () => {
    connection = createDatabaseConnection(environment);
    await migrate(connection.database, { migrationsFolder });
  });

  afterAll(async () => {
    await connection.close();
  });

  async function harness(
    label: string,
    modelAdapterFactory?: (
      fixture: Parameters<typeof createFakeModelAdapter>[0]["fixture"],
    ) => ModelAdapter,
  ) {
    const fixtureNamespace = `${runNamespace}-${label}-${randomUUID()}`;
    const [owner] = await seedFictionalPrincipals(
      connection.database,
      fixtureNamespace,
    );
    if (!owner) throw new Error("Expected a fictional owner.");

    return {
      fixtureNamespace,
      owner,
      service: createPrivateConversationService({
        database: connection.database,
        fixtureNamespace,
        ...(modelAdapterFactory ? { modelAdapterFactory } : {}),
      }),
    };
  }

  async function authority(threadId: string) {
    const [row] = await connection.database
      .select()
      .from(privateThreadContextAuthorities)
      .where(eq(privateThreadContextAuthorities.threadId, threadId));
    if (!row) throw new Error("Expected Private context authority.");
    return row;
  }

  async function causalMessages(fixtureNamespace: string, threadId: string) {
    return connection.database
      .select({
        id: privateMessages.id,
        authorType: privateMessages.authorType,
        triggerOrdinal: privateMessages.triggerOrdinal,
        replyToTriggerOrdinal: privateMessages.replyToTriggerOrdinal,
        futureModelUseState: privateMessages.futureModelUseState,
        contextAuthorityProvenance: privateMessages.contextAuthorityProvenance,
      })
      .from(privateMessages)
      .where(
        and(
          eq(privateMessages.fixtureNamespace, fixtureNamespace),
          eq(privateMessages.threadId, threadId),
        ),
      )
      .orderBy(asc(privateMessages.threadSequence), asc(privateMessages.id));
  }

  it("[EMO-CTX-PRI-001] keeps human trigger order separate from physical AI commits", async () => {
    const { fixtureNamespace, owner, service } = await harness("causal-order");
    const thread = await service.getOrCreateDailyThread(owner.id);
    const firstHuman = await service.appendHumanMessage(owner.id, thread.id, {
      text: "First exact human trigger.",
      clientMessageId: "authority-causal-human-001",
      expectedThreadVersion: thread.version,
    });
    const firstReply = await service.runPrivateConversation(
      owner.id,
      thread.id,
      firstHuman.messageId,
    );
    await service.appendHumanMessage(owner.id, thread.id, {
      text: "Second exact human trigger.",
      clientMessageId: "authority-causal-human-002",
      expectedThreadVersion: firstReply.version,
    });

    expect(await causalMessages(fixtureNamespace, thread.id)).toMatchObject([
      {
        authorType: "human",
        triggerOrdinal: 1,
        replyToTriggerOrdinal: null,
        futureModelUseState: "eligible",
        contextAuthorityProvenance: "new_write",
      },
      {
        authorType: "private_ai",
        triggerOrdinal: null,
        replyToTriggerOrdinal: 1,
        futureModelUseState: "legacy_unknown",
        contextAuthorityProvenance: "new_write",
      },
      {
        authorType: "human",
        triggerOrdinal: 2,
        replyToTriggerOrdinal: null,
        futureModelUseState: "eligible",
        contextAuthorityProvenance: "new_write",
      },
    ]);
    expect(await authority(thread.id)).toMatchObject({
      lastTriggerOrdinal: 2,
      authorityVersion: 1,
    });
  });

  it("[EMO-CTX-PRI-002] does not allocate another trigger for an exact idempotent replay", async () => {
    const { owner, service } = await harness("replay");
    const thread = await service.getOrCreateDailyThread(owner.id);
    const input = {
      text: "One replay-safe human trigger.",
      clientMessageId: "authority-replay-human-001",
      expectedThreadVersion: thread.version,
    } as const;

    const created = await service.appendHumanMessage(
      owner.id,
      thread.id,
      input,
    );
    const replayed = await service.appendHumanMessage(
      owner.id,
      thread.id,
      input,
    );

    expect(replayed).toMatchObject({
      messageId: created.messageId,
      idempotencyStatus: "replayed",
    });
    expect(await authority(thread.id)).toMatchObject({
      lastTriggerOrdinal: 1,
    });
  });

  it("[EMO-CTX-PRI-002] serializes competing human commits without a trigger gap", async () => {
    const { fixtureNamespace, owner, service } = await harness("concurrency");
    const thread = await service.getOrCreateDailyThread(owner.id);
    const outcomes = await Promise.allSettled([
      service.appendHumanMessage(owner.id, thread.id, {
        text: "Concurrent human candidate A.",
        clientMessageId: "authority-concurrent-human-a",
        expectedThreadVersion: thread.version,
      }),
      service.appendHumanMessage(owner.id, thread.id, {
        text: "Concurrent human candidate B.",
        clientMessageId: "authority-concurrent-human-b",
        expectedThreadVersion: thread.version,
      }),
    ]);
    const fulfilled = outcomes.filter(
      (
        outcome,
      ): outcome is PromiseFulfilledResult<
        Awaited<ReturnType<typeof service.appendHumanMessage>>
      > => outcome.status === "fulfilled",
    );
    const rejected = outcomes.filter(
      (outcome): outcome is PromiseRejectedResult =>
        outcome.status === "rejected",
    );

    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(rejected[0]?.reason).toMatchObject({
      code: "stale_version",
    } satisfies Partial<ApplicationError>);
    expect(await causalMessages(fixtureNamespace, thread.id)).toMatchObject([
      { authorType: "human", triggerOrdinal: 1 },
    ]);
    expect(await authority(thread.id)).toMatchObject({
      lastTriggerOrdinal: 1,
    });
  });

  it("[EMO-CTX-PRI-003] locks the producing run until AI materialization commits and then seals it", async () => {
    await withFreshAuthorityDatabase(environment, async (target) => {
      const fixtureNamespace = `${runNamespace}-materialization-lock-${randomUUID()}`;
      const [owner] = await seedFictionalPrincipals(
        target.database,
        fixtureNamespace,
      );
      if (!owner) throw new Error("Expected a fictional owner.");

      const service = createPrivateConversationService({
        database: target.database,
        fixtureNamespace,
      });
      const thread = await service.getOrCreateDailyThread(owner.id);
      const human = await service.appendHumanMessage(owner.id, thread.id, {
        text: "Materialize a fake reply while preserving exact run lineage.",
        clientMessageId: "authority-materialization-lock-human-001",
        expectedThreadVersion: thread.version,
      });
      const committedAt = new Date("2026-07-31T12:00:00Z");
      const aiMessageId = randomUUID();
      const [producer] = (
        await target.pool.query<{
          run_id: string;
          context_segment_id: string;
          continuity_epoch: string;
          trigger_ordinal: string;
          thread_version: string;
        }>(
          `
            SELECT
              run.id AS run_id,
              source.context_segment_id,
              source.continuity_epoch,
              source.trigger_ordinal,
              thread.version AS thread_version
            FROM private_model_runs AS run
            JOIN private_messages AS source
              ON source.id = run.source_message_id
            JOIN private_threads AS thread
              ON thread.id = run.thread_id
            WHERE run.source_message_id = $1
              AND run.thread_id = $2
              AND run.owner_user_id = $3
              AND run.fixture_namespace = $4
          `,
          [human.messageId, thread.id, owner.id, fixtureNamespace],
        )
      ).rows;
      if (!producer) throw new Error("Expected a pending producing run.");

      await target.pool.query(
        `
          UPDATE private_model_runs
          SET
            input_manifest_hash = repeat('d', 64),
            status = 'validated',
            failure_kind = NULL,
            returned_model = 'fake-materialization-model',
            latency_ms = 1,
            started_at = $2,
            completed_at = $2
          WHERE id = $1
        `,
        [producer.run_id, committedAt],
      );

      const materializer = await target.pool.connect();
      const concurrentWriter = await target.pool.connect();
      let materializationTransactionOpen = false;
      const withholdProducingRunSql = `
        UPDATE private_model_runs
        SET
          status = 'withheld',
          failure_kind = 'context_revoked',
          returned_model = NULL,
          latency_ms = NULL
        WHERE id = $1
      `;

      try {
        await materializer.query("BEGIN");
        materializationTransactionOpen = true;
        await materializer.query(
          `
            INSERT INTO private_messages (
              id, thread_id, owner_user_id, author_type, content,
              client_message_id, model_run_id, status, created_at, version,
              fixture_namespace, thread_sequence, context_segment_id,
              continuity_epoch, trigger_ordinal, reply_to_trigger_ordinal,
              future_model_use_state, future_model_use_version,
              context_authority_provenance, context_authority_recorded_at
            ) VALUES (
              $1, $2, $3, 'private_ai', 'Fake materialized reply',
              NULL, $4, 'committed', $5, 1,
              $6, $7, $8, $9, NULL, $10,
              'legacy_unknown', 0, 'new_write', $5
            )
          `,
          [
            aiMessageId,
            thread.id,
            owner.id,
            producer.run_id,
            committedAt,
            fixtureNamespace,
            producer.thread_version,
            producer.context_segment_id,
            producer.continuity_epoch,
            producer.trigger_ordinal,
          ],
        );
        await materializer.query(
          `
            UPDATE private_threads
            SET version = version + 1, updated_at = $2
            WHERE id = $1
          `,
          [thread.id, committedAt],
        );

        await concurrentWriter.query("SET lock_timeout = '250ms'");
        await expect(
          concurrentWriter.query(withholdProducingRunSql, [producer.run_id]),
        ).rejects.toMatchObject({
          code: "55P03",
          message: expect.stringContaining("lock timeout"),
        });

        await materializer.query("COMMIT");
        materializationTransactionOpen = false;

        await concurrentWriter.query("SET lock_timeout = '2s'");
        await expect(
          concurrentWriter.query(withholdProducingRunSql, [producer.run_id]),
        ).rejects.toMatchObject({
          code: "P0001",
          message: expect.stringContaining(
            "validated private model run is immutable",
          ),
        });
      } finally {
        if (materializationTransactionOpen) {
          await materializer.query("ROLLBACK").catch(() => undefined);
        }
        materializer.release();
        concurrentWriter.release();
      }

      const [persisted] = (
        await target.pool.query<{
          run_status: string;
          materialization_count: string;
          thread_version: string;
        }>(
          `
            SELECT
              run.status AS run_status,
              (SELECT count(*)
                FROM private_messages AS ai
                WHERE ai.model_run_id = run.id
                  AND ai.author_type = 'private_ai') AS materialization_count,
              thread.version AS thread_version
            FROM private_model_runs AS run
            JOIN private_threads AS thread ON thread.id = run.thread_id
            WHERE run.id = $1
          `,
          [producer.run_id],
        )
      ).rows;
      expect(persisted).toEqual({
        run_status: "validated",
        materialization_count: "1",
        thread_version: "3",
      });
    });
  });

  it("[EMO-CTX-PRI-005] keeps retry requests and the final AI reply bound to the original trigger", async () => {
    const requests: ModelTaskRequest[] = [];
    let invocationCount = 0;
    const { fixtureNamespace, owner, service } = await harness(
      "retry-provider-neutrality",
      (fixture) => {
        const delegate = createFakeModelAdapter({ fixture });
        return {
          invoke: async (request, signal, options) => {
            invocationCount += 1;
            requests.push(request);
            return delegate.invoke(request, signal, options);
          },
        };
      },
    );
    const thread = await service.getOrCreateDailyThread(owner.id);
    const human = await service.appendHumanMessage(owner.id, thread.id, {
      text: "Retry this exact human source without changing its authority.",
      clientMessageId: "authority-retry-human-001",
      expectedThreadVersion: thread.version,
    });

    const failed = await service.runPrivateConversation(
      owner.id,
      thread.id,
      human.messageId,
      "invalid_schema",
      "authority-retry-invalid-run",
    );
    const retried = await service.runPrivateConversation(
      owner.id,
      thread.id,
      human.messageId,
      "success",
      "authority-retry-success-run",
    );

    expect(failed.latestRun).toMatchObject({
      status: "withheld",
      failureKind: "invalid_output_schema",
    });
    expect(retried.latestRun).toMatchObject({ status: "validated" });
    expect(invocationCount).toBe(2);
    expect(requests).toHaveLength(2);
    const providerProjection = (request: ModelTaskRequest) => {
      const { operationId, ...stableRequest } = request;
      expect(operationId).toBeTruthy();
      return stableRequest;
    };
    expect(providerProjection(requests[1]!)).toEqual(
      providerProjection(requests[0]!),
    );
    expect(Object.keys(requests[0]!).sort()).toEqual([
      "constraints",
      "content",
      "currentState",
      "deliveryPolicy",
      "locale",
      "operationId",
      "principalScope",
      "privateTurnContext",
      "promptVersion",
      "purpose",
      "schemaVersion",
      "sourceManifest",
      "taskId",
      "taskVersion",
    ]);
    expect(requests[0]!.privateTurnContext).toMatchObject({
      version: "private_current_turn_v1",
      currentSourceId: `private_message:${human.messageId}:v1`,
      sourceVersion: 1,
    });
    expect(JSON.stringify(requests)).not.toMatch(
      /contextSegmentId|continuityEpoch|triggerOrdinal|replyToTriggerOrdinal|futureModelUseState/,
    );
    expect(parsePrivateLifecycleEnvironment({})).toEqual({ enabled: false });
    expect(await causalMessages(fixtureNamespace, thread.id)).toMatchObject([
      { authorType: "human", triggerOrdinal: 1 },
      {
        authorType: "private_ai",
        triggerOrdinal: null,
        replyToTriggerOrdinal: 1,
      },
    ]);
    expect(await authority(thread.id)).toMatchObject({
      lastTriggerOrdinal: 1,
      authorityVersion: 1,
    });
  });
});
