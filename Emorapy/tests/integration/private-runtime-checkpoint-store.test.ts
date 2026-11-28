import { createHash, randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";

import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { parseDemoSessionEnvironment } from "@/server/config/demo-session-environment";
import {
  createDatabaseConnection,
  type DatabaseConnection,
} from "@/server/data/database";
import { seedFictionalPrincipals } from "@/server/data/fixtures/fictional-principals";
import { privateRuntimeCheckpoints } from "@/server/data/schema";
import { readPrivateContextAuthorityUsing } from "@/server/domain/private/private-context-authority-read-model";
import { createPrivateConversationService } from "@/server/domain/private/private-conversation-service";
import { createPrivateRuntimeCheckpointStore } from "@/server/domain/private/private-runtime-checkpoint-store";
import { createPrivateRuntimeExecutionStore } from "@/server/domain/private/private-runtime-execution-store";
import { privateFutureUseWithdrawalEffectPreviewVersion } from "@/shared/contracts/private-conversation";

describe("private runtime checkpoint store", () => {
  let connection: DatabaseConnection | undefined;
  const environment = parseDemoSessionEnvironment(process.env);

  beforeAll(() => {
    connection = createDatabaseConnection(environment);
  });

  afterAll(async () => {
    await connection?.close();
  });

  async function withCheckpointQueryMetrics<T>(
    pool: DatabaseConnection["pool"],
    action: () => Promise<T>,
    options: Readonly<{
      failOnCheckpointRead?: boolean;
      delayBeforeMutationMs?: number;
    }> = {},
  ): Promise<{
    value: T;
    summaryReadCount: number;
    failedCheckpointReadCount: number;
    delayedMutationCount: number;
  }> {
    const originals = new Map<object, unknown>();
    let summaryReadCount = 0;
    let failedCheckpointReadCount = 0;
    let delayedMutationCount = 0;
    const intercept = (target: object) => {
      if (originals.has(target)) return;
      const original = Reflect.get(target, "query");
      if (typeof original !== "function") return;
      originals.set(target, original);
      Reflect.set(target, "query", function (...args: unknown[]) {
        const queryText =
          typeof args[0] === "string"
            ? args[0]
            : ((args[0] as { text?: string } | undefined)?.text ?? "");
        const normalized = queryText.toLowerCase().replace(/\s+/g, " ");
        const isCheckpointQuery = normalized.includes(
          '"private_runtime_checkpoints"',
        );
        const selection = normalized.match(/select[\s\S]*?from/);
        if (selection?.[0].includes('"summary"') && isCheckpointQuery) {
          summaryReadCount += 1;
        }
        if (
          options.failOnCheckpointRead &&
          isCheckpointQuery &&
          normalized.trimStart().startsWith("select")
        ) {
          failedCheckpointReadCount += 1;
          throw new Error("synthetic checkpoint metadata query fault");
        }
        const isCheckpointMutation =
          isCheckpointQuery &&
          (normalized.includes("insert into") ||
            normalized.includes("update "));
        if (
          options.delayBeforeMutationMs !== undefined &&
          isCheckpointMutation &&
          delayedMutationCount === 0
        ) {
          delayedMutationCount += 1;
          const seconds = options.delayBeforeMutationMs / 1_000;
          return Promise.resolve(
            Reflect.apply(original, target, [`select pg_sleep(${seconds})`]),
          ).then(() => Reflect.apply(original, target, args));
        }
        const result = Reflect.apply(original, target, args);
        return result;
      });
    };
    const onConnect = (client: object) => intercept(client);
    const onAcquire = (client: object) => intercept(client);
    intercept(pool);
    pool.on("connect", onConnect);
    pool.on("acquire", onAcquire);
    try {
      return {
        value: await action(),
        summaryReadCount,
        failedCheckpointReadCount,
        delayedMutationCount,
      };
    } finally {
      pool.off("connect", onConnect);
      pool.off("acquire", onAcquire);
      for (const [target, original] of originals) {
        Reflect.set(target, "query", original);
      }
    }
  }

  async function claimTrigger(
    fixtureNamespace: string,
    ownerUserId: string,
    threadId: string,
    sourceMessageId: string,
    label: string,
    leaseDurationMs = 30_000,
  ) {
    if (!connection) throw new Error("Database connection is not initialized.");

    const model = await readPrivateContextAuthorityUsing(connection.database, {
      fixtureNamespace,
      ownerUserId,
      threadId,
    });
    const pendingRun = model.modelRunSourceBindings.find(
      (binding) =>
        binding.sourceMessageId === sourceMessageId &&
        binding.status === "withheld",
    );
    if (!pendingRun) throw new Error("Expected a pending conversation run.");

    const executionStore = createPrivateRuntimeExecutionStore({
      database: connection.database,
      fixtureNamespace,
      leaseDurationMs,
    });
    const admissionInput = {
      principalId: ownerUserId,
      threadId,
      operationId: pendingRun.runId,
      operationKey: `checkpoint_${randomUUID()}`,
      requestDigest: createHash("sha256")
        .update(`private-checkpoint-request:${randomUUID()}`)
        .digest("hex"),
      runtimeRevision: "runtime-v1",
      policyRevision: "policy-v1",
      expectedEpoch: model.authority.continuityEpoch,
    } as const;

    expect(await executionStore.admit(admissionInput)).toMatchObject({
      status: "admitted",
    });
    const acquired = await executionStore.acquire({
      principalId: ownerUserId,
      threadId,
      operationId: pendingRun.runId,
      workerId: `checkpoint-${label}`,
    });
    if (acquired.status !== "acquired") {
      throw new Error("Expected the pending operation to be claimed.");
    }
    return {
      turn: acquired.turn,
      operationId: pendingRun.runId,
      executionStore,
    } as const;
  }

  async function createActiveFixture(
    label: string,
    options: Readonly<{
      legacyAssistant?: boolean;
      leaseDurationMs?: number;
      prefixHumanCount?: number;
    }> = {},
  ) {
    if (!connection) throw new Error("Database connection is not initialized.");

    const fixtureNamespace = `${environment.DEMO_FIXTURE_NAMESPACE}-checkpoint-${label}-${randomUUID()}`;
    const [owner, otherOwner] = await seedFictionalPrincipals(
      connection.database,
      fixtureNamespace,
    );
    if (!owner || !otherOwner) {
      throw new Error("Expected two fictional principals.");
    }

    const service = createPrivateConversationService({
      database: connection.database,
      fixtureNamespace,
      privateLifecycleEnabled: true,
    });
    let thread = await service.getOrCreateDailyThread(owner.id);
    const first = await service.appendHumanMessage(owner.id, thread.id, {
      text: `Private checkpoint fixture ${label} prefix ${randomUUID()}`,
      clientMessageId: `checkpoint_${randomUUID()}`,
      expectedThreadVersion: thread.version,
    });
    const prefixSources = [first.messageId];
    for (let index = 1; index < (options.prefixHumanCount ?? 1); index += 1) {
      thread = await service.getOrCreateDailyThread(owner.id);
      const prior = await service.appendHumanMessage(owner.id, thread.id, {
        text: `Private checkpoint fixture ${label} prior ${index} ${randomUUID()}`,
        clientMessageId: `checkpoint_${randomUUID()}`,
        expectedThreadVersion: thread.version,
      });
      prefixSources.push(prior.messageId);
    }
    if (options.legacyAssistant) {
      await service.runPrivateReflection(owner.id, thread.id, first.messageId);
    }
    thread = await service.getOrCreateDailyThread(owner.id);
    const trigger = await service.appendHumanMessage(owner.id, thread.id, {
      text: `Private checkpoint fixture ${label} trigger ${randomUUID()}`,
      clientMessageId: `checkpoint_${randomUUID()}`,
      expectedThreadVersion: thread.version,
    });
    const model = await readPrivateContextAuthorityUsing(connection.database, {
      fixtureNamespace,
      ownerUserId: owner.id,
      threadId: thread.id,
    });
    const active = await claimTrigger(
      fixtureNamespace,
      owner.id,
      thread.id,
      trigger.messageId,
      label,
      options.leaseDurationMs,
    );

    return {
      fixtureNamespace,
      ownerUserId: owner.id,
      otherOwnerUserId: otherOwner.id,
      threadId: thread.id,
      firstSourceId: first.messageId,
      prefixEndSourceId: prefixSources[prefixSources.length - 1]!,
      triggerSourceId: trigger.messageId,
      firstSeq: String(
        model.messages.find(({ id }) => id === first.messageId)!.threadSequence,
      ),
      prefixEndSeq: String(
        model.messages.find(
          ({ id }) => id === prefixSources[prefixSources.length - 1],
        )!.threadSequence,
      ),
      turn: active.turn,
      operationId: active.operationId,
      executionStore: active.executionStore,
      leaseDurationMs: options.leaseDurationMs ?? 30_000,
      service,
    } as const;
  }

  function createStore(fixtureNamespace: string) {
    if (!connection) throw new Error("Database connection is not initialized.");
    return createPrivateRuntimeCheckpointStore({
      database: connection.database,
      fixtureNamespace,
      supportedPublicationRuntimeRevisions: ["runtime-v1"],
    });
  }

  it("prepares, commits, and reloads across store instances while denying another owner", async () => {
    if (!connection) throw new Error("Database connection is not initialized.");

    const fixture = await createActiveFixture("prepare-load");
    const store = createStore(fixture.fixtureNamespace);
    const denied = await store.prepare({
      principalId: fixture.otherOwnerUserId,
      turn: fixture.turn,
      throughSeq: fixture.firstSeq,
    });
    expect(denied).toEqual({ status: "denied" });
    const before = await connection.database
      .select({ id: privateRuntimeCheckpoints.id })
      .from(privateRuntimeCheckpoints)
      .where(
        and(
          eq(
            privateRuntimeCheckpoints.fixtureNamespace,
            fixture.fixtureNamespace,
          ),
          eq(privateRuntimeCheckpoints.ownerUserId, fixture.ownerUserId),
          eq(privateRuntimeCheckpoints.threadId, fixture.threadId),
        ),
      );
    expect(before).toEqual([]);

    const prepared = await store.prepare({
      principalId: fixture.ownerUserId,
      turn: fixture.turn,
      throughSeq: fixture.firstSeq,
    });
    expect(prepared.status).toBe("prepared");
    if (prepared.status !== "prepared") {
      throw new Error("Expected a prepared checkpoint proposal.");
    }
    expect(prepared.proposal).toMatchObject({
      throughSeq: fixture.firstSeq,
      expectedRevision: null,
      sourceRefs: [{ sourceId: fixture.firstSourceId, seq: fixture.firstSeq }],
    });

    const candidate = {
      summary: "Synthetic checkpoint summary for storage verification.",
      quality: "complete" as const,
      gaps: [],
    };
    const committed = await store.commit({
      principalId: fixture.ownerUserId,
      proposal: prepared.proposal,
      candidate,
    });
    expect(committed.status).toBe("committed");
    if (committed.status !== "committed") {
      throw new Error("Expected the checkpoint to commit.");
    }
    expect(committed.checkpoint).toMatchObject({
      revision: "1",
      throughSeq: fixture.firstSeq,
      summary: candidate.summary,
      sourceRefs: prepared.proposal.sourceRefs,
      quality: "complete",
      gaps: [],
    });

    const deniedLoad = await withCheckpointQueryMetrics(connection.pool, () =>
      createStore(fixture.fixtureNamespace).load({
        principalId: fixture.otherOwnerUserId,
        turn: fixture.turn,
      }),
    );
    expect(deniedLoad.value).toEqual({ status: "denied" });
    expect(deniedLoad.summaryReadCount).toBe(0);

    const reloaded = await withCheckpointQueryMetrics(connection.pool, () =>
      createStore(fixture.fixtureNamespace).load({
        principalId: fixture.ownerUserId,
        turn: fixture.turn,
      }),
    );
    expect(reloaded.value).toEqual({
      status: "found",
      checkpoint: committed.checkpoint,
      readStamp: {
        viewDigest: expect.stringMatching(/^[a-f0-9]{64}$/),
        readThroughSeq: fixture.turn.readThroughSeq,
      },
    });
    expect(reloaded.summaryReadCount).toBe(1);
  });

  it("loads a committed checkpoint from a separate Node process", async () => {
    const fixture = await createActiveFixture("cross-process");
    const store = createStore(fixture.fixtureNamespace);
    const prepared = await store.prepare({
      principalId: fixture.ownerUserId,
      turn: fixture.turn,
      throughSeq: fixture.firstSeq,
    });
    if (prepared.status !== "prepared") {
      throw new Error("Expected a checkpoint proposal for child-process load.");
    }

    const candidate = {
      summary: "Synthetic checkpoint restored by a separate process.",
      quality: "complete" as const,
      gaps: [],
    };
    const committed = await store.commit({
      principalId: fixture.ownerUserId,
      proposal: prepared.proposal,
      candidate,
    });
    if (committed.status !== "committed") {
      throw new Error("Expected the parent process to commit the checkpoint.");
    }

    const input = {
      fixtureNamespace: fixture.fixtureNamespace,
      principalId: fixture.ownerUserId,
      turn: fixture.turn,
    };
    const childSource = String.raw`
import { createHash } from "node:crypto";
import { parseDemoSessionEnvironment } from "./src/server/config/demo-session-environment.ts";
import { createDatabaseConnection } from "./src/server/data/database.ts";
import { createPrivateRuntimeCheckpointStore } from "./src/server/domain/private/private-runtime-checkpoint-store.ts";

const input = ${JSON.stringify(input)};
let connection;
try {
  const environment = parseDemoSessionEnvironment(process.env);
  connection = createDatabaseConnection(environment);
  const store = createPrivateRuntimeCheckpointStore({
    database: connection.database,
    fixtureNamespace: input.fixtureNamespace,
    supportedPublicationRuntimeRevisions: ["runtime-v1"],
  });
  const result = await store.load({
    principalId: input.principalId,
    turn: input.turn,
  });
  if (result.status !== "found") {
    process.stdout.write(JSON.stringify({ status: result.status }) + "\n");
  } else {
    process.stdout.write(JSON.stringify({
      status: result.status,
      id: result.checkpoint.id,
      revision: result.checkpoint.revision,
      summarySha256: createHash("sha256")
        .update(result.checkpoint.summary, "utf8")
        .digest("hex"),
    }) + "\n");
  }
} catch (error) {
  const caught = error && typeof error === "object" ? error : {};
  const name = typeof caught.name === "string" && /^[A-Za-z][A-Za-z0-9]*$/.test(caught.name)
    ? caught.name
    : "Error";
  const code = typeof caught.code === "string" && /^[A-Z0-9_]+$/.test(caught.code)
    ? caught.code
    : null;
  process.stdout.write(JSON.stringify({ status: "child_error", name, code }) + "\n");
  process.exitCode = 1;
} finally {
  await connection?.close().catch(() => {
    process.exitCode = 1;
  });
}
`;
    const child = spawnSync(
      process.execPath,
      ["--import", "tsx", "--input-type=module"],
      {
        cwd: process.cwd(),
        env: {
          PATH: "/opt/homebrew/opt/node@24/bin:/opt/homebrew/bin:/usr/bin:/bin",
          NODE_ENV: "test",
          APP_ENV: environment.APP_ENV,
          APP_BASE_URL: "http://127.0.0.1:3000",
          LOG_LEVEL: "error",
          DEMO_FIXTURE_NAMESPACE: environment.DEMO_FIXTURE_NAMESPACE,
          MODEL_PROVIDER: "fake",
          SESSION_SIGNING_SECRET: environment.SESSION_SIGNING_SECRET,
          DATABASE_URL: environment.DATABASE_URL,
        },
        encoding: "utf8",
        stdio: ["pipe", "pipe", "ignore"],
        timeout: 30_000,
        maxBuffer: 16 * 1024,
        input: childSource,
      },
    );
    if (child.error || child.status !== 0) {
      let errorClass = "unknown";
      try {
        const childFailure = JSON.parse(child.stdout.trim()) as {
          status?: unknown;
          name?: unknown;
          code?: unknown;
        };
        if (childFailure.status === "child_error") {
          const name =
            typeof childFailure.name === "string" ? childFailure.name : "Error";
          const code =
            typeof childFailure.code === "string"
              ? `/${childFailure.code}`
              : "";
          errorClass = `${name}${code}`;
        }
      } catch {
        if (
          child.error &&
          "code" in child.error &&
          typeof child.error.code === "string"
        ) {
          errorClass = child.error.code;
        }
      }
      throw new Error(`Checkpoint child process failed (${errorClass}).`);
    }
    const outputLines = child.stdout.trim().split(/\r?\n/);
    expect(outputLines).toHaveLength(1);
    expect(JSON.parse(outputLines[0]!)).toEqual({
      status: "found",
      id: committed.checkpoint.id,
      revision: committed.checkpoint.revision,
      summarySha256: createHash("sha256")
        .update(candidate.summary, "utf8")
        .digest("hex"),
    });
    expect(child.stdout).not.toContain(candidate.summary);
    expect(child.stdout).not.toContain(environment.DATABASE_URL);
    expect(child.stdout).not.toContain(environment.SESSION_SIGNING_SECRET);
  });

  it("replays the same commit as noop and rejects a stale expected revision", async () => {
    if (!connection) throw new Error("Database connection is not initialized.");

    const fixture = await createActiveFixture("cas-replay");
    const store = createStore(fixture.fixtureNamespace);
    const firstPreparation = await store.prepare({
      principalId: fixture.ownerUserId,
      turn: fixture.turn,
      throughSeq: fixture.firstSeq,
    });
    if (firstPreparation.status !== "prepared") {
      throw new Error("Expected the initial checkpoint proposal.");
    }
    const firstCandidate = {
      summary: "First committed synthetic checkpoint.",
      quality: "complete" as const,
      gaps: [],
    };
    const firstCommit = await store.commit({
      principalId: fixture.ownerUserId,
      proposal: firstPreparation.proposal,
      candidate: firstCandidate,
    });
    expect(firstCommit).toMatchObject({ status: "committed" });

    const replay = await withCheckpointQueryMetrics(connection.pool, () =>
      store.commit({
        principalId: fixture.ownerUserId,
        proposal: firstPreparation.proposal,
        candidate: firstCandidate,
      }),
    );
    expect(replay.value).toMatchObject({ status: "noop" });
    expect(replay.summaryReadCount).toBe(1);

    const firstRow = await connection.database
      .select({
        id: privateRuntimeCheckpoints.id,
        revision: privateRuntimeCheckpoints.revision,
        createdAt: privateRuntimeCheckpoints.createdAt,
        summary: privateRuntimeCheckpoints.summary,
      })
      .from(privateRuntimeCheckpoints)
      .where(
        and(
          eq(
            privateRuntimeCheckpoints.fixtureNamespace,
            fixture.fixtureNamespace,
          ),
          eq(privateRuntimeCheckpoints.ownerUserId, fixture.ownerUserId),
          eq(privateRuntimeCheckpoints.threadId, fixture.threadId),
        ),
      );
    expect(firstRow).toHaveLength(1);

    const stalePreparation = await store.prepare({
      principalId: fixture.ownerUserId,
      turn: fixture.turn,
      throughSeq: fixture.firstSeq,
    });
    expect(stalePreparation.status).toBe("prepared");
    if (stalePreparation.status !== "prepared") {
      throw new Error("Expected a proposal at revision one.");
    }
    expect(stalePreparation.proposal.expectedRevision).toBe("1");
    const nextCommit = await store.commit({
      principalId: fixture.ownerUserId,
      proposal: stalePreparation.proposal,
      candidate: {
        summary: "Second synthetic checkpoint revision.",
        quality: "complete",
        gaps: [],
      },
    });
    expect(nextCommit).toMatchObject({
      status: "committed",
      checkpoint: { revision: "2" },
    });

    const stale = await withCheckpointQueryMetrics(connection.pool, () =>
      store.commit({
        principalId: fixture.ownerUserId,
        proposal: stalePreparation.proposal,
        candidate: {
          summary: "Stale synthetic checkpoint proposal.",
          quality: "complete",
          gaps: [],
        },
      }),
    );
    expect(stale.value).toEqual({ status: "stale" });
    expect(stale.summaryReadCount).toBe(0);

    const finalRow = await connection.database
      .select({
        id: privateRuntimeCheckpoints.id,
        revision: privateRuntimeCheckpoints.revision,
        createdAt: privateRuntimeCheckpoints.createdAt,
        summary: privateRuntimeCheckpoints.summary,
      })
      .from(privateRuntimeCheckpoints)
      .where(
        and(
          eq(
            privateRuntimeCheckpoints.fixtureNamespace,
            fixture.fixtureNamespace,
          ),
          eq(privateRuntimeCheckpoints.ownerUserId, fixture.ownerUserId),
          eq(privateRuntimeCheckpoints.threadId, fixture.threadId),
        ),
      );
    expect(finalRow).toHaveLength(1);
    expect(finalRow[0]?.id).toBe(firstRow[0]?.id);
    expect(finalRow[0]?.createdAt).toEqual(firstRow[0]?.createdAt);
    expect(finalRow[0]?.revision).toBe(2n);
    expect(finalRow[0]?.summary).toBe("Second synthetic checkpoint revision.");
  });

  it("keeps a checkpoint loadable after a later append", async () => {
    if (!connection) throw new Error("Database connection is not initialized.");

    const fixture = await createActiveFixture("append");
    const store = createStore(fixture.fixtureNamespace);
    const prepared = await store.prepare({
      principalId: fixture.ownerUserId,
      turn: fixture.turn,
      throughSeq: fixture.firstSeq,
    });
    if (prepared.status !== "prepared") {
      throw new Error("Expected an initial checkpoint proposal.");
    }
    const committed = await store.commit({
      principalId: fixture.ownerUserId,
      proposal: prepared.proposal,
      candidate: {
        summary: "Stable prefix after append.",
        quality: "complete",
        gaps: [],
      },
    });
    expect(committed).toMatchObject({ status: "committed" });

    const thread = await fixture.service.getOrCreateDailyThread(
      fixture.ownerUserId,
    );
    await fixture.service.appendHumanMessage(fixture.ownerUserId, thread.id, {
      text: `Private checkpoint append ${randomUUID()}`,
      clientMessageId: `checkpoint_${randomUUID()}`,
      expectedThreadVersion: thread.version,
    });
    const loaded = await withCheckpointQueryMetrics(connection.pool, () =>
      createStore(fixture.fixtureNamespace).load({
        principalId: fixture.ownerUserId,
        turn: fixture.turn,
      }),
    );
    expect(loaded.value).toMatchObject({ status: "found" });
    expect(loaded.summaryReadCount).toBe(1);
  });

  it("rebuilds an excluded terminal prefix after withdrawal under a new claim", async () => {
    if (!connection) throw new Error("Database connection is not initialized.");

    const fixture = await createActiveFixture("withdraw-rebuild", {
      legacyAssistant: true,
    });
    const model = await readPrivateContextAuthorityUsing(connection.database, {
      fixtureNamespace: fixture.fixtureNamespace,
      ownerUserId: fixture.ownerUserId,
      threadId: fixture.threadId,
    });
    const excludedAssistant = model.messages.find(
      ({ authorType }) => authorType === "private_ai",
    );
    const firstHuman = model.messages.find(
      ({ id }) => id === fixture.firstSourceId,
    );
    if (!excludedAssistant || !firstHuman) {
      throw new Error("Expected the human prefix and legacy assistant row.");
    }
    const boundarySeq = String(excludedAssistant.threadSequence);
    const store = createStore(fixture.fixtureNamespace);
    const prepared = await store.prepare({
      principalId: fixture.ownerUserId,
      turn: fixture.turn,
      throughSeq: boundarySeq,
    });
    expect(prepared.status).toBe("prepared");
    if (prepared.status !== "prepared") {
      throw new Error("Expected the known excluded terminal boundary.");
    }
    expect(
      prepared.proposal.sourceRefs.map(({ sourceId }) => sourceId),
    ).toEqual([fixture.firstSourceId]);
    const committed = await store.commit({
      principalId: fixture.ownerUserId,
      proposal: prepared.proposal,
      candidate: {
        summary: "Synthetic summary before withdrawal.",
        quality: "complete",
        gaps: [],
      },
    });
    expect(committed).toMatchObject({ status: "committed" });

    await fixture.service.withdrawMessageFutureUse(
      fixture.ownerUserId,
      firstHuman.id,
      {
        effectPreviewVersion: privateFutureUseWithdrawalEffectPreviewVersion,
        expectedThreadId: fixture.threadId,
        expectedMessageVersion: firstHuman.version,
        expectedFutureModelUseState: "eligible",
        expectedFutureModelUseVersion: firstHuman.futureModelUseVersion,
        expectedEligibilityEpoch: model.authority.eligibilityEpoch,
      },
      `checkpoint_withdraw_${randomUUID()}`,
    );
    const oldClaimAcquire = await fixture.executionStore.acquire({
      principalId: fixture.ownerUserId,
      threadId: fixture.threadId,
      operationId: fixture.operationId,
      workerId: "checkpoint-withdraw-reconcile",
    });
    expect(oldClaimAcquire).toMatchObject({ status: "authority_changed" });

    const thread = await fixture.service.getOrCreateDailyThread(
      fixture.ownerUserId,
    );
    const nextHuman = await fixture.service.appendHumanMessage(
      fixture.ownerUserId,
      thread.id,
      {
        text: `Private checkpoint replacement trigger ${randomUUID()}`,
        clientMessageId: `checkpoint_${randomUUID()}`,
        expectedThreadVersion: thread.version,
      },
    );
    const nextClaim = await claimTrigger(
      fixture.fixtureNamespace,
      fixture.ownerUserId,
      fixture.threadId,
      nextHuman.messageId,
      "withdraw-rebuild-next",
    );

    const loadAfterWithdrawal = await withCheckpointQueryMetrics(
      connection.pool,
      () =>
        createStore(fixture.fixtureNamespace).load({
          principalId: fixture.ownerUserId,
          turn: nextClaim.turn,
        }),
    );
    expect(loadAfterWithdrawal.value).toEqual({
      status: "rebuild_required",
      expectedRevision: "1",
      reason: "source_changed",
      readStamp: {
        viewDigest: expect.stringMatching(/^[a-f0-9]{64}$/),
        readThroughSeq: nextClaim.turn.readThroughSeq,
      },
    });
    expect(loadAfterWithdrawal.summaryReadCount).toBe(0);

    const afterWithdrawalModel = await readPrivateContextAuthorityUsing(
      connection.database,
      {
        fixtureNamespace: fixture.fixtureNamespace,
        ownerUserId: fixture.ownerUserId,
        threadId: fixture.threadId,
      },
    );
    const stillEligibleHuman = afterWithdrawalModel.messages.find(
      ({ id }) => id === fixture.triggerSourceId,
    );
    if (!stillEligibleHuman) {
      throw new Error("Expected the non-withdrawn human prefix row.");
    }
    const replacementPreparation = await createStore(
      fixture.fixtureNamespace,
    ).prepare({
      principalId: fixture.ownerUserId,
      turn: nextClaim.turn,
      throughSeq: String(stillEligibleHuman.threadSequence),
    });
    expect(replacementPreparation).toMatchObject({
      status: "prepared",
      proposal: { expectedRevision: "1" },
    });
    if (replacementPreparation.status !== "prepared") {
      throw new Error("Expected the replacement prefix proposal.");
    }
    const replacementCommit = await createStore(
      fixture.fixtureNamespace,
    ).commit({
      principalId: fixture.ownerUserId,
      proposal: replacementPreparation.proposal,
      candidate: {
        summary:
          "Synthetic summary rebuilt from the remaining eligible source.",
        quality: "complete",
        gaps: [],
      },
    });
    expect(replacementCommit).toMatchObject({
      status: "committed",
      checkpoint: { revision: "2" },
    });
  });

  it("redivides known-changed checkpoint coverage to a smaller proven prefix", async () => {
    if (!connection) throw new Error("Database connection is not initialized.");

    const fixture = await createActiveFixture("coverage-repartition", {
      prefixHumanCount: 3,
    });
    const beforeWithdrawal = await readPrivateContextAuthorityUsing(
      connection.database,
      {
        fixtureNamespace: fixture.fixtureNamespace,
        ownerUserId: fixture.ownerUserId,
        threadId: fixture.threadId,
      },
    );
    const oldPrefixRows = beforeWithdrawal.messages
      .filter(
        (message) =>
          message.authorType === "human" &&
          BigInt(message.threadSequence) <= BigInt(fixture.prefixEndSeq),
      )
      .sort((left, right) => left.threadSequence - right.threadSequence);
    expect(oldPrefixRows).toHaveLength(3);
    const withdrawnRow = oldPrefixRows[2];
    if (!withdrawnRow) throw new Error("Expected the final prefix human row.");

    const store = createStore(fixture.fixtureNamespace);
    const oldPreparation = await store.prepare({
      principalId: fixture.ownerUserId,
      turn: fixture.turn,
      throughSeq: fixture.prefixEndSeq,
    });
    if (oldPreparation.status !== "prepared") {
      throw new Error("Expected a checkpoint proposal for the old prefix.");
    }
    expect(
      oldPreparation.proposal.sourceRefs.map(({ sourceId }) => sourceId),
    ).toEqual(oldPrefixRows.map(({ id }) => id));
    const oldCommit = await store.commit({
      principalId: fixture.ownerUserId,
      proposal: oldPreparation.proposal,
      candidate: {
        summary: "Synthetic summary covering the original three sources.",
        quality: "complete",
        gaps: [],
      },
    });
    if (oldCommit.status !== "committed") {
      throw new Error("Expected the initial checkpoint commit.");
    }

    await fixture.service.withdrawMessageFutureUse(
      fixture.ownerUserId,
      withdrawnRow.id,
      {
        effectPreviewVersion: privateFutureUseWithdrawalEffectPreviewVersion,
        expectedThreadId: fixture.threadId,
        expectedMessageVersion: withdrawnRow.version,
        expectedFutureModelUseState: "eligible",
        expectedFutureModelUseVersion: withdrawnRow.futureModelUseVersion,
        expectedEligibilityEpoch: beforeWithdrawal.authority.eligibilityEpoch,
      },
      `checkpoint_repartition_withdraw_${randomUUID()}`,
    );
    expect(
      await fixture.executionStore.acquire({
        principalId: fixture.ownerUserId,
        threadId: fixture.threadId,
        operationId: fixture.operationId,
        workerId: "checkpoint-repartition-reconcile",
      }),
    ).toMatchObject({ status: "authority_changed" });

    const thread = await fixture.service.getOrCreateDailyThread(
      fixture.ownerUserId,
    );
    const nextHuman = await fixture.service.appendHumanMessage(
      fixture.ownerUserId,
      thread.id,
      {
        text: `Private checkpoint post-withdrawal trigger ${randomUUID()}`,
        clientMessageId: `checkpoint_${randomUUID()}`,
        expectedThreadVersion: thread.version,
      },
    );
    const nextClaim = await claimTrigger(
      fixture.fixtureNamespace,
      fixture.ownerUserId,
      fixture.threadId,
      nextHuman.messageId,
      "coverage-repartition-next",
    );
    expect(BigInt(nextClaim.turn.trigger.source.seq)).toBeGreaterThan(
      BigInt(fixture.prefixEndSeq),
    );
    expect(
      await store.load({
        principalId: fixture.ownerUserId,
        turn: nextClaim.turn,
      }),
    ).toMatchObject({
      status: "rebuild_required",
      expectedRevision: "1",
      reason: "source_changed",
    });

    const smallerPreparation = await store.prepare({
      principalId: fixture.ownerUserId,
      turn: nextClaim.turn,
      throughSeq: fixture.firstSeq,
    });
    expect(smallerPreparation).toMatchObject({
      status: "prepared",
      proposal: {
        expectedRevision: "1",
        throughSeq: fixture.firstSeq,
        sourceRefs: [
          expect.objectContaining({ sourceId: fixture.firstSourceId }),
        ],
      },
    });
  });

  it("does not rewind a valid stored prefix even when caller supplies its revision", async () => {
    if (!connection) throw new Error("Database connection is not initialized.");

    const fixture = await createActiveFixture("valid-prefix-no-rewind", {
      prefixHumanCount: 3,
    });
    const store = createStore(fixture.fixtureNamespace);
    const lowerPreparation = await store.prepare({
      principalId: fixture.ownerUserId,
      turn: fixture.turn,
      throughSeq: fixture.firstSeq,
    });
    const validPreparation = await store.prepare({
      principalId: fixture.ownerUserId,
      turn: fixture.turn,
      throughSeq: fixture.prefixEndSeq,
    });
    if (
      lowerPreparation.status !== "prepared" ||
      validPreparation.status !== "prepared"
    ) {
      throw new Error("Expected both proposals before a checkpoint exists.");
    }
    const committed = await store.commit({
      principalId: fixture.ownerUserId,
      proposal: validPreparation.proposal,
      candidate: {
        summary: "Synthetic valid checkpoint through three sources.",
        quality: "complete",
        gaps: [],
      },
    });
    if (committed.status !== "committed") {
      throw new Error("Expected the valid checkpoint commit.");
    }
    expect(committed).toMatchObject({
      status: "committed",
      checkpoint: { throughSeq: fixture.prefixEndSeq, revision: "1" },
    });

    expect(
      await store.prepare({
        principalId: fixture.ownerUserId,
        turn: fixture.turn,
        throughSeq: fixture.firstSeq,
      }),
    ).toEqual({ status: "invalid_prefix" });
    const staleCommit = await withCheckpointQueryMetrics(connection.pool, () =>
      store.commit({
        principalId: fixture.ownerUserId,
        proposal: {
          ...lowerPreparation.proposal,
          expectedRevision: committed.checkpoint.revision,
        },
        candidate: {
          summary: "This lower proposal cannot replace a valid prefix.",
          quality: "complete",
          gaps: [],
        },
      }),
    );
    expect(staleCommit.value).toEqual({ status: "stale" });
    expect(staleCommit.summaryReadCount).toBe(0);
  });

  it("rejects invalid candidates and forged proof fields without writing", async () => {
    if (!connection) throw new Error("Database connection is not initialized.");

    const fixture = await createActiveFixture("invalid-candidate");
    const store = createStore(fixture.fixtureNamespace);
    const prepared = await store.prepare({
      principalId: fixture.ownerUserId,
      turn: fixture.turn,
      throughSeq: fixture.firstSeq,
    });
    if (prepared.status !== "prepared") {
      throw new Error("Expected a checkpoint proposal.");
    }

    const invalidCandidates = [
      { summary: "   ", quality: "complete", gaps: [] },
      {
        summary: "Degraded is not a checkpoint candidate.",
        quality: "degraded",
        gaps: [],
      },
      {
        summary: "A candidate with a gap is not complete.",
        quality: "complete",
        gaps: [{ kind: "withdrawn", sourceIds: [], disposition: "stop" }],
      },
    ];
    for (const candidate of invalidCandidates) {
      expect(
        await store.commit({
          principalId: fixture.ownerUserId,
          proposal: prepared.proposal,
          candidate,
        }),
      ).toEqual({ status: "invalid_candidate" });
    }

    const forgedSourceRefs = prepared.proposal.sourceRefs.map((ref) => ({
      ...ref,
      sourceId: "00000000-0000-4000-8000-000000000001",
    }));
    expect(
      await store.commit({
        principalId: fixture.ownerUserId,
        proposal: { ...prepared.proposal, sourceRefs: forgedSourceRefs },
        candidate: {
          summary: "Forged refs should be stale.",
          quality: "complete",
          gaps: [],
        },
      }),
    ).toEqual({ status: "stale" });
    expect(
      await store.commit({
        principalId: fixture.ownerUserId,
        proposal: { ...prepared.proposal, prefixDigest: "b".repeat(64) },
        candidate: {
          summary: "Forged digest should be stale.",
          quality: "complete",
          gaps: [],
        },
      }),
    ).toEqual({ status: "stale" });

    const rows = await connection.database
      .select({ id: privateRuntimeCheckpoints.id })
      .from(privateRuntimeCheckpoints)
      .where(
        and(
          eq(
            privateRuntimeCheckpoints.fixtureNamespace,
            fixture.fixtureNamespace,
          ),
          eq(privateRuntimeCheckpoints.ownerUserId, fixture.ownerUserId),
          eq(privateRuntimeCheckpoints.threadId, fixture.threadId),
        ),
      );
    expect(rows).toEqual([]);
  });

  it("rejects trigger-covered rewinds without selecting their summary", async () => {
    if (!connection) throw new Error("Database connection is not initialized.");

    const fixture = await createActiveFixture("trigger-covered", {
      prefixHumanCount: 2,
    });
    const store = createStore(fixture.fixtureNamespace);
    const lowerPreparation = await store.prepare({
      principalId: fixture.ownerUserId,
      turn: fixture.turn,
      throughSeq: fixture.firstSeq,
    });
    const prepared = await store.prepare({
      principalId: fixture.ownerUserId,
      turn: fixture.turn,
      throughSeq: fixture.prefixEndSeq,
    });
    if (
      lowerPreparation.status !== "prepared" ||
      prepared.status !== "prepared"
    ) {
      throw new Error("Expected both proposals before a checkpoint exists.");
    }
    const committed = await store.commit({
      principalId: fixture.ownerUserId,
      proposal: prepared.proposal,
      candidate: {
        summary: "Synthetic summary before trigger coverage mutation.",
        quality: "complete",
        gaps: [],
      },
    });
    expect(committed.status).toBe("committed");
    await connection.database
      .update(privateRuntimeCheckpoints)
      .set({ throughSeq: BigInt(fixture.turn.trigger.source.seq) })
      .where(
        and(
          eq(
            privateRuntimeCheckpoints.fixtureNamespace,
            fixture.fixtureNamespace,
          ),
          eq(privateRuntimeCheckpoints.ownerUserId, fixture.ownerUserId),
          eq(privateRuntimeCheckpoints.threadId, fixture.threadId),
        ),
      );

    expect(
      await store.prepare({
        principalId: fixture.ownerUserId,
        turn: fixture.turn,
        throughSeq: fixture.firstSeq,
      }),
    ).toEqual({ status: "invalid_prefix" });
    expect(
      await store.commit({
        principalId: fixture.ownerUserId,
        proposal: lowerPreparation.proposal,
        candidate: {
          summary: "A trigger-covered checkpoint cannot be rewound.",
          quality: "complete",
          gaps: [],
        },
      }),
    ).toEqual({ status: "stale" });

    const loaded = await withCheckpointQueryMetrics(connection.pool, () =>
      store.load({ principalId: fixture.ownerUserId, turn: fixture.turn }),
    );
    expect(loaded.value).toEqual({
      status: "rebuild_required",
      expectedRevision: "1",
      reason: "trigger_covered",
      readStamp: {
        viewDigest: expect.stringMatching(/^[a-f0-9]{64}$/),
        readThroughSeq: fixture.turn.readThroughSeq,
      },
    });
    expect(loaded.summaryReadCount).toBe(0);
  });

  it("treats malformed stored refs as unavailable before selecting summary", async () => {
    if (!connection) throw new Error("Database connection is not initialized.");

    const fixture = await createActiveFixture("malformed-refs", {
      prefixHumanCount: 2,
    });
    const store = createStore(fixture.fixtureNamespace);
    const prepared = await store.prepare({
      principalId: fixture.ownerUserId,
      turn: fixture.turn,
      throughSeq: fixture.prefixEndSeq,
    });
    if (prepared.status !== "prepared") {
      throw new Error("Expected a two-source checkpoint proposal.");
    }
    const committed = await store.commit({
      principalId: fixture.ownerUserId,
      proposal: prepared.proposal,
      candidate: {
        summary: "Synthetic checkpoint with ordered refs.",
        quality: "complete",
        gaps: [],
      },
    });
    expect(committed.status).toBe("committed");
    const [row] = await connection.database
      .select({ sourceRefs: privateRuntimeCheckpoints.sourceRefs })
      .from(privateRuntimeCheckpoints)
      .where(
        and(
          eq(
            privateRuntimeCheckpoints.fixtureNamespace,
            fixture.fixtureNamespace,
          ),
          eq(privateRuntimeCheckpoints.ownerUserId, fixture.ownerUserId),
          eq(privateRuntimeCheckpoints.threadId, fixture.threadId),
        ),
      );
    if (!row || !Array.isArray(row.sourceRefs) || row.sourceRefs.length !== 2) {
      throw new Error("Expected two persisted eligible SourceRefs.");
    }

    for (const malformedRefs of [
      [...row.sourceRefs].reverse(),
      [row.sourceRefs[0], row.sourceRefs[0]],
    ]) {
      await connection.database
        .update(privateRuntimeCheckpoints)
        .set({ sourceRefs: malformedRefs })
        .where(
          and(
            eq(
              privateRuntimeCheckpoints.fixtureNamespace,
              fixture.fixtureNamespace,
            ),
            eq(privateRuntimeCheckpoints.ownerUserId, fixture.ownerUserId),
            eq(privateRuntimeCheckpoints.threadId, fixture.threadId),
          ),
        );
      const loaded = await withCheckpointQueryMetrics(connection.pool, () =>
        store.load({ principalId: fixture.ownerUserId, turn: fixture.turn }),
      );
      expect(loaded.value).toEqual({ status: "unavailable" });
      expect(loaded.summaryReadCount).toBe(0);
    }
  });

  it("returns unavailable on metadata query failure rather than missing", async () => {
    if (!connection) throw new Error("Database connection is not initialized.");

    const fixture = await createActiveFixture("query-fault");
    const store = createStore(fixture.fixtureNamespace);
    const prepared = await store.prepare({
      principalId: fixture.ownerUserId,
      turn: fixture.turn,
      throughSeq: fixture.firstSeq,
    });
    if (prepared.status !== "prepared") {
      throw new Error("Expected a checkpoint proposal.");
    }
    expect(
      await store.commit({
        principalId: fixture.ownerUserId,
        proposal: prepared.proposal,
        candidate: {
          summary: "Synthetic checkpoint before query fault.",
          quality: "complete",
          gaps: [],
        },
      }),
    ).toMatchObject({ status: "committed" });

    const measured = await withCheckpointQueryMetrics(
      connection.pool,
      () =>
        store.load({ principalId: fixture.ownerUserId, turn: fixture.turn }),
      { failOnCheckpointRead: true },
    );
    expect(measured.value).toEqual({ status: "unavailable" });
    expect(measured.failedCheckpointReadCount).toBe(1);
    expect(measured.summaryReadCount).toBe(0);
  });

  it("guards the final insert against a lease that expires during the statement boundary", async () => {
    if (!connection) throw new Error("Database connection is not initialized.");

    const fixture = await createActiveFixture("last-mutation-expiry", {
      leaseDurationMs: 1_000,
    });
    const store = createStore(fixture.fixtureNamespace);
    const prepared = await store.prepare({
      principalId: fixture.ownerUserId,
      turn: fixture.turn,
      throughSeq: fixture.firstSeq,
    });
    if (prepared.status !== "prepared") {
      throw new Error("Expected a checkpoint proposal under an active lease.");
    }
    const initialClaim = await fixture.executionStore.readClaim({
      principalId: fixture.ownerUserId,
      turn: fixture.turn,
    });
    expect(initialClaim).toMatchObject({
      status: "observed",
      claim: { state: "active" },
    });

    const delayed = await withCheckpointQueryMetrics(
      connection.pool,
      () =>
        store.commit({
          principalId: fixture.ownerUserId,
          proposal: prepared.proposal,
          candidate: {
            summary: "This write must lose the lease before mutation.",
            quality: "complete",
            gaps: [],
          },
        }),
      { delayBeforeMutationMs: 1_200 },
    );
    expect(delayed.delayedMutationCount).toBe(1);
    expect(delayed.value).toEqual({ status: "authority_changed" });
    expect(delayed.summaryReadCount).toBe(0);
    const rows = await connection.database
      .select({ id: privateRuntimeCheckpoints.id })
      .from(privateRuntimeCheckpoints)
      .where(
        and(
          eq(
            privateRuntimeCheckpoints.fixtureNamespace,
            fixture.fixtureNamespace,
          ),
          eq(privateRuntimeCheckpoints.ownerUserId, fixture.ownerUserId),
          eq(privateRuntimeCheckpoints.threadId, fixture.threadId),
        ),
      );
    expect(rows).toEqual([]);
  });

  it("does not adopt a raw source-only checkpoint as a generated summary", async () => {
    if (!connection) throw new Error("Database connection is not initialized.");

    const fixture = await createActiveFixture("generated-null-red");
    const store = createStore(fixture.fixtureNamespace);
    const prepared = await store.prepare({
      principalId: fixture.ownerUserId,
      turn: fixture.turn,
      throughSeq: fixture.firstSeq,
    });
    expect(prepared.status).toBe("prepared");
    if (prepared.status !== "prepared") {
      throw new Error("Expected a current raw checkpoint proposal.");
    }

    const committed = await store.commit({
      principalId: fixture.ownerUserId,
      proposal: prepared.proposal,
      candidate: {
        summary: "This legacy summary has no generation provenance.",
        quality: "complete",
        gaps: [],
      },
    });
    expect(committed.status).toBe("committed");
    if (committed.status !== "committed") {
      throw new Error("Expected the source-only checkpoint to commit.");
    }

    expect(
      await store.load({
        principalId: fixture.ownerUserId,
        turn: fixture.turn,
      }),
    ).toMatchObject({
      status: "found",
      checkpoint: {
        throughSeq: fixture.firstSeq,
        summary: "This legacy summary has no generation provenance.",
      },
    });

    const generated = await store.loadGenerated({
      principalId: fixture.ownerUserId,
      turn: fixture.turn,
    });
    expect(generated).toMatchObject({
      status: "rebuild_required",
      reason: "generation_unverified",
      expectedRevision: "1",
    });
  });

  it("allows generated preparation to shrink an unverified prefix before the trigger", async () => {
    if (!connection) throw new Error("Database connection is not initialized.");

    const fixture = await createActiveFixture("generated-null-shrink", {
      prefixHumanCount: 3,
    });
    expect(BigInt(fixture.firstSeq)).toBeLessThan(BigInt(fixture.prefixEndSeq));
    const store = createStore(fixture.fixtureNamespace);
    const broadPreparation = await store.prepare({
      principalId: fixture.ownerUserId,
      turn: fixture.turn,
      throughSeq: fixture.prefixEndSeq,
    });
    expect(broadPreparation.status).toBe("prepared");
    if (broadPreparation.status !== "prepared") {
      throw new Error("Expected a broad source-only proposal.");
    }
    const rawCommit = await store.commit({
      principalId: fixture.ownerUserId,
      proposal: broadPreparation.proposal,
      candidate: {
        summary: "Legacy summary without generated provenance.",
        quality: "complete",
        gaps: [],
      },
    });
    expect(rawCommit.status).toBe("committed");
    if (rawCommit.status !== "committed") {
      throw new Error("Expected the source-only checkpoint to commit.");
    }

    const narrowedPreparation = await store.prepareGenerated({
      principalId: fixture.ownerUserId,
      turn: fixture.turn,
      throughSeq: fixture.firstSeq,
    });
    expect(narrowedPreparation.status).toBe("prepared");
    if (narrowedPreparation.status !== "prepared") {
      throw new Error("Expected an unverified prefix to be safely replanned.");
    }
    expect(narrowedPreparation.proposal).toMatchObject({
      throughSeq: fixture.firstSeq,
      expectedRevision: rawCommit.checkpoint.revision,
      sourceRefs: [{ sourceId: fixture.firstSourceId, seq: fixture.firstSeq }],
    });
    expect(BigInt(narrowedPreparation.proposal.throughSeq)).toBeLessThan(
      BigInt(rawCommit.checkpoint.throughSeq),
    );
  });
});
