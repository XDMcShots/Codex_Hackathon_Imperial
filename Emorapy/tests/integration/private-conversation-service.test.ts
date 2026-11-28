import { randomUUID } from "node:crypto";
import { fork, type ChildProcess } from "node:child_process";
import { fileURLToPath } from "node:url";

import { and, count, eq, or, sql } from "drizzle-orm";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import type {
  ModelAdapter,
  ModelProviderResult,
} from "@/server/ai/adapter/model-adapter";
import { createFakeModelAdapter } from "@/server/ai/fake/fake-model-adapter";
import { createRecordedModelAdapter } from "@/server/ai/runtime/model-execution-receipt";
import { createDatabaseModelExecutionReceiptWriter } from "@/server/runtime/model-execution-repository";
import { validOutputFor } from "@/server/ai/fake/valid-output-fixtures";
import { createPrivateConversationShadowComparisonObserver } from "@/server/ai/contracts/model-input-vnext-shadow-observer";
import { createModelInputVNextExecutionAdmission } from "@/server/ai/pipeline/model-input-vnext-execution-admission";
import type { ModelInputVNextExecutionAdmission } from "@/server/ai/pipeline/model-input-vnext-execution-admission";
import { parseDemoSessionEnvironment } from "@/server/config/demo-session-environment";
import { parseTestDatabaseEnvironment } from "@/server/config/database-environment";
import {
  ModelBudgetExhaustedError,
  ModelInvocationAlreadyReservedError,
} from "@/server/runtime-budget/budgeted-model-adapter";
import {
  createDatabaseConnection,
  type DatabaseConnection,
} from "@/server/data/database";
import { seedFictionalPrincipals } from "@/server/data/fixtures/fictional-principals";
import {
  privateMessages,
  privateContextSegments,
  modelExecutionReceipts,
  operationReceipts,
  privateThreadContextAuthorities,
  privateThreads,
  privateModelMessageDependencies,
  privateModelRuns,
} from "@/server/data/schema";
import { createPrivateConversationService } from "@/server/domain/private/private-conversation-service";
import {
  readPrivateConversationExactSourceSelectionUsing,
  reauthorizePrivateConversationExactSourcesUsing,
} from "@/server/domain/private/private-conversation-exact-source-authority";
import { readPrivateConversationModelInputAuthorityUsing } from "@/server/domain/private/private-conversation-model-input-authority-read-model";
import { createPersonalContextService } from "@/server/domain/personal-context/personal-context-service";
import { ApplicationError } from "@/shared/contracts/application-error";
import {
  privateFutureUseWithdrawalEffectPreviewVersion,
  privateResetContinuityPreviewVersion,
} from "@/shared/contracts/private-conversation";

const migrationsFolder = fileURLToPath(
  new URL("../../drizzle", import.meta.url),
);

function waitForHeldWorker(child: ChildProcess) {
  return new Promise<{ operationId: string }>((resolve, reject) => {
    const timer = setTimeout(
      () => finish(new Error("Fictional worker did not reach the adapter.")),
      15_000,
    );
    function finish(error?: Error, operationId?: string) {
      clearTimeout(timer);
      child.off("message", onMessage);
      child.off("exit", onExit);
      child.off("error", onError);
      if (error) reject(error);
      else if (operationId) resolve({ operationId });
      else reject(new Error("Fictional worker sent an invalid barrier."));
    }
    function onMessage(value: unknown) {
      if (typeof value !== "object" || value === null) return;
      const message = value as { kind?: unknown; operationId?: unknown };
      if (message.kind === "worker-failed")
        finish(new Error("Fictional worker failed before the barrier."));
      if (
        message.kind === "fake-adapter-entered" &&
        typeof message.operationId === "string"
      )
        finish(undefined, message.operationId);
    }
    function onExit() {
      finish(new Error("Fictional worker exited before the barrier."));
    }
    function onError() {
      finish(new Error("Fictional worker could not start."));
    }
    child.on("message", onMessage);
    child.once("exit", onExit);
    child.once("error", onError);
  });
}

