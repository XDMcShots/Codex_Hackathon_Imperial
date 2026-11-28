import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";

import { and, count, eq, isNull } from "drizzle-orm";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { parseDemoSessionEnvironment } from "@/server/config/demo-session-environment";
import { parseSharedConversationRuntimeEnvironment } from "@/server/config/shared-conversation-runtime-environment";
import {
  createDatabaseConnection,
  type DatabaseConnection,
} from "@/server/data/database";
import {
  fictionalPrincipalsForReviewerRun,
  seedFictionalPrincipals,
} from "@/server/data/fixtures/fictional-principals";
import {
  relationshipLifecycleTransitions,
  relationshipParticipants,
  relationshipRooms,
  relationships,
  roomMessages,
  sharedFixedPreferences,
  users,
} from "@/server/data/schema";
import { createSharedFixedPreferencesAllocationReader } from "@/server/domain/personal-context/shared-fixed-preferences-rollout";
import { createSharedFixedPreferencesService } from "@/server/domain/personal-context/shared-fixed-preferences-service";
import { observeSharedFixedPreferencesPolicyUsing } from "@/server/domain/room/shared-fixed-preferences-policy";
import { createRelationshipLifecycleService } from "@/server/domain/relationship/relationship-lifecycle-service";
import { createRelationshipService } from "@/server/domain/relationship/relationship-service";
import { createPrivateCaseService } from "@/server/domain/case/private-case-service";
import { ApplicationError } from "@/shared/contracts/application-error";
import { createActiveRoomHarness } from "./support/active-room-harness";
import {
  holdPausedRelationshipTransition,
  relationshipIdForCase,
  waitUntilBlockedBy,
} from "./support/relationship-authority-barrier";

const migrationsFolder = fileURLToPath(
  new URL("../../drizzle", import.meta.url),
);
const initialTime = new Date("2026-07-20T12:00:00.000Z");

function sharedPreferencesDeploymentPolicy(
  projection?: "fixed_preferences_v1",
) {
  return {
    schemaVersion: "ecr_shared_deployment/1",
    revision: "fixed-preferences-rollout-test",
    expectedSharedModel: "gpt-5.6-sol",
    ...(projection === undefined
      ? {}
      : {
          sharedSpeakerProjection: "room_participant_v1",
          sharedRelationshipSupportProjection: projection,
        }),
    allowedReturnedModels: ["gpt-5.6-sol"],
    reply: {
      maxOutputTokens: 64,
      capacity: {
        window: 2_048,
        maxInputTokens: 1_024,
        compactionTriggerTokens: 512,
        safetyMargin: 128,
      },
    },
    summary: {
      maxOutputTokens: 64,
      capacity: {
        window: 2_048,
        maxInputTokens: 1_024,
        compactionTriggerTokens: 512,
        safetyMargin: 128,
      },
    },
    retention: { reserveTokens: 128, keepRecentTokens: 256 },
    maxCompactionPasses: 1,
    maxProviderAttempts: 3,
    leaseDurationMs: 10_000,
    sourceContentReadBatchSize: 4,
    tools: {
      limits: {
        scanPageSources: 4,
        maxSearchResults: 2,
        excerptCodePoints: 200,
        readPageCodePoints: 400,
        maxQueryCodePoints: 80,
        maxCursorBytes: 512,
      },
      maxToolCalls: 1,
    },
    costExposure: {
      revision: "fixed-preferences-rollout-cost-test",
      inputNanoUsdCeilingPerToken: 1,
      outputNanoUsdCeilingPerToken: 2,
    },
  };
}

function sharedPreferencesRuntimeConfiguration(input: {
  roomScopes:
    | readonly Readonly<{ roomId: string; caseId: string }>[]
    | Readonly<{ mode: "namespace" }>;
  deploymentPolicy: ReturnType<typeof sharedPreferencesDeploymentPolicy>;
  relationshipSupportScopes?: readonly Readonly<{
    roomId: string;
    caseId: string;
  }>[];
}) {
  return parseSharedConversationRuntimeEnvironment({
    SHARED_CONVERSATION_RUNTIME_MODE: "ecr_v1",
    SHARED_CONVERSATION_RUNTIME_ROOMS_JSON: JSON.stringify(input.roomScopes),
    SHARED_CONVERSATION_RUNTIME_POLICY_JSON: JSON.stringify(
      input.deploymentPolicy,
    ),
    ...(input.relationshipSupportScopes === undefined
      ? {}
      : {
          SHARED_CONVERSATION_RUNTIME_RELATIONSHIP_SUPPORT_ROOMS_JSON:
            JSON.stringify(input.relationshipSupportScopes),
          SHARED_CONVERSATION_RUNTIME_RELATIONSHIP_SUPPORT_PROJECTION:
            "fixed_preferences_v1",
        }),
  });
}

