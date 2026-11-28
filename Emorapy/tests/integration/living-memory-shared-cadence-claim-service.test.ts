import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";

import { and, asc, eq } from "drizzle-orm";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { sharedAiSourceTimeCompatibilityRevision } from "@/server/config/shared-ai-source-time-environment";
import { parseDatabaseEnvironment } from "@/server/config/database-environment";
import {
  createDatabaseConnection,
  type DatabaseConnection,
} from "@/server/data/database";
import {
  modelExecutionReceipts,
  providerExposureAttempts,
  repairCases,
  relationships,
  sharedLivingMemoryCadenceIntents,
  sharedLivingMemoryCadenceIntentSources,
  sharedLivingMemoryCadenceIntentStates,
  sharedLivingMemoryRuns,
} from "@/server/data/schema";
import { createLivingMemoryService } from "@/server/domain/living-memory/living-memory-service";
import {
  createLivingMemorySharedCadenceClaimService,
  sharedLivingMemoryPreExposureClaimLeaseMs,
} from "@/server/domain/living-memory/living-memory-shared-cadence-claim-service";
import { createRoomMessageFutureAiUseService } from "@/server/domain/room/room-message-future-ai-use-service";
import type { ApplicationError } from "@/shared/contracts/application-error";

import { createActiveRoomHarness } from "./support/active-room-harness";

const migrationsFolder = fileURLToPath(
  new URL("../../drizzle", import.meta.url),
);

