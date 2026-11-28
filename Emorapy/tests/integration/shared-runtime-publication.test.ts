import { createHash, randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";

import {
  assembleConversationContext,
  type ConversationContextCountInput,
} from "@/server/ai/conversation-runtime/conversation-context-assembler";
import {
  buildConversationInputCountProjection,
  type ProviderRequestPreview,
} from "@/server/ai/conversation-runtime/conversation-request-preflight";
import * as conversationWireModule from "@/server/ai/conversation-runtime/openai-wire";
import {
  sharedCaseMemoryProjectionSchema,
  type SharedCaseMemoryProjection,
  type ScopeProjection,
} from "@/server/ai/conversation-runtime/contracts/context";
import { createFakeModelAdapter } from "@/server/ai/fake/fake-model-adapter";
import type { ConversationRuntimeBeginDispatchInput } from "@/server/runtime/conversation-runtime-authority-port";
import type { ConversationProviderOutcome } from "@/server/ai/conversation-runtime/contracts/outcome";
import type { ConversationRuntimeOperationRegistrationInput } from "@/server/ai/conversation-runtime/contracts/operation-registration";
import type { TurnIdentity } from "@/server/ai/conversation-runtime/contracts/turn";
import { runOpenClawConversationTurn } from "@/server/ai/conversation-runtime/openclaw-loop-bridge";
import { createRecordedModelAdapter } from "@/server/ai/runtime/model-execution-receipt";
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
  type EmorapyDatabase,
} from "@/server/data/database";
import * as schema from "@/server/data/schema";
import { createSafetyService } from "@/server/domain/safety/safety-service";
import { createSharedInterventionService } from "@/server/domain/room/shared-intervention-service";
import { createSharedRuntimeAuthorityPort } from "@/server/domain/room/shared-runtime-authority-port";
import { createSharedRuntimeContextPort } from "@/server/domain/room/shared-runtime-context-port";
import { createSharedRuntimeCheckpointStore } from "@/server/domain/room/shared-runtime-checkpoint-store";
import { createSharedRuntimeExecutionStore } from "@/server/domain/room/shared-runtime-execution-store";
import { createSharedRuntimeProductExecutor } from "@/server/domain/room/shared-runtime-product-executor";
import { sharedRuntimeProviderScopeKeyDigest } from "@/server/domain/room/shared-runtime-provider-scope";
import { createScopedConversationReadTools } from "@/server/ai/conversation-runtime/scoped-read-tools";
import { createRoomMessageFutureAiUseService } from "@/server/domain/room/room-message-future-ai-use-service";
import { createRoomService } from "@/server/domain/room/room-service";
import { createSharedRuntimePublicationPort } from "@/server/domain/room/shared-runtime-publication-port";
import { createSharedRuntimeTurnHost } from "@/server/domain/room/shared-runtime-turn-host";
import { createSharedRuntimeWorkDriver } from "@/server/domain/room/shared-runtime-work-driver";
import { createSharedMemoryService } from "@/server/domain/memory/shared-memory-service";
import { readCurrentCaseApprovedSharedMemoryPerspectiveForRoomUsing } from "@/server/domain/memory/shared-memory-compiler";
import {
  readPublishedSharedCaseBriefAuthorityUsing,
  withPublishedSharedCaseBriefMaintenanceUsing,
} from "@/server/domain/room/shared-runtime-case-brief-maintenance-authority";
import { createSharedRuntimeCaseBriefStore } from "@/server/domain/room/shared-runtime-case-brief-store";
import {
  sharedRuntimePublicationProducerDigest,
  sharedRuntimePublicationReceiptSchema,
} from "@/server/domain/room/shared-runtime-publication-contract";
import {
  mapSharedRuntimeSourceView,
  type SharedRuntimeSourceMappingInput,
  type SharedRuntimeSourceNativeAssistantProof,
} from "@/server/domain/room/shared-runtime-source-mapping";
import { loadSharedRuntimeSourceViewUsing } from "@/server/domain/room/shared-runtime-source-read-port";
import { createConversationRuntimeAttemptService } from "@/server/runtime/conversation-runtime-attempt-service";
import { readConversationRuntimeProductUsageUsing } from "@/server/runtime/conversation-runtime-product-usage";
import type { ConversationRuntimeAuthorityConversationInput } from "@/server/runtime/conversation-runtime-authority-port";
import { createConversationRuntimeOperationService } from "@/server/runtime/conversation-runtime-operation-service";
import { createProviderOperationService } from "@/server/runtime/provider-operation-service";
import { createDatabaseModelExecutionReceiptWriter } from "@/server/runtime/model-execution-repository";
import { personalWireInput } from "../fixtures/conversation-runtime/wire";
import { createActiveRoomHarness } from "./support/active-room-harness";
import { createRegistryMemoryFixture } from "./support/context-registry-fixture";

const syntheticApiKey = "synthetic-shared-publication-key";
const observedAt = "2026-11-12T01:00:00.000Z";

