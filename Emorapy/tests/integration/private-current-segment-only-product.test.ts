import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";

import { count, eq } from "drizzle-orm";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import type {
  ModelAdapter,
  ModelProviderResult,
} from "@/server/ai/adapter/model-adapter";
import type { ModelTaskRequest } from "@/server/ai/contracts/model-task-request";
import { validOutputFor } from "@/server/ai/fake/valid-output-fixtures";
import { parseDatabaseEnvironment } from "@/server/config/database-environment";
import {
  createDatabaseConnection,
  type DatabaseConnection,
} from "@/server/data/database";
import { seedFictionalPrincipals } from "@/server/data/fixtures/fictional-principals";
import {
  personalContextModelDependencies,
  privateModelMemoryDependencies,
  privateModelMessageDependencies,
  privateModelRuns,
} from "@/server/data/schema";
import { createPrivateConversationService } from "@/server/domain/private/private-conversation-service";
import { readPrivateConversationExactSourceSelectionUsing } from "@/server/domain/private/private-conversation-exact-source-authority";
import {
  privateCurrentSegmentOnlyEffectPreviewVersion,
  type PrivateThreadReadModel,
} from "@/shared/contracts/private-conversation";

const migrationsFolder = fileURLToPath(
  new URL("../../drizzle", import.meta.url),
);

function completed(request: ModelTaskRequest): ModelProviderResult {
  return {
    kind: "completed",
    output: validOutputFor(request),
    returnedModel: "fake/private-current-segment-only",
    latencyMs: 3,
  };
}

function transitionInput(thread: PrivateThreadReadModel) {
  return {
    effectPreviewVersion: privateCurrentSegmentOnlyEffectPreviewVersion,
    expectedThreadVersion: thread.version,
    expectedContextSegmentId: thread.currentContextSegmentId,
    expectedContinuityEpoch: thread.continuityEpoch,
    expectedEligibilityEpoch: thread.eligibilityEpoch,
    expectedModeVersion: thread.contextModeVersion,
  } as const;
}

