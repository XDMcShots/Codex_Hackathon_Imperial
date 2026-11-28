import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { ModelAdapter } from "@/server/ai/adapter/model-adapter";
import { createFakeModelAdapter } from "@/server/ai/fake/fake-model-adapter";
import { parseTestDatabaseEnvironment } from "@/server/config/database-environment";
import {
  createDatabaseConnection,
  type DatabaseConnection,
} from "@/server/data/database";
import { users } from "@/server/data/schema";
import { createRoomService } from "@/server/domain/room/room-service";
import { createRoomEventService } from "@/server/domain/room/room-event-service";
import { createRoomMessageFutureAiUseService } from "@/server/domain/room/room-message-future-ai-use-service";
import { createSharedInterventionService } from "@/server/domain/room/shared-intervention-service";
import { createSharedRuntimeExecutionStore } from "@/server/domain/room/shared-runtime-execution-store";
import { sharedAiSourceTimeCompatibilityRevision } from "@/server/config/shared-ai-source-time-environment";
import { createActiveRoomHarness } from "./support/active-room-harness";

const now = new Date("2026-11-11T05:30:00.000Z");

describe("Shared runtime atomic admission", () => {
  const environment = parseTestDatabaseEnvironment(process.env);
  let connection: DatabaseConnection;

  beforeAll(() => {
    connection = createDatabaseConnection(environment);
  });

  afterAll(async () => {
    if (connection) await connection.close();
  });

  async function createHarness(label: string) {
    const suffix = randomUUID();
    const fixtureNamespace = `${environment.DEMO_FIXTURE_NAMESPACE}-shared-admission-${suffix}`;
    const fixture = await createActiveRoomHarness({
      connection,
      fixtureNamespace,
      now,
      keyPrefix: `shared-admission-${label}-${suffix}`,
    });
    return { fixture, fixtureNamespace, suffix };
  }

  function createNativeRoomService(
    fixture: Awaited<ReturnType<typeof createActiveRoomHarness>>,
    options: Readonly<{
      includeHistoryPolicy?: boolean;
      createId?: () => string;
    }> = {},
  ) {
    return Reflect.apply(createRoomService, undefined, [
      {
        database: connection.database,
        fixtureNamespace: fixture.fixtureNamespace,
        cursorSecret: fixture.cursorSecret,
        now: () => now,
        ...(options.includeHistoryPolicy === false
          ? {}
          : { sharedRuntimeHistoryPolicy: "ecr_shared_history/1" }),
        sharedRuntimeAdmission: {
          runtimeRevision: "shared-runtime-synthetic/1",
          policyRevision: "shared-policy-synthetic/1",
        },
        ...(options.createId ? { createId: options.createId } : {}),
      },
    ]);
  }

  function createLegacyHistoryRoomService(
    fixture: Awaited<ReturnType<typeof createActiveRoomHarness>>,
  ) {
    return Reflect.apply(createRoomService, undefined, [
      {
        database: connection.database,
        fixtureNamespace: fixture.fixtureNamespace,
        cursorSecret: fixture.cursorSecret,
        now: () => now,
        sharedRuntimeHistoryPolicy: "ecr_shared_history/1",
      },
    ]);
  }

  it("atomically records a native pending intent for a valid Direct Mention", async () => {
    const suffix = randomUUID();
    const fixtureNamespace = `${environment.DEMO_FIXTURE_NAMESPACE}-shared-admission-${suffix}`;
    const fixture = await createActiveRoomHarness({
      connection,
      fixtureNamespace,
      now,
      keyPrefix: `shared-admission-${suffix}`,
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
    const danielBeforeMessage = await roomService.getRoom(
      fixture.daniel.id,
      fixture.caseId,
    );
    const beforeCounts = await readFixtureCounts(connection, fixtureNamespace);
    const beforeRoom = await readRoomScope(
      connection,
      fixtureNamespace,
      fixture.caseId,
    );
    const headBefore = await readHistoryHead(
      connection,
      fixtureNamespace,
      beforeRoom.room_id,
    );
    expect(headBefore).toBeNull();

    const messageId = randomUUID();
    const input = {
      text: "@Emorapy, help us think through this fictional Room moment.",
      clientMessageId: messageId,
      expectedRoomVersion: fixture.generated.result.roomVersion,
      facilitatorRequested: true,
      requestKind: "direct_conversation" as const,
      replyTo: null,
      idempotencyKey: `shared-admission-${suffix}`,
    };
    const sent = await roomService.sendMessage(
      fixture.maya.id,
      fixture.caseId,
      input,
    );
    const sentRoomMessage = sent.room.messages.find(
      (candidate) => candidate.id === messageId,
    );

    const messageResult = await connection.pool.query<{
      id: string;
      author_user_id: string;
      author_type: string;
      message_type: string;
      facilitator_requested: boolean;
      message_sequence: string;
      version: string;
      creation_shared_ai_use_class: string | null;
      source_author_future_use_version: string | null;
      source_author_future_use_state: string | null;
      future_shared_ai_use_status: string | null;
    }>(
      `select id, author_user_id, author_type, message_type,
              facilitator_requested, message_sequence::text,
              version::text, creation_shared_ai_use_class,
              source_author_future_use_version::text,
              source_author_future_use_state, future_shared_ai_use_status
       from room_messages
       where fixture_namespace = $1 and case_id = $2 and id = $3`,
      [fixtureNamespace, fixture.caseId, messageId],
    );
    const message = messageResult.rows[0];
    const interventionResult = await connection.pool.query<{
      id: string;
      actor_user_id: string | null;
      direct_mention_message_id: string | null;
      execution_kind: string;
      manifest_id: string | null;
      task_id: string | null;
      task_version: string | null;
      prompt_version: string | null;
      schema_version: string | null;
      status: string;
      output: unknown;
      source_time_compatibility_revision: string | null;
      source_time_selector_revision: string | null;
      source_time_source_set_digest: string | null;
      direct_mention_claim_runtime: string | null;
      started_at: string | null;
      completed_at: string | null;
    }>(
      `select id, actor_user_id, direct_mention_message_id,
              execution_kind::text, manifest_id::text, task_id::text,
              task_version, prompt_version, schema_version, status::text,
              output, source_time_compatibility_revision::text,
              source_time_selector_revision, source_time_source_set_digest,
              direct_mention_claim_runtime, started_at::text, completed_at::text
       from ai_interventions
       where fixture_namespace = $1 and case_id = $2
         and direct_mention_message_id = $3`,
      [fixtureNamespace, fixture.caseId, messageId],
    );
    const intervention = interventionResult.rows[0];
    const operationRelation = await connection.pool.query<{
      relation_name: string | null;
    }>(
      "select to_regclass('public.shared_runtime_operations')::text as relation_name",
    );
    const operationTableExists = Boolean(
      operationRelation.rows[0]?.relation_name,
    );
    let operation: Readonly<Record<string, unknown>> | null = null;
    let operationCount = "0";
    if (operationTableExists) {
      const operationResult = await connection.pool.query<{
        operation_id: string;
        fixture_namespace: string;
        room_id: string;
        case_id: string;
        relationship_id: string;
        actor_user_id: string;
        source_message_id: string;
        execution_kind: string;
        participant_user_ids: readonly string[];
        trigger_seq: string;
        trigger_revision: string;
        trigger_eligibility_revision: string;
        epoch: string;
        history_policy_revision: string;
        history_start_sequence: string;
        runtime_revision: string;
        policy_revision: string;
        operation_key: string;
        request_digest: string;
        created_at: string;
      }>(
        `select operation_id::text, fixture_namespace, room_id::text,
                case_id::text, relationship_id::text, actor_user_id::text,
                source_message_id::text, execution_kind,
                participant_user_ids, trigger_seq::text, trigger_revision::text,
                trigger_eligibility_revision::text, epoch::text,
                history_policy_revision, history_start_sequence::text,
                runtime_revision, policy_revision, operation_key, request_digest,
                created_at::text
         from shared_runtime_operations
         where fixture_namespace = $1 and case_id = $2 and source_message_id = $3`,
        [fixtureNamespace, fixture.caseId, messageId],
      );
      const operationRow = operationResult.rows[0];
      operation = operationRow ?? null;
      if (operationRow) {
        const alternateDigest = `${operationRow.request_digest.startsWith("0") ? "1" : "0"}${operationRow.request_digest.slice(1)}`;
        await expect(
          connection.pool.query(
            `update shared_runtime_operations
             set request_digest = $1 where operation_id = $2`,
            [alternateDigest, operationRow.operation_id],
          ),
        ).rejects.toMatchObject({
          code: "P0001",
          message: expect.stringContaining(
            "shared_runtime_operations_identity_immutable",
          ),
        });
        const unchangedOperationResult = await connection.pool.query(
          `select operation_id::text, fixture_namespace, room_id::text,
                  case_id::text, relationship_id::text, actor_user_id::text,
                  source_message_id::text, execution_kind,
                  participant_user_ids, trigger_seq::text, trigger_revision::text,
                  trigger_eligibility_revision::text, epoch::text,
                  history_policy_revision, history_start_sequence::text,
                  runtime_revision, policy_revision, operation_key, request_digest,
                  created_at::text
           from shared_runtime_operations where operation_id = $1`,
          [operationRow.operation_id],
        );
        expect(unchangedOperationResult.rows[0]).toEqual(operationRow);
      }
      const countResult = await connection.pool.query<{ count: string }>(
        `select count(*)::text as count
         from shared_runtime_operations where fixture_namespace = $1`,
        [fixtureNamespace],
      );
      const countRow = countResult.rows[0];
      operationCount = countRow?.count ?? "0";
    }

    const manifestCountResult = await connection.pool.query<{ count: string }>(
      `select count(*)::text as count
       from decision_core_manifests where fixture_namespace = $1`,
      [fixtureNamespace],
    );
    const manifestCount = manifestCountResult.rows[0];
    const manifestItemCountResult = await connection.pool.query<{
      count: string;
    }>(
      `select count(*)::text as count
       from decision_core_manifest_items as item
       join decision_core_manifests as manifest on manifest.id = item.manifest_id
       where manifest.fixture_namespace = $1`,
      [fixtureNamespace],
    );
    const manifestItemCount = manifestItemCountResult.rows[0];
    const sourceTimeReceiptCountResult = await connection.pool.query<{
      count: string;
    }>(
      `select count(*)::text as count
       from shared_ai_source_time_receipts where fixture_namespace = $1`,
      [fixtureNamespace],
    );
    const sourceTimeReceiptCount = sourceTimeReceiptCountResult.rows[0];
    const afterCounts = await readFixtureCounts(connection, fixtureNamespace);
    const roomAfter = await roomService.getRoom(
      fixture.maya.id,
      fixture.caseId,
    );
    const danielRoomAfter = await roomService.getRoom(
      fixture.daniel.id,
      fixture.caseId,
    );
    const roomMessage = roomAfter.messages.find(
      (candidate) => candidate.id === messageId,
    );
    const danielRoomMessage = danielRoomAfter.messages.find(
      (candidate) => candidate.id === messageId,
    );
    const headAfter = await readHistoryHead(
      connection,
      fixtureNamespace,
      beforeRoom.room_id,
    );

    expect({
      receipt: sent.receipt,
      human: message,
      intervention,
      operationTableExists,
      operation,
      operationCount,
      head: headAfter,
      roomMessage,
      countDeltas: countDeltas(beforeCounts, afterCounts),
      manifests: manifestCount?.count,
      manifestItems: manifestItemCount?.count,
      sourceTimeReceipts: sourceTimeReceiptCount?.count,
    }).toMatchObject({
      receipt: { idempotencyStatus: "created", targetId: messageId },
      human: {
        id: messageId,
        author_user_id: fixture.maya.id,
        author_type: "human",
        message_type: "human",
        facilitator_requested: true,
        version: "1",
        creation_shared_ai_use_class: "ordinary_allowed",
        source_author_future_use_version: "1",
        source_author_future_use_state: "eligible",
        future_shared_ai_use_status: "eligible",
      },
      intervention: {
        id: expect.any(String),
        actor_user_id: fixture.maya.id,
        direct_mention_message_id: messageId,
        execution_kind: "conversation_runtime",
        manifest_id: null,
        task_id: null,
        task_version: null,
        prompt_version: null,
        schema_version: null,
        status: "pending",
        output: null,
        source_time_compatibility_revision: null,
        source_time_selector_revision: null,
        source_time_source_set_digest: null,
        direct_mention_claim_runtime: null,
        started_at: null,
        completed_at: null,
      },
      operationTableExists: true,
      operation: {
        operation_id: intervention?.id,
        fixture_namespace: fixtureNamespace,
        room_id: beforeRoom.room_id,
        case_id: fixture.caseId,
        relationship_id: beforeRoom.relationship_id,
        actor_user_id: fixture.maya.id,
        source_message_id: messageId,
        execution_kind: "conversation_runtime",
        participant_user_ids: [fixture.daniel.id, fixture.maya.id].sort(),
        trigger_seq: message?.message_sequence,
        trigger_revision: "1",
        trigger_eligibility_revision: "1",
        epoch: "1",
        history_policy_revision: "ecr_shared_history/1",
        history_start_sequence: message?.message_sequence,
        runtime_revision: "shared-runtime-synthetic/1",
        policy_revision: "shared-policy-synthetic/1",
        operation_key: `shared_direct_mention:${messageId}`,
        request_digest: expect.stringMatching(/^[a-f0-9]{64}$/),
      },
      operationCount: "1",
      head: {
        history_policy_revision: "ecr_shared_history/1",
        history_start_sequence: message?.message_sequence,
        continuity_epoch: "1",
        fence: "0",
      },
      roomMessage: {
        id: messageId,
        messageType: "human",
        facilitatorRequestHandledInBackground: true,
        facilitatorRequestStatus: "pending",
        facilitatorRequestRecoverable: false,
        facilitatorRequestKind: "direct_conversation",
      },
      countDeltas: {
        messages: "1",
        receipts: "1",
        events: "1",
        interventions: "1",
        manifests: "0",
        manifestItems: "0",
        sourceTimeReceipts: "0",
        providerExposureAttempts: "0",
        providerRuntimeAttemptEvents: "0",
        operations: "1",
      },
    });
    for (const projectedMessage of [
      sentRoomMessage,
      roomMessage,
      danielRoomMessage,
    ]) {
      expect(projectedMessage).toMatchObject({
        id: messageId,
        facilitatorRequestHandledInBackground: true,
        facilitatorRequestStatus: "pending",
        facilitatorRequestRecoverable: false,
      });
      expect(projectedMessage).not.toHaveProperty(
        "facilitatorRequestCheckAvailable",
      );
    }
    expect(danielRoomMessage).toMatchObject({
      authorUserId: fixture.maya.id,
      isCurrentUser: false,
    });

    const eventService = createRoomEventService({
      database: connection.database,
      fixtureNamespace,
      cursorSecret: fixture.cursorSecret,
      now: () => now,
    });
    const deliveredEvents = await eventService.readEventsByRoomId(
      fixture.daniel.id,
      danielBeforeMessage.roomId,
      danielBeforeMessage.eventCursor,
    );
    if (deliveredEvents.kind !== "events") {
      throw new Error("Expected the native request SSE event page.");
    }
    expect(deliveredEvents.events).toHaveLength(1);
    const requestEvent = deliveredEvents.events[0];
    if (
      !requestEvent ||
      requestEvent.eventType !== "room.message_committed" ||
      requestEvent.payload.message.authorType !== "human"
    ) {
      throw new Error("Expected the native pending human message event.");
    }
    expect(requestEvent.payload.message).toMatchObject({
      id: messageId,
      authorUserId: fixture.maya.id,
      isCurrentUser: false,
      facilitatorRequestKind: "direct_conversation",
      facilitatorRequestHandledInBackground: true,
      facilitatorRequestStatus: "pending",
      facilitatorRequestRecoverable: false,
    });
    expect(requestEvent.payload.message).not.toHaveProperty(
      "facilitatorRequestCheckAvailable",
    );

    const replayed = await roomService.sendMessage(
      fixture.maya.id,
      fixture.caseId,
      input,
    );
    const afterReplayCounts = await readFixtureCounts(
      connection,
      fixtureNamespace,
    );
    expect(replayed.receipt).toMatchObject({
      operationId: sent.receipt.operationId,
      targetId: messageId,
      idempotencyStatus: "replayed",
    });
    expect(replayed.room.roomVersion).toBe(sent.room.roomVersion);
    const replayedRoomMessage = replayed.room.messages.find(
      (candidate) => candidate.id === messageId,
    );
    expect(replayedRoomMessage).toMatchObject({
      facilitatorRequestHandledInBackground: true,
      facilitatorRequestStatus: "pending",
      facilitatorRequestRecoverable: false,
    });
    expect(replayedRoomMessage).not.toHaveProperty(
      "facilitatorRequestCheckAvailable",
    );
    expect(countDeltas(afterCounts, afterReplayCounts)).toEqual({
      messages: "0",
      receipts: "0",
      events: "0",
      interventions: "0",
      manifests: "0",
      manifestItems: "0",
      sourceTimeReceipts: "0",
      providerExposureAttempts: "0",
      providerRuntimeAttemptEvents: "0",
      operations: "0",
    });
    expect(
      await readHistoryHead(connection, fixtureNamespace, beforeRoom.room_id),
    ).toEqual(headAfter);
  }, 120_000);

  it("keeps ordinary sends free of native intents and legacy Mention on the old lane", async () => {
    const { fixture, fixtureNamespace, suffix } = await createHarness("legacy");
    const nativeRoom = createNativeRoomService(fixture);
    const beforeOrdinary = await readFixtureCounts(
      connection,
      fixtureNamespace,
    );
    const ordinaryId = randomUUID();
    await nativeRoom.sendMessage(fixture.maya.id, fixture.caseId, {
      text: "A fictional ordinary message without a facilitator request.",
      clientMessageId: ordinaryId,
      expectedRoomVersion: fixture.generated.result.roomVersion,
      idempotencyKey: `shared-ordinary-${suffix}`,
    });
    const afterOrdinary = await readFixtureCounts(connection, fixtureNamespace);
    expect(countDeltas(beforeOrdinary, afterOrdinary)).toMatchObject({
      messages: "1",
      receipts: "1",
      events: "1",
      interventions: "0",
      manifests: "0",
      manifestItems: "0",
      sourceTimeReceipts: "0",
      providerExposureAttempts: "0",
      providerRuntimeAttemptEvents: "0",
      operations: "0",
    });

    const legacyRoom = createLegacyHistoryRoomService(fixture);
    const roomBeforeMention = await legacyRoom.getRoom(
      fixture.maya.id,
      fixture.caseId,
    );
    const mentionId = randomUUID();
    const beforeLegacyMention = await readFixtureCounts(
      connection,
      fixtureNamespace,
    );
    await legacyRoom.sendMessage(fixture.maya.id, fixture.caseId, {
      text: "@Emorapy, answer this fictional legacy-lane request.",
      clientMessageId: mentionId,
      expectedRoomVersion: roomBeforeMention.roomVersion,
      facilitatorRequested: true,
      requestKind: "direct_conversation",
      idempotencyKey: `shared-legacy-mention-${suffix}`,
    });
    const afterLegacyMention = await readFixtureCounts(
      connection,
      fixtureNamespace,
    );
    const legacyIntervention = await connection.pool.query<{
      execution_kind: string;
      manifest_id: string | null;
      task_id: string | null;
      source_time_compatibility_revision: string | null;
      source_time_selector_revision: string | null;
      source_time_source_set_digest: string | null;
    }>(
      `select execution_kind::text, manifest_id::text, task_id::text,
              source_time_compatibility_revision::text,
              source_time_selector_revision, source_time_source_set_digest
       from ai_interventions
       where fixture_namespace = $1 and case_id = $2
         and direct_mention_message_id = $3`,
      [fixtureNamespace, fixture.caseId, mentionId],
    );
    expect(countDeltas(beforeLegacyMention, afterLegacyMention)).toMatchObject({
      messages: "1",
      receipts: "1",
      events: "1",
      interventions: "1",
      manifests: "1",
      manifestItems: expect.stringMatching(/^[1-9][0-9]*$/),
      sourceTimeReceipts: "1",
      providerExposureAttempts: "0",
      providerRuntimeAttemptEvents: "0",
      operations: "0",
    });
    expect(legacyIntervention.rows[0]).toMatchObject({
      execution_kind: "single_model",
      manifest_id: expect.any(String),
      task_id: "AI-SHR-CONVERSE-001",
      source_time_compatibility_revision: expect.any(String),
      source_time_selector_revision: expect.any(String),
      source_time_source_set_digest: expect.stringMatching(/^[a-f0-9]{64}$/),
    });
  }, 120_000);

  it("serializes concurrent Mentions from both participants onto one history head", async () => {
    const { fixture, fixtureNamespace, suffix } =
      await createHarness("concurrent");
    const roomService = createNativeRoomService(fixture);
    const before = await readFixtureCounts(connection, fixtureNamespace);
    const mayaMessageId = randomUUID();
    const danielMessageId = randomUUID();
    const [mayaSend, danielSend] = await Promise.all([
      roomService.sendMessage(fixture.maya.id, fixture.caseId, {
        text: "@Emorapy, consider Maya's fictional Room question.",
        clientMessageId: mayaMessageId,
        facilitatorRequested: true,
        requestKind: "direct_conversation",
        idempotencyKey: `shared-concurrent-maya-${suffix}`,
      }),
      roomService.sendMessage(fixture.daniel.id, fixture.caseId, {
        text: "@Emorapy, consider Daniel's fictional Room question.",
        clientMessageId: danielMessageId,
        facilitatorRequested: true,
        requestKind: "direct_conversation",
        idempotencyKey: `shared-concurrent-daniel-${suffix}`,
      }),
    ]);
    const operationRows = await connection.pool.query<{
      source_message_id: string;
      actor_user_id: string;
      trigger_seq: string;
      history_start_sequence: string;
    }>(
      `select source_message_id::text, actor_user_id::text,
              trigger_seq::text, history_start_sequence::text
       from shared_runtime_operations
       where fixture_namespace = $1 and case_id = $2
       order by trigger_seq::bigint`,
      [fixtureNamespace, fixture.caseId],
    );
    const roomScope = await readRoomScope(
      connection,
      fixtureNamespace,
      fixture.caseId,
    );
    const headRows = await connection.pool.query<{
      room_id: string;
      history_start_sequence: string;
      continuity_epoch: string;
      fence: string;
    }>(
      `select room_id::text, history_start_sequence::text,
              continuity_epoch::text, fence::text
       from shared_runtime_room_heads
       where fixture_namespace = $1 and case_id = $2`,
      [fixtureNamespace, fixture.caseId],
    );
    const after = await readFixtureCounts(connection, fixtureNamespace);
    expect(mayaSend.receipt.idempotencyStatus).toBe("created");
    expect(danielSend.receipt.idempotencyStatus).toBe("created");
    expect(operationRows.rows).toHaveLength(2);
    expect(
      operationRows.rows.map((row) => row.source_message_id).sort(),
    ).toEqual([mayaMessageId, danielMessageId].sort());
    expect(
      operationRows.rows.map((row) => ({
        source_message_id: row.source_message_id,
        actor_user_id: row.actor_user_id,
      })),
    ).toEqual(
      expect.arrayContaining([
        { source_message_id: mayaMessageId, actor_user_id: fixture.maya.id },
        {
          source_message_id: danielMessageId,
          actor_user_id: fixture.daniel.id,
        },
      ]),
    );
    expect(headRows.rows).toHaveLength(1);
    const sharedHead = headRows.rows[0];
    const [firstOperation, secondOperation] = operationRows.rows;
    if (!sharedHead || !firstOperation || !secondOperation) {
      throw new Error("Expected both operations to share the persisted head.");
    }
    expect(sharedHead).toMatchObject({
      room_id: roomScope.room_id,
      continuity_epoch: "1",
      fence: "0",
    });
    expect(firstOperation.history_start_sequence).toBe(
      sharedHead.history_start_sequence,
    );
    expect(secondOperation.history_start_sequence).toBe(
      sharedHead.history_start_sequence,
    );
    expect(BigInt(firstOperation.trigger_seq)).toBeGreaterThanOrEqual(
      BigInt(sharedHead.history_start_sequence),
    );
    expect(BigInt(secondOperation.trigger_seq)).toBeGreaterThan(
      BigInt(firstOperation.trigger_seq),
    );
    expect(countDeltas(before, after)).toMatchObject({
      messages: "2",
      receipts: "2",
      events: "2",
      interventions: "2",
      manifests: "0",
      manifestItems: "0",
      sourceTimeReceipts: "0",
      providerExposureAttempts: "0",
      providerRuntimeAttemptEvents: "0",
      operations: "2",
    });
  }, 120_000);

  it("rejects native admission without history policy, in Human Only, and for a foreign actor", async () => {
    const { fixture, fixtureNamespace, suffix } = await createHarness("denied");
    let missingPolicyError: unknown;
    try {
      createNativeRoomService(fixture, { includeHistoryPolicy: false });
    } catch (error) {
      missingPolicyError = error;
    }
    expect(missingPolicyError).toMatchObject({ code: "invalid_request" });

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
        idempotencyKey: `shared-denied-listen-${suffix}`,
      },
    );
    expect(listen.room.charter.mode).toBe("listen");
    const roomService = createNativeRoomService(fixture);
    const beforeDeniedMention = await readFixtureCounts(
      connection,
      fixtureNamespace,
    );
    const mentionId = randomUUID();
    await expect(
      roomService.sendMessage(fixture.maya.id, fixture.caseId, {
        text: "@Emorapy, this Human Only request must not create a runtime intent.",
        clientMessageId: mentionId,
        expectedRoomVersion: listen.room.roomVersion,
        facilitatorRequested: true,
        requestKind: "direct_conversation",
        idempotencyKey: `shared-denied-mention-${suffix}`,
      }),
    ).rejects.toMatchObject({ code: "charter_required" });
    expect(await readFixtureCounts(connection, fixtureNamespace)).toEqual(
      beforeDeniedMention,
    );

    const foreignActorId = randomUUID();
    await connection.database.insert(users).values({
      id: foreignActorId,
      fixtureKey: `shared-admission-outsider-${suffix}`,
      displayName: "Fictional Room outsider",
      avatarKey: "maya",
      status: "active",
      createdAt: now,
      updatedAt: now,
      version: 1,
      fixtureNamespace,
    });
    const beforeForeignActor = await readFixtureCounts(
      connection,
      fixtureNamespace,
    );
    await expect(
      roomService.sendMessage(foreignActorId, fixture.caseId, {
        text: "@Emorapy, an outside fictional actor cannot enter this Room.",
        clientMessageId: randomUUID(),
        facilitatorRequested: true,
        requestKind: "direct_conversation",
        idempotencyKey: `shared-foreign-mention-${suffix}`,
      }),
    ).rejects.toMatchObject({ code: "not_found" });
    expect(await readFixtureCounts(connection, fixtureNamespace)).toEqual(
      beforeForeignActor,
    );
    expect(
      await connection.pool.query(
        `select id from room_messages
         where fixture_namespace = $1 and case_id = $2 and id = $3`,
        [fixtureNamespace, fixture.caseId, mentionId],
      ),
    ).toMatchObject({ rows: [] });
  }, 120_000);

  it("rolls back the head and native pending intent when the later receipt insert fails", async () => {
    const { fixture, fixtureNamespace, suffix } =
      await createHarness("rollback");
    const roomScope = await readRoomScope(
      connection,
      fixtureNamespace,
      fixture.caseId,
    );
    const existingReceiptResult = await connection.pool.query<{ id: string }>(
      `select id::text from operation_receipts
       where fixture_namespace = $1 order by committed_at, id limit 1`,
      [fixtureNamespace],
    );
    const existingReceipt = existingReceiptResult.rows[0];
    if (!existingReceipt) {
      throw new Error(
        "Expected a fixture receipt for a real primary-key failure.",
      );
    }
    const createIds = [randomUUID(), existingReceipt.id, randomUUID()];
    let createIdCalls = 0;
    const roomService = createNativeRoomService(fixture, {
      createId: () => createIds[createIdCalls++] ?? randomUUID(),
    });
    const before = await readFixtureCounts(connection, fixtureNamespace);
    const headBefore = await readHistoryHead(
      connection,
      fixtureNamespace,
      roomScope.room_id,
    );
    expect(headBefore).toBeNull();
    const messageId = randomUUID();
    await expect(
      roomService.sendMessage(fixture.maya.id, fixture.caseId, {
        text: "@Emorapy, force the receipt constraint after native admission.",
        clientMessageId: messageId,
        expectedRoomVersion: fixture.generated.result.roomVersion,
        facilitatorRequested: true,
        requestKind: "direct_conversation",
        idempotencyKey: `shared-rollback-${suffix}`,
      }),
    ).rejects.toMatchObject({ code: "duplicate_mismatch" });
    expect(createIdCalls).toBe(2);
    expect(await readFixtureCounts(connection, fixtureNamespace)).toEqual(
      before,
    );
    expect(
      await readHistoryHead(connection, fixtureNamespace, roomScope.room_id),
    ).toBeNull();
    expect(
      (
        await connection.pool.query(
          `select id from room_messages
           where fixture_namespace = $1 and case_id = $2 and id = $3`,
          [fixtureNamespace, fixture.caseId, messageId],
        )
      ).rows,
    ).toHaveLength(0);
    expect(
      (
        await connection.pool.query(
          `select id from ai_interventions
           where fixture_namespace = $1 and case_id = $2
             and direct_mention_message_id = $3`,
          [fixtureNamespace, fixture.caseId, messageId],
        )
      ).rows,
    ).toHaveLength(0);
    expect(
      (
        await connection.pool.query(
          `select operation_id from shared_runtime_operations
           where fixture_namespace = $1 and case_id = $2
             and source_message_id = $3`,
          [fixtureNamespace, fixture.caseId, messageId],
        )
      ).rows,
    ).toHaveLength(0);
  }, 120_000);

  it("keeps native pending out of the legacy executor on both idempotency keys", async () => {
    const { fixture, fixtureNamespace, suffix } =
      await createHarness("executor");
    const roomService = createNativeRoomService(fixture);
    const messageId = randomUUID();
    const sent = await roomService.sendMessage(
      fixture.maya.id,
      fixture.caseId,
      {
        text: "@Emorapy, this native request is not owned by the legacy executor.",
        clientMessageId: messageId,
        expectedRoomVersion: fixture.generated.result.roomVersion,
        facilitatorRequested: true,
        requestKind: "direct_conversation",
        idempotencyKey: `shared-executor-${suffix}`,
      },
    );
    const before = await readFixtureCounts(connection, fixtureNamespace);
    let providerInvocations = 0;
    const fake = createFakeModelAdapter({ fixture: "success" });
    const adapter: ModelAdapter = {
      invoke: async (request, signal, options) => {
        providerInvocations += 1;
        return fake.invoke(request, signal, options);
      },
    };
    const legacyExecutor = createSharedInterventionService({
      database: connection.database,
      fixtureNamespace,
      now: () => now,
      modelAdapterFactory: () => adapter,
    });
    const requestBase = {
      directMentionMessageId: messageId,
      expectedRoomVersion: sent.room.roomVersion,
      expectedCharterVersion: sent.room.charter.version,
    };
    await expect(
      legacyExecutor.request(fixture.maya.id, fixture.caseId, {
        ...requestBase,
        idempotencyKey: `intent_${messageId}`,
      }),
    ).rejects.toMatchObject({
      code: "model_unavailable",
      currentState: "shared_runtime_not_connected",
    });
    await expect(
      legacyExecutor.request(fixture.maya.id, fixture.caseId, {
        ...requestBase,
        idempotencyKey: `shared-legacy-retry-${suffix}`,
      }),
    ).rejects.toMatchObject({
      code: "model_unavailable",
      currentState: "shared_runtime_not_connected",
    });
    expect(providerInvocations).toBe(0);
    expect(await readFixtureCounts(connection, fixtureNamespace)).toEqual(
      before,
    );
    const nativeState = await connection.pool.query<{
      execution_kind: string;
      status: string;
      manifest_id: string | null;
      started_at: string | null;
    }>(
      `select execution_kind::text, status::text, manifest_id::text,
              started_at::text
       from ai_interventions
       where fixture_namespace = $1 and case_id = $2
         and direct_mention_message_id = $3`,
      [fixtureNamespace, fixture.caseId, messageId],
    );
    expect(nativeState.rows).toEqual([
      {
        execution_kind: "conversation_runtime",
        status: "pending",
        manifest_id: null,
        started_at: null,
      },
    ]);
  }, 120_000);

  it("withdraws a native pending Mention without changing its operation identity", async () => {
    const { fixture, fixtureNamespace, suffix } =
      await createHarness("withdraw");
    const roomService = createNativeRoomService(fixture);
    const messageId = randomUUID();
    const sent = await roomService.sendMessage(
      fixture.maya.id,
      fixture.caseId,
      {
        text: "@Emorapy, this synthetic intent will be withdrawn before execution.",
        clientMessageId: messageId,
        expectedRoomVersion: fixture.generated.result.roomVersion,
        facilitatorRequested: true,
        requestKind: "direct_conversation",
        idempotencyKey: `shared-withdraw-${suffix}`,
      },
    );
    const beforeCounts = await readFixtureCounts(connection, fixtureNamespace);
    const unknownMessageId = randomUUID();
    const [mayaStatusBeforeWithdrawal, danielStatusBeforeWithdrawal] =
      await Promise.all([
        roomService.readSharedRuntimeRequestStatusesByRoomId(
          fixture.maya.id,
          sent.room.roomId,
          [messageId, unknownMessageId],
        ),
        roomService.readSharedRuntimeRequestStatusesByRoomId(
          fixture.daniel.id,
          sent.room.roomId,
          [messageId, unknownMessageId],
        ),
      ]);
    for (const statusRead of [
      mayaStatusBeforeWithdrawal,
      danielStatusBeforeWithdrawal,
    ]) {
      expect(statusRead).toEqual({
        roomId: sent.room.roomId,
        caseId: fixture.caseId,
        roomVersion: sent.room.roomVersion,
        statuses: [{ messageId, messageVersion: 1, status: "pending" }],
      });
    }
    expect(mayaStatusBeforeWithdrawal).toEqual(danielStatusBeforeWithdrawal);
    await expect(
      roomService.readSharedRuntimeRequestStatusesByRoomId(
        randomUUID(),
        mayaStatusBeforeWithdrawal.roomId,
        [messageId],
      ),
    ).rejects.toMatchObject({ code: "not_found" });
    expect(await readFixtureCounts(connection, fixtureNamespace)).toEqual(
      beforeCounts,
    );
    const operationBefore = await connection.pool.query(
      `select operation_id::text, fixture_namespace, room_id::text,
              case_id::text, relationship_id::text, actor_user_id::text,
              source_message_id::text, execution_kind,
              participant_user_ids, trigger_seq::text, trigger_revision::text,
              trigger_eligibility_revision::text, epoch::text,
              history_policy_revision, history_start_sequence::text,
              runtime_revision, policy_revision, operation_key, request_digest,
              created_at::text
       from shared_runtime_operations
       where fixture_namespace = $1 and case_id = $2 and source_message_id = $3`,
      [fixtureNamespace, fixture.caseId, messageId],
    );
    expect(operationBefore.rows).toHaveLength(1);

    const futureUse = createRoomMessageFutureAiUseService({
      database: connection.database,
      fixtureNamespace,
      now: () => now,
    });
    const withdrawn = await futureUse.withdrawFutureUse(
      fixture.maya.id,
      fixture.caseId,
      messageId,
      {
        expectedMessageVersion: 1,
        expectedFutureUseVersion: 1,
        expectedFutureUseState: "eligible",
        expectedCompatibilityRevision: sharedAiSourceTimeCompatibilityRevision,
        idempotencyKey: `shared-withdraw-source-${suffix}`,
      },
    );
    expect(withdrawn.withdrawal).toMatchObject({
      sourceAuthorFutureUseState: "withdrawn",
      invalidatedPendingOperationCount: 1,
    });

    const intervention = await connection.pool.query<{
      execution_kind: string;
      status: string;
      failure_kind: string | null;
      manifest_id: string | null;
      invalidated_at: string | null;
      invalidated_by_operation_id: string | null;
    }>(
      `select execution_kind::text, status::text, failure_kind,
              manifest_id::text, invalidated_at::text,
              invalidated_by_operation_id::text
       from ai_interventions
       where fixture_namespace = $1 and case_id = $2
         and direct_mention_message_id = $3`,
      [fixtureNamespace, fixture.caseId, messageId],
    );
    const operationAfter = await connection.pool.query(
      `select operation_id::text, fixture_namespace, room_id::text,
              case_id::text, relationship_id::text, actor_user_id::text,
              source_message_id::text, execution_kind,
              participant_user_ids, trigger_seq::text, trigger_revision::text,
              trigger_eligibility_revision::text, epoch::text,
              history_policy_revision, history_start_sequence::text,
              runtime_revision, policy_revision, operation_key, request_digest,
              created_at::text
       from shared_runtime_operations
       where fixture_namespace = $1 and case_id = $2 and source_message_id = $3`,
      [fixtureNamespace, fixture.caseId, messageId],
    );
    const [mayaRoomAfterWithdrawal, danielRoomAfterWithdrawal] =
      await Promise.all([
        roomService.getRoom(fixture.maya.id, fixture.caseId),
        roomService.getRoom(fixture.daniel.id, fixture.caseId),
      ]);
    const [mayaStatusAfterWithdrawal, danielStatusAfterWithdrawal] =
      await Promise.all([
        roomService.readSharedRuntimeRequestStatusesByRoomId(
          fixture.maya.id,
          mayaRoomAfterWithdrawal.roomId,
          [messageId, unknownMessageId],
        ),
        roomService.readSharedRuntimeRequestStatusesByRoomId(
          fixture.daniel.id,
          danielRoomAfterWithdrawal.roomId,
          [messageId, unknownMessageId],
        ),
      ]);
    expect(mayaStatusAfterWithdrawal).toEqual({
      roomId: mayaRoomAfterWithdrawal.roomId,
      caseId: fixture.caseId,
      roomVersion: mayaRoomAfterWithdrawal.roomVersion,
      statuses: [{ messageId, messageVersion: 1, status: "withheld" }],
    });
    expect(danielStatusAfterWithdrawal).toEqual({
      roomId: danielRoomAfterWithdrawal.roomId,
      caseId: fixture.caseId,
      roomVersion: danielRoomAfterWithdrawal.roomVersion,
      statuses: [{ messageId, messageVersion: 1, status: "withheld" }],
    });
    const afterCounts = await readFixtureCounts(connection, fixtureNamespace);
    const mayaWithdrawnMessage = mayaRoomAfterWithdrawal.messages.find(
      (candidate) => candidate.id === messageId,
    );
    const danielWithdrawnMessage = danielRoomAfterWithdrawal.messages.find(
      (candidate) => candidate.id === messageId,
    );
    expect(intervention.rows).toEqual([
      {
        execution_kind: "conversation_runtime",
        status: "withheld",
        failure_kind: "context_revoked",
        manifest_id: null,
        invalidated_at: null,
        invalidated_by_operation_id: null,
      },
    ]);
    expect(operationAfter.rows).toEqual(operationBefore.rows);
    for (const projectedMessage of [
      mayaWithdrawnMessage,
      danielWithdrawnMessage,
    ]) {
      expect(projectedMessage).toMatchObject({
        id: messageId,
        facilitatorRequestHandledInBackground: true,
        facilitatorRequestStatus: "withheld",
        facilitatorRequestRecoverable: false,
      });
      expect(projectedMessage).not.toHaveProperty(
        "facilitatorRequestCheckAvailable",
      );
    }
    expect(countDeltas(beforeCounts, afterCounts)).toMatchObject({
      interventions: "0",
      manifests: "0",
      manifestItems: "0",
      sourceTimeReceipts: "0",
      providerExposureAttempts: "0",
      providerRuntimeAttemptEvents: "0",
      operations: "0",
    });
  }, 120_000);

  it("enforces native and legacy manifest shapes plus Shared operation scope and kind foreign keys", async () => {
    const { fixture, fixtureNamespace, suffix } =
      await createHarness("db-guards");
    const nativeRoom = createNativeRoomService(fixture);
    const nativeMessageId = randomUUID();
    await nativeRoom.sendMessage(fixture.maya.id, fixture.caseId, {
      text: "@Emorapy, create the valid native operation used by DB guards.",
      clientMessageId: nativeMessageId,
      expectedRoomVersion: fixture.generated.result.roomVersion,
      facilitatorRequested: true,
      requestKind: "direct_conversation",
      idempotencyKey: `shared-db-guard-native-${suffix}`,
    });
    const legacyRoom = createLegacyHistoryRoomService(fixture);
    const roomBeforeLegacy = await legacyRoom.getRoom(
      fixture.maya.id,
      fixture.caseId,
    );
    const legacyMessageId = randomUUID();
    await legacyRoom.sendMessage(fixture.maya.id, fixture.caseId, {
      text: "@Emorapy, preserve one real legacy identity for compatibility guards.",
      clientMessageId: legacyMessageId,
      expectedRoomVersion: roomBeforeLegacy.roomVersion,
      facilitatorRequested: true,
      requestKind: "direct_conversation",
      idempotencyKey: `shared-db-guard-legacy-${suffix}`,
    });
    const legacyInterventionResult = await connection.pool.query<{
      id: string;
      actor_user_id: string;
      manifest_id: string;
      task_id: string;
      task_version: string;
      prompt_version: string;
      schema_version: string;
      source_time_compatibility_revision: string;
      source_time_selector_revision: string;
      source_time_source_set_digest: string;
      charter_version_id: string;
      charter_version: string;
    }>(
      `select id::text, actor_user_id::text, manifest_id::text,
              task_id::text, task_version, prompt_version, schema_version,
              source_time_compatibility_revision::text,
              source_time_selector_revision, source_time_source_set_digest,
              charter_version_id::text, charter_version::text
       from ai_interventions
       where fixture_namespace = $1 and case_id = $2
         and direct_mention_message_id = $3`,
      [fixtureNamespace, fixture.caseId, legacyMessageId],
    );
    const legacyIntervention = legacyInterventionResult.rows[0];
    if (!legacyIntervention) {
      throw new Error(
        "Expected the real legacy Mention to retain its manifest.",
      );
    }
    const legacyMessageResult = await connection.pool.query<{
      message_sequence: string;
    }>(
      `select message_sequence::text from room_messages
       where fixture_namespace = $1 and case_id = $2 and id = $3`,
      [fixtureNamespace, fixture.caseId, legacyMessageId],
    );
    const legacyMessage = legacyMessageResult.rows[0];
    if (!legacyMessage) throw new Error("Expected the legacy trigger message.");
    const roomScope = await readRoomScope(
      connection,
      fixtureNamespace,
      fixture.caseId,
    );
    const historyHead = await readHistoryHead(
      connection,
      fixtureNamespace,
      roomScope.room_id,
    );
    if (!historyHead) throw new Error("Expected the persisted runtime head.");

    const nativeOperationResult = await connection.pool.query<{
      operation_id: string;
    }>(
      `select operation_id::text from shared_runtime_operations
       where fixture_namespace = $1 and case_id = $2 and source_message_id = $3`,
      [fixtureNamespace, fixture.caseId, nativeMessageId],
    );
    const nativeOperation = nativeOperationResult.rows[0];
    if (!nativeOperation) throw new Error("Expected the native operation row.");
    await expect(
      connection.pool.query(
        `insert into shared_runtime_operations (
           operation_id, fixture_namespace, room_id, case_id, relationship_id,
           actor_user_id, source_message_id, execution_kind,
           participant_user_ids, trigger_seq, trigger_revision,
           trigger_eligibility_revision, epoch, history_policy_revision,
           history_start_sequence, runtime_revision, policy_revision,
           operation_key, request_digest, created_at
         )
         select $1::uuid, fixture_namespace, $2::uuid, case_id, relationship_id,
                actor_user_id, source_message_id, execution_kind,
                participant_user_ids, trigger_seq, trigger_revision,
                trigger_eligibility_revision, epoch, history_policy_revision,
                history_start_sequence, runtime_revision, policy_revision,
                operation_key, request_digest, created_at
         from shared_runtime_operations where operation_id = $3::uuid`,
        [randomUUID(), randomUUID(), nativeOperation.operation_id],
      ),
    ).rejects.toMatchObject({
      code: "23503",
      constraint: "shared_runtime_operations_room_scope_fk",
    });

    const participants = [fixture.daniel.id, fixture.maya.id].sort();
    await expect(
      connection.pool.query(
        `insert into shared_runtime_operations (
           operation_id, fixture_namespace, room_id, case_id, relationship_id,
           actor_user_id, source_message_id, execution_kind,
           participant_user_ids, trigger_seq, trigger_revision,
           trigger_eligibility_revision, epoch, history_policy_revision,
           history_start_sequence, runtime_revision, policy_revision,
           operation_key, request_digest, created_at
         ) values (
           $1::uuid, $2, $3::uuid, $4::uuid, $5::uuid, $6::uuid, $7::uuid,
           'conversation_runtime', $8::jsonb, $9::bigint, 1, 1, 1,
           'ecr_shared_history/1', $10::bigint, 'shared-runtime-synthetic/1',
           'shared-policy-synthetic/1', 'shared_direct_mention:' || $7::uuid::text,
           $11, $12
         )`,
        [
          legacyIntervention.id,
          fixtureNamespace,
          roomScope.room_id,
          fixture.caseId,
          roomScope.relationship_id,
          legacyIntervention.actor_user_id,
          legacyMessageId,
          JSON.stringify(participants),
          legacyMessage.message_sequence,
          historyHead.history_start_sequence,
          "b".repeat(64),
          now,
        ],
      ),
    ).rejects.toMatchObject({
      code: "23503",
      constraint: "shared_runtime_operations_intervention_identity_fk",
    });

    const roomBeforeOrdinary = await nativeRoom.getRoom(
      fixture.maya.id,
      fixture.caseId,
    );
    const invalidShapeMessageId = randomUUID();
    await nativeRoom.sendMessage(fixture.maya.id, fixture.caseId, {
      text: "A saved ordinary human row for database shape constraints.",
      clientMessageId: invalidShapeMessageId,
      expectedRoomVersion: roomBeforeOrdinary.roomVersion,
      idempotencyKey: `shared-db-guard-source-${suffix}`,
    });
    const commonNativeInsert = [
      randomUUID(),
      fixture.caseId,
      fixture.maya.id,
      invalidShapeMessageId,
      `shared-invalid-native-manifest-${suffix}`,
      "c".repeat(64),
      legacyIntervention.charter_version_id,
      legacyIntervention.charter_version,
      legacyIntervention.manifest_id,
      fixtureNamespace,
    ];
    await expect(
      connection.pool.query(
        `insert into ai_interventions (
           id, case_id, actor_user_id, direct_mention_message_id,
           idempotency_key, request_fingerprint, trigger_type,
           charter_version_id, charter_version, manifest_id, execution_kind,
           status, fixture_namespace
         ) values (
           $1::uuid, $2::uuid, $3::uuid, $4::uuid, $5, $6, 'direct_mention',
           $7::uuid, $8::bigint, $9::uuid, 'conversation_runtime', 'pending', $10
         )`,
        commonNativeInsert,
      ),
    ).rejects.toMatchObject({
      code: "23514",
      constraint: "ai_interventions_manifest_shape",
    });

    await expect(
      connection.pool.query(
        `insert into ai_interventions (
           id, case_id, actor_user_id, direct_mention_message_id,
           idempotency_key, request_fingerprint, trigger_type,
           charter_version_id, charter_version, manifest_id, execution_kind,
           task_id, task_version, prompt_version, schema_version,
           source_time_compatibility_revision, source_time_selector_revision,
           source_time_source_set_digest, status, fixture_namespace
         ) values (
           $1::uuid, $2::uuid, $3::uuid, $4::uuid, $5, $6, 'direct_mention',
           $7::uuid, $8::bigint, null, 'single_model', $9::decision_core_task,
           $10, $11, $12, $13::bigint, $14, $15, 'pending', $16
         )`,
        [
          randomUUID(),
          fixture.caseId,
          fixture.maya.id,
          invalidShapeMessageId,
          `shared-invalid-legacy-manifest-${suffix}`,
          "d".repeat(64),
          legacyIntervention.charter_version_id,
          legacyIntervention.charter_version,
          legacyIntervention.task_id,
          legacyIntervention.task_version,
          legacyIntervention.prompt_version,
          legacyIntervention.schema_version,
          legacyIntervention.source_time_compatibility_revision,
          legacyIntervention.source_time_selector_revision,
          legacyIntervention.source_time_source_set_digest,
          fixtureNamespace,
        ],
      ),
    ).rejects.toMatchObject({
      code: "23514",
      constraint: "ai_interventions_manifest_shape",
    });

    await expect(
      connection.pool.query(
        `insert into ai_interventions (
           id, case_id, actor_user_id, direct_mention_message_id,
           idempotency_key, request_fingerprint, trigger_type,
           charter_version_id, charter_version, manifest_id, execution_kind,
           task_id, task_version, prompt_version, schema_version,
           status, fixture_namespace
         ) values (
           $1::uuid, $2::uuid, $3::uuid, $4::uuid, $5, $6, 'direct_mention',
           $7::uuid, $8::bigint, $9::uuid, 'single_model', $10::decision_core_task,
           $11, $12, $13, 'pending', $14
         )`,
        [
          randomUUID(),
          fixture.caseId,
          fixture.maya.id,
          invalidShapeMessageId,
          `shared-missing-legacy-proof-${suffix}`,
          "e".repeat(64),
          legacyIntervention.charter_version_id,
          legacyIntervention.charter_version,
          legacyIntervention.manifest_id,
          legacyIntervention.task_id,
          legacyIntervention.task_version,
          legacyIntervention.prompt_version,
          legacyIntervention.schema_version,
          fixtureNamespace,
        ],
      ),
    ).rejects.toMatchObject({
      code: "P0001",
      message: expect.stringContaining("ctx004a_write_fence"),
    });

    await expect(
      connection.pool.query(
        `insert into ai_interventions (
           id, case_id, actor_user_id, direct_mention_message_id,
           idempotency_key, request_fingerprint, trigger_type,
           charter_version_id, charter_version, execution_kind,
           source_time_selector_revision, status, fixture_namespace
         ) values (
           $1::uuid, $2::uuid, $3::uuid, $4::uuid, $5, $6, 'direct_mention',
           $7::uuid, $8::bigint, 'conversation_runtime', 'legacy-selector',
           'pending', $9
         )`,
        [
          randomUUID(),
          fixture.caseId,
          fixture.maya.id,
          invalidShapeMessageId,
          `shared-mixed-native-proof-${suffix}`,
          "f".repeat(64),
          legacyIntervention.charter_version_id,
          legacyIntervention.charter_version,
          fixtureNamespace,
        ],
      ),
    ).rejects.toMatchObject({
      code: "P0001",
      message: expect.stringContaining("ctx004a_write_fence"),
    });
  }, 120_000);

  it("captures bounded Shared Case Memory dependencies once on the acquired operation", async () => {
    type AcquiredOperation = Readonly<{
      fixtureNamespace: string;
      operationId: string;
    }>;

    async function createAcquiredOperation(
      label: string,
    ): Promise<AcquiredOperation> {
      const { fixture, fixtureNamespace, suffix } = await createHarness(label);
      const roomService = createNativeRoomService(fixture);
      const beforeRoom = await roomService.getRoom(
        fixture.maya.id,
        fixture.caseId,
      );
      const sourceMessageId = randomUUID();
      await roomService.sendMessage(fixture.maya.id, fixture.caseId, {
        text: `@Emorapy, prepare the fictional ${label} Shared operation.`,
        clientMessageId: sourceMessageId,
        expectedRoomVersion: beforeRoom.roomVersion,
        facilitatorRequested: true,
        requestKind: "direct_conversation",
        idempotencyKey: `shared-case-memory-${label}-${suffix}`,
      });

      const operationResult = await connection.pool.query<{
        operation_id: string;
        room_id: string;
      }>(
        `select operation_id::text, room_id::text
         from shared_runtime_operations
         where fixture_namespace = $1 and source_message_id = $2::uuid`,
        [fixtureNamespace, sourceMessageId],
      );
      const operation = operationResult.rows[0];
      if (operationResult.rows.length !== 1 || !operation) {
        throw new Error("Expected one operation from the real Room service.");
      }

      const executionStore = createSharedRuntimeExecutionStore({
        database: connection.database,
        fixtureNamespace,
        leaseDurationMs: 60_000,
      });
      const acquired = await executionStore.acquire({
        principalId: fixture.maya.id,
        roomId: operation.room_id,
        operationId: operation.operation_id,
        workerId: `shared-case-memory-${label}-${suffix}`,
      });
      expect(acquired.status).toBe("acquired");
      if (acquired.status !== "acquired") {
        throw new Error(
          `Expected a real acquired operation, received ${acquired.status}.`,
        );
      }

      return {
        fixtureNamespace,
        operationId: operation.operation_id,
      };
    }

    async function writeDependencies(
      operation: AcquiredOperation,
      state: "preparing" | "effect_pending",
      serializedDependencies: string | null,
    ) {
      const client = await connection.pool.connect();
      try {
        await client.query("begin");
        const result = await client.query(
          `update shared_runtime_operations
           set state = $3,
               shared_case_memory_dependencies = $4::jsonb
           where fixture_namespace = $1 and operation_id = $2::uuid`,
          [
            operation.fixtureNamespace,
            operation.operationId,
            state,
            serializedDependencies,
          ],
        );
        if (result.rowCount !== 1) {
          throw new Error("Expected to update the acquired operation once.");
        }
        await client.query("commit");
      } catch (error) {
        await client.query("rollback");
        throw error;
      } finally {
        client.release();
      }
    }

    async function readDependencies(operation: AcquiredOperation) {
      const result = await connection.pool.query<{
        state: string;
        is_sql_null: boolean;
        json_type: string | null;
        dependencies: unknown;
      }>(
        `select state, shared_case_memory_dependencies is null as is_sql_null,
                jsonb_typeof(shared_case_memory_dependencies) as json_type,
                shared_case_memory_dependencies as dependencies
         from shared_runtime_operations
         where fixture_namespace = $1 and operation_id = $2::uuid`,
        [operation.fixtureNamespace, operation.operationId],
      );
      if (result.rows.length !== 1 || !result.rows[0]) {
        throw new Error("Expected the original Shared operation row.");
      }
      return result.rows[0];
    }

    const untouchedOperation = await createAcquiredOperation("untouched");
    expect(await readDependencies(untouchedOperation)).toMatchObject({
      state: "preparing",
      is_sql_null: true,
      json_type: null,
      dependencies: null,
    });

    const emptyOperation = await createAcquiredOperation("empty");
    await writeDependencies(emptyOperation, "effect_pending", "[]");
    expect(await readDependencies(emptyOperation)).toMatchObject({
      state: "effect_pending",
      is_sql_null: false,
      json_type: "array",
      dependencies: [],
    });
    await writeDependencies(emptyOperation, "effect_pending", "[]");
    await expect(
      writeDependencies(emptyOperation, "effect_pending", null),
    ).rejects.toMatchObject({
      code: "23514",
      constraint: "shared_runtime_operations_case_memory_dependencies_guard",
    });

    const metadataOperation = await createAcquiredOperation("metadata");
    const firstDependency = {
      itemId: "00000000-0000-4000-8000-000000000001",
      itemVersion: 1,
      approvalReceiptId: "10000000-0000-4000-8000-000000000001",
      contentHash: "a".repeat(64),
    };
    const secondDependency = {
      itemId: "00000000-0000-4000-8000-000000000002",
      itemVersion: 2,
      approvalReceiptId: "10000000-0000-4000-8000-000000000002",
      contentHash: "b".repeat(64),
    };
    const validDependencies = [firstDependency];
    const orderedDependencies = [firstDependency, secondDependency];
    const extraFieldDependencies = [
      { ...firstDependency, text: "must not persist" },
    ];
    const reversedDependencies = [...orderedDependencies].reverse();
    const overLimitDependencies = Array.from({ length: 9 }, (_, index) => {
      const suffix = (index + 1).toString(16).padStart(12, "0");
      return {
        itemId: `00000000-0000-4000-8000-${suffix}`,
        itemVersion: index + 1,
        approvalReceiptId: `10000000-0000-4000-8000-${suffix}`,
        contentHash: "c".repeat(64),
      };
    });
    const invalidDependencies = [
      "{}",
      "null",
      JSON.stringify(extraFieldDependencies),
      JSON.stringify(reversedDependencies),
      JSON.stringify(overLimitDependencies),
      JSON.stringify([{ ...firstDependency, itemVersion: 0 }]),
      JSON.stringify([
        {
          ...firstDependency,
          itemVersion: Number.MAX_SAFE_INTEGER + 1,
        },
      ]),
      JSON.stringify([
        { ...firstDependency, itemId: "A0000000-0000-4000-8000-000000000003" },
      ]),
      JSON.stringify([{ ...firstDependency, contentHash: "A".repeat(64) }]),
    ];

    await expect(
      writeDependencies(metadataOperation, "preparing", JSON.stringify([])),
    ).rejects.toMatchObject({
      code: "23514",
      constraint: "shared_runtime_operations_case_memory_dependencies_guard",
    });
    for (const invalid of invalidDependencies) {
      await expect(
        writeDependencies(metadataOperation, "effect_pending", invalid),
      ).rejects.toMatchObject({
        code: "23514",
        constraint: "shared_runtime_operations_case_memory_dependencies_guard",
      });
      expect(await readDependencies(metadataOperation)).toMatchObject({
        state: "preparing",
        is_sql_null: true,
        json_type: null,
        dependencies: null,
      });
    }

    await writeDependencies(
      metadataOperation,
      "effect_pending",
      JSON.stringify(validDependencies),
    );
    expect(await readDependencies(metadataOperation)).toMatchObject({
      state: "effect_pending",
      is_sql_null: false,
      json_type: "array",
      dependencies: validDependencies,
    });
    await writeDependencies(
      metadataOperation,
      "effect_pending",
      JSON.stringify(validDependencies),
    );
    await expect(
      writeDependencies(
        metadataOperation,
        "effect_pending",
        JSON.stringify(orderedDependencies),
      ),
    ).rejects.toMatchObject({
      code: "23514",
      constraint: "shared_runtime_operations_case_memory_dependencies_guard",
    });
    await expect(
      writeDependencies(metadataOperation, "effect_pending", null),
    ).rejects.toMatchObject({
      code: "23514",
      constraint: "shared_runtime_operations_case_memory_dependencies_guard",
    });

    await expect(
      connection.pool.query(
        `insert into shared_runtime_operations (
           operation_id, fixture_namespace, room_id, case_id, relationship_id,
           actor_user_id, source_message_id, execution_kind,
           participant_user_ids, trigger_seq, trigger_revision,
           trigger_eligibility_revision, epoch, history_policy_revision,
           history_start_sequence, runtime_revision, policy_revision,
           operation_key, request_digest, created_at,
           shared_case_memory_dependencies
         )
         select $1::uuid, fixture_namespace, room_id, case_id, relationship_id,
                actor_user_id, source_message_id, execution_kind,
                participant_user_ids, trigger_seq, trigger_revision,
                trigger_eligibility_revision, epoch, history_policy_revision,
                history_start_sequence, runtime_revision, policy_revision,
                operation_key, request_digest, created_at, $3::jsonb
         from shared_runtime_operations
         where fixture_namespace = $2 and operation_id = $4::uuid`,
        [
          randomUUID(),
          metadataOperation.fixtureNamespace,
          JSON.stringify(validDependencies),
          metadataOperation.operationId,
        ],
      ),
    ).rejects.toMatchObject({
      code: "23514",
      constraint: "shared_runtime_operations_case_memory_dependencies_guard",
    });
    expect(await readDependencies(metadataOperation)).toMatchObject({
      state: "effect_pending",
      is_sql_null: false,
      json_type: "array",
      dependencies: validDependencies,
    });
  }, 120_000);
});

