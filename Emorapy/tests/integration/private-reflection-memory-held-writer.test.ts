import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { attestTestDatabaseTarget } from "../../scripts/database/postgresql-major-attestation";
import { parseTestDatabaseEnvironment } from "@/server/config/database-environment";
import {
  createDatabaseConnection,
  type DatabaseConnection,
} from "@/server/data/database";
import { compilePrivateMemoryUsing } from "@/server/domain/memory/private-memory-read-model";
import { createPrivateConversationService } from "@/server/domain/private/private-conversation-service";
import { validOutputFor } from "@/server/ai/fake/valid-output-fixtures";
import { createActive107MemoryFixture } from "./support/active107-private-memory-fixture";

import { bindFictionalDatabaseScope } from "./support/fictional-database-scope";

bindFictionalDatabaseScope("active063");

function barrier() {
  let release = () => {};
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

describe("[EMO-ACTIVE-107] fictional held writer before Reflection finalization", () => {
  const environment = parseTestDatabaseEnvironment(process.env);
  const baseNamespace = environment.DEMO_FIXTURE_NAMESPACE;
  let first: DatabaseConnection;
  let second: DatabaseConnection;
  beforeAll(async () => {
    if (
      !/^active063-[a-z0-9-]+$/.test(baseNamespace) ||
      baseNamespace !== process.env.ACTIVE063_TEST_NAMESPACE ||
      !/^\d+$/.test(process.env.ACTIVE063_TEST_SYSTEM_ID ?? "") ||
      !/^\d+$/.test(process.env.ACTIVE063_TEST_JOURNAL_COUNT ?? "") ||
      process.env.MODEL_PROVIDER !== "fake"
    )
      throw new Error("Dedicated ACTIVE-063 fictional target required");
    await attestTestDatabaseTarget(environment.DATABASE_URL);
    first = createDatabaseConnection(environment);
    second = createDatabaseConnection(environment);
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
      throw new Error("Test target mismatch");
    const tables = await first.pool.query<{ table_name: string }>(
      "SELECT table_name FROM information_schema.columns WHERE table_schema='public' AND column_name='fixture_namespace'",
    );
    for (const row of tables.rows) {
      const name = row.table_name.replaceAll('"', '""');
      for (const suffix of ["withdraw", "outcome"]) {
        const found = await first.pool.query(
          `SELECT EXISTS (SELECT 1 FROM public."${name}" WHERE fixture_namespace=$1) AS present`,
          [`${baseNamespace}-${suffix}`],
        );
        if (found.rows[0]?.present) throw new Error("Namespace is not empty");
      }
    }
  });
  afterAll(async () => {
    await Promise.all([first?.close(), second?.close()]);
  });
  it.each(["withdraw", "outcome"] as const)(
    "waits behind an earlier %s writer and withholds after commit",
    async (writer) => {
      const namespace = `${baseNamespace}-${writer}`;
      const { harness, outcomes, learning, submitted, memory } =
        await createActive107MemoryFixture(first, second, namespace);
      const entered = barrier();
      const resume = barrier();
      let reads = 0;
      let calls = 0;
      const companion = createPrivateConversationService({
        database: first.database,
        fixtureNamespace: namespace,
        privateLifecycleEnabled: true,
        cursorSecret: "active063-memory-race-cursor-secret-00000000",
        modelAdapterFactory: () => ({
          invoke: async (request) => {
            calls++;
            return {
              kind: "completed",
              output: validOutputFor(request),
              returnedModel: "fake/model",
              latencyMs: 1,
            };
          },
        }),
        privateReflectionMemoryCompiler: async (...args) => {
          const result = await compilePrivateMemoryUsing(...args);
          reads++;
          if (reads === 4) {
            entered.release();
            await resume.promise;
          }
          return result;
        },
      });
      const thread = await companion.getOrCreateDailyThread(harness.maya.id);
      const source = await companion.appendHumanMessage(
        harness.maya.id,
        thread.id,
        {
          text: "Fictional source for memory race.",
          clientMessageId: `active063-race-${randomUUID()}`,
          expectedThreadVersion: thread.version,
        },
      );
      const blocker = await second.pool.connect();
      let running:
        ReturnType<typeof companion.runPrivateReflection> | undefined;
      let writing: Promise<unknown> | undefined;
      let open = false;
      try {
        await blocker.query("BEGIN");
        open = true;
        const locked = await blocker.query(
          "SELECT id FROM private_memory_items WHERE fixture_namespace=$1 AND id=$2 FOR UPDATE",
          [namespace, memory.id],
        );
        expect(locked.rowCount).toBe(1);
        const writerPid = (
          await second.pool.query<{ pid: number }>(
            "SELECT pg_backend_pid() AS pid",
          )
        ).rows[0]?.pid;
        if (!writerPid) throw new Error("Missing writer backend PID");
        writing =
          writer === "withdraw"
            ? learning.withdraw(harness.maya.id, harness.caseId, memory.id, {
                expectedMemoryVersion: memory.version,
                idempotencyKey: "active107-held-withdraw",
              })
            : outcomes.write(harness.maya.id, harness.caseId, {
                action: "save",
                expectedOutcomeVersion: submitted.outcome.version,
                expectedPromptSchemaVersion: "private_outcome_v1",
                answers: {
                  feltHeard: "yes",
                  accurateRepresentation: "yes",
                  agreementRealistic: "yes",
                  activityEffect: "helped",
                  communicationBehavior: "yes",
                  privateReflection: "A fictional changed answer.",
                  shareableInsightDraft: "Clear updates matter.",
                  privateSupportRequested: false,
                },
                idempotencyKey: "active107-held-outcome",
              });
        const waits = async (pid: number) =>
          (
            await first.pool.query<{ blocked: boolean }>(
              "SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE pid=$1 AND wait_event_type='Lock' AND cardinality(pg_blocking_pids(pid))>0) AS blocked",
              [pid],
            )
          ).rows[0]?.blocked === true;
        let writerBlocked = false;
        for (let attempt = 0; attempt < 150; attempt++) {
          if (await waits(writerPid)) {
            writerBlocked = true;
            break;
          }
          await new Promise((resolve) => setTimeout(resolve, 10));
        }
        expect(writerBlocked).toBe(true);
        if (writer === "outcome") {
          await expect(
            first.pool.query(
              "SELECT id FROM private_outcomes WHERE fixture_namespace=$1 AND id=$2 FOR SHARE NOWAIT",
              [namespace, submitted.outcome.outcomeId],
            ),
          ).rejects.toMatchObject({ code: "55P03" });
        }
        const reflectionPid = (
          await first.pool.query<{ pid: number }>(
            "SELECT pg_backend_pid() AS pid",
          )
        ).rows[0]?.pid;
        if (!reflectionPid) throw new Error("Missing Reflection backend PID");
        running = companion.runPrivateReflection(
          harness.maya.id,
          thread.id,
          source.messageId,
          "success",
          `active107-held-${randomUUID()}`,
        );
        const reached = await Promise.race([
          entered.promise.then(() => true),
          running.then(() => false),
          new Promise<boolean>((resolve) =>
            setTimeout(() => resolve(false), 5000),
          ),
        ]);
        expect(reached).toBe(true);
        resume.release();
        let reflectionBlocked = false;
        const settled = running.then(
          () => true,
          () => true,
        );
        for (let attempt = 0; attempt < 150; attempt++) {
          if (await waits(reflectionPid)) {
            reflectionBlocked = true;
            break;
          }
          if (
            await Promise.race([
              settled,
              new Promise<false>((resolve) =>
                setTimeout(() => resolve(false), 10),
              ),
            ])
          )
            break;
        }
        expect(reflectionBlocked).toBe(true);
        await blocker.query("COMMIT");
        open = false;
        await writing;
        const result = await running;
        expect(calls).toBe(1);
        expect(result.operationOutcome.status).toBe("withheld");
        expect(
          result.messages.some(
            (message) => message.authorType === "private_ai",
          ),
        ).toBe(false);
      } finally {
        resume.release();
        if (open) await blocker.query("ROLLBACK");
        blocker.release();
        if (writing) await writing.catch(() => undefined);
        if (running) await running.catch(() => undefined);
      }
    },
    30000,
  );
});
