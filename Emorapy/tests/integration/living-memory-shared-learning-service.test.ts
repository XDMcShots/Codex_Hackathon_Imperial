import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";

import { and, eq } from "drizzle-orm";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { parseDatabaseEnvironment } from "@/server/config/database-environment";
import { sharedAiSourceTimeCompatibilityRevision } from "@/server/config/shared-ai-source-time-environment";
import { createFakeModelAdapter } from "@/server/ai/fake/fake-model-adapter";
import {
  createDatabaseConnection,
  type DatabaseConnection,
} from "@/server/data/database";
import {
  livingMemoryItemVersions,
  repairCases,
  relationships,
  sharedLivingMemoryCandidates,
  sharedLivingMemoryRuns,
} from "@/server/data/schema";
import { createLivingMemoryService } from "@/server/domain/living-memory/living-memory-service";
import { createLivingMemorySharedLearningService } from "@/server/domain/living-memory/living-memory-shared-learning-service";
import { invalidateLivingMemoryDependentsForSourceMutationUsing } from "@/server/domain/living-memory/living-memory-source-mutation";
import { createRoomMessageFutureAiUseService } from "@/server/domain/room/room-message-future-ai-use-service";
import type { ApplicationError } from "@/shared/contracts/application-error";

import { createActiveRoomHarness } from "./support/active-room-harness";

const migrationsFolder = fileURLToPath(
  new URL("../../drizzle", import.meta.url),
);

