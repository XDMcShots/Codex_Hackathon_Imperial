import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";

import { and, count, eq } from "drizzle-orm";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import type {
  ModelAdapter,
  ModelProviderResult,
} from "@/server/ai/adapter/model-adapter";
import { validOutputFor } from "@/server/ai/fake/valid-output-fixtures";
import { parseDatabaseEnvironment } from "@/server/config/database-environment";
import {
  createDatabaseConnection,
  type DatabaseConnection,
} from "@/server/data/database";
import { seedFictionalPrincipals } from "@/server/data/fixtures/fictional-principals";
import {
  livingMemoryItems,
  livingMemoryLearningCandidates,
  livingMemoryLearningRunResults,
  privateModelMessageDependencies,
  privateModelRuns,
} from "@/server/data/schema";
import { createLivingMemoryLearningService } from "@/server/domain/living-memory/living-memory-learning-service";
import { createLivingMemoryService } from "@/server/domain/living-memory/living-memory-service";
import { readPrivateContextAuthorityUsing } from "@/server/domain/private/private-context-authority-read-model";
import { createPrivateConversationService } from "@/server/domain/private/private-conversation-service";

const migrationsFolder = fileURLToPath(
  new URL("../../drizzle", import.meta.url),
);

function completed(output: unknown): ModelProviderResult {
  return {
    kind: "completed",
    output,
    returnedModel: "fake/emorapy-memory-v1",
    latencyMs: 9,
    usage: {
      inputTokens: 0,
      cachedInputTokens: 0,
      cacheWriteTokens: 0,
      outputTokens: 0,
      reasoningTokens: 0,
      totalTokens: 0,
    },
  };
}