describe("[EMO-CTX-PRI-063..064][EMO-CTX-PRI-066][EMO-CTX-PRI-068] Private current-only product vertical", () => {
  let connection: DatabaseConnection;
  const environment = parseDatabaseEnvironment(process.env);

  beforeAll(async () => {
    connection = createDatabaseConnection(environment);
    await migrate(connection.database, { migrationsFolder });
  });

  afterAll(async () => {
    await connection.close();
  });

  async function owner(label: string) {
    const fixtureNamespace = `ctx003a10-${label}-${randomUUID()}`;
    const [principal, other] = await seedFictionalPrincipals(
      connection.database,
      fixtureNamespace,
    );
    if (!principal || !other)
      throw new Error("Expected two fictional Private owners.");
    return { fixtureNamespace, principal, other };
  }

  it("keeps ordinary exact request construction byte-logically unchanged", async () => {
    const { fixtureNamespace, principal } = await owner("ordinary-control");
    const requests: ModelTaskRequest[] = [];
    const adapter: ModelAdapter = {
      invoke: async (request) => {
        requests.push(structuredClone(request));
        return completed(request);
      },
    };
    const service = createPrivateConversationService({
      database: connection.database,
      fixtureNamespace,
      modelAdapterFactory: () => adapter,
      privateLifecycleEnabled: true,
      privateContinuityDecisionWriterEnabled: true,
    });
    const thread = await service.getOrCreateDailyThread(principal.id);
    const saved = await service.appendHumanMessage(principal.id, thread.id, {
      text: "Keep this fictional ordinary request shape unchanged.",
      clientMessageId: `ctx003a10-ordinary-${randomUUID()}`,
      expectedThreadVersion: thread.version,
    });
    const exactSelection =
      await readPrivateConversationExactSourceSelectionUsing(
        connection.database,
        {
          fixtureNamespace,
          ownerUserId: principal.id,
          threadId: thread.id,
          currentMessageId: saved.messageId,
        },
      );

    await service.runPrivateConversation(
      principal.id,
      thread.id,
      saved.messageId,
    );

    expect(requests).toHaveLength(1);
    expect(exactSelection.fence.contractVersion).toBe(
      "private_conversation_exact_source_authority.v1",
    );
    expect(requests[0]).toMatchObject({
      taskId: "AI-PRI-CONVERSE-001",
      taskVersion: "3.0.0",
      currentState: {
        authorityVersion: saved.thread.version,
        contextStatus: "active",
      },
    });
    expect(requests[0]?.sourceManifest).toHaveLength(1);
    expect(requests[0]?.sourceManifest[0]?.sourceId).toContain(saved.messageId);
    expect(JSON.stringify(requests[0])).not.toContain("contextMode");
    expect(JSON.stringify(requests[0])).not.toContain("current_segment_only");
  });

  it("enters through the composed service and suppresses earlier transcript, memory, and support before request construction", async () => {
    const { fixtureNamespace, principal } = await owner("source-suppression");
    const requests: ModelTaskRequest[] = [];
    const adapter: ModelAdapter = {
      invoke: async (request) => {
        requests.push(structuredClone(request));
        return completed(request);
      },
    };
    const personalContextCompiler = vi.fn(async () => {
      throw new Error("Current-only must not read Personal Context.");
    });
    const privateMemoryCompiler = vi.fn(async () => {
      throw new Error("Current-only must not read confirmed memory.");
    });
    const privateReflectionMemoryCompiler = vi.fn(async () => {
      throw new Error("Current-only reflection must not read memory.");
    });
    const service = createPrivateConversationService({
      database: connection.database,
      fixtureNamespace,
      modelAdapterFactory: () => adapter,
      personalContextCompiler,
      privateMemoryCompiler,
      privateReflectionMemoryCompiler,
      privateLifecycleEnabled: true,
      privateContinuityDecisionWriterEnabled: true,
    });
    const initial = await service.getOrCreateDailyThread(principal.id);
    expect(initial).toMatchObject({
      contextMode: "ordinary",
      contextModeVersion: 1,
      lifecycleCapabilities: { canEnterCurrentSegmentOnly: true },
    });
    const old = await service.appendHumanMessage(principal.id, initial.id, {
      text: "Keep this fictional earlier message visible but excluded.",
      clientMessageId: `ctx003a10-old-${randomUUID()}`,
      expectedThreadVersion: initial.version,
    });
    const entryKey = `ctx003a10-enter-${randomUUID()}`;
    const entered = await service.enterCurrentSegmentOnly(
      principal.id,
      initial.id,
      transitionInput(old.thread),
      entryKey,
    );
    const replayed = await service.enterCurrentSegmentOnly(
      principal.id,
      initial.id,
      transitionInput(old.thread),
      entryKey,
    );

    expect(entered.thread).toMatchObject({
      contextMode: "current_segment_only",
      contextModeVersion: 2,
      lifecycleCapabilities: { canEnterCurrentSegmentOnly: false },
    });
    expect(entered.thread.messages).toHaveLength(1);
    expect(entered.thread.messages[0]).toMatchObject({
      id: old.messageId,
      canStructure: false,
    });
    expect(replayed.receipt).toMatchObject({
      operationId: entered.receipt.operationId,
      idempotencyStatus: "replayed",
    });

    await expect(
      service.runPrivateReflection(principal.id, initial.id, old.messageId),
    ).rejects.toMatchObject({ code: "not_found" });
    const current = await service.appendHumanMessage(principal.id, initial.id, {
      text: "Use only this fictional current-segment message.",
      clientMessageId: `ctx003a10-current-${randomUUID()}`,
      expectedThreadVersion: entered.thread.version,
    });
    expect(
      current.thread.messages.find((item) => item.id === current.messageId),
    ).toMatchObject({ canStructure: true });
    const exactSelection =
      await readPrivateConversationExactSourceSelectionUsing(
        connection.database,
        {
          fixtureNamespace,
          ownerUserId: principal.id,
          threadId: initial.id,
          currentMessageId: current.messageId,
        },
      );

    const conversation = await service.runPrivateConversation(
      principal.id,
      initial.id,
      current.messageId,
    );
    const reflection = await service.runPrivateReflection(
      principal.id,
      initial.id,
      current.messageId,
    );

    expect(personalContextCompiler).not.toHaveBeenCalled();
    expect(exactSelection.fence.contractVersion).toBe(
      "private_conversation_exact_source_authority.v2",
    );
    expect(privateMemoryCompiler).not.toHaveBeenCalled();
    expect(privateReflectionMemoryCompiler).not.toHaveBeenCalled();
    expect(requests).toHaveLength(2);
    expect(requests[0]?.sourceManifest).toHaveLength(1);
    expect(requests[0]?.sourceManifest[0]?.sourceId).toContain(
      current.messageId,
    );
    expect(JSON.stringify(requests[0])).not.toContain(old.messageId);
    expect(requests[1]?.sourceManifest).toHaveLength(1);
    expect(requests[1]?.sourceManifest[0]?.sourceId).toContain(
      current.messageId,
    );
    expect(
      await connection.database
        .select({ value: count() })
        .from(personalContextModelDependencies)
        .where(eq(personalContextModelDependencies.runId, conversation.runId)),
    ).toEqual([{ value: 0 }]);
    expect(
      await connection.database
        .select({ value: count() })
        .from(privateModelMemoryDependencies)
        .where(eq(privateModelMemoryDependencies.runId, conversation.runId)),
    ).toEqual([{ value: 0 }]);
    expect(
      await connection.database
        .select({ value: count() })
        .from(privateModelMemoryDependencies)
        .where(eq(privateModelMemoryDependencies.runId, reflection.runId)),
    ).toEqual([{ value: 0 }]);
    expect(
      await connection.database
        .select({ value: count() })
        .from(privateModelMessageDependencies)
        .where(eq(privateModelMessageDependencies.runId, conversation.runId)),
    ).toEqual([{ value: 1 }]);
  });

  it("keeps the service entry flag-off and mutation-free", async () => {
    const { fixtureNamespace, principal } = await owner("flag-off");
    const service = createPrivateConversationService({
      database: connection.database,
      fixtureNamespace,
      privateLifecycleEnabled: false,
    });
    const thread = await service.getOrCreateDailyThread(principal.id);

    await expect(
      service.enterCurrentSegmentOnly(
        principal.id,
        thread.id,
        transitionInput(thread),
        `ctx003a10-disabled-${randomUUID()}`,
      ),
    ).rejects.toMatchObject({ code: "forbidden" });
    expect(await service.getThread(principal.id, thread.id)).toMatchObject({
      version: thread.version,
      currentContextSegmentId: thread.currentContextSegmentId,
      contextMode: "ordinary",
      contextModeVersion: 1,
    });
  });

  it("fails stale, cross-owner, archived, and replay-mismatch entry without partial mode effects", async () => {
    const { fixtureNamespace, principal, other } = await owner("entry-denial");
    const service = createPrivateConversationService({
      database: connection.database,
      fixtureNamespace,
      privateLifecycleEnabled: true,
    });
    const thread = await service.getOrCreateDailyThread(principal.id);
    await expect(
      service.enterCurrentSegmentOnly(
        principal.id,
        thread.id,
        {
          ...transitionInput(thread),
          expectedThreadVersion: thread.version + 1,
        },
        `ctx003a10-stale-${randomUUID()}`,
      ),
    ).rejects.toMatchObject({ code: "stale_version" });
    await expect(
      service.enterCurrentSegmentOnly(
        other.id,
        thread.id,
        transitionInput(thread),
        `ctx003a10-cross-owner-${randomUUID()}`,
      ),
    ).rejects.toMatchObject({ code: "not_found" });
    expect(await service.getThread(principal.id, thread.id)).toMatchObject({
      version: thread.version,
      contextMode: "ordinary",
      contextModeVersion: 1,
    });

    const archived = await service.archiveConversation(
      principal.id,
      thread.id,
      {
        expectedThreadVersion: thread.version,
        expectedEligibilityEpoch: thread.eligibilityEpoch,
      },
      `ctx003a10-archive-${randomUUID()}`,
    );
    await expect(
      service.enterCurrentSegmentOnly(
        principal.id,
        thread.id,
        transitionInput(archived.thread),
        `ctx003a10-archived-entry-${randomUUID()}`,
      ),
    ).rejects.toMatchObject({ code: "stale_version" });
    expect(await service.getThread(principal.id, thread.id)).toMatchObject({
      status: "archived",
      contextMode: "ordinary",
      contextModeVersion: 1,
    });

    const otherThread = await service.getOrCreateDailyThread(other.id);
    const key = `ctx003a10-mismatch-${randomUUID()}`;
    const entered = await service.enterCurrentSegmentOnly(
      other.id,
      otherThread.id,
      transitionInput(otherThread),
      key,
    );
    await expect(
      service.enterCurrentSegmentOnly(
        other.id,
        otherThread.id,
        {
          ...transitionInput(otherThread),
          expectedModeVersion: otherThread.contextModeVersion + 1,
        },
        key,
      ),
    ).rejects.toMatchObject({ code: "duplicate_mismatch" });
    expect(await service.getThread(other.id, otherThread.id)).toMatchObject({
      version: entered.thread.version,
      contextMode: "current_segment_only",
      contextModeVersion: 2,
    });
  });

  it("invalidates transcript and run cursors while retaining bounded visible history", async () => {
    const { fixtureNamespace, principal } = await owner("cursor-invalidation");
    const service = createPrivateConversationService({
      database: connection.database,
      fixtureNamespace,
      privateLifecycleEnabled: true,
      cursorSecret: "ctx003a10-current-only-cursor-secret-00000000000000000000",
    });
    let thread = await service.getOrCreateDailyThread(principal.id);
    for (let index = 1; index <= 51; index += 1) {
      thread = (
        await service.appendHumanMessage(principal.id, thread.id, {
          text: `Fictional A10 cursor message ${index}.`,
          clientMessageId: `ctx003a10-cursor-${String(index).padStart(3, "0")}`,
          expectedThreadVersion: thread.version,
        })
      ).thread;
    }
    const sourceMessageId = thread.messages.at(-1)?.id;
    if (!sourceMessageId) throw new Error("Expected a cursor source message.");
    await connection.database.insert(privateModelRuns).values(
      Array.from({ length: 21 }, (_, index) => ({
        id: randomUUID(),
        threadId: thread.id,
        ownerUserId: principal.id,
        sourceMessageId,
        taskId: "AI-PRI-CONVERSE-001" as const,
        taskVersion: "3.0.0",
        promptVersion: "p1",
        schemaVersion: "1",
        idempotencyKey: `ctx003a10-cursor-run-${String(index).padStart(3, "0")}`,
        status: "withheld" as const,
        failureKind: "pending_execution" as const,
        createdAt: new Date(Date.UTC(2026, 7, 4, 1, 0, index)),
        startedAt: new Date(Date.UTC(2026, 7, 4, 1, 0, index)),
        fixtureNamespace,
      })),
    );
    const transcriptCursor = thread.olderMessagesCursor;
    const runPage = await service.getRunHistoryPage(principal.id, thread.id);
    expect(transcriptCursor).toEqual(expect.any(String));
    expect(runPage.olderCursor).toEqual(expect.any(String));

    const entered = await service.enterCurrentSegmentOnly(
      principal.id,
      thread.id,
      transitionInput(thread),
      `ctx003a10-cursor-entry-${randomUUID()}`,
    );

    expect(entered.thread).toMatchObject({
      contextMode: "current_segment_only",
      messages: expect.arrayContaining([
        expect.objectContaining({
          content: "Fictional A10 cursor message 51.",
        }),
      ]),
      olderMessagesCursor: expect.any(String),
    });
    expect(entered.thread.messages).toHaveLength(50);
    await expect(
      service.getThreadPage(
        principal.id,
        thread.id,
        transcriptCursor ?? undefined,
      ),
    ).rejects.toMatchObject({ code: "conflict" });
    await expect(
      service.getRunHistoryPage(
        principal.id,
        thread.id,
        runPage.olderCursor ?? undefined,
      ),
    ).rejects.toMatchObject({ code: "conflict" });
  });

  it("retries only the restrictive ordinary request after a current-source failure", async () => {
    const { fixtureNamespace, principal } = await owner("restrictive-retry");
    const requests: ModelTaskRequest[] = [];
    let invocation = 0;
    const adapter: ModelAdapter = {
      invoke: async (request) => {
        requests.push(structuredClone(request));
        invocation += 1;
        return invocation === 1
          ? { kind: "rate_limited", retryAfterMs: 1_000 }
          : completed(request);
      },
    };
    const personalContextCompiler = vi.fn(async () => {
      throw new Error("Restrictive retry must not read Personal Context.");
    });
    const privateMemoryCompiler = vi.fn(async () => {
      throw new Error("Restrictive retry must not read confirmed memory.");
    });
    const service = createPrivateConversationService({
      database: connection.database,
      fixtureNamespace,
      modelAdapterFactory: () => adapter,
      personalContextCompiler,
      privateMemoryCompiler,
      privateLifecycleEnabled: true,
      privateContinuityDecisionWriterEnabled: true,
    });
    const initial = await service.getOrCreateDailyThread(principal.id);
    const old = await service.appendHumanMessage(principal.id, initial.id, {
      text: "Exclude this fictional message from restrictive retry.",
      clientMessageId: `ctx003a10-retry-old-${randomUUID()}`,
      expectedThreadVersion: initial.version,
    });
    const entered = await service.enterCurrentSegmentOnly(
      principal.id,
      initial.id,
      transitionInput(old.thread),
      `ctx003a10-retry-entry-${randomUUID()}`,
    );
    const current = await service.appendHumanMessage(principal.id, initial.id, {
      text: "Retry only this fictional current message.",
      clientMessageId: `ctx003a10-retry-current-${randomUUID()}`,
      expectedThreadVersion: entered.thread.version,
    });

    const failed = await service.runPrivateConversation(
      principal.id,
      initial.id,
      current.messageId,
      "success",
      `ctx003a10-retry-first-${randomUUID()}`,
    );
    expect(failed.latestRun).toMatchObject({
      status: "withheld",
      failureKind: "rate_limited",
      retryable: true,
    });
    const recovered = await service.runPrivateConversation(
      principal.id,
      initial.id,
      current.messageId,
      "success",
      `ctx003a10-retry-second-${randomUUID()}`,
    );

    expect(recovered.latestRun).toMatchObject({
      status: "validated",
      retryable: false,
    });
    expect(personalContextCompiler).not.toHaveBeenCalled();
    expect(privateMemoryCompiler).not.toHaveBeenCalled();
    expect(requests).toHaveLength(2);
    for (const request of requests) {
      expect(request.sourceManifest).toHaveLength(1);
      expect(request.sourceManifest[0]?.sourceId).toContain(current.messageId);
      expect(JSON.stringify(request)).not.toContain(old.messageId);
    }
  });

  it("withholds an in-flight ordinary result when current-only rotates exact authority", async () => {
    const { fixtureNamespace, principal } = await owner("inflight-fence");
    let releaseInvocation: (() => void) | undefined;
    let markStarted: (() => void) | undefined;
    const invocationStarted = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    const invocationRelease = new Promise<void>((resolve) => {
      releaseInvocation = resolve;
    });
    const adapter: ModelAdapter = {
      invoke: async () => {
        markStarted?.();
        await invocationRelease;
        return { kind: "timeout" };
      },
    };
    const service = createPrivateConversationService({
      database: connection.database,
      fixtureNamespace,
      modelAdapterFactory: () => adapter,
      privateLifecycleEnabled: true,
      privateContinuityDecisionWriterEnabled: true,
    });
    const thread = await service.getOrCreateDailyThread(principal.id);
    const saved = await service.appendHumanMessage(principal.id, thread.id, {
      text: "Invalidate this fictional in-flight ordinary response.",
      clientMessageId: `ctx003a10-inflight-${randomUUID()}`,
      expectedThreadVersion: thread.version,
    });
    const running = service.runPrivateConversation(
      principal.id,
      thread.id,
      saved.messageId,
    );
    await invocationStarted;
    const entered = await service.enterCurrentSegmentOnly(
      principal.id,
      thread.id,
      transitionInput(saved.thread),
      `ctx003a10-inflight-entry-${randomUUID()}`,
    );
    releaseInvocation?.();
    const completedRun = await running;

    expect(entered.thread).toMatchObject({
      contextMode: "current_segment_only",
      messages: [{ id: saved.messageId, canStructure: false }],
    });
    expect(completedRun.latestRun).toMatchObject({
      status: "withheld",
      failureKind: "delivery_unknown",
      retryable: false,
    });
    expect(completedRun.messages).toHaveLength(1);
  });

  it("withholds an in-flight reflection when current-only rotates exact authority", async () => {
    const { fixtureNamespace, principal } = await owner("reflection-fence");
    let releaseInvocation: (() => void) | undefined;
    let markStarted: (() => void) | undefined;
    const invocationStarted = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    const invocationRelease = new Promise<void>((resolve) => {
      releaseInvocation = resolve;
    });
    const adapter: ModelAdapter = {
      invoke: async (request) => {
        markStarted?.();
        await invocationRelease;
        return completed(request);
      },
    };
    const service = createPrivateConversationService({
      database: connection.database,
      fixtureNamespace,
      modelAdapterFactory: () => adapter,
      privateLifecycleEnabled: true,
      privateContinuityDecisionWriterEnabled: true,
    });
    const thread = await service.getOrCreateDailyThread(principal.id);
    const saved = await service.appendHumanMessage(principal.id, thread.id, {
      text: "Invalidate this fictional in-flight reflection.",
      clientMessageId: `ctx003a10-reflection-${randomUUID()}`,
      expectedThreadVersion: thread.version,
    });
    const running = service.runPrivateReflection(
      principal.id,
      thread.id,
      saved.messageId,
    );
    await invocationStarted;
    const entered = await service.enterCurrentSegmentOnly(
      principal.id,
      thread.id,
      transitionInput(saved.thread),
      `ctx003a10-reflection-entry-${randomUUID()}`,
    );
    releaseInvocation?.();
    const completedRun = await running;

    expect(entered.thread).toMatchObject({
      contextMode: "current_segment_only",
      messages: [{ id: saved.messageId, canStructure: false }],
    });
    expect(completedRun.latestRun).toMatchObject({
      taskId: "AI-PRI-REFLECT-001",
      status: "withheld",
      failureKind: "context_revoked",
      retryable: false,
    });
    expect(completedRun.messages).toHaveLength(1);
  });
});
