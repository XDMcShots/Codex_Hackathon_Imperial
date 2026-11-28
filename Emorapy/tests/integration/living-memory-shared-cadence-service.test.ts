import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";

import { and, eq } from "drizzle-orm";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { parseDatabaseEnvironment } from "@/server/config/database-environment";
import {
  createDatabaseConnection,
  type DatabaseConnection,
} from "@/server/data/database";
import {
  repairCases,
  relationships,
  sharedLivingMemoryCadenceIntents,
  sharedLivingMemoryCadenceIntentSources,
  sharedLivingMemoryCadenceStates,
  sharedLivingMemoryRuns,
} from "@/server/data/schema";
import { createLivingMemoryService } from "@/server/domain/living-memory/living-memory-service";

import { createActiveRoomHarness } from "./support/active-room-harness";

const migrationsFolder = fileURLToPath(
  new URL("../../drizzle", import.meta.url),
);

describe("MEM-001D1B2A runtime-inert Shared cadence planner", () => {
  let connection: DatabaseConnection;
  const environment = parseDatabaseEnvironment(process.env);
  const runNamespace = `${environment.DEMO_FIXTURE_NAMESPACE}-mem001d1b2a-${randomUUID()}`;
  let caseIndex = 0;

  beforeAll(async () => {
    connection = createDatabaseConnection(environment);
    await migrate(connection.database, { migrationsFolder });
  });

  afterAll(async () => {
    await connection.close();
  });

  async function createHarness(grantMemory = true) {
    caseIndex += 1;
    const fixtureNamespace = `${runNamespace}-${caseIndex}`;
    const now = new Date("2026-08-10T12:00:00.000Z");
    const active = await createActiveRoomHarness({
      connection,
      fixtureNamespace,
      now,
      keyPrefix: `mem001d1b2a-${caseIndex}`,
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
    if (grantMemory) {
      await memory.authority.decide(active.maya.id, {
        decision: "grant",
        contractVersion: "living_memory_service_consent.v1",
        idempotencyKey: `memd1b2a_grant_maya_${caseIndex}`,
      });
      await memory.authority.decide(active.daniel.id, {
        decision: "grant",
        contractVersion: "living_memory_service_consent.v1",
        idempotencyKey: `memd1b2a_grant_daniel_${caseIndex}`,
      });
    }
    const initialRoom = await active.room.getRoom(
      active.maya.id,
      active.caseId,
    );
    return {
      ...active,
      fixtureNamespace,
      memory,
      now,
      relationshipId: repairCase.relationshipId,
      relationshipVersion: relationship.version,
      roomId: initialRoom.roomId,
      roomVersion: initialRoom.roomVersion,
      sentMessageCount: 0,
    };
  }

  async function sendAlternatingMessages(
    harness: Awaited<ReturnType<typeof createHarness>>,
    count: number,
  ) {
    let roomVersion = harness.roomVersion;
    for (let index = 0; index < count; index += 1) {
      const messageIndex = harness.sentMessageCount + index;
      const actor = messageIndex % 2 === 0 ? harness.maya : harness.daniel;
      const result = await harness.room.sendMessage(actor.id, harness.caseId, {
        text: `Shared cadence observation ${messageIndex + 1} from ${actor.displayName}.`,
        clientMessageId: randomUUID(),
        expectedRoomVersion: roomVersion,
        idempotencyKey: `memd1b2a_message_${caseIndex}_${messageIndex}`,
      });
      roomVersion = result.room.roomVersion;
    }
    harness.roomVersion = roomVersion;
    harness.sentMessageCount += count;
  }

  async function drain(
    harness: Awaited<ReturnType<typeof createHarness>>,
    stopOnPlan = false,
  ) {
    const decisions = [];
    for (let index = 0; index < 64; index += 1) {
      const decision = await harness.memory.sharedCadence.considerNextRoomEvent(
        harness.roomId,
      );
      decisions.push(decision);
      if (
        decision.kind === "idle" ||
        (stopOnPlan && decision.kind === "planned")
      ) {
        return decisions;
      }
    }
    throw new Error("Cadence drain exceeded its bounded event limit.");
  }

  it("creates one actor-neutral exact intent after six balanced messages and performs zero model work", async () => {
    const harness = await createHarness();
    await sendAlternatingMessages(harness, 6);
    const decisions = await drain(harness, true);
    expect(decisions.at(-1)).toMatchObject({
      kind: "planned",
      sourceCount: 6,
    });
    const [intent] = await connection.database
      .select()
      .from(sharedLivingMemoryCadenceIntents)
      .where(
        eq(
          sharedLivingMemoryCadenceIntents.relationshipId,
          harness.relationshipId,
        ),
      )
      .limit(1);
    expect(intent).toMatchObject({
      policyVersion: "room_event_watermark_cadence_v1",
      relationshipVersion: harness.relationshipVersion,
    });
    expect(intent).not.toHaveProperty("actorUserId");
    const sources = await connection.database
      .select()
      .from(sharedLivingMemoryCadenceIntentSources)
      .where(eq(sharedLivingMemoryCadenceIntentSources.intentId, intent!.id));
    expect(sources).toHaveLength(6);
    expect(new Set(sources.map((source) => source.sourceUserId))).toEqual(
      new Set([harness.maya.id, harness.daniel.id]),
    );
    expect(
      await connection.database
        .select()
        .from(sharedLivingMemoryRuns)
        .where(
          eq(sharedLivingMemoryRuns.fixtureNamespace, harness.fixtureNamespace),
        ),
    ).toHaveLength(0);
  });

  it("advances the durable watermark for non-due events and suppresses a second intent while one is pending", async () => {
    const harness = await createHarness();
    await sendAlternatingMessages(harness, 5);
    const beforeThreshold = await drain(harness);
    expect(
      beforeThreshold.some((decision) => decision.kind === "planned"),
    ).toBe(false);
    const [beforeState] = await connection.database
      .select()
      .from(sharedLivingMemoryCadenceStates)
      .where(eq(sharedLivingMemoryCadenceStates.roomId, harness.roomId))
      .limit(1);
    expect(beforeState?.lastDecisionReason).toBe(
      "insufficient_balanced_context",
    );

    await sendAlternatingMessages(harness, 1);
    const concurrent = await Promise.all([
      harness.memory.sharedCadence.considerNextRoomEvent(harness.roomId),
      harness.memory.sharedCadence.considerNextRoomEvent(harness.roomId),
    ]);
    expect(
      concurrent.filter((decision) => decision.kind === "planned"),
    ).toHaveLength(1);
    expect(
      concurrent.filter((decision) => decision.kind === "idle"),
    ).toHaveLength(1);

    await sendAlternatingMessages(harness, 6);
    const afterPending = await drain(harness);
    expect(
      afterPending.filter(
        (decision) =>
          decision.kind === "skipped" && decision.reason === "pending_intent",
      ),
    ).toHaveLength(6);
    const intents = await connection.database
      .select()
      .from(sharedLivingMemoryCadenceIntents)
      .where(
        eq(
          sharedLivingMemoryCadenceIntents.relationshipId,
          harness.relationshipId,
        ),
      );
    expect(intents).toHaveLength(1);
  });

  it("does not reconsider pre-consent Room events after both authorities are later granted", async () => {
    const harness = await createHarness(false);
    await sendAlternatingMessages(harness, 6);
    const denied = await drain(harness);
    expect(
      denied.filter(
        (decision) =>
          decision.kind === "skipped" &&
          decision.reason === "memory_authority_missing",
      ),
    ).toHaveLength(6);
    await harness.memory.authority.decide(harness.maya.id, {
      decision: "grant",
      contractVersion: "living_memory_service_consent.v1",
      idempotencyKey: `memd1b2a_late_grant_maya_${caseIndex}`,
    });
    await harness.memory.authority.decide(harness.daniel.id, {
      decision: "grant",
      contractVersion: "living_memory_service_consent.v1",
      idempotencyKey: `memd1b2a_late_grant_daniel_${caseIndex}`,
    });
    expect(
      await harness.memory.sharedCadence.considerNextRoomEvent(harness.roomId),
    ).toEqual({ kind: "idle" });
    expect(
      await connection.database
        .select()
        .from(sharedLivingMemoryCadenceIntents)
        .where(
          eq(
            sharedLivingMemoryCadenceIntents.relationshipId,
            harness.relationshipId,
          ),
        ),
    ).toHaveLength(0);
  });
});