function digest(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function removeCaseBriefFromPreview(
  preview: ProviderRequestPreview,
): ProviderRequestPreview {
  const request: unknown = JSON.parse(preview.serializedRequest);
  if (!isRecord(request) || !Array.isArray(request.input)) {
    throw new Error("Expected the prepared Responses request input.");
  }
  const firstInput = request.input[0];
  if (!isRecord(firstInput) || typeof firstInput.content !== "string") {
    throw new Error("Expected the runtime context request item.");
  }
  const envelope: unknown = JSON.parse(firstInput.content);
  if (!isRecord(envelope) || !isRecord(envelope.blocks)) {
    throw new Error("Expected the runtime context blocks.");
  }
  envelope.blocks.caseBrief = null;
  firstInput.content = JSON.stringify(envelope);
  return {
    ...preview,
    serializedRequest: JSON.stringify(request),
  };
}

function replaceSharedCaseMemoryTextInPreview(
  preview: ProviderRequestPreview,
): ProviderRequestPreview {
  const request: unknown = JSON.parse(preview.serializedRequest);
  if (!isRecord(request) || !Array.isArray(request.input)) {
    throw new Error("Expected the prepared Responses request input.");
  }
  const firstInput = request.input[0];
  if (!isRecord(firstInput) || typeof firstInput.content !== "string") {
    throw new Error("Expected the runtime context request item.");
  }
  const envelope: unknown = JSON.parse(firstInput.content);
  if (
    !isRecord(envelope) ||
    !isRecord(envelope.blocks) ||
    !Array.isArray(envelope.blocks.sharedCaseMemory)
  ) {
    throw new Error("Expected the projected Shared Case Memory.");
  }
  const [memory] = envelope.blocks.sharedCaseMemory;
  if (!isRecord(memory) || typeof memory.text !== "string") {
    throw new Error("Expected one projected Shared Case Memory entry.");
  }
  envelope.blocks.sharedCaseMemory = [
    { ...memory, text: `${memory.text} (preview mismatch)` },
  ];
  firstInput.content = JSON.stringify(envelope);
  return {
    ...preview,
    serializedRequest: JSON.stringify(request),
  };
}

type CapturedRuntimeQuery = Readonly<{
  statement: string;
  parameters: readonly unknown[];
}>;

function queryParametersContain(
  query: CapturedRuntimeQuery,
  value: string,
): boolean {
  return query.parameters.some((parameter) => parameter === value);
}

const roomMessageHashProjection =
  /\bencode\s*\(\s*sha256\s*\(\s*convert_to\s*\(\s*(?:[A-Za-z_][\w$]*\s*\.\s*)?display_content\s*,\s*'UTF8'\s*\)\s*\)\s*,\s*'hex'\s*\)\s+as\s+content_hash\b/i;

function isRoomMessageHashQuery(query: CapturedRuntimeQuery): boolean {
  return (
    /\broom_messages\b/i.test(query.statement) &&
    roomMessageHashProjection.test(query.statement)
  );
}

function isRoomMessageBodyReadQuery(query: CapturedRuntimeQuery): boolean {
  const selection = query.statement.match(/\bselect\b([\s\S]*?)\bfrom\b/i)?.[1];
  const rawSelection = selection?.replace(roomMessageHashProjection, "");
  const selectsWildcard =
    rawSelection !== undefined &&
    /(?:^|,)\s*(?:(?:"[^"]+"|[A-Za-z_][\w$]*)\s*\.\s*)?\*(?=\s|,|$)/i.test(
      rawSelection,
    );
  return (
    /\broom_messages\b/i.test(query.statement) &&
    (selectsWildcard ||
      (rawSelection !== undefined && /\bdisplay_content\b/i.test(rawSelection)))
  );
}

function successfulResponse(model: string, text: string, responseId: string) {
  return {
    id: responseId,
    object: "response",
    status: "completed",
    model,
    output: [
      {
        id: `message_${responseId}`,
        type: "message",
        role: "assistant",
        status: "completed",
        content: [{ type: "output_text", text, annotations: [] }],
      },
    ],
    usage: null,
  };
}

describe("Shared runtime publication", () => {
  const environment = parseTestDatabaseEnvironment(process.env);
  let connection: DatabaseConnection | undefined;

  beforeAll(() => {
    connection = createDatabaseConnection(environment);
  });

  afterAll(async () => {
    await connection?.close();
  });

  async function createPreparedSharedReplyFixture(
    options: Readonly<{
      initialCharterMode?: "mention" | "guide";
      initialLegacyConversation?: boolean;
      approvedCaseMemory?: boolean;
      caseBrief?: boolean;
      caseBriefEmpty?: boolean;
      caseBriefPreviewMismatch?: boolean;
      caseBriefCaptureStale?: boolean;
      caseMemoryPreviewMismatch?: boolean;
      appendConcurrentMessage?: boolean;
      leaseDurationMs?: number;
    }> = {},
    finishMode: "normal" | "without_finish" | "recovery_first" = "normal",
  ) {
    const activeConnection = connection;
    if (!activeConnection) {
      throw new Error("Database connection is not initialized.");
    }

    const suffix = randomUUID();
    if (
      (options.caseBriefPreviewMismatch || options.caseBriefCaptureStale) &&
      !options.caseBrief
    ) {
      throw new Error("A CaseBrief dispatch negative requires a CaseBrief.");
    }
    if (
      [
        options.caseBriefPreviewMismatch,
        options.caseBriefCaptureStale,
        options.caseMemoryPreviewMismatch,
      ].filter(Boolean).length > 1
    ) {
      throw new Error("Select only one Shared dispatch negative.");
    }
    if (
      options.caseBriefEmpty &&
      (options.caseBrief ||
        options.caseBriefPreviewMismatch ||
        options.caseBriefCaptureStale ||
        options.caseMemoryPreviewMismatch)
    ) {
      throw new Error("Select only one CaseBrief fixture posture.");
    }
    if (
      options.caseMemoryPreviewMismatch &&
      (!options.approvedCaseMemory || !options.caseBrief)
    ) {
      throw new Error(
        "A v4 Memory preview mismatch requires approved Memory and CaseBrief.",
      );
    }
    const caseBriefEnabled =
      options.caseBrief === true || options.caseBriefEmpty === true;
    const database = activeConnection.database;
    const pool = activeConnection.pool;
    const leaseDurationMs = options.leaseDurationMs ?? 60_000;
    const fixtureNamespace = `${environment.DEMO_FIXTURE_NAMESPACE}-shared-publication-${suffix}`;
    let caseMemoryNow = new Date(observedAt);
    if (options.approvedCaseMemory) {
      const clock = await pool.query<{ captured_at: string }>(
        `select clock_timestamp()::text as captured_at`,
      );
      const capturedAt = clock.rows[0]?.captured_at;
      const capturedAtMilliseconds =
        typeof capturedAt === "string" ? Date.parse(capturedAt) : Number.NaN;
      if (!Number.isFinite(capturedAtMilliseconds)) {
        throw new Error("Expected the isolated database clock.");
      }
      caseMemoryNow = new Date(capturedAtMilliseconds);
    }
    const fixture = options.approvedCaseMemory
      ? await createRegistryMemoryFixture({
          connection: activeConnection,
          fixtureNamespace,
          now: caseMemoryNow,
          keyPrefix: `shared-publication-${suffix}`,
        })
      : await createActiveRoomHarness({
          connection: activeConnection,
          fixtureNamespace,
          now: new Date(observedAt),
          keyPrefix: `shared-publication-${suffix}`,
        });
    let caseMemoryCapture: SharedCaseMemoryProjection | null = null;
    let sharedMemoryService: ReturnType<
      typeof createSharedMemoryService
    > | null = null;
    if (options.approvedCaseMemory) {
      if (!("mayaLearning" in fixture)) {
        throw new Error("Expected the registry-backed Room fixture.");
      }
      const registryFixture = fixture as Awaited<
        ReturnType<typeof createRegistryMemoryFixture>
      >;
      sharedMemoryService = createSharedMemoryService({
        database,
        fixtureNamespace,
        now: () => caseMemoryNow,
        decisionTokenSecret: "synthetic-shared-publication-memory-secret",
        decisionTokenEnvironment: "test",
      });
      const proposalResult = await sharedMemoryService.createProposal(
        fixture.maya.id,
        fixture.caseId,
        {
          expectedPrivateProposalVersion:
            registryFixture.mayaLearning.approvedProposal.version,
          target: "case_limited_perspective",
          idempotencyKey: `shared-publication-${suffix}-memory-create`,
        },
      );
      const proposal = proposalResult.memory.private.proposal;
      if (!proposal) throw new Error("Expected the approved Memory proposal.");
      const approved = await sharedMemoryService.decideProposal(
        fixture.maya.id,
        fixture.caseId,
        proposal.id,
        {
          expectedProposalVersion: proposal.version,
          decision: "source_approve",
          idempotencyKey: `shared-publication-${suffix}-memory-approve`,
        },
      );
      const itemResult = await pool.query<{
        id: string;
        current_version: string;
        relationship_id: string;
      }>(
        `select id::text, current_version::text, relationship_id::text
           from shared_memory_items
          where fixture_namespace = $1 and proposal_id = $2::uuid`,
        [fixtureNamespace, proposal.id],
      );
      expect(itemResult.rows).toHaveLength(1);
      const item = itemResult.rows[0];
      if (!item) throw new Error("Expected the approved Shared Memory item.");
      const itemVersion = Number(item.current_version);
      if (!Number.isSafeInteger(itemVersion) || itemVersion <= 0) {
        throw new Error("Expected a valid Shared Memory item version.");
      }
      const memoryRoom = await fixture.room.getRoom(
        fixture.maya.id,
        fixture.caseId,
      );
      const projection =
        await readCurrentCaseApprovedSharedMemoryPerspectiveForRoomUsing(
          database,
          {
            fixtureNamespace,
            roomId: memoryRoom.roomId,
            relationshipId: item.relationship_id,
            caseId: fixture.caseId,
            participantUserIds: [fixture.maya.id, fixture.daniel.id],
            itemId: item.id,
            itemVersion,
            currentTime: caseMemoryNow,
          },
        );
      if (!projection) {
        throw new Error("Expected the approved same-Case Memory projection.");
      }
      expect(projection.approval.receiptId).toBe(approved.receipt.operationId);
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
        contentHash: digest(projection.exactText),
        purpose: "repair_conversation",
      });
    }
    const runtimeRevision = caseBriefEnabled
      ? options.approvedCaseMemory
        ? "ecr_shared_runtime_v4"
        : "ecr_shared_runtime_v3"
      : options.approvedCaseMemory
        ? "ecr_shared_runtime_v2"
        : "shared-runtime-publication/1";
    const roomService = createRoomService({
      database,
      fixtureNamespace,
      cursorSecret: fixture.cursorSecret,
      now: () => new Date(observedAt),
      sourceTimeEnvironment: {
        mode: "enforced",
        expectedCompatibilityRevision: sharedAiSourceTimeCompatibilityRevision,
        selectorRevision: sharedAiSourceTimeSelectorRevision,
      },
      sharedRuntimeHistoryPolicy: "ecr_shared_history/1",
      sharedRuntimeAdmission: {
        runtimeRevision,
        policyRevision: "shared-policy-publication/1",
      },
    });

    let initialRoom = await fixture.room.getRoom(
      fixture.maya.id,
      fixture.caseId,
    );
    if (options.initialCharterMode === "guide") {
      const guideProposal = await roomService.proposeCharter(
        fixture.maya.id,
        fixture.caseId,
        {
          mode: "guide",
          triggerIds: ["clarify_fact_perspective_boundary"],
          expectedRoomVersion: initialRoom.roomVersion,
          expectedEffectiveCharterVersion: initialRoom.charter.version,
          expectedPendingCharterVersion:
            initialRoom.pendingCharter?.version ?? null,
          idempotencyKey: `shared-publication-${suffix}-guide-charter`,
        },
      );
      const guideVersion = guideProposal.room.pendingCharter?.version;
      if (guideVersion === undefined || guideVersion === null) {
        throw new Error("Expected the true Guide charter proposal.");
      }
      const guideApproval = await roomService.decideCharter(
        fixture.daniel.id,
        fixture.caseId,
        guideVersion,
        {
          decision: "approve",
          expectedRoomVersion: guideProposal.room.roomVersion,
          expectedEffectiveCharterVersion: initialRoom.charter.version,
          expectedPendingCharterVersion: guideVersion,
          idempotencyKey: `shared-publication-${suffix}-guide-approval`,
        },
      );
      expect(guideApproval.room.charter.mode).toBe("guide");
      initialRoom = guideApproval.room;
    }

    const mayaText = `Maya's ordinary Room history ${suffix}.`;
    const mayaMessageId = randomUUID();
    const mayaMessage = await roomService.sendMessage(
      fixture.maya.id,
      fixture.caseId,
      {
        text: mayaText,
        clientMessageId: mayaMessageId,
        expectedRoomVersion: initialRoom.roomVersion,
        idempotencyKey: `shared-publication-${suffix}-maya-history`,
      },
    );
    const danielText = `Daniel's ordinary Room history ${suffix}.`;
    const danielMessageId = randomUUID();
    const danielMessage = await roomService.sendMessage(
      fixture.daniel.id,
      fixture.caseId,
      {
        text: danielText,
        clientMessageId: danielMessageId,
        expectedRoomVersion: mayaMessage.room.roomVersion,
        idempotencyKey: `shared-publication-${suffix}-daniel-history`,
      },
    );

    const legacyPublication = options.initialLegacyConversation
      ? await (async () => {
          const sourceTimeEnvironment = {
            mode: "enforced" as const,
            expectedCompatibilityRevision:
              sharedAiSourceTimeCompatibilityRevision,
            selectorRevision: sharedAiSourceTimeSelectorRevision,
          };
          const legacyRoomService = createRoomService({
            database,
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
            writer: createDatabaseModelExecutionReceiptWriter(database),
          });
          const interventionService = createSharedInterventionService({
            database,
            fixtureNamespace,
            now: () => new Date(observedAt),
            modelAdapterFactory: () => recordedAdapter,
            sourceTimeRuntime: {
              ...sourceTimeEnvironment,
              modelProvider: "fake",
            },
          });
          const legacyMentionId = randomUUID();
          const legacyMentionText = `@Emorapy, summarize the approved Room discussion ${suffix}.`;
          const roomBeforeLegacyMention = await fixture.room.getRoom(
            fixture.maya.id,
            fixture.caseId,
          );
          const legacyMention = await legacyRoomService.sendMessage(
            fixture.maya.id,
            fixture.caseId,
            {
              text: legacyMentionText,
              clientMessageId: legacyMentionId,
              expectedRoomVersion: roomBeforeLegacyMention.roomVersion,
              facilitatorRequested: true,
              idempotencyKey: `shared-publication-${suffix}-legacy-mention`,
            },
          );
          const legacyResult = await interventionService.request(
            fixture.maya.id,
            fixture.caseId,
            {
              directMentionMessageId: legacyMentionId,
              expectedRoomVersion: legacyMention.room.roomVersion,
              expectedCharterVersion: legacyMention.room.charter.version,
              idempotencyKey: `shared-publication-${suffix}-legacy-operation`,
            },
          );
          if (!legacyResult) {
            throw new Error("Expected the true legacy Converse operation.");
          }
          expect(legacyResult.receipt.idempotencyStatus).toBe("created");
          expect(providerInvocationCount).toBe(1);

          const operationResult = await pool.query<{
            id: string;
            task_id: string;
            status: string;
            display_message_id: string | null;
          }>(
            `select id::text, task_id::text, status::text,
                    display_message_id::text
               from ai_interventions
              where fixture_namespace = $1 and case_id = $2::uuid
                and id = $3::uuid`,
            [
              fixtureNamespace,
              fixture.caseId,
              legacyResult.receipt.operationId,
            ],
          );
          expect(operationResult.rows).toHaveLength(1);
          const operation = operationResult.rows[0];
          if (!operation?.display_message_id) {
            throw new Error("Expected a displayed legacy Converse output.");
          }
          expect(operation).toMatchObject({
            id: legacyResult.receipt.operationId,
            task_id: "AI-SHR-CONVERSE-001",
            status: "displayed",
          });

          const outputResult = await pool.query<{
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
          expect(outputResult.rows).toHaveLength(1);
          const output = outputResult.rows[0];
          if (!output || output.display_content.trim().length === 0) {
            throw new Error("Expected nonempty legacy Converse output.");
          }
          expect(output).toMatchObject({
            id: operation.display_message_id,
            author_type: "shared_facilitator",
            author_user_id: null,
            message_type: "facilitator_intervention",
            version: "1",
            status: "saved",
          });

          const nativeIntent = await pool.query<{ operation_id: string }>(
            `select operation.operation_id::text as operation_id
               from shared_runtime_operations as operation
              where operation.fixture_namespace = $1
                and operation.case_id = $2::uuid
                and operation.source_message_id = $3::uuid`,
            [fixtureNamespace, fixture.caseId, legacyMentionId],
          );
          expect(nativeIntent.rows).toHaveLength(0);

          return {
            mentionId: legacyMentionId,
            mentionText: legacyMentionText,
            operationId: operation.id,
            outputId: output.id,
            outputText: output.display_content,
            outputSequence: output.message_sequence,
          } as const;
        })()
      : null;

    const triggerId = randomUUID();
    const triggerText = `@Emorapy, reply in this Room using the approved history ${suffix}.`;
    const roomBeforeTrigger = await fixture.room.getRoom(
      fixture.daniel.id,
      fixture.caseId,
    );
    await roomService.sendMessage(fixture.daniel.id, fixture.caseId, {
      text: triggerText,
      clientMessageId: triggerId,
      expectedRoomVersion: roomBeforeTrigger.roomVersion,
      facilitatorRequested: true,
      requestKind: "direct_conversation",
      idempotencyKey: `shared-publication-${suffix}-mention`,
    });

    const intentResult = await activeConnection.pool.query<{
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
      throw new Error("Expected the true Shared Direct Mention intent.");
    }

    const workerId = `shared-publication-worker-${suffix}`;
    const executionStore = createSharedRuntimeExecutionStore({
      database,
      fixtureNamespace,
      leaseDurationMs,
    });
    const acquired = await executionStore.acquire({
      principalId: fixture.daniel.id,
      roomId: intent.room_id,
      operationId: intent.operation_id,
      workerId,
    });
    expect(acquired.status).toBe("acquired");
    if (acquired.status !== "acquired") {
      throw new Error(`Expected native Shared C1, got ${acquired.status}.`);
    }

    const contextPort = createSharedRuntimeContextPort({
      database,
      fixtureNamespace,
      sourceContentReadBatchSize: 4,
      ...(caseBriefEnabled ? { loadCaseBrief: true as const } : {}),
    });
    let loaded = await contextPort.load({
      principalId: fixture.daniel.id,
      turn: acquired.turn,
      scopeId: `shared-publication-scope-${suffix}`,
    });
    expect(loaded.status).toBe("allowed");
    if (loaded.status !== "allowed") {
      throw new Error(`Expected Shared Context, got ${loaded.status}.`);
    }
    const preCaseBriefScope = loaded.scope;
    const preCaseBriefReadStamp = loaded.readStamp;
    if (options.caseBriefEmpty) {
      expect(loaded.caseBrief).toBeNull();
    }
    if (options.caseBrief) {
      const mayaSource = loaded.messages.find(
        ({ id }) => id === mayaMessageId,
      )?.sourceRef;
      const danielSource = loaded.messages.find(
        ({ id }) => id === danielMessageId,
      )?.sourceRef;
      if (
        !mayaSource ||
        !danielSource ||
        mayaSource.author.actorId !== fixture.maya.id ||
        danielSource.author.actorId !== fixture.daniel.id
      ) {
        throw new Error("Expected both human Room source refs for CaseBrief.");
      }
      const caseSourceRefs = [mayaSource, danielSource].sort((first, second) =>
        BigInt(first.seq) < BigInt(second.seq) ? -1 : 1,
      );
      const lastCaseSource = caseSourceRefs.at(-1);
      if (!lastCaseSource) {
        throw new Error("Expected the two Room source refs for CaseBrief.");
      }
      const issueId = randomUUID();
      const caseBriefStore = createSharedRuntimeCaseBriefStore({
        database,
        fixtureNamespace,
      });
      const caseBriefWrite = await caseBriefStore.applyDelta({
        principalId: fixture.daniel.id,
        turn: acquired.turn,
        delta: {
          baseRevision: "0",
          epoch: acquired.turn.epoch,
          throughSeq: lastCaseSource.seq,
          scopeDigest: loaded.scope.scopeDigest,
          sourceRefs: caseSourceRefs,
          changes: [
            {
              op: "upsert_issue",
              targetId: issueId,
              value: {
                id: issueId,
                summary:
                  "They are aligning the next steps for their shared plan.",
                status: "open",
                perspectives: [
                  {
                    actorId: fixture.maya.id,
                    statement:
                      "Maya wants the plan to preserve the steps she already tried.",
                    sourceRefs: [mayaSource],
                  },
                  {
                    actorId: fixture.daniel.id,
                    statement:
                      "Daniel wants the shared plan to focus on the next workable step.",
                    sourceRefs: [danielSource],
                  },
                ],
                hypotheses: [],
                sourceRefs: caseSourceRefs,
                supersedes: [],
              },
            },
          ],
        },
      });
      expect(caseBriefWrite).toMatchObject({
        status: "applied",
        revision: "1",
      });
      loaded = await contextPort.load({
        principalId: fixture.daniel.id,
        turn: acquired.turn,
        scopeId: `shared-publication-scope-${suffix}`,
      });
      expect(loaded.status).toBe("allowed");
      if (
        loaded.status !== "allowed" ||
        loaded.caseBrief === undefined ||
        loaded.caseBrief === null
      ) {
        throw new Error("Expected the opt-in Context to load the CaseBrief.");
      }
      expect(loaded.caseBrief.brief.revision).toBe("1");
      expect(loaded.scope).toEqual(preCaseBriefScope);
      expect(loaded.readStamp).toEqual(preCaseBriefReadStamp);
      expect(loaded.caseBrief.brief.issues).toMatchObject([
        {
          summary: "They are aligning the next steps for their shared plan.",
          perspectives: [
            {
              actorId: fixture.maya.id,
              statement:
                "Maya wants the plan to preserve the steps she already tried.",
            },
            {
              actorId: fixture.daniel.id,
              statement:
                "Daniel wants the shared plan to focus on the next workable step.",
            },
          ],
        },
      ]);
    }
    const expectedInitialMessageIds = [
      mayaMessageId,
      danielMessageId,
      ...(legacyPublication
        ? [legacyPublication.mentionId, legacyPublication.outputId]
        : []),
      triggerId,
    ];
    expect(loaded.messages.map(({ id }) => id)).toEqual(
      expectedInitialMessageIds,
    );
    if (legacyPublication) {
      expect(loaded.messages).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            id: legacyPublication.mentionId,
            role: "user",
            speakerId: fixture.maya.id,
            content: legacyPublication.mentionText,
          }),
          expect.objectContaining({
            id: legacyPublication.outputId,
            role: "assistant",
            speakerId: null,
            content: legacyPublication.outputText,
          }),
        ]),
      );
    }
    expect(loaded.messages.map(({ sourceRef }) => sourceRef)).toEqual(
      loaded.scope.dependencyRefs,
    );

    const wire = personalWireInput();
    const profile = wire.profile;
    const scopeForAssembly: ScopeProjection = caseMemoryCapture
      ? { ...loaded.scope, sharedCaseMemory: [caseMemoryCapture] }
      : loaded.scope;
    const assembled = await assembleConversationContext(
      {
        turn: acquired.turn,
        scope: scopeForAssembly,
        checkpoint: loaded.checkpoint,
        messages: loaded.messages,
        readStamp: loaded.readStamp,
        ...(caseBriefEnabled
          ? { caseBrief: loaded.caseBrief?.brief ?? null }
          : {}),
        policy: {
          revision: acquired.turn.policyRevision,
          mode: "shared_context_fixture",
          instructionsRef: "shared-publication-reply/1",
          instructions: "Reply using the approved Room conversation.",
          ...(caseMemoryCapture || caseBriefEnabled
            ? {
                sharedSpeakerProjection: "room_participant_v1" as const,
                ...(caseMemoryCapture
                  ? {
                      sharedCaseMemoryProjection:
                        "case_approved_perspectives_v1" as const,
                    }
                  : {}),
                ...(caseBriefEnabled
                  ? {
                      sharedCaseBriefProjection:
                        "case_brief_room_participants_v1" as const,
                    }
                  : {}),
              }
            : {}),
        },
        profile,
        safetyIdentifier: `shared-publication-${suffix}`,
        snapshotId: randomUUID(),
        assembledAt: observedAt,
        budgetProfile: {
          revision: "shared-publication-budget/1",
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
          method: "conservative_estimate",
        }),
      },
    );
    expect(assembled.status).toBe("ready");
    if (assembled.status !== "ready") {
      throw new Error(
        `Expected a ready Shared snapshot, got ${assembled.status}.`,
      );
    }
    const dispatchPreview = options.caseBriefPreviewMismatch
      ? removeCaseBriefFromPreview(assembled.actualPreview)
      : options.caseMemoryPreviewMismatch
        ? replaceSharedCaseMemoryTextInPreview(assembled.actualPreview)
        : assembled.actualPreview;
    const dispatchProjection =
      options.caseBriefPreviewMismatch || options.caseMemoryPreviewMismatch
        ? buildConversationInputCountProjection(dispatchPreview)
        : null;
    expect(assembled.snapshot.dependencies).toEqual(
      loaded.scope.dependencyRefs,
    );
    expect(
      assembled.snapshot.messages.filter(({ id }) => id === triggerId),
    ).toHaveLength(1);
    const countMethod = assembled.countEvidence.method;
    if (countMethod === "test_fixture") {
      throw new Error("Native Shared B1 cannot use test_fixture counts.");
    }

    const replyText = `A synthetic Shared Room reply ${suffix}.`;
    const fetch = vi.fn<typeof globalThis.fetch>(
      async () =>
        new Response(
          JSON.stringify(
            successfulResponse(
              profile.requestedModel,
              replyText,
              `resp_${suffix}`,
            ),
          ),
          {
            status: 200,
            headers: {
              "content-type": "application/json",
              "x-request-id": `req_${suffix}`,
            },
          },
        ),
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
        revision: "synthetic-shared-publication-cost/1",
        digest: digest(`shared-publication-cost:${intent.operation_id}`),
      },
    });
    const operationService = createConversationRuntimeOperationService({
      database,
      fixtureNamespace,
    });
    const registered = await operationService.register({
      operationId: acquired.turn.operationId,
      scopeKeyDigest: sharedRuntimeProviderScopeKeyDigest({
        fixtureNamespace,
        roomId: acquired.turn.threadId,
        epoch: acquired.turn.epoch,
      }),
      runtimeRevision: acquired.turn.runtimeRevision,
      authorization: {
        state: "authorized",
        revision: 1,
        decisionDigest: digest(`shared-publication-auth:${suffix}`),
      },
      runPolicy: {
        schemaVersion: "ecr_runtime_run_policy/1",
        revision: "shared-publication-run-policy/1",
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
        logicalNodeKey: `shared-publication-first-${intent.operation_id}`,
        snapshotId: assembled.snapshot.snapshotId,
        purpose: "reply",
        profile: providerProfile,
        requestKind: "conversation",
        preview: dispatchPreview,
        boundary,
        worstCase: {
          inputTokens: 500,
          outputTokens: profile.maxOutputTokens,
          nanoUsd: 50_000,
        },
      },
    } satisfies ConversationRuntimeOperationRegistrationInput);
    expect(registered.status).toBe("registered");
    if (registered.status !== "registered") {
      throw new Error(
        `Expected native operation registration, got ${registered.status}.`,
      );
    }
    if (dispatchProjection) {
      expect(registered.receipt.firstNode.binding.requestDigest).toBe(
        dispatchProjection.requestDigest,
      );
    }

    const providerService = createProviderOperationService({
      database,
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
      reasonCode: "synthetic_shared_publication_gate",
      decisionDigest: digest(`shared-publication-availability:${suffix}`),
    });
    const attemptService = createConversationRuntimeAttemptService({
      database,
      fixtureNamespace,
    });
    const semantic = await attemptService.registerProfileGate({
      profile: providerProfile,
      decision: {
        reasonCode: "synthetic_shared_publication_profile",
        decisionDigest: digest(`shared-publication-semantic:${suffix}`),
      },
    });
    expect(semantic.status).toBe("registered");
    if (semantic.status !== "registered") {
      throw new Error(`Expected native profile gate, got ${semantic.status}.`);
    }

    const authorityPort = createSharedRuntimeAuthorityPort({
      fixtureNamespace,
    });
    const authorityInput: ConversationRuntimeAuthorityConversationInput = {
      principalId: fixture.daniel.id,
      workerId,
      turn: acquired.turn,
      scope: assembled.conversation.scope,
      snapshot: assembled.snapshot,
      readStamp: loaded.readStamp,
      ...(caseBriefEnabled ? { preview: dispatchPreview } : {}),
    };
    let operationalQuotaScope: string | null = null;
    const countEvidence: ConversationRuntimeBeginDispatchInput["costEvidence"]["countEvidence"] =
      {
        requestDigest:
          dispatchProjection?.requestDigest ??
          assembled.countEvidence.requestDigest,
        projectionDigest:
          dispatchProjection?.projectionDigest ??
          assembled.countEvidence.projectionDigest,
        inputTokens: assembled.countEvidence.inputTokens,
        method: countMethod,
      };
    if (dispatchProjection) {
      expect(countEvidence.requestDigest).toBe(
        dispatchProjection.requestDigest,
      );
      expect(countEvidence.projectionDigest).toBe(
        dispatchProjection.projectionDigest,
      );
    }
    const dispatchInput: ConversationRuntimeBeginDispatchInput = {
      operationId: acquired.turn.operationId,
      nodeId: registered.receipt.firstNode.nodeId,
      snapshotId: assembled.snapshot.snapshotId,
      profile: providerProfile,
      requestKind: "conversation",
      preview: dispatchPreview,
      expectedAuthorizationRevision: 1,
      expectedBudgetRevision: 1,
      availability: {
        gateId: availability.gateId,
        revision: availability.revision,
      },
      semantic: {
        breakerId: semantic.breakerId,
        revision: semantic.revision,
      },
      costEvidence: {
        countEvidence,
        costPolicyRef: providerProfile.profile.costPolicyRef,
        worstCase: registered.receipt.firstNode.worstCase,
      },
      boundary,
      authorizeWithin: async (transaction, identity) => {
        const authorized = await authorityPort.authorizeConversationWithin(
          transaction,
          authorityInput,
          identity,
        );
        if (authorized.status !== "authorized") return authorized;
        operationalQuotaScope = authorized.operationalQuotaScope;
        return { status: "authorized", proof: authorized.proof };
      },
    };
    if (options.caseBriefCaptureStale) {
      const capturedBrief = loaded.caseBrief?.brief;
      const issue = capturedBrief?.issues[0];
      if (!capturedBrief || !issue) {
        throw new Error("Expected an issue in the captured CaseBrief.");
      }
      const updatedSourceRefs = [
        ...issue.sourceRefs,
        acquired.turn.trigger.source,
      ];
      const currentBriefStore = createSharedRuntimeCaseBriefStore({
        database,
        fixtureNamespace,
      });
      const advancedBrief = await currentBriefStore.applyDelta({
        principalId: fixture.daniel.id,
        turn: acquired.turn,
        delta: {
          baseRevision: capturedBrief.revision,
          epoch: acquired.turn.epoch,
          throughSeq: loaded.readStamp.readThroughSeq,
          scopeDigest: loaded.scope.scopeDigest,
          sourceRefs: updatedSourceRefs,
          changes: [
            {
              op: "upsert_issue",
              targetId: issue.id,
              value: {
                ...issue,
                summary:
                  "The current request asks for a reply using the approved history.",
                sourceRefs: updatedSourceRefs,
              },
            },
          ],
        },
      });
      expect(advancedBrief).toMatchObject({
        status: "applied",
        revision: "2",
      });
    }
    const firstDispatch = await attemptService.beginDispatch(dispatchInput);
    if (
      options.caseBriefPreviewMismatch ||
      options.caseBriefCaptureStale ||
      options.caseMemoryPreviewMismatch
    ) {
      expect(firstDispatch.status).toBe("denied");
      expect(fetch).not.toHaveBeenCalled();
      const operations = await pool.query<{
        state: string;
        shared_case_memory_dependencies: unknown;
      }>(
        `select state::text as state, shared_case_memory_dependencies
           from shared_runtime_operations
          where fixture_namespace = $1 and operation_id = $2::uuid`,
        [fixtureNamespace, acquired.turn.operationId],
      );
      expect(operations.rows).toEqual([
        {
          state: "preparing",
          shared_case_memory_dependencies: null,
        },
      ]);
      const attempts = await pool.query<{ count: string }>(
        `select count(*)::text as count
           from provider_exposure_attempts
          where fixture_namespace = $1 and graph_id = $2::uuid`,
        [fixtureNamespace, registered.receipt.graphId],
      );
      expect(attempts.rows).toEqual([{ count: "0" }]);
      throw new Error(
        options.caseMemoryPreviewMismatch
          ? "Expected the v4 Case Memory mismatch to stop before provider dispatch."
          : options.caseBriefPreviewMismatch
            ? "Expected the v3 CaseBrief mismatch to stop before provider dispatch."
            : "Expected the stale v3 CaseBrief capture to stop before provider dispatch.",
      );
    }
    expect(firstDispatch.status).toBe("issued");
    if (firstDispatch.status !== "issued") {
      throw new Error(`Expected native B1, got ${firstDispatch.status}.`);
    }
    expect(firstDispatch.sendAuthorized).toBe(true);
    expect(operationalQuotaScope).toBe(`case:${fixture.caseId}`);

    const firstTerminalOutcome: {
      current: ConversationProviderOutcome | null;
    } = {
      current: null,
    };
    const finishResults: Array<
      Awaited<ReturnType<typeof firstDispatch.finish>>
    > = [];
    const recoveryResults: Array<
      Awaited<ReturnType<typeof attemptService.recover>>
    > = [];
    const replyTextFromModel = replyText;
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
      onProviderOutcome: async (outcome) => {
        if (outcome.kind !== "reply") {
          throw new Error(`Expected a real reply, got ${outcome.kind}.`);
        }
        firstTerminalOutcome.current = outcome;
        if (finishMode === "without_finish") {
          return { status: "accepted" };
        }
        if (finishMode === "recovery_first") {
          recoveryResults.push(
            await attemptService.recover({
              operationId: acquired.turn.operationId,
              nodeId: registered.receipt.firstNode.nodeId,
              attemptId: firstDispatch.receipt.admission.attemptId,
              admissionEventDigest: firstDispatch.receipt.eventDigest,
            }),
          );
        }
        const finished = await firstDispatch.finish(outcome);
        finishResults.push(finished);
        if (
          (finished.status !== "recorded" && finished.status !== "replayed") ||
          finished.disposition !== "first_terminal"
        ) {
          return { status: "stopped" };
        }
        return { status: "accepted" };
      },
    });
    expect(loopResult.providerOutcomeKind).toBe("reply");
    if (finishMode === "recovery_first") {
      expect(loopResult.nativeReplyCandidate).toBeNull();
      const capturedOutcome = firstTerminalOutcome.current;
      if (!capturedOutcome || capturedOutcome.kind !== "reply") {
        throw new Error("Expected the captured real Provider reply.");
      }
      expect(capturedOutcome.reply).toMatchObject({
        operationId: acquired.turn.operationId,
        snapshotId: assembled.snapshot.snapshotId,
        attemptId: firstDispatch.receipt.admission.attemptId,
        replyToTriggerId: triggerId,
        text: replyTextFromModel,
      });
    } else {
      expect(loopResult.nativeReplyCandidate).toMatchObject({
        operationId: acquired.turn.operationId,
        snapshotId: assembled.snapshot.snapshotId,
        attemptId: firstDispatch.receipt.admission.attemptId,
        replyToTriggerId: triggerId,
        text: replyTextFromModel,
      });
    }
    if (finishMode === "normal" || finishMode === "without_finish") {
      expect(loopResult.core).toMatchObject({
        status: "completed",
        providerCallCount: 1,
        assistantText: replyTextFromModel,
        stopReason: null,
      });
    } else {
      expect(loopResult.core).toMatchObject({
        status: "stopped",
        providerCallCount: 1,
        stopReason: "outcome_not_accepted",
      });
    }
    expect(fetch).toHaveBeenCalledTimes(1);
    if (finishMode === "normal") {
      expect(finishResults).toHaveLength(1);
      expect(finishResults[0]).toMatchObject({
        status: "recorded",
        disposition: "first_terminal",
      });
    } else if (finishMode === "without_finish") {
      expect(finishResults).toHaveLength(0);
      expect(recoveryResults).toHaveLength(0);
    } else {
      expect(recoveryResults).toHaveLength(1);
      expect(recoveryResults[0]).toMatchObject({ status: "recorded" });
      expect(finishResults).toHaveLength(1);
      expect(finishResults[0]).toMatchObject({
        status: "recorded",
        disposition: "late_observation",
        event: { sequence: 2, kind: "observation" },
      });
    }
    const terminalOutcome = firstTerminalOutcome.current;
    if (!terminalOutcome || terminalOutcome.kind !== "reply") {
      throw new Error("Expected the persisted true provider reply outcome.");
    }

    const readReservationSnapshot = async () => {
      const reservations = await pool.query<{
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
        actual_input_tokens: string;
        actual_output_tokens: string;
        actual_nano_usd: string;
        updated_at: string;
      }>(
        `select reservation_id::text as reservation_id,
                graph_id::text as graph_id, state, revision::text as revision,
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
        [fixtureNamespace, registered.receipt.graphId],
      );
      if (reservations.rows.length !== 1 || !reservations.rows[0]) {
        throw new Error("Expected one native reservation for the Shared run.");
      }
      return reservations.rows[0];
    };
    const reservationAfterProviderHandling = await readReservationSnapshot();
    const reservationAfterFirstTerminal = reservationAfterProviderHandling;
    const attemptCountAfterProviderHandling =
      await activeConnection.pool.query<{
        count: string;
      }>(
        `select count(*)::text as count
         from provider_exposure_attempts
        where fixture_namespace = $1 and graph_id = $2::uuid`,
        [fixtureNamespace, registered.receipt.graphId],
      );
    const attemptCountAfterFirstTerminal = attemptCountAfterProviderHandling;
    expect(attemptCountAfterProviderHandling.rows).toEqual([{ count: "1" }]);

    const beforePublishAttempt = await attemptService.read({
      operationId: acquired.turn.operationId,
      nodeId: registered.receipt.firstNode.nodeId,
    });
    expect(beforePublishAttempt.status).toBe("found");
    if (beforePublishAttempt.status !== "found") {
      throw new Error(
        `Expected the native attempt, got ${beforePublishAttempt.status}.`,
      );
    }
    if (finishMode === "normal") {
      expect(beforePublishAttempt.receipt.firstTerminal?.payload).toMatchObject(
        {
          source: "provider",
          outcomeKind: "reply",
          resultDigest: expect.stringMatching(/^[a-f0-9]{64}$/),
        },
      );
      expect(beforePublishAttempt.nativeState).toMatchObject({
        providerOutcome: "runtime_known",
        validationOutcome: "validated",
        publicationOutcome: "withheld",
      });
    } else if (finishMode === "without_finish") {
      expect(beforePublishAttempt.receipt.firstTerminal).toBeNull();
      expect(beforePublishAttempt.nativeState.publicationOutcome).toBe(
        "withheld",
      );
    } else {
      expect(beforePublishAttempt.receipt.firstTerminal).toMatchObject({
        sequence: 1,
        payload: {
          source: "recovery",
          reason: "recovery_without_result",
        },
      });
      expect(beforePublishAttempt.nativeState).toMatchObject({
        providerOutcome: "delivery_unknown",
        validationOutcome: "rejected",
        publicationOutcome: "withheld",
      });
      const eventRows = await activeConnection.pool.query<{
        sequence: string;
        kind: string;
        source: string | null;
      }>(
        `select sequence::text as sequence, kind, payload ->> 'source' as source
           from provider_runtime_attempt_events
          where fixture_namespace = $1 and attempt_id = $2::uuid
          order by sequence`,
        [fixtureNamespace, firstDispatch.receipt.admission.attemptId],
      );
      expect(eventRows.rows).toEqual([
        { sequence: "0", kind: "admission", source: null },
        { sequence: "1", kind: "result", source: "recovery" },
        { sequence: "2", kind: "observation", source: "provider" },
      ]);
    }
    expect(beforePublishAttempt.receipt.publicationBinding).toBeNull();

    const prePublicationOperation = await activeConnection.pool.query<{
      state: string;
    }>(
      `select state::text as state
         from shared_runtime_operations
        where fixture_namespace = $1 and operation_id = $2::uuid`,
      [fixtureNamespace, acquired.turn.operationId],
    );
    expect(prePublicationOperation.rows).toEqual([{ state: "effect_pending" }]);

    const appendedMayaText = `Maya continued the Room after reply generation ${suffix}.`;
    const appendedMayaMessageId = randomUUID();
    if (options.appendConcurrentMessage !== false) {
      const currentRoom = await fixture.room.getRoom(
        fixture.maya.id,
        fixture.caseId,
      );
      const appendedMaya = await roomService.sendMessage(
        fixture.maya.id,
        fixture.caseId,
        {
          text: appendedMayaText,
          clientMessageId: appendedMayaMessageId,
          expectedRoomVersion: currentRoom.roomVersion,
          idempotencyKey: `shared-publication-${suffix}-maya-concurrent-append`,
        },
      );
      expect(appendedMaya.receipt.idempotencyStatus).toBe("created");
    }

    const createPort = (createId?: () => string) =>
      createSharedRuntimePublicationPort({
        database,
        fixtureNamespace,
        supportedPublicationRuntimeRevisions: [acquired.turn.runtimeRevision],
        ...(createId ? { createId } : {}),
      });
    const publicationPort = createPort();
    const publishInput = {
      principalId: fixture.daniel.id,
      workerId,
      turn: acquired.turn,
      scope: assembled.conversation.scope,
      snapshot: assembled.snapshot,
      readStamp: loaded.readStamp,
      outcome: terminalOutcome,
    };
    const recoveryPolicy = {
      revision: acquired.turn.policyRevision,
      mode: "shared_context_fixture" as const,
      instructionsRef: "shared-publication-reply/1",
      instructions: "Reply using the approved Room conversation.",
      ...(caseMemoryCapture || caseBriefEnabled
        ? {
            sharedSpeakerProjection: "room_participant_v1" as const,
            ...(caseMemoryCapture
              ? {
                  sharedCaseMemoryProjection:
                    "case_approved_perspectives_v1" as const,
                }
              : {}),
            ...(caseBriefEnabled
              ? {
                  sharedCaseBriefProjection:
                    "case_brief_room_participants_v1" as const,
                }
              : {}),
          }
        : {}),
    };
    const recoveryBudgetProfile = {
      revision: "shared-publication-budget/1",
      modelProfileRevision: profile.revision,
      window: 8_192,
      maxInputTokens: 7_000,
      outputReserve: profile.maxOutputTokens,
      safetyMargin: 256,
      compactionTriggerTokens: 7_000,
    };
    const countInput: ConversationContextCountInput = async (projection) => ({
      status: "counted" as const,
      requestDigest: projection.requestDigest,
      projectionDigest: projection.projectionDigest,
      inputTokens: 42,
      method: "conservative_estimate" as const,
    });
    const createRecoveryHost = (
      hostOptions: Readonly<{
        runtimeRevision?: string;
        policyRevision?: string;
        countInput?: ConversationContextCountInput;
        providerReady?: boolean;
        includeCaseMemoryProjection?: boolean;
      }> = {},
    ) => {
      if (!caseMemoryCapture) {
        throw new Error("Expected the v2 Case Memory runtime fixture.");
      }
      const runtimeRevision =
        hostOptions.runtimeRevision ?? acquired.turn.runtimeRevision;
      const policyRevision =
        hostOptions.policyRevision ?? acquired.turn.policyRevision;
      const policy =
        hostOptions.includeCaseMemoryProjection === false
          ? {
              revision: policyRevision,
              mode: "shared_context_fixture" as const,
              instructionsRef: "shared-publication-reply/1",
              instructions: "Reply using the approved Room conversation.",
              sharedSpeakerProjection: "room_participant_v1" as const,
            }
          : { ...recoveryPolicy, revision: policyRevision };
      const availabilityGate = {
        gateId: availability.gateId,
        revision: availability.revision,
      };
      const semanticGate = {
        breakerId: semantic.breakerId,
        revision: semantic.revision,
      };
      return createSharedRuntimeTurnHost({
        database,
        fixtureNamespace,
        leaseDurationMs,
        sourceContentReadBatchSize: 4,
        runtimeRevision,
        supportedPublicationRuntimeRevisions: [runtimeRevision],
        sourceTimeEnvironment: {
          mode: "enforced",
          expectedCompatibilityRevision:
            sharedAiSourceTimeCompatibilityRevision,
          selectorRevision: sharedAiSourceTimeSelectorRevision,
        },
        policy,
        providerProfile,
        boundary,
        budgetProfile: recoveryBudgetProfile,
        compaction: {
          summaryProfile: providerProfile,
          budgetProfile: {
            revision: "shared-publication-summary-budget/1",
            modelProfileRevision: profile.revision,
            window: 16_384,
            maxInputTokens: 15_000,
            outputReserve: profile.maxOutputTokens,
            safetyMargin: 512,
            compactionTriggerTokens: 15_000,
          },
          retention: {
            revision: "shared-publication-retention/1",
            reserveTokens: 128,
            keepRecentTokens: 96,
          },
          promptFormat: {
            revision: "shared-publication-summary-prompt/1",
            historyInstructions: "Summarize earlier Room history faithfully.",
            turnPrefixInstructions: "Preserve the current turn accurately.",
          },
          maxPasses: 1,
        },
        countInput: hostOptions.countInput ?? countInput,
        prepareProviderPlan: ({
          turn,
          profile,
          countEvidence,
          maxOutputTokens,
        }) => {
          if (
            hostOptions.providerReady !== true ||
            profile.digest !== providerProfile.digest
          ) {
            return { status: "unavailable" };
          }
          return {
            status: "ready",
            authorization: {
              state: "authorized",
              revision: 1,
              decisionDigest: digest(
                `shared-publication-successor-auth:${turn.operationId}:${profile.digest}`,
              ),
            },
            runPolicy: {
              schemaVersion: "ecr_runtime_run_policy/1",
              revision: `shared-publication-successor-run-policy-${suffix}`,
              maxProviderAttempts: 3,
              deadlineAt: new Date(Date.now() + 5 * 60_000).toISOString(),
              approvedProfileDigests: [providerProfile.digest],
            },
            reservation: {
              inputTokens: 50_000,
              outputTokens: 1_000,
              nanoUsd: 1_000_000,
            },
            worstCase: {
              inputTokens: countEvidence.inputTokens,
              outputTokens: maxOutputTokens,
              nanoUsd: 250_000,
            },
            availability: availabilityGate,
            semantic: semanticGate,
          };
        },
        prepareContinuationPlan: ({
          profile,
          countEvidence,
          maxOutputTokens,
        }) => {
          if (
            hostOptions.providerReady !== true ||
            profile.digest !== providerProfile.digest
          ) {
            return { status: "unavailable" };
          }
          return {
            status: "ready",
            worstCase: {
              inputTokens: countEvidence.inputTokens,
              outputTokens: maxOutputTokens,
              nanoUsd: 250_000,
            },
            availability: availabilityGate,
            semantic: semanticGate,
          };
        },
        tools: {
          limits: {
            scanPageSources: 10,
            maxSearchResults: 4,
            excerptCodePoints: 500,
            readPageCodePoints: 1_000,
            maxQueryCodePoints: 128,
            maxCursorBytes: 2_048,
          },
          maxToolCalls: 1,
        },
      });
    };

    const preparedFixture = Object.freeze({
      acquired,
      attemptCountAfterProviderHandling: attemptCountAfterProviderHandling.rows,
      attemptService,
      beforePublishAttempt,
      caseMemoryCapture,
      createPort,
      createRecoveryHost,
      fetch,
      finishResults,
      firstDispatch,
      fixture,
      fixtureNamespace,
      legacyPublication,
      loopResult,
      publicationPort,
      publishInput,
      readReservationSnapshot,
      recoveryResults,
      registered,
      reservationAfterProviderHandling,
      roomService,
      sharedMemoryService,
      suffix,
      triggerId,
      triggerText,
      danielMessageId,
      danielText,
      mayaMessageId,
      mayaText,
      appendedMayaMessageId,
      appendedMayaText,
      replyText,
      terminalOutcome,
    });
    const completePublication = async () => {
      const connection = activeConnection;

      const published = await publicationPort.publish(publishInput);
      expect(published.status).toBe("published");
      if (published.status !== "published") {
        throw new Error(
          `Expected Shared publication, got ${published.status}.`,
        );
      }
      const receipt = published.receipt;
      const outputMessageId = published.outputMessageId;
      expect(receipt).toMatchObject({
        fixtureNamespace,
        threadId: acquired.turn.threadId,
        runId: acquired.turn.operationId,
        runtimeRevision: acquired.turn.runtimeRevision,
        state: "published",
        trigger: { sourceId: triggerId },
        output: { sourceId: outputMessageId },
      });
      expect(
        publicationPort.matchesDomainReceipt(receipt, fixture.daniel.id),
      ).toBe(true);
      expect(
        publicationPort.matchesDomainReceipt(receipt, fixture.maya.id),
      ).toBe(false);

      const operationResult = await connection.pool.query<{
        state: string;
      }>(
        `select state::text as state
         from shared_runtime_operations
         where fixture_namespace = $1 and operation_id = $2::uuid`,
        [fixtureNamespace, acquired.turn.operationId],
      );
      expect(operationResult.rows).toEqual([{ state: "completed" }]);
      const interventionResult = await connection.pool.query<{
        status: string;
        completed_at: string | null;
      }>(
        `select status::text as status, completed_at::text as completed_at
         from ai_interventions
         where fixture_namespace = $1 and id = $2::uuid`,
        [fixtureNamespace, acquired.turn.operationId],
      );
      expect(interventionResult.rows).toHaveLength(1);
      expect(interventionResult.rows[0]).toMatchObject({
        status: "displayed",
        completed_at: expect.any(String),
      });
      const publicationReceipts = await connection.pool.query<{
        receipt_id: string;
        operation_id: string;
        output_message_id: string;
      }>(
        `select receipt_id::text as receipt_id,
              operation_id::text as operation_id,
              output_message_id::text as output_message_id
         from shared_runtime_publications
        where fixture_namespace = $1 and operation_id = $2::uuid`,
        [fixtureNamespace, acquired.turn.operationId],
      );
      expect(publicationReceipts.rows).toEqual([
        {
          receipt_id: receipt.receiptId,
          operation_id: acquired.turn.operationId,
          output_message_id: outputMessageId,
        },
      ]);

      const afterPublishAttempt = await attemptService.read({
        operationId: acquired.turn.operationId,
        nodeId: registered.receipt.firstNode.nodeId,
      });
      expect(afterPublishAttempt.status).toBe("found");
      if (afterPublishAttempt.status !== "found") {
        throw new Error(
          `Expected the published native attempt, got ${afterPublishAttempt.status}.`,
        );
      }
      expect(afterPublishAttempt.receipt.firstTerminal).toEqual(
        beforePublishAttempt.receipt.firstTerminal,
      );
      expect(afterPublishAttempt.nativeState).toMatchObject({
        providerOutcome: "runtime_known",
        validationOutcome: "validated",
        publicationOutcome: "published",
      });
      expect(afterPublishAttempt.receipt.publicationBinding).toMatchObject({
        publicationKind: "shared_reply",
        publicationReceiptId: receipt.receiptId,
        resultEventDigest:
          beforePublishAttempt.receipt.firstTerminal?.eventDigest,
      });
      const nativeBindings = await connection.pool.query<{
        publication_kind: string;
        publication_receipt_id: string;
        result_event_digest: string;
      }>(
        `select publication_kind,
              publication_receipt_id::text as publication_receipt_id,
              result_event_digest
         from provider_runtime_publication_bindings
        where fixture_namespace = $1 and attempt_id = $2::uuid`,
        [fixtureNamespace, firstDispatch.receipt.admission.attemptId],
      );
      const expectedNativeBinding = [
        {
          publication_kind: "shared_reply",
          publication_receipt_id: receipt.receiptId,
          result_event_digest:
            beforePublishAttempt.receipt.firstTerminal?.eventDigest,
        },
      ];
      expect(nativeBindings.rows).toEqual(expectedNativeBinding);

      const savedEvents = await connection.pool.query<{
        event_type: string;
        message_id: string;
      }>(
        `select event_type, message_id::text as message_id
         from room_domain_events
         where fixture_namespace = $1 and case_id = $2::uuid
           and message_id = $3::uuid and event_type = 'room_message.saved'`,
        [fixtureNamespace, fixture.caseId, outputMessageId],
      );
      expect(savedEvents.rows).toEqual([
        { event_type: "room_message.saved", message_id: outputMessageId },
      ]);

      const rebuiltPort = createPort();
      const readback = await rebuiltPort.read({
        principalId: fixture.daniel.id,
        threadId: acquired.turn.threadId,
        operationId: acquired.turn.operationId,
      });
      expect(readback.status).toBe("found");
      if (readback.status !== "found") {
        throw new Error(
          `Expected persisted publication, got ${readback.status}.`,
        );
      }
      expect(readback.receipt).toEqual(receipt);
      expect(readback.outputMessageId).toBe(outputMessageId);
      expect(
        rebuiltPort.matchesDomainReceipt(readback.receipt, fixture.daniel.id),
      ).toBe(true);
      expect(
        rebuiltPort.matchesDomainReceipt(readback.receipt, fixture.maya.id),
      ).toBe(false);
      const otherActorRead = await rebuiltPort.read({
        principalId: fixture.maya.id,
        threadId: acquired.turn.threadId,
        operationId: acquired.turn.operationId,
      });
      expect(otherActorRead.status).toBe("not_found");

      const replayed = await rebuiltPort.publish(publishInput);
      expect(replayed.status).toBe("replayed");
      if (replayed.status !== "replayed") {
        throw new Error(`Expected publication replay, got ${replayed.status}.`);
      }
      expect(replayed.receipt).toEqual(receipt);
      expect(replayed.outputMessageId).toBe(outputMessageId);
      expect(fetch).toHaveBeenCalledTimes(1);
      const eventsAfterReplay = await connection.pool.query<{
        event_type: string;
        message_id: string;
      }>(
        `select event_type, message_id::text as message_id
         from room_domain_events
        where fixture_namespace = $1 and case_id = $2::uuid
          and message_id = $3::uuid and event_type = 'room_message.saved'`,
        [fixtureNamespace, fixture.caseId, outputMessageId],
      );
      expect(eventsAfterReplay.rows).toEqual(savedEvents.rows);
      const publicationReceiptsAfterReplay = await connection.pool.query<{
        receipt_id: string;
        operation_id: string;
        output_message_id: string;
      }>(
        `select receipt_id::text as receipt_id,
              operation_id::text as operation_id,
              output_message_id::text as output_message_id
         from shared_runtime_publications
        where fixture_namespace = $1 and operation_id = $2::uuid`,
        [fixtureNamespace, acquired.turn.operationId],
      );
      expect(publicationReceiptsAfterReplay.rows).toEqual(
        publicationReceipts.rows,
      );
      const nativeBindingsAfterReplay = await connection.pool.query<{
        publication_kind: string;
        publication_receipt_id: string;
        result_event_digest: string;
      }>(
        `select publication_kind,
              publication_receipt_id::text as publication_receipt_id,
              result_event_digest
         from provider_runtime_publication_bindings
        where fixture_namespace = $1 and attempt_id = $2::uuid`,
        [fixtureNamespace, firstDispatch.receipt.admission.attemptId],
      );
      expect(nativeBindingsAfterReplay.rows).toEqual(expectedNativeBinding);
      expect(await readReservationSnapshot()).toEqual(
        reservationAfterFirstTerminal,
      );
      const attemptCountAfterReplay = await connection.pool.query<{
        count: string;
      }>(
        `select count(*)::text as count
         from provider_exposure_attempts
        where fixture_namespace = $1 and graph_id = $2::uuid`,
        [fixtureNamespace, registered.receipt.graphId],
      );
      expect(attemptCountAfterReplay.rows).toEqual(
        attemptCountAfterFirstTerminal.rows,
      );

      const mayaRoom = await fixture.room.getRoom(
        fixture.maya.id,
        fixture.caseId,
      );
      const danielRoom = await fixture.room.getRoom(
        fixture.daniel.id,
        fixture.caseId,
      );
      const readMessageIdentity = (room: typeof mayaRoom) =>
        room.messages.map(
          ({ id, authorType, authorUserId, messageType, text }) => ({
            id,
            authorType,
            authorUserId,
            messageType,
            text,
          }),
        );
      expect(readMessageIdentity(mayaRoom)).toEqual(
        readMessageIdentity(danielRoom),
      );
      for (const room of [mayaRoom, danielRoom]) {
        const ids = room.messages.map(({ id }) => id);
        expect(ids.filter((id) => id === outputMessageId)).toHaveLength(1);
        const triggerIndex = ids.indexOf(triggerId);
        const appendedIndex = ids.indexOf(appendedMayaMessageId);
        const outputIndex = ids.indexOf(outputMessageId);
        expect(triggerIndex).toBeGreaterThanOrEqual(0);
        expect(appendedIndex).toBeGreaterThan(triggerIndex);
        expect(outputIndex).toBeGreaterThan(appendedIndex);
        const triggerMessage = room.messages.find(({ id }) => id === triggerId);
        expect(triggerMessage).toMatchObject({
          authorType: "human",
          authorUserId: fixture.daniel.id,
          authorDisplayName: fixture.daniel.displayName,
          facilitatorRequested: true,
          facilitatorRequestStatus: "published",
          facilitatorRequestKind: "direct_conversation",
          text: triggerText,
        });
        if (!triggerMessage || triggerMessage.authorType !== "human") {
          throw new Error(
            "Expected the original human Direct Mention trigger.",
          );
        }
        expect(
          room.messages.find(({ id }) => id === appendedMayaMessageId),
        ).toMatchObject({
          authorType: "human",
          authorUserId: fixture.maya.id,
          text: appendedMayaText,
        });
        const outputMessage = room.messages.find(
          ({ id }) => id === outputMessageId,
        );
        expect(outputMessage).toMatchObject({
          authorType: "shared_facilitator",
          text: replyText,
        });
        if (
          !outputMessage ||
          outputMessage.authorType !== "shared_facilitator"
        ) {
          throw new Error("Expected the published Shared facilitator reply.");
        }
        expect(outputMessage).toEqual(
          expect.objectContaining({
            intervention: expect.objectContaining({
              id: acquired.turn.operationId,
              triggerId: "explicit_mention",
              charterRuleId: "direct_mention_v1",
              charterVersion: danielMessage.room.charter.version,
              charterMode: danielMessage.room.charter.mode,
              timing: "direct_request",
              requestedByDisplayName: fixture.daniel.displayName,
              outputType: "conversation_reply",
              sources: [
                expect.objectContaining({
                  sourceId: `message:${triggerId}:v${triggerMessage.version}`,
                  sourceVersion: triggerMessage.version,
                  sourceUserId: fixture.daniel.id,
                  sourceDisplayName: fixture.daniel.displayName,
                  authority: "shared_human_message",
                  text: triggerText,
                  usedInResponse: false,
                }),
              ],
              uncertainties: [],
              proposedSummary: null,
              moduleOffer: null,
            }),
          }),
        );
      }
      return {
        acquired,
        afterPublishAttempt,
        attemptCountAfterReplay: attemptCountAfterReplay.rows,
        attemptService,
        expectedNativeBinding,
        fetch,
        firstDispatch,
        fixture,
        fixtureNamespace,
        danielMessageId,
        danielText,
        mayaMessageId,
        mayaText,
        outputMessageId,
        appendedMayaMessageId,
        appendedMayaText,
        publicationPort,
        publicationReceipts: publicationReceipts.rows,
        publishInput,
        readReservationSnapshot,
        receipt,
        registered,
        reservationAfterFirstTerminal,
        roomService,
        savedEvents: savedEvents.rows,
        suffix,
        legacyPublication,
        triggerId,
        triggerText,
        replyText,
      };
    };
    return Object.freeze({ ...preparedFixture, completePublication });
  }

  type PreparedSharedReplyFixture = Awaited<
    ReturnType<typeof createPreparedSharedReplyFixture>
  >;

  async function expectNativeTerminalAndAttemptCountUnchanged(
    prepared: PreparedSharedReplyFixture,
  ) {
    const attempt = await prepared.attemptService.read({
      operationId: prepared.acquired.turn.operationId,
      nodeId: prepared.registered.receipt.firstNode.nodeId,
    });
    expect(attempt.status).toBe("found");
    if (attempt.status !== "found") {
      throw new Error(`Expected native attempt, got ${attempt.status}.`);
    }
    expect(attempt.receipt.firstTerminal).toEqual(
      prepared.beforePublishAttempt.receipt.firstTerminal,
    );
    const attemptCount = await connection!.pool.query<{ count: string }>(
      `select count(*)::text as count
         from provider_exposure_attempts
        where fixture_namespace = $1 and graph_id = $2::uuid`,
      [prepared.fixtureNamespace, prepared.registered.receipt.graphId],
    );
    expect(attemptCount.rows).toEqual(
      prepared.attemptCountAfterProviderHandling,
    );
  }

  async function createPublishedSharedReplyFixture(
    options: Readonly<{
      initialCharterMode?: "mention" | "guide";
      initialLegacyConversation?: boolean;
    }> = {},
  ) {
    const prepared = await createPreparedSharedReplyFixture(options);
    return prepared.completePublication();
  }

  async function readPublicationEffectCounts(input: {
    fixtureNamespace: string;
    caseId: string;
    roomId: string;
    operationId: string;
    attemptId: string;
  }) {
    if (!connection) {
      throw new Error("Database connection is not initialized.");
    }
    const [receipts, facilitatorMessages, savedEvents, bindings] =
      await Promise.all([
        connection.pool.query<{ count: string }>(
          `select count(*)::text as count
             from shared_runtime_publications
            where fixture_namespace = $1 and operation_id = $2::uuid`,
          [input.fixtureNamespace, input.operationId],
        ),
        connection.pool.query<{ count: string }>(
          `select count(*)::text as count
             from room_messages
            where fixture_namespace = $1 and room_id = $2::uuid
              and author_type = 'shared_facilitator'`,
          [input.fixtureNamespace, input.roomId],
        ),
        connection.pool.query<{ count: string }>(
          `select count(*)::text as count
             from room_domain_events as event
             join room_messages as message
               on message.fixture_namespace = event.fixture_namespace
              and message.id = event.message_id
            where event.fixture_namespace = $1 and event.case_id = $2::uuid
              and event.event_type = 'room_message.saved'
              and message.author_type = 'shared_facilitator'`,
          [input.fixtureNamespace, input.caseId],
        ),
        connection.pool.query<{ count: string }>(
          `select count(*)::text as count
             from provider_runtime_publication_bindings
            where fixture_namespace = $1 and attempt_id = $2::uuid`,
          [input.fixtureNamespace, input.attemptId],
        ),
      ]);
    return {
      receipts: receipts.rows,
      facilitatorMessages: facilitatorMessages.rows,
      savedEvents: savedEvents.rows,
      bindings: bindings.rows,
    };
  }

  async function captureRuntimeQueries<T>(
    action: (database: EmorapyDatabase) => Promise<T>,
    failWhen?: (query: CapturedRuntimeQuery) => boolean,
  ) {
    if (!connection) throw new Error("Database connection is not initialized.");

    const queries: CapturedRuntimeQuery[] = [];
    let injectedFailures = 0;
    const database = drizzle(connection.pool, {
      schema,
      logger: {
        logQuery(statement, parameters) {
          const query = Object.freeze({
            statement,
            parameters: [...parameters],
          });
          queries.push(query);
          if (failWhen?.(query)) {
            injectedFailures += 1;
            throw Object.assign(
              new Error("Synthetic Shared publication metadata read fault."),
              { code: "ECR_SHARED_PUBLICATION_METADATA_READ_FAULT" },
            );
          }
        },
      },
    });
    const value = await action(database);
    return {
      value,
      queries,
      injectedFailures: () => injectedFailures,
    } as const;
  }

  type PublishedSharedReply = Awaited<
    ReturnType<typeof createPublishedSharedReplyFixture>
  >;

  async function prepareNextSharedContextClaim(
    published: PublishedSharedReply,
    options: Readonly<{
      actor?: "maya" | "daniel";
      requestLabel?: string;
      requestText?: string;
      roomService?: PublishedSharedReply["roomService"];
      loadCaseMemory?: boolean;
      loadCaseBrief?: boolean;
    }> = {},
  ) {
    const activeConnection = connection;
    if (!activeConnection) {
      throw new Error("Database connection is not initialized.");
    }
    const actor = options.actor ?? "maya";
    const participant =
      actor === "maya" ? published.fixture.maya : published.fixture.daniel;
    const roomService = options.roomService ?? published.roomService;
    const requestLabel = options.requestLabel ?? "next-mention";
    const roomBeforeNextMention = await roomService.getRoom(
      participant.id,
      published.fixture.caseId,
    );
    const triggerId = randomUUID();
    const triggerText =
      options.requestText ??
      `@Emorapy, continue using the full Room history ${published.suffix}.`;
    const nextMention = await roomService.sendMessage(
      participant.id,
      published.fixture.caseId,
      {
        text: triggerText,
        clientMessageId: triggerId,
        expectedRoomVersion: roomBeforeNextMention.roomVersion,
        facilitatorRequested: true,
        requestKind: "direct_conversation",
        idempotencyKey: `shared-publication-${published.suffix}-${requestLabel}`,
      },
    );
    expect(nextMention.receipt.idempotencyStatus).toBe("created");

    const nextIntentResult = await activeConnection.pool.query<{
      operation_id: string;
      room_id: string;
    }>(
      `select operation.operation_id::text as operation_id,
              operation.room_id::text as room_id
         from shared_runtime_operations as operation
        where operation.fixture_namespace = $1
          and operation.case_id = $2::uuid
          and operation.source_message_id = $3::uuid`,
      [published.fixtureNamespace, published.fixture.caseId, triggerId],
    );
    expect(nextIntentResult.rows).toHaveLength(1);
    const nextIntent = nextIntentResult.rows[0];
    if (!nextIntent) {
      throw new Error("Expected Maya's real Shared Direct Mention intent.");
    }

    const executionStore = createSharedRuntimeExecutionStore({
      database: activeConnection.database,
      fixtureNamespace: published.fixtureNamespace,
      leaseDurationMs: 60_000,
    });
    const workerId =
      requestLabel === "next-mention"
        ? `shared-publication-next-worker-${published.suffix}`
        : `shared-publication-${requestLabel}-worker-${published.suffix}`;
    const acquired = await executionStore.acquire({
      principalId: participant.id,
      roomId: nextIntent.room_id,
      operationId: nextIntent.operation_id,
      workerId,
    });
    expect(acquired.status).toBe("acquired");
    if (acquired.status !== "acquired") {
      throw new Error(`Expected ${actor}'s native C1, got ${acquired.status}.`);
    }

    const load = (database: EmorapyDatabase = activeConnection.database) =>
      createSharedRuntimeContextPort({
        database,
        fixtureNamespace: published.fixtureNamespace,
        sourceContentReadBatchSize: 4,
        ...(options.loadCaseMemory
          ? {
              sharedCaseMemoryProjection:
                "case_approved_perspectives_v1" as const,
            }
          : {}),
        ...(options.loadCaseBrief ? { loadCaseBrief: true as const } : {}),
      }).load({
        principalId: participant.id,
        turn: acquired.turn,
        scopeId: `shared-publication-${requestLabel}-scope-${published.suffix}`,
      });
    return Object.freeze({
      acquired,
      actorId: participant.id,
      executionStore,
      load,
      operationId: nextIntent.operation_id,
      roomId: nextIntent.room_id,
      triggerId,
      triggerText,
      workerId,
    });
  }

  async function readRoomMessageSequence(
    published: PublishedSharedReply,
    messageId: string,
  ) {
    const result = await connection!.pool.query<{ sequence: string }>(
      `select message_sequence::text as sequence
         from room_messages
        where fixture_namespace = $1 and case_id = $2::uuid
          and room_id = $3::uuid and id = $4::uuid`,
      [
        published.fixtureNamespace,
        published.fixture.caseId,
        published.acquired.turn.threadId,
        messageId,
      ],
    );
    expect(result.rows).toHaveLength(1);
    const row = result.rows[0];
    if (!row) throw new Error("Expected the persisted Room message sequence.");
    return row.sequence;
  }

  async function prepareSharedPrefix(
    fixtureNamespace: string,
    principalId: string,
    turn: TurnIdentity,
    throughSeq: string,
  ) {
    if (!connection) {
      throw new Error("Database connection is not initialized.");
    }
    const checkpointStore = createSharedRuntimeCheckpointStore({
      database: connection.database,
      fixtureNamespace,
    });
    const result = await checkpointStore.prepareGenerated({
      principalId,
      turn,
      throughSeq,
    });
    expect(result.status).toBe("prepared");
    if (result.status !== "prepared") {
      throw new Error(
        `Expected a real Shared prefix proposal, got ${result.status}.`,
      );
    }
    return result.proposal;
  }

  it("publishes and replays a Shared native reply for both Room participants", async () => {
    const published = await createPublishedSharedReplyFixture();
    const usage = await connection!.database.transaction(
      (transaction) =>
        readConversationRuntimeProductUsageUsing(transaction, {
          fixtureNamespace: published.fixtureNamespace,
          operationId: published.acquired.turn.operationId,
          nodeId: published.registered.receipt.firstNode.nodeId,
        }),
      { isolationLevel: "repeatable read", accessMode: "read only" },
    );
    expect(usage.status).toBe("verified");
    if (usage.status !== "verified") {
      throw new Error(
        `Expected verified Shared product usage, got ${usage.status}.`,
      );
    }
    expect(usage).toMatchObject({
      operationId: published.acquired.turn.operationId,
      nodeId: published.registered.receipt.firstNode.nodeId,
      attemptId: published.firstDispatch.receipt.admission.attemptId,
      purpose: "reply",
      publication: {
        kind: "shared_reply",
        receiptId: published.receipt.receiptId,
        resultEventDigest:
          published.afterPublishAttempt.receipt.firstTerminal?.eventDigest,
        publishedAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T.*Z$/),
      },
    });
    expect(usage.usage).toEqual([
      expect.objectContaining({
        status: "observed",
        sourceEvent: expect.objectContaining({
          fixtureNamespace: published.fixtureNamespace,
          operationId: published.acquired.turn.operationId,
          nodeId: published.registered.receipt.firstNode.nodeId,
          attemptId: published.firstDispatch.receipt.admission.attemptId,
        }),
        purpose: "reply",
        usage: expect.objectContaining({
          inputTokens: null,
          outputTokens: null,
        }),
      }),
    ]);
    expect(usage).not.toHaveProperty("text");
    expect(usage).not.toHaveProperty("prompt");

    const wrongNamespace = await connection!.database.transaction(
      (transaction) =>
        readConversationRuntimeProductUsageUsing(transaction, {
          fixtureNamespace: `${published.fixtureNamespace}-wrong`,
          operationId: published.acquired.turn.operationId,
          nodeId: published.registered.receipt.firstNode.nodeId,
        }),
      { isolationLevel: "repeatable read", accessMode: "read only" },
    );
    expect(wrongNamespace).toEqual({ status: "not_found" });
  }, 120_000);

  it("authorizes and publishes a v3 Shared reply with the captured CaseBrief", async () => {
    const prepared = await createPreparedSharedReplyFixture({
      caseBrief: true,
    });
    const published = await prepared.completePublication();

    expect(prepared.acquired.turn.runtimeRevision).toBe(
      "ecr_shared_runtime_v3",
    );
    expect(prepared.fetch).toHaveBeenCalledTimes(1);

    const body = prepared.fetch.mock.calls[0]?.[1]?.body;
    expect(typeof body).toBe("string");
    if (typeof body !== "string") {
      throw new Error("Expected the exact synthetic Responses request body.");
    }
    const request = JSON.parse(body) as Record<string, unknown>;
    const requestItems = request.input;
    if (!Array.isArray(requestItems)) {
      throw new Error("Expected Responses input items.");
    }
    const firstRequestItem = requestItems[0];
    if (
      !isRecord(firstRequestItem) ||
      typeof firstRequestItem.content !== "string"
    ) {
      throw new Error("Expected the runtime context message in the request.");
    }
    const runtimeContext = JSON.parse(firstRequestItem.content) as Record<
      string,
      unknown
    >;
    expect(runtimeContext).toMatchObject({
      kind: "runtime_context",
      schemaVersion: "runtime_context/2",
    });
    if (
      !isRecord(runtimeContext.blocks) ||
      !isRecord(runtimeContext.blocks.caseBrief)
    ) {
      throw new Error("Expected the captured CaseBrief in runtime_context/2.");
    }
    const projectedBrief = runtimeContext.blocks.caseBrief;
    const participants = [...prepared.acquired.turn.participants].sort();
    const speakerFor = (userId: string) =>
      userId === participants[0] ? "participant_a" : "participant_b";
    expect(projectedBrief).toMatchObject({
      revision: "1",
      issues: [
        {
          summary: "They are aligning the next steps for their shared plan.",
          status: "open",
          perspectives: expect.arrayContaining([
            {
              speakerId: speakerFor(prepared.fixture.maya.id),
              text: "Maya wants the plan to preserve the steps she already tried.",
              sourceRefs: [
                expect.objectContaining({ sourceId: expect.any(String) }),
              ],
            },
            {
              speakerId: speakerFor(prepared.fixture.daniel.id),
              text: "Daniel wants the shared plan to focus on the next workable step.",
              sourceRefs: [
                expect.objectContaining({ sourceId: expect.any(String) }),
              ],
            },
          ]),
        },
      ],
    });
    expect(published.receipt.operationId).toBe(
      prepared.acquired.turn.operationId,
    );
    expect(published.receipt.outputMessageId).toBeTruthy();
  }, 120_000);

  it("authorizes and publishes a v3 Shared reply with an explicitly empty CaseBrief capture", async () => {
    const prepared = await createPreparedSharedReplyFixture({
      caseBriefEmpty: true,
    });
    const published = await prepared.completePublication();

    expect(prepared.acquired.turn.runtimeRevision).toBe(
      "ecr_shared_runtime_v3",
    );
    expect(published.receipt.runtimeRevision).toBe("ecr_shared_runtime_v3");
    expect(prepared.fetch).toHaveBeenCalledTimes(1);
    const body = prepared.fetch.mock.calls[0]?.[1]?.body;
    expect(typeof body).toBe("string");
    if (typeof body !== "string") {
      throw new Error("Expected the exact synthetic Responses request body.");
    }
    const request = JSON.parse(body) as Record<string, unknown>;
    const requestItems = request.input;
    if (!Array.isArray(requestItems)) {
      throw new Error("Expected Responses input items.");
    }
    const firstRequestItem = requestItems[0];
    if (
      !isRecord(firstRequestItem) ||
      typeof firstRequestItem.content !== "string"
    ) {
      throw new Error("Expected the runtime context message in the request.");
    }
    const runtimeContext = JSON.parse(firstRequestItem.content) as Record<
      string,
      unknown
    >;
    if (!isRecord(runtimeContext.blocks)) {
      throw new Error("Expected runtime context blocks.");
    }
    expect(runtimeContext.blocks.caseBrief).toBeNull();
  }, 120_000);

  it("denies a v3 Shared dispatch whose preview omits the captured CaseBrief", async () => {
    await expect(
      createPreparedSharedReplyFixture({
        caseBrief: true,
        caseBriefPreviewMismatch: true,
      }),
    ).rejects.toThrow(
      "Expected the v3 CaseBrief mismatch to stop before provider dispatch.",
    );
  }, 120_000);

  it("denies a v3 Shared dispatch after the captured CaseBrief revision changes", async () => {
    await expect(
      createPreparedSharedReplyFixture({
        caseBrief: true,
        caseBriefCaptureStale: true,
      }),
    ).rejects.toThrow(
      "Expected the stale v3 CaseBrief capture to stop before provider dispatch.",
    );
  }, 120_000);

  it("denies a v4 Shared dispatch when the preview changes approved Memory text", async () => {
    const matcherSpy = vi.spyOn(
      conversationWireModule,
      "sharedCaseBriefRuntimeContextMatchesSnapshot",
    );
    try {
      await expect(
        createPreparedSharedReplyFixture({
          approvedCaseMemory: true,
          caseBrief: true,
          caseMemoryPreviewMismatch: true,
        }),
      ).rejects.toThrow(
        "Expected the v4 Case Memory mismatch to stop before provider dispatch.",
      );
      expect(matcherSpy).toHaveBeenCalledTimes(1);
      const matcherInput = matcherSpy.mock.calls[0]?.[0];
      expect(matcherInput?.snapshot.blocks.caseBrief).not.toBeNull();
      expect(matcherInput?.scope.sharedCaseMemory).toHaveLength(1);
      expect(matcherSpy.mock.results.map(({ value }) => value)).toEqual([
        false,
      ]);
    } finally {
      matcherSpy.mockRestore();
    }
  }, 120_000);

  it("authorizes CaseBrief maintenance only after the exact Shared reply is published", async () => {
    const prepared = await createPreparedSharedReplyFixture();
    const baseInput = {
      fixtureNamespace: prepared.fixtureNamespace,
      principalId: prepared.fixture.daniel.id,
      threadId: prepared.acquired.turn.threadId,
      operationId: prepared.acquired.turn.operationId,
      publicationReceiptId: randomUUID(),
      attemptId: prepared.firstDispatch.receipt.admission.attemptId,
      runtimeRevision: prepared.acquired.turn.runtimeRevision,
      policyRevision: prepared.acquired.turn.policyRevision,
      expectedBriefRevision: "0",
    };
    const beforePublication = await connection!.database.transaction(
      (transaction) =>
        readPublishedSharedCaseBriefAuthorityUsing(transaction, baseInput),
    );
    expect(beforePublication).toEqual({ status: "not_ready" });

    const published = await prepared.completePublication();
    const humanSourceRefs = published.receipt.dependencies.filter(
      (ref) => ref.author.kind === "human",
    );
    const input = {
      ...baseInput,
      publicationReceiptId: published.receipt.receiptId,
    };
    const result = await connection!.database.transaction((transaction) =>
      readPublishedSharedCaseBriefAuthorityUsing(transaction, input),
    );
    expect(result.status).toBe("available");
    if (result.status !== "available") {
      throw new Error(
        `Expected published maintenance authority, got ${result.status}.`,
      );
    }
    expect(result).toEqual({
      status: "available",
      operationId: published.receipt.operationId,
      publicationReceiptId: published.receipt.receiptId,
      attemptId: published.receipt.attemptId,
      principalId: published.receipt.actorId,
      threadId: published.receipt.threadId,
      caseId: published.receipt.caseId,
      relationshipId: published.receipt.relationshipId,
      participantUserIds: published.receipt.participantUserIds,
      runtimeRevision: published.receipt.runtimeRevision,
      policyRevision: published.receipt.policyRevision,
      epoch: published.receipt.epoch,
      historyStartSequence: published.receipt.historyStartSequence,
      readThroughSeq: published.receipt.readThroughSeq,
      briefRevision: "0",
      sourceRefs: humanSourceRefs,
      originalSourceHashBindings: humanSourceRefs.map((ref) => ({
        ref,
        contentHash: published.receipt.dependencyContentHashes[ref.sourceId],
      })),
      scope: expect.objectContaining({
        schemaVersion: "scope/1",
        scopeId: published.receipt.receiptId,
        threadId: published.receipt.threadId,
        epoch: published.receipt.epoch,
        audience: [...published.receipt.participantUserIds].sort(),
        relationshipId: published.receipt.relationshipId,
        purpose: "case_maintenance",
        authorityRevisions: {
          membership: expect.stringMatching(/^(0|[1-9][0-9]*)$/),
          eligibility: expect.stringMatching(/^(0|[1-9][0-9]*)$/),
          profilePolicies: [],
        },
        profileProjections: [],
        result: "allowed",
        dependencyRefs: humanSourceRefs,
        scopeDigest: expect.stringMatching(/^[a-f0-9]{64}$/),
      }),
    });

    const scopeBeforeRoomMessage = "scope" in result ? result.scope : undefined;
    const currentRoom = await prepared.roomService.getRoom(
      prepared.fixture.maya.id,
      prepared.fixture.caseId,
    );
    await prepared.roomService.sendMessage(
      prepared.fixture.maya.id,
      prepared.fixture.caseId,
      {
        text: `Unrelated later Room message ${prepared.suffix}.`,
        clientMessageId: randomUUID(),
        expectedRoomVersion: currentRoom.roomVersion,
        idempotencyKey: `shared-publication-${prepared.suffix}-scope-stability`,
      },
    );
    const afterUnrelatedRoomMessage = await connection!.database.transaction(
      (transaction) =>
        readPublishedSharedCaseBriefAuthorityUsing(transaction, input),
    );
    expect(afterUnrelatedRoomMessage.status).toBe("available");
    const scopeAfterRoomMessage =
      "scope" in afterUnrelatedRoomMessage
        ? afterUnrelatedRoomMessage.scope
        : undefined;
    expect(scopeAfterRoomMessage).toEqual(scopeBeforeRoomMessage);

    const roomBeforeGuide = await prepared.roomService.getRoom(
      prepared.fixture.maya.id,
      prepared.fixture.caseId,
    );
    const guideProposal = await prepared.roomService.proposeCharter(
      prepared.fixture.maya.id,
      prepared.fixture.caseId,
      {
        mode: "guide",
        triggerIds: ["clarify_fact_perspective_boundary"],
        expectedRoomVersion: roomBeforeGuide.roomVersion,
        expectedEffectiveCharterVersion: roomBeforeGuide.charter.version,
        expectedPendingCharterVersion:
          roomBeforeGuide.pendingCharter?.version ?? null,
        idempotencyKey: `shared-publication-${prepared.suffix}-scope-guide-proposal`,
      },
    );
    const guideVersion = guideProposal.room.pendingCharter?.version;
    if (guideVersion === undefined || guideVersion === null) {
      throw new Error("Expected the real pending Guide charter.");
    }
    const guideApproval = await prepared.roomService.decideCharter(
      prepared.fixture.daniel.id,
      prepared.fixture.caseId,
      guideVersion,
      {
        decision: "approve",
        expectedRoomVersion: guideProposal.room.roomVersion,
        expectedEffectiveCharterVersion: roomBeforeGuide.charter.version,
        expectedPendingCharterVersion: guideVersion,
        idempotencyKey: `shared-publication-${prepared.suffix}-scope-guide-approval`,
      },
    );
    expect(guideApproval.room.charter.mode).toBe("guide");
    const afterGuideCharter = await connection!.database.transaction(
      (transaction) =>
        readPublishedSharedCaseBriefAuthorityUsing(transaction, input),
    );
    expect(afterGuideCharter.status).toBe("available");
    const scopeAfterGuideCharter =
      "scope" in afterGuideCharter ? afterGuideCharter.scope : undefined;
    expect(scopeAfterGuideCharter).not.toEqual(scopeBeforeRoomMessage);
    expect(scopeAfterGuideCharter).toEqual(
      expect.objectContaining({
        scopeId: published.receipt.receiptId,
        threadId: published.receipt.threadId,
        relationshipId: published.receipt.relationshipId,
        purpose: "case_maintenance",
        authorityRevisions: {
          membership: expect.any(String),
          eligibility: guideApproval.room.charter.version.toString(),
          profilePolicies: [],
        },
        dependencyRefs: published.receipt.dependencies.filter(
          (ref) => ref.author.kind === "human",
        ),
        scopeDigest: expect.stringMatching(/^[a-f0-9]{64}$/),
      }),
    );

    const wrongReceipt = await connection!.database.transaction((transaction) =>
      readPublishedSharedCaseBriefAuthorityUsing(transaction, {
        ...input,
        publicationReceiptId: randomUUID(),
      }),
    );
    expect(wrongReceipt).toEqual({ status: "authority_changed" });
    const staleRevision = await connection!.database.transaction(
      (transaction) =>
        readPublishedSharedCaseBriefAuthorityUsing(transaction, {
          ...input,
          expectedBriefRevision: "1",
        }),
    );
    expect(staleRevision).toEqual({ status: "stale" });
  }, 120_000);

  it("rechecks published history before continuing CaseBrief maintenance", async () => {
    const prepared = await createPreparedSharedReplyFixture();
    const published = await prepared.completePublication();
    const input = {
      fixtureNamespace: prepared.fixtureNamespace,
      principalId: prepared.fixture.daniel.id,
      threadId: prepared.acquired.turn.threadId,
      operationId: prepared.acquired.turn.operationId,
      publicationReceiptId: published.receipt.receiptId,
      attemptId: prepared.firstDispatch.receipt.admission.attemptId,
      runtimeRevision: prepared.acquired.turn.runtimeRevision,
      policyRevision: prepared.acquired.turn.policyRevision,
      expectedBriefRevision: "0",
    };

    let wrongActorContinuationCalls = 0;
    const wrongActorResult = await connection!.database.transaction(
      (transaction) =>
        withPublishedSharedCaseBriefMaintenanceUsing(
          transaction,
          { ...input, principalId: prepared.fixture.maya.id },
          async () => {
            wrongActorContinuationCalls += 1;
            return { continued: true };
          },
        ),
    );
    expect(wrongActorResult).toEqual({ status: "not_ready" });
    expect(wrongActorContinuationCalls).toBe(0);

    const roomBeforeListen = await prepared.roomService.getRoom(
      prepared.fixture.maya.id,
      prepared.fixture.caseId,
    );
    const listen = await prepared.roomService.proposeCharter(
      prepared.fixture.maya.id,
      prepared.fixture.caseId,
      {
        mode: "listen",
        triggerIds: [],
        expectedRoomVersion: roomBeforeListen.roomVersion,
        expectedEffectiveCharterVersion: roomBeforeListen.charter.version,
        expectedPendingCharterVersion: null,
        idempotencyKey: `shared-publication-${prepared.suffix}-maintenance-listen`,
      },
    );
    expect(listen.room.charter.mode).toBe("listen");

    let continuationCalls = 0;
    let freshStatus: string | null = null;
    const continued = await connection!.database.transaction((transaction) =>
      withPublishedSharedCaseBriefMaintenanceUsing(
        transaction,
        input,
        async ({ publication, readFreshAuthority }) => {
          continuationCalls += 1;
          expect(publication.receipt.receiptId).toBe(
            published.receipt.receiptId,
          );
          freshStatus = (await readFreshAuthority()).status;
          return { continued: true };
        },
      ),
    );
    expect(continued).toEqual({ continued: true });
    expect(continuationCalls).toBe(1);
    expect(freshStatus).toBe("authority_changed");
  }, 120_000);

  it("persists a published CaseBrief change once across concurrent retried requests", async () => {
    const prepared = await createPreparedSharedReplyFixture();
    const { receipt } = await prepared.completePublication();
    const database = connection!.database;
    const store = createSharedRuntimeCaseBriefStore({
      database,
      fixtureNamespace: prepared.fixtureNamespace,
    });
    const origin = {
      principalId: receipt.actorId,
      threadId: receipt.threadId,
      operationId: receipt.operationId,
      publicationReceiptId: receipt.receiptId,
      attemptId: receipt.attemptId,
      runtimeRevision: receipt.runtimeRevision,
      policyRevision: receipt.policyRevision,
      expectedBriefRevision: "0",
    };
    const authority = await database.transaction((transaction) =>
      readPublishedSharedCaseBriefAuthorityUsing(transaction, {
        ...origin,
        fixtureNamespace: prepared.fixtureNamespace,
      }),
    );
    if (authority.status !== "available") {
      throw new Error(`Expected CaseBrief authority, got ${authority.status}.`);
    }
    const ref = receipt.trigger;
    const issueId = randomUUID();
    const request = {
      ...origin,
      delta: {
        baseRevision: "0",
        epoch: receipt.epoch,
        throughSeq: ref.seq,
        scopeDigest: authority.scope.scopeDigest,
        sourceRefs: [ref],
        changes: [
          {
            op: "upsert_issue",
            targetId: issueId,
            value: {
              id: issueId,
              summary: "Fictional issue supported by the Shared Room message.",
              status: "open",
              perspectives: [],
              hypotheses: [],
              sourceRefs: [ref],
              supersedes: [],
            },
          },
        ],
      },
    };
    const results = await Promise.all([
      store.applyPublishedDelta(request),
      store.applyPublishedDelta(request),
    ]);
    expect(results).toEqual(
      expect.arrayContaining([
        { status: "applied", revision: "1" },
        { status: "replayed", outcome: "applied", revision: "1" },
      ]),
    );

    const changed = structuredClone(request);
    changed.delta.changes[0]!.value.summary =
      "Different request for the same reply.";
    expect(await store.applyPublishedDelta(changed)).toEqual({
      status: "conflict",
    });
    expect(
      await store.applyPublishedDelta({
        ...request,
        expectedBriefRevision: "1",
        delta: { ...request.delta, baseRevision: "1" },
      }),
    ).toEqual({ status: "conflict" });
    const rows = await database
      .select({
        outcome: schema.sharedRuntimeCaseBriefMaintenanceReceipts.outcome,
        revision:
          schema.sharedRuntimeCaseBriefMaintenanceReceipts.resultingRevision,
      })
      .from(schema.sharedRuntimeCaseBriefMaintenanceReceipts)
      .where(
        and(
          eq(
            schema.sharedRuntimeCaseBriefMaintenanceReceipts.fixtureNamespace,
            prepared.fixtureNamespace,
          ),
          eq(
            schema.sharedRuntimeCaseBriefMaintenanceReceipts.operationId,
            receipt.operationId,
          ),
        ),
      );
    expect(rows).toEqual([{ outcome: "applied", revision: 1n }]);
  }, 120_000);

  it("publishes a v2 reply only with its captured approved Case Memory", async () => {
    const prepared = await createPreparedSharedReplyFixture({
      approvedCaseMemory: true,
    });
    const capture = prepared.caseMemoryCapture;
    if (!capture || !prepared.sharedMemoryService) {
      throw new Error("Expected the real approved Case Memory capture.");
    }
    expect(prepared.acquired.turn.runtimeRevision).toBe(
      "ecr_shared_runtime_v2",
    );

    expect(prepared.beforePublishAttempt.receipt.firstTerminal).not.toBeNull();
    expect(prepared.beforePublishAttempt.nativeState).toMatchObject({
      providerOutcome: "runtime_known",
      validationOutcome: "validated",
      publicationOutcome: "withheld",
    });

    const storedDependencies = await connection!.pool.query<{
      state: string;
      shared_case_memory_dependencies: unknown;
    }>(
      `select state::text as state, shared_case_memory_dependencies
         from shared_runtime_operations
        where fixture_namespace = $1 and operation_id = $2::uuid`,
      [prepared.fixtureNamespace, prepared.acquired.turn.operationId],
    );
    const expectedDependencies = [
      {
        itemId: capture.itemId,
        itemVersion: capture.itemVersion,
        approvalReceiptId: capture.approvalReceiptId,
        contentHash: capture.contentHash,
      },
    ];
    expect(storedDependencies.rows).toEqual([
      {
        state: "effect_pending",
        shared_case_memory_dependencies: expectedDependencies,
      },
    ]);

    const publicationQuery = {
      fixtureNamespace: prepared.fixtureNamespace,
      caseId: prepared.fixture.caseId,
      roomId: prepared.acquired.turn.threadId,
      operationId: prepared.acquired.turn.operationId,
      attemptId: prepared.firstDispatch.receipt.admission.attemptId,
    };
    const effectsBeforeMismatch =
      await readPublicationEffectCounts(publicationQuery);
    expect(effectsBeforeMismatch).toEqual({
      receipts: [{ count: "0" }],
      facilitatorMessages: [{ count: "0" }],
      savedEvents: [{ count: "0" }],
      bindings: [{ count: "0" }],
    });
    const reservationBeforeMismatch = await prepared.readReservationSnapshot();

    const mismatchedCapture = await prepared.publicationPort.publish({
      ...prepared.publishInput,
      scope: {
        ...prepared.publishInput.scope,
        sharedCaseMemory: [],
      },
      snapshot: {
        ...prepared.publishInput.snapshot,
        blocks: {
          ...prepared.publishInput.snapshot.blocks,
          sharedCaseMemory: [],
        },
      },
    });
    expect(mismatchedCapture.status).toBe("denied");
    expect(prepared.fetch).toHaveBeenCalledTimes(1);
    expect(await prepared.readReservationSnapshot()).toEqual(
      reservationBeforeMismatch,
    );
    await expectNativeTerminalAndAttemptCountUnchanged(prepared);
    expect(await readPublicationEffectCounts(publicationQuery)).toEqual(
      effectsBeforeMismatch,
    );
    expect(
      (
        await connection!.pool.query<{ state: string }>(
          `select state::text as state
             from shared_runtime_operations
            where fixture_namespace = $1 and operation_id = $2::uuid`,
          [prepared.fixtureNamespace, prepared.acquired.turn.operationId],
        )
      ).rows,
    ).toEqual([{ state: "effect_pending" }]);

    const validCaptureReconciliation = await createSharedRuntimeExecutionStore({
      database: connection!.database,
      fixtureNamespace: prepared.fixtureNamespace,
      leaseDurationMs: 60_000,
    }).reconcileOperation({
      actorId: prepared.fixture.daniel.id,
      threadId: prepared.acquired.turn.threadId,
      operationId: prepared.acquired.turn.operationId,
    });
    expect(validCaptureReconciliation).toEqual({ status: "not_ready" });
    expect(await readPublicationEffectCounts(publicationQuery)).toEqual(
      effectsBeforeMismatch,
    );

    await prepared.completePublication();
    expect(await readPublicationEffectCounts(publicationQuery)).toMatchObject({
      receipts: [{ count: "1" }],
      facilitatorMessages: [{ count: "1" }],
      savedEvents: [{ count: "1" }],
      bindings: [{ count: "1" }],
    });
    const dependenciesAfterReplay = await connection!.pool.query<{
      state: string;
      shared_case_memory_dependencies: unknown;
    }>(
      `select state::text as state, shared_case_memory_dependencies
         from shared_runtime_operations
        where fixture_namespace = $1 and operation_id = $2::uuid`,
      [prepared.fixtureNamespace, prepared.acquired.turn.operationId],
    );
    expect(dependenciesAfterReplay.rows).toEqual([
      {
        state: "completed",
        shared_case_memory_dependencies: expectedDependencies,
      },
    ]);
  }, 120_000);

  const caseMemoryWithdrawalRuntimeVariants = [
    ["v2", { runtimeRevision: "ecr_shared_runtime_v2", caseBrief: false }],
    ["v4", { runtimeRevision: "ecr_shared_runtime_v4", caseBrief: true }],
  ] as const;

  it.each(caseMemoryWithdrawalRuntimeVariants)(
    "blocks %s publication after the captured Case Memory is withdrawn",
    async (_runtimeLabel, { runtimeRevision, caseBrief }) => {
      const prepared = await createPreparedSharedReplyFixture({
        approvedCaseMemory: true,
        caseBrief,
      });
      expect(prepared.acquired.turn.runtimeRevision).toBe(runtimeRevision);
      const capture = prepared.caseMemoryCapture;
      const memory = prepared.sharedMemoryService;
      if (!capture || !memory) {
        throw new Error("Expected the real approved Case Memory capture.");
      }
      const publicationQuery = {
        fixtureNamespace: prepared.fixtureNamespace,
        caseId: prepared.fixture.caseId,
        roomId: prepared.acquired.turn.threadId,
        operationId: prepared.acquired.turn.operationId,
        attemptId: prepared.firstDispatch.receipt.admission.attemptId,
      };
      const effectsBeforeWithdrawal =
        await readPublicationEffectCounts(publicationQuery);
      expect(effectsBeforeWithdrawal).toEqual({
        receipts: [{ count: "0" }],
        facilitatorMessages: [{ count: "0" }],
        savedEvents: [{ count: "0" }],
        bindings: [{ count: "0" }],
      });
      const reservationBeforeWithdrawal =
        await prepared.readReservationSnapshot();

      await memory.withdrawItem(
        prepared.fixture.maya.id,
        prepared.fixture.caseId,
        capture.itemId,
        {
          expectedItemVersion: capture.itemVersion,
          idempotencyKey: `shared-publication-${prepared.suffix}-memory-withdraw`,
        },
      );
      const withdrawnItem = await connection!.pool.query<{
        current_status: string;
      }>(
        `select current_status::text as current_status
         from shared_memory_items
        where fixture_namespace = $1 and id = $2::uuid`,
        [prepared.fixtureNamespace, capture.itemId],
      );
      expect(withdrawnItem.rows).toEqual([{ current_status: "withdrawn" }]);

      const result = await prepared.publicationPort.publish(
        prepared.publishInput,
      );
      expect(result).toEqual({ status: "authority_changed" });
      expect(prepared.fetch).toHaveBeenCalledTimes(1);
      expect(await prepared.readReservationSnapshot()).toEqual(
        reservationBeforeWithdrawal,
      );
      await expectNativeTerminalAndAttemptCountUnchanged(prepared);
      expect(await readPublicationEffectCounts(publicationQuery)).toEqual(
        effectsBeforeWithdrawal,
      );
      const operation = await connection!.pool.query<{
        state: string;
        fence: string;
        shared_case_memory_dependencies: unknown;
      }>(
        `select state::text as state, fence::text as fence,
              shared_case_memory_dependencies
         from shared_runtime_operations
        where fixture_namespace = $1 and operation_id = $2::uuid`,
        [prepared.fixtureNamespace, prepared.acquired.turn.operationId],
      );
      expect(operation.rows).toEqual([
        {
          state: "effect_pending",
          fence: prepared.acquired.turn.authority.fence,
          shared_case_memory_dependencies: [
            {
              itemId: capture.itemId,
              itemVersion: capture.itemVersion,
              approvalReceiptId: capture.approvalReceiptId,
              contentHash: capture.contentHash,
            },
          ],
        },
      ]);

      const roomHeadBeforeReconcile = await connection!.pool.query<{
        fence: string;
      }>(
        `select fence::text as fence
         from shared_runtime_room_heads
        where fixture_namespace = $1 and case_id = $2::uuid
          and room_id = $3::uuid`,
        [
          prepared.fixtureNamespace,
          prepared.fixture.caseId,
          prepared.acquired.turn.threadId,
        ],
      );
      expect(roomHeadBeforeReconcile.rows).toHaveLength(1);
      const originalHead = roomHeadBeforeReconcile.rows[0];
      if (!originalHead) throw new Error("Expected the original Room head.");

      const rebuiltExecutionStore = createSharedRuntimeExecutionStore({
        database: connection!.database,
        fixtureNamespace: prepared.fixtureNamespace,
        leaseDurationMs: 60_000,
      });
      const reconciled = await rebuiltExecutionStore.reconcileOperation({
        actorId: prepared.fixture.daniel.id,
        threadId: prepared.acquired.turn.threadId,
        operationId: prepared.acquired.turn.operationId,
      });
      expect(reconciled).toEqual({
        status: "finalized",
        operationId: prepared.acquired.turn.operationId,
        failureKind: "context_revoked",
      });
      expect(await prepared.readReservationSnapshot()).toEqual(
        reservationBeforeWithdrawal,
      );
      await expectNativeTerminalAndAttemptCountUnchanged(prepared);
      expect(await readPublicationEffectCounts(publicationQuery)).toEqual(
        effectsBeforeWithdrawal,
      );

      const cancelledOperation = await connection!.pool.query<{
        state: string;
        fence: string;
        shared_case_memory_dependencies: unknown;
      }>(
        `select state::text as state, fence::text as fence,
              shared_case_memory_dependencies
         from shared_runtime_operations
        where fixture_namespace = $1 and operation_id = $2::uuid`,
        [prepared.fixtureNamespace, prepared.acquired.turn.operationId],
      );
      expect(cancelledOperation.rows).toEqual([
        {
          state: "cancelled",
          fence: prepared.acquired.turn.authority.fence,
          shared_case_memory_dependencies: [
            {
              itemId: capture.itemId,
              itemVersion: capture.itemVersion,
              approvalReceiptId: capture.approvalReceiptId,
              contentHash: capture.contentHash,
            },
          ],
        },
      ]);
      const roomHeadAfterReconcile = await connection!.pool.query<{
        fence: string;
      }>(
        `select fence::text as fence
         from shared_runtime_room_heads
        where fixture_namespace = $1 and case_id = $2::uuid
          and room_id = $3::uuid`,
        [
          prepared.fixtureNamespace,
          prepared.fixture.caseId,
          prepared.acquired.turn.threadId,
        ],
      );
      expect(roomHeadAfterReconcile.rows).toEqual([
        { fence: (BigInt(originalHead.fence) + 1n).toString() },
      ]);
      const withheldIntervention = await connection!.pool.query<{
        status: string;
        failure_kind: string | null;
      }>(
        `select status::text as status, failure_kind::text as failure_kind
         from ai_interventions
        where fixture_namespace = $1 and id = $2::uuid`,
        [prepared.fixtureNamespace, prepared.acquired.turn.operationId],
      );
      expect(withheldIntervention.rows).toEqual([
        { status: "withheld", failure_kind: "context_revoked" },
      ]);

      const replayedReconciliation =
        await rebuiltExecutionStore.reconcileOperation({
          actorId: prepared.fixture.daniel.id,
          threadId: prepared.acquired.turn.threadId,
          operationId: prepared.acquired.turn.operationId,
        });
      expect(replayedReconciliation).toEqual({
        status: "replayed",
        operationId: prepared.acquired.turn.operationId,
        failureKind: "context_revoked",
      });
      expect(await readPublicationEffectCounts(publicationQuery)).toEqual(
        effectsBeforeWithdrawal,
      );

      const roomsAfterReconcile = await Promise.all([
        prepared.fixture.room.getRoom(
          prepared.fixture.maya.id,
          prepared.fixture.caseId,
        ),
        prepared.fixture.room.getRoom(
          prepared.fixture.daniel.id,
          prepared.fixture.caseId,
        ),
      ]);
      for (const room of roomsAfterReconcile) {
        expect(
          room.messages.find(({ id }) => id === prepared.triggerId),
        ).toMatchObject({
          facilitatorRequestStatus: "withheld",
          text: prepared.triggerText,
        });
      }

      const nextRoom = await prepared.roomService.getRoom(
        prepared.fixture.maya.id,
        prepared.fixture.caseId,
      );
      const nextTriggerId = randomUUID();
      const nextTriggerText = `@Emorapy, continue after withdrawal ${prepared.suffix}.`;
      const nextMention = await prepared.roomService.sendMessage(
        prepared.fixture.maya.id,
        prepared.fixture.caseId,
        {
          text: nextTriggerText,
          clientMessageId: nextTriggerId,
          expectedRoomVersion: nextRoom.roomVersion,
          facilitatorRequested: true,
          requestKind: "direct_conversation",
          idempotencyKey: `shared-publication-${prepared.suffix}-after-memory-withdrawal`,
        },
      );
      expect(nextMention.receipt.idempotencyStatus).toBe("created");
      const nextIntent = await connection!.pool.query<{
        operation_id: string;
        room_id: string;
      }>(
        `select operation_id::text as operation_id,
              room_id::text as room_id
         from shared_runtime_operations
        where fixture_namespace = $1 and case_id = $2::uuid
          and source_message_id = $3::uuid`,
        [prepared.fixtureNamespace, prepared.fixture.caseId, nextTriggerId],
      );
      expect(nextIntent.rows).toHaveLength(1);
      const nextOperation = nextIntent.rows[0];
      if (!nextOperation) {
        throw new Error("Expected the next participant's native intent.");
      }
      const nextAcquired = await rebuiltExecutionStore.acquire({
        principalId: prepared.fixture.maya.id,
        roomId: nextOperation.room_id,
        operationId: nextOperation.operation_id,
        workerId: `shared-publication-next-after-withdrawal-${prepared.suffix}`,
      });
      expect(nextAcquired.status).toBe("acquired");
      if (nextAcquired.status !== "acquired") {
        throw new Error(
          `Expected Maya's next turn, got ${nextAcquired.status}.`,
        );
      }
      expect(nextAcquired.turn.operationId).toBe(nextOperation.operation_id);
    },
    120_000,
  );

  it.each(caseMemoryWithdrawalRuntimeVariants)(
    "excludes a withdrawn Case Memory-derived %s reply from a later Context while Room history stays visible",
    async (_runtimeLabel, { runtimeRevision, caseBrief }) => {
      const prepared = await createPreparedSharedReplyFixture({
        approvedCaseMemory: true,
        caseBrief,
      });
      const capture = prepared.caseMemoryCapture;
      const memory = prepared.sharedMemoryService;
      if (!capture || !memory) {
        throw new Error("Expected the real approved Case Memory capture.");
      }
      const published = await prepared.completePublication();
      expect(published.acquired.turn.runtimeRevision).toBe(runtimeRevision);
      const outputSequence = await readRoomMessageSequence(
        published,
        published.outputMessageId,
      );
      const storedDependencies = await connection!.pool.query<{
        shared_case_memory_dependencies: unknown;
      }>(
        `select shared_case_memory_dependencies
         from shared_runtime_operations
        where fixture_namespace = $1 and operation_id = $2::uuid`,
        [published.fixtureNamespace, published.acquired.turn.operationId],
      );
      expect(storedDependencies.rows).toEqual([
        {
          shared_case_memory_dependencies: [
            {
              itemId: capture.itemId,
              itemVersion: capture.itemVersion,
              approvalReceiptId: capture.approvalReceiptId,
              contentHash: capture.contentHash,
            },
          ],
        },
      ]);

      const next = await prepareNextSharedContextClaim(published, {
        actor: "maya",
        requestLabel: "case-memory-derived-reply",
        requestText: `@Emorapy, continue from this Room's approved perspective ${published.suffix}.`,
        loadCaseMemory: caseBrief,
        loadCaseBrief: caseBrief,
      });
      expect(next.acquired.turn.runtimeRevision).toBe(runtimeRevision);
      const readContextAndPrefix = async (database: EmorapyDatabase) => {
        const context = await next.load(database);
        const prefix = await createSharedRuntimeCheckpointStore({
          database,
          fixtureNamespace: published.fixtureNamespace,
        }).prepareGenerated({
          principalId: next.actorId,
          turn: next.acquired.turn,
          throughSeq: outputSequence,
        });
        return { context, prefix };
      };
      const expectFilteredContextAndPrefix = (
        result: Awaited<ReturnType<typeof readContextAndPrefix>>,
      ) => {
        expect(result.context.status).toBe("allowed");
        if (result.context.status !== "allowed") {
          throw new Error(
            `Expected the same Shared claim to remain available, got ${result.context.status}.`,
          );
        }
        expect(result.prefix.status).toBe("prepared");
        if (result.prefix.status !== "prepared") {
          throw new Error(
            `Expected a same-claim Shared prefix, got ${result.prefix.status}.`,
          );
        }
        expect(result.context.messages.map(({ id }) => id)).toEqual([
          published.mayaMessageId,
          published.danielMessageId,
          published.triggerId,
          published.appendedMayaMessageId,
          next.triggerId,
        ]);
        expect(
          result.context.messages.map(({ sourceRef }) => sourceRef),
        ).toEqual(result.context.scope.dependencyRefs);
        expect(
          result.context.scope.dependencyRefs.map(({ sourceId }) => sourceId),
        ).not.toContain(published.outputMessageId);
        expect(
          result.prefix.proposal.sourceRefs.map(({ sourceId }) => sourceId),
        ).not.toContain(published.outputMessageId);
        return result.prefix.proposal;
      };
      const beforeWithdrawal = await captureRuntimeQueries((database) =>
        readContextAndPrefix(database),
      );
      expect(beforeWithdrawal.value.context.status).toBe("allowed");
      if (beforeWithdrawal.value.context.status !== "allowed") {
        throw new Error(
          `Expected the prior published reply in Context, got ${beforeWithdrawal.value.context.status}.`,
        );
      }
      if (caseBrief) {
        expect(beforeWithdrawal.value.context.caseBrief).toMatchObject({
          brief: { revision: "1" },
        });
        expect(beforeWithdrawal.value.context.scope.sharedCaseMemory).toEqual([
          expect.objectContaining({
            itemId: capture.itemId,
            itemVersion: capture.itemVersion,
          }),
        ]);
      }
      expect(
        beforeWithdrawal.value.context.messages.map(({ id }) => id),
      ).toEqual([
        published.mayaMessageId,
        published.danielMessageId,
        published.triggerId,
        published.appendedMayaMessageId,
        published.outputMessageId,
        next.triggerId,
      ]);
      const priorReply = beforeWithdrawal.value.context.messages.find(
        ({ id }) => id === published.outputMessageId,
      );
      expect(priorReply).toMatchObject({
        role: "assistant",
        content: published.replyText,
        sourceRef: expect.objectContaining({
          sourceId: published.outputMessageId,
        }),
      });
      expect(
        beforeWithdrawal.value.context.scope.dependencyRefs.map(
          ({ sourceId }) => sourceId,
        ),
      ).toContain(published.outputMessageId);
      expect(beforeWithdrawal.value.prefix.status).toBe("prepared");
      if (beforeWithdrawal.value.prefix.status !== "prepared") {
        throw new Error("Expected the prior native reply in the prefix.");
      }
      const priorPrefix = beforeWithdrawal.value.prefix.proposal;
      expect(priorPrefix.sourceRefs.map(({ sourceId }) => sourceId)).toContain(
        published.outputMessageId,
      );
      expect(priorPrefix.prefixDigest).toMatch(/^[a-f0-9]{64}$/);

      const queryMentionsMessageId = (
        query: CapturedRuntimeQuery,
        messageId: string,
      ) =>
        query.parameters.some(
          (parameter) =>
            parameter === messageId ||
            (Array.isArray(parameter) && parameter.includes(messageId)),
        );
      expect(
        beforeWithdrawal.queries.some(
          (query) =>
            isRoomMessageHashQuery(query) &&
            queryMentionsMessageId(query, published.outputMessageId),
        ),
      ).toBe(true);
      expect(
        beforeWithdrawal.queries.some(
          (query) =>
            isRoomMessageBodyReadQuery(query) &&
            queryMentionsMessageId(query, published.outputMessageId),
        ),
      ).toBe(true);

      await memory.withdrawItem(
        published.fixture.maya.id,
        published.fixture.caseId,
        capture.itemId,
        {
          expectedItemVersion: capture.itemVersion,
          idempotencyKey: `shared-publication-${published.suffix}-derived-reply-withdraw`,
        },
      );
      const withdrawnItem = await connection!.pool.query<{
        current_status: string;
      }>(
        `select current_status::text as current_status
         from shared_memory_items
        where fixture_namespace = $1 and id = $2::uuid`,
        [published.fixtureNamespace, capture.itemId],
      );
      expect(withdrawnItem.rows).toEqual([{ current_status: "withdrawn" }]);

      const roomsAfterWithdrawal = await Promise.all([
        published.fixture.room.getRoom(
          published.fixture.maya.id,
          published.fixture.caseId,
        ),
        published.fixture.room.getRoom(
          published.fixture.daniel.id,
          published.fixture.caseId,
        ),
      ]);
      for (const room of roomsAfterWithdrawal) {
        const publishedReply = room.messages.find(
          ({ id }) => id === published.outputMessageId,
        );
        expect(publishedReply).toMatchObject({
          authorType: "shared_facilitator",
          text: published.replyText,
        });
        expect(
          room.messages.find(({ id }) => id === published.triggerId),
        ).toMatchObject({
          facilitatorRequestStatus: "published",
          text: published.triggerText,
        });
      }

      const afterWithdrawal = await captureRuntimeQueries((database) =>
        readContextAndPrefix(database),
      );
      const afterWithdrawalContext = afterWithdrawal.value.context;
      expect(afterWithdrawalContext.status).toBe("allowed");
      if (afterWithdrawalContext.status !== "allowed") {
        throw new Error(
          `Expected the prior CaseBrief to remain available, got ${afterWithdrawalContext.status}.`,
        );
      }
      const changedPrefix = expectFilteredContextAndPrefix(
        afterWithdrawal.value,
      );
      if (caseBrief) {
        expect(afterWithdrawalContext.caseBrief).toMatchObject({
          brief: {
            revision: "1",
            issues: [
              expect.objectContaining({
                summary:
                  "They are aligning the next steps for their shared plan.",
              }),
            ],
          },
        });
        expect(afterWithdrawalContext.scope.sharedCaseMemory).toEqual([]);
      }
      expect(changedPrefix.prefixDigest).not.toBe(priorPrefix.prefixDigest);
      const excludedReplyReads = afterWithdrawal.queries.filter(
        (query) =>
          (isRoomMessageHashQuery(query) ||
            isRoomMessageBodyReadQuery(query)) &&
          queryMentionsMessageId(query, published.outputMessageId),
      );
      expect(excludedReplyReads).toEqual([]);

      const storedMemoryRead = (query: CapturedRuntimeQuery) =>
        /\bfrom\s+(?:public\.)?shared_memory_items\b/i.test(
          query.statement.replaceAll('"', "").replace(/\s+/g, " "),
        ) && queryMentionsMessageId(query, capture.itemId);
      const unavailable = await captureRuntimeQueries(
        (database) => next.load(database),
        storedMemoryRead,
      );
      expect(unavailable.injectedFailures()).toBe(1);
      expect(unavailable.value.status).toBe("unavailable");
      expect(
        unavailable.queries.filter(
          (query) =>
            (isRoomMessageHashQuery(query) ||
              isRoomMessageBodyReadQuery(query)) &&
            queryMentionsMessageId(query, published.outputMessageId),
        ),
      ).toEqual([]);

      const retry = await captureRuntimeQueries((database) =>
        readContextAndPrefix(database),
      );
      const retriedPrefix = expectFilteredContextAndPrefix(retry.value);
      expect(retriedPrefix.prefixDigest).toBe(changedPrefix.prefixDigest);
    },
    120_000,
  );

  it("revalidates v2-derived history tools across a v1 Shared successor", async () => {
    const prepared = await createPreparedSharedReplyFixture({
      approvedCaseMemory: true,
    });
    const capture = prepared.caseMemoryCapture;
    const memory = prepared.sharedMemoryService;
    if (!capture || !memory) {
      throw new Error("Expected the real approved Case Memory capture.");
    }
    const published = await prepared.completePublication();
    expect(published.acquired.turn.runtimeRevision).toBe(
      "ecr_shared_runtime_v2",
    );

    const v1RoomService = createRoomService({
      database: connection!.database,
      fixtureNamespace: published.fixtureNamespace,
      cursorSecret: published.fixture.cursorSecret,
      now: () => new Date(observedAt),
      sourceTimeEnvironment: {
        mode: "enforced",
        expectedCompatibilityRevision: sharedAiSourceTimeCompatibilityRevision,
        selectorRevision: sharedAiSourceTimeSelectorRevision,
      },
      sharedRuntimeHistoryPolicy: "ecr_shared_history/1",
      sharedRuntimeAdmission: {
        runtimeRevision: "ecr_shared_runtime_v1",
        policyRevision: "ecr_shared_policy_v1",
      },
    });
    const next = await prepareNextSharedContextClaim(published, {
      actor: "maya",
      requestLabel: "case-memory-history-tool-v1",
      requestText: `@Emorapy, check the earlier reply in this Room ${published.suffix}.`,
      roomService: v1RoomService,
    });
    expect(next.acquired.turn.runtimeRevision).toBe("ecr_shared_runtime_v1");
    expect(next.acquired.turn.policyRevision).toBe("ecr_shared_policy_v1");

    const readStampInput = {
      principalId: next.actorId,
      turn: next.acquired.turn,
      scopeId: `shared-publication-${published.suffix}-history-tool-v1`,
    };
    const createPort = (database: EmorapyDatabase) =>
      createSharedRuntimeContextPort({
        database,
        fixtureNamespace: published.fixtureNamespace,
        sourceContentReadBatchSize: 4,
      });
    const createTools = (
      port: ReturnType<typeof createPort>,
      scope: ScopeProjection,
      readStamp: Readonly<{ viewDigest: string; readThroughSeq: string }>,
    ) =>
      createScopedConversationReadTools({
        sourcePort: port.sourcePort,
        principalId: next.actorId,
        turn: next.acquired.turn,
        scope,
        readStamp,
        limits: {
          scanPageSources: 32,
          maxSearchResults: 16,
          excerptCodePoints: 256,
          readPageCodePoints: 1_024,
          maxQueryCodePoints: 128,
          maxCursorBytes: 2_048,
        },
      });
    const serverFor = (scope: ScopeProjection, callId: string) => ({
      turn: next.acquired.turn,
      scope,
      attemptId: `shared-publication-history-tool-${published.suffix}`,
      callId,
    });

    const beforeWithdrawal = await captureRuntimeQueries(async (database) => {
      const port = createPort(database);
      const context = await port.load(readStampInput);
      if (context.status !== "allowed") {
        throw new Error(
          `Expected v1 Shared Context before withdrawal, got ${context.status}.`,
        );
      }
      expect(context.messages.map(({ id }) => id)).toContain(
        published.outputMessageId,
      );
      const priorReply = context.messages.find(
        ({ id }) => id === published.outputMessageId,
      );
      if (!priorReply) {
        throw new Error("Expected the published v2 reply in v1 Context.");
      }
      const priorRef = priorReply.sourceRef;
      if (!priorRef) {
        throw new Error("Expected the native reply's exact source reference.");
      }
      const tools = createTools(port, context.scope, context.readStamp);
      const read = await tools.readSource(
        {
          sourceId: published.outputMessageId,
          revision: priorRef.revision,
          cursor: null,
        },
        serverFor(context.scope, `read-before-${published.suffix}`),
      );
      return { context, priorRef, read };
    });
    expect(beforeWithdrawal.value.context.scope.dependencyRefs).toContainEqual(
      beforeWithdrawal.value.priorRef,
    );
    expect(beforeWithdrawal.value.read).toMatchObject({
      status: "ok",
      items: [
        {
          ref: beforeWithdrawal.value.priorRef,
          text: published.replyText,
          isExcerpt: false,
          nextCursor: null,
        },
      ],
    });
    const queryMentionsId = (query: CapturedRuntimeQuery, messageId: string) =>
      query.parameters.some(
        (parameter) =>
          parameter === messageId ||
          (Array.isArray(parameter) && parameter.includes(messageId)),
      );
    expect(
      beforeWithdrawal.queries.some(
        (query) =>
          isRoomMessageHashQuery(query) &&
          queryMentionsId(query, published.outputMessageId),
      ),
    ).toBe(true);
    expect(
      beforeWithdrawal.queries.some(
        (query) =>
          isRoomMessageBodyReadQuery(query) &&
          queryMentionsId(query, published.outputMessageId),
      ),
    ).toBe(true);

    await memory.withdrawItem(
      published.fixture.maya.id,
      published.fixture.caseId,
      capture.itemId,
      {
        expectedItemVersion: capture.itemVersion,
        idempotencyKey: `shared-publication-${published.suffix}-history-tool-withdraw`,
      },
    );
    const withdrawnItem = await connection!.pool.query<{
      current_status: string;
    }>(
      `select current_status::text as current_status
         from shared_memory_items
        where fixture_namespace = $1 and id = $2::uuid`,
      [published.fixtureNamespace, capture.itemId],
    );
    expect(withdrawnItem.rows).toEqual([{ current_status: "withdrawn" }]);

    const staleCapture = await captureRuntimeQueries(async (database) => {
      const port = createPort(database);
      const tools = createTools(
        port,
        beforeWithdrawal.value.context.scope,
        beforeWithdrawal.value.context.readStamp,
      );
      const [search, read] = await Promise.all([
        tools.searchHistory(
          { query: published.replyText, cursor: null },
          serverFor(
            beforeWithdrawal.value.context.scope,
            `search-stale-${published.suffix}`,
          ),
        ),
        tools.readSource(
          {
            sourceId: published.outputMessageId,
            revision: beforeWithdrawal.value.priorRef.revision,
            cursor: null,
          },
          serverFor(
            beforeWithdrawal.value.context.scope,
            `read-stale-${published.suffix}`,
          ),
        ),
      ]);
      return { search, read };
    });
    expect(staleCapture.value).toEqual({
      search: expect.objectContaining({
        status: "stale",
        reason: "source_changed",
        items: [],
      }),
      read: expect.objectContaining({
        status: "stale",
        reason: "source_changed",
        items: [],
      }),
    });
    const staleReplyReads = staleCapture.queries.filter(
      (query) =>
        (isRoomMessageHashQuery(query) || isRoomMessageBodyReadQuery(query)) &&
        queryMentionsId(query, published.outputMessageId),
    );
    expect(staleReplyReads).toEqual([]);

    const refreshed = await captureRuntimeQueries(async (database) => {
      const port = createPort(database);
      const context = await port.load({
        ...readStampInput,
        scopeId: `${readStampInput.scopeId}-refreshed`,
      });
      if (context.status !== "allowed") {
        throw new Error(
          `Expected the v1 claim to reload after withdrawal, got ${context.status}.`,
        );
      }
      expect(context.messages.map(({ id }) => id)).not.toContain(
        published.outputMessageId,
      );
      const tools = createTools(port, context.scope, context.readStamp);
      const server = (callId: string) => serverFor(context.scope, callId);
      const [oldRead, oldSearch, otherSearch] = await Promise.all([
        tools.readSource(
          {
            sourceId: published.outputMessageId,
            revision: beforeWithdrawal.value.priorRef.revision,
            cursor: null,
          },
          server(`read-old-${published.suffix}`),
        ),
        tools.searchHistory(
          { query: published.replyText, cursor: null },
          server(`search-old-${published.suffix}`),
        ),
        tools.searchHistory(
          { query: published.mayaText, cursor: null },
          server(`search-other-${published.suffix}`),
        ),
      ]);
      return { context, oldRead, oldSearch, otherSearch };
    });
    expect(refreshed.value.context.status).toBe("allowed");
    expect(refreshed.value.oldRead).toMatchObject({
      status: "not_available",
      reason: "source_not_available",
      items: [],
    });
    expect(refreshed.value.oldSearch).toMatchObject({
      status: "empty",
      items: [],
    });
    expect(refreshed.value.otherSearch.status).toBe("ok");
    if (refreshed.value.otherSearch.status !== "ok") {
      throw new Error(
        "Expected the refreshed human history search to succeed.",
      );
    }
    expect(
      refreshed.value.otherSearch.items.map(({ ref }) => ref.sourceId),
    ).toEqual([published.mayaMessageId]);
    expect(refreshed.value.otherSearch.items.map(({ text }) => text)).toEqual([
      published.mayaText,
    ]);
    expect(
      refreshed.queries.filter(
        (query) =>
          (isRoomMessageHashQuery(query) ||
            isRoomMessageBodyReadQuery(query)) &&
          queryMentionsId(query, published.outputMessageId),
      ),
    ).toEqual([]);
  }, 120_000);

  it("persists one v1 checkpoint across two successors that summarize a v2 reply", async () => {
    const prepared = await createPreparedSharedReplyFixture({
      approvedCaseMemory: true,
    });
    const capture = prepared.caseMemoryCapture;
    if (!capture) {
      throw new Error("Expected the true approved Case Memory capture.");
    }
    const published = await prepared.completePublication();
    expect(published.acquired.turn.runtimeRevision).toBe(
      "ecr_shared_runtime_v2",
    );

    const v1RoomService = createRoomService({
      database: connection!.database,
      fixtureNamespace: published.fixtureNamespace,
      cursorSecret: published.fixture.cursorSecret,
      now: () => new Date(observedAt),
      sourceTimeEnvironment: {
        mode: "enforced",
        expectedCompatibilityRevision: sharedAiSourceTimeCompatibilityRevision,
        selectorRevision: sharedAiSourceTimeSelectorRevision,
      },
      sharedRuntimeHistoryPolicy: "ecr_shared_history/1",
      sharedRuntimeAdmission: {
        runtimeRevision: "ecr_shared_runtime_v1",
        policyRevision: "ecr_shared_policy_v1",
      },
    });

    const firstSummaryText = `First checkpoint summary ${published.suffix}: retain the earlier reply.`;
    const firstReplyText = `First v1 successor reply ${published.suffix}.`;
    const secondSummaryText = `Second checkpoint summary ${published.suffix}: preserve the first summary.`;
    const secondReplyText = `Second v1 successor reply ${published.suffix}.`;
    const responseTexts = [
      firstSummaryText,
      firstReplyText,
      secondSummaryText,
      secondReplyText,
    ];
    const generationBodies: string[] = [];
    let responseIndex = 0;
    prepared.fetch.mockClear();
    prepared.fetch.mockImplementation(async (_input, init) => {
      if (typeof init?.body !== "string") {
        throw new Error("Expected each synthetic successor request body.");
      }
      const parsed: unknown = JSON.parse(init.body);
      if (!isRecord(parsed) || typeof parsed.model !== "string") {
        throw new Error("Expected a synthetic successor model request.");
      }
      const text = responseTexts[responseIndex];
      if (text === undefined) {
        throw new Error("Unexpected extra synthetic successor generation.");
      }
      generationBodies.push(init.body);
      const response = successfulResponse(
        parsed.model,
        text,
        `resp_shared_checkpoint_${published.suffix}_${responseIndex + 1}`,
      );
      responseIndex += 1;
      return new Response(JSON.stringify(response), {
        status: 200,
        headers: {
          "content-type": "application/json",
          "x-request-id": `req_shared_checkpoint_${published.suffix}_${responseIndex}`,
        },
      });
    });

    const countMeasurements: number[] = [];
    const countInput: ConversationContextCountInput = async (projection) => {
      const inputTokens =
        Buffer.byteLength(JSON.stringify(projection.request), "utf8") + 512;
      countMeasurements.push(inputTokens);
      return {
        status: "counted",
        requestDigest: projection.requestDigest,
        projectionDigest: projection.projectionDigest,
        inputTokens,
        method: "conservative_estimate",
      };
    };
    const host = prepared.createRecoveryHost({
      runtimeRevision: "ecr_shared_runtime_v1",
      policyRevision: "ecr_shared_policy_v1",
      countInput,
      providerReady: true,
      includeCaseMemoryProjection: false,
    });

    const appendOrdinaryMessage = async (
      actor: "maya" | "daniel",
      key: string,
      text: string,
    ) => {
      const principal = published.fixture[actor];
      const before = await v1RoomService.getRoom(
        principal.id,
        published.fixture.caseId,
      );
      const messageId = randomUUID();
      const sent = await v1RoomService.sendMessage(
        principal.id,
        published.fixture.caseId,
        {
          text,
          clientMessageId: messageId,
          expectedRoomVersion: before.roomVersion,
          idempotencyKey: `shared-publication-${published.suffix}-${key}`,
        },
      );
      expect(sent.receipt.idempotencyStatus).toBe("created");
      return { id: messageId, actorId: principal.id, text } as const;
    };

    const createV1Mention = async (
      actor: "maya" | "daniel",
      key: string,
      text: string,
    ) => {
      const principal = published.fixture[actor];
      const before = await v1RoomService.getRoom(
        principal.id,
        published.fixture.caseId,
      );
      const triggerId = randomUUID();
      const sent = await v1RoomService.sendMessage(
        principal.id,
        published.fixture.caseId,
        {
          text,
          clientMessageId: triggerId,
          expectedRoomVersion: before.roomVersion,
          facilitatorRequested: true,
          requestKind: "direct_conversation",
          idempotencyKey: `shared-publication-${published.suffix}-${key}`,
        },
      );
      expect(sent.receipt.idempotencyStatus).toBe("created");
      const result = await connection!.pool.query<{
        operation_id: string;
        room_id: string;
        actor_user_id: string;
        source_message_id: string;
        operation_key: string;
        request_digest: string;
        runtime_revision: string;
        policy_revision: string;
        epoch: string;
      }>(
        `select operation.operation_id::text as operation_id,
                operation.room_id::text as room_id,
                operation.actor_user_id::text as actor_user_id,
                operation.source_message_id::text as source_message_id,
                operation.operation_key,
                operation.request_digest,
                operation.runtime_revision,
                operation.policy_revision,
                operation.epoch::text as epoch
           from shared_runtime_operations as operation
          where operation.fixture_namespace = $1
            and operation.case_id = $2::uuid
            and operation.source_message_id = $3::uuid`,
        [published.fixtureNamespace, published.fixture.caseId, triggerId],
      );
      expect(result.rows).toHaveLength(1);
      const intent = result.rows[0];
      if (!intent) throw new Error("Expected the true v1 Shared intent.");
      expect(intent).toMatchObject({
        room_id: published.acquired.turn.threadId,
        actor_user_id: principal.id,
        source_message_id: triggerId,
        runtime_revision: "ecr_shared_runtime_v1",
        policy_revision: "ecr_shared_policy_v1",
      });
      const epoch = BigInt(intent.epoch);
      if (epoch > BigInt(Number.MAX_SAFE_INTEGER)) {
        throw new Error("The Shared epoch exceeds the host input range.");
      }
      return {
        intent,
        triggerId,
        triggerText: text,
        input: {
          admission: {
            principalId: intent.actor_user_id,
            threadId: intent.room_id,
            operationId: intent.operation_id,
            operationKey: intent.operation_key,
            requestDigest: intent.request_digest,
            runtimeRevision: intent.runtime_revision,
            policyRevision: intent.policy_revision,
            expectedEpoch: Number(epoch),
          },
          workerId: `shared-publication-v1-worker-${key}-${published.suffix}`,
          safetyIdentifier: `shared-publication-v1-safety-${key}-${published.suffix}`,
        },
      } as const;
    };

    const readCheckpoint = async (epoch: string) => {
      const result = await connection!.pool.query<{
        id: string;
        room_id: string;
        case_id: string;
        epoch: string;
        runtime_revision: string;
        policy_revision: string;
        revision: string;
        prefix_digest: string;
        summary: string;
        source_refs: unknown;
      }>(
        `select id::text as id,
                room_id::text as room_id,
                case_id::text as case_id,
                epoch::text as epoch,
                runtime_revision,
                policy_revision,
                revision::text as revision,
                prefix_digest,
                summary,
                source_refs
           from shared_runtime_checkpoints
          where fixture_namespace = $1 and room_id = $2::uuid
            and case_id = $3::uuid and epoch = $4::bigint
            and runtime_revision = $5 and policy_revision = $6`,
        [
          published.fixtureNamespace,
          published.acquired.turn.threadId,
          published.fixture.caseId,
          epoch,
          "ecr_shared_runtime_v1",
          "ecr_shared_policy_v1",
        ],
      );
      expect(result.rows).toHaveLength(1);
      const checkpoint = result.rows[0];
      if (!checkpoint) throw new Error("Expected the v1 persisted checkpoint.");
      return checkpoint;
    };
    const checkpointSourceRefs = (value: unknown) => {
      if (!Array.isArray(value)) {
        throw new Error(
          "Expected an array of persisted checkpoint references.",
        );
      }
      return value.map((ref: unknown) => {
        if (!isRecord(ref) || typeof ref.sourceId !== "string") {
          throw new Error("Expected a persisted source reference identity.");
        }
        return ref as Record<string, unknown> & { sourceId: string };
      });
    };
    const summaryPrompt = (body: string) => {
      const parsed: unknown = JSON.parse(body);
      if (!isRecord(parsed) || !Array.isArray(parsed.input)) {
        throw new Error("Expected a serialized summary request.");
      }
      const first = parsed.input[0];
      if (!isRecord(first) || !Array.isArray(first.content)) {
        throw new Error("Expected serialized summary input content.");
      }
      const inputText = first.content.find(
        (part: unknown) =>
          isRecord(part) &&
          part.type === "input_text" &&
          typeof part.text === "string",
      );
      if (!isRecord(inputText) || typeof inputText.text !== "string") {
        throw new Error("Expected summary text in the actual request.");
      }
      return inputText.text;
    };

    const ordinaryText = (label: string) =>
      `${label} ${published.suffix}: ${"This Room detail remains eligible. ".repeat(99)}This Room detail remains eligible.`;
    const firstSegment = [
      await appendOrdinaryMessage(
        "maya",
        "checkpoint-first-maya",
        ordinaryText("First checkpoint segment from Maya"),
      ),
      await appendOrdinaryMessage(
        "daniel",
        "checkpoint-first-daniel",
        ordinaryText("First checkpoint segment from Daniel"),
      ),
    ];
    const firstMayaSegment = firstSegment[0];
    if (!firstMayaSegment) {
      throw new Error("Expected Maya's first long history segment.");
    }
    const firstMention = await createV1Mention(
      "maya",
      "checkpoint-first-mention",
      `@Emorapy, summarize the earlier Room details for the first successor ${published.suffix}.`,
    );
    const firstResult = await host.run(firstMention.input);
    if (firstResult.status !== "published") {
      throw new Error(
        `Expected the first v1 checkpoint-backed publication, got ${JSON.stringify(firstResult)}.`,
      );
    }
    expect(firstResult.operationId).toBe(firstMention.intent.operation_id);
    expect(firstResult.outputMessageId).toMatch(/^[0-9a-f-]{36}$/i);
    expect(generationBodies).toHaveLength(2);
    const firstSummaryWire = summaryPrompt(generationBodies[0] ?? "");
    expect(firstSummaryWire).toContain(published.replyText);
    expect(firstSummaryWire).toContain(firstMayaSegment.text);
    const firstCheckpoint = await readCheckpoint(firstMention.intent.epoch);
    expect(firstCheckpoint).toMatchObject({
      room_id: published.acquired.turn.threadId,
      case_id: published.fixture.caseId,
      epoch: firstMention.intent.epoch,
      runtime_revision: "ecr_shared_runtime_v1",
      policy_revision: "ecr_shared_policy_v1",
      revision: "1",
      summary: responseTexts[0],
    });
    expect(firstCheckpoint.prefix_digest).toMatch(/^[a-f0-9]{64}$/);
    const firstCheckpointRefs = checkpointSourceRefs(
      firstCheckpoint.source_refs,
    );
    const priorV2ReplyRef = firstCheckpointRefs.find(
      (ref) => ref.sourceId === published.outputMessageId,
    );
    if (!priorV2ReplyRef) {
      throw new Error(
        "Expected the v2-derived reply in the first prefix refs.",
      );
    }
    const firstCheckpointSourceIds = firstCheckpointRefs.map(
      (ref) => ref.sourceId,
    );
    expect(firstCheckpointSourceIds).toEqual(
      expect.arrayContaining([published.outputMessageId, firstMayaSegment.id]),
    );
    const knownFirstPrefixIds = new Set([
      published.mayaMessageId,
      published.danielMessageId,
      published.triggerId,
      published.appendedMayaMessageId,
      published.outputMessageId,
      ...firstSegment.map(({ id }) => id),
    ]);
    expect(
      firstCheckpointSourceIds.every((sourceId) =>
        knownFirstPrefixIds.has(sourceId),
      ),
    ).toBe(true);

    const secondSegment = [
      await appendOrdinaryMessage(
        "maya",
        "checkpoint-second-maya",
        ordinaryText("Second checkpoint segment from Maya"),
      ),
      await appendOrdinaryMessage(
        "daniel",
        "checkpoint-second-daniel",
        ordinaryText("Second checkpoint segment from Daniel"),
      ),
    ];
    const secondMayaSegment = secondSegment[0];
    if (!secondMayaSegment) {
      throw new Error("Expected Maya's second long history segment.");
    }
    const secondMention = await createV1Mention(
      "daniel",
      "checkpoint-second-mention",
      `@Emorapy, summarize the newly added Room details for the second successor ${published.suffix}.`,
    );
    expect(secondMention.intent.operation_id).not.toBe(
      firstMention.intent.operation_id,
    );
    expect(secondMention.intent.epoch).toBe(firstMention.intent.epoch);
    const secondResult = await host.run(secondMention.input);
    if (secondResult.status !== "published") {
      throw new Error(
        `Expected the second v1 checkpoint-backed publication, got ${JSON.stringify(secondResult)}.`,
      );
    }
    expect(secondResult.operationId).toBe(secondMention.intent.operation_id);
    expect(generationBodies).toHaveLength(4);
    const secondSummaryWire = summaryPrompt(generationBodies[2] ?? "");
    expect(secondSummaryWire).toContain(
      `<previous-summary>\n${firstCheckpoint.summary}\n</previous-summary>`,
    );
    expect(secondSummaryWire).toContain(secondMayaSegment.text);

    const secondCheckpoint = await readCheckpoint(secondMention.intent.epoch);
    expect(secondCheckpoint).toMatchObject({
      id: firstCheckpoint.id,
      room_id: firstCheckpoint.room_id,
      case_id: firstCheckpoint.case_id,
      epoch: firstCheckpoint.epoch,
      runtime_revision: firstCheckpoint.runtime_revision,
      policy_revision: firstCheckpoint.policy_revision,
      revision: "2",
      summary: responseTexts[2],
    });
    expect(secondCheckpoint.prefix_digest).toMatch(/^[a-f0-9]{64}$/);
    expect(secondCheckpoint.prefix_digest).not.toBe(
      firstCheckpoint.prefix_digest,
    );
    const secondCheckpointRefs = checkpointSourceRefs(
      secondCheckpoint.source_refs,
    );
    const secondCheckpointSourceIds = secondCheckpointRefs.map(
      (ref) => ref.sourceId,
    );
    expect(secondCheckpointSourceIds).toEqual(
      expect.arrayContaining([
        published.outputMessageId,
        firstMayaSegment.id,
        secondMayaSegment.id,
      ]),
    );
    expect(secondCheckpointRefs).toContainEqual(priorV2ReplyRef);
    const knownSecondPrefixIds = new Set([
      published.mayaMessageId,
      published.danielMessageId,
      published.triggerId,
      published.appendedMayaMessageId,
      published.outputMessageId,
      ...firstSegment.map(({ id }) => id),
      firstMention.triggerId,
      firstResult.outputMessageId,
      ...secondSegment.map(({ id }) => id),
    ]);
    expect(
      secondCheckpointSourceIds.every((sourceId) =>
        knownSecondPrefixIds.has(sourceId),
      ),
    ).toBe(true);
    expect(
      countMeasurements.filter((tokens) => tokens > 7_000).length,
    ).toBeGreaterThanOrEqual(2);

    const memory = prepared.sharedMemoryService;
    if (!memory) {
      throw new Error("Expected the original Case Memory service.");
    }
    await memory.withdrawItem(
      published.fixture.maya.id,
      published.fixture.caseId,
      capture.itemId,
      {
        expectedItemVersion: capture.itemVersion,
        idempotencyKey: `shared-publication-${published.suffix}-checkpoint-withdraw`,
      },
    );
    const withdrawnItem = await connection!.pool.query<{
      current_status: string;
    }>(
      `select current_status::text as current_status
         from shared_memory_items
        where fixture_namespace = $1 and id = $2::uuid`,
      [published.fixtureNamespace, capture.itemId],
    );
    expect(withdrawnItem.rows).toEqual([{ current_status: "withdrawn" }]);

    const thirdSummary = `Third checkpoint summary ${published.suffix}: rebuild without withdrawn sources.`;
    const thirdReply = `Third v1 successor reply ${published.suffix}.`;
    responseTexts.push(thirdSummary, thirdReply);
    const thirdMention = await createV1Mention(
      "maya",
      "checkpoint-third-mention",
      `@Emorapy, rebuild the Room summary after withdrawal ${published.suffix}.`,
    );
    expect(thirdMention.intent.operation_id).not.toBe(
      firstMention.intent.operation_id,
    );
    expect(thirdMention.intent.operation_id).not.toBe(
      secondMention.intent.operation_id,
    );
    expect(thirdMention.intent.epoch).toBe(secondMention.intent.epoch);
    const invalidatedReplyIds = [
      published.outputMessageId,
      firstResult.outputMessageId,
      secondResult.outputMessageId,
    ];

    const thirdExecutionStore = createSharedRuntimeExecutionStore({
      database: connection!.database,
      fixtureNamespace: published.fixtureNamespace,
      leaseDurationMs: 60_000,
    });
    const thirdClaim = await thirdExecutionStore.acquire({
      principalId: thirdMention.intent.actor_user_id,
      roomId: thirdMention.intent.room_id,
      operationId: thirdMention.intent.operation_id,
      workerId: thirdMention.input.workerId,
    });
    expect(thirdClaim.status).toBe("acquired");
    if (thirdClaim.status !== "acquired") {
      throw new Error(
        `Expected the third v1 claim before checkpoint read, got ${thirdClaim.status}.`,
      );
    }
    expect(thirdClaim.turn.operationId).toBe(thirdMention.intent.operation_id);

    const staleCheckpointRead = await captureRuntimeQueries((database) =>
      createSharedRuntimeCheckpointStore({
        database,
        fixtureNamespace: published.fixtureNamespace,
      }).loadGenerated({
        principalId: thirdClaim.turn.actorId,
        turn: thirdClaim.turn,
      }),
    );
    expect(staleCheckpointRead.value).toMatchObject({
      status: "rebuild_required",
      expectedRevision: "2",
      reason: "source_changed",
    });
    const normalizeSql = (statement: string) =>
      statement.replaceAll('"', "").replace(/\s+/g, " ");
    const checkpointMetadataReads = staleCheckpointRead.queries.filter(
      (query) =>
        /\bfrom\s+(?:public\.)?shared_runtime_checkpoints\b/i.test(
          normalizeSql(query.statement),
        ),
    );
    expect(checkpointMetadataReads).toHaveLength(1);
    const checkpointMetadataRead = checkpointMetadataReads[0];
    if (!checkpointMetadataRead) {
      throw new Error("Expected the revision 2 checkpoint metadata read.");
    }
    const metadataProjection = normalizeSql(
      checkpointMetadataRead.statement,
    ).match(
      /\bselect\b([\s\S]*?)\bfrom\s+(?:public\.)?shared_runtime_checkpoints\b/i,
    )?.[1];
    if (metadataProjection === undefined) {
      throw new Error("Expected the checkpoint metadata SELECT projection.");
    }
    expect(metadataProjection).toMatch(/\brevision\b/i);
    expect(metadataProjection).toMatch(/\bcase_id\b/i);
    expect(metadataProjection).toMatch(/\bsource_refs\b/i);
    expect(metadataProjection).not.toMatch(/\bsummary\b/i);
    expect(checkpointMetadataRead.parameters).toEqual(
      expect.arrayContaining([
        published.fixtureNamespace,
        published.acquired.turn.threadId,
        BigInt(secondMention.intent.epoch),
        "ecr_shared_runtime_v1",
        "ecr_shared_policy_v1",
      ]),
    );
    const queryMentionsMessageId = (
      query: CapturedRuntimeQuery,
      messageId: string,
    ) =>
      query.parameters.some(
        (parameter) =>
          parameter === messageId ||
          (Array.isArray(parameter) && parameter.includes(messageId)),
      );
    expect(
      staleCheckpointRead.queries.filter(
        (query) =>
          (isRoomMessageHashQuery(query) ||
            isRoomMessageBodyReadQuery(query)) &&
          invalidatedReplyIds.some((messageId) =>
            queryMentionsMessageId(query, messageId),
          ),
      ),
    ).toEqual([]);

    const thirdResult = await host.run(thirdMention.input);
    if (thirdResult.status !== "published") {
      throw new Error(
        `Expected the third v1 checkpoint rebuild publication, got ${JSON.stringify(thirdResult)}.`,
      );
    }
    expect(thirdResult.operationId).toBe(thirdMention.intent.operation_id);
    expect(thirdResult.outputMessageId).toMatch(/^[0-9a-f-]{36}$/i);
    expect(generationBodies).toHaveLength(6);
    const thirdSummaryWire = summaryPrompt(generationBodies[4] ?? "");
    expect(thirdSummaryWire).toContain(firstMayaSegment.text);
    expect(thirdSummaryWire).toContain(secondMayaSegment.text);
    expect(thirdSummaryWire).not.toContain(published.replyText);
    expect(thirdSummaryWire).not.toContain(firstReplyText);
    expect(thirdSummaryWire).not.toContain(secondReplyText);
    expect(thirdSummaryWire).not.toContain(firstCheckpoint.summary);
    expect(thirdSummaryWire).not.toContain(secondCheckpoint.summary);
    const thirdReplyWire = generationBodies[5] ?? "";
    expect(thirdReplyWire).toContain(thirdMention.triggerText);
    expect(thirdReplyWire).toContain(thirdSummary);
    expect(thirdReplyWire).not.toContain(published.replyText);
    expect(thirdReplyWire).not.toContain(firstReplyText);
    expect(thirdReplyWire).not.toContain(secondReplyText);
    expect(thirdReplyWire).not.toContain(firstCheckpoint.summary);
    expect(thirdReplyWire).not.toContain(secondCheckpoint.summary);

    const thirdCheckpoint = await readCheckpoint(thirdMention.intent.epoch);
    expect(thirdCheckpoint).toMatchObject({
      id: secondCheckpoint.id,
      room_id: secondCheckpoint.room_id,
      case_id: secondCheckpoint.case_id,
      epoch: secondCheckpoint.epoch,
      runtime_revision: secondCheckpoint.runtime_revision,
      policy_revision: secondCheckpoint.policy_revision,
      revision: "3",
      summary: thirdSummary,
    });
    expect(thirdCheckpoint.prefix_digest).not.toBe(
      secondCheckpoint.prefix_digest,
    );
    const thirdCheckpointSourceIds = checkpointSourceRefs(
      thirdCheckpoint.source_refs,
    ).map((ref) => ref.sourceId);
    for (const messageId of invalidatedReplyIds) {
      expect(thirdCheckpointSourceIds).not.toContain(messageId);
    }

    const roomsAfterRebuild = await Promise.all([
      published.fixture.room.getRoom(
        published.fixture.maya.id,
        published.fixture.caseId,
      ),
      published.fixture.room.getRoom(
        published.fixture.daniel.id,
        published.fixture.caseId,
      ),
    ]);
    for (const room of roomsAfterRebuild) {
      expect(
        room.messages.find(({ id }) => id === published.outputMessageId),
      ).toMatchObject({
        authorType: "shared_facilitator",
        text: published.replyText,
      });
      expect(
        room.messages.find(({ id }) => id === published.triggerId),
      ).toMatchObject({
        facilitatorRequestStatus: "published",
        text: published.triggerText,
      });
      expect(
        room.messages.find(({ id }) => id === firstResult.outputMessageId),
      ).toMatchObject({
        authorType: "shared_facilitator",
        text: firstReplyText,
      });
      expect(
        room.messages.find(({ id }) => id === firstMention.triggerId),
      ).toMatchObject({
        facilitatorRequestStatus: "published",
        text: firstMention.triggerText,
      });
      expect(
        room.messages.find(({ id }) => id === secondResult.outputMessageId),
      ).toMatchObject({
        authorType: "shared_facilitator",
        text: secondReplyText,
      });
      expect(
        room.messages.find(({ id }) => id === secondMention.triggerId),
      ).toMatchObject({
        facilitatorRequestStatus: "published",
        text: secondMention.triggerText,
      });
      expect(
        room.messages.find(({ id }) => id === thirdMention.triggerId),
      ).toMatchObject({
        facilitatorRequestStatus: "published",
        text: thirdMention.triggerText,
      });
      expect(
        room.messages.find(({ id }) => id === thirdResult.outputMessageId),
      ).toMatchObject({
        authorType: "shared_facilitator",
        text: thirdReply,
      });
    }
    expect(prepared.fetch).toHaveBeenCalledTimes(6);
    expect(responseIndex).toBe(6);
  }, 120_000);

  it.each(caseMemoryWithdrawalRuntimeVariants)(
    "recovers a withdrawn %s attempt after its original lease expires",
    async (_runtimeLabel, { runtimeRevision, caseBrief }) => {
      const prepared = await createPreparedSharedReplyFixture(
        {
          approvedCaseMemory: true,
          caseBrief,
          appendConcurrentMessage: false,
          leaseDurationMs: 15_000,
        },
        "without_finish",
      );
      expect(prepared.acquired.turn.runtimeRevision).toBe(runtimeRevision);
      const capture = prepared.caseMemoryCapture;
      const memory = prepared.sharedMemoryService;
      const activeConnection = connection;
      if (!capture || !memory) {
        throw new Error("Expected the real approved Case Memory capture.");
      }
      if (!activeConnection) {
        throw new Error("Database connection is not initialized.");
      }
      expect(prepared.loopResult.core).toMatchObject({
        status: "completed",
        providerCallCount: 1,
        assistantText: prepared.replyText,
        stopReason: null,
      });
      expect(prepared.fetch).toHaveBeenCalledTimes(1);
      expect(prepared.finishResults).toHaveLength(0);

      const baselineRooms = await Promise.all([
        prepared.fixture.room.getRoom(
          prepared.fixture.maya.id,
          prepared.fixture.caseId,
        ),
        prepared.fixture.room.getRoom(
          prepared.fixture.daniel.id,
          prepared.fixture.caseId,
        ),
      ]);
      const baselineMessageIds = baselineRooms.map((room) =>
        room.messages.map(({ id }) => id),
      );
      expect(baselineMessageIds[0]).toEqual(baselineMessageIds[1]);
      expect(baselineMessageIds[0]).toContain(prepared.triggerId);
      expect(baselineMessageIds[0]).not.toContain(
        prepared.appendedMayaMessageId,
      );

      const readOperationBoundary = async () => {
        const result = await activeConnection.pool.query<{
          operation_state: string;
          operation_fence: string;
          head_fence: string;
          intervention_status: string;
          failure_kind: string | null;
          output_is_null: boolean;
          display_message_id: string | null;
          completed_at: string | null;
        }>(
          `select operation.state::text as operation_state,
                operation.fence::text as operation_fence,
                head.fence::text as head_fence,
                intervention.status::text as intervention_status,
                intervention.failure_kind::text as failure_kind,
                intervention.output is null as output_is_null,
                intervention.display_message_id::text as display_message_id,
                intervention.completed_at::text as completed_at
           from shared_runtime_operations as operation
           inner join shared_runtime_room_heads as head
             on head.fixture_namespace = operation.fixture_namespace
            and head.case_id = operation.case_id
            and head.room_id = operation.room_id
           inner join ai_interventions as intervention
             on intervention.fixture_namespace = operation.fixture_namespace
            and intervention.id = operation.operation_id
          where operation.fixture_namespace = $1
            and operation.operation_id = $2::uuid`,
          [prepared.fixtureNamespace, prepared.acquired.turn.operationId],
        );
        if (result.rows.length !== 1 || !result.rows[0]) {
          throw new Error("Expected the original Shared operation boundary.");
        }
        return result.rows[0];
      };
      const beforeRecovery = await readOperationBoundary();
      expect(beforeRecovery).toEqual({
        operation_state: "effect_pending",
        operation_fence: prepared.acquired.turn.authority.fence,
        head_fence: prepared.acquired.turn.authority.fence,
        intervention_status: "pending",
        failure_kind: null,
        output_is_null: true,
        display_message_id: null,
        completed_at: null,
      });
      expect((await prepared.readReservationSnapshot()).state).toBe("reserved");

      const readAttempt = async () => {
        const result = await prepared.attemptService.read({
          operationId: prepared.acquired.turn.operationId,
          nodeId: prepared.registered.receipt.firstNode.nodeId,
        });
        if (result.status !== "found") {
          throw new Error(
            `Expected the original native attempt, got ${result.status}.`,
          );
        }
        return result;
      };
      const attemptBefore = await readAttempt();
      const originalAttemptId =
        prepared.firstDispatch.receipt.admission.attemptId;
      expect(attemptBefore.receipt.attemptId).toBe(originalAttemptId);
      expect(attemptBefore.receipt.firstTerminal).toBeNull();
      expect(attemptBefore.nativeState).toMatchObject({
        providerOutcome: "dispatched",
        validationOutcome: "pending",
        publicationOutcome: "withheld",
      });
      const reservationBefore = await prepared.readReservationSnapshot();
      const effectsBefore = await readPublicationEffectCounts({
        fixtureNamespace: prepared.fixtureNamespace,
        caseId: prepared.fixture.caseId,
        roomId: prepared.acquired.turn.threadId,
        operationId: prepared.acquired.turn.operationId,
        attemptId: originalAttemptId,
      });
      expect(effectsBefore).toEqual({
        receipts: [{ count: "0" }],
        facilitatorMessages: [{ count: "0" }],
        savedEvents: [{ count: "0" }],
        bindings: [{ count: "0" }],
      });

      const createDriver = () => {
        const hostRun = vi.fn(prepared.createRecoveryHost().run);
        const driver = createSharedRuntimeWorkDriver({
          database: activeConnection.database,
          fixtureNamespace: prepared.fixtureNamespace,
          runtimeRevision: prepared.acquired.turn.runtimeRevision,
          policyRevision: prepared.acquired.turn.policyRevision,
          executor: createSharedRuntimeProductExecutor({
            database: activeConnection.database,
            fixtureNamespace: prepared.fixtureNamespace,
            runtimeRevision: prepared.acquired.turn.runtimeRevision,
            policyRevision: prepared.acquired.turn.policyRevision,
            safetyIdentifierSecret: randomUUID(),
            run: hostRun,
          }),
          pageSize: 1,
        });
        return { driver, hostRun };
      };

      const liveLease = await activeConnection.pool.query<{
        lease_is_live: boolean;
      }>(
        `select lease_expires_at > clock_timestamp() as lease_is_live
         from shared_runtime_operations
        where fixture_namespace = $1 and operation_id = $2::uuid`,
        [prepared.fixtureNamespace, prepared.acquired.turn.operationId],
      );
      expect(liveLease.rows).toEqual([{ lease_is_live: true }]);
      const live = createDriver();
      expect(await live.driver.runPage()).toEqual({
        status: "ok",
        nextCursor: null,
        roomStatuses: ["live_lease"],
      });
      expect(live.hostRun).not.toHaveBeenCalled();
      expect(prepared.fetch).toHaveBeenCalledTimes(1);

      await memory.withdrawItem(
        prepared.fixture.maya.id,
        prepared.fixture.caseId,
        capture.itemId,
        {
          expectedItemVersion: capture.itemVersion,
          idempotencyKey: `shared-publication-${prepared.suffix}-pending-withdraw`,
        },
      );
      const withdrawnItem = await activeConnection.pool.query<{
        current_status: string;
      }>(
        `select current_status::text as current_status
         from shared_memory_items
        where fixture_namespace = $1 and id = $2::uuid`,
        [prepared.fixtureNamespace, capture.itemId],
      );
      expect(withdrawnItem.rows).toEqual([{ current_status: "withdrawn" }]);
      const leaseAfterWithdrawal = await activeConnection.pool.query<{
        lease_is_live: boolean;
      }>(
        `select lease_expires_at > clock_timestamp() as lease_is_live
         from shared_runtime_operations
        where fixture_namespace = $1 and operation_id = $2::uuid`,
        [prepared.fixtureNamespace, prepared.acquired.turn.operationId],
      );
      expect(leaseAfterWithdrawal.rows).toEqual([{ lease_is_live: true }]);

      const waitForLeaseExpiry = async () => {
        const startedAt = Date.now();
        while (Date.now() - startedAt < 20_000) {
          const result = await activeConnection.pool.query<{
            expired: boolean;
          }>(
            `select lease_expires_at <= clock_timestamp() as expired
             from shared_runtime_operations
            where fixture_namespace = $1 and operation_id = $2::uuid`,
            [prepared.fixtureNamespace, prepared.acquired.turn.operationId],
          );
          if (result.rows[0]?.expired === true) return;
          await new Promise<void>((resolve) => setTimeout(resolve, 100));
        }
        throw new Error(
          "Expected the original Shared lease to expire by DB time.",
        );
      };
      await waitForLeaseExpiry();

      const expired = createDriver();
      expect(await expired.driver.runPage()).toEqual({
        status: "ok",
        nextCursor: null,
        roomStatuses: ["not_completed"],
      });
      expect(expired.hostRun).toHaveBeenCalledTimes(1);
      expect(prepared.fetch).toHaveBeenCalledTimes(1);

      const cancelledSnapshot = await readOperationBoundary();
      expect(cancelledSnapshot).toEqual({
        operation_state: "cancelled",
        operation_fence: prepared.acquired.turn.authority.fence,
        head_fence: (
          BigInt(prepared.acquired.turn.authority.fence) + 1n
        ).toString(),
        intervention_status: "withheld",
        failure_kind: "context_revoked",
        output_is_null: true,
        display_message_id: null,
        completed_at: expect.any(String),
      });
      expect(await prepared.readReservationSnapshot()).toEqual(
        reservationBefore,
      );

      const attemptBeforeRecovery = await readAttempt();
      expect(attemptBeforeRecovery.receipt.attemptId).toBe(originalAttemptId);
      expect(attemptBeforeRecovery.receipt.firstTerminal).toBeNull();
      expect(attemptBeforeRecovery.nativeState).toMatchObject({
        providerOutcome: "dispatched",
        validationOutcome: "pending",
        publicationOutcome: "withheld",
      });

      expect(await expired.driver.recoverCancelledPage()).toEqual({
        status: "ok",
        nextCursor: null,
        roomStatuses: ["recovered"],
      });
      const recoveredAttempt = await readAttempt();
      expect(recoveredAttempt.receipt.attemptId).toBe(originalAttemptId);
      expect(recoveredAttempt.receipt.firstTerminal).toMatchObject({
        sequence: 1,
        kind: "result",
        payload: { source: "recovery", reason: "recovery_without_result" },
      });
      expect(recoveredAttempt.nativeState).toMatchObject({
        providerOutcome: "delivery_unknown",
        validationOutcome: "rejected",
        publicationOutcome: "withheld",
      });

      const lateReply = await prepared.firstDispatch.finish(
        prepared.terminalOutcome,
      );
      expect(lateReply).toMatchObject({
        status: "recorded",
        disposition: "late_observation",
        event: { sequence: 2, kind: "observation" },
      });
      const attemptAfterLateReply = await readAttempt();
      expect(attemptAfterLateReply.receipt.firstTerminal).toEqual(
        recoveredAttempt.receipt.firstTerminal,
      );
      const attemptEvents = await activeConnection.pool.query<{
        sequence: string;
        kind: string;
        source: string | null;
      }>(
        `select sequence::text as sequence, kind, payload ->> 'source' as source
         from provider_runtime_attempt_events
        where fixture_namespace = $1 and attempt_id = $2::uuid
        order by sequence`,
        [prepared.fixtureNamespace, originalAttemptId],
      );
      expect(attemptEvents.rows).toEqual([
        { sequence: "0", kind: "admission", source: null },
        { sequence: "1", kind: "result", source: "recovery" },
        { sequence: "2", kind: "observation", source: "provider" },
      ]);
      expect(await prepared.readReservationSnapshot()).toEqual(
        reservationBefore,
      );
      const exposureAttemptCount = await activeConnection.pool.query<{
        count: string;
      }>(
        `select count(*)::text as count
         from provider_exposure_attempts
        where fixture_namespace = $1 and graph_id = $2::uuid`,
        [prepared.fixtureNamespace, prepared.registered.receipt.graphId],
      );
      expect(exposureAttemptCount.rows).toEqual(
        prepared.attemptCountAfterProviderHandling,
      );
      expect(
        await readPublicationEffectCounts({
          fixtureNamespace: prepared.fixtureNamespace,
          caseId: prepared.fixture.caseId,
          roomId: prepared.acquired.turn.threadId,
          operationId: prepared.acquired.turn.operationId,
          attemptId: originalAttemptId,
        }),
      ).toEqual(effectsBefore);
      expect(prepared.fetch).toHaveBeenCalledTimes(1);
      expect(await expired.driver.recoverCancelledPage()).toEqual({
        status: "ok",
        nextCursor: null,
        roomStatuses: ["no_work"],
      });
      expect(await readAttempt()).toEqual(attemptAfterLateReply);
      expect(await expired.driver.runPage()).toEqual({
        status: "ok",
        nextCursor: null,
        roomStatuses: ["no_work"],
      });
      expect(prepared.fetch).toHaveBeenCalledTimes(1);
      expect(await readOperationBoundary()).toEqual(cancelledSnapshot);

      const finalRooms = await Promise.all([
        prepared.roomService.getRoom(
          prepared.fixture.maya.id,
          prepared.fixture.caseId,
        ),
        prepared.roomService.getRoom(
          prepared.fixture.daniel.id,
          prepared.fixture.caseId,
        ),
      ]);
      for (const room of finalRooms) {
        expect(room.messages.map(({ id }) => id)).toEqual(
          baselineMessageIds[0],
        );
        expect(
          room.messages.find(({ id }) => id === prepared.triggerId),
        ).toMatchObject({
          facilitatorRequestStatus: "withheld",
          text: prepared.triggerText,
        });
        expect(
          room.messages.some(
            ({ authorType }) => authorType === "shared_facilitator",
          ),
        ).toBe(false);
      }
    },
    120_000,
  );

  it("continues a Shared turn across legacy and native assistant history", async () => {
    const published = await createPublishedSharedReplyFixture({
      initialLegacyConversation: true,
    });
    const legacy = published.legacyPublication;
    if (!legacy) {
      throw new Error("Expected the real legacy Converse publication.");
    }

    const nextContext = await prepareNextSharedContextClaim(published);
    const {
      acquired: nextAcquired,
      triggerId: nextTriggerId,
      triggerText: nextTriggerText,
    } = nextContext;
    const nextLoaded = await nextContext.load();
    expect(nextLoaded.status).toBe("allowed");
    if (nextLoaded.status !== "allowed") {
      throw new Error(
        `Expected the next Shared Context, got ${nextLoaded.status}.`,
      );
    }

    const expectedSourceIds = [
      published.mayaMessageId,
      published.danielMessageId,
      legacy.mentionId,
      legacy.outputId,
      published.triggerId,
      published.appendedMayaMessageId,
      published.outputMessageId,
      nextTriggerId,
    ];
    expect(nextLoaded.messages.map(({ id }) => id)).toEqual(expectedSourceIds);
    expect(nextLoaded.messages.map(({ sourceRef }) => sourceRef)).toEqual(
      nextLoaded.scope.dependencyRefs,
    );
    expect(
      nextLoaded.messages.map(({ id, role, speakerId, content }) => ({
        id,
        role,
        speakerId,
        content,
      })),
    ).toEqual([
      {
        id: published.mayaMessageId,
        role: "user",
        speakerId: published.fixture.maya.id,
        content: published.mayaText,
      },
      {
        id: published.danielMessageId,
        role: "user",
        speakerId: published.fixture.daniel.id,
        content: published.danielText,
      },
      {
        id: legacy.mentionId,
        role: "user",
        speakerId: published.fixture.maya.id,
        content: legacy.mentionText,
      },
      {
        id: legacy.outputId,
        role: "assistant",
        speakerId: null,
        content: legacy.outputText,
      },
      {
        id: published.triggerId,
        role: "user",
        speakerId: published.fixture.daniel.id,
        content: published.triggerText,
      },
      {
        id: published.appendedMayaMessageId,
        role: "user",
        speakerId: published.fixture.maya.id,
        content: published.appendedMayaText,
      },
      {
        id: published.outputMessageId,
        role: "assistant",
        speakerId: null,
        content: published.replyText,
      },
      {
        id: nextTriggerId,
        role: "user",
        speakerId: published.fixture.maya.id,
        content: nextTriggerText,
      },
    ]);

    const wire = personalWireInput();
    const nextAssembly = await assembleConversationContext(
      {
        turn: nextAcquired.turn,
        scope: nextLoaded.scope,
        checkpoint: nextLoaded.checkpoint,
        messages: nextLoaded.messages,
        readStamp: nextLoaded.readStamp,
        policy: {
          revision: nextAcquired.turn.policyRevision,
          mode: "shared_context_fixture",
          instructionsRef: "shared-publication-mixed-history/1",
          instructions: "Continue using the approved Room history.",
        },
        profile: wire.profile,
        safetyIdentifier: `shared-publication-next-${published.suffix}`,
        snapshotId: randomUUID(),
        assembledAt: observedAt,
        budgetProfile: {
          revision: "shared-publication-budget/1",
          modelProfileRevision: wire.profile.revision,
          window: 8_192,
          maxInputTokens: 7_000,
          outputReserve: wire.profile.maxOutputTokens,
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
          method: "conservative_estimate",
        }),
      },
    );
    expect(nextAssembly.status).toBe("ready");
    if (nextAssembly.status !== "ready") {
      throw new Error(
        `Expected a ready mixed-history wire, got ${nextAssembly.status}.`,
      );
    }

    const request: unknown = JSON.parse(
      nextAssembly.actualPreview.serializedRequest,
    );
    if (
      typeof request !== "object" ||
      request === null ||
      Array.isArray(request) ||
      !("input" in request) ||
      !Array.isArray(request.input)
    ) {
      throw new Error("Expected the assembled provider wire input array.");
    }
    const wireMessages = request.input.flatMap((entry: unknown) => {
      if (
        typeof entry !== "object" ||
        entry === null ||
        Array.isArray(entry) ||
        !("type" in entry) ||
        entry.type !== "message" ||
        !("role" in entry) ||
        !("content" in entry) ||
        typeof entry.content !== "string"
      ) {
        return [];
      }
      const envelope: unknown = JSON.parse(entry.content);
      if (
        typeof envelope !== "object" ||
        envelope === null ||
        Array.isArray(envelope) ||
        !("kind" in envelope) ||
        (envelope.kind !== "human_message" &&
          envelope.kind !== "assistant_message")
      ) {
        return [];
      }
      return [
        {
          role: entry.role,
          kind: envelope.kind,
          sourceId: "sourceId" in envelope ? envelope.sourceId : null,
          speakerId: "speakerId" in envelope ? envelope.speakerId : null,
          text: "text" in envelope ? envelope.text : null,
        },
      ];
    });
    expect(wireMessages).toEqual([
      {
        role: "user",
        kind: "human_message",
        sourceId: published.mayaMessageId,
        speakerId: published.fixture.maya.id,
        text: published.mayaText,
      },
      {
        role: "user",
        kind: "human_message",
        sourceId: published.danielMessageId,
        speakerId: published.fixture.daniel.id,
        text: published.danielText,
      },
      {
        role: "user",
        kind: "human_message",
        sourceId: legacy.mentionId,
        speakerId: published.fixture.maya.id,
        text: legacy.mentionText,
      },
      {
        role: "assistant",
        kind: "assistant_message",
        sourceId: legacy.outputId,
        speakerId: null,
        text: legacy.outputText,
      },
      {
        role: "user",
        kind: "human_message",
        sourceId: published.triggerId,
        speakerId: published.fixture.daniel.id,
        text: published.triggerText,
      },
      {
        role: "user",
        kind: "human_message",
        sourceId: published.appendedMayaMessageId,
        speakerId: published.fixture.maya.id,
        text: published.appendedMayaText,
      },
      {
        role: "assistant",
        kind: "assistant_message",
        sourceId: published.outputMessageId,
        speakerId: null,
        text: published.replyText,
      },
      {
        role: "user",
        kind: "human_message",
        sourceId: nextTriggerId,
        speakerId: published.fixture.maya.id,
        text: nextTriggerText,
      },
    ]);
  }, 120_000);

  it("rejects eligible native hash mismatches during a true mixed Shared Context load", async () => {
    const activeConnection = connection;
    if (!activeConnection) {
      throw new Error("Database connection is not initialized.");
    }
    const published = await createPublishedSharedReplyFixture({
      initialLegacyConversation: true,
    });
    const legacy = published.legacyPublication;
    if (!legacy) {
      throw new Error("Expected the true legacy Converse publication.");
    }
    const next = await prepareNextSharedContextClaim(published, {
      actor: "maya",
      requestLabel: "native-hash-integrity",
    });
    const [legacyOutputSequence, nativeTriggerSequence] = await Promise.all([
      readRoomMessageSequence(published, legacy.outputId),
      readRoomMessageSequence(published, published.triggerId),
    ]);
    expect(BigInt(nativeTriggerSequence)).toBeGreaterThan(
      BigInt(legacyOutputSequence),
    );

    type Transaction = Parameters<
      Parameters<EmorapyDatabase["transaction"]>[0]
    >[0];
    type HashQueryResult = Readonly<{
      rows: readonly Readonly<Record<string, unknown>>[];
      [key: string]: unknown;
    }>;
    const dialect = new PgDialect();

    const loadWithHashMismatch = async (targetSourceId: string) => {
      let injectedRows = 0;
      let rawBodyReadsAfterMismatch = 0;
      let mismatchApplied = false;
      const faultyDatabase = new Proxy(activeConnection.database, {
        get(target, property) {
          if (property === "transaction") {
            return (
              callback: (transaction: Transaction) => Promise<unknown>,
              ...rest: unknown[]
            ) =>
              Reflect.apply(target.transaction, target, [
                async (transaction: Transaction) => {
                  const scopedTransaction = new Proxy(transaction, {
                    get(inner, member) {
                      const value = Reflect.get(inner, member, inner);
                      if (member !== "execute" || typeof value !== "function") {
                        return typeof value === "function"
                          ? value.bind(inner)
                          : value;
                      }
                      return async (query: SQL) => {
                        const dialectQuery = dialect.sqlToQuery(query);
                        const capturedQuery = Object.freeze({
                          statement: dialectQuery.sql,
                          parameters: [...dialectQuery.params],
                        });
                        const isScopedRoomQuery =
                          queryParametersContain(
                            capturedQuery,
                            published.fixtureNamespace,
                          ) &&
                          queryParametersContain(
                            capturedQuery,
                            published.fixture.caseId,
                          ) &&
                          queryParametersContain(capturedQuery, next.roomId);
                        if (
                          mismatchApplied &&
                          isScopedRoomQuery &&
                          isRoomMessageBodyReadQuery(capturedQuery)
                        ) {
                          rawBodyReadsAfterMismatch += 1;
                        }

                        const rawResult = await Reflect.apply(value, inner, [
                          query,
                        ]);
                        const result = rawResult as HashQueryResult;
                        if (
                          mismatchApplied ||
                          !isScopedRoomQuery ||
                          !queryParametersContain(
                            capturedQuery,
                            targetSourceId,
                          ) ||
                          !isRoomMessageHashQuery(capturedQuery)
                        ) {
                          return result;
                        }

                        const matchingRows = result.rows.filter(
                          (row) => row.id === targetSourceId,
                        );
                        if (matchingRows.length !== 1) return result;
                        const row = matchingRows[0];
                        const originalHash = row?.content_hash;
                        if (typeof originalHash !== "string") return result;
                        const replacementHash =
                          originalHash === "0".repeat(64)
                            ? "1".repeat(64)
                            : "0".repeat(64);
                        const changedRows = result.rows.map((candidate) =>
                          candidate.id === targetSourceId
                            ? { ...candidate, content_hash: replacementHash }
                            : candidate,
                        );
                        injectedRows += 1;
                        mismatchApplied = true;
                        return { ...result, rows: changedRows };
                      };
                    },
                  });
                  return callback(scopedTransaction);
                },
                ...rest,
              ]);
          }
          const value = Reflect.get(target, property, target);
          return typeof value === "function" ? value.bind(target) : value;
        },
      }) as EmorapyDatabase;

      const result = await next.load(faultyDatabase);
      return {
        result,
        injectedRows,
        rawBodyReadsAfterMismatch,
      } as const;
    };

    const beforeReceipt = await activeConnection.pool.query(
      `select * from shared_runtime_publications
        where fixture_namespace = $1 and operation_id = $2::uuid`,
      [published.fixtureNamespace, published.acquired.turn.operationId],
    );
    expect(beforeReceipt.rows).toHaveLength(1);
    const beforeMessages = await activeConnection.pool.query(
      `select id::text as id, version::text as version,
              message_sequence::text as message_sequence, display_content
         from room_messages
        where fixture_namespace = $1 and case_id = $2::uuid
          and id in ($3::uuid, $4::uuid)
        order by id`,
      [
        published.fixtureNamespace,
        published.fixture.caseId,
        published.triggerId,
        published.outputMessageId,
      ],
    );
    expect(beforeMessages.rows).toHaveLength(2);

    const mismatches = [
      {
        label: "native output hash",
        sourceId: published.outputMessageId,
      },
      {
        label: "Daniel native trigger hash after legacy publication",
        sourceId: published.triggerId,
      },
    ] as const;
    for (const mismatch of mismatches) {
      const observed = await loadWithHashMismatch(mismatch.sourceId);
      expect(observed.result.status, mismatch.label).toBe("unavailable");
      expect(observed.injectedRows, mismatch.label).toBe(1);
      expect(observed.rawBodyReadsAfterMismatch, mismatch.label).toBe(0);
    }

    const recovered = await next.load();
    expect(recovered.status).toBe("allowed");
    if (recovered.status !== "allowed") {
      throw new Error(
        `Expected the same Shared claim to recover after the hash fault, got ${recovered.status}.`,
      );
    }
    const expectedIds = [
      published.mayaMessageId,
      published.danielMessageId,
      legacy.mentionId,
      legacy.outputId,
      published.triggerId,
      published.appendedMayaMessageId,
      published.outputMessageId,
      next.triggerId,
    ];
    expect(recovered.messages.map(({ id }) => id)).toEqual(expectedIds);
    expect(recovered.messages.map(({ sourceRef }) => sourceRef)).toEqual(
      recovered.scope.dependencyRefs,
    );
    expect(
      recovered.messages.map(({ id, role, speakerId, content }) => ({
        id,
        role,
        speakerId,
        content,
      })),
    ).toEqual([
      {
        id: published.mayaMessageId,
        role: "user",
        speakerId: published.fixture.maya.id,
        content: published.mayaText,
      },
      {
        id: published.danielMessageId,
        role: "user",
        speakerId: published.fixture.daniel.id,
        content: published.danielText,
      },
      {
        id: legacy.mentionId,
        role: "user",
        speakerId: published.fixture.maya.id,
        content: legacy.mentionText,
      },
      {
        id: legacy.outputId,
        role: "assistant",
        speakerId: null,
        content: legacy.outputText,
      },
      {
        id: published.triggerId,
        role: "user",
        speakerId: published.fixture.daniel.id,
        content: published.triggerText,
      },
      {
        id: published.appendedMayaMessageId,
        role: "user",
        speakerId: published.fixture.maya.id,
        content: published.appendedMayaText,
      },
      {
        id: published.outputMessageId,
        role: "assistant",
        speakerId: null,
        content: published.replyText,
      },
      {
        id: next.triggerId,
        role: "user",
        speakerId: published.fixture.maya.id,
        content: next.triggerText,
      },
    ]);
    const afterReceipt = await activeConnection.pool.query(
      `select * from shared_runtime_publications
        where fixture_namespace = $1 and operation_id = $2::uuid`,
      [published.fixtureNamespace, published.acquired.turn.operationId],
    );
    const afterMessages = await activeConnection.pool.query(
      `select id::text as id, version::text as version,
              message_sequence::text as message_sequence, display_content
         from room_messages
        where fixture_namespace = $1 and case_id = $2::uuid
          and id in ($3::uuid, $4::uuid)
        order by id`,
      [
        published.fixtureNamespace,
        published.fixture.caseId,
        published.triggerId,
        published.outputMessageId,
      ],
    );
    expect(afterReceipt.rows).toEqual(beforeReceipt.rows);
    expect(afterMessages.rows).toEqual(beforeMessages.rows);
    expect(published.fetch).toHaveBeenCalledTimes(1);
  }, 120_000);

  it("rejects foreign native scope and simultaneous or future dependencies at the source mapper", async () => {
    const activeConnection = connection;
    if (!activeConnection) {
      throw new Error("Database connection is not initialized.");
    }
    const published = await createPublishedSharedReplyFixture({
      initialLegacyConversation: true,
    });
    const next = await prepareNextSharedContextClaim(published, {
      actor: "maya",
      requestLabel: "mapper-proof-boundaries",
    });
    const sourceView = await activeConnection.database.transaction(
      (transaction) =>
        loadSharedRuntimeSourceViewUsing(transaction, {
          fixtureNamespace: published.fixtureNamespace,
          principalId: next.actorId,
          turn: next.acquired.turn,
        }),
    );
    expect(sourceView.status).toBe("available");
    if (sourceView.status !== "available") {
      throw new Error(
        `Expected true Shared source metadata, got ${sourceView.status}.`,
      );
    }
    const mappingInput: SharedRuntimeSourceMappingInput =
      sourceView.mappingInput;
    expect(mapSharedRuntimeSourceView(mappingInput).status).toBe("mapped");
    const trueNativeProof = mappingInput.assistantProofs?.find(
      (proof) =>
        "executionKind" in proof &&
        proof.sourceRef.sourceId === published.outputMessageId,
    );
    if (!trueNativeProof || !("executionKind" in trueNativeProof)) {
      throw new Error("Expected the true native Shared publication proof.");
    }
    const nativeProof: SharedRuntimeSourceNativeAssistantProof =
      trueNativeProof;
    expect(nativeProof).toMatchObject({
      executionKind: "conversation_runtime",
      sourceRef: {
        threadId: next.roomId,
        sourceId: published.outputMessageId,
      },
      interventionId: published.acquired.turn.operationId,
      receipt: {
        fixtureNamespace: published.fixtureNamespace,
        caseId: published.fixture.caseId,
        roomId: next.roomId,
        trigger: { sourceId: published.triggerId },
        outputMessageId: published.outputMessageId,
      },
    });
    expect(
      nativeProof.receipt.dependencies.some(
        ({ sourceId }) => sourceId === published.triggerId,
      ),
    ).toBe(true);
    const positiveReceipt = sharedRuntimePublicationReceiptSchema.safeParse(
      nativeProof.receipt,
    );
    expect(positiveReceipt.success).toBe(true);

    const makeInputWithProof = (
      proof: SharedRuntimeSourceNativeAssistantProof,
    ): SharedRuntimeSourceMappingInput => {
      const cloned = structuredClone(mappingInput);
      const assistantProofs = (cloned.assistantProofs ?? []).map((candidate) =>
        "executionKind" in candidate &&
        candidate.sourceRef.sourceId === published.outputMessageId
          ? proof
          : candidate,
      );
      const rows = cloned.rows.map((row) =>
        row.id === published.outputMessageId
          ? {
              ...row,
              producing_model_compatibility_digest:
                proof.producingModelCompatibilityDigest,
            }
          : row,
      );
      return { ...cloned, rows, assistantProofs };
    };
    const proofWithReceipt = (
      receipt: SharedRuntimeSourceNativeAssistantProof["receipt"],
    ) => {
      const producingModelCompatibilityDigest =
        sharedRuntimePublicationProducerDigest(receipt);
      return {
        ...nativeProof,
        receipt,
        producingModelCompatibilityDigest,
      } satisfies SharedRuntimeSourceNativeAssistantProof;
    };
    const expectMapperRejection = (
      label: string,
      candidate: SharedRuntimeSourceMappingInput,
    ) =>
      expect(mapSharedRuntimeSourceView(candidate), label).toEqual({
        status: "unavailable",
        reason: "assistant_proof_not_connected",
      });

    const foreignRoomId = randomUUID();
    const foreignRoomReceipt = {
      ...nativeProof.receipt,
      roomId: foreignRoomId,
      threadId: foreignRoomId,
      trigger: {
        ...nativeProof.receipt.trigger,
        threadId: foreignRoomId,
      },
      dependencies: nativeProof.receipt.dependencies.map((dependency) => ({
        ...dependency,
        threadId: foreignRoomId,
      })),
      output: {
        ...nativeProof.receipt.output,
        threadId: foreignRoomId,
      },
    };
    expect(
      sharedRuntimePublicationReceiptSchema.safeParse(foreignRoomReceipt)
        .success,
      "internally consistent foreign Room receipt shape",
    ).toBe(true);
    expectMapperRejection(
      "foreign Room proof",
      makeInputWithProof(proofWithReceipt(foreignRoomReceipt)),
    );

    const sortedForeignIds = [randomUUID(), randomUUID()].sort();
    const foreignParticipants: [string, string] = [
      sortedForeignIds[0]!,
      sortedForeignIds[1]!,
    ];
    const foreignPairDependencies = nativeProof.receipt.dependencies.map(
      (dependency) =>
        dependency.author.kind === "human"
          ? {
              ...dependency,
              author: {
                ...dependency.author,
                actorId:
                  dependency.sourceId === nativeProof.receipt.trigger.sourceId
                    ? foreignParticipants[0]
                    : foreignParticipants[1],
              },
            }
          : dependency,
    );
    const foreignPairTrigger = foreignPairDependencies.find(
      ({ sourceId }) => sourceId === nativeProof.receipt.trigger.sourceId,
    );
    if (!foreignPairTrigger || foreignPairTrigger.author.kind !== "human") {
      throw new Error(
        "Expected the true human trigger in native dependencies.",
      );
    }
    const foreignPairReceipt = {
      ...nativeProof.receipt,
      actorId: foreignParticipants[0],
      participantUserIds: foreignParticipants,
      trigger: foreignPairTrigger,
      dependencies: foreignPairDependencies,
    };
    expect(
      sharedRuntimePublicationReceiptSchema.safeParse(foreignPairReceipt)
        .success,
      "internally consistent foreign participant pair receipt shape",
    ).toBe(true);
    expectMapperRejection(
      "foreign participant pair proof",
      makeInputWithProof(proofWithReceipt(foreignPairReceipt)),
    );

    const simultaneousOutputDependencyIndex =
      nativeProof.receipt.dependencies.findIndex(
        ({ sourceId }) => sourceId !== nativeProof.receipt.trigger.sourceId,
      );
    expect(simultaneousOutputDependencyIndex).toBeGreaterThanOrEqual(0);
    const simultaneousWithOutputReceipt = {
      ...nativeProof.receipt,
      dependencies: nativeProof.receipt.dependencies.map((dependency, index) =>
        index === simultaneousOutputDependencyIndex
          ? {
              ...dependency,
              seq: nativeProof.receipt.outputSequence,
            }
          : dependency,
      ),
    };
    expect(
      sharedRuntimePublicationReceiptSchema.safeParse(
        simultaneousWithOutputReceipt,
      ).success,
      "dependency at the generated output sequence rejected by receipt schema",
    ).toBe(false);
    expectMapperRejection(
      "simultaneous-with-output dependency proof",
      makeInputWithProof({
        ...nativeProof,
        receipt: simultaneousWithOutputReceipt,
      }),
    );

    const futureDependencyReceipt = {
      ...nativeProof.receipt,
      dependencies: nativeProof.receipt.dependencies.map((dependency, index) =>
        index === 0
          ? {
              ...dependency,
              seq: (BigInt(nativeProof.receipt.outputSequence) + 1n).toString(),
            }
          : dependency,
      ),
    };
    expect(
      sharedRuntimePublicationReceiptSchema.safeParse(futureDependencyReceipt)
        .success,
      "future native dependency rejected by receipt schema",
    ).toBe(false);
    expectMapperRejection(
      "future dependency proof",
      makeInputWithProof({ ...nativeProof, receipt: futureDependencyReceipt }),
    );
    expect(published.fetch).toHaveBeenCalledTimes(1);
  }, 120_000);

  it("keeps a Shared prefix stable across authors and appends, then invalidates it after withdrawal", async () => {
    const prepared = await createPreparedSharedReplyFixture({
      initialLegacyConversation: true,
    });
    const legacy = prepared.legacyPublication;
    if (!legacy) {
      throw new Error("Expected the true legacy Converse publication.");
    }

    const beforePublication = await prepareSharedPrefix(
      prepared.fixtureNamespace,
      prepared.fixture.daniel.id,
      prepared.acquired.turn,
      legacy.outputSequence,
    );
    expect(
      beforePublication.sourceRefs.map(({ sourceId }) => sourceId),
    ).toEqual([
      prepared.mayaMessageId,
      prepared.danielMessageId,
      legacy.mentionId,
      legacy.outputId,
    ]);
    expect(beforePublication.prefixDigest).toMatch(/^[a-f0-9]{64}$/);

    const published = await prepared.completePublication();
    const nativeOutputSequence = await readRoomMessageSequence(
      published,
      published.outputMessageId,
    );
    const maya = await prepareNextSharedContextClaim(published, {
      actor: "maya",
      requestLabel: "prefix-maya-legacy",
      requestText: `@Emorapy, verify the earlier shared prefix ${published.suffix}.`,
    });
    const mayaLegacyPrefix = await prepareSharedPrefix(
      published.fixtureNamespace,
      maya.actorId,
      maya.acquired.turn,
      legacy.outputSequence,
    );
    expect(mayaLegacyPrefix.sourceRefs).toEqual(beforePublication.sourceRefs);
    expect(mayaLegacyPrefix.prefixDigest).toBe(beforePublication.prefixDigest);

    const mayaNativePrefix = await prepareSharedPrefix(
      published.fixtureNamespace,
      maya.actorId,
      maya.acquired.turn,
      nativeOutputSequence,
    );
    const nativePrefixSourceIds = mayaNativePrefix.sourceRefs.map(
      ({ sourceId }) => sourceId,
    );
    expect(nativePrefixSourceIds).toEqual([
      published.mayaMessageId,
      published.danielMessageId,
      legacy.mentionId,
      legacy.outputId,
      published.triggerId,
      published.appendedMayaMessageId,
      published.outputMessageId,
    ]);
    const mayaStop = await maya.executionStore.stopOwnedPreparation({
      actorId: maya.actorId,
      turn: maya.acquired.turn,
      workerId: maya.workerId,
    });
    expect(mayaStop.status).toBe("finalized");

    const daniel = await prepareNextSharedContextClaim(published, {
      actor: "daniel",
      requestLabel: "prefix-daniel-native",
      requestText: `@Emorapy, continue from the shared native prefix ${published.suffix}.`,
    });
    const danielNativePrefix = await prepareSharedPrefix(
      published.fixtureNamespace,
      daniel.actorId,
      daniel.acquired.turn,
      nativeOutputSequence,
    );
    expect(danielNativePrefix.sourceRefs).toEqual(mayaNativePrefix.sourceRefs);
    expect(danielNativePrefix.prefixDigest).toBe(mayaNativePrefix.prefixDigest);
    const danielStop = await daniel.executionStore.stopOwnedPreparation({
      actorId: daniel.actorId,
      turn: daniel.acquired.turn,
      workerId: daniel.workerId,
    });
    expect(danielStop.status).toBe("finalized");

    const sourceResult = await connection!.pool.query<{
      version: string;
      future_use_version: string;
      future_use_state: string;
    }>(
      `select version::text as version,
              source_author_future_use_version::text as future_use_version,
              source_author_future_use_state as future_use_state
         from room_messages
        where fixture_namespace = $1 and case_id = $2::uuid
          and room_id = $3::uuid and id = $4::uuid`,
      [
        published.fixtureNamespace,
        published.fixture.caseId,
        published.acquired.turn.threadId,
        published.mayaMessageId,
      ],
    );
    expect(sourceResult.rows).toHaveLength(1);
    const source = sourceResult.rows[0];
    if (!source || source.future_use_state !== "eligible") {
      throw new Error("Expected Maya's original source to remain eligible.");
    }
    const futureUse = createRoomMessageFutureAiUseService({
      database: connection!.database,
      fixtureNamespace: published.fixtureNamespace,
      now: () => new Date(observedAt),
    });
    const withdrawal = await futureUse.withdrawFutureUse(
      published.fixture.maya.id,
      published.fixture.caseId,
      published.mayaMessageId,
      {
        expectedMessageVersion: Number(source.version),
        expectedFutureUseVersion: Number(source.future_use_version),
        expectedFutureUseState: "eligible",
        expectedCompatibilityRevision: sharedAiSourceTimeCompatibilityRevision,
        idempotencyKey: `shared-publication-${published.suffix}-prefix-withdraw-maya`,
      },
    );
    expect(withdrawal.withdrawal).toMatchObject({
      messageId: published.mayaMessageId,
      sourceAuthorFutureUseState: "withdrawn",
      transcriptVisibilityChanged: false,
    });

    const afterWithdrawal = await prepareNextSharedContextClaim(published, {
      actor: "maya",
      requestLabel: "prefix-after-withdrawal",
      requestText: `@Emorapy, continue with the remaining eligible history ${published.suffix}.`,
    });
    const changedNativePrefix = await prepareSharedPrefix(
      published.fixtureNamespace,
      afterWithdrawal.actorId,
      afterWithdrawal.acquired.turn,
      nativeOutputSequence,
    );
    const changedSourceIds = changedNativePrefix.sourceRefs.map(
      ({ sourceId }) => sourceId,
    );
    expect(changedSourceIds).toContain(published.danielMessageId);
    expect(changedSourceIds).toContain(published.triggerId);
    expect(changedSourceIds).not.toContain(published.mayaMessageId);
    expect(changedSourceIds).not.toContain(legacy.outputId);
    expect(changedSourceIds).not.toContain(published.outputMessageId);
    expect(changedNativePrefix.prefixDigest).not.toBe(
      mayaNativePrefix.prefixDigest,
    );
    const finalStop = await afterWithdrawal.executionStore.stopOwnedPreparation(
      {
        actorId: afterWithdrawal.actorId,
        turn: afterWithdrawal.acquired.turn,
        workerId: afterWithdrawal.workerId,
      },
    );
    expect(finalStop.status).toBe("finalized");
  }, 120_000);

  it("uses earlier Shared publications under a newer runtime and policy revision", async () => {
    const published = await createPublishedSharedReplyFixture({
      initialLegacyConversation: true,
    });
    const legacy = published.legacyPublication;
    if (!legacy) {
      throw new Error("Expected the true legacy Converse publication.");
    }
    const newRuntimeRevision = "shared-runtime-publication/2";
    const newPolicyRevision = "shared-policy-publication/2";
    const currentRoomService = createRoomService({
      database: connection!.database,
      fixtureNamespace: published.fixtureNamespace,
      cursorSecret: published.fixture.cursorSecret,
      now: () => new Date(observedAt),
      sourceTimeEnvironment: {
        mode: "enforced",
        expectedCompatibilityRevision: sharedAiSourceTimeCompatibilityRevision,
        selectorRevision: sharedAiSourceTimeSelectorRevision,
      },
      sharedRuntimeHistoryPolicy: "ecr_shared_history/1",
      sharedRuntimeAdmission: {
        runtimeRevision: newRuntimeRevision,
        policyRevision: newPolicyRevision,
      },
    });
    const next = await prepareNextSharedContextClaim(published, {
      actor: "maya",
      requestLabel: "new-runtime-policy-context",
      requestText: `@Emorapy, continue this Room under the updated runtime ${published.suffix}.`,
      roomService: currentRoomService,
    });
    expect(next.acquired.turn.runtimeRevision).toBe(newRuntimeRevision);
    expect(next.acquired.turn.policyRevision).toBe(newPolicyRevision);
    expect(published.acquired.turn.runtimeRevision).toBe(
      "shared-runtime-publication/1",
    );
    expect(published.acquired.turn.policyRevision).toBe(
      "shared-policy-publication/1",
    );
    expect(published.receipt.runtimeRevision).toBe(
      published.acquired.turn.runtimeRevision,
    );
    expect(published.receipt.policyRevision).toBe(
      published.acquired.turn.policyRevision,
    );

    const loaded = await next.load();
    expect(loaded.status).toBe("allowed");
    if (loaded.status !== "allowed") {
      throw new Error(
        `Expected earlier Shared publications under the new revisions, got ${loaded.status}.`,
      );
    }
    expect(loaded.messages.map(({ id }) => id)).toEqual([
      published.mayaMessageId,
      published.danielMessageId,
      legacy.mentionId,
      legacy.outputId,
      published.triggerId,
      published.appendedMayaMessageId,
      published.outputMessageId,
      next.triggerId,
    ]);
    expect(loaded.messages.map(({ sourceRef }) => sourceRef)).toEqual(
      loaded.scope.dependencyRefs,
    );
    expect(
      loaded.messages.map(({ id, role, speakerId, content }) => ({
        id,
        role,
        speakerId,
        content,
      })),
    ).toEqual([
      {
        id: published.mayaMessageId,
        role: "user",
        speakerId: published.fixture.maya.id,
        content: published.mayaText,
      },
      {
        id: published.danielMessageId,
        role: "user",
        speakerId: published.fixture.daniel.id,
        content: published.danielText,
      },
      {
        id: legacy.mentionId,
        role: "user",
        speakerId: published.fixture.maya.id,
        content: legacy.mentionText,
      },
      {
        id: legacy.outputId,
        role: "assistant",
        speakerId: null,
        content: legacy.outputText,
      },
      {
        id: published.triggerId,
        role: "user",
        speakerId: published.fixture.daniel.id,
        content: published.triggerText,
      },
      {
        id: published.appendedMayaMessageId,
        role: "user",
        speakerId: published.fixture.maya.id,
        content: published.appendedMayaText,
      },
      {
        id: published.outputMessageId,
        role: "assistant",
        speakerId: null,
        content: published.replyText,
      },
      {
        id: next.triggerId,
        role: "user",
        speakerId: published.fixture.maya.id,
        content: next.triggerText,
      },
    ]);
    const stopped = await next.executionStore.stopOwnedPreparation({
      actorId: next.actorId,
      turn: next.acquired.turn,
      workerId: next.workerId,
    });
    expect(stopped.status).toBe("finalized");
  }, 120_000);

  it("excludes withdrawn mixed-history descendants without reading their content", async () => {
    const published = await createPublishedSharedReplyFixture({
      initialLegacyConversation: true,
    });
    const legacy = published.legacyPublication;
    if (!legacy) {
      throw new Error("Expected the true legacy Converse publication.");
    }

    const sourceResult = await connection!.pool.query<{
      version: string;
      future_use_version: string;
      future_use_state: string;
    }>(
      `select version::text as version,
              source_author_future_use_version::text as future_use_version,
              source_author_future_use_state as future_use_state
         from room_messages
        where fixture_namespace = $1 and case_id = $2::uuid
          and room_id = $3::uuid and id = $4::uuid`,
      [
        published.fixtureNamespace,
        published.fixture.caseId,
        published.acquired.turn.threadId,
        published.mayaMessageId,
      ],
    );
    expect(sourceResult.rows).toHaveLength(1);
    const source = sourceResult.rows[0];
    if (!source || source.future_use_state !== "eligible") {
      throw new Error("Expected Maya's original source to remain eligible.");
    }

    const futureUse = createRoomMessageFutureAiUseService({
      database: connection!.database,
      fixtureNamespace: published.fixtureNamespace,
      now: () => new Date(observedAt),
    });
    const withdrawal = await futureUse.withdrawFutureUse(
      published.fixture.maya.id,
      published.fixture.caseId,
      published.mayaMessageId,
      {
        expectedMessageVersion: Number(source.version),
        expectedFutureUseVersion: Number(source.future_use_version),
        expectedFutureUseState: "eligible",
        expectedCompatibilityRevision: sharedAiSourceTimeCompatibilityRevision,
        idempotencyKey: `shared-publication-${published.suffix}-withdraw-first-human`,
      },
    );
    expect(withdrawal.withdrawal).toMatchObject({
      messageId: published.mayaMessageId,
      sourceAuthorFutureUseState: "withdrawn",
      transcriptVisibilityChanged: false,
    });

    const roomHistory = await published.roomService.getRoom(
      published.fixture.maya.id,
      published.fixture.caseId,
    );
    const historyById = new Map(
      roomHistory.messages.map((message) => [message.id, message]),
    );
    expect(historyById.get(published.mayaMessageId)?.text).toBe(
      published.mayaText,
    );
    expect(historyById.get(legacy.outputId)?.text).toBe(legacy.outputText);
    expect(historyById.get(published.outputMessageId)?.text).toBe(
      published.replyText,
    );

    const nextContext = await prepareNextSharedContextClaim(published);
    const observed = await captureRuntimeQueries((database) =>
      nextContext.load(database),
    );
    expect(observed.value.status).toBe("allowed");
    if (observed.value.status !== "allowed") {
      throw new Error(
        `Expected valid history after withdrawal, got ${observed.value.status}.`,
      );
    }
    const expectedVisibleSourceIds = [
      published.danielMessageId,
      legacy.mentionId,
      published.triggerId,
      published.appendedMayaMessageId,
      nextContext.triggerId,
    ];
    const excludedSourceIds = [
      published.mayaMessageId,
      legacy.outputId,
      published.outputMessageId,
    ];
    expect(observed.value.messages.map(({ id }) => id)).toEqual(
      expectedVisibleSourceIds,
    );
    expect(observed.value.messages.map(({ sourceRef }) => sourceRef)).toEqual(
      observed.value.scope.dependencyRefs,
    );
    const hashQueries = observed.queries.filter(isRoomMessageHashQuery);
    const bodyQueries = observed.queries.filter(isRoomMessageBodyReadQuery);
    const excludedHashQueryCount = hashQueries.filter((query) =>
      excludedSourceIds.some((id) => queryParametersContain(query, id)),
    ).length;
    const excludedBodyQueryCount = bodyQueries.filter((query) =>
      excludedSourceIds.some((id) => queryParametersContain(query, id)),
    ).length;
    expect(bodyQueries.length).toBeGreaterThan(0);
    expect(
      bodyQueries.filter((query) =>
        queryParametersContain(query, published.danielMessageId),
      ).length,
    ).toBeGreaterThan(0);
    expect(excludedHashQueryCount).toBe(0);
    expect(excludedBodyQueryCount).toBe(0);
  }, 120_000);

  it("keeps a valid mixed claim retryable after native publication metadata is unavailable", async () => {
    const published = await createPublishedSharedReplyFixture({
      initialLegacyConversation: true,
    });
    const legacy = published.legacyPublication;
    if (!legacy) {
      throw new Error("Expected the true legacy Converse publication.");
    }
    const nextContext = await prepareNextSharedContextClaim(published);
    const scopedPublicationSelect = (query: CapturedRuntimeQuery) =>
      /\bfrom\s+(?:public\.)?shared_runtime_publications\b/i.test(
        query.statement.replaceAll('"', "").replace(/\s+/g, " "),
      ) &&
      queryParametersContain(query, published.fixtureNamespace) &&
      queryParametersContain(query, nextContext.acquired.turn.threadId);
    const attemptsBeforeRetry = await connection!.pool.query<{
      count: string;
    }>(
      `select count(*)::text as count
         from provider_exposure_attempts
        where fixture_namespace = $1`,
      [published.fixtureNamespace],
    );

    const unavailable = await captureRuntimeQueries(
      (database) => nextContext.load(database),
      scopedPublicationSelect,
    );
    const publicationSelectCount = unavailable.queries.filter(
      scopedPublicationSelect,
    ).length;
    expect(unavailable.injectedFailures()).toBe(1);
    expect(publicationSelectCount).toBe(1);
    expect(unavailable.value.status).toBe("unavailable");
    const failedHashQueries = unavailable.queries.filter(
      isRoomMessageHashQuery,
    );
    const failedBodyQueries = unavailable.queries.filter(
      isRoomMessageBodyReadQuery,
    );
    expect(failedHashQueries.length).toBe(0);
    expect(failedBodyQueries.length).toBe(0);

    const recovered = await nextContext.load();
    expect(recovered.status).toBe("allowed");
    if (recovered.status !== "allowed") {
      throw new Error(
        `Expected the same claim to recover, got ${recovered.status}.`,
      );
    }
    expect(recovered.messages.map(({ id }) => id)).toEqual([
      published.mayaMessageId,
      published.danielMessageId,
      legacy.mentionId,
      legacy.outputId,
      published.triggerId,
      published.appendedMayaMessageId,
      published.outputMessageId,
      nextContext.triggerId,
    ]);
    expect(published.fetch).toHaveBeenCalledTimes(1);
    const attemptsAfterRecovery = await connection!.pool.query<{
      count: string;
    }>(
      `select count(*)::text as count
         from provider_exposure_attempts
        where fixture_namespace = $1`,
      [published.fixtureNamespace],
    );
    expect(attemptsAfterRecovery.rows).toEqual(attemptsBeforeRetry.rows);
  }, 120_000);

  it("does not publish an SDK reply without a durable first terminal", async () => {
    const prepared = await createPreparedSharedReplyFixture(
      {},
      "without_finish",
    );
    expect(prepared.loopResult.core).toMatchObject({
      status: "completed",
      providerCallCount: 1,
      assistantText: prepared.replyText,
      stopReason: null,
    });
    expect(prepared.fetch).toHaveBeenCalledTimes(1);
    expect(prepared.finishResults).toHaveLength(0);
    expect(prepared.beforePublishAttempt.receipt.firstTerminal).toBeNull();
    const effectsBeforePublish = await readPublicationEffectCounts({
      fixtureNamespace: prepared.fixtureNamespace,
      caseId: prepared.fixture.caseId,
      roomId: prepared.acquired.turn.threadId,
      operationId: prepared.acquired.turn.operationId,
      attemptId: prepared.firstDispatch.receipt.admission.attemptId,
    });
    expect(effectsBeforePublish).toEqual({
      receipts: [{ count: "0" }],
      facilitatorMessages: [{ count: "0" }],
      savedEvents: [{ count: "0" }],
      bindings: [{ count: "0" }],
    });
    const reservationBeforePublish = await prepared.readReservationSnapshot();

    const result = await prepared.publicationPort.publish(
      prepared.publishInput,
    );
    expect(result).toEqual({ status: "conflict" });
    expect(prepared.fetch).toHaveBeenCalledTimes(1);
    const attemptAfterPublish = await prepared.attemptService.read({
      operationId: prepared.acquired.turn.operationId,
      nodeId: prepared.registered.receipt.firstNode.nodeId,
    });
    expect(attemptAfterPublish.status).toBe("found");
    if (attemptAfterPublish.status !== "found") {
      throw new Error(
        `Expected native attempt, got ${attemptAfterPublish.status}.`,
      );
    }
    expect(attemptAfterPublish.receipt.firstTerminal).toBeNull();
    expect(attemptAfterPublish.receipt.publicationBinding).toBeNull();
    expect(await prepared.readReservationSnapshot()).toEqual(
      reservationBeforePublish,
    );
    await expectNativeTerminalAndAttemptCountUnchanged(prepared);
    expect(
      await readPublicationEffectCounts({
        fixtureNamespace: prepared.fixtureNamespace,
        caseId: prepared.fixture.caseId,
        roomId: prepared.acquired.turn.threadId,
        operationId: prepared.acquired.turn.operationId,
        attemptId: prepared.firstDispatch.receipt.admission.attemptId,
      }),
    ).toEqual(effectsBeforePublish);
    const rooms = await Promise.all([
      prepared.fixture.room.getRoom(
        prepared.fixture.maya.id,
        prepared.fixture.caseId,
      ),
      prepared.fixture.room.getRoom(
        prepared.fixture.daniel.id,
        prepared.fixture.caseId,
      ),
    ]);
    for (const room of rooms) {
      expect(
        room.messages.some(
          ({ authorType }) => authorType === "shared_facilitator",
        ),
      ).toBe(false);
    }
  }, 120_000);

  it("does not promote a reply recorded only as a late observation", async () => {
    const prepared = await createPreparedSharedReplyFixture(
      {},
      "recovery_first",
    );
    expect(prepared.loopResult.core).toMatchObject({
      status: "stopped",
      providerCallCount: 1,
      stopReason: "outcome_not_accepted",
    });
    expect(prepared.recoveryResults).toHaveLength(1);
    expect(prepared.finishResults).toMatchObject([
      {
        status: "recorded",
        disposition: "late_observation",
        event: { sequence: 2, kind: "observation" },
      },
    ]);
    expect(prepared.beforePublishAttempt.receipt.firstTerminal).toMatchObject({
      sequence: 1,
      payload: { source: "recovery", reason: "recovery_without_result" },
    });
    expect(prepared.fetch).toHaveBeenCalledTimes(1);
    const eventRowsBeforePublish = await connection!.pool.query<{
      sequence: string;
      kind: string;
      source: string | null;
    }>(
      `select sequence::text as sequence, kind, payload ->> 'source' as source
         from provider_runtime_attempt_events
        where fixture_namespace = $1 and attempt_id = $2::uuid
        order by sequence`,
      [
        prepared.fixtureNamespace,
        prepared.firstDispatch.receipt.admission.attemptId,
      ],
    );
    expect(eventRowsBeforePublish.rows).toEqual([
      { sequence: "0", kind: "admission", source: null },
      { sequence: "1", kind: "result", source: "recovery" },
      { sequence: "2", kind: "observation", source: "provider" },
    ]);
    const effectsBeforePublish = await readPublicationEffectCounts({
      fixtureNamespace: prepared.fixtureNamespace,
      caseId: prepared.fixture.caseId,
      roomId: prepared.acquired.turn.threadId,
      operationId: prepared.acquired.turn.operationId,
      attemptId: prepared.firstDispatch.receipt.admission.attemptId,
    });
    expect(effectsBeforePublish).toEqual({
      receipts: [{ count: "0" }],
      facilitatorMessages: [{ count: "0" }],
      savedEvents: [{ count: "0" }],
      bindings: [{ count: "0" }],
    });
    const reservationBeforePublish = await prepared.readReservationSnapshot();

    const result = await prepared.publicationPort.publish(
      prepared.publishInput,
    );
    expect(result).toEqual({ status: "conflict" });
    expect(prepared.fetch).toHaveBeenCalledTimes(1);
    const attemptAfterPublish = await prepared.attemptService.read({
      operationId: prepared.acquired.turn.operationId,
      nodeId: prepared.registered.receipt.firstNode.nodeId,
    });
    expect(attemptAfterPublish.status).toBe("found");
    if (attemptAfterPublish.status !== "found") {
      throw new Error(
        `Expected native attempt, got ${attemptAfterPublish.status}.`,
      );
    }
    expect(attemptAfterPublish.receipt.firstTerminal).toEqual(
      prepared.beforePublishAttempt.receipt.firstTerminal,
    );
    expect(attemptAfterPublish.receipt.publicationBinding).toBeNull();
    expect(await prepared.readReservationSnapshot()).toEqual(
      reservationBeforePublish,
    );
    const eventRowsAfterPublish = await connection!.pool.query<{
      sequence: string;
      kind: string;
      source: string | null;
    }>(
      `select sequence::text as sequence, kind, payload ->> 'source' as source
         from provider_runtime_attempt_events
        where fixture_namespace = $1 and attempt_id = $2::uuid
        order by sequence`,
      [
        prepared.fixtureNamespace,
        prepared.firstDispatch.receipt.admission.attemptId,
      ],
    );
    expect(eventRowsAfterPublish.rows).toEqual(eventRowsBeforePublish.rows);
    expect(
      await readPublicationEffectCounts({
        fixtureNamespace: prepared.fixtureNamespace,
        caseId: prepared.fixture.caseId,
        roomId: prepared.acquired.turn.threadId,
        operationId: prepared.acquired.turn.operationId,
        attemptId: prepared.firstDispatch.receipt.admission.attemptId,
      }),
    ).toEqual(effectsBeforePublish);
  }, 120_000);

  it("denies another Room participant from publishing the native reply", async () => {
    const prepared = await createPreparedSharedReplyFixture();
    const effectsBeforePublish = await readPublicationEffectCounts({
      fixtureNamespace: prepared.fixtureNamespace,
      caseId: prepared.fixture.caseId,
      roomId: prepared.acquired.turn.threadId,
      operationId: prepared.acquired.turn.operationId,
      attemptId: prepared.firstDispatch.receipt.admission.attemptId,
    });
    const reservationBeforePublish = await prepared.readReservationSnapshot();

    const result = await prepared.publicationPort.publish({
      ...prepared.publishInput,
      principalId: prepared.fixture.maya.id,
    });

    expect(result).toEqual({ status: "denied" });
    expect(prepared.fetch).toHaveBeenCalledTimes(1);
    expect(await prepared.readReservationSnapshot()).toEqual(
      reservationBeforePublish,
    );
    await expectNativeTerminalAndAttemptCountUnchanged(prepared);
    expect(
      await readPublicationEffectCounts({
        fixtureNamespace: prepared.fixtureNamespace,
        caseId: prepared.fixture.caseId,
        roomId: prepared.acquired.turn.threadId,
        operationId: prepared.acquired.turn.operationId,
        attemptId: prepared.firstDispatch.receipt.admission.attemptId,
      }),
    ).toEqual(effectsBeforePublish);
    const operation = await connection!.pool.query<{ state: string }>(
      `select state::text as state
         from shared_runtime_operations
        where fixture_namespace = $1 and operation_id = $2::uuid`,
      [prepared.fixtureNamespace, prepared.acquired.turn.operationId],
    );
    expect(operation.rows).toEqual([{ state: "effect_pending" }]);
  }, 120_000);

  it("rejects a complete publication tuple from another real Room", async () => {
    const original = await createPreparedSharedReplyFixture();
    const foreign = await createPreparedSharedReplyFixture();
    const originalEffects = await readPublicationEffectCounts({
      fixtureNamespace: original.fixtureNamespace,
      caseId: original.fixture.caseId,
      roomId: original.acquired.turn.threadId,
      operationId: original.acquired.turn.operationId,
      attemptId: original.firstDispatch.receipt.admission.attemptId,
    });
    const foreignEffects = await readPublicationEffectCounts({
      fixtureNamespace: foreign.fixtureNamespace,
      caseId: foreign.fixture.caseId,
      roomId: foreign.acquired.turn.threadId,
      operationId: foreign.acquired.turn.operationId,
      attemptId: foreign.firstDispatch.receipt.admission.attemptId,
    });
    expect(originalEffects).toEqual({
      receipts: [{ count: "0" }],
      facilitatorMessages: [{ count: "0" }],
      savedEvents: [{ count: "0" }],
      bindings: [{ count: "0" }],
    });
    expect(foreignEffects).toEqual(originalEffects);

    const result = await original.publicationPort.publish({
      ...original.publishInput,
      scope: foreign.publishInput.scope,
      snapshot: foreign.publishInput.snapshot,
      readStamp: foreign.publishInput.readStamp,
    });

    expect(result).toEqual({ status: "conflict" });
    expect(original.fetch).toHaveBeenCalledTimes(1);
    expect(foreign.fetch).toHaveBeenCalledTimes(1);
    expect(await original.readReservationSnapshot()).toEqual(
      original.reservationAfterProviderHandling,
    );
    expect(await foreign.readReservationSnapshot()).toEqual(
      foreign.reservationAfterProviderHandling,
    );
    await expectNativeTerminalAndAttemptCountUnchanged(original);
    await expectNativeTerminalAndAttemptCountUnchanged(foreign);
    expect(
      await readPublicationEffectCounts({
        fixtureNamespace: original.fixtureNamespace,
        caseId: original.fixture.caseId,
        roomId: original.acquired.turn.threadId,
        operationId: original.acquired.turn.operationId,
        attemptId: original.firstDispatch.receipt.admission.attemptId,
      }),
    ).toEqual(originalEffects);
    expect(
      await readPublicationEffectCounts({
        fixtureNamespace: foreign.fixtureNamespace,
        caseId: foreign.fixture.caseId,
        roomId: foreign.acquired.turn.threadId,
        operationId: foreign.acquired.turn.operationId,
        attemptId: foreign.firstDispatch.receipt.admission.attemptId,
      }),
    ).toEqual(foreignEffects);
    const operationStates = await Promise.all([
      connection!.pool.query<{ state: string }>(
        `select state::text as state
           from shared_runtime_operations
          where fixture_namespace = $1 and operation_id = $2::uuid`,
        [original.fixtureNamespace, original.acquired.turn.operationId],
      ),
      connection!.pool.query<{ state: string }>(
        `select state::text as state
           from shared_runtime_operations
          where fixture_namespace = $1 and operation_id = $2::uuid`,
        [foreign.fixtureNamespace, foreign.acquired.turn.operationId],
      ),
    ]);
    expect(operationStates.map(({ rows }) => rows)).toEqual([
      [{ state: "effect_pending" }],
      [{ state: "effect_pending" }],
    ]);
  }, 120_000);

  it("rejects publication after a true source author withdrawal", async () => {
    const prepared = await createPreparedSharedReplyFixture();
    const sourceResult = await connection!.pool.query<{
      version: string;
      future_use_version: string;
      future_use_state: string;
    }>(
      `select version::text as version,
              source_author_future_use_version::text as future_use_version,
              source_author_future_use_state as future_use_state
         from room_messages
        where fixture_namespace = $1 and case_id = $2::uuid
          and room_id = $3::uuid and id = $4::uuid`,
      [
        prepared.fixtureNamespace,
        prepared.fixture.caseId,
        prepared.acquired.turn.threadId,
        prepared.mayaMessageId,
      ],
    );
    expect(sourceResult.rows).toHaveLength(1);
    const source = sourceResult.rows[0];
    if (!source || source.future_use_state !== "eligible") {
      throw new Error(
        "Expected Maya's true eligible source before withdrawal.",
      );
    }
    expect(Number.isSafeInteger(Number(source.version))).toBe(true);
    expect(Number.isSafeInteger(Number(source.future_use_version))).toBe(true);
    const effectsBeforePublish = await readPublicationEffectCounts({
      fixtureNamespace: prepared.fixtureNamespace,
      caseId: prepared.fixture.caseId,
      roomId: prepared.acquired.turn.threadId,
      operationId: prepared.acquired.turn.operationId,
      attemptId: prepared.firstDispatch.receipt.admission.attemptId,
    });
    expect(effectsBeforePublish).toEqual({
      receipts: [{ count: "0" }],
      facilitatorMessages: [{ count: "0" }],
      savedEvents: [{ count: "0" }],
      bindings: [{ count: "0" }],
    });
    const reservationBeforePublish = await prepared.readReservationSnapshot();

    const futureUse = createRoomMessageFutureAiUseService({
      database: connection!.database,
      fixtureNamespace: prepared.fixtureNamespace,
      now: () => new Date(observedAt),
    });
    const withdrawal = await futureUse.withdrawFutureUse(
      prepared.fixture.maya.id,
      prepared.fixture.caseId,
      prepared.mayaMessageId,
      {
        expectedMessageVersion: Number(source.version),
        expectedFutureUseVersion: Number(source.future_use_version),
        expectedFutureUseState: "eligible",
        expectedCompatibilityRevision: sharedAiSourceTimeCompatibilityRevision,
        idempotencyKey: `shared-publication-${prepared.suffix}-withdraw-maya`,
      },
    );
    expect(withdrawal.withdrawal).toMatchObject({
      messageId: prepared.mayaMessageId,
      sourceAuthorFutureUseState: "withdrawn",
      transcriptVisibilityChanged: false,
    });

    const result = await prepared.publicationPort.publish(
      prepared.publishInput,
    );

    expect(result).toEqual({ status: "authority_changed" });
    expect(prepared.fetch).toHaveBeenCalledTimes(1);
    expect(await prepared.readReservationSnapshot()).toEqual(
      reservationBeforePublish,
    );
    expect(
      await readPublicationEffectCounts({
        fixtureNamespace: prepared.fixtureNamespace,
        caseId: prepared.fixture.caseId,
        roomId: prepared.acquired.turn.threadId,
        operationId: prepared.acquired.turn.operationId,
        attemptId: prepared.firstDispatch.receipt.admission.attemptId,
      }),
    ).toEqual(effectsBeforePublish);
    const sourceAfterWithdrawal = await connection!.pool.query<{
      version: string;
      future_use_version: string;
      future_use_state: string;
      display_content: string;
    }>(
      `select version::text as version,
              source_author_future_use_version::text as future_use_version,
              source_author_future_use_state as future_use_state,
              display_content
         from room_messages
        where fixture_namespace = $1 and case_id = $2::uuid
          and room_id = $3::uuid and id = $4::uuid`,
      [
        prepared.fixtureNamespace,
        prepared.fixture.caseId,
        prepared.acquired.turn.threadId,
        prepared.mayaMessageId,
      ],
    );
    expect(sourceAfterWithdrawal.rows).toEqual([
      {
        version: source.version,
        future_use_version: String(Number(source.future_use_version) + 1),
        future_use_state: "withdrawn",
        display_content: prepared.mayaText,
      },
    ]);
  }, 120_000);

  it("rolls back a colliding Room event and retries the same reply", async () => {
    const prepared = await createPreparedSharedReplyFixture();
    const existingEventResult = await connection!.pool.query<{
      event_id: string;
    }>(
      `select id::text as event_id
         from room_domain_events
        where fixture_namespace = $1 and case_id = $2::uuid
        order by created_at, id
        limit 1`,
      [prepared.fixtureNamespace, prepared.fixture.caseId],
    );
    expect(existingEventResult.rows).toHaveLength(1);
    const existingEvent = existingEventResult.rows[0];
    if (!existingEvent) {
      throw new Error("Expected a real Room event for the collision fixture.");
    }

    const readMutationSnapshot = async () => {
      const rows = await connection!.pool.query<{
        operation_state: string;
        operation_updated_at: string;
        intervention_status: string;
        intervention_output: unknown;
        intervention_completed_at: string | null;
        intervention_display_message_id: string | null;
        case_version: string;
        room_message_sequence: string;
      }>(
        `select operation.state::text as operation_state,
                operation.updated_at::text as operation_updated_at,
                intervention.status::text as intervention_status,
                intervention.output as intervention_output,
                intervention.completed_at::text as intervention_completed_at,
                intervention.display_message_id::text as intervention_display_message_id,
                repair_case.version::text as case_version,
                room.message_sequence::text as room_message_sequence
           from shared_runtime_operations as operation
           join ai_interventions as intervention
             on intervention.fixture_namespace = operation.fixture_namespace
            and intervention.id = operation.operation_id
           join repair_cases as repair_case
             on repair_case.fixture_namespace = operation.fixture_namespace
            and repair_case.id = operation.case_id
           join relationship_rooms as room
             on room.fixture_namespace = operation.fixture_namespace
            and room.id = operation.room_id
          where operation.fixture_namespace = $1
            and operation.operation_id = $2::uuid`,
        [prepared.fixtureNamespace, prepared.acquired.turn.operationId],
      );
      if (rows.rows.length !== 1) {
        throw new Error("Expected one operation/Room snapshot for rollback.");
      }
      const attempt = await prepared.attemptService.read({
        operationId: prepared.acquired.turn.operationId,
        nodeId: prepared.registered.receipt.firstNode.nodeId,
      });
      if (attempt.status !== "found") {
        throw new Error(`Expected native attempt, got ${attempt.status}.`);
      }
      const attemptCount = await connection!.pool.query<{ count: string }>(
        `select count(*)::text as count
           from provider_exposure_attempts
          where fixture_namespace = $1 and graph_id = $2::uuid`,
        [prepared.fixtureNamespace, prepared.registered.receipt.graphId],
      );
      return {
        operationAndRoom: rows.rows,
        effects: await readPublicationEffectCounts({
          fixtureNamespace: prepared.fixtureNamespace,
          caseId: prepared.fixture.caseId,
          roomId: prepared.acquired.turn.threadId,
          operationId: prepared.acquired.turn.operationId,
          attemptId: prepared.firstDispatch.receipt.admission.attemptId,
        }),
        reservation: await prepared.readReservationSnapshot(),
        attempt: {
          firstTerminal: attempt.receipt.firstTerminal,
          publicationBinding: attempt.receipt.publicationBinding,
          nativeState: attempt.nativeState,
        },
        attemptCount: attemptCount.rows,
      };
    };

    const beforeCollision = await readMutationSnapshot();
    expect(beforeCollision.operationAndRoom).toHaveLength(1);
    expect(beforeCollision.operationAndRoom[0]).toMatchObject({
      operation_state: "effect_pending",
      intervention_status: "pending",
      intervention_output: null,
      intervention_completed_at: null,
      intervention_display_message_id: null,
    });
    let createIdCalls = 0;
    const collisionPort = prepared.createPort(() => {
      createIdCalls += 1;
      if (createIdCalls === 3) return existingEvent.event_id;
      return randomUUID();
    });
    const collisionResult = await collisionPort.publish(prepared.publishInput);
    expect(collisionResult).toEqual({ status: "conflict" });
    expect(createIdCalls).toBe(3);
    expect(await readMutationSnapshot()).toEqual(beforeCollision);
    expect(prepared.fetch).toHaveBeenCalledTimes(1);

    const retryPort = prepared.createPort();
    const retried = await retryPort.publish(prepared.publishInput);
    expect(retried.status).toBe("published");
    if (retried.status !== "published") {
      throw new Error(
        `Expected same-outcome retry to publish, got ${retried.status}.`,
      );
    }
    const replayed = await retryPort.publish(prepared.publishInput);
    expect(replayed.status).toBe("replayed");
    if (replayed.status !== "replayed") {
      throw new Error(`Expected retry replay, got ${replayed.status}.`);
    }
    expect(replayed.receipt).toEqual(retried.receipt);
    expect(replayed.outputMessageId).toBe(retried.outputMessageId);
    expect(prepared.fetch).toHaveBeenCalledTimes(1);
    expect(await prepared.readReservationSnapshot()).toEqual(
      prepared.reservationAfterProviderHandling,
    );
    expect(
      await readPublicationEffectCounts({
        fixtureNamespace: prepared.fixtureNamespace,
        caseId: prepared.fixture.caseId,
        roomId: prepared.acquired.turn.threadId,
        operationId: prepared.acquired.turn.operationId,
        attemptId: prepared.firstDispatch.receipt.admission.attemptId,
      }),
    ).toEqual({
      receipts: [{ count: "1" }],
      facilitatorMessages: [{ count: "1" }],
      savedEvents: [{ count: "1" }],
      bindings: [{ count: "1" }],
    });
  }, 120_000);

  it("publishes once when two rebuilt ports race the same outcome", async () => {
    const prepared = await createPreparedSharedReplyFixture();
    const before = await readPublicationEffectCounts({
      fixtureNamespace: prepared.fixtureNamespace,
      caseId: prepared.fixture.caseId,
      roomId: prepared.acquired.turn.threadId,
      operationId: prepared.acquired.turn.operationId,
      attemptId: prepared.firstDispatch.receipt.admission.attemptId,
    });
    expect(before).toEqual({
      receipts: [{ count: "0" }],
      facilitatorMessages: [{ count: "0" }],
      savedEvents: [{ count: "0" }],
      bindings: [{ count: "0" }],
    });
    const reservationBefore = await prepared.readReservationSnapshot();
    const [first, second] = await Promise.all([
      prepared.createPort().publish(prepared.publishInput),
      prepared.createPort().publish(prepared.publishInput),
    ]);
    const results = [first, second];
    const published = results.filter((result) => result.status === "published");
    const replayed = results.filter((result) => result.status === "replayed");
    expect(published).toHaveLength(1);
    expect(replayed).toHaveLength(1);
    const publishedResult = published[0];
    const replayedResult = replayed[0];
    if (
      publishedResult?.status !== "published" ||
      replayedResult?.status !== "replayed"
    ) {
      throw new Error("Expected one published result and one replay result.");
    }
    expect(replayedResult.receipt).toEqual(publishedResult.receipt);
    expect(replayedResult.outputMessageId).toBe(
      publishedResult.outputMessageId,
    );
    expect(prepared.fetch).toHaveBeenCalledTimes(1);
    expect(await prepared.readReservationSnapshot()).toEqual(reservationBefore);
    await expectNativeTerminalAndAttemptCountUnchanged(prepared);
    expect(
      await readPublicationEffectCounts({
        fixtureNamespace: prepared.fixtureNamespace,
        caseId: prepared.fixture.caseId,
        roomId: prepared.acquired.turn.threadId,
        operationId: prepared.acquired.turn.operationId,
        attemptId: prepared.firstDispatch.receipt.admission.attemptId,
      }),
    ).toEqual({
      receipts: [{ count: "1" }],
      facilitatorMessages: [{ count: "1" }],
      savedEvents: [{ count: "1" }],
      bindings: [{ count: "1" }],
    });
    const operation = await connection!.pool.query<{ state: string }>(
      `select state::text as state
         from shared_runtime_operations
        where fixture_namespace = $1 and operation_id = $2::uuid`,
      [prepared.fixtureNamespace, prepared.acquired.turn.operationId],
    );
    expect(operation.rows).toEqual([{ state: "completed" }]);
  }, 120_000);

  it("publishes a Direct Mention under a true Guide charter", async () => {
    const result = await createPublishedSharedReplyFixture({
      initialCharterMode: "guide",
    });
    const rooms = await Promise.all([
      result.fixture.room.getRoom(
        result.fixture.maya.id,
        result.fixture.caseId,
      ),
      result.fixture.room.getRoom(
        result.fixture.daniel.id,
        result.fixture.caseId,
      ),
    ]);
    for (const room of rooms) {
      const reply = room.messages.find(
        ({ id }) => id === result.outputMessageId,
      );
      expect(reply).toMatchObject({
        authorType: "shared_facilitator",
        text: result.replyText,
        intervention: {
          id: result.acquired.turn.operationId,
          charterMode: "guide",
          timing: "direct_request",
          outputType: "conversation_reply",
        },
      });
    }
    expect(result.fetch).toHaveBeenCalledTimes(1);
  }, 120_000);

  it("keeps a published reply readable after one participant changes to Human Only", async () => {
    const result = await createPublishedSharedReplyFixture();
    const currentRoom = await result.fixture.room.getRoom(
      result.fixture.maya.id,
      result.fixture.caseId,
    );
    const listen = await result.roomService.proposeCharter(
      result.fixture.maya.id,
      result.fixture.caseId,
      {
        mode: "listen",
        triggerIds: [],
        expectedRoomVersion: currentRoom.roomVersion,
        expectedEffectiveCharterVersion: currentRoom.charter.version,
        expectedPendingCharterVersion: null,
        idempotencyKey: `shared-publication-${result.suffix}-listen-after-publish`,
      },
    );
    expect(listen.room.charter.mode).toBe("listen");

    const readback = await result.publicationPort.read({
      principalId: result.fixture.daniel.id,
      threadId: result.acquired.turn.threadId,
      operationId: result.acquired.turn.operationId,
    });
    expect(readback.status).toBe("found");
    if (readback.status !== "found") {
      throw new Error(
        `Expected original published reply, got ${readback.status}.`,
      );
    }
    expect(readback.receipt).toEqual(result.receipt);
    expect(readback.outputMessageId).toBe(result.outputMessageId);

    const replay = await result.publicationPort.publish(result.publishInput);
    expect(replay.status).toBe("replayed");
    if (replay.status !== "replayed") {
      throw new Error(
        `Expected original publication replay, got ${replay.status}.`,
      );
    }
    expect(replay.receipt).toEqual(result.receipt);
    expect(replay.outputMessageId).toBe(result.outputMessageId);
    expect(result.fetch).toHaveBeenCalledTimes(1);

    const rooms = await Promise.all([
      result.fixture.room.getRoom(
        result.fixture.maya.id,
        result.fixture.caseId,
      ),
      result.fixture.room.getRoom(
        result.fixture.daniel.id,
        result.fixture.caseId,
      ),
    ]);
    for (const room of rooms) {
      expect(
        room.messages.filter(({ id }) => id === result.outputMessageId),
      ).toHaveLength(1);
      expect(
        room.messages.find(({ id }) => id === result.outputMessageId),
      ).toMatchObject({
        authorType: "shared_facilitator",
        text: result.replyText,
      });
      expect(
        room.messages.find(({ id }) => id === result.triggerId),
      ).toMatchObject({
        facilitatorRequestStatus: "published",
        text: result.triggerText,
      });
    }

    const publicationRows = await connection!.pool.query<{
      receipt_id: string;
      operation_id: string;
      output_message_id: string;
    }>(
      `select receipt_id::text as receipt_id,
              operation_id::text as operation_id,
              output_message_id::text as output_message_id
         from shared_runtime_publications
        where fixture_namespace = $1 and operation_id = $2::uuid`,
      [result.fixtureNamespace, result.acquired.turn.operationId],
    );
    expect(publicationRows.rows).toEqual(result.publicationReceipts);
    const savedEvents = await connection!.pool.query<{
      event_type: string;
      message_id: string;
    }>(
      `select event_type, message_id::text as message_id
         from room_domain_events
        where fixture_namespace = $1 and case_id = $2::uuid
          and message_id = $3::uuid and event_type = 'room_message.saved'`,
      [result.fixtureNamespace, result.fixture.caseId, result.outputMessageId],
    );
    expect(savedEvents.rows).toEqual(result.savedEvents);
    const nativeBindings = await connection!.pool.query<{
      publication_kind: string;
      publication_receipt_id: string;
      result_event_digest: string;
    }>(
      `select publication_kind,
              publication_receipt_id::text as publication_receipt_id,
              result_event_digest
         from provider_runtime_publication_bindings
        where fixture_namespace = $1 and attempt_id = $2::uuid`,
      [
        result.fixtureNamespace,
        result.firstDispatch.receipt.admission.attemptId,
      ],
    );
    expect(nativeBindings.rows).toEqual(result.expectedNativeBinding);
    expect(await result.readReservationSnapshot()).toEqual(
      result.reservationAfterFirstTerminal,
    );
    const attempts = await connection!.pool.query<{ count: string }>(
      `select count(*)::text as count
         from provider_exposure_attempts
        where fixture_namespace = $1 and graph_id = $2::uuid`,
      [result.fixtureNamespace, result.registered.receipt.graphId],
    );
    expect(attempts.rows).toEqual(result.attemptCountAfterReplay);
  }, 120_000);

  it("denies publication reads and replay while a real safety hold is active", async () => {
    const result = await createPublishedSharedReplyFixture();
    const safetyConnection = connection;
    if (!safetyConnection) {
      throw new Error("Database connection is not initialized.");
    }
    const safety = createSafetyService({
      database: safetyConnection.database,
      fixtureNamespace: result.fixtureNamespace,
      now: () => new Date(observedAt),
    });
    const beforeHoldRoom = await result.fixture.room.getRoom(
      result.fixture.maya.id,
      result.fixture.caseId,
    );
    const opened = await safety.openCheck(
      result.fixture.maya.id,
      result.fixture.caseId,
      {
        expectedCaseVersion: beforeHoldRoom.roomVersion,
        idempotencyKey: `shared-publication-${result.suffix}-safety-open`,
      },
    );
    const check = opened.safety.check;
    if (!check) throw new Error("Expected the true owner safety check.");
    const readPublicationRows = () =>
      safetyConnection.pool.query(
        `select * from shared_runtime_publications
          where fixture_namespace = $1 and operation_id = $2::uuid`,
        [result.fixtureNamespace, result.acquired.turn.operationId],
      );
    const readPublishedMessage = () =>
      safetyConnection.pool.query(
        `select id::text as id, room_id::text as room_id,
                case_id::text as case_id, author_type::text as author_type,
                author_user_id::text as author_user_id, message_type,
                version::text as version, message_sequence::text as message_sequence,
                display_content
           from room_messages
          where fixture_namespace = $1 and id = $2::uuid`,
        [result.fixtureNamespace, result.outputMessageId],
      );
    const publicationRowsBeforeHold = await readPublicationRows();
    expect(publicationRowsBeforeHold.rows).toHaveLength(1);
    const publishedMessageBeforeHold = await readPublishedMessage();
    expect(publishedMessageBeforeHold.rows).toHaveLength(1);
    const roomMessageCountBeforeHold = await safetyConnection.pool.query<{
      count: string;
    }>(
      `select count(*)::text as count from room_messages
        where fixture_namespace = $1 and room_id = $2::uuid`,
      [result.fixtureNamespace, result.acquired.turn.threadId],
    );
    const activated = await safety.actOnCheck(
      result.fixture.maya.id,
      result.fixture.caseId,
      check.id,
      {
        expectedCheckVersion: check.version,
        expectedCaseVersion: beforeHoldRoom.roomVersion,
        action: "activate_hold",
        idempotencyKey: `shared-publication-${result.suffix}-safety-activate`,
      },
    );
    expect(activated.safety.state).toBe("safety_hold");

    const read = await result.publicationPort.read({
      principalId: result.fixture.daniel.id,
      threadId: result.acquired.turn.threadId,
      operationId: result.acquired.turn.operationId,
    });
    expect(read.status).toBe("denied");
    const replay = await result.publicationPort.publish(result.publishInput);
    expect(replay.status).toBe("denied");
    expect(result.fetch).toHaveBeenCalledTimes(1);
    await expect(
      result.fixture.room.getRoom(
        result.fixture.maya.id,
        result.fixture.caseId,
      ),
    ).rejects.toMatchObject({ code: "safety_hold" });
    await expect(
      result.fixture.room.getRoom(
        result.fixture.daniel.id,
        result.fixture.caseId,
      ),
    ).rejects.toMatchObject({ code: "safety_hold" });

    const publicationRowsAfterHold = await readPublicationRows();
    expect(publicationRowsAfterHold.rows).toEqual(
      publicationRowsBeforeHold.rows,
    );
    const publishedMessageAfterHold = await readPublishedMessage();
    expect(publishedMessageAfterHold.rows).toEqual(
      publishedMessageBeforeHold.rows,
    );
    const roomMessageCount = await safetyConnection.pool.query<{
      count: string;
    }>(
      `select count(*)::text as count from room_messages
        where fixture_namespace = $1 and room_id = $2::uuid`,
      [result.fixtureNamespace, result.acquired.turn.threadId],
    );
    expect(roomMessageCount.rows).toEqual(roomMessageCountBeforeHold.rows);
    const publicationEvents = await safetyConnection.pool.query<{
      event_type: string;
      message_id: string;
    }>(
      `select event_type, message_id::text as message_id
         from room_domain_events
        where fixture_namespace = $1 and case_id = $2::uuid
          and message_id = $3::uuid and event_type = 'room_message.saved'`,
      [result.fixtureNamespace, result.fixture.caseId, result.outputMessageId],
    );
    expect(publicationEvents.rows).toEqual(result.savedEvents);
    expect(result.fetch).toHaveBeenCalledTimes(1);

    const nativeAttempt = await result.attemptService.read({
      operationId: result.acquired.turn.operationId,
      nodeId: result.registered.receipt.firstNode.nodeId,
    });
    expect(nativeAttempt.status).toBe("found");
    if (nativeAttempt.status !== "found") {
      throw new Error(
        `Expected immutable native terminal, got ${nativeAttempt.status}.`,
      );
    }
    expect(nativeAttempt.receipt.firstTerminal).toEqual(
      result.afterPublishAttempt.receipt.firstTerminal,
    );
    expect(nativeAttempt.receipt.publicationBinding).toEqual(
      result.afterPublishAttempt.receipt.publicationBinding,
    );
    expect(await result.readReservationSnapshot()).toEqual(
      result.reservationAfterFirstTerminal,
    );
    const attempts = await safetyConnection.pool.query<{ count: string }>(
      `select count(*)::text as count
         from provider_exposure_attempts
        where fixture_namespace = $1 and graph_id = $2::uuid`,
      [result.fixtureNamespace, result.registered.receipt.graphId],
    );
    expect(attempts.rows).toEqual(result.attemptCountAfterReplay);
    const receiptsAfterHold = await safetyConnection.pool.query(
      `select * from shared_runtime_publications
        where fixture_namespace = $1 and operation_id = $2::uuid`,
      [result.fixtureNamespace, result.acquired.turn.operationId],
    );
    expect(receiptsAfterHold.rows).toEqual(publicationRowsBeforeHold.rows);
    const messageAfterHold = await safetyConnection.pool.query(
      `select id::text as id, room_id::text as room_id,
              case_id::text as case_id, author_type::text as author_type,
              author_user_id::text as author_user_id, message_type,
              version::text as version, message_sequence::text as message_sequence,
              display_content
         from room_messages
        where fixture_namespace = $1 and id = $2::uuid`,
      [result.fixtureNamespace, result.outputMessageId],
    );
    expect(messageAfterHold.rows).toEqual(publishedMessageBeforeHold.rows);
  }, 120_000);

  it("rejects changed operation keys and request digests instead of replaying", async () => {
    const result = await createPublishedSharedReplyFixture();
    const operationKeyConflict = await result.publicationPort.publish({
      ...result.publishInput,
      turn: {
        ...result.publishInput.turn,
        operationKey: randomUUID(),
      },
    });
    expect(operationKeyConflict.status).toBe("conflict");

    const requestDigestConflict = await result.publicationPort.publish({
      ...result.publishInput,
      turn: {
        ...result.publishInput.turn,
        requestDigest: digest(`different-request:${result.suffix}`),
      },
    });
    expect(requestDigestConflict.status).toBe("conflict");
    expect(result.fetch).toHaveBeenCalledTimes(1);

    const replay = await result.publicationPort.publish(result.publishInput);
    expect(replay.status).toBe("replayed");
    if (replay.status !== "replayed") {
      throw new Error(
        `Expected original publication replay, got ${replay.status}.`,
      );
    }
    expect(replay.receipt).toEqual(result.receipt);
    expect(replay.outputMessageId).toBe(result.outputMessageId);

    const publicationRows = await connection!.pool.query<{
      receipt_id: string;
      operation_id: string;
      output_message_id: string;
    }>(
      `select receipt_id::text as receipt_id,
              operation_id::text as operation_id,
              output_message_id::text as output_message_id
         from shared_runtime_publications
        where fixture_namespace = $1 and operation_id = $2::uuid`,
      [result.fixtureNamespace, result.acquired.turn.operationId],
    );
    expect(publicationRows.rows).toEqual(result.publicationReceipts);
    const savedEvents = await connection!.pool.query<{
      event_type: string;
      message_id: string;
    }>(
      `select event_type, message_id::text as message_id
         from room_domain_events
        where fixture_namespace = $1 and case_id = $2::uuid
          and message_id = $3::uuid and event_type = 'room_message.saved'`,
      [result.fixtureNamespace, result.fixture.caseId, result.outputMessageId],
    );
    expect(savedEvents.rows).toEqual(result.savedEvents);
    const nativeBindings = await connection!.pool.query<{
      publication_kind: string;
      publication_receipt_id: string;
      result_event_digest: string;
    }>(
      `select publication_kind,
              publication_receipt_id::text as publication_receipt_id,
              result_event_digest
         from provider_runtime_publication_bindings
        where fixture_namespace = $1 and attempt_id = $2::uuid`,
      [
        result.fixtureNamespace,
        result.firstDispatch.receipt.admission.attemptId,
      ],
    );
    expect(nativeBindings.rows).toEqual(result.expectedNativeBinding);
    expect(await result.readReservationSnapshot()).toEqual(
      result.reservationAfterFirstTerminal,
    );
    const attempts = await connection!.pool.query<{ count: string }>(
      `select count(*)::text as count
         from provider_exposure_attempts
        where fixture_namespace = $1 and graph_id = $2::uuid`,
      [result.fixtureNamespace, result.registered.receipt.graphId],
    );
    expect(attempts.rows).toEqual(result.attemptCountAfterReplay);
  }, 120_000);

  it("denies a published Shared reply after the real relationship is paused", async () => {
    const result = await createPublishedSharedReplyFixture();
    if (!connection) {
      throw new Error("Database connection is not initialized.");
    }
    const currentRoom = await result.fixture.room.getRoom(
      result.fixture.maya.id,
      result.fixture.caseId,
    );
    const currentLifecycle = await result.fixture.lifecycle.getLifecycleForCase(
      result.fixture.maya.id,
      result.fixture.caseId,
    );
    expect(currentLifecycle.status).toBe("linked");

    const publicationRowsBeforePause = await connection.pool.query(
      `select * from shared_runtime_publications
        where fixture_namespace = $1 and operation_id = $2::uuid`,
      [result.fixtureNamespace, result.acquired.turn.operationId],
    );
    expect(publicationRowsBeforePause.rows).toHaveLength(1);
    const outputMessageBeforePause = await connection.pool.query(
      `select id::text as id, room_id::text as room_id,
              case_id::text as case_id, author_type::text as author_type,
              author_user_id::text as author_user_id, message_type,
              version::text as version, message_sequence::text as message_sequence,
              display_content
         from room_messages
        where fixture_namespace = $1 and id = $2::uuid`,
      [result.fixtureNamespace, result.outputMessageId],
    );
    expect(outputMessageBeforePause.rows).toHaveLength(1);
    const savedEventsBeforePause = await connection.pool.query<{
      event_type: string;
      message_id: string;
    }>(
      `select event_type, message_id::text as message_id
         from room_domain_events
        where fixture_namespace = $1 and case_id = $2::uuid
          and message_id = $3::uuid and event_type = 'room_message.saved'`,
      [result.fixtureNamespace, result.fixture.caseId, result.outputMessageId],
    );
    expect(savedEventsBeforePause.rows).toEqual(result.savedEvents);
    const attemptBeforePause = await result.attemptService.read({
      operationId: result.acquired.turn.operationId,
      nodeId: result.registered.receipt.firstNode.nodeId,
    });
    expect(attemptBeforePause.status).toBe("found");
    if (attemptBeforePause.status !== "found") {
      throw new Error(
        `Expected native terminal before pause, got ${attemptBeforePause.status}.`,
      );
    }
    const reservationBeforePause = await result.readReservationSnapshot();
    expect(reservationBeforePause).toEqual(
      result.reservationAfterFirstTerminal,
    );
    const messageCountBeforePause = await connection.pool.query<{
      count: string;
    }>(
      `select count(*)::text as count from room_messages
        where fixture_namespace = $1 and room_id = $2::uuid`,
      [result.fixtureNamespace, result.acquired.turn.threadId],
    );

    const paused = await result.fixture.lifecycle.pause(
      result.fixture.maya.id,
      currentRoom.relationshipId,
      {
        expectedVersion: currentLifecycle.version,
        idempotencyKey: `shared-publication-${result.suffix}-relationship-pause`,
      },
    );
    expect(paused.lifecycle.status).toBe("paused");

    const read = await result.publicationPort.read({
      principalId: result.fixture.daniel.id,
      threadId: result.acquired.turn.threadId,
      operationId: result.acquired.turn.operationId,
    });
    const replay = await result.publicationPort.publish(result.publishInput);
    expect({ read: read.status, replay: replay.status }).toEqual({
      read: "denied",
      replay: "denied",
    });
    expect(result.fetch).toHaveBeenCalledTimes(1);

    const rooms = await Promise.all([
      result.fixture.room.getRoom(
        result.fixture.maya.id,
        result.fixture.caseId,
      ),
      result.fixture.room.getRoom(
        result.fixture.daniel.id,
        result.fixture.caseId,
      ),
    ]);
    for (const room of rooms) {
      const humanMessages = room.messages.filter(
        ({ authorType }) => authorType === "human",
      );
      const humanById = new Map(
        humanMessages.map((message) => [message.id, message]),
      );
      expect(humanById.get(result.mayaMessageId)).toMatchObject({
        authorUserId: result.fixture.maya.id,
        text: result.mayaText,
      });
      expect(humanById.get(result.danielMessageId)).toMatchObject({
        authorUserId: result.fixture.daniel.id,
        text: result.danielText,
      });
      expect(humanById.get(result.triggerId)).toMatchObject({
        authorUserId: result.fixture.daniel.id,
        text: result.triggerText,
      });
      expect(humanById.get(result.appendedMayaMessageId)).toMatchObject({
        authorUserId: result.fixture.maya.id,
        text: result.appendedMayaText,
      });
      expect(
        room.messages.some(({ id }) => id === result.outputMessageId),
      ).toBe(false);
    }

    const publicationRowsAfterPause = await connection.pool.query(
      `select * from shared_runtime_publications
        where fixture_namespace = $1 and operation_id = $2::uuid`,
      [result.fixtureNamespace, result.acquired.turn.operationId],
    );
    expect(publicationRowsAfterPause.rows).toEqual(
      publicationRowsBeforePause.rows,
    );
    const outputMessageAfterPause = await connection.pool.query(
      `select id::text as id, room_id::text as room_id,
              case_id::text as case_id, author_type::text as author_type,
              author_user_id::text as author_user_id, message_type,
              version::text as version, message_sequence::text as message_sequence,
              display_content
         from room_messages
        where fixture_namespace = $1 and id = $2::uuid`,
      [result.fixtureNamespace, result.outputMessageId],
    );
    expect(outputMessageAfterPause.rows).toEqual(outputMessageBeforePause.rows);
    const savedEventsAfterPause = await connection.pool.query<{
      event_type: string;
      message_id: string;
    }>(
      `select event_type, message_id::text as message_id
         from room_domain_events
        where fixture_namespace = $1 and case_id = $2::uuid
          and message_id = $3::uuid and event_type = 'room_message.saved'`,
      [result.fixtureNamespace, result.fixture.caseId, result.outputMessageId],
    );
    expect(savedEventsAfterPause.rows).toEqual(savedEventsBeforePause.rows);
    const attemptAfterPause = await result.attemptService.read({
      operationId: result.acquired.turn.operationId,
      nodeId: result.registered.receipt.firstNode.nodeId,
    });
    expect(attemptAfterPause.status).toBe("found");
    if (attemptAfterPause.status !== "found") {
      throw new Error(
        `Expected native terminal after pause, got ${attemptAfterPause.status}.`,
      );
    }
    expect(attemptAfterPause.receipt.firstTerminal).toEqual(
      attemptBeforePause.receipt.firstTerminal,
    );
    expect(attemptAfterPause.receipt.publicationBinding).toEqual(
      attemptBeforePause.receipt.publicationBinding,
    );
    expect(await result.readReservationSnapshot()).toEqual(
      reservationBeforePause,
    );
    const messageCountAfterPause = await connection.pool.query<{
      count: string;
    }>(
      `select count(*)::text as count from room_messages
        where fixture_namespace = $1 and room_id = $2::uuid`,
      [result.fixtureNamespace, result.acquired.turn.threadId],
    );
    expect(messageCountAfterPause.rows).toEqual(messageCountBeforePause.rows);
    expect(result.fetch).toHaveBeenCalledTimes(1);
  }, 120_000);
});
