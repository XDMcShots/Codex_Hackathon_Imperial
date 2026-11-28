import { randomUUID } from "node:crypto";

import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { parseDemoSessionEnvironment } from "@/server/config/demo-session-environment";
import {
  createDatabaseConnection,
  type DatabaseConnection,
} from "@/server/data/database";
import { seedFictionalPrincipals } from "@/server/data/fixtures/fictional-principals";
import { privateRuntimePublications } from "@/server/data/schema";
import { readPrivateContextAuthorityUsing } from "@/server/domain/private/private-context-authority-read-model";
import { createPrivateConversationService } from "@/server/domain/private/private-conversation-service";
import { loadPrivateRuntimePublicationsUsing } from "@/server/domain/private/private-runtime-publication-read-model";

describe("private runtime publication read model", () => {
  let connection: DatabaseConnection | undefined;
  const environment = parseDemoSessionEnvironment(process.env);

  beforeAll(() => {
    connection = createDatabaseConnection(environment);
  });

  afterAll(async () => {
    await connection?.close();
  });

  async function createReplyFixture(
    fixtureNamespace: string,
    ownerUserId: string,
    label: string,
  ) {
    if (!connection) throw new Error("Database connection is not initialized.");

    const service = createPrivateConversationService({
      database: connection.database,
      fixtureNamespace,
    });
    const thread = await service.getOrCreateDailyThread(ownerUserId);
    const human = await service.appendHumanMessage(ownerUserId, thread.id, {
      text: `Publication metadata storage fixture ${label} ${randomUUID()}`,
      clientMessageId: `publication_${randomUUID()}`,
      expectedThreadVersion: thread.version,
    });
    await service.runPrivateReflection(ownerUserId, thread.id, human.messageId);

    const model = await readPrivateContextAuthorityUsing(connection.database, {
      fixtureNamespace,
      ownerUserId,
      threadId: thread.id,
    });
    const trigger = model.messages.find(
      (message) => message.id === human.messageId,
    );
    const output = model.messages.find(
      (message) => message.authorType === "private_ai",
    );
    if (!trigger || !output?.modelRunId) {
      throw new Error("Expected fixture human and validated AI rows.");
    }

    return {
      fixtureNamespace,
      ownerUserId,
      threadId: thread.id,
      trigger,
      output,
      triggerRef: {
        threadId: trigger.threadId,
        sourceId: trigger.id,
        revision: String(trigger.version),
        seq: String(trigger.threadSequence),
        author: { kind: "human" as const, actorId: trigger.ownerUserId },
        eligibilityRevision: String(trigger.futureModelUseVersion),
      },
    } as const;
  }

  async function insertPublicationStorageFixture(
    fixture: Awaited<ReturnType<typeof createReplyFixture>>,
    overrides: Partial<typeof privateRuntimePublications.$inferInsert> = {},
  ) {
    if (!connection) throw new Error("Database connection is not initialized.");

    const row = {
      receiptId: randomUUID(),
      fixtureNamespace: fixture.fixtureNamespace,
      ownerUserId: fixture.ownerUserId,
      threadId: fixture.threadId,
      revision: 1n,
      state: "published" as const,
      contextSegmentId: fixture.output.contextSegmentId,
      epoch: BigInt(fixture.output.continuityEpoch),
      runtimeRevision: "runtime-private-v1",
      sourceManifestDigest: "a".repeat(64),
      outputMessageId: fixture.output.id,
      outputRevision: BigInt(fixture.output.version),
      outputSeq: BigInt(fixture.output.threadSequence),
      runId: fixture.output.modelRunId!,
      trigger: fixture.triggerRef,
      dependencies: [fixture.triggerRef],
      ...overrides,
    };

    // Storage-only fixture: this insert is not evidence of a production publisher.
    await connection.database.insert(privateRuntimePublications).values(row);
    return row;
  }

  it("returns a receipt only for the matching namespace, owner, and thread", async () => {
    if (!connection) throw new Error("Database connection is not initialized.");

    const fixtureNamespace = `${environment.DEMO_FIXTURE_NAMESPACE}-publication-scope-${randomUUID()}`;
    const [owner, otherOwner] = await seedFictionalPrincipals(
      connection.database,
      fixtureNamespace,
    );
    if (!owner || !otherOwner) {
      throw new Error("Expected two fictional principals.");
    }
    const fixture = await createReplyFixture(
      fixtureNamespace,
      owner.id,
      "scope-positive",
    );
    const inserted = await insertPublicationStorageFixture(fixture);
    const exactScope = {
      fixtureNamespace,
      ownerUserId: owner.id,
      threadId: fixture.threadId,
    };
    const positive = await loadPrivateRuntimePublicationsUsing(
      connection.database,
      exactScope,
    );

    expect(positive).toHaveLength(1);
    expect(positive[0]?.receiptId).toBe(inserted.receiptId);
    await expect(
      loadPrivateRuntimePublicationsUsing(connection.database, {
        ...exactScope,
        ownerUserId: otherOwner.id,
      }),
    ).resolves.toEqual([]);
    await expect(
      loadPrivateRuntimePublicationsUsing(connection.database, {
        ...exactScope,
        fixtureNamespace: `${fixtureNamespace}-wrong`,
      }),
    ).resolves.toEqual([]);
    await expect(
      loadPrivateRuntimePublicationsUsing(connection.database, {
        ...exactScope,
        threadId: randomUUID(),
      }),
    ).resolves.toEqual([]);
  });

  it("round-trips exact refs and bigint counters without writing or returning content", async () => {
    if (!connection) throw new Error("Database connection is not initialized.");

    const fixtureNamespace = `${environment.DEMO_FIXTURE_NAMESPACE}-publication-roundtrip-${randomUUID()}`;
    const [owner] = await seedFictionalPrincipals(
      connection.database,
      fixtureNamespace,
    );
    if (!owner) throw new Error("Expected a fictional principal.");
    const fixture = await createReplyFixture(
      fixtureNamespace,
      owner.id,
      "roundtrip",
    );
    const revision = 9_007_199_254_740_993n;
    const inserted = await insertPublicationStorageFixture(fixture, {
      revision,
    });
    const [before] = await connection.database
      .select()
      .from(privateRuntimePublications)
      .where(eq(privateRuntimePublications.receiptId, inserted.receiptId));

    const result = await loadPrivateRuntimePublicationsUsing(
      connection.database,
      {
        fixtureNamespace,
        ownerUserId: owner.id,
        threadId: fixture.threadId,
      },
    );
    const [after] = await connection.database
      .select()
      .from(privateRuntimePublications)
      .where(eq(privateRuntimePublications.receiptId, inserted.receiptId));

    expect(result).toEqual([
      {
        schemaVersion: "private_runtime_publication/1",
        receiptId: inserted.receiptId,
        revision: revision.toString(),
        fixtureNamespace,
        threadId: fixture.threadId,
        ownerId: owner.id,
        contextSegmentId: fixture.output.contextSegmentId,
        epoch: String(fixture.output.continuityEpoch),
        output: {
          sourceId: fixture.output.id,
          revision: String(fixture.output.version),
          seq: String(fixture.output.threadSequence),
        },
        runId: fixture.output.modelRunId,
        trigger: fixture.triggerRef,
        runtimeRevision: "runtime-private-v1",
        sourceManifestDigest: "a".repeat(64),
        dependencies: [fixture.triggerRef],
        state: "published",
      },
    ]);
    expect(result[0]?.revision).toBe("9007199254740993");
    expect(before).toEqual(after);
    expect(before).not.toHaveProperty("content");
  });

  it("rejects the complete read when a JSONB SourceRef is malformed", async () => {
    if (!connection) throw new Error("Database connection is not initialized.");

    const fixtureNamespace = `${environment.DEMO_FIXTURE_NAMESPACE}-publication-malformed-${randomUUID()}`;
    const [owner] = await seedFictionalPrincipals(
      connection.database,
      fixtureNamespace,
    );
    if (!owner) throw new Error("Expected a fictional principal.");
    const fixture = await createReplyFixture(
      fixtureNamespace,
      owner.id,
      "malformed-ref",
    );
    await insertPublicationStorageFixture(fixture, {
      dependencies: [fixture.triggerRef, { ...fixture.triggerRef, seq: "01" }],
    });

    await expect(
      loadPrivateRuntimePublicationsUsing(connection.database, {
        fixtureNamespace,
        ownerUserId: owner.id,
        threadId: fixture.threadId,
      }),
    ).rejects.toMatchObject({
      name: "PrivateRuntimePublicationReadError",
      message: "Private runtime publication metadata could not be read.",
    });
  });

  it("propagates query failure as a sanitized error instead of an empty list", async () => {
    if (!connection) throw new Error("Database connection is not initialized.");

    await connection.database.transaction(async (transaction) => {
      await transaction.execute(sql`set local search_path = pg_catalog`);
      await expect(
        loadPrivateRuntimePublicationsUsing(transaction, {
          fixtureNamespace: `${environment.DEMO_FIXTURE_NAMESPACE}-publication-query-failure-${randomUUID()}`,
          ownerUserId: randomUUID(),
          threadId: randomUUID(),
        }),
      ).rejects.toMatchObject({
        name: "PrivateRuntimePublicationReadError",
        message: "Private runtime publication metadata could not be read.",
      });
    });
  });
});
