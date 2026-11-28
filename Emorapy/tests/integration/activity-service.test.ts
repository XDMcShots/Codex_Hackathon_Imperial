import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";

import { and, count, eq } from "drizzle-orm";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { parseDemoSessionEnvironment } from "@/server/config/demo-session-environment";
import {
  createDatabaseConnection,
  type DatabaseConnection,
} from "@/server/data/database";
import {
  activityConfirmations,
  activityPreferences,
  operationReceipts,
  repairPlanVersions,
  roomDomainEvents,
} from "@/server/data/schema";
import { createActivityService } from "@/server/domain/room/activity-service";
import { createAgreementService } from "@/server/domain/room/agreement-service";

import { createActiveRoomHarness } from "./support/active-room-harness";

const migrationsFolder = fileURLToPath(
  new URL("../../drizzle", import.meta.url),
);
const currentTime = new Date("2026-07-20T20:00:00.000Z");

describe("private activity matching and repair plan", () => {
  let connection: DatabaseConnection;
  const environment = parseDemoSessionEnvironment(process.env);
  const runNamespace = `${environment.DEMO_FIXTURE_NAMESPACE}-v6a-${randomUUID()}`;
  let harnessIndex = 0;

  beforeAll(async () => {
    connection = createDatabaseConnection(environment);
    await migrate(connection.database, { migrationsFolder });
  });

  afterAll(async () => {
    await connection.close();
  });

  async function createHarness(
    label: string,
    agreementResolution: "skip" | "active" = "skip",
  ) {
    harnessIndex += 1;
    const fixtureNamespace = `${runNamespace}-${harnessIndex}`;
    const harness = await createActiveRoomHarness({
      connection,
      fixtureNamespace,
      now: currentTime,
      keyPrefix: `v6a-${label}-${harnessIndex}`,
    });
    const agreementService = createAgreementService({
      database: connection.database,
      fixtureNamespace,
      now: () => currentTime,
    });
    const roomBeforeSkip = await harness.room.getRoom(
      harness.maya.id,
      harness.caseId,
    );
    if (agreementResolution === "skip") {
      await agreementService.act(harness.maya.id, harness.caseId, null, {
        action: "skip",
        expectedRoomVersion: roomBeforeSkip.roomVersion,
        expectedLatestAgreementVersion: 0,
        sourceFrameId: harness.generated.result.frame.id,
        sourceFrameVersion: harness.generated.result.frame.version,
        sourceManifestHash: harness.generated.result.frame.manifestHash,
        idempotencyKey: `v6a-${label}-resolve-agreement`,
      });
    } else {
      const proposed = await agreementService.propose(
        harness.maya.id,
        harness.caseId,
        {
          expectedRoomVersion: roomBeforeSkip.roomVersion,
          expectedLatestAgreementVersion: 0,
          expectedPendingAgreementVersion: null,
          expectedActiveAgreementVersion: null,
          exactText: "Send a concise update when a shared plan changes.",
          purpose: "Keep practical expectations visible.",
          responsibilityKind: "both",
          responsibleUserId: null,
          responsibilities: ["Name the changed expectation when safely able."],
          expectedAction: "Send a concise update.",
          trigger: "A shared plan changes.",
          exceptions: ["Immediate safety or emergency constraints."],
          fallback: "Return to the update when safely able.",
          reviewCondition: "Either participant may request review.",
          unresolvedItems: [],
          sourceFrameId: harness.generated.result.frame.id,
          sourceFrameVersion: harness.generated.result.frame.version,
          sourceManifestHash: harness.generated.result.frame.manifestHash,
          aiRunId: null,
          idempotencyKey: `v6a-${label}-propose-agreement`,
        },
      );
      if (!proposed.agreement.id) throw new Error("Expected an agreement ID.");
      await agreementService.decide(
        harness.maya.id,
        harness.caseId,
        proposed.agreement.id,
        {
          decision: "accept",
          expectedRoomVersion: roomBeforeSkip.roomVersion + 1,
          expectedAgreementVersion: 1,
          idempotencyKey: `v6a-${label}-maya-accept-agreement`,
        },
      );
      await agreementService.decide(
        harness.daniel.id,
        harness.caseId,
        proposed.agreement.id,
        {
          decision: "accept",
          expectedRoomVersion: roomBeforeSkip.roomVersion + 1,
          expectedAgreementVersion: 1,
          idempotencyKey: `v6a-${label}-daniel-accept-agreement`,
        },
      );
    }
    return {
      ...harness,
      agreementService,
      activityService: createActivityService({
        database: connection.database,
        fixtureNamespace,
        now: () => currentTime,
      }),
    };
  }

  async function startRound(
    harness: Awaited<ReturnType<typeof createHarness>>,
    actorUserId = harness.maya.id,
  ) {
    const room = await harness.room.getRoom(actorUserId, harness.caseId);
    expect(room.availableActions).toContain("start_activity");
    return harness.activityService.start(actorUserId, harness.caseId, {
      expectedRoomVersion: room.roomVersion,
      expectedCatalogVersion: "activity_catalog_v1",
      expectedLatestAgreementVersion: room.agreement?.latestVersion ?? 0,
      expectedActiveAgreementVersion: room.agreement?.active?.version ?? null,
      expectedUnresolvedId: room.agreement?.latestUnresolved?.id ?? null,
      idempotencyKey: `v6a-start-${actorUserId.slice(0, 8)}-${harness.caseId.slice(0, 8)}`,
    });
  }

  it("[EMO-MOD-ACTIVITY-001,003,005][S12] keeps selection and confirmation private until exact bilateral plan activation, then permits unilateral cancellation", async () => {
    const harness = await createHarness("match", "active");
    const started = await startRound(harness);
    expect(started.activity).toMatchObject({
      version: 1,
      status: "open",
      actorPreference: null,
      actorConfirmed: false,
    });
    expect(started.activity.candidates).toHaveLength(3);
    const initialSurface = await harness.room.getRepairPlan(
      harness.maya.id,
      harness.caseId,
    );
    expect(initialSurface).toMatchObject({
      state: "selecting_privately",
      interaction: "active",
      sourceBasis: {
        kind: "active_agreement",
        activeAgreementVersion: 1,
      },
      startContext: null,
      roomHref: `/rooms/${initialSurface.roomId}#room-composer`,
    });
    const danielAtStart = await harness.room.getRoom(
      harness.daniel.id,
      harness.caseId,
    );
    expect(danielAtStart.activity?.candidates).toEqual(
      started.activity.candidates,
    );

    const mayaSelected = await harness.activityService.submitPreference(
      harness.maya.id,
      harness.caseId,
      {
        expectedRoundVersion: 1,
        expectedCatalogVersion: "activity_catalog_v1",
        preference: "select",
        candidateId: "cook_simple_meal",
        idempotencyKey: "v6a-maya-private-selection",
      },
    );
    expect(mayaSelected.activity.actorPreference).toEqual({
      preference: "select",
      candidateId: "cook_simple_meal",
    });
    const mayaPrivateSurface = await harness.room.getRepairPlan(
      harness.maya.id,
      harness.caseId,
    );
    const danielPrivateSurface = await harness.room.getRepairPlan(
      harness.daniel.id,
      harness.caseId,
    );
    expect(mayaPrivateSurface).toMatchObject({
      state: "awaiting_private_resolution",
      activity: {
        actorPreference: {
          preference: "select",
          candidateId: "cook_simple_meal",
        },
      },
    });
    expect(danielPrivateSurface).toMatchObject({
      state: "selecting_privately",
      activity: { actorPreference: null },
    });
    const danielBeforePreference = await harness.room.getRoom(
      harness.daniel.id,
      harness.caseId,
    );
    expect(danielBeforePreference.activity?.actorPreference).toBeNull();
    expect(danielBeforePreference.activity?.status).toBe("open");

    const matched = await harness.activityService.submitPreference(
      harness.daniel.id,
      harness.caseId,
      {
        expectedRoundVersion: 1,
        expectedCatalogVersion: "activity_catalog_v1",
        preference: "select",
        candidateId: "cook_simple_meal",
        idempotencyKey: "v6a-daniel-private-selection",
      },
    );
    expect(matched.activity).toMatchObject({
      version: 2,
      status: "awaiting_confirmation",
      matchedCandidate: { id: "cook_simple_meal" },
      actorConfirmed: false,
      plan: null,
    });

    const mayaConfirmed = await harness.activityService.confirm(
      harness.maya.id,
      harness.caseId,
      {
        expectedRoundVersion: 2,
        expectedCatalogVersion: "activity_catalog_v1",
        candidateId: "cook_simple_meal",
        idempotencyKey: "v6a-maya-private-confirmation",
      },
    );
    expect(mayaConfirmed.activity.actorConfirmed).toBe(true);
    expect(mayaConfirmed.activity.plan).toBeNull();
    const danielBeforeConfirmation = await harness.room.getRoom(
      harness.daniel.id,
      harness.caseId,
    );
    expect(danielBeforeConfirmation.activity?.actorConfirmed).toBe(false);

    const activated = await harness.activityService.confirm(
      harness.daniel.id,
      harness.caseId,
      {
        expectedRoundVersion: 2,
        expectedCatalogVersion: "activity_catalog_v1",
        candidateId: "cook_simple_meal",
        idempotencyKey: "v6a-daniel-private-confirmation",
      },
    );
    expect(activated.activity).toMatchObject({
      version: 3,
      status: "plan_active",
      plan: {
        version: 1,
        status: "active",
        candidate: { id: "cook_simple_meal" },
      },
    });
    const activeMayaSurface = await harness.room.getRepairPlan(
      harness.maya.id,
      harness.caseId,
    );
    const activeDanielSurface = await harness.room.getRepairPlan(
      harness.daniel.id,
      harness.caseId,
    );
    expect(activeMayaSurface.state).toBe("active");
    expect(activeDanielSurface.state).toBe("active");
    expect(activeMayaSurface.activity?.plan).toEqual(
      activeDanielSurface.activity?.plan,
    );
    const plan = activated.activity.plan;
    if (!plan) throw new Error("Expected an active repair plan.");
    const roomBeforeSourceChange = await harness.room.getRoom(
      harness.maya.id,
      harness.caseId,
    );
    const activeAgreement = roomBeforeSourceChange.agreement?.active;
    const agreementId = roomBeforeSourceChange.agreement?.id;
    if (!activeAgreement || !agreementId) {
      throw new Error("Expected an active agreement before cancellation.");
    }
    await harness.agreementService.act(
      harness.maya.id,
      harness.caseId,
      agreementId,
      {
        action: "retire",
        expectedRoomVersion: roomBeforeSourceChange.roomVersion,
        expectedAgreementVersion: activeAgreement.version,
        idempotencyKey: "v6a-newer-source-before-cancel",
      },
    );
    const cancelled = await harness.activityService.cancel(
      harness.maya.id,
      harness.caseId,
      plan.id,
      {
        expectedRoundVersion: 3,
        expectedPlanVersion: 1,
        idempotencyKey: "v6a-unilateral-cancellation",
      },
    );
    expect(cancelled.activity).toMatchObject({
      version: 4,
      status: "cancelled",
      plan: { version: 2, status: "cancelled" },
    });
    const planHistory = await connection.database
      .select({
        version: repairPlanVersions.version,
        status: repairPlanVersions.status,
      })
      .from(repairPlanVersions)
      .where(eq(repairPlanVersions.planId, plan.id));
    expect(planHistory).toEqual([
      { version: 1, status: "active" },
      { version: 2, status: "cancelled" },
    ]);
  });

  it("[EMO-MOD-ACTIVITY-002,004][S12] resolves mismatch and no option without exposing the other principal's private value", async () => {
    const mismatch = await createHarness("mismatch");
    await startRound(mismatch);
    await mismatch.activityService.submitPreference(
      mismatch.maya.id,
      mismatch.caseId,
      {
        expectedRoundVersion: 1,
        expectedCatalogVersion: "activity_catalog_v1",
        preference: "select",
        candidateId: "cook_simple_meal",
        idempotencyKey: "v6a-mismatch-maya",
      },
    );
    const noPlan = await mismatch.activityService.submitPreference(
      mismatch.daniel.id,
      mismatch.caseId,
      {
        expectedRoundVersion: 1,
        expectedCatalogVersion: "activity_catalog_v1",
        preference: "select",
        candidateId: "short_parallel_walk",
        idempotencyKey: "v6a-mismatch-daniel",
      },
    );
    expect(noPlan.activity).toMatchObject({
      status: "no_plan",
      matchedCandidate: null,
      plan: null,
    });
    const mayaView = await mismatch.room.getRoom(
      mismatch.maya.id,
      mismatch.caseId,
    );
    const danielView = await mismatch.room.getRoom(
      mismatch.daniel.id,
      mismatch.caseId,
    );
    expect(mayaView.activity?.actorPreference).toEqual({
      preference: "select",
      candidateId: "cook_simple_meal",
    });
    expect(danielView.activity?.actorPreference).toEqual({
      preference: "select",
      candidateId: "short_parallel_walk",
    });
    expect(mayaView.activity?.neutralResult).toBe(
      danielView.activity?.neutralResult,
    );

    const noOptionHarness = await createHarness("no-option");
    await startRound(noOptionHarness);
    const firstNoOption =
      await noOptionHarness.activityService.submitPreference(
        noOptionHarness.maya.id,
        noOptionHarness.caseId,
        {
          expectedRoundVersion: 1,
          expectedCatalogVersion: "activity_catalog_v1",
          preference: "decline",
          candidateId: null,
          idempotencyKey: "v6a-no-option-private-first",
        },
      );
    expect(firstNoOption.activity).toMatchObject({
      status: "open",
      actorPreference: { preference: "decline", candidateId: null },
    });
    const partnerBeforeOwnDecision = await noOptionHarness.room.getRoom(
      noOptionHarness.daniel.id,
      noOptionHarness.caseId,
    );
    expect(partnerBeforeOwnDecision.activity?.actorPreference).toBeNull();
    await noOptionHarness.activityService.submitPreference(
      noOptionHarness.daniel.id,
      noOptionHarness.caseId,
      {
        expectedRoundVersion: 1,
        expectedCatalogVersion: "activity_catalog_v1",
        preference: "select",
        candidateId: "ten_minute_planning_checkin",
        idempotencyKey: "v6a-no-option-partner-private",
      },
    );
    const resolvedNoOption = await noOptionHarness.room.getRoom(
      noOptionHarness.daniel.id,
      noOptionHarness.caseId,
    );
    expect(resolvedNoOption.activity).toMatchObject({
      status: "no_plan",
      matchedCandidate: null,
      plan: null,
    });
  });

  it.each([
    ["maybe", "cook_simple_meal"],
    ["request_alternatives", null],
    ["skip_activity_stage", null],
  ] as const)(
    "[EMO-MOD-ACTIVITY-004][S12] keeps legacy %s rows owner-readable without partner disclosure",
    async (preference, candidateId) => {
      const harness = await createHarness(`legacy-${preference}`);
      const started = await startRound(harness);
      const operationId = randomUUID();
      await connection.database.insert(operationReceipts).values({
        id: operationId,
        actorUserId: harness.maya.id,
        commandType: "activity.preference.legacy_fixture",
        idempotencyKey: `legacy-${preference}`,
        requestFingerprint: "0".repeat(64),
        targetId: started.activity.id,
        resultingVersion: 1,
        committedAt: currentTime,
        fixtureNamespace: harness.fixtureNamespace,
      });
      await connection.database.insert(activityPreferences).values({
        id: randomUUID(),
        roundId: started.activity.id,
        roundVersion: 1,
        participantUserId: harness.maya.id,
        preference,
        candidateId,
        operationId,
        createdAt: currentTime,
        fixtureNamespace: harness.fixtureNamespace,
      });

      const [ownerView, partnerView] = await Promise.all([
        harness.room.getRoom(harness.maya.id, harness.caseId),
        harness.room.getRoom(harness.daniel.id, harness.caseId),
      ]);
      expect(ownerView.activity?.actorPreference).toEqual({
        preference,
        candidateId,
      });
      expect(partnerView.activity?.actorPreference).toBeNull();
      expect(partnerView.activity?.status).toBe("open");
    },
  );

  it("[EMO-MOD-ACTIVITY-001..005][S12] closes stale, replay, private-write, and shared-event boundaries", async () => {
    const harness = await createHarness("boundaries");
    const availableSurface = await harness.room.getRepairPlan(
      harness.maya.id,
      harness.caseId,
    );
    expect(availableSurface).toMatchObject({
      state: "not_started",
      activity: null,
      startContext: {
        expectedRoomVersion: availableSurface.roomVersion,
        expectedCatalogVersion: "activity_catalog_v1",
        expectedLatestAgreementVersion: 0,
        expectedActiveAgreementVersion: null,
      },
    });
    expect(availableSurface.startContext?.expectedUnresolvedId).toMatch(
      /^[0-9a-f-]{36}$/,
    );
    const started = await startRound(harness);
    const currentRoom = await harness.room.getRoom(
      harness.maya.id,
      harness.caseId,
    );
    const replayed = await harness.activityService.start(
      harness.maya.id,
      harness.caseId,
      {
        expectedRoomVersion: currentRoom.roomVersion - 1,
        expectedCatalogVersion: "activity_catalog_v1",
        expectedLatestAgreementVersion: 0,
        expectedActiveAgreementVersion: null,
        expectedUnresolvedId:
          currentRoom.agreement?.latestUnresolved?.id ?? null,
        idempotencyKey: `v6a-start-${harness.maya.id.slice(0, 8)}-${harness.caseId.slice(0, 8)}`,
      },
    );
    expect(replayed.receipt.idempotencyStatus).toBe("replayed");
    await expect(
      harness.activityService.submitPreference(
        harness.maya.id,
        harness.caseId,
        {
          expectedRoundVersion: 1,
          expectedCatalogVersion: "activity_catalog_v1",
          preference: "select",
          candidateId: null,
          idempotencyKey: "v6a-selection-without-candidate",
        },
      ),
    ).rejects.toMatchObject({ code: "invalid_request" });
    await expect(
      harness.activityService.submitPreference(
        harness.maya.id,
        harness.caseId,
        {
          expectedRoundVersion: 1,
          expectedCatalogVersion: "activity_catalog_v1",
          preference: "decline",
          candidateId: "cook_simple_meal",
          idempotencyKey: "v6a-no-option-with-candidate",
        },
      ),
    ).rejects.toMatchObject({ code: "invalid_request" });
    await expect(
      harness.activityService.submitPreference(
        harness.maya.id,
        harness.caseId,
        {
          expectedRoundVersion: 99,
          expectedCatalogVersion: "activity_catalog_v1",
          preference: "select",
          candidateId: "cook_simple_meal",
          idempotencyKey: "v6a-stale-preference",
        },
      ),
    ).rejects.toMatchObject({ code: "stale_version" });
    const [privateWrites] = await connection.database
      .select({ value: count() })
      .from(activityPreferences)
      .where(
        and(
          eq(activityPreferences.roundId, started.activity.id),
          eq(activityPreferences.fixtureNamespace, harness.fixtureNamespace),
        ),
      );
    expect(privateWrites?.value).toBe(0);
    const [confirmationWrites] = await connection.database
      .select({ value: count() })
      .from(activityConfirmations)
      .where(
        and(
          eq(activityConfirmations.roundId, started.activity.id),
          eq(activityConfirmations.fixtureNamespace, harness.fixtureNamespace),
        ),
      );
    expect(confirmationWrites?.value).toBe(0);
    const [events] = await connection.database
      .select({ value: count() })
      .from(roomDomainEvents)
      .where(
        and(
          eq(roomDomainEvents.caseId, harness.caseId),
          eq(roomDomainEvents.eventType, "room_activity.changed"),
          eq(roomDomainEvents.fixtureNamespace, harness.fixtureNamespace),
        ),
      );
    expect(events?.value).toBe(1);
    await expect(
      harness.room.getRepairPlan(randomUUID(), harness.caseId),
    ).rejects.toMatchObject({ code: "not_found" });
  });
});
