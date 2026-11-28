import { createHash, randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";

import { and, eq, sql } from "drizzle-orm";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { parseDatabaseEnvironment } from "@/server/config/database-environment";
import {
  createDatabaseConnection,
  type DatabaseConnection,
} from "@/server/data/database";
import { seedFictionalPrincipals } from "@/server/data/fixtures/fictional-principals";
import {
  operationReceipts,
  personalContextDecisions,
  personalContextItems,
  personalContextItemVersions,
  personalContextModelDependencies,
  privateMessages,
  privateModelRuns,
  privateThreadContextAuthorities,
  privateThreads,
} from "@/server/data/schema";

const migrationsFolder = fileURLToPath(
  new URL("../../drizzle", import.meta.url),
);

function hash(value: string) {
  return createHash("sha256").update(value).digest("hex");
}

describe("Personal Context C1 schema", () => {
  let connection: DatabaseConnection;
  const environment = parseDatabaseEnvironment(process.env);
  const fixtureNamespace = `${environment.DEMO_FIXTURE_NAMESPACE}-personal-context-${randomUUID()}`;
  let mayaId = "";
  let danielId = "";
  let mayaPreference: Readonly<{ contentHash: string; itemId: string }>;

  beforeAll(async () => {
    connection = createDatabaseConnection(environment);
    await migrate(connection.database, { migrationsFolder });
    const [maya, daniel] = await seedFictionalPrincipals(
      connection.database,
      fixtureNamespace,
    );
    if (!maya || !daniel) {
      throw new Error("Expected two fictional principals.");
    }
    mayaId = maya.id;
    danielId = daniel.id;
    mayaPreference = await createMayaPreference();
  });

  afterAll(async () => {
    await connection.close();
  });

  async function createReceipt(input: {
    actorUserId: string;
    commandType: string;
    targetId: string;
    resultingVersion: number;
  }) {
    const operationId = randomUUID();
    await connection.database.insert(operationReceipts).values({
      id: operationId,
      actorUserId: input.actorUserId,
      commandType: input.commandType,
      idempotencyKey: `context_${randomUUID()}`,
      requestFingerprint: hash(
        `${input.commandType}:${input.targetId}:${input.resultingVersion}`,
      ),
      targetId: input.targetId,
      resultingVersion: input.resultingVersion,
      committedAt: new Date("2026-07-26T12:00:00.000Z"),
      fixtureNamespace,
    });
    return operationId;
  }

  async function createMayaPreference() {
    const itemId = randomUUID();
    const operationId = await createReceipt({
      actorUserId: mayaId,
      commandType: "personal_context.create",
      targetId: itemId,
      resultingVersion: 1,
    });
    const contentHash = hash("response_length:concise");

    await connection.database.insert(personalContextItems).values({
      id: itemId,
      ownerUserId: mayaId,
      kind: "response_length",
      currentVersion: 1,
      currentStatus: "active",
      fixtureNamespace,
    });
    await connection.database.insert(personalContextItemVersions).values({
      itemId,
      version: 1,
      ownerUserId: mayaId,
      kind: "response_length",
      normalizedValue: "concise",
      ownerFacingLabel: "Concise responses",
      effect:
        "Keep the response concise while preserving material uncertainty and safety information.",
      contextClass: "delivery_preference",
      sensitivity: "low",
      purpose: "private_companion_response_presentation",
      taxonomyPolicyVersion: "personal_context_taxonomy_v1",
      deliveryPolicyVersion: "personal_context_delivery_v1",
      contentHash,
      operation: "create",
      operationId,
      fixtureNamespace,
    });
    await connection.database.insert(personalContextDecisions).values({
      id: randomUUID(),
      itemId,
      itemVersion: 1,
      actorUserId: mayaId,
      decision: "create",
      operationId,
      fixtureNamespace,
    });

    return { contentHash, itemId };
  }

  it("[EMO-CONTEXT-C1-001][005] stores one exact owner preference with no expiry surface", async () => {
    const { itemId } = mayaPreference;

    const [item] = await connection.database
      .select()
      .from(personalContextItems)
      .where(
        and(
          eq(personalContextItems.fixtureNamespace, fixtureNamespace),
          eq(personalContextItems.id, itemId),
          eq(personalContextItems.ownerUserId, mayaId),
        ),
      );
    expect(item).toMatchObject({
      currentStatus: "active",
      currentVersion: 1,
      kind: "response_length",
    });

    const result = await connection.database.execute<{
      column_name: string;
    }>(sql`
      select column_name
      from information_schema.columns
      where table_schema = 'public'
        and table_name in (
          'personal_context_items',
          'personal_context_item_versions',
          'personal_context_decisions'
        )
        and column_name in ('expires_at', 'review_at', 'confirmed_until')
    `);
    expect(result.rows).toEqual([]);
  });

  it("[EMO-CONTEXT-C1-002] rejects duplicate kinds and cross-kind values", async () => {
    const first = mayaPreference;
    const duplicateId = randomUUID();

    await expect(
      connection.database.insert(personalContextItems).values({
        id: duplicateId,
        ownerUserId: mayaId,
        kind: "response_length",
        fixtureNamespace,
      }),
    ).rejects.toThrow();

    const operationId = await createReceipt({
      actorUserId: danielId,
      commandType: "personal_context.create",
      targetId: duplicateId,
      resultingVersion: 1,
    });
    await connection.database.insert(personalContextItems).values({
      id: duplicateId,
      ownerUserId: danielId,
      kind: "response_length",
      fixtureNamespace,
    });

    await expect(
      connection.database.insert(personalContextItemVersions).values({
        itemId: duplicateId,
        version: 1,
        ownerUserId: danielId,
        kind: "response_length",
        normalizedValue: "direct",
        ownerFacingLabel: "Invalid cross-kind value",
        effect: "This row must not be accepted.",
        contextClass: "delivery_preference",
        sensitivity: "low",
        purpose: "private_companion_response_presentation",
        taxonomyPolicyVersion: "personal_context_taxonomy_v1",
        deliveryPolicyVersion: "personal_context_delivery_v1",
        contentHash: hash("response_length:direct"),
        operation: "create",
        operationId,
        fixtureNamespace,
      }),
    ).rejects.toThrow();

    expect(first.itemId).not.toBe(duplicateId);
  });

  it("[EMO-CONTEXT-C1-003][007] binds decisions and model dependencies to the exact owner", async () => {
    const { contentHash, itemId } = mayaPreference;
    const foreignDecisionOperationId = await createReceipt({
      actorUserId: danielId,
      commandType: "personal_context.withdraw",
      targetId: itemId,
      resultingVersion: 1,
    });

    await expect(
      connection.database.insert(personalContextDecisions).values({
        id: randomUUID(),
        itemId,
        itemVersion: 1,
        actorUserId: danielId,
        decision: "withdraw",
        operationId: foreignDecisionOperationId,
        fixtureNamespace,
      }),
    ).rejects.toThrow();

    const threadId = randomUUID();
    const messageId = randomUUID();
    const runId = randomUUID();
    await connection.database.insert(privateThreads).values({
      id: threadId,
      ownerUserId: danielId,
      purpose: "daily_reflection",
      fixtureNamespace,
    });
    const [contextAuthority] = await connection.database
      .select({
        currentContextSegmentId:
          privateThreadContextAuthorities.currentContextSegmentId,
        continuityEpoch: privateThreadContextAuthorities.continuityEpoch,
      })
      .from(privateThreadContextAuthorities)
      .where(eq(privateThreadContextAuthorities.threadId, threadId));
    if (!contextAuthority) {
      throw new Error("Expected Private context authority.");
    }
    const privateMessageCreatedAt = new Date("2026-07-31T12:00:00.000Z");
    await connection.database.insert(privateMessages).values({
      id: messageId,
      threadId,
      ownerUserId: danielId,
      authorType: "human",
      content: "A fictional private message.",
      clientMessageId: randomUUID(),
      threadSequence: 1,
      contextSegmentId: contextAuthority.currentContextSegmentId,
      continuityEpoch: contextAuthority.continuityEpoch,
      triggerOrdinal: null,
      replyToTriggerOrdinal: null,
      futureModelUseState: "eligible",
      futureModelUseVersion: 1,
      contextAuthorityProvenance: "new_write",
      contextAuthorityRecordedAt: privateMessageCreatedAt,
      createdAt: privateMessageCreatedAt,
      fixtureNamespace,
    });
    await connection.database.insert(privateModelRuns).values({
      id: runId,
      threadId,
      ownerUserId: danielId,
      sourceMessageId: messageId,
      taskId: "AI-PRI-CONVERSE-001",
      taskVersion: "1.0.0",
      promptVersion: "p1",
      schemaVersion: "1",
      idempotencyKey: `context_run_${randomUUID()}`,
      status: "withheld",
      failureKind: "pending_execution",
      fixtureNamespace,
    });

    await expect(
      connection.database.insert(personalContextModelDependencies).values({
        runId,
        ownerUserId: danielId,
        itemId,
        itemVersion: 1,
        purpose: "private_companion_response_presentation",
        policyVersion: "personal_context_delivery_v1",
        ordinal: 0,
        contentHash,
        fixtureNamespace,
      }),
    ).rejects.toThrow();
  });
});
