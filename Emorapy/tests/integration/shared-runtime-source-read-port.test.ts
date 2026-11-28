import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createCanonicalSourceReader } from "@/server/ai/conversation-runtime/canonical-source-reader";
import type {
  SourceRef,
  TurnIdentity,
} from "@/server/ai/conversation-runtime/contracts/turn";
import {
  sharedAiSourceTimeCompatibilityRevision,
  sharedAiSourceTimeSelectorRevision,
} from "@/server/config/shared-ai-source-time-environment";
import { parseTestDatabaseEnvironment } from "@/server/config/database-environment";
import { createFakeModelAdapter } from "@/server/ai/fake/fake-model-adapter";
import { createRecordedModelAdapter } from "@/server/ai/runtime/model-execution-receipt";
import {
  createDatabaseConnection,
  type DatabaseConnection,
} from "@/server/data/database";
import { createSharedRuntimeExecutionStore } from "@/server/domain/room/shared-runtime-execution-store";
import { createSharedInterventionService } from "@/server/domain/room/shared-intervention-service";
import { createSharedGuideInterventionService } from "@/server/domain/room/shared-guide-intervention-service";
import { createSharedSourceService } from "@/server/domain/room/shared-source-service";
import { createRoomMessageFutureAiUseService } from "@/server/domain/room/room-message-future-ai-use-service";
import { sharedAiSourceTimeSourceSetDigest } from "@/server/domain/room/shared-ai-source-time-authority";
import { proveSharedRuntimeCheckpointPrefix } from "@/server/domain/room/shared-runtime-source-mapping";
import {
  createSharedRuntimeSourceReadPort,
  loadSharedRuntimeSourceViewUsing,
} from "@/server/domain/room/shared-runtime-source-read-port";
import { createRoomService } from "@/server/domain/room/room-service";
import { createDatabaseModelExecutionReceiptWriter } from "@/server/runtime/model-execution-repository";

import { createActiveRoomHarness } from "./support/active-room-harness";

const now = new Date("2026-11-11T04:00:00.000Z");

function selectsWildcardProjection(statement: string) {
  const selection = statement.match(/\bselect\b([\s\S]*?)\bfrom\b/i)?.[1];
  return (
    selection !== undefined &&
    /(?:^|,)\s*(?:(?:"[^"]+"|[A-Za-z_][\w$]*)\s*\.\s*)?\*(?=\s|,|$)/i.test(
      selection,
    )
  );
}