describe("relationship lifecycle authority", () => {
  let connection: DatabaseConnection;
  const environment = parseDemoSessionEnvironment(process.env);
  const runNamespace = `${environment.DEMO_FIXTURE_NAMESPACE}-relationship-lifecycle-${randomUUID()}`;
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
    const [maya, daniel] = await seedFictionalPrincipals(
      connection.database,
      fixtureNamespace,
    );
    if (!maya || !daniel) throw new Error("Expected fictional principals.");
    let currentTime = initialTime;
    const relationshipService = createRelationshipService({
      database: connection.database,
      fixtureNamespace,
      now: () => currentTime,
    });
    const lifecycleService = createRelationshipLifecycleService({
      database: connection.database,
      fixtureNamespace,
      now: () => currentTime,
    });
    const proposal = await relationshipService.createProposal(maya.id, {
      inviteeUserId: daniel.id,
      neutralLabel: "Maya and Daniel",
      expiresAt: new Date("2026-07-26T12:00:00.000Z"),
      idempotencyKey: `initial-link-${harnessIndex}`,
    });
    await relationshipService.decideProposal(maya.id, proposal.proposal.id, {
      proposalVersion: 1,
      expectedVersion: 1,
      decision: "accept",
    });
    const linked = await relationshipService.decideProposal(
      daniel.id,
      proposal.proposal.id,
      {
        proposalVersion: 1,
        expectedVersion: 1,
        decision: "accept",
      },
    );
    if (!linked.proposal.relationshipId) {
      throw new Error("Expected a linked relationship.");
    }
    return {
      daniel,
      fixtureNamespace,
      lifecycleService,
      maya,
      relationshipId: linked.proposal.relationshipId,
      relationshipService,
      setCurrentTime(value: Date) {
        currentTime = value;
      },
    };
  }

  it("[EMO-REL-PAUSE-001][EMO-REL-PAUSE-002][FR-REL-003] requires two exact current decisions after unilateral pause", async () => {
    const harness = await createHarness();
    const paused = await harness.lifecycleService.pause(
      harness.daniel.id,
      harness.relationshipId,
      { expectedVersion: 1, idempotencyKey: "pause-daniel-001" },
    );
    expect(paused.lifecycle).toMatchObject({
      status: "paused",
      version: 2,
      availableActions: expect.arrayContaining([
        "create_resume_proposal",
        "unlink",
      ]),
    });
    expect(paused.lifecycle.pausedAt).toBe(initialTime.toISOString());

    const proposal = await harness.lifecycleService.createResumeProposal(
      harness.maya.id,
      harness.relationshipId,
      {
        expectedRelationshipVersion: 2,
        expiresAt: new Date("2026-07-25T12:00:00.000Z"),
        idempotencyKey: "resume-create-maya-001",
      },
    );
    expect(proposal.lifecycle.resumeProposal).toMatchObject({
      version: 1,
      relationshipVersion: 2,
      acceptanceCount: 0,
    });
    const proposalId = proposal.lifecycle.resumeProposal?.id;
    if (!proposalId) throw new Error("Expected resume proposal.");

    const oneAcceptance = await harness.lifecycleService.decideResumeProposal(
      harness.maya.id,
      harness.relationshipId,
      proposalId,
      {
        proposalVersion: 1,
        expectedRelationshipVersion: 2,
        decision: "accept",
        idempotencyKey: "resume-accept-maya-001",
      },
    );
    expect(oneAcceptance.lifecycle).toMatchObject({
      status: "paused",
      version: 2,
      resumeProposal: { acceptanceCount: 1 },
    });

    const resumed = await harness.lifecycleService.decideResumeProposal(
      harness.daniel.id,
      harness.relationshipId,
      proposalId,
      {
        proposalVersion: 1,
        expectedRelationshipVersion: 2,
        decision: "accept",
        idempotencyKey: "resume-accept-daniel-001",
      },
    );
    expect(resumed.lifecycle).toMatchObject({
      status: "linked",
      version: 3,
      pausedAt: null,
      resumeProposal: null,
    });
    const transitions = await connection.database
      .select({ action: relationshipLifecycleTransitions.action })
      .from(relationshipLifecycleTransitions)
      .where(
        eq(
          relationshipLifecycleTransitions.relationshipId,
          harness.relationshipId,
        ),
      );
    expect(transitions.map((row) => row.action)).toEqual(["pause", "resume"]);
  });

  it("[EMO-REL-PAUSE-003][EMO-REL-PAUSE-004][FR-REL-003] fails closed for stale, duplicate-mismatch, decline, and expiry", async () => {
    const harness = await createHarness();
    const pauseInput = {
      expectedVersion: 1,
      idempotencyKey: "pause-replay-002",
    } as const;
    const [firstPause, secondPause] = await Promise.all([
      harness.lifecycleService.pause(
        harness.maya.id,
        harness.relationshipId,
        pauseInput,
      ),
      harness.lifecycleService.pause(
        harness.maya.id,
        harness.relationshipId,
        pauseInput,
      ),
    ]);
    expect(firstPause.receipt.operationId).toBe(
      secondPause.receipt.operationId,
    );
    expect(
      [
        firstPause.receipt.idempotencyStatus,
        secondPause.receipt.idempotencyStatus,
      ].sort(),
    ).toEqual(["created", "replayed"]);
    await expect(
      harness.lifecycleService.pause(harness.maya.id, harness.relationshipId, {
        expectedVersion: 2,
        idempotencyKey: pauseInput.idempotencyKey,
      }),
    ).rejects.toMatchObject({
      code: "duplicate_mismatch",
    } satisfies Partial<ApplicationError>);

    const proposal = await harness.lifecycleService.createResumeProposal(
      harness.daniel.id,
      harness.relationshipId,
      {
        expectedRelationshipVersion: 2,
        expiresAt: new Date("2026-07-21T12:00:00.000Z"),
        idempotencyKey: "resume-create-daniel-002",
      },
    );
    const proposalId = proposal.lifecycle.resumeProposal?.id;
    if (!proposalId) throw new Error("Expected resume proposal.");
    await harness.lifecycleService.decideResumeProposal(
      harness.maya.id,
      harness.relationshipId,
      proposalId,
      {
        proposalVersion: 1,
        expectedRelationshipVersion: 2,
        decision: "decline",
        idempotencyKey: "resume-decline-maya-002",
      },
    );
    expect(
      await harness.lifecycleService.getLifecycle(
        harness.daniel.id,
        harness.relationshipId,
      ),
    ).toMatchObject({ status: "paused", resumeProposal: null });

    const expiring = await harness.lifecycleService.createResumeProposal(
      harness.maya.id,
      harness.relationshipId,
      {
        expectedRelationshipVersion: 2,
        expiresAt: new Date("2026-07-21T12:00:00.000Z"),
        idempotencyKey: "resume-expiring-maya-002",
      },
    );
    harness.setCurrentTime(new Date("2026-07-22T12:00:00.000Z"));
    expect(
      await harness.lifecycleService.getLifecycle(
        harness.maya.id,
        harness.relationshipId,
      ),
    ).toMatchObject({ status: "paused", resumeProposal: null });
    await expect(
      harness.lifecycleService.decideResumeProposal(
        harness.daniel.id,
        harness.relationshipId,
        expiring.lifecycle.resumeProposal!.id,
        {
          proposalVersion: 1,
          expectedRelationshipVersion: 2,
          decision: "accept",
          idempotencyKey: "resume-expired-daniel-002",
        },
      ),
    ).rejects.toMatchObject({
      code: "expired",
    } satisfies Partial<ApplicationError>);
  });

  it("[EMO-REL-UNLINK-001][EMO-REL-UNLINK-002][FR-REL-003][FR-REL-005] ends both memberships and permits only a fresh relationship ID", async () => {
    const harness = await createHarness();
    const unlinked = await harness.lifecycleService.unlink(
      harness.maya.id,
      harness.relationshipId,
      { expectedVersion: 1, idempotencyKey: "unlink-maya-003" },
    );
    expect(unlinked.lifecycle).toMatchObject({
      status: "unlinked",
      version: 2,
      availableActions: [],
    });
    const [activeMembershipCount] = await connection.database
      .select({ value: count() })
      .from(relationshipParticipants)
      .where(
        and(
          eq(
            relationshipParticipants.fixtureNamespace,
            harness.fixtureNamespace,
          ),
          isNull(relationshipParticipants.accessEndedAt),
        ),
      );
    expect(Number(activeMembershipCount?.value)).toBe(0);
    await expect(
      harness.lifecycleService.pause(
        harness.daniel.id,
        harness.relationshipId,
        { expectedVersion: 2, idempotencyKey: "pause-after-unlink-003" },
      ),
    ).rejects.toMatchObject({
      code: "relationship_unlinked",
    } satisfies Partial<ApplicationError>);

    const freshProposal = await harness.relationshipService.createProposal(
      harness.daniel.id,
      {
        inviteeUserId: harness.maya.id,
        neutralLabel: "A fresh relationship scope",
        expiresAt: new Date("2026-07-26T12:00:00.000Z"),
        idempotencyKey: "fresh-link-after-unlink-003",
      },
    );
    await harness.relationshipService.decideProposal(
      harness.daniel.id,
      freshProposal.proposal.id,
      { proposalVersion: 1, expectedVersion: 1, decision: "accept" },
    );
    const freshLinked = await harness.relationshipService.decideProposal(
      harness.maya.id,
      freshProposal.proposal.id,
      { proposalVersion: 1, expectedVersion: 1, decision: "accept" },
    );
    expect(freshLinked.proposal.relationshipId).not.toBe(
      harness.relationshipId,
    );
    const rows = await connection.database
      .select({ id: relationships.id, status: relationships.status })
      .from(relationships)
      .where(eq(relationships.fixtureNamespace, harness.fixtureNamespace));
    expect(rows).toEqual(
      expect.arrayContaining([
        { id: harness.relationshipId, status: "unlinked" },
        { id: freshLinked.proposal.relationshipId, status: "linked" },
      ]),
    );
  });

  it("[EMO-REL-PAUSE-005][EMO-REL-UNLINK-005][FR-REL-004] preserves equal role authority", async () => {
    const mayaHarness = await createHarness();
    const danielHarness = await createHarness();
    const [mayaPause, danielPause] = await Promise.all([
      mayaHarness.lifecycleService.pause(
        mayaHarness.maya.id,
        mayaHarness.relationshipId,
        { expectedVersion: 1, idempotencyKey: "role-maya-pause-004" },
      ),
      danielHarness.lifecycleService.pause(
        danielHarness.daniel.id,
        danielHarness.relationshipId,
        { expectedVersion: 1, idempotencyKey: "role-daniel-pause-004" },
      ),
    ]);
    expect(mayaPause.lifecycle.availableActions).toEqual(
      danielPause.lifecycle.availableActions,
    );
    const [mayaUnlink, danielUnlink] = await Promise.all([
      mayaHarness.lifecycleService.unlink(
        mayaHarness.maya.id,
        mayaHarness.relationshipId,
        { expectedVersion: 2, idempotencyKey: "role-maya-unlink-004" },
      ),
      danielHarness.lifecycleService.unlink(
        danielHarness.daniel.id,
        danielHarness.relationshipId,
        { expectedVersion: 2, idempotencyKey: "role-daniel-unlink-004" },
      ),
    ]);
    expect(mayaUnlink.lifecycle.status).toBe("unlinked");
    expect(danielUnlink.lifecycle.status).toBe("unlinked");
  });

  it("[EMO-REL-PAUSE-007][FR-REL-003] blocks an active room and requires fresh AI derivatives after exact resume", async () => {
    harnessIndex += 1;
    const fixtureNamespace = `${runNamespace}-active-room-${harnessIndex}`;
    const active = await createActiveRoomHarness({
      connection,
      fixtureNamespace,
      now: initialTime,
      keyPrefix: `lifecycle-active-${harnessIndex}`,
    });
    const beforePause = await active.room.getRoom(
      active.maya.id,
      active.caseId,
    );
    expect(beforePause.sharedFrame).not.toBeNull();
    const lifecycleService = createRelationshipLifecycleService({
      database: connection.database,
      fixtureNamespace,
      now: () => initialTime,
    });
    await lifecycleService.pause(active.maya.id, beforePause.relationshipId, {
      expectedVersion: 1,
      idempotencyKey: "active-room-pause-001",
    });
    await expect(
      active.room.getRoom(active.daniel.id, active.caseId),
    ).resolves.toMatchObject({
      interaction: "read_only",
      readOnlyReason: "relationship_paused",
      availableActions: [],
    });
    await expect(
      active.room.getRepairPlan(active.daniel.id, active.caseId),
    ).resolves.toMatchObject({
      state: "read_only",
      interaction: "read_only",
      readOnlyReason: "relationship_paused",
      startContext: null,
    });
    await expect(
      lifecycleService.getLifecycleForCase(active.daniel.id, active.caseId),
    ).resolves.toMatchObject({ status: "paused", version: 2 });
    const caseService = createPrivateCaseService({
      database: connection.database,
      fixtureNamespace,
      now: () => initialTime,
    });
    for (const actor of [active.maya, active.daniel]) {
      await expect(
        caseService.listActiveCaseSummaries(actor.id),
      ).resolves.toContainEqual(
        expect.objectContaining({
          id: active.caseId,
          roomId: beforePause.roomId,
          publicStage: "Shared activity paused",
          nextAction: "Open Room",
        }),
      );
    }

    const proposed = await lifecycleService.createResumeProposal(
      active.daniel.id,
      beforePause.relationshipId,
      {
        expectedRelationshipVersion: 2,
        expiresAt: new Date("2026-07-25T12:00:00.000Z"),
        idempotencyKey: "active-room-resume-proposal-001",
      },
    );
    const proposalId = proposed.lifecycle.resumeProposal?.id;
    if (!proposalId) throw new Error("Expected active room resume proposal.");
    await lifecycleService.decideResumeProposal(
      active.maya.id,
      beforePause.relationshipId,
      proposalId,
      {
        proposalVersion: 1,
        expectedRelationshipVersion: 2,
        decision: "accept",
        idempotencyKey: "active-room-resume-maya-001",
      },
    );
    await lifecycleService.decideResumeProposal(
      active.daniel.id,
      beforePause.relationshipId,
      proposalId,
      {
        proposalVersion: 1,
        expectedRelationshipVersion: 2,
        decision: "accept",
        idempotencyKey: "active-room-resume-daniel-001",
      },
    );
    await expect(
      active.room.getRoom(active.maya.id, active.caseId),
    ).resolves.toMatchObject({
      relationshipId: beforePause.relationshipId,
      sharedFrame: null,
    });
    const [pauseTransition] = await connection.database
      .select({
        invalidatedFrameCount:
          relationshipLifecycleTransitions.invalidatedFrameCount,
      })
      .from(relationshipLifecycleTransitions)
      .where(
        and(
          eq(
            relationshipLifecycleTransitions.relationshipId,
            beforePause.relationshipId,
          ),
          eq(relationshipLifecycleTransitions.action, "pause"),
        ),
      )
      .limit(1);
    expect(pauseTransition?.invalidatedFrameCount).toBeGreaterThan(0);
  });

  it("[EMO-ACTIVE-002] prevents a shared room write from committing after a waiting pause", async () => {
    harnessIndex += 1;
    const fixtureNamespace = `${runNamespace}-shared-barrier-${harnessIndex}`;
    const active = await createActiveRoomHarness({
      connection,
      fixtureNamespace,
      now: initialTime,
      keyPrefix: `shared-barrier-${harnessIndex}`,
    });
    const relationshipId = await relationshipIdForCase(
      connection,
      fixtureNamespace,
      active.caseId,
    );
    const barrier = await holdPausedRelationshipTransition(
      connection,
      fixtureNamespace,
      relationshipId,
    );
    const clientMessageId = randomUUID();
    let released = false;
    try {
      const pending = active.room
        .sendMessage(active.maya.id, active.caseId, {
          text: "This message must not cross a committed pause.",
          clientMessageId,
          expectedRoomVersion: active.generated.result.roomVersion,
          idempotencyKey: "serialized-shared-message",
        })
        .then(
          (value) => ({ value, error: null }),
          (error: unknown) => ({ value: null, error }),
        );
      await waitUntilBlockedBy(connection, barrier.blockerPid);
      await barrier.commit();
      released = true;
      const outcome = await pending;
      expect(outcome.value).toBeNull();
      expect(outcome.error).toMatchObject({ code: "relationship_paused" });
      expect(
        await connection.database
          .select()
          .from(roomMessages)
          .where(eq(roomMessages.id, clientMessageId)),
      ).toHaveLength(0);
    } finally {
      if (!released) await barrier.rollback();
    }
  });

  it("[ECR-D2-FIXED-PREFERENCES-001] stores owner-only fixed choices and permits withdrawal while paused", async () => {
    const harness = await createHarness();
    const preferencesService = createSharedFixedPreferencesService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
    });
    const initial = await preferencesService.read(harness.maya.id);
    expect(initial).toMatchObject({
      kind: "available",
      setting: {
        relationshipId: harness.relationshipId,
        relationshipStatus: "linked",
        version: 0,
        preferences: {
          responseLength: null,
          questionStyle: null,
          pacing: null,
        },
      },
    });

    const desired = {
      responseLength: "balanced" as const,
      questionStyle: "practical" as const,
      pacing: "one_step_at_a_time" as const,
    };
    const saved = await preferencesService.save(harness.maya.id, {
      relationshipId: harness.relationshipId,
      expectedVersion: 0,
      preferences: desired,
    });
    expect(saved).toMatchObject({
      kind: "saved",
      setting: { version: 1, preferences: desired },
    });

    const replayed = await preferencesService.save(harness.maya.id, {
      relationshipId: harness.relationshipId,
      expectedVersion: 0,
      preferences: desired,
    });
    expect(replayed).toMatchObject({
      kind: "unchanged",
      setting: { version: 1, preferences: desired },
    });
    const danielView = await preferencesService.read(harness.daniel.id);
    expect(danielView).toMatchObject({
      kind: "available",
      setting: {
        version: 0,
        preferences: {
          responseLength: null,
          questionStyle: null,
          pacing: null,
        },
      },
    });

    await expect(
      preferencesService.save(harness.maya.id, {
        relationshipId: harness.relationshipId,
        expectedVersion: 0,
        preferences: { ...desired, responseLength: "detailed" },
      }),
    ).rejects.toMatchObject({ code: "stale_version" });

    await harness.lifecycleService.pause(
      harness.daniel.id,
      harness.relationshipId,
      { expectedVersion: 1, idempotencyKey: "d2-fixed-pause-001" },
    );
    const paused = await preferencesService.read(harness.maya.id);
    expect(paused).toMatchObject({
      kind: "available",
      setting: {
        relationshipStatus: "paused",
        version: 1,
        preferences: desired,
        permissions: { canSet: false, canWithdraw: true },
      },
    });
    await expect(
      preferencesService.save(harness.maya.id, {
        relationshipId: harness.relationshipId,
        expectedVersion: 1,
        preferences: { ...desired, responseLength: "detailed" },
      }),
    ).rejects.toMatchObject({ code: "relationship_paused" });

    const withdrawn = await preferencesService.save(harness.maya.id, {
      relationshipId: harness.relationshipId,
      expectedVersion: 1,
      preferences: {
        responseLength: null,
        questionStyle: null,
        pacing: null,
      },
    });
    expect(withdrawn).toMatchObject({
      kind: "saved",
      setting: {
        relationshipStatus: "paused",
        version: 2,
        preferences: {
          responseLength: null,
          questionStyle: null,
          pacing: null,
        },
      },
    });
    const rows = await connection.database
      .select()
      .from(sharedFixedPreferences)
      .where(eq(sharedFixedPreferences.relationshipId, harness.relationshipId));
    expect(rows).toHaveLength(1);
    expect(rows[0]?.currentVersion).toBe(2);
  });

  it("[ECR-D2-FIXED-PREFERENCES-POLICY-001] projects current linked choices without carrying them to a new relationship", async () => {
    const harness = await createHarness();
    const preferencesService = createSharedFixedPreferencesService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
    });
    const observe = (relationshipId: string) =>
      observeSharedFixedPreferencesPolicyUsing(connection.database, {
        fixtureNamespace: harness.fixtureNamespace,
        relationshipId,
      });

    expect(await observe(harness.relationshipId)).toEqual({
      kind: "unavailable",
      reason: "preferences_unset",
    });

    const mayaPreferences = {
      responseLength: "concise" as const,
      questionStyle: "exploratory" as const,
      pacing: "one_step_at_a_time" as const,
    };
    await preferencesService.save(harness.maya.id, {
      relationshipId: harness.relationshipId,
      expectedVersion: 0,
      preferences: mayaPreferences,
    });
    const mayaOnly = await observe(harness.relationshipId);
    if (mayaOnly.kind !== "available") {
      throw new Error("Expected Maya's fixed choices to be projected.");
    }
    expect(mayaOnly.policy).toEqual({
      policyVersion: "shared_fixed_preferences_delivery_v1",
      role: "actor_free_non_evidence_room_policy",
      ...mayaPreferences,
    });
    expect(mayaOnly.decisionIdentity).toMatch(/^[a-f0-9]{64}$/);

    await preferencesService.save(harness.daniel.id, {
      relationshipId: harness.relationshipId,
      expectedVersion: 0,
      preferences: mayaPreferences,
    });
    const sameChoices = await observe(harness.relationshipId);
    if (sameChoices.kind !== "available") {
      throw new Error("Expected identical choices to remain effective.");
    }
    expect(sameChoices.policy).toEqual(mayaOnly.policy);

    await preferencesService.save(harness.daniel.id, {
      relationshipId: harness.relationshipId,
      expectedVersion: 1,
      preferences: {
        responseLength: "detailed",
        questionStyle: "practical",
        pacing: "space_before_suggestions",
      },
    });
    const conflicting = await observe(harness.relationshipId);
    if (conflicting.kind !== "available") {
      throw new Error("Expected conflicting choices to use neutral values.");
    }
    expect(conflicting.policy).toEqual({
      policyVersion: "shared_fixed_preferences_delivery_v1",
      role: "actor_free_non_evidence_room_policy",
      responseLength: "balanced",
      questionStyle: "mixed",
      pacing: "standard",
    });
    expect(conflicting.decisionIdentity).not.toBe(mayaOnly.decisionIdentity);

    await preferencesService.save(harness.daniel.id, {
      relationshipId: harness.relationshipId,
      expectedVersion: 2,
      preferences: {
        responseLength: null,
        questionStyle: null,
        pacing: null,
      },
    });
    const oneOwnerAfterWithdrawal = await observe(harness.relationshipId);
    if (oneOwnerAfterWithdrawal.kind !== "available") {
      throw new Error("Expected Maya's choices to remain effective.");
    }
    expect(oneOwnerAfterWithdrawal.policy).toEqual(mayaOnly.policy);

    await preferencesService.save(harness.maya.id, {
      relationshipId: harness.relationshipId,
      expectedVersion: 1,
      preferences: {
        responseLength: null,
        questionStyle: null,
        pacing: null,
      },
    });
    expect(await observe(harness.relationshipId)).toEqual({
      kind: "unavailable",
      reason: "preferences_unset",
    });

    await preferencesService.save(harness.maya.id, {
      relationshipId: harness.relationshipId,
      expectedVersion: 2,
      preferences: mayaPreferences,
    });
    await harness.lifecycleService.pause(
      harness.daniel.id,
      harness.relationshipId,
      { expectedVersion: 1, idempotencyKey: "d2-policy-pause-001" },
    );
    expect(await observe(harness.relationshipId)).toEqual({
      kind: "unavailable",
      reason: "relationship_unavailable",
    });

    await harness.lifecycleService.unlink(
      harness.maya.id,
      harness.relationshipId,
      { expectedVersion: 2, idempotencyKey: "d2-policy-unlink-001" },
    );
    const freshProposal = await harness.relationshipService.createProposal(
      harness.daniel.id,
      {
        inviteeUserId: harness.maya.id,
        neutralLabel: "A new preference relationship scope",
        expiresAt: new Date("2026-07-26T12:00:00.000Z"),
        idempotencyKey: "d2-policy-fresh-link-001",
      },
    );
    await harness.relationshipService.decideProposal(
      harness.daniel.id,
      freshProposal.proposal.id,
      { proposalVersion: 1, expectedVersion: 1, decision: "accept" },
    );
    const freshLinked = await harness.relationshipService.decideProposal(
      harness.maya.id,
      freshProposal.proposal.id,
      { proposalVersion: 1, expectedVersion: 1, decision: "accept" },
    );
    const freshRelationshipId = freshLinked.proposal.relationshipId;
    if (
      !freshRelationshipId ||
      freshRelationshipId === harness.relationshipId
    ) {
      throw new Error("Expected a fresh relationship identity.");
    }
    expect(await observe(freshRelationshipId)).toEqual({
      kind: "unavailable",
      reason: "preferences_unset",
    });

    await preferencesService.save(harness.daniel.id, {
      relationshipId: freshRelationshipId,
      expectedVersion: 0,
      preferences: {
        responseLength: "detailed",
        questionStyle: "mixed",
        pacing: "standard",
      },
    });
    const freshProjection = await observe(freshRelationshipId);
    if (freshProjection.kind !== "available") {
      throw new Error("Expected preferences scoped to the new relationship.");
    }
    expect(freshProjection.policy).toEqual({
      policyVersion: "shared_fixed_preferences_delivery_v1",
      role: "actor_free_non_evidence_room_policy",
      responseLength: "detailed",
      questionStyle: "mixed",
      pacing: "standard",
    });
    expect(freshProjection.decisionIdentity).not.toBe(
      oneOwnerAfterWithdrawal.decisionIdentity,
    );
    expect(
      await observeSharedFixedPreferencesPolicyUsing(connection.database, {
        fixtureNamespace: `${harness.fixtureNamespace}-other`,
        relationshipId: freshRelationshipId,
      }),
    ).toEqual({ kind: "unavailable", reason: "relationship_unavailable" });
  });

  it("[ECR-D2-SETTINGS-ROLLOUT-001] gates fixed preferences by the exact Shared allocation and preserves withdrawal", async () => {
    const harness = await createHarness();
    await createActiveRoomHarness({
      connection,
      fixtureNamespace: harness.fixtureNamespace,
      now: initialTime,
      keyPrefix: `preferences-rollout-${harnessIndex}`,
      relationshipAlreadyLinked: true,
      principals: [harness.maya, harness.daniel],
    });
    const [room] = await connection.database
      .select({ id: relationshipRooms.id, caseId: relationshipRooms.caseId })
      .from(relationshipRooms)
      .where(
        and(
          eq(relationshipRooms.fixtureNamespace, harness.fixtureNamespace),
          eq(relationshipRooms.relationshipId, harness.relationshipId),
        ),
      )
      .limit(1);
    if (!room) throw new Error("Expected a linked relationship Room.");
    const roomScope = { roomId: room.id, caseId: room.caseId };

    const exactConfiguration = sharedPreferencesRuntimeConfiguration({
      roomScopes: [roomScope],
      deploymentPolicy: sharedPreferencesDeploymentPolicy(),
      relationshipSupportScopes: [roomScope],
    });
    if (exactConfiguration.mode !== "ecr_v1") {
      throw new Error("Expected an exact fixed-preferences allocation.");
    }
    const createService = (configuration: typeof exactConfiguration) =>
      createSharedFixedPreferencesService({
        database: connection.database,
        fixtureNamespace: harness.fixtureNamespace,
        allocationEnabledUsing: createSharedFixedPreferencesAllocationReader({
          fixtureNamespace: harness.fixtureNamespace,
          configuration,
        }),
      });
    const enabledService = createService(exactConfiguration);
    expect(await enabledService.read(harness.maya.id)).toMatchObject({
      kind: "available",
      setting: {
        relationshipId: harness.relationshipId,
        permissions: {
          canSet: true,
          canWithdraw: true,
          featureEnabled: true,
        },
      },
    });

    const unrelatedPrincipals = fictionalPrincipalsForReviewerRun(
      harness.fixtureNamespace,
      randomUUID(),
    );
    await connection.database.insert(users).values(
      unrelatedPrincipals.map((principal) => ({
        ...principal,
        fixtureNamespace: harness.fixtureNamespace,
        status: "active" as const,
      })),
    );
    const [unrelatedFirst, unrelatedSecond] = unrelatedPrincipals;
    if (!unrelatedFirst || !unrelatedSecond) {
      throw new Error("Expected a second fictional relationship pair.");
    }
    const unrelatedRelationshipService = createRelationshipService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      now: () => initialTime,
    });
    const unrelatedProposal = await unrelatedRelationshipService.createProposal(
      unrelatedFirst.id,
      {
        inviteeUserId: unrelatedSecond.id,
        neutralLabel: "Unallocated preference relationship",
        expiresAt: new Date("2026-07-27T12:00:00.000Z"),
        idempotencyKey: "preferences-rollout-other-proposal",
      },
    );
    await unrelatedRelationshipService.decideProposal(
      unrelatedFirst.id,
      unrelatedProposal.proposal.id,
      { proposalVersion: 1, expectedVersion: 1, decision: "accept" },
    );
    const unrelatedLinked = await unrelatedRelationshipService.decideProposal(
      unrelatedSecond.id,
      unrelatedProposal.proposal.id,
      { proposalVersion: 1, expectedVersion: 1, decision: "accept" },
    );
    const unrelatedRelationshipId = unrelatedLinked.proposal.relationshipId;
    if (!unrelatedRelationshipId) {
      throw new Error("Expected the second relationship to link.");
    }
    expect(await enabledService.read(unrelatedFirst.id)).toEqual({
      kind: "unavailable",
      reason: "feature_not_enabled",
    });
    await expect(
      enabledService.save(unrelatedFirst.id, {
        relationshipId: unrelatedRelationshipId,
        expectedVersion: 0,
        preferences: {
          responseLength: "balanced",
          questionStyle: null,
          pacing: null,
        },
      }),
    ).rejects.toMatchObject({ code: "forbidden" });
    expect(
      await connection.database
        .select()
        .from(sharedFixedPreferences)
        .where(
          eq(sharedFixedPreferences.relationshipId, unrelatedRelationshipId),
        ),
    ).toHaveLength(0);

    const wrongPair = { roomId: randomUUID(), caseId: room.caseId };
    const wrongPairConfiguration = sharedPreferencesRuntimeConfiguration({
      roomScopes: [wrongPair],
      deploymentPolicy: sharedPreferencesDeploymentPolicy(),
      relationshipSupportScopes: [wrongPair],
    });
    if (wrongPairConfiguration.mode !== "ecr_v1") {
      throw new Error("Expected the wrong-pair fixture configuration.");
    }
    const wrongPairService = createService(wrongPairConfiguration);
    expect(await wrongPairService.read(harness.maya.id)).toEqual({
      kind: "unavailable",
      reason: "feature_not_enabled",
    });

    const namespaceConfiguration = sharedPreferencesRuntimeConfiguration({
      roomScopes: { mode: "namespace" },
      deploymentPolicy: sharedPreferencesDeploymentPolicy(
        "fixed_preferences_v1",
      ),
    });
    if (namespaceConfiguration.mode !== "ecr_v1") {
      throw new Error("Expected explicit namespace-wide fixed mode.");
    }
    expect(
      await createService(namespaceConfiguration).read(unrelatedFirst.id),
    ).toMatchObject({
      kind: "available",
      setting: {
        relationshipId: unrelatedRelationshipId,
        permissions: { canSet: true, featureEnabled: true },
      },
    });

    const disabledConfiguration = sharedPreferencesRuntimeConfiguration({
      roomScopes: [roomScope],
      deploymentPolicy: sharedPreferencesDeploymentPolicy(),
    });
    if (disabledConfiguration.mode !== "ecr_v1") {
      throw new Error("Expected an unallocated Room configuration.");
    }
    const disabledService = createService(disabledConfiguration);
    expect(await disabledService.read(harness.maya.id)).toEqual({
      kind: "unavailable",
      reason: "feature_not_enabled",
    });

    const desired = {
      responseLength: "balanced" as const,
      questionStyle: "practical" as const,
      pacing: "one_step_at_a_time" as const,
    };
    await enabledService.save(harness.maya.id, {
      relationshipId: harness.relationshipId,
      expectedVersion: 0,
      preferences: desired,
    });
    expect(await disabledService.read(harness.maya.id)).toMatchObject({
      kind: "available",
      setting: {
        version: 1,
        preferences: desired,
        permissions: {
          canSet: false,
          canWithdraw: true,
          featureEnabled: false,
        },
      },
    });
    await expect(
      disabledService.save(harness.maya.id, {
        relationshipId: harness.relationshipId,
        expectedVersion: 1,
        preferences: { ...desired, responseLength: "detailed" },
      }),
    ).rejects.toMatchObject({ code: "forbidden" });

    await harness.lifecycleService.pause(
      harness.daniel.id,
      harness.relationshipId,
      {
        expectedVersion: 1,
        idempotencyKey: "preferences-rollout-pause",
      },
    );
    expect(await disabledService.read(harness.maya.id)).toMatchObject({
      kind: "available",
      setting: {
        relationshipStatus: "paused",
        permissions: {
          canSet: false,
          canWithdraw: true,
          featureEnabled: false,
        },
      },
    });

    const withdrawn = await disabledService.save(harness.maya.id, {
      relationshipId: harness.relationshipId,
      expectedVersion: 1,
      preferences: {
        responseLength: null,
        questionStyle: null,
        pacing: null,
      },
    });
    expect(withdrawn).toMatchObject({
      kind: "saved",
      setting: {
        version: 2,
        preferences: {
          responseLength: null,
          questionStyle: null,
          pacing: null,
        },
        permissions: {
          canSet: false,
          canWithdraw: true,
          featureEnabled: false,
        },
      },
    });
    expect(await disabledService.read(harness.maya.id)).toMatchObject({
      kind: "available",
      setting: { version: 2, permissions: { featureEnabled: false } },
    });
  });
});
