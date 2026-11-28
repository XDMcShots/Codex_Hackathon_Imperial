import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";

import { and, count, eq } from "drizzle-orm";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { parseDemoSessionEnvironment } from "@/server/config/demo-session-environment";
import {
  createDatabaseConnection,
  type DatabaseConnection,
} from "@/server/data/database";
import { seedFictionalPrincipals } from "@/server/data/fixtures/fictional-principals";
import {
  operationReceipts,
  privateContextSegments,
  privateContinuityEligibilityDecisions,
  privateThreadContextAuthorities,
  privateThreads,
} from "@/server/data/schema";
import {
  createPrivateContextModeTransitionService,
  privateCurrentSegmentOnlyCommand,
  privateCurrentSegmentOnlyEffectPreviewVersion,
} from "@/server/domain/private/private-context-mode-transition-service";
import { readPrivateContextAuthorityUsing } from "@/server/domain/private/private-context-authority-read-model";
import { createPrivateConversationLifecycleService } from "@/server/domain/private/private-conversation-lifecycle-service";
import { createPrivateConversationLifecycleTransitionService } from "@/server/domain/private/private-conversation-lifecycle-transition-service";
import { createPrivateConversationService } from "@/server/domain/private/private-conversation-service";
import { privateResetContinuityPreviewVersion } from "@/shared/contracts/private-conversation";

const migrationsFolder = fileURLToPath(
  new URL("../../drizzle", import.meta.url),
);

