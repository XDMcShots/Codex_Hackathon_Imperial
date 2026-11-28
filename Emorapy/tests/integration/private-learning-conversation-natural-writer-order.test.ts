import { createHash, randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { validOutputFor } from "@/server/ai/fake/valid-output-fixtures";
import { createPrivateConversationService } from "@/server/domain/private/private-conversation-service";
import { reauthorizePrivateConversationMemoryUsing } from "@/server/domain/memory/private-conversation-memory-compiler";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { attestTestDatabaseTarget } from "../../scripts/database/postgresql-major-attestation";
import { parseTestDatabaseEnvironment } from "@/server/config/database-environment";
import {
  createDatabaseConnection,
  type DatabaseConnection,
} from "@/server/data/database";
import { createActive107MemoryFixture } from "./support/active107-private-memory-fixture";

import {
  bindFictionalDatabaseScope,
  CURRENT_TEST_MIGRATION_COUNT,
  CURRENT_TEST_NAMESPACE_TABLE_COUNT,
} from "./support/fictional-database-scope";

bindFictionalDatabaseScope("active063-learning112-writer");

const namespace = process.env.DEMO_FIXTURE_NAMESPACE ?? "";
const environment = parseTestDatabaseEnvironment(process.env);
let first: DatabaseConnection;
let second: DatabaseConnection;

describe("[ACTIVE-112] natural writer and Conversation finalizer ordering", () => {
  beforeAll(async () => {
    const endpoint = new URL(environment.DATABASE_URL);
    if (
      process.env.APP_ENV !== "test" ||
      process.env.MODEL_PROVIDER !== "fake" ||
      !/^active063-learning112-writer-[a-z0-9-]+$/.test(namespace) ||
      process.env.ACTIVE063_TEST_NAMESPACE !== namespace ||
      endpoint.hostname !== "127.0.0.1" ||
      endpoint.pathname !== "/emorapy_test" ||
      endpoint.search ||
      endpoint.hash
    ) {
      throw new Error("Unexpected fictional target");
    }
    await attestTestDatabaseTarget(environment.DATABASE_URL);
    first = createDatabaseConnection(environment);
    second = createDatabaseConnection(environment);
    const identity = await first.pool.query<{
      database_name: string;
      system_identifier: string;
    }>(
      "SELECT current_database() AS database_name, system_identifier::text FROM pg_control_system()",
    );
    if (
      identity.rows[0]?.database_name !== "emorapy_test" ||
      identity.rows[0]?.system_identifier !==
        process.env.ACTIVE063_TEST_SYSTEM_ID
    )
      throw new Error("Database identity mismatch");
    const entries = (
      JSON.parse(readFileSync("drizzle/meta/_journal.json", "utf8")) as {
        entries: Array<{ tag: string; when: number }>;
      }
    ).entries;
    const journal = await first.pool.query<{
      hash: string;
      created_at: string;
    }>("SELECT hash, created_at FROM drizzle.__drizzle_migrations ORDER BY id");
    const approved = new Map([
      [
        "0132_active063_reflection_claim",
        "c1bc6568075b9ea053b639a3ec1016b6a8907a2d223fde8a33fe603a3188d934",
      ],
      [
        "0133_active063_budget_denial_proof",
        "dee860ce9550dbcddf1b5debf2477fe11674cfdbcdcfce1b03bb485d47fecf0e",
      ],
      [
        "0134_shared_public_qualification_successor",
        "26e5666b13fe71b899ad7accc4219d3078d171f2307250650e68668665d4ae07",
      ],
    ]);
    if (
      entries.length !== CURRENT_TEST_MIGRATION_COUNT ||
      journal.rows.length !== entries.length ||
      [...approved.keys()].some(
        (tag) => !entries.some((entry) => entry.tag === tag),
      ) ||
      entries.some((entry, index) => {
        const hash = createHash("sha256")
          .update(readFileSync(`drizzle/${entry.tag}.sql`))
          .digest("hex");
        return (
          (approved.has(entry.tag) && approved.get(entry.tag) !== hash) ||
          journal.rows[index]?.hash !== hash ||
          Number(journal.rows[index]?.created_at) !== entry.when
        );
      })
    )
      throw new Error("Migration journal mismatch");
    const tables = await first.pool.query<{ table_name: string }>(
      "SELECT table_name FROM information_schema.columns WHERE table_schema='public' AND column_name='fixture_namespace'",
    );
    if (tables.rows.length !== CURRENT_TEST_NAMESPACE_TABLE_COUNT)
      throw new Error("Unexpected namespace table count");
    for (const table of tables.rows) {
      const name = table.table_name.replaceAll('"', '""');
      const result = await first.pool.query(
        `SELECT EXISTS (SELECT 1 FROM public."${name}" WHERE fixture_namespace=$1) AS present`,
        [namespace],
      );
      if (result.rows[0]?.present) throw new Error("Namespace already used");
    }
  }, 30000);
  afterAll(async () => {
    await first?.close();
    await second?.close();
  });
  it("serializes natural authority reduction and publication", async () => {
    const mode = process.env.ACTIVE112_WRITER_MODE ?? "withdraw-first";
    if (
      ![
        "withdraw-first",
        "withdraw-last",
        "outcome-first",
        "outcome-last",
      ].includes(mode ?? "")
    )
      throw new Error("Unexpected writer mode");
    const fixture = await createActive107MemoryFixture(
      first,
      second,
      namespace,
    );
    const { harness, memory, learning, outcomes, submitted } = fixture;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let entered!: (pid: number) => void;
    const reached = new Promise<number>((resolve) => {
      entered = resolve;
    });
    const writerFirst = mode!.endsWith("first");
    const companion = createPrivateConversationService({
      database: first.database,
      fixtureNamespace: namespace,
      privateLifecycleEnabled: true,
      cursorSecret: "active112-writer-cursor-secret-00000000000000",
      modelAdapterFactory: () => ({
        invoke: async (request) => {
          if (writerFirst) {
            entered(0);
            await gate;
          }
          return {
            kind: "completed",
            output: validOutputFor(request),
            returnedModel: "fake/model",
            latencyMs: 1,
          };
        },
      }),
      privateMemoryReauthorizer: async (...args) => {
        const result = await reauthorizePrivateConversationMemoryUsing(...args);
        if (!writerFirst && args[0] !== first.database) {
          const pidResult = await args[0].execute(
            sql`select pg_backend_pid() as pid`,
          );
          entered(Number(pidResult.rows[0]?.pid));
          await gate;
        }
        return result;
      },
    });
    const thread = await companion.getOrCreateDailyThread(harness.maya.id);
    const human = await companion.appendHumanMessage(
      harness.maya.id,
      thread.id,
      {
        text: "Fictional writer ordering source",
        clientMessageId: `active112-writer-${randomUUID()}`,
        expectedThreadVersion: thread.version,
      },
    );
    const running = companion.runPrivateConversation(
      harness.maya.id,
      thread.id,
      human.messageId,
      "success",
      `active112-writer-${randomUUID()}`,
    );
    const writer = () =>
      mode!.startsWith("withdraw")
        ? learning.withdraw(harness.maya.id, harness.caseId, memory.id, {
            expectedMemoryVersion: memory.version,
            idempotencyKey: `active112-withdraw-${randomUUID()}`,
          })
        : outcomes.write(harness.maya.id, harness.caseId, {
            action: "save",
            expectedOutcomeVersion: submitted.outcome.version,
            expectedPromptSchemaVersion: "private_outcome_v1",
            answers: submitted.outcome.answers!,
            idempotencyKey: `active112-outcome-${randomUUID()}`,
          });
    try {
      const pid = await Promise.race([
        reached,
        running.then(() => -1),
        new Promise<number>((resolve) => setTimeout(() => resolve(-1), 5000)),
      ]);
      expect(pid).toBeGreaterThanOrEqual(0);
      let writeResult;
      if (writerFirst) {
        writeResult = await writer();
        release();
      } else {
        const pendingWriter = writer();
        let blocked = false;
        for (let i = 0; i < 150; i++) {
          const rows = await first.pool.query<{ query: string }>(
            "select query from pg_stat_activity where $1=any(pg_blocking_pids(pid))",
            [pid],
          );
          if (
            rows.rows.some((row) => row.query.includes("private_memory_items"))
          ) {
            blocked = true;
            break;
          }
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
        expect(blocked).toBe(true);
        release();
        writeResult = await pendingWriter;
      }
      expect(writeResult).toBeDefined();
      const result = await running;
      const run = await first.pool.query<{ status: string }>(
        "select status from private_model_runs where fixture_namespace=$1 and id=$2",
        [namespace, result.runId],
      );
      const reply = await first.pool.query(
        "select id from private_messages where fixture_namespace=$1 and model_run_id=$2 and author_type='private_ai'",
        [namespace, result.runId],
      );
      expect(run.rows[0]?.status).toBe(writerFirst ? "withheld" : "validated");
      expect(reply.rowCount).toBe(writerFirst ? 0 : 1);
      const current = await first.pool.query<{ current_status: string }>(
        "select current_status from private_memory_items where fixture_namespace=$1 and id=$2",
        [namespace, memory.id],
      );
      expect(current.rows[0]?.current_status).toBe(
        mode!.startsWith("withdraw") ? "withdrawn" : "invalidated",
      );
      console.log(
        JSON.stringify({
          mode,
          run: run.rows[0]?.status,
          replyCount: reply.rowCount,
          memory: current.rows[0]?.current_status,
          blockedObserved: !writerFirst,
        }),
      );
    } finally {
      release();
      await running.catch(() => undefined);
    }
  }, 30000);
});
