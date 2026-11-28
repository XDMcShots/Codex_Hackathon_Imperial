import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";

import { and, eq, sql } from "drizzle-orm";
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
  privateMessages,
  privateThreadContextAuthorities,
  operationReceipts,
} from "@/server/data/schema";
import { createPrivateConversationService } from "@/server/domain/private/private-conversation-service";
import { privateFutureUseWithdrawalEffectPreviewVersion } from "@/shared/contracts/private-conversation";

const migrationsFolder = fileURLToPath(
  new URL("../../drizzle", import.meta.url),
);

function completed(request: ModelTaskRequest): ModelProviderResult {
  return {
    kind: "completed",
    output: validOutputFor(request),
    returnedModel: "fake/private-future-use-withdrawal",
    latencyMs: 3,
  };
}

describe("[EMO-CTX-PRI-071..080] Private message future-use withdrawal", () => {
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
    const fixtureNamespace = `ctx003a11-${label}-${randomUUID()}`;
    const [principal, other] = await seedFictionalPrincipals(
      connection.database,
      fixtureNamespace,
    );
    if (!principal || !other) throw new Error("Expected two fictional owners.");
    return { fixtureNamespace, principal, other };
  }

  function withdrawalInput(
    thread: Readonly<{ id: string; eligibilityEpoch: number }>,
    message: Readonly<{
      version: number;
      futureModelUseVersion: number;
    }>,
  ) {
    return {
      effectPreviewVersion: privateFutureUseWithdrawalEffectPreviewVersion,
      expectedThreadId: thread.id,
      expectedMessageVersion: message.version,
      expectedFutureModelUseState: "eligible" as const,
      expectedFutureModelUseVersion: message.futureModelUseVersion,
      expectedEligibilityEpoch: thread.eligibilityEpoch,
    };
  }

  it("fails closed while the strict lifecycle feature is disabled", async () => {
    const { fixtureNamespace, principal } = await owner("flag-off");
    const service = createPrivateConversationService({
      database: connection.database,
      fixtureNamespace,
      privateLifecycleEnabled: false,
    });
    const thread = await service.getOrCreateDailyThread(principal.id);
    const saved = await service.appendHumanMessage(principal.id, thread.id, {
      text: "Keep this fictional source unchanged while the flag is off.",
      clientMessageId: `ctx003a11-flag-${randomUUID()}`,
      expectedThreadVersion: thread.version,
    });
    const message = saved.thread.messages.find(
      (candidate) => candidate.id === saved.messageId,
    );
    if (!message) throw new Error("Expected saved message readback.");

    await expect(
      service.withdrawMessageFutureUse(
        principal.id,
        message.id,
        withdrawalInput(saved.thread, message),
        `ctx003a11-disabled-${randomUUID()}`,
      ),
    ).rejects.toMatchObject({ code: "forbidden" });
  });

  it("withdraws atomically, retains visible text, and replays one receipt", async () => {
    const { fixtureNamespace, principal, other } = await owner("atomic");
    const modelAdapterFactory = vi.fn(() => {
      throw new Error("Withdrawal must not construct a model adapter.");
    });
    const service = createPrivateConversationService({
      database: connection.database,
      fixtureNamespace,
      privateLifecycleEnabled: true,
      modelAdapterFactory,
    });
    const otherService = createPrivateConversationService({
      database: connection.database,
      fixtureNamespace,
      privateLifecycleEnabled: true,
    });
    const initial = await service.getOrCreateDailyThread(principal.id);
    const saved = await service.appendHumanMessage(principal.id, initial.id, {
      text: "This fictional sentence stays visible after future-use withdrawal.",
      clientMessageId: `ctx003a11-atomic-${randomUUID()}`,
      expectedThreadVersion: initial.version,
    });
    const message = saved.thread.messages.find(
      (candidate) => candidate.id === saved.messageId,
    );
    if (!message) throw new Error("Expected saved message readback.");
    const input = withdrawalInput(saved.thread, message);
    const key = `ctx003a11-withdraw-${randomUUID()}`;
    const [authorityBefore] = await connection.database
      .select()
      .from(privateThreadContextAuthorities)
      .where(
        and(
          eq(privateThreadContextAuthorities.threadId, saved.thread.id),
          eq(
            privateThreadContextAuthorities.fixtureNamespace,
            fixtureNamespace,
          ),
        ),
      );
    if (!authorityBefore)
      throw new Error("Expected authority before withdrawal.");

    await expect(
      otherService.withdrawMessageFutureUse(
        other.id,
        message.id,
        input,
        `ctx003a11-other-${randomUUID()}`,
      ),
    ).rejects.toMatchObject({ code: "not_found" });

    const result = await service.withdrawMessageFutureUse(
      principal.id,
      message.id,
      input,
      key,
    );
    expect(result).toMatchObject({
      receipt: {
        commandType: "private_message.withdraw_future_use",
        targetId: message.id,
        resultingVersion: message.futureModelUseVersion + 1,
        idempotencyStatus: "created",
      },
      dependencyClosure: {
        dependentRunCount: 1,
        dependentOutputCount: 0,
      },
      thread: {
        id: saved.thread.id,
        version: saved.thread.version,
        eligibilityEpoch: saved.thread.eligibilityEpoch + 1,
      },
    });
    const [authorityAfter] = await connection.database
      .select()
      .from(privateThreadContextAuthorities)
      .where(
        and(
          eq(privateThreadContextAuthorities.threadId, saved.thread.id),
          eq(
            privateThreadContextAuthorities.fixtureNamespace,
            fixtureNamespace,
          ),
        ),
      );
    expect(authorityAfter).toEqual({
      ...authorityBefore,
      eligibilityEpoch: authorityBefore.eligibilityEpoch + 1,
      authorityVersion: authorityBefore.authorityVersion + 1,
      updatedAt: expect.any(Date),
    });
    const withdrawn = result.thread.messages.find(
      (candidate) => candidate.id === message.id,
    );
    expect(withdrawn).toMatchObject({
      content: message.content,
      futureModelUseState: "withdrawn",
      futureModelUseVersion: message.futureModelUseVersion + 1,
      canStructure: false,
      canWithdrawFutureUse: false,
    });
    const replay = await service.withdrawMessageFutureUse(
      principal.id,
      message.id,
      input,
      key,
    );
    expect(replay.receipt).toMatchObject({
      operationId: result.receipt.operationId,
      idempotencyStatus: "replayed",
    });
    await expect(
      service.withdrawMessageFutureUse(
        principal.id,
        message.id,
        {
          ...input,
          expectedEligibilityEpoch: input.expectedEligibilityEpoch + 1,
        },
        key,
      ),
    ).rejects.toMatchObject({ code: "duplicate_mismatch" });
    await expect(
      service.withdrawMessageFutureUse(
        principal.id,
        message.id,
        input,
        `ctx003a11-already-withdrawn-${randomUUID()}`,
      ),
    ).rejects.toMatchObject({ code: "stale_version" });
    await expect(
      service.withdrawMessageFutureUse(
        principal.id,
        randomUUID(),
        input,
        `ctx003a11-missing-${randomUUID()}`,
      ),
    ).rejects.toMatchObject({ code: "not_found" });
    expect(modelAdapterFactory).not.toHaveBeenCalled();
  });

  it("closes direct run/output dependencies and omits the source from later requests", async () => {
    const { fixtureNamespace, principal } = await owner("dependency");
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
      privateLifecycleEnabled: true,
      modelAdapterFactory: () => adapter,
    });
    const initial = await service.getOrCreateDailyThread(principal.id);
    const first = await service.appendHumanMessage(principal.id, initial.id, {
      text: "Withdraw this fictional source after one completed reply.",
      clientMessageId: `ctx003a11-source-${randomUUID()}`,
      expectedThreadVersion: initial.version,
    });
    await service.runPrivateConversation(
      principal.id,
      first.thread.id,
      first.messageId,
    );
    const before = await service.getThread(principal.id, first.thread.id);
    const source = before.messages.find(
      (candidate) => candidate.id === first.messageId,
    );
    if (!source) throw new Error("Expected exact source readback.");
    const withdrawn = await service.withdrawMessageFutureUse(
      principal.id,
      source.id,
      withdrawalInput(before, source),
      `ctx003a11-dependency-${randomUUID()}`,
    );
    expect(withdrawn.dependencyClosure).toEqual({
      dependentRunCount: 1,
      dependentOutputCount: 1,
    });
    expect(
      withdrawn.thread.messages.find(
        (candidate) => candidate.authorType === "private_ai",
      )?.futureModelUseState,
    ).toBe("legacy_unknown");

    const second = await service.appendHumanMessage(
      principal.id,
      first.thread.id,
      {
        text: "Use only this new fictional source now.",
        clientMessageId: `ctx003a11-next-${randomUUID()}`,
        expectedThreadVersion: withdrawn.thread.version,
      },
    );
    await service.runPrivateConversation(
      principal.id,
      second.thread.id,
      second.messageId,
    );
    expect(requests).toHaveLength(2);
    expect(
      requests[1]?.sourceManifest.some((item) =>
        item.sourceId.includes(first.messageId),
      ),
    ).toBe(false);
    expect(
      requests[1]?.sourceManifest.some((item) =>
        item.sourceId.includes(second.messageId),
      ),
    ).toBe(true);
  });

  it("withholds in-flight publication and permanently disables retry and reflection", async () => {
    const { fixtureNamespace, principal } = await owner("in-flight");
    let providerRequest: ModelTaskRequest | undefined;
    let releaseProvider: ((result: ModelProviderResult) => void) | undefined;
    let markProviderStarted: (() => void) | undefined;
    const providerStarted = new Promise<void>((resolve) => {
      markProviderStarted = resolve;
    });
    const adapter: ModelAdapter = {
      invoke: async (request) => {
        providerRequest = structuredClone(request);
        markProviderStarted?.();
        return new Promise<ModelProviderResult>((resolve) => {
          releaseProvider = resolve;
        });
      },
    };
    const service = createPrivateConversationService({
      database: connection.database,
      fixtureNamespace,
      privateLifecycleEnabled: true,
      modelAdapterFactory: () => adapter,
    });
    const initial = await service.getOrCreateDailyThread(principal.id);
    const saved = await service.appendHumanMessage(principal.id, initial.id, {
      text: "Withdraw this fictional source while its fake reply is pending.",
      clientMessageId: `ctx003a11-in-flight-${randomUUID()}`,
      expectedThreadVersion: initial.version,
    });
    const source = saved.thread.messages.find(
      (candidate) => candidate.id === saved.messageId,
    );
    if (!source) throw new Error("Expected in-flight source readback.");

    const pendingRun = service.runPrivateConversation(
      principal.id,
      saved.thread.id,
      saved.messageId,
    );
    await providerStarted;
    const withdrawn = await service.withdrawMessageFutureUse(
      principal.id,
      source.id,
      withdrawalInput(saved.thread, source),
      `ctx003a11-in-flight-withdraw-${randomUUID()}`,
    );
    expect(withdrawn.dependencyClosure).toEqual({
      dependentRunCount: 1,
      dependentOutputCount: 0,
    });
    if (!providerRequest || !releaseProvider) {
      throw new Error("Expected a pending fake provider invocation.");
    }
    releaseProvider(completed(providerRequest));
    const withheld = await pendingRun;
    expect(withheld.latestRun).toMatchObject({
      status: "withheld",
      failureKind: "authority_changed",
      retryable: false,
    });
    expect(
      withheld.messages.filter(
        (candidate) => candidate.authorType === "private_ai",
      ),
    ).toEqual([]);

    await expect(
      service.runPrivateConversation(
        principal.id,
        saved.thread.id,
        saved.messageId,
      ),
    ).rejects.toMatchObject({ code: "forbidden" });
    await expect(
      service.runPrivateReflection(
        principal.id,
        saved.thread.id,
        saved.messageId,
      ),
    ).rejects.toMatchObject({ code: "not_found" });
  });

  it("invalidates transcript and run cursors while preserving bounded visible history", async () => {
    const { fixtureNamespace, principal } = await owner("cursor");
    const service = createPrivateConversationService({
      database: connection.database,
      fixtureNamespace,
      privateLifecycleEnabled: true,
      cursorSecret: "ctx003a11-future-use-cursor-secret-000000000000000000000",
    });
    let thread = await service.getOrCreateDailyThread(principal.id);
    for (let index = 1; index <= 51; index += 1) {
      thread = (
        await service.appendHumanMessage(principal.id, thread.id, {
          text: `Fictional A11 cursor message ${index}.`,
          clientMessageId: `ctx003a11-cursor-${String(index).padStart(3, "0")}`,
          expectedThreadVersion: thread.version,
        })
      ).thread;
    }
    const target = thread.messages.at(-1);
    if (!target) throw new Error("Expected bounded cursor target.");
    const transcriptCursor = thread.olderMessagesCursor;
    const runPage = await service.getRunHistoryPage(principal.id, thread.id);
    expect(transcriptCursor).toEqual(expect.any(String));
    expect(runPage.olderCursor).toEqual(expect.any(String));

    const withdrawn = await service.withdrawMessageFutureUse(
      principal.id,
      target.id,
      withdrawalInput(thread, target),
      `ctx003a11-cursor-withdraw-${randomUUID()}`,
    );
    expect(withdrawn.thread.messages).toHaveLength(50);
    expect(withdrawn.thread.olderMessagesCursor).toEqual(expect.any(String));
    expect(
      withdrawn.thread.messages.find((message) => message.id === target.id),
    ).toMatchObject({
      content: "Fictional A11 cursor message 51.",
      futureModelUseState: "withdrawn",
      canWithdrawFutureUse: false,
    });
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

    const freshOlderPage = await service.getThreadPage(
      principal.id,
      thread.id,
      withdrawn.thread.olderMessagesCursor ?? undefined,
    );
    expect(freshOlderPage.messages).toHaveLength(1);
    expect(freshOlderPage.messages[0]?.content).toBe(
      "Fictional A11 cursor message 1.",
    );
  });

  it("keeps database authority receipt-bound and permanently monotonic", async () => {
    const { fixtureNamespace, principal } = await owner("database-guard");
    const service = createPrivateConversationService({
      database: connection.database,
      fixtureNamespace,
      privateLifecycleEnabled: true,
    });
    const initial = await service.getOrCreateDailyThread(principal.id);
    const saved = await service.appendHumanMessage(principal.id, initial.id, {
      text: "Direct SQL cannot withdraw or reactivate this source.",
      clientMessageId: `ctx003a11-guard-${randomUUID()}`,
      expectedThreadVersion: initial.version,
    });
    const message = saved.thread.messages.find(
      (candidate) => candidate.id === saved.messageId,
    );
    if (!message) throw new Error("Expected guard target.");
    await connection.database.insert(operationReceipts).values({
      id: randomUUID(),
      actorUserId: principal.id,
      commandType: "private_message.withdraw_future_use",
      idempotencyKey: `ctx003a11-wrong-receipt-${randomUUID()}`,
      requestFingerprint: "f".repeat(64),
      targetId: message.id,
      resultingVersion: message.futureModelUseVersion + 2,
      committedAt: new Date(),
      fixtureNamespace,
    });
    await expect(
      connection.database.execute(sql`
        update private_messages
        set future_model_use_state = 'withdrawn',
            future_model_use_version = future_model_use_version + 1
        where id = ${message.id}
      `),
    ).rejects.toMatchObject({
      cause: { message: expect.stringMatching(/ctx003a11_write_fence/) },
    });
    await expect(
      connection.database
        .update(privateThreadContextAuthorities)
        .set({
          eligibilityEpoch: saved.thread.eligibilityEpoch + 1,
          authorityVersion: sql`${privateThreadContextAuthorities.authorityVersion} + 1`,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(privateThreadContextAuthorities.threadId, saved.thread.id),
            eq(
              privateThreadContextAuthorities.fixtureNamespace,
              fixtureNamespace,
            ),
          ),
        ),
    ).rejects.toMatchObject({
      cause: { message: expect.stringMatching(/ctx003a11_write_fence/) },
    });
    await expect(
      connection.database
        .update(privateMessages)
        .set({ futureModelUseVersion: message.futureModelUseVersion + 1 })
        .where(
          and(
            eq(privateMessages.id, message.id),
            eq(privateMessages.fixtureNamespace, fixtureNamespace),
          ),
        ),
    ).rejects.toMatchObject({
      cause: { message: expect.stringMatching(/ctx003a1_write_fence/) },
    });
    const result = await service.withdrawMessageFutureUse(
      principal.id,
      message.id,
      withdrawalInput(saved.thread, message),
      `ctx003a11-guard-withdraw-${randomUUID()}`,
    );
    await expect(
      connection.database
        .update(privateMessages)
        .set({ futureModelUseState: "eligible" })
        .where(
          and(
            eq(privateMessages.id, message.id),
            eq(privateMessages.fixtureNamespace, fixtureNamespace),
          ),
        ),
    ).rejects.toMatchObject({
      cause: { message: expect.stringMatching(/ctx003a1_write_fence/) },
    });
    const [authority] = await connection.database
      .select({
        eligibilityEpoch: privateThreadContextAuthorities.eligibilityEpoch,
      })
      .from(privateThreadContextAuthorities)
      .where(
        and(
          eq(privateThreadContextAuthorities.threadId, saved.thread.id),
          eq(
            privateThreadContextAuthorities.fixtureNamespace,
            fixtureNamespace,
          ),
        ),
      );
    expect(authority?.eligibilityEpoch).toBe(result.thread.eligibilityEpoch);
  });
});
