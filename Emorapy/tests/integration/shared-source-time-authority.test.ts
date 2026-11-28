import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

import { and, eq, sql } from "drizzle-orm";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { ModelAdapter } from "@/server/ai/adapter/model-adapter";
import type { ModelTaskRequest } from "@/server/ai/contracts/model-task-request";
import { modelTaskRegistry } from "@/server/ai/contracts/task-registry";
import { createFakeModelAdapter } from "@/server/ai/fake/fake-model-adapter";
import { createRecordedModelAdapter } from "@/server/ai/runtime/model-execution-receipt";
import { createDatabaseModelExecutionReceiptWriter } from "@/server/runtime/model-execution-repository";
import { parseDemoSessionEnvironment } from "@/server/config/demo-session-environment";
import {
  sharedAiSourceTimeCompatibilityRevision,
  sharedAiSourceTimeSelectorRevision,
} from "@/server/config/shared-ai-source-time-environment";
import {
  createDatabaseConnection,
  type DatabaseConnection,
} from "@/server/data/database";
import {
  aiInterventions,
  decisionCoreManifestItems,
  decisionCoreManifests,
  decisionCoreManifestSeals,
  decisionCoreMemoryManifestItems,
  modelExecutionReceipts,
  operationReceipts,
  relationships,
  repairCases,
  roomMessageRetrospectiveGrantDecisions,
  roomMessageRetrospectiveGrantParticipants,
  roomMessageRetrospectiveGrants,
  roomCharterVersions,
  roomMessages,
  sharedAiSourceTimeReceipts,
  users,
} from "@/server/data/schema";
import { createRoomMessageFutureAiUseService } from "@/server/domain/room/room-message-future-ai-use-service";
import { createSharedGuideInterventionService } from "@/server/domain/room/shared-guide-intervention-service";
import { createSharedInterventionService } from "@/server/domain/room/shared-intervention-service";
import {
  ensureSharedAiSourceTimeControlUsing,
  historicalAiCompatibilityDigest,
  isSharedAiSourceTimeSelectionEnabledUsing,
  lockSharedAiSourceTimeControlForDispatchUsing,
  readSharedAiSourceTimeQualificationUsing,
  recordSharedAiSourceTimeReceiptUsing,
  selectEligibleConversationMessagesUsing,
  setSharedAiSourceTimeControlUsing,
  sharedAiSourceTimeSourceSetDigest,
} from "@/server/domain/room/shared-ai-source-time-authority";
import { createConfiguredModelAdapterFactory } from "@/server/runtime/model-runtime";
import type { ApplicationError } from "@/shared/contracts/application-error";
import { modelTaskRequestFixture } from "../fixtures/model-task-request";
import { createActiveRoomHarness } from "./support/active-room-harness";
import {
  holdCaseLock,
  waitUntilBlockedBy,
  waitUntilTwoCommandChainFrom,
} from "./support/relationship-authority-barrier";

const migrationsFolder = fileURLToPath(
  new URL("../../drizzle", import.meta.url),
);
const currentTime = new Date("2026-07-31T09:00:00.000Z");

const enforcedRuntime = {
  mode: "enforced" as const,
  expectedCompatibilityRevision: sharedAiSourceTimeCompatibilityRevision,
  selectorRevision: sharedAiSourceTimeSelectorRevision,
  modelProvider: "fake" as const,
};

function createCapturingAdapter() {
  const requests: ModelTaskRequest[] = [];
  let invocationCount = 0;
  const fake = createFakeModelAdapter({ fixture: "success" });
  const adapter: ModelAdapter = {
    invoke: async (request, signal, options) => {
      invocationCount += 1;
      requests.push(request);
      return fake.invoke(request, signal, options);
    },
  };
  return {
    adapter,
    requests,
    invocationCount: () => invocationCount,
  };
}

