import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";

import { migrate } from "drizzle-orm/node-postgres/migrator";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import type { ModelAdapter } from "@/server/ai/adapter/model-adapter";
import { createPrivateConversationShadowComparisonObserver } from "@/server/ai/contracts/model-input-vnext-shadow-observer";
import { createFakeModelAdapter } from "@/server/ai/fake/fake-model-adapter";
import { createModelInputVNextExecutionAdmission } from "@/server/ai/pipeline/model-input-vnext-execution-admission";
import { parseDemoSessionEnvironment } from "@/server/config/demo-session-environment";
import {
  createDatabaseConnection,
  type DatabaseConnection,
} from "@/server/data/database";
import { seedFictionalPrincipals } from "@/server/data/fixtures/fictional-principals";
import {
  readPrivateConversationModelInputAuthorityUsing,
  type PrivateConversationModelInputAuthoritySnapshot,
} from "@/server/domain/private/private-conversation-model-input-authority-read-model";
import { createPrivateConversationService } from "@/server/domain/private/private-conversation-service";

const migrationsFolder = fileURLToPath(
  new URL("../../drizzle", import.meta.url),
);

describe("CTX-003A2B2 atomic Private shadow authority", () => {
  let connection: DatabaseConnection;
  const environment = parseDemoSessionEnvironment(process.env);

  beforeAll(async () => {
    connection = createDatabaseConnection(environment);
    await migrate(connection.database, { migrationsFolder });
  });

  afterAll(async () => {
    await connection.close();
  });

  async function resolvedHarness(label: string) {
    const fixtureNamespace = `ctx003a2b2-${label}-${randomUUID()}`;
    const [owner] = await seedFictionalPrincipals(
      connection.database,
      fixtureNamespace,
    );
    if (!owner) throw new Error("Expected a fictional owner.");
    const service = createPrivateConversationService({
      database: connection.database,
      fixtureNamespace,
      privateContinuityDecisionWriterEnabled: true,
    });
    const thread = await service.getOrCreateDailyThread(owner.id);
    const human = await service.appendHumanMessage(owner.id, thread.id, {
      text: "Keep this fictional trigger exact-only and atomically scoped.",
      clientMessageId: `ctx-b2-${randomUUID()}`,
      expectedThreadVersion: thread.version,
    });
    const operationResult = await connection.pool.query<{ id: string }>(
      `
        SELECT id
        FROM private_model_runs
        WHERE source_message_id = $1
          AND owner_user_id = $2
          AND thread_id = $3
          AND fixture_namespace = $4
          AND task_id = 'AI-PRI-CONVERSE-001'
          AND status = 'withheld'
          AND failure_kind = 'pending_execution'
      `,
      [human.messageId, owner.id, thread.id, fixtureNamespace],
    );
    const operationId = operationResult.rows[0]?.id;
    if (!operationId) throw new Error("Expected a pending Private operation.");
    return { fixtureNamespace, owner, service, thread, human, operationId };
  }

  async function waitForBlockedSegmentRead() {
    for (let attempt = 0; attempt < 100; attempt += 1) {
      const result = await connection.pool.query<{ blocked: boolean }>(`
        SELECT EXISTS (
          SELECT 1
          FROM pg_stat_activity
          WHERE datname = current_database()
            AND pid <> pg_backend_pid()
            AND wait_event_type = 'Lock'
            AND query ILIKE '%private_context_segments%'
        ) AS blocked
      `);
      if (result.rows[0]?.blocked) return;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    throw new Error("Composite authority reader did not reach the lock gate.");
  }

  it("[EMO-CTX-PRI-012][EMO-CTX-MODEL-INPUT-011] reads A1 and B1 from one repeatable-read snapshot during a concurrent authority reduction", async () => {
    const { fixtureNamespace, owner, thread, human, operationId } =
      await resolvedHarness("snapshot");
    const locker = await connection.pool.connect();
    let lockOpen = false;
    try {
      await locker.query("BEGIN");
      lockOpen = true;
      await locker.query(
        "LOCK TABLE private_context_segments IN ACCESS EXCLUSIVE MODE",
      );

      const snapshotPromise = readPrivateConversationModelInputAuthorityUsing(
        connection.database,
        {
          fixtureNamespace,
          ownerUserId: owner.id,
          threadId: thread.id,
          operationId,
          sourceMessageId: human.messageId,
        },
      );
      await waitForBlockedSegmentRead();

      await connection.pool.query(
        `
          UPDATE private_threads
          SET status = 'archived',
              version = version + 1,
              updated_at = now()
          WHERE id = $1
            AND owner_user_id = $2
            AND fixture_namespace = $3
        `,
        [thread.id, owner.id, fixtureNamespace],
      );
      await locker.query("COMMIT");
      lockOpen = false;

      const snapshot = await snapshotPromise;
      expect(snapshot.continuityDecision).toEqual({
        state: "resolved_exact_only",
        policyVersion: "private_continuity_exact_only.v1",
      });
      expect(snapshot.contextAuthority.thread.status).toBe("active");

      const current = await readPrivateConversationModelInputAuthorityUsing(
        connection.database,
        {
          fixtureNamespace,
          ownerUserId: owner.id,
          threadId: thread.id,
          operationId,
          sourceMessageId: human.messageId,
        },
      );
      expect(current.contextAuthority.thread.status).toBe("archived");
      expect(current.continuityDecision).toEqual({
        state: "unresolved",
        reason: "current_authority_reduced",
      });
    } finally {
      if (lockOpen) await locker.query("ROLLBACK");
      locker.release();
    }
  });

  it("[EMO-CTX-PRI-011][EMO-CTX-MODEL-INPUT-012] rejects a source-correct snapshot request that is not bound to the current operation", async () => {
    const { fixtureNamespace, owner, thread, human } =
      await resolvedHarness("operation-binding");

    await expect(
      readPrivateConversationModelInputAuthorityUsing(connection.database, {
        fixtureNamespace,
        ownerUserId: owner.id,
        threadId: thread.id,
        operationId: randomUUID(),
        sourceMessageId: human.messageId,
      }),
    ).rejects.toThrow("Private Model Input operation authority is unavailable");
  });

  it("[EMO-CTX-PRI-010][EMO-CTX-MODEL-INPUT-011..013] projects verified exact-only into v5 shadow while dispatching one unchanged legacy request", async () => {
    const fixtureNamespace = `ctx003a2b2-service-${randomUUID()}`;
    const [owner] = await seedFictionalPrincipals(
      connection.database,
      fixtureNamespace,
    );
    if (!owner) throw new Error("Expected a fictional owner.");
    const delegate = createFakeModelAdapter({ fixture: "success" });
    const invoke = vi.fn<ModelAdapter["invoke"]>((...args) =>
      delegate.invoke(...args),
    );
    const sink = vi.fn();
    const observer = createPrivateConversationShadowComparisonObserver({
      maxRetainedIdentities: 8,
      sink,
    });
    let capturedSnapshot:
      PrivateConversationModelInputAuthoritySnapshot | undefined;
    const authorityReader = vi.fn<
      typeof readPrivateConversationModelInputAuthorityUsing
    >(async (database, input) => {
      capturedSnapshot = await readPrivateConversationModelInputAuthorityUsing(
        database,
        input,
      );
      return capturedSnapshot;
    });
    const service = createPrivateConversationService({
      database: connection.database,
      fixtureNamespace,
      modelAdapterFactory: () => ({ invoke }),
      modelInputVNextExecutionAdmission:
        createModelInputVNextExecutionAdmission("shadow"),
      privateConversationModelInputAuthorityReader: authorityReader,
      privateConversationShadowObserver: observer,
      privateContinuityDecisionWriterEnabled: true,
    });
    const thread = await service.getOrCreateDailyThread(owner.id);
    const human = await service.appendHumanMessage(owner.id, thread.id, {
      text: "Use one exact legacy dispatch with a resolved fictional shadow.",
      clientMessageId: `ctx-b2-service-${randomUUID()}`,
      expectedThreadVersion: thread.version,
    });

    const completed = await service.runPrivateConversation(
      owner.id,
      thread.id,
      human.messageId,
    );

    expect(completed.latestRun?.status).toBe("validated");
    expect(authorityReader).toHaveBeenCalledTimes(1);
    expect(capturedSnapshot?.continuityDecision).toEqual({
      state: "resolved_exact_only",
      policyVersion: "private_continuity_exact_only.v1",
    });
    expect(invoke).toHaveBeenCalledTimes(1);
    const legacyRequest = invoke.mock.calls[0]?.[0];
    expect(legacyRequest).toMatchObject({
      taskId: "AI-PRI-CONVERSE-001",
      taskVersion: "3.0.0",
      operationId: completed.runId,
      principalScope: `owner:${owner.id}`,
      currentState: {
        authorityVersion: human.thread.version,
        contextStatus: "active",
        charterMode: null,
      },
    });
    expect(JSON.stringify(legacyRequest)).not.toMatch(
      /model_input_vnext|continuityEligibility|continuity_decision|exact_only/,
    );
    expect(sink).toHaveBeenCalledTimes(1);
    expect(sink.mock.calls[0]?.[0]).toMatchObject({
      comparisonClass: "equivalent",
      legacySelectedCount: 1,
      shadowSelectedCount: 1,
      shadowOmittedCount: 0,
    });
    expect(JSON.stringify(sink.mock.calls[0]?.[0])).not.toMatch(
      /private_continuity|decision_absent|current_authority_reduced|exact_only/,
    );
  });
});