describe("MEM-001D1B2B1 actor-neutral pre-exposure claims", () => {
  let connection: DatabaseConnection;
  const environment = parseDatabaseEnvironment(process.env);
  const runNamespace = `${environment.DEMO_FIXTURE_NAMESPACE}-mem001d1b2b1-${randomUUID()}`;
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
    let currentTime = new Date("2026-08-10T12:00:00.000Z");
    const active = await createActiveRoomHarness({
      connection,
      fixtureNamespace,
      now: currentTime,
      keyPrefix: `mem001d1b2b1-${caseIndex}`,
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
      now: () => currentTime,
    });
    await memory.authority.decide(active.maya.id, {
      decision: "grant",
      contractVersion: "living_memory_service_consent.v1",
      idempotencyKey: `memd1b2b1_grant_maya_${caseIndex}`,
    });
    await memory.authority.decide(active.daniel.id, {
      decision: "grant",
      contractVersion: "living_memory_service_consent.v1",
      idempotencyKey: `memd1b2b1_grant_daniel_${caseIndex}`,
    });
    const initialRoom = await active.room.getRoom(
      active.maya.id,
      active.caseId,
    );
    let tokenIndex = 0;
    const claims = createLivingMemorySharedCadenceClaimService({
      database: connection.database,
      fixtureNamespace,
      enabled: true,
      now: () => currentTime,
      createClaimToken: () =>
        `mem001d1b2b1_claim_token_${caseIndex}_${++tokenIndex}_1234567890`,
    });
    return {
      ...active,
      fixtureNamespace,
      memory,
      claims,
      relationshipId: repairCase.relationshipId,
      relationshipVersion: relationship.version,
      roomId: initialRoom.roomId,
      roomVersion: initialRoom.roomVersion,
      sentMessageCount: 0,
      setTime(value: Date) {
        currentTime = value;
      },
      getTime() {
        return currentTime;
      },
    };
  }

  async function sendAlternatingMessages(
    harness: Awaited<ReturnType<typeof createHarness>>,
    count: number,
  ) {
    const sent: Array<{ id: string; actorUserId: string }> = [];
    let roomVersion = harness.roomVersion;
    for (let index = 0; index < count; index += 1) {
      const messageIndex = harness.sentMessageCount + index;
      const actor = messageIndex % 2 === 0 ? harness.maya : harness.daniel;
      const messageId = randomUUID();
      const result = await harness.room.sendMessage(actor.id, harness.caseId, {
        text: `Pre-exposure claim observation ${messageIndex + 1} from ${actor.displayName}.`,
        clientMessageId: messageId,
        expectedRoomVersion: roomVersion,
        idempotencyKey: `memd1b2b1_message_${caseIndex}_${messageIndex}`,
      });
      roomVersion = result.room.roomVersion;
      sent.push({ id: messageId, actorUserId: actor.id });
    }
    harness.roomVersion = roomVersion;
    harness.sentMessageCount += count;
    return sent;
  }

  async function planIntent(
    harness: Awaited<ReturnType<typeof createHarness>>,
  ) {
    for (let index = 0; index < 64; index += 1) {
      const decision = await harness.memory.sharedCadence.considerNextRoomEvent(
        harness.roomId,
      );
      if (decision.kind === "planned") return decision;
      if (decision.kind === "idle") break;
    }
    throw new Error("Expected one cadence intent.");
  }

  it("serializes duplicate workers, keeps the initiator actor-neutral, and reaches no model or provider", async () => {
    const harness = await createHarness();
    await sendAlternatingMessages(harness, 6);
    const planned = await planIntent(harness);
    const decisions = await Promise.all([
      harness.claims.claimNextIntent(harness.relationshipId),
      harness.claims.claimNextIntent(harness.relationshipId),
    ]);
    const claimed = decisions.find((decision) => decision.kind === "claimed");
    expect(claimed).toMatchObject({
      kind: "claimed",
      intentId: planned.intentId,
    });
    expect(
      decisions.filter((decision) => decision.kind === "idle"),
    ).toHaveLength(1);
    const [state] = await connection.database
      .select()
      .from(sharedLivingMemoryCadenceIntentStates)
      .where(
        eq(sharedLivingMemoryCadenceIntentStates.intentId, planned.intentId),
      );
    expect(state).toMatchObject({ status: "claimed", version: 2 });
    expect(state).not.toHaveProperty("actorUserId");
    expect(state?.claimTokenHash).not.toBe(
      claimed?.kind === "claimed" ? claimed.claimToken : null,
    );
    expect(
      await connection.database
        .select()
        .from(sharedLivingMemoryRuns)
        .where(
          eq(sharedLivingMemoryRuns.fixtureNamespace, harness.fixtureNamespace),
        ),
    ).toHaveLength(0);
    expect(
      await connection.database
        .select()
        .from(modelExecutionReceipts)
        .where(
          eq(modelExecutionReceipts.fixtureNamespace, harness.fixtureNamespace),
        ),
    ).toHaveLength(0);
    expect(
      await connection.database
        .select()
        .from(providerExposureAttempts)
        .where(
          eq(
            providerExposureAttempts.fixtureNamespace,
            harness.fixtureNamespace,
          ),
        ),
    ).toHaveLength(0);
  });

  it("requires the exact opaque token for release and safely reclaims only an expired pre-exposure lease", async () => {
    const harness = await createHarness();
    await sendAlternatingMessages(harness, 6);
    await planIntent(harness);
    const first = await harness.claims.claimNextIntent(harness.relationshipId);
    if (first.kind !== "claimed") throw new Error("Expected first claim.");
    await expect(
      harness.claims.releasePreExposureClaim({
        intentId: first.intentId,
        claimToken: "wrong_claim_token_123456789012345678901234567890",
        expectedStateVersion: first.stateVersion,
      }),
    ).rejects.toMatchObject({
      code: "stale_version",
    } satisfies Partial<ApplicationError>);
    expect(
      await harness.claims.claimNextIntent(harness.relationshipId),
    ).toEqual({ kind: "idle" });

    harness.setTime(
      new Date(
        harness.getTime().getTime() +
          sharedLivingMemoryPreExposureClaimLeaseMs +
          1,
      ),
    );
    const reclaimed = await harness.claims.claimNextIntent(
      harness.relationshipId,
    );
    expect(reclaimed).toMatchObject({
      kind: "claimed",
      intentId: first.intentId,
      stateVersion: first.stateVersion + 1,
    });
    if (reclaimed.kind !== "claimed") throw new Error("Expected reclaim.");
    expect(reclaimed.claimToken).not.toBe(first.claimToken);
    await expect(
      harness.claims.releasePreExposureClaim({
        intentId: first.intentId,
        claimToken: first.claimToken,
        expectedStateVersion: first.stateVersion,
      }),
    ).rejects.toMatchObject({ code: "stale_version" });
    await expect(
      harness.claims.releasePreExposureClaim({
        intentId: reclaimed.intentId,
        claimToken: reclaimed.claimToken,
        expectedStateVersion: reclaimed.stateVersion,
      }),
    ).resolves.toMatchObject({
      status: "pending",
      stateVersion: reclaimed.stateVersion + 1,
    });
  });

  it("terminalizes withdrawn exact authority and lets later eligible history form a new intent", async () => {
    const harness = await createHarness();
    const sources = await sendAlternatingMessages(harness, 6);
    const planned = await planIntent(harness);
    const withdrawnSource = sources[0]!;
    const futureUse = createRoomMessageFutureAiUseService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      now: () => harness.getTime(),
    });
    await futureUse.withdrawFutureUse(
      withdrawnSource.actorUserId,
      harness.caseId,
      withdrawnSource.id,
      {
        expectedMessageVersion: 1,
        expectedFutureUseVersion: 1,
        expectedFutureUseState: "eligible",
        expectedCompatibilityRevision: sharedAiSourceTimeCompatibilityRevision,
        idempotencyKey: `memd1b2b1_withdraw_${caseIndex}`,
      },
    );
    await expect(
      harness.claims.claimNextIntent(harness.relationshipId),
    ).resolves.toMatchObject({
      kind: "stale",
      intentId: planned.intentId,
      reason: "authority_not_current",
    });
    const [stale] = await connection.database
      .select()
      .from(sharedLivingMemoryCadenceIntentStates)
      .where(
        eq(sharedLivingMemoryCadenceIntentStates.intentId, planned.intentId),
      );
    expect(stale).toMatchObject({
      status: "stale",
      claimTokenHash: null,
      leaseExpiresAt: null,
      terminalReason: "authority_not_current",
    });

    harness.setTime(new Date(harness.getTime().getTime() + 31 * 60 * 1000));
    await sendAlternatingMessages(harness, 6);
    const later = await planIntent(harness);
    expect(later.intentId).not.toBe(planned.intentId);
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
    ).toHaveLength(2);
  });

  it("terminalizes an intent when a participant-created proposal wins the race", async () => {
    const harness = await createHarness();
    await sendAlternatingMessages(harness, 6);
    const planned = await planIntent(harness);
    const sources = await connection.database
      .select()
      .from(sharedLivingMemoryCadenceIntentSources)
      .where(
        eq(sharedLivingMemoryCadenceIntentSources.intentId, planned.intentId),
      )
      .orderBy(asc(sharedLivingMemoryCadenceIntentSources.ordinal));
    const checkpoint = sources.at(-1)!;
    await harness.memory.sharedLearning.extractCheckpoint(harness.maya.id, {
      relationshipId: harness.relationshipId,
      caseId: harness.caseId,
      roomId: harness.roomId,
      checkpointMessageId: checkpoint.messageId,
      expectedCheckpointMessageVersion: checkpoint.messageVersion,
      expectedCheckpointFutureUseVersion:
        checkpoint.sourceAuthorFutureUseVersion,
      expectedRelationshipVersion: harness.relationshipVersion,
      sourceMessageIds: sources.map((source) => source.messageId),
      idempotencyKey: `memd1b2b1_proposal_race_${caseIndex}`,
    });
    const receiptsBeforeClaim = await connection.database
      .select()
      .from(modelExecutionReceipts)
      .where(
        eq(modelExecutionReceipts.fixtureNamespace, harness.fixtureNamespace),
      );
    await expect(
      harness.claims.claimNextIntent(harness.relationshipId),
    ).resolves.toMatchObject({
      kind: "stale",
      intentId: planned.intentId,
      reason: "proposal_already_open",
    });
    expect(
      await connection.database
        .select()
        .from(modelExecutionReceipts)
        .where(
          eq(modelExecutionReceipts.fixtureNamespace, harness.fixtureNamespace),
        ),
    ).toHaveLength(receiptsBeforeClaim.length);
    expect(
      await connection.database
        .select()
        .from(providerExposureAttempts)
        .where(
          eq(
            providerExposureAttempts.fixtureNamespace,
            harness.fixtureNamespace,
          ),
        ),
    ).toHaveLength(0);
  });

  it("terminalizes bilateral processing-authority and Relationship reductions without choosing a synthetic participant", async () => {
    const consentHarness = await createHarness();
    await sendAlternatingMessages(consentHarness, 6);
    const consentIntent = await planIntent(consentHarness);
    await consentHarness.memory.authority.decide(consentHarness.daniel.id, {
      decision: "withdraw",
      contractVersion: "living_memory_service_consent.v1",
      expectedVersion: 1,
      idempotencyKey: `memd1b2b1_withdraw_authority_${caseIndex}`,
    });
    await expect(
      consentHarness.claims.claimNextIntent(consentHarness.relationshipId),
    ).resolves.toMatchObject({
      kind: "stale",
      intentId: consentIntent.intentId,
      reason: "authority_not_current",
    });

    const relationshipHarness = await createHarness();
    await sendAlternatingMessages(relationshipHarness, 6);
    const relationshipIntent = await planIntent(relationshipHarness);
    await relationshipHarness.lifecycle.pause(
      relationshipHarness.maya.id,
      relationshipHarness.relationshipId,
      {
        expectedVersion: 1,
        idempotencyKey: `memd1b2b1_pause_relationship_${caseIndex}`,
      },
    );
    await expect(
      relationshipHarness.claims.claimNextIntent(
        relationshipHarness.relationshipId,
      ),
    ).resolves.toMatchObject({
      kind: "stale",
      intentId: relationshipIntent.intentId,
      reason: "authority_not_current",
    });
  });
});