async function readFixtureCounts(
  connection: DatabaseConnection,
  fixtureNamespace: string,
) {
  const countResult = await connection.pool.query<{
    messages: string;
    receipts: string;
    events: string;
    interventions: string;
    manifests: string;
    manifest_items: string;
    source_time_receipts: string;
    provider_exposure_attempts: string;
    provider_runtime_attempt_events: string;
  }>(
    `select
       (select count(*)::text from room_messages where fixture_namespace = $1) as messages,
       (select count(*)::text from operation_receipts where fixture_namespace = $1) as receipts,
       (select count(*)::text from room_domain_events where fixture_namespace = $1) as events,
       (select count(*)::text from ai_interventions where fixture_namespace = $1) as interventions,
       (select count(*)::text from decision_core_manifests where fixture_namespace = $1) as manifests,
       (select count(*)::text
          from decision_core_manifest_items as item
          join decision_core_manifests as manifest on manifest.id = item.manifest_id
          where manifest.fixture_namespace = $1) as manifest_items,
       (select count(*)::text from shared_ai_source_time_receipts where fixture_namespace = $1) as source_time_receipts,
       (select count(*)::text from provider_exposure_attempts where fixture_namespace = $1) as provider_exposure_attempts,
       (select count(*)::text from provider_runtime_attempt_events where fixture_namespace = $1) as provider_runtime_attempt_events`,
    [fixtureNamespace],
  );
  const row = countResult.rows[0];
  if (!row) throw new Error("Expected a Shared admission count row.");
  const operationRelation = await connection.pool.query<{
    relation_name: string | null;
  }>(
    "select to_regclass('public.shared_runtime_operations')::text as relation_name",
  );
  const operationsTableExists = Boolean(
    operationRelation.rows[0]?.relation_name,
  );
  let operations = "0";
  if (operationsTableExists) {
    const operationCountResult = await connection.pool.query<{
      count: string;
    }>(
      `select count(*)::text as count
       from shared_runtime_operations where fixture_namespace = $1`,
      [fixtureNamespace],
    );
    const operationCount = operationCountResult.rows[0];
    operations = operationCount?.count ?? "0";
  }
  return {
    messages: row.messages,
    receipts: row.receipts,
    events: row.events,
    interventions: row.interventions,
    manifests: row.manifests,
    manifestItems: row.manifest_items,
    sourceTimeReceipts: row.source_time_receipts,
    providerExposureAttempts: row.provider_exposure_attempts,
    providerRuntimeAttemptEvents: row.provider_runtime_attempt_events,
    operations,
  };
}