describe("[EMO-CTX-PRI-061..062][EMO-CTX-PRI-065][EMO-CTX-PRI-067][EMO-CTX-PRI-069..070] Private context-mode authority", () => {
  let connection: DatabaseConnection;
  const environment = parseDemoSessionEnvironment(process.env);

  beforeAll(async () => {
    connection = createDatabaseConnection(environment);
    await migrate(connection.database, { migrationsFolder });
  });

  afterAll(async () => {
    await connection.close();
  });

  async function harness(label: string) {
    const fixtureNamespace = `ctx003a9-${label}-${randomUUID()}`;
    const [owner, other] = await seedFictionalPrincipals(
      connection.database,
      fixtureNamespace,
    );
    if (!owner || !other) throw new Error("Expected fictional principals.");
    const privateService = createPrivateConversationService({
      database: connection.database,
      fixtureNamespace,
      privateContinuityDecisionWriterEnabled: true,
    });
    const transitionService = createPrivateContextModeTransitionService({
      database: connection.database,
      fixtureNamespace,
      enabled: true,
      now: () => new Date(),
      createId: randomUUID,
    });
    return {
      fixtureNamespace,
      owner,
      other,
      privateService,
      transitionService,
    };
  }

  async function currentAuthority(
    fixtureNamespace: string,
    ownerUserId: string,
    threadId: string,
  ) {
    const [authority] = await connection.database
      .select()
      .from(privateThreadContextAuthorities)
      .where(
        and(
          eq(
            privateThreadContextAuthorities.fixtureNamespace,
            fixtureNamespace,
          ),
          eq(privateThreadContextAuthorities.ownerUserId, ownerUserId),
          eq(privateThreadContextAuthorities.threadId, threadId),
        ),
      );
    if (!authority) throw new Error("Expected context authority.");
    return authority;
  }

  function transitionInput(
    threadVersion: number,
    authority: Awaited<ReturnType<typeof currentAuthority>>,
  ) {
    return {
      effectPreviewVersion: privateCurrentSegmentOnlyEffectPreviewVersion,
      expectedThreadVersion: threadVersion,
      expectedContextSegmentId: authority.currentContextSegmentId,
      expectedContinuityEpoch: authority.continuityEpoch,
      expectedEligibilityEpoch: authority.eligibilityEpoch,
      expectedModeVersion: authority.contextModeVersion,
    } as const;
  }

  it("truthfully initializes ordinary v1 authority and writes explicit v2 decisions without rewriting v1", async () => {
    const { fixtureNamespace, owner, privateService } =
      await harness("ordinary-v2");
    const thread = await privateService.getOrCreateDailyThread(owner.id);
    const authority = await currentAuthority(
      fixtureNamespace,
      owner.id,
      thread.id,
    );

    expect(authority).toMatchObject({
      contextMode: "ordinary",
      contextModeVersion: 1,
    });
    const human = await privateService.appendHumanMessage(owner.id, thread.id, {
      text: "Create one fictional mode-bound trigger.",
      clientMessageId: "ctx003a9-ordinary-v2-trigger",
      expectedThreadVersion: thread.version,
    });
    const [decision] = await connection.database
      .select()
      .from(privateContinuityEligibilityDecisions)
      .where(
        eq(
          privateContinuityEligibilityDecisions.sourceMessageId,
          human.messageId,
        ),
      );
    expect(decision).toMatchObject({
      decisionSchemaVersion: "private_continuity_eligibility_decision.v2",
      decisionDigestVersion: "private_continuity_decision_digest.v2",
      contextMode: "ordinary",
      contextModeVersion: 1,
      resolutionState: "resolved",
      eligibilityCeiling: "exact_only",
    });
  });

  it("atomically enters the restrictive mode, rotates exact authority, replays, and retains visible transcript", async () => {
    const {
      fixtureNamespace,
      owner,
      other,
      privateService,
      transitionService,
    } = await harness("atomic-entry");
    const thread = await privateService.getOrCreateDailyThread(owner.id);
    const human = await privateService.appendHumanMessage(owner.id, thread.id, {
      text: "Retain this fictional transcript outside the next model segment.",
      clientMessageId: "ctx003a9-retained-trigger",
      expectedThreadVersion: thread.version,
    });
    const before = await currentAuthority(
      fixtureNamespace,
      owner.id,
      thread.id,
    );
    const input = transitionInput(human.thread.version, before);
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const entered = await transitionService.enterCurrentSegmentOnly(
      owner.id,
      thread.id,
      input,
      "ctx003a9-enter-current-only",
    );
    const replay = await transitionService.enterCurrentSegmentOnly(
      owner.id,
      thread.id,
      input,
      "ctx003a9-enter-current-only",
    );

    expect(entered).toMatchObject({
      contextMode: "current_segment_only",
      contextModeVersion: before.contextModeVersion + 1,
      continuityEpoch: before.continuityEpoch + 1,
      receipt: {
        commandType: privateCurrentSegmentOnlyCommand,
        idempotencyStatus: "created",
        resultingVersion: human.thread.version + 1,
      },
    });
    expect(replay).toMatchObject({
      contextSegmentId: entered.contextSegmentId,
      receipt: {
        operationId: entered.receipt.operationId,
        idempotencyStatus: "replayed",
      },
    });

    const after = await currentAuthority(fixtureNamespace, owner.id, thread.id);
    expect(after).toMatchObject({
      currentContextSegmentId: entered.contextSegmentId,
      continuityEpoch: before.continuityEpoch + 1,
      eligibilityEpoch: before.eligibilityEpoch + 1,
      lastTriggerOrdinal: 0,
      authorityVersion: before.authorityVersion + 1,
      lifecycleVersion: before.lifecycleVersion + 1,
      contextMode: "current_segment_only",
      contextModeVersion: before.contextModeVersion + 1,
    });
    const readback = await readPrivateContextAuthorityUsing(
      connection.database,
      { fixtureNamespace, ownerUserId: owner.id, threadId: thread.id },
    );
    expect(readback.messages).toHaveLength(1);
    expect(readback.messages[0]).toMatchObject({
      id: human.messageId,
      effectiveFutureUse: {
        eligible: false,
        reason: "outside_current_continuity_epoch",
      },
    });
    const currentTrigger = await privateService.appendHumanMessage(
      owner.id,
      thread.id,
      {
        text: "Bind this fictional trigger to restrictive mode authority.",
        clientMessageId: "ctx003a9-current-mode-trigger",
        expectedThreadVersion: entered.receipt.resultingVersion,
      },
    );
    const [currentDecision] = await connection.database
      .select()
      .from(privateContinuityEligibilityDecisions)
      .where(
        eq(
          privateContinuityEligibilityDecisions.sourceMessageId,
          currentTrigger.messageId,
        ),
      );
    expect(currentDecision).toMatchObject({
      decisionSchemaVersion: "private_continuity_eligibility_decision.v2",
      decisionDigestVersion: "private_continuity_decision_digest.v2",
      contextMode: "current_segment_only",
      contextModeVersion: 2,
      resolutionState: "resolved",
    });
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
    await expect(
      transitionService.enterCurrentSegmentOnly(
        other.id,
        thread.id,
        input,
        "ctx003a9-cross-owner-entry",
      ),
    ).rejects.toMatchObject({ code: "not_found" });
  });

  it("preserves the restrictive mode through Reset and Archive/Reopen while New Conversation initializes ordinary v1", async () => {
    const { fixtureNamespace, owner, privateService, transitionService } =
      await harness("lifecycle");
    const thread = await privateService.getOrCreateDailyThread(owner.id);
    const initial = await currentAuthority(
      fixtureNamespace,
      owner.id,
      thread.id,
    );
    const entered = await transitionService.enterCurrentSegmentOnly(
      owner.id,
      thread.id,
      transitionInput(thread.version, initial),
      "ctx003a9-lifecycle-entry",
    );
    const lifecycle = createPrivateConversationLifecycleTransitionService({
      database: connection.database,
      fixtureNamespace,
      enabled: true,
      now: () => new Date(),
      createId: randomUUID,
    });
    let authority = await currentAuthority(
      fixtureNamespace,
      owner.id,
      thread.id,
    );
    const reset = await lifecycle.resetContinuity(
      owner.id,
      thread.id,
      {
        effectPreviewVersion: privateResetContinuityPreviewVersion,
        expectedThreadVersion: entered.receipt.resultingVersion,
        expectedContinuityEpoch: authority.continuityEpoch,
        expectedEligibilityEpoch: authority.eligibilityEpoch,
      },
      "ctx003a9-restrictive-reset",
    );
    authority = await currentAuthority(fixtureNamespace, owner.id, thread.id);
    expect(authority).toMatchObject({
      contextMode: "current_segment_only",
      contextModeVersion: 2,
    });

    const archived = await lifecycle.archiveConversation(
      owner.id,
      thread.id,
      {
        expectedThreadVersion: reset.receipt.resultingVersion,
        expectedEligibilityEpoch: authority.eligibilityEpoch,
      },
      "ctx003a9-restrictive-archive",
    );
    authority = await currentAuthority(fixtureNamespace, owner.id, thread.id);
    expect(authority).toMatchObject({
      contextMode: "current_segment_only",
      contextModeVersion: 2,
    });
    const reopened = await lifecycle.reopenConversation(
      owner.id,
      thread.id,
      {
        expectedThreadVersion: archived.receipt.resultingVersion,
        expectedEligibilityEpoch: authority.eligibilityEpoch,
      },
      "ctx003a9-restrictive-reopen",
    );
    authority = await currentAuthority(fixtureNamespace, owner.id, thread.id);
    expect(authority).toMatchObject({
      contextMode: "current_segment_only",
      contextModeVersion: 2,
    });

    const newConversation = createPrivateConversationLifecycleService({
      database: connection.database,
      fixtureNamespace,
      enabled: true,
      now: () => new Date(),
      createId: randomUUID,
    });
    const successor = await newConversation.startNewConversation(
      owner.id,
      {
        expectedActiveThreadId: thread.id,
        expectedActiveThreadVersion: reopened.receipt.resultingVersion,
      },
      "ctx003a9-new-ordinary-thread",
    );
    const oldAuthority = await currentAuthority(
      fixtureNamespace,
      owner.id,
      thread.id,
    );
    const newAuthority = await currentAuthority(
      fixtureNamespace,
      owner.id,
      successor.threadId,
    );
    expect(oldAuthority).toMatchObject({
      contextMode: "current_segment_only",
      contextModeVersion: 2,
    });
    expect(newAuthority).toMatchObject({
      contextMode: "ordinary",
      contextModeVersion: 1,
      continuityEpoch: 1,
    });
  });

  it("serializes competing entries and database guards reject unreceipted widening", async () => {
    const { fixtureNamespace, owner, privateService, transitionService } =
      await harness("concurrency");
    const thread = await privateService.getOrCreateDailyThread(owner.id);
    const before = await currentAuthority(
      fixtureNamespace,
      owner.id,
      thread.id,
    );
    const input = transitionInput(thread.version, before);
    const outcomes = await Promise.allSettled([
      transitionService.enterCurrentSegmentOnly(
        owner.id,
        thread.id,
        input,
        "ctx003a9-concurrent-entry-a",
      ),
      transitionService.enterCurrentSegmentOnly(
        owner.id,
        thread.id,
        input,
        "ctx003a9-concurrent-entry-b",
      ),
    ]);
    expect(outcomes.filter((item) => item.status === "fulfilled")).toHaveLength(
      1,
    );
    expect(outcomes.filter((item) => item.status === "rejected")).toHaveLength(
      1,
    );
    expect(
      await connection.database
        .select({ value: count() })
        .from(operationReceipts)
        .where(
          and(
            eq(operationReceipts.fixtureNamespace, fixtureNamespace),
            eq(operationReceipts.commandType, privateCurrentSegmentOnlyCommand),
          ),
        ),
    ).toEqual([{ value: 1 }]);
    expect(
      await connection.database
        .select({ value: count() })
        .from(privateContextSegments)
        .where(eq(privateContextSegments.fixtureNamespace, fixtureNamespace)),
    ).toEqual([{ value: 2 }]);

    await expect(
      connection.database
        .update(privateThreadContextAuthorities)
        .set({ contextMode: "ordinary", contextModeVersion: 3 })
        .where(eq(privateThreadContextAuthorities.threadId, thread.id)),
    ).rejects.toThrow(/Failed query/);
    const persistedAuthority = await currentAuthority(
      fixtureNamespace,
      owner.id,
      thread.id,
    );
    expect(persistedAuthority).toMatchObject({
      contextMode: "current_segment_only",
      contextModeVersion: 2,
    });
    const [persistedThread] = await connection.database
      .select({ status: privateThreads.status })
      .from(privateThreads)
      .where(eq(privateThreads.id, thread.id));
    expect(persistedThread?.status).toBe("active");
  });
});
