import { createHash, randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { drizzle } from "drizzle-orm/node-postgres";

import {
  assembleConversationContext,
  prepareConversationContinuation,
  type ConversationContextCountInput,
} from "@/server/ai/conversation-runtime/conversation-context-assembler";
import { captureCompletedToolFrame } from "@/server/ai/conversation-runtime/openai-conversation-replay";
import {
  sharedCaseMemoryProjectionSchema,
  type ContextSnapshot,
  type SharedCaseMemoryProjection,
} from "@/server/ai/conversation-runtime/contracts/context";
import { toolResultSchema } from "@/server/ai/conversation-runtime/contracts/read-tools";
import { createFakeModelAdapter } from "@/server/ai/fake/fake-model-adapter";
import type { ConversationRuntimeAuthorizeIdentity } from "@/server/ai/conversation-runtime/contracts/attempt-admission";
import type {
  ConversationRuntimeBeginDispatchInput,
  ConversationRuntimeTransaction,
} from "@/server/runtime/conversation-runtime-authority-port";
import { createRecordedModelAdapter } from "@/server/ai/runtime/model-execution-receipt";
import type { ConversationRuntimeCompactionSource } from "@/server/ai/conversation-runtime/contracts/compaction";
import type { ConversationRuntimeAuthorityPort } from "@/server/runtime/conversation-runtime-authority-port";
import type { ConversationRuntimeCheckpointPort } from "@/server/runtime/conversation-runtime-checkpoint-port";
import { executeOpenAISummary } from "@/server/ai/conversation-runtime/openai-provider";
import { runOpenClawConversationTurn } from "@/server/ai/conversation-runtime/openclaw-loop-bridge";
import type { ProviderRequestPreview } from "@/server/ai/conversation-runtime/openai-conversation-replay";
import { createScopedConversationReadTools } from "@/server/ai/conversation-runtime/scoped-read-tools";
import {
  runOpenClawCompaction,
  type OpenClawCompactionAttemptInput,
  type OpenClawCompactionPromptFormat,
} from "@/server/ai/conversation-runtime/openclaw-compaction-bridge";
import {
  planConversationCompaction,
  type ConversationCompactionRetention,
} from "@/server/ai/conversation-runtime/openclaw-compaction-planner";
import { freezeConversationRuntimeProviderProfile } from "@/server/ai/conversation-runtime/provider-request-binding";
import {
  createHardenedOpenAIResponsesRawBoundary,
  hardenedOpenAISDKVersion,
} from "@/server/ai/openai/hardened-openai-responses-boundary";
import { parseTestDatabaseEnvironment } from "@/server/config/database-environment";
import {
  sharedAiSourceTimeCompatibilityRevision,
  sharedAiSourceTimeSelectorRevision,
} from "@/server/config/shared-ai-source-time-environment";
import {
  createDatabaseConnection,
  type DatabaseConnection,
} from "@/server/data/database";
import * as schema from "@/server/data/schema";
import { createSharedRuntimeContextPort } from "@/server/domain/room/shared-runtime-context-port";
import { createSharedRuntimeExecutionStore } from "@/server/domain/room/shared-runtime-execution-store";
import { createRoomService } from "@/server/domain/room/room-service";
import { createSharedInterventionService } from "@/server/domain/room/shared-intervention-service";
import { createRoomMessageFutureAiUseService } from "@/server/domain/room/room-message-future-ai-use-service";
import { createSharedMemoryService } from "@/server/domain/memory/shared-memory-service";
import { readCurrentCaseApprovedSharedMemoryPerspectiveForRoomUsing } from "@/server/domain/memory/shared-memory-compiler";
import { sharedRuntimeProviderScopeKeyDigest } from "@/server/domain/room/shared-runtime-provider-scope";
import { createSharedRuntimeCheckpointStore } from "@/server/domain/room/shared-runtime-checkpoint-store";
import { createSharedRuntimeAuthorityPort } from "@/server/domain/room/shared-runtime-authority-port";
import { sharedRuntimeCheckpointSummaryDigest } from "@/server/domain/room/shared-runtime-compaction-contract";
import { personalWireInput } from "../fixtures/conversation-runtime/wire";
import { createActiveRoomHarness } from "./support/active-room-harness";
import { createRegistryMemoryFixture } from "./support/context-registry-fixture";
import {
  createConversationRuntimeOperationService,
  loadConversationRuntimeNodeUsing,
} from "@/server/runtime/conversation-runtime-operation-service";
import { createConversationRuntimeNodeService } from "@/server/runtime/conversation-runtime-node-service";
import { createConversationRuntimeAttemptService } from "@/server/runtime/conversation-runtime-attempt-service";
import { createProviderOperationService } from "@/server/runtime/provider-operation-service";
import { createDatabaseModelExecutionReceiptWriter } from "@/server/runtime/model-execution-repository";

const syntheticApiKey = "synthetic-shared-compaction-key";
const observedAt = "2026-11-11T16:00:00.000Z";

function digest(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function summaryOutput(text: string) {
  return [
    {
      id: `msg_${randomUUID().replaceAll("-", "")}`,
      type: "message",
      role: "assistant",
      status: "completed",
      content: [{ type: "output_text", text, annotations: [] }],
    },
  ];
}

function collectStrings(value: unknown): string[] {
  if (typeof value === "string") {
    try {
      const parsed: unknown = JSON.parse(value);
      if (
        Array.isArray(parsed) ||
        (typeof parsed === "object" && parsed !== null)
      ) {
        return collectStrings(parsed);
      }
    } catch {
      // Plain wire text is already a leaf.
    }
    return [value];
  }
  if (Array.isArray(value))
    return value.flatMap((entry) => collectStrings(entry));
  if (typeof value !== "object" || value === null) return [];
  return Object.values(value).flatMap((entry) => collectStrings(entry));
}

function parseConversationWireMessageEnvelopes(
  input: unknown,
): Record<string, unknown>[] {
  if (!Array.isArray(input)) {
    throw new Error("Expected the serialized provider input array.");
  }
  return input.map((item) => {
    if (
      typeof item !== "object" ||
      item === null ||
      !("type" in item) ||
      item.type !== "message" ||
      !("content" in item) ||
      typeof item.content !== "string"
    ) {
      throw new Error("Expected a conversation message wire item.");
    }
    const envelope: unknown = JSON.parse(item.content);
    if (
      typeof envelope !== "object" ||
      envelope === null ||
      Array.isArray(envelope)
    ) {
      throw new Error("Expected a serialized conversation message envelope.");
    }
    return envelope as Record<string, unknown>;
  });
}

type SharedContextPort = ReturnType<typeof createSharedRuntimeContextPort>;
type SharedContextLoad = Awaited<ReturnType<SharedContextPort["load"]>>;
type AllowedSharedContext = Extract<SharedContextLoad, { status: "allowed" }>;
type SharedActiveFixture = Awaited<ReturnType<typeof createActiveRoomHarness>>;
type SharedLegacyConversePublisher = Awaited<
  ReturnType<typeof createSharedLegacyConversePublisher>
>;
type SharedLegacyPublication = Awaited<
  ReturnType<SharedLegacyConversePublisher["publish"]>
>;

async function createSharedLegacyConversePublisher(input: {
  connection: DatabaseConnection;
  fixture: SharedActiveFixture;
  fixtureNamespace: string;
}) {
  const { connection, fixture, fixtureNamespace } = input;
  const sourceTimeEnvironment = {
    mode: "enforced" as const,
    expectedCompatibilityRevision: sharedAiSourceTimeCompatibilityRevision,
    selectorRevision: sharedAiSourceTimeSelectorRevision,
  };
  const legacyRoomService = createRoomService({
    database: connection.database,
    fixtureNamespace,
    cursorSecret: fixture.cursorSecret,
    now: () => new Date(observedAt),
    sharedRuntimeHistoryPolicy: "ecr_shared_history/1",
    sourceTimeEnvironment,
  });
  const fakeAdapter = createFakeModelAdapter({ fixture: "success" });
  let providerInvocationCount = 0;
  const recordedAdapter = createRecordedModelAdapter({
    adapter: {
      invoke: async (request, abortSignal, invocation) => {
        providerInvocationCount += 1;
        return fakeAdapter.invoke(request, abortSignal, invocation);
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
  const interventionService = createSharedInterventionService({
    database: connection.database,
    fixtureNamespace,
    now: () => new Date(observedAt),
    modelAdapterFactory: () => recordedAdapter,
    sourceTimeRuntime: { ...sourceTimeEnvironment, modelProvider: "fake" },
  });

  return {
    providerInvocationCount: () => providerInvocationCount,
    async publish(publishInput: {
      actorId: string;
      idempotencyKey: string;
      text: string;
    }) {
      const currentRoom = await fixture.room.getRoom(
        publishInput.actorId,
        fixture.caseId,
      );
      const mentionId = randomUUID();
      const mention = await legacyRoomService.sendMessage(
        publishInput.actorId,
        fixture.caseId,
        {
          text: publishInput.text,
          clientMessageId: mentionId,
          expectedRoomVersion: currentRoom.roomVersion,
          facilitatorRequested: true,
          idempotencyKey: `${publishInput.idempotencyKey}-mention`,
        },
      );
      const result = await interventionService.request(
        publishInput.actorId,
        fixture.caseId,
        {
          directMentionMessageId: mentionId,
          expectedRoomVersion: mention.room.roomVersion,
          expectedCharterVersion: mention.room.charter.version,
          idempotencyKey: `${publishInput.idempotencyKey}-operation`,
        },
      );
      if (!result) {
        throw new Error("Expected the true legacy Converse operation.");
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
        throw new Error("Expected a displayed Converse publication.");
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
        throw new Error("Expected nonempty displayed Converse text.");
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
      const nativeIntent = await connection.pool.query<{
        operation_id: string;
      }>(
        `select operation_id::text
         from shared_runtime_operations
         where fixture_namespace = $1 and case_id = $2::uuid
           and source_message_id = $3::uuid`,
        [fixtureNamespace, fixture.caseId, mentionId],
      );
      expect(nativeIntent.rows).toHaveLength(0);

      return {
        mentionId,
        mentionText: publishInput.text,
        operationId: operation.id,
        manifestId: operation.manifest_id,
        message,
      } as const;
    },
  };
}

async function createSharedRoomTurn(input: {
  connection: DatabaseConnection;
  environment: ReturnType<typeof parseTestDatabaseEnvironment>;
  suffix: string;
  history: readonly Readonly<{ author: "maya" | "daniel"; text: string }>[];
  triggerText?: string;
  fixture?: SharedActiveFixture;
  runtimeRevision?: string;
  beforeTrigger?: (input: {
    connection: DatabaseConnection;
    fixture: SharedActiveFixture;
    fixtureNamespace: string;
    suffix: string;
  }) => Promise<void>;
}) {
  const { connection, environment, suffix, history } = input;
  const database = connection.database;
  const fixtureNamespace = `${environment.DEMO_FIXTURE_NAMESPACE}-shared-compaction-${suffix}`;
  const fixture =
    input.fixture ??
    (await createActiveRoomHarness({
      connection,
      fixtureNamespace,
      now: new Date(observedAt),
      keyPrefix: `shared-compaction-${suffix}`,
    }));
  const roomService = createRoomService({
    database,
    fixtureNamespace,
    cursorSecret: fixture.cursorSecret,
    now: () => new Date(observedAt),
    sharedRuntimeHistoryPolicy: "ecr_shared_history/1",
    sharedRuntimeAdmission: {
      runtimeRevision: input.runtimeRevision ?? "shared-runtime-compaction/1",
      policyRevision: "shared-policy-compaction/1",
    },
  });

  let expectedRoomVersion = fixture.generated.result.roomVersion;
  if (input.fixture !== undefined) {
    expectedRoomVersion = (
      await fixture.room.getRoom(fixture.maya.id, fixture.caseId)
    ).roomVersion;
  }
  const historyIds: string[] = [];
  for (const [index, message] of history.entries()) {
    if (message.text.length > 4_000) {
      throw new Error("Shared compaction fixture message exceeds 4000 chars.");
    }
    const messageId = randomUUID();
    const authorId =
      message.author === "maya" ? fixture.maya.id : fixture.daniel.id;
    const sent = await roomService.sendMessage(authorId, fixture.caseId, {
      text: message.text,
      clientMessageId: messageId,
      expectedRoomVersion,
      idempotencyKey: `shared-compaction-${suffix}-history-${index}`,
    });
    historyIds.push(messageId);
    expectedRoomVersion = sent.room.roomVersion;
  }

  if (input.beforeTrigger) {
    await input.beforeTrigger({
      connection,
      fixture,
      fixtureNamespace,
      suffix,
    });
    const currentRoom = await fixture.room.getRoom(
      fixture.daniel.id,
      fixture.caseId,
    );
    expectedRoomVersion = currentRoom.roomVersion;
  }

  const triggerId = randomUUID();
  const triggerText =
    input.triggerText ??
    `@Emorapy, answer from the approved Room history ${suffix}.`;
  await roomService.sendMessage(fixture.daniel.id, fixture.caseId, {
    text: triggerText,
    clientMessageId: triggerId,
    expectedRoomVersion,
    facilitatorRequested: true,
    requestKind: "direct_conversation",
    idempotencyKey: `shared-compaction-${suffix}-mention`,
  });

  const intentResult = await connection.pool.query<{
    operation_id: string;
    room_id: string;
    epoch: string;
  }>(
    `select operation.operation_id::text as operation_id,
            operation.room_id::text as room_id,
            operation.epoch::text as epoch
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

  const workerId = `shared-compaction-worker-${suffix}`;
  const executionStore = createSharedRuntimeExecutionStore({
    database,
    fixtureNamespace,
    leaseDurationMs: 60_000,
  });
  const acquired = await executionStore.acquire({
    principalId: fixture.daniel.id,
    roomId: intent.room_id,
    operationId: intent.operation_id,
    workerId,
  });
  if (acquired.status !== "acquired") {
    throw new Error(`Expected a real Shared C1, got ${acquired.status}.`);
  }

  const contextPort = createSharedRuntimeContextPort({
    database,
    fixtureNamespace,
    sourceContentReadBatchSize: 4,
  });
  const loaded = await contextPort.load({
    principalId: fixture.daniel.id,
    turn: acquired.turn,
    scopeId: `shared-compaction-scope-${suffix}`,
  });
  if (loaded.status !== "allowed") {
    throw new Error(`Expected Shared Context, got ${loaded.status}.`);
  }

  return {
    database,
    fixtureNamespace,
    fixture,
    historyIds,
    triggerId,
    triggerText,
    workerId,
    acquired,
    contextPort,
    loaded,
  };
}

async function createApprovedSharedCaseMemoryCapture(input: {
  connection: DatabaseConnection;
  fixtureNamespace: string;
  fixture: Awaited<ReturnType<typeof createRegistryMemoryFixture>>;
  keyPrefix: string;
}): Promise<SharedCaseMemoryProjection> {
  const now = new Date();
  const memory = createSharedMemoryService({
    database: input.connection.database,
    fixtureNamespace: input.fixtureNamespace,
    now: () => now,
    decisionTokenSecret: `${syntheticApiKey}-decision`,
    decisionTokenEnvironment: "test",
  });
  const created = await memory.createProposal(
    input.fixture.maya.id,
    input.fixture.caseId,
    {
      expectedPrivateProposalVersion:
        input.fixture.mayaLearning.approvedProposal.version,
      target: "case_limited_perspective",
      idempotencyKey: `${input.keyPrefix}-create-case-memory`,
    },
  );
  const proposal = created.memory.private.proposal;
  if (!proposal) throw new Error("Expected a Shared Case Memory proposal.");
  const approved = await memory.decideProposal(
    input.fixture.maya.id,
    input.fixture.caseId,
    proposal.id,
    {
      expectedProposalVersion: proposal.version,
      decision: "source_approve",
      idempotencyKey: `${input.keyPrefix}-approve-case-memory`,
    },
  );
  const items = await input.connection.pool.query<{
    id: string;
    current_version: string;
    relationship_id: string;
  }>(
    `select id::text, current_version::text, relationship_id::text
     from shared_memory_items
     where fixture_namespace = $1 and proposal_id = $2::uuid`,
    [input.fixtureNamespace, proposal.id],
  );
  const item = items.rows[0];
  const itemVersion = Number(item?.current_version);
  if (
    items.rows.length !== 1 ||
    !item ||
    !Number.isSafeInteger(itemVersion) ||
    itemVersion < 1
  ) {
    throw new Error("Expected one current approved Shared Memory item.");
  }
  const room = await input.fixture.room.getRoom(
    input.fixture.maya.id,
    input.fixture.caseId,
  );
  const projection =
    await readCurrentCaseApprovedSharedMemoryPerspectiveForRoomUsing(
      input.connection.database,
      {
        fixtureNamespace: input.fixtureNamespace,
        roomId: room.roomId,
        relationshipId: item.relationship_id,
        caseId: input.fixture.caseId,
        participantUserIds: [input.fixture.maya.id, input.fixture.daniel.id],
        itemId: item.id,
        itemVersion,
        currentTime: now,
      },
    );
  if (!projection) {
    throw new Error("Expected the current approved same-Case perspective.");
  }
  return sharedCaseMemoryProjectionSchema.parse({
    schemaVersion: "shared_case_memory/1",
    itemId: projection.itemId,
    itemVersion: projection.itemVersion,
    approvalReceiptId: approved.receipt.operationId,
    caseId: input.fixture.caseId,
    relationshipId: item.relationship_id,
    authorUserId: projection.authorUserId,
    expiresAt: projection.expiresAt,
    exactText: projection.exactText,
    contentHash: digest(projection.exactText),
    purpose: "repair_conversation",
  });
}

async function createSharedToolCaseMemoryFixture(input: {
  connection: DatabaseConnection;
  environment: ReturnType<typeof parseTestDatabaseEnvironment>;
  suffix: string;
  approvedCapture: boolean;
}) {
  const fixtureNamespace = `${input.environment.DEMO_FIXTURE_NAMESPACE}-shared-compaction-${input.suffix}`;
  const fixture = await createRegistryMemoryFixture({
    connection: input.connection,
    fixtureNamespace,
    now: new Date(observedAt),
    keyPrefix: `shared-compaction-${input.suffix}`,
  });
  const capture = input.approvedCapture
    ? await createApprovedSharedCaseMemoryCapture({
        connection: input.connection,
        fixtureNamespace,
        fixture,
        keyPrefix: `shared-compaction-${input.suffix}`,
      })
    : null;
  return {
    fixture,
    sharedCaseMemory: capture === null ? [] : [capture],
  } as const;
}

function includeSharedCaseMemory(
  loaded: AllowedSharedContext,
  sharedCaseMemory: readonly SharedCaseMemoryProjection[],
): AllowedSharedContext {
  return {
    ...loaded,
    scope: {
      ...loaded.scope,
      sharedCaseMemory: [...sharedCaseMemory],
    },
  };
}

function expectedSharedProjectedToolResult(input: {
  callId: string;
  sourceRef: AllowedSharedContext["scope"]["dependencyRefs"][number];
  participants: readonly string[];
  text: string;
}) {
  if (
    input.sourceRef.author.kind !== "human" ||
    input.sourceRef.author.actorId === null
  ) {
    throw new Error("Expected a human source for Shared tool projection.");
  }
  const participantIndex = [...input.participants]
    .sort()
    .indexOf(input.sourceRef.author.actorId);
  if (participantIndex < 0) {
    throw new Error("Expected the source author in the Shared audience.");
  }
  return {
    callId: input.callId,
    status: "ok",
    items: [
      {
        ref: {
          sourceId: input.sourceRef.sourceId,
          revision: input.sourceRef.revision,
          author: {
            kind: "human",
            actorId: participantIndex === 0 ? "participant_a" : "participant_b",
          },
        },
        text: input.text,
        isExcerpt: false,
        nextCursor: null,
      },
    ],
    nextCursor: null,
    truncated: false,
    reason: null,
  };
}

function createSharedCountInput(): ConversationContextCountInput {
  // Fixture-only serialized-byte estimate; it does not claim token-metering accuracy.
  return async (projection) => ({
    status: "counted",
    requestDigest: projection.requestDigest,
    projectionDigest: projection.projectionDigest,
    inputTokens:
      Buffer.byteLength(JSON.stringify(projection.request), "utf8") + 512,
    method: "conservative_estimate",
  });
}

async function planSharedContext(input: {
  loaded: AllowedSharedContext;
  turn: Parameters<typeof assembleConversationContext>[0]["turn"];
  profile: ReturnType<typeof personalWireInput>["profile"];
  policy: Parameters<typeof assembleConversationContext>[0]["policy"];
  budgetProfile: Parameters<
    typeof assembleConversationContext
  >[0]["budgetProfile"];
  countInput: ConversationContextCountInput;
  safetyIdentifier: string;
  snapshotId: string;
  keepRecentTokens: number;
  retentionRevision: string;
}) {
  const assembly = await assembleConversationContext(
    {
      turn: input.turn,
      scope: input.loaded.scope,
      checkpoint: input.loaded.checkpoint,
      messages: input.loaded.messages,
      readStamp: input.loaded.readStamp,
      policy: input.policy,
      profile: input.profile,
      safetyIdentifier: input.safetyIdentifier,
      snapshotId: input.snapshotId,
      assembledAt: observedAt,
      budgetProfile: input.budgetProfile,
    },
    { countInput: input.countInput },
  );
  if (assembly.status !== "needs_compaction") {
    const measuredInputTokens =
      assembly.status === "ready"
        ? assembly.countEvidence.inputTokens
        : "unavailable";
    throw new Error(
      `Expected real pressure, got ${assembly.status}; measuredInputTokens=${measuredInputTokens}.`,
    );
  }
  const retention: ConversationCompactionRetention = {
    revision: input.retentionRevision,
    reserveTokens: 128,
    keepRecentTokens: input.keepRecentTokens,
  };
  const plan = await planConversationCompaction(assembly, retention);
  if (plan.status !== "planned") {
    throw new Error(`Expected a real compaction plan, got ${plan.status}.`);
  }
  const plannedPhases: Array<"history" | "turn_prefix"> = [];
  if (
    plan.messagesToSummarize.length > 0 ||
    !(plan.isSplitTurn && plan.turnPrefixMessages.length > 0)
  ) {
    plannedPhases.push("history");
  }
  if (plan.isSplitTurn && plan.turnPrefixMessages.length > 0) {
    plannedPhases.push("turn_prefix");
  }
  return { assembly, plan, plannedPhases, retention };
}

type SharedRoomTurn = Awaited<ReturnType<typeof createSharedRoomTurn>>;
type PlannedSharedCompaction = Extract<
  Awaited<ReturnType<typeof planConversationCompaction>>,
  { status: "planned" }
>;
type SharedSummaryPhaseResult = Readonly<{
  phase: "history" | "turn_prefix";
  nodeId: string;
  attemptId: string;
  resultEventDigest: string;
  worstCase: Readonly<{
    inputTokens: number;
    outputTokens: number;
    nanoUsd: number;
  }>;
  outcome: Awaited<ReturnType<typeof executeOpenAISummary>>;
}>;

type SharedSummaryRunnerRegistration = Awaited<
  ReturnType<
    ReturnType<typeof createConversationRuntimeOperationService>["register"]
  >
>;
type SharedSummaryBeforeDispatchInput = Readonly<{
  dispatchInput: ConversationRuntimeBeginDispatchInput;
  graphId: string;
  nodeId: string;
  nodeOrdinal: number;
  room: SharedRoomTurn;
}>;

type SharedSummaryPassInput = Readonly<{
  plan: PlannedSharedCompaction;
  source: ConversationRuntimeCompactionSource;
  previousSummary: string | null;
  contextWindow: number;
  promptFormat: OpenClawCompactionPromptFormat;
}>;

async function createSharedSummaryRunner(input: {
  room: SharedRoomTurn;
  profile: ReturnType<typeof personalWireInput>["profile"];
  checkpointPort: ConversationRuntimeCheckpointPort;
  summaryOutputs: string[];
  fetch?: typeof globalThis.fetch;
  boundary?: ReturnType<typeof createHardenedOpenAIResponsesRawBoundary>;
  providerProfile?: ReturnType<typeof freezeConversationRuntimeProviderProfile>;
  availability?: Readonly<{ gateId: string; revision: number }>;
  semanticGate?: Readonly<{ breakerId: string; revision: number }>;
  registration?: SharedSummaryRunnerRegistration;
  initialPredecessor?: Readonly<{
    nodeId: string;
    attemptId: string;
    resultEventDigest: string;
  }>;
  summaryRequestBodies?: string[];
  beforeSummaryDispatch?: (
    input: SharedSummaryBeforeDispatchInput,
  ) => Promise<void>;
}) {
  const { room, profile, checkpointPort, summaryOutputs } = input;
  const { database, fixtureNamespace, fixture, acquired, workerId } = room;
  const summaryRequestBodies = input.summaryRequestBodies ?? [];
  const generatedFetch = vi.fn<typeof globalThis.fetch>(
    async (_input, init) => {
      const body = typeof init?.body === "string" ? init.body : "";
      summaryRequestBodies.push(body);
      const request = JSON.parse(body) as {
        tools?: unknown;
        tool_choice?: unknown;
      };
      expect(request.tools).toEqual([]);
      expect(request.tool_choice).toBe("none");
      const outputText = summaryOutputs.shift();
      if (outputText === undefined) {
        throw new Error("No synthetic summary response was queued.");
      }
      return new Response(
        JSON.stringify({
          id: `resp_${randomUUID().replaceAll("-", "")}`,
          object: "response",
          status: "completed",
          model: profile.requestedModel,
          output: summaryOutput(outputText),
          usage: {
            input_tokens: 64,
            input_tokens_details: { cached_tokens: 0 },
            output_tokens: 12,
            output_tokens_details: { reasoning_tokens: 0 },
            total_tokens: 76,
          },
        }),
        {
          status: 200,
          headers: {
            "content-type": "application/json",
            "x-request-id": `req_${randomUUID().replaceAll("-", "")}`,
          },
        },
      );
    },
  );
  const fetch = input.fetch ?? generatedFetch;
  const boundary =
    input.boundary ??
    createHardenedOpenAIResponsesRawBoundary({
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
  const providerProfile =
    input.providerProfile ??
    freezeConversationRuntimeProviderProfile({
      schemaVersion: "ecr_provider_profile/1",
      credentialProfileKey: boundary.credentialProfileKey,
      projectKeyDigest: boundary.projectKeyDigest,
      sdkVersion: hardenedOpenAISDKVersion,
      boundaryVersion: boundary.version,
      modelProfile: profile,
      allowedReturnedModels: [profile.requestedModel],
      costPolicyRef: {
        revision: "shared-compaction-cost/1",
        digest: digest(`shared-compaction-cost:${acquired.turn.operationId}`),
      },
    });
  const providerOperations = createProviderOperationService({
    database,
    fixtureNamespace,
  });
  const availability =
    input.availability ??
    (await providerOperations.registerAvailabilityGate({
      gateId: randomUUID(),
      credentialProfileKey: providerProfile.profile.credentialProfileKey,
      projectKeyDigest: providerProfile.profile.projectKeyDigest,
      endpointClass: "responses",
      state: "available",
      revision: 1,
      notBefore: null,
      reasonCode: "synthetic_shared_compaction_gate",
      decisionDigest: digest(
        `shared-compaction-availability:${room.fixtureNamespace}`,
      ),
    }));
  const attemptService = createConversationRuntimeAttemptService({
    database,
    fixtureNamespace,
  });
  let semanticGate = input.semanticGate;
  if (semanticGate === undefined) {
    const semantic = await attemptService.registerProfileGate({
      profile: providerProfile,
      decision: {
        reasonCode: "synthetic_shared_compaction_profile",
        decisionDigest: digest(
          `shared-compaction-profile:${room.fixtureNamespace}`,
        ),
      },
    });
    if (semantic.status !== "registered") {
      throw new Error("Expected the synthetic model profile gate.");
    }
    semanticGate = {
      breakerId: semantic.breakerId,
      revision: semantic.revision,
    };
  }
  if (semanticGate === undefined) {
    throw new Error("Expected a captured Shared model profile gate.");
  }
  const capturedSemanticGate = semanticGate;
  const operationService = createConversationRuntimeOperationService({
    database,
    fixtureNamespace,
  });
  const nodeService = createConversationRuntimeNodeService({
    database,
    fixtureNamespace,
  });
  const scopeKeyDigest = sharedRuntimeProviderScopeKeyDigest({
    fixtureNamespace,
    roomId: acquired.turn.threadId,
    epoch: acquired.turn.epoch,
  });
  const authorityPort: ConversationRuntimeAuthorityPort =
    createSharedRuntimeAuthorityPort({ fixtureNamespace });
  const phaseResults: SharedSummaryPhaseResult[] = [];
  const checkpointCommitInputs: Parameters<
    ConversationRuntimeCheckpointPort["commitGenerated"]
  >[0][] = [];
  let registration: SharedSummaryRunnerRegistration | null =
    input.registration ?? null;

  async function generatePass(pass: SharedSummaryPassInput) {
    let callbackFailure: unknown = null;
    const passPhaseResults: SharedSummaryPhaseResult[] = [];
    const bridge = await runOpenClawCompaction({
      plan: pass.plan,
      summaryProfile: profile,
      contextWindow: pass.contextWindow,
      promptFormat: pass.promptFormat,
      observedAt: () => observedAt,
      executeAttempt: async (attemptInput: OpenClawCompactionAttemptInput) => {
        try {
          const inputTokens =
            Buffer.byteLength(
              attemptInput.actualPreview.serializedRequest,
              "utf8",
            ) + 512;
          const worstCase = {
            inputTokens,
            outputTokens: attemptInput.maxOutputTokens,
            nanoUsd: 20_000,
          };
          if (registration === null) {
            const created = await operationService.register({
              operationId: acquired.turn.operationId,
              scopeKeyDigest,
              runtimeRevision: acquired.turn.runtimeRevision,
              authorization: {
                state: "authorized",
                revision: 1,
                decisionDigest: digest(
                  `shared-compaction-auth:${room.fixtureNamespace}`,
                ),
              },
              runPolicy: {
                schemaVersion: "ecr_runtime_run_policy/1",
                revision: "shared-compaction-run-policy/1",
                maxProviderAttempts: 3,
                deadlineAt: new Date(Date.now() + 5 * 60_000).toISOString(),
                approvedProfileDigests: [providerProfile.digest],
              },
              reservation: {
                inputTokens: Math.max(100_000, inputTokens * 3),
                outputTokens: profile.maxOutputTokens * 3,
                nanoUsd: 1_000_000,
              },
              firstNode: {
                logicalNodeKey: `shared-compaction-summary-${room.fixtureNamespace}-1`,
                snapshotId: attemptInput.source.snapshotId,
                purpose: "compaction",
                profile: providerProfile,
                requestKind: "summary",
                preview: attemptInput.actualPreview,
                boundary,
                worstCase,
              },
            });
            if (created.status !== "registered") {
              throw new Error(
                `Expected a registered Shared summary node, got ${created.status}.`,
              );
            }
            registration = created;
          }
          if (registration.status !== "registered") {
            throw new Error("Expected a registered Shared summary node.");
          }

          let nodeId: string;
          let nodeOrdinal: number;
          if (phaseResults.length === 0 && !input.initialPredecessor) {
            nodeId = registration.receipt.firstNode.nodeId;
            nodeOrdinal = registration.receipt.firstNode.ordinal;
          } else {
            const predecessor = phaseResults.at(-1) ?? input.initialPredecessor;
            if (!predecessor) {
              throw new Error("Expected the prior native summary result.");
            }
            const appended = await nodeService.append({
              operationId: acquired.turn.operationId,
              predecessor: {
                nodeId: predecessor.nodeId,
                attemptId: predecessor.attemptId,
                resultEventDigest: predecessor.resultEventDigest,
              },
              node: {
                logicalNodeKey: `shared-compaction-summary-${room.fixtureNamespace}-${phaseResults.length + 1}`,
                snapshotId: attemptInput.source.snapshotId,
                purpose: "compaction",
                profile: providerProfile,
                requestKind: "summary",
                preview: attemptInput.actualPreview,
                boundary,
                worstCase,
              },
            });
            if (appended.status !== "appended") {
              throw new Error(
                `Expected the next native summary node, got ${appended.status}.`,
              );
            }
            nodeId = appended.node.nodeId;
            nodeOrdinal = appended.node.ordinal;
          }

          const beginDispatchInput: ConversationRuntimeBeginDispatchInput = {
            operationId: acquired.turn.operationId,
            nodeId,
            snapshotId: attemptInput.source.snapshotId,
            profile: providerProfile,
            requestKind: "summary",
            preview: attemptInput.actualPreview,
            expectedAuthorizationRevision: 1,
            expectedBudgetRevision: nodeOrdinal,
            availability: {
              gateId: availability.gateId,
              revision: availability.revision,
            },
            semantic: {
              breakerId: capturedSemanticGate.breakerId,
              revision: capturedSemanticGate.revision,
            },
            costEvidence: {
              countEvidence: {
                requestDigest: attemptInput.countProjection.requestDigest,
                projectionDigest: attemptInput.countProjection.projectionDigest,
                inputTokens,
                method: "conservative_estimate",
              },
              costPolicyRef: providerProfile.profile.costPolicyRef,
              worstCase,
            },
            boundary,
            authorizeWithin: async (
              transaction: ConversationRuntimeTransaction,
              identity: ConversationRuntimeAuthorizeIdentity,
            ) => {
              const result = await authorityPort.authorizeCompactionWithin(
                transaction,
                {
                  principalId: fixture.daniel.id,
                  workerId,
                  source: pass.source,
                  phase: attemptInput.phase,
                },
                identity,
              );
              if (result.status === "authorized") {
                expect(result.operationalQuotaScope).toBe(
                  `case:${fixture.caseId}`,
                );
              }
              return result;
            },
          };
          if (phaseResults.length === 0 && input.beforeSummaryDispatch) {
            await input.beforeSummaryDispatch({
              dispatchInput: beginDispatchInput,
              graphId: registration.receipt.graphId,
              nodeId,
              nodeOrdinal,
              room,
            });
          }
          const begin = await attemptService.beginDispatch(beginDispatchInput);
          if (begin.status !== "issued") {
            throw new Error(`Expected Shared summary B1, got ${begin.status}.`);
          }
          const outcome = await executeOpenAISummary({
            context: attemptInput.summaryContext,
            source: attemptInput.source,
            attempt: {
              attemptId: begin.receipt.attemptId,
              ordinal: begin.receipt.admission.ordinal,
              purpose: "compaction",
              modelProfileRevision: profile.revision,
            },
            profile,
            maxOutputTokens: attemptInput.maxOutputTokens,
            safetyIdentifier: attemptInput.safetyIdentifier,
            allowedReturnedModels:
              providerProfile.profile.allowedReturnedModels,
            boundary: begin.boundary,
            observedAt: attemptInput.observedAt,
          });
          if (outcome.kind !== "summary") {
            throw new Error(
              `Expected a real summary result, got ${outcome.kind}.`,
            );
          }
          const finished = await begin.finish(outcome);
          if (finished.status !== "recorded") {
            throw new Error(
              `Expected recorded summary terminal, got ${finished.status}.`,
            );
          }
          const attempt = await attemptService.read({
            operationId: acquired.turn.operationId,
            nodeId,
          });
          if (attempt.status !== "found" || !attempt.receipt.firstTerminal) {
            throw new Error("Expected the true terminal summary receipt.");
          }
          const phaseResult = {
            phase: attemptInput.phase,
            nodeId,
            attemptId: attempt.receipt.admission.attemptId,
            resultEventDigest: attempt.receipt.firstTerminal.eventDigest,
            worstCase,
            outcome,
          };
          phaseResults.push(phaseResult);
          passPhaseResults.push(phaseResult);
          return outcome;
        } catch (error) {
          callbackFailure = error;
          throw error;
        }
      },
    });
    if (bridge.status !== "generated") {
      if (callbackFailure !== null) throw callbackFailure;
      throw new Error(
        `Expected completed Shared compaction, got ${bridge.status}: ${bridge.reason}.`,
      );
    }
    if (
      JSON.stringify(passPhaseResults.map(({ phase }) => phase)) !==
      JSON.stringify(pass.source.plannedPhases)
    ) {
      throw new Error(
        "Shared summary phases did not match the captured source.",
      );
    }
    const commitInput = {
      principalId: fixture.daniel.id,
      workerId,
      source: pass.source,
      candidate: {
        summary: bridge.summary,
        quality: "complete" as const,
        gaps: [],
      },
      previousSummary: pass.previousSummary,
      phases: passPhaseResults.map(({ phase, nodeId, outcome }) => ({
        phase,
        nodeId,
        outcome,
      })),
    };
    return {
      bridge,
      phaseResults: passPhaseResults,
      checkpointCommitInput: commitInput,
      checkpointCommitInputs,
    };
  }

  async function runPass(pass: SharedSummaryPassInput) {
    const generated = await generatePass(pass);
    checkpointCommitInputs.push(generated.checkpointCommitInput);
    const committed = await checkpointPort.commitGenerated(
      generated.checkpointCommitInput,
    );
    if (committed.status !== "committed") {
      throw new Error(
        `Expected Shared checkpoint commit, got ${committed.status}.`,
      );
    }
    return generated;
  }

  return {
    fetch,
    summaryRequestBodies,
    boundary,
    providerProfile,
    availability,
    semantic: semanticGate,
    attemptService,
    nodeService,
    authorityPort,
    phaseResults,
    checkpointCommitInputs,
    generatePass,
    runPass,
  };
}

async function createUncommittedSharedSummaryFixture(input: {
  connection: DatabaseConnection;
  environment: ReturnType<typeof parseTestDatabaseEnvironment>;
  suffix: string;
  checkpointPort?: ConversationRuntimeCheckpointPort;
  fixture?: SharedActiveFixture;
  runtimeRevision?: string;
  sharedCaseMemory?: readonly SharedCaseMemoryProjection[];
  beforeSummaryDispatch?: (
    input: SharedSummaryBeforeDispatchInput,
  ) => Promise<void>;
}) {
  const mayaText = `Maya's retained Room source ${input.suffix}. ${"Earlier verified context belongs to Maya. ".repeat(90)}`;
  const danielText = `Daniel's retained Room source ${input.suffix}. ${"The project decision remains confirmed. ".repeat(90)}`;
  const room = await createSharedRoomTurn({
    connection: input.connection,
    environment: input.environment,
    suffix: input.suffix,
    ...(input.fixture === undefined ? {} : { fixture: input.fixture }),
    ...(input.runtimeRevision === undefined
      ? {}
      : { runtimeRevision: input.runtimeRevision }),
    history: [
      { author: "maya", text: mayaText },
      { author: "daniel", text: danielText },
    ],
  });
  const { database, fixtureNamespace, fixture, acquired, loaded } = room;
  const loadedForAssembly: AllowedSharedContext =
    input.sharedCaseMemory === undefined
      ? loaded
      : {
          ...loaded,
          scope: {
            ...loaded.scope,
            sharedCaseMemory: [...input.sharedCaseMemory],
          },
        };
  const modelProfile = personalWireInput().profile;
  const policy = {
    revision: acquired.turn.policyRevision,
    mode: "shared_context_fixture",
    instructionsRef: "shared-compaction-instructions/1",
    instructions: "Use the authorized Room history to answer the request.",
    ...(input.sharedCaseMemory === undefined
      ? {}
      : {
          sharedSpeakerProjection: "room_participant_v1" as const,
          sharedCaseMemoryProjection: "case_approved_perspectives_v1" as const,
        }),
  } as const;
  const budgetProfile = {
    revision: "shared-compaction-budget/1",
    modelProfileRevision: modelProfile.revision,
    window: 16_384,
    maxInputTokens: 7_000,
    outputReserve: modelProfile.maxOutputTokens,
    safetyMargin: 256,
    compactionTriggerTokens: 7_000,
  } as const;
  const countInput = createSharedCountInput();
  const snapshotId = `shared-compaction-snapshot-${input.suffix}`;
  const planned = await planSharedContext({
    loaded: loadedForAssembly,
    turn: acquired.turn,
    profile: modelProfile,
    policy,
    budgetProfile,
    countInput,
    safetyIdentifier: `shared-compaction-${input.suffix}`,
    snapshotId,
    keepRecentTokens: 96,
    retentionRevision: "shared-compaction-retention/1",
  });
  expect(planned.assembly.status).toBe("needs_compaction");
  expect(planned.assembly.pressure.exceedsSoftThreshold).toBe(true);
  expect(planned.plannedPhases).toEqual(["history"]);

  const checkpointPort =
    input.checkpointPort ??
    createSharedRuntimeCheckpointStore({ database, fixtureNamespace });
  const preparation = await checkpointPort.prepareGenerated({
    principalId: fixture.daniel.id,
    turn: acquired.turn,
    throughSeq: planned.plan.candidate.throughSeq,
  });
  if (preparation.status !== "prepared") {
    throw new Error(
      `Expected a Shared checkpoint proposal, got ${preparation.status}.`,
    );
  }
  expect(preparation.proposal.sourceRefs).toEqual(
    planned.plan.candidate.sourceRefs,
  );
  const source = {
    turn: acquired.turn,
    scope: loadedForAssembly.scope,
    readStamp: loaded.readStamp,
    sourceSnapshotId: snapshotId,
    proposal: preparation.proposal,
    previousCheckpoint: null,
    promptFormatRevision: "shared-compaction-prompt/1",
    plannedPhases: planned.plannedPhases,
  } as const;
  const promptFormat = {
    revision: source.promptFormatRevision,
    historyInstructions:
      "Summarize the verified earlier Room history faithfully.",
    turnPrefixInstructions:
      "Preserve the current request and intent faithfully.",
  } as const;
  const summaryOutputText = `Verified Shared Room summary ${input.suffix}.`;
  const runner = await createSharedSummaryRunner({
    room,
    profile: modelProfile,
    checkpointPort,
    summaryOutputs: [summaryOutputText],
    ...(input.beforeSummaryDispatch === undefined
      ? {}
      : { beforeSummaryDispatch: input.beforeSummaryDispatch }),
  });
  const generated = await runner.generatePass({
    plan: planned.plan,
    source,
    previousSummary: null,
    contextWindow: budgetProfile.window,
    promptFormat,
  });
  if (generated.bridge.status !== "generated") {
    throw new Error(
      `Expected true Shared summary output, got ${generated.bridge.status}.`,
    );
  }
  expect(runner.fetch).toHaveBeenCalledTimes(1);
  expect(runner.checkpointCommitInputs).toHaveLength(0);
  expect(generated.phaseResults).toHaveLength(1);
  const phase = generated.phaseResults[0];
  if (!phase || phase.outcome.kind !== "summary") {
    throw new Error("Expected one true terminal summary phase.");
  }
  const attempt = await runner.attemptService.read({
    operationId: acquired.turn.operationId,
    nodeId: phase.nodeId,
  });
  if (attempt.status !== "found" || !attempt.receipt.firstTerminal) {
    throw new Error("Expected the native summary terminal to remain readable.");
  }

  return {
    room,
    policy,
    budgetProfile,
    countInput,
    planned,
    source,
    checkpointPort,
    runner,
    generated,
    summaryOutputText,
    summaryPhase: phase,
    summaryTerminal: attempt.receipt.firstTerminal,
  } as const;
}

async function readSharedCheckpointMetadataRows(input: {
  connection: DatabaseConnection;
  room: SharedRoomTurn;
}) {
  const { fixtureNamespace, acquired } = input.room;
  return input.connection.pool.query<{
    id: string;
    revision: string;
  }>(
    `select id::text as id, revision::text as revision
     from shared_runtime_checkpoints
     where fixture_namespace = $1 and room_id = $2::uuid`,
    [fixtureNamespace, acquired.turn.threadId],
  );
}

type SharedGeneratedFixture = Awaited<
  ReturnType<typeof createUncommittedSharedSummaryFixture>
>;
type ReadySharedAssembly = Extract<
  Awaited<ReturnType<typeof assembleConversationContext>>,
  { status: "ready" }
>;
type SharedAuthorityQueryObservation = Readonly<{
  callbackEntered: boolean;
  metadataReadCount: number;
  summaryBodyReadCount: number;
  predecessorReadCount: number;
  predecessorFaultInjected: boolean;
}>;

function createSharedAuthorityQueryObserver(input: {
  connection: DatabaseConnection;
  room: SharedRoomTurn;
  summaryNodeId: string;
  faultAtSummaryPredecessor?: boolean;
}) {
  const observation = {
    callbackEntered: false,
    metadataReadCount: 0,
    summaryBodyReadCount: 0,
    predecessorReadCount: 0,
    predecessorFaultInjected: false,
  };
  let callbackActive = false;
  const database = drizzle(input.connection.pool, {
    schema,
    logger: {
      logQuery(query, params) {
        if (!callbackActive) return;
        const normalized = query
          .replaceAll('"', "")
          .replace(/\s+/g, " ")
          .toLowerCase();
        const scopedToRoom =
          params.includes(input.room.fixtureNamespace) &&
          params.includes(input.room.acquired.turn.threadId);
        const checkpointFrom = normalized.match(
          /\bfrom\s+(?:public\.)?shared_runtime_checkpoints\b/,
        );
        const selectIndex = normalized.indexOf("select ");
        if (scopedToRoom && checkpointFrom && selectIndex >= 0) {
          const projection = normalized.slice(
            selectIndex + "select ".length,
            checkpointFrom.index,
          );
          if (
            /(?:^|,)\s*(?:shared_runtime_checkpoints\.)?summary(?:\s+as\s+summary)?\s*(?:,|$)/.test(
              projection,
            )
          ) {
            observation.summaryBodyReadCount += 1;
          } else {
            observation.metadataReadCount += 1;
          }
        }
        if (
          observation.metadataReadCount > 0 &&
          /\bfrom\s+(?:public\.)?provider_operation_nodes\b/.test(normalized) &&
          params.includes(input.summaryNodeId)
        ) {
          observation.predecessorReadCount += 1;
          if (
            input.faultAtSummaryPredecessor === true &&
            !observation.predecessorFaultInjected
          ) {
            observation.predecessorFaultInjected = true;
            throw new Error("test-only Shared summary predecessor read fault");
          }
        }
      },
    },
  });
  return {
    database,
    enterCallback() {
      observation.callbackEntered = true;
      callbackActive = true;
    },
    leaveCallback() {
      callbackActive = false;
    },
    readObservation(): SharedAuthorityQueryObservation {
      return { ...observation };
    },
  };
}

type SharedCheckpointPredecessorFaultObservation = Readonly<{
  previousSummaryReadCount: number;
  nativeGraphReadCount: number;
  predecessorFaultInjected: boolean;
}>;

function createSharedCheckpointPredecessorFaultObserver(input: {
  connection: DatabaseConnection;
  room: SharedRoomTurn;
}) {
  const observation = {
    previousSummaryReadCount: 0,
    nativeGraphReadCount: 0,
    predecessorFaultInjected: false,
  };
  let active = false;
  let faultEnabled = true;
  const database = drizzle(input.connection.pool, {
    schema,
    logger: {
      logQuery(query, params) {
        if (!active) return;
        const normalized = query
          .replaceAll('"', "")
          .replace(/\s+/g, " ")
          .toLowerCase();
        const checkpointFrom = normalized.match(
          /\bfrom\s+(?:public\.)?shared_runtime_checkpoints\b/,
        );
        const selectIndex = normalized.indexOf("select ");
        const checkpointProjection =
          checkpointFrom && selectIndex >= 0
            ? normalized.slice(
                selectIndex + "select ".length,
                checkpointFrom.index,
              )
            : "";
        const selectsSummary =
          /(?:^|,)\s*(?:shared_runtime_checkpoints\.)?summary(?:\s+as\s+summary)?\s*(?:,|$)/.test(
            checkpointProjection,
          );
        if (
          selectsSummary &&
          params.includes(input.room.fixtureNamespace) &&
          params.includes(input.room.acquired.turn.threadId)
        ) {
          observation.previousSummaryReadCount += 1;
        }

        if (
          observation.previousSummaryReadCount > 0 &&
          /\bfrom\s+(?:public\.)?provider_operation_graphs\b/.test(
            normalized,
          ) &&
          params.includes(input.room.fixtureNamespace) &&
          params.includes(input.room.acquired.turn.operationId)
        ) {
          observation.nativeGraphReadCount += 1;
          if (faultEnabled && !observation.predecessorFaultInjected) {
            observation.predecessorFaultInjected = true;
            throw new Error("test-only Shared checkpoint predecessor fault");
          }
        }
      },
    },
  });
  return {
    database,
    arm() {
      active = true;
    },
    disableFault() {
      faultEnabled = false;
      active = false;
    },
    readObservation(): SharedCheckpointPredecessorFaultObservation {
      return { ...observation };
    },
  };
}

async function assembleSharedSummaryReply(input: {
  generated: SharedGeneratedFixture;
  loaded: AllowedSharedContext;
  checkpoint: ContextSnapshot["checkpoint"];
  messages: AllowedSharedContext["messages"];
  snapshotId: string;
}): Promise<ReadySharedAssembly> {
  const { room, runner } = input.generated;
  const assembly = await assembleConversationContext(
    {
      turn: room.acquired.turn,
      scope: input.loaded.scope,
      checkpoint: input.checkpoint,
      messages: input.messages,
      readStamp: input.loaded.readStamp,
      policy: input.generated.policy,
      profile: runner.providerProfile.profile.modelProfile,
      safetyIdentifier: `shared-summary-authority-${room.fixtureNamespace}`,
      snapshotId: input.snapshotId,
      assembledAt: observedAt,
      budgetProfile: input.generated.budgetProfile,
    },
    { countInput: input.generated.countInput },
  );
  if (assembly.status !== "ready") {
    const measuredInputTokens =
      assembly.status === "needs_compaction"
        ? assembly.pressure.inputTokens
        : "unavailable";
    throw new Error(
      `Expected a ready Shared summary continuation, got ${assembly.status}; measuredInputTokens=${measuredInputTokens}.`,
    );
  }
  return assembly;
}

async function appendSharedSummaryReplyChild(input: {
  generated: SharedGeneratedFixture;
  assembly: ReadySharedAssembly;
  logicalNodeKey: string;
}) {
  const { room, runner, summaryPhase } = input.generated;
  const summaryAttempt = await runner.attemptService.read({
    operationId: room.acquired.turn.operationId,
    nodeId: summaryPhase.nodeId,
  });
  if (
    summaryAttempt.status !== "found" ||
    !summaryAttempt.receipt.firstTerminal
  ) {
    throw new Error("Expected the true Shared summary predecessor receipt.");
  }
  const summaryTerminal = summaryAttempt.receipt.firstTerminal;
  const worstCase = {
    inputTokens: input.assembly.countEvidence.inputTokens,
    outputTokens: runner.providerProfile.profile.modelProfile.maxOutputTokens,
    nanoUsd: 20_000,
  };
  const appended = await runner.nodeService.append({
    operationId: room.acquired.turn.operationId,
    predecessor: {
      nodeId: summaryPhase.nodeId,
      attemptId: summaryAttempt.receipt.admission.attemptId,
      resultEventDigest: summaryTerminal.eventDigest,
    },
    node: {
      logicalNodeKey: input.logicalNodeKey,
      snapshotId: input.assembly.snapshot.snapshotId,
      purpose: "reply",
      profile: runner.providerProfile,
      requestKind: "conversation",
      preview: input.assembly.actualPreview,
      boundary: runner.boundary,
      worstCase,
    },
  });
  if (appended.status !== "appended") {
    throw new Error(
      `Expected an appended Shared reply child, got ${appended.status}.`,
    );
  }
  return { node: appended.node, worstCase, summaryAttempt } as const;
}

async function beginSharedSummaryReplyDispatch(input: {
  connection: DatabaseConnection;
  generated: SharedGeneratedFixture;
  loaded: AllowedSharedContext;
  assembly: ReadySharedAssembly;
  child: Awaited<ReturnType<typeof appendSharedSummaryReplyChild>>;
  snapshot?: ContextSnapshot;
  scope?: AllowedSharedContext["scope"];
  faultAtSummaryPredecessor?: boolean;
}) {
  const { room, runner } = input.generated;
  const observer = createSharedAuthorityQueryObserver({
    connection: input.connection,
    room,
    summaryNodeId: input.generated.summaryPhase.nodeId,
    ...(input.faultAtSummaryPredecessor === undefined
      ? {}
      : { faultAtSummaryPredecessor: input.faultAtSummaryPredecessor }),
  });
  const attemptService = createConversationRuntimeAttemptService({
    database: observer.database,
    fixtureNamespace: room.fixtureNamespace,
  });
  let authorityStatus = "not_called";
  const dispatch = await attemptService.beginDispatch({
    operationId: room.acquired.turn.operationId,
    nodeId: input.child.node.nodeId,
    snapshotId: input.assembly.snapshot.snapshotId,
    profile: runner.providerProfile,
    requestKind: "conversation",
    preview: input.assembly.actualPreview,
    expectedAuthorizationRevision: 1,
    expectedBudgetRevision: input.child.node.ordinal,
    availability: {
      gateId: runner.availability.gateId,
      revision: runner.availability.revision,
    },
    semantic: {
      breakerId: runner.semantic.breakerId,
      revision: runner.semantic.revision,
    },
    costEvidence: {
      countEvidence: {
        requestDigest: input.assembly.countEvidence.requestDigest,
        projectionDigest: input.assembly.countEvidence.projectionDigest,
        inputTokens: input.assembly.countEvidence.inputTokens,
        method: input.assembly.countEvidence.method,
      },
      costPolicyRef: runner.providerProfile.profile.costPolicyRef,
      worstCase: input.child.node.worstCase,
    },
    boundary: runner.boundary,
    authorizeWithin: async (
      transaction: ConversationRuntimeTransaction,
      identity: ConversationRuntimeAuthorizeIdentity,
    ) => {
      observer.enterCallback();
      try {
        const result = await runner.authorityPort.authorizeConversationWithin(
          transaction,
          {
            principalId: room.fixture.daniel.id,
            workerId: room.workerId,
            turn: room.acquired.turn,
            scope: input.scope ?? input.assembly.conversation.scope,
            snapshot: input.snapshot ?? input.assembly.snapshot,
            readStamp: input.loaded.readStamp,
          },
          identity,
        );
        authorityStatus = result.status;
        if (result.status === "authorized") {
          expect(result.operationalQuotaScope).toBe(
            `case:${room.fixture.caseId}`,
          );
        }
        return result;
      } finally {
        observer.leaveCallback();
      }
    },
  });
  return {
    dispatch,
    authorityStatus,
    observation: observer.readObservation(),
    attemptService,
  } as const;
}

async function readSharedNativeDispatchState(input: {
  connection: DatabaseConnection;
  room: SharedRoomTurn;
  graphId: string;
  childNodeId: string;
}) {
  const { fixtureNamespace } = input.room;
  const [operation, reservation, attempts, childAttempts] = await Promise.all([
    input.connection.pool.query<{
      state: string;
      worker_id: string | null;
      fence: string | null;
      epoch: string;
      read_through_seq: string | null;
      membership_revision: string | null;
      eligibility_revision: string | null;
      claimed_run_started_at: string | null;
      execution_authority_digest: string | null;
      shared_case_memory_dependencies: string | null;
    }>(
      `select state, worker_id, fence::text, epoch::text,
              read_through_seq::text, membership_revision::text,
              eligibility_revision::text, claimed_run_started_at::text,
              execution_authority_digest,
              shared_case_memory_dependencies::text
       from shared_runtime_operations
       where fixture_namespace = $1 and operation_id = $2::uuid`,
      [fixtureNamespace, input.room.acquired.turn.operationId],
    ),
    input.connection.pool.query<{
      reservation_id: string;
      state: string;
      revision: string;
      reserved_input_tokens: string;
      reserved_output_tokens: string;
      reserved_nano_usd: string;
      committed_input_tokens: string;
      committed_output_tokens: string;
      committed_nano_usd: string;
    }>(
      `select reservation_id::text, state, revision::text,
              reserved_input_tokens::text, reserved_output_tokens::text,
              reserved_nano_usd::text, committed_input_tokens::text,
              committed_output_tokens::text, committed_nano_usd::text
       from provider_budget_reservations
       where fixture_namespace = $1 and graph_id = $2::uuid`,
      [fixtureNamespace, input.graphId],
    ),
    input.connection.pool.query<{ count: string }>(
      `select count(*)::text as count
       from provider_exposure_attempts
       where fixture_namespace = $1 and graph_id = $2::uuid`,
      [fixtureNamespace, input.graphId],
    ),
    input.connection.pool.query<{ count: string }>(
      `select count(*)::text as count
       from provider_exposure_attempts
       where fixture_namespace = $1 and graph_id = $2::uuid
         and node_id = $3::uuid`,
      [fixtureNamespace, input.graphId, input.childNodeId],
    ),
  ]);
  if (
    operation.rows.length !== 1 ||
    reservation.rows.length !== 1 ||
    attempts.rows.length !== 1 ||
    childAttempts.rows.length !== 1
  ) {
    throw new Error("Expected one operation, reservation, and count row.");
  }
  const operationRow = operation.rows[0];
  const reservationRow = reservation.rows[0];
  const attemptCount = attempts.rows[0];
  const childAttemptCount = childAttempts.rows[0];
  if (!operationRow || !reservationRow || !attemptCount || !childAttemptCount) {
    throw new Error("Expected complete Shared dispatch state rows.");
  }
  return {
    operation: operationRow,
    reservation: reservationRow,
    attemptCount: attemptCount.count,
    childAttemptCount: childAttemptCount.count,
  } as const;
}

describe("Shared runtime generated compaction", () => {
  const environment = parseTestDatabaseEnvironment(process.env);
  let connection: DatabaseConnection | undefined;

  beforeAll(() => {
    connection = createDatabaseConnection(environment);
  });

  afterAll(async () => {
    await connection?.close();
  });

  it("commits a real Shared generated checkpoint and authorizes its conversation continuation", async () => {
    if (!connection) throw new Error("Database connection is not initialized.");
    const databaseConnection = connection;
    const suffix = randomUUID();
    const mayaText = `Maya's retained Room source ${suffix}. ${"Earlier verified context belongs to Maya. ".repeat(90)}`;
    const danielText = `Daniel's retained Room source ${suffix}. ${"The project decision remains confirmed. ".repeat(90)}`;
    const room = await createSharedRoomTurn({
      connection: databaseConnection,
      environment,
      suffix,
      history: [
        { author: "maya", text: mayaText },
        { author: "daniel", text: danielText },
      ],
    });
    const {
      database,
      fixtureNamespace,
      fixture,
      triggerId,
      workerId,
      acquired,
      contextPort,
      loaded,
    } = room;
    expect(loaded.messages.map(({ id }) => id)).toEqual([
      ...room.historyIds,
      triggerId,
    ]);
    expect(loaded.messages.map(({ sourceRef }) => sourceRef)).toEqual(
      loaded.scope.dependencyRefs,
    );

    const modelProfile = personalWireInput().profile;
    const policy = {
      revision: acquired.turn.policyRevision,
      mode: "shared_context_fixture",
      instructionsRef: "shared-compaction-instructions/1",
      instructions: "Use the authorized Room history to answer the request.",
    };
    const budgetProfile = {
      revision: "shared-compaction-budget/1",
      modelProfileRevision: modelProfile.revision,
      window: 16_384,
      maxInputTokens: 7_000,
      outputReserve: modelProfile.maxOutputTokens,
      safetyMargin: 256,
      compactionTriggerTokens: 7_000,
    };
    const countInput = createSharedCountInput();
    const snapshotId = `shared-compaction-snapshot-${suffix}`;
    const firstPlan = await planSharedContext({
      loaded,
      turn: acquired.turn,
      profile: modelProfile,
      policy,
      budgetProfile,
      countInput,
      safetyIdentifier: `shared-compaction-${suffix}`,
      snapshotId,
      keepRecentTokens: 96,
      retentionRevision: "shared-compaction-retention/1",
    });
    const { assembly: firstAssembly, plan, plannedPhases } = firstPlan;
    expect(firstAssembly.status).toBe("needs_compaction");
    expect(firstAssembly.pressure.exceedsSoftThreshold).toBe(true);
    expect(plannedPhases).toEqual(["history"]);

    const checkpointPort: ConversationRuntimeCheckpointPort =
      createSharedRuntimeCheckpointStore({ database, fixtureNamespace });
    const preparation = await checkpointPort.prepareGenerated({
      principalId: fixture.daniel.id,
      turn: acquired.turn,
      throughSeq: plan.candidate.throughSeq,
    });
    expect(preparation.status).toBe("prepared");
    if (preparation.status !== "prepared") {
      throw new Error(
        `Expected a Shared checkpoint proposal, got ${preparation.status}.`,
      );
    }
    expect(preparation.proposal.sourceRefs).toEqual(plan.candidate.sourceRefs);
    const source = {
      turn: acquired.turn,
      scope: loaded.scope,
      readStamp: loaded.readStamp,
      sourceSnapshotId: snapshotId,
      proposal: preparation.proposal,
      previousCheckpoint: null,
      promptFormatRevision: "shared-compaction-prompt/1",
      plannedPhases,
    } as const;
    const promptFormat = {
      revision: source.promptFormatRevision,
      historyInstructions:
        "Summarize the verified earlier Room history faithfully.",
      turnPrefixInstructions:
        "Preserve the current request and intent faithfully.",
    } as const;

    const summaryOutputText = `Verified Shared Room summary ${suffix}.`;
    const summaryRequestBodies: string[] = [];
    let beforeSummaryDispatchCalls = 0;
    const runner = await createSharedSummaryRunner({
      room,
      profile: modelProfile,
      checkpointPort,
      summaryOutputs: [summaryOutputText],
      summaryRequestBodies,
      beforeSummaryDispatch: async ({ dispatchInput, graphId, nodeId }) => {
        beforeSummaryDispatchCalls += 1;
        const before = await readSharedNativeDispatchState({
          connection: databaseConnection,
          room,
          graphId,
          childNodeId: nodeId,
        });
        expect(before.operation.state).toBe("preparing");
        expect(before.operation.worker_id).toBe(workerId);
        expect(before.operation.read_through_seq).not.toBeNull();
        expect(before.operation.execution_authority_digest).not.toBeNull();
        expect(before.attemptCount).toBe("0");
        expect(before.childAttemptCount).toBe("0");
        expect(summaryRequestBodies).toHaveLength(0);

        let authorityStatus = "not_called";
        const probeAttemptService = createConversationRuntimeAttemptService({
          database,
          fixtureNamespace,
        });
        const conflict = await probeAttemptService.beginDispatch({
          ...dispatchInput,
          expectedBudgetRevision: dispatchInput.expectedBudgetRevision + 1,
          authorizeWithin: async (
            transaction: ConversationRuntimeTransaction,
            identity: ConversationRuntimeAuthorizeIdentity,
          ) => {
            const result = await dispatchInput.authorizeWithin(
              transaction,
              identity,
            );
            authorityStatus = result.status;
            return result;
          },
        });
        const after = await readSharedNativeDispatchState({
          connection: databaseConnection,
          room,
          graphId,
          childNodeId: nodeId,
        });
        expect(authorityStatus).toBe("authorized");
        expect(conflict.status).toBe("conflict");
        expect(after).toEqual(before);
        expect(summaryRequestBodies).toHaveLength(0);
      },
    });
    const pass = await runner.runPass({
      plan,
      source,
      previousSummary: null,
      contextWindow: budgetProfile.window,
      promptFormat,
    });
    const bridge = pass.bridge;
    const {
      fetch,
      boundary,
      providerProfile,
      availability,
      semantic,
      attemptService,
      nodeService,
      authorityPort,
      phaseResults,
      checkpointCommitInputs,
    } = runner;
    expect(bridge.status).toBe("generated");
    expect(beforeSummaryDispatchCalls).toBe(1);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(phaseResults).toHaveLength(1);
    expect(checkpointCommitInputs).toHaveLength(1);
    expect(authorityPort).not.toBeNull();

    const summaryStore = createSharedRuntimeCheckpointStore({
      database,
      fixtureNamespace,
    });
    const rebuiltCheckpointPort: ConversationRuntimeCheckpointPort =
      summaryStore;
    const loadedCheckpoint = await summaryStore.loadGenerated({
      principalId: fixture.daniel.id,
      turn: acquired.turn,
    });
    expect(loadedCheckpoint.status).toBe("found");
    if (loadedCheckpoint.status !== "found") {
      throw new Error(
        `Expected generated Shared checkpoint, got ${loadedCheckpoint.status}.`,
      );
    }
    expect(loadedCheckpoint.checkpoint.summary).toBe(bridge.summary);
    const firstCommitInput = checkpointCommitInputs[0];
    if (!firstCommitInput) {
      throw new Error("Expected the committed Shared checkpoint input.");
    }
    const replayCommit =
      await rebuiltCheckpointPort.commitGenerated(firstCommitInput);
    expect(replayCommit.status).toBe("noop");
    if (replayCommit.status !== "noop") {
      throw new Error(
        `Expected checkpoint replay noop, got ${replayCommit.status}.`,
      );
    }
    expect(replayCommit.checkpoint.id).toBe(loadedCheckpoint.checkpoint.id);
    expect(replayCommit.checkpoint.revision).toBe(
      loadedCheckpoint.checkpoint.revision,
    );

    const reloaded = await contextPort.load({
      principalId: fixture.daniel.id,
      turn: acquired.turn,
      scopeId: `shared-compaction-scope-${suffix}`,
    });
    expect(reloaded.status).toBe("allowed");
    if (reloaded.status !== "allowed") {
      throw new Error(
        `Expected reload with generated checkpoint, got ${reloaded.status}.`,
      );
    }
    expect(reloaded.checkpoint?.summary).toBe(bridge.summary);
    const continuationAssembly = await assembleConversationContext(
      {
        turn: acquired.turn,
        scope: reloaded.scope,
        checkpoint: reloaded.checkpoint,
        messages: reloaded.messages,
        readStamp: reloaded.readStamp,
        policy,
        profile: modelProfile,
        safetyIdentifier: `shared-compaction-continuation-${suffix}`,
        snapshotId: `shared-compaction-continuation-${suffix}`,
        assembledAt: observedAt,
        budgetProfile,
      },
      { countInput },
    );
    expect(continuationAssembly.status).toBe("ready");
    if (continuationAssembly.status !== "ready") {
      throw new Error(
        `Expected checkpoint-adopted Context, got ${continuationAssembly.status}.`,
      );
    }
    expect(continuationAssembly.snapshot.checkpoint).toMatchObject({
      id: loadedCheckpoint.checkpoint.id,
      revision: loadedCheckpoint.checkpoint.revision,
      summary: bridge.summary,
    });
    const continuationWire = JSON.parse(
      continuationAssembly.actualPreview.serializedRequest,
    ) as { input?: unknown };
    expect(Array.isArray(continuationWire.input)).toBe(true);
    expect(JSON.stringify(continuationWire.input)).toContain(bridge.summary);

    const summaryPhase = phaseResults[0];
    if (!summaryPhase || summaryPhase.outcome.kind !== "summary") {
      throw new Error("Expected a true terminal summary predecessor.");
    }
    const summaryAttempt = await attemptService.read({
      operationId: acquired.turn.operationId,
      nodeId: summaryPhase.nodeId,
    });
    expect(summaryAttempt.status).toBe("found");
    if (summaryAttempt.status !== "found") {
      throw new Error("Expected the native summary receipt for continuation.");
    }
    const summaryTerminal = summaryAttempt.receipt.firstTerminal;
    if (!summaryTerminal) {
      throw new Error("Expected a recorded terminal summary result event.");
    }
    const replyWorstCase = {
      inputTokens: continuationAssembly.countEvidence.inputTokens,
      outputTokens: modelProfile.maxOutputTokens,
      nanoUsd: 20_000,
    };
    const continuationNode = await nodeService.append({
      operationId: acquired.turn.operationId,
      predecessor: {
        nodeId: summaryPhase.nodeId,
        attemptId: summaryAttempt.receipt.admission.attemptId,
        resultEventDigest: summaryTerminal.eventDigest,
      },
      node: {
        logicalNodeKey: `shared-compaction-continuation-${suffix}`,
        snapshotId: continuationAssembly.snapshot.snapshotId,
        purpose: "reply",
        profile: providerProfile,
        requestKind: "conversation",
        preview: continuationAssembly.actualPreview,
        boundary,
        worstCase: replyWorstCase,
      },
    });
    expect(continuationNode.status).toBe("appended");
    if (continuationNode.status !== "appended") {
      throw new Error(
        `Expected appended conversation continuation, got ${continuationNode.status}.`,
      );
    }
    let continuationAuthorityStatus: string = "not_called";
    const continuation = await attemptService.beginDispatch({
      operationId: acquired.turn.operationId,
      nodeId: continuationNode.node.nodeId,
      snapshotId: continuationAssembly.snapshot.snapshotId,
      profile: providerProfile,
      requestKind: "conversation",
      preview: continuationAssembly.actualPreview,
      expectedAuthorizationRevision: 1,
      expectedBudgetRevision: continuationNode.node.ordinal,
      availability: {
        gateId: availability.gateId,
        revision: availability.revision,
      },
      semantic: { breakerId: semantic.breakerId, revision: semantic.revision },
      costEvidence: {
        countEvidence: {
          requestDigest: continuationAssembly.countEvidence.requestDigest,
          projectionDigest: continuationAssembly.countEvidence.projectionDigest,
          inputTokens: continuationAssembly.countEvidence.inputTokens,
          method: continuationAssembly.countEvidence.method,
        },
        costPolicyRef: providerProfile.profile.costPolicyRef,
        worstCase: continuationNode.node.worstCase,
      },
      boundary,
      authorizeWithin: async (
        transaction: ConversationRuntimeTransaction,
        identity: ConversationRuntimeAuthorizeIdentity,
      ) => {
        const result = await authorityPort!.authorizeConversationWithin(
          transaction,
          {
            principalId: fixture.daniel.id,
            workerId,
            turn: acquired.turn,
            scope: continuationAssembly.conversation.scope,
            snapshot: continuationAssembly.snapshot,
            readStamp: reloaded.readStamp,
          },
          identity,
        );
        continuationAuthorityStatus = result.status;
        if (result.status === "authorized") {
          expect(result.operationalQuotaScope).toBe(`case:${fixture.caseId}`);
        }
        return result;
      },
    });
    if (continuation.status !== "issued") {
      throw new Error(
        `Expected authorized continuation B1, got ${continuation.status}; authority callback=${continuationAuthorityStatus}.`,
      );
    }
    expect(continuation.status).toBe("issued");
    expect(continuation.sendAuthorized).toBe(true);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("captures one current same-Case Memory set across summary and reply B1", async () => {
    if (!connection) throw new Error("Database connection is not initialized.");
    const databaseConnection = connection;
    const suffix = randomUUID();
    const fixtureNamespace = `${environment.DEMO_FIXTURE_NAMESPACE}-shared-compaction-${suffix}`;
    const fixture = await createRegistryMemoryFixture({
      connection: databaseConnection,
      fixtureNamespace,
      now: new Date(),
      keyPrefix: `shared-compaction-${suffix}`,
    });
    const capture = await createApprovedSharedCaseMemoryCapture({
      connection: databaseConnection,
      fixtureNamespace,
      fixture,
      keyPrefix: `shared-compaction-${suffix}`,
    });

    let staleBudgetProbeCount = 0;
    const generated = await createUncommittedSharedSummaryFixture({
      connection: databaseConnection,
      environment,
      suffix,
      fixture,
      runtimeRevision: "ecr_shared_runtime_v2",
      sharedCaseMemory: [capture],
      beforeSummaryDispatch: async ({
        dispatchInput,
        graphId,
        nodeId,
        room: summaryRoom,
      }) => {
        staleBudgetProbeCount += 1;
        const before = await readSharedNativeDispatchState({
          connection: databaseConnection,
          room: summaryRoom,
          graphId,
          childNodeId: nodeId,
        });
        expect(before.operation.state).toBe("preparing");
        expect(before.operation.shared_case_memory_dependencies).toBeNull();
        expect(before.attemptCount).toBe("0");

        let authorityStatus = "not_called";
        const probeAttemptService = createConversationRuntimeAttemptService({
          database: databaseConnection.database,
          fixtureNamespace,
        });
        const staleBudget = await probeAttemptService.beginDispatch({
          ...dispatchInput,
          expectedBudgetRevision: dispatchInput.expectedBudgetRevision + 1,
          authorizeWithin: async (
            transaction: ConversationRuntimeTransaction,
            identity: ConversationRuntimeAuthorizeIdentity,
          ) => {
            const result = await dispatchInput.authorizeWithin(
              transaction,
              identity,
            );
            authorityStatus = result.status;
            return result;
          },
        });
        const after = await readSharedNativeDispatchState({
          connection: databaseConnection,
          room: summaryRoom,
          graphId,
          childNodeId: nodeId,
        });
        expect(authorityStatus).toBe("authorized");
        expect(staleBudget.status).toBe("conflict");
        expect(after).toEqual(before);
      },
    });
    const { room, runner } = generated;
    const generatedOutput = generated.generated;
    expect(staleBudgetProbeCount).toBe(1);
    expect(room.loaded.scope.sharedCaseMemory).toBeUndefined();
    expect(generated.source.scope.sharedCaseMemory).toEqual([capture]);
    expect(runner.summaryRequestBodies).toHaveLength(1);
    expect(runner.summaryRequestBodies[0]).not.toContain(capture.exactText);

    const summaryAttempt = await runner.attemptService.read({
      operationId: room.acquired.turn.operationId,
      nodeId: generated.summaryPhase.nodeId,
    });
    expect(summaryAttempt.status).toBe("found");
    if (summaryAttempt.status !== "found") {
      throw new Error("Expected the generated summary attempt receipt.");
    }
    const graphId = summaryAttempt.receipt.admission.graphId;
    const summaryState = await readSharedNativeDispatchState({
      connection: databaseConnection,
      room,
      graphId,
      childNodeId: generated.summaryPhase.nodeId,
    });
    expect(summaryState.operation.state).toBe("effect_pending");
    expect(
      summaryState.operation.shared_case_memory_dependencies,
    ).not.toBeNull();
    expect(
      JSON.parse(summaryState.operation.shared_case_memory_dependencies!),
    ).toEqual([
      {
        itemId: capture.itemId,
        itemVersion: capture.itemVersion,
        approvalReceiptId: capture.approvalReceiptId,
        contentHash: capture.contentHash,
      },
    ]);

    const committed = await generated.checkpointPort.commitGenerated(
      generatedOutput.checkpointCommitInput,
    );
    expect(committed.status).toBe("committed");
    if (committed.status !== "committed") {
      throw new Error(
        `Expected the Shared summary checkpoint, got ${committed.status}.`,
      );
    }
    const reloaded = await room.contextPort.load({
      principalId: room.fixture.daniel.id,
      turn: room.acquired.turn,
      scopeId: `shared-compaction-case-memory-${suffix}`,
    });
    expect(reloaded.status).toBe("allowed");
    if (reloaded.status !== "allowed") {
      throw new Error(
        `Expected the current Room source, got ${reloaded.status}.`,
      );
    }
    const currentProjection =
      await readCurrentCaseApprovedSharedMemoryPerspectiveForRoomUsing(
        databaseConnection.database,
        {
          fixtureNamespace,
          roomId: room.acquired.turn.threadId,
          relationshipId: capture.relationshipId,
          caseId: capture.caseId,
          participantUserIds: [room.fixture.maya.id, room.fixture.daniel.id],
          itemId: capture.itemId,
          itemVersion: capture.itemVersion,
          currentTime: new Date(),
        },
      );
    expect(currentProjection?.exactText).toBe(capture.exactText);
    const loadedForReply: AllowedSharedContext = {
      ...reloaded,
      scope: { ...reloaded.scope, sharedCaseMemory: [capture] },
    };
    const assembly = await assembleSharedSummaryReply({
      generated,
      loaded: loadedForReply,
      checkpoint: reloaded.checkpoint,
      messages: reloaded.messages,
      snapshotId: `shared-compaction-case-memory-reply-${suffix}`,
    });
    expect(assembly.snapshot.blocks.sharedCaseMemory).toEqual([capture]);
    const child = await appendSharedSummaryReplyChild({
      generated,
      assembly,
      logicalNodeKey: `shared-compaction-case-memory-reply-${suffix}`,
    });
    const beforeMismatch = await readSharedNativeDispatchState({
      connection: databaseConnection,
      room,
      graphId,
      childNodeId: child.node.nodeId,
    });
    expect(beforeMismatch.attemptCount).toBe("1");
    expect(beforeMismatch.childAttemptCount).toBe("0");

    const mismatchScope = {
      ...assembly.conversation.scope,
      sharedCaseMemory: [],
    };
    const mismatchSnapshot: ContextSnapshot = {
      ...assembly.snapshot,
      blocks: {
        ...assembly.snapshot.blocks,
        sharedCaseMemory: [],
      },
    };
    const mismatch = await beginSharedSummaryReplyDispatch({
      connection: databaseConnection,
      generated,
      loaded: reloaded,
      assembly,
      child,
      scope: mismatchScope,
      snapshot: mismatchSnapshot,
    });
    expect(mismatch.dispatch.status).toBe("denied");
    expect(mismatch.authorityStatus).toBe("denied");
    expect(
      await readSharedNativeDispatchState({
        connection: databaseConnection,
        room,
        graphId,
        childNodeId: child.node.nodeId,
      }),
    ).toEqual(beforeMismatch);
    expect(runner.fetch).toHaveBeenCalledTimes(1);

    const valid = await beginSharedSummaryReplyDispatch({
      connection: databaseConnection,
      generated,
      loaded: reloaded,
      assembly,
      child,
    });
    expect(valid.dispatch.status).toBe("issued");
    expect(valid.authorityStatus).toBe("authorized");
    const afterReply = await readSharedNativeDispatchState({
      connection: databaseConnection,
      room,
      graphId,
      childNodeId: child.node.nodeId,
    });
    expect(afterReply.attemptCount).toBe("2");
    expect(afterReply.childAttemptCount).toBe("1");
    expect(afterReply.operation.shared_case_memory_dependencies).toBe(
      beforeMismatch.operation.shared_case_memory_dependencies,
    );
    expect(runner.fetch).toHaveBeenCalledTimes(1);
  }, 180_000);

  it("rejects mismatched Shared generated evidence without changing the native results", async () => {
    if (!connection) throw new Error("Database connection is not initialized.");
    const generated = await createUncommittedSharedSummaryFixture({
      connection,
      environment,
      suffix: randomUUID(),
    });
    const { room, runner, summaryPhase, summaryTerminal } = generated;
    const commitInput = generated.generated.checkpointCommitInput;
    const invalidInputs: Parameters<
      ConversationRuntimeCheckpointPort["commitGenerated"]
    >[0][] = [
      {
        ...commitInput,
        phases: commitInput.phases.map((phase, index) =>
          index === 0 ? { ...phase, phase: "turn_prefix" as const } : phase,
        ),
      },
      {
        ...commitInput,
        phases: commitInput.phases.map((phase, index) =>
          index === 0 ? { ...phase, nodeId: randomUUID() } : phase,
        ),
      },
      {
        ...commitInput,
        candidate: {
          ...commitInput.candidate,
          summary: `${commitInput.candidate.summary} altered`,
        },
      },
    ];
    expect(invalidInputs[0]?.phases[0]?.phase).toBe("turn_prefix");
    expect(invalidInputs[1]?.phases[0]?.nodeId).not.toBe(summaryPhase.nodeId);
    const missingNodeId = invalidInputs[1]?.phases[0]?.nodeId;
    if (!missingNodeId) {
      throw new Error("Expected the valid UUID for a missing native node.");
    }
    const readTerminal = async () => {
      const current = await runner.attemptService.read({
        operationId: room.acquired.turn.operationId,
        nodeId: summaryPhase.nodeId,
      });
      if (current.status !== "found" || !current.receipt.firstTerminal) {
        throw new Error(
          "Expected the original summary terminal to remain readable.",
        );
      }
      return current.receipt.firstTerminal;
    };
    let missingNativeNodeLookupQueryCount = 0;
    const nodeObservedDatabase = drizzle(connection.pool, {
      schema,
      logger: {
        logQuery(query, params) {
          const normalized = query
            .replaceAll('"', "")
            .replace(/\s+/g, " ")
            .toLowerCase();
          if (
            /\bfrom\s+(?:public\.)?provider_operation_nodes\b/.test(
              normalized,
            ) &&
            params.some((parameter) => parameter === missingNodeId)
          ) {
            missingNativeNodeLookupQueryCount += 1;
          }
        },
      },
    });
    const nodeObservedCheckpointPort = createSharedRuntimeCheckpointStore({
      database: nodeObservedDatabase,
      fixtureNamespace: room.fixtureNamespace,
    });

    for (const [index, invalidInput] of invalidInputs.entries()) {
      const port =
        index === 1 ? nodeObservedCheckpointPort : generated.checkpointPort;
      const rejected = await port.commitGenerated(invalidInput);
      expect(rejected.status).toBe("denied");
      if (index === 1) {
        expect(missingNativeNodeLookupQueryCount).toBeGreaterThan(0);
      }
      const rows = await readSharedCheckpointMetadataRows({
        connection,
        room,
      });
      expect(rows.rows).toHaveLength(0);
      const currentTerminal = await readTerminal();
      expect(currentTerminal.eventDigest).toBe(summaryTerminal.eventDigest);
      expect(runner.fetch).toHaveBeenCalledTimes(1);
    }

    const control = await generated.checkpointPort.commitGenerated(commitInput);
    expect(control.status).toBe("committed");
    if (control.status !== "committed") {
      throw new Error(
        `Expected the original evidence to commit, got ${control.status}.`,
      );
    }
    expect(control.checkpoint.summary).toBe(generated.generated.bridge.summary);
    expect(runner.fetch).toHaveBeenCalledTimes(1);
  }, 120_000);

  it("rejects a Shared generated checkpoint after its source author withdraws future AI use", async () => {
    if (!connection) throw new Error("Database connection is not initialized.");
    const generated = await createUncommittedSharedSummaryFixture({
      connection,
      environment,
      suffix: randomUUID(),
    });
    const { room, runner, summaryPhase, summaryTerminal } = generated;
    const humanMessageId = room.historyIds[0];
    if (!humanMessageId) {
      throw new Error("Expected Maya's real non-trigger Room source.");
    }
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
      [room.fixtureNamespace, room.fixture.caseId, humanMessageId],
    );
    const sourceState = sourceStateResult.rows[0];
    if (
      !sourceState ||
      sourceState.source_author_future_use_state !== "eligible" ||
      !/^[1-9][0-9]*$/.test(sourceState.version) ||
      !/^(0|[1-9][0-9]*)$/.test(sourceState.source_author_future_use_version)
    ) {
      throw new Error("Expected a current eligible source authored by Maya.");
    }
    const futureUse = createRoomMessageFutureAiUseService({
      database: room.database,
      fixtureNamespace: room.fixtureNamespace,
      now: () => new Date(),
    });
    const withdrawal = await futureUse.withdrawFutureUse(
      room.fixture.maya.id,
      room.fixture.caseId,
      humanMessageId,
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

    const rejected = await generated.checkpointPort.commitGenerated(
      generated.generated.checkpointCommitInput,
    );
    expect(rejected.status).toBe("denied");
    const sourceAfter = await connection.pool.query<{
      source_author_future_use_version: string;
      source_author_future_use_state: string;
    }>(
      `select source_author_future_use_version::text,
              source_author_future_use_state
       from room_messages
       where fixture_namespace = $1 and case_id = $2::uuid and id = $3::uuid`,
      [room.fixtureNamespace, room.fixture.caseId, humanMessageId],
    );
    expect(sourceAfter.rows).toEqual([
      {
        source_author_future_use_version: String(
          Number(sourceState.source_author_future_use_version) + 1,
        ),
        source_author_future_use_state: "withdrawn",
      },
    ]);
    const checkpointRows = await readSharedCheckpointMetadataRows({
      connection,
      room,
    });
    expect(checkpointRows.rows).toHaveLength(0);
    const currentAttempt = await runner.attemptService.read({
      operationId: room.acquired.turn.operationId,
      nodeId: summaryPhase.nodeId,
    });
    expect(currentAttempt.status).toBe("found");
    if (
      currentAttempt.status !== "found" ||
      !currentAttempt.receipt.firstTerminal
    ) {
      throw new Error(
        "Expected the original summary terminal to remain readable.",
      );
    }
    expect(currentAttempt.receipt.firstTerminal.eventDigest).toBe(
      summaryTerminal.eventDigest,
    );
    expect(runner.fetch).toHaveBeenCalledTimes(1);
  }, 120_000);

  it("rolls back a Shared checkpoint when post-write metadata readback fails", async () => {
    if (!connection) throw new Error("Database connection is not initialized.");
    const suffix = randomUUID();
    const fixtureNamespace = `${environment.DEMO_FIXTURE_NAMESPACE}-shared-compaction-${suffix}`;
    let faultArmed = false;
    let checkpointInsertSeen = false;
    let metadataReadbackSeen = false;
    let faultThrown = false;
    const tracedDatabase = drizzle(connection.pool, {
      schema,
      logger: {
        logQuery(query) {
          if (!faultArmed) return;
          const normalized = query
            .replaceAll('"', "")
            .replace(/\s+/g, " ")
            .toLowerCase();
          if (
            /\binsert\s+into\s+(?:public\.)?shared_runtime_checkpoints\b/.test(
              normalized,
            )
          ) {
            checkpointInsertSeen = true;
            return;
          }
          if (
            checkpointInsertSeen &&
            !faultThrown &&
            /\bselect\b/.test(normalized) &&
            /\bfrom\s+(?:public\.)?shared_runtime_checkpoints\b/.test(
              normalized,
            )
          ) {
            metadataReadbackSeen = true;
            faultThrown = true;
            throw new Error("test-only post-write metadata readback fault");
          }
        },
      },
    });
    const checkpointStore = createSharedRuntimeCheckpointStore({
      database: tracedDatabase,
      fixtureNamespace,
    });
    const checkpointPort: ConversationRuntimeCheckpointPort = checkpointStore;
    const generated = await createUncommittedSharedSummaryFixture({
      connection,
      environment,
      suffix,
      checkpointPort,
    });
    const commitInput = generated.generated.checkpointCommitInput;
    faultArmed = true;
    const failed = await checkpointPort.commitGenerated(commitInput);
    faultArmed = false;
    expect(failed.status).toBe("unavailable");
    expect(checkpointInsertSeen).toBe(true);
    expect(metadataReadbackSeen).toBe(true);
    expect(faultThrown).toBe(true);

    const rowsAfterRollback = await readSharedCheckpointMetadataRows({
      connection,
      room: generated.room,
    });
    expect(rowsAfterRollback.rows).toHaveLength(0);
    const terminalAfterFailure = await generated.runner.attemptService.read({
      operationId: generated.room.acquired.turn.operationId,
      nodeId: generated.summaryPhase.nodeId,
    });
    expect(terminalAfterFailure.status).toBe("found");
    if (
      terminalAfterFailure.status !== "found" ||
      !terminalAfterFailure.receipt.firstTerminal
    ) {
      throw new Error("Expected the native summary result after rollback.");
    }
    expect(terminalAfterFailure.receipt.firstTerminal.eventDigest).toBe(
      generated.summaryTerminal.eventDigest,
    );

    const control = await checkpointPort.commitGenerated(commitInput);
    expect(control.status).toBe("committed");
    if (control.status !== "committed") {
      throw new Error(`Expected the retry to commit, got ${control.status}.`);
    }
    const loaded = await checkpointStore.loadGenerated({
      principalId: generated.room.fixture.daniel.id,
      turn: generated.room.acquired.turn,
    });
    expect(loaded.status).toBe("found");
    if (loaded.status !== "found") {
      throw new Error(
        `Expected the committed checkpoint, got ${loaded.status}.`,
      );
    }
    expect(loaded.checkpoint.summary).toBe(generated.summaryOutputText);
    expect(generated.runner.fetch).toHaveBeenCalledTimes(1);
  }, 120_000);

  it("denies Shared continuation when the generated summary has not been committed", async () => {
    if (!connection) throw new Error("Database connection is not initialized.");
    const databaseConnection = connection;
    const generated = await createUncommittedSharedSummaryFixture({
      connection: databaseConnection,
      environment,
      suffix: randomUUID(),
    });
    const { room, runner } = generated;
    const proposal = generated.generated.checkpointCommitInput.source.proposal;
    const candidateCheckpoint: NonNullable<ContextSnapshot["checkpoint"]> = {
      id: randomUUID(),
      revision: "1",
      throughSeq: proposal.throughSeq,
      summary: generated.generated.bridge.summary,
      sourceRefs: proposal.sourceRefs.map((ref) => structuredClone(ref)),
      quality: "complete",
      gaps: [],
    };
    const canonicalTail = room.loaded.messages.filter(
      (message) =>
        message.sourceRef !== null &&
        BigInt(message.sourceRef.seq) > BigInt(proposal.throughSeq),
    );
    expect(canonicalTail.at(-1)?.sourceRef?.sourceId).toBe(room.triggerId);
    expect(runner.checkpointCommitInputs).toHaveLength(0);
    expect(
      (
        await readSharedCheckpointMetadataRows({
          connection: databaseConnection,
          room,
        })
      ).rows,
    ).toHaveLength(0);

    const assembly = await assembleSharedSummaryReply({
      generated,
      loaded: room.loaded,
      checkpoint: candidateCheckpoint,
      messages: canonicalTail,
      snapshotId: `shared-uncommitted-reply-${room.fixtureNamespace}`,
    });
    expect(assembly.snapshot.checkpoint).toEqual(candidateCheckpoint);
    expect(
      assembly.snapshot.messages.map(({ sourceRef }) => sourceRef),
    ).toEqual(canonicalTail.map(({ sourceRef }) => sourceRef));
    const child = await appendSharedSummaryReplyChild({
      generated,
      assembly,
      logicalNodeKey: `shared-uncommitted-reply-${room.fixtureNamespace}`,
    });
    const graphId = child.summaryAttempt.receipt.graphId;
    const before = await readSharedNativeDispatchState({
      connection: databaseConnection,
      room,
      graphId,
      childNodeId: child.node.nodeId,
    });
    const attempt = await beginSharedSummaryReplyDispatch({
      connection: databaseConnection,
      generated,
      loaded: room.loaded,
      assembly,
      child,
    });
    const after = await readSharedNativeDispatchState({
      connection: databaseConnection,
      room,
      graphId,
      childNodeId: child.node.nodeId,
    });

    expect({
      nativeStatus: attempt.dispatch.status,
      authorityStatus: attempt.authorityStatus,
      callbackEntered: attempt.observation.callbackEntered,
      metadataReadCount: attempt.observation.metadataReadCount,
      summaryBodyReadCount: attempt.observation.summaryBodyReadCount,
    }).toMatchObject({
      nativeStatus: "denied",
      authorityStatus: "denied",
      callbackEntered: true,
      summaryBodyReadCount: 0,
    });
    expect(attempt.observation.metadataReadCount).toBeGreaterThan(0);
    expect(attempt.observation.predecessorReadCount).toBe(0);
    expect(after).toEqual(before);
    expect(after.childAttemptCount).toBe("0");
    expect(runner.fetch).toHaveBeenCalledTimes(1);
    expect(
      (
        await readSharedCheckpointMetadataRows({
          connection: databaseConnection,
          room,
        })
      ).rows,
    ).toHaveLength(0);
  }, 120_000);

  it("checks Shared checkpoint metadata before body access and preserves unavailable predecessors", async () => {
    if (!connection) throw new Error("Database connection is not initialized.");
    const databaseConnection = connection;
    const generated = await createUncommittedSharedSummaryFixture({
      connection: databaseConnection,
      environment,
      suffix: randomUUID(),
    });
    const { room, runner } = generated;
    const commitInput = generated.generated.checkpointCommitInput;
    const committed =
      await generated.checkpointPort.commitGenerated(commitInput);
    expect(committed.status).toBe("committed");
    if (committed.status !== "committed") {
      throw new Error(
        `Expected Shared summary commit, got ${committed.status}.`,
      );
    }
    const summaryStore = createSharedRuntimeCheckpointStore({
      database: room.database,
      fixtureNamespace: room.fixtureNamespace,
    });
    const loadedCheckpoint = await summaryStore.loadGenerated({
      principalId: room.fixture.daniel.id,
      turn: room.acquired.turn,
    });
    if (loadedCheckpoint.status !== "found") {
      throw new Error(
        `Expected persisted Shared checkpoint, got ${loadedCheckpoint.status}.`,
      );
    }
    expect(loadedCheckpoint.checkpoint.summary).toBe(
      generated.generated.bridge.summary,
    );
    const reloaded = await room.contextPort.load({
      principalId: room.fixture.daniel.id,
      turn: room.acquired.turn,
      scopeId: `shared-checkpoint-authority-scope-${room.fixtureNamespace}`,
    });
    if (reloaded.status !== "allowed") {
      throw new Error(
        `Expected Context reload with Shared checkpoint, got ${reloaded.status}.`,
      );
    }
    expect(reloaded.checkpoint?.id).toBe(loadedCheckpoint.checkpoint.id);
    expect(reloaded.checkpoint?.revision).toBe(
      loadedCheckpoint.checkpoint.revision,
    );
    const assembly = await assembleSharedSummaryReply({
      generated,
      loaded: reloaded,
      checkpoint: reloaded.checkpoint,
      messages: reloaded.messages,
      snapshotId: `shared-committed-reply-${room.fixtureNamespace}`,
    });
    expect(assembly.snapshot.checkpoint?.summary).toBe(
      generated.generated.bridge.summary,
    );
    const child = await appendSharedSummaryReplyChild({
      generated,
      assembly,
      logicalNodeKey: `shared-committed-reply-${room.fixtureNamespace}`,
    });
    const graphId = child.summaryAttempt.receipt.graphId;
    const before = await readSharedNativeDispatchState({
      connection: databaseConnection,
      room,
      graphId,
      childNodeId: child.node.nodeId,
    });
    expect(before.childAttemptCount).toBe("0");
    expect(before.attemptCount).toBe("1");

    const validCheckpoint = assembly.snapshot.checkpoint;
    if (!validCheckpoint) {
      throw new Error("Expected the assembled checkpoint to remain present.");
    }
    const invalidSnapshots: ReadonlyArray<
      Readonly<{ label: string; snapshot: ContextSnapshot }>
    > = [
      {
        label: "id",
        snapshot: {
          ...assembly.snapshot,
          checkpoint: { ...validCheckpoint, id: randomUUID() },
        },
      },
      {
        label: "revision",
        snapshot: {
          ...assembly.snapshot,
          checkpoint: {
            ...validCheckpoint,
            revision: String(BigInt(validCheckpoint.revision) + 1n),
          },
        },
      },
      {
        label: "summary",
        snapshot: {
          ...assembly.snapshot,
          checkpoint: {
            ...validCheckpoint,
            summary: `${validCheckpoint.summary} altered by caller`,
          },
        },
      },
    ];
    for (const invalid of invalidSnapshots) {
      const attempt = await beginSharedSummaryReplyDispatch({
        connection: databaseConnection,
        generated,
        loaded: reloaded,
        assembly,
        child,
        snapshot: invalid.snapshot,
      });
      expect(
        {
          nativeStatus: attempt.dispatch.status,
          authorityStatus: attempt.authorityStatus,
          callbackEntered: attempt.observation.callbackEntered,
          metadataReadCount: attempt.observation.metadataReadCount,
          summaryBodyReadCount: attempt.observation.summaryBodyReadCount,
        },
        `${invalid.label} mismatch must be rejected after metadata lookup`,
      ).toMatchObject({
        nativeStatus: "denied",
        authorityStatus: "denied",
        callbackEntered: true,
        summaryBodyReadCount: 0,
      });
      expect(attempt.observation.metadataReadCount).toBeGreaterThan(0);
      expect(
        await readSharedNativeDispatchState({
          connection: databaseConnection,
          room,
          graphId,
          childNodeId: child.node.nodeId,
        }),
      ).toEqual(before);
      expect(runner.fetch).toHaveBeenCalledTimes(1);
    }

    const predecessorFault = await beginSharedSummaryReplyDispatch({
      connection: databaseConnection,
      generated,
      loaded: reloaded,
      assembly,
      child,
      faultAtSummaryPredecessor: true,
    });
    expect({
      nativeStatus: predecessorFault.dispatch.status,
      authorityStatus: predecessorFault.authorityStatus,
      callbackEntered: predecessorFault.observation.callbackEntered,
      metadataReadCount: predecessorFault.observation.metadataReadCount,
      predecessorReadCount: predecessorFault.observation.predecessorReadCount,
      predecessorFaultInjected:
        predecessorFault.observation.predecessorFaultInjected,
      summaryBodyReadCount: predecessorFault.observation.summaryBodyReadCount,
    }).toMatchObject({
      nativeStatus: "unavailable",
      authorityStatus: "unavailable",
      callbackEntered: true,
      predecessorFaultInjected: true,
      summaryBodyReadCount: 0,
    });
    expect(predecessorFault.observation.metadataReadCount).toBeGreaterThan(0);
    expect(predecessorFault.observation.predecessorReadCount).toBeGreaterThan(
      0,
    );
    expect(
      await readSharedNativeDispatchState({
        connection: databaseConnection,
        room,
        graphId,
        childNodeId: child.node.nodeId,
      }),
    ).toEqual(before);
    expect(runner.fetch).toHaveBeenCalledTimes(1);

    const control = await beginSharedSummaryReplyDispatch({
      connection: databaseConnection,
      generated,
      loaded: reloaded,
      assembly,
      child,
    });
    if (control.dispatch.status !== "issued") {
      throw new Error(
        `Expected retry after predecessor recovery to issue, got ${control.dispatch.status}; authority=${control.authorityStatus}.`,
      );
    }
    expect(control.dispatch.sendAuthorized).toBe(true);
    expect(control.authorityStatus).toBe("authorized");
    expect(control.observation.callbackEntered).toBe(true);
    expect(control.observation.metadataReadCount).toBeGreaterThan(0);
    expect(control.observation.predecessorReadCount).toBeGreaterThan(0);
    expect(control.observation.summaryBodyReadCount).toBeGreaterThan(0);
    const afterControl = await readSharedNativeDispatchState({
      connection: databaseConnection,
      room,
      graphId,
      childNodeId: child.node.nodeId,
    });
    expect(afterControl.operation).toEqual(before.operation);
    expect(afterControl.reservation.reservation_id).toBe(
      before.reservation.reservation_id,
    );
    expect(afterControl.reservation.state).toBe(before.reservation.state);
    expect(afterControl.reservation.reserved_input_tokens).toBe(
      before.reservation.reserved_input_tokens,
    );
    expect(afterControl.reservation.reserved_output_tokens).toBe(
      before.reservation.reserved_output_tokens,
    );
    expect(afterControl.reservation.reserved_nano_usd).toBe(
      before.reservation.reserved_nano_usd,
    );
    expect(BigInt(afterControl.reservation.revision)).toBe(
      BigInt(before.reservation.revision) + 1n,
    );
    expect(BigInt(afterControl.reservation.committed_input_tokens)).toBe(
      BigInt(before.reservation.committed_input_tokens) +
        BigInt(child.worstCase.inputTokens),
    );
    expect(BigInt(afterControl.reservation.committed_output_tokens)).toBe(
      BigInt(before.reservation.committed_output_tokens) +
        BigInt(child.worstCase.outputTokens),
    );
    expect(BigInt(afterControl.reservation.committed_nano_usd)).toBe(
      BigInt(before.reservation.committed_nano_usd) +
        BigInt(child.worstCase.nanoUsd),
    );
    expect(afterControl.attemptCount).toBe("2");
    expect(afterControl.childAttemptCount).toBe("1");
    expect(runner.fetch).toHaveBeenCalledTimes(1);
  }, 180_000);

  it("extends a Shared generated checkpoint in a second pass and replays the replacement", async () => {
    if (!connection) throw new Error("Database connection is not initialized.");
    const databaseConnection = connection;
    const suffix = randomUUID();
    const longMayaText = `Maya's retained Room source ${suffix}. ${"The verified historical project decision remains available. ".repeat(58)}`;
    const longDanielText = `Daniel's retained Room source ${suffix}. ${"The approved implementation detail remains confirmed. ".repeat(58)}`;
    expect(longMayaText.length).toBeLessThanOrEqual(4_000);
    expect(longDanielText.length).toBeLessThanOrEqual(4_000);
    const room = await createSharedRoomTurn({
      connection: databaseConnection,
      environment,
      suffix,
      history: [
        { author: "maya", text: longMayaText },
        { author: "daniel", text: longDanielText },
        { author: "maya", text: longMayaText },
      ],
    });
    const {
      database,
      fixtureNamespace,
      fixture,
      acquired,
      contextPort,
      loaded,
    } = room;
    const modelProfile = personalWireInput().profile;
    const policy = {
      revision: acquired.turn.policyRevision,
      mode: "shared_context_fixture",
      instructionsRef: "shared-compaction-instructions/1",
      instructions: "Use the authorized Room history to answer the request.",
    };
    const budgetProfile = {
      revision: "shared-compaction-budget/1",
      modelProfileRevision: modelProfile.revision,
      window: 16_384,
      maxInputTokens: 7_000,
      outputReserve: modelProfile.maxOutputTokens,
      safetyMargin: 256,
      compactionTriggerTokens: 7_000,
    };
    const countInput = createSharedCountInput();
    const firstSnapshotId = `shared-compaction-multipass-first-${suffix}`;
    const firstPlan = await planSharedContext({
      loaded,
      turn: acquired.turn,
      profile: modelProfile,
      policy,
      budgetProfile,
      countInput,
      safetyIdentifier: `shared-compaction-multipass-${suffix}`,
      snapshotId: firstSnapshotId,
      keepRecentTokens: 1_024,
      retentionRevision: "shared-compaction-retention-pass1/1",
    });
    expect(firstPlan.assembly.pressure.inputTokens).toBeGreaterThan(7_000);
    expect(firstPlan.plannedPhases).toEqual(["history"]);
    expect(firstPlan.plan.candidate.sourceRefs).toEqual(
      loaded.scope.dependencyRefs.slice(0, 1),
    );
    expect(
      firstPlan.plan.retainedMessages.map(({ sourceRef }) => sourceRef),
    ).toEqual(loaded.scope.dependencyRefs.slice(1));
    const lastHistory = loaded.messages.find(
      ({ id }) => id === room.historyIds.at(-1),
    );
    if (!lastHistory?.sourceRef) {
      throw new Error("Expected the final canonical history source.");
    }
    expect(BigInt(firstPlan.plan.candidate.throughSeq)).toBeLessThan(
      BigInt(lastHistory.sourceRef.seq),
    );
    expect(
      firstPlan.plan.retainedMessages.map(
        ({ sourceRef }) => sourceRef?.sourceId,
      ),
    ).toContain(lastHistory.sourceRef.sourceId);

    const checkpointPort: ConversationRuntimeCheckpointPort =
      createSharedRuntimeCheckpointStore({ database, fixtureNamespace });
    const firstPreparation = await checkpointPort.prepareGenerated({
      principalId: fixture.daniel.id,
      turn: acquired.turn,
      throughSeq: firstPlan.plan.candidate.throughSeq,
    });
    if (firstPreparation.status !== "prepared") {
      throw new Error(
        `Expected first Shared proposal, got ${firstPreparation.status}.`,
      );
    }
    expect(firstPreparation.proposal.sourceRefs).toEqual(
      firstPlan.plan.candidate.sourceRefs,
    );
    const promptFormat = {
      revision: "shared-compaction-prompt/1",
      historyInstructions:
        "Summarize the verified earlier Room history faithfully.",
      turnPrefixInstructions:
        "Preserve the current request and intent faithfully.",
    } as const;
    const firstSource = {
      turn: acquired.turn,
      scope: loaded.scope,
      readStamp: loaded.readStamp,
      sourceSnapshotId: firstSnapshotId,
      proposal: firstPreparation.proposal,
      previousCheckpoint: null,
      promptFormatRevision: promptFormat.revision,
      plannedPhases: firstPlan.plannedPhases,
    } as const;
    const firstSummaryText = `Verified initial Room history summary ${suffix}.`;
    const summaryOutputs = [firstSummaryText];
    const runner = await createSharedSummaryRunner({
      room,
      profile: modelProfile,
      checkpointPort,
      summaryOutputs,
    });
    const firstPass = await runner.runPass({
      plan: firstPlan.plan,
      source: firstSource,
      previousSummary: null,
      contextWindow: budgetProfile.window,
      promptFormat,
    });
    expect(firstPass.bridge.status).toBe("generated");
    expect(runner.fetch).toHaveBeenCalledTimes(1);
    expect(firstPass.checkpointCommitInput.previousSummary).toBeNull();

    const firstCheckpointRead = await createSharedRuntimeCheckpointStore({
      database,
      fixtureNamespace,
    }).loadGenerated({
      principalId: fixture.daniel.id,
      turn: acquired.turn,
    });
    if (firstCheckpointRead.status !== "found") {
      throw new Error(
        `Expected persisted first checkpoint, got ${firstCheckpointRead.status}.`,
      );
    }
    const checkpoint1 = firstCheckpointRead.checkpoint;
    expect(checkpoint1.summary).toBe(firstPass.bridge.summary);
    expect(checkpoint1.throughSeq).toBe(firstPlan.plan.candidate.throughSeq);
    const afterFirstLoad = await contextPort.load({
      principalId: fixture.daniel.id,
      turn: acquired.turn,
      scopeId: `shared-compaction-multipass-${suffix}`,
    });
    if (afterFirstLoad.status !== "allowed") {
      throw new Error(
        `Expected Context with CP1, got ${afterFirstLoad.status}.`,
      );
    }
    expect(afterFirstLoad.checkpoint?.id).toBe(checkpoint1.id);
    expect(afterFirstLoad.scope.dependencyRefs).toEqual(
      loaded.scope.dependencyRefs,
    );
    expect(afterFirstLoad.messages.map(({ sourceRef }) => sourceRef)).toEqual(
      loaded.scope.dependencyRefs.filter(
        ({ seq }) => BigInt(seq) > BigInt(checkpoint1.throughSeq),
      ),
    );

    const secondSnapshotId = `shared-compaction-multipass-second-${suffix}`;
    expect(secondSnapshotId).not.toBe(firstSnapshotId);
    const secondPlan = await planSharedContext({
      loaded: afterFirstLoad,
      turn: acquired.turn,
      profile: modelProfile,
      policy,
      budgetProfile,
      countInput,
      safetyIdentifier: `shared-compaction-multipass-${suffix}`,
      snapshotId: secondSnapshotId,
      keepRecentTokens: 512,
      retentionRevision: "shared-compaction-retention-pass2/1",
    });
    expect(secondPlan.assembly.pressure.inputTokens).toBeGreaterThan(7_000);
    expect(secondPlan.assembly.pressure.exceedsSoftThreshold).toBe(true);
    expect(secondPlan.plan.previousSummary).toBe(checkpoint1.summary);
    expect(secondPlan.plan.candidate.sourceRefs).toEqual(
      loaded.scope.dependencyRefs.slice(0, 2),
    );
    expect(
      secondPlan.plan.retainedMessages.map(({ sourceRef }) => sourceRef),
    ).toEqual(loaded.scope.dependencyRefs.slice(2));
    expect(BigInt(secondPlan.plan.candidate.throughSeq)).toBeGreaterThan(
      BigInt(checkpoint1.throughSeq),
    );
    expect(secondPlan.plannedPhases).toEqual(["history"]);

    const secondPreparation = await checkpointPort.prepareGenerated({
      principalId: fixture.daniel.id,
      turn: acquired.turn,
      throughSeq: secondPlan.plan.candidate.throughSeq,
    });
    if (secondPreparation.status !== "prepared") {
      throw new Error(
        `Expected second Shared proposal, got ${secondPreparation.status}.`,
      );
    }
    expect(secondPreparation.proposal.expectedRevision).toBe("1");
    expect(secondPreparation.proposal.sourceRefs).toEqual(
      secondPlan.plan.candidate.sourceRefs,
    );
    const secondPreviousCheckpoint = {
      id: checkpoint1.id,
      revision: checkpoint1.revision,
      summaryDigest: sharedRuntimeCheckpointSummaryDigest(checkpoint1.summary),
    };
    const secondSource = {
      turn: acquired.turn,
      scope: afterFirstLoad.scope,
      readStamp: afterFirstLoad.readStamp,
      sourceSnapshotId: secondSnapshotId,
      proposal: secondPreparation.proposal,
      previousCheckpoint: secondPreviousCheckpoint,
      promptFormatRevision: promptFormat.revision,
      plannedPhases: secondPlan.plannedPhases,
    } as const;
    expect(secondSource.previousCheckpoint).toEqual({
      id: checkpoint1.id,
      revision: checkpoint1.revision,
      summaryDigest: sharedRuntimeCheckpointSummaryDigest(checkpoint1.summary),
    });

    const secondSummaryText = `${checkpoint1.summary}\n\nVerified the newly covered Room segment ${suffix}.`;
    summaryOutputs.push(secondSummaryText);
    const secondPass = await runner.generatePass({
      plan: secondPlan.plan,
      source: secondSource,
      previousSummary: checkpoint1.summary,
      contextWindow: budgetProfile.window,
      promptFormat,
    });
    expect(secondPass.bridge.status).toBe("generated");
    expect(secondPass.bridge.summary).toBe(secondSummaryText);
    expect(runner.fetch).toHaveBeenCalledTimes(2);
    expect(runner.phaseResults).toHaveLength(2);
    expect(secondPass.phaseResults.map(({ phase }) => phase)).toEqual([
      "history",
    ]);
    const secondSummaryRequestBody = runner.summaryRequestBodies[1];
    if (!secondSummaryRequestBody) {
      throw new Error("Expected the real second summary request.");
    }
    expect(
      collectStrings(JSON.parse(secondSummaryRequestBody)).some((text) =>
        text.includes(checkpoint1.summary),
      ),
    ).toBe(true);

    runner.checkpointCommitInputs.push(secondPass.checkpointCommitInput);
    const predecessorFaultObserver =
      createSharedCheckpointPredecessorFaultObserver({
        connection: databaseConnection,
        room,
      });
    const rebuiltCheckpointStore = createSharedRuntimeCheckpointStore({
      database: predecessorFaultObserver.database,
      fixtureNamespace,
    });
    const rebuiltCheckpointPort: ConversationRuntimeCheckpointPort =
      rebuiltCheckpointStore;
    predecessorFaultObserver.arm();
    const faultedCommit = await rebuiltCheckpointStore.commitGenerated(
      secondPass.checkpointCommitInput,
    );
    predecessorFaultObserver.disableFault();
    expect(predecessorFaultObserver.readObservation()).toEqual({
      previousSummaryReadCount: 1,
      nativeGraphReadCount: 1,
      predecessorFaultInjected: true,
    });
    const checkpointAfterFault = await createSharedRuntimeCheckpointStore({
      database,
      fixtureNamespace,
    }).loadGenerated({
      principalId: fixture.daniel.id,
      turn: acquired.turn,
    });
    expect(checkpointAfterFault.status).toBe("found");
    if (checkpointAfterFault.status !== "found") {
      throw new Error(
        `Expected CP1 after predecessor fault, got ${checkpointAfterFault.status}.`,
      );
    }
    expect(checkpointAfterFault.checkpoint).toEqual(checkpoint1);
    expect(
      (
        await readSharedCheckpointMetadataRows({
          connection: databaseConnection,
          room,
        })
      ).rows,
    ).toEqual([{ id: checkpoint1.id, revision: checkpoint1.revision }]);

    const secondPassCommit = await rebuiltCheckpointStore.commitGenerated(
      secondPass.checkpointCommitInput,
    );
    expect(secondPassCommit.status).toBe("committed");
    if (secondPassCommit.status !== "committed") {
      throw new Error(
        `Expected fault-free second pass commit, got ${secondPassCommit.status}.`,
      );
    }
    const secondCheckpointRead = await rebuiltCheckpointStore.loadGenerated({
      principalId: fixture.daniel.id,
      turn: acquired.turn,
    });
    if (secondCheckpointRead.status !== "found") {
      throw new Error(
        `Expected replacement CP2, got ${secondCheckpointRead.status}.`,
      );
    }
    const checkpoint2 = secondCheckpointRead.checkpoint;
    expect(checkpoint2.id).toBe(checkpoint1.id);
    expect(BigInt(checkpoint2.revision)).toBe(
      BigInt(checkpoint1.revision) + 1n,
    );
    expect(BigInt(checkpoint2.throughSeq)).toBeGreaterThan(
      BigInt(checkpoint1.throughSeq),
    );
    expect(checkpoint2.summary).toBe(secondSummaryText);
    expect(checkpoint2.summary).toContain(checkpoint1.summary);
    expect(secondPass.checkpointCommitInput.previousSummary).toBe(
      checkpoint1.summary,
    );
    expect(secondPass.checkpointCommitInput.source.previousCheckpoint).toEqual(
      secondPreviousCheckpoint,
    );
    const replayReplacement = await rebuiltCheckpointPort.commitGenerated(
      secondPass.checkpointCommitInput,
    );
    expect(replayReplacement.status).toBe("noop");
    if (replayReplacement.status !== "noop") {
      throw new Error(
        `Expected replacement replay noop, got ${replayReplacement.status}.`,
      );
    }
    expect(replayReplacement.checkpoint.id).toBe(checkpoint2.id);
    expect(replayReplacement.checkpoint.revision).toBe(checkpoint2.revision);
    expect(runner.fetch).toHaveBeenCalledTimes(2);
    expect(runner.phaseResults).toHaveLength(2);

    const afterSecondLoad = await contextPort.load({
      principalId: fixture.daniel.id,
      turn: acquired.turn,
      scopeId: `shared-compaction-multipass-${suffix}`,
    });
    if (afterSecondLoad.status !== "allowed") {
      throw new Error(
        `Expected Context with CP2, got ${afterSecondLoad.status}.`,
      );
    }
    expect(afterSecondLoad.checkpoint?.id).toBe(checkpoint2.id);
    expect(afterSecondLoad.checkpoint?.revision).toBe(checkpoint2.revision);
    expect(afterSecondLoad.checkpoint?.summary).toBe(checkpoint2.summary);
    expect(afterSecondLoad.scope.dependencyRefs).toEqual(
      loaded.scope.dependencyRefs,
    );
    expect(afterSecondLoad.messages.map(({ sourceRef }) => sourceRef)).toEqual(
      loaded.scope.dependencyRefs.filter(
        ({ seq }) => BigInt(seq) > BigInt(checkpoint2.throughSeq),
      ),
    );
    const continuationAssembly = await assembleConversationContext(
      {
        turn: acquired.turn,
        scope: afterSecondLoad.scope,
        checkpoint: afterSecondLoad.checkpoint,
        messages: afterSecondLoad.messages,
        readStamp: afterSecondLoad.readStamp,
        policy,
        profile: modelProfile,
        safetyIdentifier: `shared-compaction-multipass-continuation-${suffix}`,
        snapshotId: `shared-compaction-multipass-continuation-${suffix}`,
        assembledAt: observedAt,
        budgetProfile,
      },
      { countInput },
    );
    expect(continuationAssembly.status).toBe("ready");
    if (continuationAssembly.status !== "ready") {
      throw new Error(
        `Expected CP2 to fit continuation, got ${continuationAssembly.status}.`,
      );
    }
    expect(continuationAssembly.countEvidence.inputTokens).toBeLessThanOrEqual(
      7_000,
    );
    expect(continuationAssembly.snapshot.checkpoint).toMatchObject({
      id: checkpoint2.id,
      revision: checkpoint2.revision,
      summary: checkpoint2.summary,
    });
    const wire = JSON.parse(
      continuationAssembly.actualPreview.serializedRequest,
    ) as { input?: unknown };
    expect(Array.isArray(wire.input)).toBe(true);
    const wireMessages = parseConversationWireMessageEnvelopes(wire.input);
    const runtimeContext = wireMessages.find(
      (envelope) => envelope.kind === "runtime_context",
    );
    if (!runtimeContext) {
      throw new Error("Expected the runtime Context wire envelope.");
    }
    expect(runtimeContext.checkpoint).toMatchObject({
      id: checkpoint2.id,
      revision: checkpoint2.revision,
      throughSeq: checkpoint2.throughSeq,
      summary: checkpoint2.summary,
    });
    const humanMessages = wireMessages.filter(
      (envelope) => envelope.kind === "human_message",
    );
    expect(
      humanMessages.filter((envelope) => envelope.sourceId === room.triggerId),
    ).toHaveLength(1);
    const untouchedTail = afterSecondLoad.messages.filter(
      ({ sourceRef }) =>
        sourceRef !== null &&
        BigInt(sourceRef.seq) > BigInt(checkpoint2.throughSeq),
    );
    expect(untouchedTail.length).toBeGreaterThan(0);
    for (const message of untouchedTail) {
      const wireMessage = humanMessages.find(
        (envelope) => envelope.sourceId === message.sourceRef?.sourceId,
      );
      expect(wireMessage?.text).toBe(message.content);
    }
    expect(
      humanMessages.find((envelope) => envelope.sourceId === room.triggerId)
        ?.text,
    ).toBe(room.triggerText);

    const summaryPhase = runner.phaseResults.at(-1);
    if (!summaryPhase) {
      throw new Error("Expected the second native summary predecessor.");
    }
    const summaryAttempt = await runner.attemptService.read({
      operationId: acquired.turn.operationId,
      nodeId: summaryPhase.nodeId,
    });
    if (
      summaryAttempt.status !== "found" ||
      !summaryAttempt.receipt.firstTerminal
    ) {
      throw new Error("Expected the native CP2 summary terminal receipt.");
    }
    const continuationNode = await runner.nodeService.append({
      operationId: acquired.turn.operationId,
      predecessor: {
        nodeId: summaryPhase.nodeId,
        attemptId: summaryAttempt.receipt.admission.attemptId,
        resultEventDigest: summaryAttempt.receipt.firstTerminal.eventDigest,
      },
      node: {
        logicalNodeKey: `shared-compaction-multipass-continuation-${suffix}`,
        snapshotId: continuationAssembly.snapshot.snapshotId,
        purpose: "reply",
        profile: runner.providerProfile,
        requestKind: "conversation",
        preview: continuationAssembly.actualPreview,
        boundary: runner.boundary,
        worstCase: {
          inputTokens: continuationAssembly.countEvidence.inputTokens,
          outputTokens: modelProfile.maxOutputTokens,
          nanoUsd: 20_000,
        },
      },
    });
    if (continuationNode.status !== "appended") {
      throw new Error(
        `Expected appended conversation continuation, got ${continuationNode.status}.`,
      );
    }
    let continuationAuthorityStatus = "not_called";
    const continuation = await runner.attemptService.beginDispatch({
      operationId: acquired.turn.operationId,
      nodeId: continuationNode.node.nodeId,
      snapshotId: continuationAssembly.snapshot.snapshotId,
      profile: runner.providerProfile,
      requestKind: "conversation",
      preview: continuationAssembly.actualPreview,
      expectedAuthorizationRevision: 1,
      expectedBudgetRevision: continuationNode.node.ordinal,
      availability: {
        gateId: runner.availability.gateId,
        revision: runner.availability.revision,
      },
      semantic: {
        breakerId: runner.semantic.breakerId,
        revision: runner.semantic.revision,
      },
      costEvidence: {
        countEvidence: {
          requestDigest: continuationAssembly.countEvidence.requestDigest,
          projectionDigest: continuationAssembly.countEvidence.projectionDigest,
          inputTokens: continuationAssembly.countEvidence.inputTokens,
          method: continuationAssembly.countEvidence.method,
        },
        costPolicyRef: runner.providerProfile.profile.costPolicyRef,
        worstCase: continuationNode.node.worstCase,
      },
      boundary: runner.boundary,
      authorizeWithin: async (
        transaction: ConversationRuntimeTransaction,
        identity: ConversationRuntimeAuthorizeIdentity,
      ) => {
        const result = await runner.authorityPort.authorizeConversationWithin(
          transaction,
          {
            principalId: fixture.daniel.id,
            workerId: room.workerId,
            turn: acquired.turn,
            scope: continuationAssembly.conversation.scope,
            snapshot: continuationAssembly.snapshot,
            readStamp: afterSecondLoad.readStamp,
          },
          identity,
        );
        continuationAuthorityStatus = result.status;
        if (result.status === "authorized") {
          expect(result.operationalQuotaScope).toBe(`case:${fixture.caseId}`);
        }
        return result;
      },
    });
    if (continuation.status !== "issued") {
      throw new Error(
        `Expected second-pass continuation B1, got ${continuation.status}; authority callback=${continuationAuthorityStatus}.`,
      );
    }
    expect(continuation.sendAuthorized).toBe(true);
    expect(runner.fetch).toHaveBeenCalledTimes(2);
    expect(faultedCommit.status).toBe("unavailable");
  });

  it("compacts real Shared human and assistant history through both summary phases", async () => {
    if (!connection) throw new Error("Database connection is not initialized.");
    const databaseConnection = connection;
    const suffix = randomUUID();
    const repeatedHistory =
      "The participants confirmed this Room detail for later reference. ".repeat(
        52,
      );
    const mayaText =
      `@Emorapy, preserve the confirmed Room context ${suffix}. ${repeatedHistory}`.trimEnd();
    const danielText =
      `@Emorapy, preserve the later confirmed Room context ${suffix}. ${repeatedHistory}`.trimEnd();
    const triggerText = `@Emorapy, answer from the approved Room history ${suffix}.`;
    expect(mayaText.length).toBeLessThanOrEqual(4_000);
    expect(danielText.length).toBeLessThanOrEqual(4_000);
    const published: SharedLegacyPublication[] = [];
    let legacyProviderInvocationCount = 0;

    const room = await createSharedRoomTurn({
      connection: databaseConnection,
      environment,
      suffix,
      history: [],
      triggerText,
      beforeTrigger: async ({
        connection: activeConnection,
        fixture,
        fixtureNamespace,
      }) => {
        const publisher = await createSharedLegacyConversePublisher({
          connection: activeConnection,
          fixture,
          fixtureNamespace,
        });
        published.push(
          await publisher.publish({
            actorId: fixture.maya.id,
            idempotencyKey: `shared-compaction-${suffix}-maya-converse`,
            text: mayaText,
          }),
        );
        published.push(
          await publisher.publish({
            actorId: fixture.daniel.id,
            idempotencyKey: `shared-compaction-${suffix}-daniel-converse`,
            text: danielText,
          }),
        );
        legacyProviderInvocationCount = publisher.providerInvocationCount();
      },
    });
    const {
      database,
      fixtureNamespace,
      fixture,
      acquired,
      contextPort,
      loaded,
    } = room;
    expect(published).toHaveLength(2);
    expect(legacyProviderInvocationCount).toBe(2);
    const firstPublication = published[0];
    const secondPublication = published[1];
    if (!firstPublication || !secondPublication) {
      throw new Error("Expected both true legacy Converse publications.");
    }

    const expectedSourceIds = [
      firstPublication.mentionId,
      firstPublication.message.id,
      secondPublication.mentionId,
      secondPublication.message.id,
      room.triggerId,
    ];
    expect(loaded.messages.map(({ id }) => id)).toEqual(expectedSourceIds);
    const canonicalRefs = loaded.messages.map(({ sourceRef }) => {
      if (sourceRef === null) {
        throw new Error(
          "Expected every Shared message to retain its SourceRef.",
        );
      }
      return sourceRef;
    });
    expect(canonicalRefs).toEqual(loaded.scope.dependencyRefs);
    expect(
      loaded.messages.map(({ role, speakerId }) => ({ role, speakerId })),
    ).toEqual([
      { role: "user", speakerId: fixture.maya.id },
      { role: "assistant", speakerId: null },
      { role: "user", speakerId: fixture.daniel.id },
      { role: "assistant", speakerId: null },
      { role: "user", speakerId: fixture.daniel.id },
    ]);
    expect(loaded.messages.map(({ content }) => content)).toEqual([
      firstPublication.mentionText,
      firstPublication.message.display_content,
      secondPublication.mentionText,
      secondPublication.message.display_content,
      room.triggerText,
    ]);

    const modelProfile = personalWireInput().profile;
    const policy = {
      revision: acquired.turn.policyRevision,
      mode: "shared_context_fixture",
      instructionsRef: "shared-compaction-instructions/1",
      instructions: "Use the authorized Room history to answer the request.",
    };
    const budgetProfile = {
      revision: "shared-compaction-budget/1",
      modelProfileRevision: modelProfile.revision,
      window: 16_384,
      maxInputTokens: 7_000,
      outputReserve: modelProfile.maxOutputTokens,
      safetyMargin: 256,
      compactionTriggerTokens: 7_000,
    };
    const countInput = createSharedCountInput();
    const snapshotId = `shared-compaction-dual-phase-${suffix}`;
    const planResult = await planSharedContext({
      loaded,
      turn: acquired.turn,
      profile: modelProfile,
      policy,
      budgetProfile,
      countInput,
      safetyIdentifier: `shared-compaction-dual-phase-${suffix}`,
      snapshotId,
      keepRecentTokens: 64,
      retentionRevision: "shared-compaction-retention-dual-phase/1",
    });
    const { assembly, plan, plannedPhases } = planResult;
    const plannedPrefixIds = plan.candidate.sourceRefs.map(
      ({ sourceId }) => sourceId,
    );
    const retainedIds = plan.retainedMessages.map(
      ({ sourceRef }) => sourceRef?.sourceId,
    );
    const splitDiagnostic = JSON.stringify({
      measuredInputTokens: assembly.pressure.inputTokens,
      splitTurn: plan.isSplitTurn,
      phases: plannedPhases,
      plannedPrefixIds,
      retainedIds,
      historyPhaseMessages: plan.messagesToSummarize.length,
      turnPrefixMessages: plan.turnPrefixMessages.length,
    });
    if (
      assembly.pressure.inputTokens <= 7_000 ||
      !plan.isSplitTurn ||
      plannedPhases.length !== 2 ||
      plan.messagesToSummarize.length === 0 ||
      plan.turnPrefixMessages.length === 0 ||
      JSON.stringify(plannedPhases) !==
        JSON.stringify(["history", "turn_prefix"]) ||
      JSON.stringify(plan.candidate.sourceRefs) !==
        JSON.stringify(canonicalRefs.slice(0, 3)) ||
      JSON.stringify(
        plan.retainedMessages.map(({ sourceRef }) => sourceRef),
      ) !== JSON.stringify(canonicalRefs.slice(3))
    ) {
      throw new Error(
        `Shared dual-phase planner cut mismatch: ${splitDiagnostic}`,
      );
    }
    const senderSuffix = ` sender={"id":"${fixture.daniel.id}"}`;
    const triggerEstimate = Math.ceil(
      (room.triggerText.length + senderSuffix.length) / 4,
    );
    const secondAssistantEstimate = Math.ceil(
      secondPublication.message.display_content.length / 4,
    );
    expect(triggerEstimate).toBeLessThan(64);
    expect(triggerEstimate + secondAssistantEstimate).toBeGreaterThanOrEqual(
      64,
    );
    expect(plan.candidate.sourceRefs).toEqual(canonicalRefs.slice(0, 3));
    expect(plan.candidate.throughSeq).toBe(canonicalRefs[2]?.seq);
    expect(plan.retainedMessages.map(({ sourceRef }) => sourceRef)).toEqual(
      canonicalRefs.slice(3),
    );
    expect(
      collectStrings(plan.messagesToSummarize).some((text) =>
        text.includes(firstPublication.mentionText),
      ),
    ).toBe(true);
    expect(
      collectStrings(plan.messagesToSummarize).some((text) =>
        text.includes(firstPublication.message.display_content),
      ),
    ).toBe(true);
    expect(
      collectStrings(plan.turnPrefixMessages).some((text) =>
        text.includes(secondPublication.mentionText),
      ),
    ).toBe(true);

    const checkpointPort: ConversationRuntimeCheckpointPort =
      createSharedRuntimeCheckpointStore({ database, fixtureNamespace });
    const preparation = await checkpointPort.prepareGenerated({
      principalId: fixture.daniel.id,
      turn: acquired.turn,
      throughSeq: plan.candidate.throughSeq,
    });
    if (preparation.status !== "prepared") {
      throw new Error(
        `Expected a generated-only Shared proposal, got ${preparation.status}.`,
      );
    }
    expect(preparation.proposal.sourceRefs).toEqual(plan.candidate.sourceRefs);
    const promptFormat = {
      revision: "shared-compaction-prompt/1",
      historyInstructions:
        "Summarize the verified earlier Room history faithfully.",
      turnPrefixInstructions:
        "Preserve the current request and intent faithfully.",
    } as const;
    const source = {
      turn: acquired.turn,
      scope: loaded.scope,
      readStamp: loaded.readStamp,
      sourceSnapshotId: snapshotId,
      proposal: preparation.proposal,
      previousCheckpoint: null,
      promptFormatRevision: promptFormat.revision,
      plannedPhases,
    } as const;
    const historySummaryText = `Verified both published Room turns ${suffix}.`;
    const turnPrefixSummaryText = `The current request concerns the approved Room history ${suffix}.`;
    const expectedSummary = `${historySummaryText}\n\n---\n\n**Turn Context (split turn):**\n\n${turnPrefixSummaryText}`;
    const runner = await createSharedSummaryRunner({
      room,
      profile: modelProfile,
      checkpointPort,
      summaryOutputs: [historySummaryText, turnPrefixSummaryText],
    });
    const pass = await runner.runPass({
      plan,
      source,
      previousSummary: null,
      contextWindow: budgetProfile.window,
      promptFormat,
    });
    expect(pass.bridge.status).toBe("generated");
    expect(pass.bridge.summary).toBe(expectedSummary);
    expect(runner.fetch).toHaveBeenCalledTimes(2);
    expect(runner.phaseResults.map(({ phase }) => phase)).toEqual([
      "history",
      "turn_prefix",
    ]);
    expect(runner.checkpointCommitInputs).toHaveLength(1);
    expect(pass.checkpointCommitInput.source.sourceSnapshotId).toBe(snapshotId);
    expect(pass.checkpointCommitInput.phases.map(({ phase }) => phase)).toEqual(
      ["history", "turn_prefix"],
    );

    const phaseResult = runner.phaseResults;
    if (phaseResult.length !== 2 || !phaseResult[0] || !phaseResult[1]) {
      throw new Error("Expected exactly two native summary phase results.");
    }
    const phaseNodeBindings = await databaseConnection.pool.query<{
      node_id: string;
      snapshot_id: string;
      purpose: string;
      ordinal: string;
    }>(
      `select node_id::text, snapshot_id, purpose, ordinal::text as ordinal
       from provider_runtime_node_bindings
       where fixture_namespace = $1
         and node_id in ($2::uuid, $3::uuid)
       order by ordinal`,
      [fixtureNamespace, phaseResult[0]?.nodeId, phaseResult[1]?.nodeId],
    );
    expect(phaseNodeBindings.rows).toEqual([
      {
        node_id: phaseResult[0]?.nodeId,
        snapshot_id: snapshotId,
        purpose: "compaction",
        ordinal: "1",
      },
      {
        node_id: phaseResult[1]?.nodeId,
        snapshot_id: snapshotId,
        purpose: "compaction",
        ordinal: "2",
      },
    ]);

    const rebuiltCheckpointStore = createSharedRuntimeCheckpointStore({
      database,
      fixtureNamespace,
    });
    const rebuiltCheckpointPort: ConversationRuntimeCheckpointPort =
      rebuiltCheckpointStore;
    const loadedCheckpoint = await rebuiltCheckpointStore.loadGenerated({
      principalId: fixture.daniel.id,
      turn: acquired.turn,
    });
    if (loadedCheckpoint.status !== "found") {
      throw new Error(
        `Expected persisted dual-phase checkpoint, got ${loadedCheckpoint.status}.`,
      );
    }
    expect(loadedCheckpoint.checkpoint.summary).toBe(expectedSummary);
    expect(loadedCheckpoint.checkpoint.throughSeq).toBe(
      plan.candidate.throughSeq,
    );
    expect(loadedCheckpoint.checkpoint.sourceRefs).toEqual(
      plan.candidate.sourceRefs,
    );
    expect(loadedCheckpoint.checkpoint.revision).toBe("1");
    expect(loadedCheckpoint.generationProof.sourceSnapshotId).toBe(snapshotId);
    expect(
      loadedCheckpoint.generationProof.phases.map(({ phase }) => phase),
    ).toEqual(["history", "turn_prefix"]);
    expect(loadedCheckpoint.generationProof.phases).toHaveLength(2);
    const replayCommit = await rebuiltCheckpointPort.commitGenerated(
      pass.checkpointCommitInput,
    );
    expect(replayCommit.status).toBe("noop");
    if (replayCommit.status !== "noop") {
      throw new Error(
        `Expected durable checkpoint replay noop, got ${replayCommit.status}.`,
      );
    }
    expect(replayCommit.checkpoint.id).toBe(loadedCheckpoint.checkpoint.id);
    expect(replayCommit.checkpoint.revision).toBe(
      loadedCheckpoint.checkpoint.revision,
    );
    expect(runner.fetch).toHaveBeenCalledTimes(2);

    const reloaded = await contextPort.load({
      principalId: fixture.daniel.id,
      turn: acquired.turn,
      scopeId: `shared-compaction-dual-phase-reload-${suffix}`,
    });
    if (reloaded.status !== "allowed") {
      throw new Error(
        `Expected Context reload with dual-phase checkpoint, got ${reloaded.status}.`,
      );
    }
    expect(reloaded.checkpoint?.summary).toBe(expectedSummary);
    expect(reloaded.scope.dependencyRefs).toEqual(loaded.scope.dependencyRefs);
    expect(reloaded.messages.map(({ sourceRef }) => sourceRef)).toEqual(
      canonicalRefs.filter(
        ({ seq }) =>
          BigInt(seq) > BigInt(loadedCheckpoint.checkpoint.throughSeq),
      ),
    );
    expect(
      reloaded.messages.map(({ id, role, speakerId, content }) => ({
        id,
        role,
        speakerId,
        content,
      })),
    ).toEqual([
      {
        id: secondPublication.message.id,
        role: "assistant",
        speakerId: null,
        content: secondPublication.message.display_content,
      },
      {
        id: room.triggerId,
        role: "user",
        speakerId: fixture.daniel.id,
        content: room.triggerText,
      },
    ]);

    const continuationAssembly = await assembleConversationContext(
      {
        turn: acquired.turn,
        scope: reloaded.scope,
        checkpoint: reloaded.checkpoint,
        messages: reloaded.messages,
        readStamp: reloaded.readStamp,
        policy,
        profile: modelProfile,
        safetyIdentifier: `shared-compaction-dual-phase-continuation-${suffix}`,
        snapshotId: `shared-compaction-dual-phase-continuation-${suffix}`,
        assembledAt: observedAt,
        budgetProfile,
      },
      { countInput },
    );
    if (continuationAssembly.status !== "ready") {
      throw new Error(
        `Expected dual-phase checkpoint to fit continuation, got ${continuationAssembly.status}.`,
      );
    }
    expect(continuationAssembly.countEvidence.inputTokens).toBeLessThanOrEqual(
      7_000,
    );
    expect(continuationAssembly.snapshot.checkpoint).toMatchObject({
      id: loadedCheckpoint.checkpoint.id,
      revision: loadedCheckpoint.checkpoint.revision,
      throughSeq: loadedCheckpoint.checkpoint.throughSeq,
      summary: expectedSummary,
    });
    const wire = JSON.parse(
      continuationAssembly.actualPreview.serializedRequest,
    ) as { input?: unknown };
    const wireMessages = parseConversationWireMessageEnvelopes(wire.input);
    const runtimeContext = wireMessages.find(
      (envelope) => envelope.kind === "runtime_context",
    );
    if (!runtimeContext) {
      throw new Error("Expected the runtime Context wire envelope.");
    }
    expect(runtimeContext.checkpoint).toMatchObject({
      id: loadedCheckpoint.checkpoint.id,
      revision: loadedCheckpoint.checkpoint.revision,
      throughSeq: loadedCheckpoint.checkpoint.throughSeq,
      summary: expectedSummary,
    });
    const wireSourceMessages = wireMessages
      .filter(
        (envelope) =>
          envelope.kind === "human_message" ||
          envelope.kind === "assistant_message",
      )
      .map((envelope) => ({
        kind: envelope.kind,
        sourceId: envelope.sourceId,
        speakerId: envelope.speakerId,
        text: envelope.text,
      }));
    expect(wireSourceMessages).toEqual([
      {
        kind: "assistant_message",
        sourceId: secondPublication.message.id,
        speakerId: null,
        text: secondPublication.message.display_content,
      },
      {
        kind: "human_message",
        sourceId: room.triggerId,
        speakerId: fixture.daniel.id,
        text: room.triggerText,
      },
    ]);

    const summaryPhase = runner.phaseResults.at(-1);
    if (!summaryPhase || summaryPhase.outcome.kind !== "summary") {
      throw new Error("Expected the true turn-prefix summary predecessor.");
    }
    const summaryAttempt = await runner.attemptService.read({
      operationId: acquired.turn.operationId,
      nodeId: summaryPhase.nodeId,
    });
    if (
      summaryAttempt.status !== "found" ||
      !summaryAttempt.receipt.firstTerminal
    ) {
      throw new Error("Expected the terminal turn-prefix summary receipt.");
    }
    const continuationNode = await runner.nodeService.append({
      operationId: acquired.turn.operationId,
      predecessor: {
        nodeId: summaryPhase.nodeId,
        attemptId: summaryAttempt.receipt.admission.attemptId,
        resultEventDigest: summaryAttempt.receipt.firstTerminal.eventDigest,
      },
      node: {
        logicalNodeKey: `shared-compaction-dual-phase-continuation-${suffix}`,
        snapshotId: continuationAssembly.snapshot.snapshotId,
        purpose: "reply",
        profile: runner.providerProfile,
        requestKind: "conversation",
        preview: continuationAssembly.actualPreview,
        boundary: runner.boundary,
        worstCase: {
          inputTokens: continuationAssembly.countEvidence.inputTokens,
          outputTokens: modelProfile.maxOutputTokens,
          nanoUsd: 20_000,
        },
      },
    });
    if (continuationNode.status !== "appended") {
      throw new Error(
        `Expected appended dual-phase conversation node, got ${continuationNode.status}.`,
      );
    }
    let continuationAuthorityStatus = "not_called";
    const continuation = await runner.attemptService.beginDispatch({
      operationId: acquired.turn.operationId,
      nodeId: continuationNode.node.nodeId,
      snapshotId: continuationAssembly.snapshot.snapshotId,
      profile: runner.providerProfile,
      requestKind: "conversation",
      preview: continuationAssembly.actualPreview,
      expectedAuthorizationRevision: 1,
      expectedBudgetRevision: continuationNode.node.ordinal,
      availability: {
        gateId: runner.availability.gateId,
        revision: runner.availability.revision,
      },
      semantic: {
        breakerId: runner.semantic.breakerId,
        revision: runner.semantic.revision,
      },
      costEvidence: {
        countEvidence: {
          requestDigest: continuationAssembly.countEvidence.requestDigest,
          projectionDigest: continuationAssembly.countEvidence.projectionDigest,
          inputTokens: continuationAssembly.countEvidence.inputTokens,
          method: continuationAssembly.countEvidence.method,
        },
        costPolicyRef: runner.providerProfile.profile.costPolicyRef,
        worstCase: continuationNode.node.worstCase,
      },
      boundary: runner.boundary,
      authorizeWithin: async (
        transaction: ConversationRuntimeTransaction,
        identity: ConversationRuntimeAuthorizeIdentity,
      ) => {
        const result = await runner.authorityPort.authorizeConversationWithin(
          transaction,
          {
            principalId: fixture.daniel.id,
            workerId: room.workerId,
            turn: acquired.turn,
            scope: continuationAssembly.conversation.scope,
            snapshot: continuationAssembly.snapshot,
            readStamp: reloaded.readStamp,
          },
          identity,
        );
        continuationAuthorityStatus = result.status;
        if (result.status === "authorized") {
          expect(result.operationalQuotaScope).toBe(`case:${fixture.caseId}`);
        }
        return result;
      },
    });
    if (continuation.status !== "issued") {
      throw new Error(
        `Expected dual-phase reply B1, got ${continuation.status}; authority callback=${continuationAuthorityStatus}.`,
      );
    }
    expect(continuation.sendAuthorized).toBe(true);
    expect(runner.fetch).toHaveBeenCalledTimes(2);
  }, 180_000);

  it.each([
    {
      name: "legacy Shared revision",
      runtimeRevision: null,
      approvedCapture: false,
    },
    {
      name: "v2 with an approved same-Case capture",
      runtimeRevision: "ecr_shared_runtime_v2",
      approvedCapture: true,
    },
  ] as const)(
    "authorizes a Shared conversation continuation after a real scoped history tool result ($name)",
    async (scenario) => {
      if (!connection)
        throw new Error("Database connection is not initialized.");
      const databaseConnection = connection;
      const suffix = randomUUID();
      const historyText = `Maya's approved Room source ${suffix}: retain the cedar pavilion detail.`;
      const memoryFixture = scenario.approvedCapture
        ? await createSharedToolCaseMemoryFixture({
            connection: databaseConnection,
            environment,
            suffix,
            approvedCapture: true,
          })
        : null;
      const room = await createSharedRoomTurn({
        connection: databaseConnection,
        environment,
        suffix,
        ...(memoryFixture === null ? {} : { fixture: memoryFixture.fixture }),
        ...(scenario.runtimeRevision === null
          ? {}
          : { runtimeRevision: scenario.runtimeRevision }),
        history: [{ author: "maya", text: historyText }],
        triggerText: `@Emorapy, read Maya's earlier source and use its exact detail ${suffix}.`,
      });
      const {
        database,
        fixtureNamespace,
        fixture,
        acquired,
        workerId,
        contextPort,
        loaded: rawLoaded,
      } = room;
      const loaded =
        memoryFixture === null
          ? rawLoaded
          : includeSharedCaseMemory(rawLoaded, memoryFixture.sharedCaseMemory);
      const sourceMessage = loaded.messages.find(
        ({ id }) => id === room.historyIds[0],
      );
      if (!sourceMessage?.sourceRef) {
        throw new Error("Expected Maya's true Room source reference.");
      }
      const sourceRef = sourceMessage.sourceRef;
      expect(sourceMessage.content).toBe(historyText);

      const modelProfile = personalWireInput().profile;
      const policy = {
        revision: acquired.turn.policyRevision,
        mode: "shared_context_fixture",
        instructionsRef: "shared-tool-continuation-instructions/1",
        instructions: "Read the requested source from this authorized Room.",
        ...(scenario.approvedCapture
          ? {
              sharedSpeakerProjection: "room_participant_v1" as const,
              sharedCaseMemoryProjection:
                "case_approved_perspectives_v1" as const,
            }
          : {}),
      };
      const budgetProfile = {
        revision: "shared-tool-continuation-budget/1",
        modelProfileRevision: modelProfile.revision,
        window: 16_384,
        maxInputTokens: 7_000,
        outputReserve: modelProfile.maxOutputTokens,
        safetyMargin: 256,
        compactionTriggerTokens: 7_000,
      };
      const countInput = createSharedCountInput();
      const assembled = await assembleConversationContext(
        {
          turn: acquired.turn,
          scope: loaded.scope,
          checkpoint: loaded.checkpoint,
          messages: loaded.messages,
          readStamp: loaded.readStamp,
          policy,
          profile: modelProfile,
          safetyIdentifier: `shared-tool-continuation-${suffix}`,
          snapshotId: `shared-tool-first-${suffix}`,
          assembledAt: observedAt,
          budgetProfile,
        },
        { countInput },
      );
      if (assembled.status !== "ready") {
        throw new Error(
          `Expected a ready initial Shared Context, got ${assembled.status}.`,
        );
      }
      expect(assembled.snapshot.dependencies).toEqual(
        loaded.scope.dependencyRefs,
      );
      expect(assembled.countEvidence.method).not.toBe("test_fixture");

      const callId = `shared-read-source-${suffix}`;
      const providerFetchBodies: string[] = [];
      const fetch = vi.fn<typeof globalThis.fetch>(async (_input, init) => {
        providerFetchBodies.push(
          typeof init?.body === "string" ? init.body : "",
        );
        return new Response(
          JSON.stringify({
            id: `resp_${randomUUID().replaceAll("-", "")}`,
            object: "response",
            status: "completed",
            model: modelProfile.requestedModel,
            output: [
              {
                id: `fc_${randomUUID().replaceAll("-", "")}`,
                type: "function_call",
                call_id: callId,
                name: "read_source",
                arguments: JSON.stringify({
                  sourceId: sourceRef.sourceId,
                  revision: sourceRef.revision,
                  cursor: null,
                }),
                status: "completed",
              },
            ],
            usage: {
              input_tokens: 48,
              input_tokens_details: { cached_tokens: 0 },
              output_tokens: 9,
              output_tokens_details: { reasoning_tokens: 0 },
              total_tokens: 57,
            },
          }),
          {
            status: 200,
            headers: {
              "content-type": "application/json",
              "x-request-id": `req_${randomUUID().replaceAll("-", "")}`,
            },
          },
        );
      });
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
        boundaryVersion: boundary.version,
        modelProfile,
        allowedReturnedModels: [modelProfile.requestedModel],
        costPolicyRef: {
          revision: "shared-tool-continuation-cost/1",
          digest: digest(
            `shared-tool-continuation-cost:${acquired.turn.operationId}`,
          ),
        },
      });
      const scopeKeyDigest = sharedRuntimeProviderScopeKeyDigest({
        fixtureNamespace,
        roomId: acquired.turn.threadId,
        epoch: acquired.turn.epoch,
      });
      const operationService = createConversationRuntimeOperationService({
        database,
        fixtureNamespace,
      });
      const firstWorstCase = {
        inputTokens: assembled.countEvidence.inputTokens,
        outputTokens: modelProfile.maxOutputTokens,
        nanoUsd: 20_000,
      };
      const registration = await operationService.register({
        operationId: acquired.turn.operationId,
        scopeKeyDigest,
        runtimeRevision: acquired.turn.runtimeRevision,
        authorization: {
          state: "authorized",
          revision: 1,
          decisionDigest: digest(
            `shared-tool-auth:${acquired.turn.operationId}`,
          ),
        },
        runPolicy: {
          schemaVersion: "ecr_runtime_run_policy/1",
          revision: "shared-tool-run-policy/1",
          maxProviderAttempts: 2,
          deadlineAt: new Date(Date.now() + 5 * 60_000).toISOString(),
          approvedProfileDigests: [providerProfile.digest],
        },
        reservation: {
          inputTokens: 100_000,
          outputTokens: modelProfile.maxOutputTokens * 2,
          nanoUsd: 1_000_000,
        },
        firstNode: {
          logicalNodeKey: `shared-tool-first-${fixtureNamespace}`,
          snapshotId: assembled.snapshot.snapshotId,
          purpose: "reply",
          profile: providerProfile,
          requestKind: "conversation",
          preview: assembled.actualPreview,
          boundary,
          worstCase: firstWorstCase,
        },
      });
      if (registration.status !== "registered") {
        throw new Error(
          `Expected Shared first-node registration, got ${registration.status}.`,
        );
      }

      const providerOperations = createProviderOperationService({
        database,
        fixtureNamespace,
      });
      const availability = await providerOperations.registerAvailabilityGate({
        gateId: randomUUID(),
        credentialProfileKey: providerProfile.profile.credentialProfileKey,
        projectKeyDigest: providerProfile.profile.projectKeyDigest,
        endpointClass: "responses",
        state: "available",
        revision: 1,
        notBefore: null,
        reasonCode: "synthetic_shared_tool_gate",
        decisionDigest: digest(`shared-tool-availability:${fixtureNamespace}`),
      });
      const attemptService = createConversationRuntimeAttemptService({
        database,
        fixtureNamespace,
      });
      const semantic = await attemptService.registerProfileGate({
        profile: providerProfile,
        decision: {
          reasonCode: "synthetic_shared_tool_profile",
          decisionDigest: digest(`shared-tool-profile:${fixtureNamespace}`),
        },
      });
      if (semantic.status !== "registered") {
        throw new Error(
          `Expected Shared tool profile gate, got ${semantic.status}.`,
        );
      }
      const nodeService = createConversationRuntimeNodeService({
        database,
        fixtureNamespace,
      });
      const authorityPort = createSharedRuntimeAuthorityPort({
        fixtureNamespace,
      });
      let firstAuthorityStatus = "not_called";
      const firstDispatch = await attemptService.beginDispatch({
        operationId: acquired.turn.operationId,
        nodeId: registration.receipt.firstNode.nodeId,
        snapshotId: assembled.snapshot.snapshotId,
        profile: providerProfile,
        requestKind: "conversation",
        preview: assembled.actualPreview,
        expectedAuthorizationRevision: 1,
        expectedBudgetRevision: registration.receipt.firstNode.ordinal,
        availability: {
          gateId: availability.gateId,
          revision: availability.revision,
        },
        semantic: {
          breakerId: semantic.breakerId,
          revision: semantic.revision,
        },
        costEvidence: {
          countEvidence: {
            requestDigest: assembled.countEvidence.requestDigest,
            projectionDigest: assembled.countEvidence.projectionDigest,
            inputTokens: assembled.countEvidence.inputTokens,
            method: assembled.countEvidence.method,
          },
          costPolicyRef: providerProfile.profile.costPolicyRef,
          worstCase: registration.receipt.firstNode.worstCase,
        },
        boundary,
        authorizeWithin: async (
          transaction: ConversationRuntimeTransaction,
          identity: ConversationRuntimeAuthorizeIdentity,
        ) => {
          const result = await authorityPort.authorizeConversationWithin(
            transaction,
            {
              principalId: fixture.daniel.id,
              workerId,
              turn: acquired.turn,
              scope: assembled.conversation.scope,
              snapshot: assembled.snapshot,
              readStamp: loaded.readStamp,
            },
            identity,
          );
          firstAuthorityStatus = result.status;
          if (result.status === "authorized") {
            expect(result.operationalQuotaScope).toBe(`case:${fixture.caseId}`);
          }
          return result;
        },
      });
      if (firstDispatch.status !== "issued") {
        throw new Error(
          `Expected initial Shared reply B1, got ${firstDispatch.status}; authority=${firstAuthorityStatus}.`,
        );
      }

      const readOperationAndBudget = async () => {
        const operations = await databaseConnection.pool.query<{
          operation_id: string;
          state: string;
          worker_id: string | null;
          fence: string | null;
          epoch: string;
          read_through_seq: string | null;
          membership_revision: string | null;
          eligibility_revision: string | null;
          claimed_run_started_at: string | null;
          execution_authority_digest: string | null;
          shared_case_memory_dependencies: string | null;
          lease_expires_at: string | null;
        }>(
          `select operation_id::text, state, worker_id, fence::text,
                epoch::text, read_through_seq::text,
                membership_revision::text, eligibility_revision::text,
                claimed_run_started_at::text, execution_authority_digest,
                shared_case_memory_dependencies::text,
                lease_expires_at::text
         from shared_runtime_operations
         where fixture_namespace = $1 and operation_id = $2::uuid`,
          [fixtureNamespace, acquired.turn.operationId],
        );
        const reservations = await databaseConnection.pool.query<{
          reservation_id: string;
          graph_id: string;
          state: string;
          revision: string;
          reserved_input_tokens: string;
          reserved_output_tokens: string;
          reserved_nano_usd: string;
          committed_input_tokens: string;
          committed_output_tokens: string;
          committed_nano_usd: string;
        }>(
          `select reservation_id::text, graph_id::text, state, revision::text,
                reserved_input_tokens::text, reserved_output_tokens::text,
                reserved_nano_usd::text, committed_input_tokens::text,
                committed_output_tokens::text, committed_nano_usd::text
         from provider_budget_reservations
         where fixture_namespace = $1 and graph_id = $2::uuid`,
          [fixtureNamespace, registration.receipt.graphId],
        );
        const attempts = await databaseConnection.pool.query<{ count: string }>(
          `select count(*)::text as count
         from provider_exposure_attempts
         where fixture_namespace = $1 and graph_id = $2::uuid`,
          [fixtureNamespace, registration.receipt.graphId],
        );
        if (
          operations.rows.length !== 1 ||
          reservations.rows.length !== 1 ||
          attempts.rows.length !== 1
        ) {
          throw new Error("Expected one Shared operation and reservation row.");
        }
        const operation = operations.rows[0];
        const reservation = reservations.rows[0];
        const attemptCount = attempts.rows[0];
        if (!operation || !reservation || !attemptCount) {
          throw new Error(
            "Expected complete Shared capture and budget evidence.",
          );
        }
        return { operation, reservation, attemptCount: attemptCount.count };
      };

      const scopedReadTools = createScopedConversationReadTools({
        sourcePort: contextPort.sourcePort,
        principalId: fixture.daniel.id,
        turn: acquired.turn,
        scope: loaded.scope,
        readStamp: loaded.readStamp,
        limits: {
          scanPageSources: 64,
          maxSearchResults: 10,
          excerptCodePoints: 512,
          readPageCodePoints: 4_096,
          maxQueryCodePoints: 128,
          maxCursorBytes: 2_048,
        },
      });
      const testOnlyStop = new Error(
        "test_only_stop_before_second_provider_call",
      );
      let prepareSnapshotReached = false;
      const capturedLoopState: {
        proposal?: ContextSnapshot;
        preview?: ProviderRequestPreview;
      } = {};
      let terminalOutcomeKind: string | null = null;
      const firstTerminalNativeStateHolder: {
        current: Awaited<ReturnType<typeof readOperationAndBudget>> | null;
      } = { current: null };
      const loopResult = await runOpenClawConversationTurn({
        conversation: assembled.conversation,
        attempt: {
          attemptId: firstDispatch.receipt.admission.attemptId,
          ordinal: firstDispatch.receipt.admission.ordinal,
          purpose: "reply",
        },
        allowedReturnedModels: providerProfile.profile.allowedReturnedModels,
        boundary: firstDispatch.boundary,
        observedAt: () => observedAt,
        now: () => Date.parse(observedAt),
        toolContinuation: {
          scopedReadTools,
          prepareSnapshot: async (proposal, preview) => {
            prepareSnapshotReached = true;
            capturedLoopState.proposal = proposal;
            capturedLoopState.preview = preview;
            throw testOnlyStop;
          },
          allocateNextAttempt: (current) => ({
            attemptId: `${current.attemptId}-tool-continuation`,
            ordinal: current.ordinal + 1,
            purpose: "tool_continuation",
          }),
          maxProviderAttempts: 2,
          maxToolCalls: 1,
        },
        onProviderOutcome: async (outcome) => {
          if (outcome.kind !== "tool_continuation") {
            throw new Error(
              `Expected the fake SDK read_source outcome, got ${outcome.kind}.`,
            );
          }
          terminalOutcomeKind = outcome.kind;
          const finished = await firstDispatch.finish(outcome);
          if (finished.status !== "recorded") {
            throw new Error(
              `Expected persisted Shared first terminal, got ${finished.status}.`,
            );
          }
          const attempt = await attemptService.read({
            operationId: acquired.turn.operationId,
            nodeId: registration.receipt.firstNode.nodeId,
          });
          if (attempt.status !== "found") {
            throw new Error(
              "Expected a readable native tool-continuation attempt.",
            );
          }
          const firstTerminal = attempt.receipt.firstTerminal;
          if (!firstTerminal || firstTerminal.payload.source !== "provider") {
            throw new Error("Expected the native tool-continuation terminal.");
          }
          expect(firstTerminal.payload.outcomeKind).toBe("tool_continuation");
          expect(attempt.nativeState).toMatchObject({
            providerOutcome: "runtime_known",
            validationOutcome: "validated",
            publicationOutcome: "withheld",
          });
          expect(attempt.receipt.publicationBinding).toBeNull();
          firstTerminalNativeStateHolder.current =
            await readOperationAndBudget();
          return { status: "accepted" };
        },
      });
      expect(terminalOutcomeKind).toBe("tool_continuation");
      expect(prepareSnapshotReached).toBe(true);
      expect(fetch).toHaveBeenCalledTimes(1);
      expect(providerFetchBodies).toHaveLength(1);
      expect(loopResult).toMatchObject({
        providerOutcomeKind: "tool_continuation",
        core: {
          status: "stopped",
          providerCallCount: 1,
          toolCallCount: 1,
          stopReason: "bridge_error",
        },
      });
      const capturedProposal = capturedLoopState.proposal;
      const capturedPreview = capturedLoopState.preview;
      const firstTerminalNativeState = firstTerminalNativeStateHolder.current;
      if (!capturedProposal || !capturedPreview) {
        throw new Error("Expected the original loop's proposal and preview.");
      }
      if (!firstTerminalNativeState) {
        throw new Error(
          "Expected the first B1 capture and reservation snapshot.",
        );
      }
      expect(firstTerminalNativeState.operation).toMatchObject({
        operation_id: acquired.turn.operationId,
        state: "effect_pending",
        worker_id: workerId,
        fence: acquired.turn.authority.fence,
        epoch: acquired.turn.epoch,
        read_through_seq: acquired.turn.readThroughSeq,
        membership_revision: acquired.turn.authority.membershipRevision,
        eligibility_revision: acquired.turn.authority.eligibilityRevision,
        execution_authority_digest: expect.stringMatching(/^[a-f0-9]{64}$/),
      });
      const firstDependencies =
        firstTerminalNativeState.operation.shared_case_memory_dependencies;
      if (memoryFixture === null) {
        expect(firstDependencies).toBeNull();
      } else {
        expect(firstDependencies).not.toBeNull();
        expect(JSON.parse(firstDependencies!)).toEqual(
          memoryFixture.sharedCaseMemory.map(
            ({ itemId, itemVersion, approvalReceiptId, contentHash }) => ({
              itemId,
              itemVersion,
              approvalReceiptId,
              contentHash,
            }),
          ),
        );
      }
      expect(
        firstTerminalNativeState.operation.claimed_run_started_at,
      ).not.toBeNull();
      expect(
        firstTerminalNativeState.operation.lease_expires_at,
      ).not.toBeNull();
      expect(firstTerminalNativeState.reservation).toMatchObject({
        graph_id: registration.receipt.graphId,
        state: "reserved",
        reserved_input_tokens: "100000",
        reserved_output_tokens: String(modelProfile.maxOutputTokens * 2),
        reserved_nano_usd: "1000000",
        revision: "2",
        committed_input_tokens: String(firstWorstCase.inputTokens),
        committed_output_tokens: String(firstWorstCase.outputTokens),
        committed_nano_usd: String(firstWorstCase.nanoUsd),
      });
      expect(firstTerminalNativeState.attemptCount).toBe("1");
      const toolCallMessage = capturedProposal.messages.find(
        (message) =>
          message.role === "assistant" &&
          message.toolCalls.some(
            ({ callId: seenCallId }) => seenCallId === callId,
          ),
      );
      const toolResultMessage = capturedProposal.messages.find(
        (message) => message.role === "tool" && message.toolCallId === callId,
      );
      expect(toolCallMessage?.toolCalls).toContainEqual(
        expect.objectContaining({
          callId,
          name: "read_source",
          arguments: {
            sourceId: sourceRef.sourceId,
            revision: sourceRef.revision,
            cursor: null,
          },
        }),
      );
      if (!toolResultMessage) {
        throw new Error("Expected the true scoped read_source result message.");
      }
      const parsedToolResult = toolResultSchema.safeParse(
        JSON.parse(toolResultMessage.content),
      );
      expect(parsedToolResult.success).toBe(true);
      if (!parsedToolResult.success) {
        throw new Error("The real scoped source result failed C4 validation.");
      }
      expect(parsedToolResult.data).toMatchObject({
        callId,
        status: "ok",
        items: [
          {
            ref: sourceRef,
            text: historyText,
            isExcerpt: false,
            nextCursor: null,
          },
        ],
        truncated: false,
        reason: null,
      });

      const previewRequest = JSON.parse(capturedPreview.serializedRequest) as {
        input?: unknown;
      };
      expect(Array.isArray(previewRequest.input)).toBe(true);
      if (!Array.isArray(previewRequest.input)) {
        throw new Error(
          "Expected the serialized actual tool continuation input.",
        );
      }
      expect(previewRequest.input).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            type: "function_call",
            call_id: callId,
            name: "read_source",
          }),
          expect.objectContaining({
            type: "function_call_output",
            call_id: callId,
          }),
        ]),
      );
      const actualOutput = previewRequest.input.find(
        (item): item is { type: string; call_id: string; output: string } =>
          typeof item === "object" &&
          item !== null &&
          "type" in item &&
          item.type === "function_call_output" &&
          "call_id" in item &&
          item.call_id === callId &&
          "output" in item &&
          typeof item.output === "string",
      );
      if (!actualOutput) {
        throw new Error("Expected the native replayed function_call_output.");
      }
      const previewToolResult: unknown = JSON.parse(actualOutput.output);
      if (scenario.approvedCapture) {
        expect(previewToolResult).toEqual(
          expectedSharedProjectedToolResult({
            callId,
            sourceRef,
            participants: acquired.turn.participants,
            text: historyText,
          }),
        );
        expect(actualOutput.output).not.toContain(fixture.maya.id);
        expect(actualOutput.output).not.toContain(fixture.daniel.id);
        expect(actualOutput.output).not.toContain(fixture.caseId);
        expect(actualOutput.output).not.toContain(fixtureNamespace);
      } else {
        const parsedPreviewToolResult =
          toolResultSchema.parse(previewToolResult);
        expect(parsedPreviewToolResult.items).toEqual([
          {
            ref: sourceRef,
            text: historyText,
            isExcerpt: false,
            nextCursor: null,
          },
        ]);
      }

      const continuation = await prepareConversationContinuation(
        {
          proposal: capturedProposal,
          preview: capturedPreview,
          readStamp: loaded.readStamp,
          budgetProfile,
          profile: modelProfile,
          snapshotId: `shared-tool-continuation-${suffix}`,
        },
        { countInput },
      );
      if (continuation.status !== "ready") {
        throw new Error(
          `Expected a counted ready tool continuation, got ${continuation.status}.`,
        );
      }
      expect(continuation.snapshot.snapshotId).not.toBe(
        assembled.snapshot.snapshotId,
      );
      expect(continuation.snapshot.blocks.sharedCaseMemory).toEqual(
        loaded.scope.sharedCaseMemory,
      );
      expect(continuation.snapshot.dependencies).toContainEqual(sourceRef);
      const firstAttempt = await attemptService.read({
        operationId: acquired.turn.operationId,
        nodeId: registration.receipt.firstNode.nodeId,
      });
      if (
        firstAttempt.status !== "found" ||
        !firstAttempt.receipt.firstTerminal
      ) {
        throw new Error("Expected the completed native tool predecessor.");
      }
      const appended = await nodeService.append({
        operationId: acquired.turn.operationId,
        predecessor: {
          nodeId: registration.receipt.firstNode.nodeId,
          attemptId: firstAttempt.receipt.admission.attemptId,
          resultEventDigest: firstAttempt.receipt.firstTerminal.eventDigest,
        },
        node: {
          logicalNodeKey: `shared-tool-continuation-${suffix}`,
          snapshotId: continuation.snapshot.snapshotId,
          purpose: "tool_continuation",
          profile: providerProfile,
          requestKind: "conversation",
          preview: continuation.actualPreview,
          boundary,
          worstCase: {
            inputTokens: continuation.countEvidence.inputTokens,
            outputTokens: modelProfile.maxOutputTokens,
            nanoUsd: 20_000,
          },
        },
      });
      if (appended.status !== "appended") {
        throw new Error(
          `Expected the native tool-continuation child, got ${appended.status}.`,
        );
      }
      const persistedRegistration = await operationService.read({
        operationId: acquired.turn.operationId,
      });
      if (persistedRegistration.status !== "found") {
        throw new Error(
          `Expected the persisted native registration before continuation dispatch, got ${persistedRegistration.status}.`,
        );
      }
      const persistedChild = await database.transaction((transaction) =>
        loadConversationRuntimeNodeUsing(
          transaction,
          fixtureNamespace,
          persistedRegistration.receipt,
          appended.node.nodeId,
        ),
      );
      if (persistedChild.status !== "found") {
        throw new Error(
          `Expected native child readback before continuation dispatch, got ${persistedChild.status}.`,
        );
      }
      expect(persistedChild.node).toEqual(appended.node);
      expect(appended.node.ordinal).toBe(2);
      expect(appended.node.purpose).toBe("tool_continuation");
      expect(appended.node.predecessorNodeId).toBe(
        registration.receipt.firstNode.nodeId,
      );
      expect(appended.node.allowedPredecessorOutcome).toBe(
        "ecr_tool_continuation",
      );

      let continuationAuthorityEntered = false;
      let continuationAuthorityStatus = "not_returned";
      let continuationAuthorityError: string | null = null;
      const continuationDispatch = await attemptService.beginDispatch({
        operationId: acquired.turn.operationId,
        nodeId: appended.node.nodeId,
        snapshotId: continuation.snapshot.snapshotId,
        profile: providerProfile,
        requestKind: "conversation",
        preview: continuation.actualPreview,
        expectedAuthorizationRevision: 1,
        expectedBudgetRevision: appended.node.ordinal,
        availability: {
          gateId: availability.gateId,
          revision: availability.revision,
        },
        semantic: {
          breakerId: semantic.breakerId,
          revision: semantic.revision,
        },
        costEvidence: {
          countEvidence: {
            requestDigest: continuation.countEvidence.requestDigest,
            projectionDigest: continuation.countEvidence.projectionDigest,
            inputTokens: continuation.countEvidence.inputTokens,
            method: continuation.countEvidence.method,
          },
          costPolicyRef: providerProfile.profile.costPolicyRef,
          worstCase: appended.node.worstCase,
        },
        boundary,
        authorizeWithin: async (
          transaction: ConversationRuntimeTransaction,
          identity: ConversationRuntimeAuthorizeIdentity,
        ) => {
          continuationAuthorityEntered = true;
          try {
            const result = await authorityPort.authorizeConversationWithin(
              transaction,
              {
                principalId: fixture.daniel.id,
                workerId,
                turn: acquired.turn,
                scope: loaded.scope,
                snapshot: continuation.snapshot,
                readStamp: loaded.readStamp,
              },
              identity,
            );
            continuationAuthorityStatus = result.status;
            if (result.status === "authorized") {
              expect(result.operationalQuotaScope).toBe(
                `case:${fixture.caseId}`,
              );
            }
            return result;
          } catch (error) {
            continuationAuthorityError =
              error instanceof Error ? error.message : String(error);
            throw error;
          }
        },
      });
      if (continuationDispatch.status !== "issued") {
        throw new Error(
          `Expected Shared tool-continuation B1, got ${continuationDispatch.status}; authorityEntered=${continuationAuthorityEntered}; authority=${continuationAuthorityStatus}; authorityError=${continuationAuthorityError}; appended=${JSON.stringify(appended.node)}; native=${JSON.stringify(await readOperationAndBudget())}.`,
        );
      }
      expect(continuationAuthorityStatus).toBe("authorized");
      expect(continuationDispatch.sendAuthorized).toBe(true);
      expect(fetch).toHaveBeenCalledTimes(1);
      const afterContinuationNativeState = await readOperationAndBudget();
      expect(afterContinuationNativeState.operation).toEqual(
        firstTerminalNativeState.operation,
      );
      expect(afterContinuationNativeState.operation.state).toBe(
        "effect_pending",
      );
      expect(afterContinuationNativeState.reservation).toMatchObject({
        reservation_id: firstTerminalNativeState.reservation.reservation_id,
        graph_id: firstTerminalNativeState.reservation.graph_id,
        state: firstTerminalNativeState.reservation.state,
        reserved_input_tokens:
          firstTerminalNativeState.reservation.reserved_input_tokens,
        reserved_output_tokens:
          firstTerminalNativeState.reservation.reserved_output_tokens,
        reserved_nano_usd:
          firstTerminalNativeState.reservation.reserved_nano_usd,
        revision: String(
          Number(firstTerminalNativeState.reservation.revision) + 1,
        ),
        committed_input_tokens: String(
          BigInt(firstTerminalNativeState.reservation.committed_input_tokens) +
            BigInt(appended.node.worstCase.inputTokens),
        ),
        committed_output_tokens: String(
          BigInt(firstTerminalNativeState.reservation.committed_output_tokens) +
            BigInt(appended.node.worstCase.outputTokens),
        ),
        committed_nano_usd: String(
          BigInt(firstTerminalNativeState.reservation.committed_nano_usd) +
            BigInt(appended.node.worstCase.nanoUsd),
        ),
      });
      expect(afterContinuationNativeState.attemptCount).toBe("2");
    },
    180_000,
  );

  it.each([
    { name: "legacy Shared revision", runtimeRevision: null },
    {
      name: "v2 with an explicit empty same-Case capture",
      runtimeRevision: "ecr_shared_runtime_v2",
    },
  ] as const)(
    "compacts Shared history after a real tool result and preserves the tool continuation ($name)",
    async (scenario) => {
      if (!connection)
        throw new Error("Database connection is not initialized.");
      const databaseConnection = connection;
      const suffix = randomUUID();
      const memoryFixture =
        scenario.runtimeRevision === null
          ? null
          : await createSharedToolCaseMemoryFixture({
              connection: databaseConnection,
              environment,
              suffix,
              approvedCapture: false,
            });
      const safetyIdentifier = `shared-tool-compaction-${suffix}`;
      const historyText = (
        `Maya's approved Room source ${suffix}. ` +
        "The verified project decision and source details remain available. ".repeat(
          56,
        )
      ).trimEnd();
      const triggerText = `@Emorapy, use Maya's earlier Room source for this answer ${suffix}.`;
      expect(historyText.length).toBeLessThanOrEqual(4_000);
      const room = await createSharedRoomTurn({
        connection: databaseConnection,
        environment,
        suffix,
        ...(memoryFixture === null ? {} : { fixture: memoryFixture.fixture }),
        ...(scenario.runtimeRevision === null
          ? {}
          : { runtimeRevision: scenario.runtimeRevision }),
        history: [{ author: "maya", text: historyText }],
        triggerText,
      });
      const {
        database,
        fixtureNamespace,
        fixture,
        acquired,
        contextPort,
        loaded: rawLoaded,
        workerId,
      } = room;
      const loaded =
        memoryFixture === null
          ? rawLoaded
          : includeSharedCaseMemory(rawLoaded, memoryFixture.sharedCaseMemory);
      const sourceMessage = loaded.messages.find(
        ({ id }) => id === room.historyIds[0],
      );
      if (!sourceMessage?.sourceRef) {
        throw new Error("Expected Maya's true Room source reference.");
      }
      const sourceRef = sourceMessage.sourceRef;
      const triggerRef = loaded.messages.at(-1)?.sourceRef;
      if (!triggerRef) {
        throw new Error("Expected the current trigger source reference.");
      }
      expect(sourceMessage.content).toBe(historyText);
      expect(loaded.messages.map(({ sourceRef: ref }) => ref)).toEqual(
        loaded.scope.dependencyRefs,
      );

      const modelProfile = personalWireInput().profile;
      const policy = {
        revision: acquired.turn.policyRevision,
        mode: "shared_context_fixture",
        instructionsRef: "shared-tool-compaction-instructions/1",
        instructions: "Read the authorized Room source before continuing.",
        ...(memoryFixture === null
          ? {}
          : {
              sharedSpeakerProjection: "room_participant_v1" as const,
              sharedCaseMemoryProjection:
                "case_approved_perspectives_v1" as const,
            }),
      };
      const budgetProfile = {
        revision: "shared-tool-compaction-budget/1",
        modelProfileRevision: modelProfile.revision,
        window: 16_384,
        maxInputTokens: 8_000,
        outputReserve: modelProfile.maxOutputTokens,
        safetyMargin: 256,
        compactionTriggerTokens: 8_000,
      };
      const countInput = createSharedCountInput();
      const initialAssembly = await assembleConversationContext(
        {
          turn: acquired.turn,
          scope: loaded.scope,
          checkpoint: loaded.checkpoint,
          messages: loaded.messages,
          readStamp: loaded.readStamp,
          policy,
          profile: modelProfile,
          safetyIdentifier,
          snapshotId: `shared-tool-compaction-initial-${suffix}`,
          assembledAt: observedAt,
          budgetProfile,
        },
        { countInput },
      );
      if (initialAssembly.status !== "ready") {
        const measuredInputTokens =
          initialAssembly.status === "needs_compaction"
            ? initialAssembly.pressure.inputTokens
            : initialAssembly.reason;
        throw new Error(
          `Expected initial tool-compaction Context to fit; status=${initialAssembly.status}; measuredInputTokens=${measuredInputTokens}.`,
        );
      }
      expect(initialAssembly.snapshot.blocks.sharedCaseMemory).toEqual(
        loaded.scope.sharedCaseMemory,
      );
      expect(initialAssembly.countEvidence.inputTokens).toBeLessThanOrEqual(
        budgetProfile.maxInputTokens,
      );

      const callId = `shared-tool-compaction-read-source-${suffix}`;
      const summaryText = `Verified Maya's Room source and retained detail ${suffix}.`;
      const providerFetchBodies: string[] = [];
      const fetch = vi.fn<typeof globalThis.fetch>(async (_input, init) => {
        const body = typeof init?.body === "string" ? init.body : "";
        providerFetchBodies.push(body);
        if (providerFetchBodies.length === 1) {
          return new Response(
            JSON.stringify({
              id: `resp_${randomUUID().replaceAll("-", "")}`,
              object: "response",
              status: "completed",
              model: modelProfile.requestedModel,
              output: [
                {
                  id: `fc_${randomUUID().replaceAll("-", "")}`,
                  type: "function_call",
                  call_id: callId,
                  name: "read_source",
                  arguments: JSON.stringify({
                    sourceId: sourceRef.sourceId,
                    revision: sourceRef.revision,
                    cursor: null,
                  }),
                  status: "completed",
                },
              ],
              usage: {
                input_tokens: 48,
                input_tokens_details: { cached_tokens: 0 },
                output_tokens: 9,
                output_tokens_details: { reasoning_tokens: 0 },
                total_tokens: 57,
              },
            }),
            {
              status: 200,
              headers: {
                "content-type": "application/json",
                "x-request-id": `req_${randomUUID().replaceAll("-", "")}`,
              },
            },
          );
        }
        if (providerFetchBodies.length === 2) {
          const request = JSON.parse(body) as {
            tools?: unknown;
            tool_choice?: unknown;
          };
          expect(request.tools).toEqual([]);
          expect(request.tool_choice).toBe("none");
          return new Response(
            JSON.stringify({
              id: `resp_${randomUUID().replaceAll("-", "")}`,
              object: "response",
              status: "completed",
              model: modelProfile.requestedModel,
              output: summaryOutput(summaryText),
              usage: {
                input_tokens: 64,
                input_tokens_details: { cached_tokens: 0 },
                output_tokens: 12,
                output_tokens_details: { reasoning_tokens: 0 },
                total_tokens: 76,
              },
            }),
            {
              status: 200,
              headers: {
                "content-type": "application/json",
                "x-request-id": `req_${randomUUID().replaceAll("-", "")}`,
              },
            },
          );
        }
        throw new Error(
          "The tool-compaction consumer must fetch exactly twice.",
        );
      });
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
        boundaryVersion: boundary.version,
        modelProfile,
        allowedReturnedModels: [modelProfile.requestedModel],
        costPolicyRef: {
          revision: "shared-compaction-cost/1",
          digest: digest(`shared-compaction-cost:${acquired.turn.operationId}`),
        },
      });
      const scopeKeyDigest = sharedRuntimeProviderScopeKeyDigest({
        fixtureNamespace,
        roomId: acquired.turn.threadId,
        epoch: acquired.turn.epoch,
      });
      const operationService = createConversationRuntimeOperationService({
        database,
        fixtureNamespace,
      });
      const firstWorstCase = {
        inputTokens: initialAssembly.countEvidence.inputTokens,
        outputTokens: modelProfile.maxOutputTokens,
        nanoUsd: 20_000,
      };
      const registration = await operationService.register({
        operationId: acquired.turn.operationId,
        scopeKeyDigest,
        runtimeRevision: acquired.turn.runtimeRevision,
        authorization: {
          state: "authorized",
          revision: 1,
          decisionDigest: digest(`shared-tool-compaction-auth:${suffix}`),
        },
        runPolicy: {
          schemaVersion: "ecr_runtime_run_policy/1",
          revision: "shared-tool-compaction-run-policy/1",
          maxProviderAttempts: 3,
          deadlineAt: new Date(Date.now() + 5 * 60_000).toISOString(),
          approvedProfileDigests: [providerProfile.digest],
        },
        reservation: {
          inputTokens: 100_000,
          outputTokens: modelProfile.maxOutputTokens * 3,
          nanoUsd: 1_000_000,
        },
        firstNode: {
          logicalNodeKey: `shared-tool-compaction-initial-${suffix}`,
          snapshotId: initialAssembly.snapshot.snapshotId,
          purpose: "reply",
          profile: providerProfile,
          requestKind: "conversation",
          preview: initialAssembly.actualPreview,
          boundary,
          worstCase: firstWorstCase,
        },
      });
      if (registration.status !== "registered") {
        throw new Error(
          `Expected native registration for one Shared run, got ${registration.status}.`,
        );
      }
      const providerOperations = createProviderOperationService({
        database,
        fixtureNamespace,
      });
      const availability = await providerOperations.registerAvailabilityGate({
        gateId: randomUUID(),
        credentialProfileKey: providerProfile.profile.credentialProfileKey,
        projectKeyDigest: providerProfile.profile.projectKeyDigest,
        endpointClass: "responses",
        state: "available",
        revision: 1,
        notBefore: null,
        reasonCode: "synthetic_shared_tool_compaction_gate",
        decisionDigest: digest(`shared-tool-compaction-availability:${suffix}`),
      });
      const attemptService = createConversationRuntimeAttemptService({
        database,
        fixtureNamespace,
      });
      const semantic = await attemptService.registerProfileGate({
        profile: providerProfile,
        decision: {
          reasonCode: "synthetic_shared_tool_compaction_profile",
          decisionDigest: digest(`shared-tool-compaction-profile:${suffix}`),
        },
      });
      if (semantic.status !== "registered") {
        throw new Error(
          "Expected the native Shared tool-compaction profile gate.",
        );
      }
      const authorityPort = createSharedRuntimeAuthorityPort({
        fixtureNamespace,
      });
      let firstAuthorityStatus = "not_called";
      const firstDispatch = await attemptService.beginDispatch({
        operationId: acquired.turn.operationId,
        nodeId: registration.receipt.firstNode.nodeId,
        snapshotId: initialAssembly.snapshot.snapshotId,
        profile: providerProfile,
        requestKind: "conversation",
        preview: initialAssembly.actualPreview,
        expectedAuthorizationRevision: 1,
        expectedBudgetRevision: registration.receipt.firstNode.ordinal,
        availability: {
          gateId: availability.gateId,
          revision: availability.revision,
        },
        semantic: {
          breakerId: semantic.breakerId,
          revision: semantic.revision,
        },
        costEvidence: {
          countEvidence: {
            requestDigest: initialAssembly.countEvidence.requestDigest,
            projectionDigest: initialAssembly.countEvidence.projectionDigest,
            inputTokens: initialAssembly.countEvidence.inputTokens,
            method: initialAssembly.countEvidence.method,
          },
          costPolicyRef: providerProfile.profile.costPolicyRef,
          worstCase: registration.receipt.firstNode.worstCase,
        },
        boundary,
        authorizeWithin: async (
          transaction: ConversationRuntimeTransaction,
          identity: ConversationRuntimeAuthorizeIdentity,
        ) => {
          const result = await authorityPort.authorizeConversationWithin(
            transaction,
            {
              principalId: fixture.daniel.id,
              workerId,
              turn: acquired.turn,
              scope: loaded.scope,
              snapshot: initialAssembly.snapshot,
              readStamp: loaded.readStamp,
            },
            identity,
          );
          firstAuthorityStatus = result.status;
          if (result.status === "authorized") {
            expect(result.operationalQuotaScope).toBe(`case:${fixture.caseId}`);
          }
          return result;
        },
      });
      if (firstDispatch.status !== "issued") {
        throw new Error(
          `Expected the initial Shared reply B1, got ${firstDispatch.status}; authority=${firstAuthorityStatus}.`,
        );
      }

      const readOperationAndBudget = async () => {
        const operations = await databaseConnection.pool.query<{
          operation_id: string;
          state: string;
          worker_id: string | null;
          fence: string | null;
          epoch: string;
          read_through_seq: string | null;
          membership_revision: string | null;
          eligibility_revision: string | null;
          claimed_run_started_at: string | null;
          execution_authority_digest: string | null;
          shared_case_memory_dependencies: string | null;
        }>(
          `select operation_id::text, state, worker_id, fence::text,
                epoch::text, read_through_seq::text,
                membership_revision::text, eligibility_revision::text,
                claimed_run_started_at::text, execution_authority_digest,
                shared_case_memory_dependencies::text
         from shared_runtime_operations
         where fixture_namespace = $1 and operation_id = $2::uuid`,
          [fixtureNamespace, acquired.turn.operationId],
        );
        const reservations = await databaseConnection.pool.query<{
          reservation_id: string;
          graph_id: string;
          state: string;
          revision: string;
          reserved_input_tokens: string;
          reserved_output_tokens: string;
          reserved_nano_usd: string;
          committed_input_tokens: string;
          committed_output_tokens: string;
          committed_nano_usd: string;
        }>(
          `select reservation_id::text, graph_id::text, state, revision::text,
                reserved_input_tokens::text, reserved_output_tokens::text,
                reserved_nano_usd::text, committed_input_tokens::text,
                committed_output_tokens::text, committed_nano_usd::text
         from provider_budget_reservations
         where fixture_namespace = $1 and graph_id = $2::uuid`,
          [fixtureNamespace, registration.receipt.graphId],
        );
        const attempts = await databaseConnection.pool.query<{ count: string }>(
          `select count(*)::text as count
         from provider_exposure_attempts
         where fixture_namespace = $1 and graph_id = $2::uuid`,
          [fixtureNamespace, registration.receipt.graphId],
        );
        if (
          operations.rows.length !== 1 ||
          reservations.rows.length !== 1 ||
          attempts.rows.length !== 1
        ) {
          throw new Error("Expected one Shared operation and reservation row.");
        }
        const operation = operations.rows[0];
        const reservation = reservations.rows[0];
        const attemptCount = attempts.rows[0];
        if (!operation || !reservation || !attemptCount) {
          throw new Error("Expected complete native run and reservation rows.");
        }
        return { operation, reservation, attemptCount: attemptCount.count };
      };

      const scopedReadTools = createScopedConversationReadTools({
        sourcePort: contextPort.sourcePort,
        principalId: fixture.daniel.id,
        turn: acquired.turn,
        scope: loaded.scope,
        readStamp: loaded.readStamp,
        limits: {
          scanPageSources: 64,
          maxSearchResults: 10,
          excerptCodePoints: 512,
          readPageCodePoints: 4_096,
          maxQueryCodePoints: 128,
          maxCursorBytes: 2_048,
        },
      });
      const testOnlyStop = new Error(
        "test_only_stop_before_the_post_compaction_tool_continuation_fetch",
      );
      const capturedLoopState: {
        proposal?: ContextSnapshot;
        preview?: ProviderRequestPreview;
      } = {};
      let prepareSnapshotReached = false;
      let terminalOutcomeKind: string | null = null;
      const firstNativeStateHolder: {
        current: Awaited<ReturnType<typeof readOperationAndBudget>> | null;
        attempt: Awaited<ReturnType<typeof attemptService.read>> | null;
      } = { current: null, attempt: null };
      const loopResult = await runOpenClawConversationTurn({
        conversation: initialAssembly.conversation,
        attempt: {
          attemptId: firstDispatch.receipt.admission.attemptId,
          ordinal: firstDispatch.receipt.admission.ordinal,
          purpose: "reply",
        },
        allowedReturnedModels: providerProfile.profile.allowedReturnedModels,
        boundary: firstDispatch.boundary,
        observedAt: () => observedAt,
        now: () => Date.parse(observedAt),
        toolContinuation: {
          scopedReadTools,
          prepareSnapshot: async (proposal, preview) => {
            prepareSnapshotReached = true;
            capturedLoopState.proposal = proposal;
            capturedLoopState.preview = preview;
            throw testOnlyStop;
          },
          allocateNextAttempt: (current) => ({
            attemptId: `${current.attemptId}-tool-continuation`,
            ordinal: current.ordinal + 1,
            purpose: "tool_continuation",
          }),
          maxProviderAttempts: 2,
          maxToolCalls: 1,
        },
        onProviderOutcome: async (outcome) => {
          if (outcome.kind !== "tool_continuation") {
            throw new Error(
              `Expected the fake SDK read_source result, got ${outcome.kind}.`,
            );
          }
          terminalOutcomeKind = outcome.kind;
          const finished = await firstDispatch.finish(outcome);
          if (finished.status !== "recorded") {
            throw new Error(
              `Expected persisted Shared tool first terminal, got ${finished.status}.`,
            );
          }
          const attempt = await attemptService.read({
            operationId: acquired.turn.operationId,
            nodeId: registration.receipt.firstNode.nodeId,
          });
          if (attempt.status !== "found" || !attempt.receipt.firstTerminal) {
            throw new Error("Expected the native tool result and predecessor.");
          }
          if (attempt.receipt.firstTerminal.payload.source !== "provider") {
            throw new Error("Expected a provider-owned terminal result.");
          }
          expect(attempt.receipt.firstTerminal.payload.outcomeKind).toBe(
            "tool_continuation",
          );
          expect(attempt.nativeState).toMatchObject({
            providerOutcome: "runtime_known",
            validationOutcome: "validated",
            publicationOutcome: "withheld",
          });
          expect(attempt.receipt.publicationBinding).toBeNull();
          firstNativeStateHolder.current = await readOperationAndBudget();
          firstNativeStateHolder.attempt = attempt;
          return { status: "accepted" };
        },
      });
      const firstNativeState = firstNativeStateHolder.current;
      const toolAttempt = firstNativeStateHolder.attempt;
      if (!firstNativeState || !toolAttempt || toolAttempt.status !== "found") {
        throw new Error(
          "Expected the true tool outcome to finish and persist before compaction.",
        );
      }
      expect(terminalOutcomeKind).toBe("tool_continuation");
      expect(prepareSnapshotReached).toBe(true);
      expect(loopResult).toMatchObject({
        providerOutcomeKind: "tool_continuation",
        core: {
          status: "stopped",
          providerCallCount: 1,
          toolCallCount: 1,
          stopReason: "bridge_error",
        },
      });
      expect(fetch).toHaveBeenCalledTimes(1);
      expect(providerFetchBodies).toHaveLength(1);
      expect(firstNativeState.operation).toMatchObject({
        operation_id: acquired.turn.operationId,
        state: "effect_pending",
        worker_id: workerId,
        fence: acquired.turn.authority.fence,
        epoch: acquired.turn.epoch,
        read_through_seq: acquired.turn.readThroughSeq,
        membership_revision: acquired.turn.authority.membershipRevision,
        eligibility_revision: acquired.turn.authority.eligibilityRevision,
        execution_authority_digest: expect.stringMatching(/^[a-f0-9]{64}$/),
      });
      const initialDependencies =
        firstNativeState.operation.shared_case_memory_dependencies;
      if (memoryFixture === null) {
        expect(initialDependencies).toBeNull();
      } else {
        expect(initialDependencies).not.toBeNull();
        expect(JSON.parse(initialDependencies!)).toEqual([]);
      }
      expect(firstNativeState.reservation).toMatchObject({
        graph_id: registration.receipt.graphId,
        state: "reserved",
        reserved_input_tokens: "100000",
        reserved_output_tokens: String(modelProfile.maxOutputTokens * 3),
        reserved_nano_usd: "1000000",
        revision: "2",
        committed_input_tokens: String(firstWorstCase.inputTokens),
        committed_output_tokens: String(firstWorstCase.outputTokens),
        committed_nano_usd: String(firstWorstCase.nanoUsd),
      });
      expect(firstNativeState.attemptCount).toBe("1");

      const capturedProposal = capturedLoopState.proposal;
      const capturedPreview = capturedLoopState.preview;
      if (!capturedProposal || !capturedPreview) {
        throw new Error("Expected the original loop proposal and preview.");
      }
      const toolCallMessage = capturedProposal.messages.find(
        (message) =>
          message.role === "assistant" &&
          message.toolCalls.some(
            ({ callId: foundCallId }) => foundCallId === callId,
          ),
      );
      const toolResultMessage = capturedProposal.messages.find(
        (message) => message.role === "tool" && message.toolCallId === callId,
      );
      expect(toolCallMessage?.toolCalls).toContainEqual(
        expect.objectContaining({
          callId,
          name: "read_source",
          arguments: {
            sourceId: sourceRef.sourceId,
            revision: sourceRef.revision,
            cursor: null,
          },
        }),
      );
      if (!toolResultMessage) {
        throw new Error(
          "Expected the real scoped source result in the proposal.",
        );
      }
      const parsedToolResult = toolResultSchema.safeParse(
        JSON.parse(toolResultMessage.content),
      );
      if (!parsedToolResult.success) {
        throw new Error(
          "The real source result failed the tool result schema.",
        );
      }
      expect(parsedToolResult.data.items).toEqual([
        {
          ref: sourceRef,
          text: historyText,
          isExcerpt: false,
          nextCursor: null,
        },
      ]);

      const continuation = await prepareConversationContinuation(
        {
          proposal: capturedProposal,
          preview: capturedPreview,
          readStamp: loaded.readStamp,
          budgetProfile,
          profile: modelProfile,
          snapshotId: `shared-tool-compaction-proposal-${suffix}`,
        },
        { countInput },
      );
      if (continuation.status !== "needs_compaction") {
        const measuredInputTokens =
          continuation.status === "ready"
            ? continuation.countEvidence.inputTokens
            : continuation.reason;
        throw new Error(
          `Expected tool result pressure before the continuation fetch; status=${continuation.status}; measuredInputTokens=${measuredInputTokens}.`,
        );
      }
      expect(continuation.pressure.inputTokens).toBeGreaterThan(
        budgetProfile.maxInputTokens,
      );
      const completedToolFrame = captureCompletedToolFrame(
        { ...initialAssembly.conversation, snapshot: capturedProposal },
        capturedPreview,
      );

      const freshLoad = await contextPort.load({
        principalId: fixture.daniel.id,
        turn: acquired.turn,
        scopeId: `shared-tool-compaction-fresh-${suffix}`,
      });
      if (freshLoad.status !== "allowed") {
        throw new Error(
          `Expected fresh canonical Shared history, got ${freshLoad.status}.`,
        );
      }
      const freshLoaded =
        memoryFixture === null
          ? freshLoad
          : includeSharedCaseMemory(freshLoad, memoryFixture.sharedCaseMemory);
      expect(freshLoaded.checkpoint).toBeNull();
      expect(freshLoaded.messages.map(({ sourceRef: ref }) => ref)).toEqual(
        freshLoaded.scope.dependencyRefs,
      );
      const compactionSnapshotId = `shared-tool-compaction-source-${suffix}`;
      const compactionAssembly = await assembleConversationContext(
        {
          turn: acquired.turn,
          scope: freshLoaded.scope,
          checkpoint: freshLoaded.checkpoint,
          messages: freshLoaded.messages,
          readStamp: freshLoaded.readStamp,
          policy,
          profile: modelProfile,
          safetyIdentifier,
          snapshotId: compactionSnapshotId,
          assembledAt: observedAt,
          budgetProfile,
          completedToolFrame,
        },
        { countInput },
      );
      if (compactionAssembly.status !== "needs_compaction") {
        const measuredInputTokens =
          compactionAssembly.status === "ready"
            ? compactionAssembly.countEvidence.inputTokens
            : compactionAssembly.reason;
        throw new Error(
          `Expected fresh source plus complete tool frame to require compaction; status=${compactionAssembly.status}; measuredInputTokens=${measuredInputTokens}; afterTool=${continuation.pressure.inputTokens}.`,
        );
      }
      expect(compactionAssembly.pressure.inputTokens).toBeGreaterThan(
        budgetProfile.maxInputTokens,
      );
      const retention: ConversationCompactionRetention = {
        revision: "shared-tool-compaction-retention/1",
        reserveTokens: 128,
        keepRecentTokens: 32,
      };
      const planned = await planConversationCompaction(
        compactionAssembly,
        retention,
      );
      if (planned.status !== "planned") {
        throw new Error(
          `Expected real planner output after the tool frame, got ${planned.status}; measuredInputTokens=${compactionAssembly.pressure.inputTokens}.`,
        );
      }
      expect(planned.isSplitTurn).toBe(false);
      expect(planned.messagesToSummarize.length).toBeGreaterThan(0);
      expect(planned.turnPrefixMessages).toHaveLength(0);
      expect(planned.candidate.sourceRefs).toEqual([sourceRef]);
      expect(planned.candidate.throughSeq).toBe(sourceRef.seq);
      expect(planned.retainedMessages.map(({ sourceRef: ref }) => ref)).toEqual(
        [triggerRef],
      );

      const checkpointPort: ConversationRuntimeCheckpointPort =
        createSharedRuntimeCheckpointStore({ database, fixtureNamespace });
      const preparation = await checkpointPort.prepareGenerated({
        principalId: fixture.daniel.id,
        turn: acquired.turn,
        throughSeq: planned.candidate.throughSeq,
      });
      if (preparation.status !== "prepared") {
        throw new Error(
          `Expected a real generated-only Shared proposal, got ${preparation.status}.`,
        );
      }
      expect(preparation.proposal.sourceRefs).toEqual(
        planned.candidate.sourceRefs,
      );
      const promptFormat = {
        revision: "shared-tool-compaction-prompt/1",
        historyInstructions:
          "Summarize the verified Room history faithfully, preserving its source facts.",
        turnPrefixInstructions:
          "Preserve the current request and intent faithfully.",
      } as const;
      const plannedPhases: Array<"history" | "turn_prefix"> = ["history"];
      const source = {
        turn: acquired.turn,
        scope: freshLoaded.scope,
        readStamp: freshLoaded.readStamp,
        sourceSnapshotId: compactionSnapshotId,
        proposal: preparation.proposal,
        previousCheckpoint: null,
        promptFormatRevision: promptFormat.revision,
        plannedPhases,
      } as const;
      const toolTerminal = toolAttempt.receipt.firstTerminal;
      if (!toolTerminal) {
        throw new Error(
          "Expected the real tool result as summary predecessor.",
        );
      }
      const summaryRunner = await createSharedSummaryRunner({
        room,
        profile: modelProfile,
        checkpointPort,
        summaryOutputs: [summaryText],
        fetch,
        boundary,
        providerProfile,
        availability: {
          gateId: availability.gateId,
          revision: availability.revision,
        },
        semanticGate: {
          breakerId: semantic.breakerId,
          revision: semantic.revision,
        },
        registration,
        initialPredecessor: {
          nodeId: registration.receipt.firstNode.nodeId,
          attemptId: toolAttempt.receipt.admission.attemptId,
          resultEventDigest: toolTerminal.eventDigest,
        },
        summaryRequestBodies: providerFetchBodies,
      });
      const pass = await summaryRunner.runPass({
        plan: planned,
        source,
        previousSummary: null,
        contextWindow: budgetProfile.window,
        promptFormat,
      });
      expect(pass.bridge.summary).toBe(summaryText);
      expect(pass.phaseResults.map(({ phase }) => phase)).toEqual(["history"]);
      expect(pass.phaseResults).toHaveLength(1);
      expect(summaryRunner.checkpointCommitInputs).toHaveLength(1);
      expect(fetch).toHaveBeenCalledTimes(2);
      expect(providerFetchBodies).toHaveLength(2);
      const summaryRequest = JSON.parse(providerFetchBodies[1] ?? "{}") as {
        tools?: unknown;
        tool_choice?: unknown;
      };
      expect(summaryRequest.tools).toEqual([]);
      expect(summaryRequest.tool_choice).toBe("none");

      const summaryPhase = pass.phaseResults[0];
      if (!summaryPhase || summaryPhase.outcome.kind !== "summary") {
        throw new Error("Expected the true Shared summary phase result.");
      }
      expect(summaryPhase.nodeId).not.toBe(
        registration.receipt.firstNode.nodeId,
      );
      const summaryAttempt = await summaryRunner.attemptService.read({
        operationId: acquired.turn.operationId,
        nodeId: summaryPhase.nodeId,
      });
      if (
        summaryAttempt.status !== "found" ||
        !summaryAttempt.receipt.firstTerminal
      ) {
        throw new Error(
          "Expected the persisted summary result after the tool.",
        );
      }
      expect(summaryAttempt.receipt.admission.ordinal).toBe(2);
      const summaryNodeRows = await databaseConnection.pool.query<{
        predecessor_node_id: string | null;
        allowed_predecessor_outcome: string | null;
        purpose: string;
        ordinal: string;
      }>(
        `select node.predecessor_node_id::text,
              node.allowed_predecessor_outcome, binding.purpose,
              binding.ordinal::text
       from provider_operation_nodes node
       join provider_runtime_node_bindings binding
         on binding.fixture_namespace = node.fixture_namespace
        and binding.graph_id = node.graph_id
        and binding.node_id = node.node_id
       where node.fixture_namespace = $1 and node.node_id = $2::uuid`,
        [fixtureNamespace, summaryPhase.nodeId],
      );
      expect(summaryNodeRows.rows).toEqual([
        {
          predecessor_node_id: registration.receipt.firstNode.nodeId,
          allowed_predecessor_outcome: "ecr_tool_continuation",
          purpose: "compaction",
          ordinal: "2",
        },
      ]);

      const afterSummaryState = await readOperationAndBudget();
      expect(afterSummaryState.operation).toEqual(firstNativeState.operation);
      expect(afterSummaryState.operation.shared_case_memory_dependencies).toBe(
        firstNativeState.operation.shared_case_memory_dependencies,
      );
      expect(afterSummaryState.reservation).toMatchObject({
        reservation_id: firstNativeState.reservation.reservation_id,
        graph_id: firstNativeState.reservation.graph_id,
        state: firstNativeState.reservation.state,
        reserved_input_tokens:
          firstNativeState.reservation.reserved_input_tokens,
        reserved_output_tokens:
          firstNativeState.reservation.reserved_output_tokens,
        reserved_nano_usd: firstNativeState.reservation.reserved_nano_usd,
        revision: "3",
        committed_input_tokens: String(
          BigInt(firstNativeState.reservation.committed_input_tokens) +
            BigInt(summaryPhase.worstCase.inputTokens),
        ),
        committed_output_tokens: String(
          BigInt(firstNativeState.reservation.committed_output_tokens) +
            BigInt(summaryPhase.worstCase.outputTokens),
        ),
        committed_nano_usd: String(
          BigInt(firstNativeState.reservation.committed_nano_usd) +
            BigInt(summaryPhase.worstCase.nanoUsd),
        ),
      });
      expect(afterSummaryState.attemptCount).toBe("2");

      const commitInput = pass.checkpointCommitInput;
      const rebuiltCheckpointStore = createSharedRuntimeCheckpointStore({
        database,
        fixtureNamespace,
      });
      const generated = await rebuiltCheckpointStore.loadGenerated({
        principalId: fixture.daniel.id,
        turn: acquired.turn,
      });
      if (generated.status !== "found") {
        throw new Error(
          `Expected persisted generated Shared checkpoint, got ${generated.status}.`,
        );
      }
      expect(generated.checkpoint.summary).toBe(summaryText);
      expect(generated.checkpoint.throughSeq).toBe(sourceRef.seq);
      expect(generated.checkpoint.sourceRefs).toEqual([sourceRef]);
      expect(generated.checkpoint.revision).toBe("1");
      const rebuiltCheckpointPort: ConversationRuntimeCheckpointPort =
        rebuiltCheckpointStore;
      const replay = await rebuiltCheckpointPort.commitGenerated(commitInput);
      if (replay.status !== "noop") {
        throw new Error(
          `Expected durable same-run checkpoint replay noop, got ${replay.status}.`,
        );
      }
      expect(replay.checkpoint.id).toBe(generated.checkpoint.id);
      expect(replay.checkpoint.revision).toBe(generated.checkpoint.revision);

      const reloadedLoad = await contextPort.load({
        principalId: fixture.daniel.id,
        turn: acquired.turn,
        scopeId: `shared-tool-compaction-after-checkpoint-${suffix}`,
      });
      if (reloadedLoad.status !== "allowed") {
        throw new Error(
          `Expected Context to adopt the generated tool-compaction checkpoint, got ${reloadedLoad.status}.`,
        );
      }
      const reloaded =
        memoryFixture === null
          ? reloadedLoad
          : includeSharedCaseMemory(
              reloadedLoad,
              memoryFixture.sharedCaseMemory,
            );
      expect(reloaded.checkpoint?.summary).toBe(summaryText);
      expect(reloaded.checkpoint?.id).toBe(generated.checkpoint.id);
      expect(reloaded.checkpoint?.revision).toBe(generated.checkpoint.revision);
      expect(reloaded.messages.map(({ sourceRef: ref }) => ref)).toEqual([
        triggerRef,
      ]);
      expect(reloaded.scope.dependencyRefs).toEqual(
        loaded.scope.dependencyRefs,
      );

      const finalAssembly = await assembleConversationContext(
        {
          turn: acquired.turn,
          scope: reloaded.scope,
          checkpoint: reloaded.checkpoint,
          messages: reloaded.messages,
          readStamp: reloaded.readStamp,
          policy,
          profile: modelProfile,
          safetyIdentifier,
          snapshotId: `shared-tool-compaction-final-${suffix}`,
          assembledAt: observedAt,
          budgetProfile,
          completedToolFrame,
        },
        { countInput },
      );
      if (finalAssembly.status !== "ready") {
        const measuredInputTokens =
          finalAssembly.status === "needs_compaction"
            ? finalAssembly.pressure.inputTokens
            : finalAssembly.reason;
        throw new Error(
          `Expected generated summary plus complete tool frame to fit; status=${finalAssembly.status}; measuredInputTokens=${measuredInputTokens}.`,
        );
      }
      expect(finalAssembly.countEvidence.inputTokens).toBeLessThanOrEqual(
        budgetProfile.maxInputTokens,
      );
      expect(finalAssembly.snapshot.checkpoint).toMatchObject({
        id: generated.checkpoint.id,
        revision: generated.checkpoint.revision,
        summary: summaryText,
        sourceRefs: [sourceRef],
      });
      expect(finalAssembly.snapshot.blocks.sharedCaseMemory).toEqual(
        reloaded.scope.sharedCaseMemory,
      );
      expect(finalAssembly.snapshot.messages).toEqual([
        ...reloaded.messages,
        ...completedToolFrame.messages,
      ]);
      const finalWire = JSON.parse(
        finalAssembly.actualPreview.serializedRequest,
      ) as {
        input?: unknown;
      };
      const finalWireStrings = collectStrings(finalWire.input);
      expect(finalWireStrings).toContain(summaryText);
      expect(finalWireStrings).toContain(triggerText);
      if (!Array.isArray(finalWire.input)) {
        throw new Error("Expected final Shared tool-continuation wire input.");
      }
      const wireInput = finalWire.input.filter(
        (item): item is Record<string, unknown> =>
          typeof item === "object" && item !== null && !Array.isArray(item),
      );
      const wireToolCall = wireInput.find(
        (item) => item.type === "function_call" && item.call_id === callId,
      );
      const wireToolOutput = wireInput.find(
        (item) =>
          item.type === "function_call_output" && item.call_id === callId,
      );
      expect(wireToolCall).toMatchObject({
        type: "function_call",
        call_id: callId,
        name: "read_source",
      });
      if (!wireToolOutput || typeof wireToolOutput.output !== "string") {
        throw new Error(
          "Expected the complete original tool output on final wire.",
        );
      }
      const finalToolResult: unknown = JSON.parse(wireToolOutput.output);
      if (memoryFixture === null) {
        expect(toolResultSchema.parse(finalToolResult).items).toEqual([
          {
            ref: sourceRef,
            text: historyText,
            isExcerpt: false,
            nextCursor: null,
          },
        ]);
      } else {
        expect(finalToolResult).toEqual(
          expectedSharedProjectedToolResult({
            callId,
            sourceRef,
            participants: acquired.turn.participants,
            text: historyText,
          }),
        );
        expect(wireToolOutput.output).not.toContain(fixture.maya.id);
        expect(wireToolOutput.output).not.toContain(fixture.daniel.id);
        expect(wireToolOutput.output).not.toContain(fixture.caseId);
        expect(wireToolOutput.output).not.toContain(fixtureNamespace);
      }

      const summaryTerminal = summaryAttempt.receipt.firstTerminal;
      const appended = await summaryRunner.nodeService.append({
        operationId: acquired.turn.operationId,
        predecessor: {
          nodeId: summaryPhase.nodeId,
          attemptId: summaryAttempt.receipt.admission.attemptId,
          resultEventDigest: summaryTerminal.eventDigest,
        },
        node: {
          logicalNodeKey: `shared-tool-compaction-continuation-${suffix}`,
          snapshotId: finalAssembly.snapshot.snapshotId,
          purpose: "tool_continuation",
          profile: providerProfile,
          requestKind: "conversation",
          preview: finalAssembly.actualPreview,
          boundary,
          worstCase: {
            inputTokens: finalAssembly.countEvidence.inputTokens,
            outputTokens: modelProfile.maxOutputTokens,
            nanoUsd: 20_000,
          },
        },
      });
      if (appended.status !== "appended") {
        throw new Error(
          `Expected third tool-continuation node after summary, got ${appended.status}.`,
        );
      }
      expect(appended.node.ordinal).toBe(3);
      expect(appended.node.purpose).toBe("tool_continuation");
      expect(appended.node.predecessorNodeId).toBe(summaryPhase.nodeId);
      expect(appended.node.allowedPredecessorOutcome).toBe("ecr_summary");
      const persistedRegistration = await operationService.read({
        operationId: acquired.turn.operationId,
      });
      if (persistedRegistration.status !== "found") {
        throw new Error("Expected the original native registration to remain.");
      }
      const persistedChild = await database.transaction((transaction) =>
        loadConversationRuntimeNodeUsing(
          transaction,
          fixtureNamespace,
          persistedRegistration.receipt,
          appended.node.nodeId,
        ),
      );
      if (persistedChild.status !== "found") {
        throw new Error("Expected the third native node to be persisted.");
      }
      expect(persistedChild.node).toEqual(appended.node);

      let continuationAuthorityEntered = false;
      let continuationAuthorityStatus = "not_returned";
      const continuationDispatch =
        await summaryRunner.attemptService.beginDispatch({
          operationId: acquired.turn.operationId,
          nodeId: appended.node.nodeId,
          snapshotId: finalAssembly.snapshot.snapshotId,
          profile: providerProfile,
          requestKind: "conversation",
          preview: finalAssembly.actualPreview,
          expectedAuthorizationRevision: 1,
          expectedBudgetRevision: appended.node.ordinal,
          availability: {
            gateId: availability.gateId,
            revision: availability.revision,
          },
          semantic: {
            breakerId: semantic.breakerId,
            revision: semantic.revision,
          },
          costEvidence: {
            countEvidence: {
              requestDigest: finalAssembly.countEvidence.requestDigest,
              projectionDigest: finalAssembly.countEvidence.projectionDigest,
              inputTokens: finalAssembly.countEvidence.inputTokens,
              method: finalAssembly.countEvidence.method,
            },
            costPolicyRef: providerProfile.profile.costPolicyRef,
            worstCase: appended.node.worstCase,
          },
          boundary,
          authorizeWithin: async (
            transaction: ConversationRuntimeTransaction,
            identity: ConversationRuntimeAuthorizeIdentity,
          ) => {
            continuationAuthorityEntered = true;
            const result =
              await summaryRunner.authorityPort.authorizeConversationWithin(
                transaction,
                {
                  principalId: fixture.daniel.id,
                  workerId,
                  turn: acquired.turn,
                  scope: reloaded.scope,
                  snapshot: finalAssembly.snapshot,
                  readStamp: reloaded.readStamp,
                },
                identity,
              );
            continuationAuthorityStatus = result.status;
            if (result.status === "authorized") {
              expect(result.operationalQuotaScope).toBe(
                `case:${fixture.caseId}`,
              );
            }
            return result;
          },
        });
      if (continuationDispatch.status !== "issued") {
        throw new Error(
          `Expected authorized third Shared tool-continuation B1, got ${continuationDispatch.status}; authorityEntered=${continuationAuthorityEntered}; authority=${continuationAuthorityStatus}.`,
        );
      }
      expect(continuationDispatch.sendAuthorized).toBe(true);
      expect(continuationAuthorityStatus).toBe("authorized");
      expect(fetch).toHaveBeenCalledTimes(2);
      const afterContinuationState = await readOperationAndBudget();
      expect(afterContinuationState.operation).toEqual(
        firstNativeState.operation,
      );
      expect(afterContinuationState.reservation).toMatchObject({
        reservation_id: firstNativeState.reservation.reservation_id,
        graph_id: firstNativeState.reservation.graph_id,
        state: firstNativeState.reservation.state,
        reserved_input_tokens:
          firstNativeState.reservation.reserved_input_tokens,
        reserved_output_tokens:
          firstNativeState.reservation.reserved_output_tokens,
        reserved_nano_usd: firstNativeState.reservation.reserved_nano_usd,
        revision: "4",
        committed_input_tokens: String(
          BigInt(firstNativeState.reservation.committed_input_tokens) +
            BigInt(summaryPhase.worstCase.inputTokens) +
            BigInt(appended.node.worstCase.inputTokens),
        ),
        committed_output_tokens: String(
          BigInt(firstNativeState.reservation.committed_output_tokens) +
            BigInt(summaryPhase.worstCase.outputTokens) +
            BigInt(appended.node.worstCase.outputTokens),
        ),
        committed_nano_usd: String(
          BigInt(firstNativeState.reservation.committed_nano_usd) +
            BigInt(summaryPhase.worstCase.nanoUsd) +
            BigInt(appended.node.worstCase.nanoUsd),
        ),
      });
      expect(afterContinuationState.attemptCount).toBe("3");
    },
    180_000,
  );
});
