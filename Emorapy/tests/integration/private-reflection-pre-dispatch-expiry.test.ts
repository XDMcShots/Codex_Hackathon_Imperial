import { randomUUID } from "node:crypto";

import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { attestTestDatabaseTarget } from "../../scripts/database/postgresql-major-attestation";
import type { ModelAdapter } from "@/server/ai/adapter/model-adapter";
import { validOutputFor } from "@/server/ai/fake/valid-output-fixtures";
import { parseTestDatabaseEnvironment } from "@/server/config/database-environment";
import {
  createDatabaseConnection,
  type DatabaseConnection,
} from "@/server/data/database";
import { seedFictionalPrincipals } from "@/server/data/fixtures/fictional-principals";
import {
  privateMessages,
  privateModelRuns,
  privateReflectionClaims,
} from "@/server/data/schema";
import { compilePrivateMemoryUsing } from "@/server/domain/memory/private-memory-read-model";
import { createPrivateConversationService } from "@/server/domain/private/private-conversation-service";

import { bindFictionalDatabaseScope } from "./support/fictional-database-scope";

bindFictionalDatabaseScope("active063");

function barrier() {
  let release = () => {};
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

describe("[EMO-ACTIVE-063] Reflection pre-dispatch expiry", () => {
  const environment = parseTestDatabaseEnvironment(process.env);
  const namespace = environment.DEMO_FIXTURE_NAMESPACE;
  let firstConnection: DatabaseConnection;
  let secondConnection: DatabaseConnection;
  let actorId: string;

  beforeAll(async () => {
    if (
      !/^active063-[a-z0-9-]+$/.test(namespace) ||
      namespace !== process.env.ACTIVE063_TEST_NAMESPACE ||
      !/^\d+$/.test(process.env.ACTIVE063_TEST_SYSTEM_ID ?? "") ||
      !/^\d+$/.test(process.env.ACTIVE063_TEST_JOURNAL_COUNT ?? "") ||
      process.env.MODEL_PROVIDER !== "fake"
    ) {
      throw new Error(
        "A dedicated ACTIVE-063 fictional namespace is required.",
      );
    }
    await attestTestDatabaseTarget(environment.DATABASE_URL);
    firstConnection = createDatabaseConnection(environment);
    secondConnection = createDatabaseConnection(environment);
    const identity = await firstConnection.pool.query<{
      database_name: string;
      system_identifier: string;
    }>(
      "SELECT current_database() AS database_name, system_identifier::text FROM pg_control_system()",
    );
    const journal = await firstConnection.pool.query<{ count: string }>(
      "SELECT count(*)::text AS count FROM drizzle.__drizzle_migrations",
    );
    if (
      identity.rows[0]?.database_name !== "emorapy_test" ||
      identity.rows[0]?.system_identifier !==
        process.env.ACTIVE063_TEST_SYSTEM_ID ||
      journal.rows[0]?.count !== process.env.ACTIVE063_TEST_JOURNAL_COUNT
    ) {
      throw new Error("The dedicated ACTIVE-063 test database did not match.");
    }
    const principals = await seedFictionalPrincipals(
      firstConnection.database,
      namespace,
    );
    if (!principals[0]) throw new Error("Missing fictional principal.");
    actorId = principals[0].id;
  });

  afterAll(async () => {
    await Promise.all([firstConnection?.close(), secondConnection?.close()]);
  });

  it("does not invoke a fake adapter when the claim expires during pre-dispatch authority read", async () => {
    const entered = barrier();
    const resume = barrier();
    let memoryReads = 0;
    let sourceId = "";
    let calls = 0;
    const adapter: ModelAdapter = {
      invoke: async (request) => {
        calls++;
        return {
          kind: "completed",
          output: validOutputFor(request),
          returnedModel: "fake/model",
          latencyMs: 1,
        };
      },
    };
    const privateService = createPrivateConversationService({
      database: firstConnection.database,
      fixtureNamespace: namespace,
      privateLifecycleEnabled: true,
      cursorSecret: "active063-fictional-predispatch-cursor-secret-0000000",
      modelAdapterFactory: () => adapter,
      privateReflectionMemoryCompiler: async (...args) => {
        memoryReads++;
        if (memoryReads === 2) {
          entered.release();
          await resume.promise;
        }
        return compilePrivateMemoryUsing(...args);
      },
    });
    const thread = await privateService.getOrCreateDailyThread(actorId);
    const source = await privateService.appendHumanMessage(actorId, thread.id, {
      text: "Fictional pre-dispatch expiry source.",
      clientMessageId: `active063-predispatch-message-${randomUUID()}`,
      expectedThreadVersion: thread.version,
    });
    sourceId = source.messageId;
    const blocker = await secondConnection.pool.connect();
    let transactionOpen = false;
    let running:
      ReturnType<typeof privateService.runPrivateReflection> | undefined;
    try {
      running = privateService.runPrivateReflection(
        actorId,
        thread.id,
        sourceId,
        "success",
        `active063-predispatch-${randomUUID()}`,
      );
      const outcome = running.then(
        () => "resolved",
        (error: unknown) =>
          error && typeof error === "object" && "code" in error
            ? error.code
            : "unexpected_error",
      );
      let timer: ReturnType<typeof setTimeout> | undefined;
      const reached = await Promise.race([
        entered.promise.then(() => "entered" as const),
        outcome.then(() => "settled" as const),
        new Promise<"timed_out">((resolve) => {
          timer = setTimeout(() => resolve("timed_out"), 5_000);
        }),
      ]);
      if (timer) clearTimeout(timer);
      expect(reached).toBe("entered");
      await blocker.query("BEGIN");
      transactionOpen = true;
      const blockerPid = (
        await blocker.query<{ pid: number }>("SELECT pg_backend_pid() AS pid")
      ).rows[0]?.pid;
      if (!blockerPid) throw new Error("Missing fictional blocker PID.");
      const pendingLock = blocker.query(
        "SELECT id FROM private_threads WHERE fixture_namespace=$1 AND owner_user_id=$2 AND id=$3 FOR UPDATE",
        [namespace, actorId, thread.id],
      );
      let queued = false;
      for (let attempt = 0; attempt < 150; attempt++) {
        const observed = await firstConnection.pool.query<{ queued: boolean }>(
          "SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE pid=$1 AND wait_event_type='Lock' AND cardinality(pg_blocking_pids(pid))>0) AS queued",
          [blockerPid],
        );
        if (observed.rows[0]?.queued) {
          queued = true;
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      expect(queued).toBe(true);
      resume.release();
      const locked = await pendingLock;
      expect(locked.rowCount).toBe(1);
      const changed = await blocker.query<{ id: string }>(
        "UPDATE private_reflection_claims SET started_at=clock_timestamp()-interval '61 seconds',deadline_at=clock_timestamp()-interval '1 second' WHERE fixture_namespace=$1 AND owner_user_id=$2 AND thread_id=$3 AND source_message_id=$4 AND status='started' RETURNING id",
        [namespace, actorId, thread.id, sourceId],
      );
      expect(changed.rowCount).toBe(1);
      let workerBlocked = false;
      for (let attempt = 0; attempt < 150; attempt++) {
        const observed = await firstConnection.pool.query<{ blocked: boolean }>(
          "SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND $1=ANY(pg_blocking_pids(pid)) AND lower(query) LIKE '%private_threads%' AND lower(query) LIKE '%for update%') AS blocked",
          [blockerPid],
        );
        if (observed.rows[0]?.blocked) {
          workerBlocked = true;
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      expect(workerBlocked).toBe(true);
      await blocker.query("COMMIT");
      transactionOpen = false;
      const code = await outcome;
      const [claim] = await secondConnection.database
        .select({
          status: privateReflectionClaims.status,
          finalRunId: privateReflectionClaims.finalRunId,
        })
        .from(privateReflectionClaims)
        .where(eq(privateReflectionClaims.id, changed.rows[0]!.id));
      const messages = await secondConnection.database
        .select({ id: privateMessages.id })
        .from(privateMessages)
        .innerJoin(
          privateModelRuns,
          eq(privateMessages.modelRunId, privateModelRuns.id),
        )
        .where(
          and(
            eq(privateMessages.fixtureNamespace, namespace),
            eq(privateMessages.authorType, "private_ai"),
            eq(privateModelRuns.sourceMessageId, sourceId),
            eq(privateModelRuns.taskId, "AI-PRI-REFLECT-001"),
          ),
        );
      expect.soft(code).toBe("delivery_unknown");
      expect
        .soft(claim)
        .toMatchObject({ status: "delivery_unknown", finalRunId: null });
      expect.soft(messages.length).toBe(0);
      expect.soft(calls).toBe(0);
    } finally {
      resume.release();
      if (transactionOpen) await blocker.query("ROLLBACK");
      blocker.release();
      if (running) await Promise.allSettled([running]);
    }
  }, 20_000);

  it("rechecks source authority after waiting on the thread lock before fake adapter handoff", async () => {
    const entered = barrier();
    const resume = barrier();
    let memoryReads = 0;
    let sourceId = "";
    let resumed = false;
    let sourceReadAfterResume = false;
    let sourceWasEligibleBeforeLock = false;
    let calls = 0;
    const adapter: ModelAdapter = {
      invoke: async (request) => {
        calls++;
        return {
          kind: "completed",
          output: validOutputFor(request),
          returnedModel: "fake/model",
          latencyMs: 1,
        };
      },
    };
    const privateService = createPrivateConversationService({
      database: firstConnection.database,
      fixtureNamespace: namespace,
      privateLifecycleEnabled: true,
      cursorSecret: "active063-fictional-source-race-cursor-secret-000000",
      modelAdapterFactory: () => adapter,
      privateReflectionMemoryCompiler: async (...args) => {
        memoryReads++;
        if (memoryReads === 2) {
          entered.release();
          await resume.promise;
        }
        return compilePrivateMemoryUsing(...args);
      },
    });
    const thread = await privateService.getOrCreateDailyThread(actorId);
    const source = await privateService.appendHumanMessage(actorId, thread.id, {
      text: "Fictional locked source-withdrawal race.",
      clientMessageId: `active063-source-race-message-${randomUUID()}`,
      expectedThreadVersion: thread.version,
    });
    sourceId = source.messageId;
    const originalQuery = firstConnection.pool.query.bind(firstConnection.pool);
    const querySpy = vi
      .spyOn(firstConnection.pool, "query")
      .mockImplementation(((query: unknown, ...args: unknown[]) => {
        const text =
          typeof query === "string"
            ? query
            : ((query as { text?: string })?.text ?? "");
        const result = Reflect.apply(originalQuery, firstConnection.pool, [
          query,
          ...args,
        ]);
        if (
          resumed &&
          text.includes(
            'from "private_messages" inner join "private_threads"',
          ) &&
          text.includes('"future_model_use_version"')
        ) {
          return Promise.resolve(result).then(
            (value: { rowCount: number | null }) => {
              sourceReadAfterResume = true;
              sourceWasEligibleBeforeLock = value.rowCount === 1;
              return value;
            },
          );
        }
        return result;
      }) as typeof firstConnection.pool.query);
    const blocker = await secondConnection.pool.connect();
    let transactionOpen = false;
    let running:
      ReturnType<typeof privateService.runPrivateReflection> | undefined;
    try {
      running = privateService.runPrivateReflection(
        actorId,
        thread.id,
        sourceId,
        "success",
        `active063-source-race-${randomUUID()}`,
      );
      const outcome = running.then(
        (value) => ({
          kind: "resolved" as const,
          failureKind: value.operationOutcome.failureKind,
        }),
        (error: unknown) => ({
          kind: "rejected" as const,
          code:
            error && typeof error === "object" && "code" in error
              ? error.code
              : "unexpected_error",
        }),
      );
      let timer: ReturnType<typeof setTimeout> | undefined;
      const reached = await Promise.race([
        entered.promise.then(() => "entered" as const),
        outcome.then(() => "settled" as const),
        new Promise<"timed_out">((resolve) => {
          timer = setTimeout(() => resolve("timed_out"), 5_000);
        }),
      ]);
      if (timer) clearTimeout(timer);
      expect(reached).toBe("entered");
      await blocker.query("BEGIN");
      transactionOpen = true;
      const blockerPid = (
        await blocker.query<{ pid: number }>("SELECT pg_backend_pid() AS pid")
      ).rows[0]?.pid;
      if (!blockerPid) throw new Error("Missing fictional blocker PID.");
      const pendingLock = blocker.query(
        "SELECT id FROM private_threads WHERE fixture_namespace=$1 AND owner_user_id=$2 AND id=$3 FOR UPDATE",
        [namespace, actorId, thread.id],
      );
      let queued = false;
      for (let attempt = 0; attempt < 150; attempt++) {
        const observed = await firstConnection.pool.query<{ queued: boolean }>(
          "SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE pid=$1 AND wait_event_type='Lock' AND cardinality(pg_blocking_pids(pid))>0) AS queued",
          [blockerPid],
        );
        if (observed.rows[0]?.queued) {
          queued = true;
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      expect(queued).toBe(true);
      resumed = true;
      resume.release();
      const lock = await pendingLock;
      expect(lock.rowCount).toBe(1);
      const committedAt = (
        await blocker.query<{ now: Date }>("SELECT clock_timestamp() AS now")
      ).rows[0]?.now;
      if (!committedAt) throw new Error("Missing fictional transaction clock.");
      await blocker.query(
        "INSERT INTO operation_receipts(id,actor_user_id,command_type,idempotency_key,request_fingerprint,target_id,resulting_version,committed_at,fixture_namespace) VALUES($1,$2,'private_message.withdraw_future_use',$3,$4,$5,2,$6,$7)",
        [
          randomUUID(),
          actorId,
          `active063-race-withdraw-${randomUUID()}`,
          "a".repeat(64),
          sourceId,
          committedAt,
          namespace,
        ],
      );
      const update = await blocker.query(
        "UPDATE private_messages SET future_model_use_state='withdrawn', future_model_use_version=2 WHERE fixture_namespace=$1 AND owner_user_id=$2 AND thread_id=$3 AND id=$4 AND future_model_use_state='eligible' AND future_model_use_version=1",
        [namespace, actorId, thread.id, sourceId],
      );
      expect(update.rowCount).toBe(1);
      const authority = await blocker.query(
        "UPDATE private_thread_context_authorities SET eligibility_epoch=eligibility_epoch+1, authority_version=authority_version+1, updated_at=$4 WHERE fixture_namespace=$1 AND owner_user_id=$2 AND thread_id=$3",
        [namespace, actorId, thread.id, committedAt],
      );
      expect(authority.rowCount).toBe(1);
      let blocked = false;
      for (let attempt = 0; attempt < 150; attempt++) {
        const observed = await secondConnection.pool.query<{
          blocked: boolean;
        }>(
          "SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND $1=ANY(pg_blocking_pids(pid)) AND lower(query) LIKE '%private_threads%' AND lower(query) LIKE '%for update%') AS blocked",
          [blockerPid],
        );
        if (observed.rows[0]?.blocked) {
          blocked = true;
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      expect(blocked).toBe(true);
      process.stdout.write(
        JSON.stringify({
          event: "fictional_source_race_lock_observed",
          sourceReadBeforeRelease: sourceReadAfterResume,
          sourceWasEligibleBeforeLock,
        }) + "\n",
      );
      await blocker.query("COMMIT");
      transactionOpen = false;
      const result = await outcome;
      const [stored] = await secondConnection.database
        .select({ state: privateMessages.futureModelUseState })
        .from(privateMessages)
        .where(
          and(
            eq(privateMessages.fixtureNamespace, namespace),
            eq(privateMessages.id, sourceId),
          ),
        );
      const messages = await secondConnection.database
        .select({ id: privateMessages.id })
        .from(privateMessages)
        .innerJoin(
          privateModelRuns,
          eq(privateMessages.modelRunId, privateModelRuns.id),
        )
        .where(
          and(
            eq(privateMessages.fixtureNamespace, namespace),
            eq(privateMessages.authorType, "private_ai"),
            eq(privateModelRuns.sourceMessageId, sourceId),
            eq(privateModelRuns.taskId, "AI-PRI-REFLECT-001"),
          ),
        );
      expect(stored?.state).toBe("withdrawn");
      expect(messages).toHaveLength(0);
      expect.soft(calls).toBe(0);
      expect(result.kind === "rejected" || result.failureKind !== null).toBe(
        true,
      );
    } finally {
      resume.release();
      if (transactionOpen) await blocker.query("ROLLBACK");
      blocker.release();
      if (running) await Promise.allSettled([running]);
      querySpy.mockRestore();
    }
  }, 20_000);

  it("commits expired unknown before propagating a pre-dispatch authority read error", async () => {
    const sentinel = new Error("fictional authority read failure");
    let memoryReads = 0;
    let sourceId = "";
    let calls = 0;
    const adapter: ModelAdapter = {
      invoke: async (request) => {
        calls++;
        return {
          kind: "completed",
          output: validOutputFor(request),
          returnedModel: "fake/model",
          latencyMs: 1,
        };
      },
    };
    const privateService = createPrivateConversationService({
      database: firstConnection.database,
      fixtureNamespace: namespace,
      privateLifecycleEnabled: true,
      cursorSecret: "active063-fictional-authority-error-cursor-secret-0000",
      modelAdapterFactory: () => adapter,
      privateReflectionMemoryCompiler: async (...args) => {
        memoryReads++;
        if (memoryReads === 3) {
          const changed = await args[0]
            .update(privateReflectionClaims)
            .set({
              startedAt: sql`clock_timestamp() - interval '61 seconds'`,
              deadlineAt: sql`clock_timestamp() - interval '1 second'`,
            })
            .where(
              and(
                eq(privateReflectionClaims.fixtureNamespace, namespace),
                eq(privateReflectionClaims.ownerUserId, actorId),
                eq(privateReflectionClaims.sourceMessageId, sourceId),
                eq(privateReflectionClaims.status, "started"),
              ),
            )
            .returning({ id: privateReflectionClaims.id });
          if (changed.length !== 1)
            throw new Error("Missing fictional started claim.");
          throw sentinel;
        }
        return compilePrivateMemoryUsing(...args);
      },
    });
    const thread = await privateService.getOrCreateDailyThread(actorId);
    const source = await privateService.appendHumanMessage(actorId, thread.id, {
      text: "Fictional pre-dispatch authority error.",
      clientMessageId: `active063-authority-error-${randomUUID()}`,
      expectedThreadVersion: thread.version,
    });
    sourceId = source.messageId;
    let thrown: unknown;
    try {
      await privateService.runPrivateReflection(
        actorId,
        thread.id,
        sourceId,
        "success",
        `active063-error-${randomUUID()}`,
      );
    } catch (error) {
      thrown = error;
    }
    const [claim] = await secondConnection.database
      .select({
        status: privateReflectionClaims.status,
        finalRunId: privateReflectionClaims.finalRunId,
      })
      .from(privateReflectionClaims)
      .where(
        and(
          eq(privateReflectionClaims.fixtureNamespace, namespace),
          eq(privateReflectionClaims.sourceMessageId, sourceId),
        ),
      );
    const messages = await secondConnection.database
      .select({ id: privateMessages.id })
      .from(privateMessages)
      .innerJoin(
        privateModelRuns,
        eq(privateMessages.modelRunId, privateModelRuns.id),
      )
      .where(
        and(
          eq(privateMessages.fixtureNamespace, namespace),
          eq(privateMessages.authorType, "private_ai"),
          eq(privateModelRuns.sourceMessageId, sourceId),
          eq(privateModelRuns.taskId, "AI-PRI-REFLECT-001"),
        ),
      );
    expect(memoryReads).toBe(3);
    expect.soft(thrown).toBe(sentinel);
    expect
      .soft(claim)
      .toMatchObject({ status: "delivery_unknown", finalRunId: null });
    expect.soft(calls).toBe(0);
    expect.soft(messages.length).toBe(0);
  }, 20_000);
});
