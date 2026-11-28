import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { assembleConversationContext } from "@/server/ai/conversation-runtime/conversation-context-assembler";
import type { ConversationInputCountProjection } from "@/server/ai/conversation-runtime/conversation-context-assembler";
import { buildConversationResponseRequest } from "@/server/ai/conversation-runtime/openai-wire";
import type { ScopeProjection } from "@/server/ai/conversation-runtime/contracts/context";
import { createFreshConversationContextCountInput } from "@/server/ai/conversation-runtime/fresh-context-count";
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
import { createSharedRuntimeContextPort } from "@/server/domain/room/shared-runtime-context-port";
import { createSharedInterventionService } from "@/server/domain/room/shared-intervention-service";
import { createRoomMessageFutureAiUseService } from "@/server/domain/room/room-message-future-ai-use-service";
import { createRoomService } from "@/server/domain/room/room-service";
import { createDatabaseModelExecutionReceiptWriter } from "@/server/runtime/model-execution-repository";

import { createActiveRoomHarness } from "./support/active-room-harness";

const now = new Date("2026-11-11T04:00:00.000Z");

type ActiveFixture = Awaited<ReturnType<typeof createActiveRoomHarness>>;

function selectsWildcardProjection(statement: string): boolean {
  const selection = statement.match(/\bselect\b([\s\S]*?)\bfrom\b/i)?.[1];
  return (
    selection !== undefined &&
    /(?:^|,)\s*(?:(?:"[^"]+"|[A-Za-z_][\w$]*)\s*\.\s*)?\*(?=\s|,|$)/i.test(
      selection,
    )
  );
}

