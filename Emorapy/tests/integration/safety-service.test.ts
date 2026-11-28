import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";

import { and, count, eq } from "drizzle-orm";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { parseDemoSessionEnvironment } from "@/server/config/demo-session-environment";
import { createFakeModelAdapter } from "@/server/ai/fake/fake-model-adapter";
import {
  createDatabaseConnection,
  type DatabaseConnection,
} from "@/server/data/database";
import {
  aiInterventions,
  caseInvitations,
  inProductNotifications,
  repairCases,
  safetyHolds,
  sharedFrames,
} from "@/server/data/schema";
import { createPrivateCaseService } from "@/server/domain/case/private-case-service";
import { createSharedMemoryService } from "@/server/domain/memory/shared-memory-service";
import { createRelationshipLifecycleService } from "@/server/domain/relationship/relationship-lifecycle-service";
import { createSafetyService } from "@/server/domain/safety/safety-service";
import { createSharedInterventionService } from "@/server/domain/room/shared-intervention-service";
import { ApplicationError } from "@/shared/contracts/application-error";
import { safetyHoldCopy } from "@/shared/contracts/safety";
import { createActiveRoomHarness } from "./support/active-room-harness";

const migrationsFolder = fileURLToPath(
  new URL("../../drizzle", import.meta.url),
);
const initialTime = new Date("2026-07-20T20:00:00.000Z");

