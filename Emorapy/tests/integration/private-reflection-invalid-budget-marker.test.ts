import { randomUUID } from "node:crypto";

import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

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
  privateReflectionKeyBindings,
} from "@/server/data/schema";
import { createPrivateConversationService } from "@/server/domain/private/private-conversation-service";

import {
  bindFictionalDatabaseScope,
  CURRENT_TEST_MIGRATION_COUNT,
} from "./support/fictional-database-scope";

bindFictionalDatabaseScope("active063");

describe("[EMO-ACTIVE-063] invalid fictional budget proof marker", () => {
  const environment = parseTestDatabaseEnvironment(process.env);
  const namespace = environment.DEMO_FIXTURE_NAMESPACE;
  let first: DatabaseConnection;
  let second: DatabaseConnection;
  let ownerId: string;

  beforeAll(async () => {
    if (
      !/^active063-[a-z0-9-]+$/.test(namespace) ||
      namespace !== process.env.ACTIVE063_TEST_NAMESPACE ||
      process.env.ACTIVE063_TEST_JOURNAL_COUNT !==
        String(CURRENT_TEST_MIGRATION_COUNT) ||
      process.env.MODEL_PROVIDER !== "fake"
    )
      throw new Error("A dedicated fictional profile is required.");
    await attestTestDatabaseTarget(environment.DATABASE_URL);
    first = createDatabaseConnection(environment);
    second = createDatabaseConnection(environment);
    const identity = await first.pool.query<{
      database_name: string;
      system_identifier: string;
      journal_count: string;
    }>(`select current_database() as database_name, system_identifier::text,
         (select count(*)::text from drizzle.__drizzle_migrations) as journal_count
       from pg_control_system()`);
    if (
      identity.rows[0]?.database_name !== "emorapy_test" ||
      identity.rows[0]?.system_identifier !==
        process.env.ACTIVE063_TEST_SYSTEM_ID ||
      identity.rows[0]?.journal_count !== String(CURRENT_TEST_MIGRATION_COUNT)
    )
      throw new Error("The dedicated fictional database did not match.");
    const principals = await seedFictionalPrincipals(first.database, namespace);
    if (!principals[0]) throw new Error("Fictional owner unavailable.");
    ownerId = principals[0].id;
  });

  afterAll(async () => {
    await Promise.all([first?.close(), second?.close()]);
  });

  it.each([
    {
      label: "marker on rate limit",
      failure: "rate_limited",
      marker: "budget_denied_before_handoff_v1",
    },
    {
      label: "budget without marker",
      failure: "model_budget_exhausted",
      marker: null,
    },
  ] as const)(
    "fails closed for $label without fake adapter dispatch",
    async ({ failure, marker }) => {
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
      const firstService = createPrivateConversationService({
        database: first.database,
        fixtureNamespace: namespace,
        privateLifecycleEnabled: true,
        cursorSecret:
          "active063-invalid-budget-marker-fictional-secret-000000000",
        modelAdapterFactory: () => adapter,
      });
      const secondService = createPrivateConversationService({
        database: second.database,
        fixtureNamespace: namespace,
        privateLifecycleEnabled: true,
        cursorSecret:
          "active063-invalid-budget-marker-fictional-secret-000000000",
        modelAdapterFactory: () => adapter,
      });
      const thread = await firstService.getOrCreateDailyThread(ownerId);
      const human = await firstService.appendHumanMessage(ownerId, thread.id, {
        text: "Fictional inconsistent budget-marker source.",
        clientMessageId: `active063-marker-source-${randomUUID()}`,
        expectedThreadVersion: thread.version,
      });
      const [message] = await first.database
        .select()
        .from(privateMessages)
        .where(
          and(
            eq(privateMessages.fixtureNamespace, namespace),
            eq(privateMessages.id, human.messageId),
          ),
        )
        .limit(1);
      if (!message || message.triggerOrdinal === null)
        throw new Error("Fictional source unavailable.");
      const clock = await first.pool.query<{ current_time: Date }>(
        "select clock_timestamp() as current_time",
      );
      const current = clock.rows[0]?.current_time;
      if (!(current instanceof Date))
        throw new Error("Database clock unavailable.");
      const runId = randomUUID();
      const initialKey = `active063-marker-original-${randomUUID()}`;
      await first.database.transaction(async (tx) => {
        await tx.insert(privateModelRuns).values({
          id: runId,
          fixtureNamespace: namespace,
          ownerUserId: ownerId,
          threadId: thread.id,
          sourceMessageId: human.messageId,
          taskId: "AI-PRI-REFLECT-001",
          taskVersion: "1.0.0",
          promptVersion: "p1",
          schemaVersion: "1",
          idempotencyKey: initialKey,
          inputManifestHash: "a".repeat(64),
          status: "withheld",
          failureKind: failure,
          completedAt: current,
          createdAt: current,
        });
        await tx.insert(privateReflectionClaims).values({
          id: runId,
          fixtureNamespace: namespace,
          ownerUserId: ownerId,
          threadId: thread.id,
          sourceMessageId: human.messageId,
          taskId: "AI-PRI-REFLECT-001",
          sourceVersion: message.version,
          futureUseVersion: message.futureModelUseVersion,
          sourceTriggerOrdinal: message.triggerOrdinal!,
          threadVersion: human.thread.version,
          contextSegmentId: message.contextSegmentId,
          continuityEpoch: message.continuityEpoch,
          contextMode: human.thread.contextMode,
          contextModeVersion: human.thread.contextModeVersion,
          startedAt: current,
          deadlineAt: new Date(current.getTime() + 60_000),
          status: "known_failure",
          finalRunId: runId,
          finalRunStatus: "withheld",
          budgetDenialProof: marker,
        });
        await tx.insert(privateReflectionKeyBindings).values({
          fixtureNamespace: namespace,
          ownerUserId: ownerId,
          threadId: thread.id,
          commandType: "private_reflection.run",
          originalKey: initialKey,
          sourceMessageId: human.messageId,
          taskId: "AI-PRI-REFLECT-001",
          claimId: runId,
        });
      });
      // The malformed rows are constructed directly; the test does not claim
      // that ordinary application traffic can create either mismatch.
      for (const key of [initialKey, `active063-marker-new-${randomUUID()}`]) {
        await expect(
          secondService.runPrivateReflection(
            ownerId,
            thread.id,
            human.messageId,
            "success",
            key,
          ),
        ).rejects.toMatchObject({ code: "conflict" });
      }
      expect(calls).toBe(0);
      const [claim] = await first.database
        .select({
          status: privateReflectionClaims.status,
          marker: privateReflectionClaims.budgetDenialProof,
        })
        .from(privateReflectionClaims)
        .where(eq(privateReflectionClaims.id, runId))
        .limit(1);
      const [run] = await first.database
        .select({
          status: privateModelRuns.status,
          failureKind: privateModelRuns.failureKind,
        })
        .from(privateModelRuns)
        .where(eq(privateModelRuns.id, runId))
        .limit(1);
      expect(claim).toMatchObject({ status: "known_failure", marker });
      expect(run).toMatchObject({ status: "withheld", failureKind: failure });
    },
    20_000,
  );
});
