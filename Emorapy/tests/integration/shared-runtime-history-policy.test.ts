import { randomUUID } from "node:crypto";

import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { parseTestDatabaseEnvironment } from "@/server/config/database-environment";
import {
  createDatabaseConnection,
  type DatabaseConnection,
} from "@/server/data/database";
import { lockRelationshipAuthorityForCaseUsing } from "@/server/domain/relationship/relationship-authority-lock";
import { ensureSharedRuntimeHistoryHeadUsing } from "@/server/domain/room/shared-runtime-history-policy-store";
import { createRoomService } from "@/server/domain/room/room-service";
import { createActiveRoomHarness } from "./support/active-room-harness";

const now = new Date("2026-11-11T04:30:00.000Z");

describe("Shared runtime history policy", () => {
  const environment = parseTestDatabaseEnvironment(process.env);
  let connection: DatabaseConnection;

  beforeAll(async () => {
    connection = createDatabaseConnection(environment);
  });

  afterAll(async () => {
    if (connection) await connection.close();
  });

  async function createFixture() {
    const fixtureNamespace = `${environment.DEMO_FIXTURE_NAMESPACE}-shared-p1a-${randomUUID()}`;
    const fixture = await createActiveRoomHarness({
      connection,
      fixtureNamespace,
      now,
      keyPrefix: `shared-p1a-${randomUUID()}`,
    });
    return { fixture, fixtureNamespace };
  }

  function createPolicyRoom(
    fixture: Awaited<ReturnType<typeof createActiveRoomHarness>>,
    fixtureNamespace: string,
    options: Readonly<{ createId?: () => string }> = {},
  ) {
    return createRoomService({
      database: connection.database,
      fixtureNamespace,
      cursorSecret: fixture.cursorSecret,
      now: () => now,
      ...options,
      sharedRuntimeHistoryPolicy: "ecr_shared_history/1",
    });
  }

  function createLegacyRoom(
    fixture: Awaited<ReturnType<typeof createActiveRoomHarness>>,
    fixtureNamespace: string,
    options: Readonly<{ createId?: () => string }> = {},
  ) {
    return createRoomService({
      database: connection.database,
      fixtureNamespace,
      cursorSecret: fixture.cursorSecret,
      now: () => now,
      ...options,
    });
  }

  it("records the history policy start with the first ordinary human message", async () => {
    const { fixture, fixtureNamespace } = await createFixture();
    const roomSnapshot = await fixture.room.getRoom(
      fixture.maya.id,
      fixture.caseId,
    );
    const beforeRoomResult = await connection.pool.query<{
      room_id: string;
      relationship_id: string;
      message_sequence: string;
    }>(
      `select id as room_id, relationship_id, message_sequence::text
       from relationship_rooms
       where fixture_namespace = $1 and case_id = $2`,
      [fixtureNamespace, fixture.caseId],
    );
    expect(beforeRoomResult.rows).toHaveLength(1);
    const beforeRoom = beforeRoomResult.rows[0];
    if (!beforeRoom) throw new Error("Expected the active Room row.");
    expect(roomSnapshot.roomId).toBe(beforeRoom.room_id);

    const policyServiceOptions: Parameters<typeof createRoomService>[0] = {
      database: connection.database,
      fixtureNamespace,
      cursorSecret: fixture.cursorSecret,
      now: () => now,
      sharedRuntimeHistoryPolicy: "ecr_shared_history/1",
    };
    let unsupportedPolicyError: unknown;
    try {
      Reflect.apply(createRoomService, undefined, [
        {
          ...policyServiceOptions,
          sharedRuntimeHistoryPolicy: "ecr_shared_history/2",
        },
      ]);
    } catch (error) {
      unsupportedPolicyError = error;
    }
    expect(unsupportedPolicyError).toMatchObject({ code: "invalid_request" });

    const policyRoom = createRoomService(policyServiceOptions);
    Object.assign(policyServiceOptions, {
      sharedRuntimeHistoryPolicy: undefined,
    });
    const input = {
      clientMessageId: randomUUID(),
      text: "A normal Shared human message starts the durable history policy.",
      facilitatorRequested: false,
      requestKind: null,
      replyTo: null,
      idempotencyKey: `shared-p1a-${randomUUID()}`,
    };
    const beforeCounts = await readWriteCounts(connection, fixtureNamespace);
    const beforePolicyHead = await readPolicyHead(
      connection,
      fixtureNamespace,
      beforeRoom.room_id,
    );
    expect(beforePolicyHead.head).toBeNull();

    const sent = await policyRoom.sendMessage(
      fixture.maya.id,
      fixture.caseId,
      input,
    );
    const persistedMessage = await connection.pool.query<{
      id: string;
      author_type: string;
      message_type: string;
      display_content: string;
      message_sequence: string;
    }>(
      `select id, author_type, message_type, display_content,
              message_sequence::text
       from room_messages
       where fixture_namespace = $1 and case_id = $2 and id = $3`,
      [fixtureNamespace, fixture.caseId, input.clientMessageId],
    );
    const afterCounts = await readWriteCounts(connection, fixtureNamespace);

    expect(sent.receipt.idempotencyStatus).toBe("created");
    expect(persistedMessage.rows).toEqual([
      {
        id: input.clientMessageId,
        author_type: "human",
        message_type: "human",
        display_content: input.text,
        message_sequence: String(BigInt(beforeRoom.message_sequence) + 1n),
      },
    ]);
    expect(afterCounts).toMatchObject({
      messages: String(BigInt(beforeCounts.messages) + 1n),
      receipts: String(BigInt(beforeCounts.receipts) + 1n),
      events: String(BigInt(beforeCounts.events) + 1n),
      interventions: beforeCounts.interventions,
      modelReceipts: beforeCounts.modelReceipts,
      providerExposureAttempts: beforeCounts.providerExposureAttempts,
      providerRuntimeAttemptEvents: beforeCounts.providerRuntimeAttemptEvents,
    });

    const afterPolicyHead = await readPolicyHead(
      connection,
      fixtureNamespace,
      beforeRoom.room_id,
    );
    expect(
      {
        tableExists: afterPolicyHead.tableExists,
        head: afterPolicyHead.head,
      },
      "A policy-enabled ordinary send must persist its durable history head.",
    ).toMatchObject({
      tableExists: true,
      head: {
        fixture_namespace: fixtureNamespace,
        room_id: beforeRoom.room_id,
        case_id: fixture.caseId,
        relationship_id: beforeRoom.relationship_id,
        history_policy_revision: "ecr_shared_history/1",
        history_start_sequence: persistedMessage.rows[0]?.message_sequence,
        continuity_epoch: "1",
        fence: "0",
      },
    });
  }, 120_000);

  it("does not retroactively adopt legacy messages or move an existing head", async () => {
    const { fixture, fixtureNamespace } = await createFixture();
    const legacyRoom = createLegacyRoom(fixture, fixtureNamespace);
    const policyRoom = createPolicyRoom(fixture, fixtureNamespace);
    const beforeCounts = await readWriteCounts(connection, fixtureNamespace);
    const legacyInput = ordinaryInput("shared-p1a-legacy");

    const legacySend = await legacyRoom.sendMessage(
      fixture.maya.id,
      fixture.caseId,
      legacyInput,
    );
    const policyReplay = await policyRoom.sendMessage(
      fixture.maya.id,
      fixture.caseId,
      legacyInput,
    );
    expect(legacySend.receipt.idempotencyStatus).toBe("created");
    expect(policyReplay.receipt).toMatchObject({
      operationId: legacySend.receipt.operationId,
      idempotencyStatus: "replayed",
    });
    expect(
      (
        await readPolicyHead(
          connection,
          fixtureNamespace,
          (await readRoomScope(connection, fixtureNamespace, fixture.caseId))
            .room_id,
        )
      ).head,
    ).toBeNull();

    const beforePolicyMessage = await readRoomScope(
      connection,
      fixtureNamespace,
      fixture.caseId,
    );
    const firstPolicyInput = ordinaryInput("shared-p1a-first-policy");
    await policyRoom.sendMessage(
      fixture.maya.id,
      fixture.caseId,
      firstPolicyInput,
    );
    const firstPolicyMessage = await readRoomMessage(
      connection,
      fixtureNamespace,
      fixture.caseId,
      firstPolicyInput.clientMessageId,
    );
    const firstHead = await readPolicyHead(
      connection,
      fixtureNamespace,
      beforePolicyMessage.room_id,
    );
    expect(firstHead.head).toMatchObject({
      history_policy_revision: "ecr_shared_history/1",
      history_start_sequence: firstPolicyMessage.message_sequence,
    });
    expect(
      BigInt(firstHead.head?.history_start_sequence ?? "0"),
    ).toBeGreaterThan(
      BigInt(
        (
          await readRoomMessage(
            connection,
            fixtureNamespace,
            fixture.caseId,
            legacyInput.clientMessageId,
          )
        ).message_sequence,
      ),
    );

    const reconstructedPolicyRoom = createPolicyRoom(fixture, fixtureNamespace);
    const secondPolicyInput = ordinaryInput("shared-p1a-second-policy");
    await reconstructedPolicyRoom.sendMessage(
      fixture.daniel.id,
      fixture.caseId,
      secondPolicyInput,
    );
    const headAfterSecondAuthor = await readPolicyHead(
      connection,
      fixtureNamespace,
      beforePolicyMessage.room_id,
    );
    expect(headAfterSecondAuthor.head).toEqual(firstHead.head);

    const reconstructedLegacyRoom = createLegacyRoom(fixture, fixtureNamespace);
    await reconstructedLegacyRoom.sendMessage(
      fixture.maya.id,
      fixture.caseId,
      ordinaryInput("shared-p1a-legacy-after-policy"),
    );
    const headAfterLegacyConfiguration = await readPolicyHead(
      connection,
      fixtureNamespace,
      beforePolicyMessage.room_id,
    );
    expect(headAfterLegacyConfiguration.head).toEqual(firstHead.head);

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
        idempotencyKey: `shared-p1a-listen-${randomUUID()}`,
      },
    );
    expect(listen.room.charter.mode).toBe("listen");
    const listenInput = ordinaryInput("shared-p1a-listen-message");
    await reconstructedPolicyRoom.sendMessage(
      fixture.daniel.id,
      fixture.caseId,
      listenInput,
    );
    const listenMessage = await readRoomMessage(
      connection,
      fixtureNamespace,
      fixture.caseId,
      listenInput.clientMessageId,
    );
    expect(listenMessage).toMatchObject({
      creation_shared_ai_use_class: "ordinary_prohibited",
      future_shared_ai_use_status: "prohibited",
    });
    expect(
      (
        await readPolicyHead(
          connection,
          fixtureNamespace,
          beforePolicyMessage.room_id,
        )
      ).head,
    ).toEqual(firstHead.head);

    const afterCounts = await readWriteCounts(connection, fixtureNamespace);
    expect(afterCounts).toMatchObject({
      interventions: beforeCounts.interventions,
      modelReceipts: beforeCounts.modelReceipts,
      providerExposureAttempts: beforeCounts.providerExposureAttempts,
      providerRuntimeAttemptEvents: beforeCounts.providerRuntimeAttemptEvents,
    });
  }, 120_000);

  it("serializes two authors onto one first-committed history head", async () => {
    const { fixture, fixtureNamespace } = await createFixture();
    const policyRoom = createPolicyRoom(fixture, fixtureNamespace);
    const beforeCounts = await readWriteCounts(connection, fixtureNamespace);
    const room = await readRoomScope(
      connection,
      fixtureNamespace,
      fixture.caseId,
    );
    const mayaInput = ordinaryInput("shared-p1a-concurrent-maya");
    const danielInput = ordinaryInput("shared-p1a-concurrent-daniel");

    const [mayaResult, danielResult] = await Promise.all([
      policyRoom.sendMessage(fixture.maya.id, fixture.caseId, mayaInput),
      policyRoom.sendMessage(fixture.daniel.id, fixture.caseId, danielInput),
    ]);
    expect(mayaResult.receipt.idempotencyStatus).toBe("created");
    expect(danielResult.receipt.idempotencyStatus).toBe("created");

    const messageRows = await connection.pool.query<{
      id: string;
      author_user_id: string;
      message_sequence: string;
    }>(
      `select id, author_user_id, message_sequence::text
       from room_messages
       where fixture_namespace = $1 and case_id = $2 and id = any($3::uuid[])`,
      [
        fixtureNamespace,
        fixture.caseId,
        [mayaInput.clientMessageId, danielInput.clientMessageId],
      ],
    );
    expect(messageRows.rows).toHaveLength(2);
    expect(messageRows.rows.map((row) => row.author_user_id).sort()).toEqual(
      [fixture.maya.id, fixture.daniel.id].sort(),
    );
    const firstCommittedMessage = [...messageRows.rows].sort((left, right) =>
      BigInt(left.message_sequence) < BigInt(right.message_sequence) ? -1 : 1,
    )[0];
    if (!firstCommittedMessage) {
      throw new Error("Expected both concurrent human messages.");
    }
    const head = await readPolicyHead(
      connection,
      fixtureNamespace,
      room.room_id,
    );
    expect(head.headRows).toBe(1);
    expect(head.head?.history_start_sequence).toBe(
      firstCommittedMessage.message_sequence,
    );

    const afterCounts = await readWriteCounts(connection, fixtureNamespace);
    expect(afterCounts).toMatchObject({
      messages: String(BigInt(beforeCounts.messages) + 2n),
      receipts: String(BigInt(beforeCounts.receipts) + 2n),
      events: String(BigInt(beforeCounts.events) + 2n),
      interventions: beforeCounts.interventions,
      modelReceipts: beforeCounts.modelReceipts,
      providerExposureAttempts: beforeCounts.providerExposureAttempts,
      providerRuntimeAttemptEvents: beforeCounts.providerRuntimeAttemptEvents,
    });
  }, 120_000);

  it("rolls back the new head when the later receipt insert fails", async () => {
    const { fixture, fixtureNamespace } = await createFixture();
    const scope = await readRoomScope(
      connection,
      fixtureNamespace,
      fixture.caseId,
    );
    const existingReceiptResult = await connection.pool.query<{
      id: string;
    }>(
      `select id from operation_receipts
       where fixture_namespace = $1 order by committed_at, id limit 1`,
      [fixtureNamespace],
    );
    const existingReceipt = existingReceiptResult.rows[0];
    if (!existingReceipt) {
      throw new Error(
        "Expected a fixture operation receipt to force a real unique violation.",
      );
    }
    let createIdCalls = 0;
    const failingRoom = createPolicyRoom(fixture, fixtureNamespace, {
      createId: () => {
        createIdCalls += 1;
        return existingReceipt.id;
      },
    });
    const input = ordinaryInput("shared-p1a-rollback");
    const beforeCounts = await readWriteCounts(connection, fixtureNamespace);

    await expect(
      failingRoom.sendMessage(fixture.maya.id, fixture.caseId, input),
    ).rejects.toMatchObject({ code: "duplicate_mismatch" });
    expect(createIdCalls).toBe(1);
    expect(await readWriteCounts(connection, fixtureNamespace)).toEqual(
      beforeCounts,
    );
    expect(
      (
        await connection.pool.query(
          `select id from room_messages
           where fixture_namespace = $1 and case_id = $2 and id = $3`,
          [fixtureNamespace, fixture.caseId, input.clientMessageId],
        )
      ).rows,
    ).toHaveLength(0);
    expect(
      (await readPolicyHead(connection, fixtureNamespace, scope.room_id)).head,
    ).toBeNull();
  }, 120_000);

  it("enforces scope and immutable history identity while keeping bigint sequences exact", async () => {
    const { fixture, fixtureNamespace } = await createFixture();
    const scope = await readRoomScope(
      connection,
      fixtureNamespace,
      fixture.caseId,
    );
    const policyRoom = createPolicyRoom(fixture, fixtureNamespace);
    await policyRoom.sendMessage(
      fixture.maya.id,
      fixture.caseId,
      ordinaryInput("shared-p1a-immutable-head"),
    );
    const headBeforeGuards = await readPolicyHead(
      connection,
      fixtureNamespace,
      scope.room_id,
    );
    expect(headBeforeGuards.headRows).toBe(1);

    await expect(
      connection.pool.query(
        `insert into shared_runtime_room_heads (
           fixture_namespace, room_id, case_id, relationship_id,
           history_policy_revision, history_start_sequence,
           continuity_epoch, fence, created_at
         ) values ($1, $2, $3, $4, 'ecr_shared_history/1', 1, 1, 0, $5)`,
        [
          fixtureNamespace,
          randomUUID(),
          fixture.caseId,
          scope.relationship_id,
          now,
        ],
      ),
    ).rejects.toMatchObject({ code: "23503" });

    const immutableUpdates = [
      `history_policy_revision = 'ecr_shared_history/2'`,
      `history_start_sequence = history_start_sequence + 1`,
      `case_id = '${randomUUID()}'::uuid`,
      `created_at = created_at + interval '1 second'`,
    ];
    for (const setClause of immutableUpdates) {
      await expect(
        connection.pool.query(
          `update shared_runtime_room_heads set ${setClause}
           where fixture_namespace = $1 and room_id = $2`,
          [fixtureNamespace, scope.room_id],
        ),
      ).rejects.toMatchObject({ code: "P0001" });
    }
    expect(
      (await readPolicyHead(connection, fixtureNamespace, scope.room_id)).head,
    ).toEqual(headBeforeGuards.head);

    const precisionFixture = await createFixture();
    const precisionScope = await readRoomScope(
      connection,
      precisionFixture.fixtureNamespace,
      precisionFixture.fixture.caseId,
    );
    const originalSequence = precisionScope.message_sequence;
    const syntheticSequence = 9_007_199_254_740_993n;
    const expectedStartSequence = (syntheticSequence + 1n).toString();
    const rollbackMarker = new Error(
      "rollback isolated bigint precision probe",
    );
    let observedStartSequence: string | undefined;

    await expect(
      connection.database.transaction(async (transaction) => {
        await lockRelationshipAuthorityForCaseUsing(
          transaction,
          precisionFixture.fixtureNamespace,
          precisionFixture.fixture.caseId,
        );
        await transaction.execute(sql`
          select id from repair_cases
          where id = ${precisionFixture.fixture.caseId}::uuid
            and fixture_namespace = ${precisionFixture.fixtureNamespace}
          for update
        `);
        await transaction.execute(sql`
          update relationship_rooms
          set message_sequence = ${syntheticSequence.toString()}::bigint
          where fixture_namespace = ${precisionFixture.fixtureNamespace}
            and case_id = ${precisionFixture.fixture.caseId}::uuid
            and id = ${precisionScope.room_id}::uuid
        `);
        const created = await ensureSharedRuntimeHistoryHeadUsing(transaction, {
          fixtureNamespace: precisionFixture.fixtureNamespace,
          roomId: precisionScope.room_id,
          caseId: precisionFixture.fixture.caseId,
          relationshipId: precisionScope.relationship_id,
          createdAt: now,
        });
        observedStartSequence = created.historyStartSequence;
        throw rollbackMarker;
      }),
    ).rejects.toBe(rollbackMarker);

    expect(observedStartSequence).toBe(expectedStartSequence);
    expect(
      (
        await readRoomScope(
          connection,
          precisionFixture.fixtureNamespace,
          precisionFixture.fixture.caseId,
        )
      ).message_sequence,
    ).toBe(originalSequence);
    expect(
      (
        await readPolicyHead(
          connection,
          precisionFixture.fixtureNamespace,
          precisionScope.room_id,
        )
      ).head,
    ).toBeNull();
  }, 120_000);
});