describe("MEM-001D1B1 ordinary Shared proposal kernel", () => {
  let connection: DatabaseConnection;
  const environment = parseDatabaseEnvironment(process.env);
  const runNamespace = `${environment.DEMO_FIXTURE_NAMESPACE}-mem001d1b1-${randomUUID()}`;
  let caseIndex = 0;

  beforeAll(async () => {
    connection = createDatabaseConnection(environment);
    await migrate(connection.database, { migrationsFolder });
  });

  afterAll(async () => {
    await connection.close();
  });

  async function createHarness() {
    caseIndex += 1;
    const fixtureNamespace = `${runNamespace}-${caseIndex}`;
    const now = new Date("2026-08-10T12:00:00.000Z");
    const active = await createActiveRoomHarness({
      connection,
      fixtureNamespace,
      now,
      keyPrefix: `mem001d1b1-${caseIndex}`,
    });
    const [repairCase] = await connection.database
      .select({ relationshipId: repairCases.relationshipId })
      .from(repairCases)
      .where(
        and(
          eq(repairCases.fixtureNamespace, fixtureNamespace),
          eq(repairCases.id, active.caseId),
        ),
      )
      .limit(1);
    if (!repairCase) throw new Error("Expected active Repair Case.");
    const [relationship] = await connection.database
      .select({ version: relationships.version })
      .from(relationships)
      .where(eq(relationships.id, repairCase.relationshipId))
      .limit(1);
    if (!relationship) throw new Error("Expected linked Relationship.");
    const memory = createLivingMemoryService({
      database: connection.database,
      fixtureNamespace,
      enabled: true,
      now: () => now,
    });
    await memory.authority.decide(active.maya.id, {
      decision: "grant",
      contractVersion: "living_memory_service_consent.v1",
      idempotencyKey: `memd1b1_grant_maya_${caseIndex}`,
    });
    await memory.authority.decide(active.daniel.id, {
      decision: "grant",
      contractVersion: "living_memory_service_consent.v1",
      idempotencyKey: `memd1b1_grant_daniel_${caseIndex}`,
    });
    const initialRoom = await active.room.getRoom(
      active.maya.id,
      active.caseId,
    );
    const mayaMessageId = randomUUID();
    const first = await active.room.sendMessage(active.maya.id, active.caseId, {
      text: "When plans change, I would like us to check the visible facts first.",
      clientMessageId: mayaMessageId,
      expectedRoomVersion: initialRoom.roomVersion,
      idempotencyKey: `memd1b1_source_maya_${caseIndex}`,
    });
    const danielMessageId = randomUUID();
    const second = await active.room.sendMessage(
      active.daniel.id,
      active.caseId,
      {
        text: "I can pause and restate the change before we decide what to do.",
        clientMessageId: danielMessageId,
        expectedRoomVersion: first.room.roomVersion,
        idempotencyKey: `memd1b1_source_daniel_${caseIndex}`,
      },
    );
    return {
      ...active,
      fixtureNamespace,
      memory,
      now,
      relationshipId: repairCase.relationshipId,
      relationshipVersion: relationship.version,
      mayaMessageId,
      danielMessageId,
      roomId: second.room.roomId,
    };
  }

  function checkpointInput(
    harness: Awaited<ReturnType<typeof createHarness>>,
    idempotencyKey: string,
    fixture: "success" | "wrong_provenance" | "delayed_success" = "success",
  ) {
    return {
      relationshipId: harness.relationshipId,
      caseId: harness.caseId,
      roomId: harness.roomId,
      checkpointMessageId: harness.danielMessageId,
      expectedCheckpointMessageVersion: 1,
      expectedCheckpointFutureUseVersion: 1,
      expectedRelationshipVersion: harness.relationshipVersion,
      sourceMessageIds: [harness.mayaMessageId, harness.danielMessageId],
      idempotencyKey,
      fixture,
    };
  }

  it("materializes one visible actor-free provisional proposal and blocks a second unresolved model proposal", async () => {
    const harness = await createHarness();
    const input = checkpointInput(harness, `memd1b1_extract_${caseIndex}`);
    const created = await harness.memory.sharedLearning.extractCheckpoint(
      harness.maya.id,
      input,
    );
    expect(created).toMatchObject({
      run: { status: "validated", relationshipId: harness.relationshipId },
      idempotencyStatus: "created",
    });
    expect(created.candidates).toHaveLength(1);
    expect(created.candidates[0]).toMatchObject({
      decision: "materialized",
      decisionReason: "materialized",
      relationshipId: harness.relationshipId,
    });
    const itemId = created.candidates[0]!.resultingItemId;
    expect(itemId).not.toBeNull();
    const governance = await harness.memory.relationshipDecisions.read(
      harness.daniel.id,
      itemId!,
    );
    expect(governance.item).toMatchObject({
      scope: "relationship",
      subjectUserId: null,
      state: "provisional",
      versionOrigin: {
        kind: "shared_model_extracted",
        sharedModelRunId: created.run.id,
      },
      atom: {
        memoryClass: "relationship_support_pattern",
        assertionAuthority: "provisional_inference",
        consumers: [
          "relationship_model_compiler",
          "shared_relationship_support_compiler",
          "relationship_support_advisor",
        ],
      },
    });
    expect(governance.decisions).toEqual([]);

    const replay = await harness.memory.sharedLearning.extractCheckpoint(
      harness.maya.id,
      input,
    );
    expect(replay.idempotencyStatus).toBe("replayed");
    await expect(
      harness.memory.sharedLearning.extractCheckpoint(harness.daniel.id, {
        ...input,
        idempotencyKey: `memd1b1_second_open_${caseIndex}`,
      }),
    ).rejects.toMatchObject({
      code: "invalid_transition",
    } satisfies Partial<ApplicationError>);
  });

  it("withholds unauthorized model provenance and creates no candidate item", async () => {
    const harness = await createHarness();
    const result = await harness.memory.sharedLearning.extractCheckpoint(
      harness.maya.id,
      checkpointInput(
        harness,
        `memd1b1_wrong_provenance_${caseIndex}`,
        "wrong_provenance",
      ),
    );
    expect(result).toMatchObject({
      run: {
        status: "withheld",
        failureKind: "wrong_provenance",
      },
      candidates: [],
    });
    const [run] = await connection.database
      .select()
      .from(sharedLivingMemoryRuns)
      .where(eq(sharedLivingMemoryRuns.id, result.run.id))
      .limit(1);
    expect(run).toMatchObject({ candidateCount: 0, returnedModel: null });
  });

  it("withholds an in-flight run when either participant withdraws memory authority", async () => {
    const harness = await createHarness();
    const sharedLearning = createLivingMemorySharedLearningService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      enabled: true,
      items: harness.memory.items,
      now: () => harness.now,
      modelAdapterFactory: (fixture) =>
        createFakeModelAdapter({
          fixture,
          beforeComplete: async () => {
            await harness.memory.authority.decide(harness.daniel.id, {
              decision: "withdraw",
              contractVersion: "living_memory_service_consent.v1",
              expectedVersion: 1,
              idempotencyKey: `memd1b1_withdraw_authority_${caseIndex}`,
            });
          },
        }),
    });
    const result = await sharedLearning.extractCheckpoint(
      harness.maya.id,
      checkpointInput(
        harness,
        `memd1b1_authority_race_${caseIndex}`,
        "delayed_success",
      ),
    );
    expect(result).toMatchObject({
      run: { status: "withheld", failureKind: "context_revoked" },
      candidates: [],
    });
  });

  it("atomically invalidates a materialized proposal when its source author withdraws future Shared-AI use", async () => {
    const harness = await createHarness();
    const result = await harness.memory.sharedLearning.extractCheckpoint(
      harness.maya.id,
      checkpointInput(harness, `memd1b1_withdraw_source_${caseIndex}`),
    );
    const itemId = result.candidates[0]?.resultingItemId;
    if (!itemId) throw new Error("Expected materialized Relationship item.");
    const futureUse = createRoomMessageFutureAiUseService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      now: () => harness.now,
      invalidateLivingMemoryDependents: (transaction, input) =>
        invalidateLivingMemoryDependentsForSourceMutationUsing(
          transaction,
          {
            fixtureNamespace: harness.fixtureNamespace,
            now: () => input.changedAt,
            createId: randomUUID,
            recordEmptyMutation: false,
          },
          input.actorUserId,
          {
            sourceKind: "room_message",
            sourceId: input.messageId,
            previousVersion: input.messageVersion,
            previousContentHash: input.contentHash,
            mutation: "ineligible",
            idempotencyKey: `memsrc_${input.operationId.replaceAll("-", "")}`,
          },
        ),
    });
    const withdrawn = await futureUse.withdrawFutureUse(
      harness.maya.id,
      harness.caseId,
      harness.mayaMessageId,
      {
        expectedMessageVersion: 1,
        expectedFutureUseVersion: 1,
        expectedFutureUseState: "eligible",
        expectedCompatibilityRevision: sharedAiSourceTimeCompatibilityRevision,
        idempotencyKey: `memd1b1_withdraw_message_${caseIndex}`,
      },
    );
    expect(withdrawn.withdrawal).toMatchObject({
      invalidatedLivingMemoryItemCount: 1,
      transcriptVisibilityChanged: false,
    });
    expect(
      await harness.memory.items.read(harness.maya.id, itemId),
    ).toMatchObject({
      state: "invalidated",
      version: 2,
    });
    const [origin] = await connection.database
      .select({ originRunId: livingMemoryItemVersions.originSharedModelRunId })
      .from(livingMemoryItemVersions)
      .where(
        and(
          eq(livingMemoryItemVersions.itemId, itemId),
          eq(livingMemoryItemVersions.version, 1),
        ),
      )
      .limit(1);
    expect(origin?.originRunId).toBe(result.run.id);
    const candidates = await connection.database
      .select()
      .from(sharedLivingMemoryCandidates)
      .where(eq(sharedLivingMemoryCandidates.runId, result.run.id));
    expect(candidates).toHaveLength(1);
  });
});
