import { createHash, randomUUID } from "node:crypto";

import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  assessCanonicalSourceView,
  createCanonicalSourceReader,
} from "@/server/ai/conversation-runtime/canonical-source-reader";
import { parseDemoSessionEnvironment } from "@/server/config/demo-session-environment";
import {
  createDatabaseConnection,
  type DatabaseConnection,
} from "@/server/data/database";
import { seedFictionalPrincipals } from "@/server/data/fixtures/fictional-principals";
import {
  privateMessages,
  privateRuntimePublications,
} from "@/server/data/schema";
import { readPrivateContextAuthorityUsing } from "@/server/domain/private/private-context-authority-read-model";
import { createPrivateConversationService } from "@/server/domain/private/private-conversation-service";
import { createPrivateRuntimeExecutionStore } from "@/server/domain/private/private-runtime-execution-store";
import { createPrivateRuntimeSourceReadPort } from "@/server/domain/private/private-runtime-source-read-port";
import { privateFutureUseWithdrawalEffectPreviewVersion } from "@/shared/contracts/private-conversation";

describe("private runtime source read port", () => {
  let connection: DatabaseConnection | undefined;
  const environment = parseDemoSessionEnvironment(process.env);

  beforeAll(() => {
    connection = createDatabaseConnection(environment);
  });

  afterAll(async () => {
    await connection?.close();
  });

  async function withPrivateMessageBodyReadCount<T>(
    pool: DatabaseConnection["pool"],
    action: () => Promise<T>,
    options: Readonly<{
      failOnQueryFragment?: string;
      failOnBodyReadNumber?: number;
    }> = {},
  ): Promise<{ value: T; bodyReadCount: number; failedQueryCount: number }> {
    const originals = new Map<object, unknown>();
    let bodyReadCount = 0;
    let failedQueryCount = 0;
    const intercept = (target: object) => {
      if (originals.has(target)) return;
      const original = Reflect.get(target, "query");
      if (typeof original !== "function") return;
      originals.set(target, original);
      Reflect.set(target, "query", function (...args: unknown[]) {
        const queryText =
          typeof args[0] === "string"
            ? args[0]
            : (args[0] as { text?: string } | undefined)?.text;
        if (
          queryText?.toLowerCase().includes('"private_messages"') &&
          queryText.toLowerCase().includes('"content"')
        ) {
          bodyReadCount += 1;
          if (bodyReadCount === options.failOnBodyReadNumber) {
            failedQueryCount += 1;
            throw new Error("synthetic body query fault");
          }
        }
        if (
          options.failOnQueryFragment !== undefined &&
          queryText?.includes(options.failOnQueryFragment)
        ) {
          failedQueryCount += 1;
          throw new Error("synthetic query fault");
        }
        return Reflect.apply(original, target, args);
      });
    };
    const onConnect = (client: object) => intercept(client);
    const onAcquire = (client: object) => intercept(client);
    intercept(pool);
    pool.on("connect", onConnect);
    pool.on("acquire", onAcquire);
    try {
      return { value: await action(), bodyReadCount, failedQueryCount };
    } finally {
      pool.off("connect", onConnect);
      pool.off("acquire", onAcquire);
      for (const [target, original] of originals) {
        Reflect.set(target, "query", original);
      }
    }
  }

  async function createActiveFixture(
    label: string,
    priorSourceSetup:
      | "none"
      | "published-assistant"
      | "legacy-assistant"
      | "multiple-humans" = "none",
  ) {
    if (!connection) throw new Error("Database connection is not initialized.");

    const fixtureNamespace = `${environment.DEMO_FIXTURE_NAMESPACE}-source-read-${label}-${randomUUID()}`;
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
    let content = `Private runtime source fixture ${label} ${randomUUID()}`;
    let human = await service.appendHumanMessage(owner.id, thread.id, {
      text: content,
      clientMessageId: `source_read_${randomUUID()}`,
      expectedThreadVersion: thread.version,
    });
    const expectedContents = [content];

    if (
      priorSourceSetup === "published-assistant" ||
      priorSourceSetup === "legacy-assistant"
    ) {
      await service.runPrivateReflection(owner.id, thread.id, human.messageId);
      const priorModel = await readPrivateContextAuthorityUsing(
        connection.database,
        { fixtureNamespace, ownerUserId: owner.id, threadId: thread.id },
      );
      const trigger = priorModel.messages.find(
        (message) => message.id === human.messageId,
      );
      const output = priorModel.messages.find(
        (message) =>
          message.authorType === "private_ai" && message.modelRunId !== null,
      );
      if (!trigger || !output?.modelRunId) {
        throw new Error("Expected a synthetic reflection output.");
      }
      const triggerRef = {
        threadId: trigger.threadId,
        sourceId: trigger.id,
        revision: String(trigger.version),
        seq: String(trigger.threadSequence),
        author: { kind: "human" as const, actorId: trigger.ownerUserId },
        eligibilityRevision: String(trigger.futureModelUseVersion),
      };

      if (priorSourceSetup === "published-assistant") {
        // Storage-only fixture: this receipt is not evidence of a production publisher.
        await connection.database.insert(privateRuntimePublications).values({
          receiptId: randomUUID(),
          fixtureNamespace,
          ownerUserId: owner.id,
          threadId: thread.id,
          revision: 1n,
          state: "published",
          contextSegmentId: output.contextSegmentId,
          epoch: BigInt(output.continuityEpoch),
          runtimeRevision: "runtime-v1",
          sourceManifestDigest: "a".repeat(64),
          outputMessageId: output.id,
          outputRevision: BigInt(output.version),
          outputSeq: BigInt(output.threadSequence),
          runId: output.modelRunId,
          trigger: triggerRef,
          dependencies: [triggerRef],
        });
      }
      const [assistantBody] = await connection.database
        .select({ content: privateMessages.content })
        .from(privateMessages)
        .where(eq(privateMessages.id, output.id));
      if (!assistantBody) throw new Error("Expected the assistant body row.");
      if (priorSourceSetup === "published-assistant") {
        expectedContents.push(assistantBody.content);
      }

      thread = await service.getOrCreateDailyThread(owner.id);
      content = `Private runtime source fixture ${label} trigger ${randomUUID()}`;
      human = await service.appendHumanMessage(owner.id, thread.id, {
        text: content,
        clientMessageId: `source_read_${randomUUID()}`,
        expectedThreadVersion: thread.version,
      });
      expectedContents.push(content);
    } else if (priorSourceSetup === "multiple-humans") {
      thread = await service.getOrCreateDailyThread(owner.id);
      content = `Private runtime source fixture ${label} trigger ${randomUUID()}`;
      human = await service.appendHumanMessage(owner.id, thread.id, {
        text: content,
        clientMessageId: `source_read_${randomUUID()}`,
        expectedThreadVersion: thread.version,
      });
      expectedContents.push(content);
    }

    const model = await readPrivateContextAuthorityUsing(connection.database, {
      fixtureNamespace,
      ownerUserId: owner.id,
      threadId: thread.id,
    });
    const pendingRun = model.modelRunSourceBindings.find(
      (binding) =>
        binding.sourceMessageId === human.messageId &&
        binding.status === "withheld",
    );
    if (!pendingRun) throw new Error("Expected a pending conversation run.");

    const store = createPrivateRuntimeExecutionStore({
      database: connection.database,
      fixtureNamespace,
      leaseDurationMs: 30_000,
    });
    const input = {
      principalId: owner.id,
      threadId: thread.id,
      operationId: pendingRun.runId,
      operationKey: `source_read_${randomUUID()}`,
      requestDigest: createHash("sha256")
        .update(`source-read-request:${randomUUID()}`)
        .digest("hex"),
      runtimeRevision: "runtime-v1",
      policyRevision: "policy-v1",
      expectedEpoch: model.authority.continuityEpoch,
    } as const;

    expect(await store.admit(input)).toMatchObject({ status: "admitted" });
    const acquired = await store.acquire({
      principalId: owner.id,
      threadId: thread.id,
      operationId: pendingRun.runId,
      workerId: `source-read-${label}`,
    });
    if (acquired.status !== "acquired") {
      throw new Error("Expected the admitted operation to be claimed.");
    }

    return {
      fixtureNamespace,
      ownerUserId: owner.id,
      otherOwnerUserId: otherOwner.id,
      threadId: thread.id,
      content,
      expectedContents,
      sourceMessageId: human.messageId,
      service,
      turn: acquired.turn,
    } as const;
  }

  it("reads the canonical human trigger and rejects another principal", async () => {
    if (!connection) throw new Error("Database connection is not initialized.");

    const fixture = await createActiveFixture("happy-cross-owner");
    const port = createPrivateRuntimeSourceReadPort({
      database: connection.database,
      fixtureNamespace: fixture.fixtureNamespace,
      supportedPublicationRuntimeRevisions: [fixture.turn.runtimeRevision],
      sourceContentReadBatchSize: 10,
    });
    const read = await createCanonicalSourceReader(port)({
      principalId: fixture.ownerUserId,
      turn: fixture.turn,
      scopeId: randomUUID(),
    });

    expect(read).toMatchObject({ status: "allowed" });
    if (read.status !== "allowed") {
      throw new Error("Expected a canonical source read.");
    }
    expect(read.messages.map(({ content }) => content)).toEqual([
      fixture.content,
    ]);

    const crossOwnerTurn = {
      ...fixture.turn,
      actorId: fixture.otherOwnerUserId,
      participants: [fixture.otherOwnerUserId],
      trigger: {
        ...fixture.turn.trigger,
        source: {
          ...fixture.turn.trigger.source,
          author: { kind: "human" as const, actorId: fixture.otherOwnerUserId },
        },
      },
    };
    await expect(
      port.inspect({
        principalId: fixture.otherOwnerUserId,
        turn: crossOwnerTurn,
      }),
    ).resolves.toEqual({ status: "denied" });
    await expect(
      port.readContents({
        principalId: fixture.otherOwnerUserId,
        turn: crossOwnerTurn,
        expectedViewDigest: read.readStamp.viewDigest,
        refs: read.messages.flatMap((message) =>
          message.sourceRef === null ? [] : [message.sourceRef],
        ),
      }),
    ).resolves.toEqual({ status: "denied" });
  });

  it("reads assistant content only when a matching publication receipt exists", async () => {
    if (!connection) throw new Error("Database connection is not initialized.");

    const fixture = await createActiveFixture(
      "published-assistant",
      "published-assistant",
    );
    const port = createPrivateRuntimeSourceReadPort({
      database: connection.database,
      fixtureNamespace: fixture.fixtureNamespace,
      supportedPublicationRuntimeRevisions: [fixture.turn.runtimeRevision],
      sourceContentReadBatchSize: 10,
    });
    const inspected = await port.inspect({
      principalId: fixture.ownerUserId,
      turn: fixture.turn,
    });
    expect(inspected).toMatchObject({ status: "available" });
    if (inspected.status !== "available") {
      throw new Error(
        "Expected the publication receipt to enter the source view.",
      );
    }
    expect(
      inspected.view.sources.find(({ ref }) => ref.author.kind === "assistant"),
    ).toMatchObject({
      publication: "assistant_published",
      provenance: "native",
      eligibility: "eligible",
    });
    const read = await createCanonicalSourceReader(port)({
      principalId: fixture.ownerUserId,
      turn: fixture.turn,
      scopeId: randomUUID(),
    });

    expect(read).toMatchObject({ status: "allowed" });
    if (read.status !== "allowed") {
      throw new Error(
        "Expected the published assistant prefix to be readable.",
      );
    }
    expect(read.messages.map(({ content }) => content)).toEqual(
      fixture.expectedContents,
    );
    expect(read.messages.map(({ role }) => role)).toEqual([
      "user",
      "assistant",
      "user",
    ]);
  });

  it("keeps the captured prefix readable after an ordinary append", async () => {
    if (!connection) throw new Error("Database connection is not initialized.");

    const fixture = await createActiveFixture("append-after-inspect");
    const port = createPrivateRuntimeSourceReadPort({
      database: connection.database,
      fixtureNamespace: fixture.fixtureNamespace,
      supportedPublicationRuntimeRevisions: [fixture.turn.runtimeRevision],
      sourceContentReadBatchSize: 10,
    });
    const inspected = await port.inspect({
      principalId: fixture.ownerUserId,
      turn: fixture.turn,
    });
    if (inspected.status !== "available") {
      throw new Error("Expected an available source view before append.");
    }
    const assessment = assessCanonicalSourceView(
      { principalId: fixture.ownerUserId, turn: fixture.turn },
      inspected.view,
    );
    if (assessment.status !== "ready") {
      throw new Error("Expected the captured source view to be complete.");
    }

    const thread = await fixture.service.getOrCreateDailyThread(
      fixture.ownerUserId,
    );
    await fixture.service.appendHumanMessage(fixture.ownerUserId, thread.id, {
      text: `After-watermark source ${randomUUID()}`,
      clientMessageId: `source_read_${randomUUID()}`,
      expectedThreadVersion: thread.version,
    });
    const read = await port.readContents({
      principalId: fixture.ownerUserId,
      turn: fixture.turn,
      expectedViewDigest: assessment.viewDigest,
      refs: [...assessment.eligibleRefs],
    });

    expect(read).toMatchObject({
      status: "read",
      viewDigest: assessment.viewDigest,
    });
    if (read.status !== "read")
      throw new Error("Expected the captured prefix.");
    expect(read.items.map(({ content }) => content)).toEqual([fixture.content]);
  });

  it("returns changed without reading content after source withdrawal", async () => {
    if (!connection) throw new Error("Database connection is not initialized.");

    const fixture = await createActiveFixture("withdraw-after-inspect");
    const port = createPrivateRuntimeSourceReadPort({
      database: connection.database,
      fixtureNamespace: fixture.fixtureNamespace,
      supportedPublicationRuntimeRevisions: [fixture.turn.runtimeRevision],
      sourceContentReadBatchSize: 10,
    });
    const inspected = await port.inspect({
      principalId: fixture.ownerUserId,
      turn: fixture.turn,
    });
    if (inspected.status !== "available") {
      throw new Error("Expected an available source view before withdrawal.");
    }
    const assessment = assessCanonicalSourceView(
      { principalId: fixture.ownerUserId, turn: fixture.turn },
      inspected.view,
    );
    if (assessment.status !== "ready") {
      throw new Error("Expected the captured source view to be complete.");
    }
    const model = await readPrivateContextAuthorityUsing(connection.database, {
      fixtureNamespace: fixture.fixtureNamespace,
      ownerUserId: fixture.ownerUserId,
      threadId: fixture.threadId,
    });
    const message = model.messages.find(
      ({ id }) => id === fixture.sourceMessageId,
    );
    if (!message) throw new Error("Expected the canonical trigger row.");
    await fixture.service.withdrawMessageFutureUse(
      fixture.ownerUserId,
      message.id,
      {
        effectPreviewVersion: privateFutureUseWithdrawalEffectPreviewVersion,
        expectedThreadId: fixture.threadId,
        expectedMessageVersion: message.version,
        expectedFutureModelUseState: "eligible",
        expectedFutureModelUseVersion: message.futureModelUseVersion,
        expectedEligibilityEpoch: model.authority.eligibilityEpoch,
      },
      `source_read_withdraw_${randomUUID()}`,
    );

    const measured = await withPrivateMessageBodyReadCount(
      connection.pool,
      () =>
        port.readContents({
          principalId: fixture.ownerUserId,
          turn: fixture.turn,
          expectedViewDigest: assessment.viewDigest,
          refs: [...assessment.eligibleRefs],
        }),
    );
    expect(measured.value).toEqual({ status: "changed" });
    expect(measured.bodyReadCount).toBe(0);
  });

  it("keeps metadata and content query failures distinct", async () => {
    if (!connection) throw new Error("Database connection is not initialized.");

    const fixture = await createActiveFixture("query-failures");
    const port = createPrivateRuntimeSourceReadPort({
      database: connection.database,
      fixtureNamespace: fixture.fixtureNamespace,
      supportedPublicationRuntimeRevisions: [fixture.turn.runtimeRevision],
      sourceContentReadBatchSize: 10,
    });
    const metadataFailure = await withPrivateMessageBodyReadCount(
      connection.pool,
      () =>
        port.inspect({
          principalId: fixture.ownerUserId,
          turn: fixture.turn,
        }),
      { failOnQueryFragment: '"private_runtime_publications"' },
    );
    expect(metadataFailure.value).toEqual({
      status: "unavailable",
      reason: "authority_unavailable",
    });
    expect(metadataFailure.failedQueryCount).toBe(1);
    expect(metadataFailure.bodyReadCount).toBe(0);

    const inspected = await port.inspect({
      principalId: fixture.ownerUserId,
      turn: fixture.turn,
    });
    if (inspected.status !== "available") {
      throw new Error("Expected an available view before body query failure.");
    }
    const assessment = assessCanonicalSourceView(
      { principalId: fixture.ownerUserId, turn: fixture.turn },
      inspected.view,
    );
    if (assessment.status !== "ready") {
      throw new Error("Expected a complete view before body query failure.");
    }
    const contentFailure = await withPrivateMessageBodyReadCount(
      connection.pool,
      () =>
        port.readContents({
          principalId: fixture.ownerUserId,
          turn: fixture.turn,
          expectedViewDigest: assessment.viewDigest,
          refs: [...assessment.eligibleRefs],
        }),
      { failOnQueryFragment: '"content"' },
    );
    expect(contentFailure.value).toEqual({
      status: "unavailable",
      reason: "read_failed",
    });
    expect(contentFailure.failedQueryCount).toBe(1);
    expect(contentFailure.bodyReadCount).toBe(1);
  });

  it("denies excluded, forged, and duplicate refs before reading content", async () => {
    if (!connection) throw new Error("Database connection is not initialized.");

    const fixture = await createActiveFixture(
      "excluded-legacy-assistant",
      "legacy-assistant",
    );
    const port = createPrivateRuntimeSourceReadPort({
      database: connection.database,
      fixtureNamespace: fixture.fixtureNamespace,
      supportedPublicationRuntimeRevisions: [fixture.turn.runtimeRevision],
      sourceContentReadBatchSize: 10,
    });
    const inspected = await port.inspect({
      principalId: fixture.ownerUserId,
      turn: fixture.turn,
    });
    if (inspected.status !== "available") {
      throw new Error("Expected the legacy source view.");
    }
    const excluded = inspected.view.sources.find(
      ({ ref }) => ref.author.kind === "assistant",
    );
    expect(excluded).toMatchObject({
      provenance: "legacy_unknown",
      eligibility: "excluded",
    });
    if (!excluded)
      throw new Error("Expected an excluded legacy assistant ref.");
    const assessment = assessCanonicalSourceView(
      { principalId: fixture.ownerUserId, turn: fixture.turn },
      inspected.view,
    );
    if (assessment.status !== "ready") {
      throw new Error("Expected eligible human sources in the complete view.");
    }
    const eligible = assessment.eligibleRefs[0];
    if (!eligible) throw new Error("Expected at least one eligible source.");
    const forged = {
      ...eligible,
      revision: String(BigInt(eligible.revision) + 1n),
    };

    for (const refs of [[excluded.ref], [forged], [eligible, eligible]]) {
      const measured = await withPrivateMessageBodyReadCount(
        connection.pool,
        () =>
          port.readContents({
            principalId: fixture.ownerUserId,
            turn: fixture.turn,
            expectedViewDigest: assessment.viewDigest,
            refs,
          }),
      );
      expect(measured.value).toEqual({ status: "denied" });
      expect(measured.bodyReadCount).toBe(0);
    }
  });

  it("reads the complete ordered view using multiple body batches", async () => {
    if (!connection) throw new Error("Database connection is not initialized.");

    const fixture = await createActiveFixture(
      "source-capacity",
      "multiple-humans",
    );
    const port = createPrivateRuntimeSourceReadPort({
      database: connection.database,
      fixtureNamespace: fixture.fixtureNamespace,
      supportedPublicationRuntimeRevisions: [fixture.turn.runtimeRevision],
      sourceContentReadBatchSize: 1,
    });
    const inspected = await port.inspect({
      principalId: fixture.ownerUserId,
      turn: fixture.turn,
    });
    expect(inspected).toMatchObject({
      status: "available",
      view: { completeness: "complete", sources: expect.any(Array) },
    });
    if (inspected.status !== "available") {
      throw new Error("Expected the complete metadata view.");
    }
    expect(inspected.view.sources).toHaveLength(
      fixture.expectedContents.length,
    );
    const assessment = assessCanonicalSourceView(
      { principalId: fixture.ownerUserId, turn: fixture.turn },
      inspected.view,
    );
    expect(assessment.status).toBe("ready");
    if (assessment.status !== "ready") {
      throw new Error("Expected all captured refs to remain eligible.");
    }

    const measured = await withPrivateMessageBodyReadCount(
      connection.pool,
      () =>
        port.readContents({
          principalId: fixture.ownerUserId,
          turn: fixture.turn,
          expectedViewDigest: assessment.viewDigest,
          refs: [...assessment.eligibleRefs],
        }),
    );
    expect(measured.value).toMatchObject({ status: "read" });
    if (measured.value.status !== "read") {
      throw new Error("Expected all source bodies to be read.");
    }
    expect(measured.value.items.map(({ content }) => content)).toEqual(
      fixture.expectedContents,
    );
    expect(measured.bodyReadCount).toBe(fixture.expectedContents.length);
    expect(measured.bodyReadCount).toBeGreaterThan(1);
  });

  it("rejects the whole source read when a later body batch fails", async () => {
    if (!connection) throw new Error("Database connection is not initialized.");

    const fixture = await createActiveFixture(
      "source-late-batch-failure",
      "multiple-humans",
    );
    const port = createPrivateRuntimeSourceReadPort({
      database: connection.database,
      fixtureNamespace: fixture.fixtureNamespace,
      supportedPublicationRuntimeRevisions: [fixture.turn.runtimeRevision],
      sourceContentReadBatchSize: 1,
    });
    const inspected = await port.inspect({
      principalId: fixture.ownerUserId,
      turn: fixture.turn,
    });
    if (inspected.status !== "available") {
      throw new Error("Expected the complete metadata view before the read.");
    }
    const assessment = assessCanonicalSourceView(
      { principalId: fixture.ownerUserId, turn: fixture.turn },
      inspected.view,
    );
    if (assessment.status !== "ready") {
      throw new Error("Expected all captured refs to remain eligible.");
    }
    expect(assessment.eligibleRefs.length).toBeGreaterThan(1);

    const measured = await withPrivateMessageBodyReadCount(
      connection.pool,
      () =>
        port.readContents({
          principalId: fixture.ownerUserId,
          turn: fixture.turn,
          expectedViewDigest: assessment.viewDigest,
          refs: [...assessment.eligibleRefs],
        }),
      { failOnBodyReadNumber: 2 },
    );
    expect(measured.value).toEqual({
      status: "unavailable",
      reason: "read_failed",
    });
    expect(measured.bodyReadCount).toBe(2);
    expect(measured.failedQueryCount).toBe(1);
  });

  it("classifies a C1 authority mismatch as changed on content reads", async () => {
    if (!connection) throw new Error("Database connection is not initialized.");

    const fixture = await createActiveFixture("tampered-c1");
    const port = createPrivateRuntimeSourceReadPort({
      database: connection.database,
      fixtureNamespace: fixture.fixtureNamespace,
      supportedPublicationRuntimeRevisions: [fixture.turn.runtimeRevision],
      sourceContentReadBatchSize: 10,
    });
    const turn = {
      ...fixture.turn,
      readThroughSeq: String(BigInt(fixture.turn.readThroughSeq) + 1n),
    };
    await expect(
      port.inspect({ principalId: fixture.ownerUserId, turn }),
    ).resolves.toEqual({ status: "unavailable", reason: "authority_changed" });
    await expect(
      port.readContents({
        principalId: fixture.ownerUserId,
        turn,
        expectedViewDigest: "b".repeat(64),
        refs: [],
      }),
    ).resolves.toEqual({ status: "changed" });
  });
});