async function readWriteCounts(
  connection: DatabaseConnection,
  fixtureNamespace: string,
) {
  const result = await connection.pool.query<{
    messages: string;
    receipts: string;
    events: string;
    interventions: string;
    model_receipts: string;
    provider_exposure_attempts: string;
    provider_runtime_attempt_events: string;
  }>(
    `select
       (select count(*)::text from room_messages where fixture_namespace = $1) as messages,
       (select count(*)::text from operation_receipts where fixture_namespace = $1) as receipts,
       (select count(*)::text from room_domain_events where fixture_namespace = $1) as events,
       (select count(*)::text from ai_interventions where fixture_namespace = $1) as interventions,
       (select count(*)::text from model_execution_receipts where fixture_namespace = $1) as model_receipts,
       (select count(*)::text from provider_exposure_attempts where fixture_namespace = $1) as provider_exposure_attempts,
       (select count(*)::text from provider_runtime_attempt_events where fixture_namespace = $1) as provider_runtime_attempt_events`,
    [fixtureNamespace],
  );
  const row = result.rows[0];
  if (!row) throw new Error("Expected the Room write-count projection.");
  return {
    messages: row.messages,
    receipts: row.receipts,
    events: row.events,
    interventions: row.interventions,
    modelReceipts: row.model_receipts,
    providerExposureAttempts: row.provider_exposure_attempts,
    providerRuntimeAttemptEvents: row.provider_runtime_attempt_events,
  };
}

