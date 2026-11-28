import { createHash, randomUUID } from "node:crypto";

import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { buildConversationResponseRequest } from "@/server/ai/conversation-runtime/openai-wire";
import {
  createInitialConversationRequestPreview,
  type ProviderRequestPreview,
} from "@/server/ai/conversation-runtime/openai-conversation-replay";
import { freezeConversationRuntimeProviderProfile } from "@/server/ai/conversation-runtime/provider-request-binding";
import type { ConversationRuntimeOperationRegistrationInput } from "@/server/ai/conversation-runtime/contracts/operation-registration";
import { personalWireInput } from "../fixtures/conversation-runtime/wire";
import {
  createHardenedOpenAIResponsesRawBoundary,
  hardenedOpenAISDKVersion,
} from "@/server/ai/openai/hardened-openai-responses-boundary";
import { parseTestDatabaseEnvironment } from "@/server/config/database-environment";
import {
  createDatabaseConnection,
  type DatabaseConnection,
} from "@/server/data/database";
import { createRoomMessageFutureAiUseService } from "@/server/domain/room/room-message-future-ai-use-service";
import { createSharedRuntimeExecutionStore } from "@/server/domain/room/shared-runtime-execution-store";
import { sharedRuntimeProviderScopeKeyDigest } from "@/server/domain/room/shared-runtime-provider-scope";
import { createRoomService } from "@/server/domain/room/room-service";
import type { RelationshipAuthorityTransaction } from "@/server/domain/relationship/relationship-authority-lock";
import { sharedAiSourceTimeCompatibilityRevision } from "@/server/config/shared-ai-source-time-environment";
import { createConversationRuntimeOperationService } from "@/server/runtime/conversation-runtime-operation-service";
import type { ConversationRuntimeExecutionReconcileOperationInput } from "@/server/runtime/conversation-runtime-execution-port";
import { createActiveRoomHarness } from "./support/active-room-harness";

const now = new Date("2026-11-11T06:45:00.000Z");

