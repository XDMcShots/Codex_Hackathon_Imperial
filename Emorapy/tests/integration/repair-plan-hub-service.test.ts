import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";

import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { parseDemoSessionEnvironment } from "@/server/config/demo-session-environment";
import {
  createDatabaseConnection,
  type DatabaseConnection,
} from "@/server/data/database";
import * as schema from "@/server/data/schema";
import {
  activityRounds,
  caseParticipants,
  operationReceipts,
  relationshipParticipants,
  relationshipRooms,
  relationships,
  repairCases,
  repairPlans,
  repairPlanVersions,
} from "@/server/data/schema";
import { createActivityService } from "@/server/domain/room/activity-service";
import { createAgreementService } from "@/server/domain/room/agreement-service";
import { createOutcomeService } from "@/server/domain/outcomes/outcome-service";
import { createRepairPlanHubService } from "@/server/domain/room/repair-plan-hub-service";
import { createRoomPreferenceService } from "@/server/domain/room/room-preference-service";

import { createActiveRoomHarness } from "./support/active-room-harness";

const migrationsFolder = fileURLToPath(
  new URL("../../drizzle", import.meta.url),
);
const initialTime = new Date("2026-08-08T01:00:00.000Z");
const laterTime = new Date("2026-08-08T02:00:00.000Z");
const cursorSecret = "repair-plan-hub-test-secret-with-sufficient-entropy";

