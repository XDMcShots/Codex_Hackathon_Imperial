import { createHash, randomUUID } from "node:crypto";

import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { assembleConversationContext } from "@/server/ai/conversation-runtime/conversation-context-assembler";
import type { ConversationInputCountProjection } from "@/server/ai/conversation-runtime/conversation-context-assembler";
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
import { createPrivateRuntimeContextSourceLoader } from "@/server/domain/private/private-runtime-context-source-loader";
import { createPrivateRuntimeExecutionStore } from "@/server/domain/private/private-runtime-execution-store";
import { privateFutureUseWithdrawalEffectPreviewVersion } from "@/shared/contracts/private-conversation";
import { personalWireInput } from "../fixtures/conversation-runtime/wire";

describe("private runtime context source loader", () => {
  let connection: DatabaseConnection | undefined;
  const environment = parseDemoSessionEnvironment(process.env);

  beforeAll(() => {
    connection = createDatabaseConnection(environment);
  });

  afterAll(async () => {
    await connection?.close();
  });

  async function createActiveFixture(
    label: string,
    options: Readonly<{ prefixHumanCount?: number }> = {},
  ) {
    if (!connection) throw new Error("Database connection is not initialized.");

    const fixtureNamespace = `${environment.DEMO_FIXTURE_NAMESPACE}-context-source-${label}-${randomUUID()}`;
    const [owner, otherOwner] = await seedFictionalPrincipals(
      connection.database,
      fixtureNamespace,
    );
    if (!owner || !otherOwner) {
      throw new Error("Expected fictional principals for the source fixture.");
    }

    const service = createPrivateConversationService({
      database: connection.database,
      fixtureNamespace,
      privateLifecycleEnabled: true,
    });
    let thread = await service.getOrCreateDailyThread(owner.id);
    const firstContent = `Synthetic context source prefix ${randomUUID()}`;
    const first = await service.appendHumanMessage(owner.id, thread.id, {
      text: firstContent,
      clientMessageId: `context_source_${randomUUID()}`,
      expectedThreadVersion: thread.version,
    });
    const prefixSources = [
      { sourceId: first.messageId, content: firstContent },
    ];
    for (let index = 1; index < (options.prefixHumanCount ?? 1); index += 1) {
      thread = await service.getOrCreateDailyThread(owner.id);
      const content = `Synthetic context source prefix ${index} ${randomUUID()}`;
      const source = await service.appendHumanMessage(owner.id, thread.id, {
        text: content,
        clientMessageId: `context_source_${randomUUID()}`,
        expectedThreadVersion: thread.version,
      });
      prefixSources.push({ sourceId: source.messageId, content });
    }
    thread = await service.getOrCreateDailyThread(owner.id);
    const triggerContent = `Synthetic context source trigger ${randomUUID()}`;
    const trigger = await service.appendHumanMessage(owner.id, thread.id, {
      text: triggerContent,
      clientMessageId: `context_source_${randomUUID()}`,
      expectedThreadVersion: thread.version,
    });

    const model = await readPrivateContextAuthorityUsing(connection.database, {
      fixtureNamespace,
      ownerUserId: owner.id,
      threadId: thread.id,
    });
    const pendingRun = model.modelRunSourceBindings.find(
      (binding) =>
        binding.sourceMessageId === trigger.messageId &&
        binding.status === "withheld",
    );
    if (!pendingRun) throw new Error("Expected a pending conversation run.");

    const executionStore = createPrivateRuntimeExecutionStore({
      database: connection.database,
      fixtureNamespace,
      leaseDurationMs: 30_000,
    });
    const admitted = await executionStore.admit({
      principalId: owner.id,
      threadId: thread.id,
      operationId: pendingRun.runId,
      operationKey: `context_source_${randomUUID()}`,
      requestDigest: createHash("sha256")
        .update(`context-source-request:${randomUUID()}`)
        .digest("hex"),
      runtimeRevision: "runtime-v1",
      policyRevision: "policy-v1",
      expectedEpoch: model.authority.continuityEpoch,
    });
    if (admitted.status !== "admitted") {
      throw new Error(
        "Expected the synthetic conversation run to be admitted.",
      );
    }
    const acquired = await executionStore.acquire({
      principalId: owner.id,
      threadId: thread.id,
      operationId: pendingRun.runId,
      workerId: `context-source-${label}`,
    });
    if (acquired.status !== "acquired") {
      throw new Error("Expected the synthetic conversation run to be claimed.");
    }

    const firstRow = model.messages.find(({ id }) => id === first.messageId);
    const prefixEndRow = model.messages.find(
      ({ id }) => id === prefixSources[prefixSources.length - 1]?.sourceId,
    );
    const triggerRow = model.messages.find(
      ({ id }) => id === trigger.messageId,
    );
    if (!firstRow || !prefixEndRow || !triggerRow) {
      throw new Error("Expected committed prefix and trigger metadata rows.");
    }

    return {
      fixtureNamespace,
      ownerUserId: owner.id,
      otherOwnerUserId: otherOwner.id,
      threadId: thread.id,
      firstSourceId: first.messageId,
      prefixSourceIds: prefixSources.map(({ sourceId }) => sourceId),
      prefixContents: prefixSources.map(({ content }) => content),
      prefixEndSourceId: prefixEndRow.id,
      triggerSourceId: trigger.messageId,
      firstContent,
      triggerContent,
      firstSeq: String(firstRow.threadSequence),
      prefixEndSeq: String(prefixEndRow.threadSequence),
      turn: acquired.turn,
      service,
      executionStore,
      operationId: pendingRun.runId,
    } as const;
  }

  function createCheckpointStore(fixtureNamespace: string) {
    if (!connection) throw new Error("Database connection is not initialized.");
    return createPrivateRuntimeCheckpointStore({
      database: connection.database,
      fixtureNamespace,
      supportedPublicationRuntimeRevisions: ["runtime-v1"],
    });
  }

  function createLoader(fixtureNamespace: string) {
    if (!connection) throw new Error("Database connection is not initialized.");
    return createPrivateRuntimeContextSourceLoader({
      database: connection.database,
      fixtureNamespace,
      supportedPublicationRuntimeRevisions: ["runtime-v1"],
      sourceContentReadBatchSize: 10,
      checkpointMode: "source_validated",
    });
  }

  async function withBodyReadMetrics<T>(
    pool: DatabaseConnection["pool"],
    expectedSourceIds: Readonly<{
      first?: string;
      trigger?: string;
      next?: string;
      withdrawn?: string;
    }>,
    action: () => Promise<T>,
    options: Readonly<{
      failMetadataAfterCheckpointLoad?: boolean;
      failBodyRead?: boolean;
      bumpSourceVersionAfterCheckpointLoad?: Readonly<{
        fixtureNamespace: string;
        ownerUserId: string;
        threadId: string;
        sourceId: string;
      }>;
    }> = {},
  ): Promise<{
    value: T;
    bodyQueryCount: number;
    firstSourceSelected: boolean;
    triggerSourceSelected: boolean;
    nextSourceSelected: boolean;
    withdrawnSourceSelected: boolean;
    matchedSourceIdCount: number;
    metadataFailureCount: number;
    bodyFailureCount: number;
    revisionMutationApplied: boolean;
  }> {
    const originals = new Map<object, unknown>();
    let bodyQueryCount = 0;
    let metadataFailureCount = 0;
    let bodyFailureCount = 0;
    let revisionMutationApplied = false;
    let checkpointLoadCommitted = false;
    const selectedSourceIds = new Set<string>();
    const expectedIds = new Set(
      [
        expectedSourceIds.first,
        expectedSourceIds.trigger,
        expectedSourceIds.next,
        expectedSourceIds.withdrawn,
      ].filter((value): value is string => value !== undefined),
    );

    const intercept = (target: object) => {
      if (originals.has(target)) return;
      const original = Reflect.get(target, "query");
      if (typeof original !== "function") return;
      originals.set(target, original);
      let checkpointMetadataSeen = false;
      Reflect.set(target, "query", function (...args: unknown[]) {
        const config = args[0];
        const queryText =
          typeof config === "string"
            ? config
            : ((config as { text?: string } | undefined)?.text ?? "");
        const normalized = queryText.toLowerCase().replace(/\s+/g, " ");
        const isSelect = normalized.trimStart().startsWith("select");
        const isCheckpointMetadataQuery =
          isSelect && normalized.includes('"private_runtime_checkpoints"');
        if (isCheckpointMetadataQuery) checkpointMetadataSeen = true;

        const isSourceBodyQuery =
          isSelect &&
          normalized.includes('"private_messages"') &&
          normalized.includes('"content"');
        const isSourceMetadataQuery =
          isSelect &&
          normalized.includes('"private_messages"') &&
          !normalized.includes('"content"');
        if (
          options.failMetadataAfterCheckpointLoad &&
          checkpointLoadCommitted &&
          isSourceMetadataQuery
        ) {
          metadataFailureCount += 1;
          throw new Error("synthetic source metadata query fault");
        }

        if (isSourceBodyQuery) {
          bodyQueryCount += 1;
          const values = Array.isArray(args[1])
            ? args[1]
            : typeof config === "object" &&
                config !== null &&
                "values" in config &&
                Array.isArray(config.values)
              ? config.values
              : [];
          for (const value of values) {
            if (typeof value === "string" && expectedIds.has(value)) {
              selectedSourceIds.add(value);
            }
          }
          if (options.failBodyRead) {
            bodyFailureCount += 1;
            throw new Error("synthetic source body query fault");
          }
        }

        const result = Reflect.apply(original, target, args);
        if (normalized.trimStart() === "commit" && checkpointMetadataSeen) {
          return Promise.resolve(result).then(async (committedResult) => {
            checkpointLoadCommitted = true;
            const mutation = options.bumpSourceVersionAfterCheckpointLoad;
            if (mutation && !revisionMutationApplied) {
              const mutationResult = await Reflect.apply(original, target, [
                `update "private_messages" set "version" = "version" + 1 where "fixture_namespace" = $1 and "owner_user_id" = $2 and "thread_id" = $3 and "id" = $4 returning "id"`,
                [
                  mutation.fixtureNamespace,
                  mutation.ownerUserId,
                  mutation.threadId,
                  mutation.sourceId,
                ],
              ]);
              if (
                typeof mutationResult === "object" &&
                mutationResult !== null &&
                "rows" in mutationResult &&
                Array.isArray(mutationResult.rows)
              ) {
                revisionMutationApplied = mutationResult.rows.length === 1;
              }
            }
            return committedResult;
          });
        }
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
        bodyQueryCount,
        firstSourceSelected: selectedSourceIds.has(
          expectedSourceIds.first ?? "",
        ),
        triggerSourceSelected: selectedSourceIds.has(
          expectedSourceIds.trigger ?? "",
        ),
        nextSourceSelected: selectedSourceIds.has(expectedSourceIds.next ?? ""),
        withdrawnSourceSelected: selectedSourceIds.has(
          expectedSourceIds.withdrawn ?? "",
        ),
        matchedSourceIdCount: selectedSourceIds.size,
        metadataFailureCount,
        bodyFailureCount,
        revisionMutationApplied,
      };
    } finally {
      pool.off("connect", onConnect);
      pool.off("acquire", onAcquire);
      for (const [target, original] of originals) {
        Reflect.set(target, "query", original);
      }
    }
  }

  it("reads raw sources without a checkpoint and summary plus exact tail with one", async () => {
    if (!connection) throw new Error("Database connection is not initialized.");

    const fixture = await createActiveFixture("raw-and-tail");
    const loader = createLoader(fixture.fixtureNamespace);
    const input = {
      principalId: fixture.ownerUserId,
      turn: fixture.turn,
      scopeId: `conversation_${randomUUID()}`,
    };

    const raw = await withBodyReadMetrics(
      connection.pool,
      {
        first: fixture.firstSourceId,
        trigger: fixture.triggerSourceId,
      },
      () => loader.load(input),
    );
    expect(raw.value.status).toBe("allowed");
    if (raw.value.status !== "allowed") {
      throw new Error("Expected a complete raw context result.");
    }
    expect(raw.value.checkpoint).toBeNull();
    expect(raw.value.checkpointRecovery).toBeNull();
    expect(raw.value.messages.length).toBe(2);
    expect(
      raw.value.messages.every(
        (message, index) =>
          message.role === "user" &&
          message.speakerId === fixture.ownerUserId &&
          message.content ===
            (index === 0 ? fixture.firstContent : fixture.triggerContent),
      ),
    ).toBe(true);
    expect(
      raw.value.messages.filter(
        (message) => message.sourceRef?.sourceId === fixture.triggerSourceId,
      ).length,
    ).toBe(1);
    expect(
      raw.value.scope.dependencyRefs.length === 2 &&
        raw.value.scope.dependencyRefs[0]?.sourceId === fixture.firstSourceId &&
        raw.value.scope.dependencyRefs[1]?.sourceId === fixture.triggerSourceId,
    ).toBe(true);
    expect(raw.value.readStamp).toMatchObject({
      viewDigest: expect.stringMatching(/^[a-f0-9]{64}$/),
      readThroughSeq: fixture.turn.readThroughSeq,
    });
    expect(raw.bodyQueryCount).toBe(1);
    expect(raw.firstSourceSelected).toBe(true);
    expect(raw.triggerSourceSelected).toBe(true);
    expect(raw.matchedSourceIdCount).toBe(2);

    const checkpointStore = createCheckpointStore(fixture.fixtureNamespace);
    const prepared = await checkpointStore.prepare({
      principalId: fixture.ownerUserId,
      turn: fixture.turn,
      throughSeq: fixture.firstSeq,
    });
    if (prepared.status !== "prepared") {
      throw new Error("Expected a checkpoint proposal for the source prefix.");
    }
    const syntheticSummary = "Synthetic checkpoint summary for tail test.";
    const committed = await checkpointStore.commit({
      principalId: fixture.ownerUserId,
      proposal: prepared.proposal,
      candidate: { summary: syntheticSummary, quality: "complete", gaps: [] },
    });
    if (committed.status !== "committed") {
      throw new Error("Expected the synthetic checkpoint to commit.");
    }

    const checkpointed = await withBodyReadMetrics(
      connection.pool,
      {
        first: fixture.firstSourceId,
        trigger: fixture.triggerSourceId,
      },
      () => loader.load(input),
    );
    expect(checkpointed.value.status).toBe("allowed");
    if (checkpointed.value.status !== "allowed") {
      throw new Error("Expected a complete checkpoint plus tail result.");
    }
    expect(checkpointed.value.checkpoint?.summary === syntheticSummary).toBe(
      true,
    );
    expect(checkpointed.value.checkpointRecovery).toBeNull();
    expect(checkpointed.value.messages.length).toBe(1);
    expect(
      checkpointed.value.messages.every(
        (message) =>
          message.role === "user" &&
          message.speakerId === fixture.ownerUserId &&
          message.sourceRef?.sourceId === fixture.triggerSourceId &&
          message.content === fixture.triggerContent,
      ),
    ).toBe(true);
    expect(
      checkpointed.value.messages.filter(
        (message) => message.sourceRef?.sourceId === fixture.triggerSourceId,
      ).length,
    ).toBe(1);
    expect(
      checkpointed.value.scope.dependencyRefs.length === 2 &&
        checkpointed.value.scope.dependencyRefs[0]?.sourceId ===
          fixture.firstSourceId &&
        checkpointed.value.scope.dependencyRefs[1]?.sourceId ===
          fixture.triggerSourceId,
    ).toBe(true);
    expect(checkpointed.value.readStamp).toEqual(raw.value.readStamp);
    expect(checkpointed.bodyQueryCount).toBe(1);
    expect(checkpointed.firstSourceSelected).toBe(false);
    expect(checkpointed.triggerSourceSelected).toBe(true);
    expect(checkpointed.matchedSourceIdCount).toBe(1);

    const checkpointRows = await connection.database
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
    expect(checkpointRows.length).toBe(1);
  });

  it("rebuilds an invalidated checkpoint from only currently eligible sources", async () => {
    if (!connection) throw new Error("Database connection is not initialized.");

    const fixture = await createActiveFixture("withdraw-rebuild");
    const beforeWithdrawal = await readPrivateContextAuthorityUsing(
      connection.database,
      {
        fixtureNamespace: fixture.fixtureNamespace,
        ownerUserId: fixture.ownerUserId,
        threadId: fixture.threadId,
      },
    );
    const firstRow = beforeWithdrawal.messages.find(
      ({ id }) => id === fixture.firstSourceId,
    );
    if (!firstRow) throw new Error("Expected the first human source row.");

    const checkpointStore = createCheckpointStore(fixture.fixtureNamespace);
    const prepared = await checkpointStore.prepare({
      principalId: fixture.ownerUserId,
      turn: fixture.turn,
      throughSeq: fixture.firstSeq,
    });
    if (prepared.status !== "prepared") {
      throw new Error("Expected a checkpoint proposal for the first source.");
    }
    const committed = await checkpointStore.commit({
      principalId: fixture.ownerUserId,
      proposal: prepared.proposal,
      candidate: {
        summary: "Synthetic summary before source withdrawal.",
        quality: "complete",
        gaps: [],
      },
    });
    expect(committed.status).toBe("committed");

    await fixture.service.withdrawMessageFutureUse(
      fixture.ownerUserId,
      fixture.firstSourceId,
      {
        effectPreviewVersion: privateFutureUseWithdrawalEffectPreviewVersion,
        expectedThreadId: fixture.threadId,
        expectedMessageVersion: firstRow.version,
        expectedFutureModelUseState: "eligible",
        expectedFutureModelUseVersion: firstRow.futureModelUseVersion,
        expectedEligibilityEpoch: beforeWithdrawal.authority.eligibilityEpoch,
      },
      `context_source_withdraw_${randomUUID()}`,
    );
    expect(
      await fixture.executionStore.acquire({
        principalId: fixture.ownerUserId,
        threadId: fixture.threadId,
        operationId: fixture.operationId,
        workerId: "context-source-withdraw-reconcile",
      }),
    ).toMatchObject({ status: "authority_changed" });

    const thread = await fixture.service.getOrCreateDailyThread(
      fixture.ownerUserId,
    );
    const nextContent = `Synthetic next trigger after withdrawal ${randomUUID()}`;
    const nextMessage = await fixture.service.appendHumanMessage(
      fixture.ownerUserId,
      fixture.threadId,
      {
        text: nextContent,
        clientMessageId: `context_source_${randomUUID()}`,
        expectedThreadVersion: thread.version,
      },
    );
    const afterWithdrawal = await readPrivateContextAuthorityUsing(
      connection.database,
      {
        fixtureNamespace: fixture.fixtureNamespace,
        ownerUserId: fixture.ownerUserId,
        threadId: fixture.threadId,
      },
    );
    const pendingRun = afterWithdrawal.modelRunSourceBindings.find(
      (binding) =>
        binding.sourceMessageId === nextMessage.messageId &&
        binding.status === "withheld",
    );
    if (!pendingRun)
      throw new Error("Expected a new pending conversation run.");

    const nextExecutionStore = createPrivateRuntimeExecutionStore({
      database: connection.database,
      fixtureNamespace: fixture.fixtureNamespace,
      leaseDurationMs: 30_000,
    });
    expect(
      await nextExecutionStore.admit({
        principalId: fixture.ownerUserId,
        threadId: fixture.threadId,
        operationId: pendingRun.runId,
        operationKey: `context_source_${randomUUID()}`,
        requestDigest: createHash("sha256")
          .update(`context-source-request:${randomUUID()}`)
          .digest("hex"),
        runtimeRevision: "runtime-v1",
        policyRevision: "policy-v1",
        expectedEpoch: afterWithdrawal.authority.continuityEpoch,
      }),
    ).toMatchObject({ status: "admitted" });
    const nextClaim = await nextExecutionStore.acquire({
      principalId: fixture.ownerUserId,
      threadId: fixture.threadId,
      operationId: pendingRun.runId,
      workerId: "context-source-withdraw-next",
    });
    if (nextClaim.status !== "acquired") {
      throw new Error("Expected a valid post-withdrawal claim.");
    }

    const loaded = await withBodyReadMetrics(
      connection.pool,
      {
        first: fixture.firstSourceId,
        trigger: fixture.triggerSourceId,
        next: nextMessage.messageId,
      },
      () =>
        createLoader(fixture.fixtureNamespace).load({
          principalId: fixture.ownerUserId,
          turn: nextClaim.turn,
          scopeId: `conversation_${randomUUID()}`,
        }),
    );
    expect(loaded.value.status).toBe("allowed");
    if (loaded.value.status !== "allowed") {
      throw new Error("Expected a raw rebuild after withdrawal.");
    }
    expect(loaded.value.checkpoint).toBeNull();
    expect(loaded.value.checkpointRecovery).toEqual({
      reason: "source_changed",
      expectedRevision: "1",
    });
    expect(loaded.value.messages.length).toBe(2);
    expect(
      loaded.value.messages.every(
        (message) =>
          message.role === "user" &&
          message.speakerId === fixture.ownerUserId &&
          message.sourceRef?.sourceId !== fixture.firstSourceId,
      ),
    ).toBe(true);
    expect(
      loaded.value.messages.some(
        (message) => message.sourceRef?.sourceId === fixture.triggerSourceId,
      ),
    ).toBe(true);
    expect(
      loaded.value.messages.some(
        (message) => message.sourceRef?.sourceId === nextMessage.messageId,
      ),
    ).toBe(true);
    expect(
      loaded.value.messages.every((message) => message.content.length > 0),
    ).toBe(true);
    expect(loaded.bodyQueryCount).toBe(1);
    expect(loaded.firstSourceSelected).toBe(false);
    expect(loaded.triggerSourceSelected).toBe(true);
    expect(loaded.nextSourceSelected).toBe(true);
    expect(loaded.matchedSourceIdCount).toBe(2);
  });

  it("rebuilds invalidated coverage, reloads exact tail, and assembles it with A6.1", async () => {
    if (!connection) throw new Error("Database connection is not initialized.");

    const fixture = await createActiveFixture("coverage-repartition-a6", {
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
    const prefixRows = fixture.prefixSourceIds.map((sourceId) => {
      const row = beforeWithdrawal.messages.find(({ id }) => id === sourceId);
      if (!row) throw new Error("Expected each committed prefix row.");
      return row;
    });
    const withdrawnRow = prefixRows[2];
    if (!withdrawnRow) throw new Error("Expected the final prefix row.");

    const checkpointStore = createCheckpointStore(fixture.fixtureNamespace);
    const oldPreparation = await checkpointStore.prepare({
      principalId: fixture.ownerUserId,
      turn: fixture.turn,
      throughSeq: fixture.prefixEndSeq,
    });
    if (oldPreparation.status !== "prepared") {
      throw new Error(
        "Expected a checkpoint proposal for all three prefix rows.",
      );
    }
    expect(
      oldPreparation.proposal.sourceRefs.map(({ sourceId }) => sourceId),
    ).toEqual(fixture.prefixSourceIds);
    const oldSummary = "Synthetic checkpoint summary covering sources 1 to 3.";
    const oldCommit = await checkpointStore.commit({
      principalId: fixture.ownerUserId,
      proposal: oldPreparation.proposal,
      candidate: { summary: oldSummary, quality: "complete", gaps: [] },
    });
    if (oldCommit.status !== "committed") {
      throw new Error("Expected the original checkpoint to commit.");
    }

    await fixture.service.withdrawMessageFutureUse(
      fixture.ownerUserId,
      fixture.prefixEndSourceId,
      {
        effectPreviewVersion: privateFutureUseWithdrawalEffectPreviewVersion,
        expectedThreadId: fixture.threadId,
        expectedMessageVersion: withdrawnRow.version,
        expectedFutureModelUseState: "eligible",
        expectedFutureModelUseVersion: withdrawnRow.futureModelUseVersion,
        expectedEligibilityEpoch: beforeWithdrawal.authority.eligibilityEpoch,
      },
      `context_source_repartition_withdraw_${randomUUID()}`,
    );
    expect(
      await fixture.executionStore.acquire({
        principalId: fixture.ownerUserId,
        threadId: fixture.threadId,
        operationId: fixture.operationId,
        workerId: "context-source-repartition-reconcile",
      }),
    ).toMatchObject({ status: "authority_changed" });

    const thread = await fixture.service.getOrCreateDailyThread(
      fixture.ownerUserId,
    );
    const nextContent = `Synthetic post-withdrawal trigger ${randomUUID()}`;
    const nextMessage = await fixture.service.appendHumanMessage(
      fixture.ownerUserId,
      thread.id,
      {
        text: nextContent,
        clientMessageId: `context_source_${randomUUID()}`,
        expectedThreadVersion: thread.version,
      },
    );
    const currentModel = await readPrivateContextAuthorityUsing(
      connection.database,
      {
        fixtureNamespace: fixture.fixtureNamespace,
        ownerUserId: fixture.ownerUserId,
        threadId: fixture.threadId,
      },
    );
    const pendingRun = currentModel.modelRunSourceBindings.find(
      (binding) =>
        binding.sourceMessageId === nextMessage.messageId &&
        binding.status === "withheld",
    );
    if (!pendingRun) throw new Error("Expected a post-withdrawal run.");
    const nextExecutionStore = createPrivateRuntimeExecutionStore({
      database: connection.database,
      fixtureNamespace: fixture.fixtureNamespace,
      leaseDurationMs: 30_000,
    });
    expect(
      await nextExecutionStore.admit({
        principalId: fixture.ownerUserId,
        threadId: fixture.threadId,
        operationId: pendingRun.runId,
        operationKey: `context_source_${randomUUID()}`,
        requestDigest: createHash("sha256")
          .update(`context-source-request:${randomUUID()}`)
          .digest("hex"),
        runtimeRevision: "runtime-v1",
        policyRevision: "policy-v1",
        expectedEpoch: currentModel.authority.continuityEpoch,
      }),
    ).toMatchObject({ status: "admitted" });
    const nextClaim = await nextExecutionStore.acquire({
      principalId: fixture.ownerUserId,
      threadId: fixture.threadId,
      operationId: pendingRun.runId,
      workerId: "context-source-repartition-next",
    });
    if (nextClaim.status !== "acquired") {
      throw new Error("Expected a current post-withdrawal claim.");
    }
    expect(BigInt(nextClaim.turn.trigger.source.seq)).toBeGreaterThan(
      BigInt(fixture.prefixEndSeq),
    );

    const loader = createLoader(fixture.fixtureNamespace);
    const loadInput = {
      principalId: fixture.ownerUserId,
      turn: nextClaim.turn,
      scopeId: `conversation_${randomUUID()}`,
    };
    const invalidatedLoad = await withBodyReadMetrics(
      connection.pool,
      {
        first: fixture.firstSourceId,
        trigger: fixture.triggerSourceId,
        next: nextMessage.messageId,
        withdrawn: fixture.prefixEndSourceId,
      },
      () => loader.load(loadInput),
    );
    expect(invalidatedLoad.value.status).toBe("allowed");
    if (invalidatedLoad.value.status !== "allowed") {
      throw new Error("Expected the current raw source view.");
    }
    expect(invalidatedLoad.value.checkpoint).toBeNull();
    expect(invalidatedLoad.value.checkpointRecovery).toEqual({
      reason: "source_changed",
      expectedRevision: "1",
    });
    expect(
      invalidatedLoad.value.messages.map(
        (message) => message.sourceRef?.sourceId,
      ),
    ).toEqual([
      fixture.prefixSourceIds[0],
      fixture.prefixSourceIds[1],
      fixture.triggerSourceId,
      nextMessage.messageId,
    ]);
    expect(invalidatedLoad.bodyQueryCount).toBe(1);
    expect(invalidatedLoad.firstSourceSelected).toBe(true);
    expect(invalidatedLoad.triggerSourceSelected).toBe(true);
    expect(invalidatedLoad.nextSourceSelected).toBe(true);
    expect(invalidatedLoad.withdrawnSourceSelected).toBe(false);

    const smallerPreparation = await checkpointStore.prepare({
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
    if (smallerPreparation.status !== "prepared") {
      throw new Error(
        "Expected a lower-coverage proposal after source change.",
      );
    }
    const rebuiltSummary = "Synthetic checkpoint summary covering source 1.";
    const rebuilt = await checkpointStore.commit({
      principalId: fixture.ownerUserId,
      proposal: smallerPreparation.proposal,
      candidate: { summary: rebuiltSummary, quality: "complete", gaps: [] },
    });
    expect(rebuilt).toMatchObject({
      status: "committed",
      checkpoint: {
        id: oldCommit.checkpoint.id,
        revision: "2",
        throughSeq: fixture.firstSeq,
        sourceRefs: [
          expect.objectContaining({ sourceId: fixture.firstSourceId }),
        ],
      },
    });

    const loaded = await withBodyReadMetrics(
      connection.pool,
      {
        first: fixture.prefixSourceIds[1]!,
        trigger: fixture.triggerSourceId,
        next: nextMessage.messageId,
        withdrawn: fixture.prefixEndSourceId,
      },
      () => loader.load(loadInput),
    );
    expect(loaded.value.status).toBe("allowed");
    if (loaded.value.status !== "allowed") {
      throw new Error("Expected the rebuilt checkpoint and exact tail.");
    }
    expect(loaded.value.checkpoint).toMatchObject({
      id: oldCommit.checkpoint.id,
      revision: "2",
      throughSeq: fixture.firstSeq,
      summary: rebuiltSummary,
      sourceRefs: [
        expect.objectContaining({ sourceId: fixture.firstSourceId }),
      ],
    });
    expect(loaded.value.checkpointRecovery).toBeNull();
    expect(
      loaded.value.messages.map((message) => message.sourceRef?.sourceId),
    ).toEqual([
      fixture.prefixSourceIds[1],
      fixture.triggerSourceId,
      nextMessage.messageId,
    ]);
    expect(loaded.value.messages.map((message) => message.content)).toEqual([
      fixture.prefixContents[1],
      fixture.triggerContent,
      nextContent,
    ]);
    expect(
      loaded.value.messages.every(
        (message) =>
          message.role === "user" && message.speakerId === fixture.ownerUserId,
      ),
    ).toBe(true);
    expect(
      loaded.value.scope.dependencyRefs.map(({ sourceId }) => sourceId),
    ).toEqual([
      fixture.prefixSourceIds[0],
      fixture.prefixSourceIds[1],
      fixture.triggerSourceId,
      nextMessage.messageId,
    ]);
    expect(loaded.value.readStamp.readThroughSeq).toBe(
      nextClaim.turn.readThroughSeq,
    );
    expect(loaded.bodyQueryCount).toBe(1);
    expect(loaded.firstSourceSelected).toBe(true);
    expect(loaded.triggerSourceSelected).toBe(true);
    expect(loaded.nextSourceSelected).toBe(true);
    expect(loaded.withdrawnSourceSelected).toBe(false);

    const wire = personalWireInput();
    const assembled = await assembleConversationContext(
      {
        turn: nextClaim.turn,
        scope: loaded.value.scope,
        checkpoint: loaded.value.checkpoint,
        messages: loaded.value.messages,
        readStamp: loaded.value.readStamp,
        policy: { ...wire.policy, revision: nextClaim.turn.policyRevision },
        profile: wire.profile,
        safetyIdentifier: wire.safetyIdentifier,
        snapshotId: `a6-2-${randomUUID()}`,
        assembledAt: "2026-11-09T16:00:00.000Z",
        budgetProfile: {
          revision: "a6-2-test-budget-profile",
          modelProfileRevision: wire.profile.revision,
          window: 512,
          maxInputTokens: 464,
          outputReserve: wire.profile.maxOutputTokens,
          safetyMargin: 16,
          compactionTriggerTokens: 400,
        },
      },
      {
        countInput: async (projection: ConversationInputCountProjection) => ({
          status: "counted",
          requestDigest: projection.requestDigest,
          projectionDigest: projection.projectionDigest,
          inputTokens: 128,
          method: "test_fixture",
        }),
      },
    );
    expect(assembled.status).toBe("ready");
    if (assembled.status !== "ready") {
      throw new Error("Expected A6.1 to assemble the true loader result.");
    }
    expect(assembled.snapshot.checkpoint?.summary).toBe(rebuiltSummary);
    expect(
      assembled.snapshot.messages.map((message) => message.sourceRef?.sourceId),
    ).toEqual([
      fixture.prefixSourceIds[1],
      fixture.triggerSourceId,
      nextMessage.messageId,
    ]);
    expect(
      assembled.snapshot.messages.map((message) => message.speakerId),
    ).toEqual(Array(3).fill(fixture.ownerUserId));
    expect(
      assembled.snapshot.dependencies.map(({ sourceId }) => sourceId),
    ).toEqual([
      fixture.prefixSourceIds[0],
      fixture.prefixSourceIds[1],
      fixture.triggerSourceId,
      nextMessage.messageId,
    ]);
    const requestInput = JSON.stringify(
      assembled.countProjection.request.input,
    );
    expect(requestInput).toContain(rebuiltSummary);
    expect(requestInput).toContain(fixture.prefixContents[1]);
    expect(requestInput).toContain(fixture.triggerContent);
    expect(requestInput).toContain(nextContent);
    expect(requestInput).not.toContain(fixture.prefixContents[2]);
    expect(requestInput).not.toContain(fixture.prefixEndSourceId);
    expect(assembled.countProjection.requestDigest).toBe(
      assembled.countEvidence.requestDigest,
    );
    expect(assembled.countProjection.projectionDigest).toBe(
      assembled.countEvidence.projectionDigest,
    );
    const nativeRequest = JSON.parse(
      assembled.actualPreview.serializedRequest,
    ) as {
      input: Array<{ content?: unknown }>;
    };
    const frames = nativeRequest.input.flatMap((item) => {
      if (typeof item.content !== "string") return [];
      const value: unknown = JSON.parse(item.content);
      return typeof value === "object" && value !== null
        ? [value as Record<string, unknown>]
        : [];
    });
    expect(
      frames.filter((frame) => frame.kind === "runtime_context"),
    ).toHaveLength(1);
    expect(
      frames.filter(
        (frame) =>
          frame.kind === "human_message" &&
          frame.sourceId === nextMessage.messageId,
      ),
    ).toEqual([
      expect.objectContaining({
        speakerId: fixture.ownerUserId,
        text: nextContent,
      }),
    ]);
    expect(
      frames.some((frame) => frame.sourceId === fixture.prefixEndSourceId),
    ).toBe(false);
  });

  it("stops between checkpoint load and inspect when the canonical view changes", async () => {
    if (!connection) throw new Error("Database connection is not initialized.");

    const fixture = await createActiveFixture("view-version-gap");
    const checkpointStore = createCheckpointStore(fixture.fixtureNamespace);
    const prepared = await checkpointStore.prepare({
      principalId: fixture.ownerUserId,
      turn: fixture.turn,
      throughSeq: fixture.firstSeq,
    });
    if (prepared.status !== "prepared") {
      throw new Error(
        "Expected a checkpoint proposal for the version-gap test.",
      );
    }
    expect(
      await checkpointStore.commit({
        principalId: fixture.ownerUserId,
        proposal: prepared.proposal,
        candidate: {
          summary: "Synthetic summary for version-gap test.",
          quality: "complete",
          gaps: [],
        },
      }),
    ).toMatchObject({ status: "committed" });

    const loaded = await withBodyReadMetrics(
      connection.pool,
      {
        first: fixture.firstSourceId,
        trigger: fixture.triggerSourceId,
      },
      () =>
        createLoader(fixture.fixtureNamespace).load({
          principalId: fixture.ownerUserId,
          turn: fixture.turn,
          scopeId: `conversation_${randomUUID()}`,
        }),
      {
        bumpSourceVersionAfterCheckpointLoad: {
          fixtureNamespace: fixture.fixtureNamespace,
          ownerUserId: fixture.ownerUserId,
          threadId: fixture.threadId,
          sourceId: fixture.firstSourceId,
        },
      },
    );
    expect(loaded.value).toEqual({ status: "authority_changed" });
    expect(loaded.revisionMutationApplied).toBe(true);
    expect(loaded.bodyQueryCount).toBe(0);
    expect(loaded.firstSourceSelected).toBe(false);
    expect(loaded.triggerSourceSelected).toBe(false);
  });

  it("fails closed on source metadata and body query errors", async () => {
    if (!connection) throw new Error("Database connection is not initialized.");

    const metadataFixture = await createActiveFixture("metadata-fault");
    const metadataFailure = await withBodyReadMetrics(
      connection.pool,
      {
        first: metadataFixture.firstSourceId,
        trigger: metadataFixture.triggerSourceId,
      },
      () =>
        createLoader(metadataFixture.fixtureNamespace).load({
          principalId: metadataFixture.ownerUserId,
          turn: metadataFixture.turn,
          scopeId: `conversation_${randomUUID()}`,
        }),
      { failMetadataAfterCheckpointLoad: true },
    );
    expect(metadataFailure.value).toEqual({
      status: "unavailable",
      reason: "source_unavailable",
    });
    expect(metadataFailure.metadataFailureCount).toBe(1);
    expect(metadataFailure.bodyQueryCount).toBe(0);

    const bodyFixture = await createActiveFixture("body-fault");
    const bodyFailure = await withBodyReadMetrics(
      connection.pool,
      {
        first: bodyFixture.firstSourceId,
        trigger: bodyFixture.triggerSourceId,
      },
      () =>
        createLoader(bodyFixture.fixtureNamespace).load({
          principalId: bodyFixture.ownerUserId,
          turn: bodyFixture.turn,
          scopeId: `conversation_${randomUUID()}`,
        }),
      { failBodyRead: true },
    );
    expect(bodyFailure.value).toEqual({
      status: "unavailable",
      reason: "read_failed",
    });
    expect(bodyFailure.bodyFailureCount).toBe(1);
    expect(bodyFailure.bodyQueryCount).toBe(1);
  });

  it("denies a different principal and rejects malformed input before reading bodies", async () => {
    const fixture = await createActiveFixture("identity-boundary");
    const loader = createLoader(fixture.fixtureNamespace);
    const measured = await withBodyReadMetrics(
      connection!.pool,
      {
        first: fixture.firstSourceId,
        trigger: fixture.triggerSourceId,
      },
      async () => ({
        denied: await loader.load({
          principalId: fixture.otherOwnerUserId,
          turn: fixture.turn,
          scopeId: `conversation_${randomUUID()}`,
        }),
        invalid: await loader.load({
          principalId: fixture.ownerUserId,
          turn: fixture.turn,
          scopeId: "",
        }),
      }),
    );
    expect(measured.value).toEqual({
      denied: { status: "denied" },
      invalid: { status: "invalid_input" },
    });
    expect(measured.bodyQueryCount).toBe(0);
  });
});