describe("MEM-001C2 event-based living-memory learning", () => {
  let connection: DatabaseConnection;
  const environment = parseDatabaseEnvironment(process.env);
  const runNamespace = `${environment.DEMO_FIXTURE_NAMESPACE}-living-memory-learning-${randomUUID()}`;
  let harnessIndex = 0;

  beforeAll(async () => {
    connection = createDatabaseConnection(environment);
    await migrate(connection.database, { migrationsFolder });
  });

  afterAll(async () => {
    await connection.close();
  });

  async function createHarness() {
    harnessIndex += 1;
    const fixtureNamespace = `${runNamespace}-${harnessIndex}`;
    const [maya] = await seedFictionalPrincipals(
      connection.database,
      fixtureNamespace,
    );
    if (!maya) throw new Error("Expected fictional owner.");
    let currentTime = new Date("2026-08-10T12:00:00.000Z");
    const memory = createLivingMemoryService({
      database: connection.database,
      fixtureNamespace,
      enabled: true,
      now: () => currentTime,
    });
    await memory.authority.decide(maya.id, {
      decision: "grant",
      contractVersion: "living_memory_service_consent.v1",
      idempotencyKey: `memc2_grant_${harnessIndex}`,
    });
    const privateConversation = createPrivateConversationService({
      database: connection.database,
      fixtureNamespace,
      privateLifecycleEnabled: true,
      cursorSecret:
        "mem001c2-private-learning-cursor-secret-with-sufficient-entropy",
      now: () => currentTime,
    });
    let thread = await privateConversation.getOrCreateDailyThread(maya.id);
    const first = await privateConversation.appendHumanMessage(
      maya.id,
      thread.id,
      {
        text: "Please listen before offering options.",
        clientMessageId: `memc2-first-${harnessIndex}`,
        expectedThreadVersion: thread.version,
      },
    );
    thread = first.thread;
    const second = await privateConversation.appendHumanMessage(
      maya.id,
      thread.id,
      {
        text: "I need a little time before deciding.",
        clientMessageId: `memc2-second-${harnessIndex}`,
        expectedThreadVersion: thread.version,
      },
    );
    thread = second.thread;
    const authority = await readPrivateContextAuthorityUsing(
      connection.database,
      {
        fixtureNamespace,
        ownerUserId: maya.id,
        threadId: thread.id,
      },
    );
    return {
      authority,
      fixtureNamespace,
      firstMessageId: first.messageId,
      maya,
      memory,
      privateConversation,
      secondMessageId: second.messageId,
      thread,
      setTime(value: Date) {
        currentTime = value;
      },
    };
  }

  function checkpointInput(
    harness: Awaited<ReturnType<typeof createHarness>>,
    key: string,
  ) {
    return {
      checkpointContractVersion: "private_conversation_checkpoint.v1" as const,
      threadId: harness.thread.id,
      checkpointMessageId: harness.secondMessageId,
      sourceMessageIds: [harness.firstMessageId, harness.secondMessageId],
      expectedAuthorityVersion: harness.authority.authority.authorityVersion,
      idempotencyKey: key,
    };
  }

  it("[EMO-MEM-C2-001][EMO-MEM-C2-002] atomically records exact provenance and one low-risk active item", async () => {
    const harness = await createHarness();
    let invocationCount = 0;
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const learning = createLivingMemoryLearningService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      enabled: true,
      items: harness.memory.items,
      modelAdapterFactory: () => ({
        async invoke(request) {
          invocationCount += 1;
          return completed(validOutputFor(request));
        },
      }),
    });

    const input = checkpointInput(harness, "memc2_exact_checkpoint");
    const created = await learning.extractCheckpoint(harness.maya.id, input);
    const replay = await learning.extractCheckpoint(harness.maya.id, {
      ...input,
      sourceMessageIds: [...input.sourceMessageIds].reverse(),
    });

    expect(invocationCount).toBe(1);
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
    expect(created).toMatchObject({
      run: { status: "validated", failureKind: null },
      idempotencyStatus: "created",
      candidates: [
        {
          decision: "auto_active",
          decisionReason: "exact_low_risk",
          sourceDiversity: 1,
        },
      ],
    });
    expect(replay.idempotencyStatus).toBe("replayed");
    const itemId = created.candidates[0]?.resultingItemId;
    if (!itemId) throw new Error("Expected materialized memory item.");
    expect(
      await harness.memory.items.read(harness.maya.id, itemId),
    ).toMatchObject({
      state: "active",
      versionOrigin: {
        kind: "private_model_extracted",
        privateModelRunId: created.run.id,
      },
      atom: {
        statement: "I need a little time before deciding.",
        sourceDiversity: 1,
      },
      dependencies: [
        {
          sourceKind: "private_message",
          sourceId: harness.secondMessageId,
        },
      ],
    });
    const [manifestCount] = await connection.database
      .select({ value: count() })
      .from(privateModelMessageDependencies)
      .where(eq(privateModelMessageDependencies.runId, created.run.id));
    expect(manifestCount?.value).toBe(2);
    const productThread = await harness.privateConversation.getThread(
      harness.maya.id,
      harness.thread.id,
    );
    expect(productThread.latestRun?.taskId).not.toBe("AI-PRI-MEMORY-001");
  });

  it("[EMO-MEM-C2-003] keeps inference provisional and rejects partner, sensitive, and duplicate candidates", async () => {
    const harness = await createHarness();
    const sourceIds = [harness.firstMessageId, harness.secondMessageId];
    const adapter: ModelAdapter = {
      async invoke() {
        return completed({
          schemaVersion: "1",
          outputType: "living_memory_learning_candidates",
          userVisibleText: "Candidates are ready for private review.",
          sourceIds,
          uncertainties: [],
          proposedActions: ["review_proposal"],
          safetyCheckRequested: false,
          candidates: [
            {
              sourceIds,
              statement: "I may need time before practical suggestions.",
              evidenceKind: "inferred_pattern",
              subjectKind: "owner_self",
              memoryClass: "coping_strategy",
              sensitivity: "low",
              stability: "uncertain",
              conflictStatus: "possible",
              confidenceBand: "medium",
              limitations: ["This pattern requires owner review."],
            },
            {
              sourceIds: [harness.secondMessageId],
              statement: "I need a little time before deciding.",
              evidenceKind: "exact_owner_statement",
              subjectKind: "partner_attributed",
              memoryClass: "owner_attributed_perspective",
              sensitivity: "low",
              stability: "stable",
              conflictStatus: "none",
              confidenceBand: "high",
              limitations: [],
            },
            {
              sourceIds: [harness.firstMessageId],
              statement: "Please listen before offering options.",
              evidenceKind: "exact_owner_statement",
              subjectKind: "owner_self",
              memoryClass: "sensitivity",
              sensitivity: "high",
              stability: "stable",
              conflictStatus: "none",
              confidenceBand: "high",
              limitations: [],
            },
            {
              sourceIds,
              statement: "I may need time before practical suggestions.",
              evidenceKind: "inferred_pattern",
              subjectKind: "owner_self",
              memoryClass: "coping_strategy",
              sensitivity: "low",
              stability: "uncertain",
              conflictStatus: "possible",
              confidenceBand: "medium",
              limitations: ["This pattern requires owner review."],
            },
          ],
          limitations: [],
        });
      },
    };
    const learning = createLivingMemoryLearningService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      enabled: true,
      items: harness.memory.items,
      modelAdapterFactory: () => adapter,
    });

    const result = await learning.extractCheckpoint(
      harness.maya.id,
      checkpointInput(harness, "memc2_policy_checkpoint"),
    );
    expect(
      result.candidates.map((candidate) => candidate.decisionReason),
    ).toEqual([
      "owner_review_required",
      "partner_or_relationship_directed",
      "sensitive_candidate",
      "duplicate_candidate",
    ]);
    expect(
      result.candidates.filter(
        (candidate) => candidate.decision === "provisional",
      ),
    ).toHaveLength(1);
    const [itemCount] = await connection.database
      .select({ value: count() })
      .from(livingMemoryItems)
      .where(
        and(
          eq(livingMemoryItems.fixtureNamespace, harness.fixtureNamespace),
          eq(livingMemoryItems.ownerUserId, harness.maya.id),
        ),
      );
    expect(itemCount?.value).toBe(1);
  });

  it("[EMO-MEM-C2-004] withholds the complete candidate set when source authority changes during execution", async () => {
    const harness = await createHarness();
    const latestMessage = harness.thread.messages.find(
      (message) => message.id === harness.secondMessageId,
    );
    if (!latestMessage) throw new Error("Expected checkpoint message.");
    const adapter: ModelAdapter = {
      async invoke(request) {
        await harness.privateConversation.withdrawMessageFutureUse(
          harness.maya.id,
          harness.secondMessageId,
          {
            effectPreviewVersion:
              "private_message_future_use_withdrawal_effect_preview.v1",
            expectedThreadId: harness.thread.id,
            expectedMessageVersion: latestMessage.version,
            expectedFutureModelUseState: "eligible",
            expectedFutureModelUseVersion: latestMessage.futureModelUseVersion,
            expectedEligibilityEpoch: harness.thread.eligibilityEpoch,
          },
          "memc2_race_withdraw_source",
        );
        return completed(validOutputFor(request));
      },
    };
    const learning = createLivingMemoryLearningService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      enabled: true,
      items: harness.memory.items,
      modelAdapterFactory: () => adapter,
    });

    const result = await learning.extractCheckpoint(
      harness.maya.id,
      checkpointInput(harness, "memc2_authority_race"),
    );
    expect(result).toMatchObject({
      run: { status: "withheld", failureKind: "context_revoked" },
      candidates: [],
    });
    const [candidateCount] = await connection.database
      .select({ value: count() })
      .from(livingMemoryLearningCandidates)
      .where(eq(livingMemoryLearningCandidates.runId, result.run.id));
    expect(candidateCount?.value).toBe(0);
    const [runResult] = await connection.database
      .select()
      .from(livingMemoryLearningRunResults)
      .where(eq(livingMemoryLearningRunResults.runId, result.run.id));
    expect(runResult).toMatchObject({ candidateCount: 0 });
    const [run] = await connection.database
      .select()
      .from(privateModelRuns)
      .where(eq(privateModelRuns.id, result.run.id));
    expect(run).toMatchObject({
      status: "withheld",
      failureKind: "context_revoked",
    });
  });
});