function bodyReadStatements(statements: readonly string[]): string[] {
  return statements.filter(
    (statement) =>
      /\broom_messages\b/i.test(statement) &&
      (selectsWildcardProjection(statement) ||
        (/\bdisplay_content\b/i.test(statement) &&
          !/\bsha256\s*\(/i.test(statement))),
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

describe("Shared runtime context port", () => {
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
          runtimeRevision: "shared-runtime-context-synthetic/1",
          policyRevision: "shared-policy-context-synthetic/1",
        },
      },
    ]);
  }

  async function createFixture(label: string) {
    if (!connection) throw new Error("Database connection is not initialized.");
    const suffix = randomUUID();
    const fixtureNamespace = `${environment.DEMO_FIXTURE_NAMESPACE}-shared-context-${label}-${suffix}`;
    const fixture = await createActiveRoomHarness({
      connection,
      fixtureNamespace,
      now,
      keyPrefix: `shared-context-${label}-${suffix}`,
    });
    return { fixture, fixtureNamespace, suffix };
  }

  async function createLegacyConversePublisher(
    fixture: ActiveFixture,
    fixtureNamespace: string,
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
        now: () => now,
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
      now: () => now,
      modelAdapterFactory: () => recordedAdapter,
      sourceTimeRuntime: {
        ...enforcedSourceTimeEnvironment,
        modelProvider: "fake",
      },
    });

    return {
      providerInvocationCount: () => providerInvocationCount,
      async publish(
        input: Readonly<{ actorId: string; key: string; text: string }>,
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
            idempotencyKey: `${input.key}-mention`,
          },
        );
        const result = await legacyInterventionService.request(
          input.actorId,
          fixture.caseId,
          {
            directMentionMessageId: mentionId,
            expectedRoomVersion: mention.room.roomVersion,
            expectedCharterVersion: mention.room.charter.version,
            idempotencyKey: `${input.key}-operation`,
          },
        );
        if (!result)
          throw new Error("Expected the legacy Converse operation to publish.");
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
        }>(
          `select id::text, author_type::text, author_user_id::text,
                  message_type::text, display_content,
                  message_sequence::text, version::text, status::text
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

        return { mentionId, mentionText: input.text, message } as const;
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
    }>(
      `select operation_id::text, room_id::text
       from shared_runtime_operations
       where fixture_namespace = $1 and case_id = $2 and source_message_id = $3`,
      [fixtureNamespace, caseId, sourceMessageId],
    );
    const intent = result.rows[0];
    if (result.rows.length !== 1 || !intent) {
      throw new Error("Expected one true Shared Direct Mention operation.");
    }
    return intent;
  }

  async function acquireTurn(
    fixture: ActiveFixture,
    intent: Readonly<{ operation_id: string; room_id: string }>,
  ) {
    if (!connection) throw new Error("Database connection is not initialized.");
    const store = createSharedRuntimeExecutionStore({
      database: connection.database,
      fixtureNamespace: fixture.fixtureNamespace,
      leaseDurationMs: 30_000,
    });
    const acquired = await store.acquire({
      principalId: fixture.maya.id,
      roomId: intent.room_id,
      operationId: intent.operation_id,
      workerId: `shared-context-${randomUUID()}`,
    });
    if (acquired.status !== "acquired") {
      throw new Error(`Expected real C1 acquire, received ${acquired.status}.`);
    }
    return acquired.turn;
  }

  async function withdrawHumanSource(
    fixture: ActiveFixture,
    fixtureNamespace: string,
    sourceMessageId: string,
    actorId: string,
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
       where fixture_namespace = $1 and case_id = $2::uuid and id = $3::uuid`,
      [fixtureNamespace, fixture.caseId, sourceMessageId],
    );
    const source = sourceResult.rows[0];
    if (
      !source ||
      source.source_author_future_use_state !== "eligible" ||
      !Number.isSafeInteger(Number(source.version)) ||
      !Number.isSafeInteger(Number(source.source_author_future_use_version))
    ) {
      throw new Error("Expected an eligible human source for withdrawal.");
    }
    const futureUseService = createRoomMessageFutureAiUseService({
      database: connection.database,
      fixtureNamespace,
      now: () => now,
    });
    return futureUseService.withdrawFutureUse(
      actorId,
      fixture.caseId,
      sourceMessageId,
      {
        expectedMessageVersion: Number(source.version),
        expectedFutureUseVersion: Number(
          source.source_author_future_use_version,
        ),
        expectedFutureUseState: "eligible",
        expectedCompatibilityRevision: sharedAiSourceTimeCompatibilityRevision,
        idempotencyKey: `shared-context-withdraw-${randomUUID()}`,
      },
    );
  }

  it("loads and assembles complete Shared history with both human speakers and a published assistant", async () => {
    if (!connection) throw new Error("Database connection is not initialized.");
    const { fixture, fixtureNamespace, suffix } =
      await createFixture("complete-history");
    const roomService = createNativeRoomService(fixture);

    const firstHumanId = randomUUID();
    const firstHumanText = `Maya shared history anchor ${suffix}.`;
    const firstHuman = await roomService.sendMessage(
      fixture.maya.id,
      fixture.caseId,
      {
        text: firstHumanText,
        clientMessageId: firstHumanId,
        expectedRoomVersion: fixture.generated.result.roomVersion,
        idempotencyKey: `shared-context-${suffix}-maya-anchor`,
      },
    );
    const secondHumanId = randomUUID();
    const secondHumanText = `Daniel shared history anchor ${suffix}.`;
    await roomService.sendMessage(fixture.daniel.id, fixture.caseId, {
      text: secondHumanText,
      clientMessageId: secondHumanId,
      expectedRoomVersion: firstHuman.room.roomVersion,
      idempotencyKey: `shared-context-${suffix}-daniel-anchor`,
    });

    const legacyPublisher = await createLegacyConversePublisher(
      fixture,
      fixtureNamespace,
    );
    const publication = await legacyPublisher.publish({
      actorId: fixture.maya.id,
      key: `shared-context-${suffix}-converse`,
      text: `@Emorapy, retain the shared project decision ${suffix}.`,
    });
    expect(legacyPublisher.providerInvocationCount()).toBe(1);
    const displayCheck = await connection.pool.query<{
      author_type: string;
      message_type: string;
      status: string;
    }>(
      `select author_type::text, message_type::text, status::text
       from room_messages
       where fixture_namespace = $1 and case_id = $2::uuid and id = $3::uuid`,
      [fixtureNamespace, fixture.caseId, publication.message.id],
    );
    expect(displayCheck.rows).toEqual([
      {
        author_type: "shared_facilitator",
        message_type: "facilitator_intervention",
        status: "saved",
      },
    ]);

    const roomAfterConverse = await fixture.room.getRoom(
      fixture.maya.id,
      fixture.caseId,
    );
    let roomVersion = roomAfterConverse.roomVersion;
    const tailMessages: { id: string; actorId: string; text: string }[] = [];
    for (let index = 0; index < 23; index += 1) {
      const actorId = index % 2 === 0 ? fixture.daniel.id : fixture.maya.id;
      const id = randomUUID();
      const text = `Room tail ${index + 1} ${suffix}.`;
      const sent = await roomService.sendMessage(actorId, fixture.caseId, {
        text,
        clientMessageId: id,
        expectedRoomVersion: roomVersion,
        idempotencyKey: `shared-context-${suffix}-tail-${index + 1}`,
      });
      roomVersion = sent.room.roomVersion;
      tailMessages.push({ id, actorId, text });
    }
    const triggerId = randomUUID();
    const triggerText = `@Emorapy, assemble the complete Room history ${suffix}.`;
    await roomService.sendMessage(fixture.maya.id, fixture.caseId, {
      text: triggerText,
      clientMessageId: triggerId,
      expectedRoomVersion: roomVersion,
      facilitatorRequested: true,
      requestKind: "direct_conversation",
      idempotencyKey: `shared-context-${suffix}-native-trigger`,
    });
    const intent = await readIntent(
      fixtureNamespace,
      fixture.caseId,
      triggerId,
    );
    const turn = await acquireTurn(fixture, intent);

    const contextPort = createSharedRuntimeContextPort({
      database: connection.database,
      fixtureNamespace,
      sourceContentReadBatchSize: 4,
    });

    const firstLoadCapture = await captureQueries(() =>
      contextPort.load({
        principalId: fixture.maya.id,
        turn,
        scopeId: randomUUID(),
      }),
    );
    expect(firstLoadCapture.value.status).toBe("allowed");
    const bodyQueries = firstLoadCapture.statements.filter(
      (statement) =>
        /\broom_messages\b/i.test(statement) &&
        /\bdisplay_content\b/i.test(statement) &&
        !/\bsha256\s*\(/i.test(statement),
    );
    expect(bodyQueries.length).toBeGreaterThan(0);
    expect(firstLoadCapture.statements.some(selectsWildcardProjection)).toBe(
      false,
    );
    if (firstLoadCapture.value.status !== "allowed") {
      throw new Error(
        `Expected complete Shared history: ${JSON.stringify(firstLoadCapture.value)}.`,
      );
    }
    const firstLoad = firstLoadCapture.value;
    const expectedIds = [
      firstHumanId,
      secondHumanId,
      publication.mentionId,
      publication.message.id,
      ...tailMessages.map(({ id }) => id),
      triggerId,
    ];
    expect(expectedIds).toHaveLength(28);
    expect(firstLoad.messages.map(({ id }) => id)).toEqual(expectedIds);
    expect(firstLoad.messages.slice(-24).map(({ id }) => id)).not.toContain(
      publication.message.id,
    );
    expect(
      firstLoad.scope.dependencyRefs.map(({ sourceId }) => sourceId),
    ).toEqual(expectedIds);
    expect(firstLoad.messages.map(({ sourceRef }) => sourceRef)).toEqual(
      firstLoad.scope.dependencyRefs,
    );
    expect(firstLoad.scope.relationshipId).not.toBeNull();
    expect(firstLoad.scope.audience).toEqual(
      [fixture.daniel.id, fixture.maya.id].sort(),
    );
    expect(firstLoad.scope.authorityRevisions.profilePolicies).toEqual([]);
    expect(firstLoad.scope.profileProjections).toEqual([]);
    expect(firstLoad.scope.memoryProjections ?? []).toEqual([]);
    expect(
      firstLoad.messages.map(({ role, speakerId }) => ({ role, speakerId })),
    ).toEqual([
      { role: "user", speakerId: fixture.maya.id },
      { role: "user", speakerId: fixture.daniel.id },
      { role: "user", speakerId: fixture.maya.id },
      { role: "assistant", speakerId: null },
      ...tailMessages.map(({ actorId }) => ({
        role: "user" as const,
        speakerId: actorId,
      })),
      { role: "user", speakerId: fixture.maya.id },
    ]);
    expect(firstLoad.messages.map(({ content }) => content)).toEqual([
      firstHumanText,
      secondHumanText,
      publication.mentionText,
      publication.message.display_content,
      ...tailMessages.map(({ text }) => text),
      triggerText,
    ]);
    expect(
      firstLoad.messages.filter(({ id }) => id === triggerId),
    ).toHaveLength(1);
    expect(firstLoad.checkpoint).toBeNull();

    const captured = contextPort.captureForReload({
      turn,
      scope: firstLoad.scope,
    });
    expect(captured.status).toBe("captured");
    if (captured.status !== "captured")
      throw new Error("Expected a valid Shared context capture.");
    const reloadedCapture = await captureQueries(() =>
      contextPort.load({
        principalId: fixture.maya.id,
        turn,
        scopeId: randomUUID(),
        capturedContext: captured.capturedContext,
      }),
    );
    expect(reloadedCapture.value.status).toBe("allowed");
    if (reloadedCapture.value.status !== "allowed") {
      throw new Error(
        `Expected captured Shared context reload: ${JSON.stringify(reloadedCapture.value)}.`,
      );
    }
    const reloaded = reloadedCapture.value;
    expect(reloaded.readStamp).toEqual(firstLoad.readStamp);
    expect(reloaded.messages).toEqual(firstLoad.messages);
    expect(reloaded.scope.profileProjections).toEqual([]);
    expect(reloaded.scope.memoryProjections ?? []).toEqual([]);

    let countCalls = 0;
    const testCount = async (projection: ConversationInputCountProjection) => {
      countCalls += 1;
      return {
        status: "counted" as const,
        requestDigest: projection.requestDigest,
        projectionDigest: projection.projectionDigest,
        inputTokens: 256,
        method: "test_fixture" as const,
      };
    };
    const freshCount = createFreshConversationContextCountInput({
      countInput: testCount,
      sourcePort: contextPort.sourcePort,
      principalId: fixture.maya.id,
      turn,
      scope: reloaded.scope,
      readStamp: reloaded.readStamp,
      checkContextSources: contextPort.checkContextSources,
    });
    const profile = {
      revision: "shared-context-plain-text-profile/1",
      requestedModel: "fake/shared-context",
      maxOutputTokens: 256,
      reasoningEffort: "none" as const,
      serviceTier: "default" as const,
      verbosity: "low" as const,
      responseFormat: "plain_text" as const,
    };
    const assembled = await assembleConversationContext(
      {
        turn,
        scope: reloaded.scope,
        checkpoint: reloaded.checkpoint,
        messages: reloaded.messages,
        readStamp: reloaded.readStamp,
        policy: {
          revision: turn.policyRevision,
          mode: "shared_context_fixture",
          instructionsRef: "shared-context-plain-text/1",
          instructions: "Use the complete authorized Room history.",
        },
        profile,
        safetyIdentifier: `shared-context-${suffix}`,
        snapshotId: randomUUID(),
        assembledAt: new Date().toISOString(),
        budgetProfile: {
          revision: "shared-context-test-budget/1",
          modelProfileRevision: profile.revision,
          window: 8_192,
          maxInputTokens: 7_000,
          outputReserve: profile.maxOutputTokens,
          safetyMargin: 256,
          compactionTriggerTokens: 7_000,
        },
      },
      { countInput: freshCount },
    );
    expect(assembled.status).toBe("ready");
    if (assembled.status !== "ready") {
      throw new Error(
        `Expected complete Shared history assembly: ${JSON.stringify(assembled)}.`,
      );
    }
    expect(countCalls).toBe(1);
    expect(assembled.snapshot.messages).toEqual(reloaded.messages);
    expect(assembled.snapshot.dependencies).toEqual(
      reloaded.scope.dependencyRefs,
    );
    expect(assembled.snapshot.blocks.profiles).toEqual([]);
    expect(assembled.snapshot.blocks.memories).toEqual([]);

    const wire = buildConversationResponseRequest(assembled.conversation);
    expect(wire.text).toMatchObject({ format: { type: "text" } });
    const wireItems = wire.input;
    if (!Array.isArray(wireItems)) {
      throw new Error("Expected an ordered OpenAI wire input array.");
    }
    const wireSourceMessages = wireItems.flatMap((item) => {
      if (item.type !== "message" || typeof item.content !== "string")
        return [];
      const content: unknown = JSON.parse(item.content);
      if (
        !isRecord(content) ||
        (content.kind !== "human_message" &&
          content.kind !== "assistant_message")
      ) {
        return [];
      }
      return [
        {
          kind: content.kind,
          role: item.role,
          sourceId: content.sourceId,
          speakerId: content.speakerId,
          text: content.text,
        },
      ];
    });
    expect(wireSourceMessages).toEqual([
      {
        kind: "human_message",
        role: "user",
        sourceId: firstHumanId,
        speakerId: fixture.maya.id,
        text: firstHumanText,
      },
      {
        kind: "human_message",
        role: "user",
        sourceId: secondHumanId,
        speakerId: fixture.daniel.id,
        text: secondHumanText,
      },
      {
        kind: "human_message",
        role: "user",
        sourceId: publication.mentionId,
        speakerId: fixture.maya.id,
        text: publication.mentionText,
      },
      {
        kind: "assistant_message",
        role: "assistant",
        sourceId: publication.message.id,
        speakerId: null,
        text: publication.message.display_content,
      },
      ...tailMessages.map(({ id, actorId, text }) => ({
        kind: "human_message",
        role: "user",
        sourceId: id,
        speakerId: actorId,
        text,
      })),
      {
        kind: "human_message",
        role: "user",
        sourceId: triggerId,
        speakerId: fixture.maya.id,
        text: triggerText,
      },
    ]);
    expect(
      wireSourceMessages.filter(({ sourceId }) => sourceId === triggerId),
    ).toHaveLength(1);
  }, 180_000);

  it("stops stale Shared context counting after a real source withdrawal", async () => {
    if (!connection) throw new Error("Database connection is not initialized.");
    const { fixture, fixtureNamespace, suffix } =
      await createFixture("withdrawal-count");
    const roomService = createNativeRoomService(fixture);

    const anchorId = randomUUID();
    const anchorText = `Withdrawn Shared context anchor ${suffix}.`;
    const anchor = await roomService.sendMessage(
      fixture.maya.id,
      fixture.caseId,
      {
        text: anchorText,
        clientMessageId: anchorId,
        expectedRoomVersion: fixture.generated.result.roomVersion,
        idempotencyKey: `shared-context-${suffix}-withdrawal-anchor`,
      },
    );
    const triggerId = randomUUID();
    await roomService.sendMessage(fixture.maya.id, fixture.caseId, {
      text: `@Emorapy, use the shared anchor ${suffix}.`,
      clientMessageId: triggerId,
      expectedRoomVersion: anchor.room.roomVersion,
      facilitatorRequested: true,
      requestKind: "direct_conversation",
      idempotencyKey: `shared-context-${suffix}-withdrawal-trigger`,
    });
    const intent = await readIntent(
      fixtureNamespace,
      fixture.caseId,
      triggerId,
    );
    const turn = await acquireTurn(fixture, intent);
    const contextPort = createSharedRuntimeContextPort({
      database: connection.database,
      fixtureNamespace,
      sourceContentReadBatchSize: 4,
    });
    const initialCapture = await captureQueries(() =>
      contextPort.load({
        principalId: fixture.maya.id,
        turn,
        scopeId: randomUUID(),
      }),
    );
    if (initialCapture.value.status !== "allowed") {
      throw new Error(
        `Expected initial Shared context before withdrawal: ${JSON.stringify(initialCapture.value)}.`,
      );
    }
    expect(
      bodyReadStatements(initialCapture.statements).length,
    ).toBeGreaterThan(0);
    const initial = initialCapture.value;

    let countCalls = 0;
    const countInput = async (projection: ConversationInputCountProjection) => {
      countCalls += 1;
      return {
        status: "counted" as const,
        requestDigest: projection.requestDigest,
        projectionDigest: projection.projectionDigest,
        inputTokens: 128,
        method: "test_fixture" as const,
      };
    };
    const freshCount = createFreshConversationContextCountInput({
      countInput,
      sourcePort: contextPort.sourcePort,
      principalId: fixture.maya.id,
      turn,
      scope: initial.scope,
      readStamp: initial.readStamp,
      checkContextSources: contextPort.checkContextSources,
    });
    const profile = {
      revision: "shared-context-withdrawal-profile/1",
      requestedModel: "fake/shared-context",
      maxOutputTokens: 128,
      reasoningEffort: "none" as const,
      serviceTier: "default" as const,
      verbosity: "low" as const,
      responseFormat: "plain_text" as const,
    };
    const assembly = await assembleConversationContext(
      {
        turn,
        scope: initial.scope,
        checkpoint: initial.checkpoint,
        messages: initial.messages,
        readStamp: initial.readStamp,
        policy: {
          revision: turn.policyRevision,
          mode: "shared_context_fixture",
          instructionsRef: "shared-context-withdrawal/1",
          instructions: "Use only the current authorized Room history.",
        },
        profile,
        safetyIdentifier: `shared-context-${suffix}`,
        snapshotId: randomUUID(),
        assembledAt: new Date().toISOString(),
        budgetProfile: {
          revision: "shared-context-withdrawal-budget/1",
          modelProfileRevision: profile.revision,
          window: 8_192,
          maxInputTokens: 7_000,
          outputReserve: profile.maxOutputTokens,
          safetyMargin: 256,
          compactionTriggerTokens: 7_000,
        },
      },
      { countInput: freshCount },
    );
    if (assembly.status !== "ready") {
      throw new Error(
        `Expected countable Shared context before withdrawal: ${JSON.stringify(assembly)}.`,
      );
    }
    expect(countCalls).toBe(1);

    const withdrawal = await withdrawHumanSource(
      fixture,
      fixtureNamespace,
      anchorId,
      fixture.maya.id,
    );
    expect(withdrawal.withdrawal.sourceAuthorFutureUseState).toBe("withdrawn");

    const staleCount = await captureQueries(() =>
      freshCount(assembly.countProjection),
    );
    expect(staleCount.value.status).toBe("unavailable");
    expect(countCalls).toBe(1);
    expect(bodyReadStatements(staleCount.statements)).toHaveLength(0);

    const freshCapture = await captureQueries(() =>
      contextPort.load({
        principalId: fixture.maya.id,
        turn,
        scopeId: randomUUID(),
      }),
    );
    if (freshCapture.value.status !== "allowed") {
      throw new Error(
        `Expected a fresh Shared view after withdrawal: ${JSON.stringify(freshCapture.value)}.`,
      );
    }
    expect(freshCapture.value.excludedCount).toBe(1);
    expect(freshCapture.value.readStamp.viewDigest).not.toBe(
      initial.readStamp.viewDigest,
    );
    expect(freshCapture.value.messages.map(({ id }) => id)).toEqual([
      triggerId,
    ]);
    expect(
      freshCapture.value.messages.some(({ content }) => content === anchorText),
    ).toBe(false);
  }, 120_000);

  it("rejects invalid Shared identity and unsupported captured projections before reading bodies", async () => {
    if (!connection) throw new Error("Database connection is not initialized.");
    const { fixture, fixtureNamespace, suffix } =
      await createFixture("invalid-context");
    const roomService = createNativeRoomService(fixture);
    const anchorId = randomUUID();
    const anchor = await roomService.sendMessage(
      fixture.maya.id,
      fixture.caseId,
      {
        text: `Valid Shared source ${suffix}.`,
        clientMessageId: anchorId,
        expectedRoomVersion: fixture.generated.result.roomVersion,
        idempotencyKey: `shared-context-${suffix}-invalid-anchor`,
      },
    );
    const triggerId = randomUUID();
    await roomService.sendMessage(fixture.maya.id, fixture.caseId, {
      text: `@Emorapy, read the valid Shared source ${suffix}.`,
      clientMessageId: triggerId,
      expectedRoomVersion: anchor.room.roomVersion,
      facilitatorRequested: true,
      requestKind: "direct_conversation",
      idempotencyKey: `shared-context-${suffix}-invalid-trigger`,
    });
    const intent = await readIntent(
      fixtureNamespace,
      fixture.caseId,
      triggerId,
    );
    const executionStore = createSharedRuntimeExecutionStore({
      database: connection.database,
      fixtureNamespace,
      leaseDurationMs: 30_000,
    });
    const workerId = `shared-context-invalid-${randomUUID()}`;
    const acquired = await executionStore.acquire({
      principalId: fixture.maya.id,
      roomId: intent.room_id,
      operationId: intent.operation_id,
      workerId,
    });
    if (acquired.status !== "acquired") {
      throw new Error(
        `Expected a true native claim for invalid-boundary checks: ${acquired.status}.`,
      );
    }
    const turn = acquired.turn;
    const contextPort = createSharedRuntimeContextPort({
      database: connection.database,
      fixtureNamespace,
      sourceContentReadBatchSize: 4,
    });
    const initial = await captureQueries(() =>
      contextPort.load({
        principalId: fixture.maya.id,
        turn,
        scopeId: randomUUID(),
      }),
    );
    if (initial.value.status !== "allowed") {
      throw new Error(
        `Expected valid Shared context control: ${JSON.stringify(initial.value)}.`,
      );
    }
    expect(bodyReadStatements(initial.statements).length).toBeGreaterThan(0);
    const validCapture = contextPort.captureForReload({
      turn,
      scope: initial.value.scope,
    });
    expect(validCapture.status).toBe("captured");
    if (validCapture.status !== "captured") {
      throw new Error("Expected the valid Shared turn/scope capture.");
    }

    async function expectRejectedWithoutBody(
      input: Parameters<typeof contextPort.load>[0],
      expectedStatus:
        "denied" | "authority_changed" | "unavailable" | "invalid_input",
    ) {
      const captured = await captureQueries(() => contextPort.load(input));
      expect(captured.value.status).toBe(expectedStatus);
      expect(bodyReadStatements(captured.statements)).toHaveLength(0);
    }

    await expectRejectedWithoutBody(
      {
        principalId: fixture.daniel.id,
        turn,
        scopeId: randomUUID(),
      },
      "denied",
    );
    const personalTurn = {
      ...turn,
      mode: "personal" as const,
      participants: [turn.actorId],
      trigger: { ...turn.trigger, kind: "personal_send" as const },
    };
    await expectRejectedWithoutBody(
      {
        principalId: fixture.maya.id,
        turn: personalTurn,
        scopeId: randomUUID(),
      },
      "denied",
    );
    const foreignThreadId = randomUUID();
    const wrongRoomTurn = {
      ...turn,
      threadId: foreignThreadId,
      trigger: {
        ...turn.trigger,
        source: { ...turn.trigger.source, threadId: foreignThreadId },
      },
    };
    await expectRejectedWithoutBody(
      {
        principalId: fixture.maya.id,
        turn: wrongRoomTurn,
        scopeId: randomUUID(),
      },
      "authority_changed",
    );
    const mismatchedCapturedTurn = {
      ...validCapture.capturedContext,
      turn: { ...turn, operationId: randomUUID() },
    };
    await expectRejectedWithoutBody(
      {
        principalId: fixture.maya.id,
        turn,
        scopeId: randomUUID(),
        capturedContext: mismatchedCapturedTurn,
      },
      "invalid_input",
    );

    async function expectUnknownCaptureInvalidWithoutBody(input: unknown) {
      const captured = await captureQueries<unknown>(() => {
        const loadMethod = Reflect.get(contextPort, "load");
        if (typeof loadMethod !== "function") {
          throw new Error("Expected the typed Shared context load method.");
        }
        return Promise.resolve(Reflect.apply(loadMethod, contextPort, [input]));
      });
      expect(isRecord(captured.value) ? captured.value.status : undefined).toBe(
        "invalid_input",
      );
      expect(bodyReadStatements(captured.statements)).toHaveLength(0);
    }

    const profilePolicyScope: ScopeProjection = {
      ...initial.value.scope,
      authorityRevisions: {
        ...initial.value.scope.authorityRevisions,
        profilePolicies: [{ ownerId: fixture.maya.id, revision: "1" }],
      },
    };
    expect(
      contextPort.captureForReload({ turn, scope: profilePolicyScope }),
    ).toEqual({ status: "unavailable" });
    const profileProjectionScope: ScopeProjection = {
      ...initial.value.scope,
      profileProjections: [
        {
          ownerId: fixture.maya.id,
          profileRevision: "1",
          policyRevision: "1",
          entries: [],
        },
      ],
    };
    expect(
      contextPort.captureForReload({ turn, scope: profileProjectionScope }),
    ).toEqual({ status: "unavailable" });
    const privateMemoryScope: ScopeProjection = {
      ...initial.value.scope,
      memoryProjections: [
        {
          schemaVersion: "private_memory/1",
          id: randomUUID(),
          version: 1,
          ownerId: fixture.maya.id,
          purpose: "future_private_support",
          claimType: "observation",
          exactText: "A validly shaped but out-of-scope private Memory.",
          contentHash: "a".repeat(64),
          sharingPolicyRef: "private_memory_owner_only_v1",
          status: "owner_approved",
        },
      ],
    };
    expect(
      contextPort.captureForReload({ turn, scope: privateMemoryScope }),
    ).toEqual({ status: "unavailable" });
    const validPrivateMemory = privateMemoryScope.memoryProjections?.[0];
    if (!validPrivateMemory) {
      throw new Error("Expected a validly shaped out-of-scope Memory input.");
    }
    for (const capturedContext of [
      { ...validCapture.capturedContext, unexpected: "unknown" },
      {
        ...validCapture.capturedContext,
        profilePolicies: [{ ownerId: fixture.maya.id, revision: "1" }],
      },
      {
        ...validCapture.capturedContext,
        profileProjections: [
          {
            ownerId: fixture.maya.id,
            profileRevision: "1",
            policyRevision: "1",
            entries: [],
          },
        ],
      },
      {
        ...validCapture.capturedContext,
        memoryProjections: [validPrivateMemory],
      },
    ]) {
      await expectUnknownCaptureInvalidWithoutBody({
        principalId: fixture.maya.id,
        turn,
        scopeId: randomUUID(),
        capturedContext,
      });
    }

    const stopped = await executionStore.stopOwnedPreparation({
      actorId: fixture.maya.id,
      turn,
      workerId,
    });
    expect(stopped.status).toBe("finalized");
    await expectRejectedWithoutBody(
      {
        principalId: fixture.maya.id,
        turn,
        scopeId: randomUUID(),
      },
      "authority_changed",
    );
  }, 120_000);
});
