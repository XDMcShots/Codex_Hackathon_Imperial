import { createHash, randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";

import { migrate } from "drizzle-orm/node-postgres/migrator";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type {
  ModelAdapter,
  ModelProviderResult,
} from "@/server/ai/adapter/model-adapter";
import type { ModelTaskRequest } from "@/server/ai/contracts/model-task-request";
import { validOutputFor } from "@/server/ai/fake/valid-output-fixtures";
import { createModelInputVNextExecutionAdmission } from "@/server/ai/pipeline/model-input-vnext-execution-admission";
import { parseDatabaseEnvironment } from "@/server/config/database-environment";
import {
  createDatabaseConnection,
  type DatabaseConnection,
} from "@/server/data/database";
import { seedFictionalPrincipals } from "@/server/data/fixtures/fictional-principals";
import {
  privateProjectionRunSelectionEntries,
  privateProjectionRunSelections,
} from "@/server/data/schema";
import { createLivingMemoryService } from "@/server/domain/living-memory/living-memory-service";
import { createPersonalContextService } from "@/server/domain/personal-context/personal-context-service";
import { createPrivateConversationService } from "@/server/domain/private/private-conversation-service";
import {
  compilePrivatePersonalProjectionUsing,
  reauthorizePrivatePersonalProjectionUsing,
} from "@/server/domain/private/private-personal-projection-compiler";
import type { PrivatePersonalProjectionShadowEvent } from "@/server/domain/private/private-personal-projection-shadow";
import type {
  LivingMemoryAtom,
  LivingMemoryDependency,
} from "@/shared/contracts/living-memory";

const migrationsFolder = fileURLToPath(
  new URL("../../drizzle", import.meta.url),
);

function completed(request: ModelTaskRequest): ModelProviderResult {
  return {
    kind: "completed",
    output: validOutputFor(request),
    returnedModel: "fake/mem001c3b1-private-shadow",
    latencyMs: 2,
  };
}

describe("MEM-001C3B1 Private Personal projection shadow", () => {
  let connection: DatabaseConnection;
  const environment = parseDatabaseEnvironment(process.env);
  const runNamespace = `${environment.DEMO_FIXTURE_NAMESPACE}-memory-private-shadow-${randomUUID()}`;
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
    let currentTime = new Date("2026-08-10T16:00:00.000Z");
    const memory = createLivingMemoryService({
      database: connection.database,
      fixtureNamespace,
      enabled: true,
      now: () => currentTime,
    });
    await memory.authority.decide(maya.id, {
      decision: "grant",
      contractVersion: "living_memory_service_consent.v1",
      idempotencyKey: `memc3b1_grant_${harnessIndex}`,
    });
    return {
      fixtureNamespace,
      maya,
      memory,
      now: () => currentTime,
      setTime(value: Date) {
        currentTime = value;
      },
    };
  }

  async function privateSource(
    harness: Awaited<ReturnType<typeof createHarness>>,
    text: string,
  ): Promise<LivingMemoryDependency> {
    const conversation = createPrivateConversationService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      privateLifecycleEnabled: true,
      cursorSecret: "mem001c3b1-source-cursor-secret-with-sufficient-entropy",
    });
    const thread = await conversation.getOrCreateDailyThread(harness.maya.id);
    const appended = await conversation.appendHumanMessage(
      harness.maya.id,
      thread.id,
      {
        text,
        clientMessageId: `memc3b1-${randomUUID()}`,
        expectedThreadVersion: thread.version,
      },
    );
    return {
      sourceKind: "private_message",
      sourceId: appended.messageId,
      sourceVersion: 1,
      sourceContentHash: createHash("sha256")
        .update(text, "utf8")
        .digest("hex"),
      sourceOwnerUserId: harness.maya.id,
      relationshipId: null,
      role: "primary_source",
    };
  }

  function atom(
    statement: string,
    overrides: Partial<LivingMemoryAtom> = {},
  ): LivingMemoryAtom {
    return {
      statement,
      supportImplication: "Reflect first, then offer one bounded option.",
      memoryClass: "support_preference",
      sensitivity: "moderate",
      assertionAuthority: "owner_self_statement",
      timeHorizon: "semantic",
      confidencePermille: 1_000,
      sourceDiversity: 1,
      purposes: ["private_support", "personal_model_maintenance"],
      consumers: ["private_support_compiler", "personal_model_compiler"],
      providerExposure: "eligible",
      reviewAt: null,
      expiresAt: null,
      ...overrides,
    };
  }

  async function createActiveItem(
    harness: Awaited<ReturnType<typeof createHarness>>,
    statement: string,
    overrides: Partial<LivingMemoryAtom> = {},
  ) {
    return harness.memory.items.create(harness.maya.id, {
      target: {
        scope: "owner_private",
        ownerUserId: harness.maya.id,
        subjectUserId: harness.maya.id,
        relationshipId: null,
      },
      state: "active",
      versionOrigin: { kind: "owner_direct", privateModelRunId: null },
      atom: atom(statement, overrides),
      dependencies: [await privateSource(harness, statement)],
      idempotencyKey: `memc3b1_create_${harnessIndex}_${randomUUID()}`,
    });
  }

  async function rebuild(harness: Awaited<ReturnType<typeof createHarness>>) {
    return harness.memory.projections.rebuild(
      harness.maya.id,
      {
        kind: "personal_model",
        ownerUserId: harness.maya.id,
        relationshipId: null,
      },
      `memc3b1_rebuild_${harnessIndex}_${randomUUID()}`,
    );
  }

  async function appendCandidateMessage(
    harness: Awaited<ReturnType<typeof createHarness>>,
    conversation: ReturnType<typeof createPrivateConversationService>,
    suffix: string,
  ) {
    const sourceThread = await conversation.getOrCreateDailyThread(
      harness.maya.id,
    );
    const successor = await conversation.startNewConversation(
      harness.maya.id,
      {
        expectedActiveThreadId: sourceThread.id,
        expectedActiveThreadVersion: sourceThread.version,
      },
      `memc3b2-new-conversation-${suffix}`,
    );
    const appended = await conversation.appendHumanMessage(
      harness.maya.id,
      successor.thread.id,
      {
        text: "Help me decide how to respond today.",
        clientMessageId: `memc3b2-current-${suffix}`,
        expectedThreadVersion: successor.thread.version,
      },
    );
    return { threadId: successor.thread.id, messageId: appended.messageId };
  }

  it("[EMO-MEM-C3B1-001] compiles and reauthorizes one bounded exact Personal projection", async () => {
    const harness = await createHarness();
    for (let index = 0; index < 9; index += 1) {
      await createActiveItem(
        harness,
        `Fictional stable owner support preference number ${index + 1}.`,
      );
    }
    await rebuild(harness);
    const input = {
      fixtureNamespace: harness.fixtureNamespace,
      ownerUserId: harness.maya.id,
      transcriptCharacters: 200,
      currentTime: harness.now(),
    };
    const result = await compilePrivatePersonalProjectionUsing(
      connection.database,
      input,
    );

    expect(result.kind).toBe("compiled");
    if (result.kind !== "compiled") throw new Error("Expected compilation.");
    expect(result.compilation.entries).toHaveLength(8);
    expect(result.compilation.omittedByBudgetCount).toBe(1);
    expect(result.compilation.entries.map((entry) => entry.ordinal)).toEqual([
      0, 1, 2, 3, 4, 5, 6, 7,
    ]);
    expect(
      await reauthorizePrivatePersonalProjectionUsing(
        connection.database,
        input,
        result.compilation,
      ),
    ).toBe(true);
  });

  it("[EMO-MEM-C3B1-002] fails closed on review, provider exposure, and stale projection authority", async () => {
    const reviewHarness = await createHarness();
    await createActiveItem(reviewHarness, "I prefer a pause before options.", {
      reviewAt: "2026-08-10T17:00:00.000Z",
    });
    await rebuild(reviewHarness);
    reviewHarness.setTime(new Date("2026-08-10T18:00:00.000Z"));
    await expect(
      compilePrivatePersonalProjectionUsing(connection.database, {
        fixtureNamespace: reviewHarness.fixtureNamespace,
        ownerUserId: reviewHarness.maya.id,
        transcriptCharacters: 100,
        currentTime: reviewHarness.now(),
      }),
    ).resolves.toMatchObject({ kind: "unavailable", reason: "review_due" });

    const exposureHarness = await createHarness();
    await createActiveItem(
      exposureHarness,
      "Keep this memory out of provider input.",
      { providerExposure: "withheld" },
    );
    await rebuild(exposureHarness);
    await expect(
      compilePrivatePersonalProjectionUsing(connection.database, {
        fixtureNamespace: exposureHarness.fixtureNamespace,
        ownerUserId: exposureHarness.maya.id,
        transcriptCharacters: 100,
        currentTime: exposureHarness.now(),
      }),
    ).resolves.toMatchObject({
      kind: "unavailable",
      reason: "provider_exposure_withheld",
    });

    const staleHarness = await createHarness();
    const item = await createActiveItem(
      staleHarness,
      "This memory will be withdrawn before shadow use.",
    );
    await rebuild(staleHarness);
    await staleHarness.memory.items.change(staleHarness.maya.id, item.item.id, {
      action: "withdraw",
      expectedVersion: 1,
      idempotencyKey: `memc3b1_withdraw_${harnessIndex}`,
    });
    await expect(
      compilePrivatePersonalProjectionUsing(connection.database, {
        fixtureNamespace: staleHarness.fixtureNamespace,
        ownerUserId: staleHarness.maya.id,
        transcriptCharacters: 100,
        currentTime: staleHarness.now(),
      }),
    ).resolves.toMatchObject({
      kind: "unavailable",
      reason: "projection_stale",
    });

    const legacyHarness = await createHarness();
    await createActiveItem(
      legacyHarness,
      "Keep suggestions short and owner-directed.",
    );
    await rebuild(legacyHarness);
    const personalContext = createPersonalContextService({
      database: connection.database,
      fixtureNamespace: legacyHarness.fixtureNamespace,
    });
    await personalContext.create(legacyHarness.maya.id, {
      kind: "response_length",
      value: "concise",
      idempotencyKey: `memc3b1_late_legacy_${harnessIndex}`,
    });
    await expect(
      compilePrivatePersonalProjectionUsing(connection.database, {
        fixtureNamespace: legacyHarness.fixtureNamespace,
        ownerUserId: legacyHarness.maya.id,
        transcriptCharacters: 100,
        currentTime: legacyHarness.now(),
      }),
    ).resolves.toMatchObject({
      kind: "unavailable",
      reason: "dependency_stale",
    });
  });

  it("[EMO-MEM-C3B1-003] observes projection value while dispatching only the exact legacy request", async () => {
    const harness = await createHarness();
    const statement = "I need acknowledgment before practical suggestions.";
    await createActiveItem(harness, statement);
    await rebuild(harness);

    const requests: ModelTaskRequest[] = [];
    const events: PrivatePersonalProjectionShadowEvent[] = [];
    const adapter: ModelAdapter = {
      invoke: async (request) => {
        requests.push(request);
        return completed(request);
      },
    };
    const conversation = createPrivateConversationService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      modelAdapterFactory: () => adapter,
      privateLifecycleEnabled: true,
      cursorSecret: "mem001c3b1-shadow-cursor-secret-with-sufficient-entropy",
      privateLivingMemoryConsumerMode: "shadow",
      privatePersonalProjectionShadowObserver: {
        observe(event) {
          events.push(event as PrivatePersonalProjectionShadowEvent);
          return { status: "attempted" };
        },
      },
    });
    const sourceThread = await conversation.getOrCreateDailyThread(
      harness.maya.id,
    );
    const successor = await conversation.startNewConversation(
      harness.maya.id,
      {
        expectedActiveThreadId: sourceThread.id,
        expectedActiveThreadVersion: sourceThread.version,
      },
      "memc3b1-shadow-new-conversation",
    );
    const thread = successor.thread;
    const message = await conversation.appendHumanMessage(
      harness.maya.id,
      thread.id,
      {
        text: "Help me decide how to respond today.",
        clientMessageId: "memc3b1-shadow-current-message",
        expectedThreadVersion: thread.version,
      },
    );
    const result = await conversation.runPrivateConversation(
      harness.maya.id,
      thread.id,
      message.messageId,
    );

    expect(result.latestRun?.status).toBe("validated");
    expect(requests).toHaveLength(1);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      comparisonClass: "expanded",
      legacySelectedCount: 0,
      shadowSelectedCount: 1,
      shadowLivingCount: 1,
      reasonClasses: ["living_context_added"],
    });
    const providerRequest = JSON.stringify(requests[0]);
    expect(providerRequest).not.toContain(statement);
    expect(providerRequest).not.toContain("personalProjection");
    expect(providerRequest).not.toContain("living_memory");
  });

  it("[EMO-MEM-C3B2-004] dispatches one receipted p2 support plane through the CTX candidate", async () => {
    const harness = await createHarness();
    const statement = "I need acknowledgment before practical suggestions.";
    await createActiveItem(harness, statement);
    await rebuild(harness);

    const requests: ModelTaskRequest[] = [];
    const adapter: ModelAdapter = {
      invoke: async (request) => {
        requests.push(request);
        return completed(request);
      },
    };
    const conversation = createPrivateConversationService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      modelAdapterFactory: () => adapter,
      modelInputVNextExecutionAdmission:
        createModelInputVNextExecutionAdmission("shadow"),
      privateContinuityDecisionWriterEnabled: true,
      privateLifecycleEnabled: true,
      cursorSecret:
        "mem001c3b2-candidate-cursor-secret-with-sufficient-entropy",
      privateLivingMemoryConsumerMode: "projection_candidate",
      now: harness.now,
    });
    const message = await appendCandidateMessage(
      harness,
      conversation,
      `dispatch-${harnessIndex}`,
    );
    const result = await conversation.runPrivateConversation(
      harness.maya.id,
      message.threadId,
      message.messageId,
    );

    expect(result.latestRun?.status).toBe("validated");
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      promptVersion: "p2",
      personalSupportContext: {
        role: "non_evidence_owner_private_support",
        entries: [{ statement }],
      },
    });
    expect(
      requests[0]!.sourceManifest.some(
        (source) => source.authority === "owner_private_memory",
      ),
    ).toBe(false);
    expect(JSON.stringify(requests[0])).not.toContain("personalProjection");

    const [selection] = await connection.database
      .select()
      .from(privateProjectionRunSelections)
      .where(eq(privateProjectionRunSelections.runId, result.runId))
      .limit(1);
    const entries = await connection.database
      .select()
      .from(privateProjectionRunSelectionEntries)
      .where(eq(privateProjectionRunSelectionEntries.runId, result.runId));
    expect(selection).toMatchObject({
      ownerUserId: harness.maya.id,
      selectedEntryCount: 1,
      eligibleEntryCount: 1,
      omittedByBudgetCount: 0,
      selectionPolicyVersion: "private_personal_projection_selection.v1",
    });
    expect(entries).toHaveLength(1);
    expect(JSON.stringify({ selection, entries })).not.toContain(statement);
    expect(JSON.stringify({ selection, entries })).not.toContain(
      "Reflect first, then offer one bounded option.",
    );
  });

  it("[EMO-MEM-C3B2-005] fails before run creation and provider reach when projection authority is unavailable", async () => {
    const harness = await createHarness();
    await createActiveItem(
      harness,
      "Keep this memory outside provider processing.",
      { providerExposure: "withheld" },
    );
    await rebuild(harness);
    let providerCalls = 0;
    const conversation = createPrivateConversationService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      modelAdapterFactory: () => ({
        invoke: async (request) => {
          providerCalls += 1;
          return completed(request);
        },
      }),
      privateLifecycleEnabled: true,
      cursorSecret:
        "mem001c3b2-unavailable-cursor-secret-with-sufficient-entropy",
      privateLivingMemoryConsumerMode: "projection_candidate",
      now: harness.now,
    });
    const message = await appendCandidateMessage(
      harness,
      conversation,
      `unavailable-${harnessIndex}`,
    );

    await expect(
      conversation.runPrivateConversation(
        harness.maya.id,
        message.threadId,
        message.messageId,
      ),
    ).rejects.toMatchObject({ code: "model_unavailable" });
    expect(providerCalls).toBe(0);
  });

  it("[EMO-MEM-C3B2-006] withholds output when projection authority changes during execution", async () => {
    const harness = await createHarness();
    const item = await createActiveItem(
      harness,
      "I prefer one gentle question before practical suggestions.",
    );
    await rebuild(harness);
    let providerCalls = 0;
    const adapter: ModelAdapter = {
      invoke: async (request) => {
        providerCalls += 1;
        await harness.memory.items.change(harness.maya.id, item.item.id, {
          action: "withdraw",
          expectedVersion: 1,
          idempotencyKey: `memc3b2-withdraw-during-run-${harnessIndex}`,
        });
        return completed(request);
      },
    };
    const conversation = createPrivateConversationService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      modelAdapterFactory: () => adapter,
      privateLifecycleEnabled: true,
      cursorSecret: "mem001c3b2-reauth-cursor-secret-with-sufficient-entropy",
      privateLivingMemoryConsumerMode: "projection_candidate",
      now: harness.now,
    });
    const message = await appendCandidateMessage(
      harness,
      conversation,
      `reauth-${harnessIndex}`,
    );
    const result = await conversation.runPrivateConversation(
      harness.maya.id,
      message.threadId,
      message.messageId,
    );

    expect(providerCalls).toBe(1);
    expect(result.latestRun).toMatchObject({
      status: "withheld",
      failureKind: "context_revoked",
    });
  });
});