describe("Shared runtime execution store", () => {
  const environment = parseTestDatabaseEnvironment(process.env);
  let connection: DatabaseConnection;

  beforeAll(() => {
    connection = createDatabaseConnection(environment);
  });

  afterAll(async () => {
    if (connection) await connection.close();
  });

  async function createExecutionFixture(label: string) {
    const suffix = randomUUID();
    const fixtureNamespace = `${environment.DEMO_FIXTURE_NAMESPACE}-shared-execution-${label}-${suffix}`;
    const fixture = await createActiveRoomHarness({
      connection,
      fixtureNamespace,
      now,
      keyPrefix: `shared-execution-${label}-${suffix}`,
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
    const store = createSharedRuntimeExecutionStore({
      database: connection.database,
      fixtureNamespace,
      leaseDurationMs: 30_000,
    });
    return { fixture, fixtureNamespace, roomService, store, suffix };
  }

  async function sendNativeIntent(
    context: Awaited<ReturnType<typeof createExecutionFixture>>,
    actor: Readonly<{ id: string }>,
    label: string,
  ) {
    const currentRoom = await context.roomService.getRoom(
      actor.id,
      context.fixture.caseId,
    );
    const sourceMessageId = randomUUID();
    const sent = await context.roomService.sendMessage(
      actor.id,
      context.fixture.caseId,
      {
        text: `@Emorapy, consider this fictional ${label} Room request.`,
        clientMessageId: sourceMessageId,
        expectedRoomVersion: currentRoom.roomVersion,
        facilitatorRequested: true,
        requestKind: "direct_conversation",
        idempotencyKey: `shared-execution-${context.suffix}-${label}`,
      },
    );
    const operation = await connection.pool.query<{
      operation_id: string;
      room_id: string;
      trigger_seq: string;
      operation_key: string;
      request_digest: string;
      runtime_revision: string;
      policy_revision: string;
      epoch: string;
    }>(
      `select operation_id::text, room_id::text, trigger_seq::text,
              operation_key, request_digest, runtime_revision,
              policy_revision, epoch::text
       from shared_runtime_operations
       where fixture_namespace = $1 and source_message_id = $2`,
      [context.fixtureNamespace, sourceMessageId],
    );
    const row = operation.rows[0];
    if (!row || operation.rows.length !== 1) {
      throw new Error("Expected one persisted native Room intent.");
    }
    return {
      operationId: row.operation_id,
      roomId: row.room_id,
      sourceMessageId,
      triggerSeq: row.trigger_seq,
      operationKey: row.operation_key,
      requestDigest: row.request_digest,
      runtimeRevision: row.runtime_revision,
      policyRevision: row.policy_revision,
      epoch: row.epoch,
      roomVersion: sent.room.roomVersion,
    };
  }

  function digest(value: string): string {
    return createHash("sha256").update(value).digest("hex");
  }

  async function registerSyntheticNativeFirstNode(
    context: Awaited<ReturnType<typeof createExecutionFixture>>,
    intent: Awaited<ReturnType<typeof sendNativeIntent>>,
    options: Readonly<{
      scopeKeyDigest?: string;
      runtimeRevision?: string;
    }> = {},
  ) {
    const wire = personalWireInput();
    const fetch = vi.fn<typeof globalThis.fetch>();
    const boundary = createHardenedOpenAIResponsesRawBoundary({
      environment: {},
      profile: {
        credentialProfileKey: "openai_primary_v1",
        apiKey: "synthetic-shared-zero-b1-registration-key",
        organization: null,
        project: null,
        timeoutMs: 5_000,
      },
      fetch,
    });
    const providerProfile = freezeConversationRuntimeProviderProfile({
      schemaVersion: "ecr_provider_profile/1",
      credentialProfileKey: boundary.credentialProfileKey,
      projectKeyDigest: boundary.projectKeyDigest,
      sdkVersion: hardenedOpenAISDKVersion,
      boundaryVersion: "hardened_openai_responses_raw_boundary.v1",
      modelProfile: wire.profile,
      allowedReturnedModels: [wire.profile.requestedModel],
      costPolicyRef: {
        revision: "synthetic-shared-zero-b1-cost-policy-v1",
        digest: digest(`cost-policy:${intent.operationId}`),
      },
    });
    const preview: ProviderRequestPreview =
      createInitialConversationRequestPreview(
        buildConversationResponseRequest(wire),
      );
    const registration: ConversationRuntimeOperationRegistrationInput = {
      operationId: intent.operationId,
      scopeKeyDigest:
        options.scopeKeyDigest ??
        sharedRuntimeProviderScopeKeyDigest({
          fixtureNamespace: context.fixtureNamespace,
          roomId: intent.roomId,
          epoch: intent.epoch,
        }),
      runtimeRevision: options.runtimeRevision ?? intent.runtimeRevision,
      authorization: {
        state: "authorized",
        revision: 1,
        decisionDigest: digest(`authorization:${intent.operationId}`),
      },
      runPolicy: {
        schemaVersion: "ecr_runtime_run_policy/1",
        revision: "synthetic-shared-zero-b1-run-policy-v1",
        maxProviderAttempts: 1,
        deadlineAt: new Date(Date.now() + 5 * 60_000).toISOString(),
        approvedProfileDigests: [providerProfile.digest],
      },
      reservation: {
        inputTokens: 5_000,
        outputTokens: 1_000,
        nanoUsd: 100_000,
      },
      firstNode: {
        logicalNodeKey: `shared-zero-b1-${intent.operationId}`,
        snapshotId: wire.snapshot.snapshotId,
        purpose: "reply",
        profile: providerProfile,
        requestKind: "conversation",
        preview,
        boundary,
        worstCase: {
          inputTokens: 500,
          outputTokens: wire.profile.maxOutputTokens,
          nanoUsd: 50_000,
        },
      },
    };
    const registered = await createConversationRuntimeOperationService({
      database: connection.database,
      fixtureNamespace: context.fixtureNamespace,
    }).register(registration);
    if (registered.status !== "registered") {
      throw new Error(
        `Expected native registration, got ${registered.status}.`,
      );
    }
    return { fetch, receipt: registered.receipt };
  }

  async function readNativeRegistrationSnapshot(
    fixtureNamespace: string,
    operationId: string,
  ) {
    const graphRows = await connection.pool.query(
      `select graph.graph_id::text, graph.scope_key_digest,
              graph.authorization_state, graph.authorization_revision::text
       from provider_operation_graphs graph
       where graph.fixture_namespace = $1 and graph.operation_id = $2::uuid`,
      [fixtureNamespace, operationId],
    );
    const nodeRows = await connection.pool.query(
      `select node.node_id::text, node.logical_node_key, node.endpoint_class,
              node.purpose, node.projection_hash, node.predecessor_node_id::text,
              binding.ordinal::text, binding.snapshot_id, binding.purpose as bound_purpose
       from provider_operation_nodes node
       join provider_operation_graphs graph
         on graph.fixture_namespace = node.fixture_namespace
         and graph.graph_id = node.graph_id
       left join provider_runtime_node_bindings binding
         on binding.fixture_namespace = node.fixture_namespace
         and binding.graph_id = node.graph_id
         and binding.node_id = node.node_id
       where graph.fixture_namespace = $1 and graph.operation_id = $2::uuid
       order by node.logical_node_key`,
      [fixtureNamespace, operationId],
    );
    const reservations = await connection.pool.query(
      `select reservation.reservation_id::text, reservation.state,
              reservation.revision::text, reservation.reserved_input_tokens::text,
              reservation.reserved_output_tokens::text, reservation.reserved_nano_usd::text,
              reservation.committed_input_tokens::text, reservation.committed_output_tokens::text,
              reservation.committed_nano_usd::text
       from provider_budget_reservations reservation
       join provider_operation_graphs graph
         on graph.fixture_namespace = reservation.fixture_namespace
         and graph.graph_id = reservation.graph_id
       where graph.fixture_namespace = $1 and graph.operation_id = $2::uuid`,
      [fixtureNamespace, operationId],
    );
    const attempts = await connection.pool.query(
      `select attempt.attempt_id::text, attempt.node_id::text,
              attempt.provider_outcome, attempt.validation_outcome,
              attempt.publication_outcome, attempt.dispatched_at::text
       from provider_exposure_attempts attempt
       join provider_operation_graphs graph
         on graph.fixture_namespace = attempt.fixture_namespace
         and graph.graph_id = attempt.graph_id
       where graph.fixture_namespace = $1 and graph.operation_id = $2::uuid
       order by attempt.dispatched_at, attempt.attempt_id`,
      [fixtureNamespace, operationId],
    );
    return {
      graphs: graphRows.rows,
      nodes: nodeRows.rows,
      reservations: reservations.rows,
      attempts: attempts.rows,
    };
  }

  async function readRoomHeadFence(fixtureNamespace: string, roomId: string) {
    const result = await connection.pool.query<{ fence: string }>(
      `select fence::text from shared_runtime_room_heads
       where fixture_namespace = $1 and room_id = $2::uuid`,
      [fixtureNamespace, roomId],
    );
    return result.rows[0]?.fence ?? null;
  }

  async function readInterventionSnapshot(
    fixtureNamespace: string,
    operationId: string,
  ) {
    const result = await connection.pool.query<{
      status: string;
      failure_kind: string | null;
      output_is_null: boolean;
      manifest_id: string | null;
      display_message_id: string | null;
      completed_at: string | null;
    }>(
      `select status, failure_kind, output is null as output_is_null,
              manifest_id::text, display_message_id::text, completed_at::text
       from ai_interventions
       where fixture_namespace = $1 and id = $2::uuid`,
      [fixtureNamespace, operationId],
    );
    return result.rows[0] ?? null;
  }

  function prepareInput(
    intent: Awaited<ReturnType<typeof sendNativeIntent>>,
    actorId: string,
  ) {
    return {
      actorId,
      threadId: intent.roomId,
      operationId: intent.operationId,
      operationKey: intent.operationKey,
      requestDigest: intent.requestDigest,
      runtimeRevision: intent.runtimeRevision,
      policyRevision: intent.policyRevision,
      expectedEpoch: Number(intent.epoch),
    };
  }

  async function readOperationSnapshot(
    fixtureNamespace: string,
    operationId: string,
  ) {
    const result = await connection.pool.query<{
      state: string;
      fence: string | null;
      worker_id: string | null;
      lease_expires_at: string | null;
      claimed_run_started_at: string | null;
      read_through_seq: string | null;
      membership_revision: string | null;
      eligibility_revision: string | null;
      execution_authority_digest: string | null;
    }>(
      `select state, fence::text, worker_id, lease_expires_at::text,
              claimed_run_started_at::text, read_through_seq::text,
              membership_revision::text, eligibility_revision::text,
              execution_authority_digest
       from shared_runtime_operations
       where fixture_namespace = $1 and operation_id = $2::uuid`,
      [fixtureNamespace, operationId],
    );
    return result.rows[0] ?? null;
  }

  async function readIntentCounts(fixtureNamespace: string) {
    const result = await connection.pool.query<{
      operation_count: string;
      intervention_count: string;
    }>(
      `select
         (select count(*)::text from shared_runtime_operations where fixture_namespace = $1) as operation_count,
         (select count(*)::text from ai_interventions where fixture_namespace = $1 and execution_kind = 'conversation_runtime') as intervention_count`,
      [fixtureNamespace],
    );
    return result.rows[0] ?? null;
  }

  async function withdrawIntent(
    context: Awaited<ReturnType<typeof createExecutionFixture>>,
    sourceMessageId: string,
    actorId = context.fixture.maya.id,
    withdrawalAt = now,
  ) {
    const futureUse = createRoomMessageFutureAiUseService({
      database: connection.database,
      fixtureNamespace: context.fixtureNamespace,
      now: () => withdrawalAt,
    });
    return futureUse.withdrawFutureUse(
      actorId,
      context.fixture.caseId,
      sourceMessageId,
      {
        expectedMessageVersion: 1,
        expectedFutureUseVersion: 1,
        expectedFutureUseState: "eligible",
        expectedCompatibilityRevision: sharedAiSourceTimeCompatibilityRevision,
        idempotencyKey: `shared-execution-withdraw-${randomUUID()}`,
      },
    );
  }

  async function readDatabaseNow(): Promise<Date> {
    const result = await connection.pool.query<{ now: string }>(
      "select clock_timestamp()::text as now",
    );
    const value = result.rows[0]?.now;
    const parsed = value ? new Date(value) : null;
    if (!parsed || !Number.isFinite(parsed.getTime())) {
      throw new Error("Expected a valid isolated database clock value.");
    }
    return parsed;
  }

  async function createCrossAuthorRecoveryFixture(label: string) {
    const context = await createExecutionFixture(label);
    const predecessor = await sendNativeIntent(
      context,
      context.fixture.maya,
      `${label}-predecessor`,
    );
    const predecessorWorker = `shared-${label}-maya-${context.suffix}`;
    const predecessorClaim = await context.store.acquire({
      principalId: context.fixture.maya.id,
      roomId: predecessor.roomId,
      operationId: predecessor.operationId,
      workerId: predecessorWorker,
    });
    if (predecessorClaim.status !== "acquired") {
      throw new Error(
        `Expected Maya predecessor claim, received ${predecessorClaim.status}.`,
      );
    }
    const nativeRegistration = await registerSyntheticNativeFirstNode(
      context,
      predecessor,
    );
    expect(nativeRegistration.fetch).not.toHaveBeenCalled();

    const requester = await sendNativeIntent(
      context,
      context.fixture.daniel,
      `${label}-requester`,
    );
    const requesterWorker = `shared-${label}-daniel-${context.suffix}`;
    const requesterAcquire = await context.store.acquire({
      principalId: context.fixture.daniel.id,
      roomId: requester.roomId,
      operationId: requester.operationId,
      workerId: requesterWorker,
    });
    if (
      requesterAcquire.status !== "queued" ||
      requesterAcquire.blockingOperationId !== predecessor.operationId
    ) {
      throw new Error(
        `Expected Daniel to queue behind Maya, received ${requesterAcquire.status}.`,
      );
    }
    return {
      context,
      predecessor,
      predecessorWorker,
      predecessorClaim,
      nativeRegistration,
      requester,
      requesterWorker,
    };
  }

  async function reconcileUsing(
    store: unknown,
    input: ConversationRuntimeExecutionReconcileOperationInput,
  ) {
    if (typeof store !== "object" || store === null) {
      throw new Error("Expected Shared execution store object.");
    }
    const reconcileOperation = Reflect.get(store, "reconcileOperation");
    if (typeof reconcileOperation !== "function") {
      throw new Error("Expected Shared execution reconciliation method.");
    }
    return Reflect.apply(reconcileOperation, store, [input]);
  }

  it("prepares the existing native Room intent without acquiring or creating another operation", async () => {
    const context = await createExecutionFixture("prepare-existing");
    const intent = await sendNativeIntent(
      context,
      context.fixture.maya,
      "prepare-existing",
    );
    const before = await readOperationSnapshot(
      context.fixtureNamespace,
      intent.operationId,
    );
    const countsBefore = await readIntentCounts(context.fixtureNamespace);
    const expectedReceipt = {
      operationId: intent.operationId,
      fixtureNamespace: context.fixtureNamespace,
      actorId: context.fixture.maya.id,
      threadId: intent.roomId,
      sourceMessageId: intent.sourceMessageId,
      operationKey: intent.operationKey,
      requestDigest: intent.requestDigest,
      runtimeRevision: intent.runtimeRevision,
      policyRevision: intent.policyRevision,
      epoch: intent.epoch,
      triggerSeq: intent.triggerSeq,
    };
    const input = prepareInput(intent, context.fixture.maya.id);

    const first = await context.store.prepareOperation(input);
    expect(first).toEqual({ status: "replayed", receipt: expectedReceipt });
    const second = await context.store.prepareOperation(input);
    expect(second).toEqual(first);
    expect(
      await readOperationSnapshot(context.fixtureNamespace, intent.operationId),
    ).toEqual(before);
    expect(await readIntentCounts(context.fixtureNamespace)).toEqual(
      countsBefore,
    );
    expect(before).toMatchObject({
      state: "queued",
      fence: null,
      worker_id: null,
      lease_expires_at: null,
      claimed_run_started_at: null,
      read_through_seq: null,
      membership_revision: null,
      eligibility_revision: null,
      execution_authority_digest: null,
    });
  });

  it("rejects immutable intent conflicts without creating or mutating operations", async () => {
    const context = await createExecutionFixture("prepare-conflicts");
    const first = await sendNativeIntent(
      context,
      context.fixture.maya,
      "prepare-conflicts-first",
    );
    const second = await sendNativeIntent(
      context,
      context.fixture.daniel,
      "prepare-conflicts-second",
    );
    const firstInput = prepareInput(first, context.fixture.maya.id);
    const snapshotsBefore = await Promise.all([
      readOperationSnapshot(context.fixtureNamespace, first.operationId),
      readOperationSnapshot(context.fixtureNamespace, second.operationId),
    ]);
    const countsBefore = await readIntentCounts(context.fixtureNamespace);
    const differentDigest = `${first.requestDigest[0] === "a" ? "b" : "a"}${first.requestDigest.slice(1)}`;
    const conflictingInputs = [
      { ...firstInput, operationKey: `${first.operationKey}-mismatch` },
      { ...firstInput, operationId: randomUUID() },
      { ...firstInput, operationKey: second.operationKey },
      { ...firstInput, requestDigest: differentDigest },
      { ...firstInput, runtimeRevision: `${first.runtimeRevision}-other` },
      { ...firstInput, policyRevision: `${first.policyRevision}-other` },
      { ...firstInput, expectedEpoch: Number(first.epoch) + 1 },
    ];

    expect(
      await context.store.prepareOperation({
        ...firstInput,
        expectedEpoch: 0,
      }),
    ).toEqual({ status: "invalid_input" });
    expect(
      await context.store.prepareOperation({
        ...firstInput,
        operationId: "not-a-uuid",
      }),
    ).toEqual({ status: "invalid_input" });
    for (const input of conflictingInputs) {
      expect(await context.store.prepareOperation(input)).toEqual({
        status: "conflict",
      });
    }
    expect(
      await context.store.prepareOperation({
        ...firstInput,
        operationId: randomUUID(),
        operationKey: `missing-${randomUUID()}`,
      }),
    ).toEqual({ status: "not_admissible" });
    expect(
      await Promise.all([
        readOperationSnapshot(context.fixtureNamespace, first.operationId),
        readOperationSnapshot(context.fixtureNamespace, second.operationId),
      ]),
    ).toEqual(snapshotsBefore);
    expect(await readIntentCounts(context.fixtureNamespace)).toEqual(
      countsBefore,
    );
  });

  it("rejects another participant and a foreign Room when preparing a native intent", async () => {
    const context = await createExecutionFixture("prepare-scope");
    const intent = await sendNativeIntent(
      context,
      context.fixture.maya,
      "prepare-scope",
    );
    const input = prepareInput(intent, context.fixture.maya.id);
    expect(
      await context.store.prepareOperation({
        ...input,
        actorId: context.fixture.daniel.id,
      }),
    ).toEqual({ status: "denied" });
    expect(
      await context.store.prepareOperation({
        ...input,
        actorId: randomUUID(),
      }),
    ).toEqual({ status: "denied" });

    const foreignFixture = await createActiveRoomHarness({
      connection,
      fixtureNamespace: context.fixtureNamespace,
      now,
      keyPrefix: `shared-execution-prepare-foreign-${randomUUID()}`,
      relationshipAlreadyLinked: true,
      principals: [context.fixture.maya, context.fixture.daniel],
    });
    const foreignIntent = await sendNativeIntent(
      {
        ...context,
        fixture: foreignFixture,
        suffix: randomUUID(),
      },
      foreignFixture.maya,
      "prepare-foreign",
    );
    expect(foreignFixture.caseId).not.toBe(context.fixture.caseId);
    expect(foreignIntent.roomId).not.toBe(intent.roomId);
    expect(
      await context.store.prepareOperation({
        ...prepareInput(foreignIntent, context.fixture.maya.id),
        threadId: intent.roomId,
      }),
    ).toEqual({ status: "not_admissible" });
  });

  it("reads an existing intent after source withdrawal without restoring execution authority", async () => {
    const context = await createExecutionFixture("prepare-withdrawn");
    const intent = await sendNativeIntent(
      context,
      context.fixture.maya,
      "prepare-withdrawn",
    );
    const input = prepareInput(intent, context.fixture.maya.id);
    const originalReceipt = await context.store.prepareOperation(input);
    expect(originalReceipt.status).toBe("replayed");

    const withdrawal = await withdrawIntent(context, intent.sourceMessageId);
    expect(withdrawal.withdrawal).toMatchObject({
      sourceAuthorFutureUseState: "withdrawn",
      invalidatedPendingOperationCount: 1,
    });
    expect(
      await context.store.acquire({
        principalId: context.fixture.maya.id,
        roomId: intent.roomId,
        operationId: intent.operationId,
        workerId: `shared-prepare-withdraw-${context.suffix}`,
      }),
    ).toEqual({ status: "authority_changed" });
    expect(
      await context.store.acquire({
        principalId: context.fixture.maya.id,
        roomId: intent.roomId,
        operationId: intent.operationId,
        workerId: `shared-prepare-withdraw-${context.suffix}`,
      }),
    ).toEqual({ status: "terminal" });

    const replayedReceipt = await context.store.prepareOperation(input);
    expect(replayedReceipt).toEqual(originalReceipt);
    expect(
      await readOperationSnapshot(context.fixtureNamespace, intent.operationId),
    ).toMatchObject({ state: "cancelled" });
  });

  it("stops an owned Shared preparation before native registration and unblocks the other author", async () => {
    const context = await createExecutionFixture(
      "stop-zero-b1-unblocks-author",
    );
    const mayaIntent = await sendNativeIntent(
      context,
      context.fixture.maya,
      "stop-zero-b1-maya",
    );
    const danielIntent = await sendNativeIntent(
      context,
      context.fixture.daniel,
      "stop-zero-b1-daniel",
    );
    const workerId = `shared-stop-worker-${context.suffix}`;
    const acquired = await context.store.acquire({
      principalId: context.fixture.maya.id,
      roomId: mayaIntent.roomId,
      operationId: mayaIntent.operationId,
      workerId,
    });
    expect(acquired.status).toBe("acquired");
    if (acquired.status !== "acquired") {
      throw new Error(
        `Expected acquired Shared claim, received ${acquired.status}.`,
      );
    }

    const stopOwnedPreparation = Reflect.get(
      context.store,
      "stopOwnedPreparation",
    );
    expect(stopOwnedPreparation).toBeTypeOf("function");
    if (typeof stopOwnedPreparation !== "function") {
      throw new Error(
        "Expected the Shared execution store to expose owned stop.",
      );
    }
    const stopped = await Reflect.apply(stopOwnedPreparation, context.store, [
      {
        actorId: context.fixture.maya.id,
        turn: acquired.turn,
        workerId,
      },
    ]);
    expect(stopped).toEqual({
      status: "finalized",
      operationId: mayaIntent.operationId,
      failureKind: "runtime_not_dispatched",
    });

    expect(
      await readOperationSnapshot(
        context.fixtureNamespace,
        mayaIntent.operationId,
      ),
    ).toMatchObject({
      state: "failed",
      fence: acquired.turn.authority.fence,
    });
    const advancedHead = await connection.pool.query<{ fence: string }>(
      `select fence::text from shared_runtime_room_heads
       where fixture_namespace = $1 and room_id = $2::uuid`,
      [context.fixtureNamespace, mayaIntent.roomId],
    );
    expect(advancedHead.rows).toEqual([
      {
        fence: (BigInt(acquired.turn.authority.fence) + 1n).toString(),
      },
    ]);
    const intervention = await connection.pool.query<{
      status: string;
      failure_kind: string | null;
      manifest_id: string | null;
      display_message_id: string | null;
      completed_at: string | null;
    }>(
      `select status, failure_kind, manifest_id::text, display_message_id::text,
              completed_at::text
       from ai_interventions
       where fixture_namespace = $1 and id = $2::uuid`,
      [context.fixtureNamespace, mayaIntent.operationId],
    );
    expect(intervention.rows).toEqual([
      {
        status: "withheld",
        failure_kind: "runtime_not_dispatched",
        manifest_id: null,
        display_message_id: null,
        completed_at: expect.any(String),
      },
    ]);
    const nativeGraphCounts = await connection.pool.query<{
      graph_count: string;
      attempt_count: string;
    }>(
      `select
         (select count(*)::text from provider_operation_graphs
          where fixture_namespace = $1 and operation_id = $2::uuid) as graph_count,
         (select count(*)::text from provider_exposure_attempts attempt
          join provider_operation_graphs graph
            on graph.fixture_namespace = attempt.fixture_namespace
            and graph.graph_id = attempt.graph_id
          where graph.fixture_namespace = $1 and graph.operation_id = $2::uuid) as attempt_count`,
      [context.fixtureNamespace, mayaIntent.operationId],
    );
    expect(nativeGraphCounts.rows).toEqual([
      { graph_count: "0", attempt_count: "0" },
    ]);
    const mayaRoom = await context.roomService.getRoom(
      context.fixture.maya.id,
      context.fixture.caseId,
    );
    expect(
      mayaRoom.messages.find(
        (message) => message.id === mayaIntent.sourceMessageId,
      ),
    ).toMatchObject({ facilitatorRequestStatus: "withheld" });

    const danielClaim = await context.store.acquire({
      principalId: context.fixture.daniel.id,
      roomId: danielIntent.roomId,
      operationId: danielIntent.operationId,
      workerId: `shared-stop-daniel-${context.suffix}`,
    });
    expect(danielClaim.status).toBe("acquired");

    const headBeforeReplay = await connection.pool.query<{ fence: string }>(
      `select fence::text from shared_runtime_room_heads
       where fixture_namespace = $1 and room_id = $2::uuid`,
      [context.fixtureNamespace, mayaIntent.roomId],
    );
    const replayed = await Reflect.apply(stopOwnedPreparation, context.store, [
      {
        actorId: context.fixture.maya.id,
        turn: acquired.turn,
        workerId,
      },
    ]);
    expect(replayed).toEqual({
      status: "replayed",
      operationId: mayaIntent.operationId,
      failureKind: "runtime_not_dispatched",
    });
    expect(
      await connection.pool.query<{ fence: string }>(
        `select fence::text from shared_runtime_room_heads
         where fixture_namespace = $1 and room_id = $2::uuid`,
        [context.fixtureNamespace, mayaIntent.roomId],
      ),
    ).toEqual(headBeforeReplay);
  }, 120_000);

  it("recovers an expired Shared predecessor for the exact queued requester", async () => {
    const context = await createExecutionFixture("cross-author-recovery");
    const mayaIntent = await sendNativeIntent(
      context,
      context.fixture.maya,
      "cross-author-recovery-maya",
    );
    const mayaWorker = `shared-recovery-maya-${context.suffix}`;
    const mayaClaim = await context.store.acquire({
      principalId: context.fixture.maya.id,
      roomId: mayaIntent.roomId,
      operationId: mayaIntent.operationId,
      workerId: mayaWorker,
    });
    expect(mayaClaim.status).toBe("acquired");
    if (mayaClaim.status !== "acquired") {
      throw new Error(`Expected Maya claim, received ${mayaClaim.status}.`);
    }
    const nativeRegistration = await registerSyntheticNativeFirstNode(
      context,
      mayaIntent,
    );
    expect(nativeRegistration.fetch).not.toHaveBeenCalled();

    const danielIntent = await sendNativeIntent(
      context,
      context.fixture.daniel,
      "cross-author-recovery-daniel",
    );
    const danielWorker = `shared-recovery-daniel-${context.suffix}`;
    const danielQueued = await context.store.acquire({
      principalId: context.fixture.daniel.id,
      roomId: danielIntent.roomId,
      operationId: danielIntent.operationId,
      workerId: danielWorker,
    });
    expect(danielQueued).toEqual({
      status: "queued",
      blockingOperationId: mayaIntent.operationId,
    });
    const requestingOperationInput = {
      actorId: context.fixture.daniel.id,
      threadId: mayaIntent.roomId,
      operationId: mayaIntent.operationId,
      requestingOperationId: danielIntent.operationId,
    };
    const reconcileOperation = Reflect.get(context.store, "reconcileOperation");
    expect(reconcileOperation).toBeTypeOf("function");
    if (typeof reconcileOperation !== "function") {
      throw new Error(
        "Expected Shared execution store to expose exact-requester reconcile.",
      );
    }

    const targetBeforeLiveCheck = {
      operation: await readOperationSnapshot(
        context.fixtureNamespace,
        mayaIntent.operationId,
      ),
      head: await readRoomHeadFence(
        context.fixtureNamespace,
        mayaIntent.roomId,
      ),
      intervention: await readInterventionSnapshot(
        context.fixtureNamespace,
        mayaIntent.operationId,
      ),
      native: await readNativeRegistrationSnapshot(
        context.fixtureNamespace,
        mayaIntent.operationId,
      ),
    };
    expect(
      await Reflect.apply(reconcileOperation, context.store, [
        requestingOperationInput,
      ]),
    ).toEqual({ status: "not_ready" });
    expect(
      await Reflect.apply(reconcileOperation, context.store, [
        {
          ...requestingOperationInput,
          ownedContinuationStop: {
            workerId: mayaWorker,
            turn: mayaClaim.turn,
          },
        },
      ]),
    ).toEqual({ status: "denied" });
    expect({
      operation: await readOperationSnapshot(
        context.fixtureNamespace,
        mayaIntent.operationId,
      ),
      head: await readRoomHeadFence(
        context.fixtureNamespace,
        mayaIntent.roomId,
      ),
      intervention: await readInterventionSnapshot(
        context.fixtureNamespace,
        mayaIntent.operationId,
      ),
      native: await readNativeRegistrationSnapshot(
        context.fixtureNamespace,
        mayaIntent.operationId,
      ),
    }).toEqual(targetBeforeLiveCheck);

    const expiredLease = await connection.pool.query(
      `update shared_runtime_operations
       set lease_expires_at = clock_timestamp() - interval '1 second'
       where fixture_namespace = $1 and operation_id = $2::uuid
         and state = 'preparing' and worker_id = $3
         and fence = $4::bigint`,
      [
        context.fixtureNamespace,
        mayaIntent.operationId,
        mayaWorker,
        mayaClaim.turn.authority.fence,
      ],
    );
    expect(expiredLease.rowCount).toBe(1);
    const recovered = await Reflect.apply(reconcileOperation, context.store, [
      requestingOperationInput,
    ]);
    expect(recovered).toEqual({
      status: "finalized",
      operationId: mayaIntent.operationId,
      failureKind: "runtime_not_dispatched",
    });
    expect(
      await readOperationSnapshot(
        context.fixtureNamespace,
        mayaIntent.operationId,
      ),
    ).toMatchObject({
      state: "failed",
      fence: mayaClaim.turn.authority.fence,
      worker_id: mayaWorker,
      read_through_seq: mayaClaim.turn.readThroughSeq,
      membership_revision: mayaClaim.turn.authority.membershipRevision,
      eligibility_revision: mayaClaim.turn.authority.eligibilityRevision,
    });
    expect(
      await readRoomHeadFence(context.fixtureNamespace, mayaIntent.roomId),
    ).toBe((BigInt(mayaClaim.turn.authority.fence) + 1n).toString());
    expect(
      await readInterventionSnapshot(
        context.fixtureNamespace,
        mayaIntent.operationId,
      ),
    ).toMatchObject({
      status: "withheld",
      failure_kind: "runtime_not_dispatched",
      completed_at: expect.any(String),
    });
    expect(
      await readNativeRegistrationSnapshot(
        context.fixtureNamespace,
        mayaIntent.operationId,
      ),
    ).toMatchObject({
      graphs: targetBeforeLiveCheck.native.graphs,
      nodes: targetBeforeLiveCheck.native.nodes,
      reservations: targetBeforeLiveCheck.native.reservations,
      attempts: [],
    });

    const headBeforeReplay = await readRoomHeadFence(
      context.fixtureNamespace,
      mayaIntent.roomId,
    );
    expect(
      await Reflect.apply(reconcileOperation, context.store, [
        requestingOperationInput,
      ]),
    ).toEqual({
      status: "replayed",
      operationId: mayaIntent.operationId,
      failureKind: "runtime_not_dispatched",
    });
    expect(
      await readRoomHeadFence(context.fixtureNamespace, mayaIntent.roomId),
    ).toBe(headBeforeReplay);
    expect(
      await Reflect.apply(reconcileOperation, context.store, [
        {
          actorId: context.fixture.maya.id,
          threadId: mayaIntent.roomId,
          operationId: mayaIntent.operationId,
        },
      ]),
    ).toEqual({
      status: "replayed",
      operationId: mayaIntent.operationId,
      failureKind: "runtime_not_dispatched",
    });

    const danielClaim = await context.store.acquire({
      principalId: context.fixture.daniel.id,
      roomId: danielIntent.roomId,
      operationId: danielIntent.operationId,
      workerId: danielWorker,
    });
    expect(danielClaim.status).toBe("acquired");
  }, 120_000);

  it("rejects unbound or foreign Shared predecessor recovery", async () => {
    const setup = await createCrossAuthorRecoveryFixture(
      "recovery-invalid-requester",
    );
    const { context, predecessor, requester } = setup;
    const foreignFixture = await createActiveRoomHarness({
      connection,
      fixtureNamespace: context.fixtureNamespace,
      now,
      keyPrefix: `shared-execution-${context.suffix}-foreign-room`,
      relationshipAlreadyLinked: true,
      principals: [context.fixture.maya, context.fixture.daniel],
    });
    const foreignIntent = await sendNativeIntent(
      { ...context, fixture: foreignFixture },
      foreignFixture.maya,
      "recovery-foreign-room",
    );
    const laterRequester = await sendNativeIntent(
      context,
      context.fixture.daniel,
      "recovery-later-requester",
    );
    const laterRequesterAcquire = await context.store.acquire({
      principalId: context.fixture.daniel.id,
      roomId: laterRequester.roomId,
      operationId: laterRequester.operationId,
      workerId: `shared-later-requester-${context.suffix}`,
    });
    expect(laterRequesterAcquire).toEqual({
      status: "queued",
      blockingOperationId: predecessor.operationId,
    });
    expect(BigInt(requester.triggerSeq)).toBeLessThan(
      BigInt(laterRequester.triggerSeq),
    );
    const before = {
      predecessor: {
        operation: await readOperationSnapshot(
          context.fixtureNamespace,
          predecessor.operationId,
        ),
        intervention: await readInterventionSnapshot(
          context.fixtureNamespace,
          predecessor.operationId,
        ),
        head: await readRoomHeadFence(
          context.fixtureNamespace,
          predecessor.roomId,
        ),
        native: await readNativeRegistrationSnapshot(
          context.fixtureNamespace,
          predecessor.operationId,
        ),
      },
      requester: await readOperationSnapshot(
        context.fixtureNamespace,
        requester.operationId,
      ),
      laterRequester: await readOperationSnapshot(
        context.fixtureNamespace,
        laterRequester.operationId,
      ),
      foreign: {
        operation: await readOperationSnapshot(
          context.fixtureNamespace,
          foreignIntent.operationId,
        ),
        head: await readRoomHeadFence(
          context.fixtureNamespace,
          foreignIntent.roomId,
        ),
      },
    };
    expect(before.requester).toMatchObject({ state: "queued" });
    expect(before.laterRequester).toMatchObject({ state: "queued" });
    expect(BigInt(requester.triggerSeq)).toBeLessThan(
      BigInt(laterRequester.triggerSeq),
    );
    const reconcile = (
      input: ConversationRuntimeExecutionReconcileOperationInput,
    ) => reconcileUsing(context.store, input);

    expect(
      await reconcile({
        actorId: context.fixture.daniel.id,
        threadId: predecessor.roomId,
        operationId: predecessor.operationId,
      }),
    ).toEqual({ status: "denied" });
    expect(
      await reconcile({
        actorId: context.fixture.daniel.id,
        threadId: predecessor.roomId,
        operationId: predecessor.operationId,
        requestingOperationId: randomUUID(),
      }),
    ).toEqual({ status: "denied" });
    expect(
      await reconcile({
        actorId: context.fixture.maya.id,
        threadId: predecessor.roomId,
        operationId: predecessor.operationId,
        requestingOperationId: requester.operationId,
      }),
    ).toEqual({ status: "denied" });
    expect(
      await reconcile({
        actorId: context.fixture.maya.id,
        threadId: predecessor.roomId,
        operationId: predecessor.operationId,
        ownedContinuationStop: {
          workerId: `${setup.predecessorWorker}-wrong`,
          turn: setup.predecessorClaim.turn,
        },
      }),
    ).toEqual({ status: "denied" });
    expect(
      await reconcile({
        actorId: context.fixture.daniel.id,
        threadId: predecessor.roomId,
        operationId: laterRequester.operationId,
        requestingOperationId: requester.operationId,
      }),
    ).toEqual({ status: "denied" });
    expect(
      await reconcile({
        actorId: context.fixture.daniel.id,
        threadId: predecessor.roomId,
        operationId: predecessor.operationId,
        requestingOperationId: "not-a-uuid",
      }),
    ).toEqual({ status: "invalid_input" });
    expect(
      await reconcile({
        actorId: context.fixture.daniel.id,
        threadId: predecessor.roomId,
        operationId: predecessor.operationId,
        requestingOperationId: predecessor.operationId,
      }),
    ).toEqual({ status: "invalid_input" });
    expect(
      await reconcile({
        actorId: context.fixture.daniel.id,
        threadId: predecessor.roomId,
        operationId: predecessor.operationId,
        requestingOperationId: foreignIntent.operationId,
      }),
    ).toEqual({ status: "denied" });
    expect(
      await reconcile({
        actorId: context.fixture.maya.id,
        threadId: predecessor.roomId,
        operationId: foreignIntent.operationId,
      }),
    ).toEqual({ status: "not_found" });
    expect(
      await reconcile({
        actorId: context.fixture.maya.id,
        threadId: foreignIntent.roomId,
        operationId: predecessor.operationId,
      }),
    ).toEqual({ status: "not_found" });

    expect({
      predecessor: {
        operation: await readOperationSnapshot(
          context.fixtureNamespace,
          predecessor.operationId,
        ),
        intervention: await readInterventionSnapshot(
          context.fixtureNamespace,
          predecessor.operationId,
        ),
        head: await readRoomHeadFence(
          context.fixtureNamespace,
          predecessor.roomId,
        ),
        native: await readNativeRegistrationSnapshot(
          context.fixtureNamespace,
          predecessor.operationId,
        ),
      },
      requester: await readOperationSnapshot(
        context.fixtureNamespace,
        requester.operationId,
      ),
      laterRequester: await readOperationSnapshot(
        context.fixtureNamespace,
        laterRequester.operationId,
      ),
      foreign: {
        operation: await readOperationSnapshot(
          context.fixtureNamespace,
          foreignIntent.operationId,
        ),
        head: await readRoomHeadFence(
          context.fixtureNamespace,
          foreignIntent.roomId,
        ),
      },
    }).toEqual(before);
  }, 120_000);

  it("rejects an ineligible queued requester without stopping its predecessor", async () => {
    const setup = await createCrossAuthorRecoveryFixture(
      "recovery-withdrawn-requester",
    );
    const { context, predecessor, requester } = setup;
    const requesterWithdrawal = await withdrawIntent(
      context,
      requester.sourceMessageId,
      context.fixture.daniel.id,
      await readDatabaseNow(),
    );
    expect(requesterWithdrawal.withdrawal).toMatchObject({
      sourceAuthorFutureUseState: "withdrawn",
      invalidatedPendingOperationCount: 1,
    });
    const afterWithdrawal = {
      predecessor: {
        operation: await readOperationSnapshot(
          context.fixtureNamespace,
          predecessor.operationId,
        ),
        intervention: await readInterventionSnapshot(
          context.fixtureNamespace,
          predecessor.operationId,
        ),
        head: await readRoomHeadFence(
          context.fixtureNamespace,
          predecessor.roomId,
        ),
        native: await readNativeRegistrationSnapshot(
          context.fixtureNamespace,
          predecessor.operationId,
        ),
      },
      requester: await readOperationSnapshot(
        context.fixtureNamespace,
        requester.operationId,
      ),
    };
    expect(
      await reconcileUsing(context.store, {
        actorId: context.fixture.daniel.id,
        threadId: predecessor.roomId,
        operationId: predecessor.operationId,
        requestingOperationId: requester.operationId,
      }),
    ).toEqual({ status: "denied" });
    expect({
      predecessor: {
        operation: await readOperationSnapshot(
          context.fixtureNamespace,
          predecessor.operationId,
        ),
        intervention: await readInterventionSnapshot(
          context.fixtureNamespace,
          predecessor.operationId,
        ),
        head: await readRoomHeadFence(
          context.fixtureNamespace,
          predecessor.roomId,
        ),
        native: await readNativeRegistrationSnapshot(
          context.fixtureNamespace,
          predecessor.operationId,
        ),
      },
      requester: await readOperationSnapshot(
        context.fixtureNamespace,
        requester.operationId,
      ),
    }).toEqual(afterWithdrawal);

    expect(
      await context.store.acquire({
        principalId: context.fixture.daniel.id,
        roomId: requester.roomId,
        operationId: requester.operationId,
        workerId: setup.requesterWorker,
      }),
    ).toEqual({ status: "authority_changed" });
    const cancelledRequester = {
      operation: await readOperationSnapshot(
        context.fixtureNamespace,
        requester.operationId,
      ),
      intervention: await readInterventionSnapshot(
        context.fixtureNamespace,
        requester.operationId,
      ),
      native: await readNativeRegistrationSnapshot(
        context.fixtureNamespace,
        requester.operationId,
      ),
    };
    expect(cancelledRequester.operation).toMatchObject({
      state: "cancelled",
      fence: null,
      worker_id: null,
      claimed_run_started_at: null,
      read_through_seq: null,
      membership_revision: null,
      eligibility_revision: null,
      execution_authority_digest: null,
    });
    expect(cancelledRequester.intervention).toMatchObject({
      status: "withheld",
      failure_kind: "context_revoked",
      completed_at: expect.any(String),
    });
    expect(cancelledRequester.native).toEqual({
      graphs: [],
      nodes: [],
      reservations: [],
      attempts: [],
    });
    const requesterCancellationSnapshot = {
      predecessor: {
        operation: await readOperationSnapshot(
          context.fixtureNamespace,
          predecessor.operationId,
        ),
        intervention: await readInterventionSnapshot(
          context.fixtureNamespace,
          predecessor.operationId,
        ),
        head: await readRoomHeadFence(
          context.fixtureNamespace,
          predecessor.roomId,
        ),
        native: await readNativeRegistrationSnapshot(
          context.fixtureNamespace,
          predecessor.operationId,
        ),
      },
    };
    expect(
      await reconcileUsing(context.store, {
        actorId: context.fixture.daniel.id,
        threadId: predecessor.roomId,
        operationId: predecessor.operationId,
        requestingOperationId: requester.operationId,
      }),
    ).toEqual({ status: "denied" });
    expect({
      predecessor: {
        operation: await readOperationSnapshot(
          context.fixtureNamespace,
          predecessor.operationId,
        ),
        intervention: await readInterventionSnapshot(
          context.fixtureNamespace,
          predecessor.operationId,
        ),
        head: await readRoomHeadFence(
          context.fixtureNamespace,
          predecessor.roomId,
        ),
        native: await readNativeRegistrationSnapshot(
          context.fixtureNamespace,
          predecessor.operationId,
        ),
      },
    }).toEqual(requesterCancellationSnapshot);
    expect({
      operation: await readOperationSnapshot(
        context.fixtureNamespace,
        requester.operationId,
      ),
      intervention: await readInterventionSnapshot(
        context.fixtureNamespace,
        requester.operationId,
      ),
      native: await readNativeRegistrationSnapshot(
        context.fixtureNamespace,
        requester.operationId,
      ),
    }).toEqual(cancelledRequester);
  }, 120_000);

  it("preserves revoked Shared predecessor outcomes with and without an execution capture", async () => {
    const captured = await createCrossAuthorRecoveryFixture(
      "recovery-revoked-captured",
    );
    const capturedWithdrawal = await withdrawIntent(
      captured.context,
      captured.predecessor.sourceMessageId,
      captured.context.fixture.maya.id,
      await readDatabaseNow(),
    );
    expect(capturedWithdrawal.withdrawal).toMatchObject({
      sourceAuthorFutureUseState: "withdrawn",
      invalidatedPendingOperationCount: 1,
    });
    const capturedAfterWithdrawal = {
      operation: await readOperationSnapshot(
        captured.context.fixtureNamespace,
        captured.predecessor.operationId,
      ),
      intervention: await readInterventionSnapshot(
        captured.context.fixtureNamespace,
        captured.predecessor.operationId,
      ),
      head: await readRoomHeadFence(
        captured.context.fixtureNamespace,
        captured.predecessor.roomId,
      ),
      native: await readNativeRegistrationSnapshot(
        captured.context.fixtureNamespace,
        captured.predecessor.operationId,
      ),
    };
    const capturedOperationAfterWithdrawal = capturedAfterWithdrawal.operation;
    if (!capturedOperationAfterWithdrawal) {
      throw new Error(
        "Expected captured predecessor operation after withdrawal.",
      );
    }
    expect(capturedOperationAfterWithdrawal).toMatchObject({
      state: "preparing",
      fence: captured.predecessorClaim.turn.authority.fence,
      claimed_run_started_at: expect.any(String),
      read_through_seq: captured.predecessorClaim.turn.readThroughSeq,
    });
    expect(capturedAfterWithdrawal.intervention).toMatchObject({
      status: "withheld",
      failure_kind: "context_revoked",
      completed_at: expect.any(String),
    });
    expect(capturedAfterWithdrawal.native.attempts).toEqual([]);
    const capturedLease = await connection.pool.query<{ live: boolean }>(
      `select lease_expires_at > clock_timestamp() as live
       from shared_runtime_operations
       where fixture_namespace = $1 and operation_id = $2::uuid`,
      [captured.context.fixtureNamespace, captured.predecessor.operationId],
    );
    expect(capturedLease.rows[0]?.live).toBe(true);

    expect(
      await reconcileUsing(captured.context.store, {
        actorId: captured.context.fixture.daniel.id,
        threadId: captured.predecessor.roomId,
        operationId: captured.predecessor.operationId,
        requestingOperationId: captured.requester.operationId,
      }),
    ).toEqual({
      status: "finalized",
      operationId: captured.predecessor.operationId,
      failureKind: "context_revoked",
    });
    const capturedAfterReconcile = {
      operation: await readOperationSnapshot(
        captured.context.fixtureNamespace,
        captured.predecessor.operationId,
      ),
      intervention: await readInterventionSnapshot(
        captured.context.fixtureNamespace,
        captured.predecessor.operationId,
      ),
      head: await readRoomHeadFence(
        captured.context.fixtureNamespace,
        captured.predecessor.roomId,
      ),
      native: await readNativeRegistrationSnapshot(
        captured.context.fixtureNamespace,
        captured.predecessor.operationId,
      ),
    };
    expect(capturedAfterReconcile.operation).toMatchObject({
      state: "cancelled",
      fence: capturedOperationAfterWithdrawal.fence,
      claimed_run_started_at:
        capturedOperationAfterWithdrawal.claimed_run_started_at,
      read_through_seq: capturedOperationAfterWithdrawal.read_through_seq,
      membership_revision: capturedOperationAfterWithdrawal.membership_revision,
      eligibility_revision:
        capturedOperationAfterWithdrawal.eligibility_revision,
      execution_authority_digest:
        capturedOperationAfterWithdrawal.execution_authority_digest,
    });
    expect(capturedAfterReconcile.head).toBe(
      (BigInt(capturedAfterWithdrawal.head ?? "0") + 1n).toString(),
    );
    expect(capturedAfterReconcile.intervention).toEqual(
      capturedAfterWithdrawal.intervention,
    );
    expect(capturedAfterReconcile.native).toEqual(
      capturedAfterWithdrawal.native,
    );
    const headBeforeReplay = capturedAfterReconcile.head;
    expect(
      await reconcileUsing(captured.context.store, {
        actorId: captured.context.fixture.daniel.id,
        threadId: captured.predecessor.roomId,
        operationId: captured.predecessor.operationId,
        requestingOperationId: captured.requester.operationId,
      }),
    ).toEqual({
      status: "replayed",
      operationId: captured.predecessor.operationId,
      failureKind: "context_revoked",
    });
    expect(
      await readRoomHeadFence(
        captured.context.fixtureNamespace,
        captured.predecessor.roomId,
      ),
    ).toBe(headBeforeReplay);
    expect(
      await reconcileUsing(captured.context.store, {
        actorId: captured.context.fixture.maya.id,
        threadId: captured.predecessor.roomId,
        operationId: captured.predecessor.operationId,
      }),
    ).toEqual({
      status: "replayed",
      operationId: captured.predecessor.operationId,
      failureKind: "context_revoked",
    });
    const requesterClaim = await captured.context.store.acquire({
      principalId: captured.context.fixture.daniel.id,
      roomId: captured.requester.roomId,
      operationId: captured.requester.operationId,
      workerId: captured.requesterWorker,
    });
    expect(requesterClaim.status).toBe("acquired");

    const uncaptured = await createExecutionFixture(
      "recovery-revoked-uncaptured",
    );
    const uncapturedPredecessor = await sendNativeIntent(
      uncaptured,
      uncaptured.fixture.maya,
      "recovery-revoked-uncaptured-predecessor",
    );
    const uncapturedRequester = await sendNativeIntent(
      uncaptured,
      uncaptured.fixture.daniel,
      "recovery-revoked-uncaptured-requester",
    );
    const uncapturedRequesterWorker = `shared-revoked-uncaptured-requester-${uncaptured.suffix}`;
    expect(
      await uncaptured.store.acquire({
        principalId: uncaptured.fixture.daniel.id,
        roomId: uncapturedRequester.roomId,
        operationId: uncapturedRequester.operationId,
        workerId: uncapturedRequesterWorker,
      }),
    ).toEqual({
      status: "queued",
      blockingOperationId: uncapturedPredecessor.operationId,
    });
    const uncapturedWithdrawal = await withdrawIntent(
      uncaptured,
      uncapturedPredecessor.sourceMessageId,
      uncaptured.fixture.maya.id,
      await readDatabaseNow(),
    );
    expect(uncapturedWithdrawal.withdrawal).toMatchObject({
      sourceAuthorFutureUseState: "withdrawn",
      invalidatedPendingOperationCount: 1,
    });
    expect(
      await uncaptured.store.acquire({
        principalId: uncaptured.fixture.maya.id,
        roomId: uncapturedPredecessor.roomId,
        operationId: uncapturedPredecessor.operationId,
        workerId: `shared-revoked-uncaptured-predecessor-${uncaptured.suffix}`,
      }),
    ).toEqual({ status: "authority_changed" });
    const uncapturedBeforeReplay = {
      operation: await readOperationSnapshot(
        uncaptured.fixtureNamespace,
        uncapturedPredecessor.operationId,
      ),
      intervention: await readInterventionSnapshot(
        uncaptured.fixtureNamespace,
        uncapturedPredecessor.operationId,
      ),
      head: await readRoomHeadFence(
        uncaptured.fixtureNamespace,
        uncapturedPredecessor.roomId,
      ),
    };
    expect(uncapturedBeforeReplay.operation).toMatchObject({
      state: "cancelled",
      fence: null,
      worker_id: null,
      claimed_run_started_at: null,
      read_through_seq: null,
      membership_revision: null,
      eligibility_revision: null,
      execution_authority_digest: null,
    });
    expect(uncapturedBeforeReplay.intervention).toMatchObject({
      status: "withheld",
      failure_kind: "context_revoked",
      completed_at: expect.any(String),
    });
    expect(
      await reconcileUsing(uncaptured.store, {
        actorId: uncaptured.fixture.daniel.id,
        threadId: uncapturedPredecessor.roomId,
        operationId: uncapturedPredecessor.operationId,
        requestingOperationId: uncapturedRequester.operationId,
      }),
    ).toEqual({
      status: "replayed",
      operationId: uncapturedPredecessor.operationId,
      failureKind: "context_revoked",
    });
    expect({
      operation: await readOperationSnapshot(
        uncaptured.fixtureNamespace,
        uncapturedPredecessor.operationId,
      ),
      intervention: await readInterventionSnapshot(
        uncaptured.fixtureNamespace,
        uncapturedPredecessor.operationId,
      ),
      head: await readRoomHeadFence(
        uncaptured.fixtureNamespace,
        uncapturedPredecessor.roomId,
      ),
    }).toEqual(uncapturedBeforeReplay);
    const uncapturedRequesterClaim = await uncaptured.store.acquire({
      principalId: uncaptured.fixture.daniel.id,
      roomId: uncapturedRequester.roomId,
      operationId: uncapturedRequester.operationId,
      workerId: uncapturedRequesterWorker,
    });
    expect(uncapturedRequesterClaim.status).toBe("acquired");
  }, 120_000);

  it("rolls back cross-author Shared recovery before commit", async () => {
    const setup = await createCrossAuthorRecoveryFixture("recovery-rollback");
    const { context, predecessor, predecessorWorker, requester } = setup;
    const expiredLease = await connection.pool.query(
      `update shared_runtime_operations
       set lease_expires_at = clock_timestamp() - interval '1 second'
       where fixture_namespace = $1 and operation_id = $2::uuid
         and state = 'preparing' and worker_id = $3
         and fence = $4::bigint`,
      [
        context.fixtureNamespace,
        predecessor.operationId,
        predecessorWorker,
        setup.predecessorClaim.turn.authority.fence,
      ],
    );
    expect(expiredLease.rowCount).toBe(1);
    const before = {
      predecessor: {
        operation: await readOperationSnapshot(
          context.fixtureNamespace,
          predecessor.operationId,
        ),
        intervention: await readInterventionSnapshot(
          context.fixtureNamespace,
          predecessor.operationId,
        ),
        head: await readRoomHeadFence(
          context.fixtureNamespace,
          predecessor.roomId,
        ),
        native: await readNativeRegistrationSnapshot(
          context.fixtureNamespace,
          predecessor.operationId,
        ),
      },
      requester: await readOperationSnapshot(
        context.fixtureNamespace,
        requester.operationId,
      ),
    };
    let reachedPostWriteFault = false;
    const rollbackDatabase = new Proxy(connection.database, {
      get(target, property, receiver) {
        if (property !== "transaction") {
          return Reflect.get(target, property, receiver);
        }
        return (
          callback: (
            transaction: RelationshipAuthorityTransaction,
          ) => Promise<unknown>,
        ) =>
          target.transaction(async (transaction) => {
            const result = await callback(transaction);
            if (
              typeof result !== "object" ||
              result === null ||
              !("status" in result) ||
              result.status !== "finalized" ||
              !("failureKind" in result) ||
              result.failureKind !== "runtime_not_dispatched"
            ) {
              throw new Error(
                "cross-author recovery did not finalize before fault",
              );
            }
            const operationAfterWrite = await transaction.execute<{
              state: string;
              fence: string | null;
            }>(sql`
              select state, fence::text as fence
              from shared_runtime_operations
              where fixture_namespace = ${context.fixtureNamespace}
                and operation_id = ${predecessor.operationId}::uuid
            `);
            const headAfterWrite = await transaction.execute<{
              fence: string;
            }>(sql`
              select fence::text as fence
              from shared_runtime_room_heads
              where fixture_namespace = ${context.fixtureNamespace}
                and room_id = ${predecessor.roomId}::uuid
            `);
            const interventionAfterWrite = await transaction.execute<{
              status: string;
              failure_kind: string | null;
              completed_at: string | null;
            }>(sql`
              select status::text as status, failure_kind,
                completed_at::text as completed_at
              from ai_interventions
              where fixture_namespace = ${context.fixtureNamespace}
                and id = ${predecessor.operationId}::uuid
            `);
            if (
              operationAfterWrite.rows[0]?.state !== "failed" ||
              operationAfterWrite.rows[0]?.fence !==
                setup.predecessorClaim.turn.authority.fence ||
              headAfterWrite.rows[0]?.fence !==
                (
                  BigInt(setup.predecessorClaim.turn.authority.fence) + 1n
                ).toString() ||
              interventionAfterWrite.rows[0]?.status !== "withheld" ||
              interventionAfterWrite.rows[0]?.failure_kind !==
                "runtime_not_dispatched" ||
              interventionAfterWrite.rows[0]?.completed_at === null
            ) {
              throw new Error(
                "cross-author recovery writes were not complete before fault",
              );
            }
            reachedPostWriteFault = true;
            throw new Error("synthetic failure before transaction commit");
          });
      },
    });
    const rollbackStore = createSharedRuntimeExecutionStore({
      database: rollbackDatabase,
      fixtureNamespace: context.fixtureNamespace,
      leaseDurationMs: 30_000,
    });
    expect(
      await reconcileUsing(rollbackStore, {
        actorId: context.fixture.daniel.id,
        threadId: predecessor.roomId,
        operationId: predecessor.operationId,
        requestingOperationId: requester.operationId,
      }),
    ).toEqual({ status: "unavailable" });
    expect(reachedPostWriteFault).toBe(true);
    expect({
      predecessor: {
        operation: await readOperationSnapshot(
          context.fixtureNamespace,
          predecessor.operationId,
        ),
        intervention: await readInterventionSnapshot(
          context.fixtureNamespace,
          predecessor.operationId,
        ),
        head: await readRoomHeadFence(
          context.fixtureNamespace,
          predecessor.roomId,
        ),
        native: await readNativeRegistrationSnapshot(
          context.fixtureNamespace,
          predecessor.operationId,
        ),
      },
      requester: await readOperationSnapshot(
        context.fixtureNamespace,
        requester.operationId,
      ),
    }).toEqual(before);
  }, 120_000);

  it("stops a registered Shared first node with no B1 and preserves the native graph", async () => {
    const context = await createExecutionFixture("stop-registered-zero-b1");
    const intent = await sendNativeIntent(
      context,
      context.fixture.maya,
      "stop-registered-zero-b1",
    );
    const workerId = `shared-registered-stop-${context.suffix}`;
    const acquired = await context.store.acquire({
      principalId: context.fixture.maya.id,
      roomId: intent.roomId,
      operationId: intent.operationId,
      workerId,
    });
    expect(acquired.status).toBe("acquired");
    if (acquired.status !== "acquired") {
      throw new Error(`Expected acquired claim, received ${acquired.status}.`);
    }
    const registration = await registerSyntheticNativeFirstNode(
      context,
      intent,
    );
    expect(registration.fetch).not.toHaveBeenCalled();
    const nativeBefore = await readNativeRegistrationSnapshot(
      context.fixtureNamespace,
      intent.operationId,
    );
    expect(nativeBefore.graphs).toHaveLength(1);
    expect(nativeBefore.nodes).toHaveLength(1);
    expect(nativeBefore.reservations).toHaveLength(1);
    expect(nativeBefore.attempts).toEqual([]);

    const stopped = await context.store.stopOwnedPreparation({
      actorId: context.fixture.maya.id,
      turn: acquired.turn,
      workerId,
    });
    expect(stopped).toEqual({
      status: "finalized",
      operationId: intent.operationId,
      failureKind: "runtime_not_dispatched",
    });
    expect(
      await readNativeRegistrationSnapshot(
        context.fixtureNamespace,
        intent.operationId,
      ),
    ).toEqual(nativeBefore);
    expect(
      await readOperationSnapshot(context.fixtureNamespace, intent.operationId),
    ).toMatchObject({ state: "failed", fence: acquired.turn.authority.fence });
    expect(
      await readRoomHeadFence(context.fixtureNamespace, intent.roomId),
    ).toBe((BigInt(acquired.turn.authority.fence) + 1n).toString());
    expect(
      await readInterventionSnapshot(
        context.fixtureNamespace,
        intent.operationId,
      ),
    ).toMatchObject({
      status: "withheld",
      failure_kind: "runtime_not_dispatched",
      output_is_null: true,
      manifest_id: null,
      display_message_id: null,
      completed_at: expect.any(String),
    });
  }, 120_000);

  it("rejects foreign or stale Shared preparation ownership", async () => {
    const context = await createExecutionFixture("stop-stale-owner");
    const intent = await sendNativeIntent(
      context,
      context.fixture.maya,
      "stop-stale-owner",
    );
    const firstWorker = `shared-stale-worker-a-${context.suffix}`;
    const firstClaim = await context.store.acquire({
      principalId: context.fixture.maya.id,
      roomId: intent.roomId,
      operationId: intent.operationId,
      workerId: firstWorker,
    });
    expect(firstClaim.status).toBe("acquired");
    if (firstClaim.status !== "acquired") {
      throw new Error(`Expected first claim, received ${firstClaim.status}.`);
    }

    expect(
      await context.store.stopOwnedPreparation({
        actorId: context.fixture.daniel.id,
        turn: firstClaim.turn,
        workerId: firstWorker,
      }),
    ).toEqual({ status: "denied" });
    expect(
      await context.store.stopOwnedPreparation({
        actorId: context.fixture.maya.id,
        turn: firstClaim.turn,
        workerId: `${firstWorker}-wrong`,
      }),
    ).toEqual({ status: "denied" });

    const expiredLease = await connection.pool.query(
      `update shared_runtime_operations
       set lease_expires_at = clock_timestamp() - interval '1 second'
       where fixture_namespace = $1 and operation_id = $2::uuid
         and state = 'preparing' and worker_id = $3
         and fence = $4::bigint`,
      [
        context.fixtureNamespace,
        intent.operationId,
        firstWorker,
        firstClaim.turn.authority.fence,
      ],
    );
    expect(expiredLease.rowCount).toBe(1);
    const secondWorker = `shared-stale-worker-b-${context.suffix}`;
    const secondClaim = await context.store.acquire({
      principalId: context.fixture.maya.id,
      roomId: intent.roomId,
      operationId: intent.operationId,
      workerId: secondWorker,
    });
    expect(secondClaim.status).toBe("acquired");
    if (secondClaim.status !== "acquired") {
      throw new Error(
        `Expected reclaimed claim, received ${secondClaim.status}.`,
      );
    }
    expect(secondClaim.turn.authority.fence).not.toBe(
      firstClaim.turn.authority.fence,
    );

    const operationBeforeOldStop = await readOperationSnapshot(
      context.fixtureNamespace,
      intent.operationId,
    );
    const headBeforeOldStop = await readRoomHeadFence(
      context.fixtureNamespace,
      intent.roomId,
    );
    expect(
      await context.store.stopOwnedPreparation({
        actorId: context.fixture.maya.id,
        turn: firstClaim.turn,
        workerId: firstWorker,
      }),
    ).toEqual({ status: "denied" });
    expect(
      await readOperationSnapshot(context.fixtureNamespace, intent.operationId),
    ).toEqual(operationBeforeOldStop);
    expect(
      await readRoomHeadFence(context.fixtureNamespace, intent.roomId),
    ).toBe(headBeforeOldStop);
  }, 120_000);

  it("refuses Shared zero-B1 cleanup for an incompatible native graph", async () => {
    const assertUnchanged = async (
      label: string,
      optionsForRegistration: (
        context: Awaited<ReturnType<typeof createExecutionFixture>>,
        intent: Awaited<ReturnType<typeof sendNativeIntent>>,
      ) => Readonly<{ scopeKeyDigest?: string; runtimeRevision?: string }>,
    ) => {
      const context = await createExecutionFixture(
        `stop-incompatible-${label}`,
      );
      const intent = await sendNativeIntent(
        context,
        context.fixture.maya,
        `stop-incompatible-${label}`,
      );
      const workerId = `shared-incompatible-${context.suffix}`;
      const acquired = await context.store.acquire({
        principalId: context.fixture.maya.id,
        roomId: intent.roomId,
        operationId: intent.operationId,
        workerId,
      });
      expect(acquired.status).toBe("acquired");
      if (acquired.status !== "acquired") {
        throw new Error(`Expected claim, received ${acquired.status}.`);
      }
      const registration = await registerSyntheticNativeFirstNode(
        context,
        intent,
        optionsForRegistration(context, intent),
      );
      expect(registration.fetch).not.toHaveBeenCalled();
      const before = {
        operation: await readOperationSnapshot(
          context.fixtureNamespace,
          intent.operationId,
        ),
        head: await readRoomHeadFence(context.fixtureNamespace, intent.roomId),
        intervention: await readInterventionSnapshot(
          context.fixtureNamespace,
          intent.operationId,
        ),
        native: await readNativeRegistrationSnapshot(
          context.fixtureNamespace,
          intent.operationId,
        ),
      };
      expect(
        await context.store.stopOwnedPreparation({
          actorId: context.fixture.maya.id,
          turn: acquired.turn,
          workerId,
        }),
      ).toEqual({ status: "unavailable" });
      expect({
        operation: await readOperationSnapshot(
          context.fixtureNamespace,
          intent.operationId,
        ),
        head: await readRoomHeadFence(context.fixtureNamespace, intent.roomId),
        intervention: await readInterventionSnapshot(
          context.fixtureNamespace,
          intent.operationId,
        ),
        native: await readNativeRegistrationSnapshot(
          context.fixtureNamespace,
          intent.operationId,
        ),
      }).toEqual(before);
    };

    await assertUnchanged("scope", (context, intent) => ({
      scopeKeyDigest: sharedRuntimeProviderScopeKeyDigest({
        fixtureNamespace: context.fixtureNamespace,
        roomId: intent.roomId,
        epoch: (BigInt(intent.epoch) + 1n).toString(),
      }),
    }));
    await assertUnchanged("runtime", () => ({
      runtimeRevision: "other-runtime/1",
    }));
  }, 120_000);

  it("rolls back Shared zero-B1 cleanup when the transaction fails before commit", async () => {
    const context = await createExecutionFixture("stop-rollback");
    const intent = await sendNativeIntent(
      context,
      context.fixture.maya,
      "stop-rollback",
    );
    const workerId = `shared-rollback-worker-${context.suffix}`;
    const acquired = await context.store.acquire({
      principalId: context.fixture.maya.id,
      roomId: intent.roomId,
      operationId: intent.operationId,
      workerId,
    });
    expect(acquired.status).toBe("acquired");
    if (acquired.status !== "acquired") {
      throw new Error(`Expected claim, received ${acquired.status}.`);
    }
    const before = {
      operation: await readOperationSnapshot(
        context.fixtureNamespace,
        intent.operationId,
      ),
      head: await readRoomHeadFence(context.fixtureNamespace, intent.roomId),
      intervention: await readInterventionSnapshot(
        context.fixtureNamespace,
        intent.operationId,
      ),
      native: await readNativeRegistrationSnapshot(
        context.fixtureNamespace,
        intent.operationId,
      ),
    };
    let reachedPostWriteFault = false;
    const rollbackDatabase = new Proxy(connection.database, {
      get(target, property, receiver) {
        if (property !== "transaction") {
          return Reflect.get(target, property, receiver);
        }
        return (
          callback: (
            transaction: RelationshipAuthorityTransaction,
          ) => Promise<unknown>,
        ) =>
          target.transaction(async (transaction) => {
            const result = await callback(transaction);
            if (
              typeof result !== "object" ||
              result === null ||
              !("status" in result) ||
              result.status !== "finalized"
            ) {
              throw new Error("owned stop did not finalize before fault");
            }
            const operationAfterWrite = await transaction.execute<{
              state: string;
              fence: string;
            }>(sql`
              select state, fence::text as fence
              from shared_runtime_operations
              where fixture_namespace = ${context.fixtureNamespace}
                and operation_id = ${intent.operationId}::uuid
            `);
            const headAfterWrite = await transaction.execute<{
              fence: string;
            }>(sql`
              select fence::text as fence
              from shared_runtime_room_heads
              where fixture_namespace = ${context.fixtureNamespace}
                and room_id = ${intent.roomId}::uuid
            `);
            const interventionAfterWrite = await transaction.execute<{
              status: string;
              failure_kind: string | null;
              output_is_null: boolean;
              manifest_id: string | null;
              display_message_id: string | null;
              completed_at: string | null;
            }>(sql`
              select status, failure_kind, output is null as output_is_null,
                manifest_id::text as manifest_id,
                display_message_id::text as display_message_id,
                completed_at::text as completed_at
              from ai_interventions
              where fixture_namespace = ${context.fixtureNamespace}
                and id = ${intent.operationId}::uuid
            `);
            if (
              operationAfterWrite.rows[0]?.state !== "failed" ||
              operationAfterWrite.rows[0]?.fence !==
                acquired.turn.authority.fence ||
              headAfterWrite.rows[0]?.fence !==
                (BigInt(acquired.turn.authority.fence) + 1n).toString() ||
              interventionAfterWrite.rows[0]?.status !== "withheld" ||
              interventionAfterWrite.rows[0]?.failure_kind !==
                "runtime_not_dispatched" ||
              interventionAfterWrite.rows[0]?.output_is_null !== true ||
              interventionAfterWrite.rows[0]?.manifest_id !== null ||
              interventionAfterWrite.rows[0]?.display_message_id !== null ||
              interventionAfterWrite.rows[0]?.completed_at === null
            ) {
              throw new Error(
                "owned stop writes were not complete before fault",
              );
            }
            reachedPostWriteFault = true;
            throw new Error("synthetic failure before transaction commit");
          });
      },
    });
    const rollbackStore = createSharedRuntimeExecutionStore({
      database: rollbackDatabase,
      fixtureNamespace: context.fixtureNamespace,
      leaseDurationMs: 30_000,
    });
    expect(
      await rollbackStore.stopOwnedPreparation({
        actorId: context.fixture.maya.id,
        turn: acquired.turn,
        workerId,
      }),
    ).toEqual({ status: "unavailable" });
    expect(reachedPostWriteFault).toBe(true);
    expect({
      operation: await readOperationSnapshot(
        context.fixtureNamespace,
        intent.operationId,
      ),
      head: await readRoomHeadFence(context.fixtureNamespace, intent.roomId),
      intervention: await readInterventionSnapshot(
        context.fixtureNamespace,
        intent.operationId,
      ),
      native: await readNativeRegistrationSnapshot(
        context.fixtureNamespace,
        intent.operationId,
      ),
    }).toEqual(before);
  }, 120_000);

  it("acquires a real native Room intent into a C1 and exposes Room processing readback", async () => {
    const suffix = randomUUID();
    const fixtureNamespace = `${environment.DEMO_FIXTURE_NAMESPACE}-shared-execution-${suffix}`;
    const fixture = await createActiveRoomHarness({
      connection,
      fixtureNamespace,
      now,
      keyPrefix: `shared-execution-${suffix}`,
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
    const sourceMessageId = randomUUID();
    await roomService.sendMessage(fixture.maya.id, fixture.caseId, {
      text: "@Emorapy, acquire this fictional Shared Room intent.",
      clientMessageId: sourceMessageId,
      expectedRoomVersion: fixture.generated.result.roomVersion,
      facilitatorRequested: true,
      requestKind: "direct_conversation",
      idempotencyKey: `shared-execution-${suffix}`,
    });

    const intent = await connection.pool.query<{
      operation_id: string;
      fixture_namespace: string;
      room_id: string;
      case_id: string;
      relationship_id: string;
      actor_user_id: string;
      source_message_id: string;
      execution_kind: string;
      trigger_seq: string;
      epoch: string;
      history_start_sequence: string;
    }>(
      `select operation_id::text, fixture_namespace, room_id::text,
              case_id::text, relationship_id::text, actor_user_id::text,
              source_message_id::text, execution_kind::text,
              trigger_seq::text, epoch::text, history_start_sequence::text
       from shared_runtime_operations
       where fixture_namespace = $1 and case_id = $2 and source_message_id = $3`,
      [fixtureNamespace, fixture.caseId, sourceMessageId],
    );
    expect(intent.rows).toHaveLength(1);
    expect(intent.rows[0]).toMatchObject({
      fixture_namespace: fixtureNamespace,
      case_id: fixture.caseId,
      actor_user_id: fixture.maya.id,
      source_message_id: sourceMessageId,
      execution_kind: "conversation_runtime",
    });

    const operationId = intent.rows[0]?.operation_id;
    if (!operationId) throw new Error("Expected native operation identity.");
    const store = createSharedRuntimeExecutionStore({
      database: connection.database,
      fixtureNamespace,
      leaseDurationMs: 30_000,
    });
    const acquired = await store.acquire({
      principalId: fixture.maya.id,
      roomId: intent.rows[0]?.room_id ?? "",
      operationId,
      workerId: `shared-worker-${suffix}`,
    });
    expect(acquired.status).toBe("acquired");
    if (acquired.status !== "acquired") {
      throw new Error(`Expected acquire, received ${acquired.status}.`);
    }
    expect(acquired.turn).toMatchObject({
      schemaVersion: "turn/1",
      operationId,
      threadId: intent.rows[0]?.room_id,
      mode: "shared",
      operationKey: `shared_direct_mention:${sourceMessageId}`,
      trigger: {
        kind: "shared_direct_mention",
        source: {
          sourceId: sourceMessageId,
          author: { kind: "human", actorId: fixture.maya.id },
        },
      },
    });
    expect(BigInt(acquired.turn.readThroughSeq)).toBeGreaterThanOrEqual(
      BigInt(acquired.turn.trigger.source.seq),
    );
    expect(acquired.turn.authority.fence).toBe("1");

    const replayed = await store.acquire({
      principalId: fixture.maya.id,
      roomId: intent.rows[0]?.room_id ?? "",
      operationId,
      workerId: `shared-worker-${suffix}`,
    });
    expect(replayed).toEqual({ ...acquired, status: "replayed" });
    const competing = await store.acquire({
      principalId: fixture.maya.id,
      roomId: intent.rows[0]?.room_id ?? "",
      operationId,
      workerId: `other-shared-worker-${suffix}`,
    });
    expect(competing).toEqual({ status: "busy" });

    const claim = await store.readClaim({
      principalId: fixture.maya.id,
      turn: acquired.turn,
    });
    expect(claim).toMatchObject({
      status: "observed",
      claim: {
        state: "active",
        operationId,
        threadId: intent.rows[0]?.room_id,
        fence: acquired.turn.authority.fence,
      },
    });
    if (claim?.status !== "observed") {
      throw new Error(
        `Expected observed C1, received ${claim?.status ?? "null"}.`,
      );
    }

    const persisted = await connection.pool.query<{
      state: string;
      fence: string;
      started_at: string;
      claimed_run_started_at: string;
      read_through_seq: string;
      provider_graph_count: string;
      provider_attempt_count: string;
    }>(
      `select operation.state,
              operation.fence::text,
              intervention.started_at::text,
              operation.claimed_run_started_at::text,
              operation.read_through_seq::text,
              (select count(*)::text from provider_operation_graphs graph
                where graph.fixture_namespace = operation.fixture_namespace
                  and graph.operation_id = operation.operation_id) as provider_graph_count,
              (select count(*)::text from provider_exposure_attempts attempt
                join provider_operation_graphs graph
                  on graph.fixture_namespace = attempt.fixture_namespace
                  and graph.graph_id = attempt.graph_id
                where graph.fixture_namespace = operation.fixture_namespace
                  and graph.operation_id = operation.operation_id) as provider_attempt_count
       from shared_runtime_operations operation
       join ai_interventions intervention
         on intervention.fixture_namespace = operation.fixture_namespace
         and intervention.id = operation.operation_id
       where operation.fixture_namespace = $1 and operation.operation_id = $2`,
      [fixtureNamespace, operationId],
    );
    expect(persisted.rows).toHaveLength(1);
    expect(persisted.rows[0]).toMatchObject({
      state: "preparing",
      fence: "1",
      provider_graph_count: "0",
      provider_attempt_count: "0",
    });
    expect(persisted.rows[0]?.started_at).toBe(
      persisted.rows[0]?.claimed_run_started_at,
    );
    expect(persisted.rows[0]?.read_through_seq).toBe(
      acquired.turn.readThroughSeq,
    );

    const room = await roomService.getRoom(fixture.maya.id, fixture.caseId);
    expect(
      room.messages.find((message) => message.id === sourceMessageId),
    ).toMatchObject({ facilitatorRequestStatus: "pending" });
  }, 120_000);

  it("serializes two real concurrent workers for one Room intent", async () => {
    const context = await createExecutionFixture("concurrent-workers");
    const intent = await sendNativeIntent(
      context,
      context.fixture.maya,
      "concurrent-workers",
    );

    const results = await Promise.all([
      context.store.acquire({
        principalId: context.fixture.maya.id,
        roomId: intent.roomId,
        operationId: intent.operationId,
        workerId: `shared-worker-a-${context.suffix}`,
      }),
      context.store.acquire({
        principalId: context.fixture.maya.id,
        roomId: intent.roomId,
        operationId: intent.operationId,
        workerId: `shared-worker-b-${context.suffix}`,
      }),
    ]);

    expect(results.map(({ status }) => status).sort()).toEqual([
      "acquired",
      "busy",
    ]);
    const acquired = results.find(({ status }) => status === "acquired");
    if (!acquired || acquired.status !== "acquired") {
      throw new Error("Expected exactly one concurrent worker to acquire C1.");
    }
    expect(acquired.turn.authority.fence).toBe("1");
    expect(
      await readOperationSnapshot(context.fixtureNamespace, intent.operationId),
    ).toMatchObject({
      state: "preparing",
      fence: "1",
    });
  }, 120_000);

  it("queues both authors by Room order and advances after a real withdrawn predecessor", async () => {
    const context = await createExecutionFixture("fifo-withdrawn-predecessor");
    const first = await sendNativeIntent(
      context,
      context.fixture.maya,
      "fifo-first",
    );
    const second = await sendNativeIntent(
      context,
      context.fixture.daniel,
      "fifo-second",
    );

    expect(BigInt(second.triggerSeq)).toBeGreaterThan(BigInt(first.triggerSeq));
    expect(
      await context.store.acquire({
        principalId: context.fixture.daniel.id,
        roomId: second.roomId,
        operationId: second.operationId,
        workerId: `shared-fifo-worker-${context.suffix}`,
      }),
    ).toEqual({ status: "queued", blockingOperationId: first.operationId });

    const withdrawal = await withdrawIntent(context, first.sourceMessageId);
    expect(withdrawal.withdrawal).toMatchObject({
      sourceAuthorFutureUseState: "withdrawn",
      invalidatedPendingOperationCount: 1,
    });

    const secondClaim = await context.store.acquire({
      principalId: context.fixture.daniel.id,
      roomId: second.roomId,
      operationId: second.operationId,
      workerId: `shared-fifo-worker-${context.suffix}`,
    });
    expect(secondClaim.status).toBe("acquired");
    if (secondClaim.status !== "acquired") {
      throw new Error(
        `Expected the next Room intent, received ${secondClaim.status}.`,
      );
    }
    expect(
      await readOperationSnapshot(context.fixtureNamespace, first.operationId),
    ).toMatchObject({
      state: "cancelled",
      fence: null,
    });
    expect(
      await readOperationSnapshot(context.fixtureNamespace, second.operationId),
    ).toMatchObject({
      state: "preparing",
      fence: "1",
    });

    const intervention = await connection.pool.query<{
      status: string;
      failure_kind: string | null;
      manifest_id: string | null;
      started_at: string | null;
    }>(
      `select status::text, failure_kind, manifest_id::text, started_at::text
       from ai_interventions
       where fixture_namespace = $1 and direct_mention_message_id = $2`,
      [context.fixtureNamespace, first.sourceMessageId],
    );
    expect(intervention.rows).toEqual([
      {
        status: "withheld",
        failure_kind: "context_revoked",
        manifest_id: null,
        started_at: null,
      },
    ]);
  }, 120_000);

  it("reclaims an expired unregistered claim without changing its captured C1 and revokes the old turn", async () => {
    const context = await createExecutionFixture("expired-reclaim");
    const shortLeaseStore = createSharedRuntimeExecutionStore({
      database: connection.database,
      fixtureNamespace: context.fixtureNamespace,
      leaseDurationMs: 1_000,
    });
    const intent = await sendNativeIntent(
      context,
      context.fixture.maya,
      "expired-reclaim",
    );
    const firstClaim = await shortLeaseStore.acquire({
      principalId: context.fixture.maya.id,
      roomId: intent.roomId,
      operationId: intent.operationId,
      workerId: `shared-expired-worker-a-${context.suffix}`,
    });
    expect(firstClaim.status).toBe("acquired");
    if (firstClaim.status !== "acquired") {
      throw new Error(`Expected first claim, received ${firstClaim.status}.`);
    }
    const capturedBeforeExpiry = await readOperationSnapshot(
      context.fixtureNamespace,
      intent.operationId,
    );
    if (!capturedBeforeExpiry)
      throw new Error("Expected captured operation state.");

    const expired = await connection.pool.query(
      `update shared_runtime_operations
       set lease_expires_at = clock_timestamp() - interval '1 second'
       where fixture_namespace = $1 and operation_id = $2::uuid
         and state = 'preparing' and fence = 1`,
      [context.fixtureNamespace, intent.operationId],
    );
    expect(expired.rowCount).toBe(1);
    const expiryClock = await connection.pool.query<{ expired: boolean }>(
      `select lease_expires_at < clock_timestamp() as expired
       from shared_runtime_operations
       where fixture_namespace = $1 and operation_id = $2::uuid`,
      [context.fixtureNamespace, intent.operationId],
    );
    expect(expiryClock.rows[0]?.expired).toBe(true);

    const reclaimed = await shortLeaseStore.acquire({
      principalId: context.fixture.maya.id,
      roomId: intent.roomId,
      operationId: intent.operationId,
      workerId: `shared-expired-worker-b-${context.suffix}`,
    });
    expect(reclaimed.status).toBe("acquired");
    if (reclaimed.status !== "acquired") {
      throw new Error(`Expected lease reclaim, received ${reclaimed.status}.`);
    }
    expect(reclaimed.turn.authority.fence).toBe("2");
    expect(reclaimed.turn.readThroughSeq).toBe(firstClaim.turn.readThroughSeq);
    expect(reclaimed.turn.authority.membershipRevision).toBe(
      firstClaim.turn.authority.membershipRevision,
    );
    expect(reclaimed.turn.authority.eligibilityRevision).toBe(
      firstClaim.turn.authority.eligibilityRevision,
    );

    const oldClaimRead = await shortLeaseStore.readClaim({
      principalId: context.fixture.maya.id,
      turn: firstClaim.turn,
    });
    expect(oldClaimRead).toMatchObject({
      status: "observed",
      claim: {
        state: "revoked",
        operationId: intent.operationId,
        threadId: intent.roomId,
        fence: "2",
      },
    });
    const currentClaimRead = await shortLeaseStore.readClaim({
      principalId: context.fixture.maya.id,
      turn: reclaimed.turn,
    });
    expect(currentClaimRead).toMatchObject({
      status: "observed",
      claim: { state: "active", fence: "2" },
    });
    expect(
      await shortLeaseStore.acquire({
        principalId: context.fixture.maya.id,
        roomId: intent.roomId,
        operationId: intent.operationId,
        workerId: `shared-expired-worker-a-${context.suffix}`,
      }),
    ).toEqual({ status: "busy" });

    const capturedAfterReclaim = await readOperationSnapshot(
      context.fixtureNamespace,
      intent.operationId,
    );
    expect(capturedAfterReclaim).toMatchObject({
      state: "preparing",
      fence: "2",
      claimed_run_started_at: capturedBeforeExpiry.claimed_run_started_at,
      read_through_seq: capturedBeforeExpiry.read_through_seq,
      membership_revision: capturedBeforeExpiry.membership_revision,
      eligibility_revision: capturedBeforeExpiry.eligibility_revision,
      execution_authority_digest:
        capturedBeforeExpiry.execution_authority_digest,
    });
  }, 120_000);

  it("keeps an active C1 through ordinary Room append and rejects foreign or changed watermarks", async () => {
    const context = await createExecutionFixture("ordinary-append-boundaries");
    const intent = await sendNativeIntent(
      context,
      context.fixture.maya,
      "ordinary-append-boundaries",
    );
    const claim = await context.store.acquire({
      principalId: context.fixture.maya.id,
      roomId: intent.roomId,
      operationId: intent.operationId,
      workerId: `shared-ordinary-worker-${context.suffix}`,
    });
    expect(claim.status).toBe("acquired");
    if (claim.status !== "acquired") {
      throw new Error(
        `Expected C1 before ordinary append, received ${claim.status}.`,
      );
    }
    const capturedBeforeAppend = await readOperationSnapshot(
      context.fixtureNamespace,
      intent.operationId,
    );
    const currentRoom = await context.roomService.getRoom(
      context.fixture.daniel.id,
      context.fixture.caseId,
    );
    const ordinaryMessageId = randomUUID();
    await context.roomService.sendMessage(
      context.fixture.daniel.id,
      context.fixture.caseId,
      {
        text: "A fictional ordinary Room note appended while C1 is active.",
        clientMessageId: ordinaryMessageId,
        expectedRoomVersion: currentRoom.roomVersion,
        idempotencyKey: `shared-ordinary-append-${context.suffix}`,
      },
    );

    expect(
      await context.store.readClaim({
        principalId: context.fixture.maya.id,
        turn: claim.turn,
      }),
    ).toMatchObject({ status: "observed", claim: { state: "active" } });
    const capturedAfterAppend = await readOperationSnapshot(
      context.fixtureNamespace,
      intent.operationId,
    );
    expect(capturedAfterAppend?.read_through_seq).toBe(
      capturedBeforeAppend?.read_through_seq,
    );

    expect(
      await context.store.acquire({
        principalId: context.fixture.daniel.id,
        roomId: intent.roomId,
        operationId: intent.operationId,
        workerId: `shared-foreign-worker-${context.suffix}`,
      }),
    ).toEqual({ status: "denied" });
    expect(
      await context.store.readClaim({
        principalId: context.fixture.daniel.id,
        turn: claim.turn,
      }),
    ).toEqual({ status: "denied" });

    const alteredWatermark = structuredClone(claim.turn);
    alteredWatermark.readThroughSeq = (
      BigInt(alteredWatermark.readThroughSeq) + 1n
    ).toString();
    expect(
      await context.store.readClaim({
        principalId: context.fixture.maya.id,
        turn: alteredWatermark,
      }),
    ).toEqual({ status: "denied" });

    const missingOperationTurn = structuredClone(claim.turn);
    missingOperationTurn.operationId = randomUUID();
    expect(
      await context.store.readClaim({
        principalId: context.fixture.maya.id,
        turn: missingOperationTurn,
      }),
    ).toEqual({ status: "observed", claim: null });
    expect(ordinaryMessageId).not.toBe(intent.sourceMessageId);
  }, 120_000);

  it("selects the numerically earliest Room blocker when trigger sequences cross two digits", async () => {
    const context = await createExecutionFixture("numeric-fifo-order");

    async function sendOrdinaryMessage(
      actor: Readonly<{ id: string }>,
      label: string,
    ) {
      const currentRoom = await context.roomService.getRoom(
        actor.id,
        context.fixture.caseId,
      );
      const sourceMessageId = randomUUID();
      const sent = await context.roomService.sendMessage(
        actor.id,
        context.fixture.caseId,
        {
          text: `Fictional FIFO filler ${label} ${context.suffix}.`,
          clientMessageId: sourceMessageId,
          expectedRoomVersion: currentRoom.roomVersion,
          idempotencyKey: `shared-execution-${context.suffix}-${label}`,
        },
      );
      return { sourceMessageId, roomVersion: sent.room.roomVersion };
    }

    await sendOrdinaryMessage(context.fixture.maya, "sequence-one");
    const first = await sendNativeIntent(
      context,
      context.fixture.maya,
      "numeric-first-sequence-two",
    );
    const interveningAuthors = [
      context.fixture.daniel,
      context.fixture.maya,
      context.fixture.daniel,
      context.fixture.maya,
      context.fixture.daniel,
      context.fixture.maya,
      context.fixture.daniel,
    ];
    for (const [index, actor] of interveningAuthors.entries()) {
      await sendOrdinaryMessage(actor, `sequence-${index + 3}`);
    }
    const second = await sendNativeIntent(
      context,
      context.fixture.daniel,
      "numeric-second-sequence-ten",
    );
    const target = await sendNativeIntent(
      context,
      context.fixture.maya,
      "numeric-target-sequence-eleven",
    );

    expect([first.triggerSeq, second.triggerSeq, target.triggerSeq]).toEqual([
      "2",
      "10",
      "11",
    ]);

    const targetBeforeFirstAcquire = await context.store.acquire({
      principalId: context.fixture.maya.id,
      roomId: target.roomId,
      operationId: target.operationId,
      workerId: `shared-numeric-fifo-target-${context.suffix}`,
    });
    expect(targetBeforeFirstAcquire).toEqual({
      status: "queued",
      blockingOperationId: first.operationId,
    });

    const firstClaim = await context.store.acquire({
      principalId: context.fixture.maya.id,
      roomId: first.roomId,
      operationId: first.operationId,
      workerId: `shared-numeric-fifo-first-${context.suffix}`,
    });
    expect(firstClaim.status).toBe("acquired");
    if (firstClaim.status !== "acquired") {
      throw new Error(
        `Expected sequence-2 claim, received ${firstClaim.status}.`,
      );
    }

    expect(
      await context.store.acquire({
        principalId: context.fixture.daniel.id,
        roomId: second.roomId,
        operationId: second.operationId,
        workerId: `shared-numeric-fifo-second-${context.suffix}`,
      }),
    ).toEqual({
      status: "queued",
      blockingOperationId: first.operationId,
    });
  }, 120_000);

  it("cancels a preparing claim after a real source withdrawal and never revives it", async () => {
    const context = await createExecutionFixture("active-withdrawal");
    const intent = await sendNativeIntent(
      context,
      context.fixture.maya,
      "active-withdrawal",
    );
    const claim = await context.store.acquire({
      principalId: context.fixture.maya.id,
      roomId: intent.roomId,
      operationId: intent.operationId,
      workerId: `shared-withdraw-worker-${context.suffix}`,
    });
    expect(claim.status).toBe("acquired");
    if (claim.status !== "acquired") {
      throw new Error(
        `Expected C1 before withdrawal, received ${claim.status}.`,
      );
    }

    const withdrawal = await withdrawIntent(context, intent.sourceMessageId);
    expect(withdrawal.withdrawal).toMatchObject({
      sourceAuthorFutureUseState: "withdrawn",
      invalidatedPendingOperationCount: 1,
    });
    expect(
      await context.store.acquire({
        principalId: context.fixture.maya.id,
        roomId: intent.roomId,
        operationId: intent.operationId,
        workerId: `shared-withdraw-worker-${context.suffix}`,
      }),
    ).toEqual({ status: "authority_changed" });
    expect(
      await context.store.acquire({
        principalId: context.fixture.maya.id,
        roomId: intent.roomId,
        operationId: intent.operationId,
        workerId: `shared-withdraw-worker-${context.suffix}`,
      }),
    ).toEqual({ status: "terminal" });
    expect(
      await readOperationSnapshot(context.fixtureNamespace, intent.operationId),
    ).toMatchObject({
      state: "cancelled",
      fence: "1",
    });

    const intervention = await connection.pool.query<{
      status: string;
      failure_kind: string | null;
      manifest_id: string | null;
      completed_at: string | null;
    }>(
      `select status::text, failure_kind, manifest_id::text, completed_at::text
       from ai_interventions
       where fixture_namespace = $1 and id = $2::uuid`,
      [context.fixtureNamespace, intent.operationId],
    );
    expect(intervention.rows).toEqual([
      {
        status: "withheld",
        failure_kind: "context_revoked",
        manifest_id: null,
        completed_at: expect.any(String),
      },
    ]);
    expect(
      await context.store.readClaim({
        principalId: context.fixture.maya.id,
        turn: claim.turn,
      }),
    ).toMatchObject({ status: "observed", claim: { state: "revoked" } });
  }, 120_000);

  it("rolls back a mid-claim failure and enforces the real DB capture guards", async () => {
    const context = await createExecutionFixture("capture-rollback");
    const intent = await sendNativeIntent(
      context,
      context.fixture.maya,
      "capture-rollback",
    );
    let partialCaptureError: unknown;
    try {
      await connection.pool.query(
        `update shared_runtime_operations
         set worker_id = 'partial-capture-worker',
             lease_expires_at = clock_timestamp() + interval '1 minute',
             claimed_run_started_at = clock_timestamp(),
             read_through_seq = trigger_seq,
             membership_revision = 1,
             eligibility_revision = 1,
             execution_authority_digest = repeat('a', 64)
         where fixture_namespace = $1 and operation_id = $2::uuid`,
        [context.fixtureNamespace, intent.operationId],
      );
    } catch (error) {
      partialCaptureError = error;
    }
    expect(partialCaptureError).toMatchObject({
      code: "23514",
      constraint: "shared_runtime_operations_capture_shape_check",
    });
    expect(
      await readOperationSnapshot(context.fixtureNamespace, intent.operationId),
    ).toMatchObject({
      state: "queued",
      fence: null,
      worker_id: null,
      claimed_run_started_at: null,
      read_through_seq: null,
      membership_revision: null,
      eligibility_revision: null,
      execution_authority_digest: null,
    });

    const suffix = randomUUID().replaceAll("-", "");
    const functionName = `test_shared_runtime_fail_${suffix}`;
    const triggerName = `test_shared_runtime_fail_${suffix}`;
    let functionCreated = false;
    let triggerCreated = false;
    try {
      await connection.pool.query(`
        create function public."${functionName}"() returns trigger
        language plpgsql as $$
        begin
          if new.operation_id = '${intent.operationId}'::uuid
             and new.state = 'preparing' then
            return null;
          end if;
          return new;
        end;
        $$
      `);
      functionCreated = true;
      await connection.pool.query(`
        create trigger "${triggerName}"
        before update on public.shared_runtime_operations
        for each row execute function public."${functionName}"()
      `);
      triggerCreated = true;

      expect(
        await context.store.acquire({
          principalId: context.fixture.maya.id,
          roomId: intent.roomId,
          operationId: intent.operationId,
          workerId: `shared-rollback-worker-${context.suffix}`,
        }),
      ).toEqual({ status: "unavailable" });
    } finally {
      if (triggerCreated) {
        await connection.pool.query(
          `drop trigger if exists "${triggerName}" on public.shared_runtime_operations`,
        );
      }
      if (functionCreated) {
        await connection.pool.query(
          `drop function if exists public."${functionName}"()`,
        );
      }
    }

    const operationAfterRollback = await readOperationSnapshot(
      context.fixtureNamespace,
      intent.operationId,
    );
    expect(operationAfterRollback).toMatchObject({
      state: "queued",
      fence: null,
      worker_id: null,
      lease_expires_at: null,
      claimed_run_started_at: null,
      read_through_seq: null,
      membership_revision: null,
      eligibility_revision: null,
      execution_authority_digest: null,
    });
    const head = await connection.pool.query<{ fence: string }>(
      `select fence::text from shared_runtime_room_heads
       where fixture_namespace = $1 and room_id = $2::uuid`,
      [context.fixtureNamespace, intent.roomId],
    );
    expect(head.rows).toEqual([{ fence: "0" }]);
    const interventionAfterRollback = await connection.pool.query<{
      started_at: string | null;
    }>(
      `select started_at::text from ai_interventions
       where fixture_namespace = $1 and id = $2::uuid`,
      [context.fixtureNamespace, intent.operationId],
    );
    expect(interventionAfterRollback.rows).toEqual([{ started_at: null }]);

    const successfulClaim = await context.store.acquire({
      principalId: context.fixture.maya.id,
      roomId: intent.roomId,
      operationId: intent.operationId,
      workerId: `shared-rollback-worker-${context.suffix}`,
    });
    expect(successfulClaim.status).toBe("acquired");
    if (successfulClaim.status !== "acquired") {
      throw new Error(
        `Expected claim after rollback, received ${successfulClaim.status}.`,
      );
    }

    let immutableCaptureError: unknown;
    try {
      await connection.pool.query(
        `update shared_runtime_operations
         set read_through_seq = read_through_seq + 1
         where fixture_namespace = $1 and operation_id = $2::uuid`,
        [context.fixtureNamespace, intent.operationId],
      );
    } catch (error) {
      immutableCaptureError = error;
    }
    expect(immutableCaptureError).toMatchObject({ code: "23514" });
    expect(
      immutableCaptureError instanceof Error
        ? immutableCaptureError.message
        : "",
    ).toMatch(/captured claim fields are immutable/i);
    expect(
      await readOperationSnapshot(context.fixtureNamespace, intent.operationId),
    ).toMatchObject({
      state: "preparing",
      fence: "1",
      read_through_seq: successfulClaim.turn.readThroughSeq,
    });
  }, 120_000);
});
