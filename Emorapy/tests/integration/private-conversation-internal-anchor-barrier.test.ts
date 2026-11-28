import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { attestTestDatabaseTarget } from "../../scripts/database/postgresql-major-attestation";
import { parseDemoSessionEnvironment } from "@/server/config/demo-session-environment";
import {
  createDatabaseConnection,
  type DatabaseConnection,
} from "@/server/data/database";
import { seedFictionalPrincipals } from "@/server/data/fixtures/fictional-principals";
import {
  privateMessages,
  privateModelRuns,
  safetyHolds,
} from "@/server/data/schema";
import { readPrivateConversationExactSourceSelectionUsing } from "@/server/domain/private/private-conversation-exact-source-authority";
import { createPrivateConversationService } from "@/server/domain/private/private-conversation-service";
import { validOutputFor } from "@/server/ai/fake/valid-output-fixtures";
import type { ModelAdapter } from "@/server/ai/adapter/model-adapter";

import { bindFictionalDatabaseScope } from "./support/fictional-database-scope";

bindFictionalDatabaseScope("active063");

describe("[ACTIVE-036] fictional internal anchor admission", () => {
  const environment = parseDemoSessionEnvironment(process.env);
  const base = environment.DEMO_FIXTURE_NAMESPACE;
  const labels = [
    "anchor",
    "safety",
    "legacy",
    "history",
    "priority-validated",
    "priority-unknown",
    "priority-claimed",
  ] as const;
  let connection: DatabaseConnection;
  let second: DatabaseConnection;
  beforeAll(async () => {
    if (
      !/^active063-[a-z0-9-]+$/.test(base) ||
      base !== process.env.ACTIVE063_TEST_NAMESPACE ||
      process.env.APP_ENV !== "test" ||
      process.env.MODEL_PROVIDER !== "fake" ||
      !/^\d+$/.test(process.env.ACTIVE063_TEST_SYSTEM_ID ?? "") ||
      !/^\d+$/.test(process.env.ACTIVE063_TEST_JOURNAL_COUNT ?? "")
    )
      throw new Error("attested fictional target required");
    await attestTestDatabaseTarget(environment.DATABASE_URL);
    connection = createDatabaseConnection(environment);
    second = createDatabaseConnection(environment);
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
        process.env.ACTIVE063_TEST_SYSTEM_ID ||
      journal.rows[0]?.count !== process.env.ACTIVE063_TEST_JOURNAL_COUNT
    )
      throw new Error("fictional target mismatch");
    const tables = await connection.pool.query<{ table_name: string }>(
      "SELECT table_name FROM information_schema.columns WHERE table_schema='public' AND column_name='fixture_namespace'",
    );
    for (const table of tables.rows)
      for (const label of labels) {
        const name = table.table_name.replaceAll('"', '""');
        const result = await connection.pool.query(
          `SELECT EXISTS (SELECT 1 FROM public."${name}" WHERE fixture_namespace=$1) AS present`,
          [`${base}-${label}`],
        );
        if (result.rows[0]?.present) throw new Error("namespace already used");
      }
  }, 30000);
  afterAll(async () => {
    await second?.close();
    await connection?.close();
  });

  async function fixture(label: (typeof labels)[number]) {
    const namespace = `${base}-${label}`;
    const [actor] = await seedFictionalPrincipals(
      connection.database,
      namespace,
    );
    if (!actor) throw new Error("missing fictional actor");
    let corruptAnchor = label !== "legacy";
    let safety = label === "safety";
    let omitCurrent = label === "legacy";
    let calls = 0;
    const adapter: ModelAdapter = {
      invoke: async (request) => {
        calls++;
        return {
          kind: "completed",
          returnedModel: "fictional/fake",
          latencyMs: 1,
          output: {
            ...validOutputFor(request),
            sourceIds: omitCurrent
              ? []
              : [request.sourceManifest.at(-1)!.sourceId],
            safetyCheckRequested: safety,
          },
        };
      },
    };
    const make = (db: DatabaseConnection) =>
      createPrivateConversationService({
        database: db.database,
        fixtureNamespace: namespace,
        cursorSecret: environment.SESSION_SIGNING_SECRET,
        modelAdapterFactory: () => adapter,
        privateConversationExactSourceReader: async (database, input) => {
          const selected =
            await readPrivateConversationExactSourceSelectionUsing(
              database,
              input,
            );
          return corruptAnchor
            ? {
                ...selected,
                currentSource: {
                  ...selected.currentSource,
                  version: selected.currentSource.version + 1,
                },
              }
            : selected;
        },
      });
    const first = make(connection),
      other = make(second);
    const thread = await first.getOrCreateDailyThread(actor.id);
    const message = await first.appendHumanMessage(actor.id, thread.id, {
      text: "Fictional source for anchor check.",
      clientMessageId: `${label}-message-001`,
      expectedThreadVersion: thread.version,
    });
    return {
      namespace,
      actor,
      thread,
      message,
      first,
      other,
      calls: () => calls,
      validAnchor: () => {
        corruptAnchor = false;
      },
      ordinary: () => {
        safety = false;
        omitCurrent = false;
      },
    };
  }

  it("denies new keys for an internal anchor failure, preserving exact replay and new source", async () => {
    const f = await fixture("anchor");
    const first = await f.first.runPrivateConversation(
      f.actor.id,
      f.thread.id,
      f.message.messageId,
      "success",
      "anchor-first-key",
    );
    const [run] = await connection.database
      .select()
      .from(privateModelRuns)
      .where(eq(privateModelRuns.id, first.runId));
    expect.soft(run).toMatchObject({
      status: "withheld",
      failureKind: "private_source_anchor_invalid",
    });
    expect(f.calls()).toBe(1);
    expect(
      await connection.database
        .select()
        .from(privateMessages)
        .where(eq(privateMessages.modelRunId, first.runId)),
    ).toHaveLength(0);
    expect.soft(first.conversationStatusRun).toMatchObject({
      retryable: false,
      failureKind: "private_source_anchor_invalid",
    });
    const replay = await f.first.runPrivateConversation(
      f.actor.id,
      f.thread.id,
      f.message.messageId,
      "success",
      "anchor-first-key",
    );
    expect(replay.idempotencyStatus).toBe("replayed");
    expect(replay.runId).toBe(first.runId);
    const attempts = await Promise.allSettled([
      f.first.runPrivateConversation(
        f.actor.id,
        f.thread.id,
        f.message.messageId,
        "success",
        "anchor-second-key",
      ),
      f.other.runPrivateConversation(
        f.actor.id,
        f.thread.id,
        f.message.messageId,
        "success",
        "anchor-third-key",
      ),
    ]);
    expect
      .soft(attempts.every((attempt) => attempt.status === "rejected"))
      .toBe(true);
    expect.soft(f.calls()).toBe(1);
    const runs = await connection.database
      .select()
      .from(privateModelRuns)
      .where(
        and(
          eq(privateModelRuns.fixtureNamespace, f.namespace),
          eq(privateModelRuns.sourceMessageId, f.message.messageId),
        ),
      );
    expect.soft(runs).toHaveLength(1);
    expect(
      await connection.database
        .select()
        .from(safetyHolds)
        .where(eq(safetyHolds.fixtureNamespace, f.namespace)),
    ).toHaveLength(0);
    f.validAnchor();
    f.ordinary();
    const current = await f.first.getThread(f.actor.id, f.thread.id);
    const next = await f.first.appendHumanMessage(f.actor.id, f.thread.id, {
      text: "A separate fictional message.",
      clientMessageId: "anchor-next-message",
      expectedThreadVersion: current.version,
    });
    const after = await f.first.runPrivateConversation(
      f.actor.id,
      f.thread.id,
      next.messageId,
      "success",
      "anchor-next-key",
    );
    const [nextRun] = await connection.database
      .select()
      .from(privateModelRuns)
      .where(eq(privateModelRuns.id, after.runId));
    expect(nextRun?.status).toBe("validated");
  }, 30000);

  it("preserves safety routing with a defective anchor", async () => {
    const f = await fixture("safety");
    const result = await f.first.runPrivateConversation(
      f.actor.id,
      f.thread.id,
      f.message.messageId,
      "success",
      "safety-first-key",
    );
    const [run] = await connection.database
      .select()
      .from(privateModelRuns)
      .where(eq(privateModelRuns.id, result.runId));
    expect(run).toMatchObject({
      status: "withheld",
      failureKind: "safety_signal",
    });
    expect(f.calls()).toBe(1);
    expect(
      await connection.database
        .select()
        .from(privateMessages)
        .where(eq(privateMessages.modelRunId, result.runId)),
    ).toHaveLength(0);
    expect(
      await connection.database
        .select()
        .from(safetyHolds)
        .where(eq(safetyHolds.fixtureNamespace, f.namespace)),
    ).toHaveLength(0);
    await expect(
      f.other.runPrivateConversation(
        f.actor.id,
        f.thread.id,
        f.message.messageId,
        "success",
        "safety-next-key",
      ),
    ).rejects.toMatchObject({ code: "invalid_transition" });
    expect(f.calls()).toBe(1);
  }, 30000);

  it("retains existing retry behavior for historical generic claim failure", async () => {
    const f = await fixture("legacy");
    const initial = await f.first.runPrivateConversation(
      f.actor.id,
      f.thread.id,
      f.message.messageId,
      "success",
      "legacy-first-key",
    );
    const [run] = await connection.database
      .select()
      .from(privateModelRuns)
      .where(eq(privateModelRuns.id, initial.runId));
    expect(run).toMatchObject({
      status: "withheld",
      failureKind: "claim_authority_violation",
    });
    f.ordinary();
    const retried = await f.other.runPrivateConversation(
      f.actor.id,
      f.thread.id,
      f.message.messageId,
      "success",
      "legacy-second-key",
    );
    const [newRun] = await connection.database
      .select()
      .from(privateModelRuns)
      .where(eq(privateModelRuns.id, retried.runId));
    expect(newRun?.status).toBe("validated");
    expect(f.calls()).toBe(2);
  }, 30000);

  it("does not label an older same-source claim retryable when an anchor failure blocks admission", async () => {
    const f = await fixture("history");
    const current = await f.first.runPrivateConversation(
      f.actor.id,
      f.thread.id,
      f.message.messageId,
      "success",
      "history-anchor-key",
    );
    const earlier = randomUUID();
    const createdAt = new Date(Date.now() - 1000);
    await connection.database.insert(privateModelRuns).values({
      id: earlier,
      threadId: f.thread.id,
      ownerUserId: f.actor.id,
      sourceMessageId: f.message.messageId,
      taskId: "AI-PRI-CONVERSE-001",
      taskVersion: "3.0.0",
      promptVersion: "p1",
      schemaVersion: "1",
      idempotencyKey: "history-claim-key",
      inputManifestHash: "a".repeat(64),
      status: "withheld",
      failureKind: "claim_authority_violation",
      createdAt,
      startedAt: createdAt,
      completedAt: createdAt,
      fixtureNamespace: f.namespace,
    });
    const page = await f.first.getRunHistoryPage(f.actor.id, f.thread.id);
    expect(page.runs.find((run) => run.id === current.runId)).toMatchObject({
      failureKind: "private_source_anchor_invalid",
      retryable: false,
    });
    expect(page.runs.find((run) => run.id === earlier)).toMatchObject({
      failureKind: "claim_authority_violation",
      retryable: false,
    });
    expect(f.calls()).toBe(1);
  }, 30000);

  it.each([
    "priority-validated",
    "priority-unknown",
    "priority-claimed",
  ] as const)(
    "preserves stronger same-source admission and readback for %s",
    async (label) => {
      const f = await fixture(label);
      if (label === "priority-validated") f.validAnchor();
      const first = await f.first.runPrivateConversation(
        f.actor.id,
        f.thread.id,
        f.message.messageId,
        "success",
        `${label}-first`,
      );
      const otherKind =
        label === "priority-validated"
          ? "private_source_anchor_invalid"
          : label === "priority-unknown"
            ? "delivery_unknown"
            : "pending_execution";
      const id = randomUUID();
      const when = new Date();
      await connection.database.insert(privateModelRuns).values({
        id,
        threadId: f.thread.id,
        ownerUserId: f.actor.id,
        sourceMessageId: f.message.messageId,
        taskId: "AI-PRI-CONVERSE-001",
        taskVersion: "3.0.0",
        promptVersion: "p1",
        schemaVersion: "1",
        idempotencyKey: `${label}-synthetic`,
        inputManifestHash: "b".repeat(64),
        status: "withheld",
        failureKind: otherKind,
        createdAt: when,
        startedAt: when,
        completedAt: otherKind === "pending_execution" ? null : when,
        fixtureNamespace: f.namespace,
      });
      const projected = await f.first.getThread(f.actor.id, f.thread.id);
      const expectedKind = label === "priority-validated" ? null : otherKind;
      expect(projected.conversationStatusRun).toMatchObject({
        failureKind: expectedKind,
        retryable: false,
      });
      if (label === "priority-validated") {
        const replay = await f.other.runPrivateConversation(
          f.actor.id,
          f.thread.id,
          f.message.messageId,
          "success",
          `${label}-new-key`,
        );
        expect(replay).toMatchObject({
          idempotencyStatus: "replayed",
          runId: first.runId,
        });
      } else {
        await expect(
          f.other.runPrivateConversation(
            f.actor.id,
            f.thread.id,
            f.message.messageId,
            "success",
            `${label}-new-key`,
          ),
        ).rejects.toMatchObject({
          code: label === "priority-unknown" ? "delivery_unknown" : "conflict",
        });
      }
      expect(f.calls()).toBe(1);
    },
    30000,
  );
});
