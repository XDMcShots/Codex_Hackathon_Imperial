import { createHash, randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";

import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { turnIdentitySchema } from "@/server/ai/conversation-runtime/contracts/turn";
import { parseDemoSessionEnvironment } from "@/server/config/demo-session-environment";
import {
  createDatabaseConnection,
  type DatabaseConnection,
} from "@/server/data/database";
import { seedFictionalPrincipals } from "@/server/data/fixtures/fictional-principals";
import {
  privateModelRuns,
  privateRuntimeOperations,
  privateRuntimeThreadHeads,
  privateThreadContextAuthorities,
  providerOperationGraphs,
} from "@/server/data/schema";
import { modelTaskRegistry } from "@/server/ai/contracts/task-registry";
import { readPrivateContextAuthorityUsing } from "@/server/domain/private/private-context-authority-read-model";
import { createPrivateConversationService } from "@/server/domain/private/private-conversation-service";
import { createPrivateRuntimeExecutionStore } from "@/server/domain/private/private-runtime-execution-store";
import { mapPrivateRuntimeSources } from "@/server/domain/private/private-runtime-source-mapping";

const migrationsFolder = fileURLToPath(
  new URL("../../drizzle", import.meta.url),
);

describe("private runtime execution store admission", () => {
  let connection: DatabaseConnection | undefined;
  const environment = parseDemoSessionEnvironment(process.env);
  const fixtureNamespace = `${environment.DEMO_FIXTURE_NAMESPACE}-private-runtime-${randomUUID()}`;
  let ownerUserId: string;
  let otherUserId: string;

  beforeAll(async () => {
    connection = createDatabaseConnection(environment);
    await migrate(connection.database, { migrationsFolder });
    const [owner, other] = await seedFictionalPrincipals(
      connection.database,
      fixtureNamespace,
    );
    if (!owner || !other) {
      throw new Error("Expected two fictional principals.");
    }
    ownerUserId = owner.id;
    otherUserId = other.id;
  });

  afterAll(async () => {
    await connection?.close();
  });

  async function createPendingConversationInput(label: string) {
    if (!connection) throw new Error("Database connection is not initialized.");

    const content = `Private runtime admission fixture ${label} ${randomUUID()}`;
    const service = createPrivateConversationService({
      database: connection.database,
      fixtureNamespace,
    });
    const thread = await service.getOrCreateDailyThread(ownerUserId);
    const human = await service.appendHumanMessage(ownerUserId, thread.id, {
      text: content,
      clientMessageId: `runtime_${randomUUID()}`,
      expectedThreadVersion: thread.version,
    });
    const model = await readPrivateContextAuthorityUsing(connection.database, {
      fixtureNamespace,
      ownerUserId,
      threadId: thread.id,
    });
    const pendingRun = model.modelRunSourceBindings.find(
      (binding) =>
        binding.sourceMessageId === human.messageId &&
        binding.status === "withheld",
    );
    if (!pendingRun) {
      throw new Error("Expected the canonical pending conversation run.");
    }

    return {
      content,
      input: {
        principalId: ownerUserId,
        threadId: thread.id,
        operationId: pendingRun.runId,
        operationKey: `runtime_${randomUUID()}`,
        requestDigest: createHash("sha256")
          .update(`runtime-request:${randomUUID()}`)
          .digest("hex"),
        runtimeRevision: "runtime-v1",
        policyRevision: "policy-v1",
        expectedEpoch: model.authority.continuityEpoch,
      },
      sourceMessageId: human.messageId,
    } as const;
  }

  function createStore() {
    if (!connection) throw new Error("Database connection is not initialized.");
    return createPrivateRuntimeExecutionStore({
      database: connection.database,
      fixtureNamespace,
      leaseDurationMs: 30_000,
    });
  }

  async function createIsolatedRuntimeFixture(
    label: string,
    privateLifecycleEnabled = false,
  ) {
    if (!connection) throw new Error("Database connection is not initialized.");

    const isolatedNamespace = `${environment.DEMO_FIXTURE_NAMESPACE}-runtime-claim-${label}-${randomUUID()}`;
    const [owner, other] = await seedFictionalPrincipals(
      connection.database,
      isolatedNamespace,
    );
    if (!owner || !other) throw new Error("Expected fictional principals.");
    const service = createPrivateConversationService({
      database: connection.database,
      fixtureNamespace: isolatedNamespace,
      ...(privateLifecycleEnabled
        ? {
            privateLifecycleEnabled: true,
            cursorSecret: "wp081-a1a-test-cursor-secret-0000000000000000",
          }
        : {}),
    });
    const thread = await service.getOrCreateDailyThread(owner.id);
    const human = await service.appendHumanMessage(owner.id, thread.id, {
      text: `Private runtime claim fixture ${label} ${randomUUID()}`,
      clientMessageId: `runtime_${randomUUID()}`,
      expectedThreadVersion: thread.version,
    });
    const model = await readPrivateContextAuthorityUsing(connection.database, {
      fixtureNamespace: isolatedNamespace,
      ownerUserId: owner.id,
      threadId: thread.id,
    });
    const pendingRun = model.modelRunSourceBindings.find(
      (binding) =>
        binding.sourceMessageId === human.messageId &&
        binding.status === "withheld",
    );
    if (!pendingRun) throw new Error("Expected a pending conversation run.");

    const input = {
      principalId: owner.id,
      threadId: thread.id,
      operationId: pendingRun.runId,
      operationKey: `runtime_${randomUUID()}`,
      requestDigest: createHash("sha256")
        .update(`runtime-claim-request:${randomUUID()}`)
        .digest("hex"),
      runtimeRevision: "runtime-v1",
      policyRevision: "policy-v1",
      expectedEpoch: model.authority.continuityEpoch,
    } as const;

    return {
      fixtureNamespace: isolatedNamespace,
      ownerUserId: owner.id,
      otherUserId: other.id,
      threadId: thread.id,
      sourceMessageId: human.messageId,
      input,
      model,
      service,
      store: createPrivateRuntimeExecutionStore({
        database: connection.database,
        fixtureNamespace: isolatedNamespace,
        leaseDurationMs: 30_000,
      }),
    } as const;
  }

  async function appendIsolatedHumanMessage(
    fixture: Awaited<ReturnType<typeof createIsolatedRuntimeFixture>>,
    label: string,
  ) {
    if (!connection) throw new Error("Database connection is not initialized.");
    const thread = await fixture.service.getOrCreateDailyThread(
      fixture.ownerUserId,
    );
    const human = await fixture.service.appendHumanMessage(
      fixture.ownerUserId,
      thread.id,
      {
        text: `Later private runtime message ${label} ${randomUUID()}`,
        clientMessageId: `runtime_${randomUUID()}`,
        expectedThreadVersion: thread.version,
      },
    );
    const model = await readPrivateContextAuthorityUsing(connection.database, {
      fixtureNamespace: fixture.fixtureNamespace,
      ownerUserId: fixture.ownerUserId,
      threadId: fixture.threadId,
    });
    const pendingRun = model.modelRunSourceBindings.find(
      (binding) =>
        binding.sourceMessageId === human.messageId &&
        binding.status === "withheld",
    );
    if (!pendingRun) throw new Error("Expected a pending conversation run.");
    return {
      sourceMessageId: human.messageId,
      model,
      input: {
        principalId: fixture.ownerUserId,
        threadId: fixture.threadId,
        operationId: pendingRun.runId,
        operationKey: `runtime_${randomUUID()}`,
        requestDigest: createHash("sha256")
          .update(`runtime-claim-request:${randomUUID()}`)
          .digest("hex"),
        runtimeRevision: "runtime-v1",
        policyRevision: "policy-v1",
        expectedEpoch: model.authority.continuityEpoch,
      } as const,
    } as const;
  }

  it("admits a canonical pending conversation run without returning source text", async () => {
    if (!connection) throw new Error("Database connection is not initialized.");

    const pending = await createPendingConversationInput("admit");
    const result = await createStore().admit(pending.input);
    const [operation] = await connection.database
      .select()
      .from(privateRuntimeOperations)
      .where(
        eq(privateRuntimeOperations.operationId, pending.input.operationId),
      );
    const [head] = await connection.database
      .select()
      .from(privateRuntimeThreadHeads)
      .where(
        and(
          eq(privateRuntimeThreadHeads.fixtureNamespace, fixtureNamespace),
          eq(privateRuntimeThreadHeads.ownerUserId, ownerUserId),
          eq(privateRuntimeThreadHeads.threadId, pending.input.threadId),
        ),
      );
    const [authority] = await connection.database
      .select({
        correctionVersion: privateThreadContextAuthorities.correctionVersion,
        safetyVersion: privateThreadContextAuthorities.safetyVersion,
      })
      .from(privateThreadContextAuthorities)
      .where(
        and(
          eq(
            privateThreadContextAuthorities.fixtureNamespace,
            fixtureNamespace,
          ),
          eq(privateThreadContextAuthorities.ownerUserId, ownerUserId),
          eq(privateThreadContextAuthorities.threadId, pending.input.threadId),
        ),
      );
    expect(result).toMatchObject({ status: "admitted" });
    expect(JSON.stringify(result)).not.toContain(pending.content);
    expect(operation).toMatchObject({
      operationId: pending.input.operationId,
      fixtureNamespace,
      ownerUserId,
      threadId: pending.input.threadId,
      sourceMessageId: pending.sourceMessageId,
      epoch: BigInt(pending.input.expectedEpoch),
      state: "queued",
      fence: null,
      correctionVersion: 0n,
      safetyVersion: 0n,
    });
    expect(head?.fence).toBe(0n);
    expect(authority).toEqual({ correctionVersion: 0, safetyVersion: 0 });
  });

  it("admits an earlier eligible trigger after a later human message arrives", async () => {
    if (!connection) throw new Error("Database connection is not initialized.");

    const earlier = await createPendingConversationInput("earlier-trigger");
    const service = createPrivateConversationService({
      database: connection.database,
      fixtureNamespace,
    });
    const thread = await service.getOrCreateDailyThread(ownerUserId);
    const later = await service.appendHumanMessage(ownerUserId, thread.id, {
      text: `Later canonical message ${randomUUID()}`,
      clientMessageId: `runtime_${randomUUID()}`,
      expectedThreadVersion: thread.version,
    });
    const model = await readPrivateContextAuthorityUsing(connection.database, {
      fixtureNamespace,
      ownerUserId,
      threadId: thread.id,
    });
    const earlierTrigger = model.messages.find(
      (message) => message.id === earlier.sourceMessageId,
    );
    const laterTrigger = model.messages.find(
      (message) => message.id === later.messageId,
    );

    expect(earlierTrigger?.triggerOrdinal).not.toBe(
      model.authority.lastTriggerOrdinal,
    );
    expect(earlierTrigger?.effectiveFutureUse).toEqual({
      eligible: true,
      reason: "eligible",
    });
    expect(laterTrigger?.effectiveFutureUse).toEqual({
      eligible: true,
      reason: "eligible",
    });

    const result = await createStore().admit(earlier.input);
    const [operation] = await connection.database
      .select()
      .from(privateRuntimeOperations)
      .where(
        eq(privateRuntimeOperations.operationId, earlier.input.operationId),
      );

    expect(result).toMatchObject({ status: "admitted" });
    expect(operation?.sourceMessageId).toBe(earlier.sourceMessageId);
    expect(operation?.triggerSeq).toBe(BigInt(earlierTrigger!.threadSequence));
    expect(operation?.readThroughSeq).toBe(
      BigInt(laterTrigger!.threadSequence),
    );
  });

  it("returns the same metadata receipt for an exact replay", async () => {
    const pending = await createPendingConversationInput("replay");
    const store = createStore();
    const admitted = await store.admit(pending.input);
    const replayed = await store.admit(pending.input);

    expect(admitted).toMatchObject({ status: "admitted" });
    expect(replayed).toMatchObject({ status: "replayed" });
    if (admitted.status !== "admitted" || replayed.status !== "replayed") {
      throw new Error("Expected admission and replay receipts.");
    }
    expect(replayed.receipt).toEqual(admitted.receipt);
    expect(JSON.stringify(replayed)).not.toContain(pending.content);
  });

  it("conflicts when the same key is replayed with a different digest", async () => {
    if (!connection) throw new Error("Database connection is not initialized.");

    const pending = await createPendingConversationInput("digest-conflict");
    const store = createStore();
    const admitted = await store.admit(pending.input);
    const conflict = await store.admit({
      ...pending.input,
      requestDigest: createHash("sha256")
        .update(`changed-request:${randomUUID()}`)
        .digest("hex"),
    });
    const rows = await connection.database
      .select({ operationId: privateRuntimeOperations.operationId })
      .from(privateRuntimeOperations)
      .where(
        and(
          eq(privateRuntimeOperations.fixtureNamespace, fixtureNamespace),
          eq(privateRuntimeOperations.threadId, pending.input.threadId),
          eq(privateRuntimeOperations.operationKey, pending.input.operationKey),
        ),
      );

    expect(admitted).toMatchObject({ status: "admitted" });
    expect(conflict).toMatchObject({ status: "conflict" });
    expect(rows).toHaveLength(1);
    expect(rows[0]?.operationId).toBe(pending.input.operationId);
  });

  it("denies another principal from admitting the owner's pending run", async () => {
    if (!connection) throw new Error("Database connection is not initialized.");

    const pending = await createPendingConversationInput("cross-owner");
    const denied = await createStore().admit({
      ...pending.input,
      principalId: otherUserId,
    });
    const rows = await connection.database
      .select({ operationId: privateRuntimeOperations.operationId })
      .from(privateRuntimeOperations)
      .where(
        eq(privateRuntimeOperations.operationId, pending.input.operationId),
      );

    expect(denied).toMatchObject({ status: "denied" });
    expect(rows).toEqual([]);
  });

  it("rejects a pending reflection run as a conversation operation", async () => {
    if (!connection) throw new Error("Database connection is not initialized.");

    const pending = await createPendingConversationInput("wrong-task");
    const reflectionRunId = randomUUID();
    const reflectionTask = modelTaskRegistry["AI-PRI-REFLECT-001"];
    await connection.database.insert(privateModelRuns).values({
      id: reflectionRunId,
      threadId: pending.input.threadId,
      ownerUserId,
      sourceMessageId: pending.sourceMessageId,
      taskId: "AI-PRI-REFLECT-001",
      taskVersion: reflectionTask.taskVersion,
      promptVersion: reflectionTask.promptVersion,
      schemaVersion: reflectionTask.schemaVersion,
      idempotencyKey: `runtime_reflection_${randomUUID()}`,
      inputManifestHash: null,
      status: "withheld",
      failureKind: "pending_execution",
      fixtureNamespace,
    });

    const result = await createStore().admit({
      ...pending.input,
      operationId: reflectionRunId,
      operationKey: `runtime_${randomUUID()}`,
      requestDigest: createHash("sha256")
        .update(`reflection-request:${randomUUID()}`)
        .digest("hex"),
    });
    const operationRows = await connection.database
      .select({ operationId: privateRuntimeOperations.operationId })
      .from(privateRuntimeOperations)
      .where(eq(privateRuntimeOperations.operationId, reflectionRunId));

    expect(result).toMatchObject({ status: "not_admissible" });
    expect(operationRows).toEqual([]);
  });

  it("builds a persisted C1 claim, persists the legacy marker, and feeds the mapper", async () => {
    if (!connection) throw new Error("Database connection is not initialized.");

    const fixture = await createIsolatedRuntimeFixture("claim-happy");
    expect(await fixture.store.admit(fixture.input)).toMatchObject({
      status: "admitted",
    });
    const acquired = await fixture.store.acquire({
      principalId: fixture.ownerUserId,
      threadId: fixture.threadId,
      operationId: fixture.input.operationId,
      workerId: "worker-claim-happy",
    });
    expect(acquired).toMatchObject({ status: "acquired" });
    if (acquired.status !== "acquired") {
      throw new Error("Expected a newly acquired runtime claim.");
    }

    expect(turnIdentitySchema.safeParse(acquired.turn).success).toBe(true);
    expect(acquired.turn).toMatchObject({
      schemaVersion: "turn/1",
      operationId: fixture.input.operationId,
      operationKey: fixture.input.operationKey,
      requestDigest: fixture.input.requestDigest,
      threadId: fixture.threadId,
      mode: "personal",
      epoch: String(fixture.input.expectedEpoch),
      trigger: {
        source: {
          threadId: fixture.threadId,
          sourceId: fixture.sourceMessageId,
          revision: "1",
          author: { kind: "human", actorId: fixture.ownerUserId },
        },
        kind: "personal_send",
      },
      actorId: fixture.ownerUserId,
      participants: [fixture.ownerUserId],
      readThroughSeq: "1",
      runtimeRevision: fixture.input.runtimeRevision,
      policyRevision: fixture.input.policyRevision,
      authority: {
        membershipRevision: String(fixture.model.authority.lifecycleVersion),
        eligibilityRevision: String(fixture.model.authority.eligibilityEpoch),
        continuityEpoch: String(fixture.model.authority.continuityEpoch),
        fence: "1",
      },
    });
    expect(acquired.leaseExpiresAt).toMatch(/^\d{4}-\d\d-\d\dT/);

    const observed = await fixture.store.readClaim({
      principalId: fixture.ownerUserId,
      turn: acquired.turn,
    });
    expect(observed).toMatchObject({
      status: "observed",
      claim: {
        operationId: fixture.input.operationId,
        threadId: fixture.threadId,
        epoch: acquired.turn.epoch,
        fence: acquired.turn.authority.fence,
        state: "active",
      },
    });
    if (observed.status !== "observed" || observed.claim === null) {
      throw new Error("Expected an active observed claim.");
    }

    const model = await readPrivateContextAuthorityUsing(connection.database, {
      fixtureNamespace: fixture.fixtureNamespace,
      ownerUserId: fixture.ownerUserId,
      threadId: fixture.threadId,
    });
    const mapped = mapPrivateRuntimeSources({
      principalId: fixture.ownerUserId,
      turn: acquired.turn,
      fixtureNamespace: fixture.fixtureNamespace,
      model,
      executionClaim: observed.claim,
      supportedPublicationRuntimeRevisions: [fixture.input.runtimeRevision],
      publications: [],
    });
    const [operation] = await connection.database
      .select()
      .from(privateRuntimeOperations)
      .where(
        eq(privateRuntimeOperations.operationId, fixture.input.operationId),
      );
    const [run] = await connection.database
      .select({ startedAt: privateModelRuns.startedAt })
      .from(privateModelRuns)
      .where(eq(privateModelRuns.id, fixture.input.operationId));

    expect(mapped.status).toBe("available");
    expect(operation).toMatchObject({
      state: "preparing",
      fence: BigInt(acquired.turn.authority.fence),
      workerId: "worker-claim-happy",
    });
    expect(operation?.claimedRunStartedAt).toBeInstanceOf(Date);
    expect(run?.startedAt?.getTime()).toBe(
      operation?.claimedRunStartedAt?.getTime(),
    );
    expect(operation?.leaseExpiresAt?.toISOString()).toBe(
      acquired.leaseExpiresAt,
    );
  });

  it("serializes two connections, replays the winner without extending, and queues later work", async () => {
    if (!connection) throw new Error("Database connection is not initialized.");

    const fixture = await createIsolatedRuntimeFixture("claim-competition");
    expect(await fixture.store.admit(fixture.input)).toMatchObject({
      status: "admitted",
    });
    const secondConnection = createDatabaseConnection(environment);
    try {
      const secondStore = createPrivateRuntimeExecutionStore({
        database: secondConnection.database,
        fixtureNamespace: fixture.fixtureNamespace,
        leaseDurationMs: 30_000,
      });
      const firstWorkerId = "worker-claim-racer-a";
      const secondWorkerId = "worker-claim-racer-b";
      const [first, second] = await Promise.all([
        fixture.store.acquire({
          principalId: fixture.ownerUserId,
          threadId: fixture.threadId,
          operationId: fixture.input.operationId,
          workerId: firstWorkerId,
        }),
        secondStore.acquire({
          principalId: fixture.ownerUserId,
          threadId: fixture.threadId,
          operationId: fixture.input.operationId,
          workerId: secondWorkerId,
        }),
      ]);
      const winners = [
        { result: first, store: fixture.store, workerId: firstWorkerId },
        { result: second, store: secondStore, workerId: secondWorkerId },
      ].filter(({ result }) => result.status === "acquired");
      const losers = [first, second].filter(
        (result) => result.status === "busy",
      );
      expect(winners).toHaveLength(1);
      expect(losers).toHaveLength(1);
      if (winners.length !== 1) throw new Error("Expected one claim winner.");
      const winner = winners[0]!;
      if (winner.result.status !== "acquired") {
        throw new Error("Expected the winning acquisition result.");
      }

      const [beforeReplay] = await connection.database
        .select({
          fence: privateRuntimeOperations.fence,
          workerId: privateRuntimeOperations.workerId,
          leaseExpiresAt: privateRuntimeOperations.leaseExpiresAt,
        })
        .from(privateRuntimeOperations)
        .where(
          eq(privateRuntimeOperations.operationId, fixture.input.operationId),
        );
      const replayed = await winner.store.acquire({
        principalId: fixture.ownerUserId,
        threadId: fixture.threadId,
        operationId: fixture.input.operationId,
        workerId: winner.workerId,
      });
      const [afterReplay] = await connection.database
        .select({
          fence: privateRuntimeOperations.fence,
          workerId: privateRuntimeOperations.workerId,
          leaseExpiresAt: privateRuntimeOperations.leaseExpiresAt,
        })
        .from(privateRuntimeOperations)
        .where(
          eq(privateRuntimeOperations.operationId, fixture.input.operationId),
        );
      expect(replayed).toMatchObject({
        status: "replayed",
        turn: winner.result.turn,
        leaseExpiresAt: winner.result.leaseExpiresAt,
      });
      expect(afterReplay).toEqual(beforeReplay);

      const later = await appendIsolatedHumanMessage(fixture, "queued-later");
      expect(await fixture.store.admit(later.input)).toMatchObject({
        status: "admitted",
      });
      const replayAfterAppend = await winner.store.acquire({
        principalId: fixture.ownerUserId,
        threadId: fixture.threadId,
        operationId: fixture.input.operationId,
        workerId: winner.workerId,
      });
      expect(replayAfterAppend).toMatchObject({
        status: "replayed",
        turn: winner.result.turn,
        leaseExpiresAt: winner.result.leaseExpiresAt,
      });
      const [headBeforeQueued] = await connection.database
        .select({ fence: privateRuntimeThreadHeads.fence })
        .from(privateRuntimeThreadHeads)
        .where(
          and(
            eq(
              privateRuntimeThreadHeads.fixtureNamespace,
              fixture.fixtureNamespace,
            ),
            eq(privateRuntimeThreadHeads.ownerUserId, fixture.ownerUserId),
            eq(privateRuntimeThreadHeads.threadId, fixture.threadId),
          ),
        );
      const queued = await secondStore.acquire({
        principalId: fixture.ownerUserId,
        threadId: fixture.threadId,
        operationId: later.input.operationId,
        workerId: "worker-queued-later",
      });
      const [headAfterQueued] = await connection.database
        .select({ fence: privateRuntimeThreadHeads.fence })
        .from(privateRuntimeThreadHeads)
        .where(
          and(
            eq(
              privateRuntimeThreadHeads.fixtureNamespace,
              fixture.fixtureNamespace,
            ),
            eq(privateRuntimeThreadHeads.ownerUserId, fixture.ownerUserId),
            eq(privateRuntimeThreadHeads.threadId, fixture.threadId),
          ),
        );
      expect(queued).toMatchObject({
        status: "queued",
        blockingOperationId: fixture.input.operationId,
      });
      expect(headAfterQueued?.fence).toBe(headBeforeQueued?.fence);
    } finally {
      await secondConnection.close();
    }
  });

  it("does not let a late admitted earlier trigger preempt an active claim", async () => {
    if (!connection) throw new Error("Database connection is not initialized.");

    const fixture = await createIsolatedRuntimeFixture(
      "claim-late-earlier-trigger",
    );
    const later = await appendIsolatedHumanMessage(fixture, "later-B");

    expect(await fixture.store.admit(later.input)).toMatchObject({
      status: "admitted",
    });
    const laterClaim = await fixture.store.acquire({
      principalId: fixture.ownerUserId,
      threadId: fixture.threadId,
      operationId: later.input.operationId,
      workerId: "worker-later-trigger-B",
    });
    expect(laterClaim).toMatchObject({ status: "acquired" });
    if (laterClaim.status !== "acquired") {
      throw new Error("Expected the later trigger to hold the active claim.");
    }

    expect(await fixture.store.admit(fixture.input)).toMatchObject({
      status: "admitted",
    });
    const [headBefore] = await connection.database
      .select({ fence: privateRuntimeThreadHeads.fence })
      .from(privateRuntimeThreadHeads)
      .where(
        and(
          eq(
            privateRuntimeThreadHeads.fixtureNamespace,
            fixture.fixtureNamespace,
          ),
          eq(privateRuntimeThreadHeads.ownerUserId, fixture.ownerUserId),
          eq(privateRuntimeThreadHeads.threadId, fixture.threadId),
        ),
      );
    const [earlierRunBefore] = await connection.database
      .select({ startedAt: privateModelRuns.startedAt })
      .from(privateModelRuns)
      .where(eq(privateModelRuns.id, fixture.input.operationId));

    const earlierClaim = await fixture.store.acquire({
      principalId: fixture.ownerUserId,
      threadId: fixture.threadId,
      operationId: fixture.input.operationId,
      workerId: "worker-earlier-trigger-A",
    });
    const stillActive = await fixture.store.readClaim({
      principalId: fixture.ownerUserId,
      turn: laterClaim.turn,
    });
    const replayed = await fixture.store.acquire({
      principalId: fixture.ownerUserId,
      threadId: fixture.threadId,
      operationId: later.input.operationId,
      workerId: "worker-later-trigger-B",
    });
    const [headAfter] = await connection.database
      .select({ fence: privateRuntimeThreadHeads.fence })
      .from(privateRuntimeThreadHeads)
      .where(
        and(
          eq(
            privateRuntimeThreadHeads.fixtureNamespace,
            fixture.fixtureNamespace,
          ),
          eq(privateRuntimeThreadHeads.ownerUserId, fixture.ownerUserId),
          eq(privateRuntimeThreadHeads.threadId, fixture.threadId),
        ),
      );
    const [earlierRunAfter] = await connection.database
      .select({ startedAt: privateModelRuns.startedAt })
      .from(privateModelRuns)
      .where(eq(privateModelRuns.id, fixture.input.operationId));

    expect(earlierClaim).toMatchObject({
      status: "queued",
      blockingOperationId: later.input.operationId,
    });
    expect(headAfter?.fence).toBe(headBefore?.fence);
    expect(earlierRunBefore?.startedAt).toBeNull();
    expect(earlierRunAfter?.startedAt).toBeNull();
    expect(stillActive).toMatchObject({
      status: "observed",
      claim: { state: "active", fence: laterClaim.turn.authority.fence },
    });
    expect(replayed).toMatchObject({
      status: "replayed",
      turn: laterClaim.turn,
      leaseExpiresAt: laterClaim.leaseExpiresAt,
    });
  });

  it("queues behind the earliest predecessor when no operation is active", async () => {
    if (!connection) throw new Error("Database connection is not initialized.");
    const database = connection.database;

    const fixture = await createIsolatedRuntimeFixture(
      "queue-earliest-predecessor",
    );
    const middle = await appendIsolatedHumanMessage(fixture, "middle");
    const latest = await appendIsolatedHumanMessage(fixture, "latest");
    const operationIds = [
      fixture.input.operationId,
      middle.input.operationId,
      latest.input.operationId,
    ];

    for (const input of [latest.input, middle.input, fixture.input]) {
      expect(await fixture.store.admit(input)).toMatchObject({
        status: "admitted",
      });
    }

    const readOperationStates = () =>
      database
        .select({
          operationId: privateRuntimeOperations.operationId,
          state: privateRuntimeOperations.state,
        })
        .from(privateRuntimeOperations)
        .where(
          and(
            eq(
              privateRuntimeOperations.fixtureNamespace,
              fixture.fixtureNamespace,
            ),
            eq(privateRuntimeOperations.ownerUserId, fixture.ownerUserId),
            eq(privateRuntimeOperations.threadId, fixture.threadId),
            inArray(privateRuntimeOperations.operationId, operationIds),
          ),
        )
        .orderBy(
          asc(privateRuntimeOperations.triggerSeq),
          asc(privateRuntimeOperations.operationId),
        );
    const readRunStartTimes = () =>
      database
        .select({
          operationId: privateModelRuns.id,
          startedAt: privateModelRuns.startedAt,
        })
        .from(privateModelRuns)
        .where(inArray(privateModelRuns.id, operationIds))
        .orderBy(asc(privateModelRuns.id));
    const [headBefore] = await database
      .select({ fence: privateRuntimeThreadHeads.fence })
      .from(privateRuntimeThreadHeads)
      .where(
        and(
          eq(
            privateRuntimeThreadHeads.fixtureNamespace,
            fixture.fixtureNamespace,
          ),
          eq(privateRuntimeThreadHeads.ownerUserId, fixture.ownerUserId),
          eq(privateRuntimeThreadHeads.threadId, fixture.threadId),
        ),
      );
    const operationsBefore = await readOperationStates();
    const runStartTimesBefore = await readRunStartTimes();

    expect(operationsBefore.map(({ operationId }) => operationId)).toEqual(
      operationIds,
    );
    expect(operationsBefore.every(({ state }) => state === "queued")).toBe(
      true,
    );
    expect(runStartTimesBefore).toHaveLength(3);
    expect(
      runStartTimesBefore.every(({ startedAt }) => startedAt === null),
    ).toBe(true);

    const result = await fixture.store.acquire({
      principalId: fixture.ownerUserId,
      threadId: fixture.threadId,
      operationId: latest.input.operationId,
      workerId: "worker-latest-trigger",
    });
    const operationsAfter = await readOperationStates();
    const runStartTimesAfter = await readRunStartTimes();
    const [headAfter] = await database
      .select({ fence: privateRuntimeThreadHeads.fence })
      .from(privateRuntimeThreadHeads)
      .where(
        and(
          eq(
            privateRuntimeThreadHeads.fixtureNamespace,
            fixture.fixtureNamespace,
          ),
          eq(privateRuntimeThreadHeads.ownerUserId, fixture.ownerUserId),
          eq(privateRuntimeThreadHeads.threadId, fixture.threadId),
        ),
      );

    expect(result).toMatchObject({
      status: "queued",
      blockingOperationId: fixture.input.operationId,
    });
    expect(operationsAfter).toEqual(operationsBefore);
    expect(runStartTimesAfter).toEqual(runStartTimesBefore);
    expect(headAfter?.fence).toBe(headBefore?.fence);
  });

  it("fixes the first C1 watermark at the first execution after admission", async () => {
    if (!connection) throw new Error("Database connection is not initialized.");

    const fixture = await createIsolatedRuntimeFixture(
      "claim-first-execution-watermark",
    );
    const admitted = await fixture.store.admit(fixture.input);
    expect(admitted).toMatchObject({ status: "admitted" });
    if (admitted.status !== "admitted") {
      throw new Error("Expected the source to be admitted.");
    }
    const later = await appendIsolatedHumanMessage(fixture, "after-admission");
    const trigger = later.model.messages.find(
      (message) => message.id === fixture.sourceMessageId,
    );
    const laterMessage = later.model.messages.find(
      (message) => message.id === later.sourceMessageId,
    );
    expect(trigger).toBeDefined();
    expect(laterMessage).toBeDefined();
    if (!trigger || !laterMessage) {
      throw new Error("Expected both canonical human messages.");
    }
    expect(admitted.receipt.readThroughSeq).toBe(
      String(trigger.threadSequence),
    );
    expect(BigInt(laterMessage.threadSequence)).toBeGreaterThan(
      BigInt(admitted.receipt.readThroughSeq),
    );

    const acquired = await fixture.store.acquire({
      principalId: fixture.ownerUserId,
      threadId: fixture.threadId,
      operationId: fixture.input.operationId,
      workerId: "worker-first-execution-watermark",
    });
    expect(acquired).toMatchObject({ status: "acquired" });
    if (acquired.status !== "acquired") {
      throw new Error("Expected a first execution claim.");
    }
    const [operation] = await connection.database
      .select({
        triggerSeq: privateRuntimeOperations.triggerSeq,
        readThroughSeq: privateRuntimeOperations.readThroughSeq,
      })
      .from(privateRuntimeOperations)
      .where(
        eq(privateRuntimeOperations.operationId, fixture.input.operationId),
      );

    expect(acquired.turn.trigger.source.sourceId).toBe(fixture.sourceMessageId);
    expect(acquired.turn.trigger.source.seq).toBe(
      String(trigger.threadSequence),
    );
    expect(acquired.turn.readThroughSeq).toBe(
      String(laterMessage.threadSequence),
    );
    expect(operation?.triggerSeq).toBe(BigInt(trigger.threadSequence));
    expect(operation?.readThroughSeq).toBe(BigInt(laterMessage.threadSequence));
  });

  it("reclaims an expired preparing claim with a higher fence and the same run marker", async () => {
    if (!connection) throw new Error("Database connection is not initialized.");

    const fixture = await createIsolatedRuntimeFixture("claim-expiry");
    expect(await fixture.store.admit(fixture.input)).toMatchObject({
      status: "admitted",
    });
    const first = await fixture.store.acquire({
      principalId: fixture.ownerUserId,
      threadId: fixture.threadId,
      operationId: fixture.input.operationId,
      workerId: "worker-expiry-first",
    });
    expect(first).toMatchObject({ status: "acquired" });
    if (first.status !== "acquired") {
      throw new Error("Expected the first worker claim.");
    }
    await appendIsolatedHumanMessage(fixture, "between-claim-and-reclaim");
    const [before] = await connection.database
      .select({
        claimedRunStartedAt: privateRuntimeOperations.claimedRunStartedAt,
      })
      .from(privateRuntimeOperations)
      .where(
        eq(privateRuntimeOperations.operationId, fixture.input.operationId),
      );
    await connection.database
      .update(privateRuntimeOperations)
      .set({ leaseExpiresAt: new Date("2000-01-01T00:00:00.000Z") })
      .where(
        eq(privateRuntimeOperations.operationId, fixture.input.operationId),
      );

    const oldObservation = await fixture.store.readClaim({
      principalId: fixture.ownerUserId,
      turn: first.turn,
    });
    expect(oldObservation).toMatchObject({
      status: "observed",
      claim: { state: "revoked" },
    });
    const second = await fixture.store.acquire({
      principalId: fixture.ownerUserId,
      threadId: fixture.threadId,
      operationId: fixture.input.operationId,
      workerId: "worker-expiry-second",
    });
    expect(second).toMatchObject({ status: "acquired" });
    if (second.status !== "acquired") {
      throw new Error("Expected the second worker to reclaim the lease.");
    }
    const [after] = await connection.database
      .select({
        fence: privateRuntimeOperations.fence,
        readThroughSeq: privateRuntimeOperations.readThroughSeq,
        claimedRunStartedAt: privateRuntimeOperations.claimedRunStartedAt,
      })
      .from(privateRuntimeOperations)
      .where(
        eq(privateRuntimeOperations.operationId, fixture.input.operationId),
      );
    const [run] = await connection.database
      .select({ startedAt: privateModelRuns.startedAt })
      .from(privateModelRuns)
      .where(eq(privateModelRuns.id, fixture.input.operationId));
    const oldAgain = await fixture.store.readClaim({
      principalId: fixture.ownerUserId,
      turn: first.turn,
    });
    const newObservation = await fixture.store.readClaim({
      principalId: fixture.ownerUserId,
      turn: second.turn,
    });

    expect(BigInt(second.turn.authority.fence)).toBe(
      BigInt(first.turn.authority.fence) + 1n,
    );
    expect(second.turn.readThroughSeq).toBe(first.turn.readThroughSeq);
    expect(after?.fence).toBe(BigInt(second.turn.authority.fence));
    expect(after?.readThroughSeq).toBe(BigInt(first.turn.readThroughSeq));
    expect(after?.claimedRunStartedAt?.getTime()).toBe(
      before?.claimedRunStartedAt?.getTime(),
    );
    expect(run?.startedAt?.getTime()).toBe(
      before?.claimedRunStartedAt?.getTime(),
    );
    expect(oldAgain).toMatchObject({
      status: "observed",
      claim: { state: "revoked" },
    });
    expect(newObservation).toMatchObject({
      status: "observed",
      claim: { state: "active" },
    });
  });

  it("keeps a claim active after ordinary append but revokes wrong owner and altered C1", async () => {
    if (!connection) throw new Error("Database connection is not initialized.");

    const fixture = await createIsolatedRuntimeFixture("claim-ordinary-append");
    expect(await fixture.store.admit(fixture.input)).toMatchObject({
      status: "admitted",
    });
    const acquired = await fixture.store.acquire({
      principalId: fixture.ownerUserId,
      threadId: fixture.threadId,
      operationId: fixture.input.operationId,
      workerId: "worker-ordinary-append",
    });
    expect(acquired).toMatchObject({ status: "acquired" });
    if (acquired.status !== "acquired") {
      throw new Error("Expected the ordinary-append claim.");
    }
    await appendIsolatedHumanMessage(fixture, "after-claim");

    const active = await fixture.store.readClaim({
      principalId: fixture.ownerUserId,
      turn: acquired.turn,
    });
    const wrongOwner = await fixture.store.readClaim({
      principalId: fixture.otherUserId,
      turn: acquired.turn,
    });
    const tampered = await fixture.store.readClaim({
      principalId: fixture.ownerUserId,
      turn: {
        ...acquired.turn,
        readThroughSeq: String(BigInt(acquired.turn.readThroughSeq) + 1n),
      },
    });
    const [operation] = await connection.database
      .select({
        state: privateRuntimeOperations.state,
        fence: privateRuntimeOperations.fence,
        leaseExpiresAt: privateRuntimeOperations.leaseExpiresAt,
      })
      .from(privateRuntimeOperations)
      .where(
        eq(privateRuntimeOperations.operationId, fixture.input.operationId),
      );
    const [head] = await connection.database
      .select({ fence: privateRuntimeThreadHeads.fence })
      .from(privateRuntimeThreadHeads)
      .where(
        and(
          eq(
            privateRuntimeThreadHeads.fixtureNamespace,
            fixture.fixtureNamespace,
          ),
          eq(privateRuntimeThreadHeads.ownerUserId, fixture.ownerUserId),
          eq(privateRuntimeThreadHeads.threadId, fixture.threadId),
        ),
      );

    expect(active).toMatchObject({
      status: "observed",
      claim: { state: "active" },
    });
    expect(wrongOwner).toMatchObject({ status: "denied" });
    expect(tampered).toMatchObject({
      status: "observed",
      claim: { state: "revoked" },
    });
    expect(operation).toMatchObject({
      state: "preparing",
      fence: BigInt(acquired.turn.authority.fence),
    });
    expect(head?.fence).toBe(BigInt(acquired.turn.authority.fence));
  });

  it("revokes a claim after real archive and cannot reacquire it", async () => {
    if (!connection) throw new Error("Database connection is not initialized.");

    const fixture = await createIsolatedRuntimeFixture("claim-archive", true);
    expect(await fixture.store.admit(fixture.input)).toMatchObject({
      status: "admitted",
    });
    const acquired = await fixture.store.acquire({
      principalId: fixture.ownerUserId,
      threadId: fixture.threadId,
      operationId: fixture.input.operationId,
      workerId: "worker-before-archive",
    });
    expect(acquired).toMatchObject({ status: "acquired" });
    if (acquired.status !== "acquired") {
      throw new Error("Expected a claim before archive.");
    }
    await fixture.service.archiveConversation(
      fixture.ownerUserId,
      fixture.threadId,
      {
        expectedThreadVersion: fixture.model.thread.version,
        expectedEligibilityEpoch: fixture.model.authority.eligibilityEpoch,
      },
      `runtime_archive_${randomUUID()}`,
    );

    const revoked = await fixture.store.readClaim({
      principalId: fixture.ownerUserId,
      turn: acquired.turn,
    });
    const reacquired = await fixture.store.acquire({
      principalId: fixture.ownerUserId,
      threadId: fixture.threadId,
      operationId: fixture.input.operationId,
      workerId: "worker-after-archive",
    });
    const [operation] = await connection.database
      .select({
        state: privateRuntimeOperations.state,
        fence: privateRuntimeOperations.fence,
      })
      .from(privateRuntimeOperations)
      .where(
        eq(privateRuntimeOperations.operationId, fixture.input.operationId),
      );

    expect(revoked).toMatchObject({
      status: "observed",
      claim: { state: "revoked" },
    });
    expect(reacquired).toMatchObject({ status: "authority_changed" });
    expect(operation).toMatchObject({
      state: "cancelled",
      fence: BigInt(acquired.turn.authority.fence),
    });
  });

  it("stops only the exact owned preparation and replays it after a newer fence", async () => {
    if (!connection) throw new Error("Database connection is not initialized.");
    const database = connection.database;

    const fixture = await createIsolatedRuntimeFixture(
      "owned-preparation-stop",
    );
    const workerId = "owned-preparation-worker";
    expect(await fixture.store.admit(fixture.input)).toMatchObject({
      status: "admitted",
    });
    const acquired = await fixture.store.acquire({
      principalId: fixture.ownerUserId,
      threadId: fixture.threadId,
      operationId: fixture.input.operationId,
      workerId,
    });
    expect(acquired).toMatchObject({ status: "acquired" });
    if (acquired.status !== "acquired") {
      throw new Error("Expected the first worker to acquire preparation.");
    }

    const readRows = async (operationId: string) => {
      const [operation] = await database
        .select()
        .from(privateRuntimeOperations)
        .where(
          and(
            eq(
              privateRuntimeOperations.fixtureNamespace,
              fixture.fixtureNamespace,
            ),
            eq(privateRuntimeOperations.operationId, operationId),
          ),
        )
        .limit(1);
      const [run] = await database
        .select()
        .from(privateModelRuns)
        .where(
          and(
            eq(privateModelRuns.fixtureNamespace, fixture.fixtureNamespace),
            eq(privateModelRuns.id, operationId),
          ),
        )
        .limit(1);
      const [head] = await database
        .select()
        .from(privateRuntimeThreadHeads)
        .where(
          and(
            eq(
              privateRuntimeThreadHeads.fixtureNamespace,
              fixture.fixtureNamespace,
            ),
            eq(privateRuntimeThreadHeads.ownerUserId, fixture.ownerUserId),
            eq(privateRuntimeThreadHeads.threadId, fixture.threadId),
          ),
        )
        .limit(1);
      return { operation, run, head };
    };

    const beforeRejectedStops = await readRows(fixture.input.operationId);
    expect(
      await fixture.store.stopOwnedPreparation({
        principalId: fixture.ownerUserId,
        turn: acquired.turn,
        workerId: "different-worker",
      }),
    ).toEqual({ status: "denied" });
    const staleTurn = {
      ...acquired.turn,
      authority: { ...acquired.turn.authority, fence: "0" },
    };
    expect(
      await fixture.store.stopOwnedPreparation({
        principalId: fixture.ownerUserId,
        turn: staleTurn,
        workerId,
      }),
    ).toEqual({ status: "denied" });
    expect(await readRows(fixture.input.operationId)).toEqual(
      beforeRejectedStops,
    );

    const finalized = await fixture.store.stopOwnedPreparation({
      principalId: fixture.ownerUserId,
      turn: acquired.turn,
      workerId,
    });
    expect(finalized).toEqual({
      status: "finalized",
      operationId: fixture.input.operationId,
      failureKind: "runtime_not_dispatched",
    });
    const afterFinalize = await readRows(fixture.input.operationId);
    expect(afterFinalize.operation).toMatchObject({ state: "failed" });
    expect(afterFinalize.run).toMatchObject({
      status: "withheld",
      failureKind: "runtime_not_dispatched",
      inputManifestHash: null,
      startedAt: expect.any(Date),
      completedAt: expect.any(Date),
    });
    if (!beforeRejectedStops.head || !afterFinalize.head) {
      throw new Error("Expected a runtime thread head.");
    }
    expect(afterFinalize.head.fence).toBe(beforeRejectedStops.head.fence + 1n);

    const next = await appendIsolatedHumanMessage(fixture, "after-owned-stop");
    expect(await fixture.store.admit(next.input)).toMatchObject({
      status: "admitted",
    });
    const nextAcquired = await fixture.store.acquire({
      principalId: fixture.ownerUserId,
      threadId: fixture.threadId,
      operationId: next.input.operationId,
      workerId: "next-owned-preparation-worker",
    });
    expect(nextAcquired).toMatchObject({ status: "acquired" });
    if (nextAcquired.status !== "acquired") {
      throw new Error("Expected the next human intent to acquire.");
    }

    const beforeReplay = await readRows(fixture.input.operationId);
    expect(
      await fixture.store.stopOwnedPreparation({
        principalId: fixture.ownerUserId,
        turn: acquired.turn,
        workerId,
      }),
    ).toEqual({
      status: "replayed",
      operationId: fixture.input.operationId,
      failureKind: "runtime_not_dispatched",
    });
    expect(await readRows(fixture.input.operationId)).toEqual(beforeReplay);

    expect(
      await fixture.store.stopOwnedPreparation({
        principalId: fixture.ownerUserId,
        turn: nextAcquired.turn,
        workerId: "next-owned-preparation-worker",
      }),
    ).toMatchObject({ status: "finalized" });
  });

  it("finalizes only an expired zero-B1 preparation and replays without another fence", async () => {
    if (!connection) throw new Error("Database connection is not initialized.");
    const database = connection.database;
    const fixture = await createIsolatedRuntimeFixture(
      "reconcile-expired-zero-b1",
    );
    const shortLeaseStore = createPrivateRuntimeExecutionStore({
      database,
      fixtureNamespace: fixture.fixtureNamespace,
      leaseDurationMs: 1_000,
    });
    expect(await shortLeaseStore.admit(fixture.input)).toMatchObject({
      status: "admitted",
    });
    const acquired = await shortLeaseStore.acquire({
      principalId: fixture.ownerUserId,
      threadId: fixture.threadId,
      operationId: fixture.input.operationId,
      workerId: "expired-zero-b1-original-worker",
    });
    expect(acquired).toMatchObject({ status: "acquired" });
    if (acquired.status !== "acquired") {
      throw new Error("Expected the zero-B1 preparation to be acquired.");
    }

    const readEvidence = async () => {
      const [operation] = await database
        .select()
        .from(privateRuntimeOperations)
        .where(
          and(
            eq(
              privateRuntimeOperations.fixtureNamespace,
              fixture.fixtureNamespace,
            ),
            eq(privateRuntimeOperations.operationId, fixture.input.operationId),
          ),
        )
        .limit(1);
      const [run] = await database
        .select()
        .from(privateModelRuns)
        .where(
          and(
            eq(privateModelRuns.fixtureNamespace, fixture.fixtureNamespace),
            eq(privateModelRuns.id, fixture.input.operationId),
          ),
        )
        .limit(1);
      const [head] = await database
        .select()
        .from(privateRuntimeThreadHeads)
        .where(
          and(
            eq(
              privateRuntimeThreadHeads.fixtureNamespace,
              fixture.fixtureNamespace,
            ),
            eq(privateRuntimeThreadHeads.ownerUserId, fixture.ownerUserId),
            eq(privateRuntimeThreadHeads.threadId, fixture.threadId),
          ),
        )
        .limit(1);
      const graphs = await database
        .select({ graphId: providerOperationGraphs.graphId })
        .from(providerOperationGraphs)
        .where(
          and(
            eq(
              providerOperationGraphs.fixtureNamespace,
              fixture.fixtureNamespace,
            ),
            eq(providerOperationGraphs.operationId, fixture.input.operationId),
          ),
        );
      return { operation, run, head, graphs };
    };

    const before = await readEvidence();
    if (!before.operation || !before.run || !before.head) {
      throw new Error("Expected the complete acquired zero-B1 evidence.");
    }
    expect(before.operation).toMatchObject({ state: "preparing" });
    expect(before.run).toMatchObject({
      status: "withheld",
      failureKind: "pending_execution",
      inputManifestHash: null,
      completedAt: null,
    });
    expect(before.graphs).toEqual([]);

    expect(
      await shortLeaseStore.reconcileOperation({
        principalId: fixture.otherUserId,
        threadId: fixture.threadId,
        operationId: fixture.input.operationId,
      }),
    ).toEqual({ status: "denied" });
    expect(await readEvidence()).toEqual(before);

    expect(
      await shortLeaseStore.reconcileOperation({
        principalId: fixture.ownerUserId,
        threadId: fixture.threadId,
        operationId: fixture.input.operationId,
      }),
    ).toEqual({ status: "not_ready" });
    expect(await readEvidence()).toEqual(before);
    const [liveLease] = await database
      .select({
        active: sql<boolean>`${privateRuntimeOperations.leaseExpiresAt} > clock_timestamp()`,
      })
      .from(privateRuntimeOperations)
      .where(
        and(
          eq(
            privateRuntimeOperations.fixtureNamespace,
            fixture.fixtureNamespace,
          ),
          eq(privateRuntimeOperations.operationId, fixture.input.operationId),
        ),
      );
    expect(liveLease?.active).toBe(true);

    const deadline = Date.now() + 5_000;
    let leaseExpired = false;
    while (Date.now() < deadline) {
      const [lease] = await database
        .select({
          expired: sql<boolean>`${privateRuntimeOperations.leaseExpiresAt} <= clock_timestamp()`,
        })
        .from(privateRuntimeOperations)
        .where(
          and(
            eq(
              privateRuntimeOperations.fixtureNamespace,
              fixture.fixtureNamespace,
            ),
            eq(privateRuntimeOperations.operationId, fixture.input.operationId),
          ),
        );
      if (lease?.expired === true) {
        leaseExpired = true;
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    expect(leaseExpired).toBe(true);

    expect(
      await shortLeaseStore.reconcileOperation({
        principalId: fixture.ownerUserId,
        threadId: fixture.threadId,
        operationId: fixture.input.operationId,
      }),
    ).toEqual({
      status: "finalized",
      operationId: fixture.input.operationId,
      failureKind: "runtime_not_dispatched",
    });
    const afterFinalization = await readEvidence();
    expect(afterFinalization.operation).toMatchObject({
      state: "failed",
      workerId: before.operation.workerId,
      fence: before.operation.fence,
      leaseExpiresAt: before.operation.leaseExpiresAt,
      claimedRunStartedAt: before.operation.claimedRunStartedAt,
    });
    expect(afterFinalization.run).toMatchObject({
      status: "withheld",
      failureKind: "runtime_not_dispatched",
      inputManifestHash: null,
      startedAt: before.run.startedAt,
      completedAt: expect.any(Date),
    });
    expect(afterFinalization.head?.fence).toBe(before.head.fence + 1n);
    expect(afterFinalization.graphs).toEqual([]);

    expect(
      await shortLeaseStore.reconcileOperation({
        principalId: fixture.ownerUserId,
        threadId: fixture.threadId,
        operationId: fixture.input.operationId,
      }),
    ).toEqual({
      status: "replayed",
      operationId: fixture.input.operationId,
      failureKind: "runtime_not_dispatched",
    });
    expect(await readEvidence()).toEqual(afterFinalization);
  });
});
