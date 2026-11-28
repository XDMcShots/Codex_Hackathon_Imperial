import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";

import { and, eq } from "drizzle-orm";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createConfiguredOpenAIModelAdapter } from "@/server/ai/openai/openai-model-adapter";
import type { RuntimeBudgetEnvironment } from "@/server/config/runtime-budget-environment";
import { parseDatabaseEnvironment } from "@/server/config/database-environment";
import { parseOpenAIEnvironment } from "@/server/config/openai-environment";
import {
  createDatabaseConnection,
  type DatabaseConnection,
} from "@/server/data/database";
import {
  modelExecutionReceipts,
  runtimeEventStreamLeases,
  runtimeModelBudgetCounters,
  runtimeModelBudgetDecisions,
} from "@/server/data/schema";
import { admitAuthenticatedApiRequest } from "@/server/runtime-budget/api-admission";
import { createEventStreamLeaseService } from "@/server/runtime-budget/event-stream-leases";
import { createModelBudgetRepository } from "@/server/runtime-budget/model-budget-repository";
import { ApplicationError } from "@/shared/contracts/application-error";
import { createDatabaseModelExecutionReceiptWriter } from "@/server/runtime/model-execution-repository";
import { createConfiguredModelAdapterFactory } from "@/server/runtime/model-runtime";
import {
  createBudgetedModelAdapter,
  ModelInvocationAlreadyReservedError,
} from "@/server/runtime-budget/budgeted-model-adapter";
import { modelTaskRequestFixture } from "../fixtures/model-task-request";

const migrationsFolder = fileURLToPath(
  new URL("../../drizzle", import.meta.url),
);
const hashSecret = "synthetic-runtime-budget-secret-32-characters";

function activeEnvironment(
  suffix: string,
): Extract<RuntimeBudgetEnvironment, { profileId: "standalone_alpha_v1" }> {
  return {
    profileId: "standalone_alpha_v1",
    environmentName: `test-${suffix}-${randomUUID()}`,
    hashSecret,
  };
}