describe("Repair Plan Hub actor-relative aggregate", () => {
  let connection: DatabaseConnection;
  const environment = parseDemoSessionEnvironment(process.env);
  const runNamespace = `${environment.DEMO_FIXTURE_NAMESPACE}-hub-${randomUUID().slice(0, 8)}`;

  beforeAll(async () => {
    connection = createDatabaseConnection(environment);
    await migrate(connection.database, { migrationsFolder });
  });

  afterAll(async () => {
    await connection.close();
  });

  async function createHarness(
    label: string,
    relationshipAlreadyLinked = false,
    namespaceGroup = "primary",
  ) {
    const fixtureNamespace = `${runNamespace}-${namespaceGroup}`;
    const harness = await createActiveRoomHarness({
      connection,
      fixtureNamespace,
      now: initialTime,
      keyPrefix: `plan-hub-${label}`,
      relationshipAlreadyLinked,
    });
    const agreement = createAgreementService({
      database: connection.database,
      fixtureNamespace,
      now: () => initialTime,
    });
    const beforeResolution = await harness.room.getRoom(
      harness.maya.id,
      harness.caseId,
    );
    await agreement.act(harness.maya.id, harness.caseId, null, {
      action: "skip",
      expectedRoomVersion: beforeResolution.roomVersion,
      expectedLatestAgreementVersion: 0,
      sourceFrameId: harness.generated.result.frame.id,
      sourceFrameVersion: harness.generated.result.frame.version,
      sourceManifestHash: harness.generated.result.frame.manifestHash,
      idempotencyKey: `plan-hub-${label}-resolve-agreement`,
    });
    const activity = createActivityService({
      database: connection.database,
      fixtureNamespace,
      now: () => initialTime,
    });
    const room = await harness.room.getRoom(harness.maya.id, harness.caseId);
    await activity.start(harness.maya.id, harness.caseId, {
      expectedRoomVersion: room.roomVersion,
      expectedCatalogVersion: "activity_catalog_v1",
      expectedLatestAgreementVersion: room.agreement?.latestVersion ?? 0,
      expectedActiveAgreementVersion: room.agreement?.active?.version ?? null,
      expectedUnresolvedId: room.agreement?.latestUnresolved?.id ?? null,
      idempotencyKey: `plan-hub-${label}-start-activity`,
    });
    return {
      ...harness,
      activity,
      hub: createRepairPlanHubService({
        database: connection.database,
        fixtureNamespace,
        cursorSecret,
        now: () => laterTime,
      }),
      preferences: createRoomPreferenceService({
        database: connection.database,
        fixtureNamespace,
        now: () => laterTime,
      }),
    };
  }

  async function insertPlanningCases(
    harness: Awaited<ReturnType<typeof createHarness>>,
    count: number,
    indexOffset = 0,
  ) {
    const actorRoom = await harness.room.getRoom(
      harness.maya.id,
      harness.caseId,
    );
    const cases = Array.from({ length: count }, (_, offset) => {
      const index = indexOffset + offset;
      const createdAt = new Date(initialTime.getTime() + index * 1_000);
      return {
        caseId: randomUUID(),
        roundId: randomUUID(),
        createdAt,
      };
    });

    await connection.database.transaction(async (transaction) => {
      await transaction.insert(repairCases).values(
        cases.map(({ caseId, createdAt }, index) => ({
          id: caseId,
          relationshipId: actorRoom.relationshipId,
          createdByUserId: harness.maya.id,
          neutralTopic: `Bounded planning case ${indexOffset + index + 1}`,
          readiness: "ready_for_structure" as const,
          status: "room_active" as const,
          createdAt,
          updatedAt: createdAt,
          version: 1,
          fixtureNamespace: harness.fixtureNamespace,
        })),
      );
      await transaction.insert(caseParticipants).values(
        cases.flatMap(({ caseId, createdAt }) =>
          [harness.maya.id, harness.daniel.id].map((userId) => ({
            caseId,
            userId,
            status: "ready" as const,
            joinedAt: createdAt,
            readyAt: createdAt,
            version: 1,
            nextActionCode: "open_room",
            fixtureNamespace: harness.fixtureNamespace,
          })),
        ),
      );
      await transaction.insert(activityRounds).values(
        cases.map(({ caseId, roundId, createdAt }) => ({
          id: roundId,
          caseId,
          version: 1,
          catalogVersion: "activity_catalog_v1",
          candidateIds: ["ten_minute_planning_checkin"],
          sourceAgreementLatestVersion: 1,
          sourceAgreementActiveVersion: 1,
          status: "open" as const,
          createdByUserId: harness.maya.id,
          createdAt,
          updatedAt: createdAt,
          fixtureNamespace: harness.fixtureNamespace,
        })),
      );
    });
  }

  async function insertCancelledPlanHistory(
    harness: Awaited<ReturnType<typeof createHarness>>,
    count: number,
  ) {
    const actorRoom = await harness.room.getRoom(
      harness.maya.id,
      harness.caseId,
    );
    const records = Array.from({ length: count }, (_, index) => {
      const transitionAt = new Date(laterTime.getTime() + index * 1_000);
      return {
        caseId: randomUUID(),
        roundId: randomUUID(),
        planId: randomUUID(),
        operationId: randomUUID(),
        transitionAt,
      };
    });

    await connection.database.transaction(async (transaction) => {
      await transaction.insert(repairCases).values(
        records.map(({ caseId, transitionAt }, index) => ({
          id: caseId,
          relationshipId: actorRoom.relationshipId,
          createdByUserId: harness.maya.id,
          neutralTopic: `History pagination case ${index + 1}`,
          readiness: "ready_for_structure" as const,
          status: "room_active" as const,
          createdAt: initialTime,
          updatedAt: transitionAt,
          version: 1,
          fixtureNamespace: harness.fixtureNamespace,
        })),
      );
      await transaction.insert(caseParticipants).values(
        records.flatMap(({ caseId }) =>
          [harness.maya.id, harness.daniel.id].map((userId) => ({
            caseId,
            userId,
            status: "ready" as const,
            joinedAt: initialTime,
            readyAt: initialTime,
            version: 1,
            nextActionCode: "open_room",
            fixtureNamespace: harness.fixtureNamespace,
          })),
        ),
      );
      for (const { caseId, transitionAt } of records) {
        await transaction
          .update(relationshipRooms)
          .set({ eventSequence: 1, updatedAt: transitionAt })
          .where(
            and(
              eq(relationshipRooms.caseId, caseId),
              eq(relationshipRooms.fixtureNamespace, harness.fixtureNamespace),
            ),
          );
      }
      await transaction.insert(operationReceipts).values(
        records.map(({ operationId, planId, transitionAt }, index) => ({
          id: operationId,
          actorUserId: harness.maya.id,
          commandType: "cancel_repair_plan",
          idempotencyKey: `hub-history-cancel-${index + 1}`,
          requestFingerprint: "a".repeat(64),
          targetId: planId,
          resultingVersion: 1,
          committedAt: transitionAt,
          fixtureNamespace: harness.fixtureNamespace,
        })),
      );
      await transaction.insert(activityRounds).values(
        records.map(({ caseId, roundId, planId, transitionAt }) => ({
          id: roundId,
          caseId,
          version: 1,
          catalogVersion: "activity_catalog_v1",
          candidateIds: ["cook_simple_meal"],
          sourceAgreementLatestVersion: 1,
          sourceAgreementActiveVersion: 1,
          status: "cancelled" as const,
          matchedCandidateId: "cook_simple_meal",
          planId,
          createdByUserId: harness.maya.id,
          createdAt: initialTime,
          updatedAt: transitionAt,
          resolvedAt: transitionAt,
          fixtureNamespace: harness.fixtureNamespace,
        })),
      );
      await transaction.insert(repairPlans).values(
        records.map(({ caseId, roundId, planId, transitionAt }) => ({
          id: planId,
          caseId,
          roundId,
          currentVersion: 1,
          currentStatus: "cancelled" as const,
          createdAt: initialTime,
          updatedAt: transitionAt,
          fixtureNamespace: harness.fixtureNamespace,
        })),
      );
      await transaction.insert(repairPlanVersions).values(
        records.map(
          ({ caseId, roundId, planId, operationId, transitionAt }) => ({
            planId,
            version: 1,
            caseId,
            roundId,
            roundVersion: 1,
            catalogVersion: "activity_catalog_v1",
            candidateId: "cook_simple_meal",
            status: "cancelled" as const,
            sharedTiming: "45-75 minutes",
            sharedLocationMode: "Home",
            operationId,
            createdAt: transitionAt,
            fixtureNamespace: harness.fixtureNamespace,
          }),
        ),
      );
    });
  }

  it("keeps partner-only Planning transitions byte-logically isolated, preserves local Archive, and projects pause and cancellation honestly", async () => {
    const harness = await createHarness("primary");
    const danielBeforeMayaSelection = await harness.hub.getCurrent(
      harness.daniel.id,
    );
    expect(danielBeforeMayaSelection).toMatchObject({
      status: "available",
      planning: [
        {
          caseId: harness.caseId,
          state: "selecting_privately",
          statusLabel: "Choose privately when you are ready",
        },
      ],
      plans: [],
    });

    await harness.activity.submitPreference(harness.maya.id, harness.caseId, {
      expectedRoundVersion: 1,
      expectedCatalogVersion: "activity_catalog_v1",
      preference: "select",
      candidateId: "cook_simple_meal",
      idempotencyKey: "plan-hub-maya-selection",
    });
    expect(await harness.hub.getCurrent(harness.daniel.id)).toEqual(
      danielBeforeMayaSelection,
    );
    expect(await harness.hub.getCurrent(harness.maya.id)).toMatchObject({
      planning: [{ state: "choice_saved" }],
    });

    await harness.activity.submitPreference(harness.daniel.id, harness.caseId, {
      expectedRoundVersion: 1,
      expectedCatalogVersion: "activity_catalog_v1",
      preference: "select",
      candidateId: "cook_simple_meal",
      idempotencyKey: "plan-hub-daniel-selection",
    });
    const danielBeforeMayaConfirmation = await harness.hub.getCurrent(
      harness.daniel.id,
    );
    expect(danielBeforeMayaConfirmation).toMatchObject({
      planning: [
        {
          state: "match_ready",
          candidateTitle: "Cook a simple meal together",
        },
      ],
    });

    await harness.activity.confirm(harness.maya.id, harness.caseId, {
      expectedRoundVersion: 2,
      expectedCatalogVersion: "activity_catalog_v1",
      candidateId: "cook_simple_meal",
      idempotencyKey: "plan-hub-maya-confirmation",
    });
    expect(await harness.hub.getCurrent(harness.daniel.id)).toEqual(
      danielBeforeMayaConfirmation,
    );
    expect(await harness.hub.getCurrent(harness.maya.id)).toMatchObject({
      planning: [{ state: "confirmation_saved" }],
    });

    const activated = await harness.activity.confirm(
      harness.daniel.id,
      harness.caseId,
      {
        expectedRoundVersion: 2,
        expectedCatalogVersion: "activity_catalog_v1",
        candidateId: "cook_simple_meal",
        idempotencyKey: "plan-hub-daniel-confirmation",
      },
    );
    const plan = activated.activity.plan;
    if (!plan) throw new Error("Expected an active Repair Plan.");
    const activeForDaniel = await harness.hub.getCurrent(harness.daniel.id);
    expect(activeForDaniel).toMatchObject({
      planning: [],
      plans: [
        {
          planId: plan.id,
          state: "active",
          statusLabel: "Active plan",
          roomArchived: false,
        },
      ],
    });

    const outcomes = createOutcomeService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      now: () => laterTime,
    });
    const initialOutcome = await outcomes.getOutcome(
      harness.maya.id,
      harness.caseId,
    );
    const completion = await outcomes.reportCompletion(
      harness.maya.id,
      harness.caseId,
      plan.id,
      {
        expectedOutcomeVersion: initialOutcome.version,
        expectedPlanVersion: plan.version,
        expectedReportVersion: 0,
        completion: "completed",
        idempotencyKey: "plan-hub-maya-private-completion",
      },
    );
    expect(await harness.hub.getCurrent(harness.daniel.id)).toEqual(
      activeForDaniel,
    );
    await outcomes.write(harness.maya.id, harness.caseId, {
      action: "submit",
      expectedOutcomeVersion: completion.outcome.version,
      expectedPromptSchemaVersion: "private_outcome_v1",
      answers: {
        feltHeard: "yes",
        accurateRepresentation: "partly",
        agreementRealistic: "yes",
        activityEffect: "helped",
        communicationBehavior: "yes",
        privateReflection: "MAYA_PRIVATE_HUB_ISOLATION_CANARY",
        shareableInsightDraft: null,
        privateSupportRequested: false,
      },
      idempotencyKey: "plan-hub-maya-private-outcome",
    });
    expect(await harness.hub.getCurrent(harness.daniel.id)).toEqual(
      activeForDaniel,
    );

    const currentRoom = await harness.room.getRoom(
      harness.maya.id,
      harness.caseId,
    );
    await harness.preferences.setArchived(harness.maya.id, currentRoom.roomId, {
      archived: true,
      expectedVersion: 0,
    });
    expect(await harness.hub.getCurrent(harness.maya.id)).toMatchObject({
      plans: [{ roomArchived: true }],
    });
    expect(await harness.hub.getCurrent(harness.daniel.id)).toEqual(
      activeForDaniel,
    );

    await connection.database
      .update(relationships)
      .set({ status: "paused", pausedAt: laterTime, updatedAt: laterTime })
      .where(eq(relationships.id, currentRoom.relationshipId));
    expect(await harness.hub.getCurrent(harness.maya.id)).toMatchObject({
      plans: [
        {
          state: "paused_read_only",
          statusLabel: "Paused — read-only for now",
        },
      ],
    });
    await connection.database
      .update(relationships)
      .set({ status: "linked", pausedAt: null, updatedAt: laterTime })
      .where(eq(relationships.id, currentRoom.relationshipId));

    await harness.activity.cancel(harness.maya.id, harness.caseId, plan.id, {
      expectedRoundVersion: 3,
      expectedPlanVersion: 1,
      idempotencyKey: "plan-hub-cancel",
    });
    expect(await harness.hub.getCurrent(harness.maya.id)).toMatchObject({
      planning: [],
      plans: [],
    });
    expect(await harness.hub.getHistory(harness.maya.id)).toMatchObject({
      view: "history",
      status: "available",
      items: [
        {
          planId: plan.id,
          state: "cancelled",
          statusLabel: "Cancelled",
          primaryActionLabel: "Review record",
          roomArchived: true,
        },
      ],
      olderCursor: null,
    });

    const activeHarness = await createHarness("active", true);
    await activeHarness.activity.submitPreference(
      activeHarness.maya.id,
      activeHarness.caseId,
      {
        expectedRoundVersion: 1,
        expectedCatalogVersion: "activity_catalog_v1",
        preference: "select",
        candidateId: "ten_minute_planning_checkin",
        idempotencyKey: "plan-hub-active-maya-selection",
      },
    );
    await activeHarness.activity.submitPreference(
      activeHarness.daniel.id,
      activeHarness.caseId,
      {
        expectedRoundVersion: 1,
        expectedCatalogVersion: "activity_catalog_v1",
        preference: "select",
        candidateId: "ten_minute_planning_checkin",
        idempotencyKey: "plan-hub-active-daniel-selection",
      },
    );
    await activeHarness.activity.confirm(
      activeHarness.maya.id,
      activeHarness.caseId,
      {
        expectedRoundVersion: 2,
        expectedCatalogVersion: "activity_catalog_v1",
        candidateId: "ten_minute_planning_checkin",
        idempotencyKey: "plan-hub-active-maya-confirmation",
      },
    );
    await activeHarness.activity.confirm(
      activeHarness.daniel.id,
      activeHarness.caseId,
      {
        expectedRoundVersion: 2,
        expectedCatalogVersion: "activity_catalog_v1",
        candidateId: "ten_minute_planning_checkin",
        idempotencyKey: "plan-hub-active-daniel-confirmation",
      },
    );
    const planningHarness = await createHarness("planning", true);
    expect(
      await planningHarness.hub.getCurrent(planningHarness.maya.id),
    ).toMatchObject({
      status: "available",
      planning: [{ caseId: planningHarness.caseId }],
      plans: [{ caseId: activeHarness.caseId }],
    });

    await connection.database
      .update(relationshipParticipants)
      .set({ accessEndedAt: laterTime })
      .where(
        and(
          eq(
            relationshipParticipants.relationshipId,
            currentRoom.relationshipId,
          ),
          eq(relationshipParticipants.userId, harness.maya.id),
          eq(
            relationshipParticipants.fixtureNamespace,
            harness.fixtureNamespace,
          ),
        ),
      );
    expect(await harness.hub.getCurrent(harness.maya.id)).toEqual({
      view: "current",
      status: "available",
      planning: [],
      plans: [],
    });
    expect(await harness.hub.getHistory(harness.maya.id)).toEqual({
      view: "history",
      status: "available",
      items: [],
      olderCursor: null,
    });
    expect(await harness.hub.getCurrent(randomUUID())).toEqual({
      view: "current",
      status: "available",
      planning: [],
      plans: [],
    });
  });

  it("returns exactly 48 Current items with one query and fails the whole aggregate closed at the 49th eligible item", async () => {
    const harness = await createHarness("capacity-base", false, "capacity");
    await insertPlanningCases(harness, 47, 1);

    let queryCount = 0;
    const instrumentedDatabase = drizzle(connection.pool, {
      schema,
      logger: {
        logQuery(query) {
          if (query.trimStart().toLowerCase().startsWith("select")) {
            queryCount += 1;
          }
        },
      },
    });
    const instrumentedHub = createRepairPlanHubService({
      database: instrumentedDatabase,
      fixtureNamespace: harness.fixtureNamespace,
      cursorSecret,
      now: () => laterTime,
    });
    const atCapacity = await instrumentedHub.getCurrent(harness.maya.id);
    expect(atCapacity.status).toBe("available");
    if (atCapacity.status !== "available") {
      throw new Error(
        "Expected the 48-item Current aggregate to be available.",
      );
    }
    expect(atCapacity.planning).toHaveLength(48);
    expect(atCapacity.plans).toHaveLength(0);
    expect(queryCount).toBe(1);

    await insertPlanningCases(harness, 1, 48);
    queryCount = 0;
    await expect(instrumentedHub.getCurrent(harness.maya.id)).resolves.toEqual({
      view: "current",
      status: "unavailable",
      reason: "capacity_exceeded",
    });
    expect(queryCount).toBe(1);
  });

  it("traverses 25 History records without duplicates through an actor-bound 24-item cursor and a constant query count", async () => {
    const harness = await createHarness("history-base", false, "history");
    await insertCancelledPlanHistory(harness, 25);

    let queryCount = 0;
    const instrumentedDatabase = drizzle(connection.pool, {
      schema,
      logger: {
        logQuery(query) {
          if (query.trimStart().toLowerCase().startsWith("select")) {
            queryCount += 1;
          }
        },
      },
    });
    const instrumentedHub = createRepairPlanHubService({
      database: instrumentedDatabase,
      fixtureNamespace: harness.fixtureNamespace,
      cursorSecret,
      now: () => new Date("2026-08-09T00:00:00.000Z"),
    });
    const firstPage = await instrumentedHub.getHistory(harness.maya.id);
    expect(firstPage.status).toBe("available");
    expect(firstPage.items).toHaveLength(24);
    expect(firstPage.olderCursor).toEqual(expect.any(String));
    expect(queryCount).toBe(1);

    const cursor = firstPage.olderCursor;
    if (!cursor) throw new Error("Expected an older History cursor.");
    queryCount = 0;
    const secondPage = await instrumentedHub.getHistory(
      harness.maya.id,
      cursor,
    );
    expect(secondPage.items).toHaveLength(1);
    expect(secondPage.olderCursor).toBeNull();
    expect(queryCount).toBe(2);
    expect(
      new Set(
        [...firstPage.items, ...secondPage.items].map((item) => item.planId),
      ).size,
    ).toBe(25);

    await expect(
      instrumentedHub.getHistory(harness.daniel.id, cursor),
    ).rejects.toMatchObject({ code: "forbidden" });
  });
});