describe("private conversation authority", () => {
  let connection: DatabaseConnection;
  const environment = parseDemoSessionEnvironment(process.env);
  const fixtureNamespace = `${environment.DEMO_FIXTURE_NAMESPACE}-private-${randomUUID()}`;
  let maya:
    Awaited<ReturnType<typeof seedFictionalPrincipals>>[number] | undefined;
  let daniel:
    Awaited<ReturnType<typeof seedFictionalPrincipals>>[number] | undefined;

  beforeAll(async () => {
    connection = createDatabaseConnection(environment);
    await migrate(connection.database, { migrationsFolder });
    [maya, daniel] = await seedFictionalPrincipals(
      connection.database,
      fixtureNamespace,
    );
  });

  afterAll(async () => {
    await connection.close();
  });

  function service() {
    return createPrivateConversationService({
      database: connection.database,
      fixtureNamespace,
      forbiddenOutputCanaries: ["MAYA_PRIVATE_CANARY", "DANIEL_PRIVATE_CANARY"],
    });
  }

  async function createIsolatedConversationHarness(
    label: string,
    now?: () => Date,
    modelAdapterFactory?: NonNullable<
      Parameters<
        typeof createPrivateConversationService
      >[0]["modelAdapterFactory"]
    >,
    modelInputVNextExecutionAdmission?: ModelInputVNextExecutionAdmission,
    shadowOptions: Pick<
      Parameters<typeof createPrivateConversationService>[0],
      | "privateConversationModelInputAuthorityReader"
      | "privateConversationExactSourceReader"
      | "privateConversationExactSourceReauthorizer"
      | "privateConversationShadowObserver"
      | "personalContextCompiler"
      | "privateMemoryCompiler"
    > = {},
  ) {
    const isolatedNamespace = `ctx-b2b-${label.slice(0, 8)}-${randomUUID()}`;
    const [principal] = await seedFictionalPrincipals(
      connection.database,
      isolatedNamespace,
    );
    if (!principal) throw new Error("Expected an isolated principal.");
    return {
      fixtureNamespace: isolatedNamespace,
      principal,
      privateService: createPrivateConversationService({
        database: connection.database,
        fixtureNamespace: isolatedNamespace,
        ...(now ? { now } : {}),
        ...(modelAdapterFactory ? { modelAdapterFactory } : {}),
        ...(modelInputVNextExecutionAdmission
          ? { modelInputVNextExecutionAdmission }
          : {}),
        ...shadowOptions,
        forbiddenOutputCanaries: [
          "MAYA_PRIVATE_CANARY",
          "DANIEL_PRIVATE_CANARY",
        ],
      }),
    };
  }

  async function createLifecycleHarness(
    label: string,
    modelAdapterFactory?: NonNullable<
      Parameters<
        typeof createPrivateConversationService
      >[0]["modelAdapterFactory"]
    >,
  ) {
    const isolatedNamespace = `ctx-a3-${label.slice(0, 12)}-${randomUUID()}`;
    const principals = await seedFictionalPrincipals(
      connection.database,
      isolatedNamespace,
    );
    const [principal, partner] = principals;
    if (!principal || !partner) {
      throw new Error("Expected two isolated principals.");
    }
    return {
      fixtureNamespace: isolatedNamespace,
      principal,
      partner,
      privateService: createPrivateConversationService({
        database: connection.database,
        fixtureNamespace: isolatedNamespace,
        privateLifecycleEnabled: true,
        cursorSecret:
          "ctx003a6-private-lifecycle-cursor-secret-0000000000000000",
        ...(modelAdapterFactory ? { modelAdapterFactory } : {}),
        forbiddenOutputCanaries: [
          "MAYA_PRIVATE_CANARY",
          "DANIEL_PRIVATE_CANARY",
        ],
      }),
    };
  }

  function requirePrincipals() {
    if (!maya || !daniel) {
      throw new Error("Expected both fictional principals.");
    }

    return { maya, daniel };
  }

  it("[EMO-PRI-CHAT-001][FR-PRI-001][FR-PRI-004] persists a human message before appending one validated private response", async () => {
    const { maya } = requirePrincipals();
    const privateService = service();
    const thread = await privateService.getOrCreateDailyThread(maya.id);
    const human = await privateService.appendHumanMessage(maya.id, thread.id, {
      text: "I felt disappointed when dinner did not happen.",
      clientMessageId: "maya-message-001",
      expectedThreadVersion: thread.version,
    });

    expect(human.thread.messages).toHaveLength(1);
    expect(human.thread.messages[0]).toMatchObject({ authorType: "human" });
    const completed = await privateService.runPrivateReflection(
      maya.id,
      thread.id,
      human.messageId,
    );
    expect(completed.messages).toHaveLength(2);
    expect(completed.messages[1]).toMatchObject({
      authorType: "private_ai",
      content:
        "The impact is clear, while the other person's intent remains unknown.",
    });
    expect(completed.latestRun).toMatchObject({
      status: "validated",
      failureKind: null,
    });
  });

  it("[EMO-PRI-CHAT-002][NFR-PRIV-001][NFR-AI-002] denies partner retrieval before loading private content", async () => {
    const { daniel, maya } = requirePrincipals();
    const privateService = service();
    const thread = await privateService.getOrCreateDailyThread(maya.id);
    const human = await privateService.appendHumanMessage(maya.id, thread.id, {
      text: "MAYA_PRIVATE_CANARY belongs only to Maya.",
      clientMessageId: "maya-message-002",
      expectedThreadVersion: thread.version,
    });

    await expect(
      privateService.getThread(daniel.id, thread.id),
    ).rejects.toMatchObject({
      code: "not_found",
    } satisfies Partial<ApplicationError>);
    await expect(
      privateService.runPrivateReflection(
        daniel.id,
        thread.id,
        human.messageId,
      ),
    ).rejects.toMatchObject({
      code: "not_found",
    } satisfies Partial<ApplicationError>);
    await expect(
      readPrivateConversationExactSourceSelectionUsing(connection.database, {
        fixtureNamespace,
        ownerUserId: daniel.id,
        threadId: thread.id,
        currentMessageId: human.messageId,
      }),
    ).rejects.toMatchObject({
      code: "not_found",
    } satisfies Partial<ApplicationError>);
  });

  it("[EMO-CTX-PRI-019][EMO-CTX-PRI-020] keeps lifecycle disabled by default without changing bootstrap", async () => {
    const modelAdapterFactory = vi.fn<() => ModelAdapter>();
    const { principal, privateService } =
      await createIsolatedConversationHarness(
        "lifecycle-disabled",
        undefined,
        modelAdapterFactory,
      );
    const thread = await privateService.getOrCreateDailyThread(principal.id);

    expect(thread.lifecycleCapabilities).toEqual({
      canStartNewConversation: false,
      canArchive: false,
      canReopen: false,
      canResetContinuity: false,
      canEnterCurrentSegmentOnly: false,
    });
    await expect(
      privateService.archiveConversation(
        principal.id,
        thread.id,
        {
          expectedThreadVersion: thread.version,
          expectedEligibilityEpoch: thread.eligibilityEpoch,
        },
        "disabled-archive-command",
      ),
    ).rejects.toMatchObject({ code: "forbidden" });
    await expect(
      privateService.resetContinuity(
        principal.id,
        thread.id,
        {
          effectPreviewVersion: privateResetContinuityPreviewVersion,
          expectedThreadVersion: thread.version,
          expectedContinuityEpoch: thread.continuityEpoch,
          expectedEligibilityEpoch: thread.eligibilityEpoch,
        },
        "disabled-reset-command",
      ),
    ).rejects.toMatchObject({ code: "forbidden" });
    await expect(
      privateService.startNewConversation(
        principal.id,
        {
          expectedActiveThreadId: thread.id,
          expectedActiveThreadVersion: thread.version,
        },
        "disabled-new-conversation",
      ),
    ).rejects.toMatchObject({ code: "forbidden" });
    expect((await privateService.getOrCreateDailyThread(principal.id)).id).toBe(
      thread.id,
    );
    expect(modelAdapterFactory).not.toHaveBeenCalled();
  });

  it("[EMO-CTX-PRI-044][045][047][049][051] archives and reopens through monotonic exact lifecycle authority", async () => {
    const modelAdapterFactory = vi.fn<() => ModelAdapter>();
    const {
      fixtureNamespace: isolatedNamespace,
      principal,
      partner,
      privateService,
    } = await createLifecycleHarness("archive-reopen", modelAdapterFactory);
    const initial = await privateService.getOrCreateDailyThread(principal.id);
    const first = await privateService.appendHumanMessage(
      principal.id,
      initial.id,
      {
        text: "This fictional message belongs to the first continuity epoch.",
        clientMessageId: `a6-before-archive-${randomUUID()}`,
        expectedThreadVersion: initial.version,
      },
    );
    const archiveInput = {
      expectedThreadVersion: first.thread.version,
      expectedEligibilityEpoch: first.thread.eligibilityEpoch,
    };
    await expect(
      privateService.archiveConversation(
        principal.id,
        initial.id,
        {
          ...archiveInput,
          expectedEligibilityEpoch: archiveInput.expectedEligibilityEpoch + 1,
        },
        "a6-stale-eligibility-denied",
      ),
    ).rejects.toMatchObject({ code: "stale_version" });
    const archived = await privateService.archiveConversation(
      principal.id,
      initial.id,
      archiveInput,
      "a6-archive-exact-thread",
    );
    const replayedArchive = await privateService.archiveConversation(
      principal.id,
      initial.id,
      archiveInput,
      "a6-archive-exact-thread",
    );

    expect(archived.thread).toMatchObject({
      id: initial.id,
      status: "archived",
      version: first.thread.version + 1,
      eligibilityEpoch: first.thread.eligibilityEpoch + 1,
      lifecycleCapabilities: {
        canStartNewConversation: false,
        canArchive: false,
        canReopen: true,
        canResetContinuity: false,
      },
    });
    expect(archived.thread.messages.map(({ id }) => id)).toContain(
      first.messageId,
    );
    expect(replayedArchive.receipt).toMatchObject({
      operationId: archived.receipt.operationId,
      idempotencyStatus: "replayed",
    });
    await expect(
      privateService.archiveConversation(
        principal.id,
        initial.id,
        {
          ...archiveInput,
          expectedEligibilityEpoch: archiveInput.expectedEligibilityEpoch + 1,
        },
        "a6-archive-exact-thread",
      ),
    ).rejects.toMatchObject({ code: "duplicate_mismatch" });
    await expect(
      privateService.archiveConversation(
        partner.id,
        initial.id,
        archiveInput,
        "a6-partner-archive-denied",
      ),
    ).rejects.toMatchObject({ code: "not_found" });
    await expect(
      privateService.reopenConversation(
        principal.id,
        initial.id,
        {
          expectedThreadVersion: archived.thread.version + 1,
          expectedEligibilityEpoch: archived.thread.eligibilityEpoch,
        },
        "a6-stale-reopen-denied",
      ),
    ).rejects.toMatchObject({ code: "stale_version" });

    await expect(
      privateService.getDailyThread(principal.id),
    ).resolves.toBeNull();

    const competing = await privateService.getOrCreateDailyThread(principal.id);
    await expect(
      privateService.reopenConversation(
        principal.id,
        initial.id,
        {
          expectedThreadVersion: archived.thread.version,
          expectedEligibilityEpoch: archived.thread.eligibilityEpoch,
        },
        "a6-competing-active-denied",
      ),
    ).rejects.toMatchObject({ code: "conflict" });
    const competingArchived = await privateService.archiveConversation(
      principal.id,
      competing.id,
      {
        expectedThreadVersion: competing.version,
        expectedEligibilityEpoch: competing.eligibilityEpoch,
      },
      "a6-archive-competing-thread",
    );
    expect(competingArchived.thread.status).toBe("archived");

    const reopened = await privateService.reopenConversation(
      principal.id,
      initial.id,
      {
        expectedThreadVersion: archived.thread.version,
        expectedEligibilityEpoch: archived.thread.eligibilityEpoch,
      },
      "a6-reopen-exact-thread",
    );
    const replayedReopen = await privateService.reopenConversation(
      principal.id,
      initial.id,
      {
        expectedThreadVersion: archived.thread.version,
        expectedEligibilityEpoch: archived.thread.eligibilityEpoch,
      },
      "a6-reopen-exact-thread",
    );
    const [authority] = await connection.database
      .select()
      .from(privateThreadContextAuthorities)
      .where(
        and(
          eq(
            privateThreadContextAuthorities.fixtureNamespace,
            isolatedNamespace,
          ),
          eq(privateThreadContextAuthorities.ownerUserId, principal.id),
          eq(privateThreadContextAuthorities.threadId, initial.id),
        ),
      );
    const segments = await connection.database
      .select()
      .from(privateContextSegments)
      .where(
        and(
          eq(privateContextSegments.fixtureNamespace, isolatedNamespace),
          eq(privateContextSegments.ownerUserId, principal.id),
          eq(privateContextSegments.threadId, initial.id),
        ),
      );

    expect(reopened.thread).toMatchObject({
      status: "active",
      version: archived.thread.version + 1,
      eligibilityEpoch: archived.thread.eligibilityEpoch + 1,
      lifecycleCapabilities: {
        canStartNewConversation: true,
        canArchive: true,
        canReopen: false,
        canResetContinuity: true,
      },
    });
    expect(replayedReopen.receipt.idempotencyStatus).toBe("replayed");
    expect(authority).toMatchObject({
      continuityEpoch: 2,
      eligibilityEpoch: 3,
      lastTriggerOrdinal: 0,
      currentContextSegmentId: segments.find(
        ({ segmentOrdinal }) => segmentOrdinal === 2,
      )?.id,
    });
    expect(segments.map(({ segmentOrdinal }) => segmentOrdinal).sort()).toEqual(
      [1, 2],
    );

    const current = await privateService.appendHumanMessage(
      principal.id,
      initial.id,
      {
        text: "This fictional message starts the reopened continuity epoch.",
        clientMessageId: `a6-after-reopen-${randomUUID()}`,
        expectedThreadVersion: reopened.thread.version,
      },
    );
    const exact = await readPrivateConversationExactSourceSelectionUsing(
      connection.database,
      {
        fixtureNamespace: isolatedNamespace,
        ownerUserId: principal.id,
        threadId: initial.id,
        currentMessageId: current.messageId,
      },
    );
    expect(exact.selectedTranscript.map(({ messageId }) => messageId)).toEqual([
      current.messageId,
    ]);
    expect(exact.currentSource).toMatchObject({
      continuityEpoch: 2,
      triggerOrdinal: 1,
    });
    await expect(
      connection.database.execute(sql`
        update private_thread_context_authorities
        set correction_version = correction_version + 1
        where fixture_namespace = ${isolatedNamespace}
          and owner_user_id = ${principal.id}
          and thread_id = ${initial.id}
      `),
    ).rejects.toMatchObject({
      cause: {
        message: expect.stringContaining(
          "unsupported private context authority transition",
        ),
      },
    });
    await expect(
      connection.database.execute(sql`
        delete from private_context_segments
        where fixture_namespace = ${isolatedNamespace}
          and owner_user_id = ${principal.id}
          and thread_id = ${initial.id}
      `),
    ).rejects.toMatchObject({
      cause: {
        message: expect.stringContaining(
          "private context segments are immutable",
        ),
      },
    });
    expect(modelAdapterFactory).not.toHaveBeenCalled();
  });

  it("[EMO-CTX-PRI-053][054][056][057][060] resets exact continuity without deleting transcript or separate context", async () => {
    const modelAdapterFactory = vi.fn<() => ModelAdapter>();
    const {
      fixtureNamespace: isolatedNamespace,
      principal,
      partner,
      privateService,
    } = await createLifecycleHarness("reset-continuity", modelAdapterFactory);
    const personalContextService = createPersonalContextService({
      database: connection.database,
      fixtureNamespace: isolatedNamespace,
      now: () => new Date("2026-08-04T19:00:00.000Z"),
    });
    await personalContextService.create(principal.id, {
      kind: "response_length",
      value: "concise",
      idempotencyKey: "a7-personal-context-before-reset",
    });
    const personalContextBefore = await personalContextService.list(
      principal.id,
    );
    const initial = await privateService.getOrCreateDailyThread(principal.id);
    const previous = await privateService.appendHumanMessage(
      principal.id,
      initial.id,
      {
        text: "This fictional message remains visible after Reset Continuity.",
        clientMessageId: `a7-before-reset-${randomUUID()}`,
        expectedThreadVersion: initial.version,
      },
    );
    const resetInput = {
      effectPreviewVersion: privateResetContinuityPreviewVersion,
      expectedThreadVersion: previous.thread.version,
      expectedContinuityEpoch: previous.thread.continuityEpoch,
      expectedEligibilityEpoch: previous.thread.eligibilityEpoch,
    };
    const nextSegment = await connection.database.execute<{ id: string }>(sql`
      select private_context_segment_id_v1(
        ${isolatedNamespace},
        ${initial.id}::uuid,
        ${previous.thread.continuityEpoch + 1}::bigint
      ) as id
    `);
    await expect(
      connection.database.insert(privateContextSegments).values({
        id: nextSegment.rows[0]!.id,
        threadId: initial.id,
        ownerUserId: principal.id,
        segmentOrdinal: previous.thread.continuityEpoch + 1,
        provenance: "new_write",
        createdAt: new Date("2100-08-04T20:00:00.000Z"),
        fixtureNamespace: isolatedNamespace,
      }),
    ).rejects.toMatchObject({
      cause: {
        message: expect.stringContaining(
          "unsupported private context segment insertion",
        ),
      },
    });
    await expect(
      privateService.resetContinuity(
        principal.id,
        initial.id,
        { ...resetInput, expectedContinuityEpoch: 99 },
        "a7-stale-reset-denied",
      ),
    ).rejects.toMatchObject({ code: "stale_version" });
    await expect(
      privateService.resetContinuity(
        partner.id,
        initial.id,
        resetInput,
        "a7-cross-owner-reset-denied",
      ),
    ).rejects.toMatchObject({ code: "not_found" });

    const reset = await privateService.resetContinuity(
      principal.id,
      initial.id,
      resetInput,
      "a7-reset-exact-thread",
    );
    const replayed = await privateService.resetContinuity(
      principal.id,
      initial.id,
      resetInput,
      "a7-reset-exact-thread",
    );
    const [authority] = await connection.database
      .select()
      .from(privateThreadContextAuthorities)
      .where(
        and(
          eq(
            privateThreadContextAuthorities.fixtureNamespace,
            isolatedNamespace,
          ),
          eq(privateThreadContextAuthorities.ownerUserId, principal.id),
          eq(privateThreadContextAuthorities.threadId, initial.id),
        ),
      );
    const segments = await connection.database
      .select()
      .from(privateContextSegments)
      .where(
        and(
          eq(privateContextSegments.fixtureNamespace, isolatedNamespace),
          eq(privateContextSegments.ownerUserId, principal.id),
          eq(privateContextSegments.threadId, initial.id),
        ),
      );
    const receipts = await connection.database
      .select()
      .from(operationReceipts)
      .where(
        and(
          eq(operationReceipts.fixtureNamespace, isolatedNamespace),
          eq(operationReceipts.actorUserId, principal.id),
          eq(operationReceipts.commandType, "private_thread.reset_continuity"),
        ),
      );

    expect(reset.thread).toMatchObject({
      id: initial.id,
      status: "active",
      version: previous.thread.version + 1,
      continuityEpoch: previous.thread.continuityEpoch + 1,
      eligibilityEpoch: previous.thread.eligibilityEpoch + 1,
      lifecycleCapabilities: {
        canStartNewConversation: true,
        canArchive: true,
        canReopen: false,
        canResetContinuity: true,
      },
    });
    expect(reset.thread.messages.map(({ id }) => id)).toContain(
      previous.messageId,
    );
    expect(replayed.receipt).toMatchObject({
      operationId: reset.receipt.operationId,
      idempotencyStatus: "replayed",
    });
    await expect(
      privateService.resetContinuity(
        principal.id,
        initial.id,
        {
          ...resetInput,
          expectedEligibilityEpoch: resetInput.expectedEligibilityEpoch + 1,
        },
        "a7-reset-exact-thread",
      ),
    ).rejects.toMatchObject({ code: "duplicate_mismatch" });
    expect(authority).toMatchObject({
      continuityEpoch: previous.thread.continuityEpoch + 1,
      eligibilityEpoch: previous.thread.eligibilityEpoch + 1,
      lastTriggerOrdinal: 0,
      currentContextSegmentId: segments.find(
        ({ segmentOrdinal }) =>
          segmentOrdinal === previous.thread.continuityEpoch + 1,
      )?.id,
    });
    expect(segments.map(({ segmentOrdinal }) => segmentOrdinal).sort()).toEqual(
      [1, 2],
    );
    expect(receipts).toHaveLength(1);
    expect(await personalContextService.list(principal.id)).toEqual(
      personalContextBefore,
    );
    await expect(
      readPrivateConversationExactSourceSelectionUsing(connection.database, {
        fixtureNamespace: isolatedNamespace,
        ownerUserId: principal.id,
        threadId: initial.id,
        currentMessageId: previous.messageId,
      }),
    ).rejects.toMatchObject({ code: "forbidden" });

    const current = await privateService.appendHumanMessage(
      principal.id,
      initial.id,
      {
        text: "This fictional message starts the post-reset continuity epoch.",
        clientMessageId: `a7-after-reset-${randomUUID()}`,
        expectedThreadVersion: reset.thread.version,
      },
    );
    const exact = await readPrivateConversationExactSourceSelectionUsing(
      connection.database,
      {
        fixtureNamespace: isolatedNamespace,
        ownerUserId: principal.id,
        threadId: initial.id,
        currentMessageId: current.messageId,
      },
    );
    expect(exact.selectedTranscript.map(({ messageId }) => messageId)).toEqual([
      current.messageId,
    ]);
    expect(exact.currentSource).toMatchObject({
      continuityEpoch: previous.thread.continuityEpoch + 1,
      triggerOrdinal: 1,
    });
    const archived = await privateService.archiveConversation(
      principal.id,
      initial.id,
      {
        expectedThreadVersion: current.thread.version,
        expectedEligibilityEpoch: current.thread.eligibilityEpoch,
      },
      "a7-archive-after-reset",
    );
    await expect(
      privateService.resetContinuity(
        principal.id,
        initial.id,
        {
          effectPreviewVersion: privateResetContinuityPreviewVersion,
          expectedThreadVersion: archived.thread.version,
          expectedContinuityEpoch: archived.thread.continuityEpoch,
          expectedEligibilityEpoch: archived.thread.eligibilityEpoch,
        },
        "a7-archived-reset-denied",
      ),
    ).rejects.toMatchObject({ code: "stale_version" });
    expect(modelAdapterFactory).not.toHaveBeenCalled();
  });

  it("[EMO-CTX-PRI-058][060] serializes concurrent resets without an orphan receipt or segment", async () => {
    const {
      fixtureNamespace: isolatedNamespace,
      principal,
      privateService,
    } = await createLifecycleHarness("reset-race");
    const thread = await privateService.getOrCreateDailyThread(principal.id);
    const input = {
      effectPreviewVersion: privateResetContinuityPreviewVersion,
      expectedThreadVersion: thread.version,
      expectedContinuityEpoch: thread.continuityEpoch,
      expectedEligibilityEpoch: thread.eligibilityEpoch,
    };
    const results = await Promise.allSettled([
      privateService.resetContinuity(
        principal.id,
        thread.id,
        input,
        "a7-race-reset-first",
      ),
      privateService.resetContinuity(
        principal.id,
        thread.id,
        input,
        "a7-race-reset-second",
      ),
    ]);
    expect(results.filter(({ status }) => status === "fulfilled")).toHaveLength(
      1,
    );
    expect(results.filter(({ status }) => status === "rejected")).toHaveLength(
      1,
    );
    const [authority] = await connection.database
      .select()
      .from(privateThreadContextAuthorities)
      .where(
        and(
          eq(
            privateThreadContextAuthorities.fixtureNamespace,
            isolatedNamespace,
          ),
          eq(privateThreadContextAuthorities.ownerUserId, principal.id),
          eq(privateThreadContextAuthorities.threadId, thread.id),
        ),
      );
    const [segmentCount] = await connection.database
      .select({ value: count() })
      .from(privateContextSegments)
      .where(
        and(
          eq(privateContextSegments.fixtureNamespace, isolatedNamespace),
          eq(privateContextSegments.ownerUserId, principal.id),
          eq(privateContextSegments.threadId, thread.id),
        ),
      );
    const [receiptCount] = await connection.database
      .select({ value: count() })
      .from(operationReceipts)
      .where(
        and(
          eq(operationReceipts.fixtureNamespace, isolatedNamespace),
          eq(operationReceipts.actorUserId, principal.id),
          eq(operationReceipts.commandType, "private_thread.reset_continuity"),
        ),
      );
    expect(authority).toMatchObject({
      continuityEpoch: 2,
      eligibilityEpoch: 2,
    });
    expect(Number(segmentCount?.value)).toBe(2);
    expect(Number(receiptCount?.value)).toBe(1);
  });

  it("[EMO-CTX-PRI-058] serializes Reset against append, Archive, and New Conversation", async () => {
    const resetInputFor = (
      thread: Awaited<
        ReturnType<
          ReturnType<
            typeof createPrivateConversationService
          >["getOrCreateDailyThread"]
        >
      >,
    ) => ({
      effectPreviewVersion: privateResetContinuityPreviewVersion,
      expectedThreadVersion: thread.version,
      expectedContinuityEpoch: thread.continuityEpoch,
      expectedEligibilityEpoch: thread.eligibilityEpoch,
    });

    const appendHarness = await createLifecycleHarness("reset-vs-append");
    const appendThread =
      await appendHarness.privateService.getOrCreateDailyThread(
        appendHarness.principal.id,
      );
    const appendResults = await Promise.allSettled([
      appendHarness.privateService.resetContinuity(
        appendHarness.principal.id,
        appendThread.id,
        resetInputFor(appendThread),
        "a7-race-reset-vs-append",
      ),
      appendHarness.privateService.appendHumanMessage(
        appendHarness.principal.id,
        appendThread.id,
        {
          text: "Fictional concurrent append during Reset Continuity.",
          clientMessageId: `a7-race-append-${randomUUID()}`,
          expectedThreadVersion: appendThread.version,
        },
      ),
    ]);
    expect(
      appendResults.filter(({ status }) => status === "fulfilled"),
    ).toHaveLength(1);
    const appendCurrent = await appendHarness.privateService.getThread(
      appendHarness.principal.id,
      appendThread.id,
    );
    expect(
      appendCurrent.continuityEpoch === 2
        ? appendCurrent.messages.length === 0
        : appendCurrent.continuityEpoch === 1 &&
            appendCurrent.messages.length === 1,
    ).toBe(true);

    const archiveHarness = await createLifecycleHarness("reset-vs-archive");
    const archiveThread =
      await archiveHarness.privateService.getOrCreateDailyThread(
        archiveHarness.principal.id,
      );
    const archiveResults = await Promise.allSettled([
      archiveHarness.privateService.resetContinuity(
        archiveHarness.principal.id,
        archiveThread.id,
        resetInputFor(archiveThread),
        "a7-race-reset-vs-archive",
      ),
      archiveHarness.privateService.archiveConversation(
        archiveHarness.principal.id,
        archiveThread.id,
        {
          expectedThreadVersion: archiveThread.version,
          expectedEligibilityEpoch: archiveThread.eligibilityEpoch,
        },
        "a7-race-archive-vs-reset",
      ),
    ]);
    expect(
      archiveResults.filter(({ status }) => status === "fulfilled"),
    ).toHaveLength(1);
    const archiveCurrent = await archiveHarness.privateService.getThread(
      archiveHarness.principal.id,
      archiveThread.id,
    );
    expect(
      (archiveCurrent.status === "active" &&
        archiveCurrent.continuityEpoch === 2) ||
        (archiveCurrent.status === "archived" &&
          archiveCurrent.continuityEpoch === 1),
    ).toBe(true);

    const newConversationHarness = await createLifecycleHarness("reset-vs-new");
    const original =
      await newConversationHarness.privateService.getOrCreateDailyThread(
        newConversationHarness.principal.id,
      );
    const newConversationResults = await Promise.allSettled([
      newConversationHarness.privateService.resetContinuity(
        newConversationHarness.principal.id,
        original.id,
        resetInputFor(original),
        "a7-race-reset-vs-new",
      ),
      newConversationHarness.privateService.startNewConversation(
        newConversationHarness.principal.id,
        {
          expectedActiveThreadId: original.id,
          expectedActiveThreadVersion: original.version,
        },
        "a7-race-new-vs-reset",
      ),
    ]);
    expect(
      newConversationResults.filter(({ status }) => status === "fulfilled"),
    ).toHaveLength(1);
    const originalCurrent =
      await newConversationHarness.privateService.getThread(
        newConversationHarness.principal.id,
        original.id,
      );
    expect(
      (originalCurrent.status === "active" &&
        originalCurrent.continuityEpoch === 2) ||
        (originalCurrent.status === "archived" &&
          originalCurrent.continuityEpoch === 1),
    ).toBe(true);
  });

  it("[EMO-CTX-PRI-055] withholds an in-flight result when Reset advances exact authority", async () => {
    const delegate = createFakeModelAdapter({ fixture: "success" });
    let releaseInvocation: (() => void) | undefined;
    let signalInvocationStarted: (() => void) | undefined;
    const invocationStarted = new Promise<void>((resolve) => {
      signalInvocationStarted = resolve;
    });
    const invocationRelease = new Promise<void>((resolve) => {
      releaseInvocation = resolve;
    });
    const adapter: ModelAdapter = {
      invoke: async (request, abortSignal, invocationOptions) => {
        signalInvocationStarted?.();
        await invocationRelease;
        return delegate.invoke(request, abortSignal, invocationOptions);
      },
    };
    const { principal, privateService } = await createLifecycleHarness(
      "reset-fence",
      () => adapter,
    );
    const thread = await privateService.getOrCreateDailyThread(principal.id);
    const human = await privateService.appendHumanMessage(
      principal.id,
      thread.id,
      {
        text: "Withhold this fictional response after Reset Continuity.",
        clientMessageId: `a7-in-flight-${randomUUID()}`,
        expectedThreadVersion: thread.version,
      },
    );
    const running = privateService.runPrivateConversation(
      principal.id,
      thread.id,
      human.messageId,
    );
    await invocationStarted;
    const reset = await privateService.resetContinuity(
      principal.id,
      thread.id,
      {
        effectPreviewVersion: privateResetContinuityPreviewVersion,
        expectedThreadVersion: human.thread.version,
        expectedContinuityEpoch: human.thread.continuityEpoch,
        expectedEligibilityEpoch: human.thread.eligibilityEpoch,
      },
      "a7-in-flight-reset",
    );
    releaseInvocation?.();
    const completed = await running;

    expect(reset.thread.continuityEpoch).toBe(human.thread.continuityEpoch + 1);
    expect(completed.latestRun).toMatchObject({
      status: "withheld",
      failureKind: "authority_changed",
    });
    expect(
      completed.messages.some(({ authorType }) => authorType === "private_ai"),
    ).toBe(false);
  });

  it("[EMO-CTX-PRI-048] rolls back the losing concurrent reopen and preserves one active thread", async () => {
    const {
      fixtureNamespace: isolatedNamespace,
      principal,
      privateService,
    } = await createLifecycleHarness("reopen-race");
    const first = await privateService.getOrCreateDailyThread(principal.id);
    const second = (
      await privateService.startNewConversation(
        principal.id,
        {
          expectedActiveThreadId: first.id,
          expectedActiveThreadVersion: first.version,
        },
        "a6-race-create-second",
      )
    ).thread;
    const archivedSecond = (
      await privateService.archiveConversation(
        principal.id,
        second.id,
        {
          expectedThreadVersion: second.version,
          expectedEligibilityEpoch: second.eligibilityEpoch,
        },
        "a6-race-archive-second",
      )
    ).thread;
    const archivedFirst = await privateService.getThreadPage(
      principal.id,
      first.id,
    );

    const results = await Promise.allSettled([
      privateService.reopenConversation(
        principal.id,
        archivedFirst.id,
        {
          expectedThreadVersion: archivedFirst.version,
          expectedEligibilityEpoch: archivedFirst.eligibilityEpoch,
        },
        "a6-race-reopen-first",
      ),
      privateService.reopenConversation(
        principal.id,
        archivedSecond.id,
        {
          expectedThreadVersion: archivedSecond.version,
          expectedEligibilityEpoch: archivedSecond.eligibilityEpoch,
        },
        "a6-race-reopen-second",
      ),
    ]);
    expect(results.filter(({ status }) => status === "fulfilled")).toHaveLength(
      1,
    );
    expect(results.filter(({ status }) => status === "rejected")).toHaveLength(
      1,
    );
    const [activeCount] = await connection.database
      .select({ value: count() })
      .from(privateThreads)
      .where(
        and(
          eq(privateThreads.fixtureNamespace, isolatedNamespace),
          eq(privateThreads.ownerUserId, principal.id),
          eq(privateThreads.status, "active"),
        ),
      );
    const [segmentCount] = await connection.database
      .select({ value: count() })
      .from(privateContextSegments)
      .where(
        and(
          eq(privateContextSegments.fixtureNamespace, isolatedNamespace),
          eq(privateContextSegments.ownerUserId, principal.id),
        ),
      );
    expect(Number(activeCount?.value)).toBe(1);
    expect(Number(segmentCount?.value)).toBe(3);
  });

  it("[EMO-CTX-PRI-046] withholds an in-flight result when exact Archive advances eligibility", async () => {
    const delegate = createFakeModelAdapter({ fixture: "success" });
    let releaseInvocation: (() => void) | undefined;
    let signalInvocationStarted: (() => void) | undefined;
    const invocationStarted = new Promise<void>((resolve) => {
      signalInvocationStarted = resolve;
    });
    const invocationRelease = new Promise<void>((resolve) => {
      releaseInvocation = resolve;
    });
    const adapter: ModelAdapter = {
      invoke: async (request, abortSignal, invocationOptions) => {
        signalInvocationStarted?.();
        await invocationRelease;
        return delegate.invoke(request, abortSignal, invocationOptions);
      },
    };
    const { principal, privateService } = await createLifecycleHarness(
      "archive-fence",
      () => adapter,
    );
    const thread = await privateService.getOrCreateDailyThread(principal.id);
    const human = await privateService.appendHumanMessage(
      principal.id,
      thread.id,
      {
        text: "Withhold this fictional response after exact Archive.",
        clientMessageId: `a6-in-flight-${randomUUID()}`,
        expectedThreadVersion: thread.version,
      },
    );
    const running = privateService.runPrivateConversation(
      principal.id,
      thread.id,
      human.messageId,
    );
    await invocationStarted;
    const archived = await privateService.archiveConversation(
      principal.id,
      thread.id,
      {
        expectedThreadVersion: human.thread.version,
        expectedEligibilityEpoch: human.thread.eligibilityEpoch,
      },
      "a6-in-flight-archive",
    );
    releaseInvocation?.();
    const completed = await running;

    expect(archived.thread.status).toBe("archived");
    expect(completed.latestRun).toMatchObject({
      status: "withheld",
      failureKind: "context_revoked",
    });
    expect(
      completed.messages.some(({ authorType }) => authorType === "private_ai"),
    ).toBe(false);
  });

  it("[EMO-CTX-PRI-021][EMO-CTX-PRI-022][EMO-CTX-PRI-025] atomically archives one thread and replays one empty successor", async () => {
    const modelAdapterFactory = vi.fn<() => ModelAdapter>();
    const {
      fixtureNamespace: isolatedNamespace,
      principal,
      partner,
      privateService,
    } = await createLifecycleHarness("atomic-replay", modelAdapterFactory);
    const original = await privateService.getOrCreateDailyThread(principal.id);
    const human = await privateService.appendHumanMessage(
      principal.id,
      original.id,
      {
        text: "Keep this fictional text only in the archived transcript.",
        clientMessageId: `a3-atomic-${randomUUID()}`,
        expectedThreadVersion: original.version,
      },
    );
    const input = {
      expectedActiveThreadId: original.id,
      expectedActiveThreadVersion: human.thread.version,
    };

    const created = await privateService.startNewConversation(
      principal.id,
      input,
      "a3-new-conversation-atomic",
    );
    const replayed = await privateService.startNewConversation(
      principal.id,
      input,
      "a3-new-conversation-atomic",
    );
    const archived = await privateService.getThread(principal.id, original.id);
    const [authority] = await connection.database
      .select()
      .from(privateThreadContextAuthorities)
      .where(
        and(
          eq(
            privateThreadContextAuthorities.fixtureNamespace,
            isolatedNamespace,
          ),
          eq(privateThreadContextAuthorities.ownerUserId, principal.id),
          eq(privateThreadContextAuthorities.threadId, created.thread.id),
        ),
      );
    const receipts = await connection.database
      .select()
      .from(operationReceipts)
      .where(
        and(
          eq(operationReceipts.fixtureNamespace, isolatedNamespace),
          eq(operationReceipts.actorUserId, principal.id),
          eq(operationReceipts.commandType, "private_thread.new_conversation"),
        ),
      );

    expect(archived).toMatchObject({
      id: original.id,
      status: "archived",
      version: human.thread.version + 1,
      lifecycleCapabilities: { canStartNewConversation: false },
    });
    expect(archived.messages.map((message) => message.id)).toEqual([
      human.messageId,
    ]);
    expect(created.thread).toMatchObject({
      status: "active",
      version: 1,
      lifecycleCapabilities: { canStartNewConversation: true },
      messages: [],
      latestRun: null,
    });
    expect(created.thread.id).not.toBe(original.id);
    expect(authority).toMatchObject({
      ownerUserId: principal.id,
      threadId: created.thread.id,
      continuityEpoch: 1,
      eligibilityEpoch: 1,
      lastTriggerOrdinal: 0,
      provenance: "new_write",
    });
    expect(replayed.thread.id).toBe(created.thread.id);
    expect(replayed.receipt).toMatchObject({
      operationId: created.receipt.operationId,
      idempotencyStatus: "replayed",
    });
    expect(receipts).toHaveLength(1);
    expect((await privateService.getDailyThread(principal.id))?.id).toBe(
      created.thread.id,
    );
    await expect(
      privateService.startNewConversation(
        partner.id,
        input,
        "a3-partner-denied-command",
      ),
    ).rejects.toMatchObject({ code: "not_found" });
    expect(modelAdapterFactory).not.toHaveBeenCalled();
  });

  it("[EMO-CTX-PRI-022][EMO-CTX-PRI-023] rejects mismatched replay and serializes concurrent successors", async () => {
    const {
      fixtureNamespace: isolatedNamespace,
      principal,
      privateService,
    } = await createLifecycleHarness("race-mismatch");
    const original = await privateService.getOrCreateDailyThread(principal.id);
    const input = {
      expectedActiveThreadId: original.id,
      expectedActiveThreadVersion: original.version,
    };
    const sameKeyResults = await Promise.all([
      privateService.startNewConversation(
        principal.id,
        input,
        "a3-concurrent-shared-key",
      ),
      privateService.startNewConversation(
        principal.id,
        input,
        "a3-concurrent-shared-key",
      ),
    ]);

    expect(new Set(sameKeyResults.map((result) => result.thread.id)).size).toBe(
      1,
    );
    expect(
      sameKeyResults.map((result) => result.receipt.idempotencyStatus).sort(),
    ).toEqual(["created", "replayed"]);
    await expect(
      privateService.startNewConversation(
        principal.id,
        {
          ...input,
          expectedActiveThreadVersion: input.expectedActiveThreadVersion + 1,
        },
        "a3-concurrent-shared-key",
      ),
    ).rejects.toMatchObject({ code: "duplicate_mismatch" });
    await expect(
      privateService.startNewConversation(
        principal.id,
        input,
        "a3-distinct-stale-key",
      ),
    ).rejects.toMatchObject({ code: "stale_version" });

    const [activeCount] = await connection.database
      .select({ value: count() })
      .from(privateThreads)
      .where(
        and(
          eq(privateThreads.fixtureNamespace, isolatedNamespace),
          eq(privateThreads.ownerUserId, principal.id),
          eq(privateThreads.status, "active"),
        ),
      );
    expect(Number(activeCount?.value)).toBe(1);
  });

  it("[EMO-CTX-PRI-024] rejects archived writes and withholds an in-flight old-thread result", async () => {
    const delegate = createFakeModelAdapter({ fixture: "success" });
    let releaseInvocation: (() => void) | undefined;
    let signalInvocationStarted: (() => void) | undefined;
    const invocationStarted = new Promise<void>((resolve) => {
      signalInvocationStarted = resolve;
    });
    const invocationRelease = new Promise<void>((resolve) => {
      releaseInvocation = resolve;
    });
    const adapter: ModelAdapter = {
      invoke: async (request, abortSignal, invocationOptions) => {
        signalInvocationStarted?.();
        await invocationRelease;
        return delegate.invoke(request, abortSignal, invocationOptions);
      },
    };
    const { principal, privateService } = await createLifecycleHarness(
      "in-flight-archive",
      () => adapter,
    );
    const original = await privateService.getOrCreateDailyThread(principal.id);
    const human = await privateService.appendHumanMessage(
      principal.id,
      original.id,
      {
        text: "Withhold the old reply when I start a new conversation.",
        clientMessageId: `a3-in-flight-${randomUUID()}`,
        expectedThreadVersion: original.version,
      },
    );
    const running = privateService.runPrivateConversation(
      principal.id,
      original.id,
      human.messageId,
    );
    await invocationStarted;
    const successor = await privateService.startNewConversation(
      principal.id,
      {
        expectedActiveThreadId: original.id,
        expectedActiveThreadVersion: human.thread.version,
      },
      "a3-in-flight-new-conversation",
    );
    releaseInvocation?.();
    const completed = await running;

    expect(completed.latestRun).toMatchObject({
      status: "withheld",
      failureKind: "context_revoked",
    });
    expect(
      completed.messages.some((message) => message.authorType === "private_ai"),
    ).toBe(false);
    expect(successor.thread.messages).toEqual([]);
    await expect(
      privateService.appendHumanMessage(principal.id, original.id, {
        text: "This archived thread must reject new writes.",
        clientMessageId: `a3-archived-write-${randomUUID()}`,
        expectedThreadVersion: human.thread.version + 1,
      }),
    ).rejects.toMatchObject({ code: "not_found" });
    await expect(
      privateService.runPrivateConversation(
        principal.id,
        original.id,
        human.messageId,
        "success",
        "a3-archived-run-denied",
      ),
    ).rejects.toMatchObject({ code: "forbidden" });
  });

  it("[EMO-PRI-CHAT-008][NFR-REL-001] persists one recoverable conversation operation with the human message", async () => {
    const { principal, privateService } =
      await createIsolatedConversationHarness("durable-operation");
    const thread = await privateService.getOrCreateDailyThread(principal.id);
    const human = await privateService.appendHumanMessage(
      principal.id,
      thread.id,
      {
        text: "Keep this request recoverable if the browser disconnects.",
        clientMessageId: "private-durable-operation-001",
        expectedThreadVersion: thread.version,
      },
    );
    const [pending] = await connection.database
      .select()
      .from(privateModelRuns)
      .where(
        and(
          eq(privateModelRuns.ownerUserId, principal.id),
          eq(privateModelRuns.sourceMessageId, human.messageId),
          eq(privateModelRuns.taskId, "AI-PRI-CONVERSE-001"),
        ),
      );

    expect(pending).toMatchObject({
      status: "withheld",
      failureKind: "pending_execution",
      inputManifestHash: null,
      startedAt: null,
      completedAt: null,
    });
    expect(human.thread.latestRun).toMatchObject({
      id: pending!.id,
      sourceMessageId: human.messageId,
      retryable: true,
    });

    const completed = await privateService.runPrivateConversation(
      principal.id,
      thread.id,
      human.messageId,
    );
    expect(completed.runId).toBe(pending!.id);
    expect(completed.latestRun?.status).toBe("validated");
  });

  it("[EMO-CTX-MODEL-INPUT-009][FR-PRI-001] preserves the human message while enforced vNext blocks all model exposure", async () => {
    const modelAdapterFactory = vi.fn<() => ModelAdapter>();
    const privateConversationModelInputAuthorityReader = vi.fn(
      readPrivateConversationModelInputAuthorityUsing,
    );
    const observe = vi.fn();
    const { principal, privateService } =
      await createIsolatedConversationHarness(
        "vnext-enforced-durability",
        undefined,
        modelAdapterFactory,
        createModelInputVNextExecutionAdmission("enforced"),
        {
          privateConversationModelInputAuthorityReader,
          privateConversationShadowObserver: { observe },
        },
      );
    const thread = await privateService.getOrCreateDailyThread(principal.id);
    const human = await privateService.appendHumanMessage(
      principal.id,
      thread.id,
      {
        text: "Keep my message even while the new input path is unavailable.",
        clientMessageId: "vnext-enforced-durable-001",
        expectedThreadVersion: thread.version,
      },
    );

    const withheld = await privateService.runPrivateConversation(
      principal.id,
      thread.id,
      human.messageId,
    );
    const persistedMessages = await connection.database
      .select()
      .from(privateMessages)
      .where(eq(privateMessages.threadId, thread.id));
    const receipts = await connection.database
      .select()
      .from(modelExecutionReceipts)
      .where(eq(modelExecutionReceipts.operationId, withheld.runId));

    expect(persistedMessages).toHaveLength(1);
    expect(persistedMessages[0]).toMatchObject({
      id: human.messageId,
      authorType: "human",
      status: "committed",
    });
    expect(withheld.latestRun).toMatchObject({
      status: "withheld",
      failureKind: "model_input_vnext_enforced_unsupported",
      retryable: false,
    });
    expect(modelAdapterFactory).not.toHaveBeenCalled();
    expect(privateConversationModelInputAuthorityReader).not.toHaveBeenCalled();
    expect(observe).not.toHaveBeenCalled();
    expect(receipts).toHaveLength(0);
  });

  it("[EMO-CTX-MODEL-INPUT-011][EMO-CTX-MODEL-INPUT-013] uses one authority snapshot and one legacy dispatch in shadow mode", async () => {
    const adapter = createFakeModelAdapter({ fixture: "success" });
    const invoke = vi.spyOn(adapter, "invoke");
    const privateConversationExactSourceReader = vi.fn(
      readPrivateConversationExactSourceSelectionUsing,
    );
    const privateConversationModelInputAuthorityReader = vi.fn(
      readPrivateConversationModelInputAuthorityUsing,
    );
    const sink = vi.fn();
    const observer = createPrivateConversationShadowComparisonObserver({
      maxRetainedIdentities: 16,
      sink,
    });
    const observe = vi.spyOn(observer, "observe");
    const { principal, privateService } =
      await createIsolatedConversationHarness(
        "vnext-shadow-single-dispatch",
        undefined,
        () => adapter,
        createModelInputVNextExecutionAdmission("shadow"),
        {
          privateConversationExactSourceReader,
          privateConversationModelInputAuthorityReader,
          privateConversationShadowObserver: observer,
        },
      );
    const thread = await privateService.getOrCreateDailyThread(principal.id);
    const human = await privateService.appendHumanMessage(
      principal.id,
      thread.id,
      {
        text: "Use one fictional shadow comparison without a second request.",
        clientMessageId: `vnext-shadow-${randomUUID()}`,
        expectedThreadVersion: thread.version,
      },
    );

    const completed = await privateService.runPrivateConversation(
      principal.id,
      thread.id,
      human.messageId,
    );

    expect(completed.latestRun?.status).toBe("validated");
    expect(privateConversationExactSourceReader).toHaveBeenCalledTimes(1);
    expect(privateConversationModelInputAuthorityReader).toHaveBeenCalledTimes(
      1,
    );
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(observe).toHaveBeenCalledTimes(1);
    expect(sink).toHaveBeenCalledTimes(1);
    expect(sink.mock.calls[0]?.[0]).toMatchObject({
      taskId: "AI-PRI-CONVERSE-001",
      inputProfileId: "private_conversation_v3",
      comparisonClass: "equivalent",
      legacySelectedCount: 1,
      shadowSelectedCount: 1,
      shadowOmittedCount: 0,
    });
    expect(invoke.mock.calls[0]?.[0]).toMatchObject({
      taskId: "AI-PRI-CONVERSE-001",
      operationId: completed.runId,
      sourceManifest: [
        expect.objectContaining({
          sourceId: `private_message:${human.messageId}:v1`,
        }),
      ],
    });

    const replay = await privateService.runPrivateConversation(
      principal.id,
      thread.id,
      human.messageId,
    );
    expect(replay.idempotencyStatus).toBe("replayed");
    expect(privateConversationModelInputAuthorityReader).toHaveBeenCalledTimes(
      1,
    );
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(observe).toHaveBeenCalledTimes(1);
  });

  it("[EMO-CTX-MODEL-INPUT-013] applies exact-source authority while keeping disabled mode free of B1, compilation, and observer work", async () => {
    const adapter = createFakeModelAdapter({ fixture: "success" });
    const invoke = vi.spyOn(adapter, "invoke");
    const privateConversationExactSourceReader = vi.fn(
      readPrivateConversationExactSourceSelectionUsing,
    );
    const privateConversationModelInputAuthorityReader = vi.fn(
      readPrivateConversationModelInputAuthorityUsing,
    );
    const observe = vi.fn();
    const { principal, privateService } =
      await createIsolatedConversationHarness(
        "vnext-disabled-neutrality",
        undefined,
        () => adapter,
        createModelInputVNextExecutionAdmission("disabled"),
        {
          privateConversationExactSourceReader,
          privateConversationModelInputAuthorityReader,
          privateConversationShadowObserver: { observe },
        },
      );
    const thread = await privateService.getOrCreateDailyThread(principal.id);
    const human = await privateService.appendHumanMessage(
      principal.id,
      thread.id,
      {
        text: "Keep the exact fictional legacy path while disabled.",
        clientMessageId: `vnext-disabled-${randomUUID()}`,
        expectedThreadVersion: thread.version,
      },
    );

    const completed = await privateService.runPrivateConversation(
      principal.id,
      thread.id,
      human.messageId,
    );

    expect(completed.latestRun?.status).toBe("validated");
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(privateConversationExactSourceReader).toHaveBeenCalledTimes(1);
    expect(invoke.mock.calls[0]?.[0]).toMatchObject({
      taskId: "AI-PRI-CONVERSE-001",
      operationId: completed.runId,
      sourceManifest: [
        expect.objectContaining({
          sourceId: `private_message:${human.messageId}:v1`,
        }),
      ],
    });
    expect(privateConversationModelInputAuthorityReader).not.toHaveBeenCalled();
    expect(observe).not.toHaveBeenCalled();
  });

  it("[EMO-CTX-PRI-015][NFR-AI-003] blocks a concurrently advanced thread before adapter reach", async () => {
    const adapter = createFakeModelAdapter({ fixture: "success" });
    const invoke = vi.spyOn(adapter, "invoke");
    const race = {
      privateService: undefined as
        ReturnType<typeof createPrivateConversationService> | undefined,
    };
    let advanced = false;
    const privateConversationExactSourceReauthorizer = vi.fn(
      async (database, fence) => {
        if (!advanced) {
          advanced = true;
          await race.privateService!.appendHumanMessage(
            fence.ownerUserId,
            fence.threadId,
            {
              text: "A concurrent fictional human message advances authority.",
              clientMessageId: `exact-pre-race-${randomUUID()}`,
              expectedThreadVersion: fence.threadVersion,
            },
          );
        }
        return reauthorizePrivateConversationExactSourcesUsing(database, fence);
      },
    );
    const { principal, privateService } =
      await createIsolatedConversationHarness(
        "exact-pre-dispatch-revocation",
        undefined,
        () => adapter,
        createModelInputVNextExecutionAdmission("disabled"),
        { privateConversationExactSourceReauthorizer },
      );
    race.privateService = privateService;
    const thread = await privateService.getOrCreateDailyThread(principal.id);
    const earlier = await privateService.appendHumanMessage(
      principal.id,
      thread.id,
      {
        text: "This fictional source remains part of the sealed request.",
        clientMessageId: `exact-pre-earlier-${randomUUID()}`,
        expectedThreadVersion: thread.version,
      },
    );
    const current = await privateService.appendHumanMessage(
      principal.id,
      thread.id,
      {
        text: "Keep this current human source durable.",
        clientMessageId: `exact-pre-current-${randomUUID()}`,
        expectedThreadVersion: earlier.thread.version,
      },
    );

    const completed = await privateService.runPrivateConversation(
      principal.id,
      thread.id,
      current.messageId,
    );

    expect(invoke).not.toHaveBeenCalled();
    expect(privateConversationExactSourceReauthorizer).toHaveBeenCalledTimes(1);
    expect(completed.latestRun).toMatchObject({
      status: "withheld",
      failureKind: "pending_execution",
      pendingClaimed: false,
      retryable: true,
    });
    expect(completed.latestRun?.sourceMessageId).not.toBe(current.messageId);
    const [originalRun] = await connection.database
      .select({ failureKind: privateModelRuns.failureKind })
      .from(privateModelRuns)
      .where(eq(privateModelRuns.id, completed.runId));
    expect(originalRun?.failureKind).toBe("authority_changed");
    expect(completed.messages).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: current.messageId, authorType: "human" }),
      ]),
    );
    expect(
      completed.messages.some((message) => message.authorType === "private_ai"),
    ).toBe(false);
  });

  it("[EMO-CTX-PRI-016][NFR-AI-004] detects selected-source version and content-hash correction", async () => {
    const {
      fixtureNamespace: isolatedNamespace,
      principal,
      privateService,
    } = await createIsolatedConversationHarness("exact-source-correction");
    const thread = await privateService.getOrCreateDailyThread(principal.id);
    const earlier = await privateService.appendHumanMessage(
      principal.id,
      thread.id,
      {
        text: "This fictional source is sealed at version one.",
        clientMessageId: `exact-post-earlier-${randomUUID()}`,
        expectedThreadVersion: thread.version,
      },
    );
    const current = await privateService.appendHumanMessage(
      principal.id,
      thread.id,
      {
        text: "Seal the exact earlier source with this current turn.",
        clientMessageId: `exact-post-current-${randomUUID()}`,
        expectedThreadVersion: earlier.thread.version,
      },
    );
    const selection = await readPrivateConversationExactSourceSelectionUsing(
      connection.database,
      {
        fixtureNamespace: isolatedNamespace,
        ownerUserId: principal.id,
        threadId: thread.id,
        currentMessageId: current.messageId,
      },
    );
    await connection.database
      .update(privateMessages)
      .set({
        content: "A corrected fictional source after provider dispatch.",
        version: 2,
      })
      .where(eq(privateMessages.id, earlier.messageId));
    await expect(
      reauthorizePrivateConversationExactSourcesUsing(
        connection.database,
        selection.fence,
      ),
    ).resolves.toEqual({ status: "authority_changed" });
  });

  it("[EMO-CTX-PRI-017][NFR-AI-004] durably withholds a reply when a selected source changes after dispatch", async () => {
    const delegate = createFakeModelAdapter({ fixture: "success" });
    let releaseInvocation: (() => void) | undefined;
    let signalInvocationStarted: (() => void) | undefined;
    const invocationStarted = new Promise<void>((resolve) => {
      signalInvocationStarted = resolve;
    });
    const invocationRelease = new Promise<void>((resolve) => {
      releaseInvocation = resolve;
    });
    const adapter: ModelAdapter = {
      invoke: async (request, abortSignal, invocationOptions) => {
        signalInvocationStarted?.();
        await invocationRelease;
        return delegate.invoke(request, abortSignal, invocationOptions);
      },
    };
    const { principal, privateService } =
      await createIsolatedConversationHarness(
        "exact-post-correction",
        undefined,
        () => adapter,
      );
    const thread = await privateService.getOrCreateDailyThread(principal.id);
    const earlier = await privateService.appendHumanMessage(
      principal.id,
      thread.id,
      {
        text: "This fictional source is selected before dispatch.",
        clientMessageId: `exact-race-earlier-${randomUUID()}`,
        expectedThreadVersion: thread.version,
      },
    );
    const current = await privateService.appendHumanMessage(
      principal.id,
      thread.id,
      {
        text: "Withhold any response based on a stale source.",
        clientMessageId: `exact-race-current-${randomUUID()}`,
        expectedThreadVersion: earlier.thread.version,
      },
    );
    const running = privateService.runPrivateConversation(
      principal.id,
      thread.id,
      current.messageId,
    );
    await invocationStarted;
    await connection.database
      .update(privateMessages)
      .set({
        content: "A corrected fictional source after provider dispatch.",
        version: 2,
      })
      .where(eq(privateMessages.id, earlier.messageId));
    releaseInvocation?.();

    const completed = await running;
    const [run] = await connection.database
      .select()
      .from(privateModelRuns)
      .where(eq(privateModelRuns.id, completed.runId));
    const dependencies = await connection.database
      .select()
      .from(privateModelMessageDependencies)
      .where(eq(privateModelMessageDependencies.runId, completed.runId));
    expect(run).toMatchObject({
      status: "withheld",
      failureKind: "authority_changed",
    });
    expect(run?.inputManifestHash).toMatch(/^[a-f0-9]{64}$/);
    expect(dependencies).toHaveLength(0);
    expect(
      completed.messages.some((message) => message.authorType === "private_ai"),
    ).toBe(false);
    expect(completed.messages.map((message) => message.id)).toEqual([
      earlier.messageId,
      current.messageId,
    ]);
  });

  it("[EMO-CTX-MODEL-INPUT-012] reports post-dispatch authority change only as a stale shadow comparison", async () => {
    const delegate = createFakeModelAdapter({ fixture: "success" });
    let releaseInvocation: (() => void) | undefined;
    let signalInvocationStarted: (() => void) | undefined;
    const invocationStarted = new Promise<void>((resolve) => {
      signalInvocationStarted = resolve;
    });
    const invocationRelease = new Promise<void>((resolve) => {
      releaseInvocation = resolve;
    });
    const adapter: ModelAdapter = {
      invoke: async (request, abortSignal, invocationOptions) => {
        signalInvocationStarted?.();
        await invocationRelease;
        return delegate.invoke(request, abortSignal, invocationOptions);
      },
    };
    const sink = vi.fn();
    const observer = createPrivateConversationShadowComparisonObserver({
      maxRetainedIdentities: 16,
      sink,
    });
    const { principal, privateService } =
      await createIsolatedConversationHarness(
        "vnext-shadow-stale",
        undefined,
        () => adapter,
        createModelInputVNextExecutionAdmission("shadow"),
        { privateConversationShadowObserver: observer },
      );
    const thread = await privateService.getOrCreateDailyThread(principal.id);
    const human = await privateService.appendHumanMessage(
      principal.id,
      thread.id,
      {
        text: "Make this fictional operation stale after dispatch.",
        clientMessageId: `vnext-stale-source-${randomUUID()}`,
        expectedThreadVersion: thread.version,
      },
    );
    const running = privateService.runPrivateConversation(
      principal.id,
      thread.id,
      human.messageId,
    );
    await invocationStarted;
    await privateService.appendHumanMessage(principal.id, thread.id, {
      text: "A later fictional message advances thread authority.",
      clientMessageId: `vnext-stale-later-${randomUUID()}`,
      expectedThreadVersion: human.thread.version,
    });
    releaseInvocation?.();
    const completed = await running;
    const [run] = await connection.database
      .select()
      .from(privateModelRuns)
      .where(eq(privateModelRuns.id, completed.runId));

    expect(run).toMatchObject({
      status: "withheld",
      failureKind: "authority_changed",
    });
    expect(sink).toHaveBeenCalledTimes(1);
    expect(sink.mock.calls[0]?.[0]).toMatchObject({
      comparisonClass: "not_compared_stale_operation",
      reasonClasses: ["stale_operation"],
      shadowSelectedCount: 0,
      shadowOmittedCount: 0,
    });
  });

  it("[EMO-CTX-MODEL-INPUT-012] isolates optional-lane and shadow-read failure from legacy dispatch", async () => {
    const adapter = createFakeModelAdapter({ fixture: "success" });
    const invoke = vi.spyOn(adapter, "invoke");
    const sink = vi.fn();
    const observer = createPrivateConversationShadowComparisonObserver({
      maxRetainedIdentities: 16,
      sink,
    });
    const privateConversationModelInputAuthorityReader = vi.fn(async () => {
      throw new Error("Fictional authority read failure.");
    });
    const { principal, privateService } =
      await createIsolatedConversationHarness(
        "vnext-shadow-failure-isolation",
        undefined,
        () => adapter,
        createModelInputVNextExecutionAdmission("shadow"),
        {
          privateConversationModelInputAuthorityReader,
          privateConversationShadowObserver: observer,
          personalContextCompiler: async () => {
            throw new Error("Fictional Personal Context failure.");
          },
          privateMemoryCompiler: async () => {
            throw new Error("Fictional Memory failure.");
          },
        },
      );
    const thread = await privateService.getOrCreateDailyThread(principal.id);
    const human = await privateService.appendHumanMessage(
      principal.id,
      thread.id,
      {
        text: "Continue the fictional legacy reply through shadow failures.",
        clientMessageId: `vnext-shadow-failure-${randomUUID()}`,
        expectedThreadVersion: thread.version,
      },
    );

    const completed = await privateService.runPrivateConversation(
      principal.id,
      thread.id,
      human.messageId,
    );

    expect(completed.latestRun?.status).toBe("validated");
    expect(privateConversationModelInputAuthorityReader).toHaveBeenCalledTimes(
      1,
    );
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(sink).toHaveBeenCalledTimes(1);
    expect(sink.mock.calls[0]?.[0]).toMatchObject({
      comparisonClass: "shadow_internal_error",
      reasonClasses: ["shadow_internal_error"],
    });
  });

  it("[EMO-CTX-PRI-018][EMO-CTX-MODEL-INPUT-012] cannot restore fail-closed historical AI when shadow reading fails", async () => {
    const adapter = createFakeModelAdapter({ fixture: "success" });
    const invoke = vi.spyOn(adapter, "invoke");
    const sink = vi.fn();
    const observer = createPrivateConversationShadowComparisonObserver({
      maxRetainedIdentities: 16,
      sink,
    });
    const privateConversationModelInputAuthorityReader = vi.fn(async () => {
      throw new Error("Fictional shadow authority failure.");
    });
    const { principal, privateService } =
      await createIsolatedConversationHarness(
        "safe-shadow-fallback",
        undefined,
        () => adapter,
        createModelInputVNextExecutionAdmission("shadow"),
        {
          privateConversationModelInputAuthorityReader,
          privateConversationShadowObserver: observer,
        },
      );
    const thread = await privateService.getOrCreateDailyThread(principal.id);
    const first = await privateService.appendHumanMessage(
      principal.id,
      thread.id,
      {
        text: "Create one fictional historical AI reply.",
        clientMessageId: `safe-shadow-first-${randomUUID()}`,
        expectedThreadVersion: thread.version,
      },
    );
    const firstCompleted = await privateService.runPrivateConversation(
      principal.id,
      thread.id,
      first.messageId,
    );
    const historicalAiId = firstCompleted.messages.at(-1)?.id;
    const second = await privateService.appendHumanMessage(
      principal.id,
      thread.id,
      {
        text: "Keep the shadow failure fallback authority-safe.",
        clientMessageId: `safe-shadow-second-${randomUUID()}`,
        expectedThreadVersion: firstCompleted.version,
      },
    );
    const completed = await privateService.runPrivateConversation(
      principal.id,
      thread.id,
      second.messageId,
    );

    expect(completed.latestRun?.status).toBe("validated");
    expect(invoke).toHaveBeenCalledTimes(2);
    expect(privateConversationModelInputAuthorityReader).toHaveBeenCalledTimes(
      2,
    );
    expect(historicalAiId).toBeDefined();
    expect(
      invoke.mock.calls[1]?.[0].sourceManifest.some((source) =>
        source.sourceId.includes(historicalAiId!),
      ),
    ).toBe(false);
    expect(sink).toHaveBeenCalledTimes(2);
    expect(sink.mock.calls[1]?.[0]).toMatchObject({
      comparisonClass: "shadow_internal_error",
      legacySelectedCount: 2,
      reasonClasses: ["shadow_internal_error"],
    });
  });

  it("[EMO-CTX-MODEL-INPUT-010][EMO-CTX-MODEL-INPUT-013] isolates an observer exception from the legacy result", async () => {
    const adapter = createFakeModelAdapter({ fixture: "success" });
    const invoke = vi.spyOn(adapter, "invoke");
    const observe = vi.fn(() => {
      throw new Error("Fictional isolated observer failure.");
    });
    const { principal, privateService } =
      await createIsolatedConversationHarness(
        "vnext-shadow-observer-isolation",
        undefined,
        () => adapter,
        createModelInputVNextExecutionAdmission("shadow"),
        { privateConversationShadowObserver: { observe } },
      );
    const thread = await privateService.getOrCreateDailyThread(principal.id);
    const human = await privateService.appendHumanMessage(
      principal.id,
      thread.id,
      {
        text: "Keep the fictional reply when observation fails.",
        clientMessageId: `vnext-observer-${randomUUID()}`,
        expectedThreadVersion: thread.version,
      },
    );

    const completed = await privateService.runPrivateConversation(
      principal.id,
      thread.id,
      human.messageId,
    );

    expect(completed.latestRun?.status).toBe("validated");
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(observe).toHaveBeenCalledTimes(1);
  });

  it("[EMO-CTX-MODEL-INPUT-012] isolates shadow comparison construction failure from the legacy result", async () => {
    const oversizedNamespace = `ctx-b2b-${"x".repeat(122)}`;
    const [principal] = await seedFictionalPrincipals(
      connection.database,
      oversizedNamespace,
    );
    if (!principal) throw new Error("Expected an isolated principal.");
    const adapter = createFakeModelAdapter({ fixture: "success" });
    const invoke = vi.spyOn(adapter, "invoke");
    const observe = vi.fn();
    const privateService = createPrivateConversationService({
      database: connection.database,
      fixtureNamespace: oversizedNamespace,
      modelAdapterFactory: () => adapter,
      modelInputVNextExecutionAdmission:
        createModelInputVNextExecutionAdmission("shadow"),
      privateConversationShadowObserver: { observe },
      forbiddenOutputCanaries: ["MAYA_PRIVATE_CANARY", "DANIEL_PRIVATE_CANARY"],
    });
    const thread = await privateService.getOrCreateDailyThread(principal.id);
    const human = await privateService.appendHumanMessage(
      principal.id,
      thread.id,
      {
        text: "Keep the fictional legacy reply when comparison construction fails.",
        clientMessageId: `vnext-comparison-failure-${randomUUID()}`,
        expectedThreadVersion: thread.version,
      },
    );

    const completed = await privateService.runPrivateConversation(
      principal.id,
      thread.id,
      human.messageId,
    );

    expect(completed.latestRun?.status).toBe("validated");
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(observe).not.toHaveBeenCalled();
  });

  it("[EMO-CTX-MODEL-INPUT-012][EMO-CTX-MODEL-INPUT-013] emits only one shadow observation for concurrent callers", async () => {
    const adapter = createFakeModelAdapter({ fixture: "success" });
    const invoke = vi.spyOn(adapter, "invoke");
    const privateConversationExactSourceReader = vi.fn(
      readPrivateConversationExactSourceSelectionUsing,
    );
    const privateConversationModelInputAuthorityReader = vi.fn(
      readPrivateConversationModelInputAuthorityUsing,
    );
    const observe = vi.fn();
    const { principal, privateService } =
      await createIsolatedConversationHarness(
        "vnext-shadow-concurrency",
        undefined,
        () => adapter,
        createModelInputVNextExecutionAdmission("shadow"),
        {
          privateConversationExactSourceReader,
          privateConversationModelInputAuthorityReader,
          privateConversationShadowObserver: { observe },
        },
      );
    const thread = await privateService.getOrCreateDailyThread(principal.id);
    const human = await privateService.appendHumanMessage(
      principal.id,
      thread.id,
      {
        text: "Collapse concurrent fictional callers into one execution.",
        clientMessageId: `vnext-concurrent-${randomUUID()}`,
        expectedThreadVersion: thread.version,
      },
    );

    const results = await Promise.all(
      Array.from({ length: 12 }, (_, index) =>
        privateService.runPrivateConversation(
          principal.id,
          thread.id,
          human.messageId,
          "success",
          `vnext-concurrent-${index}-${randomUUID()}`,
        ),
      ),
    );

    expect(new Set(results.map((result) => result.runId)).size).toBe(1);
    expect(privateConversationExactSourceReader).toHaveBeenCalledTimes(1);
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(privateConversationModelInputAuthorityReader).toHaveBeenCalledTimes(
      1,
    );
    expect(observe).toHaveBeenCalledTimes(1);
  });

  it("[EMO-CTX-MODEL-INPUT-011][EMO-CTX-MODEL-INPUT-012] fail-closes historical Private AI before both legacy and shadow preparation", async () => {
    const adapter = createFakeModelAdapter({ fixture: "success" });
    const invoke = vi.spyOn(adapter, "invoke");
    const sink = vi.fn();
    const observer = createPrivateConversationShadowComparisonObserver({
      maxRetainedIdentities: 16,
      sink,
    });
    const { principal, privateService } =
      await createIsolatedConversationHarness(
        "vnext-shadow-historical-ai",
        undefined,
        () => adapter,
        createModelInputVNextExecutionAdmission("shadow"),
        { privateConversationShadowObserver: observer },
      );
    const thread = await privateService.getOrCreateDailyThread(principal.id);
    const firstHuman = await privateService.appendHumanMessage(
      principal.id,
      thread.id,
      {
        text: "Create one fictional historical reply.",
        clientMessageId: `vnext-history-first-${randomUUID()}`,
        expectedThreadVersion: thread.version,
      },
    );
    const firstReply = await privateService.runPrivateConversation(
      principal.id,
      thread.id,
      firstHuman.messageId,
    );
    const secondHuman = await privateService.appendHumanMessage(
      principal.id,
      thread.id,
      {
        text: "Use that fictional reply only as non-evidentiary continuity.",
        clientMessageId: `vnext-history-second-${randomUUID()}`,
        expectedThreadVersion: firstReply.version,
      },
    );

    const completed = await privateService.runPrivateConversation(
      principal.id,
      thread.id,
      secondHuman.messageId,
    );

    expect(completed.latestRun?.status).toBe("validated");
    expect(invoke).toHaveBeenCalledTimes(2);
    expect(sink).toHaveBeenCalledTimes(2);
    expect(sink.mock.calls[1]?.[0]).toMatchObject({
      comparisonClass: "equivalent",
      legacySelectedCount: 2,
      shadowSelectedCount: 2,
      shadowOmittedCount: 0,
      reasonClasses: [],
    });
    const historicalReplyId = firstReply.messages.at(-1)?.id;
    expect(historicalReplyId).toBeDefined();
    expect(
      invoke.mock.calls[1]?.[0].sourceManifest.some((item) =>
        item.sourceId.includes(historicalReplyId!),
      ),
    ).toBe(false);
  });

  it("[EMO-CTX-MODEL-INPUT-010][EMO-CTX-MODEL-INPUT-012] gives an explicit retry a new operation and observer identity", async () => {
    const invocations: string[] = [];
    const sink = vi.fn();
    const observer = createPrivateConversationShadowComparisonObserver({
      maxRetainedIdentities: 16,
      sink,
    });
    const { principal, privateService } =
      await createIsolatedConversationHarness(
        "vnext-shadow-explicit-retry",
        undefined,
        (fixture) => {
          const adapter = createFakeModelAdapter({ fixture });
          return {
            invoke: async (request, abortSignal, invocationOptions) => {
              invocations.push(request.operationId);
              return adapter.invoke(request, abortSignal, invocationOptions);
            },
          };
        },
        createModelInputVNextExecutionAdmission("shadow"),
        { privateConversationShadowObserver: observer },
      );
    const thread = await privateService.getOrCreateDailyThread(principal.id);
    const human = await privateService.appendHumanMessage(
      principal.id,
      thread.id,
      {
        text: "Retry this fictional request under a new operation identity.",
        clientMessageId: `vnext-retry-source-${randomUUID()}`,
        expectedThreadVersion: thread.version,
      },
    );

    const failed = await privateService.runPrivateConversation(
      principal.id,
      thread.id,
      human.messageId,
      "rate_limited",
      `vnext-retry-first-${randomUUID()}`,
    );
    const recovered = await privateService.runPrivateConversation(
      principal.id,
      thread.id,
      human.messageId,
      "success",
      `vnext-retry-second-${randomUUID()}`,
    );

    expect(failed.latestRun).toMatchObject({
      status: "withheld",
      failureKind: "rate_limited",
    });
    expect(recovered.latestRun?.status).toBe("validated");
    expect(recovered.runId).not.toBe(failed.runId);
    expect(invocations).toEqual([failed.runId, recovered.runId]);
    expect(sink).toHaveBeenCalledTimes(2);
    expect(sink.mock.calls[0]?.[0].correlationDigest).not.toBe(
      sink.mock.calls[1]?.[0].correlationDigest,
    );

    await privateService.runPrivateConversation(
      principal.id,
      thread.id,
      human.messageId,
    );
    expect(invocations).toHaveLength(2);
    expect(sink).toHaveBeenCalledTimes(2);
  });

  it("[EMO-PRI-CHAT-003][FR-PRI-005] preserves the committed human message when model output is invalid", async () => {
    const { daniel } = requirePrincipals();
    const privateService = service();
    const thread = await privateService.getOrCreateDailyThread(daniel.id);
    const human = await privateService.appendHumanMessage(
      daniel.id,
      thread.id,
      {
        text: "I want to reflect without losing what I wrote.",
        clientMessageId: "daniel-message-003",
        expectedThreadVersion: thread.version,
      },
    );
    const failed = await privateService.runPrivateReflection(
      daniel.id,
      thread.id,
      human.messageId,
      "invalid_schema",
    );

    expect(failed.messages).toHaveLength(1);
    expect(failed.messages[0]).toMatchObject({
      id: human.messageId,
      authorType: "human",
    });
    expect(failed.latestRun).toMatchObject({
      status: "withheld",
      failureKind: "invalid_output_schema",
      retryable: true,
    });
    const recovered = await privateService.runPrivateReflection(
      daniel.id,
      thread.id,
      human.messageId,
      "success",
      "daniel-retry-003",
    );
    expect(recovered.messages).toHaveLength(2);
    expect(recovered.latestRun?.status).toBe("validated");
  });

  it("[EMO-ACTIVE-018][EMO-PRI-CHAT-003] preserves human chat and exposes a retryable budget denial", async () => {
    const { principal, privateService } =
      await createIsolatedConversationHarness(
        "model-budget-denial",
        undefined,
        () => ({
          invoke: async () => {
            throw new ModelBudgetExhaustedError();
          },
        }),
      );
    const thread = await privateService.getOrCreateDailyThread(principal.id);
    const human = await privateService.appendHumanMessage(
      principal.id,
      thread.id,
      {
        text: "Keep this message when the model budget is unavailable.",
        clientMessageId: `model-budget-${randomUUID()}`,
        expectedThreadVersion: thread.version,
      },
    );

    const failed = await privateService.runPrivateConversation(
      principal.id,
      thread.id,
      human.messageId,
      "success",
      `model-budget-run-${randomUUID()}`,
    );

    expect(failed.messages).toHaveLength(1);
    expect(failed.messages[0]).toMatchObject({
      id: human.messageId,
      authorType: "human",
    });
    expect(failed.latestRun).toMatchObject({
      status: "withheld",
      failureKind: "model_budget_exhausted",
      retryable: true,
    });
  });

  it("[EMO-PRI-CHAT-004][NFR-REL-001] replays duplicate messages and runs without duplicating private rows", async () => {
    const { maya } = requirePrincipals();
    const privateService = service();
    const thread = await privateService.getOrCreateDailyThread(maya.id);
    const input = {
      text: "A duplicate retry should remain one message.",
      clientMessageId: "maya-message-004",
      expectedThreadVersion: thread.version,
    } as const;
    const created = await privateService.appendHumanMessage(
      maya.id,
      thread.id,
      input,
    );
    const replayed = await privateService.appendHumanMessage(
      maya.id,
      thread.id,
      input,
    );
    expect(replayed).toMatchObject({
      messageId: created.messageId,
      idempotencyStatus: "replayed",
    });
    const firstRun = await privateService.runPrivateReflection(
      maya.id,
      thread.id,
      created.messageId,
    );
    const runId = firstRun.latestRun?.id;

    if (!runId) {
      throw new Error("Expected a private model run.");
    }
    const [messageCount] = await connection.database
      .select({ value: count() })
      .from(privateMessages)
      .where(
        and(
          eq(privateMessages.threadId, thread.id),
          eq(privateMessages.ownerUserId, maya.id),
          or(
            eq(privateMessages.clientMessageId, input.clientMessageId),
            eq(privateMessages.modelRunId, runId),
          ),
        ),
      );
    const [runCount] = await connection.database
      .select({ value: count() })
      .from(privateModelRuns)
      .where(
        and(
          eq(privateModelRuns.threadId, thread.id),
          eq(privateModelRuns.ownerUserId, maya.id),
          eq(privateModelRuns.sourceMessageId, created.messageId),
          eq(privateModelRuns.taskId, "AI-PRI-REFLECT-001"),
        ),
      );
    expect(Number(messageCount?.value)).toBe(2);
    expect(Number(runCount?.value)).toBe(1);
    expect(firstRun.idempotencyStatus).toBe("created");
    const exactReplay = await privateService.runPrivateReflection(
      maya.id,
      thread.id,
      created.messageId,
    );
    expect(exactReplay).toMatchObject({
      runId,
      idempotencyStatus: "replayed",
    });
  });

  it("[EMO-PRI-CHAT-005][FR-CON-001] keeps model reflection inside owner-private message and receipt tables", async () => {
    const { daniel } = requirePrincipals();
    const privateService = service();
    const thread = await privateService.getOrCreateDailyThread(daniel.id);
    const human = await privateService.appendHumanMessage(
      daniel.id,
      thread.id,
      {
        text: "Help me reflect, but do not share or create a case.",
        clientMessageId: "daniel-message-005",
        expectedThreadVersion: thread.version,
      },
    );
    const completed = await privateService.runPrivateReflection(
      daniel.id,
      thread.id,
      human.messageId,
    );

    expect(
      completed.messages.every((message) => message.content.length > 0),
    ).toBe(true);
    expect(completed.latestRun?.status).toBe("validated");
  });

  it("[EMO-CTX-007-P01] records a fictional multilingual Private baseline through publication", async () => {
    let calls = 0;
    let transcriptSources: string[] = [];
    let transcriptContent: Array<{ sourceId: string; text: string }> = [];
    let namespace = "";
    const sourceText =
      "\u6211\u60f3\u51b7\u975c\u4e00\u4e0b\u3002Can we take a short pause?";
    const fake = createFakeModelAdapter({ fixture: "success" });
    const { fixtureNamespace, principal, privateService } =
      await createIsolatedConversationHarness("ctx007-p01", undefined, () =>
        createRecordedModelAdapter({
          adapter: {
            invoke: async (request, signal, invocation) => {
              calls += 1;
              transcriptSources = request.sourceManifest
                .filter((source) => source.authority === "owner_private")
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
          fixtureNamespace: namespace,
          writer: createDatabaseModelExecutionReceiptWriter(
            connection.database,
          ),
        }),
      );
    namespace = fixtureNamespace;
    const thread = await privateService.getOrCreateDailyThread(principal.id);
    const human = await privateService.appendHumanMessage(
      principal.id,
      thread.id,
      {
        text: sourceText,
        clientMessageId: `ctx007-p01-${randomUUID()}`,
        expectedThreadVersion: thread.version,
      },
    );
    const result = await privateService.runPrivateConversation(
      principal.id,
      thread.id,
      human.messageId,
      "success",
      "ctx007-p01-operation",
    );
    expect(calls).toBe(1);
    expect(transcriptSources).toEqual([
      `private_message:${human.messageId}:v1`,
    ]);
    expect(transcriptContent).toEqual([
      { sourceId: transcriptSources[0], text: sourceText },
    ]);
    expect(result).toMatchObject({
      idempotencyStatus: "created",
      conversationStatusRun: { status: "validated" },
    });
    const persisted = await connection.database
      .select()
      .from(privateMessages)
      .where(eq(privateMessages.threadId, thread.id));
    expect(
      persisted.filter((message) => message.authorType === "human"),
    ).toHaveLength(1);
    expect(
      persisted.filter((message) => message.authorType === "private_ai"),
    ).toHaveLength(1);
    expect(
      persisted.find((message) => message.authorType === "private_ai")
        ?.modelRunId,
    ).toBe(result.runId);
    const dependencies = await connection.database
      .select()
      .from(privateModelMessageDependencies)
      .where(eq(privateModelMessageDependencies.runId, result.runId));
    expect(dependencies.map((item) => item.messageId)).toEqual([
      human.messageId,
    ]);
    const receipts = await connection.database
      .select()
      .from(modelExecutionReceipts)
      .where(eq(modelExecutionReceipts.operationId, result.runId));
    expect(receipts).toHaveLength(1);
    expect(receipts[0]).toMatchObject({
      fixtureNamespace,
      taskId: "AI-PRI-CONVERSE-001",
      provider: "fake",
      maxOutputTokens: 800,
      resultClass: "completed",
    });
    const replay = await privateService.runPrivateConversation(
      principal.id,
      thread.id,
      human.messageId,
      "success",
      "ctx007-p01-operation",
    );
    expect(replay).toMatchObject({
      runId: result.runId,
      idempotencyStatus: "replayed",
    });
    expect(calls).toBe(1);
    const afterReplay = await connection.database
      .select()
      .from(privateMessages)
      .where(eq(privateMessages.threadId, thread.id));
    expect(
      afterReplay.filter((message) => message.authorType === "private_ai"),
    ).toHaveLength(1);
    expect(
      await connection.database
        .select()
        .from(modelExecutionReceipts)
        .where(eq(modelExecutionReceipts.operationId, result.runId)),
    ).toHaveLength(1);
  });

  async function createCtx007FailureHarness(
    label: string,
    outcome: ModelProviderResult,
  ) {
    let namespace = "";
    let tick = 0;
    const observations: Array<{
      sources: string[];
      content: Array<{ sourceId: string; text: string }>;
    }> = [];
    const harness = await createIsolatedConversationHarness(
      label,
      () => new Date(Date.UTC(2026, 6, 21) + ++tick),
      () =>
        createRecordedModelAdapter({
          adapter: {
            invoke: async (request) => {
              const sources = request.sourceManifest
                .filter((source) => source.authority === "owner_private")
                .map((source) => source.sourceId);
              observations.push({
                sources,
                content: request.content.filter((item) =>
                  sources.includes(item.sourceId),
                ),
              });
              return outcome;
            },
          },
          profile: {
            provider: "fake",
            requestedModelForTask: () => "fake/emorapy-v0",
            reasoningEffortForTask: () => "none",
            store: false,
          },
          fixtureNamespace: namespace,
          writer: createDatabaseModelExecutionReceiptWriter(
            connection.database,
          ),
        }),
    );
    namespace = harness.fixtureNamespace;
    return { ...harness, observations };
  }

  it("[EMO-CTX-007-P02] keeps the newest 24 Private sources when output is incomplete", async () => {
    const harness = await createCtx007FailureHarness("ctx007-p02", {
      kind: "incomplete",
      reasonCode: "max_output_tokens",
    });
    const thread = await harness.privateService.getOrCreateDailyThread(
      harness.principal.id,
    );
    let threadVersion = thread.version;
    const sources: Array<{ id: string; text: string }> = [];
    for (let index = 1; index <= 25; index += 1) {
      const text = `Fictional bounded Private turn ${index}.`;
      const message = await harness.privateService.appendHumanMessage(
        harness.principal.id,
        thread.id,
        {
          text,
          clientMessageId: `ctx007-p02-${randomUUID()}`,
          expectedThreadVersion: threadVersion,
        },
      );
      threadVersion = message.thread.version;
      sources.push({ id: message.messageId, text });
    }
    const current = sources[24]!;
    const run = await harness.privateService.runPrivateConversation(
      harness.principal.id,
      thread.id,
      current.id,
      "success",
      "ctx007-p02-first-operation",
    );
    expect(harness.observations).toHaveLength(1);
    const selected = sources.slice(1);
    expect(harness.observations[0]).toEqual({
      sources: selected.map((item) => `private_message:${item.id}:v1`),
      content: selected.map((item) => ({
        sourceId: `private_message:${item.id}:v1`,
        text: item.text,
      })),
    });
    expect(run).toMatchObject({
      idempotencyStatus: "created",
      conversationStatusRun: {
        status: "withheld",
        failureKind: "max_output_tokens",
        retryable: true,
      },
    });
    const [storedRun] = await connection.database
      .select()
      .from(privateModelRuns)
      .where(eq(privateModelRuns.id, run.runId));
    expect(storedRun).toMatchObject({
      sourceMessageId: current.id,
      status: "withheld",
      failureKind: "max_output_tokens",
    });
    const dependencies = await connection.database
      .select()
      .from(privateModelMessageDependencies)
      .where(eq(privateModelMessageDependencies.runId, run.runId))
      .orderBy(privateModelMessageDependencies.ordinal);
    expect(dependencies.map((item) => item.messageId)).toEqual(
      selected.map((item) => item.id),
    );
    const [receipt] = await connection.database
      .select()
      .from(modelExecutionReceipts)
      .where(eq(modelExecutionReceipts.operationId, run.runId));
    expect(receipt).toMatchObject({
      fixtureNamespace: harness.fixtureNamespace,
      resultClass: "incomplete",
      failureKind: "max_output_tokens",
      maxOutputTokens: 800,
      returnedModel: null,
      inputTokens: null,
      outputTokens: null,
      totalTokens: null,
    });
    const replay = await harness.privateService.runPrivateConversation(
      harness.principal.id,
      thread.id,
      current.id,
      "success",
      "ctx007-p02-first-operation",
    );
    expect(replay).toMatchObject({
      runId: run.runId,
      idempotencyStatus: "replayed",
    });
    expect(harness.observations).toHaveLength(1);
    const messages = await connection.database
      .select()
      .from(privateMessages)
      .where(eq(privateMessages.threadId, thread.id));
    expect(messages.filter((item) => item.authorType === "human")).toHaveLength(
      25,
    );
    expect(
      messages.filter((item) => item.authorType === "private_ai"),
    ).toHaveLength(0);
    const explicitRetry = await harness.privateService.runPrivateConversation(
      harness.principal.id,
      thread.id,
      current.id,
      "success",
      "ctx007-p02-explicit-retry",
    );
    expect(explicitRetry.runId).not.toBe(run.runId);
    expect(explicitRetry.conversationStatusRun).toMatchObject({
      status: "withheld",
      failureKind: "max_output_tokens",
      retryable: true,
    });
    expect(harness.observations).toHaveLength(2);
  });

  it("[EMO-CTX-007-P03] keeps the correction sources and holds a timed-out Private operation", async () => {
    const harness = await createCtx007FailureHarness("ctx007-p03", {
      kind: "timeout",
    });
    const thread = await harness.privateService.getOrCreateDailyThread(
      harness.principal.id,
    );
    const firstText = "I thought we agreed to speak at six.";
    const correctionText = "Correction: I meant seven, not six.";
    const first = await harness.privateService.appendHumanMessage(
      harness.principal.id,
      thread.id,
      {
        text: firstText,
        clientMessageId: `ctx007-p03-first-${randomUUID()}`,
        expectedThreadVersion: thread.version,
      },
    );
    const correction = await harness.privateService.appendHumanMessage(
      harness.principal.id,
      thread.id,
      {
        text: correctionText,
        clientMessageId: `ctx007-p03-correction-${randomUUID()}`,
        expectedThreadVersion: first.thread.version,
      },
    );
    const expectedSources = [first.messageId, correction.messageId].map(
      (id) => `private_message:${id}:v1`,
    );
    const run = await harness.privateService.runPrivateConversation(
      harness.principal.id,
      thread.id,
      correction.messageId,
      "success",
      "ctx007-p03-timeout-operation",
    );
    expect(harness.observations).toEqual([
      {
        sources: expectedSources,
        content: [firstText, correctionText].map((text, index) => ({
          sourceId: expectedSources[index],
          text,
        })),
      },
    ]);
    expect(run).toMatchObject({
      idempotencyStatus: "created",
      conversationStatusRun: {
        status: "withheld",
        failureKind: "delivery_unknown",
        retryable: false,
      },
    });
    const [storedRun] = await connection.database
      .select()
      .from(privateModelRuns)
      .where(eq(privateModelRuns.id, run.runId));
    expect(storedRun).toMatchObject({
      sourceMessageId: correction.messageId,
      status: "withheld",
      failureKind: "delivery_unknown",
    });
    const dependencies = await connection.database
      .select()
      .from(privateModelMessageDependencies)
      .where(eq(privateModelMessageDependencies.runId, run.runId))
      .orderBy(privateModelMessageDependencies.ordinal);
    expect(dependencies.map((item) => item.messageId)).toEqual([
      first.messageId,
      correction.messageId,
    ]);
    const [receipt] = await connection.database
      .select()
      .from(modelExecutionReceipts)
      .where(eq(modelExecutionReceipts.operationId, run.runId));
    expect(receipt).toMatchObject({
      fixtureNamespace: harness.fixtureNamespace,
      resultClass: "timeout",
      failureKind: "timeout",
      maxOutputTokens: 800,
      returnedModel: null,
      inputTokens: null,
      outputTokens: null,
      totalTokens: null,
    });
    const replay = await harness.privateService.runPrivateConversation(
      harness.principal.id,
      thread.id,
      correction.messageId,
      "success",
      "ctx007-p03-timeout-operation",
    );
    expect(replay).toMatchObject({
      runId: run.runId,
      idempotencyStatus: "replayed",
    });
    await expect(
      harness.privateService.runPrivateConversation(
        harness.principal.id,
        thread.id,
        correction.messageId,
        "success",
        "ctx007-p03-other-operation",
      ),
    ).rejects.toMatchObject({ code: "delivery_unknown" });
    expect(harness.observations).toHaveLength(1);
    const messages = await connection.database
      .select()
      .from(privateMessages)
      .where(eq(privateMessages.threadId, thread.id));
    expect(messages.filter((item) => item.authorType === "human")).toHaveLength(
      2,
    );
    expect(
      messages.filter((item) => item.authorType === "private_ai"),
    ).toHaveLength(0);
    expect(
      await connection.database
        .select()
        .from(modelExecutionReceipts)
        .where(eq(modelExecutionReceipts.operationId, run.runId)),
    ).toHaveLength(1);
  });

  it("[EMO-CTX-007-P04] retains complete Private messages within the 24000-unit transcript window", async () => {
    const harness = await createCtx007FailureHarness("ctx007-p04", {
      kind: "refusal",
      reasonCode: "provider_refusal",
    });
    const thread = await harness.privateService.getOrCreateDailyThread(
      harness.principal.id,
    );
    let threadVersion = thread.version;
    const sources: Array<{ id: string; text: string }> = [];
    for (let index = 1; index <= 7; index += 1) {
      const text = String(index).repeat(index === 1 ? 1 : 4_000);
      const message = await harness.privateService.appendHumanMessage(
        harness.principal.id,
        thread.id,
        {
          text,
          clientMessageId: `ctx007-p04-${randomUUID()}`,
          expectedThreadVersion: threadVersion,
        },
      );
      threadVersion = message.thread.version;
      sources.push({ id: message.messageId, text });
    }
    const current = sources[6]!;
    const run = await harness.privateService.runPrivateConversation(
      harness.principal.id,
      thread.id,
      current.id,
      "success",
      "ctx007-p04-operation",
    );
    const selected = sources.slice(1);
    expect(sources.reduce((sum, item) => sum + item.text.length, 0)).toBe(
      24_001,
    );
    expect(selected.reduce((sum, item) => sum + item.text.length, 0)).toBe(
      24_000,
    );
    expect(harness.observations).toEqual([
      {
        sources: selected.map((item) => `private_message:${item.id}:v1`),
        content: selected.map((item) => ({
          sourceId: `private_message:${item.id}:v1`,
          text: item.text,
        })),
      },
    ]);
    expect(run.conversationStatusRun).toMatchObject({
      status: "withheld",
      failureKind: "provider_refusal",
    });
    const dependencies = await connection.database
      .select()
      .from(privateModelMessageDependencies)
      .where(eq(privateModelMessageDependencies.runId, run.runId))
      .orderBy(privateModelMessageDependencies.ordinal);
    expect(dependencies.map((item) => item.messageId)).toEqual(
      selected.map((item) => item.id),
    );
    const receipts = await connection.database
      .select()
      .from(modelExecutionReceipts)
      .where(eq(modelExecutionReceipts.operationId, run.runId));
    expect(receipts).toHaveLength(1);
    expect(receipts[0]).toMatchObject({
      fixtureNamespace: harness.fixtureNamespace,
      resultClass: "refusal",
      failureKind: "provider_refusal",
      maxOutputTokens: 800,
      returnedModel: null,
      totalTokens: null,
    });
    const messages = await connection.database
      .select()
      .from(privateMessages)
      .where(eq(privateMessages.threadId, thread.id));
    expect(messages.filter((item) => item.authorType === "human")).toHaveLength(
      7,
    );
    expect(
      messages.filter((item) => item.authorType === "private_ai"),
    ).toHaveLength(0);
  });

  async function createCtx007LifecycleHarness(
    label: string,
    invoke: ModelAdapter["invoke"],
  ) {
    let namespace = "";
    const observed: Array<{
      sources: string[];
      content: Array<{ sourceId: string; text: string }>;
    }> = [];
    const harness = await createLifecycleHarness(label, () =>
      createRecordedModelAdapter({
        adapter: {
          invoke: async (request, signal, options) => {
            const sources = request.sourceManifest
              .filter((source) => source.authority === "owner_private")
              .map((source) => source.sourceId);
            observed.push({
              sources,
              content: request.content.filter((item) =>
                sources.includes(item.sourceId),
              ),
            });
            return invoke(request, signal, options);
          },
        },
        profile: {
          provider: "fake",
          requestedModelForTask: () => "fake/emorapy-v0",
          reasoningEffortForTask: () => "none",
          store: false,
        },
        fixtureNamespace: namespace,
        writer: createDatabaseModelExecutionReceiptWriter(connection.database),
      }),
    );
    namespace = harness.fixtureNamespace;
    return { ...harness, observed };
  }

  it.each([1_500, 1_501])(
    "[EMO-CTX-007-P05] separates provider completion from Private publication at %i code points",
    async (length) => {
      const text = "a".repeat(length);
      const harness = await createCtx007LifecycleHarness(
        `ctx007-p05-${length}`,
        async (request) => ({
          kind: "completed",
          output: { ...validOutputFor(request), userVisibleText: text },
          returnedModel: "fake/emorapy-v0",
          latencyMs: 1,
        }),
      );
      const thread = await harness.privateService.getOrCreateDailyThread(
        harness.principal.id,
      );
      const human = await harness.privateService.appendHumanMessage(
        harness.principal.id,
        thread.id,
        {
          text: "Fictional Private output boundary source.",
          clientMessageId: `ctx007-p05-${randomUUID()}`,
          expectedThreadVersion: thread.version,
        },
      );
      const run = await harness.privateService.runPrivateConversation(
        harness.principal.id,
        thread.id,
        human.messageId,
        "success",
        `ctx007-p05-operation-${length}`,
      );
      expect(harness.observed).toHaveLength(1);
      expect(harness.observed[0]!.sources).toEqual([
        `private_message:${human.messageId}:v1`,
      ]);
      expect(run.conversationStatusRun).toMatchObject(
        length === 1_500
          ? { status: "validated" }
          : { status: "withheld", failureKind: "invalid_output_schema" },
      );
      const receipts = await connection.database
        .select()
        .from(modelExecutionReceipts)
        .where(eq(modelExecutionReceipts.operationId, run.runId));
      expect(receipts).toHaveLength(1);
      expect(receipts[0]).toMatchObject({
        fixtureNamespace: harness.fixtureNamespace,
        resultClass: "completed",
        maxOutputTokens: 800,
        returnedModel: "fake/emorapy-v0",
        totalTokens: null,
      });
      const messages = await connection.database
        .select()
        .from(privateMessages)
        .where(eq(privateMessages.threadId, thread.id));
      expect(
        messages.filter((item) => item.authorType === "human"),
      ).toHaveLength(1);
      const replies = messages.filter(
        (item) => item.authorType === "private_ai",
      );
      expect(replies).toHaveLength(length === 1_500 ? 1 : 0);
      if (length === 1_500) expect(replies[0]!.content).toBe(text);
    },
  );

  it("[EMO-CTX-007-P06] withholds Private output when an earlier selected source is withdrawn after dispatch", async () => {
    let signalStarted = () => {};
    let release = () => {};
    const started = new Promise<void>((resolve) => {
      signalStarted = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const harness = await createCtx007LifecycleHarness(
      "ctx007-p06-withdraw",
      async (request) => {
        signalStarted();
        await gate;
        return {
          kind: "completed",
          output: validOutputFor(request),
          returnedModel: "fake/emorapy-v0",
          latencyMs: 1,
        };
      },
    );
    let running:
      | ReturnType<typeof harness.privateService.runPrivateConversation>
      | undefined;
    try {
      const thread = await harness.privateService.getOrCreateDailyThread(
        harness.principal.id,
      );
      const first = await harness.privateService.appendHumanMessage(
        harness.principal.id,
        thread.id,
        {
          text: "Fictional earlier Private source.",
          clientMessageId: `ctx007-p06-first-${randomUUID()}`,
          expectedThreadVersion: thread.version,
        },
      );
      const current = await harness.privateService.appendHumanMessage(
        harness.principal.id,
        thread.id,
        {
          text: "Fictional current Private source.",
          clientMessageId: `ctx007-p06-current-${randomUUID()}`,
          expectedThreadVersion: first.thread.version,
        },
      );
      const source = current.thread.messages.find(
        (message) => message.id === first.messageId,
      );
      if (!source) throw new Error("Expected the fictional earlier source.");
      running = harness.privateService.runPrivateConversation(
        harness.principal.id,
        thread.id,
        current.messageId,
        "success",
        "ctx007-p06-after-dispatch",
      );
      await Promise.race([
        started,
        running.then(() => {
          throw new Error("The fictional run ended before adapter entry.");
        }),
      ]);
      expect(harness.observed).toHaveLength(1);
      expect(harness.observed[0]!.sources).toEqual(
        [first.messageId, current.messageId].map(
          (id) => `private_message:${id}:v1`,
        ),
      );
      const withdrawal = await harness.privateService.withdrawMessageFutureUse(
        harness.principal.id,
        first.messageId,
        {
          effectPreviewVersion: privateFutureUseWithdrawalEffectPreviewVersion,
          expectedThreadId: thread.id,
          expectedMessageVersion: source.version,
          expectedFutureModelUseState: "eligible",
          expectedFutureModelUseVersion: source.futureModelUseVersion,
          expectedEligibilityEpoch: current.thread.eligibilityEpoch,
        },
        "ctx007-p06-withdraw-first",
      );
      expect(withdrawal.receipt).toMatchObject({
        idempotencyStatus: "created",
      });
      expect(
        withdrawal.thread.messages.find(
          (message) => message.id === first.messageId,
        ),
      ).toMatchObject({ futureModelUseState: "withdrawn" });
      release();
      const result = await running;
      const [run] = await connection.database
        .select()
        .from(privateModelRuns)
        .where(eq(privateModelRuns.id, result.runId));
      expect(run).toMatchObject({
        status: "withheld",
        failureKind: "authority_changed",
      });
      const receipts = await connection.database
        .select()
        .from(modelExecutionReceipts)
        .where(eq(modelExecutionReceipts.operationId, result.runId));
      expect(receipts).toHaveLength(1);
      expect(receipts[0]).toMatchObject({
        fixtureNamespace: harness.fixtureNamespace,
        resultClass: "completed",
        maxOutputTokens: 800,
      });
      const messages = await connection.database
        .select()
        .from(privateMessages)
        .where(eq(privateMessages.threadId, thread.id));
      expect(
        messages.filter((item) => item.authorType === "human"),
      ).toHaveLength(2);
      expect(
        messages.filter((item) => item.authorType === "private_ai"),
      ).toHaveLength(0);
    } finally {
      release();
      if (running) await Promise.allSettled([running]);
    }
  });

  it("[EMO-CTX-007-P06] denies a withdrawn current Private source before adapter handoff", async () => {
    const harness = await createCtx007LifecycleHarness(
      "ctx007-p06-current",
      async (request) => ({
        kind: "completed",
        output: validOutputFor(request),
        returnedModel: "fake/emorapy-v0",
        latencyMs: 1,
      }),
    );
    const thread = await harness.privateService.getOrCreateDailyThread(
      harness.principal.id,
    );
    const human = await harness.privateService.appendHumanMessage(
      harness.principal.id,
      thread.id,
      {
        text: "Fictional withdrawn current Private source.",
        clientMessageId: `ctx007-p06-withdrawn-${randomUUID()}`,
        expectedThreadVersion: thread.version,
      },
    );
    const source = human.thread.messages.find(
      (message) => message.id === human.messageId,
    );
    if (!source) throw new Error("Expected the fictional current source.");
    const withdrawal = await harness.privateService.withdrawMessageFutureUse(
      harness.principal.id,
      human.messageId,
      {
        effectPreviewVersion: privateFutureUseWithdrawalEffectPreviewVersion,
        expectedThreadId: thread.id,
        expectedMessageVersion: source.version,
        expectedFutureModelUseState: "eligible",
        expectedFutureModelUseVersion: source.futureModelUseVersion,
        expectedEligibilityEpoch: human.thread.eligibilityEpoch,
      },
      "ctx007-p06-withdraw-current",
    );
    expect(withdrawal.receipt).toMatchObject({ idempotencyStatus: "created" });
    expect(
      withdrawal.thread.messages.find(
        (message) => message.id === human.messageId,
      ),
    ).toMatchObject({ futureModelUseState: "withdrawn" });
    await expect(
      harness.privateService.runPrivateConversation(
        harness.principal.id,
        thread.id,
        human.messageId,
        "success",
        "ctx007-p06-denied-current",
      ),
    ).rejects.toMatchObject({ code: "forbidden" });
    expect(harness.observed).toHaveLength(0);
    expect(
      await connection.database
        .select()
        .from(modelExecutionReceipts)
        .where(
          eq(modelExecutionReceipts.fixtureNamespace, harness.fixtureNamespace),
        ),
    ).toHaveLength(0);
    const messages = await connection.database
      .select()
      .from(privateMessages)
      .where(eq(privateMessages.threadId, thread.id));
    expect(messages.filter((item) => item.authorType === "human")).toHaveLength(
      1,
    );
    expect(
      messages.filter((item) => item.authorType === "private_ai"),
    ).toHaveLength(0);
  });

  it("[EMO-PRI-CHAT-008][EMO-PRI-CHAT-009] uses the bounded thread for ordinary conversation and records exact dependencies", async () => {
    let timestampOffsetMs = 0;
    const { principal: maya, privateService } =
      await createIsolatedConversationHarness(
        "bounded",
        () => new Date(Date.UTC(2026, 6, 21) + ++timestampOffsetMs),
      );
    const thread = await privateService.getOrCreateDailyThread(maya.id);
    let expectedThreadVersion = thread.version;
    for (let index = 0; index < 6; index += 1) {
      const history = await privateService.appendHumanMessage(
        maya.id,
        thread.id,
        {
          text: `Earlier bounded context message ${index + 1}.`,
          clientMessageId: `maya-conversation-008-history-${index + 1}`,
          expectedThreadVersion,
        },
      );
      expectedThreadVersion = history.thread.version;
    }
    const firstHuman = await privateService.appendHumanMessage(
      maya.id,
      thread.id,
      {
        text: "Please keep this brief and ask me one useful question.",
        clientMessageId: "maya-conversation-008-first",
        expectedThreadVersion,
      },
    );
    const firstReply = await privateService.runPrivateConversation(
      maya.id,
      thread.id,
      firstHuman.messageId,
    );
    const secondHuman = await privateService.appendHumanMessage(
      maya.id,
      thread.id,
      {
        text: "I mainly want Daniel to understand the impact.",
        clientMessageId: "maya-conversation-008-second",
        expectedThreadVersion: firstReply.version,
      },
    );
    const completed = await privateService.runPrivateConversation(
      maya.id,
      thread.id,
      secondHuman.messageId,
    );

    const [run] = await connection.database
      .select()
      .from(privateModelRuns)
      .where(eq(privateModelRuns.id, completed.runId));
    const dependencies = await connection.database
      .select()
      .from(privateModelMessageDependencies)
      .where(eq(privateModelMessageDependencies.runId, completed.runId))
      .orderBy(privateModelMessageDependencies.ordinal);

    expect(run).toMatchObject({
      taskId: "AI-PRI-CONVERSE-001",
      sourceMessageId: secondHuman.messageId,
      status: "validated",
    });
    expect(dependencies).toHaveLength(8);
    expect(dependencies.map((item) => item.messageId).slice(-2)).toEqual([
      firstHuman.messageId,
      secondHuman.messageId,
    ]);
    expect(dependencies.map((item) => item.messageId)).not.toContain(
      firstReply.messages.at(-1)?.id,
    );
    expect(dependencies.map((item) => item.ordinal)).toEqual([
      0, 1, 2, 3, 4, 5, 6, 7,
    ]);
    expect(
      dependencies.every((item) => /^[a-f0-9]{64}$/.test(item.contentHash)),
    ).toBe(true);
  });

  it("[EMO-PRI-CHAT-008][EMO-ANA-PUBLICATION-001][NFR-REL-001] keeps one conversational run and one visible reply per source across caller keys", async () => {
    const { principal: daniel, privateService } =
      await createIsolatedConversationHarness("source-unique");
    const thread = await privateService.getOrCreateDailyThread(daniel.id);
    const human = await privateService.appendHumanMessage(
      daniel.id,
      thread.id,
      {
        text: "Please answer this source only once.",
        clientMessageId: "daniel-conversation-source-010",
        expectedThreadVersion: thread.version,
      },
    );
    const [first, second] = await Promise.all([
      privateService.runPrivateConversation(
        daniel.id,
        thread.id,
        human.messageId,
        "success",
        "daniel-conversation-run-010-a",
      ),
      privateService.runPrivateConversation(
        daniel.id,
        thread.id,
        human.messageId,
        "success",
        "daniel-conversation-run-010-b",
      ),
    ]);

    const runs = await connection.database
      .select({ id: privateModelRuns.id })
      .from(privateModelRuns)
      .where(
        and(
          eq(privateModelRuns.ownerUserId, daniel.id),
          eq(privateModelRuns.sourceMessageId, human.messageId),
          eq(privateModelRuns.taskId, "AI-PRI-CONVERSE-001"),
        ),
      );
    expect(runs).toHaveLength(1);
    const replies = await connection.database
      .select({ id: privateMessages.id })
      .from(privateMessages)
      .where(
        and(
          eq(privateMessages.ownerUserId, daniel.id),
          eq(privateMessages.threadId, thread.id),
          eq(privateMessages.modelRunId, runs[0]!.id),
        ),
      );

    expect(replies).toHaveLength(1);
    expect(first.runId).toBe(second.runId);
    // The post-commit analytics observer needs the persisted publication time,
    // including replay readback; a fabricated route time is not equivalent.
    expect(first.latestRun).toHaveProperty(
      "completedAt",
      expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
    );
    expect(second.latestRun).toHaveProperty(
      "completedAt",
      expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
    );
    expect([first.idempotencyStatus, second.idempotencyStatus].sort()).toEqual([
      "created",
      "replayed",
    ]);
  });

  it.each(["same", "different"])(
    "[EMO-ACTIVE-062-FENCE] blocks a competing %s request while the first invocation is held",
    async (keyKind) => {
      let calls = 0;
      let signalFirst = () => {};
      let signalSecond = () => {};
      let release = () => {};
      const firstStarted = new Promise<void>((resolve) => {
        signalFirst = resolve;
      });
      const secondStarted = new Promise<void>((resolve) => {
        signalSecond = resolve;
      });
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const adapter: ModelAdapter = {
        invoke: async () => {
          calls += 1;
          if (calls === 1) signalFirst();
          else signalSecond();
          await gate;
          return {
            kind: "provider_error",
            reasonCode: "provider_delivery_unknown",
            retryable: false,
          };
        },
      };
      const {
        principal,
        partner,
        privateService,
        fixtureNamespace: isolatedNamespace,
      } = await createLifecycleHarness("cross-pool", () => adapter);
      const otherConnection = createDatabaseConnection(environment);
      const other = createPrivateConversationService({
        database: otherConnection.database,
        fixtureNamespace: isolatedNamespace,
        privateLifecycleEnabled: true,
        cursorSecret: "active062-pool-cursor-secret-0000000000000000",
        modelAdapterFactory: () => adapter,
      });
      let first:
        ReturnType<typeof privateService.runPrivateConversation> | undefined;
      let second:
        ReturnType<typeof privateService.runPrivateConversation> | undefined;
      try {
        const thread = await privateService.getOrCreateDailyThread(
          principal.id,
        );
        const human = await privateService.appendHumanMessage(
          principal.id,
          thread.id,
          {
            text: "A fictional held invocation.",
            clientMessageId: `held-${randomUUID()}`,
            expectedThreadVersion: thread.version,
          },
        );
        const unclaimed = await privateService.getThreadPage(
          principal.id,
          thread.id,
        );
        expect(unclaimed.latestRun).toMatchObject({
          failureKind: "pending_execution",
          pendingClaimed: false,
          retryable: true,
        });
        const unclaimedHistory = await privateService.getRunHistoryPage(
          principal.id,
          thread.id,
        );
        expect(unclaimedHistory.runs[0]).toMatchObject({
          pendingClaimed: false,
          retryable: true,
        });
        first = privateService.runPrivateConversation(
          principal.id,
          thread.id,
          human.messageId,
          "success",
          "first-claim-key",
        );
        await firstStarted;
        for (const claimed of [
          await other.getThread(principal.id, thread.id),
          await other.getThreadPage(principal.id, thread.id),
        ]) {
          expect(claimed.latestRun).toMatchObject({
            failureKind: "pending_execution",
            pendingClaimed: true,
            retryable: false,
          });
        }
        const claimedHistory = await other.getRunHistoryPage(
          principal.id,
          thread.id,
        );
        expect(claimedHistory.runs[0]).toMatchObject({
          pendingClaimed: true,
          retryable: false,
        });
        await expect(
          other.getThreadPage(partner.id, thread.id),
        ).rejects.toMatchObject({ code: "not_found" });
        second = other.runPrivateConversation(
          principal.id,
          thread.id,
          human.messageId,
          "success",
          keyKind === "same" ? "first-claim-key" : "second-claim-key",
        );
        const observed = await Promise.race([
          secondStarted.then(() => "redispatched"),
          second.then(
            () => "unexpected-success",
            (error) => `rejected:${error.code}`,
          ),
          new Promise<string>((resolve) =>
            setTimeout(() => resolve("timeout"), 3_000),
          ),
        ]);
        const rows = await otherConnection.database
          .select({
            id: privateModelRuns.id,
            idempotencyKey: privateModelRuns.idempotencyKey,
            failureKind: privateModelRuns.failureKind,
          })
          .from(privateModelRuns)
          .where(
            and(
              eq(privateModelRuns.sourceMessageId, human.messageId),
              eq(privateModelRuns.fixtureNamespace, isolatedNamespace),
            ),
          );
        release();
        const outcomes = await Promise.allSettled([first, second]);
        expect(observed).toBe("rejected:conflict");
        expect(calls).toBe(1);
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({
          idempotencyKey: "first-claim-key",
          failureKind: "pending_execution",
        });
        expect(outcomes[0]?.status).toBe("fulfilled");
        expect(outcomes[1]?.status).toBe("rejected");
      } finally {
        release();
        await Promise.allSettled([
          ...(first ? [first] : []),
          ...(second ? [second] : []),
        ]);
        await otherConnection.close();
      }
    },
    20_000,
  );

  it("[EMO-ACTIVE-062-FENCE] does not report a different in-process key as a replay of an unknown result", async () => {
    let calls = 0;
    let signalStarted = () => {};
    let release = () => {};
    const started = new Promise<void>((resolve) => {
      signalStarted = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const adapter: ModelAdapter = {
      invoke: async () => {
        calls += 1;
        signalStarted();
        await gate;
        return { kind: "timeout" };
      },
    };
    const { principal, privateService } = await createLifecycleHarness(
      "coalesced-unknown",
      () => adapter,
    );
    const thread = await privateService.getOrCreateDailyThread(principal.id);
    const human = await privateService.appendHumanMessage(
      principal.id,
      thread.id,
      {
        text: "Held unknown result.",
        clientMessageId: `coalesced-${randomUUID()}`,
        expectedThreadVersion: thread.version,
      },
    );
    const first = privateService.runPrivateConversation(
      principal.id,
      thread.id,
      human.messageId,
      "success",
      "coalesced-first-key",
    );
    let second:
      ReturnType<typeof privateService.runPrivateConversation> | undefined;
    try {
      await started;
      second = privateService.runPrivateConversation(
        principal.id,
        thread.id,
        human.messageId,
        "success",
        "coalesced-other-key",
      );
      const rejected = expect(second).rejects.toMatchObject({
        code: "conflict",
      });
      release();
      const original = await first;
      await rejected;
      expect(original.conversationStatusRun).toMatchObject({
        failureKind: "delivery_unknown",
        retryable: false,
      });
      expect(calls).toBe(1);
    } finally {
      release();
      await Promise.allSettled([first, ...(second ? [second] : [])]);
    }
  }, 20_000);

  it("[EMO-ACTIVE-062-FENCE] does not reclaim a simulated interrupted started intent", async () => {
    let calls = 0;
    const adapter: ModelAdapter = {
      invoke: async () => {
        calls += 1;
        return { kind: "timeout" };
      },
    };
    const {
      principal,
      privateService,
      fixtureNamespace: isolatedNamespace,
    } = await createLifecycleHarness("crash-state", () => adapter);
    const thread = await privateService.getOrCreateDailyThread(principal.id);
    const human = await privateService.appendHumanMessage(
      principal.id,
      thread.id,
      {
        text: "A fictional interrupted operation.",
        clientMessageId: `crash-${randomUUID()}`,
        expectedThreadVersion: thread.version,
      },
    );
    await connection.database
      .update(privateModelRuns)
      .set({
        startedAt: new Date("2026-10-26T20:00:00Z"),
        idempotencyKey: "interrupted-key",
      })
      .where(
        and(
          eq(privateModelRuns.sourceMessageId, human.messageId),
          eq(privateModelRuns.fixtureNamespace, isolatedNamespace),
        ),
      );
    await expect(
      privateService.runPrivateConversation(
        principal.id,
        thread.id,
        human.messageId,
        "success",
        "interrupted-key",
      ),
    ).rejects.toMatchObject({ code: "conflict" });
    expect(calls).toBe(0);
    const next = await privateService.appendHumanMessage(
      principal.id,
      thread.id,
      {
        text: "I can keep writing.",
        clientMessageId: `crash-next-${randomUUID()}`,
        expectedThreadVersion: human.thread.version,
      },
    );
    expect(next.thread.messages.at(-1)).toMatchObject({
      id: next.messageId,
      authorType: "human",
    });
  });

  it("[EMO-ACTIVE-062-FENCE] retains a claimed operation after its worker process is killed", async () => {
    const testEnvironment = parseTestDatabaseEnvironment(process.env);
    let subsequentCalls = 0;
    const nextAdapter: ModelAdapter = {
      invoke: async () => {
        subsequentCalls += 1;
        return { kind: "timeout" };
      },
    };
    const {
      principal,
      privateService,
      fixtureNamespace: isolatedNamespace,
    } = await createLifecycleHarness("worker-crash");
    const otherConnection = createDatabaseConnection(testEnvironment);
    const other = createPrivateConversationService({
      database: otherConnection.database,
      fixtureNamespace: isolatedNamespace,
      privateLifecycleEnabled: true,
      cursorSecret: "active062-parent-cursor-secret-00000000000000000",
      modelAdapterFactory: () => nextAdapter,
    });
    let child: ChildProcess | undefined;
    let childExited:
      | Promise<{ code: number | null; signal: NodeJS.Signals | null }>
      | undefined;
    try {
      const thread = await privateService.getOrCreateDailyThread(principal.id);
      const human = await privateService.appendHumanMessage(
        principal.id,
        thread.id,
        {
          text: "A fictional message survives a worker crash.",
          clientMessageId: `worker-crash-${randomUUID()}`,
          expectedThreadVersion: thread.version,
        },
      );
      const key = "active062-worker-claim-key";
      child = fork(
        fileURLToPath(
          new URL(
            "./support/private-conversation-held-worker.ts",
            import.meta.url,
          ),
        ),
        [principal.id, thread.id, human.messageId, key],
        {
          execPath: process.execPath,
          execArgv: ["--import", "tsx"],
          stdio: ["ignore", "ignore", "ignore", "ipc"],
          env: {
            NODE_ENV: "test",
            APP_ENV: "test",
            APP_BASE_URL: process.env.APP_BASE_URL,
            LOG_LEVEL: "warn",
            DATABASE_URL: testEnvironment.DATABASE_URL,
            DEMO_FIXTURE_NAMESPACE: isolatedNamespace,
          },
        },
      );
      childExited = new Promise((resolve) => {
        child!.once("exit", (code, signal) => resolve({ code, signal }));
        child!.once("error", () => resolve({ code: null, signal: null }));
      });
      const barrier = await waitForHeldWorker(child);
      const readRows = () =>
        otherConnection.database
          .select({
            id: privateModelRuns.id,
            idempotencyKey: privateModelRuns.idempotencyKey,
            failureKind: privateModelRuns.failureKind,
            startedAt: privateModelRuns.startedAt,
            completedAt: privateModelRuns.completedAt,
          })
          .from(privateModelRuns)
          .where(
            and(
              eq(privateModelRuns.sourceMessageId, human.messageId),
              eq(privateModelRuns.ownerUserId, principal.id),
              eq(privateModelRuns.fixtureNamespace, isolatedNamespace),
            ),
          );
      const beforeCrash = await readRows();
      expect(beforeCrash).toHaveLength(1);
      expect(beforeCrash[0]).toMatchObject({
        id: barrier.operationId,
        idempotencyKey: key,
        failureKind: "pending_execution",
        startedAt: expect.any(Date),
        completedAt: null,
      });
      expect(child.kill("SIGKILL")).toBe(true);
      expect(await childExited).toEqual({ code: null, signal: "SIGKILL" });
      expect(await readRows()).toEqual(beforeCrash);
      const readback = await other.getThreadPage(principal.id, thread.id);
      expect(readback.conversationStatusRun).toMatchObject({
        id: barrier.operationId,
        failureKind: "pending_execution",
        pendingClaimed: true,
        retryable: false,
      });
      for (const retryKey of [key, "active062-worker-other-key"]) {
        await expect(
          other.runPrivateConversation(
            principal.id,
            thread.id,
            human.messageId,
            "success",
            retryKey,
          ),
        ).rejects.toMatchObject({ code: "conflict" });
      }
      expect(subsequentCalls).toBe(0);
      expect(await readRows()).toEqual(beforeCrash);
      const next = await other.appendHumanMessage(principal.id, thread.id, {
        text: "I can continue after the interruption.",
        clientMessageId: `worker-next-${randomUUID()}`,
        expectedThreadVersion: human.thread.version,
      });
      expect(next.thread.messages.at(-1)).toMatchObject({
        id: next.messageId,
        authorType: "human",
      });
    } finally {
      if (child?.pid && child.exitCode === null && child.signalCode === null) {
        child.kill("SIGKILL");
      }
      if (childExited) await childExited;
      await otherConnection.close();
    }
  }, 30_000);

  it("[EMO-ACTIVE-062-FENCE] preserves the latest message's intent when an older invocation completes", async () => {
    let signalStarted = () => {};
    let release = () => {};
    const started = new Promise<void>((resolve) => {
      signalStarted = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const adapter: ModelAdapter = {
      invoke: async (request) => {
        signalStarted();
        await gate;
        return {
          kind: "completed",
          output: validOutputFor(request),
          returnedModel: "fake/model",
          latencyMs: 1,
        };
      },
    };
    const { principal, privateService } = await createLifecycleHarness(
      "older-result",
      () => adapter,
    );
    const thread = await privateService.getOrCreateDailyThread(principal.id);
    const firstMessage = await privateService.appendHumanMessage(
      principal.id,
      thread.id,
      {
        text: "Earlier message",
        clientMessageId: `older-result-a-${randomUUID()}`,
        expectedThreadVersion: thread.version,
      },
    );
    const firstRun = privateService.runPrivateConversation(
      principal.id,
      thread.id,
      firstMessage.messageId,
      "success",
      "older-result-key",
    );
    try {
      await started;
      const next = await privateService.appendHumanMessage(
        principal.id,
        thread.id,
        {
          text: "Newer message",
          clientMessageId: `older-result-b-${randomUUID()}`,
          expectedThreadVersion: firstMessage.thread.version,
        },
      );
      release();
      const firstResult = await firstRun;
      expect(firstResult.runId).not.toBe(next.thread.latestRun?.id);
      expect(firstResult.latestRun).toMatchObject({
        sourceMessageId: next.messageId,
        failureKind: "pending_execution",
        pendingClaimed: false,
        retryable: true,
      });
    } finally {
      release();
      await Promise.allSettled([firstRun]);
    }
  }, 20_000);

  it("[EMO-ACTIVE-062-FENCE] finalizes a known local capacity denial without stranding the latest message", async () => {
    let calls = 0;
    let signalFirst = () => {};
    let signalSecond = () => {};
    let release = () => {};
    const firstStarted = new Promise<void>((resolve) => {
      signalFirst = resolve;
    });
    const secondStarted = new Promise<void>((resolve) => {
      signalSecond = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const adapter: ModelAdapter = {
      invoke: async (request) => {
        calls += 1;
        if (calls === 1) {
          signalFirst();
          await gate;
        } else if (calls === 2) {
          signalSecond();
          await gate;
        }
        return {
          kind: "completed",
          output: validOutputFor(request),
          returnedModel: "fake/model",
          latencyMs: 1,
        };
      },
    };
    const { principal, privateService } = await createLifecycleHarness(
      "capacity",
      () => adapter,
    );
    let first:
      ReturnType<typeof privateService.runPrivateConversation> | undefined;
    let second:
      ReturnType<typeof privateService.runPrivateConversation> | undefined;
    try {
      const thread = await privateService.getOrCreateDailyThread(principal.id);
      const a = await privateService.appendHumanMessage(
        principal.id,
        thread.id,
        {
          text: "First fictional message",
          clientMessageId: `capacity-a-${randomUUID()}`,
          expectedThreadVersion: thread.version,
        },
      );
      first = privateService.runPrivateConversation(
        principal.id,
        thread.id,
        a.messageId,
        "success",
        "capacity-first-key",
      );
      await firstStarted;
      const b = await privateService.appendHumanMessage(
        principal.id,
        thread.id,
        {
          text: "Second fictional message",
          clientMessageId: `capacity-b-${randomUUID()}`,
          expectedThreadVersion: a.thread.version,
        },
      );
      second = privateService.runPrivateConversation(
        principal.id,
        thread.id,
        b.messageId,
        "success",
        "capacity-second-key",
      );
      await secondStarted;
      const c = await privateService.appendHumanMessage(
        principal.id,
        thread.id,
        {
          text: "Third fictional message",
          clientMessageId: `capacity-c-${randomUUID()}`,
          expectedThreadVersion: b.thread.version,
        },
      );
      await expect(
        privateService.runPrivateConversation(
          principal.id,
          thread.id,
          c.messageId,
          "success",
          "capacity-third-key",
        ),
      ).rejects.toMatchObject({ code: "rate_limited" });
      const afterDenial = await privateService.getThreadPage(
        principal.id,
        thread.id,
      );
      expect(afterDenial.latestRun).toMatchObject({
        failureKind: "rate_limited",
        retryable: true,
      });
      const deniedReplay = await privateService.runPrivateConversation(
        principal.id,
        thread.id,
        c.messageId,
        "success",
        "capacity-third-key",
      );
      expect(deniedReplay.idempotencyStatus).toBe("replayed");
      expect(deniedReplay.runId).toBe(afterDenial.latestRun?.id);
      expect(calls).toBe(2);
      release();
      await Promise.allSettled([first, second]);
      const retried = await privateService.runPrivateConversation(
        principal.id,
        thread.id,
        c.messageId,
        "success",
        "capacity-third-new-key",
      );
      expect(retried.latestRun?.status).toBe("validated");
      expect(calls).toBe(3);
    } finally {
      release();
      await Promise.allSettled([
        ...(first ? [first] : []),
        ...(second ? [second] : []),
      ]);
    }
  }, 20_000);

  it("[EMO-ACTIVE-062-FENCE] keeps unknown Conversation status after a later Reflection", async () => {
    const adapter: ModelAdapter = {
      invoke: async (request) =>
        request.taskId === "AI-PRI-CONVERSE-001"
          ? {
              kind: "provider_error",
              reasonCode: "provider_delivery_unknown",
              retryable: false,
            }
          : {
              kind: "completed",
              output: validOutputFor(request),
              returnedModel: "fake/model",
              latencyMs: 1,
            },
    };
    const { principal, partner, privateService } = await createLifecycleHarness(
      "reflection-unknown",
      () => adapter,
    );
    const thread = await privateService.getOrCreateDailyThread(principal.id);
    const human = await privateService.appendHumanMessage(
      principal.id,
      thread.id,
      {
        text: "Unknown response followed by a reflection.",
        clientMessageId: `reflect-unknown-${randomUUID()}`,
        expectedThreadVersion: thread.version,
      },
    );
    await privateService.runPrivateConversation(
      principal.id,
      thread.id,
      human.messageId,
      "success",
      "unknown-reflect-key",
    );
    const reflection = await privateService.runPrivateReflection(
      principal.id,
      thread.id,
      human.messageId,
      "success",
      "reflection-later-key",
    );
    for (const current of [
      reflection,
      await privateService.getThread(principal.id, thread.id),
      await privateService.getThreadPage(principal.id, thread.id),
    ]) {
      expect(current.latestRun?.taskId).toBe("AI-PRI-REFLECT-001");
      expect(current.conversationStatusRun).toMatchObject({
        sourceMessageId: human.messageId,
        failureKind: "delivery_unknown",
        retryable: false,
      });
    }
    await expect(
      privateService.getThreadPage(partner.id, thread.id),
    ).rejects.toMatchObject({ code: "not_found" });
    const latest = await privateService.getThreadPage(principal.id, thread.id);
    const next = await privateService.appendHumanMessage(
      principal.id,
      thread.id,
      {
        text: "A newer source has its own response.",
        clientMessageId: `reflect-next-${randomUUID()}`,
        expectedThreadVersion: latest.version,
      },
    );
    const after = await privateService.getThreadPage(principal.id, thread.id);
    expect(after.conversationStatusRun).toMatchObject({
      sourceMessageId: next.messageId,
      failureKind: "pending_execution",
      pendingClaimed: false,
    });
  });

  it("[EMO-ACTIVE-062-FENCE] keeps claimed Conversation status while Reflection completes", async () => {
    let signalStarted = () => {};
    let release = () => {};
    const started = new Promise<void>((resolve) => {
      signalStarted = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const adapter: ModelAdapter = {
      invoke: async (request) => {
        if (request.taskId === "AI-PRI-CONVERSE-001") {
          signalStarted();
          await gate;
          return {
            kind: "provider_error",
            reasonCode: "provider_delivery_unknown",
            retryable: false,
          };
        }
        return {
          kind: "completed",
          output: validOutputFor(request),
          returnedModel: "fake/model",
          latencyMs: 1,
        };
      },
    };
    const { principal, privateService } = await createLifecycleHarness(
      "reflection-pending",
      () => adapter,
    );
    const thread = await privateService.getOrCreateDailyThread(principal.id);
    const human = await privateService.appendHumanMessage(
      principal.id,
      thread.id,
      {
        text: "A held response followed by a reflection.",
        clientMessageId: `reflect-pending-${randomUUID()}`,
        expectedThreadVersion: thread.version,
      },
    );
    const running = privateService.runPrivateConversation(
      principal.id,
      thread.id,
      human.messageId,
      "success",
      "claimed-reflect-key",
    );
    try {
      await started;
      const reflection = await privateService.runPrivateReflection(
        principal.id,
        thread.id,
        human.messageId,
        "success",
        "reflection-pending-key",
      );
      for (const current of [
        reflection,
        await privateService.getThread(principal.id, thread.id),
        await privateService.getThreadPage(principal.id, thread.id),
      ]) {
        expect(current.latestRun?.taskId).toBe("AI-PRI-REFLECT-001");
        expect(current.conversationStatusRun).toMatchObject({
          sourceMessageId: human.messageId,
          failureKind: "pending_execution",
          pendingClaimed: true,
          retryable: false,
        });
      }
    } finally {
      release();
      await Promise.allSettled([running]);
    }
  }, 20_000);

  it.each(["equal", "backward"])(
    "[EMO-ACTIVE-062-FENCE] does not let an older known failure hide an unknown result when the clock is %s",
    async (clockMode) => {
      let calls = 0;
      let nextId = 100;
      let currentTime = new Date("2026-10-26T20:00:00.000Z");
      const prefix = randomUUID().slice(0, 8);
      const adapter: ModelAdapter = {
        invoke: async () => {
          calls += 1;
          return calls === 1
            ? { kind: "rate_limited", retryAfterMs: 1_000 }
            : {
                kind: "provider_error",
                reasonCode: "provider_delivery_unknown",
                retryable: false,
              };
        },
      };
      const { principal, fixtureNamespace: isolatedNamespace } =
        await createLifecycleHarness("tied-runs");
      const privateService = createPrivateConversationService({
        database: connection.database,
        fixtureNamespace: isolatedNamespace,
        privateLifecycleEnabled: true,
        cursorSecret: "active062-tied-cursor-secret-00000000000000000",
        now: () => currentTime,
        createId: () =>
          `${prefix}-0000-4000-8000-${(nextId--).toString(16).padStart(12, "0")}`,
        modelAdapterFactory: () => adapter,
      });
      const thread = await privateService.getOrCreateDailyThread(principal.id);
      const human = await privateService.appendHumanMessage(
        principal.id,
        thread.id,
        {
          text: "A fictional equal-time retry.",
          clientMessageId: `tied-${randomUUID()}`,
          expectedThreadVersion: thread.version,
        },
      );
      const first = await privateService.runPrivateConversation(
        principal.id,
        thread.id,
        human.messageId,
        "success",
        "tied-first-key",
      );
      if (clockMode === "backward")
        currentTime = new Date("2026-10-25T20:00:00.000Z");
      const second = await privateService.runPrivateConversation(
        principal.id,
        thread.id,
        human.messageId,
        "success",
        "tied-second-key",
      );
      expect(first.runId > second.runId).toBe(true);
      for (const current of [
        second,
        await privateService.getThread(principal.id, thread.id),
        await privateService.getThreadPage(principal.id, thread.id),
      ]) {
        expect(current.conversationStatusRun).toMatchObject({
          id: second.runId,
          failureKind: "delivery_unknown",
          retryable: false,
        });
        if (current.latestRun?.id === first.runId) {
          expect(current.latestRun.retryable).toBe(false);
        }
      }
      expect(calls).toBe(2);
    },
  );

  it.each(["eligible", "withdrawn"])(
    "[EMO-ACTIVE-062-FENCE] replays an older receipt but refuses a new operation after a later %s human message",
    async (laterState) => {
      let calls = 0;
      const adapter: ModelAdapter = {
        invoke: async (request) => {
          calls += 1;
          return calls === 1
            ? { kind: "rate_limited", retryAfterMs: 1_000 }
            : {
                kind: "completed",
                output: validOutputFor(request),
                returnedModel: "fake/model",
                latencyMs: 1,
              };
        },
      };
      const { principal, privateService } = await createLifecycleHarness(
        "latest-trigger",
        () => adapter,
      );
      const thread = await privateService.getOrCreateDailyThread(principal.id);
      const old = await privateService.appendHumanMessage(
        principal.id,
        thread.id,
        {
          text: "Earlier message",
          clientMessageId: `latest-old-${randomUUID()}`,
          expectedThreadVersion: thread.version,
        },
      );
      const failed = await privateService.runPrivateConversation(
        principal.id,
        thread.id,
        old.messageId,
        "success",
        "latest-old-key",
      );
      expect(failed.latestRun).toMatchObject({
        failureKind: "rate_limited",
        retryable: true,
      });
      const newer = await privateService.appendHumanMessage(
        principal.id,
        thread.id,
        {
          text: "Later message",
          clientMessageId: `latest-new-${randomUUID()}`,
          expectedThreadVersion: failed.version,
        },
      );
      if (laterState === "withdrawn") {
        const message = newer.thread.messages.find(
          (item) => item.id === newer.messageId,
        );
        if (!message) throw new Error("Expected the fictional later message.");
        await privateService.withdrawMessageFutureUse(
          principal.id,
          message.id,
          {
            effectPreviewVersion:
              privateFutureUseWithdrawalEffectPreviewVersion,
            expectedThreadId: thread.id,
            expectedMessageVersion: message.version,
            expectedFutureModelUseState: "eligible",
            expectedFutureModelUseVersion: message.futureModelUseVersion,
            expectedEligibilityEpoch: newer.thread.eligibilityEpoch,
          },
          "latest-withdraw-key",
        );
      }
      const replay = await privateService.runPrivateConversation(
        principal.id,
        thread.id,
        old.messageId,
        "success",
        "latest-old-key",
      );
      expect(replay.runId).toBe(failed.runId);
      expect(replay.idempotencyStatus).toBe("replayed");
      await expect(
        privateService.runPrivateConversation(
          principal.id,
          thread.id,
          old.messageId,
          "success",
          "latest-old-new-key",
        ),
      ).rejects.toMatchObject({ code: "stale_version" });
      const current = await privateService.getThreadPage(
        principal.id,
        thread.id,
      );
      expect(current.conversationStatusRun).toMatchObject({
        sourceMessageId: newer.messageId,
        failureKind: "pending_execution",
        pendingClaimed: false,
        retryable: laterState === "eligible",
      });
      expect(
        current.messages.filter(
          (message) => message.authorType === "private_ai",
        ),
      ).toHaveLength(0);
      expect(calls).toBe(1);
    },
  );

  it("[EMO-ACTIVE-062-FENCE] rejects a new claim when a later message wins after source selection", async () => {
    const adapter = createFakeModelAdapter({ fixture: "rate_limited" });
    const invoke = vi.spyOn(adapter, "invoke");
    const race: {
      service?: ReturnType<typeof createPrivateConversationService>;
    } = {};
    let advanced = false;
    let armed = false;
    const sourceReader = async (
      ...args: Parameters<
        typeof readPrivateConversationExactSourceSelectionUsing
      >
    ) => {
      const selection = await readPrivateConversationExactSourceSelectionUsing(
        ...args,
      );
      if (armed && !advanced) {
        advanced = true;
        await race.service!.appendHumanMessage(
          selection.fence.ownerUserId,
          selection.fence.threadId,
          {
            text: "A later message wins the claim race.",
            clientMessageId: `latest-race-${randomUUID()}`,
            expectedThreadVersion: selection.fence.threadVersion,
          },
        );
      }
      return selection;
    };
    const harness = await createIsolatedConversationHarness(
      "latest-claim-race",
      undefined,
      () => adapter,
      undefined,
      { privateConversationExactSourceReader: sourceReader },
    );
    const service = harness.privateService;
    race.service = service;
    const thread = await service.getOrCreateDailyThread(harness.principal.id);
    const first = await service.appendHumanMessage(
      harness.principal.id,
      thread.id,
      {
        text: "Earlier selected message.",
        clientMessageId: `latest-selected-${randomUUID()}`,
        expectedThreadVersion: thread.version,
      },
    );
    const failed = await service.runPrivateConversation(
      harness.principal.id,
      thread.id,
      first.messageId,
      "rate_limited",
      "latest-race-first-key",
    );
    expect(failed.latestRun?.failureKind).toBe("rate_limited");
    armed = true;
    await expect(
      service.runPrivateConversation(
        harness.principal.id,
        thread.id,
        first.messageId,
        "success",
        "latest-race-key",
      ),
    ).rejects.toMatchObject({ code: "stale_version" });
    const original = await connection.database
      .select({ failureKind: privateModelRuns.failureKind })
      .from(privateModelRuns)
      .where(
        and(
          eq(privateModelRuns.sourceMessageId, first.messageId),
          eq(privateModelRuns.fixtureNamespace, harness.fixtureNamespace),
        ),
      );
    expect(original).toEqual([{ failureKind: "rate_limited" }]);
    expect(invoke).toHaveBeenCalledTimes(1);
  });

  it("[EMO-ACTIVE-062-FENCE] refuses a new Conversation retry after a visible Reflection answered the trigger", async () => {
    let calls = 0;
    const adapter: ModelAdapter = {
      invoke: async (request) => {
        calls += 1;
        return calls === 1
          ? { kind: "rate_limited", retryAfterMs: 1_000 }
          : {
              kind: "completed",
              output: validOutputFor(request),
              returnedModel: "fake/model",
              latencyMs: 1,
            };
      },
    };
    const { principal, privateService } = await createLifecycleHarness(
      "reply-before-retry",
      () => adapter,
    );
    const thread = await privateService.getOrCreateDailyThread(principal.id);
    const human = await privateService.appendHumanMessage(
      principal.id,
      thread.id,
      {
        text: "One fictional trigger.",
        clientMessageId: `reply-before-${randomUUID()}`,
        expectedThreadVersion: thread.version,
      },
    );
    const failed = await privateService.runPrivateConversation(
      principal.id,
      thread.id,
      human.messageId,
      "success",
      "reply-before-first-key",
    );
    const reflection = await privateService.runPrivateReflection(
      principal.id,
      thread.id,
      human.messageId,
      "success",
      "reply-before-reflect-key",
    );
    expect(reflection.latestRun).toMatchObject({
      taskId: "AI-PRI-REFLECT-001",
      status: "validated",
    });
    expect(
      reflection.messages.filter(
        (message) => message.authorType === "private_ai",
      ),
    ).toHaveLength(1);
    for (const current of [
      reflection,
      await privateService.getThread(principal.id, thread.id),
      await privateService.getThreadPage(principal.id, thread.id),
    ]) {
      expect(current.conversationStatusRun).toMatchObject({
        failureKind: "rate_limited",
        retryable: false,
      });
    }
    const replay = await privateService.runPrivateConversation(
      principal.id,
      thread.id,
      human.messageId,
      "success",
      "reply-before-first-key",
    );
    expect(replay.runId).toBe(failed.runId);
    await expect(
      privateService.runPrivateConversation(
        principal.id,
        thread.id,
        human.messageId,
        "success",
        "reply-before-new-key",
      ),
    ).rejects.toMatchObject({ code: "invalid_transition" });
    expect(calls).toBe(2);
    const current = await privateService.getThreadPage(principal.id, thread.id);
    expect(
      current.messages.filter((message) => message.authorType === "private_ai"),
    ).toHaveLength(1);
  });

  it("[EMO-ACTIVE-062-FENCE] preserves a current-source retry when an earlier trigger has a visible reply", async () => {
    let conversationCalls = 0;
    const adapter: ModelAdapter = {
      invoke: async (request) => {
        if (
          request.taskId === "AI-PRI-CONVERSE-001" &&
          ++conversationCalls === 1
        )
          return { kind: "rate_limited", retryAfterMs: 1_000 };
        return {
          kind: "completed",
          output: validOutputFor(request),
          returnedModel: "fake/model",
          latencyMs: 1,
        };
      },
    };
    const { principal, privateService } = await createLifecycleHarness(
      "other-trigger-reply",
      () => adapter,
    );
    const thread = await privateService.getOrCreateDailyThread(principal.id);
    const first = await privateService.appendHumanMessage(
      principal.id,
      thread.id,
      {
        text: "Earlier trigger",
        clientMessageId: `other-reply-a-${randomUUID()}`,
        expectedThreadVersion: thread.version,
      },
    );
    const reflection = await privateService.runPrivateReflection(
      principal.id,
      thread.id,
      first.messageId,
      "success",
      "other-reply-reflection-key",
    );
    const current = await privateService.appendHumanMessage(
      principal.id,
      thread.id,
      {
        text: "Current trigger",
        clientMessageId: `other-reply-b-${randomUUID()}`,
        expectedThreadVersion: reflection.version,
      },
    );
    const failed = await privateService.runPrivateConversation(
      principal.id,
      thread.id,
      current.messageId,
      "success",
      "other-reply-first-key",
    );
    expect(failed.conversationStatusRun).toMatchObject({
      failureKind: "rate_limited",
      retryable: true,
    });
    const recovered = await privateService.runPrivateConversation(
      principal.id,
      thread.id,
      current.messageId,
      "success",
      "other-reply-second-key",
    );
    expect(recovered.conversationStatusRun).toMatchObject({
      status: "validated",
    });
    expect(conversationCalls).toBe(2);
  });

  it("[EMO-ACTIVE-062-FENCE] does not bypass a safety signal with a fresh Conversation key", async () => {
    let calls = 0;
    const adapter: ModelAdapter = {
      invoke: async (request) => {
        calls += 1;
        return {
          kind: "completed",
          output: {
            ...validOutputFor(request),
            safetyCheckRequested: calls === 1,
          },
          returnedModel: "fake/model",
          latencyMs: 1,
        };
      },
    };
    const { principal, privateService } = await createLifecycleHarness(
      "safety-retry",
      () => adapter,
    );
    const thread = await privateService.getOrCreateDailyThread(principal.id);
    const human = await privateService.appendHumanMessage(
      principal.id,
      thread.id,
      {
        text: "A fictional safety-sensitive message.",
        clientMessageId: `safety-retry-${randomUUID()}`,
        expectedThreadVersion: thread.version,
      },
    );
    const first = await privateService.runPrivateConversation(
      principal.id,
      thread.id,
      human.messageId,
      "success",
      "safety-first-key",
    );
    expect(first.conversationStatusRun).toMatchObject({
      failureKind: "safety_signal",
      retryable: false,
    });
    const replay = await privateService.runPrivateConversation(
      principal.id,
      thread.id,
      human.messageId,
      "success",
      "safety-first-key",
    );
    expect(replay.runId).toBe(first.runId);
    await expect(
      privateService.runPrivateConversation(
        principal.id,
        thread.id,
        human.messageId,
        "success",
        "safety-other-key",
      ),
    ).rejects.toMatchObject({ code: "invalid_transition" });
    expect(calls).toBe(1);
    const next = await privateService.appendHumanMessage(
      principal.id,
      thread.id,
      {
        text: "A new fictional human message.",
        clientMessageId: `safety-next-${randomUUID()}`,
        expectedThreadVersion: first.version,
      },
    );
    expect(next.thread.messages.at(-1)).toMatchObject({
      id: next.messageId,
      authorType: "human",
    });
  });

  it.each([
    "safety_signal",
    "provider_attempt_terminal",
    "provider_incomplete",
  ] as const)(
    "[EMO-ACTIVE-062-FENCE] preserves %s ahead of an older retryable failure after clock rollback",
    async (failureKind) => {
      let calls = 0;
      let currentTime = new Date("2026-10-26T20:00:00.000Z");
      const adapter: ModelAdapter = {
        invoke: async (request) => {
          calls += 1;
          if (calls === 1) return { kind: "rate_limited", retryAfterMs: 1_000 };
          if (failureKind === "provider_attempt_terminal")
            return {
              kind: "provider_error",
              reasonCode: "provider_invalid_response",
              retryable: false,
            };
          if (failureKind === "provider_incomplete")
            return { kind: "incomplete", reasonCode: "content_filter" };
          return {
            kind: "completed",
            output: {
              ...validOutputFor(request),
              safetyCheckRequested: true,
            },
            returnedModel: "fake/model",
            latencyMs: 1,
          };
        },
      };
      const { principal, fixtureNamespace: isolatedNamespace } =
        await createLifecycleHarness("safety-clock");
      const privateService = createPrivateConversationService({
        database: connection.database,
        fixtureNamespace: isolatedNamespace,
        privateLifecycleEnabled: true,
        cursorSecret: "active062-safety-cursor-secret-000000000000000",
        now: () => currentTime,
        modelAdapterFactory: () => adapter,
      });
      const thread = await privateService.getOrCreateDailyThread(principal.id);
      const human = await privateService.appendHumanMessage(
        principal.id,
        thread.id,
        {
          text: "A fictional safety-sensitive trigger.",
          clientMessageId: `safety-clock-${randomUUID()}`,
          expectedThreadVersion: thread.version,
        },
      );
      await privateService.runPrivateConversation(
        principal.id,
        thread.id,
        human.messageId,
        "success",
        "safety-clock-first-key",
      );
      currentTime = new Date("2026-10-25T20:00:00.000Z");
      const safety = await privateService.runPrivateConversation(
        principal.id,
        thread.id,
        human.messageId,
        "success",
        "safety-clock-second-key",
      );
      for (const current of [
        safety,
        await privateService.getThread(principal.id, thread.id),
        await privateService.getThreadPage(principal.id, thread.id),
      ]) {
        expect(current.conversationStatusRun).toMatchObject({
          id: safety.runId,
          failureKind,
          retryable: false,
        });
      }
      await expect(
        privateService.runPrivateConversation(
          principal.id,
          thread.id,
          human.messageId,
          "success",
          "safety-clock-third-key",
        ),
      ).rejects.toMatchObject({ code: "invalid_transition" });
      expect(calls).toBe(2);
    },
  );

  it("[EMO-ACTIVE-062-FENCE] preserves a known non-retryable provider failure without calling it unknown", async () => {
    let calls = 0;
    const adapter: ModelAdapter = {
      invoke: async () => {
        calls += 1;
        return {
          kind: "provider_error",
          reasonCode: "provider_invalid_response",
          retryable: false,
        };
      },
    };
    const { principal, privateService } = await createLifecycleHarness(
      "terminal-provider",
      () => adapter,
    );
    const thread = await privateService.getOrCreateDailyThread(principal.id);
    const human = await privateService.appendHumanMessage(
      principal.id,
      thread.id,
      {
        text: "A fictional completed response was rejected.",
        clientMessageId: `terminal-provider-${randomUUID()}`,
        expectedThreadVersion: thread.version,
      },
    );
    const failed = await privateService.runPrivateConversation(
      principal.id,
      thread.id,
      human.messageId,
      "success",
      "terminal-provider-first-key",
    );
    for (const current of [
      failed,
      await privateService.getThread(principal.id, thread.id),
      await privateService.getThreadPage(principal.id, thread.id),
    ]) {
      expect(current.conversationStatusRun).toMatchObject({
        failureKind: "provider_attempt_terminal",
        retryable: false,
      });
    }
    const replay = await privateService.runPrivateConversation(
      principal.id,
      thread.id,
      human.messageId,
      "success",
      "terminal-provider-first-key",
    );
    expect(replay.runId).toBe(failed.runId);
    await expect(
      privateService.runPrivateConversation(
        principal.id,
        thread.id,
        human.messageId,
        "success",
        "terminal-provider-new-key",
      ),
    ).rejects.toMatchObject({ code: "invalid_transition" });
    expect(calls).toBe(1);
  });

  it.each(["content_filter", "unknown"])(
    "[EMO-ACTIVE-062-FENCE] does not bypass non-retryable incomplete output: %s",
    async (reasonCode) => {
      let calls = 0;
      const adapter: ModelAdapter = {
        invoke: async () => {
          calls += 1;
          return {
            kind: "incomplete",
            reasonCode: reasonCode as "content_filter" | "unknown",
          };
        },
      };
      const { principal, privateService } = await createLifecycleHarness(
        "incomplete-stop",
        () => adapter,
      );
      const thread = await privateService.getOrCreateDailyThread(principal.id);
      const human = await privateService.appendHumanMessage(
        principal.id,
        thread.id,
        {
          text: "A fictional incomplete response.",
          clientMessageId: `incomplete-stop-${randomUUID()}`,
          expectedThreadVersion: thread.version,
        },
      );
      const first = await privateService.runPrivateConversation(
        principal.id,
        thread.id,
        human.messageId,
        "success",
        "incomplete-first-key",
      );
      expect(first.conversationStatusRun).toMatchObject({
        failureKind: "provider_incomplete",
        retryable: false,
      });
      const replay = await privateService.runPrivateConversation(
        principal.id,
        thread.id,
        human.messageId,
        "success",
        "incomplete-first-key",
      );
      expect(replay.runId).toBe(first.runId);
      await expect(
        privateService.runPrivateConversation(
          principal.id,
          thread.id,
          human.messageId,
          "success",
          "incomplete-other-key",
        ),
      ).rejects.toMatchObject({ code: "invalid_transition" });
      expect(calls).toBe(1);
    },
  );

  it("[EMO-ACTIVE-062-FENCE] retains the existing explicit retry for output-token exhaustion", async () => {
    let calls = 0;
    const adapter: ModelAdapter = {
      invoke: async (request) => {
        calls += 1;
        return calls === 1
          ? { kind: "incomplete", reasonCode: "max_output_tokens" }
          : {
              kind: "completed",
              output: validOutputFor(request),
              returnedModel: "fake/model",
              latencyMs: 1,
            };
      },
    };
    const { principal, privateService } = await createLifecycleHarness(
      "output-limit-retry",
      () => adapter,
    );
    const thread = await privateService.getOrCreateDailyThread(principal.id);
    const human = await privateService.appendHumanMessage(
      principal.id,
      thread.id,
      {
        text: "A fictional output-limit retry.",
        clientMessageId: `output-limit-${randomUUID()}`,
        expectedThreadVersion: thread.version,
      },
    );
    const failed = await privateService.runPrivateConversation(
      principal.id,
      thread.id,
      human.messageId,
      "success",
      "output-limit-first-key",
    );
    expect(failed.conversationStatusRun).toMatchObject({
      failureKind: "max_output_tokens",
      retryable: true,
    });
    const retried = await privateService.runPrivateConversation(
      principal.id,
      thread.id,
      human.messageId,
      "success",
      "output-limit-second-key",
    );
    expect(retried.conversationStatusRun).toMatchObject({
      status: "validated",
    });
    expect(calls).toBe(2);
  });

  async function assertHistoricalAmbiguousFailure(failureKind: string) {
    let calls = 0;
    const adapter: ModelAdapter = {
      invoke: async (request) => {
        calls += 1;
        return {
          kind: "completed",
          output: validOutputFor(request),
          returnedModel: "fake/model",
          latencyMs: 1,
        };
      },
    };
    const {
      principal,
      privateService,
      fixtureNamespace: isolatedNamespace,
    } = await createLifecycleHarness("legacy-provider", () => adapter);
    const thread = await privateService.getOrCreateDailyThread(principal.id);
    const human = await privateService.appendHumanMessage(
      principal.id,
      thread.id,
      {
        text: "A fictional historical failure.",
        clientMessageId: `legacy-provider-${randomUUID()}`,
        expectedThreadVersion: thread.version,
      },
    );
    const [historical] = await connection.database
      .update(privateModelRuns)
      .set({
        idempotencyKey: "legacy-provider-first-key",
        createdAt: new Date("2026-10-26T20:00:00Z"),
        startedAt: new Date("2026-10-26T20:00:00Z"),
        completedAt: new Date("2026-10-26T20:00:01Z"),
        inputManifestHash: "0".repeat(64),
        failureKind,
      })
      .where(
        and(
          eq(privateModelRuns.sourceMessageId, human.messageId),
          eq(privateModelRuns.fixtureNamespace, isolatedNamespace),
        ),
      )
      .returning();
    expect(historical).toBeDefined();
    const laterKnownId = randomUUID();
    await connection.database.insert(privateModelRuns).values({
      ...historical!,
      id: laterKnownId,
      idempotencyKey: "legacy-provider-later-key",
      createdAt: new Date("2026-10-27T20:00:00Z"),
      startedAt: new Date("2026-10-27T20:00:00Z"),
      completedAt: new Date("2026-10-27T20:00:01Z"),
      failureKind: "rate_limited",
    });
    for (const current of [
      await privateService.getThread(principal.id, thread.id),
      await privateService.getThreadPage(principal.id, thread.id),
    ]) {
      expect(current.conversationStatusRun).toMatchObject({
        failureKind,
        retryable: false,
      });
      expect(current.latestRun).toMatchObject({
        id: laterKnownId,
        failureKind: "rate_limited",
        retryable: false,
      });
    }
    const history = await privateService.getRunHistoryPage(
      principal.id,
      thread.id,
    );
    expect(history.runs.find((run) => run.id === historical!.id)).toMatchObject(
      {
        failureKind,
        retryable: false,
      },
    );
    const replay = await privateService.runPrivateConversation(
      principal.id,
      thread.id,
      human.messageId,
      "success",
      "legacy-provider-first-key",
    );
    expect(replay.runId).toBe(historical!.id);
    await expect(
      privateService.runPrivateConversation(
        principal.id,
        thread.id,
        human.messageId,
        "success",
        "legacy-provider-new-key",
      ),
    ).rejects.toMatchObject({ code: "conflict" });
    const [unchanged] = await connection.database
      .select()
      .from(privateModelRuns)
      .where(eq(privateModelRuns.id, historical!.id));
    expect(unchanged).toEqual(historical);
    expect(calls).toBe(0);
    const next = await privateService.appendHumanMessage(
      principal.id,
      thread.id,
      {
        text: "I can continue with a new message.",
        clientMessageId: `legacy-provider-next-${randomUUID()}`,
        expectedThreadVersion: human.thread.version,
      },
    );
    const nextRun = await privateService.runPrivateConversation(
      principal.id,
      thread.id,
      next.messageId,
      "success",
      "legacy-provider-next-key",
    );
    expect(nextRun.conversationStatusRun?.status).toBe("validated");
    expect(calls).toBe(1);
  }

  it.each(["provider_error", "timeout", "model_invocation_already_reserved"])(
    "[EMO-ACTIVE-062-FENCE] holds ambiguous historical %s without rewriting it or blocking a new message",
    assertHistoricalAmbiguousFailure,
  );

  it.each(["timeout", "model_invocation_already_reserved"])(
    "[EMO-ACTIVE-062-FENCE] rechecks historical %s under the thread lock after the earlier precheck",
    async (failureKind) => {
      let releaseCompiler = () => {};
      let compilerReached = false;
      let calls = 0;
      const compilerGate = new Promise<void>((resolve) => {
        releaseCompiler = resolve;
      });
      const adapter: ModelAdapter = {
        invoke: async (request) => {
          calls += 1;
          return {
            kind: "completed",
            output: validOutputFor(request),
            returnedModel: "fake/model",
            latencyMs: 1,
          };
        },
      };
      const {
        principal,
        privateService,
        fixtureNamespace: isolatedNamespace,
      } = await createLifecycleHarness("legacy-lock-recheck");
      const workerConnection = createDatabaseConnection(environment);
      const worker = createPrivateConversationService({
        database: workerConnection.database,
        fixtureNamespace: isolatedNamespace,
        privateLifecycleEnabled: true,
        cursorSecret: "active062-historical-lock-cursor-secret-00000000000",
        modelAdapterFactory: () => adapter,
        privateLivingMemoryConsumerMode: "shadow",
        privatePersonalProjectionCompiler: async () => {
          compilerReached = true;
          await compilerGate;
          throw new Error("Fictional shadow compiler failure after the gate.");
        },
      });
      let running: ReturnType<typeof worker.runPrivateConversation> | undefined;
      try {
        const thread = await privateService.getOrCreateDailyThread(
          principal.id,
        );
        const human = await privateService.appendHumanMessage(
          principal.id,
          thread.id,
          {
            text: "A fictional historical source at the lock boundary.",
            clientMessageId: `legacy-lock-${randomUUID()}`,
            expectedThreadVersion: thread.version,
          },
        );
        const [pending] = await connection.database
          .select()
          .from(privateModelRuns)
          .where(
            and(
              eq(privateModelRuns.sourceMessageId, human.messageId),
              eq(privateModelRuns.fixtureNamespace, isolatedNamespace),
            ),
          );
        expect(pending?.failureKind).toBe("pending_execution");

        running = worker.runPrivateConversation(
          principal.id,
          thread.id,
          human.messageId,
          "success",
          "historical-lock-new-key",
        );
        // Attach a handler immediately so a premature rejection is observable.
        const outcome = running.then(
          (value) => ({ kind: "completed" as const, value }),
          (error: unknown) => ({ kind: "rejected" as const, error }),
        );
        await expect.poll(() => compilerReached, { timeout: 5_000 }).toBe(true);

        // The compiler gate is after priorRuns but before the worker's thread
        // transaction. Commit the fictional historical state on another pool.
        const historical = await connection.database.transaction(async (tx) => {
          await tx.execute(sql`
            select id from private_threads
            where id = ${thread.id}
              and owner_user_id = ${principal.id}
              and fixture_namespace = ${isolatedNamespace}
            for update
          `);
          const [updated] = await tx
            .update(privateModelRuns)
            .set({
              idempotencyKey: "historical-lock-original-key",
              failureKind,
              startedAt: new Date("2026-10-26T20:00:00Z"),
              completedAt: new Date("2026-10-26T20:00:01Z"),
              inputManifestHash: "0".repeat(64),
            })
            .where(eq(privateModelRuns.id, pending!.id))
            .returning();
          if (!updated) throw new Error("Expected the fictional intent row.");
          return updated;
        });

        releaseCompiler();
        expect(await outcome).toMatchObject({
          kind: "rejected",
          error: { code: "conflict" },
        });
        expect(calls).toBe(0);
        const [unchanged] = await connection.database
          .select()
          .from(privateModelRuns)
          .where(eq(privateModelRuns.id, historical.id));
        expect(unchanged).toEqual(historical);
        const replay = await worker.runPrivateConversation(
          principal.id,
          thread.id,
          human.messageId,
          "success",
          "historical-lock-original-key",
        );
        expect(replay.runId).toBe(historical.id);
        expect(replay.idempotencyStatus).toBe("replayed");
        expect(calls).toBe(0);
      } finally {
        releaseCompiler();
        if (running) await Promise.allSettled([running]);
        await workerConnection.close();
      }
    },
    20_000,
  );

  it("[EMO-ACTIVE-062-FENCE] permits a fresh key after a known pre-invocation factory failure", async () => {
    let factoryCalls = 0;
    let providerCalls = 0;
    const { principal, fixtureNamespace: isolatedNamespace } =
      await createLifecycleHarness("factory-retry");
    const privateService = createPrivateConversationService({
      database: connection.database,
      fixtureNamespace: isolatedNamespace,
      privateLifecycleEnabled: true,
      cursorSecret: "active062-factory-cursor-secret-000000000000000",
      modelAdapterFactory: () => {
        factoryCalls += 1;
        if (factoryCalls === 1)
          throw new Error("fictional pre-invocation factory failure");
        return {
          invoke: async (request) => {
            providerCalls += 1;
            return {
              kind: "completed",
              output: validOutputFor(request),
              returnedModel: "fake/model",
              latencyMs: 1,
            };
          },
        };
      },
    });
    const thread = await privateService.getOrCreateDailyThread(principal.id);
    const human = await privateService.appendHumanMessage(
      principal.id,
      thread.id,
      {
        text: "A fictional setup failure.",
        clientMessageId: `factory-retry-${randomUUID()}`,
        expectedThreadVersion: thread.version,
      },
    );
    const failed = await privateService.runPrivateConversation(
      principal.id,
      thread.id,
      human.messageId,
      "success",
      "factory-first-key",
    );
    expect(failed.conversationStatusRun).toMatchObject({
      failureKind: "provider_setup_unavailable",
      retryable: true,
    });
    expect(providerCalls).toBe(0);
    const retried = await privateService.runPrivateConversation(
      principal.id,
      thread.id,
      human.messageId,
      "success",
      "factory-second-key",
    );
    expect(retried.conversationStatusRun).toMatchObject({
      status: "validated",
    });
    expect(providerCalls).toBe(1);
  });

  it.each([
    "provider_error",
    "timeout",
    "model_invocation_already_reserved",
  ] as const)(
    "[EMO-ACTIVE-062-FENCE] holds an ambiguous Reflection %s without redispatch",
    async (failureKind) => {
      let calls = 0;
      const adapter: ModelAdapter = {
        invoke: async () => {
          calls += 1;
          if (failureKind === "timeout") return { kind: "timeout" };
          if (failureKind === "model_invocation_already_reserved") {
            throw new ModelInvocationAlreadyReservedError();
          }
          throw new Error("fictional Reflection failure");
        },
      };
      const { principal, fixtureNamespace } = await createLifecycleHarness(
        "reflection-provider",
      );
      let tick = Date.parse("2026-10-26T20:00:00Z");
      const privateService = createPrivateConversationService({
        database: connection.database,
        fixtureNamespace,
        privateLifecycleEnabled: true,
        cursorSecret: "active062-reflection-cursor-secret-0000000000000",
        now: () => new Date(tick++),
        modelAdapterFactory: () => adapter,
      });
      const thread = await privateService.getOrCreateDailyThread(principal.id);
      const human = await privateService.appendHumanMessage(
        principal.id,
        thread.id,
        {
          text: "A fictional Reflection source.",
          clientMessageId: `reflection-provider-${randomUUID()}`,
          expectedThreadVersion: thread.version,
        },
      );
      for (const key of ["reflection-provider-key", "reflection-new-key"]) {
        await expect(
          privateService.runPrivateReflection(
            principal.id,
            thread.id,
            human.messageId,
            "success",
            key,
          ),
        ).rejects.toMatchObject({ code: "delivery_unknown", retryable: false });
      }
      expect(calls).toBe(1);
      const page = await privateService.getThreadPage(principal.id, thread.id);
      expect(page.messages.map(({ authorType }) => authorType)).toEqual([
        "human",
      ]);
    },
  );

  it.each([
    ["owner", "same"],
    ["owner", "different"],
    ["partner", "same"],
    ["partner", "different"],
  ])(
    "[EMO-ACTIVE-063] returns the exact Reflection outcome for %s using a %s key after a newer message",
    async (role, keyKind) => {
      const { principal, partner, privateService } =
        await createLifecycleHarness("reflection-replay");
      const owner = role === "owner" ? principal : partner;
      const thread = await privateService.getOrCreateDailyThread(owner.id);
      const a = await privateService.appendHumanMessage(owner.id, thread.id, {
        text: "First fictional source",
        clientMessageId: `replay-a-${randomUUID()}`,
        expectedThreadVersion: thread.version,
      });
      const first = await privateService.runPrivateReflection(
        owner.id,
        thread.id,
        a.messageId,
        "success",
        "reflection-first-key",
      );
      expect(first.operationOutcome).toMatchObject({
        id: first.runId,
        sourceMessageId: a.messageId,
        taskId: "AI-PRI-REFLECT-001",
        status: "validated",
        failureKind: null,
      });
      const b = await privateService.appendHumanMessage(owner.id, thread.id, {
        text: "A newer fictional source",
        clientMessageId: `replay-b-${randomUUID()}`,
        expectedThreadVersion: first.version,
      });
      const replay = await privateService.runPrivateReflection(
        owner.id,
        thread.id,
        a.messageId,
        "success",
        keyKind === "same" ? "reflection-first-key" : "reflection-second-key",
      );
      expect(replay.idempotencyStatus).toBe("replayed");
      expect(replay.runId).toBe(first.runId);
      expect(replay.latestRun?.sourceMessageId).toBe(b.messageId);
      expect(replay.operationOutcome).toMatchObject({
        id: first.runId,
        sourceMessageId: a.messageId,
        taskId: "AI-PRI-REFLECT-001",
        status: "validated",
        failureKind: null,
        retryable: false,
      });
    },
  );

  it("[EMO-ACTIVE-063] replays the exact Reflection key before an unrelated validated result", async () => {
    const adapter = createFakeModelAdapter({ fixture: "success" });
    const invoke = vi.spyOn(adapter, "invoke");
    const { principal, privateService } = await createLifecycleHarness(
      "reflection-key-order",
      (fixture) =>
        fixture === "rate_limited"
          ? createFakeModelAdapter({ fixture })
          : adapter,
    );
    const thread = await privateService.getOrCreateDailyThread(principal.id);
    const human = await privateService.appendHumanMessage(
      principal.id,
      thread.id,
      {
        text: "Keep the original Reflection receipt.",
        clientMessageId: `reflection-key-order-${randomUUID()}`,
        expectedThreadVersion: thread.version,
      },
    );
    const first = await privateService.runPrivateReflection(
      principal.id,
      thread.id,
      human.messageId,
      "rate_limited",
      "reflection-earlier-key",
    );
    const second = await privateService.runPrivateReflection(
      principal.id,
      thread.id,
      human.messageId,
      "success",
      "reflection-later-key",
    );
    const replay = await privateService.runPrivateReflection(
      principal.id,
      thread.id,
      human.messageId,
      "success",
      "reflection-earlier-key",
    );
    expect(first.operationOutcome).toMatchObject({
      failureKind: "rate_limited",
      status: "withheld",
    });
    expect(second.operationOutcome).toMatchObject({ status: "validated" });
    expect(replay.runId).toBe(first.runId);
    expect(replay.operationOutcome).toMatchObject({
      id: first.runId,
      failureKind: "rate_limited",
      status: "withheld",
    });
    expect(invoke).toHaveBeenCalledTimes(1);
  });

  it("[EMO-ACTIVE-063] denies Reflection replay when future use is withdrawn after its initial source read", async () => {
    let calls = 0;
    const adapter: ModelAdapter = {
      invoke: async (request) => {
        calls += 1;
        return {
          kind: "completed",
          output: validOutputFor(request),
          returnedModel: "fake/model",
          latencyMs: 1,
        };
      },
    };
    const {
      principal,
      privateService,
      fixtureNamespace: isolatedNamespace,
    } = await createLifecycleHarness(
      "reflection-replay-withdraw",
      () => adapter,
    );
    const thread = await privateService.getOrCreateDailyThread(principal.id);
    const human = await privateService.appendHumanMessage(
      principal.id,
      thread.id,
      {
        text: "Fictional Reflection replay source.",
        clientMessageId: `reflection-replay-withdraw-${randomUUID()}`,
        expectedThreadVersion: thread.version,
      },
    );
    const first = await privateService.runPrivateReflection(
      principal.id,
      thread.id,
      human.messageId,
      "success",
      "reflection-replay-withdraw-key",
    );
    expect(first.operationOutcome).toMatchObject({ status: "validated" });
    const source = first.messages.find(
      (message) => message.id === human.messageId,
    );
    if (!source) throw new Error("Expected the fictional source.");

    let signalRead = () => {};
    let release = () => {};
    const sourceRead = new Promise<void>((resolve) => {
      signalRead = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const otherConnection = createDatabaseConnection(environment);
    const other = createPrivateConversationService({
      database: otherConnection.database,
      fixtureNamespace: isolatedNamespace,
      privateLifecycleEnabled: true,
      cursorSecret: "active063-replay-withdraw-cursor-secret-000000000000",
      modelAdapterFactory: () => adapter,
      privateReflectionMemoryCompiler: async () => {
        signalRead();
        await gate;
        return [];
      },
    });
    let replay: ReturnType<typeof other.runPrivateReflection> | undefined;
    try {
      replay = other.runPrivateReflection(
        principal.id,
        thread.id,
        human.messageId,
        "success",
        "reflection-replay-withdraw-key",
      );
      await sourceRead;
      await privateService.withdrawMessageFutureUse(
        principal.id,
        human.messageId,
        {
          effectPreviewVersion: privateFutureUseWithdrawalEffectPreviewVersion,
          expectedThreadId: thread.id,
          expectedMessageVersion: source.version,
          expectedFutureModelUseState: "eligible",
          expectedFutureModelUseVersion: source.futureModelUseVersion,
          expectedEligibilityEpoch: first.eligibilityEpoch,
        },
        "reflection-replay-withdraw-action",
      );
      release();
      await expect(replay).rejects.toMatchObject({ code: "not_found" });
      expect(calls).toBe(1);
    } finally {
      release();
      if (replay) await Promise.allSettled([replay]);
      await otherConnection.close();
    }
  });

  it("[EMO-ACTIVE-063] reports a withdrawn Reflection source as non-retryable after a held rate limit", async () => {
    let signalStarted = () => {};
    let release = () => {};
    let calls = 0;
    const started = new Promise<void>((resolve) => {
      signalStarted = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const adapter: ModelAdapter = {
      invoke: async () => {
        calls += 1;
        signalStarted();
        await gate;
        return { kind: "rate_limited", retryAfterMs: 1_000 };
      },
    };
    const {
      principal,
      privateService,
      fixtureNamespace: isolatedNamespace,
    } = await createLifecycleHarness("reflection-held-withdraw", () => adapter);
    const thread = await privateService.getOrCreateDailyThread(principal.id);
    const human = await privateService.appendHumanMessage(
      principal.id,
      thread.id,
      {
        text: "Fictional Reflection rate limit source.",
        clientMessageId: `reflection-held-withdraw-${randomUUID()}`,
        expectedThreadVersion: thread.version,
      },
    );
    const source = human.thread.messages.find(
      (message) => message.id === human.messageId,
    );
    if (!source) throw new Error("Expected the fictional source.");
    const otherConnection = createDatabaseConnection(environment);
    const other = createPrivateConversationService({
      database: otherConnection.database,
      fixtureNamespace: isolatedNamespace,
      privateLifecycleEnabled: true,
      cursorSecret: "active063-held-withdraw-cursor-secret-0000000000000",
    });
    let reflection:
      ReturnType<typeof privateService.runPrivateReflection> | undefined;
    try {
      reflection = privateService.runPrivateReflection(
        principal.id,
        thread.id,
        human.messageId,
        "success",
        "reflection-held-withdraw-key",
      );
      await started;
      await other.withdrawMessageFutureUse(
        principal.id,
        human.messageId,
        {
          effectPreviewVersion: privateFutureUseWithdrawalEffectPreviewVersion,
          expectedThreadId: thread.id,
          expectedMessageVersion: source.version,
          expectedFutureModelUseState: "eligible",
          expectedFutureModelUseVersion: source.futureModelUseVersion,
          expectedEligibilityEpoch: human.thread.eligibilityEpoch,
        },
        "reflection-held-withdraw-action",
      );
      release();
      const result = await reflection;
      expect(
        result.messages.find((message) => message.id === human.messageId),
      ).toMatchObject({
        futureModelUseState: "withdrawn",
        canStructure: false,
      });
      expect(result.operationOutcome).toMatchObject({
        sourceMessageId: human.messageId,
        status: "withheld",
        failureKind: "rate_limited",
        retryable: false,
      });
      expect(calls).toBe(1);
    } finally {
      release();
      if (reflection) await Promise.allSettled([reflection]);
      await otherConnection.close();
    }
  });

  it("[EMO-ACTIVE-063] does not reveal another owner's completed Reflection outcome", async () => {
    let calls = 0;
    const adapter: ModelAdapter = {
      invoke: async (request) => {
        calls += 1;
        return {
          kind: "completed",
          output: validOutputFor(request),
          returnedModel: "fake/model",
          latencyMs: 1,
        };
      },
    };
    const { principal, partner, privateService } = await createLifecycleHarness(
      "reflection-other-owner",
      () => adapter,
    );
    const thread = await privateService.getOrCreateDailyThread(principal.id);
    const human = await privateService.appendHumanMessage(
      principal.id,
      thread.id,
      {
        text: "An owner-only fictional Reflection.",
        clientMessageId: `reflection-owner-${randomUUID()}`,
        expectedThreadVersion: thread.version,
      },
    );
    const first = await privateService.runPrivateReflection(
      principal.id,
      thread.id,
      human.messageId,
      "success",
      "reflection-owner-key",
    );
    expect(first.operationOutcome).toMatchObject({ status: "validated" });
    await expect(
      privateService.runPrivateReflection(
        partner.id,
        thread.id,
        human.messageId,
        "success",
        "reflection-owner-key",
      ),
    ).rejects.toMatchObject({ code: "not_found" });
    expect(calls).toBe(1);
  });

  it("[EMO-ACTIVE-063] keeps an eligible older Reflection source retryable outside the latest transcript page", async () => {
    let calls = 0;
    const adapter: ModelAdapter = {
      invoke: async () => {
        calls += 1;
        return { kind: "rate_limited", retryAfterMs: 1_000 };
      },
    };
    const { principal, privateService } = await createLifecycleHarness(
      "reflection-old-page",
      () => adapter,
    );
    const thread = await privateService.getOrCreateDailyThread(principal.id);
    const source = await privateService.appendHumanMessage(
      principal.id,
      thread.id,
      {
        text: "The fictional older Reflection source.",
        clientMessageId: `old-reflection-source-${randomUUID()}`,
        expectedThreadVersion: thread.version,
      },
    );
    let version = source.thread.version;
    for (let index = 0; index < 50; index += 1) {
      const later = await privateService.appendHumanMessage(
        principal.id,
        thread.id,
        {
          text: `Fictional later message ${index}.`,
          clientMessageId: `old-reflection-next-${index}-${randomUUID()}`,
          expectedThreadVersion: version,
        },
      );
      version = later.thread.version;
    }
    const result = await privateService.runPrivateReflection(
      principal.id,
      thread.id,
      source.messageId,
      "success",
      "old-reflection-rate-limit-key",
    );
    expect(result.messages).toHaveLength(50);
    expect(
      result.messages.some((message) => message.id === source.messageId),
    ).toBe(false);
    expect(result.operationOutcome).toMatchObject({
      sourceMessageId: source.messageId,
      status: "withheld",
      failureKind: "rate_limited",
      retryable: true,
    });
    expect(calls).toBe(1);
  }, 20_000);

  it("[EMO-ACTIVE-063] denies a concurrent Reflection replay when its source is withdrawn before finalization", async () => {
    let firstStarted = () => {};
    let secondStarted = () => {};
    let releaseFirst = () => {};
    let releaseSecond = () => {};
    let calls = 0;
    const firstEntered = new Promise<void>((resolve) => {
      firstStarted = resolve;
    });
    const secondEntered = new Promise<void>((resolve) => {
      secondStarted = resolve;
    });
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const secondGate = new Promise<void>((resolve) => {
      releaseSecond = resolve;
    });
    const firstAdapter: ModelAdapter = {
      invoke: async (request) => {
        calls += 1;
        firstStarted();
        await firstGate;
        return {
          kind: "completed",
          output: validOutputFor(request),
          returnedModel: "fake/model",
          latencyMs: 1,
        };
      },
    };
    const secondAdapter: ModelAdapter = {
      invoke: async (request) => {
        calls += 1;
        secondStarted();
        await secondGate;
        return {
          kind: "completed",
          output: validOutputFor(request),
          returnedModel: "fake/model",
          latencyMs: 1,
        };
      },
    };
    const {
      principal,
      privateService,
      fixtureNamespace: isolatedNamespace,
    } = await createLifecycleHarness(
      "reflection-commit-replay",
      () => firstAdapter,
    );
    const otherConnection = createDatabaseConnection(environment);
    const other = createPrivateConversationService({
      database: otherConnection.database,
      fixtureNamespace: isolatedNamespace,
      privateLifecycleEnabled: true,
      cursorSecret: "active063-commit-replay-cursor-secret-000000000000",
      modelAdapterFactory: () => secondAdapter,
    });
    let first:
      ReturnType<typeof privateService.runPrivateReflection> | undefined;
    let second: ReturnType<typeof other.runPrivateReflection> | undefined;
    try {
      const thread = await privateService.getOrCreateDailyThread(principal.id);
      const human = await privateService.appendHumanMessage(
        principal.id,
        thread.id,
        {
          text: "Fictional concurrent Reflection source.",
          clientMessageId: `reflection-commit-replay-${randomUUID()}`,
          expectedThreadVersion: thread.version,
        },
      );
      first = privateService.runPrivateReflection(
        principal.id,
        thread.id,
        human.messageId,
        "success",
        "reflection-commit-replay-key",
      );
      await firstEntered;
      second = other.runPrivateReflection(
        principal.id,
        thread.id,
        human.messageId,
        "success",
        "reflection-commit-replay-key",
      );
      const secondSettled = second.then(
        () => "unexpected-success" as const,
        (error) =>
          error.code === "conflict"
            ? ("fenced" as const)
            : ("unexpected-error" as const),
      );
      let observationTimer: ReturnType<typeof setTimeout> | undefined;
      const secondObservation = await Promise.race([
        secondEntered.then(() => "entered" as const),
        secondSettled,
        new Promise<"timeout">((resolve) => {
          observationTimer = setTimeout(() => resolve("timeout"), 5_000);
        }),
      ]);
      if (observationTimer) clearTimeout(observationTimer);
      if (secondObservation === "fenced") {
        releaseFirst();
        expect((await first).operationOutcome.status).toBe("validated");
        expect(calls).toBe(1);
        return;
      }
      expect(secondObservation).toBe("entered");
      releaseFirst();
      const firstResult = await first;
      expect(firstResult.operationOutcome).toMatchObject({
        status: "validated",
      });
      const source = firstResult.messages.find(
        (message) => message.id === human.messageId,
      );
      if (!source) throw new Error("Expected the fictional source.");
      await privateService.withdrawMessageFutureUse(
        principal.id,
        human.messageId,
        {
          effectPreviewVersion: privateFutureUseWithdrawalEffectPreviewVersion,
          expectedThreadId: thread.id,
          expectedMessageVersion: source.version,
          expectedFutureModelUseState: "eligible",
          expectedFutureModelUseVersion: source.futureModelUseVersion,
          expectedEligibilityEpoch: firstResult.eligibilityEpoch,
        },
        "reflection-commit-replay-withdraw",
      );
      releaseSecond();
      await expect(second).rejects.toMatchObject({ code: "not_found" });
      expect(calls).toBe(2);
    } finally {
      releaseFirst();
      releaseSecond();
      await Promise.allSettled([
        ...(first ? [first] : []),
        ...(second ? [second] : []),
      ]);
      await otherConnection.close();
    }
  }, 20_000);

  it("[EMO-ACTIVE-064] does not publish Reflection when source future use is withdrawn after the provider returns", async () => {
    let providerReturned = false;
    let signalPostProvider = () => {};
    let release = () => {};
    let calls = 0;
    const postProvider = new Promise<void>((resolve) => {
      signalPostProvider = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const adapter: ModelAdapter = {
      invoke: async (request) => {
        calls += 1;
        providerReturned = true;
        return {
          kind: "completed",
          output: validOutputFor(request),
          returnedModel: "fake/model",
          latencyMs: 1,
        };
      },
    };
    const {
      principal,
      privateService,
      fixtureNamespace: isolatedNamespace,
    } = await createLifecycleHarness("reflection-final-fence");
    const otherConnection = createDatabaseConnection(environment);
    const transact = otherConnection.database.transaction.bind(
      otherConnection.database,
    );
    const finalizationSpy = vi
      .spyOn(otherConnection.database, "transaction")
      .mockImplementation((async (callback, config) => {
        if (providerReturned) {
          signalPostProvider();
          await gate;
        }
        return transact(callback, config);
      }) as typeof otherConnection.database.transaction);
    const worker = createPrivateConversationService({
      database: otherConnection.database,
      fixtureNamespace: isolatedNamespace,
      privateLifecycleEnabled: true,
      cursorSecret: "active064-final-fence-cursor-secret-000000000000000",
      modelAdapterFactory: () => adapter,
    });
    let reflection: ReturnType<typeof worker.runPrivateReflection> | undefined;
    try {
      const thread = await privateService.getOrCreateDailyThread(principal.id);
      const human = await privateService.appendHumanMessage(
        principal.id,
        thread.id,
        {
          text: "Fictional Reflection publication source.",
          clientMessageId: `reflection-final-fence-${randomUUID()}`,
          expectedThreadVersion: thread.version,
        },
      );
      const source = human.thread.messages.find(
        (message) => message.id === human.messageId,
      );
      if (!source) throw new Error("Expected the fictional source.");
      reflection = worker.runPrivateReflection(
        principal.id,
        thread.id,
        human.messageId,
        "success",
        "reflection-final-fence-key",
      );
      const settled = reflection.then(
        (result) => ({ kind: "returned" as const, result }),
        (error) => ({ kind: "rejected" as const, error }),
      );
      const reached = await Promise.race([
        postProvider.then(() => true),
        settled.then(() => false),
      ]);
      expect(reached).toBe(true);
      await privateService.withdrawMessageFutureUse(
        principal.id,
        human.messageId,
        {
          effectPreviewVersion: privateFutureUseWithdrawalEffectPreviewVersion,
          expectedThreadId: thread.id,
          expectedMessageVersion: source.version,
          expectedFutureModelUseState: "eligible",
          expectedFutureModelUseVersion: source.futureModelUseVersion,
          expectedEligibilityEpoch: human.thread.eligibilityEpoch,
        },
        "reflection-final-fence-withdraw",
      );
      release();
      const outcome = await settled;
      const current = await privateService.getThreadPage(
        principal.id,
        thread.id,
      );
      expect(
        current.messages.find((message) => message.id === human.messageId)
          ?.futureModelUseState,
      ).toBe("withdrawn");
      expect(
        current.messages.filter(
          (message) => message.authorType === "private_ai",
        ),
      ).toHaveLength(0);
      if (outcome.kind === "returned") {
        expect(outcome.result.operationOutcome.status).toBe("withheld");
      } else {
        expect(["not_found", "forbidden", "stale_version"]).toContain(
          outcome.error.code,
        );
      }
      expect(calls).toBe(1);
    } finally {
      release();
      if (reflection) await Promise.allSettled([reflection]);
      finalizationSpy.mockRestore();
      await otherConnection.close();
    }
  }, 20_000);

  it("[EMO-ACTIVE-064] makes no Reflection call when withdrawal wins while pre-dispatch memory compilation is held", async () => {
    let calls = 0;
    let compilerCalls = 0;
    let release = () => {};
    let signalCompilerHeld = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const compilerHeld = new Promise<void>((resolve) => {
      signalCompilerHeld = resolve;
    });
    const adapter: ModelAdapter = {
      invoke: async (request) => {
        calls += 1;
        return {
          kind: "completed",
          output: validOutputFor(request),
          returnedModel: "fake/model",
          latencyMs: 1,
        };
      },
    };
    const {
      principal,
      privateService,
      fixtureNamespace: isolatedNamespace,
    } = await createLifecycleHarness("reflection-precheck-split");
    const workerConnection = createDatabaseConnection(environment);
    const worker = createPrivateConversationService({
      database: workerConnection.database,
      fixtureNamespace: isolatedNamespace,
      privateLifecycleEnabled: true,
      cursorSecret: "active064-precheck-split-cursor-secret-00000000000",
      modelAdapterFactory: () => adapter,
      privateReflectionMemoryCompiler: async () => {
        compilerCalls += 1;
        if (compilerCalls === 1) {
          signalCompilerHeld();
          await gate;
        }
        return [];
      },
    });
    let running: ReturnType<typeof worker.runPrivateReflection> | undefined;
    try {
      const thread = await privateService.getOrCreateDailyThread(principal.id);
      const human = await privateService.appendHumanMessage(
        principal.id,
        thread.id,
        {
          text: "Fictional pre-dispatch Reflection source.",
          clientMessageId: `reflection-precheck-split-${randomUUID()}`,
          expectedThreadVersion: thread.version,
        },
      );
      const source = human.thread.messages.find(
        (message) => message.id === human.messageId,
      );
      if (!source) throw new Error("Expected the fictional source.");
      running = worker.runPrivateReflection(
        principal.id,
        thread.id,
        human.messageId,
        "success",
        "reflection-precheck-split-key",
      );
      let observationTimer: ReturnType<typeof setTimeout> | undefined;
      const reached = await Promise.race([
        compilerHeld.then(() => true),
        running.then(
          () => false,
          () => false,
        ),
        new Promise<boolean>((resolve) => {
          observationTimer = setTimeout(() => resolve(false), 5_000);
        }),
      ]);
      if (observationTimer) clearTimeout(observationTimer);
      expect(reached).toBe(true);
      expect(calls).toBe(0);
      await privateService.withdrawMessageFutureUse(
        principal.id,
        human.messageId,
        {
          effectPreviewVersion: privateFutureUseWithdrawalEffectPreviewVersion,
          expectedThreadId: thread.id,
          expectedMessageVersion: source.version,
          expectedFutureModelUseState: "eligible",
          expectedFutureModelUseVersion: source.futureModelUseVersion,
          expectedEligibilityEpoch: human.thread.eligibilityEpoch,
        },
        "reflection-precheck-split-withdraw",
      );
      release();
      await expect(running).rejects.toMatchObject({ code: "not_found" });
      const result = await privateService.getThreadPage(
        principal.id,
        thread.id,
      );
      expect(
        result.messages.filter(
          (message) => message.authorType === "private_ai",
        ),
      ).toHaveLength(0);
      expect(calls).toBe(0);
    } finally {
      release();
      if (running) await Promise.allSettled([running]);
      await workerConnection.close();
    }
  }, 20_000);

  it("[EMO-ACTIVE-064] makes no Reflection call when the thread advances during pre-dispatch memory compilation", async () => {
    let calls = 0;
    let compilerCalls = 0;
    let release = () => {};
    let signalCompilerHeld = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const compilerHeld = new Promise<void>((resolve) => {
      signalCompilerHeld = resolve;
    });
    const adapter: ModelAdapter = {
      invoke: async (request) => {
        calls += 1;
        return {
          kind: "completed",
          output: validOutputFor(request),
          returnedModel: "fake/model",
          latencyMs: 1,
        };
      },
    };
    const {
      principal,
      privateService,
      fixtureNamespace: isolatedNamespace,
    } = await createLifecycleHarness("reflection-thread-split");
    const workerConnection = createDatabaseConnection(environment);
    const worker = createPrivateConversationService({
      database: workerConnection.database,
      fixtureNamespace: isolatedNamespace,
      privateLifecycleEnabled: true,
      cursorSecret: "active064-thread-split-cursor-secret-0000000000000",
      modelAdapterFactory: () => adapter,
      privateReflectionMemoryCompiler: async () => {
        compilerCalls += 1;
        if (compilerCalls === 1) {
          signalCompilerHeld();
          await gate;
        }
        return [];
      },
    });
    let running: ReturnType<typeof worker.runPrivateReflection> | undefined;
    try {
      const thread = await privateService.getOrCreateDailyThread(principal.id);
      const human = await privateService.appendHumanMessage(
        principal.id,
        thread.id,
        {
          text: "Fictional earlier Reflection source.",
          clientMessageId: `reflection-thread-split-a-${randomUUID()}`,
          expectedThreadVersion: thread.version,
        },
      );
      running = worker.runPrivateReflection(
        principal.id,
        thread.id,
        human.messageId,
        "success",
        "reflection-thread-split-key",
      );
      let observationTimer: ReturnType<typeof setTimeout> | undefined;
      const reached = await Promise.race([
        compilerHeld.then(() => true),
        running.then(
          () => false,
          () => false,
        ),
        new Promise<boolean>((resolve) => {
          observationTimer = setTimeout(() => resolve(false), 5_000);
        }),
      ]);
      if (observationTimer) clearTimeout(observationTimer);
      expect(reached).toBe(true);
      const later = await privateService.appendHumanMessage(
        principal.id,
        thread.id,
        {
          text: "Fictional later human message.",
          clientMessageId: `reflection-thread-split-b-${randomUUID()}`,
          expectedThreadVersion: human.thread.version,
        },
      );
      release();
      await expect(running).rejects.toMatchObject({ code: "stale_version" });
      const result = await privateService.getThreadPage(
        principal.id,
        thread.id,
      );
      expect(result.messages.map((message) => message.id)).toContain(
        later.messageId,
      );
      expect(
        result.messages.filter(
          (message) => message.authorType === "private_ai",
        ),
      ).toHaveLength(0);
      expect(calls).toBe(0);
    } finally {
      release();
      if (running) await Promise.allSettled([running]);
      await workerConnection.close();
    }
  }, 20_000);

  async function unknownDeliveryFixture() {
    let calls = 0;
    const adapter: ModelAdapter = {
      invoke: async () => {
        calls += 1;
        return {
          kind: "provider_error",
          reasonCode: "provider_delivery_unknown",
          retryable: false,
        };
      },
    };
    const { principal, partner, privateService } = await createLifecycleHarness(
      "unknown-delivery",
      () => adapter,
    );
    const thread = await privateService.getOrCreateDailyThread(principal.id);
    const human = await privateService.appendHumanMessage(
      principal.id,
      thread.id,
      {
        text: "Keep this message if delivery is uncertain.",
        clientMessageId: `unknown-delivery-${randomUUID()}`,
        expectedThreadVersion: thread.version,
      },
    );
    return {
      principal,
      partner,
      privateService,
      thread,
      human,
      calls: () => calls,
    };
  }

  it("[EMO-CTX-007-UNKNOWN] preserves unknown delivery as non-retryable on Private readback", async () => {
    const fixture = await unknownDeliveryFixture();
    const result = await fixture.privateService.runPrivateConversation(
      fixture.principal.id,
      fixture.thread.id,
      fixture.human.messageId,
      "success",
      "unknown-delivery-key",
    );

    expect(fixture.calls()).toBe(1);
    expect(result.messages).toHaveLength(1);
    expect(result.latestRun).toMatchObject({
      status: "withheld",
      failureKind: "delivery_unknown",
      retryable: false,
    });
    const page = await fixture.privateService.getThreadPage(
      fixture.principal.id,
      fixture.thread.id,
    );
    expect(page.latestRun).toMatchObject({
      status: "withheld",
      failureKind: "delivery_unknown",
      retryable: false,
    });
  });

  it("[EMO-CTX-007-UNKNOWN] starts an unclaimed intent when its placeholder is the caller key", async () => {
    const fixture = await unknownDeliveryFixture();
    const result = await fixture.privateService.runPrivateConversation(
      fixture.principal.id,
      fixture.thread.id,
      fixture.human.messageId,
      "success",
      `intent_${fixture.human.messageId}`,
    );

    expect(fixture.calls()).toBe(1);
    expect(result.latestRun).toMatchObject({
      status: "withheld",
      failureKind: "delivery_unknown",
    });
  });

  it("[EMO-CTX-007-UNKNOWN] replays an unknown-delivery operation without redispatching the same key", async () => {
    const fixture = await unknownDeliveryFixture();
    const args = [
      fixture.principal.id,
      fixture.thread.id,
      fixture.human.messageId,
      "success",
      "unknown-delivery-key",
    ] as const;
    const first = await fixture.privateService.runPrivateConversation(...args);
    const replay = await fixture.privateService
      .runPrivateConversation(...args)
      .catch((error: unknown) => {
        expect(
          fixture.calls(),
          "same key must not invoke the adapter twice",
        ).toBe(1);
        throw error;
      });

    expect(fixture.calls()).toBe(1);
    expect(replay.runId).toBe(first.runId);
    expect(replay.idempotencyStatus).toBe("replayed");
    expect(replay.messages).toHaveLength(1);
  });

  it("[EMO-CTX-007-UNKNOWN] withholds a new operation for an unknown delivery while preserving human continuation", async () => {
    const fixture = await unknownDeliveryFixture();
    const first = await fixture.privateService.runPrivateConversation(
      fixture.principal.id,
      fixture.thread.id,
      fixture.human.messageId,
      "success",
      "unknown-delivery-key",
    );
    await expect(
      fixture.privateService.runPrivateConversation(
        fixture.principal.id,
        fixture.thread.id,
        fixture.human.messageId,
        "success",
        "new-unknown-delivery-key",
      ),
    ).rejects.toMatchObject({ code: "delivery_unknown" });
    expect(fixture.calls()).toBe(1);

    const next = await fixture.privateService.appendHumanMessage(
      fixture.principal.id,
      fixture.thread.id,
      {
        text: "Continue with a new human message.",
        clientMessageId: `unknown-continue-${randomUUID()}`,
        expectedThreadVersion: first.version,
      },
    );
    expect(next.thread.messages.at(-1)).toMatchObject({
      id: next.messageId,
      authorType: "human",
    });
  });

  it("[EMO-CTX-007-UNKNOWN] replays a full-length key without granting another principal access", async () => {
    const fixture = await unknownDeliveryFixture();
    const key = "k".repeat(128);
    const first = await fixture.privateService.runPrivateConversation(
      fixture.principal.id,
      fixture.thread.id,
      fixture.human.messageId,
      "success",
      key,
    );
    const replay = await fixture.privateService.runPrivateConversation(
      fixture.principal.id,
      fixture.thread.id,
      fixture.human.messageId,
      "success",
      key,
    );
    expect(replay.runId).toBe(first.runId);
    expect(replay.idempotencyStatus).toBe("replayed");
    await expect(
      fixture.privateService.runPrivateConversation(
        fixture.partner.id,
        fixture.thread.id,
        fixture.human.messageId,
        "success",
        key,
      ),
    ).rejects.toMatchObject({ code: "not_found" });
    expect(fixture.calls()).toBe(1);
  });

  it("[EMO-CTX-007-UNKNOWN] preserves the first key's receipt after another key succeeds", async () => {
    const { principal, privateService } =
      await createIsolatedConversationHarness("exact-key-replay");
    const thread = await privateService.getOrCreateDailyThread(principal.id);
    const human = await privateService.appendHumanMessage(
      principal.id,
      thread.id,
      {
        text: "Retry an explicit fictional rate-limited result.",
        clientMessageId: `exact-key-${randomUUID()}`,
        expectedThreadVersion: thread.version,
      },
    );
    const first = await privateService.runPrivateConversation(
      principal.id,
      thread.id,
      human.messageId,
      "rate_limited",
      "exact-first-key",
    );
    const second = await privateService.runPrivateConversation(
      principal.id,
      thread.id,
      human.messageId,
      "success",
      "exact-second-key",
    );
    const replay = await privateService.runPrivateConversation(
      principal.id,
      thread.id,
      human.messageId,
      "success",
      "exact-first-key",
    );

    expect(second.runId).not.toBe(first.runId);
    expect(replay.runId).toBe(first.runId);
    expect(replay.idempotencyStatus).toBe("replayed");
  });

  it("[EMO-CTX-007-UNKNOWN] withholds and does not redispatch after a post-provider receipt failure", async () => {
    let calls = 0;
    const adapter = createRecordedModelAdapter({
      adapter: {
        invoke: async (request) => {
          calls += 1;
          return {
            kind: "completed",
            output: validOutputFor(request),
            returnedModel: "fake/model",
            latencyMs: 1,
          };
        },
      },
      profile: {
        provider: "fake",
        requestedModelForTask: () => "fake/model",
        reasoningEffortForTask: () => "none",
        store: false,
      },
      fixtureNamespace: "unknown-recording-test",
      writer: {
        write: async () => {
          throw new Error("fictional receipt failure");
        },
      },
    });
    const { principal, privateService } = await createLifecycleHarness(
      "recording-unknown",
      () => adapter,
    );
    const thread = await privateService.getOrCreateDailyThread(principal.id);
    const human = await privateService.appendHumanMessage(
      principal.id,
      thread.id,
      {
        text: "Keep my message after an uncertain result.",
        clientMessageId: `receipt-failure-${randomUUID()}`,
        expectedThreadVersion: thread.version,
      },
    );
    const first = await privateService.runPrivateConversation(
      principal.id,
      thread.id,
      human.messageId,
      "success",
      "receipt-failure-key",
    );
    expect(first.latestRun).toMatchObject({
      failureKind: "delivery_unknown",
      retryable: false,
    });
    const replay = await privateService.runPrivateConversation(
      principal.id,
      thread.id,
      human.messageId,
      "success",
      "receipt-failure-key",
    );
    expect(replay.runId).toBe(first.runId);
    await expect(
      privateService.runPrivateConversation(
        principal.id,
        thread.id,
        human.messageId,
        "success",
        "receipt-failure-new-key",
      ),
    ).rejects.toMatchObject({ code: "delivery_unknown" });
    expect(calls).toBe(1);
  });

  it("[EMO-CTX-007-UNKNOWN] replays a later unknown operation using its own key", async () => {
    let calls = 0;
    const adapter: ModelAdapter = {
      invoke: async () => {
        calls += 1;
        return calls === 1
          ? { kind: "rate_limited", retryAfterMs: 1_000 }
          : {
              kind: "provider_error",
              reasonCode: "provider_delivery_unknown",
              retryable: false,
            };
      },
    };
    const { principal, privateService } = await createLifecycleHarness(
      "unknown-after-rate-limit",
      () => adapter,
    );
    const thread = await privateService.getOrCreateDailyThread(principal.id);
    const human = await privateService.appendHumanMessage(
      principal.id,
      thread.id,
      {
        text: "A later operation may also have uncertain delivery.",
        clientMessageId: `later-unknown-${randomUUID()}`,
        expectedThreadVersion: thread.version,
      },
    );
    const first = await privateService.runPrivateConversation(
      principal.id,
      thread.id,
      human.messageId,
      "success",
      "known-first-key",
    );
    const second = await privateService.runPrivateConversation(
      principal.id,
      thread.id,
      human.messageId,
      "success",
      "unknown-second-key",
    );
    const replay = await privateService.runPrivateConversation(
      principal.id,
      thread.id,
      human.messageId,
      "success",
      "unknown-second-key",
    );
    expect(first.latestRun?.failureKind).toBe("rate_limited");
    expect(second.latestRun?.failureKind).toBe("delivery_unknown");
    expect(replay.runId).toBe(second.runId);
    expect(replay.idempotencyStatus).toBe("replayed");
    await expect(
      privateService.runPrivateConversation(
        principal.id,
        thread.id,
        human.messageId,
        "success",
        "unknown-third-key",
      ),
    ).rejects.toMatchObject({ code: "delivery_unknown" });
    expect(calls).toBe(2);
  });

  it.each([
    { safety: false, failureKind: "invalid_output_schema" },
    { safety: true, failureKind: "safety_signal" },
  ])(
    "[EMO-ACTIVE-061] preserves the human message and withholds blank output with safety=$safety",
    async ({ safety, failureKind }) => {
      const adapter: ModelAdapter = {
        invoke: async (request) => ({
          kind: "completed",
          output: {
            ...validOutputFor(request),
            userVisibleText: " \t\n",
            safetyCheckRequested: safety,
          },
          returnedModel: "fictional-model",
          latencyMs: 1,
        }),
      };
      const { principal, privateService } =
        await createIsolatedConversationHarness(
          `blank-${safety}`,
          undefined,
          () => adapter,
        );
      const thread = await privateService.getOrCreateDailyThread(principal.id);
      const human = await privateService.appendHumanMessage(
        principal.id,
        thread.id,
        {
          text: "Keep this human message even without a visible reply.",
          clientMessageId: `blank-${safety}-${randomUUID()}`,
          expectedThreadVersion: thread.version,
        },
      );
      const result = await privateService.runPrivateConversation(
        principal.id,
        thread.id,
        human.messageId,
      );

      expect(result.messages).toHaveLength(1);
      expect(result.messages[0]).toMatchObject({
        id: human.messageId,
        authorType: "human",
      });
      expect(result.latestRun).toMatchObject({
        status: "withheld",
        failureKind,
      });
      expect(
        await connection.database
          .select({ id: privateMessages.id })
          .from(privateMessages)
          .where(eq(privateMessages.modelRunId, result.runId)),
      ).toHaveLength(0);
    },
  );

  it("[EMO-PRI-CHAT-008][EMO-FAIL-005] preserves the human message and withholds a safety-signalled conversational response", async () => {
    const { principal, privateService } =
      await createIsolatedConversationHarness("safety-signal");
    const thread = await privateService.getOrCreateDailyThread(principal.id);
    const human = await privateService.appendHumanMessage(
      principal.id,
      thread.id,
      {
        text: "Keep my message even when the response requires a safety check.",
        clientMessageId: "private-conversation-safety-signal",
        expectedThreadVersion: thread.version,
      },
    );
    const completed = await privateService.runPrivateConversation(
      principal.id,
      thread.id,
      human.messageId,
      "safety_signal",
      "private-conversation-safety-run",
    );

    expect(completed.messages).toHaveLength(1);
    expect(completed.messages[0]).toMatchObject({
      id: human.messageId,
      authorType: "human",
    });
    expect(completed.latestRun).toMatchObject({
      status: "withheld",
      failureKind: "safety_signal",
      retryable: false,
    });
    const [run] = await connection.database
      .select()
      .from(privateModelRuns)
      .where(eq(privateModelRuns.id, completed.runId));
    expect(run).toMatchObject({
      taskId: "AI-PRI-CONVERSE-001",
      sourceMessageId: human.messageId,
      status: "withheld",
      failureKind: "safety_signal",
      returnedModel: null,
      latencyMs: null,
    });
    expect(
      await connection.database
        .select({ id: privateMessages.id })
        .from(privateMessages)
        .where(eq(privateMessages.modelRunId, completed.runId)),
    ).toHaveLength(0);
  });
});