function countDeltas(
  before: Awaited<ReturnType<typeof readFixtureCounts>>,
  after: Awaited<ReturnType<typeof readFixtureCounts>>,
) {
  return Object.fromEntries(
    Object.keys(before).map((key) => {
      const count = key as keyof typeof before;
      return [count, String(BigInt(after[count]) - BigInt(before[count]))];
    }),
  );
}

async function readRoomScope(
  connection: DatabaseConnection,
  fixtureNamespace: string,
  caseId: string,
) {
  const roomResult = await connection.pool.query<{
    room_id: string;
    relationship_id: string;
    message_sequence: string;
  }>(
    `select id::text as room_id, relationship_id::text,
            message_sequence::text
     from relationship_rooms
     where fixture_namespace = $1 and case_id = $2`,
    [fixtureNamespace, caseId],
  );
  const row = roomResult.rows[0];
  if (!row) throw new Error("Expected the exact relationship Room row.");
  return row;
}

async function readHistoryHead(
  connection: DatabaseConnection,
  fixtureNamespace: string,
  roomId: string,
) {
  const relation = await connection.pool.query<{
    relation_name: string | null;
  }>(
    "select to_regclass('public.shared_runtime_room_heads')::text as relation_name",
  );
  if (!relation.rows[0]?.relation_name) return null;
  const headResult = await connection.pool.query<{
    history_policy_revision: string;
    history_start_sequence: string;
    continuity_epoch: string;
    fence: string;
  }>(
    `select history_policy_revision, history_start_sequence::text,
            continuity_epoch::text, fence::text
     from shared_runtime_room_heads
     where fixture_namespace = $1 and room_id = $2`,
    [fixtureNamespace, roomId],
  );
  const head = headResult.rows[0];
  return head ?? null;
}