describe("Shared runtime source read port", () => {
  const environment = parseTestDatabaseEnvironment(process.env);
  let connection: DatabaseConnection | undefined;

  beforeAll(() => {
    connection = createDatabaseConnection(environment);
  });

  afterAll(async () => {
    await connection?.close();
  });

  async function captureQueries<T>(action: () => Promise<T>) {
    if (!connection) throw new Error("Database connection is not initialized.");

    const originals = new Map<object, unknown>();
    const statements: string[] = [];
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
        if (typeof queryText === "string") statements.push(queryText);
        return Reflect.apply(original, target, args);
      });
    };
    const onConnect = (client: object) => intercept(client);
    const onAcquire = (client: object) => intercept(client);
    intercept(connection.pool);
    connection.pool.on("connect", onConnect);
    connection.pool.on("acquire", onAcquire);
    try {
      return { value: await action(), statements } as const;
    } finally {
      connection.pool.off("connect", onConnect);
      connection.pool.off("acquire", onAcquire);
      for (const [target, original] of originals) {
        Reflect.set(target, "query", original);
      }
    }
  }

  type ActiveFixture = Awaited<ReturnType<typeof createActiveRoomHarness>>;

  function createNativeRoomService(fixture: ActiveFixture) {
    if (!connection) throw new Error("Database connection is not initialized.");
    return Reflect.apply(createRoomService, undefined, [
      {
        database: connection.database,
        fixtureNamespace: fixture.fixtureNamespace,
        cursorSecret: fixture.cursorSecret,
        now: () => now,
        sharedRuntimeHistoryPolicy: "ecr_shared_history/1",
        sharedRuntimeAdmission: {
          runtimeRevision: "shared-runtime-synthetic/1",
          policyRevision: "shared-policy-synthetic/1",
        },
      },
    ]);
  }

  async function createFixture(label: string) {
    if (!connection) throw new Error("Database connection is not initialized.");
    const suffix = randomUUID();
    const fixtureNamespace = `${environment.DEMO_FIXTURE_NAMESPACE}-shared-source-${label}-${suffix}`;
    const fixture = await createActiveRoomHarness({
      connection,
      fixtureNamespace,
      now,
      keyPrefix: `shared-source-${label}-${suffix}`,
    });
    return { fixture, fixtureNamespace, suffix };
  }

  async function createLegacyConversePublisher(
    fixture: ActiveFixture,
    fixtureNamespace: string,
    suffix: string,
    clock: () => Date = () => now,
  ) {
    if (!connection) throw new Error("Database connection is not initialized.");
    const enforcedSourceTimeEnvironment = {
      mode: "enforced" as const,
      expectedCompatibilityRevision: sharedAiSourceTimeCompatibilityRevision,
      selectorRevision: sharedAiSourceTimeSelectorRevision,
    };
    const legacyRoomService = Reflect.apply(createRoomService, undefined, [
      {
        database: connection.database,
        fixtureNamespace,
        cursorSecret: fixture.cursorSecret,
        now: clock,
        sharedRuntimeHistoryPolicy: "ecr_shared_history/1",
        sourceTimeEnvironment: enforcedSourceTimeEnvironment,
      },
    ]);
    const fake = createFakeModelAdapter({ fixture: "success" });
    let providerInvocationCount = 0;
    const recordedAdapter = createRecordedModelAdapter({
      adapter: {
        invoke: async (request, signal, invocation) => {
          providerInvocationCount += 1;
          return fake.invoke(request, signal, invocation);
        },
      },
      profile: {
        provider: "fake",
        requestedModelForTask: () => "fake/emorapy-v0",
        reasoningEffortForTask: () => "none",
        store: false,
      },
      fixtureNamespace,
      writer: createDatabaseModelExecutionReceiptWriter(connection.database),
    });
    const legacyInterventionService = createSharedInterventionService({
      database: connection.database,
      fixtureNamespace,
      now: clock,
      modelAdapterFactory: () => recordedAdapter,
      sourceTimeRuntime: {
        ...enforcedSourceTimeEnvironment,
        modelProvider: "fake",
      },
    });

    return {
      providerInvocationCount: () => providerInvocationCount,
      async publish(
        input: Readonly<{
          actorId: string;
          idempotencyKey: string;
          text: string;
        }>,
      ) {
        if (!connection)
          throw new Error("Database connection is not initialized.");
        const currentRoom = await fixture.room.getRoom(
          input.actorId,
          fixture.caseId,
        );
        const mentionId = randomUUID();
        const mention = await legacyRoomService.sendMessage(
          input.actorId,
          fixture.caseId,
          {
            text: input.text,
            clientMessageId: mentionId,
            expectedRoomVersion: currentRoom.roomVersion,
            facilitatorRequested: true,
            idempotencyKey: `${input.idempotencyKey}-mention`,
          },
        );
        const result = await legacyInterventionService.request(
          input.actorId,
          fixture.caseId,
          {
            directMentionMessageId: mentionId,
            expectedRoomVersion: mention.room.roomVersion,
            expectedCharterVersion: mention.room.charter.version,
            idempotencyKey: `${input.idempotencyKey}-operation`,
          },
        );
        if (!result) {
          throw new Error("Expected the legacy Converse operation to publish.");
        }
        expect(result.receipt.idempotencyStatus).toBe("created");

        const operationResult = await connection.pool.query<{
          id: string;
          task_id: string;
          status: string;
          manifest_id: string | null;
          display_message_id: string | null;
        }>(
          `select id::text, task_id::text, status::text,
                  manifest_id::text, display_message_id::text
           from ai_interventions
           where fixture_namespace = $1 and case_id = $2::uuid
             and id = $3::uuid`,
          [fixtureNamespace, fixture.caseId, result.receipt.operationId],
        );
        expect(operationResult.rows).toHaveLength(1);
        const operation = operationResult.rows[0];
        if (!operation?.manifest_id || !operation.display_message_id) {
          throw new Error(
            "Expected the displayed Converse manifest and message.",
          );
        }
        expect(operation).toMatchObject({
          id: result.receipt.operationId,
          task_id: "AI-SHR-CONVERSE-001",
          status: "displayed",
        });

        const messageResult = await connection.pool.query<{
          id: string;
          author_type: string;
          author_user_id: string | null;
          message_type: string;
          display_content: string;
          message_sequence: string;
          version: string;
          status: string;
          room_id: string;
        }>(
          `select id::text, author_type::text, author_user_id::text,
                  message_type::text, display_content,
                  message_sequence::text, version::text, status::text,
                  room_id::text
           from room_messages
           where fixture_namespace = $1 and case_id = $2::uuid
             and id = $3::uuid`,
          [fixtureNamespace, fixture.caseId, operation.display_message_id],
        );
        expect(messageResult.rows).toHaveLength(1);
        const message = messageResult.rows[0];
        if (!message || message.display_content.trim().length === 0) {
          throw new Error("Expected nonempty displayed Converse content.");
        }
        expect(message).toMatchObject({
          id: operation.display_message_id,
          author_type: "shared_facilitator",
          author_user_id: null,
          message_type: "facilitator_intervention",
          version: "1",
          status: "saved",
        });

        const receipts = await connection.pool.query<{
          operation_id: string;
          task_id: string;
          result_class: string;
          provider: string;
        }>(
          `select operation_id::text, task_id::text, result_class::text,
                  provider::text
           from model_execution_receipts
           where fixture_namespace = $1 and operation_id = $2::uuid`,
          [fixtureNamespace, result.receipt.operationId],
        );
        expect(receipts.rows).toEqual([
          expect.objectContaining({
            operation_id: result.receipt.operationId,
            task_id: "AI-SHR-CONVERSE-001",
            result_class: "completed",
            provider: "fake",
          }),
        ]);

        return {
          mentionId,
          mentionText: input.text,
          operationId: operation.id,
          manifestId: operation.manifest_id,
          message,
        } as const;
      },
    };
  }

  async function readIntent(
    fixtureNamespace: string,
    caseId: string,
    sourceMessageId: string,
  ) {
    if (!connection) throw new Error("Database connection is not initialized.");
    const result = await connection.pool.query<{
      operation_id: string;
      room_id: string;
      trigger_seq: string;
    }>(
      `select operation_id::text, room_id::text, trigger_seq::text
       from shared_runtime_operations
       where fixture_namespace = $1 and case_id = $2 and source_message_id = $3`,
      [fixtureNamespace, caseId, sourceMessageId],
    );
    const intent = result.rows[0];
    if (!intent || result.rows.length !== 1) {
      throw new Error("Expected one true Shared Direct Mention operation.");
    }
    return intent;
  }

  async function acquireTurn(
    fixture: ActiveFixture,
    intent: Readonly<{ operation_id: string; room_id: string }>,
    leaseDurationMs = 30_000,
    workerId = `shared-source-${randomUUID()}`,
  ) {
    if (!connection) throw new Error("Database connection is not initialized.");
    const store = createSharedRuntimeExecutionStore({
      database: connection.database,
      fixtureNamespace: fixture.fixtureNamespace,
      leaseDurationMs,
    });
    const result = await store.acquire({
      principalId: fixture.maya.id,
      roomId: intent.room_id,
      operationId: intent.operation_id,
      workerId,
    });
    if (result.status !== "acquired") {
      throw new Error(`Expected a real C1 acquire; received ${result.status}.`);
    }
    return { store, turn: result.turn, leaseExpiresAt: result.leaseExpiresAt };
  }

  function bodyReadStatements(statements: readonly string[]) {
    return statements.filter(
      (statement) =>
        /\broom_messages\b/i.test(statement) &&
        /\bdisplay_content\b/i.test(statement),
    );
  }

  async function withdrawSource(
    fixture: ActiveFixture,
    fixtureNamespace: string,
    sourceMessageId: string,
    actorUserId = fixture.maya.id,
  ) {
    if (!connection) throw new Error("Database connection is not initialized.");
    const sourceResult = await connection.pool.query<{
      version: string;
      source_author_future_use_version: string;
      source_author_future_use_state: string;
    }>(
      `select version::text,
              source_author_future_use_version::text,
              source_author_future_use_state
       from room_messages
       where fixture_namespace = $1 and case_id = $2 and id = $3`,
      [fixtureNamespace, fixture.caseId, sourceMessageId],
    );
    const source = sourceResult.rows[0];
    if (
      !source ||
      source.source_author_future_use_state !== "eligible" ||
      !Number.isSafeInteger(Number(source.version)) ||
      !Number.isSafeInteger(Number(source.source_author_future_use_version))
    ) {
      throw new Error(
        "Expected a current eligible source for true withdrawal.",
      );
    }
    const futureUse = createRoomMessageFutureAiUseService({
      database: connection.database,
      fixtureNamespace,
      now: () => now,
    });
    return futureUse.withdrawFutureUse(
      actorUserId,
      fixture.caseId,
      sourceMessageId,
      {
        expectedMessageVersion: Number(source.version),
        expectedFutureUseVersion: Number(
          source.source_author_future_use_version,
        ),
        expectedFutureUseState: "eligible",
        expectedCompatibilityRevision: sharedAiSourceTimeCompatibilityRevision,
        idempotencyKey: `shared-source-withdraw-${randomUUID()}`,
      },
    );
  }

  it("reads the complete two-author C1 only after metadata inspection", async () => {
    if (!connection) throw new Error("Database connection is not initialized.");

    const suffix = randomUUID();
    const fixtureNamespace = `${environment.DEMO_FIXTURE_NAMESPACE}-shared-source-${suffix}`;
    const fixture = await createActiveRoomHarness({
      connection,
      fixtureNamespace,
      now,
      keyPrefix: `shared-source-${suffix}`,
    });
    const roomService = Reflect.apply(createRoomService, undefined, [
      {
        database: connection.database,
        fixtureNamespace,
        cursorSecret: fixture.cursorSecret,
        now: () => now,
        sharedRuntimeHistoryPolicy: "ecr_shared_history/1",
        sharedRuntimeAdmission: {
          runtimeRevision: "shared-runtime-synthetic/1",
          policyRevision: "shared-policy-synthetic/1",
        },
      },
    ]);

    const mayaText = `Shared source Maya canary ${suffix}`;
    const mayaMessageId = randomUUID();
    const mayaSend = await roomService.sendMessage(
      fixture.maya.id,
      fixture.caseId,
      {
        text: mayaText,
        clientMessageId: mayaMessageId,
        expectedRoomVersion: fixture.generated.result.roomVersion,
        idempotencyKey: `shared-source-${suffix}-maya`,
      },
    );

    const danielText = `Shared source Daniel canary ${suffix}`;
    const danielMessageId = randomUUID();
    const danielSend = await roomService.sendMessage(
      fixture.daniel.id,
      fixture.caseId,
      {
        text: danielText,
        clientMessageId: danielMessageId,
        expectedRoomVersion: mayaSend.room.roomVersion,
        idempotencyKey: `shared-source-${suffix}-daniel`,
      },
    );

    const triggerText = `@Emorapy, read this fictional shared Room request ${suffix}.`;
    const triggerMessageId = randomUUID();
    await roomService.sendMessage(fixture.maya.id, fixture.caseId, {
      text: triggerText,
      clientMessageId: triggerMessageId,
      expectedRoomVersion: danielSend.room.roomVersion,
      facilitatorRequested: true,
      requestKind: "direct_conversation",
      idempotencyKey: `shared-source-${suffix}-trigger`,
    });

    const intentResult = await connection.pool.query<{
      operation_id: string;
      room_id: string;
      trigger_seq: string;
      relationship_id: string;
    }>(
      `select operation_id::text, room_id::text, trigger_seq::text,
              relationship_id::text
       from shared_runtime_operations
       where fixture_namespace = $1 and case_id = $2 and source_message_id = $3`,
      [fixtureNamespace, fixture.caseId, triggerMessageId],
    );
    const intent = intentResult.rows[0];
    if (!intent || intentResult.rows.length !== 1) {
      throw new Error("Expected one true Shared Direct Mention operation.");
    }

    const executionStore = createSharedRuntimeExecutionStore({
      database: connection.database,
      fixtureNamespace,
      leaseDurationMs: 30_000,
    });
    const acquired = await executionStore.acquire({
      principalId: fixture.maya.id,
      roomId: intent.room_id,
      operationId: intent.operation_id,
      workerId: `shared-source-${suffix}`,
    });
    if (acquired.status !== "acquired") {
      throw new Error(
        `Expected a real C1 acquire, received ${acquired.status}.`,
      );
    }
    expect(BigInt(acquired.turn.readThroughSeq)).toBeGreaterThanOrEqual(
      BigInt(intent.trigger_seq),
    );

    const sourcePort = createSharedRuntimeSourceReadPort({
      database: connection.database,
      fixtureNamespace,
      sourceContentReadBatchSize: 2,
    });
    const inspected = await captureQueries(() =>
      sourcePort.inspect({
        principalId: fixture.maya.id,
        turn: acquired.turn,
      }),
    );
    expect(inspected.value.status).toBe("available");
    if (inspected.value.status !== "available") {
      throw new Error("Expected complete source metadata for the acquired C1.");
    }

    const roomMessageMetadataQueries = inspected.statements.filter(
      (statement) => /\broom_messages\b/i.test(statement),
    );
    expect(roomMessageMetadataQueries.length).toBeGreaterThan(0);
    expect(
      roomMessageMetadataQueries.every(
        (statement) =>
          !/\bdisplay_content\b/i.test(statement) &&
          !selectsWildcardProjection(statement),
      ),
    ).toBe(true);

    const view = inspected.value.view;
    expect(view).toMatchObject({
      threadId: intent.room_id,
      mode: "shared",
      epoch: acquired.turn.epoch,
      ownerId: null,
      relationshipId: intent.relationship_id,
      participants: [fixture.daniel.id, fixture.maya.id].sort(),
      availableThroughSeq: acquired.turn.readThroughSeq,
      completeness: "complete",
    });
    expect(view.sources).toHaveLength(3);
    expect(view.sources.map(({ ref }) => ref.sourceId)).toEqual([
      mayaMessageId,
      danielMessageId,
      triggerMessageId,
    ]);
    expect(view.sources.map(({ ref }) => ref.author)).toEqual([
      { kind: "human", actorId: fixture.maya.id },
      { kind: "human", actorId: fixture.daniel.id },
      { kind: "human", actorId: fixture.maya.id },
    ]);
    expect(
      view.sources.map(({ publication, provenance, eligibility }) => ({
        publication,
        provenance,
        eligibility,
      })),
    ).toEqual(
      Array.from({ length: 3 }, () => ({
        publication: "human_committed",
        provenance: "native",
        eligibility: "eligible",
      })),
    );

    const canonicalReader = createCanonicalSourceReader(sourcePort);
    const read = await captureQueries(() =>
      canonicalReader({
        principalId: fixture.maya.id,
        turn: acquired.turn,
        scopeId: randomUUID(),
      }),
    );
    if (read.value.status !== "allowed") {
      throw new Error(
        `Expected the canonical reader to return the complete C1; received ${JSON.stringify(read.value)} after SQL ${JSON.stringify(read.statements)}.`,
      );
    }
    const canonicalMessages = read.value.messages.map(
      ({ content, speakerId, sourceRef }) => {
        if (sourceRef === null) {
          throw new Error(
            "Expected each complete C1 message to have a source ref.",
          );
        }
        return {
          content,
          speakerId,
          author: sourceRef.author,
          sourceId: sourceRef.sourceId,
        };
      },
    );
    expect(canonicalMessages).toEqual([
      {
        content: mayaText,
        speakerId: fixture.maya.id,
        author: { kind: "human", actorId: fixture.maya.id },
        sourceId: mayaMessageId,
      },
      {
        content: danielText,
        speakerId: fixture.daniel.id,
        author: { kind: "human", actorId: fixture.daniel.id },
        sourceId: danielMessageId,
      },
      {
        content: triggerText,
        speakerId: fixture.maya.id,
        author: { kind: "human", actorId: fixture.maya.id },
        sourceId: triggerMessageId,
      },
    ]);
    const canonicalSourceRefs = read.value.messages.map(({ sourceRef }) => {
      if (sourceRef === null) {
        throw new Error(
          "Expected each complete C1 message to have a source ref.",
        );
      }
      return sourceRef;
    });
    expect(
      canonicalSourceRefs.filter(
        (sourceRef) =>
          sourceRef.sourceId === acquired.turn.trigger.source.sourceId,
      ),
    ).toHaveLength(1);

    const contentQueries = read.statements.filter(
      (statement) =>
        /\broom_messages\b/i.test(statement) &&
        /\bdisplay_content\b/i.test(statement),
    );
    expect(contentQueries).toHaveLength(2);
  }, 120_000);

  it("preserves a Shared checkpoint prefix across authors and later appends", async () => {
    if (!connection) throw new Error("Database connection is not initialized.");
    const database = connection.database;
    const { fixture, fixtureNamespace, suffix } =
      await createFixture("checkpoint-prefix");
    const roomService = createNativeRoomService(fixture);
    const firstHumanId = randomUUID();
    const firstHumanText = `Prefix source from Maya ${suffix}.`;
    const firstHuman = await roomService.sendMessage(
      fixture.maya.id,
      fixture.caseId,
      {
        text: firstHumanText,
        clientMessageId: firstHumanId,
        expectedRoomVersion: fixture.generated.result.roomVersion,
        idempotencyKey: `shared-source-prefix-${suffix}-maya`,
      },
    );
    const secondHumanId = randomUUID();
    const secondHumanText = `Prefix source from Daniel ${suffix}.`;
    const secondHuman = await roomService.sendMessage(
      fixture.daniel.id,
      fixture.caseId,
      {
        text: secondHumanText,
        clientMessageId: secondHumanId,
        expectedRoomVersion: firstHuman.room.roomVersion,
        idempotencyKey: `shared-source-prefix-${suffix}-daniel`,
      },
    );
    const secondHumanSequence = await connection.pool.query<{
      message_sequence: string;
    }>(
      `select message_sequence::text as message_sequence
       from room_messages
       where fixture_namespace = $1 and case_id = $2::uuid and id = $3::uuid`,
      [fixtureNamespace, fixture.caseId, secondHumanId],
    );
    const throughSeq = secondHumanSequence.rows[0]?.message_sequence;
    if (secondHumanSequence.rows.length !== 1 || throughSeq === undefined) {
      throw new Error("Expected the second human source sequence.");
    }

    const firstTriggerId = randomUUID();
    const firstTriggerText = `@Emorapy, read Maya and Daniel's shared prefix ${suffix}.`;
    const firstTrigger = await roomService.sendMessage(
      fixture.maya.id,
      fixture.caseId,
      {
        text: firstTriggerText,
        clientMessageId: firstTriggerId,
        expectedRoomVersion: secondHuman.room.roomVersion,
        facilitatorRequested: true,
        requestKind: "direct_conversation",
        idempotencyKey: `shared-source-prefix-${suffix}-first-trigger`,
      },
    );
    const firstIntent = await readIntent(
      fixtureNamespace,
      fixture.caseId,
      firstTriggerId,
    );
    const store = createSharedRuntimeExecutionStore({
      database: connection.database,
      fixtureNamespace,
      leaseDurationMs: 30_000,
    });
    const firstWorker = `shared-source-prefix-maya-${suffix}`;
    const firstAcquire = await store.acquire({
      principalId: fixture.maya.id,
      roomId: firstIntent.room_id,
      operationId: firstIntent.operation_id,
      workerId: firstWorker,
    });
    if (firstAcquire.status !== "acquired") {
      throw new Error(
        `Expected Maya's true first C1 claim; received ${firstAcquire.status}.`,
      );
    }
    expect(BigInt(throughSeq)).toBeLessThan(
      BigInt(firstAcquire.turn.trigger.source.seq),
    );

    const sourcePort = createSharedRuntimeSourceReadPort({
      database: connection.database,
      fixtureNamespace,
      sourceContentReadBatchSize: 2,
    });
    const canonicalReader = createCanonicalSourceReader(sourcePort);
    function assertMetadataOnlyRoomReads(statements: readonly string[]) {
      const roomMessageQueries = statements.filter((statement) =>
        /\bfrom\s+room_messages\b/i.test(statement),
      );
      expect(roomMessageQueries.length).toBeGreaterThan(0);
      expect(
        roomMessageQueries.some((statement) => {
          const selection = statement.match(
            /\bselect\b([\s\S]*?)\bfrom\b/i,
          )?.[1];
          return (
            selection === undefined ||
            /\bdisplay_content\b/i.test(selection) ||
            selectsWildcardProjection(statement)
          );
        }),
      ).toBe(false);
    }
    const firstViewCapture = await captureQueries(() =>
      database.transaction((transaction) =>
        loadSharedRuntimeSourceViewUsing(transaction, {
          fixtureNamespace,
          principalId: fixture.maya.id,
          turn: firstAcquire.turn,
        }),
      ),
    );
    if (firstViewCapture.value.status !== "available") {
      throw new Error(
        `Expected Maya's reusable source view; received ${JSON.stringify(firstViewCapture.value)}.`,
      );
    }
    const firstPrefix = proveSharedRuntimeCheckpointPrefix({
      mappingInput: firstViewCapture.value.mappingInput,
      principalId: fixture.maya.id,
      throughSeq,
    });
    if (firstPrefix.status !== "proven") {
      throw new Error(
        `Expected Maya's proven prefix; received ${JSON.stringify(firstPrefix)}.`,
      );
    }
    expect(firstPrefix.sourceRefs.map(({ sourceId }) => sourceId)).toEqual([
      firstHumanId,
      secondHumanId,
    ]);
    const firstRoomMessageQueries = firstViewCapture.statements.filter(
      (statement) => /\bfrom\s+room_messages\b/i.test(statement),
    );
    expect(firstRoomMessageQueries.length).toBeGreaterThan(0);
    expect(
      firstRoomMessageQueries.some((statement) => {
        const selection = statement.match(/\bselect\b([\s\S]*?)\bfrom\b/i)?.[1];
        return (
          selection === undefined ||
          /\bdisplay_content\b/i.test(selection) ||
          selectsWildcardProjection(statement)
        );
      }),
    ).toBe(false);
    const firstRead = await canonicalReader({
      principalId: fixture.maya.id,
      turn: firstAcquire.turn,
      scopeId: randomUUID(),
    });
    if (firstRead.status !== "allowed") {
      throw new Error(
        `Expected Maya's complete first C1; received ${JSON.stringify(firstRead)}.`,
      );
    }
    expect(
      firstRead.messages.map(({ sourceRef }) => sourceRef?.sourceId),
    ).toEqual([firstHumanId, secondHumanId, firstTriggerId]);

    expect(
      await store.stopOwnedPreparation({
        actorId: fixture.maya.id,
        turn: firstAcquire.turn,
        workerId: firstWorker,
      }),
    ).toEqual({
      status: "finalized",
      operationId: firstIntent.operation_id,
      failureKind: "runtime_not_dispatched",
    });

    const tailId = randomUUID();
    const tailText = `This ordinary Room append follows Maya's turn ${suffix}.`;
    const tail = await roomService.sendMessage(
      fixture.daniel.id,
      fixture.caseId,
      {
        text: tailText,
        clientMessageId: tailId,
        expectedRoomVersion: firstTrigger.room.roomVersion,
        idempotencyKey: `shared-source-prefix-${suffix}-tail`,
      },
    );
    const secondTriggerId = randomUUID();
    const secondTriggerText = `@Emorapy, continue this fictional shared Room ${suffix}.`;
    await roomService.sendMessage(fixture.daniel.id, fixture.caseId, {
      text: secondTriggerText,
      clientMessageId: secondTriggerId,
      expectedRoomVersion: tail.room.roomVersion,
      facilitatorRequested: true,
      requestKind: "direct_conversation",
      idempotencyKey: `shared-source-prefix-${suffix}-second-trigger`,
    });
    const secondIntent = await readIntent(
      fixtureNamespace,
      fixture.caseId,
      secondTriggerId,
    );
    expect(secondIntent.room_id).toBe(firstIntent.room_id);
    const secondWorker = `shared-source-prefix-daniel-${suffix}`;
    const secondAcquire = await store.acquire({
      principalId: fixture.daniel.id,
      roomId: secondIntent.room_id,
      operationId: secondIntent.operation_id,
      workerId: secondWorker,
    });
    if (secondAcquire.status !== "acquired") {
      throw new Error(
        `Expected Daniel's true next C1 claim; received ${secondAcquire.status}.`,
      );
    }
    const secondViewCapture = await captureQueries(() =>
      database.transaction((transaction) =>
        loadSharedRuntimeSourceViewUsing(transaction, {
          fixtureNamespace,
          principalId: fixture.daniel.id,
          turn: secondAcquire.turn,
        }),
      ),
    );
    if (secondViewCapture.value.status !== "available") {
      throw new Error(
        `Expected Daniel's reusable source view; received ${JSON.stringify(secondViewCapture.value)}.`,
      );
    }
    const secondPrefix = proveSharedRuntimeCheckpointPrefix({
      mappingInput: secondViewCapture.value.mappingInput,
      principalId: fixture.daniel.id,
      throughSeq,
    });
    if (secondPrefix.status !== "proven") {
      throw new Error(
        `Expected Daniel's proven prefix; received ${JSON.stringify(secondPrefix)}.`,
      );
    }
    expect(secondPrefix.sourceRefs.map(({ sourceId }) => sourceId)).toEqual(
      firstPrefix.sourceRefs.map(({ sourceId }) => sourceId),
    );
    expect(secondPrefix.prefixDigest).toBe(firstPrefix.prefixDigest);
    expect(secondViewCapture.value.view.domainAuthorityDigest).not.toBe(
      firstViewCapture.value.view.domainAuthorityDigest,
    );
    const secondRoomMessageQueries = secondViewCapture.statements.filter(
      (statement) => /\bfrom\s+room_messages\b/i.test(statement),
    );
    expect(secondRoomMessageQueries.length).toBeGreaterThan(0);
    expect(
      secondRoomMessageQueries.some((statement) => {
        const selection = statement.match(/\bselect\b([\s\S]*?)\bfrom\b/i)?.[1];
        return (
          selection === undefined ||
          /\bdisplay_content\b/i.test(selection) ||
          selectsWildcardProjection(statement)
        );
      }),
    ).toBe(false);
    const secondRead = await canonicalReader({
      principalId: fixture.daniel.id,
      turn: secondAcquire.turn,
      scopeId: randomUUID(),
    });
    if (secondRead.status !== "allowed") {
      throw new Error(
        `Expected Daniel's complete next C1; received ${JSON.stringify(secondRead)}.`,
      );
    }
    expect(
      secondRead.messages.map(({ sourceRef }) => sourceRef?.sourceId),
    ).toEqual([
      firstHumanId,
      secondHumanId,
      firstTriggerId,
      tailId,
      secondTriggerId,
    ]);
    expect(secondRead.messages.map(({ content }) => content)).toEqual([
      firstHumanText,
      secondHumanText,
      firstTriggerText,
      tailText,
      secondTriggerText,
    ]);
    expect(secondRead.readStamp.viewDigest).not.toBe(
      firstRead.readStamp.viewDigest,
    );

    const withdrawn = await withdrawSource(
      fixture,
      fixtureNamespace,
      firstHumanId,
    );
    expect(withdrawn.withdrawal.sourceAuthorFutureUseState).toBe("withdrawn");
    const afterWithdrawalCapture = await captureQueries(() =>
      database.transaction((transaction) =>
        loadSharedRuntimeSourceViewUsing(transaction, {
          fixtureNamespace,
          principalId: fixture.daniel.id,
          turn: secondAcquire.turn,
        }),
      ),
    );
    if (afterWithdrawalCapture.value.status !== "available") {
      throw new Error(
        `Expected fresh metadata after true source withdrawal; received ${JSON.stringify(afterWithdrawalCapture.value)}.`,
      );
    }
    const afterWithdrawalPrefix = proveSharedRuntimeCheckpointPrefix({
      mappingInput: afterWithdrawalCapture.value.mappingInput,
      principalId: fixture.daniel.id,
      throughSeq,
    });
    if (afterWithdrawalPrefix.status !== "proven") {
      throw new Error(
        `Expected the fresh prefix to remain provable after withdrawal; received ${JSON.stringify(afterWithdrawalPrefix)}.`,
      );
    }
    expect(
      afterWithdrawalPrefix.sourceRefs.map(({ sourceId }) => sourceId),
    ).toEqual([secondHumanId]);
    expect(afterWithdrawalPrefix.prefixDigest).not.toBe(
      secondPrefix.prefixDigest,
    );
    expect(
      afterWithdrawalCapture.value.view.sources.find(
        ({ ref }) => ref.sourceId === firstHumanId,
      )?.eligibility,
    ).toBe("excluded");
    assertMetadataOnlyRoomReads(afterWithdrawalCapture.statements);

    const afterWithdrawalRead = await canonicalReader({
      principalId: fixture.daniel.id,
      turn: secondAcquire.turn,
      scopeId: randomUUID(),
    });
    if (afterWithdrawalRead.status !== "allowed") {
      throw new Error(
        `Expected the fresh canonical read after withdrawal; received ${JSON.stringify(afterWithdrawalRead)}.`,
      );
    }
    expect(
      afterWithdrawalRead.messages.map(({ sourceRef }) => sourceRef?.sourceId),
    ).toEqual([secondHumanId, firstTriggerId, tailId, secondTriggerId]);
    expect(
      afterWithdrawalRead.messages.some(
        ({ sourceRef }) => sourceRef?.sourceId === firstHumanId,
      ),
    ).toBe(false);
    expect(afterWithdrawalRead.readStamp.viewDigest).not.toBe(
      secondRead.readStamp.viewDigest,
    );
  }, 120_000);

  it("rejects invalid Shared checkpoint boundaries without changing source authority", async () => {
    if (!connection) throw new Error("Database connection is not initialized.");
    const { fixture, fixtureNamespace, suffix } =
      await createFixture("invalid-prefix");
    const roomService = createNativeRoomService(fixture);
    const firstHumanId = randomUUID();
    const firstHuman = await roomService.sendMessage(
      fixture.maya.id,
      fixture.caseId,
      {
        text: `Eligible prefix source one ${suffix}.`,
        clientMessageId: firstHumanId,
        expectedRoomVersion: fixture.generated.result.roomVersion,
        idempotencyKey: `shared-source-invalid-prefix-${suffix}-maya`,
      },
    );
    const secondHumanId = randomUUID();
    await roomService.sendMessage(fixture.daniel.id, fixture.caseId, {
      text: `Boundary prefix source two ${suffix}.`,
      clientMessageId: secondHumanId,
      expectedRoomVersion: firstHuman.room.roomVersion,
      idempotencyKey: `shared-source-invalid-prefix-${suffix}-daniel`,
    });
    const secondWithdrawal = await withdrawSource(
      fixture,
      fixtureNamespace,
      secondHumanId,
      fixture.daniel.id,
    );
    expect(secondWithdrawal.withdrawal.sourceAuthorFutureUseState).toBe(
      "withdrawn",
    );

    const roomAfterSecondWithdrawal = await fixture.room.getRoom(
      fixture.maya.id,
      fixture.caseId,
    );
    const triggerId = randomUUID();
    const trigger = await roomService.sendMessage(
      fixture.maya.id,
      fixture.caseId,
      {
        text: `@Emorapy, inspect this synthetic Room ${suffix}.`,
        clientMessageId: triggerId,
        expectedRoomVersion: roomAfterSecondWithdrawal.roomVersion,
        facilitatorRequested: true,
        requestKind: "direct_conversation",
        idempotencyKey: `shared-source-invalid-prefix-${suffix}-trigger`,
      },
    );
    const intent = await readIntent(
      fixtureNamespace,
      fixture.caseId,
      triggerId,
    );
    const { turn } = await acquireTurn(fixture, intent);
    const loaded = await connection.database.transaction((transaction) =>
      loadSharedRuntimeSourceViewUsing(transaction, {
        fixtureNamespace,
        principalId: fixture.maya.id,
        turn,
      }),
    );
    if (loaded.status !== "available") {
      throw new Error(
        `Expected a true captured source view for invalid boundary checks; received ${JSON.stringify(loaded)}.`,
      );
    }

    const sourceSequences = await connection.pool.query<{
      id: string;
      message_sequence: string;
    }>(
      `select id::text as id, message_sequence::text as message_sequence
       from room_messages
       where fixture_namespace = $1 and case_id = $2::uuid
         and id in ($3::uuid, $4::uuid)`,
      [fixtureNamespace, fixture.caseId, firstHumanId, secondHumanId],
    );
    const sequenceById = new Map(
      sourceSequences.rows.map((row) => [row.id, row.message_sequence]),
    );
    const firstHumanSequence = sequenceById.get(firstHumanId);
    const secondHumanSequence = sequenceById.get(secondHumanId);
    if (
      sourceSequences.rows.length !== 2 ||
      firstHumanSequence === undefined ||
      secondHumanSequence === undefined
    ) {
      throw new Error("Expected both exact Room prefix boundary sequences.");
    }
    const validPrefix = proveSharedRuntimeCheckpointPrefix({
      mappingInput: loaded.mappingInput,
      principalId: fixture.maya.id,
      throughSeq: secondHumanSequence,
    });
    if (validPrefix.status !== "proven") {
      throw new Error(
        `Expected a real eligible prefix before invalid-boundary checks; received ${JSON.stringify(validPrefix)}.`,
      );
    }
    expect(validPrefix.sourceRefs.map(({ sourceId }) => sourceId)).toEqual([
      firstHumanId,
    ]);
    expect(
      proveSharedRuntimeCheckpointPrefix({
        mappingInput: loaded.mappingInput,
        principalId: fixture.maya.id,
        throughSeq: "not-a-sequence",
      }),
    ).toEqual({ status: "unavailable", reason: "invalid_input" });
    expect(
      proveSharedRuntimeCheckpointPrefix({
        mappingInput: loaded.mappingInput,
        principalId: fixture.maya.id,
        throughSeq: turn.trigger.source.seq,
      }),
    ).toEqual({ status: "unavailable", reason: "invalid_prefix" });
    expect(
      proveSharedRuntimeCheckpointPrefix({
        mappingInput: loaded.mappingInput,
        principalId: fixture.maya.id,
        throughSeq: (BigInt(turn.readThroughSeq) + 1n).toString(),
      }),
    ).toEqual({ status: "unavailable", reason: "invalid_prefix" });
    expect(
      proveSharedRuntimeCheckpointPrefix({
        mappingInput: loaded.mappingInput,
        principalId: fixture.maya.id,
        throughSeq: secondHumanSequence,
      }),
    ).toEqual(validPrefix);

    const missingBoundaryInput = {
      ...loaded.mappingInput,
      rows: loaded.mappingInput.rows.filter(({ id }) => id !== secondHumanId),
    };
    expect(
      proveSharedRuntimeCheckpointPrefix({
        mappingInput: missingBoundaryInput,
        principalId: fixture.maya.id,
        throughSeq: secondHumanSequence,
      }),
    ).toEqual({ status: "unavailable", reason: "invalid_prefix" });

    const reloaded = await connection.database.transaction((transaction) =>
      loadSharedRuntimeSourceViewUsing(transaction, {
        fixtureNamespace,
        principalId: fixture.maya.id,
        turn,
      }),
    );
    if (reloaded.status !== "available") {
      throw new Error(
        `Expected source authority to remain readable after pure boundary checks; received ${JSON.stringify(reloaded)}.`,
      );
    }
    expect(reloaded.view.domainAuthorityDigest).toBe(
      loaded.view.domainAuthorityDigest,
    );
    const firstWithdrawal = await withdrawSource(
      fixture,
      fixtureNamespace,
      firstHumanId,
      fixture.maya.id,
    );
    expect(firstWithdrawal.withdrawal.sourceAuthorFutureUseState).toBe(
      "withdrawn",
    );
    const afterFirstWithdrawal = await connection.database.transaction(
      (transaction) =>
        loadSharedRuntimeSourceViewUsing(transaction, {
          fixtureNamespace,
          principalId: fixture.maya.id,
          turn,
        }),
    );
    if (afterFirstWithdrawal.status !== "available") {
      throw new Error(
        `Expected fresh metadata after withdrawing the final eligible prefix source; received ${JSON.stringify(afterFirstWithdrawal)}.`,
      );
    }
    expect(
      proveSharedRuntimeCheckpointPrefix({
        mappingInput: afterFirstWithdrawal.mappingInput,
        principalId: fixture.maya.id,
        throughSeq: firstHumanSequence,
      }),
    ).toEqual({ status: "unavailable", reason: "invalid_prefix" });
    expect(afterFirstWithdrawal.view.domainAuthorityDigest).not.toBe(
      reloaded.view.domainAuthorityDigest,
    );
    expect(trigger.room.roomVersion).toBeGreaterThan(
      roomAfterSecondWithdrawal.roomVersion,
    );
  }, 120_000);

  it("reads more than 64 Room messages, fixes the acquired watermark, and excludes a withdrawn non-trigger source", async () => {
    if (!connection) throw new Error("Database connection is not initialized.");
    const { fixture, fixtureNamespace, suffix } = await createFixture("large");
    const roomService = createNativeRoomService(fixture);
    let roomVersion = fixture.generated.result.roomVersion;
    const history: { id: string; text: string; actorId: string }[] = [];

    for (let index = 0; index < 66; index += 1) {
      const actorId = index % 2 === 0 ? fixture.maya.id : fixture.daniel.id;
      const id = randomUUID();
      const text = `Shared Room history ${index} ${suffix}`;
      const sent = await roomService.sendMessage(actorId, fixture.caseId, {
        text,
        clientMessageId: id,
        expectedRoomVersion: roomVersion,
        idempotencyKey: `shared-source-large-${suffix}-${index}`,
      });
      roomVersion = sent.room.roomVersion;
      history.push({ id, text, actorId });
    }

    const triggerId = randomUUID();
    const triggerText = `@Emorapy, read the complete fictional Room history ${suffix}.`;
    const trigger = await roomService.sendMessage(
      fixture.maya.id,
      fixture.caseId,
      {
        text: triggerText,
        clientMessageId: triggerId,
        expectedRoomVersion: roomVersion,
        facilitatorRequested: true,
        requestKind: "direct_conversation",
        idempotencyKey: `shared-source-large-${suffix}-trigger`,
      },
    );
    roomVersion = trigger.room.roomVersion;
    const intent = await readIntent(
      fixtureNamespace,
      fixture.caseId,
      triggerId,
    );
    const { store, turn } = await acquireTurn(fixture, intent);
    expect(BigInt(turn.readThroughSeq)).toBe(BigInt(intent.trigger_seq));

    const sourcePort = createSharedRuntimeSourceReadPort({
      database: connection.database,
      fixtureNamespace,
      sourceContentReadBatchSize: 16,
    });
    const canonicalReader = createCanonicalSourceReader(sourcePort);
    const firstReadCapture = await captureQueries(() =>
      canonicalReader({
        principalId: fixture.maya.id,
        turn,
        scopeId: randomUUID(),
      }),
    );
    const firstRead = firstReadCapture.value;
    if (firstRead.status !== "allowed") {
      const claimRead = await store.readClaim({
        principalId: fixture.maya.id,
        turn,
      });
      const inspectCapture = await captureQueries(() =>
        sourcePort.inspect({
          principalId: fixture.maya.id,
          turn,
        }),
      );
      throw new Error(
        `Expected all ${history.length + 1} captured sources; received ${JSON.stringify(
          {
            firstRead,
            claimRead,
            inspect: inspectCapture.value,
            readQueries: firstReadCapture.statements,
            inspectQueries: inspectCapture.statements,
          },
        )}.`,
      );
    }
    expect(firstRead.status).toBe("allowed");
    const firstReadIds = firstRead.scope.dependencyRefs.map(
      ({ sourceId }) => sourceId,
    );
    expect(firstReadIds).toEqual([...history.map(({ id }) => id), triggerId]);
    expect(firstRead.messages).toHaveLength(67);
    expect(firstRead.messages[0]?.content).toBe(history[0]?.text);
    expect(firstRead.messages.at(-1)?.content).toBe(triggerText);
    expect(bodyReadStatements(firstReadCapture.statements)).toHaveLength(5);

    const appendId = randomUUID();
    const appendText = `This later ordinary message is outside the captured watermark ${suffix}.`;
    await roomService.sendMessage(fixture.daniel.id, fixture.caseId, {
      text: appendText,
      clientMessageId: appendId,
      expectedRoomVersion: roomVersion,
      idempotencyKey: `shared-source-large-${suffix}-after-watermark`,
    });
    const appendSequence = await connection.pool.query<{
      message_sequence: string;
    }>(
      `select message_sequence::text
       from room_messages
       where fixture_namespace = $1 and case_id = $2 and id = $3`,
      [fixtureNamespace, fixture.caseId, appendId],
    );
    expect(
      BigInt(appendSequence.rows[0]?.message_sequence ?? "0"),
    ).toBeGreaterThan(BigInt(turn.readThroughSeq));

    const inspectAfterAppend = await sourcePort.inspect({
      principalId: fixture.maya.id,
      turn,
    });
    expect(inspectAfterAppend.status).toBe("available");
    if (inspectAfterAppend.status !== "available") {
      throw new Error(
        "The captured source view changed after an ordinary append.",
      );
    }
    expect(inspectAfterAppend.view.sources).toHaveLength(67);
    expect(
      inspectAfterAppend.view.sources.some(
        ({ ref }) => ref.sourceId === appendId,
      ),
    ).toBe(false);
    const readAfterAppend = await canonicalReader({
      principalId: fixture.maya.id,
      turn,
      scopeId: randomUUID(),
    });
    expect(readAfterAppend.status).toBe("allowed");
    if (readAfterAppend.status !== "allowed") {
      throw new Error(
        `The append invalidated the captured C1: ${JSON.stringify(readAfterAppend)}.`,
      );
    }
    expect(readAfterAppend.readStamp.viewDigest).toBe(
      firstRead.readStamp.viewDigest,
    );
    expect(readAfterAppend.messages).toHaveLength(67);
    expect(
      readAfterAppend.messages.some(({ content }) => content === appendText),
    ).toBe(false);

    const withdrawnSource = history[0];
    if (!withdrawnSource) throw new Error("Expected a non-trigger source.");
    const withdrawn = await withdrawSource(
      fixture,
      fixtureNamespace,
      withdrawnSource.id,
    );
    expect(withdrawn.withdrawal.sourceAuthorFutureUseState).toBe("withdrawn");

    const staleContents = await captureQueries(() =>
      sourcePort.readContents({
        principalId: fixture.maya.id,
        turn,
        expectedViewDigest: readAfterAppend.readStamp.viewDigest,
        refs: readAfterAppend.scope.dependencyRefs,
      }),
    );
    expect(staleContents.value).toEqual({ status: "changed" });
    expect(bodyReadStatements(staleContents.statements)).toHaveLength(0);

    const freshRead = await canonicalReader({
      principalId: fixture.maya.id,
      turn,
      scopeId: randomUUID(),
    });
    expect(freshRead.status).toBe("allowed");
    if (freshRead.status !== "allowed") {
      throw new Error(
        `Expected a fresh view excluding the withdrawn source: ${JSON.stringify(freshRead)}.`,
      );
    }
    expect(freshRead.excludedCount).toBe(1);
    expect(freshRead.messages).toHaveLength(66);
    expect(
      freshRead.messages.some(
        ({ sourceRef }) => sourceRef?.sourceId === withdrawnSource.id,
      ),
    ).toBe(false);
    expect(
      freshRead.messages.some(({ content }) => content === appendText),
    ).toBe(false);
    expect(freshRead.messages.at(-1)?.content).toBe(triggerText);
  }, 120_000);

  it("rejects actor, mode, duplicate, and cross-Room source batches before reading any body", async () => {
    if (!connection) throw new Error("Database connection is not initialized.");
    const first = await createFixture("scope-a");
    const second = await createFixture("scope-b");
    const firstRoom = createNativeRoomService(first.fixture);
    const secondRoom = createNativeRoomService(second.fixture);

    async function sendMentionPair(
      fixture: ActiveFixture,
      fixtureNamespace: string,
      roomService: ReturnType<typeof createNativeRoomService>,
      label: string,
    ) {
      const firstId = randomUUID();
      const firstText = `Room ${label} true source ${first.suffix}.`;
      const firstSend = await roomService.sendMessage(
        fixture.daniel.id,
        fixture.caseId,
        {
          text: firstText,
          clientMessageId: firstId,
          expectedRoomVersion: fixture.generated.result.roomVersion,
          idempotencyKey: `shared-source-${label}-${randomUUID()}`,
        },
      );
      const triggerId = randomUUID();
      await roomService.sendMessage(fixture.maya.id, fixture.caseId, {
        text: `@Emorapy, read Room ${label}.`,
        clientMessageId: triggerId,
        expectedRoomVersion: firstSend.room.roomVersion,
        facilitatorRequested: true,
        requestKind: "direct_conversation",
        idempotencyKey: `shared-source-${label}-trigger-${randomUUID()}`,
      });
      const intent = await readIntent(
        fixtureNamespace,
        fixture.caseId,
        triggerId,
      );
      const acquired = await acquireTurn(fixture, intent);
      return { intent, acquired, firstId };
    }

    const firstContext = await sendMentionPair(
      first.fixture,
      first.fixtureNamespace,
      firstRoom,
      "scope-a",
    );
    const secondContext = await sendMentionPair(
      second.fixture,
      second.fixtureNamespace,
      secondRoom,
      "scope-b",
    );
    const firstPort = createSharedRuntimeSourceReadPort({
      database: connection.database,
      fixtureNamespace: first.fixtureNamespace,
      sourceContentReadBatchSize: 4,
    });
    const secondPort = createSharedRuntimeSourceReadPort({
      database: connection.database,
      fixtureNamespace: second.fixtureNamespace,
      sourceContentReadBatchSize: 4,
    });
    const firstRead = await createCanonicalSourceReader(firstPort)({
      principalId: first.fixture.maya.id,
      turn: firstContext.acquired.turn,
      scopeId: randomUUID(),
    });
    expect(firstRead.status).toBe("allowed");
    if (firstRead.status !== "allowed") {
      throw new Error(
        `Expected the first Room C1: ${JSON.stringify(firstRead)}.`,
      );
    }
    const otherInspect = await secondPort.inspect({
      principalId: second.fixture.maya.id,
      turn: secondContext.acquired.turn,
    });
    expect(otherInspect.status).toBe("available");
    if (otherInspect.status !== "available") {
      throw new Error("Expected metadata for the actual foreign-Room source.");
    }
    const foreignRef = otherInspect.view.sources[0]?.ref;
    const firstRef = firstRead.scope.dependencyRefs[0];
    if (!foreignRef || !firstRef) {
      throw new Error("Expected actual source refs from both Rooms.");
    }
    expect(foreignRef.threadId).toBe(secondContext.acquired.turn.threadId);
    expect(foreignRef.sourceId).toBe(secondContext.firstId);

    const personalTurn: TurnIdentity = {
      ...firstContext.acquired.turn,
      mode: "personal",
      participants: [first.fixture.maya.id],
      trigger: {
        ...firstContext.acquired.turn.trigger,
        kind: "personal_send",
      },
    };
    const invalidBatches: ReadonlyArray<
      Readonly<{
        label: string;
        principalId: string;
        turn: TurnIdentity;
        refs: readonly SourceRef[];
      }>
    > = [
      {
        label: "another participant as principal",
        principalId: first.fixture.daniel.id,
        turn: firstContext.acquired.turn,
        refs: [firstRef],
      },
      {
        label: "parsed Personal mode",
        principalId: first.fixture.maya.id,
        turn: personalTurn,
        refs: [firstRef],
      },
      {
        label: "duplicate source ref",
        principalId: first.fixture.maya.id,
        turn: firstContext.acquired.turn,
        refs: [firstRef, firstRef],
      },
      {
        label: "mixed Room source",
        principalId: first.fixture.maya.id,
        turn: firstContext.acquired.turn,
        refs: [firstRef, foreignRef],
      },
      {
        label: "foreign thread on a local source id",
        principalId: first.fixture.maya.id,
        turn: firstContext.acquired.turn,
        refs: [{ ...firstRef, threadId: secondContext.acquired.turn.threadId }],
      },
    ];

    for (const invalid of invalidBatches) {
      const rejected = await captureQueries(() =>
        firstPort.readContents({
          principalId: invalid.principalId,
          turn: invalid.turn,
          expectedViewDigest: firstRead.readStamp.viewDigest,
          refs: invalid.refs,
        }),
      );
      expect(rejected.value.status, invalid.label).toBe("denied");
      expect(
        bodyReadStatements(rejected.statements),
        invalid.label,
      ).toHaveLength(0);
    }
  }, 120_000);

  it("keeps older allowed sources across Human Only and excludes Human Only messages", async () => {
    if (!connection) throw new Error("Database connection is not initialized.");
    const { fixture, fixtureNamespace, suffix } =
      await createFixture("charter");
    const roomService = createNativeRoomService(fixture);
    const oldSourceId = randomUUID();
    const oldSourceText = `Allowed source from the earlier charter ${suffix}.`;
    const oldSource = await roomService.sendMessage(
      fixture.maya.id,
      fixture.caseId,
      {
        text: oldSourceText,
        clientMessageId: oldSourceId,
        expectedRoomVersion: fixture.generated.result.roomVersion,
        idempotencyKey: `shared-source-charter-${suffix}-old-source`,
      },
    );
    const oldTriggerId = randomUUID();
    const oldTrigger = await roomService.sendMessage(
      fixture.maya.id,
      fixture.caseId,
      {
        text: `@Emorapy, this earlier Mention will be made terminal ${suffix}.`,
        clientMessageId: oldTriggerId,
        expectedRoomVersion: oldSource.room.roomVersion,
        facilitatorRequested: true,
        requestKind: "direct_conversation",
        idempotencyKey: `shared-source-charter-${suffix}-old-trigger`,
      },
    );
    const oldIntent = await readIntent(
      fixtureNamespace,
      fixture.caseId,
      oldTriggerId,
    );

    const currentRoom = await fixture.room.getRoom(
      fixture.maya.id,
      fixture.caseId,
    );
    const listen = await fixture.room.proposeCharter(
      fixture.maya.id,
      fixture.caseId,
      {
        mode: "listen",
        triggerIds: [],
        expectedRoomVersion: currentRoom.roomVersion,
        expectedEffectiveCharterVersion: currentRoom.charter.version,
        expectedPendingCharterVersion: null,
        idempotencyKey: `shared-source-charter-${suffix}-listen`,
      },
    );
    expect(listen.room.charter.mode).toBe("listen");

    const store = createSharedRuntimeExecutionStore({
      database: connection.database,
      fixtureNamespace,
      leaseDurationMs: 30_000,
    });
    const settledOldIntent = await store.acquire({
      principalId: fixture.maya.id,
      roomId: oldIntent.room_id,
      operationId: oldIntent.operation_id,
      workerId: `shared-source-charter-${suffix}-old-worker`,
    });
    expect(settledOldIntent.status).toBe("authority_changed");

    const humanOnlyId = randomUUID();
    const humanOnlyText = `This Human Only message must stay excluded ${suffix}.`;
    const humanOnly = await roomService.sendMessage(
      fixture.daniel.id,
      fixture.caseId,
      {
        text: humanOnlyText,
        clientMessageId: humanOnlyId,
        expectedRoomVersion: listen.room.roomVersion,
        idempotencyKey: `shared-source-charter-${suffix}-human-only`,
      },
    );
    const humanOnlyRow = await connection.pool.query<{
      creation_shared_ai_use_class: string | null;
      future_shared_ai_use_status: string | null;
    }>(
      `select creation_shared_ai_use_class, future_shared_ai_use_status
       from room_messages
       where fixture_namespace = $1 and case_id = $2 and id = $3`,
      [fixtureNamespace, fixture.caseId, humanOnlyId],
    );
    expect(humanOnlyRow.rows).toEqual([
      {
        creation_shared_ai_use_class: "ordinary_prohibited",
        future_shared_ai_use_status: "prohibited",
      },
    ]);

    const roomBeforeRestore = await fixture.room.getRoom(
      fixture.maya.id,
      fixture.caseId,
    );
    const mentionProposal = await fixture.room.proposeCharter(
      fixture.maya.id,
      fixture.caseId,
      {
        mode: "mention",
        triggerIds: [],
        expectedRoomVersion: roomBeforeRestore.roomVersion,
        expectedEffectiveCharterVersion: roomBeforeRestore.charter.version,
        expectedPendingCharterVersion: null,
        idempotencyKey: `shared-source-charter-${suffix}-mention-proposal`,
      },
    );
    const restored = await fixture.room.decideCharter(
      fixture.daniel.id,
      fixture.caseId,
      mentionProposal.room.pendingCharter!.version,
      {
        decision: "approve",
        expectedRoomVersion: mentionProposal.room.roomVersion,
        expectedEffectiveCharterVersion: roomBeforeRestore.charter.version,
        expectedPendingCharterVersion:
          mentionProposal.room.pendingCharter!.version,
        idempotencyKey: `shared-source-charter-${suffix}-restore-mention-approve`,
      },
    );
    expect(restored.room.charter.mode).toBe("mention");

    const newTriggerId = randomUUID();
    const newTriggerText = `@Emorapy, use the current eligible Room context ${suffix}.`;
    await roomService.sendMessage(fixture.maya.id, fixture.caseId, {
      text: newTriggerText,
      clientMessageId: newTriggerId,
      expectedRoomVersion: restored.room.roomVersion,
      facilitatorRequested: true,
      requestKind: "direct_conversation",
      idempotencyKey: `shared-source-charter-${suffix}-new-trigger`,
    });
    const newIntent = await readIntent(
      fixtureNamespace,
      fixture.caseId,
      newTriggerId,
    );
    const { turn } = await acquireTurn(fixture, newIntent);
    const sourcePort = createSharedRuntimeSourceReadPort({
      database: connection.database,
      fixtureNamespace,
      sourceContentReadBatchSize: 2,
    });
    const inspected = await sourcePort.inspect({
      principalId: fixture.maya.id,
      turn,
    });
    expect(inspected.status).toBe("available");
    if (inspected.status !== "available") {
      throw new Error("Expected complete post-charter metadata.");
    }
    const oldSourceMetadata = inspected.view.sources.find(
      ({ ref }) => ref.sourceId === oldSourceId,
    );
    const humanOnlyMetadata = inspected.view.sources.find(
      ({ ref }) => ref.sourceId === humanOnlyId,
    );
    expect(oldSourceMetadata).toMatchObject({ eligibility: "eligible" });
    expect(humanOnlyMetadata).toMatchObject({ eligibility: "excluded" });

    const charterVersions = await connection.pool.query<{
      id: string;
      charter_version_at_creation: string;
    }>(
      `select id::text,
              charter_version_at_creation::text as charter_version_at_creation
       from room_messages
       where fixture_namespace = $1 and case_id = $2 and id = any($3::uuid[])`,
      [fixtureNamespace, fixture.caseId, [oldSourceId, newTriggerId]],
    );
    const oldCharterVersion = charterVersions.rows.find(
      ({ id }) => id === oldSourceId,
    )?.charter_version_at_creation;
    const currentCharterVersion = charterVersions.rows.find(
      ({ id }) => id === newTriggerId,
    )?.charter_version_at_creation;
    if (!oldCharterVersion || !currentCharterVersion) {
      throw new Error("Expected both original and current charter bindings.");
    }
    expect(BigInt(oldCharterVersion)).toBeLessThan(
      BigInt(currentCharterVersion),
    );

    const read = await createCanonicalSourceReader(sourcePort)({
      principalId: fixture.maya.id,
      turn,
      scopeId: randomUUID(),
    });
    expect(read.status).toBe("allowed");
    if (read.status !== "allowed") {
      throw new Error(
        `Expected current eligible history: ${JSON.stringify(read)}.`,
      );
    }
    expect(read.excludedCount).toBe(1);
    expect(
      read.messages.some(
        ({ sourceRef }) => sourceRef?.sourceId === oldSourceId,
      ),
    ).toBe(true);
    expect(
      read.messages.some(
        ({ sourceRef }) => sourceRef?.sourceId === humanOnlyId,
      ),
    ).toBe(false);
    expect(read.messages.some(({ content }) => content === humanOnlyText)).toBe(
      false,
    );
    expect(read.messages.at(-1)?.content).toBe(newTriggerText);
    expect(humanOnly.room.roomVersion).toBeGreaterThan(listen.room.roomVersion);
    expect(oldTrigger.room.roomVersion).toBeLessThan(listen.room.roomVersion);
  }, 120_000);

  it("reads a Human Only source after its exact shared conversation grant is approved", async () => {
    if (!connection) throw new Error("Database connection is not initialized.");
    const { fixture, fixtureNamespace, suffix } =
      await createFixture("grant-proof");
    const roomService = createNativeRoomService(fixture);

    const initialSourceId = randomUUID();
    await roomService.sendMessage(fixture.maya.id, fixture.caseId, {
      text: `Ordinary ECR history starts here ${suffix}.`,
      clientMessageId: initialSourceId,
      expectedRoomVersion: fixture.generated.result.roomVersion,
      idempotencyKey: `shared-source-grant-proof-${suffix}-initial`,
    });
    const currentRoom = await fixture.room.getRoom(
      fixture.maya.id,
      fixture.caseId,
    );
    const listen = await fixture.room.proposeCharter(
      fixture.maya.id,
      fixture.caseId,
      {
        mode: "listen",
        triggerIds: [],
        expectedRoomVersion: currentRoom.roomVersion,
        expectedEffectiveCharterVersion: currentRoom.charter.version,
        expectedPendingCharterVersion: null,
        idempotencyKey: `shared-source-grant-proof-${suffix}-listen`,
      },
    );
    expect(listen.room.charter.mode).toBe("listen");

    const humanOnlyId = randomUUID();
    const humanOnlyText = `Both participants approved this exact Human Only source ${suffix}.`;
    const humanOnly = await roomService.sendMessage(
      fixture.daniel.id,
      fixture.caseId,
      {
        text: humanOnlyText,
        clientMessageId: humanOnlyId,
        expectedRoomVersion: listen.room.roomVersion,
        idempotencyKey: `shared-source-grant-proof-${suffix}-human-only`,
      },
    );

    const roomBeforeRestore = await fixture.room.getRoom(
      fixture.maya.id,
      fixture.caseId,
    );
    const mentionProposal = await fixture.room.proposeCharter(
      fixture.maya.id,
      fixture.caseId,
      {
        mode: "mention",
        triggerIds: [],
        expectedRoomVersion: roomBeforeRestore.roomVersion,
        expectedEffectiveCharterVersion: roomBeforeRestore.charter.version,
        expectedPendingCharterVersion: null,
        idempotencyKey: `shared-source-grant-proof-${suffix}-mention-proposal`,
      },
    );
    const restored = await fixture.room.decideCharter(
      fixture.daniel.id,
      fixture.caseId,
      mentionProposal.room.pendingCharter!.version,
      {
        decision: "approve",
        expectedRoomVersion: mentionProposal.room.roomVersion,
        expectedEffectiveCharterVersion: roomBeforeRestore.charter.version,
        expectedPendingCharterVersion:
          mentionProposal.room.pendingCharter!.version,
        idempotencyKey: `shared-source-grant-proof-${suffix}-restore-mention`,
      },
    );
    expect(restored.room.charter.mode).toBe("mention");

    const databaseNowResult = await connection.pool.query<{
      database_now: string;
    }>("select clock_timestamp()::text as database_now");
    const databaseNow = new Date(databaseNowResult.rows[0]?.database_now ?? "");
    if (!Number.isFinite(databaseNow.getTime())) {
      throw new Error(
        "Expected a valid database clock reading for grant expiry.",
      );
    }
    const sourceIdentity = await connection.pool.query<{
      message_sequence: string;
    }>(
      `select message_sequence::text as message_sequence
       from room_messages
       where fixture_namespace = $1 and case_id = $2 and id = $3`,
      [fixtureNamespace, fixture.caseId, humanOnlyId],
    );
    const sourceSequenceText = sourceIdentity.rows[0]?.message_sequence;
    if (sourceIdentity.rows.length !== 1 || sourceSequenceText === undefined) {
      throw new Error("Expected the sent Human Only source sequence.");
    }
    const sourceSequence = BigInt(sourceSequenceText);
    if (!Number.isSafeInteger(Number(sourceSequence))) {
      throw new Error("The test grant writer requires a safe source sequence.");
    }

    const futureUse = createRoomMessageFutureAiUseService({
      database: connection.database,
      fixtureNamespace,
      now: () => databaseNow,
    });
    const grant = await futureUse.proposeRetrospectiveGrant(
      fixture.maya.id,
      fixture.caseId,
      {
        purpose: "shared_conversation",
        fromSequence: Number(sourceSequence),
        throughSequence: Number(sourceSequence),
        expiresAt: new Date(databaseNow.getTime() + 60 * 60 * 1_000),
        idempotencyKey: `shared-source-grant-proof-${suffix}-grant-proposal`,
      },
    );
    const mayaApproval = await futureUse.decideRetrospectiveGrant(
      fixture.maya.id,
      fixture.caseId,
      grant.grant.id,
      {
        grantVersion: grant.grant.version,
        proposalHash: grant.grant.proposalHash,
        decision: "approve",
        idempotencyKey: `shared-source-grant-proof-${suffix}-maya-approve`,
      },
    );
    expect(mayaApproval.status).toBe("pending");
    const danielApproval = await futureUse.decideRetrospectiveGrant(
      fixture.daniel.id,
      fixture.caseId,
      grant.grant.id,
      {
        grantVersion: grant.grant.version,
        proposalHash: grant.grant.proposalHash,
        decision: "approve",
        idempotencyKey: `shared-source-grant-proof-${suffix}-daniel-approve`,
      },
    );
    expect(danielApproval.status).toBe("effective");

    const capturedSource = await connection.pool.query<{
      author_type: string;
      author_user_id: string | null;
      message_type: string;
      status: string;
      creation_shared_ai_use_class: string | null;
      source_author_future_use_version: string | null;
      source_author_future_use_state: string | null;
      retrospective_grant_id: string | null;
      retrospective_grant_version: string | null;
      future_shared_ai_use_status: string | null;
      invalidated_at: string | null;
      source_time_compatibility_revision: string | null;
      source_time_migration_provenance: string | null;
    }>(
      `select author_type, author_user_id::text, message_type, status,
              creation_shared_ai_use_class,
              source_author_future_use_version::text,
              source_author_future_use_state,
              retrospective_grant_id::text,
              retrospective_grant_version::text,
              future_shared_ai_use_status, invalidated_at::text,
              source_time_compatibility_revision::text,
              source_time_migration_provenance
       from room_messages
       where fixture_namespace = $1 and case_id = $2 and id = $3`,
      [fixtureNamespace, fixture.caseId, humanOnlyId],
    );
    expect(capturedSource.rows).toEqual([
      expect.objectContaining({
        author_type: "human",
        author_user_id: fixture.daniel.id,
        message_type: "human",
        status: "saved",
        creation_shared_ai_use_class: "ordinary_prohibited",
        source_author_future_use_state: "eligible",
        retrospective_grant_id: grant.grant.id,
        retrospective_grant_version: String(grant.grant.version),
        future_shared_ai_use_status: "eligible",
        invalidated_at: null,
        source_time_compatibility_revision: String(
          sharedAiSourceTimeCompatibilityRevision,
        ),
        source_time_migration_provenance: "new_write",
      }),
    ]);
    expect(
      BigInt(capturedSource.rows[0]?.source_author_future_use_version ?? "0"),
    ).toBeGreaterThan(0n);

    const conversePublisher = await createLegacyConversePublisher(
      fixture,
      fixtureNamespace,
      suffix,
      () => databaseNow,
    );
    const conversePublication = await conversePublisher.publish({
      actorId: fixture.maya.id,
      text: `@Emorapy, summarize the approved source ${suffix}.`,
      idempotencyKey: `shared-source-grant-proof-${suffix}-converse`,
    });
    expect(conversePublisher.providerInvocationCount()).toBe(1);
    const grantedDependencyItem = await connection.pool.query<{
      subject_type: string;
      source_id: string;
      source_version: string;
      authority: string;
      room_message_id: string;
    }>(
      `select subject_type::text, source_id, source_version::text,
              authority::text, room_message_id::text
       from decision_core_manifest_items
       where manifest_id = $1::uuid and room_message_id = $2::uuid`,
      [conversePublication.manifestId, humanOnlyId],
    );
    expect(grantedDependencyItem.rows).toEqual([
      expect.objectContaining({
        subject_type: "room_message",
        source_id: `message:${humanOnlyId}:v1`,
        source_version: "1",
        authority: "shared_human_message",
        room_message_id: humanOnlyId,
      }),
    ]);

    const newTriggerId = randomUUID();
    const newTriggerText = `@Emorapy, use this newly approved exact context ${suffix}.`;
    const roomAfterConverse = await fixture.room.getRoom(
      fixture.maya.id,
      fixture.caseId,
    );
    await roomService.sendMessage(fixture.maya.id, fixture.caseId, {
      text: newTriggerText,
      clientMessageId: newTriggerId,
      expectedRoomVersion: roomAfterConverse.roomVersion,
      facilitatorRequested: true,
      requestKind: "direct_conversation",
      idempotencyKey: `shared-source-grant-proof-${suffix}-mention`,
    });
    const intent = await readIntent(
      fixtureNamespace,
      fixture.caseId,
      newTriggerId,
    );
    const { turn } = await acquireTurn(fixture, intent);
    const sourcePort = createSharedRuntimeSourceReadPort({
      database: connection.database,
      fixtureNamespace,
      sourceContentReadBatchSize: 2,
    });
    const inspected = await captureQueries(() =>
      sourcePort.inspect({ principalId: fixture.maya.id, turn }),
    );
    const read = await createCanonicalSourceReader(sourcePort)({
      principalId: fixture.maya.id,
      turn,
      scopeId: randomUUID(),
    });
    const inspectionResult =
      inspected.value.status === "available"
        ? inspected.value.status
        : inspected.value.status === "unavailable"
          ? inspected.value.reason
          : inspected.value.status;
    const readerResult =
      read.status === "allowed"
        ? read.status
        : read.status === "unavailable"
          ? read.reason
          : read.status;
    expect({ inspection: inspectionResult, reader: readerResult }).toEqual({
      inspection: "available",
      reader: "allowed",
    });
    expect(inspected.value.status).toBe("available");
    if (inspected.value.status !== "available") {
      throw new Error(
        `Expected grant-approved source metadata: ${JSON.stringify(inspected.value)}.`,
      );
    }
    const metadataStatements = inspected.statements.filter((statement) =>
      /\broom_messages\b/i.test(statement),
    );
    expect(metadataStatements.length).toBeGreaterThan(0);
    expect(metadataStatements.some(selectsWildcardProjection)).toBe(false);
    const hashExpression =
      /encode\s*\(\s*sha256\s*\(\s*convert_to\s*\(\s*message\.display_content\s*,\s*'UTF8'\s*\)\s*\)\s*,\s*'hex'\s*\)\s+as\s+content_hash/i;
    const inspectHashStatements = bodyReadStatements(inspected.statements);
    expect(inspectHashStatements).toHaveLength(2);
    for (const statement of inspectHashStatements) {
      expect(statement).toMatch(hashExpression);
      const projection = statement.match(/\bselect\b([\s\S]*?)\bfrom\b/i)?.[1];
      expect(projection).toBeDefined();
      expect(projection?.replace(hashExpression, "")).not.toMatch(
        /\bdisplay_content\b/i,
      );
    }

    expect(read.status).toBe("allowed");
    if (read.status !== "allowed") {
      throw new Error(
        `Expected approved Human Only history after grant proof: ${JSON.stringify({ read, grant: grant.grant, capturedSource: capturedSource.rows[0] })}.`,
      );
    }
    expect(
      read.messages.some(
        ({ sourceRef, content }) =>
          sourceRef?.sourceId === humanOnlyId && content === humanOnlyText,
      ),
    ).toBe(true);
    expect(
      read.messages.some(
        ({ sourceRef, content }) =>
          sourceRef?.sourceId === conversePublication.message.id &&
          content === conversePublication.message.display_content,
      ),
    ).toBe(true);
    expect(read.messages.at(-1)?.content).toBe(newTriggerText);
    expect(humanOnly.room.roomVersion).toBeGreaterThan(listen.room.roomVersion);
    const converseMessage = read.messages.find(
      ({ sourceRef }) => sourceRef?.sourceId === conversePublication.message.id,
    );
    if (!converseMessage?.sourceRef) {
      throw new Error("Expected the grant-backed Converse source ref.");
    }
    const grantPrefixCapture = await connection.database.transaction(
      (transaction) =>
        loadSharedRuntimeSourceViewUsing(transaction, {
          fixtureNamespace,
          principalId: fixture.maya.id,
          turn,
        }),
    );
    if (grantPrefixCapture.status !== "available") {
      throw new Error(
        `Expected reusable grant-backed source metadata; received ${JSON.stringify(grantPrefixCapture)}.`,
      );
    }
    const grantPrefix = proveSharedRuntimeCheckpointPrefix({
      mappingInput: grantPrefixCapture.mappingInput,
      principalId: fixture.maya.id,
      throughSeq: converseMessage.sourceRef.seq,
    });
    if (grantPrefix.status !== "proven") {
      throw new Error(
        `Expected a prefix containing the true grant and Converse source; received ${JSON.stringify(grantPrefix)}.`,
      );
    }
    expect(grantPrefix.sourceRefs.map(({ sourceId }) => sourceId)).toEqual([
      initialSourceId,
      humanOnlyId,
      conversePublication.mentionId,
      conversePublication.message.id,
    ]);

    const stableRead = await createCanonicalSourceReader(sourcePort)({
      principalId: fixture.maya.id,
      turn,
      scopeId: randomUUID(),
    });
    expect(stableRead.status).toBe("allowed");
    if (stableRead.status !== "allowed") {
      throw new Error(
        `Expected the same C1 to retain its approved source: ${JSON.stringify(stableRead)}.`,
      );
    }
    expect(stableRead.readStamp.viewDigest).toBe(read.readStamp.viewDigest);

    const withdrawal = await withdrawSource(
      fixture,
      fixtureNamespace,
      humanOnlyId,
      fixture.daniel.id,
    );
    expect(withdrawal.withdrawal.sourceAuthorFutureUseState).toBe("withdrawn");
    const humanOnlyRef = read.messages.find(
      ({ sourceRef }) => sourceRef?.sourceId === humanOnlyId,
    )?.sourceRef;
    const assistantRef = read.messages.find(
      ({ sourceRef }) => sourceRef?.sourceId === conversePublication.message.id,
    )?.sourceRef;
    if (!humanOnlyRef || !assistantRef) {
      throw new Error(
        "Expected the approved source and its Converse descendant in the captured C1 read.",
      );
    }
    const staleDigestRead = await captureQueries(() =>
      sourcePort.readContents({
        principalId: fixture.maya.id,
        turn,
        expectedViewDigest: read.readStamp.viewDigest,
        refs: [humanOnlyRef, assistantRef],
      }),
    );
    expect(staleDigestRead.value).toEqual({ status: "changed" });
    expect(bodyReadStatements(staleDigestRead.statements)).toHaveLength(0);

    const freshInspect = await captureQueries(() =>
      sourcePort.inspect({ principalId: fixture.maya.id, turn }),
    );
    expect(freshInspect.value.status).toBe("available");
    expect(bodyReadStatements(freshInspect.statements)).toHaveLength(0);
    if (freshInspect.value.status !== "available") {
      throw new Error(
        `Expected fresh metadata after true withdrawal: ${JSON.stringify(freshInspect.value)}.`,
      );
    }
    expect(
      freshInspect.value.view.sources.find(
        ({ ref }) => ref.sourceId === humanOnlyId,
      ),
    ).toMatchObject({ eligibility: "excluded" });
    expect(
      freshInspect.value.view.sources.find(
        ({ ref }) => ref.sourceId === conversePublication.message.id,
      ),
    ).toMatchObject({ eligibility: "excluded" });
    const freshPrefixCapture = await connection.database.transaction(
      (transaction) =>
        loadSharedRuntimeSourceViewUsing(transaction, {
          fixtureNamespace,
          principalId: fixture.maya.id,
          turn,
        }),
    );
    if (freshPrefixCapture.status !== "available") {
      throw new Error(
        `Expected fresh reusable metadata after grant withdrawal; received ${JSON.stringify(freshPrefixCapture)}.`,
      );
    }
    const freshPrefix = proveSharedRuntimeCheckpointPrefix({
      mappingInput: freshPrefixCapture.mappingInput,
      principalId: fixture.maya.id,
      throughSeq: converseMessage.sourceRef.seq,
    });
    if (freshPrefix.status !== "proven") {
      throw new Error(
        `Expected the fresh prefix to exclude the withdrawn grant dependency; received ${JSON.stringify(freshPrefix)}.`,
      );
    }
    expect(freshPrefix.prefixDigest).not.toBe(grantPrefix.prefixDigest);
    expect(freshPrefix.sourceRefs.map(({ sourceId }) => sourceId)).toEqual([
      initialSourceId,
      conversePublication.mentionId,
    ]);
    const freshRead = await createCanonicalSourceReader(sourcePort)({
      principalId: fixture.maya.id,
      turn,
      scopeId: randomUUID(),
    });
    expect(freshRead.status).toBe("allowed");
    if (freshRead.status !== "allowed") {
      throw new Error(
        `Expected the other Room sources to remain readable: ${JSON.stringify(freshRead)}.`,
      );
    }
    expect(freshRead.readStamp.viewDigest).not.toBe(read.readStamp.viewDigest);
    expect(freshRead.messages.some(({ id }) => id === initialSourceId)).toBe(
      true,
    );
    expect(freshRead.messages.some(({ id }) => id === newTriggerId)).toBe(true);
    expect(freshRead.messages.some(({ id }) => id === humanOnlyId)).toBe(false);
    expect(
      freshRead.messages.some(
        ({ id }) => id === conversePublication.message.id,
      ),
    ).toBe(false);
  }, 120_000);

  it("excludes wrong-purpose and DB-expired grants without hashing either source", async () => {
    if (!connection) throw new Error("Database connection is not initialized.");
    const { fixture, fixtureNamespace, suffix } =
      await createFixture("excluded-grants");
    const roomService = createNativeRoomService(fixture);
    const ordinaryId = randomUUID();
    const ordinaryText = `Ordinary Room history remains available ${suffix}.`;
    await roomService.sendMessage(fixture.maya.id, fixture.caseId, {
      text: ordinaryText,
      clientMessageId: ordinaryId,
      expectedRoomVersion: fixture.generated.result.roomVersion,
      idempotencyKey: `shared-excluded-grants-${suffix}-ordinary`,
    });
    const roomBeforeListen = await fixture.room.getRoom(
      fixture.maya.id,
      fixture.caseId,
    );
    const listen = await fixture.room.proposeCharter(
      fixture.maya.id,
      fixture.caseId,
      {
        mode: "listen",
        triggerIds: [],
        expectedRoomVersion: roomBeforeListen.roomVersion,
        expectedEffectiveCharterVersion: roomBeforeListen.charter.version,
        expectedPendingCharterVersion: null,
        idempotencyKey: `shared-excluded-grants-${suffix}-listen`,
      },
    );
    const interventionSourceId = randomUUID();
    const expiredSourceId = randomUUID();
    const interventionSourceText = `Human Only source for the wrong grant purpose ${suffix}.`;
    const expiredSourceText = `Human Only source for the expired grant ${suffix}.`;
    const interventionSource = await roomService.sendMessage(
      fixture.daniel.id,
      fixture.caseId,
      {
        text: interventionSourceText,
        clientMessageId: interventionSourceId,
        expectedRoomVersion: listen.room.roomVersion,
        idempotencyKey: `shared-excluded-grants-${suffix}-intervention-source`,
      },
    );
    await roomService.sendMessage(fixture.maya.id, fixture.caseId, {
      text: expiredSourceText,
      clientMessageId: expiredSourceId,
      expectedRoomVersion: interventionSource.room.roomVersion,
      idempotencyKey: `shared-excluded-grants-${suffix}-expired-source`,
    });
    const roomBeforeRestore = await fixture.room.getRoom(
      fixture.maya.id,
      fixture.caseId,
    );
    const restore = await fixture.room.proposeCharter(
      fixture.maya.id,
      fixture.caseId,
      {
        mode: "mention",
        triggerIds: [],
        expectedRoomVersion: roomBeforeRestore.roomVersion,
        expectedEffectiveCharterVersion: roomBeforeRestore.charter.version,
        expectedPendingCharterVersion: null,
        idempotencyKey: `shared-excluded-grants-${suffix}-mention-proposal`,
      },
    );
    const restored = await fixture.room.decideCharter(
      fixture.daniel.id,
      fixture.caseId,
      restore.room.pendingCharter!.version,
      {
        decision: "approve",
        expectedRoomVersion: restore.room.roomVersion,
        expectedEffectiveCharterVersion: roomBeforeRestore.charter.version,
        expectedPendingCharterVersion: restore.room.pendingCharter!.version,
        idempotencyKey: `shared-excluded-grants-${suffix}-restore-mention`,
      },
    );
    expect(restored.room.charter.mode).toBe("mention");

    const databaseNowResult = await connection.pool.query<{
      database_now: string;
    }>("select clock_timestamp()::text as database_now");
    const databaseNow = new Date(databaseNowResult.rows[0]?.database_now ?? "");
    if (!Number.isFinite(databaseNow.getTime())) {
      throw new Error("Expected the PostgreSQL clock for grant expiry setup.");
    }
    const sourceSequences = await connection.pool.query<{
      id: string;
      message_sequence: string;
    }>(
      `select id::text, message_sequence::text as message_sequence
       from room_messages
       where fixture_namespace = $1 and case_id = $2
         and id in ($3::uuid, $4::uuid)`,
      [fixtureNamespace, fixture.caseId, interventionSourceId, expiredSourceId],
    );
    const sequenceById = new Map(
      sourceSequences.rows.map((row) => [row.id, BigInt(row.message_sequence)]),
    );
    const interventionSequence = sequenceById.get(interventionSourceId);
    const expiredSequence = sequenceById.get(expiredSourceId);
    if (
      sourceSequences.rows.length !== 2 ||
      interventionSequence === undefined ||
      expiredSequence === undefined ||
      !Number.isSafeInteger(Number(interventionSequence)) ||
      !Number.isSafeInteger(Number(expiredSequence))
    ) {
      throw new Error("Expected exact safe Room sequences for both grants.");
    }

    async function approveGrant(
      input: Readonly<{
        purpose: "shared_conversation" | "facilitator_intervention";
        sequence: bigint;
        serviceNow: Date;
        expiresAt: Date;
        key: string;
      }>,
    ) {
      const futureUse = createRoomMessageFutureAiUseService({
        database: connection!.database,
        fixtureNamespace,
        now: () => input.serviceNow,
      });
      const proposal = await futureUse.proposeRetrospectiveGrant(
        fixture.maya.id,
        fixture.caseId,
        {
          purpose: input.purpose,
          fromSequence: Number(input.sequence),
          throughSequence: Number(input.sequence),
          expiresAt: input.expiresAt,
          idempotencyKey: `${input.key}-proposal`,
        },
      );
      const mayaApproval = await futureUse.decideRetrospectiveGrant(
        fixture.maya.id,
        fixture.caseId,
        proposal.grant.id,
        {
          grantVersion: proposal.grant.version,
          proposalHash: proposal.grant.proposalHash,
          decision: "approve",
          idempotencyKey: `${input.key}-maya-approve`,
        },
      );
      expect(mayaApproval.status).toBe("pending");
      const danielApproval = await futureUse.decideRetrospectiveGrant(
        fixture.daniel.id,
        fixture.caseId,
        proposal.grant.id,
        {
          grantVersion: proposal.grant.version,
          proposalHash: proposal.grant.proposalHash,
          decision: "approve",
          idempotencyKey: `${input.key}-daniel-approve`,
        },
      );
      expect(danielApproval.status).toBe("effective");
      return proposal.grant;
    }

    const wrongPurposeGrant = await approveGrant({
      purpose: "facilitator_intervention",
      sequence: interventionSequence,
      serviceNow: databaseNow,
      expiresAt: new Date(databaseNow.getTime() + 60 * 60 * 1_000),
      key: `shared-excluded-grants-${suffix}-wrong-purpose`,
    });
    const expiredGrantNow = new Date(databaseNow.getTime() - 10 * 60 * 1_000);
    const expiredGrantExpiry = new Date(databaseNow.getTime() - 5 * 60 * 1_000);
    const expiredGrant = await approveGrant({
      purpose: "shared_conversation",
      sequence: expiredSequence,
      serviceNow: expiredGrantNow,
      expiresAt: expiredGrantExpiry,
      key: `shared-excluded-grants-${suffix}-expired`,
    });
    const persistedGrants = await connection.pool.query<{
      id: string;
      purpose: string;
      status: string;
      expires_at: string;
      unexpired: boolean;
    }>(
      `select id::text, purpose::text, status::text, expires_at::text,
              expires_at > clock_timestamp() as unexpired
       from room_message_retrospective_grants
       where fixture_namespace = $1 and case_id = $2
         and id in ($3::uuid, $4::uuid)
       order by id`,
      [fixtureNamespace, fixture.caseId, wrongPurposeGrant.id, expiredGrant.id],
    );
    expect(persistedGrants.rows).toHaveLength(2);
    const persistedWrongPurpose = persistedGrants.rows.find(
      ({ id }) => id === wrongPurposeGrant.id,
    );
    expect(persistedWrongPurpose).toMatchObject({
      purpose: "facilitator_intervention",
      status: "effective",
      unexpired: true,
    });
    const persistedExpired = persistedGrants.rows.find(
      ({ id }) => id === expiredGrant.id,
    );
    expect(persistedExpired).toMatchObject({
      purpose: "shared_conversation",
      status: "effective",
      unexpired: false,
    });
    expect(Date.parse(persistedExpired?.expires_at ?? "")).toBe(
      expiredGrantExpiry.getTime(),
    );

    const triggerId = randomUUID();
    const triggerText = `@Emorapy, keep only ordinary history ${suffix}.`;
    await roomService.sendMessage(fixture.maya.id, fixture.caseId, {
      text: triggerText,
      clientMessageId: triggerId,
      expectedRoomVersion: restored.room.roomVersion,
      facilitatorRequested: true,
      requestKind: "direct_conversation",
      idempotencyKey: `shared-excluded-grants-${suffix}-trigger`,
    });
    const intent = await readIntent(
      fixtureNamespace,
      fixture.caseId,
      triggerId,
    );
    const { turn } = await acquireTurn(fixture, intent);
    const sourcePort = createSharedRuntimeSourceReadPort({
      database: connection.database,
      fixtureNamespace,
      sourceContentReadBatchSize: 2,
    });
    const inspected = await captureQueries(() =>
      sourcePort.inspect({ principalId: fixture.maya.id, turn }),
    );
    expect(inspected.value.status).toBe("available");
    expect(bodyReadStatements(inspected.statements)).toHaveLength(0);
    expect(inspected.statements.some(selectsWildcardProjection)).toBe(false);
    if (inspected.value.status !== "available") {
      throw new Error(
        `Expected excluded grants to leave a complete metadata view: ${JSON.stringify(inspected.value)}.`,
      );
    }
    const sourceMetadata = new Map(
      inspected.value.view.sources.map(({ ref, eligibility }) => [
        ref.sourceId,
        eligibility,
      ]),
    );
    expect(sourceMetadata.get(ordinaryId)).toBe("eligible");
    expect(sourceMetadata.get(interventionSourceId)).toBe("excluded");
    expect(sourceMetadata.get(expiredSourceId)).toBe("excluded");
    expect(sourceMetadata.get(triggerId)).toBe("eligible");

    const read = await createCanonicalSourceReader(sourcePort)({
      principalId: fixture.maya.id,
      turn,
      scopeId: randomUUID(),
    });
    expect(read.status).toBe("allowed");
    if (read.status !== "allowed") {
      throw new Error(
        `Expected ordinary and trigger history to remain readable: ${JSON.stringify(read)}.`,
      );
    }
    expect(read.excludedCount).toBe(2);
    expect(read.messages.some(({ id }) => id === ordinaryId)).toBe(true);
    expect(read.messages.some(({ id }) => id === triggerId)).toBe(true);
    expect(
      read.messages.some(
        ({ id }) => id === interventionSourceId || id === expiredSourceId,
      ),
    ).toBe(false);
    const excludedRefs = inspected.value.view.sources
      .filter(
        ({ ref }) =>
          ref.sourceId === interventionSourceId ||
          ref.sourceId === expiredSourceId,
      )
      .map(({ ref }) => ref);
    const excludedRequest = await captureQueries(() =>
      sourcePort.readContents({
        principalId: fixture.maya.id,
        turn,
        expectedViewDigest: read.readStamp.viewDigest,
        refs: excludedRefs,
      }),
    );
    expect(excludedRequest.value).toEqual({ status: "denied" });
    expect(bodyReadStatements(excludedRequest.statements)).toHaveLength(0);
  }, 120_000);

  it("rejects stale C1 after a real lease reclaim and a real trigger withdrawal", async () => {
    if (!connection) throw new Error("Database connection is not initialized.");
    const { fixture, fixtureNamespace, suffix } =
      await createFixture("reclaim");
    const roomService = createNativeRoomService(fixture);
    const firstId = randomUUID();
    const firstSend = await roomService.sendMessage(
      fixture.maya.id,
      fixture.caseId,
      {
        text: `Reclaim history source ${suffix}.`,
        clientMessageId: firstId,
        expectedRoomVersion: fixture.generated.result.roomVersion,
        idempotencyKey: `shared-source-reclaim-${suffix}-history`,
      },
    );
    const triggerId = randomUUID();
    const triggerText = `@Emorapy, capture this reclaim test ${suffix}.`;
    await roomService.sendMessage(fixture.maya.id, fixture.caseId, {
      text: triggerText,
      clientMessageId: triggerId,
      expectedRoomVersion: firstSend.room.roomVersion,
      facilitatorRequested: true,
      requestKind: "direct_conversation",
      idempotencyKey: `shared-source-reclaim-${suffix}-trigger`,
    });
    const intent = await readIntent(
      fixtureNamespace,
      fixture.caseId,
      triggerId,
    );
    const firstClaim = await acquireTurn(
      fixture,
      intent,
      30_000,
      `shared-source-reclaim-${suffix}-worker-a`,
    );
    const sourcePort = createSharedRuntimeSourceReadPort({
      database: connection.database,
      fixtureNamespace,
      sourceContentReadBatchSize: 2,
    });
    const firstRead = await createCanonicalSourceReader(sourcePort)({
      principalId: fixture.maya.id,
      turn: firstClaim.turn,
      scopeId: randomUUID(),
    });
    expect(firstRead.status).toBe("allowed");
    if (firstRead.status !== "allowed") {
      throw new Error(`Expected the initial C1: ${JSON.stringify(firstRead)}.`);
    }

    const expiredLease = await connection.pool.query(
      `update shared_runtime_operations
       set lease_expires_at = clock_timestamp() - interval '1 second'
       where fixture_namespace = $1 and operation_id = $2::uuid
         and state = 'preparing' and fence = $3::bigint`,
      [fixtureNamespace, intent.operation_id, firstClaim.turn.authority.fence],
    );
    expect(expiredLease.rowCount).toBe(1);
    const expiredClock = await connection.pool.query<{ expired: boolean }>(
      `select lease_expires_at < clock_timestamp() as expired
       from shared_runtime_operations
       where fixture_namespace = $1 and operation_id = $2::uuid`,
      [fixtureNamespace, intent.operation_id],
    );
    expect(expiredClock.rows[0]?.expired).toBe(true);
    const reclaimedStore = createSharedRuntimeExecutionStore({
      database: connection.database,
      fixtureNamespace,
      leaseDurationMs: 30_000,
    });
    const reclaimed = await reclaimedStore.acquire({
      principalId: fixture.maya.id,
      roomId: intent.room_id,
      operationId: intent.operation_id,
      workerId: `shared-source-reclaim-${suffix}-worker-b`,
    });
    expect(reclaimed.status).toBe("acquired");
    if (reclaimed.status !== "acquired") {
      throw new Error(
        `Expected real lease reclaim, received ${reclaimed.status}.`,
      );
    }
    expect(reclaimed.turn.authority.fence).toBe(
      (BigInt(firstClaim.turn.authority.fence) + 1n).toString(),
    );

    const staleRead = await captureQueries(() =>
      sourcePort.readContents({
        principalId: fixture.maya.id,
        turn: firstClaim.turn,
        expectedViewDigest: firstRead.readStamp.viewDigest,
        refs: firstRead.scope.dependencyRefs,
      }),
    );
    expect(staleRead.value).toEqual({ status: "changed" });
    expect(bodyReadStatements(staleRead.statements)).toHaveLength(0);

    const currentRead = await createCanonicalSourceReader(sourcePort)({
      principalId: fixture.maya.id,
      turn: reclaimed.turn,
      scopeId: randomUUID(),
    });
    expect(currentRead.status).toBe("allowed");
    if (currentRead.status !== "allowed") {
      throw new Error(
        `Expected the reclaimed C1: ${JSON.stringify(currentRead)}.`,
      );
    }

    const withdrawal = await withdrawSource(
      fixture,
      fixtureNamespace,
      triggerId,
    );
    expect(withdrawal.withdrawal.sourceAuthorFutureUseState).toBe("withdrawn");
    const afterWithdrawal = await captureQueries(() =>
      sourcePort.readContents({
        principalId: fixture.maya.id,
        turn: reclaimed.turn,
        expectedViewDigest: currentRead.readStamp.viewDigest,
        refs: currentRead.scope.dependencyRefs,
      }),
    );
    expect(afterWithdrawal.value).toEqual({ status: "changed" });
    expect(bodyReadStatements(afterWithdrawal.statements)).toHaveLength(0);
  }, 120_000);

  it("reads a true Converse assistant publication after a native ECR acquire", async () => {
    if (!connection) throw new Error("Database connection is not initialized.");
    const { fixture, fixtureNamespace, suffix } =
      await createFixture("converse-assistant");
    const nativeRoomService = createNativeRoomService(fixture);

    const firstHumanId = randomUUID();
    const firstHumanText = `Converse source Maya ${suffix}.`;
    const firstHuman = await nativeRoomService.sendMessage(
      fixture.maya.id,
      fixture.caseId,
      {
        text: firstHumanText,
        clientMessageId: firstHumanId,
        expectedRoomVersion: fixture.generated.result.roomVersion,
        idempotencyKey: `shared-converse-assistant-${suffix}-maya`,
      },
    );
    const secondHumanId = randomUUID();
    const secondHumanText = `Converse source Daniel ${suffix}.`;
    await nativeRoomService.sendMessage(fixture.daniel.id, fixture.caseId, {
      text: secondHumanText,
      clientMessageId: secondHumanId,
      expectedRoomVersion: firstHuman.room.roomVersion,
      idempotencyKey: `shared-converse-assistant-${suffix}-daniel`,
    });

    const legacyPublisher = await createLegacyConversePublisher(
      fixture,
      fixtureNamespace,
      suffix,
    );
    const conversePublications: Awaited<
      ReturnType<typeof legacyPublisher.publish>
    >[] = [];
    for (let index = 0; index < 9; index += 1) {
      const publication = await legacyPublisher.publish({
        actorId: fixture.maya.id,
        text: `@Emorapy, summarize the shared details ${suffix} turn ${index + 1}.`,
        idempotencyKey: `shared-converse-assistant-${suffix}-legacy-${index + 1}`,
      });
      conversePublications.push(publication);

      const legacyNativeIntent = await connection.pool.query<{
        operation_id: string;
      }>(
        `select operation_id::text
         from shared_runtime_operations
         where fixture_namespace = $1 and case_id = $2::uuid
           and source_message_id = $3::uuid`,
        [fixtureNamespace, fixture.caseId, publication.mentionId],
      );
      expect(legacyNativeIntent.rows).toHaveLength(0);

      const previous = conversePublications[index - 1];
      if (previous) {
        const previousAssistantItem = await connection.pool.query<{
          ordinal: number;
          subject_type: string;
          source_id: string;
          source_version: string;
          authority: string;
          room_message_id: string;
        }>(
          `select ordinal, subject_type::text, source_id,
                  source_version::text, authority::text,
                  room_message_id::text
           from decision_core_manifest_items
           where manifest_id = $1::uuid and room_message_id = $2::uuid`,
          [publication.manifestId, previous.message.id],
        );
        expect(previousAssistantItem.rows).toEqual([
          expect.objectContaining({
            subject_type: "room_message",
            source_id: `message:${previous.message.id}:v${previous.message.version}`,
            source_version: previous.message.version,
            authority: "shared_ai_message_context",
            room_message_id: previous.message.id,
          }),
        ]);
      }
    }
    expect(legacyPublisher.providerInvocationCount()).toBe(9);
    const finalPublication = conversePublications.at(-1);
    if (!finalPublication) {
      throw new Error("Expected nine true Converse publications.");
    }
    const finalManifestFirstHumanItem = await connection.pool.query<{
      room_message_id: string;
    }>(
      `select room_message_id::text
       from decision_core_manifest_items
       where manifest_id = $1::uuid and room_message_id = $2::uuid`,
      [finalPublication.manifestId, firstHumanId],
    );
    expect(finalManifestFirstHumanItem.rows).toHaveLength(0);

    const roomAfterConverse = await fixture.room.getRoom(
      fixture.maya.id,
      fixture.caseId,
    );
    const nativeTriggerId = randomUUID();
    const nativeTriggerText = `@Emorapy, use the complete prior Room conversation ${suffix}.`;
    await nativeRoomService.sendMessage(fixture.maya.id, fixture.caseId, {
      text: nativeTriggerText,
      clientMessageId: nativeTriggerId,
      expectedRoomVersion: roomAfterConverse.roomVersion,
      facilitatorRequested: true,
      requestKind: "direct_conversation",
      idempotencyKey: `shared-converse-assistant-${suffix}-native-trigger`,
    });
    const nativeIntent = await readIntent(
      fixtureNamespace,
      fixture.caseId,
      nativeTriggerId,
    );
    const { turn } = await acquireTurn(fixture, nativeIntent);
    const sourcePort = createSharedRuntimeSourceReadPort({
      database: connection.database,
      fixtureNamespace,
      sourceContentReadBatchSize: 2,
    });
    const inspected = await captureQueries(() =>
      sourcePort.inspect({ principalId: fixture.maya.id, turn }),
    );
    const inspectHashExpression =
      /encode\s*\(\s*sha256\s*\(\s*convert_to\s*\(\s*message\.display_content\s*,\s*'UTF8'\s*\)\s*\)\s*,\s*'hex'\s*\)\s+as\s+content_hash/i;
    const inspectHashStatements = bodyReadStatements(inspected.statements);
    for (const statement of inspectHashStatements) {
      expect(statement).toMatch(inspectHashExpression);
      const projection = statement.match(/\bselect\b([\s\S]*?)\bfrom\b/i)?.[1];
      expect(projection).toBeDefined();
      expect(projection?.replace(inspectHashExpression, "")).not.toMatch(
        /\bdisplay_content\b/i,
      );
    }
    expect(inspected.statements.some(selectsWildcardProjection)).toBe(false);
    const read = await createCanonicalSourceReader(sourcePort)({
      principalId: fixture.maya.id,
      turn,
      scopeId: randomUUID(),
    });
    expect(
      read.status,
      JSON.stringify({ inspected: inspected.value, read }),
    ).toBe("allowed");
    expect(inspected.value.status).toBe("available");
    if (read.status !== "allowed") {
      throw new Error(
        `Expected the true published Converse source in canonical C1: ${JSON.stringify({ inspected: inspected.value, read })}.`,
      );
    }

    const expectedSourceIds = [
      firstHumanId,
      secondHumanId,
      ...conversePublications.flatMap(({ mentionId, message }) => [
        mentionId,
        message.id,
      ]),
      nativeTriggerId,
    ];
    expect(read.messages.map(({ id }) => id)).toEqual(expectedSourceIds);
    expect(read.messages.map(({ sourceRef }) => sourceRef?.author)).toEqual([
      { kind: "human", actorId: fixture.maya.id },
      { kind: "human", actorId: fixture.daniel.id },
      ...conversePublications.flatMap(() => [
        { kind: "human" as const, actorId: fixture.maya.id },
        { kind: "assistant" as const, actorId: null },
      ]),
      { kind: "human", actorId: fixture.maya.id },
    ]);
    expect(read.messages.map(({ content }) => content)).toEqual([
      firstHumanText,
      secondHumanText,
      ...conversePublications.flatMap(({ mentionText, message }) => [
        mentionText,
        message.display_content,
      ]),
      nativeTriggerText,
    ]);
    expect(read.messages).toHaveLength(21);
    expect(
      read.messages.filter(({ id }) => id === nativeTriggerId),
    ).toHaveLength(1);

    const stableRead = await createCanonicalSourceReader(sourcePort)({
      principalId: fixture.maya.id,
      turn,
      scopeId: randomUUID(),
    });
    expect(stableRead.status).toBe("allowed");
    if (stableRead.status !== "allowed") {
      throw new Error(
        `Expected identical C1 to preserve the full source DAG: ${JSON.stringify(stableRead)}.`,
      );
    }
    expect(stableRead.readStamp.viewDigest).toBe(read.readStamp.viewDigest);

    const withdrawal = await withdrawSource(
      fixture,
      fixtureNamespace,
      firstHumanId,
      fixture.maya.id,
    );
    expect(withdrawal.withdrawal.sourceAuthorFutureUseState).toBe("withdrawn");
    const firstHumanRef = read.messages.find(
      ({ id }) => id === firstHumanId,
    )?.sourceRef;
    const assistantRefs = conversePublications.map(({ message }) => {
      const sourceRef = read.messages.find(
        ({ id }) => id === message.id,
      )?.sourceRef;
      if (!sourceRef) {
        throw new Error("Expected every true assistant publication in C1.");
      }
      return sourceRef;
    });
    if (!firstHumanRef) {
      throw new Error("Expected the first non-trigger human source in C1.");
    }
    const staleDagRead = await captureQueries(() =>
      sourcePort.readContents({
        principalId: fixture.maya.id,
        turn,
        expectedViewDigest: read.readStamp.viewDigest,
        refs: [firstHumanRef, ...assistantRefs],
      }),
    );
    expect(staleDagRead.value).toEqual({ status: "changed" });
    expect(bodyReadStatements(staleDagRead.statements)).toHaveLength(0);

    const freshInspect = await captureQueries(() =>
      sourcePort.inspect({ principalId: fixture.maya.id, turn }),
    );
    expect(freshInspect.value.status).toBe("available");
    expect(bodyReadStatements(freshInspect.statements)).toHaveLength(0);
    if (freshInspect.value.status !== "available") {
      throw new Error(
        `Expected the complete DAG to classify after withdrawal: ${JSON.stringify(freshInspect.value)}.`,
      );
    }
    expect(
      freshInspect.value.view.sources.find(
        ({ ref }) => ref.sourceId === firstHumanId,
      ),
    ).toMatchObject({ eligibility: "excluded" });
    for (const { message } of conversePublications) {
      expect(
        freshInspect.value.view.sources.find(
          ({ ref }) => ref.sourceId === message.id,
        ),
      ).toMatchObject({ eligibility: "excluded" });
    }
    const freshRead = await createCanonicalSourceReader(sourcePort)({
      principalId: fixture.maya.id,
      turn,
      scopeId: randomUUID(),
    });
    expect(freshRead.status).toBe("allowed");
    if (freshRead.status !== "allowed") {
      throw new Error(
        `Expected surviving human Room history after derived exclusion: ${JSON.stringify(freshRead)}.`,
      );
    }
    expect(freshRead.messages.map(({ id }) => id)).toEqual([
      secondHumanId,
      ...conversePublications.map(({ mentionId }) => mentionId),
      nativeTriggerId,
    ]);
    expect(
      freshRead.messages.every(
        ({ sourceRef }) => sourceRef?.author.kind === "human",
      ),
    ).toBe(true);
  }, 120_000);

  it("reads a true selected-message Guide assistant publication after a native ECR acquire", async () => {
    if (!connection) throw new Error("Database connection is not initialized.");
    const { fixture, fixtureNamespace, suffix } =
      await createFixture("guide-assistant");
    const nativeRoomService = createNativeRoomService(fixture);

    const historySeedId = randomUUID();
    const historySeedText = `Shared history begins before Guide ${suffix}.`;
    const historySeed = await nativeRoomService.sendMessage(
      fixture.maya.id,
      fixture.caseId,
      {
        text: historySeedText,
        clientMessageId: historySeedId,
        expectedRoomVersion: fixture.generated.result.roomVersion,
        idempotencyKey: `shared-guide-assistant-${suffix}-history-seed`,
      },
    );

    const roomBeforeGuide = await fixture.room.getRoom(
      fixture.maya.id,
      fixture.caseId,
    );
    const guideProposal = await fixture.room.proposeCharter(
      fixture.maya.id,
      fixture.caseId,
      {
        mode: "guide",
        triggerIds: ["clarify_fact_perspective_boundary"],
        expectedRoomVersion: roomBeforeGuide.roomVersion,
        expectedEffectiveCharterVersion: roomBeforeGuide.charter.version,
        expectedPendingCharterVersion:
          roomBeforeGuide.pendingCharter?.version ?? null,
        idempotencyKey: `shared-guide-assistant-${suffix}-guide-charter`,
      },
    );
    const pendingGuideVersion = guideProposal.room.pendingCharter?.version;
    if (pendingGuideVersion === undefined || pendingGuideVersion === null) {
      throw new Error("Expected the true Guide charter proposal.");
    }
    const guideApproval = await fixture.room.decideCharter(
      fixture.daniel.id,
      fixture.caseId,
      pendingGuideVersion,
      {
        decision: "approve",
        expectedRoomVersion: guideProposal.room.roomVersion,
        expectedEffectiveCharterVersion: roomBeforeGuide.charter.version,
        expectedPendingCharterVersion: pendingGuideVersion,
        idempotencyKey: `shared-guide-assistant-${suffix}-guide-approval`,
      },
    );
    expect(guideApproval.room.charter.mode).toBe("guide");
    expect(guideApproval.room.charter.triggers.map(({ id }) => id)).toContain(
      "clarify_fact_perspective_boundary",
    );

    const sourceTimeEnvironment = {
      mode: "enforced" as const,
      expectedCompatibilityRevision: sharedAiSourceTimeCompatibilityRevision,
      selectorRevision: sharedAiSourceTimeSelectorRevision,
    };
    const legacyRoomService = Reflect.apply(createRoomService, undefined, [
      {
        database: connection.database,
        fixtureNamespace,
        cursorSecret: fixture.cursorSecret,
        now: () => now,
        sharedRuntimeHistoryPolicy: "ecr_shared_history/1",
        sourceTimeEnvironment,
      },
    ]);
    const selectedMessageId = randomUUID();
    const selectedMessageText = `Maya selects this exact detail for Guide ${suffix}.`;
    const currentGuideRoom = await legacyRoomService.getRoom(
      fixture.maya.id,
      fixture.caseId,
    );
    const selectedMessage = await legacyRoomService.sendMessage(
      fixture.maya.id,
      fixture.caseId,
      {
        text: selectedMessageText,
        clientMessageId: selectedMessageId,
        expectedRoomVersion: currentGuideRoom.roomVersion,
        idempotencyKey: `shared-guide-assistant-${suffix}-selected-human`,
      },
    );
    const directMentionMessageId = randomUUID();
    const invocationText = `@Emorapy, help us clarify the selected detail ${suffix}.`;
    const invocation = await legacyRoomService.sendMessage(
      fixture.daniel.id,
      fixture.caseId,
      {
        text: invocationText,
        clientMessageId: directMentionMessageId,
        expectedRoomVersion: selectedMessage.room.roomVersion,
        facilitatorRequested: true,
        requestKind: "selected_message_clarification",
        replyTo: { messageId: selectedMessageId, messageVersion: 1 },
        idempotencyKey: `shared-guide-assistant-${suffix}-invocation`,
      },
    );

    const fakeAdapter = createFakeModelAdapter({ fixture: "success" });
    let providerInvocationCount = 0;
    const recordedAdapter = createRecordedModelAdapter({
      adapter: {
        invoke: async (request, signal, modelInvocation) => {
          providerInvocationCount += 1;
          return fakeAdapter.invoke(request, signal, modelInvocation);
        },
      },
      profile: {
        provider: "fake",
        requestedModelForTask: () => "fake/emorapy-v0",
        reasoningEffortForTask: () => "none",
        store: false,
      },
      fixtureNamespace,
      writer: createDatabaseModelExecutionReceiptWriter(connection.database),
    });
    const guideService = createSharedGuideInterventionService({
      database: connection.database,
      fixtureNamespace,
      now: () => now,
      modelAdapterFactory: () => recordedAdapter,
      sourceTimeRuntime: { ...sourceTimeEnvironment, modelProvider: "fake" },
    });
    const guidePublication = await guideService.request(
      fixture.daniel.id,
      fixture.caseId,
      {
        directMentionMessageId,
        selectedMessageId,
        expectedRoomVersion: invocation.room.roomVersion,
        expectedCharterVersion: guideApproval.room.charter.version,
        idempotencyKey: `shared-guide-assistant-${suffix}-publish`,
      },
    );
    if (!guidePublication) {
      throw new Error("Expected the true Guide service to publish its result.");
    }
    expect(guidePublication.receipt).toMatchObject({
      commandType: "shared_guide_intervention.request",
      idempotencyStatus: "created",
    });
    expect(providerInvocationCount).toBe(1);
    expect(guidePublication.result.message).toMatchObject({
      authorType: "shared_facilitator",
      authorUserId: null,
      messageType: "facilitator_intervention",
      status: "saved",
      intervention: {
        triggerId: "clarify_fact_perspective_boundary",
        charterMode: "guide",
        timing: "participant_request",
        requestedByDisplayName: fixture.daniel.displayName,
      },
    });
    expect(guidePublication.result.message.text.trim().length).toBeGreaterThan(
      0,
    );

    const operationResult = await connection.pool.query<{
      id: string;
      task_id: string;
      actor_user_id: string | null;
      trigger_type: string;
      status: string;
      manifest_id: string | null;
      display_message_id: string | null;
      direct_mention_message_id: string | null;
      boundary_message_id: string | null;
      source_time_compatibility_revision: string | null;
      source_time_selector_revision: string | null;
      source_time_source_set_digest: string | null;
    }>(
      `select id::text, task_id::text, actor_user_id::text,
              trigger_type::text, status::text, manifest_id::text,
              display_message_id::text, direct_mention_message_id::text,
              boundary_message_id::text,
              source_time_compatibility_revision::text,
              source_time_selector_revision::text,
              source_time_source_set_digest
       from ai_interventions
       where fixture_namespace = $1 and case_id = $2::uuid and id = $3::uuid`,
      [fixtureNamespace, fixture.caseId, guidePublication.receipt.operationId],
    );
    expect(operationResult.rows).toHaveLength(1);
    const operation = operationResult.rows[0];
    if (!operation?.manifest_id || !operation.display_message_id) {
      throw new Error("Expected the displayed Guide manifest and message.");
    }
    expect(operation).toMatchObject({
      id: guidePublication.receipt.operationId,
      task_id: "AI-SHR-INTERVENE-001",
      actor_user_id: fixture.daniel.id,
      trigger_type: "clarify_fact_perspective_boundary",
      status: "displayed",
      display_message_id: guidePublication.result.message.id,
      direct_mention_message_id: directMentionMessageId,
      boundary_message_id: selectedMessageId,
      source_time_compatibility_revision: String(
        sharedAiSourceTimeCompatibilityRevision,
      ),
      source_time_selector_revision: String(sharedAiSourceTimeSelectorRevision),
    });

    const selectedMetadataResult = await connection.pool.query<{
      version: string;
      source_author_future_use_version: string | null;
    }>(
      `select version::text, source_author_future_use_version::text
       from room_messages
       where fixture_namespace = $1 and case_id = $2::uuid and id = $3::uuid`,
      [fixtureNamespace, fixture.caseId, selectedMessageId],
    );
    expect(selectedMetadataResult.rows).toHaveLength(1);
    const selectedMetadata = selectedMetadataResult.rows[0];
    if (
      !selectedMetadata ||
      selectedMetadata.source_author_future_use_version === null ||
      !Number.isSafeInteger(Number(selectedMetadata.version)) ||
      !Number.isSafeInteger(
        Number(selectedMetadata.source_author_future_use_version),
      )
    ) {
      throw new Error("Expected captured selected-message source metadata.");
    }
    expect(operation.source_time_source_set_digest).toBe(
      sharedAiSourceTimeSourceSetDigest([
        {
          messageId: selectedMessageId,
          messageVersion: Number(selectedMetadata.version),
          sourceAuthorFutureUseVersion: Number(
            selectedMetadata.source_author_future_use_version,
          ),
        },
      ]),
    );

    const manifestResult = await connection.pool.query<{
      id: string;
      fixture_namespace: string;
      case_id: string;
      operation_id: string;
      task_id: string;
      charter_mode: string;
      initiator_type: string;
      created_by_user_id: string | null;
      manifest_hash: string;
    }>(
      `select id::text, fixture_namespace, case_id::text, operation_id::text,
              task_id::text, charter_mode::text, initiator_type::text,
              created_by_user_id::text, manifest_hash
       from decision_core_manifests
       where fixture_namespace = $1 and case_id = $2::uuid and id = $3::uuid`,
      [fixtureNamespace, fixture.caseId, operation.manifest_id],
    );
    expect(manifestResult.rows).toHaveLength(1);
    expect(manifestResult.rows[0]).toMatchObject({
      id: operation.manifest_id,
      fixture_namespace: fixtureNamespace,
      case_id: fixture.caseId,
      operation_id: guidePublication.receipt.operationId,
      task_id: "AI-SHR-INTERVENE-001",
      charter_mode: "guide",
      initiator_type: "participant",
      created_by_user_id: fixture.daniel.id,
      manifest_hash: expect.stringMatching(/^[a-f0-9]{64}$/),
    });
    const manifestItemsResult = await connection.pool.query<{
      ordinal: number;
      subject_type: string;
      source_id: string;
      source_version: string;
      source_user_id: string | null;
      claim_id: string | null;
      claim_version: string | null;
      room_message_id: string | null;
      authority: string;
      content_hash: string;
    }>(
      `select ordinal, subject_type::text, source_id, source_version::text,
              source_user_id::text, claim_id::text, claim_version::text,
              room_message_id::text, authority::text, content_hash
       from decision_core_manifest_items
       where manifest_id = $1::uuid order by ordinal`,
      [operation.manifest_id],
    );
    const claimItems = manifestItemsResult.rows.filter(
      ({ subject_type }) => subject_type === "shared_claim",
    );
    expect(claimItems).toHaveLength(2);
    expect(
      claimItems.map(({ source_user_id }) => source_user_id).sort(),
    ).toEqual([fixture.daniel.id, fixture.maya.id].sort());
    expect(
      claimItems.every(
        ({ claim_id, claim_version, authority, content_hash }) =>
          claim_id !== null &&
          claim_version !== null &&
          authority === "shared_perspective" &&
          /^[a-f0-9]{64}$/.test(content_hash),
      ),
    ).toBe(true);
    const frameClaimIds = fixture.generated.result.frame.sources
      .map(({ claimId }) => claimId)
      .sort();
    const manifestClaimIds = claimItems
      .map(({ claim_id }) => {
        if (!claim_id) throw new Error("Expected each real Frame claim id.");
        return claim_id;
      })
      .sort();
    expect(manifestClaimIds).toEqual(frameClaimIds);
    expect(manifestItemsResult.rows).toContainEqual(
      expect.objectContaining({
        subject_type: "room_message",
        source_id: `message:${selectedMessageId}:v1`,
        source_version: "1",
        source_user_id: fixture.maya.id,
        claim_id: null,
        claim_version: null,
        room_message_id: selectedMessageId,
        authority: "shared_human_message",
      }),
    );
    expect(
      manifestItemsResult.rows.some(
        ({ room_message_id }) => room_message_id === directMentionMessageId,
      ),
    ).toBe(false);

    const legacyNativeIntent = await connection.pool.query<{
      operation_id: string;
    }>(
      `select operation_id::text
       from shared_runtime_operations
       where fixture_namespace = $1 and case_id = $2::uuid
         and source_message_id = $3::uuid`,
      [fixtureNamespace, fixture.caseId, directMentionMessageId],
    );
    expect(legacyNativeIntent.rows).toHaveLength(0);

    const guideReceipts = await connection.pool.query<{
      operation_id: string;
      task_id: string;
      result_class: string;
      provider: string;
    }>(
      `select operation_id::text, task_id::text, result_class::text,
              provider::text
       from model_execution_receipts
       where fixture_namespace = $1 and operation_id = $2::uuid`,
      [fixtureNamespace, guidePublication.receipt.operationId],
    );
    expect(guideReceipts.rows).toEqual([
      expect.objectContaining({
        operation_id: guidePublication.receipt.operationId,
        task_id: "AI-SHR-INTERVENE-001",
        result_class: "completed",
        provider: "fake",
      }),
    ]);

    const guideRoomRead = await fixture.room.getRoom(
      fixture.daniel.id,
      fixture.caseId,
    );
    expect(
      guideRoomRead.messages.find(({ id }) => id === directMentionMessageId),
    ).toMatchObject({
      authorType: "human",
      authorUserId: fixture.daniel.id,
      facilitatorRequested: true,
      facilitatorRequestKind: "selected_message_clarification",
      exactContextLinks: [
        { kind: "reply", messageId: selectedMessageId, messageVersion: 1 },
      ],
    });

    const roomAfterGuide = await nativeRoomService.getRoom(
      fixture.maya.id,
      fixture.caseId,
    );
    const nativeTriggerId = randomUUID();
    const nativeTriggerText = `@Emorapy, use the true Guide and Room history ${suffix}.`;
    await nativeRoomService.sendMessage(fixture.maya.id, fixture.caseId, {
      text: nativeTriggerText,
      clientMessageId: nativeTriggerId,
      expectedRoomVersion: roomAfterGuide.roomVersion,
      facilitatorRequested: true,
      requestKind: "direct_conversation",
      idempotencyKey: `shared-guide-assistant-${suffix}-native-trigger`,
    });
    const nativeIntent = await readIntent(
      fixtureNamespace,
      fixture.caseId,
      nativeTriggerId,
    );
    const { turn } = await acquireTurn(fixture, nativeIntent);
    const sourcePort = createSharedRuntimeSourceReadPort({
      database: connection.database,
      fixtureNamespace,
      sourceContentReadBatchSize: 2,
    });
    const inspected = await captureQueries(() =>
      sourcePort.inspect({ principalId: fixture.maya.id, turn }),
    );
    const roomHashExpression =
      /encode\s*\(\s*sha256\s*\(\s*convert_to\s*\(\s*message\.display_content\s*,\s*'UTF8'\s*\)\s*\)\s*,\s*'hex'\s*\)\s+as\s+content_hash/i;
    const capsuleHashExpression =
      /encode\s*\(\s*sha256\s*\(\s*convert_to\s*\(\s*(?:(?:"[^"]+"|[a-z_][\w$]*)\s*\.\s*)?exact_text\s*,\s*'UTF8'\s*\)\s*\)\s*,\s*'hex'\s*\)\s+as\s+[a-z_][\w$]*/i;
    const roomHashStatements = bodyReadStatements(inspected.statements);
    for (const statement of roomHashStatements) {
      expect(statement).toMatch(roomHashExpression);
      const projection = statement.match(/\bselect\b([\s\S]*?)\bfrom\b/i)?.[1];
      expect(projection).toBeDefined();
      expect(projection?.replace(roomHashExpression, "")).not.toMatch(
        /\bdisplay_content\b/i,
      );
    }
    const capsuleTextStatements = inspected.statements.filter(
      (statement) =>
        /\bcontext_capsule_versions\b/i.test(statement) &&
        /\bexact_text\b/i.test(statement),
    );
    for (const statement of capsuleTextStatements) {
      expect(statement).toMatch(capsuleHashExpression);
      const projection = statement.match(/\bselect\b([\s\S]*?)\bfrom\b/i)?.[1];
      expect(projection).toBeDefined();
      expect(projection?.replace(capsuleHashExpression, "")).not.toMatch(
        /\bexact_text\b/i,
      );
    }
    expect(inspected.statements.some(selectsWildcardProjection)).toBe(false);
    expect(
      inspected.statements.some((statement) =>
        /\b(?:case_private_preparations|structured_reflection_(?:runs|items|item_versions))\b/i.test(
          statement,
        ),
      ),
    ).toBe(false);
    const read = await createCanonicalSourceReader(sourcePort)({
      principalId: fixture.maya.id,
      turn,
      scopeId: randomUUID(),
    });
    const inspectionDiagnostic = {
      status: inspected.value.status,
      reason:
        inspected.value.status === "unavailable"
          ? inspected.value.reason
          : null,
      roomHashQueryCount: roomHashStatements.length,
      capsuleExactTextQueryCount: capsuleTextStatements.length,
      canonicalStatus: read.status,
    };
    expect(inspected.value.status, JSON.stringify(inspectionDiagnostic)).toBe(
      "available",
    );
    expect(roomHashStatements.length).toBeGreaterThan(0);
    expect(capsuleTextStatements.length).toBeGreaterThan(0);
    expect(read.status, JSON.stringify(inspectionDiagnostic)).toBe("allowed");
    if (read.status !== "allowed") {
      throw new Error("Expected the true Guide source in canonical C1.");
    }
    expect(read.messages.map(({ id }) => id)).toEqual([
      historySeedId,
      selectedMessageId,
      directMentionMessageId,
      guidePublication.result.message.id,
      nativeTriggerId,
    ]);
    expect(read.messages.map(({ sourceRef }) => sourceRef?.author)).toEqual([
      { kind: "human", actorId: fixture.maya.id },
      { kind: "human", actorId: fixture.maya.id },
      { kind: "human", actorId: fixture.daniel.id },
      { kind: "assistant", actorId: null },
      { kind: "human", actorId: fixture.maya.id },
    ]);
    expect(read.messages.map(({ content }) => content)).toEqual([
      historySeedText,
      selectedMessageText,
      invocationText,
      guidePublication.result.message.text,
      nativeTriggerText,
    ]);
    expect(read.messages).toHaveLength(5);
    expect(
      read.messages.filter(({ id }) => id === nativeTriggerId),
    ).toHaveLength(1);
    const stableRead = await createCanonicalSourceReader(sourcePort)({
      principalId: fixture.maya.id,
      turn,
      scopeId: randomUUID(),
    });
    if (stableRead.status !== "allowed") {
      throw new Error(
        `Expected the same Guide-backed C1 to remain allowed: ${JSON.stringify(stableRead)}.`,
      );
    }
    expect(stableRead.readStamp.viewDigest).toBe(read.readStamp.viewDigest);

    const guideSource = read.messages.find(
      ({ id }) => id === guidePublication.result.message.id,
    );
    if (!guideSource?.sourceRef) {
      throw new Error("Expected the published Guide assistant source ref.");
    }
    const guidePrefixCapture = await connection.database.transaction(
      (transaction) =>
        loadSharedRuntimeSourceViewUsing(transaction, {
          fixtureNamespace,
          principalId: fixture.maya.id,
          turn,
        }),
    );
    if (guidePrefixCapture.status !== "available") {
      throw new Error(
        `Expected Guide prefix metadata before withdrawal: ${JSON.stringify(guidePrefixCapture)}.`,
      );
    }
    const guidePrefix = proveSharedRuntimeCheckpointPrefix({
      mappingInput: guidePrefixCapture.mappingInput,
      principalId: fixture.maya.id,
      throughSeq: guideSource.sourceRef.seq,
    });
    if (guidePrefix.status !== "proven") {
      throw new Error(
        `Expected a valid prefix through the Guide publication: ${JSON.stringify(guidePrefix)}.`,
      );
    }
    expect(guidePrefix.sourceRefs.map(({ sourceId }) => sourceId)).toEqual([
      historySeedId,
      selectedMessageId,
      directMentionMessageId,
      guidePublication.result.message.id,
    ]);

    const claimToWithdraw = claimItems.find(
      ({ source_user_id }) => source_user_id === fixture.maya.id,
    );
    const claimToPreserve = claimItems.find(
      ({ claim_id }) => claim_id !== claimToWithdraw?.claim_id,
    );
    if (!claimToWithdraw?.claim_id || !claimToPreserve?.claim_id) {
      throw new Error("Expected two exact Guide claim projections.");
    }
    const claimStateResult = await connection.pool.query<{
      source_user_id: string;
      current_claim_version: string;
      current_claim_status: string;
      current_capsule_version: string;
      claim_capsule_version: string;
    }>(
      `select claim.source_user_id::text as source_user_id,
              claim.current_version::text as current_claim_version,
              claim_version.status::text as current_claim_status,
              capsule.current_version::text as current_capsule_version,
              claim_version.source_capsule_version::text as claim_capsule_version
       from shared_claims as claim
       inner join shared_claim_versions as claim_version
         on claim_version.claim_id = claim.id
        and claim_version.version = claim.current_version
        and claim_version.fixture_namespace = $1
       inner join context_capsules as capsule
         on capsule.id = claim.source_capsule_id
        and capsule.fixture_namespace = $1
       where claim.fixture_namespace = $1
         and claim.case_id = $2::uuid
         and claim.id = $3::uuid`,
      [fixtureNamespace, fixture.caseId, claimToWithdraw.claim_id],
    );
    expect(claimStateResult.rows).toHaveLength(1);
    const claimState = claimStateResult.rows[0];
    if (
      !claimState ||
      !Number.isSafeInteger(Number(claimState.current_claim_version)) ||
      !Number.isSafeInteger(Number(claimState.current_capsule_version)) ||
      claimState.current_claim_version !== claimToWithdraw.claim_version ||
      claimState.current_claim_status !== "current" ||
      claimState.claim_capsule_version !== claimState.current_capsule_version
    ) {
      throw new Error(
        "Expected the selected Guide claim to be current and approved.",
      );
    }
    const withdrawRoom = await nativeRoomService.getRoom(
      claimState.source_user_id,
      fixture.caseId,
    );
    const sourceService = createSharedSourceService({
      database: connection.database,
      fixtureNamespace,
      now: () => now,
    });
    const withdrawal = await sourceService.change(
      claimState.source_user_id,
      fixture.caseId,
      claimToWithdraw.claim_id,
      {
        action: "withdraw",
        expectedClaimVersion: Number(claimState.current_claim_version),
        expectedSourceCapsuleVersion: Number(
          claimState.current_capsule_version,
        ),
        expectedRoomVersion: withdrawRoom.roomVersion,
        idempotencyKey: `shared-guide-assistant-${suffix}-withdraw-source`,
      },
    );
    expect(withdrawal.change).toMatchObject({
      action: "withdrawn",
      claimId: claimToWithdraw.claim_id,
      claimVersion: Number(claimState.current_claim_version) + 1,
      sourceCapsuleVersion: Number(claimState.current_capsule_version),
      invalidatedFrame: true,
    });
    expect(withdrawal.change.invalidatedInterventionCount).toBeGreaterThan(0);

    const claimHistoryResult = await connection.pool.query<{
      current_claim_version: string;
      version: string;
      status: string;
    }>(
      `select claim.current_version::text as current_claim_version,
              claim_version.version::text as version,
              claim_version.status::text as status
       from shared_claims as claim
       inner join shared_claim_versions as claim_version
         on claim_version.claim_id = claim.id
        and claim_version.fixture_namespace = $1
       where claim.fixture_namespace = $1
         and claim.case_id = $2::uuid
         and claim.id = $3::uuid
       order by claim_version.version`,
      [fixtureNamespace, fixture.caseId, claimToWithdraw.claim_id],
    );
    expect(claimHistoryResult.rows).toEqual([
      {
        current_claim_version: String(withdrawal.change.claimVersion),
        version: claimState.current_claim_version,
        status: "superseded",
      },
      {
        current_claim_version: String(withdrawal.change.claimVersion),
        version: String(withdrawal.change.claimVersion),
        status: "withdrawn",
      },
    ]);

    const invalidatedGuide = await connection.pool.query<{
      status: string;
      invalidated_at: string | null;
    }>(
      `select status::text, invalidated_at::text
       from ai_interventions
       where fixture_namespace = $1 and case_id = $2::uuid and id = $3::uuid`,
      [fixtureNamespace, fixture.caseId, guidePublication.receipt.operationId],
    );
    expect(invalidatedGuide.rows).toEqual([
      { status: "invalidated", invalidated_at: expect.any(String) },
    ]);

    const preservedClaimResult = await connection.pool.query<{
      source_user_id: string;
      current_claim_version: string;
      current_claim_status: string;
      current_capsule_version: string;
      claim_capsule_version: string;
      has_exact_approval: boolean;
    }>(
      `select claim.source_user_id::text as source_user_id,
              claim.current_version::text as current_claim_version,
              claim_version.status::text as current_claim_status,
              capsule.current_version::text as current_capsule_version,
              claim_version.source_capsule_version::text as claim_capsule_version,
              exists (
                select 1 from capsule_consent_records as consent
                where consent.fixture_namespace = $1
                  and consent.capsule_id = claim.source_capsule_id
                  and consent.capsule_version = claim_version.source_capsule_version
                  and consent.source_user_id = claim.source_user_id
                  and consent.decision = 'source_approve'
              ) as has_exact_approval
       from shared_claims as claim
       inner join shared_claim_versions as claim_version
         on claim_version.claim_id = claim.id
        and claim_version.version = claim.current_version
        and claim_version.fixture_namespace = $1
       inner join context_capsules as capsule
         on capsule.id = claim.source_capsule_id
        and capsule.fixture_namespace = $1
       where claim.fixture_namespace = $1
         and claim.case_id = $2::uuid
         and claim.id = $3::uuid`,
      [fixtureNamespace, fixture.caseId, claimToPreserve.claim_id],
    );
    expect(preservedClaimResult.rows).toEqual([
      expect.objectContaining({
        source_user_id: claimToPreserve.source_user_id,
        current_claim_version: claimToPreserve.claim_version,
        current_claim_status: "current",
        current_capsule_version: claimToPreserve.claim_version,
        claim_capsule_version: claimToPreserve.claim_version,
        has_exact_approval: true,
      }),
    ]);

    const staleContents = await captureQueries(() =>
      sourcePort.readContents({
        principalId: fixture.maya.id,
        turn,
        expectedViewDigest: stableRead.readStamp.viewDigest,
        refs: stableRead.scope.dependencyRefs,
      }),
    );
    expect(staleContents.value).toEqual({ status: "changed" });
    expect(bodyReadStatements(staleContents.statements)).toHaveLength(0);
    expect(
      staleContents.statements.filter(
        (statement) =>
          /\bcontext_capsule_versions\b/i.test(statement) &&
          /\bexact_text\b/i.test(statement),
      ),
    ).toHaveLength(0);

    const freshInspect = await captureQueries(() =>
      sourcePort.inspect({ principalId: fixture.maya.id, turn }),
    );
    expect(freshInspect.value.status).toBe("available");
    if (freshInspect.value.status !== "available") {
      throw new Error(
        `Expected fresh Guide withdrawal metadata: ${JSON.stringify(freshInspect.value)}.`,
      );
    }
    const freshGuidePrefixCapture = await connection.database.transaction(
      (transaction) =>
        loadSharedRuntimeSourceViewUsing(transaction, {
          fixtureNamespace,
          principalId: fixture.maya.id,
          turn,
        }),
    );
    if (freshGuidePrefixCapture.status !== "available") {
      throw new Error(
        `Expected fresh Guide prefix metadata after withdrawal: ${JSON.stringify(freshGuidePrefixCapture)}.`,
      );
    }
    const freshGuidePrefix = proveSharedRuntimeCheckpointPrefix({
      mappingInput: freshGuidePrefixCapture.mappingInput,
      principalId: fixture.maya.id,
      throughSeq: guideSource.sourceRef.seq,
    });
    if (freshGuidePrefix.status !== "proven") {
      throw new Error(
        `Expected the fresh prefix to exclude the withdrawn Guide dependency: ${JSON.stringify(freshGuidePrefix)}.`,
      );
    }
    expect(freshGuidePrefix.prefixDigest).not.toBe(guidePrefix.prefixDigest);
    expect(freshGuidePrefix.sourceRefs.map(({ sourceId }) => sourceId)).toEqual(
      [historySeedId, selectedMessageId, directMentionMessageId],
    );
    const freshGuideSource = freshInspect.value.view.sources.find(
      ({ ref }) => ref.sourceId === guidePublication.result.message.id,
    );
    expect(freshGuideSource).toMatchObject({ eligibility: "excluded" });
    expect(
      freshInspect.statements.filter(
        (statement) =>
          /\bcontext_capsule_versions\b/i.test(statement) &&
          /\bexact_text\b/i.test(statement),
      ),
    ).toHaveLength(0);
    expect(bodyReadStatements(freshInspect.statements)).toHaveLength(0);

    const freshRead = await createCanonicalSourceReader(sourcePort)({
      principalId: fixture.maya.id,
      turn,
      scopeId: randomUUID(),
    });
    expect(freshRead.status).toBe("allowed");
    if (freshRead.status !== "allowed") {
      throw new Error(
        `Expected fresh human Room history after Guide withdrawal: ${JSON.stringify(freshRead)}.`,
      );
    }
    expect(freshRead.messages.map(({ id }) => id)).toEqual([
      historySeedId,
      selectedMessageId,
      directMentionMessageId,
      nativeTriggerId,
    ]);
    expect(
      freshRead.messages.map(({ sourceRef }) => sourceRef?.author),
    ).toEqual([
      { kind: "human", actorId: fixture.maya.id },
      { kind: "human", actorId: fixture.maya.id },
      { kind: "human", actorId: fixture.daniel.id },
      { kind: "human", actorId: fixture.maya.id },
    ]);
    expect(freshRead.messages.map(({ content }) => content)).toEqual([
      historySeedText,
      selectedMessageText,
      invocationText,
      nativeTriggerText,
    ]);
    expect(freshRead.messages).toHaveLength(4);
    expect(
      freshRead.messages.filter(({ id }) => id === nativeTriggerId),
    ).toHaveLength(1);
    expect(freshRead.readStamp.viewDigest).not.toBe(
      stableRead.readStamp.viewDigest,
    );
    expect(historySeed.receipt.idempotencyStatus).toBe("created");
  }, 120_000);
});
