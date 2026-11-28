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
  privateOutcomes,
  privateOutcomeVersions,
  repairCases,
  repairPlanCompletionReports,
  roomDomainEvents,
} from "@/server/data/schema";
import { createOutcomeService } from "@/server/domain/outcomes/outcome-service";
import { createSharedMemoryService } from "@/server/domain/memory/shared-memory-service";
import { createRelationshipLifecycleService } from "@/server/domain/relationship/relationship-lifecycle-service";
import { createAgreementService } from "@/server/domain/room/agreement-service";
import { createActivityService } from "@/server/domain/room/activity-service";
import { createSafetyService } from "@/server/domain/safety/safety-service";

import { createActiveRoomHarness } from "./support/active-room-harness";

const migrationsFolder = fileURLToPath(
  new URL("../../drizzle", import.meta.url),
);
const currentTime = new Date("2026-07-20T22:00:00.000Z");
const positiveAnswers = {
  feltHeard: "yes",
  accurateRepresentation: "yes",
  agreementRealistic: "yes",
  activityEffect: "helped",
  communicationBehavior: "yes",
  privateReflection: "MAYA_PRIVATE_OUTCOME_CANARY",
  shareableInsightDraft: "MAYA_STILL_PRIVATE_INSIGHT_CANARY",
  privateSupportRequested: false,
} as const;
const mixedAnswers = {
  feltHeard: "partly",
  accurateRepresentation: "no",
  agreementRealistic: "partly",
  activityEffect: "added_stress",
  communicationBehavior: "no",
  privateReflection: "DANIEL_PRIVATE_OUTCOME_CANARY",
  shareableInsightDraft: null,
  privateSupportRequested: true,
} as const;

