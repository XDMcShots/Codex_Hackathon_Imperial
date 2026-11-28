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
import {
  privateContextSegments,
  privateMessages,
  privateModelRuns,
} from "@/server/data/schema";
import {
  readPrivateContextAuthorityUsing,
  reconcilePersistedPrivateContextAuthorityUsing,
} from "@/server/domain/private/private-context-authority-read-model";
import { createPrivateConversationService } from "@/server/domain/private/private-conversation-service";
import type { ApplicationError } from "@/shared/contracts/application-error";

const migrationsFolder = fileURLToPath(
  new URL("../../drizzle", import.meta.url),
);

async function expectDatabaseCause(
  operation: PromiseLike<unknown>,
  expected: RegExp,
) {
  let caught: unknown;
  try {
    await operation;
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeDefined();
  const cause = (caught as { cause?: { message?: string } } | undefined)?.cause;
  expect(cause?.message).toMatch(expected);
}

async function expectDatabaseConstraintCause(
  operation: PromiseLike<unknown>,
  expectedConstraint: string,
) {
  let caught: unknown;
  try {
    await operation;
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeDefined();
  const cause = (
    caught as
      | { cause?: { code?: string; constraint?: string; message?: string } }
      | undefined
  )?.cause;
  expect(cause).toMatchObject({
    code: "23505",
    constraint: expectedConstraint,
  });
}

describe("private context authority read model", () => {
  let connection: DatabaseConnection;
  const environment = parseDemoSessionEnvironment(process.env);
  const fixtureNamespace = `${environment.DEMO_FIXTURE_NAMESPACE}-context-authority-${randomUUID()}`;
  let ownerUserId: string;
  let otherUserId: string;

  beforeAll(async () => {
    connection = createDatabaseConnection(environment);
    await migrate(connection.database, { migrationsFolder });
    const [owner, other] = await seedFictionalPrincipals(
      connection.database,
      fixtureNamespace,
    );
    if (!owner || !other) {
      throw new Error("Expected two fictional principals.");
    }
    ownerUserId = owner.id;
    otherUserId = other.id;
  });

  afterAll(async () => {
    await connection.close();
  });

  it("[EMO-CTX-PRI-004] returns only the owner's content-free causal authority and reconciles it", async () => {
    const service = createPrivateConversationService({
      database: connection.database,
      fixtureNamespace,
      forbiddenOutputCanaries: ["PRIVATE_CONTEXT_AUTHORITY_CANARY"],
    });
    const thread = await service.getOrCreateDailyThread(ownerUserId);
    const human = await service.appendHumanMessage(ownerUserId, thread.id, {
      text: "PRIVATE_CONTEXT_AUTHORITY_CANARY must remain outside the authority read model.",
      clientMessageId: `authority-${randomUUID()}`,
      expectedThreadVersion: thread.version,
    });
    await service.runPrivateReflection(ownerUserId, thread.id, human.messageId);

    const input = {
      fixtureNamespace,
      ownerUserId,
      threadId: thread.id,
    };
    const model = await readPrivateContextAuthorityUsing(
      connection.database,
      input,
    );
    const reconciliation = await reconcilePersistedPrivateContextAuthorityUsing(
      connection.database,
      input,
    );

    expect(model.authority).toMatchObject({
      continuityEpoch: 1,
      eligibilityEpoch: 1,
      lastTriggerOrdinal: 1,
    });
    expect(model.currentSegment.id).toBe(
      model.authority.currentContextSegmentId,
    );
    expect(model.messages).toHaveLength(2);
    expect(model.messages[0]).toMatchObject({
      authorType: "human",
      triggerOrdinal: 1,
      replyToTriggerOrdinal: null,
      futureModelUseState: "eligible",
      effectiveFutureUse: { eligible: true, reason: "eligible" },
    });
    expect(model.messages[1]).toMatchObject({
      authorType: "private_ai",
      triggerOrdinal: null,
      replyToTriggerOrdinal: 1,
      futureModelUseState: "legacy_unknown",
      effectiveFutureUse: {
        eligible: false,
        reason: "future_model_use_not_eligible",
      },
    });
    expect(model.modelRunSourceBindings).toHaveLength(2);
    expect(model.modelRunSourceBindings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          sourceMessageId: human.messageId,
          status: "withheld",
        }),
        expect.objectContaining({
          runId: model.messages[1]!.modelRunId,
          sourceMessageId: human.messageId,
          status: "validated",
        }),
      ]),
    );
    expect(reconciliation).toMatchObject({
      status: "reconciled",
      checkedSegmentCount: 1,
      checkedMessageCount: 2,
      checkedHumanTriggerCount: 1,
      checkedAiReplyCount: 1,
    });
    expect(JSON.stringify(model)).not.toContain(
      "PRIVATE_CONTEXT_AUTHORITY_CANARY",
    );
    expect(JSON.stringify(model)).not.toContain('"content"');

    await expect(
      readPrivateContextAuthorityUsing(connection.database, {
        ...input,
        ownerUserId: otherUserId,
      }),
    ).rejects.toMatchObject({
      code: "not_found",
    } satisfies Partial<ApplicationError>);
  });

  it("[EMO-CTX-PRI-003] rejects forged segments and cross-scope or AI run sources before they pollute the ledger", async () => {
    const service = createPrivateConversationService({
      database: connection.database,
      fixtureNamespace,
    });
    const ownerThread = await service.getOrCreateDailyThread(ownerUserId);
    const ownerHuman = await service.appendHumanMessage(
      ownerUserId,
      ownerThread.id,
      {
        text: "Create one exact owner AI source for the write-fence check.",
        clientMessageId: `authority-owner-${randomUUID()}`,
        expectedThreadVersion: ownerThread.version,
      },
    );
    await service.runPrivateConversation(
      ownerUserId,
      ownerThread.id,
      ownerHuman.messageId,
    );
    const ownerModel = await readPrivateContextAuthorityUsing(
      connection.database,
      {
        fixtureNamespace,
        ownerUserId,
        threadId: ownerThread.id,
      },
    );
    const ownerAi = ownerModel.messages.find(
      (message) => message.authorType === "private_ai",
    );
    if (!ownerAi?.modelRunId) {
      throw new Error("Expected one exact owner AI message and model run.");
    }

    const otherThread = await service.getOrCreateDailyThread(otherUserId);
    const otherHuman = await service.appendHumanMessage(
      otherUserId,
      otherThread.id,
      {
        text: "This exact source belongs only to the other owner.",
        clientMessageId: `authority-other-${randomUUID()}`,
        expectedThreadVersion: otherThread.version,
      },
    );
    const runShape = {
      threadId: ownerThread.id,
      ownerUserId,
      taskId: "AI-PRI-CONVERSE-001" as const,
      taskVersion: "3.0.0",
      promptVersion: "p1",
      schemaVersion: "1",
      status: "withheld" as const,
      failureKind: "pending_execution" as const,
      fixtureNamespace,
    };

    await expectDatabaseCause(
      connection.database.insert(privateModelRuns).values({
        ...runShape,
        id: randomUUID(),
        sourceMessageId: otherHuman.messageId,
        idempotencyKey: `authority-cross-scope-${randomUUID()}`,
      }),
      /exact committed human source/,
    );
    await expectDatabaseCause(
      connection.database.insert(privateModelRuns).values({
        ...runShape,
        id: randomUUID(),
        sourceMessageId: ownerAi.id,
        idempotencyKey: `authority-ai-source-${randomUUID()}`,
      }),
      /exact committed human source/,
    );
    await expectDatabaseCause(
      connection.database.insert(privateContextSegments).values({
        id: randomUUID(),
        threadId: ownerThread.id,
        ownerUserId,
        segmentOrdinal: 2,
        provenance: "new_write",
        fixtureNamespace,
      }),
      /unsupported private context segment insertion/,
    );
    const invalidReplyTime = new Date("2026-07-31T15:00:00.000Z");
    await expectDatabaseCause(
      connection.database.insert(privateMessages).values({
        id: randomUUID(),
        threadId: ownerThread.id,
        ownerUserId,
        authorType: "private_ai",
        content: "A causally inverted duplicate must never persist.",
        modelRunId: ownerAi.modelRunId,
        status: "committed",
        threadSequence: 1,
        contextSegmentId: ownerAi.contextSegmentId,
        continuityEpoch: ownerAi.continuityEpoch,
        triggerOrdinal: null,
        replyToTriggerOrdinal: ownerAi.replyToTriggerOrdinal,
        futureModelUseState: "legacy_unknown",
        futureModelUseVersion: 0,
        contextAuthorityProvenance: "new_write",
        contextAuthorityRecordedAt: invalidReplyTime,
        createdAt: invalidReplyTime,
        version: 1,
        fixtureNamespace,
      }),
      /message sequence is not the current thread position/,
    );
    const duplicateReplyTime = new Date("2026-07-31T15:01:00.000Z");
    await expectDatabaseConstraintCause(
      connection.database.insert(privateMessages).values({
        id: randomUUID(),
        threadId: ownerThread.id,
        ownerUserId,
        authorType: "private_ai",
        content: "A model run must materialize at most one AI reply.",
        modelRunId: ownerAi.modelRunId,
        status: "committed",
        threadSequence: ownerModel.thread.version,
        contextSegmentId: ownerAi.contextSegmentId,
        continuityEpoch: ownerAi.continuityEpoch,
        triggerOrdinal: null,
        replyToTriggerOrdinal: ownerAi.replyToTriggerOrdinal,
        futureModelUseState: "legacy_unknown",
        futureModelUseVersion: 0,
        contextAuthorityProvenance: "new_write",
        contextAuthorityRecordedAt: duplicateReplyTime,
        createdAt: duplicateReplyTime,
        version: 1,
        fixtureNamespace,
      }),
      "private_messages_ai_model_run_unique",
    );
    await expectDatabaseCause(
      connection.database
        .update(privateModelRuns)
        .set({
          status: "withheld",
          failureKind: "authority_changed",
          returnedModel: null,
          latencyMs: null,
        })
        .where(eq(privateModelRuns.id, ownerAi.modelRunId)),
      /validated private model run is immutable/,
    );

    await expect(
      reconcilePersistedPrivateContextAuthorityUsing(connection.database, {
        fixtureNamespace,
        ownerUserId,
        threadId: ownerThread.id,
      }),
    ).resolves.toMatchObject({ status: "reconciled" });
  });
});
