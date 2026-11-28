import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { assessCanonicalSourceView } from "@/server/ai/conversation-runtime/canonical-source-reader";
import type { ConversationContextCountInput } from "@/server/ai/conversation-runtime/conversation-context-assembler";
import type { ConversationInputCountProjection } from "@/server/ai/conversation-runtime/conversation-request-preflight";
import type { SourceRef } from "@/server/ai/conversation-runtime/contracts/turn";
import {
  createFreshConversationContextCountInput,
  type FreshContextCountCaseBriefCoordinate,
} from "@/server/ai/conversation-runtime/fresh-context-count";
import { attestTestDatabaseTarget } from "../../scripts/database/postgresql-major-attestation";
import { parseTestDatabaseEnvironment } from "@/server/config/database-environment";
import {
  createDatabaseConnection,
  type DatabaseConnection,
} from "@/server/data/database";
import * as schema from "@/server/data/schema";
import { fictionalPrincipalsForReviewerRun } from "@/server/data/fixtures/fictional-principals";
import { users } from "@/server/data/schema";
import { sharedRuntimeCaseBriefs } from "@/server/data/schema/shared-runtime";
import { createRoomMessageFutureAiUseService } from "@/server/domain/room/room-message-future-ai-use-service";
import { createSharedRuntimeCaseBriefStore } from "@/server/domain/room/shared-runtime-case-brief-store";
import { createSharedRuntimeContextPort } from "@/server/domain/room/shared-runtime-context-port";
import { createSharedRuntimeExecutionStore } from "@/server/domain/room/shared-runtime-execution-store";
import { createRoomService } from "@/server/domain/room/room-service";
import { sharedAiSourceTimeCompatibilityRevision } from "@/server/config/shared-ai-source-time-environment";
import { loadSharedRuntimeSourceViewUsing } from "@/server/domain/room/shared-runtime-source-read-port";
import { createActiveRoomHarness } from "./support/active-room-harness";
import {
  bindFictionalDatabaseScope,
  CURRENT_TEST_MIGRATION_COUNT,
  CURRENT_TEST_NAMESPACE_TABLE_COUNT,
} from "./support/fictional-database-scope";

bindFictionalDatabaseScope("wp11-case-brief-store");

const environment = parseTestDatabaseEnvironment(process.env);
const namespace = process.env.ACTIVE063_TEST_NAMESPACE ?? "";
const systemId = process.env.ACTIVE063_TEST_SYSTEM_ID;

async function seedReviewerRunPrincipals(
  connection: DatabaseConnection,
  fixtureNamespace: string,
) {
  const principals = fictionalPrincipalsForReviewerRun(
    fixtureNamespace,
    randomUUID(),
  );
  await connection.database.insert(users).values(
    principals.map((principal) => ({
      ...principal,
      fixtureNamespace,
      status: "active" as const,
    })),
  );
  return principals;
}