function ordinaryInput(label: string) {
  return {
    clientMessageId: randomUUID(),
    text: `A normal human message for ${label}.`,
    facilitatorRequested: false,
    requestKind: null,
    replyTo: null,
    idempotencyKey: `${label}-${randomUUID()}`,
  } as const;
}

async function readRoomScope(
  connection: DatabaseConnection,
  fixtureNamespace: string,
  caseId: string,
) {
  const result = await connection.pool.query<{
    room_id: string;
    relationship_id: string;
    message_sequence: string;
  }>(
    `select id as room_id, relationship_id, message_sequence::text
     from relationship_rooms
     where fixture_namespace = $1 and case_id = $2`,
    [fixtureNamespace, caseId],
  );
  const room = result.rows[0];
  if (result.rows.length !== 1 || !room) {
    throw new Error("Expected exactly one Room scope row.");
  }
  return room;
}

async function readRoomMessage(
  connection: DatabaseConnection,
  fixtureNamespace: string,
  caseId: string,
  messageId: string,
) {
  const result = await connection.pool.query<{
    id: string;
    author_type: string;
    message_type: string;
    display_content: string;
    message_sequence: string;
    creation_shared_ai_use_class: string | null;
    future_shared_ai_use_status: string | null;
  }>(
    `select id, author_type, message_type, display_content,
            message_sequence::text, creation_shared_ai_use_class,
            future_shared_ai_use_status
     from room_messages
     where fixture_namespace = $1 and case_id = $2 and id = $3`,
    [fixtureNamespace, caseId, messageId],
  );
  const message = result.rows[0];
  if (result.rows.length !== 1 || !message) {
    throw new Error("Expected exactly one Room message row.");
  }
  return message;
}

async function readPolicyHead(
  connection: DatabaseConnection,
  fixtureNamespace: string,
  roomId: string,
) {
  const relation = await connection.pool.query<{
    relation_name: string | null;
  }>(
    "select to_regclass('public.shared_runtime_room_heads')::text as relation_name",
  );
  const relationName = relation.rows[0]?.relation_name ?? null;
  if (relationName === null) {
    return { tableExists: false, headRows: 0, head: null };
  }

  const result = await connection.pool.query<{
    fixture_namespace: string;
    room_id: string;
    case_id: string;
    relationship_id: string;
    history_policy_revision: string;
    history_start_sequence: string;
    continuity_epoch: string;
    fence: string;
    created_at: Date;
  }>(
    `select fixture_namespace, room_id, case_id, relationship_id,
            history_policy_revision, history_start_sequence::text,
            continuity_epoch::text, fence::text, created_at
     from public.shared_runtime_room_heads
     where fixture_namespace = $1 and room_id = $2`,
    [fixtureNamespace, roomId],
  );
  return {
    tableExists: true,
    headRows: result.rows.length,
    head: result.rows[0] ?? null,
  };
}
