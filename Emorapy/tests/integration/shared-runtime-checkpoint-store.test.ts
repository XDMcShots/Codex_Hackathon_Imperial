import { randomUUID } from "node:crypto";

import { drizzle } from "drizzle-orm/node-postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createCanonicalSourceReader } from "@/server/ai/conversation-runtime/canonical-source-reader";
import { parseTestDatabaseEnvironment } from "@/server/config/database-environment";
import { sharedAiSourceTimeCompatibilityRevision } from "@/server/config/shared-ai-source-time-environment";
import {
  createDatabaseConnection,
  type DatabaseConnection,
} from "@/server/data/database";
import * as schema from "@/server/data/schema";
import { createSharedRuntimeExecutionStore } from "@/server/domain/room/shared-runtime-execution-store";
import { createSharedRuntimeCheckpointStore } from "@/server/domain/room/shared-runtime-checkpoint-store";
import { createSharedRuntimeSourceReadPort } from "@/server/domain/room/shared-runtime-source-read-port";
import { createRoomMessageFutureAiUseService } from "@/server/domain/room/room-message-future-ai-use-service";
import { createRoomService } from "@/server/domain/room/room-service";

import { createActiveRoomHarness } from "./support/active-room-harness";

function expectNoCheckpointBodyAccess(statements: readonly string[]) {
  const checkpointStatements = statements.filter((statement) =>
    /\bshared_runtime_checkpoints\b/i.test(statement),
  );
  const normalized = checkpointStatements.map((statement) =>
    statement.replaceAll('"', "").replace(/\s+/g, " ").toLowerCase(),
  );
  expect(
    normalized.some((statement) =>
      /\bsummary\b|\bselect\s+(?:[a-z0-9_]+\.)?\*/.test(statement),
    ),
  ).toBe(false);
  expect(
    normalized.some((statement) =>
      /\b(?:insert\s+into|update|delete\s+from)\s+(?:public\.)?shared_runtime_checkpoints\b/.test(
        statement,
      ),
    ),
  ).toBe(false);
}