describe("distributed runtime budgets", () => {
  let connection: DatabaseConnection;
  const databaseEnvironment = parseDatabaseEnvironment(process.env);

  beforeAll(async () => {
    connection = createDatabaseConnection(databaseEnvironment);
    await migrate(connection.database, { migrationsFolder });
  });

  afterAll(async () => {
    await connection.close();
  });

  it("allows public-launch spend beyond the alpha ceiling while keeping request limits", async () => {
    const environment = {
      ...activeEnvironment("public-launch"),
      profileId: "public_launch_v1" as const,
    };
    const budget = createModelBudgetRepository({
      database: connection.database,
      environment,
    });
    const operationId = randomUUID();
    await expect(
      budget.reserve({
        operationId,
        attemptNumber: 1,
        principalScope: "public-owner",
        reservedNanoUsd: 6_000_000_000,
      }),
    ).resolves.toEqual({ status: "reserved" });
    await budget.settle({
      operationId,
      attemptNumber: 1,
      actualNanoUsd: 6_000_000_000,
    });
    for (let attempt = 1; attempt < 20; attempt += 1) {
      await expect(
        budget.reserve({
          operationId: randomUUID(),
          attemptNumber: 1,
          principalScope: "public-owner",
          reservedNanoUsd: 1,
        }),
      ).resolves.toEqual({ status: "reserved" });
    }
    await expect(
      budget.reserve({
        operationId: randomUUID(),
        attemptNumber: 1,
        principalScope: "public-owner",
        reservedNanoUsd: 1,
      }),
    ).resolves.toEqual({ status: "denied" });
  });

  it("serializes actor API burst admission and refills without process memory", async () => {
    const environment = activeEnvironment("api-actor");
    let now = new Date("2026-07-26T12:00:00.000Z");
    const attempts = await Promise.allSettled(
      Array.from({ length: 40 }, () =>
        admitAuthenticatedApiRequest({
          database: connection.database,
          environment,
          actorId: "synthetic-actor-a",
          now: () => now,
        }),
      ),
    );

    expect(
      attempts.filter((attempt) => attempt.status === "fulfilled"),
    ).toHaveLength(30);
    const denials = attempts.filter(
      (attempt): attempt is PromiseRejectedResult =>
        attempt.status === "rejected",
    );
    expect(denials).toHaveLength(10);
    expect(
      denials.every(
        ({ reason }) =>
          reason instanceof ApplicationError && reason.code === "rate_limited",
      ),
    ).toBe(true);

    now = new Date("2026-07-26T12:00:00.500Z");
    await expect(
      admitAuthenticatedApiRequest({
        database: connection.database,
        environment,
        actorId: "synthetic-actor-a",
        now: () => now,
      }),
    ).resolves.toBeUndefined();
  });

  it("enforces the environment API burst across distinct actors", async () => {
    const environment = activeEnvironment("api-environment");
    const now = new Date("2026-07-26T12:00:00.000Z");
    for (let actor = 0; actor < 4; actor += 1) {
      for (let request = 0; request < 30; request += 1) {
        await admitAuthenticatedApiRequest({
          database: connection.database,
          environment,
          actorId: `synthetic-actor-${actor}`,
          now: () => now,
        });
      }
    }

    await expect(
      admitAuthenticatedApiRequest({
        database: connection.database,
        environment,
        actorId: "synthetic-actor-fifth",
        now: () => now,
      }),
    ).rejects.toMatchObject({ code: "rate_limited" });
  });

  it("serializes event stream acquisition at the per-actor limit and releases capacity", async () => {
    const environment = activeEnvironment("stream-actor");
    const service = createEventStreamLeaseService({
      database: connection.database,
      environment,
      now: () => new Date("2026-07-26T12:00:00.000Z"),
    });
    const attempts = await Promise.allSettled(
      Array.from({ length: 3 }, () =>
        service.acquire({
          actorId: "synthetic-stream-actor",
          roomId: "synthetic-stream-room",
        }),
      ),
    );
    const leases = attempts.flatMap((attempt) =>
      attempt.status === "fulfilled" ? [attempt.value] : [],
    );
    const denials = attempts.filter(
      (attempt): attempt is PromiseRejectedResult =>
        attempt.status === "rejected",
    );

    expect(leases).toHaveLength(2);
    expect(denials).toHaveLength(1);
    expect(denials[0]?.reason).toMatchObject({ code: "rate_limited" });

    await Promise.all([leases[0]!.release(), leases[0]!.release()]);
    const replacement = await service.acquire({
      actorId: "synthetic-stream-actor",
      roomId: "synthetic-stream-room",
    });
    await Promise.all([
      replacement.release(),
      ...leases.slice(1).map((lease) => lease.release()),
    ]);
  });

  it("enforces the per-Room event stream limit across distinct actors", async () => {
    const environment = activeEnvironment("stream-room");
    const service = createEventStreamLeaseService({
      database: connection.database,
      environment,
      now: () => new Date("2026-07-26T12:00:00.000Z"),
    });
    const attempts = await Promise.allSettled(
      Array.from({ length: 5 }, (_, actor) =>
        service.acquire({
          actorId: `synthetic-stream-actor-${actor}`,
          roomId: "synthetic-shared-stream-room",
        }),
      ),
    );
    const leases = attempts.flatMap((attempt) =>
      attempt.status === "fulfilled" ? [attempt.value] : [],
    );
    const denials = attempts.filter(
      (attempt): attempt is PromiseRejectedResult =>
        attempt.status === "rejected",
    );

    expect(leases).toHaveLength(4);
    expect(denials).toHaveLength(1);
    expect(denials[0]?.reason).toMatchObject({ code: "rate_limited" });
    await Promise.all(leases.map((lease) => lease.release()));
  });

  it("renews live event stream leases, expires stale leases, and stores only hashes", async () => {
    const environment = activeEnvironment("stream-lifecycle");
    let now = new Date("2026-07-26T12:00:00.000Z");
    const actorId = "private-stream-actor-must-not-be-stored";
    const roomId = "private-stream-room-must-not-be-stored";
    const service = createEventStreamLeaseService({
      database: connection.database,
      environment,
      now: () => now,
    });
    const lease = await service.acquire({ actorId, roomId });

    now = new Date("2026-07-26T12:00:10.000Z");
    await expect(lease.renew()).resolves.toBe(true);

    const [stored] = await connection.database
      .select()
      .from(runtimeEventStreamLeases)
      .where(
        eq(
          runtimeEventStreamLeases.environmentName,
          environment.environmentName,
        ),
      );
    expect(stored?.actorScopeHash).toMatch(/^[a-f0-9]{64}$/);
    expect(stored?.roomScopeHash).toMatch(/^[a-f0-9]{64}$/);
    expect(JSON.stringify(stored)).not.toContain(actorId);
    expect(JSON.stringify(stored)).not.toContain(roomId);

    now = new Date("2026-07-26T12:00:56.000Z");
    await expect(lease.renew()).resolves.toBe(false);
    const replacement = await service.acquire({ actorId, roomId });
    await replacement.release();
  });

  it("reserves each model attempt once and denies the scope-hour overflow", async () => {
    const environment = activeEnvironment("model-scope");
    const repository = createModelBudgetRepository({
      database: connection.database,
      environment,
      now: () => new Date("2026-07-26T12:00:00.000Z"),
    });
    const operationIds = Array.from({ length: 21 }, () => randomUUID());
    const results = await Promise.all(
      operationIds.map((operationId) =>
        repository.reserve({
          operationId,
          attemptNumber: 1,
          principalScope: "owner:synthetic-private-principal",
          reservedNanoUsd: 1_000_000,
        }),
      ),
    );

    expect(
      results.filter((result) => result.status === "reserved"),
    ).toHaveLength(20);
    expect(results.filter((result) => result.status === "denied")).toHaveLength(
      1,
    );
    await expect(
      repository.reserve({
        operationId: operationIds[0]!,
        attemptNumber: 1,
        principalScope: "owner:synthetic-private-principal",
        reservedNanoUsd: 1_000_000,
      }),
    ).resolves.toEqual({ status: "duplicate" });
  });

  it("uses a caller transaction for model reservation and rollback", async () => {
    const environment = activeEnvironment("model-caller-transaction");
    const repository = createModelBudgetRepository({
      database: connection.database,
      environment,
    });
    const rolledBack = {
      operationId: randomUUID(),
      attemptNumber: 1,
      principalScope: "owner:synthetic-caller-transaction-principal",
      reservedNanoUsd: 100,
    };

    await expect(
      connection.database.transaction(async (transaction) => {
        await expect(
          repository.reserveWithin(transaction, rolledBack),
        ).resolves.toEqual({ status: "reserved" });
        throw new Error("synthetic-outer-transaction-rollback");
      }),
    ).rejects.toThrow("synthetic-outer-transaction-rollback");

    const rolledBackDecisions = await connection.database
      .select()
      .from(runtimeModelBudgetDecisions)
      .where(
        eq(
          runtimeModelBudgetDecisions.environmentName,
          environment.environmentName,
        ),
      );
    const rolledBackCounters = await connection.database
      .select()
      .from(runtimeModelBudgetCounters)
      .where(
        eq(
          runtimeModelBudgetCounters.environmentName,
          environment.environmentName,
        ),
      );
    expect(rolledBackDecisions).toEqual([]);
    expect(rolledBackCounters).toEqual([]);

    const committed = { ...rolledBack, operationId: randomUUID() };
    await expect(
      connection.database.transaction((transaction) =>
        repository.reserveWithin(transaction, committed),
      ),
    ).resolves.toEqual({ status: "reserved" });

    const [decision] = await connection.database
      .select({
        operationId: runtimeModelBudgetDecisions.operationId,
        attemptNumber: runtimeModelBudgetDecisions.attemptNumber,
        state: runtimeModelBudgetDecisions.state,
        reservedNanoUsd: runtimeModelBudgetDecisions.reservedNanoUsd,
      })
      .from(runtimeModelBudgetDecisions)
      .where(
        eq(runtimeModelBudgetDecisions.operationId, committed.operationId),
      );
    expect(decision).toMatchObject({
      operationId: committed.operationId,
      attemptNumber: committed.attemptNumber,
      state: "reserved",
      reservedNanoUsd: committed.reservedNanoUsd,
    });
  });

  it("settles completed usage while retaining only content-free hashes", async () => {
    const environment = activeEnvironment("model-settlement");
    const operationId = randomUUID();
    const repository = createModelBudgetRepository({
      database: connection.database,
      environment,
      now: () => new Date("2026-07-26T12:00:00.000Z"),
    });
    await expect(
      repository.reserve({
        operationId,
        attemptNumber: 1,
        principalScope: "case:private-value-must-not-be-stored",
        reservedNanoUsd: 1_000_000_000,
      }),
    ).resolves.toEqual({ status: "reserved" });
    await repository.settle({
      operationId,
      attemptNumber: 1,
      actualNanoUsd: 5_725_000,
    });

    const [decision] = await connection.database
      .select()
      .from(runtimeModelBudgetDecisions)
      .where(eq(runtimeModelBudgetDecisions.operationId, operationId));
    expect(decision).toMatchObject({
      state: "settled",
      reservedNanoUsd: 1_000_000_000,
      settledNanoUsd: 5_725_000,
    });
    expect(decision?.scopeHash).toMatch(/^[a-f0-9]{64}$/);
    expect(JSON.stringify(decision)).not.toContain(
      "private-value-must-not-be-stored",
    );

    const [spend] = await connection.database
      .select({ usedUnits: runtimeModelBudgetCounters.usedUnits })
      .from(runtimeModelBudgetCounters)
      .where(
        and(
          eq(
            runtimeModelBudgetCounters.environmentName,
            environment.environmentName,
          ),
          eq(runtimeModelBudgetCounters.boundary, "environment_spend_day"),
        ),
      );
    expect(spend?.usedUnits).toBe(5_725_000);
  });

  it("retains the full reservation when reported usage exceeds it", async () => {
    const environment = activeEnvironment("model-upward-settlement");
    const operationId = randomUUID();
    const repository = createModelBudgetRepository({
      database: connection.database,
      environment,
      now: () => new Date("2026-07-26T12:00:00.000Z"),
    });
    await expect(
      repository.reserve({
        operationId,
        attemptNumber: 1,
        principalScope: "owner:synthetic-principal",
        reservedNanoUsd: 1_000_000,
      }),
    ).resolves.toEqual({ status: "reserved" });

    await expect(
      repository.settle({
        operationId,
        attemptNumber: 1,
        actualNanoUsd: 1_000_001,
      }),
    ).rejects.toThrow(
      "Runtime model settlement cannot exceed its reservation.",
    );

    const [decision] = await connection.database
      .select()
      .from(runtimeModelBudgetDecisions)
      .where(eq(runtimeModelBudgetDecisions.operationId, operationId));
    expect(decision).toMatchObject({
      state: "reserved",
      reservedNanoUsd: 1_000_000,
      settledNanoUsd: null,
    });
  });

  it("fails closed before spend would exceed the daily environment cap", async () => {
    const environment = activeEnvironment("model-spend");
    const repository = createModelBudgetRepository({
      database: connection.database,
      environment,
      now: () => new Date("2026-07-26T12:00:00.000Z"),
    });
    await expect(
      repository.reserve({
        operationId: randomUUID(),
        attemptNumber: 1,
        principalScope: "owner:synthetic-a",
        reservedNanoUsd: 5_000_000_000,
      }),
    ).resolves.toEqual({ status: "reserved" });
    await expect(
      repository.reserve({
        operationId: randomUUID(),
        attemptNumber: 1,
        principalScope: "owner:synthetic-b",
        reservedNanoUsd: 1,
      }),
    ).resolves.toEqual({ status: "denied" });
  });

  it.each(["AI-PRI-CONVERSE-001", "AI-SHR-CONVERSE-001"] as const)(
    "[EMO-CTX-007] retains the registered %s reservation after synthetic incomplete output",
    async (taskId) => {
      const environment = activeEnvironment("ctx007-incomplete");
      const operationId = randomUUID();
      const principalScope =
        taskId === "AI-PRI-CONVERSE-001"
          ? "owner:fictional-ctx007-private"
          : "case:fictional-ctx007-shared";
      const request = {
        ...modelTaskRequestFixture(taskId, { principalScope }),
        operationId,
      };
      const readDecisions = () =>
        connection.database
          .select()
          .from(runtimeModelBudgetDecisions)
          .where(
            and(
              eq(
                runtimeModelBudgetDecisions.environmentName,
                environment.environmentName,
              ),
              eq(runtimeModelBudgetDecisions.operationId, operationId),
            ),
          );
      const readSpend = () =>
        connection.database
          .select({ usedUnits: runtimeModelBudgetCounters.usedUnits })
          .from(runtimeModelBudgetCounters)
          .where(
            and(
              eq(
                runtimeModelBudgetCounters.environmentName,
                environment.environmentName,
              ),
              eq(runtimeModelBudgetCounters.boundary, "environment_spend_day"),
            ),
          );
      let handoffs = 0;
      const adapter = createBudgetedModelAdapter({
        database: connection.database,
        environment,
        now: () => new Date("2026-07-26T12:00:00.000Z"),
        // The fixed size is synthetic, not a measured provider wire request.
        serializedRequestBytes: (received, invocation) => {
          expect(received.operationId).toBe(operationId);
          expect(invocation).toEqual({
            attemptNumber: 1,
            maxOutputTokens: 800,
          });
          return 4_096;
        },
        adapter: {
          invoke: async (received, _signal, invocation) => {
            handoffs += 1;
            expect(received.taskId).toBe(taskId);
            expect(invocation).toEqual({
              attemptNumber: 1,
              maxOutputTokens: 800,
            });
            return { kind: "incomplete", reasonCode: "max_output_tokens" };
          },
        },
      });

      await expect(
        adapter.invoke(request, new AbortController().signal),
      ).resolves.toEqual({
        kind: "incomplete",
        reasonCode: "max_output_tokens",
      });
      expect(handoffs).toBe(1);

      // The frozen synthetic profile prices 4,096 bytes at 6,250 nanoUSD and
      // reserves 800 output tokens at 30,000 nanoUSD each; this is not actual cost.
      const expectedReservation = 4_096 * 6_250 + 800 * 30_000;
      const decisions = await readDecisions();
      expect(decisions).toHaveLength(1);
      expect(decisions[0]).toMatchObject({
        profileVersion: "standalone_alpha_v1",
        attemptNumber: 1,
        state: "reserved",
        reservedNanoUsd: expectedReservation,
        settledNanoUsd: null,
        settledAt: null,
      });
      expect(JSON.stringify(decisions[0])).not.toContain(principalScope);

      const spend = await readSpend();
      expect(spend).toEqual([{ usedUnits: expectedReservation }]);

      await expect(
        adapter.invoke(request, new AbortController().signal),
      ).rejects.toBeInstanceOf(ModelInvocationAlreadyReservedError);
      expect(handoffs).toBe(1);
      expect(await readDecisions()).toEqual(decisions);
      expect(await readSpend()).toEqual(spend);
    },
  );

  it("[EMO-CTX-007] reserves the UTF-8 wire body and registered output for a fictional Private request", async () => {
    const budgetEnvironment = activeEnvironment("ctx007-private-wire");
    const operationId = randomUUID();
    const source = {
      MODEL_PROVIDER: "openai",
      OPENAI_API_KEY: "synthetic-test-key",
      OPENAI_CREDENTIAL_PROFILE_KEY: "openai_primary_v1",
      OPENAI_ATTESTED_ORGANIZATION: "org_synthetic",
      OPENAI_ATTESTED_PROJECT: "proj_synthetic",
      OPENAI_SAFETY_IDENTIFIER_SECRET:
        "synthetic-safety-identifier-secret-32-characters",
      OPENAI_MODEL_PRIVATE: "gpt-5.6-luna",
      OPENAI_MODEL_SHARED: "gpt-5.6-sol",
      OPENAI_REASONING_EFFORT: "high",
      OPENAI_STORE: "false",
      MODEL_TIMEOUT_MS: "30000",
      RUNTIME_BUDGET_PROFILE: budgetEnvironment.profileId,
      RUNTIME_BUDGET_ENVIRONMENT: budgetEnvironment.environmentName,
      RUNTIME_BUDGET_HASH_SECRET: budgetEnvironment.hashSecret,
    };
    const configuration = parseOpenAIEnvironment(source);
    const fictionalText = "Fictional text: \u00e9 \u6f22\u5b57 \ud83d\udca1.";
    const fixture = modelTaskRequestFixture("AI-PRI-CONVERSE-001", {
      principalScope: "owner:fictional-ctx007-private-wire",
    });
    const request = {
      ...fixture,
      operationId,
      content: fixture.content.map((item) => ({
        ...item,
        text: fictionalText,
      })),
    };
    let handoffs = 0;
    let requestBytes = 0;
    let observedOutputTokens: unknown;
    let capturedFictionalText = false;
    const fetch: typeof globalThis.fetch = async (input, init) => {
      handoffs += 1;
      const transportRequest = new Request(input, init);
      expect(transportRequest.url).toBe("https://api.openai.com/v1/responses");
      expect(transportRequest.method).toBe("POST");
      const bodyBytes = await transportRequest.arrayBuffer();
      requestBytes = bodyBytes.byteLength;
      const bodyText = new TextDecoder().decode(bodyBytes);
      const body = JSON.parse(bodyText) as {
        input?: unknown;
        max_output_tokens?: unknown;
      };
      observedOutputTokens = body.max_output_tokens;
      capturedFictionalText =
        typeof body.input === "string" && body.input.includes(fictionalText);
      return new Response(
        JSON.stringify({
          id: "resp_fictional_ctx007_incomplete",
          object: "response",
          created_at: 1,
          status: "incomplete",
          incomplete_details: { reason: "max_output_tokens" },
          output: [],
        }),
        {
          status: 200,
          headers: {
            "content-type": "application/json",
            "x-request-id": "req_fictional_ctx007_incomplete",
          },
        },
      );
    };
    const adapter = createConfiguredModelAdapterFactory({
      environment: source,
      database: connection.database,
      fixtureNamespace: databaseEnvironment.DEMO_FIXTURE_NAMESPACE,
      writer: createDatabaseModelExecutionReceiptWriter(connection.database),
      openAIAdapter: createConfiguredOpenAIModelAdapter({
        configuration,
        environment: source,
        fetch,
      }),
      now: () => new Date("2026-07-26T12:00:00.000Z"),
    })("success");

    await expect(
      adapter.invoke(request, new AbortController().signal),
    ).resolves.toMatchObject({
      kind: "incomplete",
      reasonCode: "max_output_tokens",
    });
    expect(handoffs).toBe(1);
    expect(requestBytes).toBeGreaterThan(0);
    expect(capturedFictionalText).toBe(true);
    expect(observedOutputTokens).toBe(800);

    const expectedReservation = requestBytes * 6_250 + 800 * 30_000;
    const decisions = await connection.database
      .select()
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
    expect(decisions).toHaveLength(1);
    expect(decisions[0]).toMatchObject({
      profileVersion: "standalone_alpha_v1",
      attemptNumber: 1,
      state: "reserved",
      reservedNanoUsd: expectedReservation,
      settledNanoUsd: null,
      settledAt: null,
    });
    const receipts = await connection.database
      .select()
      .from(modelExecutionReceipts)
      .where(eq(modelExecutionReceipts.operationId, operationId));
    expect(receipts).toHaveLength(1);
    expect(receipts[0]).toMatchObject({
      taskId: "AI-PRI-CONVERSE-001",
      resultClass: "incomplete",
      maxOutputTokens: 800,
      inputTokens: null,
      outputTokens: null,
    });
    expect(
      JSON.stringify({ decisions, receipts }).includes(fictionalText),
    ).toBe(false);

    await expect(
      adapter.invoke(request, new AbortController().signal),
    ).rejects.toBeInstanceOf(ModelInvocationAlreadyReservedError);
    expect(handoffs).toBe(1);
  });

  it("[EMO-CTX-EVAL-064] persists High receipts through budget settlement and duplicate denial", async () => {
    const environment = activeEnvironment("model-runtime");
    const operationId = randomUUID();
    const factory = createConfiguredModelAdapterFactory({
      environment: {
        MODEL_PROVIDER: "openai",
        OPENAI_API_KEY: "synthetic-test-key",
        OPENAI_CREDENTIAL_PROFILE_KEY: "openai_primary_v1",
        OPENAI_ATTESTED_ORGANIZATION: "org_synthetic",
        OPENAI_ATTESTED_PROJECT: "proj_synthetic",
        OPENAI_SAFETY_IDENTIFIER_SECRET:
          "synthetic-safety-identifier-secret-32-characters",
        OPENAI_MODEL_PRIVATE: "gpt-5.6-luna",
        OPENAI_MODEL_SHARED: "gpt-5.6-sol",
        OPENAI_REASONING_EFFORT: "high",
        OPENAI_STORE: "false",
        MODEL_TIMEOUT_MS: "30000",
        RUNTIME_BUDGET_PROFILE: environment.profileId,
        RUNTIME_BUDGET_ENVIRONMENT: environment.environmentName,
        RUNTIME_BUDGET_HASH_SECRET: environment.hashSecret,
      },
      database: connection.database,
      fixtureNamespace: databaseEnvironment.DEMO_FIXTURE_NAMESPACE,
      writer: createDatabaseModelExecutionReceiptWriter(connection.database),
      openAIAdapter: {
        invoke: async () => ({
          kind: "completed",
          output: {},
          returnedModel: "gpt-5.6-luna",
          latencyMs: 1,
          usage: {
            inputTokens: 1_000,
            cachedInputTokens: 200,
            cacheWriteTokens: 100,
            outputTokens: 50,
            reasoningTokens: 25,
            totalTokens: 1_050,
          },
        }),
      },
      now: () => new Date("2026-07-26T12:00:00.000Z"),
    });
    const adapter = factory("success");
    const request = {
      ...modelTaskRequestFixture("AI-PRI-REFLECT-001"),
      operationId,
    };

    await expect(
      adapter.invoke(request, new AbortController().signal),
    ).resolves.toMatchObject({ kind: "completed" });
    const [decision] = await connection.database
      .select()
      .from(runtimeModelBudgetDecisions)
      .where(eq(runtimeModelBudgetDecisions.operationId, operationId));
    expect(decision).toMatchObject({
      state: "settled",
      settledNanoUsd: 5_725_000,
    });

    await expect(
      adapter.invoke(request, new AbortController().signal),
    ).rejects.toBeInstanceOf(ModelInvocationAlreadyReservedError);
  });
});