describe("CTX-004A Shared source-time authority", () => {
  let connection: DatabaseConnection;
  const environment = parseDemoSessionEnvironment(process.env);
  const runNamespace = `${environment.DEMO_FIXTURE_NAMESPACE}-ctx004a-${randomUUID()}`;
  let harnessIndex = 0;

  beforeAll(async () => {
    connection = createDatabaseConnection(environment);
    await migrate(connection.database, { migrationsFolder });
  });

  afterAll(async () => {
    await connection.close();
  });

  async function createHarness(label: string) {
    harnessIndex += 1;
    return createActiveRoomHarness({
      connection,
      fixtureNamespace: `${runNamespace}-${label}-${harnessIndex}`,
      now: currentTime,
      keyPrefix: `ctx004a-${label}-${harnessIndex}`,
    });
  }

  async function reduceToListen(
    harness: Awaited<ReturnType<typeof createHarness>>,
    key: string,
  ) {
    const room = await harness.room.getRoom(harness.maya.id, harness.caseId);
    return harness.room.proposeCharter(harness.maya.id, harness.caseId, {
      mode: "listen",
      triggerIds: [],
      expectedRoomVersion: room.roomVersion,
      expectedEffectiveCharterVersion: room.charter.version,
      expectedPendingCharterVersion: null,
      idempotencyKey: `${key}-listen`,
    });
  }

  async function increaseToMention(
    harness: Awaited<ReturnType<typeof createHarness>>,
    key: string,
  ) {
    const room = await harness.room.getRoom(harness.maya.id, harness.caseId);
    const proposed = await harness.room.proposeCharter(
      harness.maya.id,
      harness.caseId,
      {
        mode: "mention",
        triggerIds: [],
        expectedRoomVersion: room.roomVersion,
        expectedEffectiveCharterVersion: room.charter.version,
        expectedPendingCharterVersion: null,
        idempotencyKey: `${key}-mention`,
      },
    );
    return harness.room.decideCharter(
      harness.daniel.id,
      harness.caseId,
      proposed.room.pendingCharter!.version,
      {
        decision: "approve",
        expectedRoomVersion: proposed.room.roomVersion,
        expectedEffectiveCharterVersion: room.charter.version,
        expectedPendingCharterVersion: proposed.room.pendingCharter!.version,
        idempotencyKey: `${key}-approve`,
      },
    );
  }

  async function increaseToGuide(
    harness: Awaited<ReturnType<typeof createHarness>>,
    key: string,
  ) {
    const room = await harness.room.getRoom(harness.maya.id, harness.caseId);
    const proposed = await harness.room.proposeCharter(
      harness.maya.id,
      harness.caseId,
      {
        mode: "guide",
        triggerIds: ["clarify_fact_perspective_boundary"],
        expectedRoomVersion: room.roomVersion,
        expectedEffectiveCharterVersion: room.charter.version,
        expectedPendingCharterVersion: null,
        idempotencyKey: `${key}-guide`,
      },
    );
    return harness.room.decideCharter(
      harness.daniel.id,
      harness.caseId,
      proposed.room.pendingCharter!.version,
      {
        decision: "approve",
        expectedRoomVersion: proposed.room.roomVersion,
        expectedEffectiveCharterVersion: room.charter.version,
        expectedPendingCharterVersion: proposed.room.pendingCharter!.version,
        idempotencyKey: `${key}-approve`,
      },
    );
  }

  it("[EMO-CTX-007-S01] records a fictional multilingual Shared baseline through publication", async () => {
    const harness = await createHarness("ctx007-s01");
    const firstId = randomUUID();
    const secondId = randomUUID();
    const mentionId = randomUUID();
    const firstText = "I thought we planned to speak at six.";
    const secondText = "I meant seven, not six.";
    const mentionText =
      "@Emorapy, \u53ef\u4ee5\u5e6b\u6211\u5011\u91d0\u6e05\u55ce\uff1f";
    const first = await harness.room.sendMessage(
      harness.maya.id,
      harness.caseId,
      {
        text: firstText,
        clientMessageId: firstId,
        expectedRoomVersion: harness.generated.result.roomVersion,
        facilitatorRequested: false,
        idempotencyKey: "ctx007-s01-first-message",
      },
    );
    const second = await harness.room.sendMessage(
      harness.daniel.id,
      harness.caseId,
      {
        text: secondText,
        clientMessageId: secondId,
        expectedRoomVersion: first.room.roomVersion,
        facilitatorRequested: false,
        idempotencyKey: "ctx007-s01-second-message",
      },
    );
    const mention = await harness.room.sendMessage(
      harness.daniel.id,
      harness.caseId,
      {
        text: mentionText,
        clientMessageId: mentionId,
        expectedRoomVersion: second.room.roomVersion,
        facilitatorRequested: true,
        idempotencyKey: "ctx007-s01-mention-message",
      },
    );
    const [intent] = await connection.database
      .select({
        status: aiInterventions.status,
        startedAt: aiInterventions.startedAt,
      })
      .from(aiInterventions)
      .where(eq(aiInterventions.directMentionMessageId, mentionId));
    expect(intent).toEqual({ status: "pending", startedAt: null });
    const fake = createFakeModelAdapter({ fixture: "success" });
    let calls = 0;
    let transcriptSources: string[] = [];
    let transcriptContent: Array<{ sourceId: string; text: string }> = [];
    const adapter = createRecordedModelAdapter({
      adapter: {
        invoke: async (request, signal, invocation) => {
          calls += 1;
          transcriptSources = request.sourceManifest
            .filter((source) => source.authority === "shared_human_message")
            .map((source) => source.sourceId);
          transcriptContent = request.content.filter((item) =>
            transcriptSources.includes(item.sourceId),
          );
          return fake.invoke(request, signal, invocation);
        },
      },
      profile: {
        provider: "fake",
        requestedModelForTask: () => "fake/emorapy-v0",
        reasoningEffortForTask: () => "none",
        store: false,
      },
      fixtureNamespace: harness.fixtureNamespace,
      writer: createDatabaseModelExecutionReceiptWriter(connection.database),
    });
    const service = createSharedInterventionService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      now: () => currentTime,
      modelAdapterFactory: () => adapter,
      sourceTimeRuntime: enforcedRuntime,
    });
    const result = await service.request(harness.daniel.id, harness.caseId, {
      directMentionMessageId: mentionId,
      expectedRoomVersion: mention.room.roomVersion,
      expectedCharterVersion: mention.room.charter.version,
      idempotencyKey: "ctx007-s01-operation",
    });
    expect(result).not.toBeNull();
    expect(calls).toBe(1);
    expect(transcriptSources).toEqual(
      [firstId, secondId, mentionId].map((id) => `message:${id}:v1`),
    );
    expect(transcriptContent).toEqual(
      [firstText, secondText, mentionText].map((text, index) => ({
        sourceId: transcriptSources[index],
        text,
      })),
    );
    expect(result!.receipt).toMatchObject({ idempotencyStatus: "created" });
    const [execution] = await connection.database
      .select()
      .from(modelExecutionReceipts)
      .where(
        eq(modelExecutionReceipts.operationId, result!.receipt.operationId),
      );
    expect(execution).toMatchObject({
      fixtureNamespace: harness.fixtureNamespace,
      taskId: "AI-SHR-CONVERSE-001",
      provider: "fake",
      maxOutputTokens: 800,
      resultClass: "completed",
    });
    const messages = await connection.database
      .select()
      .from(roomMessages)
      .where(eq(roomMessages.caseId, harness.caseId));
    expect(
      messages.filter((message) => message.authorType === "human"),
    ).toHaveLength(3);
    expect(
      messages.filter((message) => message.authorType === "shared_facilitator"),
    ).toHaveLength(1);
    const [operation] = await connection.database
      .select()
      .from(aiInterventions)
      .where(eq(aiInterventions.id, result!.receipt.operationId));
    expect(operation).toMatchObject({
      status: "displayed",
      directMentionMessageId: mentionId,
      output: { replyToSourceId: `message:${mentionId}:v1` },
      displayMessageId: messages.find(
        (message) => message.authorType === "shared_facilitator",
      )!.id,
    });
    const replay = await service.request(harness.daniel.id, harness.caseId, {
      directMentionMessageId: mentionId,
      expectedRoomVersion: mention.room.roomVersion,
      expectedCharterVersion: mention.room.charter.version,
      idempotencyKey: "ctx007-s01-operation",
    });
    expect(replay!.receipt).toMatchObject({
      operationId: result!.receipt.operationId,
      idempotencyStatus: "replayed",
    });
    expect(calls).toBe(1);
    const afterReplay = await connection.database
      .select()
      .from(roomMessages)
      .where(eq(roomMessages.caseId, harness.caseId));
    expect(
      afterReplay.filter(
        (message) => message.authorType === "shared_facilitator",
      ),
    ).toHaveLength(1);
    expect(
      await connection.database
        .select()
        .from(modelExecutionReceipts)
        .where(
          eq(modelExecutionReceipts.operationId, result!.receipt.operationId),
        ),
    ).toHaveLength(1);
  });

  it.each([
    {
      caseId: "S02",
      messageCount: 2,
      mentionOrdinal: 2,
      providerResult: {
        kind: "incomplete" as const,
        reasonCode: "max_output_tokens" as const,
      },
      failureKind: "max_output_tokens",
      receiptFailureKind: "max_output_tokens",
      errorCode: "model_unavailable",
      resultClass: "incomplete",
    },
    {
      caseId: "S03",
      messageCount: 18,
      mentionOrdinal: 17,
      providerResult: { kind: "timeout" as const },
      failureKind: "delivery_unknown",
      receiptFailureKind: "timeout",
      errorCode: "delivery_unknown",
      resultClass: "timeout",
    },
  ])(
    "[EMO-CTX-007-$caseId] preserves Shared sources and withholds a fictional failed response",
    async (scenario) => {
      const harness = await createHarness(`ctx007-${scenario.caseId}`);
      const ids: string[] = [];
      const texts: string[] = [];
      let roomVersion = harness.generated.result.roomVersion;
      let charterVersion = 0;
      let mentionId = "";
      for (let ordinal = 1; ordinal <= scenario.messageCount; ordinal += 1) {
        const isMention = ordinal === scenario.mentionOrdinal;
        const author =
          scenario.caseId === "S02"
            ? ordinal === 1
              ? harness.daniel
              : harness.maya
            : ordinal % 2 === 1
              ? harness.maya
              : harness.daniel;
        const id = randomUUID();
        const text = isMention
          ? `@Emorapy, help us understand fictional message ${ordinal}.`
          : `Fictional shared message ${ordinal}.`;
        const saved = await harness.room.sendMessage(
          author.id,
          harness.caseId,
          {
            text,
            clientMessageId: id,
            expectedRoomVersion: roomVersion,
            facilitatorRequested: isMention,
            idempotencyKey: `ctx007-${scenario.caseId}-message-${ordinal}`,
          },
        );
        ids.push(id);
        texts.push(text);
        roomVersion = saved.room.roomVersion;
        charterVersion = saved.room.charter.version;
        if (isMention) mentionId = id;
      }
      let calls = 0;
      let transcriptSources: string[] = [];
      let transcriptContent: Array<{ sourceId: string; text: string }> = [];
      const adapter = createRecordedModelAdapter({
        adapter: {
          invoke: async (request) => {
            calls += 1;
            transcriptSources = request.sourceManifest
              .filter((source) => source.authority === "shared_human_message")
              .map((source) => source.sourceId);
            transcriptContent = request.content.filter((item) =>
              transcriptSources.includes(item.sourceId),
            );
            return scenario.providerResult;
          },
        },
        profile: {
          provider: "fake",
          requestedModelForTask: () => "fake/emorapy-v0",
          reasoningEffortForTask: () => "none",
          store: false,
        },
        fixtureNamespace: harness.fixtureNamespace,
        writer: createDatabaseModelExecutionReceiptWriter(connection.database),
      });
      const service = createSharedInterventionService({
        database: connection.database,
        fixtureNamespace: harness.fixtureNamespace,
        now: () => currentTime,
        modelAdapterFactory: () => adapter,
        sourceTimeRuntime: enforcedRuntime,
      });
      const input = {
        directMentionMessageId: mentionId,
        // S03 includes a newer H18; the current version includes it, while
        // source-time selection still ends at the H17 Mention.
        expectedRoomVersion: roomVersion,
        expectedCharterVersion: charterVersion,
        idempotencyKey: `ctx007-${scenario.caseId}-operation`,
      };
      await expect(
        service.request(harness.maya.id, harness.caseId, input),
      ).rejects.toMatchObject({ code: scenario.errorCode });
      expect(calls).toBe(1);
      const firstSelected = Math.max(0, scenario.mentionOrdinal - 16);
      const selectedIds = ids.slice(firstSelected, scenario.mentionOrdinal);
      const selectedTexts = texts.slice(firstSelected, scenario.mentionOrdinal);
      expect(transcriptSources).toEqual(
        selectedIds.map((id) => `message:${id}:v1`),
      );
      expect(transcriptContent).toEqual(
        selectedTexts.map((text, index) => ({
          sourceId: transcriptSources[index],
          text,
        })),
      );
      const [operation] = await connection.database
        .select()
        .from(aiInterventions)
        .where(
          and(
            eq(aiInterventions.fixtureNamespace, harness.fixtureNamespace),
            eq(aiInterventions.directMentionMessageId, mentionId),
          ),
        );
      expect(operation).toMatchObject({
        actorUserId: harness.maya.id,
        taskId: "AI-SHR-CONVERSE-001",
        status: "withheld",
        failureKind: scenario.failureKind,
        output: null,
        displayMessageId: null,
      });
      const executions = await connection.database
        .select()
        .from(modelExecutionReceipts)
        .where(eq(modelExecutionReceipts.operationId, operation!.id));
      expect(executions).toHaveLength(1);
      expect(executions[0]).toMatchObject({
        fixtureNamespace: harness.fixtureNamespace,
        taskId: "AI-SHR-CONVERSE-001",
        provider: "fake",
        maxOutputTokens: 800,
        resultClass: scenario.resultClass,
        failureKind: scenario.receiptFailureKind,
        returnedModel: null,
        inputTokens: null,
        outputTokens: null,
        totalTokens: null,
      });
      const dispatchReceipts = await connection.database
        .select()
        .from(sharedAiSourceTimeReceipts)
        .where(
          and(
            eq(sharedAiSourceTimeReceipts.operationId, operation!.id),
            eq(sharedAiSourceTimeReceipts.phase, "dispatch"),
          ),
        );
      expect(dispatchReceipts).toHaveLength(1);
      expect(dispatchReceipts[0]).toMatchObject({
        outcome: "allowed",
        reasonCode: "local_dispatch_authorized",
        providerHandoffAllowed: false,
        selectedSourceCount: selectedIds.length,
      });
      const messages = await connection.database
        .select()
        .from(roomMessages)
        .where(eq(roomMessages.caseId, harness.caseId));
      expect(
        messages.filter((message) => message.authorType === "human"),
      ).toHaveLength(scenario.messageCount);
      expect(
        messages.filter(
          (message) => message.authorType === "shared_facilitator",
        ),
      ).toHaveLength(0);
      await expect(
        service.request(harness.maya.id, harness.caseId, input),
      ).rejects.toMatchObject({ code: scenario.errorCode });
      expect(calls).toBe(1);
      expect(
        await connection.database
          .select()
          .from(modelExecutionReceipts)
          .where(eq(modelExecutionReceipts.operationId, operation!.id)),
      ).toHaveLength(1);
      expect(
        await connection.database
          .select()
          .from(roomMessages)
          .where(
            and(
              eq(roomMessages.caseId, harness.caseId),
              eq(roomMessages.authorType, "shared_facilitator"),
            ),
          ),
      ).toHaveLength(0);
    },
  );

  it.each(["maya", "daniel"] as const)(
    "[EMO-ACTIVE-067] holds fresh Shared timeout for %s after a later human message",
    async (speaker) => {
      const harness = await createHarness(`active067-${speaker}-fresh`);
      const owner = harness[speaker];
      const partner = speaker === "maya" ? harness.daniel : harness.maya;
      const mentionId = randomUUID();
      const mentionText = "@Emorapy, help us clarify the earlier message.";
      const sent = await harness.room.sendMessage(owner.id, harness.caseId, {
        text: mentionText,
        clientMessageId: mentionId,
        expectedRoomVersion: harness.generated.result.roomVersion,
        facilitatorRequested: true,
        idempotencyKey: "ctx007-timeout-later-mention",
      });
      let calls = 0;
      const sourcesByCall: string[][] = [];
      const adapter = createRecordedModelAdapter({
        adapter: {
          invoke: async (request) => {
            calls += 1;
            sourcesByCall.push(
              request.sourceManifest
                .filter((source) => source.authority === "shared_human_message")
                .map((source) => source.sourceId),
            );
            return { kind: "timeout" };
          },
        },
        profile: {
          provider: "fake",
          requestedModelForTask: () => "fake/emorapy-v0",
          reasoningEffortForTask: () => "none",
          store: false,
        },
        fixtureNamespace: harness.fixtureNamespace,
        writer: createDatabaseModelExecutionReceiptWriter(connection.database),
      });
      const service = createSharedInterventionService({
        database: connection.database,
        fixtureNamespace: harness.fixtureNamespace,
        now: () => currentTime,
        modelAdapterFactory: () => adapter,
        sourceTimeRuntime: enforcedRuntime,
      });
      const firstInput = {
        directMentionMessageId: mentionId,
        expectedRoomVersion: sent.room.roomVersion,
        expectedCharterVersion: sent.room.charter.version,
        idempotencyKey: "ctx007-timeout-later-first",
      };
      await expect(
        service.request(owner.id, harness.caseId, firstInput),
      ).rejects.toMatchObject({ code: "delivery_unknown" });
      expect(calls).toBe(1);
      const [withheld] = await connection.database
        .select()
        .from(aiInterventions)
        .where(
          and(
            eq(aiInterventions.fixtureNamespace, harness.fixtureNamespace),
            eq(aiInterventions.directMentionMessageId, mentionId),
          ),
        );
      expect(withheld).toMatchObject({
        status: "withheld",
        failureKind: "delivery_unknown",
        displayMessageId: null,
      });
      const laterId = randomUUID();
      const later = await harness.room.sendMessage(partner.id, harness.caseId, {
        text: "A fictional later human message.",
        clientMessageId: laterId,
        expectedRoomVersion: sent.room.roomVersion,
        facilitatorRequested: false,
        idempotencyKey: "ctx007-timeout-later-human",
      });
      for (const actor of [harness.maya, harness.daniel]) {
        const room = await harness.room.getRoom(actor.id, harness.caseId);
        const source = room.messages.find(
          (message) => message.id === mentionId,
        );
        expect(source).toMatchObject({
          authorType: "human",
          facilitatorRequestStatus: "delivery_unknown",
          facilitatorRequestRecoverable: false,
        });
        expect(room.messages.some((message) => message.id === laterId)).toBe(
          true,
        );
        expect(
          room.messages.filter(
            (message) => message.authorType === "shared_facilitator",
          ),
        ).toHaveLength(0);
      }
      await expect(
        service.request(owner.id, harness.caseId, firstInput),
      ).rejects.toMatchObject({ code: "delivery_unknown" });
      const secondInput = {
        directMentionMessageId: mentionId,
        expectedRoomVersion: later.room.roomVersion,
        expectedCharterVersion: later.room.charter.version,
        idempotencyKey: "ctx007-timeout-later-second",
      };
      await expect(
        service.request(owner.id, harness.caseId, secondInput),
      ).rejects.toMatchObject({ code: "delivery_unknown" });
      await expect(
        service.request(partner.id, harness.caseId, {
          ...secondInput,
          idempotencyKey: "ctx007-timeout-later-partner",
        }),
      ).rejects.toMatchObject({ code: "forbidden" });
      expect(calls).toBe(1);
      expect(sourcesByCall).toEqual([[`message:${mentionId}:v1`]]);
      const operations = await connection.database
        .select()
        .from(aiInterventions)
        .where(
          and(
            eq(aiInterventions.fixtureNamespace, harness.fixtureNamespace),
            eq(aiInterventions.directMentionMessageId, mentionId),
          ),
        );
      expect(operations).toHaveLength(1);
      expect(operations[0]).toEqual(withheld);
      const executions = await connection.database
        .select()
        .from(modelExecutionReceipts)
        .where(eq(modelExecutionReceipts.operationId, withheld!.id));
      expect(executions).toHaveLength(1);
      expect(executions[0]).toMatchObject({
        resultClass: "timeout",
        failureKind: "timeout",
        returnedModel: null,
        inputTokens: null,
        outputTokens: null,
        totalTokens: null,
      });
      const messages = await connection.database
        .select()
        .from(roomMessages)
        .where(eq(roomMessages.caseId, harness.caseId));
      expect(
        messages.filter((message) => message.authorType === "human"),
      ).toHaveLength(2);
      expect(
        messages.filter(
          (message) => message.authorType === "shared_facilitator",
        ),
      ).toHaveLength(0);
      await expect(
        harness.room.sendMessage(owner.id, harness.caseId, {
          text: "We can continue without an AI response.",
          clientMessageId: randomUUID(),
          expectedRoomVersion: later.room.roomVersion,
          facilitatorRequested: false,
          idempotencyKey: "ctx007-timeout-human-continuation",
        }),
      ).resolves.toBeDefined();
    },
  );

  it.each([
    { speaker: "maya", phase: "latest", surface: "readback" },
    { speaker: "daniel", phase: "latest", surface: "readback" },
    { speaker: "maya", phase: "latest", surface: "admission" },
    { speaker: "daniel", phase: "latest", surface: "admission" },
    { speaker: "maya", phase: "older", surface: "readback" },
    { speaker: "daniel", phase: "older", surface: "readback" },
    { speaker: "maya", phase: "older", surface: "admission" },
    { speaker: "daniel", phase: "older", surface: "admission" },
  ] as const)(
    "[EMO-ACTIVE-067] known failure for $speaker cannot recover $phase trigger at $surface",
    async ({ speaker, phase, surface }) => {
      const harness = await createHarness(
        `active067-known-${speaker}-${phase}-${surface}`,
      );
      const owner = harness[speaker];
      const partner = speaker === "maya" ? harness.daniel : harness.maya;
      const mentionId = randomUUID();
      const sent = await harness.room.sendMessage(owner.id, harness.caseId, {
        text: "@Emorapy, help us understand this fictional moment.",
        clientMessageId: mentionId,
        expectedRoomVersion: harness.generated.result.roomVersion,
        facilitatorRequested: true,
        idempotencyKey: "active067-known-mention",
      });
      const initialSource = sent.room.messages.find(
        (message) => message.id === mentionId,
      );
      expect(initialSource).toMatchObject({
        facilitatorRequestStatus: "not_started",
        facilitatorRequestRecoverable: true,
      });

      let calls = 0;
      const service = createSharedInterventionService({
        database: connection.database,
        fixtureNamespace: harness.fixtureNamespace,
        now: () => currentTime,
        modelAdapterFactory: () => ({
          invoke: async () => {
            calls += 1;
            return { kind: "rate_limited", retryAfterMs: 1_000 };
          },
        }),
        sourceTimeRuntime: enforcedRuntime,
      });
      const firstInput = {
        directMentionMessageId: mentionId,
        expectedRoomVersion: sent.room.roomVersion,
        expectedCharterVersion: sent.room.charter.version,
        idempotencyKey: "active067-known-first",
      };
      await expect(
        service.request(owner.id, harness.caseId, firstInput),
      ).rejects.toMatchObject({ code: "rate_limited" });
      expect(calls).toBe(1);
      const [withheld] = await connection.database
        .select()
        .from(aiInterventions)
        .where(
          and(
            eq(aiInterventions.fixtureNamespace, harness.fixtureNamespace),
            eq(aiInterventions.directMentionMessageId, mentionId),
          ),
        );
      expect(withheld).toMatchObject({
        status: "withheld",
        failureKind: "rate_limited",
        displayMessageId: null,
      });

      let latestRoom = sent.room;
      const laterIds: string[] = [];
      // The older case moves the trigger off the head page; recoverability
      // must not depend only on which human messages are in the loaded page.
      for (let index = 0; index < (phase === "older" ? 51 : 0); index += 1) {
        const messageId = randomUUID();
        laterIds.push(messageId);
        const later = await harness.room.sendMessage(
          partner.id,
          harness.caseId,
          {
            text: `Fictional later human message ${index}.`,
            clientMessageId: messageId,
            expectedRoomVersion: latestRoom.roomVersion,
            facilitatorRequested: false,
            idempotencyKey: `active067-known-later-${index}`,
          },
        );
        latestRoom = later.room;
      }
      if (surface === "readback") {
        for (const actor of [harness.maya, harness.daniel]) {
          const head = await harness.room.getRoomById(
            actor.id,
            sent.room.roomId,
          );
          let page = head;
          if (phase === "older") {
            expect(
              head.messages.some((message) => message.id === mentionId),
            ).toBe(false);
            expect(head.olderCursor).toBeTruthy();
            expect(
              head.messages.some((message) => message.id === laterIds[50]),
            ).toBe(true);
            page = await harness.room.getRoomById(
              actor.id,
              sent.room.roomId,
              head.olderCursor!,
            );
          }
          const source = page.messages.find(
            (message) => message.id === mentionId,
          );
          expect(source).toMatchObject({
            authorType: "human",
            facilitatorRequestStatus: "withheld",
            facilitatorRequestRecoverable: false,
          });
        }
      }

      // A same-key replay remains the original failure, not a new operation.
      await expect(
        service.request(owner.id, harness.caseId, firstInput),
      ).rejects.toMatchObject({ code: "rate_limited" });
      if (surface === "admission") {
        const secondInput = {
          directMentionMessageId: mentionId,
          expectedRoomVersion: latestRoom.roomVersion,
          expectedCharterVersion: latestRoom.charter.version,
          idempotencyKey: "active067-known-second",
        };
        const secondOutcome = await service
          .request(owner.id, harness.caseId, secondInput)
          .then(
            () => null,
            (error: unknown) => error,
          );
        expect(calls).toBe(1);
        expect(secondOutcome).toMatchObject({ code: "conflict" });
        await expect(
          service.request(partner.id, harness.caseId, {
            ...secondInput,
            idempotencyKey: "active067-known-partner",
          }),
        ).rejects.toMatchObject({ code: "forbidden" });
      }
      expect(calls).toBe(1);
      const operations = await connection.database
        .select()
        .from(aiInterventions)
        .where(
          and(
            eq(aiInterventions.fixtureNamespace, harness.fixtureNamespace),
            eq(aiInterventions.directMentionMessageId, mentionId),
          ),
        );
      expect(operations).toEqual([withheld]);
      await expect(
        harness.room.sendMessage(owner.id, harness.caseId, {
          text: "We can continue without another AI response.",
          clientMessageId: randomUUID(),
          expectedRoomVersion: latestRoom.roomVersion,
          facilitatorRequested: false,
          idempotencyKey: "active067-known-continuation",
        }),
      ).resolves.toBeDefined();
    },
    20_000,
  );

  it.each(["maya", "daniel"] as const)(
    "[EMO-ACTIVE-067] %s can start an unclaimed Mention after a later human message",
    async (speaker) => {
      const harness = await createHarness(`active067-first-later-${speaker}`);
      const owner = harness[speaker];
      const partner = speaker === "maya" ? harness.daniel : harness.maya;
      const mentionId = randomUUID();
      const sent = await harness.room.sendMessage(owner.id, harness.caseId, {
        text: "@Emorapy, help us clarify this fictional moment.",
        clientMessageId: mentionId,
        expectedRoomVersion: harness.generated.result.roomVersion,
        facilitatorRequested: true,
        idempotencyKey: "active067-unstarted-mention",
      });
      const laterId = randomUUID();
      const later = await harness.room.sendMessage(partner.id, harness.caseId, {
        text: "A later fictional human message before the first invocation.",
        clientMessageId: laterId,
        expectedRoomVersion: sent.room.roomVersion,
        facilitatorRequested: false,
        idempotencyKey: "active067-unstarted-later",
      });
      const [intent] = await connection.database
        .select({
          id: aiInterventions.id,
          status: aiInterventions.status,
          startedAt: aiInterventions.startedAt,
          directMentionClaimRuntime: aiInterventions.directMentionClaimRuntime,
        })
        .from(aiInterventions)
        .where(
          and(
            eq(aiInterventions.fixtureNamespace, harness.fixtureNamespace),
            eq(aiInterventions.directMentionMessageId, mentionId),
          ),
        );
      expect(intent).toMatchObject({
        status: "pending",
        startedAt: null,
        directMentionClaimRuntime: null,
      });
      for (const actor of [harness.maya, harness.daniel]) {
        const room = await harness.room.getRoomById(actor.id, sent.room.roomId);
        expect(
          room.messages.find((message) => message.id === mentionId),
        ).toMatchObject({
          facilitatorRequestStatus: "not_started",
          facilitatorRequestRecoverable: true,
        });
      }
      const capturing = createCapturingAdapter();
      const service = createSharedInterventionService({
        database: connection.database,
        fixtureNamespace: harness.fixtureNamespace,
        now: () => currentTime,
        modelAdapterFactory: () => capturing.adapter,
        sourceTimeRuntime: enforcedRuntime,
      });
      const result = await service.request(owner.id, harness.caseId, {
        directMentionMessageId: mentionId,
        expectedRoomVersion: later.room.roomVersion,
        expectedCharterVersion: later.room.charter.version,
        idempotencyKey: "active067-unstarted-first",
      });
      expect(result?.receipt).toMatchObject({
        operationId: intent!.id,
        idempotencyStatus: "created",
      });
      expect(capturing.invocationCount()).toBe(1);
      const [claimed] = await connection.database
        .select({ runtime: aiInterventions.directMentionClaimRuntime })
        .from(aiInterventions)
        .where(eq(aiInterventions.id, intent!.id));
      expect(claimed?.runtime).toBe("local_fake_p1_v1");
      const sources = capturing.requests[0]!.sourceManifest.filter(
        (source) => source.authority === "shared_human_message",
      ).map((source) => source.sourceId);
      expect(sources).toContain(`message:${mentionId}:v1`);
      expect(sources).not.toContain(`message:${laterId}:v1`);
      for (const actor of [harness.maya, harness.daniel]) {
        const room = await harness.room.getRoomById(actor.id, sent.room.roomId);
        expect(
          room.messages.find((message) => message.id === mentionId),
        ).toMatchObject({
          facilitatorRequestStatus: "published",
          facilitatorRequestRecoverable: false,
        });
        expect(room.messages.some((message) => message.id === laterId)).toBe(
          true,
        );
        expect(
          room.messages.filter(
            (message) => message.authorType === "shared_facilitator",
          ),
        ).toHaveLength(1);
      }
    },
  );

  it.each(["unmarked-p1", "unmarked-p2"] as const)(
    "[EMO-ACTIVE-067] does not fake-converge an expired %s claim",
    async (profile) => {
      const harness = await createHarness(`active067-unmarked-${profile}`);
      const mentionId = randomUUID();
      const sent = await harness.room.sendMessage(
        harness.maya.id,
        harness.caseId,
        {
          text: "@Emorapy, please consider this fictional point.",
          clientMessageId: mentionId,
          expectedRoomVersion: harness.generated.result.roomVersion,
          facilitatorRequested: true,
          idempotencyKey: `active067-unmarked-${profile}-message`,
        },
      );
      let clock = new Date(currentTime);
      let calls = 0;
      let signal = () => {};
      let release = () => {};
      const entered = new Promise<void>((resolve) => {
        signal = resolve;
      });
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const delegate = createFakeModelAdapter({ fixture: "success" });
      const adapter: ModelAdapter = {
        invoke: async (request, signalArgument, options) => {
          calls += 1;
          if (calls === 1) {
            signal();
            await gate;
          }
          return delegate.invoke(request, signalArgument, options);
        },
      };
      const service = createSharedInterventionService({
        database: connection.database,
        fixtureNamespace: harness.fixtureNamespace,
        now: () => clock,
        modelAdapterFactory: () => adapter,
        sourceTimeRuntime: enforcedRuntime,
      });
      const otherService = createSharedInterventionService({
        database: connection.database,
        fixtureNamespace: harness.fixtureNamespace,
        now: () => clock,
        modelAdapterFactory: () => adapter,
        sourceTimeRuntime: enforcedRuntime,
      });
      const input = {
        directMentionMessageId: mentionId,
        expectedRoomVersion: sent.room.roomVersion,
        expectedCharterVersion: sent.room.charter.version,
        idempotencyKey: `active067-unmarked-${profile}-operation`,
      };
      const first = service
        .request(harness.maya.id, harness.caseId, input)
        .then(
          () => ({ ok: true as const }),
          (error: unknown) => ({ ok: false as const, error }),
        );
      try {
        await Promise.race([
          entered,
          first.then(() => {
            throw new Error("Fictional worker did not enter the adapter.");
          }),
        ]);
        const [started] = await connection.database
          .select({
            id: aiInterventions.id,
            runtime: aiInterventions.directMentionClaimRuntime,
          })
          .from(aiInterventions)
          .where(eq(aiInterventions.directMentionMessageId, mentionId));
        expect(started?.runtime).toBe("local_fake_p1_v1");
        // A null marker represents unproven legacy/provider provenance. The
        // p2 row is synthetic, not evidence of a real candidate/provider call.
        await connection.database
          .update(aiInterventions)
          .set({
            directMentionClaimRuntime: null,
            ...(profile === "unmarked-p2" ? { promptVersion: "p2" } : {}),
          })
          .where(eq(aiInterventions.id, started!.id));
        clock = new Date(
          currentTime.getTime() +
            modelTaskRegistry["AI-SHR-CONVERSE-001"].timeoutMs +
            1,
        );
        await expect(
          otherService.request(harness.maya.id, harness.caseId, input),
        ).rejects.toBeDefined();
        await expect(
          otherService.request(harness.maya.id, harness.caseId, {
            ...input,
            idempotencyKey: `${input.idempotencyKey}-new`,
          }),
        ).rejects.toBeDefined();
        expect(calls).toBe(1);
        const [after] = await connection.database
          .select({
            status: aiInterventions.status,
            failureKind: aiInterventions.failureKind,
            runtime: aiInterventions.directMentionClaimRuntime,
            promptVersion: aiInterventions.promptVersion,
          })
          .from(aiInterventions)
          .where(eq(aiInterventions.id, started!.id));
        expect(after).toMatchObject({
          status: "pending",
          failureKind: null,
          runtime: null,
          promptVersion: profile === "unmarked-p2" ? "p2" : "p1",
        });
      } finally {
        release();
        await first;
      }
    },
    15_000,
  );

  it.each(["success", "invalid_schema", "rate_limited"] as const)(
    "[EMO-ACTIVE-067] returns the durable unknown state for a late fake %s result",
    async (fixture) => {
      const harness = await createHarness(`active067-late-${fixture}`);
      const mentionId = randomUUID();
      const sent = await harness.room.sendMessage(
        harness.maya.id,
        harness.caseId,
        {
          text: "@Emorapy, consider this fictional point.",
          clientMessageId: mentionId,
          expectedRoomVersion: harness.generated.result.roomVersion,
          facilitatorRequested: true,
          idempotencyKey: `active067-late-${fixture}-message`,
        },
      );
      let clock = new Date(currentTime);
      let calls = 0;
      let signal = () => {};
      let release = () => {};
      const entered = new Promise<void>((resolve) => {
        signal = resolve;
      });
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const delegate = createFakeModelAdapter({ fixture });
      const adapter: ModelAdapter = {
        invoke: async (request, signalArgument, options) => {
          calls += 1;
          signal();
          await gate;
          return delegate.invoke(request, signalArgument, options);
        },
      };
      const createService = () =>
        createSharedInterventionService({
          database: connection.database,
          fixtureNamespace: harness.fixtureNamespace,
          now: () => clock,
          modelAdapterFactory: () => adapter,
          sourceTimeRuntime: enforcedRuntime,
        });
      const firstService = createService();
      const secondService = createService();
      const input = {
        directMentionMessageId: mentionId,
        expectedRoomVersion: sent.room.roomVersion,
        expectedCharterVersion: sent.room.charter.version,
        idempotencyKey: `active067-late-${fixture}-operation`,
      };
      const first = firstService
        .request(harness.maya.id, harness.caseId, input)
        .then(
          () => ({ ok: true as const }),
          (error: unknown) => ({ ok: false as const, error }),
        );
      try {
        await Promise.race([
          entered,
          first.then(() => {
            throw new Error("Fictional worker did not enter the adapter.");
          }),
        ]);
        clock = new Date(
          currentTime.getTime() +
            modelTaskRegistry["AI-SHR-CONVERSE-001"].timeoutMs +
            1,
        );
        await expect(
          secondService.request(harness.maya.id, harness.caseId, input),
        ).rejects.toMatchObject({ code: "delivery_unknown" });
        release();
        const outcome = await first;
        const [row] = await connection.database
          .select({
            status: aiInterventions.status,
            failureKind: aiInterventions.failureKind,
            displayMessageId: aiInterventions.displayMessageId,
          })
          .from(aiInterventions)
          .where(eq(aiInterventions.directMentionMessageId, mentionId));
        expect(row).toMatchObject({
          status: "withheld",
          failureKind: "delivery_unknown",
          displayMessageId: null,
        });
        const room = await harness.room.getRoom(
          harness.maya.id,
          harness.caseId,
        );
        expect(room.roomVersion).toBe(sent.room.roomVersion);
        expect(
          room.messages.filter(
            (message) => message.authorType === "shared_facilitator",
          ),
        ).toHaveLength(0);
        expect(calls).toBe(1);
        expect(outcome.ok).toBe(false);
        if (outcome.ok)
          throw new Error("Late fictional result unexpectedly published.");
        expect(outcome.error).toMatchObject({ code: "delivery_unknown" });
      } finally {
        release();
        await first;
      }
    },
    15_000,
  );

  it("[EMO-ACTIVE-067] reconciles a marked fake claim after a worker changes to the OpenAI runtime", async () => {
    const harness = await createHarness("active067-cross-config");
    const mentionId = randomUUID();
    const sent = await harness.room.sendMessage(
      harness.maya.id,
      harness.caseId,
      {
        text: "@Emorapy, consider this fictional point.",
        clientMessageId: mentionId,
        expectedRoomVersion: harness.generated.result.roomVersion,
        facilitatorRequested: true,
        idempotencyKey: "active067-cross-config-message",
      },
    );
    let clock = new Date(currentTime);
    let calls = 0;
    let signal = () => {};
    let release = () => {};
    const entered = new Promise<void>((resolve) => {
      signal = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const delegate = createFakeModelAdapter({ fixture: "success" });
    const adapter: ModelAdapter = {
      invoke: async (request, signalArgument, options) => {
        calls += 1;
        signal();
        await gate;
        return delegate.invoke(request, signalArgument, options);
      },
    };
    const firstService = createSharedInterventionService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      now: () => clock,
      modelAdapterFactory: () => adapter,
      sourceTimeRuntime: enforcedRuntime,
    });
    const changedRuntimeService = createSharedInterventionService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      now: () => clock,
      modelAdapterFactory: () => adapter,
      sourceTimeRuntime: { ...enforcedRuntime, modelProvider: "openai" },
    });
    const input = {
      directMentionMessageId: mentionId,
      expectedRoomVersion: sent.room.roomVersion,
      expectedCharterVersion: sent.room.charter.version,
      idempotencyKey: "active067-cross-config-operation",
    };
    const first = firstService
      .request(harness.maya.id, harness.caseId, input)
      .then(
        () => ({ ok: true as const }),
        (error: unknown) => ({ ok: false as const, error }),
      );
    try {
      await Promise.race([
        entered,
        first.then(() => {
          throw new Error("Fictional worker did not enter the adapter.");
        }),
      ]);
      clock = new Date(
        currentTime.getTime() +
          modelTaskRegistry["AI-SHR-CONVERSE-001"].timeoutMs +
          1,
      );
      await expect(
        changedRuntimeService.request(harness.maya.id, harness.caseId, input),
      ).rejects.toMatchObject({ code: "delivery_unknown" });
      const [row] = await connection.database
        .select({
          status: aiInterventions.status,
          failureKind: aiInterventions.failureKind,
          runtime: aiInterventions.directMentionClaimRuntime,
        })
        .from(aiInterventions)
        .where(eq(aiInterventions.directMentionMessageId, mentionId));
      expect(row).toMatchObject({
        status: "withheld",
        failureKind: "delivery_unknown",
        runtime: "local_fake_p1_v1",
      });
      expect(calls).toBe(1);
      release();
      expect((await first).ok).toBe(false);
      expect(calls).toBe(1);
      const room = await harness.room.getRoom(harness.maya.id, harness.caseId);
      expect(
        room.messages.filter(
          (message) => message.authorType === "shared_facilitator",
        ),
      ).toHaveLength(0);
    } finally {
      release();
      await first;
    }
  }, 15_000);

  it.each([
    { speaker: "maya", scenario: "same-key" },
    { speaker: "daniel", scenario: "same-key" },
    { speaker: "maya", scenario: "same-key-after-human" },
    { speaker: "daniel", scenario: "same-key-after-human" },
    { speaker: "maya", scenario: "direct-new-mention" },
    { speaker: "daniel", scenario: "direct-new-mention" },
    { speaker: "maya", scenario: "same-service-capacity" },
    { speaker: "daniel", scenario: "same-service-capacity" },
    { speaker: "maya", scenario: "cross-service-capacity" },
    { speaker: "daniel", scenario: "cross-service-capacity" },
    { speaker: "maya", scenario: "before-dispatch" },
    { speaker: "daniel", scenario: "before-dispatch" },
  ] as const)(
    "[EMO-ACTIVE-067] converges expired fake claims for $speaker ($scenario)",
    async ({ speaker, scenario }) => {
      const harness = await createHarness(
        `active067-claim-${speaker}-${scenario}`,
      );
      const owner = harness[speaker];
      const partner = speaker === "maya" ? harness.daniel : harness.maya;
      const secondConnection = createDatabaseConnection(environment);
      expect(secondConnection.pool).not.toBe(connection.pool);
      let currentClock = new Date(currentTime);
      let releaseFirst = () => {};
      let signalFirst = () => {};
      let releaseSecond = () => {};
      let signalSecond = () => {};
      const firstEntered = new Promise<void>((resolve) => {
        signalFirst = resolve;
      });
      const firstRelease = new Promise<void>((resolve) => {
        releaseFirst = resolve;
      });
      const secondEntered = new Promise<void>((resolve) => {
        signalSecond = resolve;
      });
      const secondRelease = new Promise<void>((resolve) => {
        releaseSecond = resolve;
      });
      const delegate = createFakeModelAdapter({ fixture: "success" });
      const invokedSources: string[][] = [];
      const adapter: ModelAdapter = {
        invoke: async (request, signal, options) => {
          invokedSources.push(
            request.sourceManifest
              .filter((source) => source.authority === "shared_human_message")
              .map((source) => source.sourceId),
          );
          const invocationNumber = invokedSources.length;
          if (scenario !== "before-dispatch" && invocationNumber === 1) {
            signalFirst();
            await firstRelease;
          }
          if (
            (scenario === "same-service-capacity" ||
              scenario === "cross-service-capacity") &&
            invocationNumber === 2
          ) {
            signalSecond();
            await secondRelease;
          }
          return delegate.invoke(request, signal, options);
        },
      };
      const service = (
        database: DatabaseConnection["database"],
        first = false,
      ) =>
        createSharedInterventionService({
          database,
          fixtureNamespace: harness.fixtureNamespace,
          now: () => currentClock,
          modelAdapterFactory: () => adapter,
          sourceTimeRuntime: enforcedRuntime,
          ...(first && scenario === "before-dispatch"
            ? {
                beforeSourceTimeDispatch: async () => {
                  signalFirst();
                  await firstRelease;
                },
              }
            : {}),
        });
      const firstService = service(connection.database, true);
      const secondService =
        scenario === "same-service-capacity"
          ? firstService
          : service(secondConnection.database);
      const nextService =
        scenario === "cross-service-capacity" ? firstService : secondService;
      let firstOutcome:
        Promise<{ ok: true } | { ok: false; error: unknown }> | undefined;
      let secondOutcome:
        | Promise<
            | {
                ok: true;
                value: Awaited<ReturnType<typeof secondService.request>>;
              }
            | { ok: false; error: unknown }
          >
        | undefined;
      try {
        const mentionId = randomUUID();
        const sent = await harness.room.sendMessage(owner.id, harness.caseId, {
          text: "@Emorapy, help us understand the earlier point.",
          clientMessageId: mentionId,
          expectedRoomVersion: harness.generated.result.roomVersion,
          facilitatorRequested: true,
          idempotencyKey: `active067-claim-${speaker}-${scenario}-mention`,
        });
        const firstInput = {
          directMentionMessageId: mentionId,
          expectedRoomVersion: sent.room.roomVersion,
          expectedCharterVersion: sent.room.charter.version,
          idempotencyKey: `active067-claim-${speaker}-${scenario}-first`,
        };
        firstOutcome = firstService
          .request(owner.id, harness.caseId, firstInput)
          .then(
            () => ({ ok: true as const }),
            (error: unknown) => ({ ok: false as const, error }),
          );
        await Promise.race([
          firstEntered,
          firstOutcome.then(() => {
            throw new Error(
              "First operation ended before the fictional barrier.",
            );
          }),
        ]);
        const readOperation = async () => {
          const rows = await secondConnection.database
            .select({
              id: aiInterventions.id,
              status: aiInterventions.status,
              failureKind: aiInterventions.failureKind,
              startedAt: aiInterventions.startedAt,
            })
            .from(aiInterventions)
            .where(
              and(
                eq(aiInterventions.fixtureNamespace, harness.fixtureNamespace),
                eq(aiInterventions.directMentionMessageId, mentionId),
              ),
            );
          expect(rows).toHaveLength(1);
          return rows[0]!;
        };
        const started = await readOperation();
        expect(started).toMatchObject({
          status: "pending",
          startedAt: currentTime,
        });
        const callsBeforeExpiry = scenario === "before-dispatch" ? 0 : 1;
        await expect(
          secondService.request(owner.id, harness.caseId, firstInput),
        ).rejects.toMatchObject({ code: "retryable_failure" });
        await expect(
          secondService.request(owner.id, harness.caseId, {
            ...firstInput,
            idempotencyKey: `${firstInput.idempotencyKey}-other`,
          }),
        ).rejects.toMatchObject({ code: "retryable_failure" });
        await expect(
          secondService.request(partner.id, harness.caseId, {
            ...firstInput,
            idempotencyKey: `${firstInput.idempotencyKey}-partner`,
          }),
        ).rejects.toMatchObject({ code: "forbidden" });
        expect(invokedSources).toHaveLength(callsBeforeExpiry);
        expect(await readOperation()).toEqual(started);

        currentClock = new Date(
          currentTime.getTime() +
            modelTaskRegistry["AI-SHR-CONVERSE-001"].timeoutMs +
            1,
        );
        let roomVersion = sent.room.roomVersion;
        if (scenario === "same-key-after-human") {
          const human = await harness.room.sendMessage(
            partner.id,
            harness.caseId,
            {
              text: "We can continue talking while the earlier request is uncertain.",
              clientMessageId: randomUUID(),
              expectedRoomVersion: roomVersion,
              facilitatorRequested: false,
              idempotencyKey: `active067-claim-${speaker}-${scenario}-human`,
            },
          );
          roomVersion = human.room.roomVersion;
        }
        if (scenario !== "direct-new-mention") {
          await expect(
            secondService.request(owner.id, harness.caseId, firstInput),
          ).rejects.toMatchObject({ code: "delivery_unknown" });
          expect(await readOperation()).toMatchObject({
            id: started.id,
            status: "withheld",
            failureKind: "delivery_unknown",
          });
          await expect(
            secondService.request(owner.id, harness.caseId, {
              ...firstInput,
              expectedRoomVersion: roomVersion,
              idempotencyKey: `${firstInput.idempotencyKey}-expired`,
            }),
          ).rejects.toMatchObject({ code: "delivery_unknown" });
          expect(invokedSources).toHaveLength(callsBeforeExpiry);
        }

        const nextMentionId = randomUUID();
        const next = await harness.room.sendMessage(
          partner.id,
          harness.caseId,
          {
            text: "@Emorapy, consider this newer fictional point.",
            clientMessageId: nextMentionId,
            expectedRoomVersion: roomVersion,
            facilitatorRequested: true,
            idempotencyKey: `active067-claim-${speaker}-${scenario}-next-message`,
          },
        );
        const nextInput = {
          directMentionMessageId: nextMentionId,
          expectedRoomVersion: next.room.roomVersion,
          expectedCharterVersion: next.room.charter.version,
          idempotencyKey: `active067-claim-${speaker}-${scenario}-next-operation`,
        };
        secondOutcome = nextService
          .request(partner.id, harness.caseId, nextInput)
          .then(
            (value) => ({ ok: true as const, value }),
            (error: unknown) => ({ ok: false as const, error }),
          );
        if (
          scenario === "same-service-capacity" ||
          scenario === "cross-service-capacity"
        ) {
          await Promise.race([
            secondEntered,
            secondOutcome.then(() => {
              throw new Error(
                "New operation ended before its fictional barrier.",
              );
            }),
          ]);
          releaseFirst();
          expect((await firstOutcome).ok).toBe(false);
          const current = await harness.room.getRoom(
            partner.id,
            harness.caseId,
          );
          expect(
            current.messages.filter(
              (message) => message.authorType === "shared_facilitator",
            ),
          ).toHaveLength(0);
          const thirdId = randomUUID();
          const third = await harness.room.sendMessage(
            owner.id,
            harness.caseId,
            {
              text: "@Emorapy, another fictional point.",
              clientMessageId: thirdId,
              expectedRoomVersion: next.room.roomVersion,
              facilitatorRequested: true,
              idempotencyKey: `active067-claim-${speaker}-${scenario}-third-message`,
            },
          );
          await expect(
            nextService.request(owner.id, harness.caseId, {
              directMentionMessageId: thirdId,
              expectedRoomVersion: third.room.roomVersion,
              expectedCharterVersion: third.room.charter.version,
              idempotencyKey: `active067-claim-${speaker}-${scenario}-third-operation`,
            }),
          ).rejects.toMatchObject({ code: "rate_limited" });
          expect(invokedSources).toHaveLength(2);
          releaseSecond();
        }
        const result = await secondOutcome;
        if (!result.ok) throw result.error;
        expect(result.value?.receipt.operationId).not.toBe(started.id);
        expect(await readOperation()).toMatchObject({
          id: started.id,
          status: "withheld",
          failureKind: "delivery_unknown",
        });
        await expect(
          secondService.request(owner.id, harness.caseId, firstInput),
        ).rejects.toMatchObject({ code: "delivery_unknown" });
        const afterNext = await harness.room.getRoom(owner.id, harness.caseId);
        await expect(
          secondService.request(owner.id, harness.caseId, {
            ...firstInput,
            expectedRoomVersion: afterNext.roomVersion,
            idempotencyKey: `${firstInput.idempotencyKey}-after-next`,
          }),
        ).rejects.toMatchObject({ code: "delivery_unknown" });
        releaseFirst();
        expect((await firstOutcome).ok).toBe(false);
        expect(invokedSources).toHaveLength(
          scenario === "before-dispatch" ? 1 : 2,
        );
        expect(invokedSources.at(-1)).toContain(`message:${nextMentionId}:v1`);
        expect(await readOperation()).toMatchObject({
          id: started.id,
          status: "withheld",
          failureKind: "delivery_unknown",
        });
        const room = await harness.room.getRoom(partner.id, harness.caseId);
        expect(
          room.messages.filter(
            (message) => message.authorType === "shared_facilitator",
          ),
        ).toHaveLength(1);
        expect(
          room.messages.some((message) => message.id === nextMentionId),
        ).toBe(true);
      } finally {
        releaseFirst();
        releaseSecond();
        if (firstOutcome) await firstOutcome;
        if (secondOutcome) await secondOutcome;
        await secondConnection.close();
      }
    },
    15_000,
  );

  it.each([false, true])(
    "[EMO-CTX-007-S04] keeps the Shared UTF-16 window whole at overflow=%s",
    async (overflow) => {
      const harness = await createHarness(`ctx007-s04-${overflow}`);
      const lengths = [4_000, 4_000, 4_000, overflow ? 3_901 : 3_900, 100];
      const ids = lengths.map(() => randomUUID());
      const texts = lengths.map((length, index) =>
        index === 4
          ? `@Emorapy, ${"z".repeat(length - "@Emorapy, ".length)}`
          : String.fromCharCode(97 + index).repeat(length),
      );
      let roomVersion = harness.generated.result.roomVersion;
      let charterVersion = 0;
      for (let index = 0; index < texts.length; index += 1) {
        expect(texts[index]!.trim()).toHaveLength(lengths[index]!);
        const sent = await harness.room.sendMessage(
          index % 2 === 0 ? harness.maya.id : harness.daniel.id,
          harness.caseId,
          {
            text: texts[index]!,
            clientMessageId: ids[index]!,
            expectedRoomVersion: roomVersion,
            facilitatorRequested: index === 4,
            idempotencyKey: `ctx007-s04-${overflow}-${index}`,
          },
        );
        roomVersion = sent.room.roomVersion;
        charterVersion = sent.room.charter.version;
      }
      const requests: ModelTaskRequest[] = [];
      const adapter = createRecordedModelAdapter({
        adapter: {
          invoke: async (request) => {
            requests.push(request);
            return { kind: "refusal", reasonCode: "provider_refusal" };
          },
        },
        profile: {
          provider: "fake",
          requestedModelForTask: () => "fake/emorapy-v0",
          reasoningEffortForTask: () => "none",
          store: false,
        },
        fixtureNamespace: harness.fixtureNamespace,
        writer: createDatabaseModelExecutionReceiptWriter(connection.database),
      });
      const service = createSharedInterventionService({
        database: connection.database,
        fixtureNamespace: harness.fixtureNamespace,
        now: () => currentTime,
        modelAdapterFactory: () => adapter,
        sourceTimeRuntime: enforcedRuntime,
      });
      await expect(
        service.request(harness.maya.id, harness.caseId, {
          directMentionMessageId: ids[4]!,
          expectedRoomVersion: roomVersion,
          expectedCharterVersion: charterVersion,
          idempotencyKey: `ctx007-s04-operation-${overflow}`,
        }),
      ).rejects.toMatchObject({ code: "model_unavailable" });
      expect(requests).toHaveLength(1);
      const selectedIds = overflow ? ids.slice(1) : ids;
      const selectedTexts = overflow ? texts.slice(1) : texts;
      const sourceIds = selectedIds.map((id) => `message:${id}:v1`);
      expect(
        requests[0]!.sourceManifest.map((source) => source.sourceId),
      ).toEqual(sourceIds);
      expect(requests[0]!.content).toEqual(
        selectedTexts.map((text, index) => ({
          sourceId: sourceIds[index],
          text,
        })),
      );
      const [operation] = await connection.database
        .select()
        .from(aiInterventions)
        .where(eq(aiInterventions.directMentionMessageId, ids[4]!));
      expect(operation).toMatchObject({
        status: "withheld",
        failureKind: "provider_refusal",
        output: null,
        displayMessageId: null,
      });
      const receipts = await connection.database
        .select()
        .from(modelExecutionReceipts)
        .where(eq(modelExecutionReceipts.operationId, operation!.id));
      expect(receipts).toHaveLength(1);
      expect(receipts[0]).toMatchObject({
        resultClass: "refusal",
        failureKind: "provider_refusal",
        maxOutputTokens: 800,
        returnedModel: null,
        totalTokens: null,
      });
      const messages = await connection.database
        .select()
        .from(roomMessages)
        .where(eq(roomMessages.caseId, harness.caseId));
      expect(
        messages.filter((message) => message.authorType === "human"),
      ).toHaveLength(5);
      expect(
        messages.filter(
          (message) => message.authorType === "shared_facilitator",
        ),
      ).toHaveLength(0);
    },
  );

  it.each([1_500, 1_501])(
    "[EMO-CTX-007-S05] separates completed receipt from Shared publication at %i code points",
    async (length) => {
      const harness = await createHarness(`ctx007-s05-${length}`);
      const ids = [randomUUID(), randomUUID(), randomUUID()];
      const texts = [
        "I thought we had agreed on six.",
        "I meant seven, not six.",
        "@Emorapy, please clarify what we each said.",
      ];
      let roomVersion = harness.generated.result.roomVersion;
      let charterVersion = 0;
      for (let index = 0; index < texts.length; index += 1) {
        const sent = await harness.room.sendMessage(
          index === 0 ? harness.maya.id : harness.daniel.id,
          harness.caseId,
          {
            text: texts[index]!,
            clientMessageId: ids[index]!,
            expectedRoomVersion: roomVersion,
            facilitatorRequested: index === 2,
            idempotencyKey: `ctx007-s05-${length}-${index}`,
          },
        );
        roomVersion = sent.room.roomVersion;
        charterVersion = sent.room.charter.version;
      }
      const fake = createFakeModelAdapter({ fixture: "success" });
      const requests: ModelTaskRequest[] = [];
      const text = "\u{1f642}".repeat(length);
      const adapter = createRecordedModelAdapter({
        adapter: {
          invoke: async (request, signal, options) => {
            requests.push(request);
            const result = await fake.invoke(request, signal, options);
            if (
              result.kind !== "completed" ||
              !result.output ||
              typeof result.output !== "object" ||
              Array.isArray(result.output)
            ) {
              throw new Error("Expected fictional completed output.");
            }
            return {
              ...result,
              output: { ...result.output, userVisibleText: text },
            };
          },
        },
        profile: {
          provider: "fake",
          requestedModelForTask: () => "fake/emorapy-v0",
          reasoningEffortForTask: () => "none",
          store: false,
        },
        fixtureNamespace: harness.fixtureNamespace,
        writer: createDatabaseModelExecutionReceiptWriter(connection.database),
      });
      const service = createSharedInterventionService({
        database: connection.database,
        fixtureNamespace: harness.fixtureNamespace,
        now: () => currentTime,
        modelAdapterFactory: () => adapter,
        sourceTimeRuntime: enforcedRuntime,
      });
      const input = {
        directMentionMessageId: ids[2]!,
        expectedRoomVersion: roomVersion,
        expectedCharterVersion: charterVersion,
        idempotencyKey: `ctx007-s05-operation-${length}`,
      };
      if (length === 1_500) {
        await expect(
          service.request(harness.daniel.id, harness.caseId, input),
        ).resolves.toMatchObject({
          receipt: { idempotencyStatus: "created" },
        });
      } else {
        await expect(
          service.request(harness.daniel.id, harness.caseId, input),
        ).rejects.toMatchObject({
          code: "invalid_model_output",
        });
      }
      expect(requests).toHaveLength(1);
      const sourceIds = ids.map((id) => `message:${id}:v1`);
      expect(
        requests[0]!.sourceManifest.map((source) => source.sourceId),
      ).toEqual(sourceIds);
      expect(requests[0]!.content).toEqual(
        texts.map((sourceText, index) => ({
          sourceId: sourceIds[index],
          text: sourceText,
        })),
      );
      const [operation] = await connection.database
        .select()
        .from(aiInterventions)
        .where(eq(aiInterventions.directMentionMessageId, ids[2]!));
      expect(operation).toMatchObject(
        length === 1_500
          ? { status: "displayed", output: { userVisibleText: text } }
          : {
              status: "withheld",
              failureKind: "invalid_output_schema",
              output: null,
              displayMessageId: null,
            },
      );
      const receipts = await connection.database
        .select()
        .from(modelExecutionReceipts)
        .where(eq(modelExecutionReceipts.operationId, operation!.id));
      expect(receipts).toHaveLength(1);
      expect(receipts[0]).toMatchObject({
        resultClass: "completed",
        maxOutputTokens: 800,
        provider: "fake",
      });
      const messages = await connection.database
        .select()
        .from(roomMessages)
        .where(eq(roomMessages.caseId, harness.caseId));
      expect(
        messages.filter((message) => message.authorType === "human"),
      ).toHaveLength(3);
      expect(
        messages.filter(
          (message) => message.authorType === "shared_facilitator",
        ),
      ).toHaveLength(length === 1_500 ? 1 : 0);
      if (length === 1_500) {
        expect(
          messages.find(
            (message) => message.authorType === "shared_facilitator",
          )?.displayContent,
        ).toBe(text);
      }
    },
  );

  it.each(["before_dispatch", "after_dispatch"] as const)(
    "[EMO-CTX-007-S06] prevents Shared publication when the source is withdrawn %s",
    async (phase) => {
      const harness = await createHarness(`ctx007-s06-${phase}`);
      const actor = phase === "before_dispatch" ? harness.maya : harness.daniel;
      const partner =
        phase === "before_dispatch" ? harness.daniel : harness.maya;
      const mentionId = randomUUID();
      const sent = await harness.room.sendMessage(actor.id, harness.caseId, {
        text: "@Emorapy, help us clarify this fictional source.",
        clientMessageId: mentionId,
        expectedRoomVersion: harness.generated.result.roomVersion,
        facilitatorRequested: true,
        idempotencyKey: `ctx007-s06-${phase}-message`,
      });
      let signalEntry = () => {};
      let release = () => {};
      const entered = new Promise<void>((resolve) => {
        signalEntry = resolve;
      });
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      let calls = 0;
      const fake = createFakeModelAdapter({ fixture: "success" });
      const adapter = createRecordedModelAdapter({
        adapter: {
          invoke: async (request, signal, options) => {
            calls += 1;
            if (phase === "after_dispatch") {
              signalEntry();
              await gate;
            }
            return fake.invoke(request, signal, options);
          },
        },
        profile: {
          provider: "fake",
          requestedModelForTask: () => "fake/emorapy-v0",
          reasoningEffortForTask: () => "none",
          store: false,
        },
        fixtureNamespace: harness.fixtureNamespace,
        writer: createDatabaseModelExecutionReceiptWriter(connection.database),
      });
      const service = createSharedInterventionService({
        database: connection.database,
        fixtureNamespace: harness.fixtureNamespace,
        now: () => currentTime,
        modelAdapterFactory: () => adapter,
        sourceTimeRuntime: enforcedRuntime,
        ...(phase === "before_dispatch"
          ? {
              beforeSourceTimeDispatch: async () => {
                signalEntry();
                await gate;
              },
            }
          : {}),
      });
      const pending = service
        .request(actor.id, harness.caseId, {
          directMentionMessageId: mentionId,
          expectedRoomVersion: sent.room.roomVersion,
          expectedCharterVersion: sent.room.charter.version,
          idempotencyKey: `ctx007-s06-${phase}-operation`,
        })
        .then(
          (value) => ({ kind: "result" as const, value }),
          (error: unknown) => ({ kind: "error" as const, error }),
        );
      try {
        await Promise.race([
          entered,
          pending.then(() => {
            throw new Error("Operation ended before the fictional barrier.");
          }),
        ]);
        const [prepared] = await connection.database
          .select()
          .from(aiInterventions)
          .where(eq(aiInterventions.directMentionMessageId, mentionId));
        expect(prepared).toMatchObject({ status: "pending" });
        if (!prepared || prepared.manifestId === null) {
          throw new Error(
            "Expected the legacy preparation to retain its manifest",
          );
        }
        const preparedManifestId = prepared.manifestId;
        const items = await connection.database
          .select()
          .from(decisionCoreManifestItems)
          .where(eq(decisionCoreManifestItems.manifestId, preparedManifestId));
        expect(items.map((item) => item.sourceId)).toContain(
          `message:${mentionId}:v1`,
        );
        const futureUse = createRoomMessageFutureAiUseService({
          database: connection.database,
          fixtureNamespace: harness.fixtureNamespace,
          now: () => currentTime,
        });
        const withdrawalInput = {
          expectedMessageVersion: 1,
          expectedFutureUseVersion: 1,
          expectedFutureUseState: "eligible" as const,
          expectedCompatibilityRevision:
            sharedAiSourceTimeCompatibilityRevision,
          idempotencyKey: `ctx007-s06-${phase}-withdrawal`,
        };
        await expect(
          futureUse.withdrawFutureUse(
            partner.id,
            harness.caseId,
            mentionId,
            withdrawalInput,
          ),
        ).rejects.toMatchObject({ code: "forbidden" });
        const withdrawn = await futureUse.withdrawFutureUse(
          actor.id,
          harness.caseId,
          mentionId,
          withdrawalInput,
        );
        expect(withdrawn.withdrawal.invalidatedPendingOperationCount).toBe(1);
        release();
        const outcome = await pending;
        expect(outcome.kind).toBe("error");
        if (outcome.kind !== "error")
          throw new Error("Unexpected fictional publication.");
        expect(outcome.error).toMatchObject({
          code: phase === "before_dispatch" ? "consent_required" : "forbidden",
        });
        expect(calls).toBe(phase === "before_dispatch" ? 0 : 1);
        const [operation] = await connection.database
          .select()
          .from(aiInterventions)
          .where(eq(aiInterventions.id, prepared!.id));
        expect(operation).toMatchObject({
          status: "withheld",
          failureKind: "context_revoked",
          invalidatedByOperationId: withdrawn.receipt.operationId,
          displayMessageId: null,
        });
        const receipts = await connection.database
          .select()
          .from(modelExecutionReceipts)
          .where(eq(modelExecutionReceipts.operationId, prepared!.id));
        expect(receipts).toHaveLength(phase === "before_dispatch" ? 0 : 1);
        if (phase === "after_dispatch")
          expect(receipts[0]).toMatchObject({
            resultClass: "completed",
            provider: "fake",
          });
        const messages = await connection.database
          .select()
          .from(roomMessages)
          .where(eq(roomMessages.caseId, harness.caseId));
        expect(
          messages.filter(
            (message) =>
              message.id === mentionId && message.authorType === "human",
          ),
        ).toHaveLength(1);
        expect(
          messages.filter(
            (message) => message.authorType === "shared_facilitator",
          ),
        ).toHaveLength(0);
      } finally {
        release();
        await pending;
      }
    },
  );

  it.each(["disabled", "shadow"] as const)(
    "[EMO-CTX-SHR-SOURCE-001] %s records a content-free denial and invokes no adapter",
    async (mode) => {
      const harness = await createHarness(`flag-${mode}`);
      const mentionId = randomUUID();
      const sent = await harness.room.sendMessage(
        harness.maya.id,
        harness.caseId,
        {
          text: "@Emorapy, reflect this exact current message.",
          clientMessageId: mentionId,
          expectedRoomVersion: harness.generated.result.roomVersion,
          facilitatorRequested: true,
          idempotencyKey: `ctx004a-${mode}-message`,
        },
      );
      const capture = createCapturingAdapter();
      const service = createSharedInterventionService({
        database: connection.database,
        fixtureNamespace: harness.fixtureNamespace,
        now: () => currentTime,
        modelAdapterFactory: () => capture.adapter,
        sourceTimeRuntime: { ...enforcedRuntime, mode },
      });
      await expect(
        service.request(harness.maya.id, harness.caseId, {
          directMentionMessageId: mentionId,
          expectedRoomVersion: sent.room.roomVersion,
          expectedCharterVersion: sent.room.charter.version,
          idempotencyKey: `ctx004a-${mode}-request`,
        }),
      ).rejects.toMatchObject({ code: "model_unavailable" });
      expect(capture.invocationCount()).toBe(0);
      const [receipt] = await connection.database
        .select({
          runtimeMode: sharedAiSourceTimeReceipts.runtimeMode,
          outcome: sharedAiSourceTimeReceipts.outcome,
          reasonCode: sharedAiSourceTimeReceipts.reasonCode,
          providerHandoffAllowed:
            sharedAiSourceTimeReceipts.providerHandoffAllowed,
          sourceSetDigest: sharedAiSourceTimeReceipts.sourceSetDigest,
        })
        .from(sharedAiSourceTimeReceipts)
        .where(
          and(
            eq(sharedAiSourceTimeReceipts.caseId, harness.caseId),
            eq(sharedAiSourceTimeReceipts.runtimeMode, mode),
            eq(sharedAiSourceTimeReceipts.outcome, "denied"),
          ),
        )
        .limit(1);
      expect(receipt).toEqual({
        runtimeMode: mode,
        outcome: "denied",
        reasonCode:
          mode === "disabled" ? "runtime_disabled" : "shadow_zero_handoff",
        providerHandoffAllowed: false,
        sourceSetDigest: null,
      });
    },
  );

  it("[EMO-CTX-SHR-SOURCE-001] requires the database gate even when runtime mode is enforced", async () => {
    const fixtureNamespace = `${runNamespace}-runtime-db-gate`;
    expect(
      await readSharedAiSourceTimeQualificationUsing(connection.database, {
        fixtureNamespace: `${fixtureNamespace}-absent`,
        runtime: enforcedRuntime,
      }),
    ).toEqual({
      status: "unavailable",
      observedCompatibilityRevision: null,
      observedSelectorRevision: null,
    });
    await ensureSharedAiSourceTimeControlUsing(
      connection.database,
      fixtureNamespace,
    );
    expect(
      await readSharedAiSourceTimeQualificationUsing(connection.database, {
        fixtureNamespace,
        runtime: enforcedRuntime,
      }),
    ).toEqual({
      status: "unavailable",
      observedCompatibilityRevision: sharedAiSourceTimeCompatibilityRevision,
      observedSelectorRevision: sharedAiSourceTimeSelectorRevision,
    });
    const receipts: unknown[] = [];
    const factory = createConfiguredModelAdapterFactory({
      environment: {
        MODEL_PROVIDER: "fake",
        CTX_SHARED_AI_SOURCE_TIME_MODE: "enforced",
      },
      database: connection.database,
      fixtureNamespace,
      writer: {
        write: async (receipt) => {
          receipts.push(receipt);
        },
      },
      now: () => currentTime,
    });
    await expect(
      factory("success").invoke(
        modelTaskRequestFixture("AI-SHR-FRAME-001"),
        new AbortController().signal,
      ),
    ).rejects.toThrow("Model provider request failed.");
    expect(receipts).toHaveLength(1);

    await setSharedAiSourceTimeControlUsing(
      connection.database,
      fixtureNamespace,
      { executionState: "enforced", now: currentTime },
    );
    expect(
      await readSharedAiSourceTimeQualificationUsing(connection.database, {
        fixtureNamespace,
        runtime: enforcedRuntime,
      }),
    ).toEqual({
      status: "enforced",
      observedCompatibilityRevision: sharedAiSourceTimeCompatibilityRevision,
      observedSelectorRevision: sharedAiSourceTimeSelectorRevision,
    });
    expect(
      await readSharedAiSourceTimeQualificationUsing(connection.database, {
        fixtureNamespace,
        runtime: { ...enforcedRuntime, mode: "disabled" },
      }),
    ).toEqual({
      status: "unavailable",
      observedCompatibilityRevision: sharedAiSourceTimeCompatibilityRevision,
      observedSelectorRevision: sharedAiSourceTimeSelectorRevision,
    });
    await expect(
      factory("success").invoke(
        modelTaskRequestFixture("AI-SHR-FRAME-001"),
        new AbortController().signal,
      ),
    ).resolves.toMatchObject({ kind: "completed" });

    const mismatchedRuntime = {
      ...enforcedRuntime,
      expectedCompatibilityRevision:
        sharedAiSourceTimeCompatibilityRevision + 1,
    } as unknown as typeof enforcedRuntime;
    expect(
      await readSharedAiSourceTimeQualificationUsing(connection.database, {
        fixtureNamespace,
        runtime: mismatchedRuntime,
      }),
    ).toEqual({
      status: "mismatch",
      observedCompatibilityRevision: sharedAiSourceTimeCompatibilityRevision,
      observedSelectorRevision: sharedAiSourceTimeSelectorRevision,
    });
    expect(
      await isSharedAiSourceTimeSelectionEnabledUsing(connection.database, {
        fixtureNamespace,
        runtime: mismatchedRuntime,
      }),
    ).toBe(false);
    expect(
      await connection.database.transaction((transaction) =>
        lockSharedAiSourceTimeControlForDispatchUsing(transaction, {
          fixtureNamespace,
          runtime: mismatchedRuntime,
        }),
      ),
    ).toBe(false);
  });

  it("[EMO-CTX-SHR-SOURCE-001] permits only semantically identical operation-phase receipt replay", async () => {
    const fixtureNamespace = `${runNamespace}-receipt-replay`;
    const operationId = randomUUID();
    const input = {
      fixtureNamespace,
      operationId,
      caseId: null,
      taskId: "AI-SHR-CONVERSE-001" as const,
      purpose: "shared_conversation" as const,
      phase: "dispatch" as const,
      runtimeMode: "enforced" as const,
      compatibilityRevision: sharedAiSourceTimeCompatibilityRevision,
      selectedSourceCount: 1,
      omittedSourceCount: 0,
      sourceSetDigest: "a".repeat(64),
      outcome: "allowed" as const,
      reasonCode: "local_dispatch_authorized",
      providerHandoffAllowed: false,
      createdAt: currentTime,
    };
    await recordSharedAiSourceTimeReceiptUsing(connection.database, input);
    await expect(
      recordSharedAiSourceTimeReceiptUsing(connection.database, {
        ...input,
        createdAt: new Date(currentTime.getTime() + 1_000),
      }),
    ).resolves.toBeUndefined();
    await expect(
      recordSharedAiSourceTimeReceiptUsing(connection.database, {
        ...input,
        selectedSourceCount: 0,
        omittedSourceCount: 1,
        outcome: "denied",
        reasonCode: "dispatch_authority_changed",
      }),
    ).rejects.toMatchObject({
      code: "conflict",
      currentState: "source_time_receipt_conflict",
    });
    const rows = await connection.database
      .select({ id: sharedAiSourceTimeReceipts.id })
      .from(sharedAiSourceTimeReceipts)
      .where(
        and(
          eq(sharedAiSourceTimeReceipts.fixtureNamespace, fixtureNamespace),
          eq(sharedAiSourceTimeReceipts.operationId, operationId),
          eq(sharedAiSourceTimeReceipts.phase, "dispatch"),
        ),
      );
    expect(rows).toHaveLength(1);
    await expect(
      connection.database
        .update(sharedAiSourceTimeReceipts)
        .set({ reasonCode: "rewritten_dispatch_authorized" })
        .where(eq(sharedAiSourceTimeReceipts.id, rows[0]!.id)),
    ).rejects.toMatchObject({
      cause: {
        message: expect.stringMatching(
          /Shared AI source-time receipts are append-only/,
        ),
      },
    });
    await expect(
      connection.database
        .delete(sharedAiSourceTimeReceipts)
        .where(eq(sharedAiSourceTimeReceipts.id, rows[0]!.id)),
    ).rejects.toMatchObject({
      cause: {
        message: expect.stringMatching(
          /Shared AI source-time receipts are append-only/,
        ),
      },
    });
  });

  it.each([
    {
      label: "blank-reply",
      safetyCheckRequested: false,
      expectedCode: "invalid_model_output",
      expectedFailure: "invalid_output_schema",
    },
    {
      label: "blank-safety",
      safetyCheckRequested: true,
      expectedCode: "safety_hold",
      expectedFailure: "safety_signal",
    },
  ] as const)(
    "[EMO-ACTIVE-061] withholds a whitespace-only direct Mention result: $label",
    async ({ label, safetyCheckRequested, expectedCode, expectedFailure }) => {
      const harness = await createHarness(label);
      const mentionId = randomUUID();
      const messageText = "@Emorapy, help us understand this moment.";
      const sent = await harness.room.sendMessage(
        harness.maya.id,
        harness.caseId,
        {
          text: messageText,
          clientMessageId: mentionId,
          expectedRoomVersion: harness.generated.result.roomVersion,
          facilitatorRequested: true,
          idempotencyKey: `active061-${label}-message`,
        },
      );
      async function facilitatorMessageIds() {
        const rows = await connection.database
          .select({ id: roomMessages.id })
          .from(roomMessages)
          .where(
            and(
              eq(roomMessages.fixtureNamespace, harness.fixtureNamespace),
              eq(roomMessages.caseId, harness.caseId),
              eq(roomMessages.authorType, "shared_facilitator"),
            ),
          );
        return rows.map(({ id }) => id).sort();
      }
      const existingAiMessages = await facilitatorMessageIds();
      let invocationCount = 0;
      const fake = createFakeModelAdapter({ fixture: "success" });
      const adapter: ModelAdapter = {
        invoke: async (request, signal, options) => {
          invocationCount += 1;
          const result = await fake.invoke(request, signal, options);
          if (
            result.kind !== "completed" ||
            result.output === null ||
            typeof result.output !== "object" ||
            Array.isArray(result.output)
          ) {
            throw new Error("Expected the fictional adapter to complete.");
          }
          return {
            ...result,
            output: {
              ...result.output,
              userVisibleText: " \n\t",
              safetyCheckRequested,
            },
          };
        },
      };
      const service = createSharedInterventionService({
        database: connection.database,
        fixtureNamespace: harness.fixtureNamespace,
        now: () => currentTime,
        modelAdapterFactory: () => adapter,
        sourceTimeRuntime: enforcedRuntime,
      });

      await expect(
        service.request(harness.maya.id, harness.caseId, {
          directMentionMessageId: mentionId,
          expectedRoomVersion: sent.room.roomVersion,
          expectedCharterVersion: sent.room.charter.version,
          idempotencyKey: `active061-${label}-request`,
        }),
      ).rejects.toMatchObject({ code: expectedCode });
      expect(invocationCount).toBe(1);

      const [intervention] = await connection.database
        .select({
          status: aiInterventions.status,
          failureKind: aiInterventions.failureKind,
          displayMessageId: aiInterventions.displayMessageId,
          output: aiInterventions.output,
        })
        .from(aiInterventions)
        .where(
          and(
            eq(aiInterventions.fixtureNamespace, harness.fixtureNamespace),
            eq(aiInterventions.directMentionMessageId, mentionId),
          ),
        );
      expect(intervention).toEqual({
        status: "withheld",
        failureKind: expectedFailure,
        displayMessageId: null,
        output: null,
      });
      expect(await facilitatorMessageIds()).toEqual(existingAiMessages);
      const [humanMessage] = await connection.database
        .select({
          id: roomMessages.id,
          displayContent: roomMessages.displayContent,
        })
        .from(roomMessages)
        .where(
          and(
            eq(roomMessages.fixtureNamespace, harness.fixtureNamespace),
            eq(roomMessages.id, mentionId),
          ),
        );
      expect(humanMessage).toEqual({
        id: mentionId,
        displayContent: messageText,
      });
    },
  );

  it("[EMO-CTX-SHR-SOURCE-006] seals a referenced manifest and both item tables against mutation", async () => {
    const harness = await createHarness("manifest-seal");
    const mentionId = randomUUID();
    const sent = await harness.room.sendMessage(
      harness.maya.id,
      harness.caseId,
      {
        text: "@Emorapy, seal the exact sources used for this response.",
        clientMessageId: mentionId,
        expectedRoomVersion: harness.generated.result.roomVersion,
        facilitatorRequested: true,
        idempotencyKey: "ctx004a-manifest-seal-message",
      },
    );
    const service = createSharedInterventionService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      now: () => currentTime,
      modelAdapterFactory: () => createFakeModelAdapter({ fixture: "success" }),
      sourceTimeRuntime: enforcedRuntime,
    });
    await service.request(harness.maya.id, harness.caseId, {
      directMentionMessageId: mentionId,
      expectedRoomVersion: sent.room.roomVersion,
      expectedCharterVersion: sent.room.charter.version,
      idempotencyKey: "ctx004a-manifest-seal-request",
    });
    const [consumer] = await connection.database
      .select({
        id: aiInterventions.id,
        manifestId: aiInterventions.manifestId,
      })
      .from(aiInterventions)
      .where(eq(aiInterventions.directMentionMessageId, mentionId));
    expect(consumer).toBeDefined();
    if (!consumer || consumer.manifestId === null) {
      throw new Error("Expected the legacy consumer to retain its manifest");
    }
    const consumerManifestId = consumer.manifestId;
    const [item] = await connection.database
      .select()
      .from(decisionCoreManifestItems)
      .where(eq(decisionCoreManifestItems.manifestId, consumerManifestId))
      .limit(1);
    expect(item).toBeDefined();
    const [seal] = await connection.database
      .select()
      .from(decisionCoreManifestSeals)
      .where(eq(decisionCoreManifestSeals.manifestId, consumerManifestId));
    const [regularItemCount] = await connection.database
      .select({ count: sql<number>`count(*)::int` })
      .from(decisionCoreManifestItems)
      .where(eq(decisionCoreManifestItems.manifestId, consumerManifestId));
    const [memoryItemCount] = await connection.database
      .select({ count: sql<number>`count(*)::int` })
      .from(decisionCoreMemoryManifestItems)
      .where(
        eq(decisionCoreMemoryManifestItems.manifestId, consumerManifestId),
      );
    expect(seal?.sealedItemCount).toBe(
      regularItemCount!.count + memoryItemCount!.count,
    );
    await expect(
      connection.database
        .update(decisionCoreManifestSeals)
        .set({ sealedItemCount: seal!.sealedItemCount + 1 })
        .where(eq(decisionCoreManifestSeals.manifestId, consumerManifestId)),
    ).rejects.toMatchObject({
      cause: {
        message: expect.stringMatching(
          /Decision Core manifest seals are append-only/,
        ),
      },
    });
    await expect(
      connection.database
        .delete(decisionCoreManifestSeals)
        .where(eq(decisionCoreManifestSeals.manifestId, consumerManifestId)),
    ).rejects.toMatchObject({
      cause: {
        message: expect.stringMatching(
          /Decision Core manifest seals are append-only/,
        ),
      },
    });

    await expect(
      connection.database
        .update(decisionCoreManifests)
        .set({ manifestHash: "f".repeat(64) })
        .where(eq(decisionCoreManifests.id, consumerManifestId)),
    ).rejects.toMatchObject({
      cause: {
        message: expect.stringMatching(/Decision Core manifests are immutable/),
      },
    });
    await expect(
      connection.database
        .delete(decisionCoreManifests)
        .where(eq(decisionCoreManifests.id, consumerManifestId)),
    ).rejects.toMatchObject({
      cause: {
        message: expect.stringMatching(/Decision Core manifests are immutable/),
      },
    });
    await expect(
      connection.database
        .update(decisionCoreManifestItems)
        .set({ contentHash: "e".repeat(64) })
        .where(
          and(
            eq(decisionCoreManifestItems.manifestId, consumerManifestId),
            eq(decisionCoreManifestItems.ordinal, item!.ordinal),
          ),
        ),
    ).rejects.toMatchObject({
      cause: {
        message: expect.stringMatching(
          /Decision Core manifest items are immutable/,
        ),
      },
    });
    await expect(
      connection.database
        .delete(decisionCoreManifestItems)
        .where(
          and(
            eq(decisionCoreManifestItems.manifestId, consumerManifestId),
            eq(decisionCoreManifestItems.ordinal, item!.ordinal),
          ),
        ),
    ).rejects.toMatchObject({
      cause: {
        message: expect.stringMatching(
          /Decision Core manifest items are immutable/,
        ),
      },
    });
    await expect(
      connection.database.insert(decisionCoreManifestItems).values({
        ...item!,
        ordinal: item!.ordinal + 100,
        sourceId: `${item!.sourceId}:post-seal`,
      }),
    ).rejects.toMatchObject({
      cause: {
        message: expect.stringMatching(
          /Decision Core manifest item set is permanently sealed/,
        ),
      },
    });
    await expect(
      connection.database.insert(decisionCoreMemoryManifestItems).values({
        manifestId: consumerManifestId,
        ordinal: item!.ordinal + 100,
        sourceId: `memory:${randomUUID()}:v1`,
        sourceVersion: 1,
        sourceUserId: harness.maya.id,
        memoryItemId: randomUUID(),
        memoryItemVersion: 1,
        authority: "shared_perspective",
        contentHash: "d".repeat(64),
      }),
    ).rejects.toMatchObject({
      cause: {
        message: expect.stringMatching(
          /Decision Core manifest item set is permanently sealed/,
        ),
      },
    });

    await expect(
      connection.database
        .update(aiInterventions)
        .set({ manifestId: randomUUID() })
        .where(eq(aiInterventions.id, consumer.id)),
    ).rejects.toMatchObject({
      cause: {
        message: expect.stringMatching(
          /Decision Core consumer manifest binding is immutable/,
        ),
      },
    });

    await connection.database
      .delete(aiInterventions)
      .where(eq(aiInterventions.id, consumer!.id));
    const remainingConsumers = await connection.database
      .select({ id: aiInterventions.id })
      .from(aiInterventions)
      .where(eq(aiInterventions.manifestId, consumerManifestId));
    expect(remainingConsumers).toHaveLength(0);
    const [permanentSeal] = await connection.database
      .select()
      .from(decisionCoreManifestSeals)
      .where(eq(decisionCoreManifestSeals.manifestId, consumerManifestId));
    expect(permanentSeal).toEqual(seal);
    await expect(
      connection.database.insert(decisionCoreManifestItems).values({
        ...item!,
        ordinal: item!.ordinal + 101,
        sourceId: `${item!.sourceId}:post-consumer-removal`,
      }),
    ).rejects.toMatchObject({
      cause: {
        message: expect.stringMatching(
          /Decision Core manifest item set is permanently sealed/,
        ),
      },
    });
  });

  it("[EMO-CTX-SHR-SOURCE-005] fails closed when a sealed historical AI producer digest disagrees with its exact dependencies", async () => {
    const harness = await createHarness("historical-ai-digest-drift");
    const sourceMessageId = randomUUID();
    const sourceText =
      "Exact eligible source for a corrupt historical producer.";
    const sent = await harness.room.sendMessage(
      harness.maya.id,
      harness.caseId,
      {
        text: sourceText,
        clientMessageId: sourceMessageId,
        expectedRoomVersion: harness.generated.result.roomVersion,
        facilitatorRequested: false,
        idempotencyKey: "ctx004a-digest-source-message",
      },
    );
    const interventionId = randomUUID();
    const manifestId = randomUUID();
    const displayMessageId = randomUUID();
    const manifestHash = "a".repeat(64);
    const configuration = modelTaskRegistry["AI-SHR-CONVERSE-001"];
    const [charter] = await connection.database
      .select({
        id: roomCharterVersions.id,
        version: roomCharterVersions.version,
        mode: roomCharterVersions.mode,
      })
      .from(roomCharterVersions)
      .where(
        and(
          eq(roomCharterVersions.caseId, harness.caseId),
          eq(roomCharterVersions.version, sent.room.charter.version),
          eq(roomCharterVersions.fixtureNamespace, harness.fixtureNamespace),
        ),
      );
    expect(charter).toBeDefined();
    const producingModelCompatibilityDigest = historicalAiCompatibilityDigest({
      taskId: "AI-SHR-CONVERSE-001",
      taskVersion: configuration.taskVersion,
      promptVersion: configuration.promptVersion,
      schemaVersion: configuration.schemaVersion,
      manifestHash,
      compatibilityRevision: sharedAiSourceTimeCompatibilityRevision,
    });
    const exactSourceSetDigest = sharedAiSourceTimeSourceSetDigest([
      {
        messageId: sourceMessageId,
        messageVersion: 1,
        sourceAuthorFutureUseVersion: 1,
      },
    ]);
    const driftedSourceSetDigest =
      exactSourceSetDigest === "b".repeat(64) ? "c".repeat(64) : "b".repeat(64);

    await connection.database.insert(roomMessages).values({
      id: displayMessageId,
      caseId: harness.caseId,
      authorType: "shared_facilitator",
      authorUserId: null,
      messageType: "facilitator_intervention",
      displayContent: "Historical response whose producer digest is corrupt.",
      clientMessageId: null,
      facilitatorRequested: false,
      roomVersion: sent.room.roomVersion + 1,
      status: "saved",
      version: 1,
      charterVersionAtCreation: sent.room.charter.version,
      creationSharedAiUseClass: "ordinary_allowed",
      sourceAuthorFutureUseVersion: 1,
      sourceAuthorFutureUseState: "eligible",
      retrospectiveGrantId: null,
      retrospectiveGrantVersion: null,
      futureSharedAiUseStatus: "eligible",
      sourceTimeCompatibilityRevision: sharedAiSourceTimeCompatibilityRevision,
      producingModelCompatibilityDigest,
      sourceTimeMigrationProvenance: "new_write",
      sourceTimeMigratedAt: currentTime,
      createdAt: currentTime,
      fixtureNamespace: harness.fixtureNamespace,
    });
    await connection.database.insert(decisionCoreManifests).values({
      id: manifestId,
      caseId: harness.caseId,
      operationId: interventionId,
      taskId: "AI-SHR-CONVERSE-001",
      roomVersion: sent.room.roomVersion,
      charterVersionId: charter!.id,
      charterVersion: charter!.version,
      charterMode: charter!.mode,
      manifestHash,
      createdByUserId: harness.maya.id,
      createdAt: currentTime,
      fixtureNamespace: harness.fixtureNamespace,
    });
    await connection.database.insert(decisionCoreManifestItems).values({
      manifestId,
      ordinal: 0,
      subjectType: "room_message",
      sourceId: `message:${sourceMessageId}:v1`,
      sourceVersion: 1,
      sourceUserId: harness.maya.id,
      claimId: null,
      claimVersion: null,
      roomMessageId: sourceMessageId,
      authority: "shared_human_message",
      contentHash: createHash("sha256").update(sourceText).digest("hex"),
    });
    await connection.database.insert(aiInterventions).values({
      id: interventionId,
      caseId: harness.caseId,
      actorUserId: harness.maya.id,
      directMentionMessageId: sourceMessageId,
      idempotencyKey: "ctx004a-digest-corrupt-producer",
      requestFingerprint: "c".repeat(64),
      triggerType: "direct_mention",
      charterVersionId: charter!.id,
      charterVersion: charter!.version,
      manifestId,
      taskId: "AI-SHR-CONVERSE-001",
      taskVersion: configuration.taskVersion,
      promptVersion: configuration.promptVersion,
      schemaVersion: configuration.schemaVersion,
      sourceTimeCompatibilityRevision: sharedAiSourceTimeCompatibilityRevision,
      sourceTimeSelectorRevision: sharedAiSourceTimeSelectorRevision,
      sourceTimeSourceSetDigest: driftedSourceSetDigest,
      output: {
        userVisibleText:
          "Historical response whose producer digest is corrupt.",
        replyToSourceId: `message:${sourceMessageId}:v1`,
      },
      status: "displayed",
      returnedModel: "fake-model",
      latencyMs: 1,
      displayMessageId,
      createdAt: currentTime,
      startedAt: currentTime,
      completedAt: currentTime,
      fixtureNamespace: harness.fixtureNamespace,
    });
    const [historicalMessage] = await connection.database
      .select({
        roomId: roomMessages.roomId,
        messageSequence: roomMessages.messageSequence,
      })
      .from(roomMessages)
      .where(eq(roomMessages.id, displayMessageId));
    expect(driftedSourceSetDigest).not.toBe(exactSourceSetDigest);
    await expect(
      selectEligibleConversationMessagesUsing(connection.database, {
        fixtureNamespace: harness.fixtureNamespace,
        caseId: harness.caseId,
        roomId: historicalMessage!.roomId!,
        purpose: "shared_conversation",
        participantUserIds: [harness.maya.id, harness.daniel.id],
        throughMessageSequence: historicalMessage!.messageSequence!,
        mandatoryMessageId: displayMessageId,
        now: currentTime,
      }),
    ).rejects.toMatchObject({
      code: "consent_required",
      currentState: "mandatory_source_ineligible",
    });
  });

  it("[EMO-CTX-SHR-SOURCE-005] fails closed when a historical AI producer depends on a same-or-newer message", async () => {
    const harness = await createHarness("historical-ai-temporal-fence");
    const currentRoom = await harness.room.getRoom(
      harness.maya.id,
      harness.caseId,
    );
    const [charter] = await connection.database
      .select({
        id: roomCharterVersions.id,
        version: roomCharterVersions.version,
        mode: roomCharterVersions.mode,
      })
      .from(roomCharterVersions)
      .where(
        and(
          eq(roomCharterVersions.caseId, harness.caseId),
          eq(roomCharterVersions.version, currentRoom.charter.version),
          eq(roomCharterVersions.fixtureNamespace, harness.fixtureNamespace),
        ),
      );
    expect(charter).toBeDefined();

    const interventionId = randomUUID();
    const manifestId = randomUUID();
    const displayMessageId = randomUUID();
    const laterSourceMessageId = randomUUID();
    const laterSourceText =
      "This corrupt dependency was appended after its alleged AI consumer.";
    const manifestHash = "9".repeat(64);
    const configuration = modelTaskRegistry["AI-SHR-CONVERSE-001"];
    const producingModelCompatibilityDigest = historicalAiCompatibilityDigest({
      taskId: "AI-SHR-CONVERSE-001",
      taskVersion: configuration.taskVersion,
      promptVersion: configuration.promptVersion,
      schemaVersion: configuration.schemaVersion,
      manifestHash,
      compatibilityRevision: sharedAiSourceTimeCompatibilityRevision,
    });
    const sourceTimeSnapshot = {
      charterVersionAtCreation: charter!.version,
      creationSharedAiUseClass: "ordinary_allowed" as const,
      sourceAuthorFutureUseVersion: 1,
      sourceAuthorFutureUseState: "eligible" as const,
      retrospectiveGrantId: null,
      retrospectiveGrantVersion: null,
      futureSharedAiUseStatus: "eligible" as const,
      sourceTimeCompatibilityRevision: sharedAiSourceTimeCompatibilityRevision,
      sourceTimeMigrationProvenance: "new_write",
      sourceTimeMigratedAt: currentTime,
    } as const;
    await connection.database.insert(roomMessages).values({
      id: displayMessageId,
      caseId: harness.caseId,
      authorType: "shared_facilitator",
      authorUserId: null,
      messageType: "facilitator_intervention",
      displayContent: "Historical response with impossible temporal lineage.",
      clientMessageId: null,
      facilitatorRequested: false,
      roomVersion: currentRoom.roomVersion + 1,
      status: "saved",
      version: 1,
      ...sourceTimeSnapshot,
      producingModelCompatibilityDigest,
      createdAt: currentTime,
      fixtureNamespace: harness.fixtureNamespace,
    });
    await connection.database.insert(roomMessages).values({
      id: laterSourceMessageId,
      caseId: harness.caseId,
      authorType: "human",
      authorUserId: harness.maya.id,
      messageType: "human",
      displayContent: laterSourceText,
      clientMessageId: randomUUID(),
      facilitatorRequested: false,
      roomVersion: currentRoom.roomVersion + 2,
      status: "saved",
      version: 1,
      ...sourceTimeSnapshot,
      producingModelCompatibilityDigest: null,
      createdAt: new Date(currentTime.getTime() + 1_000),
      fixtureNamespace: harness.fixtureNamespace,
    });
    const temporalRows = await connection.database
      .select({
        id: roomMessages.id,
        roomId: roomMessages.roomId,
        messageSequence: roomMessages.messageSequence,
      })
      .from(roomMessages)
      .where(
        sql`${roomMessages.id} in (${displayMessageId}, ${laterSourceMessageId})`,
      );
    const displayMessage = temporalRows.find(
      (message) => message.id === displayMessageId,
    );
    const laterSourceMessage = temporalRows.find(
      (message) => message.id === laterSourceMessageId,
    );
    expect(laterSourceMessage!.messageSequence).toBeGreaterThanOrEqual(
      displayMessage!.messageSequence!,
    );

    const exactSourceSetDigest = sharedAiSourceTimeSourceSetDigest([
      {
        messageId: laterSourceMessageId,
        messageVersion: 1,
        sourceAuthorFutureUseVersion: 1,
      },
    ]);
    await connection.database.insert(decisionCoreManifests).values({
      id: manifestId,
      caseId: harness.caseId,
      operationId: interventionId,
      taskId: "AI-SHR-CONVERSE-001",
      roomVersion: currentRoom.roomVersion + 2,
      charterVersionId: charter!.id,
      charterVersion: charter!.version,
      charterMode: charter!.mode,
      manifestHash,
      createdByUserId: harness.maya.id,
      createdAt: currentTime,
      fixtureNamespace: harness.fixtureNamespace,
    });
    await connection.database.insert(decisionCoreManifestItems).values({
      manifestId,
      ordinal: 0,
      subjectType: "room_message",
      sourceId: `message:${laterSourceMessageId}:v1`,
      sourceVersion: 1,
      sourceUserId: harness.maya.id,
      claimId: null,
      claimVersion: null,
      roomMessageId: laterSourceMessageId,
      authority: "shared_human_message",
      contentHash: createHash("sha256").update(laterSourceText).digest("hex"),
    });
    await connection.database.insert(aiInterventions).values({
      id: interventionId,
      caseId: harness.caseId,
      actorUserId: harness.maya.id,
      directMentionMessageId: laterSourceMessageId,
      idempotencyKey: "ctx004a-temporal-corrupt-producer",
      requestFingerprint: "8".repeat(64),
      triggerType: "direct_mention",
      charterVersionId: charter!.id,
      charterVersion: charter!.version,
      manifestId,
      taskId: "AI-SHR-CONVERSE-001",
      taskVersion: configuration.taskVersion,
      promptVersion: configuration.promptVersion,
      schemaVersion: configuration.schemaVersion,
      sourceTimeCompatibilityRevision: sharedAiSourceTimeCompatibilityRevision,
      sourceTimeSelectorRevision: sharedAiSourceTimeSelectorRevision,
      sourceTimeSourceSetDigest: exactSourceSetDigest,
      output: {
        userVisibleText:
          "Historical response with impossible temporal lineage.",
        replyToSourceId: `message:${laterSourceMessageId}:v1`,
      },
      status: "displayed",
      returnedModel: "fake-model",
      latencyMs: 1,
      displayMessageId,
      createdAt: currentTime,
      startedAt: currentTime,
      completedAt: currentTime,
      fixtureNamespace: harness.fixtureNamespace,
    });
    await expect(
      selectEligibleConversationMessagesUsing(connection.database, {
        fixtureNamespace: harness.fixtureNamespace,
        caseId: harness.caseId,
        roomId: displayMessage!.roomId!,
        purpose: "shared_conversation",
        participantUserIds: [harness.maya.id, harness.daniel.id],
        throughMessageSequence: displayMessage!.messageSequence!,
        mandatoryMessageId: displayMessageId,
        now: currentTime,
      }),
    ).rejects.toMatchObject({
      code: "consent_required",
      currentState: "mandatory_source_ineligible",
    });
  });

  it("[EMO-CTX-SHR-SOURCE-005] gives every public historical selector a request-scoped Promise memo", async () => {
    const source = await readFile(
      fileURLToPath(
        new URL(
          "../../src/server/domain/room/shared-ai-source-time-authority.ts",
          import.meta.url,
        ),
      ),
      "utf8",
    );
    const selectorBoundaries = [
      [
        "export async function selectEligibleConversationMessagesUsing",
        "export async function readEligibleRoomMessageUsing",
      ],
      [
        "export async function readEligibleRoomMessageUsing",
        "export async function assertExactSelectedRoomMessagesUsing",
      ],
      [
        "export async function assertExactSelectedRoomMessagesUsing",
        "export async function lockSourceTimeDispatchAuthorityUsing",
      ],
    ] as const;
    for (const [startMarker, endMarker] of selectorBoundaries) {
      const start = source.indexOf(startMarker);
      const end = source.indexOf(endMarker, start + startMarker.length);
      expect(start).toBeGreaterThanOrEqual(0);
      expect(end).toBeGreaterThan(start);
      const selectorSource = source.slice(start, end);
      expect(selectorSource).toContain(
        "const eligibilityMemo: MessageEligibilityMemo = new Map();",
      );
      expect(selectorSource).toContain("memo: eligibilityMemo");
    }
    expect(source).toMatch(/const cached = input\.memo\.get\(memoKey\)/);
    expect(source).toMatch(/input\.memo\.set\(memoKey, eligibility\)/);
  });

  it("[EMO-CTX-SHR-SOURCE-002][003][004] denies grandfathering, accepts one exact bilateral grant, and lets later withdrawal defeat it and its AI descendant", async () => {
    const harness = await createHarness("grant-withdrawal");
    const listened = await reduceToListen(harness, "ctx004a-grant");
    const oldMessageId = randomUUID();
    await harness.room.sendMessage(harness.maya.id, harness.caseId, {
      text: "This sentence was written while the Room was Human Only.",
      clientMessageId: oldMessageId,
      expectedRoomVersion: listened.room.roomVersion,
      facilitatorRequested: false,
      idempotencyKey: "ctx004a-old-human-only-message",
    });
    const [oldMessage] = await connection.database
      .select({
        messageSequence: roomMessages.messageSequence,
        creationClass: roomMessages.creationSharedAiUseClass,
        futureStatus: roomMessages.futureSharedAiUseStatus,
      })
      .from(roomMessages)
      .where(eq(roomMessages.id, oldMessageId));
    expect(oldMessage).toMatchObject({
      creationClass: "ordinary_prohibited",
      futureStatus: "prohibited",
    });
    await increaseToMention(harness, "ctx004a-grant");

    const firstMentionId = randomUUID();
    const firstSent = await harness.room.sendMessage(
      harness.maya.id,
      harness.caseId,
      {
        text: "@Emorapy, answer without grandfathering older Human Only text.",
        clientMessageId: firstMentionId,
        facilitatorRequested: true,
        idempotencyKey: "ctx004a-first-mention",
      },
    );
    const firstCapture = createCapturingAdapter();
    const firstService = createSharedInterventionService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      now: () => currentTime,
      modelAdapterFactory: () => firstCapture.adapter,
      sourceTimeRuntime: enforcedRuntime,
    });
    await firstService.request(harness.maya.id, harness.caseId, {
      directMentionMessageId: firstMentionId,
      expectedRoomVersion: firstSent.room.roomVersion,
      expectedCharterVersion: firstSent.room.charter.version,
      idempotencyKey: "ctx004a-first-request",
    });
    expect(
      firstCapture.requests[0]!.sourceManifest.some(
        (source) => source.sourceId === `message:${oldMessageId}:v1`,
      ),
    ).toBe(false);
    const [firstOperation] = await connection.database
      .select({ displayMessageId: aiInterventions.displayMessageId })
      .from(aiInterventions)
      .where(eq(aiInterventions.directMentionMessageId, firstMentionId));

    const futureUse = createRoomMessageFutureAiUseService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      now: () => currentTime,
    });
    const proposal = await futureUse.proposeRetrospectiveGrant(
      harness.maya.id,
      harness.caseId,
      {
        purpose: "shared_conversation",
        fromSequence: oldMessage!.messageSequence!,
        throughSequence: oldMessage!.messageSequence!,
        expiresAt: new Date(currentTime.getTime() + 24 * 60 * 60 * 1_000),
        idempotencyKey: "ctx004a-grant-proposal",
      },
    );
    const proposalReplay = await futureUse.proposeRetrospectiveGrant(
      harness.maya.id,
      harness.caseId,
      {
        purpose: "shared_conversation",
        fromSequence: oldMessage!.messageSequence!,
        throughSequence: oldMessage!.messageSequence!,
        expiresAt: new Date(currentTime.getTime() + 24 * 60 * 60 * 1_000),
        idempotencyKey: "ctx004a-grant-proposal",
      },
    );
    expect(proposalReplay.grant.id).toBe(proposal.grant.id);
    expect(proposalReplay.receipt.idempotencyStatus).toBe("replayed");
    const participantSnapshots = await connection.database
      .select({
        participantUserId:
          roomMessageRetrospectiveGrantParticipants.participantUserId,
        participantVersion:
          roomMessageRetrospectiveGrantParticipants.participantVersion,
      })
      .from(roomMessageRetrospectiveGrantParticipants)
      .where(
        eq(
          roomMessageRetrospectiveGrantParticipants.grantId,
          proposal.grant.id,
        ),
      );
    expect(participantSnapshots).toHaveLength(2);
    await expect(
      connection.database
        .update(roomMessageRetrospectiveGrantParticipants)
        .set({
          participantVersion: participantSnapshots[0]!.participantVersion + 1,
        })
        .where(
          and(
            eq(
              roomMessageRetrospectiveGrantParticipants.grantId,
              proposal.grant.id,
            ),
            eq(
              roomMessageRetrospectiveGrantParticipants.participantUserId,
              participantSnapshots[0]!.participantUserId,
            ),
          ),
        ),
    ).rejects.toMatchObject({
      cause: {
        message: expect.stringMatching(/participant snapshots are append-only/),
      },
    });
    await expect(
      connection.database
        .update(roomMessageRetrospectiveGrants)
        .set({ status: "effective", resolvedAt: currentTime })
        .where(eq(roomMessageRetrospectiveGrants.id, proposal.grant.id)),
    ).rejects.toMatchObject({
      cause: {
        message: expect.stringMatching(
          /grant activation authority is incomplete/,
        ),
      },
    });
    const outsiderUserId = randomUUID();
    const outsiderOperationId = randomUUID();
    await connection.database.insert(users).values({
      id: outsiderUserId,
      fixtureKey: `ctx004a-outsider-${outsiderUserId}`,
      displayName: "Outsider",
      avatarKey: "outsider",
      fixtureNamespace: harness.fixtureNamespace,
    });
    await connection.database.insert(operationReceipts).values({
      id: outsiderOperationId,
      actorUserId: outsiderUserId,
      commandType: "room_message.retrospective_grant.decide",
      idempotencyKey: "ctx004a-outsider-decision",
      requestFingerprint: "d".repeat(64),
      targetId: proposal.grant.id,
      resultingVersion: proposal.grant.version,
      committedAt: currentTime,
      fixtureNamespace: harness.fixtureNamespace,
    });
    await expect(
      connection.database
        .insert(roomMessageRetrospectiveGrantDecisions)
        .values({
          id: randomUUID(),
          grantId: proposal.grant.id,
          grantVersion: proposal.grant.version,
          participantUserId: outsiderUserId,
          proposalHash: proposal.grant.proposalHash,
          decision: "approve",
          operationId: outsiderOperationId,
          createdAt: currentTime,
        }),
    ).rejects.toMatchObject({
      cause: {
        message: expect.stringMatching(
          /grant decision authority or receipt is mismatched/,
        ),
      },
    });
    const mayaApproval = await futureUse.decideRetrospectiveGrant(
      harness.maya.id,
      harness.caseId,
      proposal.grant.id,
      {
        grantVersion: proposal.grant.version,
        proposalHash: proposal.grant.proposalHash,
        decision: "approve",
        idempotencyKey: "ctx004a-grant-maya-approve",
      },
    );
    const mayaApprovalReplay = await futureUse.decideRetrospectiveGrant(
      harness.maya.id,
      harness.caseId,
      proposal.grant.id,
      {
        grantVersion: proposal.grant.version,
        proposalHash: proposal.grant.proposalHash,
        decision: "approve",
        idempotencyKey: "ctx004a-grant-maya-approve",
      },
    );
    expect(mayaApprovalReplay.operationId).toBe(mayaApproval.operationId);
    expect(mayaApprovalReplay.idempotencyStatus).toBe("replayed");
    await expect(
      connection.database
        .insert(roomMessageRetrospectiveGrantDecisions)
        .values({
          id: randomUUID(),
          grantId: proposal.grant.id,
          grantVersion: proposal.grant.version,
          participantUserId: harness.daniel.id,
          proposalHash: proposal.grant.proposalHash,
          decision: "approve",
          operationId: mayaApproval.operationId,
          createdAt: currentTime,
        }),
    ).rejects.toMatchObject({
      cause: {
        message: expect.stringMatching(
          /grant decision authority or receipt is mismatched/,
        ),
      },
    });
    await expect(
      connection.database
        .update(operationReceipts)
        .set({ committedAt: new Date(currentTime.getTime() + 1_000) })
        .where(eq(operationReceipts.id, mayaApproval.operationId)),
    ).rejects.toMatchObject({
      cause: {
        message: expect.stringMatching(
          /Referenced operation receipt is immutable/,
        ),
      },
    });
    await expect(
      connection.database
        .delete(operationReceipts)
        .where(eq(operationReceipts.id, mayaApproval.operationId)),
    ).rejects.toMatchObject({
      cause: {
        message: expect.stringMatching(
          /Referenced operation receipt is immutable/,
        ),
      },
    });
    await expect(
      connection.database
        .update(roomMessageRetrospectiveGrantDecisions)
        .set({ proposalHash: "c".repeat(64) })
        .where(
          and(
            eq(
              roomMessageRetrospectiveGrantDecisions.grantId,
              proposal.grant.id,
            ),
            eq(
              roomMessageRetrospectiveGrantDecisions.participantUserId,
              harness.maya.id,
            ),
          ),
        ),
    ).rejects.toMatchObject({
      cause: {
        message: expect.stringMatching(/grant decisions are append-only/),
      },
    });
    await expect(
      connection.database
        .update(roomMessageRetrospectiveGrants)
        .set({ status: "effective", resolvedAt: currentTime })
        .where(eq(roomMessageRetrospectiveGrants.id, proposal.grant.id)),
    ).rejects.toMatchObject({
      cause: {
        message: expect.stringMatching(
          /grant activation authority is incomplete/,
        ),
      },
    });
    const wrongProposalHash = `${proposal.grant.proposalHash.slice(0, -1)}${
      proposal.grant.proposalHash.endsWith("0") ? "1" : "0"
    }`;
    await expect(
      futureUse.decideRetrospectiveGrant(
        harness.daniel.id,
        harness.caseId,
        proposal.grant.id,
        {
          grantVersion: proposal.grant.version,
          proposalHash: wrongProposalHash,
          decision: "approve",
          idempotencyKey: "ctx004a-grant-wrong-hash",
        },
      ),
    ).rejects.toMatchObject({ code: "stale_version" });
    const effective = await futureUse.decideRetrospectiveGrant(
      harness.daniel.id,
      harness.caseId,
      proposal.grant.id,
      {
        grantVersion: proposal.grant.version,
        proposalHash: proposal.grant.proposalHash,
        decision: "approve",
        idempotencyKey: "ctx004a-grant-daniel-approve",
      },
    );
    expect(effective.status).toBe("effective");
    await expect(
      connection.database
        .delete(roomMessageRetrospectiveGrantParticipants)
        .where(
          eq(
            roomMessageRetrospectiveGrantParticipants.grantId,
            proposal.grant.id,
          ),
        ),
    ).rejects.toMatchObject({
      cause: {
        message: expect.stringMatching(/participant snapshots are append-only/),
      },
    });

    const secondMentionId = randomUUID();
    const secondSent = await harness.room.sendMessage(
      harness.daniel.id,
      harness.caseId,
      {
        text: "@Emorapy, use the newly authorized exact source.",
        clientMessageId: secondMentionId,
        facilitatorRequested: true,
        idempotencyKey: "ctx004a-second-mention",
      },
    );
    const secondCapture = createCapturingAdapter();
    const secondService = createSharedInterventionService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      now: () => currentTime,
      modelAdapterFactory: () => secondCapture.adapter,
      sourceTimeRuntime: enforcedRuntime,
    });
    await secondService.request(harness.daniel.id, harness.caseId, {
      directMentionMessageId: secondMentionId,
      expectedRoomVersion: secondSent.room.roomVersion,
      expectedCharterVersion: secondSent.room.charter.version,
      idempotencyKey: "ctx004a-second-request",
    });
    expect(
      secondCapture.requests[0]!.sourceManifest.some(
        (source) => source.sourceId === `message:${oldMessageId}:v1`,
      ),
    ).toBe(true);
    expect(
      secondCapture.requests[0]!.sourceManifest.some(
        (source) =>
          source.sourceId === `message:${firstOperation!.displayMessageId}:v1`,
      ),
    ).toBe(true);
    const [secondOperation] = await connection.database
      .select({
        displayMessageId: aiInterventions.displayMessageId,
      })
      .from(aiInterventions)
      .where(eq(aiInterventions.directMentionMessageId, secondMentionId));
    const [secondAiMessage] = await connection.database
      .select({
        roomId: roomMessages.roomId,
        messageSequence: roomMessages.messageSequence,
      })
      .from(roomMessages)
      .where(eq(roomMessages.id, secondOperation!.displayMessageId!));
    const [caseScope] = await connection.database
      .select({ relationshipId: repairCases.relationshipId })
      .from(repairCases)
      .where(eq(repairCases.id, harness.caseId));
    await connection.database
      .update(relationships)
      .set({
        version: sql`${relationships.version} + 1`,
        updatedAt: currentTime,
      })
      .where(eq(relationships.id, caseScope!.relationshipId));
    const afterParticipantEpochChange =
      await selectEligibleConversationMessagesUsing(connection.database, {
        fixtureNamespace: harness.fixtureNamespace,
        caseId: harness.caseId,
        roomId: secondAiMessage!.roomId!,
        purpose: "shared_conversation",
        participantUserIds: [harness.maya.id, harness.daniel.id],
        throughMessageSequence: secondAiMessage!.messageSequence!,
        mandatoryMessageId: secondMentionId,
        now: currentTime,
      });
    expect(
      afterParticipantEpochChange.messages.map((message) => message.messageId),
    ).not.toEqual(
      expect.arrayContaining([oldMessageId, secondOperation!.displayMessageId]),
    );
    const afterExpiry = await selectEligibleConversationMessagesUsing(
      connection.database,
      {
        fixtureNamespace: harness.fixtureNamespace,
        caseId: harness.caseId,
        roomId: secondAiMessage!.roomId!,
        purpose: "shared_conversation",
        participantUserIds: [harness.maya.id, harness.daniel.id],
        throughMessageSequence: secondAiMessage!.messageSequence!,
        mandatoryMessageId: secondMentionId,
        now: new Date(currentTime.getTime() + 24 * 60 * 60 * 1_000 + 1),
      },
    );
    expect(
      afterExpiry.messages.map((message) => message.messageId),
    ).not.toEqual(
      expect.arrayContaining([oldMessageId, secondOperation!.displayMessageId]),
    );

    await expect(
      futureUse.withdrawFutureUse(
        harness.daniel.id,
        harness.caseId,
        oldMessageId,
        {
          expectedMessageVersion: 1,
          expectedFutureUseVersion: 1,
          expectedFutureUseState: "eligible",
          expectedCompatibilityRevision:
            sharedAiSourceTimeCompatibilityRevision,
          idempotencyKey: "ctx004a-cross-author-withdrawal",
        },
      ),
    ).rejects.toMatchObject({ code: "forbidden" });
    const withdrawn = await futureUse.withdrawFutureUse(
      harness.maya.id,
      harness.caseId,
      oldMessageId,
      {
        expectedMessageVersion: 1,
        expectedFutureUseVersion: 1,
        expectedFutureUseState: "eligible",
        expectedCompatibilityRevision: sharedAiSourceTimeCompatibilityRevision,
        idempotencyKey: "ctx004a-source-author-withdrawal",
      },
    );
    expect(withdrawn.withdrawal).toMatchObject({
      sourceAuthorFutureUseVersion: 2,
      sourceAuthorFutureUseState: "withdrawn",
      transcriptVisibilityChanged: false,
    });
    const withdrawalReplay = await futureUse.withdrawFutureUse(
      harness.maya.id,
      harness.caseId,
      oldMessageId,
      {
        expectedMessageVersion: 1,
        expectedFutureUseVersion: 1,
        expectedFutureUseState: "eligible",
        expectedCompatibilityRevision: sharedAiSourceTimeCompatibilityRevision,
        idempotencyKey: "ctx004a-source-author-withdrawal",
      },
    );
    expect(withdrawalReplay.receipt).toMatchObject({
      operationId: withdrawn.receipt.operationId,
      idempotencyStatus: "replayed",
    });
    expect(
      (
        await harness.room.getRoom(harness.maya.id, harness.caseId)
      ).messages.some((message) => message.id === oldMessageId),
    ).toBe(true);

    const thirdMentionId = randomUUID();
    const thirdSent = await harness.room.sendMessage(
      harness.maya.id,
      harness.caseId,
      {
        text: "@Emorapy, continue after the source-author reduction.",
        clientMessageId: thirdMentionId,
        facilitatorRequested: true,
        idempotencyKey: "ctx004a-third-mention",
      },
    );
    const thirdCapture = createCapturingAdapter();
    const thirdService = createSharedInterventionService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      now: () => currentTime,
      modelAdapterFactory: () => thirdCapture.adapter,
      sourceTimeRuntime: enforcedRuntime,
    });
    await thirdService.request(harness.maya.id, harness.caseId, {
      directMentionMessageId: thirdMentionId,
      expectedRoomVersion: thirdSent.room.roomVersion,
      expectedCharterVersion: thirdSent.room.charter.version,
      idempotencyKey: "ctx004a-third-request",
    });
    const thirdSources = thirdCapture.requests[0]!.sourceManifest.map(
      (source) => source.sourceId,
    );
    expect(thirdSources).not.toContain(`message:${oldMessageId}:v1`);
    expect(thirdSources).not.toContain(
      `message:${secondOperation!.displayMessageId}:v1`,
    );
  });

  it("[EMO-CTX-SHR-SOURCE-004] keeps source-author authority symmetric after a role swap", async () => {
    const harness = await createHarness("role-swap");
    const messageId = randomUUID();
    await harness.room.sendMessage(harness.daniel.id, harness.caseId, {
      text: "Daniel owns future Shared-AI use of this exact source.",
      clientMessageId: messageId,
      facilitatorRequested: false,
      idempotencyKey: "ctx004a-role-swap-message",
    });
    const futureUse = createRoomMessageFutureAiUseService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      now: () => currentTime,
    });
    const input = {
      expectedMessageVersion: 1,
      expectedFutureUseVersion: 1,
      expectedFutureUseState: "eligible" as const,
      expectedCompatibilityRevision: sharedAiSourceTimeCompatibilityRevision,
      idempotencyKey: "ctx004a-role-swap-withdrawal",
    };
    await expect(
      futureUse.withdrawFutureUse(
        harness.maya.id,
        harness.caseId,
        messageId,
        input,
      ),
    ).rejects.toMatchObject({ code: "forbidden" });
    await connection.database
      .update(repairCases)
      .set({ status: "paused", updatedAt: currentTime })
      .where(eq(repairCases.id, harness.caseId));
    await expect(
      futureUse.withdrawFutureUse(
        harness.daniel.id,
        harness.caseId,
        messageId,
        input,
      ),
    ).resolves.toMatchObject({
      withdrawal: { sourceAuthorFutureUseState: "withdrawn" },
      receipt: { idempotencyStatus: "created" },
    });
    await expect(
      futureUse.withdrawFutureUse(
        harness.daniel.id,
        harness.caseId,
        messageId,
        input,
      ),
    ).resolves.toMatchObject({
      receipt: { idempotencyStatus: "replayed" },
    });
    await expect(
      futureUse.withdrawFutureUse(
        harness.daniel.id,
        harness.caseId,
        messageId,
        { ...input, expectedFutureUseVersion: 2 },
      ),
    ).rejects.toMatchObject({ code: "duplicate_mismatch" });
  });

  it("[EMO-CTX-SHR-SOURCE-002] refuses a Human Only source selected after Guide is enabled", async () => {
    const harness = await createHarness("guide-grandfathering");
    const listened = await reduceToListen(harness, "ctx004a-guide");
    const oldMessageId = randomUUID();
    await harness.room.sendMessage(harness.maya.id, harness.caseId, {
      text: "This Human Only message cannot become Guide evidence later.",
      clientMessageId: oldMessageId,
      expectedRoomVersion: listened.room.roomVersion,
      facilitatorRequested: false,
      idempotencyKey: "ctx004a-guide-old-message",
    });
    const guided = await increaseToGuide(harness, "ctx004a-guide");
    const rejectedInvocationId = randomUUID();
    await expect(
      harness.room.sendMessage(harness.daniel.id, harness.caseId, {
        text: "@Emorapy, help us clarify this selected message.",
        clientMessageId: rejectedInvocationId,
        expectedRoomVersion: guided.room.roomVersion,
        facilitatorRequested: true,
        requestKind: "selected_message_clarification",
        replyTo: { messageId: oldMessageId, messageVersion: 1 },
        idempotencyKey: "ctx004a-guide-grandfathering-atomic-reject",
      }),
    ).rejects.toMatchObject({ code: "stale_version" });
    expect(
      await connection.database
        .select({ id: roomMessages.id })
        .from(roomMessages)
        .where(eq(roomMessages.id, rejectedInvocationId)),
    ).toEqual([]);
    const capture = createCapturingAdapter();
    const service = createSharedGuideInterventionService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      now: () => currentTime,
      modelAdapterFactory: () => capture.adapter,
      sourceTimeRuntime: enforcedRuntime,
    });
    await expect(
      service.request(harness.daniel.id, harness.caseId, {
        directMentionMessageId: randomUUID(),
        selectedMessageId: oldMessageId,
        expectedRoomVersion: guided.room.roomVersion,
        expectedCharterVersion: guided.room.charter.version,
        idempotencyKey: "ctx004a-guide-grandfathering-request",
      }),
    ).resolves.toBeNull();
    expect(capture.invocationCount()).toBe(0);
  });

  it("[EMO-CTX-SHR-SOURCE-005] rejects a legacy-unknown mandatory trigger without adapter invocation", async () => {
    const harness = await createHarness("legacy-trigger");
    const currentRoom = await harness.room.getRoom(
      harness.maya.id,
      harness.caseId,
    );
    const mentionId = randomUUID();
    await connection.database.insert(roomMessages).values({
      id: mentionId,
      caseId: harness.caseId,
      authorType: "human",
      authorUserId: harness.maya.id,
      messageType: "human",
      displayContent:
        "@Emorapy, this row emulates an omitted-column legacy writer.",
      clientMessageId: randomUUID(),
      facilitatorRequested: true,
      roomVersion: currentRoom.roomVersion,
      status: "saved",
      createdAt: currentTime,
      version: 1,
      fixtureNamespace: harness.fixtureNamespace,
    });
    const capture = createCapturingAdapter();
    const service = createSharedInterventionService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      now: () => currentTime,
      modelAdapterFactory: () => capture.adapter,
      sourceTimeRuntime: enforcedRuntime,
    });
    await expect(
      service.request(harness.maya.id, harness.caseId, {
        directMentionMessageId: mentionId,
        expectedRoomVersion: currentRoom.roomVersion,
        expectedCharterVersion: currentRoom.charter.version,
        idempotencyKey: "ctx004a-legacy-trigger-request",
      }),
    ).rejects.toMatchObject({ code: "consent_required" });
    expect(capture.invocationCount()).toBe(0);
    expect(
      (
        await harness.room.getRoom(harness.maya.id, harness.caseId)
      ).messages.some((message) => message.id === mentionId),
    ).toBe(true);
  });

  it("[EMO-CTX-SHR-SOURCE-006] reauthorizes after preparation so a winning withdrawal produces zero handoff", async () => {
    const harness = await createHarness("dispatch-race");
    const mentionId = randomUUID();
    const sent = await harness.room.sendMessage(
      harness.maya.id,
      harness.caseId,
      {
        text: "@Emorapy, pause before exact dispatch authorization.",
        clientMessageId: mentionId,
        expectedRoomVersion: harness.generated.result.roomVersion,
        facilitatorRequested: true,
        idempotencyKey: "ctx004a-race-message",
      },
    );
    let releaseDispatch!: () => void;
    let prepared!: () => void;
    const preparedSignal = new Promise<void>((resolve) => {
      prepared = resolve;
    });
    const dispatchRelease = new Promise<void>((resolve) => {
      releaseDispatch = resolve;
    });
    const capture = createCapturingAdapter();
    const service = createSharedInterventionService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      now: () => currentTime,
      modelAdapterFactory: () => capture.adapter,
      sourceTimeRuntime: enforcedRuntime,
      beforeSourceTimeDispatch: async () => {
        prepared();
        await dispatchRelease;
      },
    });
    const request = service.request(harness.maya.id, harness.caseId, {
      directMentionMessageId: mentionId,
      expectedRoomVersion: sent.room.roomVersion,
      expectedCharterVersion: sent.room.charter.version,
      idempotencyKey: "ctx004a-race-request",
    });
    await preparedSignal;
    const futureUse = createRoomMessageFutureAiUseService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      now: () => currentTime,
    });
    const withdrawalInput = {
      expectedMessageVersion: 1,
      expectedFutureUseVersion: 1,
      expectedFutureUseState: "eligible" as const,
      expectedCompatibilityRevision: sharedAiSourceTimeCompatibilityRevision,
      idempotencyKey: "ctx004a-race-withdrawal",
    };
    const withdrawal = await futureUse.withdrawFutureUse(
      harness.maya.id,
      harness.caseId,
      mentionId,
      withdrawalInput,
    );
    expect(withdrawal.withdrawal.invalidatedPendingOperationCount).toBe(1);
    const withdrawalReplay = await futureUse.withdrawFutureUse(
      harness.maya.id,
      harness.caseId,
      mentionId,
      withdrawalInput,
    );
    expect(withdrawalReplay.withdrawal.invalidatedPendingOperationCount).toBe(
      1,
    );
    expect(withdrawalReplay.receipt.operationId).toBe(
      withdrawal.receipt.operationId,
    );
    const [withheld] = await connection.database
      .select()
      .from(aiInterventions)
      .where(eq(aiInterventions.directMentionMessageId, mentionId));
    expect(withheld?.invalidatedByOperationId).toBe(
      withdrawal.receipt.operationId,
    );
    expect(withheld?.invalidatedAt).toEqual(currentTime);
    await expect(
      connection.database.insert(aiInterventions).values({
        ...withheld!,
        id: randomUUID(),
        directMentionMessageId: null,
        triggerCandidateKey: null,
        idempotencyKey: "ctx004a-causal-insert-bypass",
        requestFingerprint: "e".repeat(64),
      }),
    ).rejects.toMatchObject({
      cause: {
        message: expect.stringMatching(
          /Causal AI intervention lineage must originate from a pending update/,
        ),
      },
    });
    await expect(
      connection.database
        .update(operationReceipts)
        .set({ committedAt: new Date(currentTime.getTime() + 1_000) })
        .where(eq(operationReceipts.id, withdrawal.receipt.operationId)),
    ).rejects.toMatchObject({
      cause: {
        message: expect.stringMatching(
          /Referenced operation receipt is immutable/,
        ),
      },
    });
    await expect(
      connection.database
        .delete(operationReceipts)
        .where(eq(operationReceipts.id, withdrawal.receipt.operationId)),
    ).rejects.toMatchObject({
      cause: {
        message: expect.stringMatching(
          /Referenced operation receipt is immutable/,
        ),
      },
    });
    await expect(
      connection.database
        .update(aiInterventions)
        .set({ invalidatedAt: null, invalidatedByOperationId: null })
        .where(eq(aiInterventions.id, withheld!.id)),
    ).rejects.toMatchObject({
      cause: {
        message: expect.stringMatching(
          /Causal AI intervention record is immutable/,
        ),
      },
    });
    await expect(
      connection.database
        .update(aiInterventions)
        .set({ invalidatedByOperationId: sent.receipt.operationId })
        .where(eq(aiInterventions.id, withheld!.id)),
    ).rejects.toMatchObject({
      cause: {
        message: expect.stringMatching(
          /Causal AI intervention record is immutable/,
        ),
      },
    });
    await expect(
      connection.database
        .delete(aiInterventions)
        .where(eq(aiInterventions.id, withheld!.id)),
    ).rejects.toMatchObject({
      cause: {
        message: expect.stringMatching(
          /Causally withheld AI intervention is non-deletable/,
        ),
      },
    });
    await expect(
      futureUse.withdrawFutureUse(
        harness.maya.id,
        harness.caseId,
        mentionId,
        withdrawalInput,
      ),
    ).resolves.toMatchObject({
      withdrawal: { invalidatedPendingOperationCount: 1 },
      receipt: {
        operationId: withdrawal.receipt.operationId,
        idempotencyStatus: "replayed",
      },
    });
    releaseDispatch();
    await expect(request).rejects.toMatchObject({ code: "consent_required" });
    expect(capture.invocationCount()).toBe(0);
    const [receipt] = await connection.database
      .select({
        outcome: sharedAiSourceTimeReceipts.outcome,
        providerHandoffAllowed:
          sharedAiSourceTimeReceipts.providerHandoffAllowed,
      })
      .from(sharedAiSourceTimeReceipts)
      .where(
        and(
          eq(sharedAiSourceTimeReceipts.caseId, harness.caseId),
          eq(sharedAiSourceTimeReceipts.phase, "dispatch"),
        ),
      )
      .limit(1);
    expect(receipt).toEqual({
      outcome: "denied",
      providerHandoffAllowed: false,
    });
  });

  it("[EMO-CTX-SHR-SOURCE-006][EMO-MEM-PUBLIC-RUN-030] retains the legacy single-model publication path while withdrawing a pending transitive H-to-A-to-B descendant exactly once", async () => {
    const harness = await createHarness("transitive-withdrawal");
    const humanSourceId = randomUUID();
    const humanSource = await harness.room.sendMessage(
      harness.maya.id,
      harness.caseId,
      {
        text: "This exact human source must remain causally retractable.",
        clientMessageId: humanSourceId,
        expectedRoomVersion: harness.generated.result.roomVersion,
        facilitatorRequested: false,
        idempotencyKey: "ctx004a-transitive-human-source",
      },
    );
    const firstMentionId = randomUUID();
    const firstMention = await harness.room.sendMessage(
      harness.maya.id,
      harness.caseId,
      {
        text: "@Emorapy, produce response A from the current exact context.",
        clientMessageId: firstMentionId,
        expectedRoomVersion: humanSource.room.roomVersion,
        facilitatorRequested: true,
        idempotencyKey: "ctx004a-transitive-a-message",
      },
    );
    const firstService = createSharedInterventionService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      now: () => currentTime,
      modelAdapterFactory: () => createFakeModelAdapter({ fixture: "success" }),
      sourceTimeRuntime: enforcedRuntime,
    });
    await firstService.request(harness.maya.id, harness.caseId, {
      directMentionMessageId: firstMentionId,
      expectedRoomVersion: firstMention.room.roomVersion,
      expectedCharterVersion: firstMention.room.charter.version,
      idempotencyKey: "ctx004a-transitive-a-request",
    });
    const [firstOperation] = await connection.database
      .select({
        manifestId: aiInterventions.manifestId,
        displayMessageId: aiInterventions.displayMessageId,
        executionKind: aiInterventions.executionKind,
        taskId: aiInterventions.taskId,
        status: aiInterventions.status,
      })
      .from(aiInterventions)
      .where(eq(aiInterventions.directMentionMessageId, firstMentionId));
    expect(firstOperation).toMatchObject({
      executionKind: "single_model",
      taskId: "AI-SHR-CONVERSE-001",
      status: "displayed",
    });
    expect(firstOperation!.displayMessageId).not.toBeNull();

    let currentRoom = await harness.room.getRoom(
      harness.maya.id,
      harness.caseId,
    );
    for (let index = 0; index < 13; index += 1) {
      const fillerId = randomUUID();
      const filler = await harness.room.sendMessage(
        harness.maya.id,
        harness.caseId,
        {
          text: `Bounded-window filler ${index + 1}.`,
          clientMessageId: fillerId,
          expectedRoomVersion: currentRoom.roomVersion,
          facilitatorRequested: false,
          idempotencyKey: `ctx004a-transitive-filler-${index + 1}`,
        },
      );
      currentRoom = filler.room;
    }

    const secondMentionId = randomUUID();
    const secondMention = await harness.room.sendMessage(
      harness.daniel.id,
      harness.caseId,
      {
        text: "@Emorapy, produce response B from response A and recent context.",
        clientMessageId: secondMentionId,
        expectedRoomVersion: currentRoom.roomVersion,
        facilitatorRequested: true,
        idempotencyKey: "ctx004a-transitive-b-message",
      },
    );
    let releaseDispatch!: () => void;
    let prepared!: () => void;
    const preparedSignal = new Promise<void>((resolve) => {
      prepared = resolve;
    });
    const dispatchRelease = new Promise<void>((resolve) => {
      releaseDispatch = resolve;
    });
    const capture = createCapturingAdapter();
    const secondService = createSharedInterventionService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      now: () => currentTime,
      modelAdapterFactory: () => capture.adapter,
      sourceTimeRuntime: enforcedRuntime,
      beforeSourceTimeDispatch: async () => {
        prepared();
        await dispatchRelease;
      },
    });
    const request = secondService.request(harness.daniel.id, harness.caseId, {
      directMentionMessageId: secondMentionId,
      expectedRoomVersion: secondMention.room.roomVersion,
      expectedCharterVersion: secondMention.room.charter.version,
      idempotencyKey: "ctx004a-transitive-b-request",
    });
    await preparedSignal;

    const [pending] = await connection.database
      .select({
        id: aiInterventions.id,
        manifestId: aiInterventions.manifestId,
        status: aiInterventions.status,
      })
      .from(aiInterventions)
      .where(eq(aiInterventions.directMentionMessageId, secondMentionId));
    expect(pending).toMatchObject({ status: "pending" });
    if (!pending || pending.manifestId === null) {
      throw new Error(
        "Expected the legacy pending operation to retain its manifest",
      );
    }
    const pendingManifestId = pending.manifestId;
    const directDependencies = await connection.database
      .select({
        roomMessageId: decisionCoreManifestItems.roomMessageId,
        authority: decisionCoreManifestItems.authority,
      })
      .from(decisionCoreManifestItems)
      .where(eq(decisionCoreManifestItems.manifestId, pendingManifestId));
    expect(
      directDependencies.some(
        (dependency) =>
          dependency.roomMessageId === firstOperation!.displayMessageId &&
          dependency.authority === "shared_ai_message_context",
      ),
    ).toBe(true);
    expect(
      directDependencies.some(
        (dependency) => dependency.roomMessageId === humanSourceId,
      ),
    ).toBe(false);

    const futureUse = createRoomMessageFutureAiUseService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      now: () => currentTime,
    });
    const withdrawalInput = {
      expectedMessageVersion: 1,
      expectedFutureUseVersion: 1,
      expectedFutureUseState: "eligible" as const,
      expectedCompatibilityRevision: sharedAiSourceTimeCompatibilityRevision,
      idempotencyKey: "ctx004a-transitive-withdrawal",
    };
    const withdrawal = await futureUse.withdrawFutureUse(
      harness.maya.id,
      harness.caseId,
      humanSourceId,
      withdrawalInput,
    );
    expect(withdrawal.withdrawal.invalidatedPendingOperationCount).toBe(1);
    const [withheldBeforeRelease] = await connection.database
      .select({
        status: aiInterventions.status,
        failureKind: aiInterventions.failureKind,
        invalidatedAt: aiInterventions.invalidatedAt,
        invalidatedByOperationId: aiInterventions.invalidatedByOperationId,
        displayMessageId: aiInterventions.displayMessageId,
      })
      .from(aiInterventions)
      .where(eq(aiInterventions.id, pending!.id));
    expect(withheldBeforeRelease).toEqual({
      status: "withheld",
      failureKind: "context_revoked",
      invalidatedAt: currentTime,
      invalidatedByOperationId: withdrawal.receipt.operationId,
      displayMessageId: null,
    });
    const replay = await futureUse.withdrawFutureUse(
      harness.maya.id,
      harness.caseId,
      humanSourceId,
      withdrawalInput,
    );
    expect(replay.receipt.operationId).toBe(withdrawal.receipt.operationId);
    expect(replay.withdrawal.invalidatedPendingOperationCount).toBe(1);

    releaseDispatch();
    await expect(request).rejects.toMatchObject({ code: "consent_required" });
    expect(capture.invocationCount()).toBe(0);
    const [withheldAfterRelease] = await connection.database
      .select({
        status: aiInterventions.status,
        failureKind: aiInterventions.failureKind,
        invalidatedByOperationId: aiInterventions.invalidatedByOperationId,
        displayMessageId: aiInterventions.displayMessageId,
      })
      .from(aiInterventions)
      .where(eq(aiInterventions.id, pending!.id));
    expect(withheldAfterRelease).toEqual({
      status: "withheld",
      failureKind: "context_revoked",
      invalidatedByOperationId: withdrawal.receipt.operationId,
      displayMessageId: null,
    });
  });

  it("[EMO-CTX-SHR-SOURCE-007] serializes message classification against charter reduction in either lock order", async () => {
    const reductionFirst = await createHarness("reduction-first");
    const reductionRoom = await reductionFirst.room.getRoom(
      reductionFirst.maya.id,
      reductionFirst.caseId,
    );
    const heldReduction = await holdCaseLock(
      connection,
      reductionFirst.fixtureNamespace,
      reductionFirst.caseId,
    );
    const reduction = reductionFirst.room.proposeCharter(
      reductionFirst.maya.id,
      reductionFirst.caseId,
      {
        mode: "listen",
        triggerIds: [],
        expectedRoomVersion: reductionRoom.roomVersion,
        expectedEffectiveCharterVersion: reductionRoom.charter.version,
        expectedPendingCharterVersion: null,
        idempotencyKey: "ctx004a-race-reduction-first",
      },
    );
    await waitUntilBlockedBy(connection, heldReduction.blockerPid);
    const reductionFirstMessageId = randomUUID();
    const messageAfterReduction = reductionFirst.room.sendMessage(
      reductionFirst.maya.id,
      reductionFirst.caseId,
      {
        text: "The reduction wins before this append.",
        clientMessageId: reductionFirstMessageId,
        facilitatorRequested: false,
        idempotencyKey: "ctx004a-race-message-after-reduction",
      },
    );
    await waitUntilTwoCommandChainFrom(connection, heldReduction.blockerPid);
    await heldReduction.commit();
    await Promise.all([reduction, messageAfterReduction]);
    const [classifiedAfterReduction] = await connection.database
      .select({
        charterVersion: roomMessages.charterVersionAtCreation,
        creationClass: roomMessages.creationSharedAiUseClass,
      })
      .from(roomMessages)
      .where(eq(roomMessages.id, reductionFirstMessageId));
    expect(classifiedAfterReduction).toEqual({
      charterVersion: reductionRoom.charter.version + 1,
      creationClass: "ordinary_prohibited",
    });

    const messageFirst = await createHarness("message-first");
    const messageFirstRoom = await messageFirst.room.getRoom(
      messageFirst.maya.id,
      messageFirst.caseId,
    );
    const heldMessage = await holdCaseLock(
      connection,
      messageFirst.fixtureNamespace,
      messageFirst.caseId,
    );
    const messageFirstId = randomUUID();
    const message = messageFirst.room.sendMessage(
      messageFirst.maya.id,
      messageFirst.caseId,
      {
        text: "The append wins before this reduction.",
        clientMessageId: messageFirstId,
        facilitatorRequested: false,
        idempotencyKey: "ctx004a-race-message-first",
      },
    );
    await waitUntilBlockedBy(connection, heldMessage.blockerPid);
    const staleReduction = messageFirst.room.proposeCharter(
      messageFirst.maya.id,
      messageFirst.caseId,
      {
        mode: "listen",
        triggerIds: [],
        expectedRoomVersion: messageFirstRoom.roomVersion,
        expectedEffectiveCharterVersion: messageFirstRoom.charter.version,
        expectedPendingCharterVersion: null,
        idempotencyKey: "ctx004a-race-reduction-after-message",
      },
    );
    await waitUntilTwoCommandChainFrom(connection, heldMessage.blockerPid);
    await heldMessage.commit();
    await expect(message).resolves.toBeDefined();
    await expect(staleReduction).rejects.toMatchObject({
      code: "stale_version",
    } satisfies Partial<ApplicationError>);
    const [classifiedBeforeReduction] = await connection.database
      .select({
        charterVersion: roomMessages.charterVersionAtCreation,
        creationClass: roomMessages.creationSharedAiUseClass,
      })
      .from(roomMessages)
      .where(eq(roomMessages.id, messageFirstId));
    expect(classifiedBeforeReduction).toEqual({
      charterVersion: messageFirstRoom.charter.version,
      creationClass: "ordinary_allowed",
    });
  });
});