describe("Shared runtime checkpoint store", () => {
  const environment = parseTestDatabaseEnvironment(process.env);
  let connection: DatabaseConnection | undefined;

  beforeAll(() => {
    connection = createDatabaseConnection(environment);
  });

  afterAll(async () => {
    await connection?.close();
  });

  async function createClaimedCheckpointScenario(label: string) {
    if (!connection) throw new Error("Database connection is not initialized.");
    const database = connection.database;
    const now = new Date();
    const suffix = randomUUID();
    const fixtureNamespace = `${environment.DEMO_FIXTURE_NAMESPACE}-shared-checkpoint-${label}-${suffix}`;
    const fixture = await createActiveRoomHarness({
      connection,
      fixtureNamespace,
      now,
      keyPrefix: `shared-checkpoint-${label}-${suffix}`,
    });
    const roomService = createRoomService({
      database,
      fixtureNamespace,
      cursorSecret: fixture.cursorSecret,
      now: () => now,
      sharedRuntimeHistoryPolicy: "ecr_shared_history/1",
      sharedRuntimeAdmission: {
        runtimeRevision: "shared-runtime-synthetic/1",
        policyRevision: "shared-policy-synthetic/1",
      },
    });
    const humanMessageId = randomUUID();
    const humanText = `Real Shared checkpoint history ${suffix}.`;
    const humanMessage = await roomService.sendMessage(
      fixture.maya.id,
      fixture.caseId,
      {
        text: humanText,
        clientMessageId: humanMessageId,
        expectedRoomVersion: fixture.generated.result.roomVersion,
        idempotencyKey: `shared-checkpoint-${label}-${suffix}-human`,
      },
    );
    const triggerMessageId = randomUUID();
    const triggerText = `@Emorapy, prepare this real Room prefix ${suffix}.`;
    await roomService.sendMessage(fixture.maya.id, fixture.caseId, {
      text: triggerText,
      clientMessageId: triggerMessageId,
      expectedRoomVersion: humanMessage.room.roomVersion,
      facilitatorRequested: true,
      requestKind: "direct_conversation",
      idempotencyKey: `shared-checkpoint-${label}-${suffix}-trigger`,
    });
    const intentResult = await connection.pool.query<{
      operation_id: string;
      room_id: string;
      trigger_seq: string;
    }>(
      `select operation_id::text, room_id::text, trigger_seq::text
       from shared_runtime_operations
       where fixture_namespace = $1 and case_id = $2::uuid
         and source_message_id = $3::uuid`,
      [fixtureNamespace, fixture.caseId, triggerMessageId],
    );
    const intent = intentResult.rows[0];
    if (!intent || intentResult.rows.length !== 1) {
      throw new Error("Expected one real native Shared intent.");
    }
    const sequenceRows = await connection.pool.query<{
      id: string;
      message_sequence: string;
    }>(
      `select id::text, message_sequence::text
       from room_messages
       where fixture_namespace = $1 and id in ($2::uuid, $3::uuid)
       order by room_messages.message_sequence`,
      [fixtureNamespace, humanMessageId, triggerMessageId],
    );
    const humanSequence = sequenceRows.rows.find(
      ({ id }) => id === humanMessageId,
    )?.message_sequence;
    const triggerSequence = sequenceRows.rows.find(
      ({ id }) => id === triggerMessageId,
    )?.message_sequence;
    if (
      sequenceRows.rows.length !== 2 ||
      !humanSequence ||
      !triggerSequence ||
      intent.trigger_seq !== triggerSequence
    ) {
      throw new Error(
        "Expected exact DB sequence values for the Room sources.",
      );
    }
    const executionStore = createSharedRuntimeExecutionStore({
      database,
      fixtureNamespace,
      leaseDurationMs: 30_000,
    });
    const workerId = `shared-checkpoint-${label}-${suffix}-worker`;
    const acquired = await executionStore.acquire({
      principalId: fixture.maya.id,
      roomId: intent.room_id,
      operationId: intent.operation_id,
      workerId,
    });
    if (acquired.status !== "acquired") {
      throw new Error(
        `Expected a true Shared claim for the checkpoint consumer; received ${acquired.status}.`,
      );
    }
    expect(acquired.turn.trigger.source.seq).toBe(triggerSequence);
    const sourcePort = createSharedRuntimeSourceReadPort({
      database,
      fixtureNamespace,
      sourceContentReadBatchSize: 2,
    });
    const canonicalRead = await createCanonicalSourceReader(sourcePort)({
      principalId: fixture.maya.id,
      turn: acquired.turn,
      scopeId: randomUUID(),
    });
    if (canonicalRead.status !== "allowed") {
      throw new Error(
        `Expected the acquired Room C1 before checkpoint access; received ${JSON.stringify(canonicalRead)}.`,
      );
    }
    expect(canonicalRead.messages.map(({ id }) => id)).toEqual([
      humanMessageId,
      triggerMessageId,
    ]);
    const checkpointStatements: string[] = [];
    const tracedDatabase = drizzle(connection.pool, {
      schema,
      logger: {
        logQuery(query) {
          checkpointStatements.push(query);
        },
      },
    });
    const checkpointStore = createSharedRuntimeCheckpointStore({
      database: tracedDatabase,
      fixtureNamespace,
    });
    return {
      database,
      fixtureNamespace,
      fixture,
      roomService,
      executionStore,
      workerId,
      intent,
      humanMessageId,
      humanSequence,
      triggerMessageId,
      triggerSequence,
      acquired,
      checkpointStore,
      checkpointStatements,
    };
  }

  it("prepares a Shared checkpoint from a real Room claim without writing a summary", async () => {
    if (!connection) throw new Error("Database connection is not initialized.");
    const database = connection.database;
    const now = new Date();
    const suffix = randomUUID();
    const fixtureNamespace = `${environment.DEMO_FIXTURE_NAMESPACE}-shared-checkpoint-${suffix}`;
    const fixture = await createActiveRoomHarness({
      connection,
      fixtureNamespace,
      now,
      keyPrefix: `shared-checkpoint-${suffix}`,
    });
    const roomService = createRoomService({
      database,
      fixtureNamespace,
      cursorSecret: fixture.cursorSecret,
      now: () => now,
      sharedRuntimeHistoryPolicy: "ecr_shared_history/1",
      sharedRuntimeAdmission: {
        runtimeRevision: "shared-runtime-synthetic/1",
        policyRevision: "shared-policy-synthetic/1",
      },
    });

    const humanMessageId = randomUUID();
    const humanText = `Real Shared checkpoint history ${suffix}.`;
    const humanMessage = await roomService.sendMessage(
      fixture.maya.id,
      fixture.caseId,
      {
        text: humanText,
        clientMessageId: humanMessageId,
        expectedRoomVersion: fixture.generated.result.roomVersion,
        idempotencyKey: `shared-checkpoint-${suffix}-human`,
      },
    );
    const triggerMessageId = randomUUID();
    const triggerText = `@Emorapy, prepare this real Room prefix ${suffix}.`;
    await roomService.sendMessage(fixture.maya.id, fixture.caseId, {
      text: triggerText,
      clientMessageId: triggerMessageId,
      expectedRoomVersion: humanMessage.room.roomVersion,
      facilitatorRequested: true,
      requestKind: "direct_conversation",
      idempotencyKey: `shared-checkpoint-${suffix}-trigger`,
    });

    const intentResult = await connection.pool.query<{
      operation_id: string;
      room_id: string;
      trigger_seq: string;
      state: string;
    }>(
      `select operation_id::text, room_id::text, trigger_seq::text, state
       from shared_runtime_operations
       where fixture_namespace = $1 and case_id = $2::uuid
         and source_message_id = $3::uuid`,
      [fixtureNamespace, fixture.caseId, triggerMessageId],
    );
    const intent = intentResult.rows[0];
    if (!intent || intentResult.rows.length !== 1) {
      throw new Error("Expected one persisted true Room checkpoint intent.");
    }
    expect(intent.state).toBe("queued");

    const sequenceRows = await connection.pool.query<{
      id: string;
      message_sequence: string;
    }>(
      `select id::text, message_sequence::text
       from room_messages
       where fixture_namespace = $1 and id in ($2::uuid, $3::uuid)
       order by message_sequence`,
      [fixtureNamespace, humanMessageId, triggerMessageId],
    );
    expect(sequenceRows.rows).toHaveLength(2);
    const humanSequence = sequenceRows.rows.find(
      ({ id }) => id === humanMessageId,
    )?.message_sequence;
    const triggerSequence = sequenceRows.rows.find(
      ({ id }) => id === triggerMessageId,
    )?.message_sequence;
    if (!humanSequence || !triggerSequence) {
      throw new Error("Expected exact DB sequence values for both messages.");
    }
    expect(BigInt(humanSequence)).toBeLessThan(BigInt(triggerSequence));
    expect(intent.trigger_seq).toBe(triggerSequence);

    const executionStore = createSharedRuntimeExecutionStore({
      database,
      fixtureNamespace,
      leaseDurationMs: 30_000,
    });
    const workerA = `shared-checkpoint-${suffix}-worker-a`;
    const acquiredA = await executionStore.acquire({
      principalId: fixture.maya.id,
      roomId: intent.room_id,
      operationId: intent.operation_id,
      workerId: workerA,
    });
    if (acquiredA.status !== "acquired") {
      throw new Error(
        `Expected a real native Shared claim before checkpoint preparation; received ${acquiredA.status}.`,
      );
    }

    const sourcePort = createSharedRuntimeSourceReadPort({
      database,
      fixtureNamespace,
      sourceContentReadBatchSize: 2,
    });
    const canonicalRead = await createCanonicalSourceReader(sourcePort)({
      principalId: fixture.maya.id,
      turn: acquiredA.turn,
      scopeId: randomUUID(),
    });
    if (canonicalRead.status !== "allowed") {
      throw new Error(
        `Expected a full canonical read before checkpoint access; received ${JSON.stringify(canonicalRead)}.`,
      );
    }
    expect(canonicalRead.messages.map(({ id }) => id)).toEqual([
      humanMessageId,
      triggerMessageId,
    ]);
    expect(canonicalRead.messages.map(({ content }) => content)).toEqual([
      humanText,
      triggerText,
    ]);

    const checkpointStatements: string[] = [];
    const tracedDatabase = drizzle(connection.pool, {
      schema,
      logger: {
        logQuery(query) {
          checkpointStatements.push(query);
        },
      },
    });
    const checkpointStore = createSharedRuntimeCheckpointStore({
      database: tracedDatabase,
      fixtureNamespace,
    });

    const firstLoad = await checkpointStore.loadGenerated({
      principalId: fixture.maya.id,
      turn: acquiredA.turn,
    });
    expect(firstLoad).toMatchObject({
      status: "missing",
      expectedRevision: null,
      readStamp: {
        readThroughSeq: acquiredA.turn.readThroughSeq,
      },
    });

    const firstPrepare = await checkpointStore.prepareGenerated({
      principalId: fixture.maya.id,
      turn: acquiredA.turn,
      throughSeq: humanSequence,
    });
    expect(firstPrepare).toMatchObject({ status: "prepared" });
    if (firstPrepare.status !== "prepared") {
      throw new Error(
        `Expected a full Shared checkpoint prefix proposal; received ${JSON.stringify(firstPrepare)}.`,
      );
    }
    const firstProposal = firstPrepare.proposal;
    expect(firstProposal).toMatchObject({
      throughSeq: humanSequence,
      expectedRevision: null,
    });
    expect(firstProposal.prefixDigest).toMatch(/^[a-f0-9]{64}$/);
    expect(firstProposal.sourceRefs.map(({ sourceId }) => sourceId)).toEqual([
      humanMessageId,
    ]);
    expect(BigInt(firstProposal.throughSeq)).toBeLessThan(
      BigInt(acquiredA.turn.trigger.source.seq),
    );

    const secondLoad = await checkpointStore.loadGenerated({
      principalId: fixture.maya.id,
      turn: acquiredA.turn,
    });
    expect(secondLoad).toMatchObject({
      status: "missing",
      expectedRevision: null,
    });

    const rowCountBeforeStop = await connection.pool.query<{ count: string }>(
      `select count(*)::text as count
       from shared_runtime_checkpoints
       where fixture_namespace = $1 and room_id = $2::uuid`,
      [fixtureNamespace, intent.room_id],
    );
    expect(rowCountBeforeStop.rows[0]?.count).toBe("0");
    const normalizedCheckpointStatements = checkpointStatements.map(
      (statement) =>
        statement.replaceAll('"', "").replace(/\s+/g, " ").toLowerCase(),
    );
    expect(
      normalizedCheckpointStatements.some((statement) =>
        /\bselect\b[\s\S]*\bfrom\s+(?:public\.)?shared_runtime_checkpoints\b/.test(
          statement,
        ),
      ),
    ).toBe(true);
    expectNoCheckpointBodyAccess(checkpointStatements);

    const stoppedA = await executionStore.stopOwnedPreparation({
      actorId: fixture.maya.id,
      turn: acquiredA.turn,
      workerId: workerA,
    });
    expect(stoppedA.status).toBe("finalized");

    const currentRoom = await roomService.getRoom(
      fixture.daniel.id,
      fixture.caseId,
    );
    const triggerBId = randomUUID();
    const triggerB = await roomService.sendMessage(
      fixture.daniel.id,
      fixture.caseId,
      {
        text: `@Emorapy, inspect the same stored prefix ${suffix}.`,
        clientMessageId: triggerBId,
        expectedRoomVersion: currentRoom.roomVersion,
        facilitatorRequested: true,
        requestKind: "direct_conversation",
        idempotencyKey: `shared-checkpoint-${suffix}-trigger-b`,
      },
    );
    const intentBResult = await connection.pool.query<{
      operation_id: string;
      room_id: string;
      trigger_seq: string;
    }>(
      `select operation_id::text, room_id::text, trigger_seq::text
       from shared_runtime_operations
       where fixture_namespace = $1 and case_id = $2::uuid
         and source_message_id = $3::uuid`,
      [fixtureNamespace, fixture.caseId, triggerBId],
    );
    const intentB = intentBResult.rows[0];
    if (!intentB || intentBResult.rows.length !== 1) {
      throw new Error("Expected Daniel's true native Shared intent.");
    }
    const acquiredB = await executionStore.acquire({
      principalId: fixture.daniel.id,
      roomId: intentB.room_id,
      operationId: intentB.operation_id,
      workerId: `shared-checkpoint-${suffix}-worker-b`,
    });
    if (acquiredB.status !== "acquired") {
      throw new Error(
        `Expected Daniel's true Shared claim after Maya's stop; received ${acquiredB.status}.`,
      );
    }
    expect(intentB.trigger_seq).toBe(acquiredB.turn.trigger.source.seq);

    const loadB = await checkpointStore.loadGenerated({
      principalId: fixture.daniel.id,
      turn: acquiredB.turn,
    });
    expect(loadB).toMatchObject({
      status: "missing",
      expectedRevision: null,
      readStamp: {
        readThroughSeq: acquiredB.turn.readThroughSeq,
      },
    });

    const secondPrepare = await checkpointStore.prepareGenerated({
      principalId: fixture.daniel.id,
      turn: acquiredB.turn,
      throughSeq: humanSequence,
    });
    expect(secondPrepare).toMatchObject({ status: "prepared" });
    if (secondPrepare.status !== "prepared") {
      throw new Error(
        `Expected the same Room prefix after the next participant claims; received ${JSON.stringify(secondPrepare)}.`,
      );
    }
    const secondProposal = secondPrepare.proposal;
    expect(secondProposal.sourceRefs).toEqual(firstProposal.sourceRefs);
    expect(secondProposal.prefixDigest).toBe(firstProposal.prefixDigest);
    expect(secondProposal.prefixDigest).toMatch(/^[a-f0-9]{64}$/);
    expect(secondProposal.expectedRevision).toBeNull();
    expect(
      await connection.pool.query<{ count: string }>(
        `select count(*)::text as count
         from shared_runtime_checkpoints
         where fixture_namespace = $1 and room_id = $2::uuid`,
        [fixtureNamespace, intent.room_id],
      ),
    ).toMatchObject({ rows: [{ count: "0" }] });
    expectNoCheckpointBodyAccess(checkpointStatements);
    expect(triggerB.room.messages.some(({ id }) => id === triggerBId)).toBe(
      true,
    );
  }, 120_000);

  it("rejects foreign or stale Shared checkpoint requests before reading summary content", async () => {
    if (!connection) throw new Error("Database connection is not initialized.");
    const scenario = await createClaimedCheckpointScenario("reject-stale");
    const { fixture, fixtureNamespace, acquired, checkpointStore } = scenario;
    const throughSeq = scenario.humanSequence;

    expect(
      await checkpointStore.loadGenerated({
        principalId: fixture.daniel.id,
        turn: acquired.turn,
      }),
    ).toEqual({ status: "denied" });
    expect(
      await checkpointStore.prepareGenerated({
        principalId: fixture.daniel.id,
        turn: acquired.turn,
        throughSeq,
      }),
    ).toEqual({ status: "denied" });

    const personalModeTurn = {
      ...acquired.turn,
      mode: "personal" as const,
      participants: [fixture.maya.id],
      trigger: { ...acquired.turn.trigger, kind: "personal_send" as const },
    };
    expect(
      await checkpointStore.loadGenerated({
        principalId: fixture.maya.id,
        turn: personalModeTurn,
      }),
    ).toEqual({ status: "denied" });
    expect(
      await checkpointStore.prepareGenerated({
        principalId: fixture.maya.id,
        turn: personalModeTurn,
        throughSeq,
      }),
    ).toEqual({ status: "denied" });

    const wrongRoomId = randomUUID();
    const wrongRoomTurn = {
      ...acquired.turn,
      threadId: wrongRoomId,
      trigger: {
        ...acquired.turn.trigger,
        source: { ...acquired.turn.trigger.source, threadId: wrongRoomId },
      },
    };
    expect(
      await checkpointStore.loadGenerated({
        principalId: fixture.maya.id,
        turn: wrongRoomTurn,
      }),
    ).toEqual({ status: "authority_changed" });
    expect(
      await checkpointStore.prepareGenerated({
        principalId: fixture.maya.id,
        turn: wrongRoomTurn,
        throughSeq,
      }),
    ).toEqual({ status: "authority_changed" });

    const stopped = await scenario.executionStore.stopOwnedPreparation({
      actorId: fixture.maya.id,
      turn: acquired.turn,
      workerId: scenario.workerId,
    });
    expect(stopped.status).toBe("finalized");
    expect(
      await checkpointStore.loadGenerated({
        principalId: fixture.maya.id,
        turn: acquired.turn,
      }),
    ).toEqual({ status: "authority_changed" });
    expect(
      await checkpointStore.prepareGenerated({
        principalId: fixture.maya.id,
        turn: acquired.turn,
        throughSeq,
      }),
    ).toEqual({ status: "authority_changed" });

    const checkpointCount = await connection.pool.query<{ count: string }>(
      `select count(*)::text as count
       from shared_runtime_checkpoints
       where fixture_namespace = $1 and room_id = $2::uuid`,
      [fixtureNamespace, scenario.intent.room_id],
    );
    expect(checkpointCount.rows[0]?.count).toBe("0");
    expectNoCheckpointBodyAccess(scenario.checkpointStatements);
  }, 120_000);

  it("rejects trigger-covered and empty eligible prefixes without creating checkpoint state", async () => {
    if (!connection) throw new Error("Database connection is not initialized.");
    const scenario = await createClaimedCheckpointScenario("reject-boundary");
    const { fixture, fixtureNamespace, acquired, checkpointStore } = scenario;

    const triggerCovered = await checkpointStore.prepareGenerated({
      principalId: fixture.maya.id,
      turn: acquired.turn,
      throughSeq: scenario.triggerSequence,
    });
    expect(triggerCovered).toEqual({ status: "invalid_prefix" });

    const sourceStateResult = await connection.pool.query<{
      version: string;
      source_author_future_use_version: string;
      source_author_future_use_state: string;
    }>(
      `select version::text,
              source_author_future_use_version::text,
              source_author_future_use_state
       from room_messages
       where fixture_namespace = $1 and case_id = $2::uuid and id = $3::uuid`,
      [fixtureNamespace, fixture.caseId, scenario.humanMessageId],
    );
    const sourceState = sourceStateResult.rows[0];
    if (
      !sourceState ||
      sourceState.source_author_future_use_state !== "eligible" ||
      !/^[1-9][0-9]*$/.test(sourceState.version) ||
      !/^(0|[1-9][0-9]*)$/.test(sourceState.source_author_future_use_version)
    ) {
      throw new Error(
        "Expected a current eligible history source to withdraw.",
      );
    }
    const futureUse = createRoomMessageFutureAiUseService({
      database: connection.database,
      fixtureNamespace,
      now: () => new Date(),
    });
    const withdrawal = await futureUse.withdrawFutureUse(
      fixture.maya.id,
      fixture.caseId,
      scenario.humanMessageId,
      {
        expectedMessageVersion: Number(sourceState.version),
        expectedFutureUseVersion: Number(
          sourceState.source_author_future_use_version,
        ),
        expectedFutureUseState: "eligible",
        expectedCompatibilityRevision: sharedAiSourceTimeCompatibilityRevision,
        idempotencyKey: `shared-checkpoint-withdraw-${randomUUID()}`,
      },
    );
    expect(withdrawal.withdrawal.sourceAuthorFutureUseState).toBe("withdrawn");

    const noEligiblePrefix = await checkpointStore.prepareGenerated({
      principalId: fixture.maya.id,
      turn: acquired.turn,
      throughSeq: scenario.humanSequence,
    });
    expect(noEligiblePrefix).toEqual({ status: "invalid_prefix" });
    const checkpointCount = await connection.pool.query<{ count: string }>(
      `select count(*)::text as count
       from shared_runtime_checkpoints
       where fixture_namespace = $1 and room_id = $2::uuid`,
      [fixtureNamespace, scenario.intent.room_id],
    );
    expect(checkpointCount.rows[0]?.count).toBe("0");
    expectNoCheckpointBodyAccess(scenario.checkpointStatements);
  }, 120_000);
});
