import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";

import { and, eq } from "drizzle-orm";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createFakeModelAdapter } from "@/server/ai/fake/fake-model-adapter";
import { parseDemoSessionEnvironment } from "@/server/config/demo-session-environment";
import {
  createDatabaseConnection,
  type DatabaseConnection,
} from "@/server/data/database";
import {
  aiInterventionDependencies,
  aiInterventions,
  capsuleConsentRecords,
  contextCapsules,
  roomDomainEvents,
  roomMessages,
  sharedClaims,
  sharedClaimTransitions,
  sharedClaimVersions,
  sharedFrameDependencies,
  sharedFrames,
} from "@/server/data/schema";
import { createRoomEventService } from "@/server/domain/room/room-event-service";
import { createSharedInterventionService } from "@/server/domain/room/shared-intervention-service";
import { createSharedSourceService } from "@/server/domain/room/shared-source-service";

import { createActiveRoomHarness } from "./support/active-room-harness";

const migrationsFolder = fileURLToPath(
  new URL("../../drizzle", import.meta.url),
);
const currentTime = new Date("2026-07-20T11:00:00.000Z");

describe("shared source correction and invalidation", () => {
  let connection: DatabaseConnection;
  const environment = parseDemoSessionEnvironment(process.env);
  const runNamespace = `${environment.DEMO_FIXTURE_NAMESPACE}-source-${randomUUID()}`;
  let harnessIndex = 0;

  beforeAll(async () => {
    connection = createDatabaseConnection(environment);
    await migrate(connection.database, { migrationsFolder });
  });

  afterAll(async () => {
    await connection.close();
  });

  async function createHarness(label: string) {
    harnessIndex += 1;
    return createActiveRoomHarness({
      connection,
      fixtureNamespace: `${runNamespace}-${harnessIndex}`,
      now: currentTime,
      keyPrefix: `v4d-${label}-${harnessIndex}`,
    });
  }

  it("[EMO-CON-CAPSULE-004][EMO-AI-004][S10] corrects an owned source atomically, invalidates only true dependents, and regenerates only by explicit request", async () => {
    const harness = await createHarness("correct");
    const beforeFrame = harness.generated.result.frame;
    const source = beforeFrame.sources.find(
      (candidate) => candidate.sourceUserId === harness.maya.id,
    );
    if (!source) throw new Error("Expected Maya's exact shared source.");
    const mentionId = randomUUID();
    const sent = await harness.room.sendMessage(
      harness.maya.id,
      harness.caseId,
      {
        text: "@Emorapy, reflect the current permitted sources.",
        clientMessageId: mentionId,
        expectedRoomVersion: harness.generated.result.roomVersion,
        facilitatorRequested: true,
        idempotencyKey: "v4d-correct-human-message",
      },
    );
    const intervention = createSharedInterventionService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      now: () => currentTime,
    });
    const displayed = await intervention.request(
      harness.maya.id,
      harness.caseId,
      {
        directMentionMessageId: mentionId,
        expectedRoomVersion: sent.room.roomVersion,
        expectedCharterVersion: sent.room.charter.version,
        idempotencyKey: "v4d-correct-intervention",
      },
    );
    const beforeRoom = await harness.room.getRoom(
      harness.maya.id,
      harness.caseId,
    );
    expect(beforeRoom.sharedFrame?.id).toBe(beforeFrame.id);
    expect(
      beforeRoom.messages.some(
        (message) => message.authorType === "shared_facilitator",
      ),
    ).toBe(true);

    const sourceService = createSharedSourceService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      now: () => new Date(currentTime.getTime() + 1_000),
    });
    const request = {
      action: "correct" as const,
      exactText:
        "I experienced the dinner-plan change as abrupt, not malicious.",
      claimType: "perspective" as const,
      expectedClaimVersion: source.sourceVersion,
      expectedSourceCapsuleVersion: source.sourceCapsuleVersion,
      expectedRoomVersion: displayed.result.roomVersion,
      idempotencyKey: "v4d-correct-source",
    };
    await expect(
      sourceService.change(harness.daniel.id, harness.caseId, source.claimId, {
        ...request,
        idempotencyKey: "v4d-cross-owner-denial",
      }),
    ).rejects.toMatchObject({ code: "not_found" });
    const changed = await sourceService.change(
      harness.maya.id,
      harness.caseId,
      source.claimId,
      request,
    );
    expect(changed).toMatchObject({
      change: {
        action: "corrected",
        claimId: source.claimId,
        claimVersion: source.sourceVersion + 1,
        sourceCapsuleVersion: source.sourceCapsuleVersion + 1,
        invalidatedFrame: true,
        invalidatedInterventionCount: 0,
      },
      receipt: { idempotencyStatus: "created" },
    });
    await expect(
      sourceService.change(
        harness.maya.id,
        harness.caseId,
        source.claimId,
        request,
      ),
    ).resolves.toMatchObject({
      change: { operationId: changed.change.operationId },
      receipt: { idempotencyStatus: "replayed" },
    });
    await expect(
      sourceService.change(harness.maya.id, harness.caseId, source.claimId, {
        ...request,
        exactText: "A different retry payload.",
      }),
    ).rejects.toMatchObject({ code: "duplicate_mismatch" });
    await expect(
      sourceService.change(harness.maya.id, harness.caseId, source.claimId, {
        ...request,
        idempotencyKey: "v4d-stale-source",
      }),
    ).rejects.toMatchObject({ code: "stale_version" });

    const [stableCapsule] = await connection.database
      .select({ currentVersion: contextCapsules.currentVersion })
      .from(contextCapsules)
      .where(eq(contextCapsules.id, harness.mayaPath.exactCapsule.id));
    expect(stableCapsule?.currentVersion).toBe(source.sourceCapsuleVersion + 1);
    const claimHistory = await connection.database
      .select({
        version: sharedClaimVersions.version,
        status: sharedClaimVersions.status,
        sourceCapsuleVersion: sharedClaimVersions.sourceCapsuleVersion,
      })
      .from(sharedClaimVersions)
      .where(eq(sharedClaimVersions.claimId, source.claimId));
    expect(claimHistory).toEqual([
      {
        version: source.sourceVersion,
        status: "superseded",
        sourceCapsuleVersion: source.sourceCapsuleVersion,
      },
      {
        version: source.sourceVersion + 1,
        status: "current",
        sourceCapsuleVersion: source.sourceCapsuleVersion + 1,
      },
    ]);
    const [transition] = await connection.database
      .select()
      .from(sharedClaimTransitions)
      .where(
        eq(sharedClaimTransitions.operationId, changed.change.operationId),
      );
    expect(transition).toMatchObject({
      action: "correct",
      invalidatedFrameCount: 1,
      invalidatedInterventionCount: 0,
    });
    expect(JSON.stringify(transition)).not.toMatch(
      /exactText|displayContent|private|malicious/i,
    );
    const [approval] = await connection.database
      .select({
        decision: capsuleConsentRecords.decision,
        capsuleVersion: capsuleConsentRecords.capsuleVersion,
      })
      .from(capsuleConsentRecords)
      .where(eq(capsuleConsentRecords.operationId, changed.change.operationId));
    expect(approval).toEqual({
      decision: "source_approve",
      capsuleVersion: source.sourceCapsuleVersion + 1,
    });

    const [invalidFrame] = await connection.database
      .select({
        status: sharedFrames.status,
        operationId: sharedFrames.invalidatedByOperationId,
      })
      .from(sharedFrames)
      .where(eq(sharedFrames.id, beforeFrame.id));
    expect(invalidFrame).toEqual({
      status: "invalidated",
      operationId: changed.change.operationId,
    });
    const frameDependencies = await connection.database
      .select({ operationId: sharedFrameDependencies.invalidatedByOperationId })
      .from(sharedFrameDependencies)
      .where(eq(sharedFrameDependencies.frameId, beforeFrame.id));
    expect(frameDependencies.length).toBeGreaterThanOrEqual(2);
    expect(
      frameDependencies.every(
        (dependency) => dependency.operationId === changed.change.operationId,
      ),
    ).toBe(true);
    const [persistedIntervention] = await connection.database
      .select({
        status: aiInterventions.status,
        operationId: aiInterventions.invalidatedByOperationId,
        displayMessageId: aiInterventions.displayMessageId,
      })
      .from(aiInterventions)
      .where(eq(aiInterventions.id, displayed.receipt.operationId));
    expect(persistedIntervention).toMatchObject({
      status: "displayed",
      operationId: null,
    });
    const interventionDependencies = await connection.database
      .select({
        operationId: aiInterventionDependencies.invalidatedByOperationId,
      })
      .from(aiInterventionDependencies)
      .where(
        eq(
          aiInterventionDependencies.interventionId,
          displayed.receipt.operationId,
        ),
      );
    expect(interventionDependencies).toEqual([]);
    const persistedMessages = await connection.database
      .select({
        id: roomMessages.id,
        authorType: roomMessages.authorType,
        invalidatedByOperationId: roomMessages.invalidatedByOperationId,
      })
      .from(roomMessages)
      .where(eq(roomMessages.caseId, harness.caseId));
    expect(
      persistedMessages.find((message) => message.id === mentionId),
    ).toMatchObject({
      authorType: "human",
      invalidatedByOperationId: null,
    });
    expect(
      persistedMessages.find(
        (message) => message.id === persistedIntervention?.displayMessageId,
      ),
    ).toMatchObject({
      authorType: "shared_facilitator",
      invalidatedByOperationId: null,
    });

    const mayaRoom = await harness.room.getRoom(
      harness.maya.id,
      harness.caseId,
    );
    const danielRoom = await harness.room.getRoom(
      harness.daniel.id,
      harness.caseId,
    );
    for (const room of [mayaRoom, danielRoom]) {
      expect(room.sharedFrame).toBeNull();
      expect(room.latestSourceChange).toMatchObject({
        operationId: changed.change.operationId,
        action: "corrected",
        sourceUserId: harness.maya.id,
        sourceCapsuleVersion: source.sourceCapsuleVersion + 1,
      });
      expect(room.availableActions).toContain("regenerate_shared_frame");
      expect(room.messages.map((message) => message.id)).toEqual([
        mentionId,
        persistedIntervention?.displayMessageId,
      ]);
    }
    expect(
      await connection.database
        .select()
        .from(sharedFrames)
        .where(eq(sharedFrames.caseId, harness.caseId)),
    ).toHaveLength(1);
    const eventService = createRoomEventService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      cursorSecret: harness.cursorSecret,
      now: () => new Date(currentTime.getTime() + 1_000),
    });
    await expect(
      eventService.readEvents(
        harness.maya.id,
        harness.caseId,
        beforeRoom.eventCursor,
      ),
    ).resolves.toMatchObject({
      kind: "events",
      events: [
        {
          eventType: "room.snapshot_changed",
          payload: { reason: "shared_source_invalidated" },
        },
      ],
    });
    await expect(
      harness.sharedFrame.generate(harness.maya.id, harness.caseId, {
        expectedRoomVersion: harness.generated.result.roomVersion - 1,
        expectedCharterVersion: mayaRoom.charter.version,
        idempotencyKey: "v4d-correct-1-frame",
      }),
    ).rejects.toMatchObject({ code: "conflict" });
    const regenerated = await harness.sharedFrame.generate(
      harness.daniel.id,
      harness.caseId,
      {
        expectedRoomVersion: changed.change.roomVersion,
        expectedCharterVersion: mayaRoom.charter.version,
        idempotencyKey: "v4d-correct-regenerate",
      },
    );
    expect(regenerated.result.frame.version).toBe(beforeFrame.version + 1);
    const regeneratedSource = regenerated.result.frame.sources.find(
      (candidate) => candidate.claimId === source.claimId,
    );
    expect(regeneratedSource).toMatchObject({
      sourceVersion: source.sourceVersion + 1,
      sourceCapsuleVersion: source.sourceCapsuleVersion + 1,
      text: request.exactText,
    });
    expect(regeneratedSource?.sourceId).toBe(
      `claim:${source.claimId}:v${source.sourceVersion + 1}`,
    );
  });

  it("[EMO-CON-CAPSULE-004][NFR-PRIV-001] lets the reciprocal owner withdraw future use without implying exposure reversal or regeneration eligibility", async () => {
    const harness = await createHarness("withdraw");
    const source = harness.generated.result.frame.sources.find(
      (candidate) => candidate.sourceUserId === harness.daniel.id,
    );
    if (!source) throw new Error("Expected Daniel's exact shared source.");
    const service = createSharedSourceService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      now: () => new Date(currentTime.getTime() + 2_000),
    });
    const input = {
      action: "withdraw" as const,
      expectedClaimVersion: source.sourceVersion,
      expectedSourceCapsuleVersion: source.sourceCapsuleVersion,
      expectedRoomVersion: harness.generated.result.roomVersion,
      idempotencyKey: "v4d-withdraw-source",
    };
    const changed = await service.change(
      harness.daniel.id,
      harness.caseId,
      source.claimId,
      input,
    );
    expect(changed.change).toMatchObject({
      action: "withdrawn",
      sourceCapsuleVersion: source.sourceCapsuleVersion,
      invalidatedFrame: true,
      invalidatedInterventionCount: 0,
    });
    const [claim] = await connection.database
      .select({
        currentVersion: sharedClaims.currentVersion,
        status: sharedClaimVersions.status,
        sourceCapsuleVersion: sharedClaimVersions.sourceCapsuleVersion,
      })
      .from(sharedClaims)
      .innerJoin(
        sharedClaimVersions,
        and(
          eq(sharedClaimVersions.claimId, sharedClaims.id),
          eq(sharedClaimVersions.version, sharedClaims.currentVersion),
        ),
      )
      .where(eq(sharedClaims.id, source.claimId));
    expect(claim).toEqual({
      currentVersion: source.sourceVersion + 1,
      status: "withdrawn",
      sourceCapsuleVersion: source.sourceCapsuleVersion,
    });
    const [receipt] = await connection.database
      .select({
        decision: capsuleConsentRecords.decision,
        capsuleVersion: capsuleConsentRecords.capsuleVersion,
      })
      .from(capsuleConsentRecords)
      .where(eq(capsuleConsentRecords.operationId, changed.change.operationId));
    expect(receipt).toEqual({
      decision: "withdraw",
      capsuleVersion: source.sourceCapsuleVersion,
    });
    for (const actor of [harness.maya, harness.daniel]) {
      const room = await harness.room.getRoom(actor.id, harness.caseId);
      expect(room.sharedFrame).toBeNull();
      expect(room.latestSourceChange).toMatchObject({
        action: "withdrawn",
        sourceUserId: harness.daniel.id,
      });
      expect(room.availableActions).not.toContain("regenerate_shared_frame");
      expect(JSON.stringify(room.latestSourceChange)).not.toMatch(
        /exactText|displayContent|private/i,
      );
    }
    await expect(
      service.change(harness.daniel.id, harness.caseId, source.claimId, input),
    ).resolves.toMatchObject({
      change: { operationId: changed.change.operationId },
      receipt: {
        operationId: changed.receipt.operationId,
        idempotencyStatus: "replayed",
      },
    });
    const room = await harness.room.getRoom(harness.daniel.id, harness.caseId);
    await harness.lifecycle.pause(harness.daniel.id, room.relationshipId, {
      expectedVersion: 1,
      idempotencyKey: "v8b9-pause-after-source-change",
    });
    for (const replayInput of [
      input,
      { ...input, expectedRoomVersion: input.expectedRoomVersion + 1 },
    ]) {
      await expect(
        service.change(
          harness.daniel.id,
          harness.caseId,
          source.claimId,
          replayInput,
        ),
      ).rejects.toMatchObject({ code: "relationship_paused" });
    }
  });

  it("[EMO-AI-CONVERSE-002][EMO-CON-CAPSULE-004] preserves a pending conversation response when an unrelated frame source changes", async () => {
    const harness = await createHarness("race");
    const source = harness.generated.result.frame.sources.find(
      (candidate) => candidate.sourceUserId === harness.maya.id,
    );
    if (!source) throw new Error("Expected Maya's exact shared source.");
    const mentionId = randomUUID();
    const sent = await harness.room.sendMessage(
      harness.maya.id,
      harness.caseId,
      {
        text: "@Emorapy, do not display stale-source output.",
        clientMessageId: mentionId,
        expectedRoomVersion: harness.generated.result.roomVersion,
        facilitatorRequested: true,
        idempotencyKey: "v4d-race-human-message",
      },
    );
    const sourceService = createSharedSourceService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      now: () => new Date(currentTime.getTime() + 3_000),
    });
    let sourceChangeError: unknown;
    const intervention = createSharedInterventionService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      now: () => currentTime,
      modelAdapterFactory: (fixture) =>
        createFakeModelAdapter({
          fixture,
          beforeComplete: async () => {
            try {
              await sourceService.change(
                harness.maya.id,
                harness.caseId,
                source.claimId,
                {
                  action: "correct",
                  exactText:
                    "The source changed while the response was pending.",
                  claimType: "observation",
                  expectedClaimVersion: source.sourceVersion,
                  expectedSourceCapsuleVersion: source.sourceCapsuleVersion,
                  expectedRoomVersion: sent.room.roomVersion,
                  idempotencyKey: "v4d-race-source-change",
                },
              );
            } catch (error) {
              sourceChangeError = error;
            }
          },
        }),
    });
    const response = await intervention.request(
      harness.maya.id,
      harness.caseId,
      {
        directMentionMessageId: mentionId,
        expectedRoomVersion: sent.room.roomVersion,
        expectedCharterVersion: sent.room.charter.version,
        idempotencyKey: "v4d-race-intervention",
        fixture: "delayed_success",
      },
    );
    expect(sourceChangeError).toBeUndefined();
    const room = await harness.room.getRoom(harness.maya.id, harness.caseId);
    expect(room.sharedFrame).toBeNull();
    expect(room.messages).toHaveLength(2);
    expect(room.messages[0]).toMatchObject({
      id: mentionId,
      authorType: "human",
    });
    expect(room.messages[1]).toMatchObject({
      id: response.result.message.id,
      authorType: "shared_facilitator",
    });
    const [operation] = await connection.database
      .select({
        status: aiInterventions.status,
        failureKind: aiInterventions.failureKind,
        displayMessageId: aiInterventions.displayMessageId,
      })
      .from(aiInterventions)
      .where(
        and(
          eq(aiInterventions.caseId, harness.caseId),
          eq(aiInterventions.idempotencyKey, "v4d-race-intervention"),
        ),
      );
    expect(operation).toEqual({
      status: "displayed",
      failureKind: null,
      displayMessageId: response.result.message.id,
    });
    const [event] = await connection.database
      .select({
        eventType: roomDomainEvents.eventType,
        operationId: roomDomainEvents.invalidationOperationId,
      })
      .from(roomDomainEvents)
      .where(
        and(
          eq(roomDomainEvents.eventType, "room_shared_source.invalidated"),
          eq(roomDomainEvents.fixtureNamespace, harness.fixtureNamespace),
        ),
      );
    expect(event).toMatchObject({
      eventType: "room_shared_source.invalidated",
    });
  });
});
