import { createHash, randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { assembleConversationContext } from "@/server/ai/conversation-runtime/conversation-context-assembler";
import {
  sharedCaseMemoryProjectionSchema,
  type ScopeProjection,
  type SharedCaseMemoryProjection,
} from "@/server/ai/conversation-runtime/contracts/context";
import type { ConversationRuntimeBeginDispatchInput } from "@/server/runtime/conversation-runtime-authority-port";
import type { ConversationRuntimeOperationRegistrationInput } from "@/server/ai/conversation-runtime/contracts/operation-registration";
import { freezeConversationRuntimeProviderProfile } from "@/server/ai/conversation-runtime/provider-request-binding";
import {
  createHardenedOpenAIResponsesRawBoundary,
  hardenedOpenAISDKVersion,
} from "@/server/ai/openai/hardened-openai-responses-boundary";
import { parseTestDatabaseEnvironment } from "@/server/config/database-environment";
import { sharedAiSourceTimeCompatibilityRevision } from "@/server/config/shared-ai-source-time-environment";
import { sha256Utf8 } from "@/server/ai/contracts/model-input-vnext-primitives";
import { personalWireInput } from "../fixtures/conversation-runtime/wire";
import {
  createDatabaseConnection,
  type DatabaseConnection,
} from "@/server/data/database";
import { createSharedRuntimeContextPort } from "@/server/domain/room/shared-runtime-context-port";
import { createSharedRuntimeExecutionStore } from "@/server/domain/room/shared-runtime-execution-store";
import { sharedRuntimeProviderScopeKeyDigest } from "@/server/domain/room/shared-runtime-provider-scope";
import { createRoomService } from "@/server/domain/room/room-service";
import { createRoomMessageFutureAiUseService } from "@/server/domain/room/room-message-future-ai-use-service";
import { createSharedMemoryService } from "@/server/domain/memory/shared-memory-service";
import { readCurrentCaseApprovedSharedMemoryPerspectiveForRoomUsing } from "@/server/domain/memory/shared-memory-compiler";
import { createConversationRuntimeAttemptService } from "@/server/runtime/conversation-runtime-attempt-service";
import type { ConversationRuntimeAuthorityConversationInput } from "@/server/runtime/conversation-runtime-authority-port";
import { createConversationRuntimeOperationService } from "@/server/runtime/conversation-runtime-operation-service";
import { createProviderOperationService } from "@/server/runtime/provider-operation-service";

import { createActiveRoomHarness } from "./support/active-room-harness";
import { createRegistryMemoryFixture } from "./support/context-registry-fixture";

const now = new Date("2026-11-11T04:00:00.000Z");
const syntheticApiKey = "synthetic-shared-dispatch-authority-key";
const syntheticDecisionTokenSecret =
  "synthetic-shared-memory-decision-token-secret";

function digest(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

async function createSharedDispatchFixture(
  connection: DatabaseConnection,
  environment: ReturnType<typeof parseTestDatabaseEnvironment>,
  label: string,
  options: Readonly<{
    runtimeRevision?: string;
    approvedCaseMemory?: boolean;
    explicitEmptyCaseMemory?: boolean;
  }> = {},
) {
  const suffix = randomUUID();
  const fixtureNamespace = `${environment.DEMO_FIXTURE_NAMESPACE}-shared-b1-${label}-${suffix}`;
  const keyPrefix = `shared-b1-${label}-${suffix}`;
  const fixture = options.approvedCaseMemory
    ? await createRegistryMemoryFixture({
        connection,
        fixtureNamespace,
        now,
        keyPrefix,
      })
    : await createActiveRoomHarness({
        connection,
        fixtureNamespace,
        now,
        keyPrefix,
      });
  let sharedMemoryService: ReturnType<typeof createSharedMemoryService> | null =
    null;
  let caseMemoryCapture: SharedCaseMemoryProjection | null = null;
  if (options.approvedCaseMemory) {
    if (!("mayaLearning" in fixture)) {
      throw new Error("Expected the registry-backed Memory fixture.");
    }
    const registryFixture = fixture as Awaited<
      ReturnType<typeof createRegistryMemoryFixture>
    >;
    sharedMemoryService = createSharedMemoryService({
      database: connection.database,
      fixtureNamespace,
      now: () => now,
      decisionTokenSecret: syntheticDecisionTokenSecret,
      decisionTokenEnvironment: "test",
    });
    const proposalResult = await sharedMemoryService.createProposal(
      fixture.maya.id,
      fixture.caseId,
      {
        expectedPrivateProposalVersion:
          registryFixture.mayaLearning.approvedProposal.version,
        target: "case_limited_perspective",
        idempotencyKey: `${keyPrefix}-memory-create`,
      },
    );
    const proposal = proposalResult.memory.private.proposal;
    if (!proposal) throw new Error("Expected a Shared Memory proposal.");
    const approved = await sharedMemoryService.decideProposal(
      fixture.maya.id,
      fixture.caseId,
      proposal.id,
      {
        expectedProposalVersion: proposal.version,
        decision: "source_approve",
        idempotencyKey: `${keyPrefix}-memory-approve`,
      },
    );
    const itemResult = await connection.pool.query<{
      id: string;
      current_version: string;
      relationship_id: string;
    }>(
      `select id::text, current_version::text, relationship_id::text
       from shared_memory_items
       where fixture_namespace = $1 and proposal_id = $2::uuid`,
      [fixtureNamespace, proposal.id],
    );
    const item = itemResult.rows[0];
    if (!item) throw new Error("Expected an approved Shared Memory item.");
    const itemVersion = Number(item.current_version);
    if (!Number.isSafeInteger(itemVersion) || itemVersion <= 0) {
      throw new Error("Expected a safe current Memory version.");
    }
    const room = await fixture.room.getRoom(fixture.maya.id, fixture.caseId);
    const projection =
      await readCurrentCaseApprovedSharedMemoryPerspectiveForRoomUsing(
        connection.database,
        {
          fixtureNamespace,
          roomId: room.roomId,
          relationshipId: item.relationship_id,
          caseId: fixture.caseId,
          participantUserIds: [fixture.maya.id, fixture.daniel.id],
          itemId: item.id,
          itemVersion,
          currentTime: now,
        },
      );
    if (!projection) {
      throw new Error("Expected the current approved same-Case projection.");
    }
    caseMemoryCapture = sharedCaseMemoryProjectionSchema.parse({
      schemaVersion: "shared_case_memory/1",
      itemId: projection.itemId,
      itemVersion: projection.itemVersion,
      approvalReceiptId: approved.receipt.operationId,
      caseId: fixture.caseId,
      relationshipId: item.relationship_id,
      authorUserId: projection.authorUserId,
      expiresAt: projection.expiresAt,
      exactText: projection.exactText,
      contentHash: sha256Utf8(projection.exactText),
      purpose: "repair_conversation",
    });
  }
  const roomService = createRoomService({
    database: connection.database,
    fixtureNamespace,
    cursorSecret: fixture.cursorSecret,
    now: () => now,
    sharedRuntimeHistoryPolicy: "ecr_shared_history/1",
    sharedRuntimeAdmission: {
      runtimeRevision:
        options.runtimeRevision ?? "shared-runtime-b1-synthetic/1",
      policyRevision: "shared-policy-b1-synthetic/1",
    },
  });

  const mayaMessageId = randomUUID();
  const mayaText = `Maya's approved Room source ${suffix}.`;
  const initialRoom = await roomService.getRoom(
    fixture.maya.id,
    fixture.caseId,
  );
  const mayaMessage = await roomService.sendMessage(
    fixture.maya.id,
    fixture.caseId,
    {
      text: mayaText,
      clientMessageId: mayaMessageId,
      expectedRoomVersion: initialRoom.roomVersion,
      idempotencyKey: `shared-b1-${suffix}-maya-source`,
    },
  );
  const danielMessageId = randomUUID();
  const danielText = `Daniel's approved Room source ${suffix}.`;
  const danielMessage = await roomService.sendMessage(
    fixture.daniel.id,
    fixture.caseId,
    {
      text: danielText,
      clientMessageId: danielMessageId,
      expectedRoomVersion: mayaMessage.room.roomVersion,
      idempotencyKey: `shared-b1-${suffix}-daniel-source`,
    },
  );
  const triggerId = randomUUID();
  const triggerText = `@Emorapy, respond using the Room context ${suffix}.`;
  await roomService.sendMessage(fixture.daniel.id, fixture.caseId, {
    text: triggerText,
    clientMessageId: triggerId,
    expectedRoomVersion: danielMessage.room.roomVersion,
    facilitatorRequested: true,
    requestKind: "direct_conversation",
    idempotencyKey: `shared-b1-${suffix}-direct-mention`,
  });
  const intentResult = await connection.pool.query<{
    operation_id: string;
    room_id: string;
    epoch: string;
  }>(
    `select operation.operation_id::text, operation.room_id::text,
            operation.epoch::text
     from shared_runtime_operations as operation
     where operation.fixture_namespace = $1
       and operation.case_id = $2::uuid
       and operation.source_message_id = $3::uuid`,
    [fixtureNamespace, fixture.caseId, triggerId],
  );
  const intent = intentResult.rows[0];
  if (intentResult.rows.length !== 1 || !intent) {
    throw new Error("Expected the real Shared Direct Mention intent.");
  }

  const workerId = `shared-b1-worker-${suffix}`;
  const executionStore = createSharedRuntimeExecutionStore({
    database: connection.database,
    fixtureNamespace,
    leaseDurationMs: 60_000,
  });
  const acquired = await executionStore.acquire({
    principalId: fixture.daniel.id,
    roomId: intent.room_id,
    operationId: intent.operation_id,
    workerId,
  });
  expect(acquired.status).toBe("acquired");
  if (acquired.status !== "acquired") {
    throw new Error(
      `Expected a true Shared C1 acquire, got ${acquired.status}.`,
    );
  }

  const contextPort = createSharedRuntimeContextPort({
    database: connection.database,
    fixtureNamespace,
    sourceContentReadBatchSize: 4,
  });
  const loaded = await contextPort.load({
    principalId: fixture.daniel.id,
    turn: acquired.turn,
    scopeId: `shared-b1-scope-${suffix}`,
  });
  expect(loaded.status).toBe("allowed");
  if (loaded.status !== "allowed") {
    throw new Error(`Expected Shared source context, got ${loaded.status}.`);
  }
  expect(loaded.messages.map(({ id }) => id)).toEqual([
    mayaMessageId,
    danielMessageId,
    triggerId,
  ]);
  expect(
    loaded.messages.map(({ role, speakerId }) => ({ role, speakerId })),
  ).toEqual([
    { role: "user", speakerId: fixture.maya.id },
    { role: "user", speakerId: fixture.daniel.id },
    { role: "user", speakerId: fixture.daniel.id },
  ]);
  expect(loaded.messages.map(({ sourceRef }) => sourceRef)).toEqual(
    loaded.scope.dependencyRefs,
  );

  const wire = personalWireInput();
  const profile = wire.profile;
  const scopeForAssembly: ScopeProjection =
    caseMemoryCapture !== null
      ? { ...loaded.scope, sharedCaseMemory: [caseMemoryCapture] }
      : options.explicitEmptyCaseMemory
        ? { ...loaded.scope, sharedCaseMemory: [] }
        : loaded.scope;
  const assembled = await assembleConversationContext(
    {
      turn: acquired.turn,
      scope: scopeForAssembly,
      checkpoint: loaded.checkpoint,
      messages: loaded.messages,
      readStamp: loaded.readStamp,
      policy: {
        revision: acquired.turn.policyRevision,
        mode: "shared_context_fixture",
        instructionsRef: "shared-b1-plain-text/1",
        instructions: "Use the authorized Room history for this response.",
        ...(caseMemoryCapture !== null || options.explicitEmptyCaseMemory
          ? {
              sharedSpeakerProjection: "room_participant_v1" as const,
              sharedCaseMemoryProjection:
                "case_approved_perspectives_v1" as const,
            }
          : {}),
      },
      profile,
      safetyIdentifier: `shared-b1-${suffix}`,
      snapshotId: randomUUID(),
      assembledAt: now.toISOString(),
      budgetProfile: {
        revision: "shared-b1-test-budget/1",
        modelProfileRevision: profile.revision,
        window: 8_192,
        maxInputTokens: 7_000,
        outputReserve: profile.maxOutputTokens,
        safetyMargin: 256,
        compactionTriggerTokens: 7_000,
      },
    },
    {
      countInput: async (projection) => ({
        status: "counted",
        requestDigest: projection.requestDigest,
        projectionDigest: projection.projectionDigest,
        inputTokens: 42,
        method: "conservative_estimate" as const,
      }),
    },
  );
  expect(assembled.status).toBe("ready");
  if (assembled.status !== "ready") {
    throw new Error(
      `Expected a ready Shared snapshot, got ${assembled.status}.`,
    );
  }
  expect(assembled.snapshot.dependencies).toEqual(loaded.scope.dependencyRefs);
  expect(assembled.snapshot.blocks.profiles).toEqual([]);
  expect(assembled.snapshot.blocks.memories).toEqual([]);
  expect(
    assembled.snapshot.messages.filter(({ id }) => id === triggerId),
  ).toHaveLength(1);
  const countMethod = assembled.countEvidence.method;
  if (countMethod === "test_fixture") {
    throw new Error("Native B1 cannot use test_fixture count evidence.");
  }

  const fetch = vi.fn<typeof globalThis.fetch>(
    async () => new Response(null, { status: 500 }),
  );
  const boundary = createHardenedOpenAIResponsesRawBoundary({
    environment: {},
    profile: {
      credentialProfileKey: "openai_primary_v1",
      apiKey: syntheticApiKey,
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
    modelProfile: profile,
    allowedReturnedModels: [profile.requestedModel],
    costPolicyRef: {
      revision: "synthetic-shared-b1-cost-policy/1",
      digest: digest(`shared-b1-cost-policy:${intent.operation_id}`),
    },
  });
  const scopeKeyDigest = sharedRuntimeProviderScopeKeyDigest({
    fixtureNamespace,
    roomId: acquired.turn.threadId,
    epoch: acquired.turn.epoch,
  });
  const operationService = createConversationRuntimeOperationService({
    database: connection.database,
    fixtureNamespace,
  });
  const registration: ConversationRuntimeOperationRegistrationInput = {
    operationId: acquired.turn.operationId,
    scopeKeyDigest,
    runtimeRevision: acquired.turn.runtimeRevision,
    authorization: {
      state: "authorized",
      revision: 1,
      decisionDigest: digest(`shared-b1-authorization:${intent.operation_id}`),
    },
    runPolicy: {
      schemaVersion: "ecr_runtime_run_policy/1",
      revision: "synthetic-shared-b1-run-policy/1",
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
      logicalNodeKey: `shared-b1-first-${intent.operation_id}`,
      snapshotId: assembled.snapshot.snapshotId,
      purpose: "reply",
      profile: providerProfile,
      requestKind: "conversation",
      preview: assembled.actualPreview,
      boundary,
      worstCase: {
        inputTokens: 500,
        outputTokens: profile.maxOutputTokens,
        nanoUsd: 50_000,
      },
    },
  };
  const registered = await operationService.register(registration);
  expect(registered.status).toBe("registered");
  if (registered.status !== "registered") {
    throw new Error(
      `Expected native operation registration, got ${registered.status}.`,
    );
  }

  const providerService = createProviderOperationService({
    database: connection.database,
    fixtureNamespace,
  });
  const availability = await providerService.registerAvailabilityGate({
    gateId: randomUUID(),
    credentialProfileKey: providerProfile.profile.credentialProfileKey,
    projectKeyDigest: providerProfile.profile.projectKeyDigest,
    endpointClass: "responses",
    state: "available",
    revision: 1,
    notBefore: null,
    reasonCode: "synthetic_shared_b1_gate",
    decisionDigest: digest(`shared-b1-availability:${intent.operation_id}`),
  });
  const attemptService = createConversationRuntimeAttemptService({
    database: connection.database,
    fixtureNamespace,
  });
  const semantic = await attemptService.registerProfileGate({
    profile: providerProfile,
    decision: {
      reasonCode: "synthetic_shared_b1_profile",
      decisionDigest: digest(`shared-b1-semantic:${intent.operation_id}`),
    },
  });
  expect(semantic.status).toBe("registered");
  if (semantic.status !== "registered") {
    throw new Error(`Expected native profile gate, got ${semantic.status}.`);
  }

  const authorityInput: SharedDispatchAuthorityInput = {
    fixtureNamespace,
    principalId: fixture.daniel.id,
    workerId,
    turn: acquired.turn,
    scope: assembled.conversation.scope,
    snapshot: assembled.snapshot,
    readStamp: loaded.readStamp,
  };
  const authority =
    await import("@/server/domain/room/shared-runtime-dispatch-authority");
  const caseBriefReader = (
    await import("@/server/domain/room/shared-runtime-case-brief-store")
  ).readSharedRuntimeCaseBriefForContextUsing;
  let authorityCallbackCount = 0;
  let authorityAuthorizedCount = 0;
  let operationalQuotaScope: string | undefined;
  const authorizeWithInput =
    (
      candidateInput: SharedDispatchAuthorityInput,
    ): ConversationRuntimeBeginDispatchInput["authorizeWithin"] =>
    async (transaction, identity) => {
      authorityCallbackCount += 1;
      const result = await authority.authorizeSharedRuntimeDispatchUsing(
        transaction,
        candidateInput,
        identity,
        caseBriefReader,
      );
      if (result.status !== "authorized") return result;
      authorityAuthorizedCount += 1;
      operationalQuotaScope = result.operationalQuotaScope;
      return { status: "authorized", proof: result.proof };
    };
  const authorizeWithin = authorizeWithInput(authorityInput);
  const countEvidence: ConversationRuntimeBeginDispatchInput["costEvidence"]["countEvidence"] =
    {
      requestDigest: assembled.countEvidence.requestDigest,
      projectionDigest: assembled.countEvidence.projectionDigest,
      inputTokens: assembled.countEvidence.inputTokens,
      method: countMethod,
    };
  const beginInput: ConversationRuntimeBeginDispatchInput = {
    operationId: acquired.turn.operationId,
    nodeId: registered.receipt.firstNode.nodeId,
    snapshotId: assembled.snapshot.snapshotId,
    profile: providerProfile,
    requestKind: "conversation",
    preview: assembled.actualPreview,
    expectedAuthorizationRevision: 1,
    expectedBudgetRevision: 1,
    availability: {
      gateId: availability.gateId,
      revision: availability.revision,
    },
    semantic: { breakerId: semantic.breakerId, revision: semantic.revision },
    costEvidence: {
      countEvidence,
      costPolicyRef: providerProfile.profile.costPolicyRef,
      worstCase: registered.receipt.firstNode.worstCase,
    },
    boundary,
    authorizeWithin,
  };

  return {
    fixture,
    fixtureNamespace,
    triggerId,
    triggerText,
    mayaMessageId,
    mayaText,
    danielMessageId,
    danielText,
    workerId,
    acquired,
    executionStore,
    contextPort,
    loaded,
    assembled,
    providerProfile,
    operationService,
    registered: registered.receipt,
    providerService,
    availability,
    attemptService,
    semantic,
    authorityCallbackCount: () => authorityCallbackCount,
    authorityAuthorizedCount: () => authorityAuthorizedCount,
    operationalQuotaScope: () => operationalQuotaScope,
    sharedMemoryService,
    caseMemoryCapture,
    authorityInput,
    authorizeWithInput,
    beginInput,
    fetch,
  } as const;
}

type SharedDispatchAuthorityInput = Readonly<
  ConversationRuntimeAuthorityConversationInput &
    Readonly<{ fixtureNamespace: string }>
>;

async function readNativeDispatchState(
  connection: DatabaseConnection,
  fixture: Awaited<ReturnType<typeof createSharedDispatchFixture>>,
) {
  const operationId = fixture.acquired.turn.operationId;
  const graphId = fixture.registered.graphId;
  const operation = await connection.pool.query<{
    state: string;
    fence: string;
    worker_id: string | null;
    read_through_seq: string | null;
    updated_at: string;
    shared_case_memory_dependencies: unknown;
  }>(
    `select state, fence::text as fence, worker_id,
            read_through_seq::text as read_through_seq,
            updated_at::text as updated_at,
            shared_case_memory_dependencies
     from shared_runtime_operations
     where fixture_namespace = $1 and operation_id = $2::uuid`,
    [fixture.fixtureNamespace, operationId],
  );
  const intervention = await connection.pool.query<{
    status: string;
    completed_at: string | null;
  }>(
    `select status::text as status, completed_at::text as completed_at
     from ai_interventions
     where fixture_namespace = $1 and id = $2::uuid`,
    [fixture.fixtureNamespace, operationId],
  );
  const reservation = await connection.pool.query<{
    state: string;
    revision: string;
    reserved_input_tokens: string;
    reserved_output_tokens: string;
    reserved_nano_usd: string;
    committed_input_tokens: string;
    committed_output_tokens: string;
    committed_nano_usd: string;
    actual_input_tokens: string;
    actual_output_tokens: string;
    actual_nano_usd: string;
    updated_at: string;
  }>(
    `select state, revision::text as revision,
            reserved_input_tokens::text as reserved_input_tokens,
            reserved_output_tokens::text as reserved_output_tokens,
            reserved_nano_usd::text as reserved_nano_usd,
            committed_input_tokens::text as committed_input_tokens,
            committed_output_tokens::text as committed_output_tokens,
            committed_nano_usd::text as committed_nano_usd,
            actual_input_tokens::text as actual_input_tokens,
            actual_output_tokens::text as actual_output_tokens,
            actual_nano_usd::text as actual_nano_usd,
            updated_at::text as updated_at
     from provider_budget_reservations
     where fixture_namespace = $1 and graph_id = $2::uuid`,
    [fixture.fixtureNamespace, graphId],
  );
  const attempts = await connection.pool.query<{ count: string }>(
    `select count(*)::text as count
     from provider_exposure_attempts
     where fixture_namespace = $1 and graph_id = $2::uuid`,
    [fixture.fixtureNamespace, graphId],
  );
  const admissions = await connection.pool.query<{ count: string }>(
    `select count(*)::text as count
     from provider_runtime_attempt_events as event
     join provider_exposure_attempts as attempt
       on attempt.fixture_namespace = event.fixture_namespace
      and attempt.attempt_id = event.attempt_id
     where attempt.fixture_namespace = $1
       and attempt.graph_id = $2::uuid
       and event.sequence = 0
       and event.kind = 'admission'`,
    [fixture.fixtureNamespace, graphId],
  );
  const operationRow = operation.rows[0];
  const interventionRow = intervention.rows[0];
  const reservationRow = reservation.rows[0];
  const attemptCount = attempts.rows[0]?.count;
  const admissionCount = admissions.rows[0]?.count;
  if (
    operation.rows.length !== 1 ||
    intervention.rows.length !== 1 ||
    reservation.rows.length !== 1 ||
    !operationRow ||
    !interventionRow ||
    !reservationRow ||
    attemptCount === undefined ||
    admissionCount === undefined
  ) {
    throw new Error("Expected complete native Shared dispatch state.");
  }
  return {
    operation: operationRow,
    intervention: interventionRow,
    reservation: reservationRow,
    attemptCount,
    admissionCount,
  };
}

describe("Shared runtime dispatch authority", () => {
  const environment = parseTestDatabaseEnvironment(process.env);
  let connection: DatabaseConnection | undefined;

  beforeAll(() => {
    connection = createDatabaseConnection(environment);
  });

  afterAll(async () => {
    await connection?.close();
  });

  it("authorizes a real Shared first B1 and preserves the active Room context", async () => {
    if (!connection) throw new Error("Database connection is not initialized.");
    const fixture = await createSharedDispatchFixture(
      connection,
      environment,
      "first-b1",
    );
    const issued = await fixture.attemptService.beginDispatch(
      fixture.beginInput,
    );

    expect(issued.status).toBe("issued");
    if (issued.status !== "issued") {
      throw new Error(`Expected native B1 issue, got ${issued.status}.`);
    }
    expect(issued.sendAuthorized).toBe(true);
    expect(fixture.authorityCallbackCount()).toBe(1);
    expect(fixture.operationalQuotaScope()).toBe(
      `case:${fixture.fixture.caseId}`,
    );
    expect(issued.readState().rawInvoked).toBe(false);
    expect(fixture.fetch).not.toHaveBeenCalled();

    const replayed = await fixture.attemptService.beginDispatch(
      fixture.beginInput,
    );
    expect(replayed.status).toBe("replayed");
    if (replayed.status !== "replayed") {
      throw new Error(`Expected native replay, got ${replayed.status}.`);
    }
    expect(replayed.sendAuthorized).toBe(false);
    expect(fixture.authorityCallbackCount()).toBe(1);
    expect(fixture.fetch).not.toHaveBeenCalled();

    const operationResult = await connection.pool.query<{
      state: string;
      fence: string;
      worker_id: string | null;
      read_through_seq: string | null;
    }>(
      `select state, fence::text as fence, worker_id,
              read_through_seq::text as read_through_seq
       from shared_runtime_operations
       where fixture_namespace = $1 and operation_id = $2::uuid`,
      [fixture.fixtureNamespace, fixture.acquired.turn.operationId],
    );
    expect(operationResult.rows).toEqual([
      {
        state: "effect_pending",
        fence: fixture.acquired.turn.authority.fence,
        worker_id: fixture.workerId,
        read_through_seq: fixture.acquired.turn.readThroughSeq,
      },
    ]);
    const interventionResult = await connection.pool.query<{
      status: string;
      completed_at: string | null;
    }>(
      `select status::text, completed_at::text
       from ai_interventions
       where fixture_namespace = $1 and id = $2::uuid`,
      [fixture.fixtureNamespace, fixture.acquired.turn.operationId],
    );
    expect(interventionResult.rows).toEqual([
      { status: "pending", completed_at: null },
    ]);

    const claim = await fixture.executionStore.readClaim({
      principalId: fixture.fixture.daniel.id,
      turn: fixture.acquired.turn,
    });
    expect(claim).toEqual({
      status: "observed",
      claim: {
        operationId: fixture.acquired.turn.operationId,
        threadId: fixture.acquired.turn.threadId,
        epoch: fixture.acquired.turn.epoch,
        fence: fixture.acquired.turn.authority.fence,
        state: "active",
      },
    });

    const reloaded = await fixture.contextPort.load({
      principalId: fixture.fixture.daniel.id,
      turn: fixture.acquired.turn,
      scopeId: `shared-b1-reload-${randomUUID()}`,
    });
    expect(reloaded.status).toBe("allowed");
    if (reloaded.status !== "allowed") {
      throw new Error(
        `Expected effect_pending context load, got ${reloaded.status}.`,
      );
    }
    expect(reloaded.readStamp).toEqual(fixture.loaded.readStamp);
    expect(reloaded.messages).toEqual(fixture.loaded.messages);

    const readTools =
      await import("@/server/ai/conversation-runtime/scoped-read-tools");
    const tools = readTools.createScopedConversationReadTools({
      sourcePort: fixture.contextPort.sourcePort,
      principalId: fixture.fixture.daniel.id,
      turn: fixture.acquired.turn,
      scope: reloaded.scope,
      readStamp: reloaded.readStamp,
      limits: {
        scanPageSources: 8,
        maxSearchResults: 4,
        excerptCodePoints: 256,
        readPageCodePoints: 512,
        maxQueryCodePoints: 128,
        maxCursorBytes: 2_048,
      },
    });
    const search = await tools.searchHistory(
      { query: fixture.mayaText, cursor: null },
      {
        turn: fixture.acquired.turn,
        scope: reloaded.scope,
        attemptId: issued.receipt.attemptId,
        callId: randomUUID(),
      },
    );
    expect(search.status).toBe("ok");
    expect(search.items).toContainEqual(
      expect.objectContaining({
        ref: expect.objectContaining({ sourceId: fixture.mayaMessageId }),
        text: expect.stringContaining(fixture.mayaText),
      }),
    );
  }, 120_000);

  it("rejects mismatched Shared B1 identities without marking effect", async () => {
    if (!connection) throw new Error("Database connection is not initialized.");
    const fixture = await createSharedDispatchFixture(
      connection,
      environment,
      "identity-rejections",
    );
    const initialState = await readNativeDispatchState(connection, fixture);
    expect(initialState.operation.state).toBe("preparing");
    expect(initialState.intervention.status).toBe("pending");
    expect(initialState.attemptCount).toBe("0");
    expect(initialState.admissionCount).toBe("0");

    const originalInput = fixture.authorityInput;
    const personalTurn: SharedDispatchAuthorityInput["turn"] = {
      ...originalInput.turn,
      mode: "personal",
      participants: [fixture.fixture.daniel.id],
      trigger: { ...originalInput.turn.trigger, kind: "personal_send" },
    };
    const wrongFenceTurn: SharedDispatchAuthorityInput["turn"] = {
      ...originalInput.turn,
      authority: {
        ...originalInput.turn.authority,
        fence: (BigInt(originalInput.turn.authority.fence) + 1n).toString(),
      },
    };
    const wrongTurnOperation: SharedDispatchAuthorityInput["turn"] = {
      ...originalInput.turn,
      operationId: randomUUID(),
    };
    const wrongMayaRef = originalInput.scope.dependencyRefs.find(
      (ref) => ref.sourceId === fixture.mayaMessageId,
    );
    if (!wrongMayaRef) {
      throw new Error("Expected Maya's non-trigger Room dependency.");
    }
    const mismatchedMayaRef = {
      ...wrongMayaRef,
      revision: (BigInt(wrongMayaRef.revision) + 1n).toString(),
    };
    const mismatchedRefs = originalInput.scope.dependencyRefs.map((ref) =>
      ref.sourceId === fixture.mayaMessageId ? mismatchedMayaRef : ref,
    );
    const mismatchedSnapshot = {
      ...originalInput.snapshot,
      dependencies: mismatchedRefs,
      messages: originalInput.snapshot.messages.map((message) =>
        message.sourceRef?.sourceId === fixture.mayaMessageId
          ? { ...message, sourceRef: mismatchedMayaRef }
          : message,
      ),
    };
    const rejectedInputs: ReadonlyArray<
      Readonly<{ label: string; input: SharedDispatchAuthorityInput }>
    > = [
      {
        label: "valid but wrong actor",
        input: {
          ...originalInput,
          principalId: fixture.fixture.maya.id,
        },
      },
      {
        label: "valid Personal turn",
        input: { ...originalInput, turn: personalTurn },
      },
      {
        label: "malformed UUID",
        input: {
          ...originalInput,
          turn: {
            ...originalInput.turn,
            threadId: "not-a-uuid",
            trigger: {
              ...originalInput.turn.trigger,
              source: {
                ...originalInput.turn.trigger.source,
                threadId: "not-a-uuid",
              },
            },
          },
        },
      },
      {
        label: "wrong operation identity",
        input: { ...originalInput, turn: wrongTurnOperation },
      },
      {
        label: "wrong worker",
        input: { ...originalInput, workerId: `${fixture.workerId}-other` },
      },
      {
        label: "wrong fence",
        input: { ...originalInput, turn: wrongFenceTurn },
      },
      {
        label: "non-trigger dependency revision mismatch",
        input: {
          ...originalInput,
          scope: { ...originalInput.scope, dependencyRefs: mismatchedRefs },
          snapshot: mismatchedSnapshot,
        },
      },
    ];

    for (const rejected of rejectedInputs) {
      const result = await fixture.attemptService.beginDispatch({
        ...fixture.beginInput,
        authorizeWithin: fixture.authorizeWithInput(rejected.input),
      });
      expect(result.status, rejected.label).toBe("denied");
      expect(await readNativeDispatchState(connection, fixture)).toEqual(
        initialState,
      );
      expect(fixture.fetch).not.toHaveBeenCalled();
    }
    expect(fixture.authorityCallbackCount()).toBe(rejectedInputs.length);
    expect(fixture.authorityAuthorizedCount()).toBe(0);
  }, 120_000);

  it("rejects Shared B1 after a real source withdrawal", async () => {
    if (!connection) throw new Error("Database connection is not initialized.");
    const fixture = await createSharedDispatchFixture(
      connection,
      environment,
      "source-withdrawal",
    );
    const initialState = await readNativeDispatchState(connection, fixture);
    const sourceResult = await connection.pool.query<{
      version: string;
      source_author_future_use_version: string;
      source_author_future_use_state: string;
    }>(
      `select version::text as version,
              source_author_future_use_version::text as source_author_future_use_version,
              source_author_future_use_state
       from room_messages
       where fixture_namespace = $1 and case_id = $2::uuid and id = $3::uuid`,
      [fixture.fixtureNamespace, fixture.fixture.caseId, fixture.mayaMessageId],
    );
    const source = sourceResult.rows[0];
    if (
      !source ||
      source.source_author_future_use_state !== "eligible" ||
      !Number.isSafeInteger(Number(source.version)) ||
      !Number.isSafeInteger(Number(source.source_author_future_use_version))
    ) {
      throw new Error("Expected an eligible Maya source for real withdrawal.");
    }
    const futureUse = createRoomMessageFutureAiUseService({
      database: connection.database,
      fixtureNamespace: fixture.fixtureNamespace,
      now: () => now,
    });
    const withdrawal = await futureUse.withdrawFutureUse(
      fixture.fixture.maya.id,
      fixture.fixture.caseId,
      fixture.mayaMessageId,
      {
        expectedMessageVersion: Number(source.version),
        expectedFutureUseVersion: Number(
          source.source_author_future_use_version,
        ),
        expectedFutureUseState: "eligible",
        expectedCompatibilityRevision: sharedAiSourceTimeCompatibilityRevision,
        idempotencyKey: `shared-b1-real-withdraw-${randomUUID()}`,
      },
    );
    expect(withdrawal.withdrawal.sourceAuthorFutureUseState).toBe("withdrawn");

    const result = await fixture.attemptService.beginDispatch(
      fixture.beginInput,
    );
    expect(result.status).toBe("denied");
    expect(await readNativeDispatchState(connection, fixture)).toEqual(
      initialState,
    );
    expect(fixture.authorityCallbackCount()).toBe(1);
    expect(fixture.authorityAuthorizedCount()).toBe(0);
    expect(fixture.fetch).not.toHaveBeenCalled();
  }, 120_000);

  it("captures approved same-Case Memory atomically on the first v2 B1", async () => {
    if (!connection) throw new Error("Database connection is not initialized.");
    const fixture = await createSharedDispatchFixture(
      connection,
      environment,
      "case-memory-first-b1",
      {
        runtimeRevision: "ecr_shared_runtime_v2",
        approvedCaseMemory: true,
      },
    );
    const capture = fixture.caseMemoryCapture;
    if (!capture) throw new Error("Expected a real approved Case capture.");
    const initialState = await readNativeDispatchState(connection, fixture);
    expect(initialState.operation.state).toBe("preparing");
    expect(initialState.operation.shared_case_memory_dependencies).toBeNull();
    expect(initialState.attemptCount).toBe("0");
    expect(initialState.admissionCount).toBe("0");

    const mismatchedCapture = {
      ...capture,
      approvalReceiptId: randomUUID(),
    };
    const mismatchedSnapshotInput: SharedDispatchAuthorityInput = {
      ...fixture.authorityInput,
      scope: {
        ...fixture.authorityInput.scope,
        sharedCaseMemory: [mismatchedCapture],
      },
    };
    const mismatchedSnapshotResult = await fixture.attemptService.beginDispatch(
      {
        ...fixture.beginInput,
        authorizeWithin: fixture.authorizeWithInput(mismatchedSnapshotInput),
      },
    );
    expect(mismatchedSnapshotResult.status).toBe("denied");
    expect(await readNativeDispatchState(connection, fixture)).toEqual(
      initialState,
    );

    const wrongReceiptInput: SharedDispatchAuthorityInput = {
      ...fixture.authorityInput,
      scope: {
        ...fixture.authorityInput.scope,
        sharedCaseMemory: [mismatchedCapture],
      },
      snapshot: {
        ...fixture.authorityInput.snapshot,
        blocks: {
          ...fixture.authorityInput.snapshot.blocks,
          sharedCaseMemory: [mismatchedCapture],
        },
      },
    };
    const wrongReceiptResult = await fixture.attemptService.beginDispatch({
      ...fixture.beginInput,
      authorizeWithin: fixture.authorizeWithInput(wrongReceiptInput),
    });
    expect(wrongReceiptResult.status).toBe("denied");
    expect(await readNativeDispatchState(connection, fixture)).toEqual(
      initialState,
    );

    const staleBudget = await fixture.attemptService.beginDispatch({
      ...fixture.beginInput,
      expectedBudgetRevision: 2,
    });
    expect(staleBudget.status).toBe("conflict");
    expect(await readNativeDispatchState(connection, fixture)).toEqual(
      initialState,
    );
    expect(fixture.fetch).not.toHaveBeenCalled();

    const issued = await fixture.attemptService.beginDispatch(
      fixture.beginInput,
    );
    expect(issued.status).toBe("issued");
    if (issued.status !== "issued") {
      throw new Error(`Expected v2 first B1 issue, got ${issued.status}.`);
    }
    const committed = await readNativeDispatchState(connection, fixture);
    expect(committed.operation.state).toBe("effect_pending");
    expect(committed.operation.shared_case_memory_dependencies).toEqual([
      {
        itemId: capture.itemId,
        itemVersion: capture.itemVersion,
        approvalReceiptId: capture.approvalReceiptId,
        contentHash: capture.contentHash,
      },
    ]);
    expect(committed.attemptCount).toBe("1");
    expect(committed.admissionCount).toBe("1");
    expect(fixture.authorityCallbackCount()).toBe(4);
    expect(fixture.authorityAuthorizedCount()).toBe(2);
    expect(fixture.fetch).not.toHaveBeenCalled();

    const emptyFixture = await createSharedDispatchFixture(
      connection,
      environment,
      "case-memory-empty-b1",
      {
        runtimeRevision: "ecr_shared_runtime_v2",
        explicitEmptyCaseMemory: true,
      },
    );
    expect(emptyFixture.assembled.snapshot.blocks.sharedCaseMemory).toEqual([]);
    const emptyIssued = await emptyFixture.attemptService.beginDispatch(
      emptyFixture.beginInput,
    );
    expect(emptyIssued.status).toBe("issued");
    const emptyCommitted = await readNativeDispatchState(
      connection,
      emptyFixture,
    );
    expect(emptyCommitted.operation.shared_case_memory_dependencies).toEqual(
      [],
    );
    expect(emptyCommitted.attemptCount).toBe("1");
    expect(emptyFixture.fetch).not.toHaveBeenCalled();

    const withdrawnFixture = await createSharedDispatchFixture(
      connection,
      environment,
      "case-memory-withdrawn-b1",
      {
        runtimeRevision: "ecr_shared_runtime_v2",
        approvedCaseMemory: true,
      },
    );
    const withdrawnCapture = withdrawnFixture.caseMemoryCapture;
    const memory = withdrawnFixture.sharedMemoryService;
    if (!withdrawnCapture || !memory) {
      throw new Error("Expected the approved Memory withdrawal fixture.");
    }
    await memory.withdrawItem(
      withdrawnFixture.fixture.maya.id,
      withdrawnFixture.fixture.caseId,
      withdrawnCapture.itemId,
      {
        expectedItemVersion: withdrawnCapture.itemVersion,
        idempotencyKey: `shared-b1-withdraw-${randomUUID()}`,
      },
    );
    const withdrawnBeforeDispatch = await readNativeDispatchState(
      connection,
      withdrawnFixture,
    );
    expect(withdrawnBeforeDispatch.operation.state).toBe("preparing");
    expect(
      withdrawnBeforeDispatch.operation.shared_case_memory_dependencies,
    ).toBeNull();
    expect(withdrawnBeforeDispatch.attemptCount).toBe("0");
    const deniedAfterWithdrawal =
      await withdrawnFixture.attemptService.beginDispatch(
        withdrawnFixture.beginInput,
      );
    expect(deniedAfterWithdrawal.status).toBe("denied");
    expect(await readNativeDispatchState(connection, withdrawnFixture)).toEqual(
      withdrawnBeforeDispatch,
    );
    expect(withdrawnFixture.fetch).not.toHaveBeenCalled();
  }, 120_000);

  it("rolls back Shared authority when native admission rejects a stale budget revision", async () => {
    if (!connection) throw new Error("Database connection is not initialized.");
    const fixture = await createSharedDispatchFixture(
      connection,
      environment,
      "stale-budget-rollback",
    );
    const initialState = await readNativeDispatchState(connection, fixture);
    expect(initialState.operation.state).toBe("preparing");
    expect(initialState.intervention.status).toBe("pending");
    expect(initialState.attemptCount).toBe("0");
    expect(initialState.admissionCount).toBe("0");

    const result = await fixture.attemptService.beginDispatch({
      ...fixture.beginInput,
      expectedBudgetRevision: 2,
    });
    expect(result.status).toBe("conflict");
    expect(fixture.authorityCallbackCount()).toBe(1);
    expect(fixture.authorityAuthorizedCount()).toBe(1);
    expect(fixture.operationalQuotaScope()).toBe(
      `case:${fixture.fixture.caseId}`,
    );
    expect(await readNativeDispatchState(connection, fixture)).toEqual(
      initialState,
    );
    expect(fixture.fetch).not.toHaveBeenCalled();
  }, 120_000);
});
