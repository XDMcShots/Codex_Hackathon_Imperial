import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";

import { eq } from "drizzle-orm";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { parseDemoSessionEnvironment } from "@/server/config/demo-session-environment";
import {
  createDatabaseConnection,
  type DatabaseConnection,
} from "@/server/data/database";
import { seedFictionalPrincipals } from "@/server/data/fixtures/fictional-principals";
import { privateModelRuns, privateThreads } from "@/server/data/schema";
import { decodePrivateThreadListCursor } from "@/server/domain/private/private-conversation-read-cursor";
import { createPrivateConversationService } from "@/server/domain/private/private-conversation-service";
import { privateResetContinuityPreviewVersion } from "@/shared/contracts/private-conversation";

const migrationsFolder = fileURLToPath(
  new URL("../../drizzle", import.meta.url),
);
const cursorSecret =
  "private-read-model-integration-secret-with-sufficient-entropy";

describe("Private paginated read model", () => {
  let connection: DatabaseConnection;
  const environment = parseDemoSessionEnvironment(process.env);
  const fixtureNamespace = `ctx-a4-read-${randomUUID()}`;
  let ownerId = "";
  let partnerId = "";

  beforeAll(async () => {
    connection = createDatabaseConnection(environment);
    await migrate(connection.database, { migrationsFolder });
    const [owner, partner] = await seedFictionalPrincipals(
      connection.database,
      fixtureNamespace,
    );
    if (!owner || !partner)
      throw new Error("Expected two fictional principals.");
    ownerId = owner.id;
    partnerId = partner.id;
  });

  afterAll(async () => {
    await connection.close();
  });

  function service(now = () => new Date("2026-08-04T12:00:00.000Z")) {
    return createPrivateConversationService({
      database: connection.database,
      fixtureNamespace,
      cursorSecret,
      privateLifecycleEnabled: true,
      now,
    });
  }

  it("[EMO-CTX-PRI-029][EMO-CTX-PRI-030][EMO-CTX-PRI-033][EMO-CTX-PRI-034][EMO-CTX-PRI-041] traverses one frozen transcript set and keeps configured product readbacks bounded", async () => {
    const privateService = service();
    let thread = await privateService.getOrCreateDailyThread(ownerId);
    const originalIds: string[] = [];

    for (let index = 1; index <= 55; index += 1) {
      const result = await privateService.appendHumanMessage(
        ownerId,
        thread.id,
        {
          text: `Fictional transcript message ${index}.`,
          clientMessageId: `ctx-a4-message-${String(index).padStart(3, "0")}`,
          expectedThreadVersion: thread.version,
        },
      );
      originalIds.push(result.messageId);
      thread = result.thread;
    }

    expect(thread.messages).toHaveLength(50);
    expect(thread.messages.map(({ id }) => id)).toEqual(originalIds.slice(5));
    expect(thread.olderMessagesCursor).toEqual(expect.any(String));
    await expect(privateService.getDailyThread(ownerId)).resolves.toMatchObject(
      {
        messages: expect.arrayContaining([
          expect.objectContaining({ id: originalIds.at(-1) }),
        ]),
        olderMessagesCursor: expect.any(String),
      },
    );

    const first = await privateService.getThreadPage(ownerId, thread.id);
    expect(first.messages).toHaveLength(50);
    expect(first.messages.map(({ id }) => id)).toEqual(originalIds.slice(5));
    expect(first.transcriptAsOfMessageSequence).toBe(55);
    expect(first.olderMessagesCursor).toEqual(expect.any(String));

    const appended = await privateService.appendHumanMessage(
      ownerId,
      thread.id,
      {
        text: "A later fictional message outside the frozen page set.",
        clientMessageId: "ctx-a4-message-056",
        expectedThreadVersion: thread.version,
      },
    );
    expect(appended.thread.messages).toHaveLength(50);
    expect(appended.thread.messages.at(-1)?.id).toBe(appended.messageId);
    expect(appended.thread.olderMessagesCursor).toEqual(expect.any(String));
    const older = await privateService.getThreadPage(
      ownerId,
      thread.id,
      first.olderMessagesCursor ?? undefined,
    );
    expect(older.messages.map(({ id }) => id)).toEqual(originalIds.slice(0, 5));
    expect(older.transcriptAsOfMessageSequence).toBe(55);
    expect(older.olderMessagesCursor).toBeNull();
    expect(
      [...first.messages, ...older.messages].some(
        ({ id }) => id === appended.messageId,
      ),
    ).toBe(false);

    await expect(
      privateService.getThreadPage(
        partnerId,
        thread.id,
        first.olderMessagesCursor ?? undefined,
      ),
    ).rejects.toMatchObject({ code: "not_found" });

    const lifecycleInput = {
      expectedActiveThreadId: thread.id,
      expectedActiveThreadVersion: appended.thread.version,
    };
    const lifecycleKey = "ctx-a4-archive-original-thread";
    const successor = await privateService.startNewConversation(
      ownerId,
      lifecycleInput,
      lifecycleKey,
    );
    await expect(
      privateService.getThreadPage(
        ownerId,
        thread.id,
        first.olderMessagesCursor ?? undefined,
      ),
    ).rejects.toMatchObject({ code: "conflict" });

    let grownSuccessor = successor.thread;
    for (let index = 1; index <= 55; index += 1) {
      grownSuccessor = (
        await privateService.appendHumanMessage(ownerId, grownSuccessor.id, {
          text: `Fictional successor message ${index}.`,
          clientMessageId: `ctx-a5-successor-${String(index).padStart(3, "0")}`,
          expectedThreadVersion: grownSuccessor.version,
        })
      ).thread;
    }
    const replayedLifecycle = await privateService.startNewConversation(
      ownerId,
      lifecycleInput,
      lifecycleKey,
    );
    expect(replayedLifecycle.receipt.idempotencyStatus).toBe("replayed");
    expect(replayedLifecycle.thread.messages).toHaveLength(50);
    expect(replayedLifecycle.thread.olderMessagesCursor).toEqual(
      expect.any(String),
    );
  });

  it("[EMO-CTX-PRI-028][EMO-CTX-PRI-033] paginates content-free thread summaries by exact status and owner", async () => {
    const isolatedNamespace = `ctx-a4-list-${randomUUID()}`;
    const [owner, partner] = await seedFictionalPrincipals(
      connection.database,
      isolatedNamespace,
    );
    if (!owner || !partner) throw new Error("Expected list principals.");
    const fixedNow = () => new Date("2026-08-04T13:00:00.000Z");
    const privateService = createPrivateConversationService({
      database: connection.database,
      fixtureNamespace: isolatedNamespace,
      cursorSecret,
      privateLifecycleEnabled: true,
      now: fixedNow,
    });
    let active = await privateService.getOrCreateDailyThread(owner.id);
    for (let index = 0; index < 22; index += 1) {
      const next = await privateService.startNewConversation(
        owner.id,
        {
          expectedActiveThreadId: active.id,
          expectedActiveThreadVersion: active.version,
        },
        `ctx-a4-list-${String(index).padStart(3, "0")}`,
      );
      active = next.thread;
    }

    const first = await privateService.listThreadPages(owner.id, "archived");
    const second = await privateService.listThreadPages(
      owner.id,
      "archived",
      first.olderCursor ?? undefined,
    );
    expect(first.threads).toHaveLength(20);
    expect(second.threads).toHaveLength(2);
    expect(second.olderCursor).toBeNull();
    expect(
      new Set([...first.threads, ...second.threads].map(({ id }) => id)).size,
    ).toBe(22);
    expect(first.threads[0]).not.toHaveProperty("messages");
    expect(first.threads[0]).not.toHaveProperty("latestRun");
    expect(
      (await privateService.listThreadPages(owner.id, "active")).threads,
    ).toEqual([expect.objectContaining({ id: active.id, status: "active" })]);
    expect(
      (await privateService.listThreadPages(partner.id, "all")).threads,
    ).toEqual([]);
    await expect(
      privateService.listThreadPages(
        owner.id,
        "active",
        first.olderCursor ?? undefined,
      ),
    ).rejects.toMatchObject({ code: "forbidden" });
    const listCursor = first.olderCursor;
    if (!listCursor) throw new Error("Expected an archived-list cursor.");
    const boundary = decodePrivateThreadListCursor(
      cursorSecret,
      owner.id,
      listCursor,
    );
    await connection.database
      .update(privateThreads)
      .set({ updatedAt: new Date("2026-08-04T13:01:00.000Z") })
      .where(eq(privateThreads.id, boundary.boundaryThreadId));
    await expect(
      privateService.listThreadPages(owner.id, "archived", listCursor),
    ).rejects.toMatchObject({ code: "conflict" });
  });

  it("[EMO-CTX-PRI-032][EMO-CTX-PRI-033] discovers every content-safe run state without cross-owner access", async () => {
    const isolatedNamespace = `ctx-a4-runs-${randomUUID()}`;
    const [owner, partner] = await seedFictionalPrincipals(
      connection.database,
      isolatedNamespace,
    );
    if (!owner || !partner) throw new Error("Expected run principals.");
    const privateService = createPrivateConversationService({
      database: connection.database,
      fixtureNamespace: isolatedNamespace,
      cursorSecret,
      now: () => new Date("2026-08-04T14:00:00.000Z"),
    });
    const thread = await privateService.getOrCreateDailyThread(owner.id);
    const human = await privateService.appendHumanMessage(owner.id, thread.id, {
      text: "A fictional source for bounded run-history readback.",
      clientMessageId: "ctx-a4-run-source",
      expectedThreadVersion: thread.version,
    });
    const runIds = Array.from({ length: 25 }, () => randomUUID());
    await connection.database.insert(privateModelRuns).values(
      runIds.map((id, index) => ({
        id,
        threadId: thread.id,
        ownerUserId: owner.id,
        sourceMessageId: human.messageId,
        taskId: "AI-PRI-CONVERSE-001",
        taskVersion: "3.0.0",
        promptVersion: "p1",
        schemaVersion: "1",
        idempotencyKey: `ctx-a4-run-${String(index).padStart(3, "0")}`,
        status: "withheld" as const,
        failureKind: "pending_execution",
        createdAt: new Date("2026-08-04T13:59:00.000Z"),
        startedAt: new Date("2026-08-04T13:59:00.000Z"),
        fixtureNamespace: isolatedNamespace,
      })),
    );

    const first = await privateService.getRunHistoryPage(owner.id, thread.id);
    const laterRunId = randomUUID();
    await connection.database.insert(privateModelRuns).values({
      id: laterRunId,
      threadId: thread.id,
      ownerUserId: owner.id,
      sourceMessageId: human.messageId,
      taskId: "AI-PRI-CONVERSE-001",
      taskVersion: "3.0.0",
      promptVersion: "p1",
      schemaVersion: "1",
      idempotencyKey: "ctx-a4-run-after-cursor",
      status: "withheld",
      failureKind: "pending_execution",
      createdAt: new Date("2026-08-04T14:01:00.000Z"),
      startedAt: new Date("2026-08-04T14:01:00.000Z"),
      fixtureNamespace: isolatedNamespace,
    });
    const second = await privateService.getRunHistoryPage(
      owner.id,
      thread.id,
      first.olderCursor ?? undefined,
    );
    expect(first.runs).toHaveLength(20);
    expect(second.runs).toHaveLength(6);
    const discoveredRunIds = new Set(
      [...first.runs, ...second.runs].map(({ id }) => id),
    );
    expect(discoveredRunIds.size).toBe(26);
    expect(runIds.every((id) => discoveredRunIds.has(id))).toBe(true);
    expect(discoveredRunIds.has(laterRunId)).toBe(false);
    expect(first.runs[0]).toEqual({
      id: expect.any(String),
      sourceMessageId: human.messageId,
      taskId: "AI-PRI-CONVERSE-001",
      status: "withheld",
      failureKind: "pending_execution",
      pendingClaimed: false,
      retryable: true,
      createdAt: expect.any(String),
      completedAt: null,
    });
    expect(JSON.stringify(first)).not.toContain("fictional source");
    await expect(
      privateService.getRunHistoryPage(partner.id, thread.id),
    ).rejects.toMatchObject({ code: "not_found" });
  });

  it("[EMO-CTX-PRI-044][046][047][055] keeps lifecycle command readbacks bounded and rejects stale lifecycle cursors", async () => {
    const isolatedNamespace = `ctx-a6-read-${randomUUID()}`;
    const [owner] = await seedFictionalPrincipals(
      connection.database,
      isolatedNamespace,
    );
    if (!owner) throw new Error("Expected a lifecycle read principal.");
    const privateService = createPrivateConversationService({
      database: connection.database,
      fixtureNamespace: isolatedNamespace,
      cursorSecret,
      privateLifecycleEnabled: true,
    });
    let thread = await privateService.getOrCreateDailyThread(owner.id);
    for (let index = 1; index <= 51; index += 1) {
      thread = (
        await privateService.appendHumanMessage(owner.id, thread.id, {
          text: `Fictional lifecycle transcript message ${index}.`,
          clientMessageId: `ctx-a6-read-${String(index).padStart(3, "0")}`,
          expectedThreadVersion: thread.version,
        })
      ).thread;
    }
    const transcriptCursor = thread.olderMessagesCursor;
    const firstRunPage = await privateService.getRunHistoryPage(
      owner.id,
      thread.id,
    );
    expect(transcriptCursor).toEqual(expect.any(String));
    expect(firstRunPage.olderCursor).toEqual(expect.any(String));

    const archived = await privateService.archiveConversation(
      owner.id,
      thread.id,
      {
        expectedThreadVersion: thread.version,
        expectedEligibilityEpoch: thread.eligibilityEpoch,
      },
      "ctx-a6-bounded-archive",
    );
    expect(archived.thread.messages).toHaveLength(50);
    expect(archived.thread.olderMessagesCursor).toEqual(expect.any(String));
    await expect(
      privateService.getThreadPage(
        owner.id,
        thread.id,
        transcriptCursor ?? undefined,
      ),
    ).rejects.toMatchObject({ code: "conflict" });
    await expect(
      privateService.getRunHistoryPage(
        owner.id,
        thread.id,
        firstRunPage.olderCursor ?? undefined,
      ),
    ).rejects.toMatchObject({ code: "conflict" });

    const reopened = await privateService.reopenConversation(
      owner.id,
      thread.id,
      {
        expectedThreadVersion: archived.thread.version,
        expectedEligibilityEpoch: archived.thread.eligibilityEpoch,
      },
      "ctx-a6-bounded-reopen",
    );
    expect(reopened.thread).toMatchObject({
      status: "active",
      messages: expect.arrayContaining([
        expect.objectContaining({
          content: "Fictional lifecycle transcript message 51.",
        }),
      ]),
      olderMessagesCursor: expect.any(String),
    });
    expect(reopened.thread.messages).toHaveLength(50);
    const reopenedCursor = reopened.thread.olderMessagesCursor;
    const reopenedRuns = await privateService.getRunHistoryPage(
      owner.id,
      thread.id,
    );
    expect(reopenedCursor).toEqual(expect.any(String));
    expect(reopenedRuns.olderCursor).toEqual(expect.any(String));

    const reset = await privateService.resetContinuity(
      owner.id,
      thread.id,
      {
        effectPreviewVersion: privateResetContinuityPreviewVersion,
        expectedThreadVersion: reopened.thread.version,
        expectedContinuityEpoch: reopened.thread.continuityEpoch,
        expectedEligibilityEpoch: reopened.thread.eligibilityEpoch,
      },
      "ctx-a7-bounded-reset",
    );
    expect(reset.thread.messages).toHaveLength(50);
    expect(reset.thread.olderMessagesCursor).toEqual(expect.any(String));
    await expect(
      privateService.getThreadPage(
        owner.id,
        thread.id,
        reopenedCursor ?? undefined,
      ),
    ).rejects.toMatchObject({ code: "conflict" });
    await expect(
      privateService.getRunHistoryPage(
        owner.id,
        thread.id,
        reopenedRuns.olderCursor ?? undefined,
      ),
    ).rejects.toMatchObject({ code: "conflict" });
  });
});
