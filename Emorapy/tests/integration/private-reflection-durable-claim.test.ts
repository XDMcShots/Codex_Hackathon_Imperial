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
  runtimeModelBudgetDecisions,
} from "@/server/data/schema";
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

async function outcomeCode<T>(promise: Promise<T>) {
  return promise.then(
    () => "resolved",
    (error: unknown) =>
      error && typeof error === "object" && "code" in error
        ? error.code
        : "unexpected_error",
  );
}

describe("[EMO-ACTIVE-063] fictional Reflection durable claim", () => {
  const environment = parseTestDatabaseEnvironment(process.env);
  const namespace = environment.DEMO_FIXTURE_NAMESPACE;
  let firstConnection: DatabaseConnection;
  let secondConnection: DatabaseConnection;
  let actorId: string;

  beforeAll(async () => {
    const expectedNamespace = process.env.ACTIVE063_TEST_NAMESPACE;
    const expectedSystemId = process.env.ACTIVE063_TEST_SYSTEM_ID;
    const expectedJournalCount = process.env.ACTIVE063_TEST_JOURNAL_COUNT;
    if (
      !/^active063-[a-z0-9-]+$/.test(namespace) ||
      namespace !== expectedNamespace ||
      !expectedSystemId ||
      !/^\d+$/.test(expectedSystemId) ||
      !expectedJournalCount ||
      !/^\d+$/.test(expectedJournalCount) ||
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
      identity.rows[0]?.system_identifier !== expectedSystemId ||
      journal.rows[0]?.count !== expectedJournalCount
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

  function service(connection: DatabaseConnection, adapter: ModelAdapter) {
    return createPrivateConversationService({
      database: connection.database,
      fixtureNamespace: namespace,
      privateLifecycleEnabled: true,
      cursorSecret: "active063-fictional-reflection-cursor-secret-000000000000",
      modelAdapterFactory: () => adapter,
    });
  }

  function completedAdapter(onInvoke: () => void): ModelAdapter {
    return {
      invoke: async (request) => {
        onInvoke();
        return {
          kind: "completed",
          output: validOutputFor(request),
          returnedModel: "fake/model",
          latencyMs: 1,
        };
      },
    };
  }

  async function append(
    privateService: ReturnType<typeof createPrivateConversationService>,
    text: string,
  ) {
    const thread = await privateService.getOrCreateDailyThread(actorId);
    return privateService.appendHumanMessage(actorId, thread.id, {
      text,
      clientMessageId: `active063-message-${randomUUID()}`,
      expectedThreadVersion: thread.version,
    });
  }

  it("dispatches at most once for one source across two pools and different keys", async () => {
    const entered = barrier();
    const resume = barrier();
    let calls = 0;
    const heldAdapter: ModelAdapter = {
      invoke: async (request) => {
        calls += 1;
        entered.release();
        await resume.promise;
        return {
          kind: "completed",
          output: validOutputFor(request),
          returnedModel: "fake/model",
          latencyMs: 1,
        };
      },
    };
    const duplicateEntered = barrier();
    const first = service(firstConnection, heldAdapter);
    const second = service(
      secondConnection,
      completedAdapter(() => {
        calls += 1;
        duplicateEntered.release();
      }),
    );
    const source = await append(
      first,
      "Fictional two-worker Reflection source.",
    );
    let firstRun: ReturnType<typeof first.runPrivateReflection> | undefined;
    let secondRun: ReturnType<typeof second.runPrivateReflection> | undefined;
    try {
      firstRun = first.runPrivateReflection(
        actorId,
        source.thread.id,
        source.messageId,
        "success",
        `active063-first-${randomUUID()}`,
      );
      await entered.promise;
      const secondKey = `active063-second-${randomUUID()}`;
      secondRun = second.runPrivateReflection(
        actorId,
        source.thread.id,
        source.messageId,
        "success",
        secondKey,
      );
      const settled = secondRun.then(
        () => "settled" as const,
        () => "settled" as const,
      );
      const observed = await Promise.race([
        duplicateEntered.promise.then(() => "duplicate" as const),
        settled,
        new Promise<"waiting">((resolve) =>
          setTimeout(() => resolve("waiting"), 750),
        ),
      ]);
      expect(calls).toBe(1);
      expect(observed).not.toBe("duplicate");
      resume.release();
      const completed = await firstRun;
      await settled;
      const replay = await second.runPrivateReflection(
        actorId,
        source.thread.id,
        source.messageId,
        "success",
        secondKey,
      );
      expect(replay.runId).toBe(completed.runId);
      expect(replay.idempotencyStatus).toBe("replayed");
      expect(calls).toBe(1);
      const runs = await firstConnection.database
        .select({ id: privateModelRuns.id })
        .from(privateModelRuns)
        .where(
          and(
            eq(privateModelRuns.fixtureNamespace, namespace),
            eq(privateModelRuns.sourceMessageId, source.messageId),
            eq(privateModelRuns.taskId, "AI-PRI-REFLECT-001"),
          ),
        );
      expect(runs).toHaveLength(1);
    } finally {
      resume.release();
      await Promise.allSettled([
        ...(firstRun ? [firstRun] : []),
        ...(secondRun ? [secondRun] : []),
      ]);
    }
  }, 20_000);

  it("rejects the same caller key on a different source before adapter invocation", async () => {
    let calls = 0;
    const first = service(
      firstConnection,
      completedAdapter(() => calls++),
    );
    const second = service(
      secondConnection,
      completedAdapter(() => calls++),
    );
    const sourceA = await append(first, "Fictional Reflection source A.");
    const sourceB = await append(first, "Fictional Reflection source B.");
    const key = `active063-same-key-${randomUUID()}`;
    const completed = await first.runPrivateReflection(
      actorId,
      sourceA.thread.id,
      sourceA.messageId,
      "success",
      key,
    );
    expect(completed.operationOutcome.status).toBe("validated");
    const outcome = await second
      .runPrivateReflection(
        actorId,
        sourceB.thread.id,
        sourceB.messageId,
        "success",
        key,
      )
      .then(
        () => "resolved",
        (error: unknown) =>
          error && typeof error === "object" && "code" in error
            ? error.code
            : "unexpected_error",
      );
    expect(calls).toBe(1);
    expect(outcome).toBe("duplicate_mismatch");
  }, 20_000);

  it("keeps an eligible older source available for an explicit Reflection", async () => {
    let calls = 0;
    const privateService = service(
      firstConnection,
      completedAdapter(() => calls++),
    );
    const older = await append(
      privateService,
      "Fictional older Reflection source.",
    );
    await append(privateService, "Fictional later human message.");
    const result = await privateService.runPrivateReflection(
      actorId,
      older.thread.id,
      older.messageId,
      "success",
      `active063-older-${randomUUID()}`,
    );
    expect(result.operationOutcome).toMatchObject({
      sourceMessageId: older.messageId,
      status: "validated",
      retryable: false,
    });
    expect(calls).toBe(1);
  }, 20_000);

  it("never invokes the same claim operation twice across pools or sources", async () => {
    const entered = barrier();
    const release = barrier();
    const invocations: string[] = [];
    const first = service(firstConnection, {
      invoke: async (request) => {
        invocations.push(request.operationId);
        entered.release();
        await release.promise;
        return {
          kind: "completed",
          output: validOutputFor(request),
          returnedModel: "fake/model",
          latencyMs: 1,
        };
      },
    });
    const second = service(secondConnection, {
      invoke: async (request) => {
        invocations.push(request.operationId);
        return {
          kind: "completed",
          output: validOutputFor(request),
          returnedModel: "fake/model",
          latencyMs: 1,
        };
      },
    });
    const sourceA = await append(first, "Fictional operation identity A.");
    const sourceB = await append(first, "Fictional operation identity B.");
    const key = `active063-operation-${randomUUID()}`;
    let running: ReturnType<typeof first.runPrivateReflection> | undefined;
    try {
      running = first.runPrivateReflection(
        actorId,
        sourceA.thread.id,
        sourceA.messageId,
        "success",
        key,
      );
      await entered.promise;
      await expect(
        second.runPrivateReflection(
          actorId,
          sourceA.thread.id,
          sourceA.messageId,
          "success",
          key,
        ),
      ).rejects.toMatchObject({ code: "conflict" });
      await expect(
        second.runPrivateReflection(
          actorId,
          sourceA.thread.id,
          sourceB.messageId,
          "success",
          key,
        ),
      ).rejects.toMatchObject({ code: "duplicate_mismatch" });
      expect(invocations).toHaveLength(1);
      await second.runPrivateReflection(
        actorId,
        sourceB.thread.id,
        sourceB.messageId,
        "success",
        `active063-distinct-${randomUUID()}`,
      );
      expect(invocations).toHaveLength(2);
      expect(invocations[0]).not.toBe(invocations[1]);
      release.release();
      await running;
    } finally {
      release.release();
      if (running) await Promise.allSettled([running]);
    }
  }, 20_000);

  it("binds a validated same-source replay alias before it is reused for another source", async () => {
    let calls = 0;
    const first = service(
      firstConnection,
      completedAdapter(() => calls++),
    );
    const second = service(
      secondConnection,
      completedAdapter(() => calls++),
    );
    const sourceA = await append(first, "Fictional validated alias source A.");
    const sourceB = await append(first, "Fictional validated alias source B.");
    const initialKey = `active063-alias-initial-${randomUUID()}`;
    const aliasKey = `active063-alias-second-${randomUUID()}`;
    const initial = await first.runPrivateReflection(
      actorId,
      sourceA.thread.id,
      sourceA.messageId,
      "success",
      initialKey,
    );
    const alias = await second.runPrivateReflection(
      actorId,
      sourceA.thread.id,
      sourceA.messageId,
      "success",
      aliasKey,
    );
    expect(alias.runId).toBe(initial.runId);
    expect(alias.idempotencyStatus).toBe("replayed");
    const mismatch = await outcomeCode(
      second.runPrivateReflection(
        actorId,
        sourceB.thread.id,
        sourceB.messageId,
        "success",
        aliasKey,
      ),
    );
    expect(calls).toBe(1);
    expect(mismatch).toBe("duplicate_mismatch");
  }, 20_000);

  it("binds a second key to an in-flight source before rejecting reuse for another source", async () => {
    const entered = barrier();
    const resume = barrier();
    let calls = 0;
    const heldAdapter: ModelAdapter = {
      invoke: async (request) => {
        calls++;
        entered.release();
        await resume.promise;
        return {
          kind: "completed",
          output: validOutputFor(request),
          returnedModel: "fake/model",
          latencyMs: 1,
        };
      },
    };
    const timeoutAdapter: ModelAdapter = {
      invoke: async () => {
        calls++;
        return { kind: "timeout" };
      },
    };
    const first = service(firstConnection, heldAdapter);
    const second = service(secondConnection, timeoutAdapter);
    const sourceA = await append(first, "Fictional started alias source A.");
    const sourceB = await append(first, "Fictional started alias source B.");
    const aliasKey = `active063-started-alias-${randomUUID()}`;
    let held: ReturnType<typeof first.runPrivateReflection> | undefined;
    try {
      held = first.runPrivateReflection(
        actorId,
        sourceA.thread.id,
        sourceA.messageId,
        "success",
        `active063-started-${randomUUID()}`,
      );
      await entered.promise;
      const pending = await outcomeCode(
        second.runPrivateReflection(
          actorId,
          sourceA.thread.id,
          sourceA.messageId,
          "success",
          aliasKey,
        ),
      );
      const mismatch = await outcomeCode(
        second.runPrivateReflection(
          actorId,
          sourceB.thread.id,
          sourceB.messageId,
          "success",
          aliasKey,
        ),
      );
      expect(calls).toBe(1);
      expect(pending).toBe("conflict");
      expect(mismatch).toBe("duplicate_mismatch");
    } finally {
      resume.release();
      if (held) await Promise.allSettled([held]);
    }
  }, 20_000);

  it("retains an unknown source barrier and binds the second caller key", async () => {
    let calls = 0;
    const timeoutAdapter: ModelAdapter = {
      invoke: async () => {
        calls++;
        return { kind: "timeout" };
      },
    };
    const first = service(firstConnection, timeoutAdapter);
    const second = service(
      secondConnection,
      completedAdapter(() => calls++),
    );
    const sourceA = await append(first, "Fictional unknown alias source A.");
    const sourceB = await append(first, "Fictional unknown alias source B.");
    await outcomeCode(
      first.runPrivateReflection(
        actorId,
        sourceA.thread.id,
        sourceA.messageId,
        "success",
        `active063-unknown-${randomUUID()}`,
      ),
    );
    const aliasKey = `active063-unknown-alias-${randomUUID()}`;
    const unknown = await outcomeCode(
      second.runPrivateReflection(
        actorId,
        sourceA.thread.id,
        sourceA.messageId,
        "success",
        aliasKey,
      ),
    );
    const mismatch = await outcomeCode(
      second.runPrivateReflection(
        actorId,
        sourceB.thread.id,
        sourceB.messageId,
        "success",
        aliasKey,
      ),
    );
    expect(calls).toBe(1);
    expect(unknown).toBe("delivery_unknown");
    expect(mismatch).toBe("duplicate_mismatch");
  }, 20_000);

  it("permits an explicit different source while the original source is in flight", async () => {
    const entered = barrier();
    const resume = barrier();
    let calls = 0;
    const heldAdapter: ModelAdapter = {
      invoke: async (request) => {
        calls++;
        entered.release();
        await resume.promise;
        return {
          kind: "completed",
          output: validOutputFor(request),
          returnedModel: "fake/model",
          latencyMs: 1,
        };
      },
    };
    const first = service(firstConnection, heldAdapter);
    const second = service(
      secondConnection,
      completedAdapter(() => calls++),
    );
    const sourceA = await append(first, "Fictional in-flight source A.");
    const sourceB = await append(first, "Fictional explicit new source B.");
    let held: ReturnType<typeof first.runPrivateReflection> | undefined;
    try {
      held = first.runPrivateReflection(
        actorId,
        sourceA.thread.id,
        sourceA.messageId,
        "success",
        `active063-source-a-${randomUUID()}`,
      );
      await entered.promise;
      const resultB = await second.runPrivateReflection(
        actorId,
        sourceB.thread.id,
        sourceB.messageId,
        "success",
        `active063-source-b-${randomUUID()}`,
      );
      expect(resultB.operationOutcome).toMatchObject({
        sourceMessageId: sourceB.messageId,
        status: "validated",
      });
      expect(calls).toBe(2);
    } finally {
      resume.release();
      if (held) await Promise.allSettled([held]);
    }
  }, 20_000);

  it("does not redispatch the same source after a Reflection safety signal", async () => {
    let calls = 0;
    const adapter: ModelAdapter = {
      invoke: async (request) => {
        calls++;
        return {
          kind: "completed",
          output: {
            ...validOutputFor(request),
            safetyCheckRequested: calls === 1,
          },
          returnedModel: "fake/model",
          latencyMs: 1,
        };
      },
    };
    const privateService = service(firstConnection, adapter);
    const source = await append(
      privateService,
      "Fictional safety-sensitive Reflection source.",
    );
    const first = await privateService.runPrivateReflection(
      actorId,
      source.thread.id,
      source.messageId,
      "success",
      `active063-safety-first-${randomUUID()}`,
    );
    expect(first.operationOutcome).toMatchObject({
      status: "withheld",
      failureKind: "safety_signal",
      retryable: false,
    });
    const next = await outcomeCode(
      privateService.runPrivateReflection(
        actorId,
        source.thread.id,
        source.messageId,
        "success",
        `active063-safety-second-${randomUUID()}`,
      ),
    );
    expect.soft(calls).toBe(1);
    expect.soft(next).not.toBe("resolved");
  }, 20_000);

  it.each(["inserted-pending", "terminal-then-pending"] as const)(
    "fails closed for a fictional contradictory known-failure claim: %s",
    async (fixtureKind) => {
      let calls = 0;
      const privateService = service(
        firstConnection,
        completedAdapter(() => calls++),
      );
      const source = await append(
        privateService,
        `Fictional contradictory Reflection claim: ${fixtureKind}.`,
      );
      const [message] = await firstConnection.database
        .select()
        .from(privateMessages)
        .where(
          and(
            eq(privateMessages.fixtureNamespace, namespace),
            eq(privateMessages.id, source.messageId),
          ),
        );
      if (!message || message.triggerOrdinal === null)
        throw new Error("Missing fictional source authority.");
      const runId = randomUUID();
      const now = new Date();
      await firstConnection.database.insert(privateModelRuns).values({
        id: runId,
        fixtureNamespace: namespace,
        ownerUserId: actorId,
        threadId: source.thread.id,
        sourceMessageId: source.messageId,
        taskId: "AI-PRI-REFLECT-001",
        taskVersion: "1.0.0",
        promptVersion: "p1",
        schemaVersion: "1",
        idempotencyKey: `active063-fixture-${randomUUID()}`,
        inputManifestHash: "a".repeat(64),
        status: "withheld",
        failureKind:
          fixtureKind === "inserted-pending"
            ? "pending_execution"
            : "rate_limited",
        startedAt: now,
        completedAt: fixtureKind === "inserted-pending" ? null : now,
      });
      await firstConnection.database.insert(privateReflectionClaims).values({
        id: runId,
        fixtureNamespace: namespace,
        ownerUserId: actorId,
        threadId: source.thread.id,
        sourceMessageId: source.messageId,
        taskId: "AI-PRI-REFLECT-001",
        sourceVersion: message.version,
        futureUseVersion: message.futureModelUseVersion,
        sourceTriggerOrdinal: message.triggerOrdinal,
        threadVersion: source.thread.version,
        contextSegmentId: message.contextSegmentId,
        continuityEpoch: message.continuityEpoch,
        contextMode: source.thread.contextMode,
        contextModeVersion: source.thread.contextModeVersion,
        startedAt: now,
        deadlineAt: new Date(now.getTime() + 60_000),
        status: "known_failure",
        finalRunId: runId,
        finalRunStatus: "withheld",
      });
      if (fixtureKind === "terminal-then-pending") {
        await firstConnection.database
          .update(privateModelRuns)
          .set({ failureKind: "pending_execution", completedAt: null })
          .where(
            and(
              eq(privateModelRuns.fixtureNamespace, namespace),
              eq(privateModelRuns.id, runId),
            ),
          );
      }
      const result = await outcomeCode(
        privateService.runPrivateReflection(
          actorId,
          source.thread.id,
          source.messageId,
          "success",
          `active063-defensive-${randomUUID()}`,
        ),
      );
      const [storedRun] = await firstConnection.database
        .select({
          status: privateModelRuns.status,
          failureKind: privateModelRuns.failureKind,
          completedAt: privateModelRuns.completedAt,
        })
        .from(privateModelRuns)
        .where(
          and(
            eq(privateModelRuns.fixtureNamespace, namespace),
            eq(privateModelRuns.id, runId),
          ),
        );
      const [storedClaim] = await firstConnection.database
        .select({
          status: privateReflectionClaims.status,
          finalRunId: privateReflectionClaims.finalRunId,
        })
        .from(privateReflectionClaims)
        .where(
          and(
            eq(privateReflectionClaims.fixtureNamespace, namespace),
            eq(privateReflectionClaims.id, runId),
          ),
        );
      expect.soft(calls).toBe(0);
      expect.soft(result).not.toBe("resolved");
      expect(storedRun).toMatchObject({
        status: "withheld",
        failureKind: "pending_execution",
        completedAt: null,
      });
      expect(storedClaim).toMatchObject({
        status: "known_failure",
        finalRunId: runId,
      });
    },
    20_000,
  );

  it("fails closed for a fictional budget-failure claim without denial evidence", async () => {
    let calls = 0;
    const privateService = service(
      firstConnection,
      completedAdapter(() => calls++),
    );
    const source = await append(
      privateService,
      "Fictional budget failure without provenance.",
    );
    const [message] = await firstConnection.database
      .select()
      .from(privateMessages)
      .where(
        and(
          eq(privateMessages.fixtureNamespace, namespace),
          eq(privateMessages.id, source.messageId),
        ),
      );
    if (!message || message.triggerOrdinal === null)
      throw new Error("Missing fictional source authority.");
    const runId = randomUUID();
    const now = new Date();
    const originalKey = `active063-unproved-budget-${randomUUID()}`;
    await firstConnection.database.insert(privateModelRuns).values({
      id: runId,
      fixtureNamespace: namespace,
      ownerUserId: actorId,
      threadId: source.thread.id,
      sourceMessageId: source.messageId,
      taskId: "AI-PRI-REFLECT-001",
      taskVersion: "1.0.0",
      promptVersion: "p1",
      schemaVersion: "1",
      idempotencyKey: originalKey,
      inputManifestHash: "a".repeat(64),
      status: "withheld",
      failureKind: "model_budget_exhausted",
      startedAt: now,
      completedAt: now,
    });
    await firstConnection.database.insert(privateReflectionClaims).values({
      id: runId,
      fixtureNamespace: namespace,
      ownerUserId: actorId,
      threadId: source.thread.id,
      sourceMessageId: source.messageId,
      taskId: "AI-PRI-REFLECT-001",
      sourceVersion: message.version,
      futureUseVersion: message.futureModelUseVersion,
      sourceTriggerOrdinal: message.triggerOrdinal,
      threadVersion: source.thread.version,
      contextSegmentId: message.contextSegmentId,
      continuityEpoch: message.continuityEpoch,
      contextMode: source.thread.contextMode,
      contextModeVersion: source.thread.contextModeVersion,
      startedAt: now,
      deadlineAt: new Date(now.getTime() + 60_000),
      status: "known_failure",
      finalRunId: runId,
      finalRunStatus: "withheld",
    });
    await firstConnection.database.insert(privateReflectionKeyBindings).values({
      fixtureNamespace: namespace,
      ownerUserId: actorId,
      threadId: source.thread.id,
      commandType: "private_reflection.run",
      originalKey,
      sourceMessageId: source.messageId,
      taskId: "AI-PRI-REFLECT-001",
      claimId: runId,
    });
    const evidence = await firstConnection.database
      .select({ state: runtimeModelBudgetDecisions.state })
      .from(runtimeModelBudgetDecisions)
      .where(eq(runtimeModelBudgetDecisions.operationId, runId));
    expect(evidence).toHaveLength(0);
    const outcome = await outcomeCode(
      privateService.runPrivateReflection(
        actorId,
        source.thread.id,
        source.messageId,
        "success",
        `active063-unproved-retry-${randomUUID()}`,
      ),
    );
    const [storedRun] = await secondConnection.database
      .select({
        status: privateModelRuns.status,
        failureKind: privateModelRuns.failureKind,
      })
      .from(privateModelRuns)
      .where(
        and(
          eq(privateModelRuns.fixtureNamespace, namespace),
          eq(privateModelRuns.id, runId),
        ),
      );
    const [storedClaim] = await secondConnection.database
      .select({
        status: privateReflectionClaims.status,
        finalRunId: privateReflectionClaims.finalRunId,
      })
      .from(privateReflectionClaims)
      .where(
        and(
          eq(privateReflectionClaims.fixtureNamespace, namespace),
          eq(privateReflectionClaims.id, runId),
        ),
      );
    expect(outcome).toBe("conflict");
    expect(calls).toBe(0);
    expect(storedRun).toMatchObject({
      status: "withheld",
      failureKind: "model_budget_exhausted",
    });
    expect(storedClaim).toMatchObject({
      status: "known_failure",
      finalRunId: runId,
    });
  }, 20_000);

  it("converges a late finalizer using the real database clock without a competing request", async () => {
    const entered = barrier();
    const resume = barrier();
    const providerReturned = barrier();
    let calls = 0;
    const adapter: ModelAdapter = {
      invoke: async (request) => {
        calls++;
        entered.release();
        await resume.promise;
        providerReturned.release();
        return {
          kind: "completed",
          output: validOutputFor(request),
          returnedModel: "fake/model",
          latencyMs: 1,
        };
      },
    };
    const privateService = service(firstConnection, adapter);
    const source = await append(
      privateService,
      "Fictional late finalizer source.",
    );
    const blocker = await secondConnection.pool.connect();
    let locked = false;
    let held:
      ReturnType<typeof privateService.runPrivateReflection> | undefined;
    try {
      held = privateService.runPrivateReflection(
        actorId,
        source.thread.id,
        source.messageId,
        "success",
        `active063-late-finalizer-${randomUUID()}`,
      );
      await entered.promise;
      await blocker.query("BEGIN");
      locked = true;
      const lockedThread = await blocker.query(
        "SELECT id FROM private_threads WHERE fixture_namespace=$1 AND owner_user_id=$2 AND id=$3 FOR UPDATE",
        [namespace, actorId, source.thread.id],
      );
      if (lockedThread.rowCount !== 1)
        throw new Error("Expected the fictional thread lock.");
      const target = await blocker.query<{ target: Date }>(
        "SELECT clock_timestamp() + interval '65 seconds' AS target",
      );
      if (!target.rows[0]?.target) throw new Error("Missing DB clock target.");
      resume.release();
      await providerReturned.promise;
      let reached = false;
      while (!reached) {
        const clock = await blocker.query<{ reached: boolean }>(
          "SELECT clock_timestamp() >= $1::timestamptz AS reached",
          [target.rows[0].target],
        );
        reached = clock.rows[0]?.reached === true;
        if (!reached) await new Promise((resolve) => setTimeout(resolve, 1000));
      }
      await blocker.query("COMMIT");
      locked = false;
      const outcome = await outcomeCode(held);
      expect(calls).toBe(1);
      const published = await firstConnection.database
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
            eq(privateModelRuns.sourceMessageId, source.messageId),
            eq(privateModelRuns.taskId, "AI-PRI-REFLECT-001"),
          ),
        );
      expect.soft(outcome).toBe("delivery_unknown");
      expect.soft(published.length).toBe(0);
    } finally {
      resume.release();
      if (locked) await blocker.query("ROLLBACK");
      blocker.release();
      if (held) await Promise.allSettled([held]);
    }
  }, 90_000);
});