describe("owner-private outcomes", () => {
  let connection: DatabaseConnection;
  const environment = parseDemoSessionEnvironment(process.env);
  const runNamespace = `${environment.DEMO_FIXTURE_NAMESPACE}-v6b-${randomUUID()}`;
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
    const fixtureNamespace = `${runNamespace}-${harnessIndex}`;
    const harness = await createActiveRoomHarness({
      connection,
      fixtureNamespace,
      now: currentTime,
      keyPrefix: `v6b-${label}-${harnessIndex}`,
    });
    const agreementService = createAgreementService({
      database: connection.database,
      fixtureNamespace,
      now: () => currentTime,
    });
    const beforeAgreement = await harness.room.getRoom(
      harness.maya.id,
      harness.caseId,
    );
    await agreementService.act(harness.maya.id, harness.caseId, null, {
      action: "skip",
      expectedRoomVersion: beforeAgreement.roomVersion,
      expectedLatestAgreementVersion: 0,
      sourceFrameId: harness.generated.result.frame.id,
      sourceFrameVersion: harness.generated.result.frame.version,
      sourceManifestHash: harness.generated.result.frame.manifestHash,
      idempotencyKey: `v6b-${label}-skip-agreement`,
    });
    const activityService = createActivityService({
      database: connection.database,
      fixtureNamespace,
      now: () => currentTime,
    });
    const outcomeService = createOutcomeService({
      database: connection.database,
      fixtureNamespace,
      now: () => currentTime,
    });
    const room = await harness.room.getRoom(harness.maya.id, harness.caseId);
    const started = await activityService.start(
      harness.maya.id,
      harness.caseId,
      {
        expectedRoomVersion: room.roomVersion,
        expectedCatalogVersion: "activity_catalog_v1",
        expectedLatestAgreementVersion: room.agreement?.latestVersion ?? 0,
        expectedActiveAgreementVersion: null,
        expectedUnresolvedId: room.agreement?.latestUnresolved?.id ?? null,
        idempotencyKey: `v6b-${label}-start-activity`,
      },
    );
    return {
      ...harness,
      activityService,
      fixtureNamespace,
      outcomeService,
      started,
    };
  }

  async function resolveNoPlan(
    harness: Awaited<ReturnType<typeof createHarness>>,
  ) {
    await harness.activityService.submitPreference(
      harness.maya.id,
      harness.caseId,
      {
        expectedRoundVersion: 1,
        expectedCatalogVersion: "activity_catalog_v1",
        preference: "select",
        candidateId: "cook_simple_meal",
        idempotencyKey: "v6b-no-plan-maya-choice",
      },
    );
    await harness.activityService.submitPreference(
      harness.daniel.id,
      harness.caseId,
      {
        expectedRoundVersion: 1,
        expectedCatalogVersion: "activity_catalog_v1",
        preference: "select",
        candidateId: "short_parallel_walk",
        idempotencyKey: "v6b-no-plan-daniel-choice",
      },
    );
  }

  async function activatePlan(
    harness: Awaited<ReturnType<typeof createHarness>>,
  ) {
    await harness.activityService.submitPreference(
      harness.maya.id,
      harness.caseId,
      {
        expectedRoundVersion: 1,
        expectedCatalogVersion: "activity_catalog_v1",
        preference: "select",
        candidateId: "cook_simple_meal",
        idempotencyKey: `v6b-${harness.caseId.slice(0, 8)}-maya-choice`,
      },
    );
    await harness.activityService.submitPreference(
      harness.daniel.id,
      harness.caseId,
      {
        expectedRoundVersion: 1,
        expectedCatalogVersion: "activity_catalog_v1",
        preference: "select",
        candidateId: "cook_simple_meal",
        idempotencyKey: `v6b-${harness.caseId.slice(0, 8)}-daniel-choice`,
      },
    );
    await harness.activityService.confirm(harness.maya.id, harness.caseId, {
      expectedRoundVersion: 2,
      expectedCatalogVersion: "activity_catalog_v1",
      candidateId: "cook_simple_meal",
      idempotencyKey: `v6b-${harness.caseId.slice(0, 8)}-maya-confirm`,
    });
    const activated = await harness.activityService.confirm(
      harness.daniel.id,
      harness.caseId,
      {
        expectedRoundVersion: 2,
        expectedCatalogVersion: "activity_catalog_v1",
        candidateId: "cook_simple_meal",
        idempotencyKey: `v6b-${harness.caseId.slice(0, 8)}-daniel-confirm`,
      },
    );
    if (!activated.activity.plan) throw new Error("Expected an active plan.");
    return activated.activity.plan;
  }

  async function sharedStateCounts(
    harness: Awaited<ReturnType<typeof createHarness>>,
  ) {
    const [caseRow] = await connection.database
      .select({ version: repairCases.version })
      .from(repairCases)
      .where(eq(repairCases.id, harness.caseId));
    const [events] = await connection.database
      .select({ value: count() })
      .from(roomDomainEvents)
      .where(
        and(
          eq(roomDomainEvents.caseId, harness.caseId),
          eq(roomDomainEvents.fixtureNamespace, harness.fixtureNamespace),
        ),
      );
    return { roomVersion: caseRow?.version, eventCount: events?.value };
  }

  it("[EMO-OUT-CHECKIN-001..005][S13] preserves separate no-plan drafts, submissions, skips, correction, and owner-first readback", async () => {
    const harness = await createHarness("no-plan");
    await resolveNoPlan(harness);
    const mayaInitial = await harness.outcomeService.getOutcome(
      harness.maya.id,
      harness.caseId,
    );
    const danielInitial = await harness.outcomeService.getOutcome(
      harness.daniel.id,
      harness.caseId,
    );
    expect(mayaInitial).toMatchObject({ status: "available", version: 1 });
    expect(danielInitial).toMatchObject({ status: "available", version: 1 });
    expect(mayaInitial.outcomeId).not.toBe(danielInitial.outcomeId);
    expect(mayaInitial.source?.planId).toBeNull();
    const sharedBefore = await sharedStateCounts(harness);

    const saved = await harness.outcomeService.write(
      harness.maya.id,
      harness.caseId,
      {
        action: "save",
        expectedOutcomeVersion: 1,
        expectedPromptSchemaVersion: "private_outcome_v1",
        answers: positiveAnswers,
        idempotencyKey: "v6b-maya-save-private-outcome",
      },
    );
    expect(saved.outcome).toMatchObject({ status: "draft", version: 2 });
    const danielAfterMayaSave = await harness.outcomeService.getOutcome(
      harness.daniel.id,
      harness.caseId,
    );
    expect(danielAfterMayaSave).toMatchObject({
      status: "available",
      version: 1,
    });
    expect(JSON.stringify(danielAfterMayaSave)).not.toContain(
      "MAYA_PRIVATE_OUTCOME_CANARY",
    );

    const submitted = await harness.outcomeService.write(
      harness.maya.id,
      harness.caseId,
      {
        action: "submit",
        expectedOutcomeVersion: 2,
        expectedPromptSchemaVersion: "private_outcome_v1",
        answers: { ...positiveAnswers, activityEffect: "mixed" },
        idempotencyKey: "v6b-maya-submit-private-outcome",
      },
    );
    expect(submitted.outcome).toMatchObject({
      status: "submitted",
      version: 3,
    });
    expect(JSON.stringify(submitted.outcome)).not.toContain(
      "internalClassification",
    );
    const replayed = await harness.outcomeService.write(
      harness.maya.id,
      harness.caseId,
      {
        action: "submit",
        expectedOutcomeVersion: 2,
        expectedPromptSchemaVersion: "private_outcome_v1",
        answers: { ...positiveAnswers, activityEffect: "mixed" },
        idempotencyKey: "v6b-maya-submit-private-outcome",
      },
    );
    expect(replayed.receipt.idempotencyStatus).toBe("replayed");
    await expect(
      harness.outcomeService.write(harness.maya.id, harness.caseId, {
        action: "submit",
        expectedOutcomeVersion: 2,
        expectedPromptSchemaVersion: "private_outcome_v1",
        answers: positiveAnswers,
        idempotencyKey: "v6b-maya-submit-private-outcome",
      }),
    ).rejects.toMatchObject({ code: "duplicate_mismatch" });

    if (!danielInitial.outcomeId) throw new Error("Expected Daniel outcome.");
    const danielSubmitted = await harness.outcomeService.write(
      harness.daniel.id,
      harness.caseId,
      {
        action: "submit",
        expectedOutcomeVersion: 1,
        expectedPromptSchemaVersion: "private_outcome_v1",
        answers: mixedAnswers,
        idempotencyKey: "v6b-daniel-submit-incompatible-outcome",
      },
    );
    expect(danielSubmitted.outcome).toMatchObject({
      status: "submitted",
      version: 2,
    });
    expect(JSON.stringify(danielSubmitted.outcome)).not.toContain(
      "MAYA_PRIVATE_OUTCOME_CANARY",
    );
    expect(
      JSON.stringify(
        await harness.outcomeService.getOutcome(
          harness.maya.id,
          harness.caseId,
        ),
      ),
    ).not.toContain("DANIEL_PRIVATE_OUTCOME_CANARY");
    await expect(
      harness.outcomeService.skip(
        harness.maya.id,
        harness.caseId,
        danielInitial.outcomeId,
        {
          expectedOutcomeVersion: 2,
          idempotencyKey: "v6b-cross-owner-skip-denied",
        },
      ),
    ).rejects.toMatchObject({ code: "not_found" });
    await expect(
      harness.outcomeService.getOutcome(randomUUID(), harness.caseId),
    ).rejects.toMatchObject({ code: "not_found" });

    const mayaVersions = await connection.database
      .select({
        version: privateOutcomeVersions.version,
        status: privateOutcomeVersions.status,
      })
      .from(privateOutcomeVersions)
      .where(eq(privateOutcomeVersions.outcomeId, mayaInitial.outcomeId!));
    expect(mayaVersions).toEqual([
      { version: 1, status: "available" },
      { version: 2, status: "draft" },
      { version: 3, status: "submitted" },
    ]);
    expect(await sharedStateCounts(harness)).toEqual(sharedBefore);
  });

  it("[EMO-MOD-ACTIVITY-003,005][EMO-OUT-CHECKIN-002..005][S13] opens only the reporting owner and keeps incompatible progress event-free", async () => {
    const harness = await createHarness("active-plan");
    const plan = await activatePlan(harness);
    const mayaInitial = await harness.outcomeService.getOutcome(
      harness.maya.id,
      harness.caseId,
    );
    const danielInitial = await harness.outcomeService.getOutcome(
      harness.daniel.id,
      harness.caseId,
    );
    expect(mayaInitial.status).toBe("awaiting_completion_report");
    expect(danielInitial.status).toBe("awaiting_completion_report");
    const sharedBefore = await sharedStateCounts(harness);

    const reported = await harness.outcomeService.reportCompletion(
      harness.maya.id,
      harness.caseId,
      plan.id,
      {
        expectedOutcomeVersion: 1,
        expectedPlanVersion: 1,
        expectedReportVersion: 0,
        completion: "completed",
        idempotencyKey: "v6b-maya-private-completion",
      },
    );
    expect(reported.outcome).toMatchObject({
      status: "available",
      version: 2,
      completionReport: { version: 1, value: "completed" },
    });
    const replayed = await harness.outcomeService.reportCompletion(
      harness.maya.id,
      harness.caseId,
      plan.id,
      {
        expectedOutcomeVersion: 1,
        expectedPlanVersion: 1,
        expectedReportVersion: 0,
        completion: "completed",
        idempotencyKey: "v6b-maya-private-completion",
      },
    );
    expect(replayed.receipt.idempotencyStatus).toBe("replayed");
    const danielAfterReport = await harness.outcomeService.getOutcome(
      harness.daniel.id,
      harness.caseId,
    );
    expect(danielAfterReport).toMatchObject({
      status: "awaiting_completion_report",
      completionReport: null,
    });
    expect(JSON.stringify(danielAfterReport)).not.toContain("completed");

    const corrected = await harness.outcomeService.reportCompletion(
      harness.maya.id,
      harness.caseId,
      plan.id,
      {
        expectedOutcomeVersion: 2,
        expectedPlanVersion: 1,
        expectedReportVersion: 1,
        completion: "uncertain",
        idempotencyKey: "v6b-maya-correct-completion",
      },
    );
    expect(corrected.outcome).toMatchObject({
      version: 2,
      completionReport: { version: 2, value: "uncertain" },
    });
    await expect(
      harness.outcomeService.reportCompletion(
        harness.maya.id,
        harness.caseId,
        plan.id,
        {
          expectedOutcomeVersion: 2,
          expectedPlanVersion: 1,
          expectedReportVersion: 1,
          completion: "completed",
          idempotencyKey: "v6b-stale-completion-report",
        },
      ),
    ).rejects.toMatchObject({ code: "stale_version" });

    const concurrent = await Promise.allSettled([
      harness.outcomeService.write(harness.maya.id, harness.caseId, {
        action: "save",
        expectedOutcomeVersion: 2,
        expectedPromptSchemaVersion: "private_outcome_v1",
        answers: positiveAnswers,
        idempotencyKey: "v6b-concurrent-private-save-a",
      }),
      harness.outcomeService.write(harness.maya.id, harness.caseId, {
        action: "save",
        expectedOutcomeVersion: 2,
        expectedPromptSchemaVersion: "private_outcome_v1",
        answers: {
          ...positiveAnswers,
          privateReflection: "SECOND_PRIVATE_DRAFT",
        },
        idempotencyKey: "v6b-concurrent-private-save-b",
      }),
    ]);
    expect(
      concurrent.filter((result) => result.status === "fulfilled"),
    ).toHaveLength(1);
    expect(
      concurrent.filter((result) => result.status === "rejected"),
    ).toHaveLength(1);
    const mayaCurrent = await harness.outcomeService.getOutcome(
      harness.maya.id,
      harness.caseId,
    );
    expect(mayaCurrent).toMatchObject({ status: "draft", version: 3 });
    await harness.outcomeService.write(harness.maya.id, harness.caseId, {
      action: "submit",
      expectedOutcomeVersion: 3,
      expectedPromptSchemaVersion: "private_outcome_v1",
      answers: positiveAnswers,
      idempotencyKey: "v6b-maya-submit-after-race",
    });
    if (!danielInitial.outcomeId) throw new Error("Expected Daniel outcome.");
    await harness.outcomeService.skip(
      harness.daniel.id,
      harness.caseId,
      danielInitial.outcomeId,
      {
        expectedOutcomeVersion: 1,
        idempotencyKey: "v6b-daniel-skip-active-plan",
      },
    );
    const [reportCount] = await connection.database
      .select({ value: count() })
      .from(repairPlanCompletionReports)
      .where(
        and(
          eq(repairPlanCompletionReports.planId, plan.id),
          eq(
            repairPlanCompletionReports.fixtureNamespace,
            harness.fixtureNamespace,
          ),
        ),
      );
    expect(reportCount?.value).toBe(1);
    expect(await sharedStateCounts(harness)).toEqual(sharedBefore);
  });

  it("[EMO-OUT-CHECKIN-004][S13] opens both private paths after cancellation without requiring completion", async () => {
    const harness = await createHarness("cancelled-plan");
    const plan = await activatePlan(harness);
    const cancelled = await harness.activityService.cancel(
      harness.maya.id,
      harness.caseId,
      plan.id,
      {
        expectedRoundVersion: 3,
        expectedPlanVersion: 1,
        idempotencyKey: "v6b-cancel-plan-before-outcome",
      },
    );
    if (!cancelled.activity)
      throw new Error("Expected legacy activity readback.");
    expect(cancelled.activity.status).toBe("cancelled");
    const [maya, daniel] = await Promise.all([
      harness.outcomeService.getOutcome(harness.maya.id, harness.caseId),
      harness.outcomeService.getOutcome(harness.daniel.id, harness.caseId),
    ]);
    expect(maya).toMatchObject({
      status: "available",
      version: 2,
      source: { planVersion: 2 },
      completionReport: null,
    });
    expect(daniel).toMatchObject({
      status: "available",
      version: 2,
      source: { planVersion: 2 },
      completionReport: null,
    });
    const [outcomeCount] = await connection.database
      .select({ value: count() })
      .from(privateOutcomes)
      .where(
        and(
          eq(privateOutcomes.caseId, harness.caseId),
          eq(privateOutcomes.fixtureNamespace, harness.fixtureNamespace),
        ),
      );
    expect(outcomeCount?.value).toBe(2);
  });

  it.each([
    { action: "pause" as const, actor: "maya" as const },
    { action: "unlink" as const, actor: "daniel" as const },
  ])(
    "[EMO-OUT-CHECKIN-006][S13] preserves both owner-private outcomes after relationship $action",
    async ({ action, actor }) => {
      const harness = await createHarness(`follow-up-${action}`);
      await resolveNoPlan(harness);
      const before = await Promise.all([
        harness.outcomeService.getOutcome(harness.maya.id, harness.caseId),
        harness.outcomeService.getOutcome(harness.daniel.id, harness.caseId),
      ]);
      const room = await harness.room.getRoom(
        harness[actor].id,
        harness.caseId,
      );
      const lifecycle = createRelationshipLifecycleService({
        database: connection.database,
        fixtureNamespace: harness.fixtureNamespace,
        now: () => currentTime,
      });
      await lifecycle[action](harness[actor].id, room.relationshipId, {
        expectedVersion: 1,
        idempotencyKey: `v8b13-${action}-${actor}`,
      });

      const after = await Promise.all([
        harness.outcomeService.getOutcome(harness.maya.id, harness.caseId),
        harness.outcomeService.getOutcome(harness.daniel.id, harness.caseId),
      ]);
      expect(after).toEqual(before);
    },
  );

  it("[EMO-OUT-CHECKIN-006][S13] keeps private follow-up writable while shared memory is safety-held", async () => {
    const harness = await createHarness("follow-up-safety-hold");
    await resolveNoPlan(harness);
    const initial = await harness.outcomeService.getOutcome(
      harness.maya.id,
      harness.caseId,
    );
    const draft = await harness.outcomeService.write(
      harness.maya.id,
      harness.caseId,
      {
        action: "save",
        expectedOutcomeVersion: initial.version,
        expectedPromptSchemaVersion: "private_outcome_v1",
        answers: positiveAnswers,
        idempotencyKey: "v8b13-save-before-safety-hold",
      },
    );
    const room = await harness.room.getRoom(harness.maya.id, harness.caseId);
    const safety = createSafetyService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      now: () => currentTime,
    });
    const opened = await safety.openCheck(harness.daniel.id, harness.caseId, {
      expectedCaseVersion: room.roomVersion,
      idempotencyKey: "v8b13-open-safety-check",
    });
    await safety.actOnCheck(
      harness.daniel.id,
      harness.caseId,
      opened.safety.check!.id,
      {
        expectedCheckVersion: opened.safety.check!.version,
        expectedCaseVersion: room.roomVersion,
        action: "activate_hold",
        idempotencyKey: "v8b13-activate-safety-hold",
      },
    );

    await expect(
      harness.outcomeService.getOutcome(harness.daniel.id, harness.caseId),
    ).resolves.toMatchObject({ status: "available" });
    const submitted = await harness.outcomeService.write(
      harness.maya.id,
      harness.caseId,
      {
        action: "submit",
        expectedOutcomeVersion: draft.outcome.version,
        expectedPromptSchemaVersion: "private_outcome_v1",
        answers: positiveAnswers,
        idempotencyKey: "v8b13-submit-during-safety-hold",
      },
    );
    expect(submitted.outcome).toMatchObject({ status: "submitted" });

    const sharedMemory = createSharedMemoryService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      now: () => currentTime,
    });
    await expect(
      sharedMemory.getMemory(harness.maya.id, harness.caseId),
    ).rejects.toMatchObject({ code: "safety_hold" });
  });
});
