import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { attestTestDatabaseTarget } from "../../scripts/database/postgresql-major-attestation";
import { parseTestDatabaseEnvironment } from "@/server/config/database-environment";
import {
  createDatabaseConnection,
  type DatabaseConnection,
} from "@/server/data/database";
import { createPrivateConversationService } from "@/server/domain/private/private-conversation-service";
import { createActive107MemoryFixture } from "./support/active107-private-memory-fixture";

import { bindFictionalDatabaseScope } from "./support/fictional-database-scope";

bindFictionalDatabaseScope("active063");

describe("[EMO-ACTIVE-107] fictional three-party memory lock queue", () => {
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
      for (const suffix of ["queue"]) {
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
  it("characterizes the actual PostgreSQL wait queue around shared locks", async () => {
    const namespace = `${baseNamespace}-queue`;
    const { harness, learning, memory } = await createActive107MemoryFixture(
      first,
      second,
      namespace,
    );
    const companion = createPrivateConversationService({
      database: first.database,
      fixtureNamespace: namespace,
      privateLifecycleEnabled: true,
      cursorSecret: "active107-lock-queue-fictional-secret-00000000000",
    });
    const thread = await companion.getOrCreateDailyThread(harness.maya.id);
    const living = await first.pool.connect();
    const reflection = await first.pool.connect();
    let writer: Promise<unknown> | undefined;
    let livingWait: Promise<string> | undefined;
    let reflectionWait: Promise<string> | undefined;
    let writerOutcome: Promise<string> | undefined;
    const outcome = (operation: Promise<unknown>) =>
      operation.then(
        () => "ok",
        (error: unknown) =>
          error && typeof error === "object" && "code" in error
            ? String(error.code)
            : "error",
      );
    const blockers = async (pid: number) =>
      (
        await first.pool.query<{ blockers: number[] }>(
          "SELECT pg_blocking_pids($1) AS blockers",
          [pid],
        )
      ).rows[0]?.blockers ?? [];
    const waitFor = async (predicate: () => Promise<boolean>) => {
      for (let attempt = 0; attempt < 200; attempt++) {
        if (await predicate()) return true;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      return false;
    };
    try {
      await living.query("BEGIN");
      await living.query("SET LOCAL lock_timeout = '5s'");
      const livingPid = (
        await living.query<{ pid: number }>("SELECT pg_backend_pid() AS pid")
      ).rows[0]?.pid;
      const lockedMemory = await living.query(
        "SELECT id FROM private_memory_items WHERE fixture_namespace=$1 AND id=$2 FOR SHARE",
        [namespace, memory.id],
      );
      expect(lockedMemory.rowCount).toBe(1);
      await reflection.query("BEGIN");
      await reflection.query("SET LOCAL lock_timeout = '5s'");
      const reflectionPid = (
        await reflection.query<{ pid: number }>(
          "SELECT pg_backend_pid() AS pid",
        )
      ).rows[0]?.pid;
      const lockedThread = await reflection.query(
        "SELECT id FROM private_threads WHERE fixture_namespace=$1 AND owner_user_id=$2 AND id=$3 FOR UPDATE",
        [namespace, harness.maya.id, thread.id],
      );
      expect(lockedThread.rowCount).toBe(1);
      const writerPid = (
        await second.pool.query<{ pid: number }>(
          "SELECT pg_backend_pid() AS pid",
        )
      ).rows[0]?.pid;
      if (!livingPid || !reflectionPid || !writerPid)
        throw new Error("Missing test backend PID");
      writer = learning.withdraw(harness.maya.id, harness.caseId, memory.id, {
        expectedMemoryVersion: memory.version,
        idempotencyKey: "active107-queue-withdraw",
      });
      writerOutcome = outcome(writer);
      expect(
        await waitFor(async () =>
          (await blockers(writerPid)).includes(livingPid),
        ),
      ).toBe(true);
      livingWait = outcome(
        living.query(
          "SELECT id FROM private_threads WHERE fixture_namespace=$1 AND id=$2 FOR SHARE",
          [namespace, thread.id],
        ),
      );
      expect(
        await waitFor(async () =>
          (await blockers(livingPid)).includes(reflectionPid),
        ),
      ).toBe(true);
      reflectionWait = outcome(
        reflection.query(
          "SELECT id FROM private_memory_items WHERE fixture_namespace=$1 AND id=$2 FOR SHARE",
          [namespace, memory.id],
        ),
      );
      const observation = await Promise.race([
        reflectionWait,
        livingWait,
        writerOutcome,
        new Promise<string>((resolve) =>
          setTimeout(() => resolve("still_waiting"), 3000),
        ),
      ]);
      const queue = {
        observation,
        reflectionBlockers: await blockers(reflectionPid),
        livingBlockers: await blockers(livingPid),
        writerBlockers: await blockers(writerPid),
      };
      console.log(
        "fictional_three_party_memory_lock_queue",
        JSON.stringify(queue),
      );
      expect(observation).toBe("ok");
      expect(await reflectionWait).toBe("ok");
      expect(queue.livingBlockers).toContain(reflectionPid);
      expect(queue.writerBlockers).toContain(livingPid);
    } finally {
      await reflection.query("ROLLBACK").catch(() => undefined);
      await living.query("ROLLBACK").catch(() => undefined);
      reflection.release();
      living.release();
      if (writerOutcome) await writerOutcome;
      if (livingWait) await livingWait;
      if (reflectionWait) await reflectionWait;
    }
  }, 30000);
});
