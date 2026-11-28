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
  privateModelRuns,
  privateReflectionClaims,
  runtimeModelBudgetDecisions,
} from "@/server/data/schema";
import { createPrivateConversationService } from "@/server/domain/private/private-conversation-service";
import { createBudgetedModelAdapter } from "@/server/runtime-budget/budgeted-model-adapter";
import * as budgetModule from "@/server/runtime-budget/budgeted-model-adapter";
import { privateFutureUseWithdrawalEffectPreviewVersion } from "@/shared/contracts/private-conversation";

import {
  bindFictionalDatabaseScope,
  CURRENT_TEST_MIGRATION_COUNT,
} from "./support/fictional-database-scope";

bindFictionalDatabaseScope("active063");

function barrier() {
  let release = () => {};
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

describe("[EMO-ACTIVE-063] proven fictional budget denial versus claim authority", () => {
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
    }>(
      `select current_database() as database_name, system_identifier::text,
        (select count(*)::text from drizzle.__drizzle_migrations) as journal_count from pg_control_system()`,
    );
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

  it.each(["expired", "withdrawn"] as const)(
    "does not mark a proven denial retryable after the source is %s",
    async (mode) => {
      const proofVerifier = vi.spyOn(
        budgetModule,
        "consumeModelBudgetDenialEvidence",
      );
      const entered = barrier();
      const resume = barrier();
      const realTransaction = first.database.transaction.bind(first.database);
      const budgetDatabase = new Proxy(first.database, {
        get(target, property, receiver) {
          if (property === "transaction")
            return async (...args: Parameters<typeof realTransaction>) => {
              entered.release();
              await resume.promise;
              return realTransaction(...args);
            };
          return Reflect.get(target, property, receiver);
        },
      });
      const budgetEnvironment = {
        profileId: "standalone_alpha_v1" as const,
        environmentName: `active063-proof-fence-${randomUUID()}`,
        hashSecret: "fictional-active063-proof-fence-secret-00000000000",
      };
      let innerHandoffs = 0;
      const adapter = createBudgetedModelAdapter({
        database: budgetDatabase,
        environment: budgetEnvironment,
        serializedRequestBytes: () => 1_000_000,
        adapter: {
          invoke: async (request) => {
            innerHandoffs++;
            return {
              kind: "completed",
              output: validOutputFor(request),
              returnedModel: "fake/model",
              latencyMs: 1,
            };
          },
        },
      });
      const makeService = (
        connection: DatabaseConnection,
        selected: ModelAdapter,
      ) =>
        createPrivateConversationService({
          database: connection.database,
          fixtureNamespace: namespace,
          privateLifecycleEnabled: true,
          cursorSecret: "active063-proof-fence-fictional-secret-000000000000",
          modelAdapterFactory: () => selected,
        });
      const service = makeService(first, adapter);
      const other = makeService(second, adapter);
      const thread = await service.getOrCreateDailyThread(ownerId);
      const human = await service.appendHumanMessage(ownerId, thread.id, {
        text: `Fictional proven budget denial with ${mode} authority.`,
        clientMessageId: `active063-proof-fence-message-${randomUUID()}`,
        expectedThreadVersion: thread.version,
      });
      const source = human.thread.messages.find(
        (message) => message.id === human.messageId,
      );
      if (!source) throw Error("Fictional source unavailable.");
      const running = service.runPrivateReflection(
        ownerId,
        thread.id,
        human.messageId,
        "success",
        `active063-proof-fence-${randomUUID()}`,
      );
      const outcome = running.then(
        (value) => ({ kind: "resolved" as const, value }),
        (error: unknown) => ({
          kind: "rejected" as const,
          code:
            error && typeof error === "object" && "code" in error
              ? error.code
              : "unexpected_error",
        }),
      );
      try {
        await Promise.race([
          entered.promise,
          outcome.then(() => {
            throw Error("Budget reservation settled before the barrier.");
          }),
        ]);
        if (mode === "expired") {
          // Alter only this fictional claim using DB wall clock; this is not a
          // real 60-second expiry test.
          await second.database.transaction(async (tx) => {
            await tx.execute(
              sql`select id from private_threads where id = ${thread.id} and owner_user_id = ${ownerId} and fixture_namespace = ${namespace} for update`,
            );
            const updated = await tx
              .update(privateReflectionClaims)
              .set({
                startedAt: sql`clock_timestamp() - interval '70 seconds'`,
                deadlineAt: sql`clock_timestamp() - interval '10 seconds'`,
              })
              .where(
                and(
                  eq(privateReflectionClaims.fixtureNamespace, namespace),
                  eq(privateReflectionClaims.ownerUserId, ownerId),
                  eq(privateReflectionClaims.threadId, thread.id),
                  eq(privateReflectionClaims.sourceMessageId, human.messageId),
                  eq(privateReflectionClaims.status, "started"),
                ),
              )
              .returning({ id: privateReflectionClaims.id });
            expect(updated).toHaveLength(1);
          });
        } else {
          await other.withdrawMessageFutureUse(
            ownerId,
            human.messageId,
            {
              effectPreviewVersion:
                privateFutureUseWithdrawalEffectPreviewVersion,
              expectedThreadId: thread.id,
              expectedMessageVersion: source.version,
              expectedFutureModelUseState: "eligible",
              expectedFutureModelUseVersion: source.futureModelUseVersion,
              expectedEligibilityEpoch: human.thread.eligibilityEpoch,
            },
            `active063-proof-fence-withdraw-${randomUUID()}`,
          );
        }
        resume.release();
        const result = await outcome;
        const [claim] = await second.database
          .select({
            status: privateReflectionClaims.status,
            proof: privateReflectionClaims.budgetDenialProof,
            finalRunId: privateReflectionClaims.finalRunId,
          })
          .from(privateReflectionClaims)
          .where(
            and(
              eq(privateReflectionClaims.fixtureNamespace, namespace),
              eq(privateReflectionClaims.sourceMessageId, human.messageId),
            ),
          )
          .limit(1);
        const decisions = await second.database
          .select({ state: runtimeModelBudgetDecisions.state })
          .from(runtimeModelBudgetDecisions)
          .where(
            eq(
              runtimeModelBudgetDecisions.environmentName,
              budgetEnvironment.environmentName,
            ),
          );
        expect(decisions).toEqual([{ state: "denied" }]);
        expect(
          proofVerifier.mock.results.some(
            (result) => result.type === "return" && result.value === true,
          ),
        ).toBe(true);
        expect(innerHandoffs).toBe(0);
        expect(claim?.proof).toBeNull();
        if (mode === "expired") {
          expect(result).toMatchObject({
            kind: "rejected",
            code: "delivery_unknown",
          });
          expect(claim).toMatchObject({
            status: "delivery_unknown",
            finalRunId: null,
          });
          const runs = await second.database
            .select({ id: privateModelRuns.id })
            .from(privateModelRuns)
            .where(
              and(
                eq(privateModelRuns.fixtureNamespace, namespace),
                eq(privateModelRuns.sourceMessageId, human.messageId),
                eq(privateModelRuns.taskId, "AI-PRI-REFLECT-001"),
              ),
            );
          expect(runs).toHaveLength(0);
          await expect(
            other.runPrivateReflection(
              ownerId,
              thread.id,
              human.messageId,
              "success",
              `active063-proof-expired-next-${randomUUID()}`,
            ),
          ).rejects.toMatchObject({ code: "delivery_unknown" });
        } else {
          if (result.kind === "resolved")
            expect(result.value.operationOutcome.retryable).toBe(false);
          else expect(result.code).toBe("delivery_unknown");
          await expect(
            other.runPrivateReflection(
              ownerId,
              thread.id,
              human.messageId,
              "success",
              `active063-proof-withdraw-next-${randomUUID()}`,
            ),
          ).rejects.toMatchObject({ code: "not_found" });
        }
        expect(innerHandoffs).toBe(0);
      } finally {
        resume.release();
        await Promise.allSettled([running]);
        proofVerifier.mockRestore();
      }
    },
    20_000,
  );
});
