import { randomUUID } from "node:crypto";

import { and, eq } from "drizzle-orm";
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
  privateReflectionClaims,
  runtimeModelBudgetDecisions,
} from "@/server/data/schema";
import { createPrivateConversationService } from "@/server/domain/private/private-conversation-service";
import {
  createBudgetedModelAdapter,
  ModelBudgetExhaustedError,
  ModelInvocationAlreadyReservedError,
} from "@/server/runtime-budget/budgeted-model-adapter";
import { createModelBudgetRepository } from "@/server/runtime-budget/model-budget-repository";

import { bindFictionalDatabaseScope } from "./support/fictional-database-scope";

bindFictionalDatabaseScope("active063");

function barrier() {
  let release = () => {};
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

function inspectOutcome<
  T extends {
    operationOutcome: {
      id: string;
      status: string;
      failureKind: string | null;
      retryable: boolean;
    };
  },
>(promise: Promise<T>) {
  return promise.then(
    (value) => ({ kind: "resolved" as const, outcome: value.operationOutcome }),
    (error: unknown) => ({
      kind: "rejected" as const,
      code:
        error && typeof error === "object" && "code" in error
          ? error.code
          : "unexpected_error",
    }),
  );
}

describe("[EMO-ACTIVE-063] Reflection budget provenance", () => {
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

  function service(adapter: ModelAdapter, createId?: () => string) {
    return createPrivateConversationService({
      database: firstConnection.database,
      fixtureNamespace: namespace,
      privateLifecycleEnabled: true,
      cursorSecret:
        "active063-fictional-budget-provenance-cursor-secret-000000",
      modelAdapterFactory: () => adapter,
      ...(createId ? { createId } : {}),
    });
  }

  async function append(
    privateService: ReturnType<typeof createPrivateConversationService>,
    text: string,
  ) {
    const thread = await privateService.getOrCreateDailyThread(actorId);
    return privateService.appendHumanMessage(actorId, thread.id, {
      text,
      clientMessageId: `active063-provenance-message-${randomUUID()}`,
      expectedThreadVersion: thread.version,
    });
  }

  it("preserves an explicit new attempt after a proven pre-handoff budget denial", async () => {
    let innerHandoffs = 0;
    let syntheticBytes = 1_000_000;
    const budgetEnvironment = {
      profileId: "standalone_alpha_v1" as const,
      environmentName: `active063-prov-${randomUUID()}`,
      hashSecret: "fictional-active063-provenance-secret-00000000000000",
    };
    const adapter = createBudgetedModelAdapter({
      database: firstConnection.database,
      environment: budgetEnvironment,
      serializedRequestBytes: () => syntheticBytes,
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
    const privateService = service(adapter);
    const source = await append(
      privateService,
      "Fictional proven budget denial.",
    );
    const originalKey = `active063-budget-first-${randomUUID()}`;
    const first = await inspectOutcome(
      privateService.runPrivateReflection(
        actorId,
        source.thread.id,
        source.messageId,
        "success",
        originalKey,
      ),
    );
    const decisionsBefore = await firstConnection.database
      .select({ state: runtimeModelBudgetDecisions.state })
      .from(runtimeModelBudgetDecisions)
      .where(
        eq(
          runtimeModelBudgetDecisions.environmentName,
          budgetEnvironment.environmentName,
        ),
      );
    expect(decisionsBefore).toEqual([{ state: "denied" }]);
    expect(innerHandoffs).toBe(0);
    const replay = await inspectOutcome(
      privateService.runPrivateReflection(
        actorId,
        source.thread.id,
        source.messageId,
        "success",
        originalKey,
      ),
    );
    expect.soft(replay).toEqual(first);
    expect.soft(innerHandoffs).toBe(0);
    const [claim] = await firstConnection.database
      .select({ proof: privateReflectionClaims.budgetDenialProof })
      .from(privateReflectionClaims)
      .where(
        and(
          eq(privateReflectionClaims.fixtureNamespace, namespace),
          eq(privateReflectionClaims.sourceMessageId, source.messageId),
        ),
      );
    expect.soft(claim?.proof).toBe("budget_denied_before_handoff_v1");
    syntheticBytes = 128;
    const retry = await inspectOutcome(
      privateService.runPrivateReflection(
        actorId,
        source.thread.id,
        source.messageId,
        "success",
        `active063-budget-retry-${randomUUID()}`,
      ),
    );
    expect.soft(first).toMatchObject({
      kind: "resolved",
      outcome: {
        status: "withheld",
        failureKind: "model_budget_exhausted",
        retryable: true,
      },
    });
    expect
      .soft(retry)
      .toMatchObject({ kind: "resolved", outcome: { status: "validated" } });
    expect.soft(innerHandoffs).toBe(1);
    const oldKeyAfterRetry = await inspectOutcome(
      privateService.runPrivateReflection(
        actorId,
        source.thread.id,
        source.messageId,
        "success",
        originalKey,
      ),
    );
    expect.soft(oldKeyAfterRetry).toMatchObject({
      kind: "resolved",
      outcome: {
        status: "withheld",
        failureKind: "model_budget_exhausted",
        retryable: false,
      },
    });
    if (first.kind === "resolved" && oldKeyAfterRetry.kind === "resolved") {
      expect.soft(oldKeyAfterRetry.outcome.id).toBe(first.outcome.id);
    }
    expect.soft(innerHandoffs).toBe(1);
  }, 20_000);

  it("holds unknown when an arbitrary fake adapter throws the same exception after handoff", async () => {
    let handoffs = 0;
    const adapter: ModelAdapter = {
      invoke: async () => {
        handoffs++;
        throw new ModelBudgetExhaustedError();
      },
    };
    const privateService = service(adapter);
    const source = await append(
      privateService,
      "Fictional ambiguous exception after handoff.",
    );
    const first = await inspectOutcome(
      privateService.runPrivateReflection(
        actorId,
        source.thread.id,
        source.messageId,
        "success",
        `active063-untrusted-first-${randomUUID()}`,
      ),
    );
    const retry = await inspectOutcome(
      privateService.runPrivateReflection(
        actorId,
        source.thread.id,
        source.messageId,
        "success",
        `active063-untrusted-retry-${randomUUID()}`,
      ),
    );
    expect(first).toMatchObject({ kind: "rejected", code: "delivery_unknown" });
    expect(retry).toMatchObject({ kind: "rejected", code: "delivery_unknown" });
    expect(handoffs).toBe(1);
  }, 20_000);

  it("holds unknown when the exact budget operation was already reserved", async () => {
    let innerHandoffs = 0;
    let duplicateObserved = false;
    const operationId = randomUUID();
    const budgetEnvironment = {
      profileId: "standalone_alpha_v1" as const,
      environmentName: `active063-duplicate-${randomUUID()}`,
      hashSecret: "fictional-active063-duplicate-secret-000000000000000",
    };
    const repository = createModelBudgetRepository({
      database: firstConnection.database,
      environment: budgetEnvironment,
    });
    expect(
      await repository.reserve({
        operationId,
        attemptNumber: 1,
        principalScope: `owner:${actorId}`,
        reservedNanoUsd: 1,
      }),
    ).toEqual({ status: "reserved" });
    const budgeted = createBudgetedModelAdapter({
      database: firstConnection.database,
      environment: budgetEnvironment,
      serializedRequestBytes: () => 128,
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
    const observedAdapter: ModelAdapter = {
      invoke: async (...args) => {
        try {
          return await budgeted.invoke(...args);
        } catch (error) {
          duplicateObserved =
            error instanceof ModelInvocationAlreadyReservedError;
          throw error;
        }
      },
    };
    const fixtureService = service(observedAdapter);
    const source = await append(
      fixtureService,
      "Fictional pre-reserved Reflection operation.",
    );
    // Fix the operation ID only on this Reflection service, after source setup.
    const privateService = service(observedAdapter, () => operationId);
    const first = await inspectOutcome(
      privateService.runPrivateReflection(
        actorId,
        source.thread.id,
        source.messageId,
        "success",
        `active063-duplicate-first-${randomUUID()}`,
      ),
    );
    const retry = await inspectOutcome(
      privateService.runPrivateReflection(
        actorId,
        source.thread.id,
        source.messageId,
        "success",
        `active063-duplicate-retry-${randomUUID()}`,
      ),
    );
    const decisions = await secondConnection.database
      .select({
        state: runtimeModelBudgetDecisions.state,
        attemptNumber: runtimeModelBudgetDecisions.attemptNumber,
      })
      .from(runtimeModelBudgetDecisions)
      .where(
        and(
          eq(
            runtimeModelBudgetDecisions.environmentName,
            budgetEnvironment.environmentName,
          ),
          eq(runtimeModelBudgetDecisions.operationId, operationId),
        ),
      );
    const [claim] = await secondConnection.database
      .select({
        status: privateReflectionClaims.status,
        finalRunId: privateReflectionClaims.finalRunId,
      })
      .from(privateReflectionClaims)
      .where(
        and(
          eq(privateReflectionClaims.fixtureNamespace, namespace),
          eq(privateReflectionClaims.id, operationId),
        ),
      );
    expect(duplicateObserved).toBe(true);
    expect(decisions).toEqual([{ state: "reserved", attemptNumber: 1 }]);
    expect(first).toMatchObject({ kind: "rejected", code: "delivery_unknown" });
    expect(retry).toMatchObject({ kind: "rejected", code: "delivery_unknown" });
    expect(claim).toMatchObject({
      status: "delivery_unknown",
      finalRunId: null,
    });
    expect(innerHandoffs).toBe(0);
  }, 20_000);

  it("does not change unknown when a genuine budget denial arrives after the provider timer", async () => {
    const reservationEntered = barrier();
    const releaseReservation = barrier();
    const reservationSettled = barrier();
    const wrapperSettled = barrier();
    let observedBudgetDenial = false;
    const realTransaction = firstConnection.database.transaction.bind(
      firstConnection.database,
    );
    const budgetDatabase = new Proxy(firstConnection.database, {
      get(target, property, receiver) {
        if (property === "transaction")
          return async (...args: Parameters<typeof realTransaction>) => {
            reservationEntered.release();
            await releaseReservation.promise;
            try {
              return await realTransaction(...args);
            } finally {
              reservationSettled.release();
            }
          };
        return Reflect.get(target, property, receiver);
      },
    });
    const budgetEnvironment = {
      profileId: "standalone_alpha_v1" as const,
      environmentName: `active063-latebudget-${randomUUID()}`,
      hashSecret: "fictional-active063-latebudget-secret-0000000000000",
    };
    let innerHandoffs = 0;
    const budgetAdapter = createBudgetedModelAdapter({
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
    const originalInvoke = budgetAdapter.invoke.bind(budgetAdapter);
    const invokeSpy = vi
      .spyOn(budgetAdapter, "invoke")
      .mockImplementation((...args) => {
        const originalPromise = originalInvoke(...args);
        void originalPromise.then(
          (result) => {
            wrapperSettled.release();
            return result;
          },
          (error: unknown) => {
            observedBudgetDenial = error instanceof ModelBudgetExhaustedError;
            wrapperSettled.release();
          },
        );
        return originalPromise;
      });
    const privateService = service(budgetAdapter);
    const source = await append(
      privateService,
      "Fictional late budget denial after timeout.",
    );
    const realSetTimeout = globalThis.setTimeout;
    let fireProviderTimer: (() => void) | undefined;
    let intercepted = 0;
    const timerSpy = vi.spyOn(globalThis, "setTimeout").mockImplementation(((
      ...args: Parameters<typeof setTimeout>
    ) => {
      if (args[1] === 30_000) {
        intercepted++;
        const callback = args[0];
        if (typeof callback !== "function")
          throw new Error("Unexpected provider timer callback.");
        fireProviderTimer = () => (callback as () => void)();
        return realSetTimeout(() => {}, 30_000);
      }
      return realSetTimeout(...args);
    }) as typeof globalThis.setTimeout);
    let running:
      ReturnType<typeof privateService.runPrivateReflection> | undefined;
    try {
      running = privateService.runPrivateReflection(
        actorId,
        source.thread.id,
        source.messageId,
        "success",
        `active063-latebudget-first-${randomUUID()}`,
      );
      const outcome = inspectOutcome(running);
      await reservationEntered.promise;
      expect(intercepted).toBe(1);
      if (!fireProviderTimer)
        throw new Error("Missing controlled provider timer.");
      fireProviderTimer();
      const first = await outcome;
      expect(first).toMatchObject({
        kind: "rejected",
        code: "delivery_unknown",
      });
      const whereClaim = and(
        eq(privateReflectionClaims.fixtureNamespace, namespace),
        eq(privateReflectionClaims.sourceMessageId, source.messageId),
      );
      const [before] = await secondConnection.database
        .select({
          status: privateReflectionClaims.status,
          finalRunId: privateReflectionClaims.finalRunId,
          proof: privateReflectionClaims.budgetDenialProof,
        })
        .from(privateReflectionClaims)
        .where(whereClaim);
      expect(before).toMatchObject({
        status: "delivery_unknown",
        finalRunId: null,
        proof: null,
      });
      releaseReservation.release();
      await reservationSettled.promise;
      await wrapperSettled.promise;
      const decisions = await firstConnection.database
        .select({ state: runtimeModelBudgetDecisions.state })
        .from(runtimeModelBudgetDecisions)
        .where(
          eq(
            runtimeModelBudgetDecisions.environmentName,
            budgetEnvironment.environmentName,
          ),
        );
      const [after] = await secondConnection.database
        .select({
          status: privateReflectionClaims.status,
          finalRunId: privateReflectionClaims.finalRunId,
          proof: privateReflectionClaims.budgetDenialProof,
        })
        .from(privateReflectionClaims)
        .where(whereClaim);
      expect(decisions).toEqual([{ state: "denied" }]);
      expect(observedBudgetDenial).toBe(true);
      expect(after).toEqual(before);
      expect(innerHandoffs).toBe(0);
      const retry = await inspectOutcome(
        privateService.runPrivateReflection(
          actorId,
          source.thread.id,
          source.messageId,
          "success",
          `active063-latebudget-retry-${randomUUID()}`,
        ),
      );
      expect(retry).toMatchObject({
        kind: "rejected",
        code: "delivery_unknown",
      });
      expect(innerHandoffs).toBe(0);
    } finally {
      releaseReservation.release();
      if (running) await Promise.allSettled([running]);
      timerSpy.mockRestore();
      invokeSpy.mockRestore();
    }
  }, 20_000);
});