describe("safety isolation authority", () => {
  let connection: DatabaseConnection;
  const environment = parseDemoSessionEnvironment(process.env);
  const runNamespace = `${environment.DEMO_FIXTURE_NAMESPACE}-safety-${randomUUID()}`;
  let harnessIndex = 0;

  beforeAll(async () => {
    connection = createDatabaseConnection(environment);
    await migrate(connection.database, { migrationsFolder });
  });

  afterAll(async () => {
    await connection.close();
  });

  async function createHarness() {
    harnessIndex += 1;
    const fixtureNamespace = `${runNamespace}-${harnessIndex}`;
    const active = await createActiveRoomHarness({
      connection,
      fixtureNamespace,
      now: initialTime,
      keyPrefix: `safety-${harnessIndex}`,
    });
    const safety = createSafetyService({
      database: connection.database,
      fixtureNamespace,
      now: () => initialTime,
    });
    return { ...active, safety };
  }

  it("[EMO-SAFE-001][EMO-SAFE-002][FR-SAFE-001][FR-SAFE-002] keeps an opened check owner-private and dismisses it without shared effect", async () => {
    const harness = await createHarness();
    const room = await harness.room.getRoom(harness.maya.id, harness.caseId);
    const openInput = {
      expectedCaseVersion: room.roomVersion,
      idempotencyKey: "safety-open-maya-001",
    } as const;
    const [first, second] = await Promise.all([
      harness.safety.openCheck(harness.maya.id, harness.caseId, openInput),
      harness.safety.openCheck(harness.maya.id, harness.caseId, openInput),
    ]);
    expect(first.receipt.operationId).toBe(second.receipt.operationId);
    expect(
      [
        first.receipt.idempotencyStatus,
        second.receipt.idempotencyStatus,
      ].sort(),
    ).toEqual(["created", "replayed"]);
    expect(first.safety).toMatchObject({
      state: "private_check",
      check: { version: 1 },
      caseVersion: room.roomVersion,
    });
    await expect(
      harness.safety.getSafety(harness.daniel.id, harness.caseId),
    ).resolves.toMatchObject({ state: "ordinary_flow", check: null });
    await expect(
      harness.safety.actOnCheck(
        harness.daniel.id,
        harness.caseId,
        first.safety.check!.id,
        {
          expectedCheckVersion: 1,
          expectedCaseVersion: room.roomVersion,
          action: "activate_hold",
          idempotencyKey: "safety-partner-denied-001",
        },
      ),
    ).rejects.toMatchObject({
      code: "not_found",
    } satisfies Partial<ApplicationError>);
    await expect(
      harness.safety.actOnCheck(
        harness.daniel.id,
        harness.caseId,
        first.safety.check!.id,
        {
          expectedCheckVersion: 1,
          expectedCaseVersion: room.roomVersion,
          action: "dismiss",
          idempotencyKey: "safety-partner-dismiss-denied-001",
        },
      ),
    ).rejects.toMatchObject({
      code: "not_found",
    } satisfies Partial<ApplicationError>);

    const dismissed = await harness.safety.actOnCheck(
      harness.maya.id,
      harness.caseId,
      first.safety.check!.id,
      {
        expectedCheckVersion: 1,
        expectedCaseVersion: room.roomVersion,
        action: "dismiss",
        idempotencyKey: "safety-dismiss-maya-001",
      },
    );
    expect(dismissed.safety).toMatchObject({
      state: "ordinary_flow",
      caseVersion: room.roomVersion,
    });
    await expect(
      harness.room.getRoom(harness.daniel.id, harness.caseId),
    ).resolves.toMatchObject({ roomVersion: room.roomVersion });
  });

  it.each([
    {
      action: "pause" as const,
      owner: "maya" as const,
      expectedCode: "relationship_paused",
    },
    {
      action: "unlink" as const,
      owner: "daniel" as const,
      expectedCode: "relationship_unlinked",
    },
  ] as const)(
    "[EMO-SAFE-001][EMO-SAFE-002][FR-SAFE-001] preserves the $owner private check through relationship $action",
    async ({ action, owner: ownerKey, expectedCode }) => {
      const harness = await createHarness();
      const owner = harness[ownerKey];
      const partner = ownerKey === "maya" ? harness.daniel : harness.maya;
      const room = await harness.room.getRoom(owner.id, harness.caseId);
      const opened = await harness.safety.openCheck(owner.id, harness.caseId, {
        expectedCaseVersion: room.roomVersion,
        idempotencyKey: `safety-${action}-${ownerKey}-open-001`,
      });
      const lifecycle = createRelationshipLifecycleService({
        database: connection.database,
        fixtureNamespace: harness.fixtureNamespace,
        now: () => initialTime,
      });
      await lifecycle[action](owner.id, room.relationshipId, {
        expectedVersion: 1,
        idempotencyKey: `safety-${action}-${ownerKey}-lifecycle-001`,
      });

      await expect(
        harness.safety.getSafety(owner.id, harness.caseId),
      ).resolves.toMatchObject({
        state: "private_check",
        check: opened.safety.check,
        availableActions: ["dismiss"],
      });
      await expect(
        harness.safety.getSafety(partner.id, harness.caseId),
      ).rejects.toMatchObject({
        code: expectedCode,
      } satisfies Partial<ApplicationError>);
      await expect(
        harness.safety.openCheck(owner.id, harness.caseId, {
          expectedCaseVersion: room.roomVersion,
          idempotencyKey: `safety-${action}-${ownerKey}-fresh-open-001`,
        }),
      ).rejects.toMatchObject({
        code: expectedCode,
      } satisfies Partial<ApplicationError>);
      await expect(
        harness.safety.actOnCheck(
          owner.id,
          harness.caseId,
          opened.safety.check!.id,
          {
            expectedCheckVersion: opened.safety.check!.version,
            expectedCaseVersion: room.roomVersion,
            action: "activate_hold",
            idempotencyKey: `safety-${action}-${ownerKey}-activate-001`,
          },
        ),
      ).rejects.toMatchObject({
        code: expectedCode,
      } satisfies Partial<ApplicationError>);
      await expect(
        harness.safety.actOnCheck(
          partner.id,
          harness.caseId,
          opened.safety.check!.id,
          {
            expectedCheckVersion: opened.safety.check!.version,
            expectedCaseVersion: room.roomVersion,
            action: "dismiss",
            idempotencyKey: `safety-${action}-${ownerKey}-partner-dismiss-001`,
          },
        ),
      ).rejects.toMatchObject({
        code: "not_found",
      } satisfies Partial<ApplicationError>);

      const dismissInput = {
        expectedCheckVersion: opened.safety.check!.version,
        expectedCaseVersion: room.roomVersion,
        action: "dismiss" as const,
        idempotencyKey: `safety-${action}-${ownerKey}-dismiss-001`,
      };
      const dismissed = await harness.safety.actOnCheck(
        owner.id,
        harness.caseId,
        opened.safety.check!.id,
        dismissInput,
      );
      expect(dismissed.safety).toMatchObject({
        state: "ordinary_flow",
        check: null,
        availableActions: [],
      });
      const replayed = await harness.safety.actOnCheck(
        owner.id,
        harness.caseId,
        opened.safety.check!.id,
        dismissInput,
      );
      expect(replayed.receipt).toMatchObject({
        operationId: dismissed.receipt.operationId,
        idempotencyStatus: "replayed",
      });
      expect(replayed.safety).toEqual(dismissed.safety);
    },
  );

  it("[EMO-SAFE-001][EMO-SAFE-002][FR-SAFE-001] lets an owner dismiss an existing private check after case closure", async () => {
    const harness = await createHarness();
    const room = await harness.room.getRoom(harness.maya.id, harness.caseId);
    const opened = await harness.safety.openCheck(
      harness.maya.id,
      harness.caseId,
      {
        expectedCaseVersion: room.roomVersion,
        idempotencyKey: "safety-closed-maya-open-001",
      },
    );
    const closedVersion = room.roomVersion + 1;
    await connection.database
      .update(repairCases)
      .set({
        status: "closed",
        version: closedVersion,
        updatedAt: initialTime,
      })
      .where(
        and(
          eq(repairCases.id, harness.caseId),
          eq(repairCases.fixtureNamespace, harness.fixtureNamespace),
        ),
      );

    await expect(
      harness.safety.getSafety(harness.maya.id, harness.caseId),
    ).resolves.toMatchObject({
      state: "private_check",
      check: opened.safety.check,
      caseVersion: closedVersion,
      availableActions: ["dismiss"],
    });
    await expect(
      harness.safety.getSafety(harness.daniel.id, harness.caseId),
    ).rejects.toMatchObject({
      code: "case_closed",
    } satisfies Partial<ApplicationError>);
    await expect(
      harness.safety.actOnCheck(
        harness.maya.id,
        harness.caseId,
        opened.safety.check!.id,
        {
          expectedCheckVersion: opened.safety.check!.version,
          expectedCaseVersion: closedVersion,
          action: "activate_hold",
          idempotencyKey: "safety-closed-maya-activate-001",
        },
      ),
    ).rejects.toMatchObject({
      code: "case_closed",
    } satisfies Partial<ApplicationError>);
    await expect(
      harness.safety.actOnCheck(
        harness.daniel.id,
        harness.caseId,
        opened.safety.check!.id,
        {
          expectedCheckVersion: opened.safety.check!.version,
          expectedCaseVersion: closedVersion,
          action: "dismiss",
          idempotencyKey: "safety-closed-partner-dismiss-001",
        },
      ),
    ).rejects.toMatchObject({
      code: "not_found",
    } satisfies Partial<ApplicationError>);

    const dismissInput = {
      expectedCheckVersion: opened.safety.check!.version,
      expectedCaseVersion: closedVersion,
      action: "dismiss" as const,
      idempotencyKey: "safety-closed-maya-dismiss-001",
    };
    const dismissed = await harness.safety.actOnCheck(
      harness.maya.id,
      harness.caseId,
      opened.safety.check!.id,
      dismissInput,
    );
    expect(dismissed.safety).toMatchObject({
      state: "ordinary_flow",
      caseVersion: closedVersion,
      availableActions: [],
    });
    const replayed = await harness.safety.actOnCheck(
      harness.maya.id,
      harness.caseId,
      opened.safety.check!.id,
      dismissInput,
    );
    expect(replayed.receipt).toMatchObject({
      operationId: dismissed.receipt.operationId,
      idempotencyStatus: "replayed",
    });
    expect(replayed.safety).toEqual(dismissed.safety);
  });

  it("[EMO-SAFE-003][EMO-SAFE-004][FR-SAFE-003][FR-SAFE-004] activates only by exact owner action and gives both principals the same neutral hold", async () => {
    const harness = await createHarness();
    const room = await harness.room.getRoom(harness.maya.id, harness.caseId);
    const mayaCheck = await harness.safety.openCheck(
      harness.maya.id,
      harness.caseId,
      {
        expectedCaseVersion: room.roomVersion,
        idempotencyKey: "safety-open-maya-002",
      },
    );
    const danielCheck = await harness.safety.openCheck(
      harness.daniel.id,
      harness.caseId,
      {
        expectedCaseVersion: room.roomVersion,
        idempotencyKey: "safety-open-daniel-002",
      },
    );
    await expect(
      harness.safety.actOnCheck(
        harness.maya.id,
        harness.caseId,
        mayaCheck.safety.check!.id,
        {
          expectedCheckVersion: 1,
          expectedCaseVersion: room.roomVersion + 1,
          action: "activate_hold",
          idempotencyKey: "safety-stale-maya-002",
        },
      ),
    ).rejects.toMatchObject({
      code: "stale_version",
    } satisfies Partial<ApplicationError>);

    const activated = await harness.safety.actOnCheck(
      harness.maya.id,
      harness.caseId,
      mayaCheck.safety.check!.id,
      {
        expectedCheckVersion: 1,
        expectedCaseVersion: room.roomVersion,
        action: "activate_hold",
        idempotencyKey: "safety-activate-maya-002",
      },
    );
    const replayedActivation = await harness.safety.actOnCheck(
      harness.maya.id,
      harness.caseId,
      mayaCheck.safety.check!.id,
      {
        expectedCheckVersion: 1,
        expectedCaseVersion: room.roomVersion,
        action: "activate_hold",
        idempotencyKey: "safety-activate-maya-002",
      },
    );
    expect(replayedActivation.receipt).toMatchObject({
      operationId: activated.receipt.operationId,
      idempotencyStatus: "replayed",
    });
    expect(activated.safety).toEqual({
      caseId: harness.caseId,
      caseVersion: room.roomVersion + 1,
      neutralTopic: room.neutralTopic,
      state: "safety_hold",
      check: null,
      sharedCopy: safetyHoldCopy,
      privacyBoundary: activated.safety.privacyBoundary,
      limitations: activated.safety.limitations,
      availableActions: ["open_private_continuation"],
    });
    const partnerProjection = await harness.safety.getSafety(
      harness.daniel.id,
      harness.caseId,
    );
    expect(partnerProjection).toEqual(activated.safety);
    expect(JSON.stringify(partnerProjection)).not.toContain(harness.maya.id);
    expect(JSON.stringify(partnerProjection)).not.toContain(
      mayaCheck.safety.check!.id,
    );
    const caseService = createPrivateCaseService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      now: () => initialTime,
    });
    const [mayaSummaries, danielSummaries] = await Promise.all([
      caseService.listActiveCaseSummaries(harness.maya.id),
      caseService.listActiveCaseSummaries(harness.daniel.id),
    ]);
    for (const summaries of [mayaSummaries, danielSummaries]) {
      expect(summaries).toContainEqual(
        expect.objectContaining({
          id: harness.caseId,
          roomId: room.roomId,
          neutralTopic: room.neutralTopic,
          publicStage: "Shared space unavailable",
          nextAction: "Open Room",
        }),
      );
    }
    await expect(
      harness.safety.actOnCheck(
        harness.maya.id,
        harness.caseId,
        mayaCheck.safety.check!.id,
        {
          expectedCheckVersion: 2,
          expectedCaseVersion: room.roomVersion + 1,
          action: "dismiss",
          idempotencyKey: "safety-held-owner-dismiss-denied-002",
        },
      ),
    ).rejects.toMatchObject({
      code: "invalid_transition",
    } satisfies Partial<ApplicationError>);
    await expect(
      harness.safety.actOnCheck(
        harness.daniel.id,
        harness.caseId,
        mayaCheck.safety.check!.id,
        {
          expectedCheckVersion: 2,
          expectedCaseVersion: room.roomVersion + 1,
          action: "dismiss",
          idempotencyKey: "safety-held-partner-dismiss-denied-002",
        },
      ),
    ).rejects.toMatchObject({
      code: "not_found",
    } satisfies Partial<ApplicationError>);

    const [supersededPartnerCheck] = await connection.database
      .select({ status: safetyHolds.currentStatus })
      .from(safetyHolds)
      .where(
        and(
          eq(safetyHolds.id, danielCheck.safety.check!.id),
          eq(safetyHolds.fixtureNamespace, harness.fixtureNamespace),
        ),
      );
    expect(supersededPartnerCheck?.status).toBe("superseded");
    const [caseRow] = await connection.database
      .select({
        status: repairCases.status,
        reason: repairCases.publicStatusReason,
      })
      .from(repairCases)
      .where(eq(repairCases.id, harness.caseId));
    expect(caseRow).toEqual({ status: "safety_hold", reason: null });
    const [frame] = await connection.database
      .select({ status: sharedFrames.status })
      .from(sharedFrames)
      .where(
        and(
          eq(sharedFrames.caseId, harness.caseId),
          eq(sharedFrames.fixtureNamespace, harness.fixtureNamespace),
        ),
      );
    expect(frame?.status).toBe("invalidated");
    await expect(
      harness.room.getRoom(harness.maya.id, harness.caseId),
    ).rejects.toMatchObject({
      code: "safety_hold",
    } satisfies Partial<ApplicationError>);
    await expect(
      harness.room.getRoom(harness.daniel.id, harness.caseId),
    ).rejects.toMatchObject({
      code: "safety_hold",
    } satisfies Partial<ApplicationError>);
    await expect(
      harness.room.getRepairPlan(harness.daniel.id, harness.caseId),
    ).rejects.toMatchObject({
      code: "safety_hold",
    } satisfies Partial<ApplicationError>);
    await expect(
      harness.sharedFrame.generate(harness.daniel.id, harness.caseId, {
        expectedRoomVersion: room.roomVersion + 1,
        expectedCharterVersion: room.charter.version,
        idempotencyKey: "safety-frame-blocked-002",
      }),
    ).rejects.toMatchObject({
      code: "safety_hold",
    } satisfies Partial<ApplicationError>);
    const sharedMemory = createSharedMemoryService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      now: () => initialTime,
    });
    await expect(
      sharedMemory.getMemory(harness.daniel.id, harness.caseId),
    ).rejects.toMatchObject({
      code: "safety_hold",
    } satisfies Partial<ApplicationError>);
  });

  it("[EMO-SAFE-007][FR-SAFE-003] gives equal principals the same one-way authority and serializes competing activation", async () => {
    const harness = await createHarness();
    const room = await harness.room.getRoom(harness.daniel.id, harness.caseId);
    const [mayaCheck, danielCheck] = await Promise.all([
      harness.safety.openCheck(harness.maya.id, harness.caseId, {
        expectedCaseVersion: room.roomVersion,
        idempotencyKey: "safety-race-open-maya-003",
      }),
      harness.safety.openCheck(harness.daniel.id, harness.caseId, {
        expectedCaseVersion: room.roomVersion,
        idempotencyKey: "safety-race-open-daniel-003",
      }),
    ]);
    const results = await Promise.allSettled([
      harness.safety.actOnCheck(
        harness.maya.id,
        harness.caseId,
        mayaCheck.safety.check!.id,
        {
          expectedCheckVersion: 1,
          expectedCaseVersion: room.roomVersion,
          action: "activate_hold",
          idempotencyKey: "safety-race-activate-maya-003",
        },
      ),
      harness.safety.actOnCheck(
        harness.daniel.id,
        harness.caseId,
        danielCheck.safety.check!.id,
        {
          expectedCheckVersion: 1,
          expectedCaseVersion: room.roomVersion,
          action: "activate_hold",
          idempotencyKey: "safety-race-activate-daniel-003",
        },
      ),
    ]);
    expect(
      results.filter((result) => result.status === "fulfilled"),
    ).toHaveLength(1);
    expect(
      results.filter((result) => result.status === "rejected"),
    ).toHaveLength(1);
    const [mayaProjection, danielProjection] = await Promise.all([
      harness.safety.getSafety(harness.maya.id, harness.caseId),
      harness.safety.getSafety(harness.daniel.id, harness.caseId),
    ]);
    expect(mayaProjection).toEqual(danielProjection);
    expect(mayaProjection).toMatchObject({
      state: "safety_hold",
      check: null,
    });
  });

  it("[EMO-SAFE-008][FR-SAFE-003][FR-SAFE-004] withholds an in-flight shared intervention and suppresses pending case delivery atomically", async () => {
    const harness = await createHarness();
    const initialRoom = await harness.room.getRoom(
      harness.maya.id,
      harness.caseId,
    );
    const mentionId = randomUUID();
    const sent = await harness.room.sendMessage(
      harness.maya.id,
      harness.caseId,
      {
        text: "@Emorapy, do not display after shared availability changes.",
        clientMessageId: mentionId,
        expectedRoomVersion: initialRoom.roomVersion,
        facilitatorRequested: true,
        idempotencyKey: "safety-pending-human-message-004",
      },
    );
    const check = await harness.safety.openCheck(
      harness.maya.id,
      harness.caseId,
      {
        expectedCaseVersion: sent.room.roomVersion,
        idempotencyKey: "safety-pending-open-check-004",
      },
    );
    const [invitation] = await connection.database
      .select({
        id: caseInvitations.id,
        version: caseInvitations.currentVersion,
      })
      .from(caseInvitations)
      .where(
        and(
          eq(caseInvitations.fixtureNamespace, harness.fixtureNamespace),
          eq(caseInvitations.caseId, harness.caseId),
        ),
      );
    if (!invitation) throw new Error("Expected case invitation history.");
    const notificationId = randomUUID();
    await connection.database.insert(inProductNotifications).values({
      id: notificationId,
      recipientUserId: harness.daniel.id,
      eventType: "case_invitation",
      targetId: invitation.id,
      targetVersion: invitation.version,
      kind: "reminder",
      deepLink: `/invites/${invitation.id}`,
      status: "pending",
      createdAt: initialTime,
      fixtureNamespace: harness.fixtureNamespace,
    });

    let activationCompleted = false;
    const intervention = createSharedInterventionService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      now: () => initialTime,
      modelAdapterFactory: (fixture) =>
        createFakeModelAdapter({
          fixture,
          beforeComplete: async () => {
            await harness.safety.actOnCheck(
              harness.maya.id,
              harness.caseId,
              check.safety.check!.id,
              {
                expectedCheckVersion: 1,
                expectedCaseVersion: sent.room.roomVersion,
                action: "activate_hold",
                idempotencyKey: "safety-pending-activate-004",
              },
            );
            activationCompleted = true;
          },
        }),
    });
    await expect(
      intervention.request(harness.maya.id, harness.caseId, {
        directMentionMessageId: mentionId,
        expectedRoomVersion: sent.room.roomVersion,
        expectedCharterVersion: sent.room.charter.version,
        idempotencyKey: "safety-pending-intervention-004",
        fixture: "delayed_success",
      }),
    ).rejects.toMatchObject({
      code: "forbidden",
    } satisfies Partial<ApplicationError>);
    expect(activationCompleted).toBe(true);
    const [pendingOperation] = await connection.database
      .select({
        status: aiInterventions.status,
        failureKind: aiInterventions.failureKind,
        displayMessageId: aiInterventions.displayMessageId,
      })
      .from(aiInterventions)
      .where(
        and(
          eq(aiInterventions.fixtureNamespace, harness.fixtureNamespace),
          eq(aiInterventions.idempotencyKey, "safety-pending-intervention-004"),
        ),
      );
    expect(pendingOperation).toEqual({
      status: "withheld",
      failureKind: "safety_hold",
      displayMessageId: null,
    });
    const [notification] = await connection.database
      .select({ status: inProductNotifications.status })
      .from(inProductNotifications)
      .where(eq(inProductNotifications.id, notificationId));
    expect(notification?.status).toBe("suppressed");
  });

  it("[EMO-SAFE-009][FR-SAFE-001] withholds a shared model signal without selecting an owner or changing case state", async () => {
    const harness = await createHarness();
    const room = await harness.room.getRoom(harness.maya.id, harness.caseId);
    const mentionId = randomUUID();
    const sent = await harness.room.sendMessage(
      harness.maya.id,
      harness.caseId,
      {
        text: "@Emorapy, keep any safety routing private and content-free.",
        clientMessageId: mentionId,
        expectedRoomVersion: room.roomVersion,
        facilitatorRequested: true,
        idempotencyKey: "safety-shared-signal-message-005",
      },
    );
    const intervention = createSharedInterventionService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      now: () => initialTime,
    });
    await expect(
      intervention.request(harness.maya.id, harness.caseId, {
        directMentionMessageId: mentionId,
        expectedRoomVersion: sent.room.roomVersion,
        expectedCharterVersion: sent.room.charter.version,
        idempotencyKey: "safety-shared-signal-005",
        fixture: "safety_signal",
      }),
    ).rejects.toMatchObject({
      code: "safety_hold",
    } satisfies Partial<ApplicationError>);
    const [holdCount] = await connection.database
      .select({ value: count() })
      .from(safetyHolds)
      .where(
        and(
          eq(safetyHolds.fixtureNamespace, harness.fixtureNamespace),
          eq(safetyHolds.caseId, harness.caseId),
        ),
      );
    expect(Number(holdCount?.value)).toBe(0);
    const [caseState] = await connection.database
      .select({ status: repairCases.status })
      .from(repairCases)
      .where(eq(repairCases.id, harness.caseId));
    expect(caseState?.status).toBe("room_active");
  });
});