describe("Shared runtime CaseBrief store", () => {
  let connection: DatabaseConnection;

  beforeAll(async () => {
    const endpoint = new URL(environment.DATABASE_URL);
    if (
      environment.DEMO_FIXTURE_NAMESPACE !== namespace ||
      !/^wp11-case-brief-store-[a-z0-9-]+$/.test(namespace) ||
      process.env.ACTIVE063_TEST_NAMESPACE !== namespace ||
      process.env.MODEL_PROVIDER !== "fake" ||
      process.env.APP_ENV !== "test" ||
      endpoint.hostname !== "127.0.0.1" ||
      endpoint.pathname !== "/emorapy_test"
    ) {
      throw new Error("Unexpected fictional target");
    }
    await attestTestDatabaseTarget(environment.DATABASE_URL);
    connection = createDatabaseConnection(environment);
    const identity = await connection.pool.query<{
      database_name: string;
      system_identifier: string;
    }>(
      "SELECT current_database() AS database_name, system_identifier::text FROM pg_control_system()",
    );
    if (
      identity.rows[0]?.database_name !== "emorapy_test" ||
      identity.rows[0]?.system_identifier !== systemId
    ) {
      throw new Error("Database identity mismatch");
    }

    const entries = (
      JSON.parse(readFileSync("drizzle/meta/_journal.json", "utf8")) as {
        entries: Array<{ tag: string; when: number }>;
      }
    ).entries;
    const journal = await connection.pool.query<{
      hash: string;
      created_at: string;
    }>(
      "SELECT hash, created_at FROM drizzle.__drizzle_migrations ORDER BY created_at",
    );
    if (
      entries.length !== CURRENT_TEST_MIGRATION_COUNT ||
      journal.rows.length !== CURRENT_TEST_MIGRATION_COUNT ||
      entries.some((entry, index) => {
        const hash = createHash("sha256")
          .update(readFileSync(`drizzle/${entry.tag}.sql`))
          .digest("hex");
        return (
          journal.rows[index]?.hash !== hash ||
          Number(journal.rows[index]?.created_at) !== entry.when
        );
      })
    ) {
      throw new Error("Migration journal mismatch");
    }
    const tables = await connection.pool.query<{ table_name: string }>(
      "SELECT table_name FROM information_schema.columns WHERE table_schema='public' AND column_name='fixture_namespace'",
    );
    if (tables.rows.length !== CURRENT_TEST_NAMESPACE_TABLE_COUNT) {
      throw new Error("Unexpected namespace table count");
    }
    for (const row of tables.rows) {
      const name = row.table_name.replaceAll('"', '""');
      const found = await connection.pool.query(
        `SELECT EXISTS (SELECT 1 FROM public."${name}" WHERE fixture_namespace=$1) AS present`,
        [namespace],
      );
      if (found.rows[0]?.present) throw new Error("Namespace is not empty");
    }
  }, 30000);

  afterAll(async () => {
    await connection?.close();
  });

  it("writes one current CaseBrief under a live Room claim and rejects stale or withdrawn refs", async () => {
    if (!connection) throw new Error("Database connection is not initialized.");
    const clockResult = await connection.pool.query<{ now: string }>(
      "select clock_timestamp()::text as now",
    );
    const nowText = clockResult.rows[0]?.now;
    const now = nowText ? new Date(nowText) : null;
    if (!now || !Number.isFinite(now.getTime())) {
      throw new Error("Expected the isolated database clock.");
    }

    const keyPrefix = `wp11-case-brief-${randomUUID()}`;
    const principals = await seedReviewerRunPrincipals(connection, namespace);
    const fixture = await createActiveRoomHarness({
      connection,
      fixtureNamespace: namespace,
      now,
      keyPrefix,
      principals,
    });
    const otherRoomFixture = await createActiveRoomHarness({
      connection,
      fixtureNamespace: namespace,
      now,
      keyPrefix: `${keyPrefix}-other-room`,
      relationshipAlreadyLinked: true,
      principals,
    });
    const roomService = createRoomService({
      database: connection.database,
      fixtureNamespace: namespace,
      cursorSecret: fixture.cursorSecret,
      now: () => now,
      sharedRuntimeHistoryPolicy: "ecr_shared_history/1",
      sharedRuntimeAdmission: {
        runtimeRevision: "wp11-case-brief/1",
        policyRevision: "wp11-case-brief-test/1",
      },
    });
    const executionStore = createSharedRuntimeExecutionStore({
      database: connection.database,
      fixtureNamespace: namespace,
      leaseDurationMs: 30_000,
    });
    const caseBriefBodySelects: boolean[] = [];
    const caseBriefReadDatabase = drizzle(connection.pool, {
      schema,
      logger: {
        logQuery(query) {
          const normalized = query.toLowerCase().replaceAll('"', "");
          const tableIndex = normalized.indexOf(
            " from shared_runtime_case_briefs",
          );
          if (tableIndex < 0) return;
          caseBriefBodySelects.push(
            /\bcase_brief\b/.test(normalized.slice(0, tableIndex)),
          );
        },
      },
    });
    const caseBriefStore = createSharedRuntimeCaseBriefStore({
      database: caseBriefReadDatabase,
      fixtureNamespace: namespace,
    });
    const defaultContextPort = createSharedRuntimeContextPort({
      database: caseBriefReadDatabase,
      fixtureNamespace: namespace,
      sourceContentReadBatchSize: 4,
    });
    const caseBriefContextPort = createSharedRuntimeContextPort({
      database: caseBriefReadDatabase,
      fixtureNamespace: namespace,
      sourceContentReadBatchSize: 4,
      loadCaseBrief: true,
    });

    const roomBeforeOrdinary = await roomService.getRoom(
      fixture.maya.id,
      fixture.caseId,
    );
    const ordinaryMessageId = randomUUID();
    await roomService.sendMessage(fixture.maya.id, fixture.caseId, {
      text: "The fictional plan changed after the first room discussion.",
      clientMessageId: ordinaryMessageId,
      expectedRoomVersion: roomBeforeOrdinary.roomVersion,
      idempotencyKey: `${keyPrefix}-ordinary-source`,
    });
    const unrelatedMessageId = randomUUID();
    const beforeUnrelated = await roomService.getRoom(
      fixture.daniel.id,
      fixture.caseId,
    );
    await roomService.sendMessage(fixture.daniel.id, fixture.caseId, {
      text: "This second ordinary fact is not included in the CaseBrief.",
      clientMessageId: unrelatedMessageId,
      expectedRoomVersion: beforeUnrelated.roomVersion,
      idempotencyKey: `${keyPrefix}-unreferenced-source`,
    });

    async function sendAndAcquire(
      caseId: string,
      actor: Readonly<{ id: string }>,
      label: string,
    ) {
      const before = await roomService.getRoom(actor.id, caseId);
      const sourceMessageId = randomUUID();
      const sent = await roomService.sendMessage(actor.id, caseId, {
        text: `@Emorapy, consider the current fictional plan (${label}).`,
        clientMessageId: sourceMessageId,
        expectedRoomVersion: before.roomVersion,
        facilitatorRequested: true,
        requestKind: "direct_conversation",
        idempotencyKey: `${keyPrefix}-${label}-mention`,
      });
      const rows = await connection.pool.query<{
        operation_id: string;
        room_id: string;
      }>(
        `select operation.operation_id::text, operation.room_id::text
         from shared_runtime_operations as operation
         where operation.fixture_namespace = $1
           and operation.case_id = $2::uuid
           and operation.source_message_id = $3::uuid`,
        [namespace, caseId, sourceMessageId],
      );
      const row = rows.rows[0];
      if (rows.rows.length !== 1 || !row) {
        throw new Error("Missing true Shared Direct Mention intent.");
      }
      const acquired = await executionStore.acquire({
        principalId: actor.id,
        roomId: row.room_id,
        operationId: row.operation_id,
        workerId: `${keyPrefix}-${label}-worker`,
      });
      if (acquired.status !== "acquired") {
        throw new Error(
          `Expected true Shared acquire, got ${acquired.status}.`,
        );
      }
      return {
        turn: acquired.turn,
        sourceMessageId,
        workerId: `${keyPrefix}-${label}-worker`,
        roomVersion: sent.room.roomVersion,
      };
    }

    const first = await sendAndAcquire(fixture.caseId, fixture.daniel, "first");
    const initial = await caseBriefStore.read({
      principalId: fixture.daniel.id,
      turn: first.turn,
    });
    expect(initial).toMatchObject({ status: "available", revision: "0" });
    if (initial.status !== "available") {
      throw new Error(`Expected an empty CaseBrief, got ${initial.status}.`);
    }
    const initialScopeDigest = initial.scopeDigest;
    expect(initial.brief).toEqual({
      schemaVersion: "case/1",
      threadId: first.turn.threadId,
      revision: "0",
      epoch: first.turn.epoch,
      throughSeq: "0",
      issues: [],
      openQuestions: [],
      progress: [],
    });

    const sourceView = await connection.database.transaction((transaction) =>
      loadSharedRuntimeSourceViewUsing(transaction, {
        fixtureNamespace: namespace,
        principalId: fixture.daniel.id,
        turn: first.turn,
      }),
    );
    if (sourceView.status !== "available") {
      throw new Error(
        `Expected current source view, got ${sourceView.status}.`,
      );
    }
    const sourceAssessment = assessCanonicalSourceView(
      { principalId: fixture.daniel.id, turn: first.turn },
      sourceView.view,
    );
    if (sourceAssessment.status !== "ready") {
      throw new Error("Expected eligible human Room source refs.");
    }
    expect(sourceAssessment.viewDigest).toBe(initial.scopeDigest);
    const eligibleHumanRefs = sourceAssessment.eligibleRefs.filter(
      (ref) => ref.author.kind === "human",
    );
    const ordinaryRef = eligibleHumanRefs.find(
      (ref) => ref.sourceId === ordinaryMessageId,
    );
    const triggerRef = eligibleHumanRefs.find(
      (ref) => ref.sourceId === first.sourceMessageId,
    );
    if (!ordinaryRef || !triggerRef) {
      throw new Error("Expected exact ordinary and Mention source refs.");
    }

    function delta(
      baseRevision: string,
      throughSeq: string,
      ref: SourceRef,
      issueId: string,
      summary: string,
    ) {
      return {
        baseRevision,
        epoch: first.turn.epoch,
        throughSeq,
        scopeDigest: initialScopeDigest,
        sourceRefs: [ref],
        changes: [
          {
            op: "upsert_issue" as const,
            targetId: issueId,
            value: {
              id: issueId,
              summary,
              status: "open" as const,
              perspectives: [],
              hypotheses: [],
              sourceRefs: [ref],
              supersedes: [],
            },
          },
        ],
      };
    }

    const firstDelta = delta(
      "0",
      ordinaryRef.seq,
      ordinaryRef,
      randomUUID(),
      "The participants need a clear shared plan.",
    );
    const competingDelta = delta(
      "0",
      ordinaryRef.seq,
      ordinaryRef,
      randomUUID(),
      "The participants need to agree on a next step.",
    );
    const concurrent = await Promise.all([
      caseBriefStore.applyDelta({
        principalId: fixture.daniel.id,
        turn: first.turn,
        delta: firstDelta,
      }),
      caseBriefStore.applyDelta({
        principalId: fixture.daniel.id,
        turn: first.turn,
        delta: competingDelta,
      }),
    ]);
    expect(
      concurrent.filter(({ status }) => status === "applied"),
    ).toHaveLength(1);
    expect(concurrent.filter(({ status }) => status === "stale")).toHaveLength(
      1,
    );
    const winningDelta =
      concurrent[0]?.status === "applied" ? firstDelta : competingDelta;
    const applied = concurrent.find(({ status }) => status === "applied");
    if (applied?.status !== "applied") {
      throw new Error("Expected one stored first revision.");
    }
    expect(applied.revision).toBe("1");
    expect(applied.brief.issues).toHaveLength(1);

    const rowBeforeReplay = await connection.database
      .select()
      .from(sharedRuntimeCaseBriefs)
      .where(
        and(
          eq(sharedRuntimeCaseBriefs.fixtureNamespace, namespace),
          eq(sharedRuntimeCaseBriefs.roomId, first.turn.threadId),
          eq(sharedRuntimeCaseBriefs.epoch, BigInt(first.turn.epoch)),
        ),
      )
      .limit(1);
    expect(rowBeforeReplay).toHaveLength(1);
    const replay = await caseBriefStore.applyDelta({
      principalId: fixture.daniel.id,
      turn: first.turn,
      delta: winningDelta,
    });
    expect(replay).toMatchObject({ status: "replayed", revision: "1" });
    const rowAfterReplay = await connection.database
      .select()
      .from(sharedRuntimeCaseBriefs)
      .where(
        and(
          eq(sharedRuntimeCaseBriefs.fixtureNamespace, namespace),
          eq(sharedRuntimeCaseBriefs.roomId, first.turn.threadId),
          eq(sharedRuntimeCaseBriefs.epoch, BigInt(first.turn.epoch)),
        ),
      )
      .limit(1);
    expect(rowAfterReplay[0]?.updatedAt).toEqual(rowBeforeReplay[0]?.updatedAt);

    const secondDelta = delta(
      "1",
      triggerRef.seq,
      triggerRef,
      randomUUID(),
      "The current Mention supplies a second supported issue.",
    );
    const secondApplied = await caseBriefStore.applyDelta({
      principalId: fixture.daniel.id,
      turn: first.turn,
      delta: secondDelta,
    });
    expect(secondApplied).toMatchObject({ status: "applied", revision: "2" });
    const secondReplay = await caseBriefStore.applyDelta({
      principalId: fixture.daniel.id,
      turn: first.turn,
      delta: secondDelta,
    });
    expect(secondReplay).toMatchObject({ status: "replayed", revision: "2" });
    expect(
      await caseBriefStore.applyDelta({
        principalId: fixture.daniel.id,
        turn: first.turn,
        delta: winningDelta,
      }),
    ).toEqual({ status: "stale" });

    const otherRoomTurn = await sendAndAcquire(
      otherRoomFixture.caseId,
      fixture.daniel,
      "other-room",
    );
    expect(otherRoomTurn.turn.threadId).not.toBe(first.turn.threadId);
    const otherRoomBrief = await caseBriefStore.read({
      principalId: fixture.daniel.id,
      turn: otherRoomTurn.turn,
    });
    expect(otherRoomBrief).toMatchObject({
      status: "available",
      revision: "0",
    });
    if (otherRoomBrief.status !== "available") {
      throw new Error(
        `Expected a separate Room brief, got ${otherRoomBrief.status}.`,
      );
    }
    expect(otherRoomBrief.brief).toEqual({
      schemaVersion: "case/1",
      threadId: otherRoomTurn.turn.threadId,
      revision: "0",
      epoch: otherRoomTurn.turn.epoch,
      throughSeq: "0",
      issues: [],
      openQuestions: [],
      progress: [],
    });
    const stoppedOtherRoom = await executionStore.stopOwnedPreparation({
      actorId: fixture.daniel.id,
      turn: otherRoomTurn.turn,
      workerId: otherRoomTurn.workerId,
    });
    expect(stoppedOtherRoom.status).toBe("finalized");

    const invalidTurn = await caseBriefStore.read({
      principalId: fixture.daniel.id,
      turn: { ...first.turn, threadId: randomUUID() },
    });
    expect(invalidTurn).toEqual({ status: "invalid_input" });
    const foreignActor = await caseBriefStore.read({
      principalId: randomUUID(),
      turn: first.turn,
    });
    expect(foreignActor).toEqual({ status: "denied" });

    const futureUse = createRoomMessageFutureAiUseService({
      database: connection.database,
      fixtureNamespace: namespace,
      now: () => now,
    });
    const stopped = await executionStore.stopOwnedPreparation({
      actorId: fixture.daniel.id,
      turn: first.turn,
      workerId: first.workerId,
    });
    expect(stopped.status).toBe("finalized");

    const unrelatedWithdrawal = await futureUse.withdrawFutureUse(
      fixture.daniel.id,
      fixture.caseId,
      unrelatedMessageId,
      {
        expectedMessageVersion: 1,
        expectedFutureUseVersion: 1,
        expectedFutureUseState: "eligible",
        expectedCompatibilityRevision: sharedAiSourceTimeCompatibilityRevision,
        idempotencyKey: `${keyPrefix}-withdraw-unreferenced-source`,
      },
    );
    expect(unrelatedWithdrawal.withdrawal).toMatchObject({
      messageId: unrelatedMessageId,
      sourceAuthorFutureUseState: "withdrawn",
      transcriptVisibilityChanged: false,
    });

    const afterUnrelatedWithdrawal = await sendAndAcquire(
      fixture.caseId,
      fixture.maya,
      "after-unrelated-withdrawal",
    );
    const validReadQueryOffset = caseBriefBodySelects.length;
    const validBriefRead = await caseBriefStore.read({
      principalId: fixture.maya.id,
      turn: afterUnrelatedWithdrawal.turn,
    });
    expect(validBriefRead).toMatchObject({
      status: "available",
      revision: "2",
    });
    if (validBriefRead.status !== "available") {
      throw new Error(`Expected current Brief, got ${validBriefRead.status}.`);
    }
    expect(
      caseBriefBodySelects
        .slice(validReadQueryOffset)
        .filter((selectedBody) => selectedBody),
    ).toEqual([true]);

    const contextScopeId = randomUUID();
    const defaultContextQueryOffset = caseBriefBodySelects.length;
    const defaultContext = await defaultContextPort.load({
      principalId: fixture.maya.id,
      turn: afterUnrelatedWithdrawal.turn,
      scopeId: contextScopeId,
    });
    expect(defaultContext.status).toBe("allowed");
    if (defaultContext.status !== "allowed") {
      throw new Error(`Expected normal Context, got ${defaultContext.status}.`);
    }
    expect(caseBriefBodySelects.slice(defaultContextQueryOffset)).toHaveLength(
      0,
    );

    const contextWithBrief = await caseBriefContextPort.load({
      principalId: fixture.maya.id,
      turn: afterUnrelatedWithdrawal.turn,
      scopeId: contextScopeId,
    });
    expect(contextWithBrief.status).toBe("allowed");
    if (
      contextWithBrief.status !== "allowed" ||
      contextWithBrief.caseBrief === undefined ||
      contextWithBrief.caseBrief === null
    ) {
      throw new Error("Expected the opted-in Context CaseBrief.");
    }
    expect(contextWithBrief.caseBrief).toEqual({
      brief: validBriefRead.brief,
      contentDigest: expect.stringMatching(/^[a-f0-9]{64}$/),
    });
    expect(contextWithBrief.scope).toEqual(defaultContext.scope);
    expect(contextWithBrief.readStamp).toEqual(defaultContext.readStamp);
    expect(contextWithBrief.messages).toEqual(defaultContext.messages);

    const capturedBrief = caseBriefContextPort.captureForReload({
      turn: afterUnrelatedWithdrawal.turn,
      scope: contextWithBrief.scope,
      caseBrief: contextWithBrief.caseBrief,
    });
    expect(capturedBrief.status).toBe("captured");
    if (capturedBrief.status !== "captured" || !capturedBrief.capturedContext) {
      throw new Error("Expected a valid Brief capture for reload.");
    }
    const reloadedBriefContext = await caseBriefContextPort.load({
      principalId: fixture.maya.id,
      turn: afterUnrelatedWithdrawal.turn,
      scopeId: contextScopeId,
      capturedContext: capturedBrief.capturedContext,
    });
    expect(reloadedBriefContext.status).toBe("allowed");
    if (
      reloadedBriefContext.status !== "allowed" ||
      reloadedBriefContext.caseBrief === undefined
    ) {
      throw new Error("Expected the captured Brief to reload.");
    }
    expect(reloadedBriefContext.caseBrief).toEqual(contextWithBrief.caseBrief);
    expect(reloadedBriefContext.scope).toEqual(contextWithBrief.scope);
    expect(reloadedBriefContext.readStamp).toEqual(contextWithBrief.readStamp);
    expect(reloadedBriefContext.messages).toEqual(contextWithBrief.messages);

    const reloadedCaseBrief = reloadedBriefContext.caseBrief;
    if (reloadedCaseBrief === undefined || reloadedCaseBrief === null) {
      throw new Error("Expected the captured revision 2 CaseBrief.");
    }
    expect(reloadedCaseBrief.brief.revision).toBe("2");

    let guardedCountTransportCalls = 0;
    const guardedCountTransport: ConversationContextCountInput = async (
      projection,
    ) => {
      guardedCountTransportCalls += 1;
      return {
        status: "counted",
        requestDigest: projection.requestDigest,
        projectionDigest: projection.projectionDigest,
        inputTokens: 128,
        method: "test_fixture",
      };
    };
    const countProjection: ConversationInputCountProjection = {
      schemaVersion: "ecr_input_count_projection/1",
      requestDigest: "a".repeat(64),
      projectionDigest: "b".repeat(64),
      request: {
        model: "fake/shared-case-brief-count",
        input: [],
      },
    };
    const freshCountInput = (
      caseBrief?: FreshContextCountCaseBriefCoordinate | null,
      port = caseBriefContextPort,
    ) => {
      const freshCountOptions = {
        countInput: guardedCountTransport,
        sourcePort: port.sourcePort,
        principalId: fixture.maya.id,
        turn: afterUnrelatedWithdrawal.turn,
        scope: reloadedBriefContext.scope,
        readStamp: reloadedBriefContext.readStamp,
        ...(caseBrief === undefined ? {} : { caseBrief }),
        checkContextSources: port.checkContextSources,
      };
      return createFreshConversationContextCountInput(freshCountOptions);
    };
    const currentBriefCoordinate = {
      revision: reloadedCaseBrief.brief.revision,
      contentDigest: reloadedCaseBrief.contentDigest,
    };
    const currentBriefCount = await freshCountInput(currentBriefCoordinate)(
      countProjection,
    );
    expect(currentBriefCount).toMatchObject({ status: "counted" });
    expect(guardedCountTransportCalls).toBe(1);

    const changedDigestCount = await freshCountInput({
      ...currentBriefCoordinate,
      contentDigest: "0".repeat(64),
    })(countProjection);
    expect(changedDigestCount).toEqual({ status: "unavailable" });
    expect(guardedCountTransportCalls).toBe(1);

    const explicitEmptyBriefReadOffset = caseBriefBodySelects.length;
    const explicitEmptyBriefCount =
      await freshCountInput(null)(countProjection);
    expect(explicitEmptyBriefCount).toMatchObject({ status: "counted" });
    expect(caseBriefBodySelects.slice(explicitEmptyBriefReadOffset)).toEqual(
      [],
    );
    expect(guardedCountTransportCalls).toBe(2);

    const omittedBriefReadOffset = caseBriefBodySelects.length;
    const omittedBriefCount = await freshCountInput()(countProjection);
    expect(omittedBriefCount).toMatchObject({ status: "counted" });
    expect(caseBriefBodySelects.slice(omittedBriefReadOffset)).toEqual([]);
    expect(guardedCountTransportCalls).toBe(3);

    const disabledPortReadOffset = caseBriefBodySelects.length;
    const disabledPortCount = await freshCountInput(
      null,
      defaultContextPort,
    )(countProjection);
    expect(disabledPortCount).toEqual({ status: "unavailable" });
    expect(caseBriefBodySelects.slice(disabledPortReadOffset)).toEqual([]);
    expect(guardedCountTransportCalls).toBe(3);

    const withdrawn = await futureUse.withdrawFutureUse(
      fixture.maya.id,
      fixture.caseId,
      ordinaryMessageId,
      {
        expectedMessageVersion: 1,
        expectedFutureUseVersion: 1,
        expectedFutureUseState: "eligible",
        expectedCompatibilityRevision: sharedAiSourceTimeCompatibilityRevision,
        idempotencyKey: `${keyPrefix}-withdraw-source`,
      },
    );
    expect(withdrawn.withdrawal).toMatchObject({
      messageId: ordinaryMessageId,
      sourceAuthorFutureUseState: "withdrawn",
      transcriptVisibilityChanged: false,
    });

    const freshAfterWithdrawal = await caseBriefContextPort.load({
      principalId: fixture.maya.id,
      turn: afterUnrelatedWithdrawal.turn,
      scopeId: contextScopeId,
    });
    expect(freshAfterWithdrawal.status).toBe("allowed");
    if (freshAfterWithdrawal.status !== "allowed") {
      throw new Error("Expected Context to remain available after withdrawal.");
    }
    expect(freshAfterWithdrawal.caseBrief).toBeNull();
    const normalAfterWithdrawal = await defaultContextPort.load({
      principalId: fixture.maya.id,
      turn: afterUnrelatedWithdrawal.turn,
      scopeId: contextScopeId,
    });
    expect(normalAfterWithdrawal.status).toBe("allowed");
    const withdrawnCaptureReload = await caseBriefContextPort.load({
      principalId: fixture.maya.id,
      turn: afterUnrelatedWithdrawal.turn,
      scopeId: contextScopeId,
      capturedContext: capturedBrief.capturedContext,
    });
    expect(withdrawnCaptureReload.status).toBe("authority_changed");

    const stoppedAfterUnrelatedWithdrawal =
      await executionStore.stopOwnedPreparation({
        actorId: fixture.maya.id,
        turn: afterUnrelatedWithdrawal.turn,
        workerId: afterUnrelatedWithdrawal.workerId,
      });
    expect(stoppedAfterUnrelatedWithdrawal.status).toBe("finalized");

    const afterWithdrawal = await sendAndAcquire(
      fixture.caseId,
      fixture.daniel,
      "after-withdrawal",
    );
    const withdrawnReadQueryOffset = caseBriefBodySelects.length;
    const staleBrief = await caseBriefStore.read({
      principalId: fixture.daniel.id,
      turn: afterWithdrawal.turn,
    });
    expect(staleBrief).toEqual({ status: "authority_changed" });
    expect(
      caseBriefBodySelects
        .slice(withdrawnReadQueryOffset)
        .some((selectedBody) => selectedBody),
      "withdrawn Brief must not select its body",
    ).toBe(false);

    const postWithdrawalView = await connection.database.transaction(
      (transaction) =>
        loadSharedRuntimeSourceViewUsing(transaction, {
          fixtureNamespace: namespace,
          principalId: fixture.daniel.id,
          turn: afterWithdrawal.turn,
        }),
    );
    if (postWithdrawalView.status !== "available") {
      throw new Error(
        `Expected current post-withdrawal sources, got ${postWithdrawalView.status}.`,
      );
    }
    const postWithdrawalAssessment = assessCanonicalSourceView(
      { principalId: fixture.daniel.id, turn: afterWithdrawal.turn },
      postWithdrawalView.view,
    );
    if (postWithdrawalAssessment.status !== "ready") {
      throw new Error(
        "Expected a current legal Mention source after withdrawal.",
      );
    }
    const currentTrigger = postWithdrawalAssessment.eligibleRefs.find(
      (ref) => ref.sourceId === afterWithdrawal.sourceMessageId,
    );
    if (!currentTrigger) {
      throw new Error(
        "Expected the current Mention in the eligible source view.",
      );
    }
    const revokedIssueId = randomUUID();
    expect(
      await caseBriefStore.applyDelta({
        principalId: fixture.daniel.id,
        turn: afterWithdrawal.turn,
        delta: {
          baseRevision: "2",
          epoch: afterWithdrawal.turn.epoch,
          throughSeq: currentTrigger.seq,
          scopeDigest: postWithdrawalAssessment.viewDigest,
          sourceRefs: [currentTrigger],
          changes: [
            {
              op: "upsert_issue",
              targetId: revokedIssueId,
              value: {
                id: revokedIssueId,
                summary:
                  "This valid-looking new issue cannot reuse revoked evidence.",
                status: "open",
                perspectives: [],
                hypotheses: [],
                sourceRefs: [currentTrigger],
                supersedes: [],
              },
            },
          ],
        },
      }),
    ).toEqual({ status: "authority_changed" });
  }, 120000);
});
