import { createHash, randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";

import { and, eq } from "drizzle-orm";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { parseDemoSessionEnvironment } from "@/server/config/demo-session-environment";
import {
  sharedAiSourceTimeCompatibilityRevision,
  sharedAiSourceTimeSelectorRevision,
} from "@/server/config/shared-ai-source-time-environment";
import { createFakeModelAdapter } from "@/server/ai/fake/fake-model-adapter";
import { createRecordedModelAdapter } from "@/server/ai/runtime/model-execution-receipt";
import { createDatabaseModelExecutionReceiptWriter } from "@/server/runtime/model-execution-repository";
import { ModelBudgetExhaustedError } from "@/server/runtime-budget/budgeted-model-adapter";
import {
  createDatabaseConnection,
  type DatabaseConnection,
} from "@/server/data/database";
import { seedFictionalPrincipals } from "@/server/data/fixtures/fictional-principals";
import {
  aiInterventionDependencies,
  aiInterventions,
  capsuleConsentRecords,
  caseParticipantReadinessCapsules,
  caseParticipantReadinessVersions,
  caseParticipants,
  decisionCoreManifestItems,
  decisionCoreManifests,
  modelExecutionReceipts,
  relationshipParticipants,
  relationships,
  repairCases,
  roomCharterDecisions,
  roomCharterVersions,
  roomDomainEvents,
  roomMessages,
  sharedClaims,
  sharedClaimVersions,
  sharedFrameDependencies,
  sharedFrameRuns,
  sharedFrames,
  sharedAiSourceTimeReceipts,
  users,
} from "@/server/data/schema";
import { createCaseReadinessService } from "@/server/domain/case/case-readiness-service";
import { caseReadinessCommandSchema } from "@/server/domain/case/case-readiness-request-schemas";
import { createPrivateCaseService } from "@/server/domain/case/private-case-service";
import { createStructuredReflectionService } from "@/server/domain/case/structured-reflection-service";
import { createContextCapsuleService } from "@/server/domain/consent/context-capsule-service";
import { createInvitationService } from "@/server/domain/invitation/invitation-service";
import { createRelationshipService } from "@/server/domain/relationship/relationship-service";
import { compileGuideInterventionDecisionCore } from "@/server/domain/room/decision-core-compiler";
import { detectGuideTriggerCandidate } from "@/server/domain/room/guide-trigger-policy";
import { encodeRoomEventCursor } from "@/server/domain/room/room-event-cursor";
import { createRoomEventService } from "@/server/domain/room/room-event-service";
import { createRoomMessageFutureAiUseService } from "@/server/domain/room/room-message-future-ai-use-service";
import { createRoomService } from "@/server/domain/room/room-service";
import { createSharedFrameService } from "@/server/domain/room/shared-frame-service";
import { createSharedGuideInterventionService } from "@/server/domain/room/shared-guide-intervention-service";
import {
  setSharedAiSourceTimeControlUsing,
  sharedAiSourceTimeSourceSetDigest,
} from "@/server/domain/room/shared-ai-source-time-authority";
import { createSharedInterventionService } from "@/server/domain/room/shared-intervention-service";
import { readExactInterventionFrameCandidates } from "@/server/domain/room/shared-frame-read-model";
import { readDisplayedInterventionUsing } from "@/server/domain/room/shared-intervention-read-model";
import { createSharedSourceService } from "@/server/domain/room/shared-source-service";
import { ApplicationError } from "@/shared/contracts/application-error";
import {
  holdPausedRelationshipTransition,
  relationshipIdForCase,
  waitUntilBlockedBy,
} from "./support/relationship-authority-barrier";

const migrationsFolder = fileURLToPath(
  new URL("../../drizzle", import.meta.url),
);
const currentTime = new Date("2026-07-20T10:00:00.000Z");
const expiry = new Date("2026-07-27T10:00:00.000Z");

describe("case participant readiness authority", () => {
  let connection: DatabaseConnection;
  const environment = parseDemoSessionEnvironment(process.env);
  const runNamespace = `${environment.DEMO_FIXTURE_NAMESPACE}-readiness-${randomUUID()}`;
  let harnessIndex = 0;

  beforeAll(async () => {
    connection = createDatabaseConnection(environment);
    await migrate(connection.database, { migrationsFolder });
  });

  afterAll(async () => {
    await connection.close();
  });

  async function createReadyPrivatePath(
    fixtureNamespace: string,
    actorUserId: string,
    caseId: string,
    preparationVersion: number,
    keyPrefix: string,
  ) {
    const structure = createStructuredReflectionService({
      database: connection.database,
      fixtureNamespace,
      now: () => currentTime,
    });
    const generated = await structure.runReflection(actorUserId, caseId, {
      expectedCaseVersion: preparationVersion,
      idempotencyKey: `${keyPrefix}-structure`,
    });
    const observation = generated.review.items.find(
      (item) => item.itemType === "observation",
    );
    if (!observation) throw new Error("Expected an observation.");
    await structure.decideItem(actorUserId, caseId, observation.id, {
      action: "confirm",
      expectedVersion: 1,
      idempotencyKey: `${keyPrefix}-confirm`,
    });
    const capsule = createContextCapsuleService({
      database: connection.database,
      fixtureNamespace,
      now: () => currentTime,
    });
    const drafted = await capsule.generate(actorUserId, caseId, {
      expectedCaseVersion: preparationVersion,
      sourceItemIds: [observation.id],
      idempotencyKey: `${keyPrefix}-capsule`,
    });
    const exactCapsule = drafted.review.capsules[0];
    if (!exactCapsule) throw new Error("Expected a capsule.");
    await capsule.decide(actorUserId, caseId, exactCapsule.id, {
      expectedVersion: exactCapsule.version,
      action: "approve",
      idempotencyKey: `${keyPrefix}-approve`,
    });
    return { capsule, exactCapsule, structure };
  }

  async function createHarness() {
    harnessIndex += 1;
    const fixtureNamespace = `${runNamespace}-${harnessIndex}`;
    await setSharedAiSourceTimeControlUsing(
      connection.database,
      fixtureNamespace,
      { executionState: "enforced", now: currentTime },
    );
    const [maya, daniel] = await seedFictionalPrincipals(
      connection.database,
      fixtureNamespace,
    );
    if (!maya || !daniel) throw new Error("Expected fictional principals.");
    const relationship = createRelationshipService({
      database: connection.database,
      fixtureNamespace,
      now: () => currentTime,
    });
    const proposal = await relationship.createProposal(maya.id, {
      inviteeUserId: daniel.id,
      neutralLabel: "Readiness fixture partners",
      expiresAt: expiry,
      idempotencyKey: `ready-link-${harnessIndex}`,
    });
    await relationship.decideProposal(maya.id, proposal.proposal.id, {
      proposalVersion: 1,
      expectedVersion: 1,
      decision: "accept",
    });
    await relationship.decideProposal(daniel.id, proposal.proposal.id, {
      proposalVersion: 1,
      expectedVersion: 1,
      decision: "accept",
    });
    const caseService = createPrivateCaseService({
      database: connection.database,
      fixtureNamespace,
      now: () => currentTime,
    });
    const created = await caseService.createCase(maya.id, {
      privateTitle: "MAYA_PRIVATE_READINESS_CANARY",
      neutralTopic: "A plan that changed",
      incidentPrompt: "MAYA_PRIVATE_INCIDENT_CANARY",
      desiredOutcome: "MAYA_PRIVATE_OUTCOME_CANARY",
      readiness: "ready_for_structure",
      idempotencyKey: `ready-case-${harnessIndex}`,
    });
    const invitation = createInvitationService({
      database: connection.database,
      fixtureNamespace,
      now: () => currentTime,
    });
    const sent = await invitation.send(maya.id, created.case.id, {
      expectedCaseVersion: 1,
      expiresAt: expiry,
      idempotencyKey: `ready-send-${harnessIndex}`,
    });
    await invitation.decide(daniel.id, sent.invitation.id, {
      invitationVersion: 1,
      decision: "join",
      idempotencyKey: `ready-join-${harnessIndex}`,
    });
    const partnerPreparation = await caseService.updatePreparation(
      daniel.id,
      created.case.id,
      {
        expectedVersion: 1,
        privateTitle: "DANIEL_PRIVATE_READINESS_CANARY",
        incidentPrompt: "DANIEL_PRIVATE_INCIDENT_CANARY",
        desiredOutcome: "DANIEL_PRIVATE_OUTCOME_CANARY",
        readiness: "ready_for_structure",
      },
    );
    const mayaPath = await createReadyPrivatePath(
      fixtureNamespace,
      maya.id,
      created.case.id,
      1,
      `ready-maya-${harnessIndex}`,
    );
    const danielPath = await createReadyPrivatePath(
      fixtureNamespace,
      daniel.id,
      created.case.id,
      partnerPreparation.case.version,
      `ready-daniel-${harnessIndex}`,
    );
    const readiness = createCaseReadinessService({
      database: connection.database,
      fixtureNamespace,
      now: () => currentTime,
    });
    return {
      caseId: created.case.id,
      caseService,
      daniel,
      danielPath,
      fixtureNamespace,
      maya,
      mayaPath,
      readiness,
    };
  }

  async function createMentionRoomHarness(keyPrefix: string) {
    const harness = await createHarness();
    await harness.readiness.changeReadiness(harness.maya.id, harness.caseId, {
      action: "mark_ready",
      expectedReadinessVersion: 0,
      expectedPreparationVersion: 1,
      idempotencyKey: `${keyPrefix}-ready-maya`,
    });
    await harness.readiness.changeReadiness(harness.daniel.id, harness.caseId, {
      action: "mark_ready",
      expectedReadinessVersion: 0,
      expectedPreparationVersion: 2,
      idempotencyKey: `${keyPrefix}-ready-daniel`,
    });
    const handoff = (
      await harness.readiness.getReadiness(harness.maya.id, harness.caseId)
    ).handoff;
    if (!handoff) throw new Error("Expected exact room handoff.");
    const room = createRoomService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      cursorSecret: "room-test-cursor-secret-with-sufficient-entropy",
      now: () => currentTime,
    });
    const activated = await room.activate(harness.maya.id, harness.caseId, {
      expectedSelfReadinessVersion: 1,
      idempotencyKey: `${keyPrefix}-activate`,
    });
    const pending = await room.proposeCharter(harness.maya.id, harness.caseId, {
      mode: "mention",
      triggerIds: [],
      expectedRoomVersion: activated.room.roomVersion,
      expectedEffectiveCharterVersion: 1,
      expectedPendingCharterVersion: null,
      idempotencyKey: `${keyPrefix}-mention`,
    });
    const approved = await room.decideCharter(
      harness.daniel.id,
      harness.caseId,
      2,
      {
        decision: "approve",
        expectedRoomVersion: pending.room.roomVersion,
        expectedEffectiveCharterVersion: 1,
        expectedPendingCharterVersion: 2,
        idempotencyKey: `${keyPrefix}-approve`,
      },
    );
    return { ...harness, room, approved };
  }

  async function createDirectMentionHarness(keyPrefix: string) {
    const harness = await createMentionRoomHarness(keyPrefix);
    const sharedFrame = createSharedFrameService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      now: () => currentTime,
    });
    const generated = await sharedFrame.generate(
      harness.maya.id,
      harness.caseId,
      {
        expectedRoomVersion: harness.approved.room.roomVersion,
        expectedCharterVersion: 2,
        idempotencyKey: `${keyPrefix}-frame`,
      },
    );
    return { ...harness, generated };
  }

  async function createGuideHarness(keyPrefix: string) {
    const harness = await createDirectMentionHarness(keyPrefix);
    const pending = await harness.room.proposeCharter(
      harness.maya.id,
      harness.caseId,
      {
        mode: "guide",
        triggerIds: ["clarify_fact_perspective_boundary"],
        expectedRoomVersion: harness.generated.result.roomVersion,
        expectedEffectiveCharterVersion: 2,
        expectedPendingCharterVersion: null,
        idempotencyKey: `${keyPrefix}-guide`,
      },
    );
    const guide = await harness.room.decideCharter(
      harness.daniel.id,
      harness.caseId,
      3,
      {
        decision: "approve",
        expectedRoomVersion: pending.room.roomVersion,
        expectedEffectiveCharterVersion: 2,
        expectedPendingCharterVersion: 3,
        idempotencyKey: `${keyPrefix}-guide-approve`,
      },
    );
    return { ...harness, guide };
  }

  async function prepareSelectedGuideInvocation(
    harness: Awaited<ReturnType<typeof createGuideHarness>>,
    actorUserId: string,
    selectedMessageId: string,
    selectedMessageVersion: number,
    expectedRoomVersion: number,
    keyPrefix: string,
  ) {
    const directMentionMessageId = randomUUID();
    const prepared = await harness.room.sendMessage(
      actorUserId,
      harness.caseId,
      {
        text: "@Emorapy, help us clarify this selected message.",
        clientMessageId: directMentionMessageId,
        expectedRoomVersion,
        facilitatorRequested: true,
        requestKind: "selected_message_clarification",
        replyTo: {
          messageId: selectedMessageId,
          messageVersion: selectedMessageVersion,
        },
        idempotencyKey: `${keyPrefix}-invocation`,
      },
    );
    return { directMentionMessageId, prepared };
  }

  it("[EMO-ACTIVE-037][UX-003B] separates Room permission from exact Shared execution readiness in both roles", async () => {
    const mention = await createMentionRoomHarness("ux003b-direct");
    const unavailableRoom = createRoomService({
      database: connection.database,
      fixtureNamespace: mention.fixtureNamespace,
      cursorSecret: "room-test-cursor-secret-with-sufficient-entropy",
      now: () => currentTime,
      sharedModelExecutionReadiness: async () => ({
        ready: false,
        reason: "provider_handoff_disabled",
      }),
    });
    const [mayaUnavailable, danielUnavailable] = await Promise.all([
      unavailableRoom.getRoom(mention.maya.id, mention.caseId),
      unavailableRoom.getRoom(mention.daniel.id, mention.caseId),
    ]);

    for (const room of [mayaUnavailable, danielUnavailable]) {
      expect(room.availableActions).toContain("request_direct_mention");
      expect(room.aiOperations.directConversation).toEqual({
        state: "not_available",
        reason: "execution_path_unavailable",
      });
    }

    const [mayaAvailable, danielAvailable] = await Promise.all([
      mention.room.getRoom(mention.maya.id, mention.caseId),
      mention.room.getRoom(mention.daniel.id, mention.caseId),
    ]);
    expect(mayaAvailable.aiOperations.directConversation).toEqual({
      state: "available",
      reason: null,
    });
    expect(danielAvailable.aiOperations.directConversation).toEqual(
      mayaAvailable.aiOperations.directConversation,
    );

    const reduced = await mention.room.proposeCharter(
      mention.maya.id,
      mention.caseId,
      {
        mode: "listen",
        triggerIds: [],
        expectedRoomVersion: mayaAvailable.roomVersion,
        expectedEffectiveCharterVersion: mayaAvailable.charter.version,
        expectedPendingCharterVersion: null,
        idempotencyKey: "ux003b-direct-listen-reduction",
      },
    );
    expect(reduced.room.aiOperations.directConversation).toEqual({
      state: "not_authorized",
      reason: "room_rules",
    });

    const guide = await createGuideHarness("ux003b-guide");
    const selectedMessageId = randomUUID();
    await guide.room.sendMessage(guide.maya.id, guide.caseId, {
      text: "I think the changed plan means you did not care.",
      clientMessageId: selectedMessageId,
      expectedRoomVersion: guide.guide.room.roomVersion,
      idempotencyKey: "ux003b-guide-source",
    });
    const unavailableGuideRoom = createRoomService({
      database: connection.database,
      fixtureNamespace: guide.fixtureNamespace,
      cursorSecret: "room-test-cursor-secret-with-sufficient-entropy",
      now: () => currentTime,
      sharedModelExecutionReadiness: async () => ({
        ready: false,
        reason: "provider_handoff_disabled",
      }),
    });
    const selectedUnavailable = (
      await unavailableGuideRoom.getRoom(guide.daniel.id, guide.caseId)
    ).messages.find((message) => message.id === selectedMessageId);
    expect(selectedUnavailable).toMatchObject({
      authorType: "human",
      selectedMessageClarification: {
        state: "not_available",
        reason: "execution_path_unavailable",
      },
    });

    const selectedAvailable = (
      await guide.room.getRoom(guide.daniel.id, guide.caseId)
    ).messages.find((message) => message.id === selectedMessageId);
    expect(selectedAvailable).toMatchObject({
      authorType: "human",
      selectedMessageClarification: { state: "available", reason: null },
    });
  });

  it("[UX-003C2] denies stale structured intent before commit and atomically prepares one admitted direct operation", async () => {
    const harness = await createMentionRoomHarness("ux003c2-atomic");
    const unavailableRoom = createRoomService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      cursorSecret: "room-test-cursor-secret-with-sufficient-entropy",
      now: () => currentTime,
      sharedModelExecutionReadiness: async () => ({
        ready: false,
        reason: "provider_handoff_disabled",
      }),
    });
    const deniedMessageId = randomUUID();

    await expect(
      unavailableRoom.sendMessage(harness.maya.id, harness.caseId, {
        text: "@Emorapy help us name the difference.",
        clientMessageId: deniedMessageId,
        expectedRoomVersion: harness.approved.room.roomVersion,
        facilitatorRequested: true,
        idempotencyKey: "ux003c2-denied-before-commit",
      }),
    ).rejects.toMatchObject({
      code: "model_unavailable",
      currentState: "shared_ai_not_available",
    });
    expect(
      await connection.database
        .select({ id: roomMessages.id })
        .from(roomMessages)
        .where(eq(roomMessages.id, deniedMessageId)),
    ).toEqual([]);
    expect(
      await connection.database
        .select({ id: aiInterventions.id })
        .from(aiInterventions)
        .where(eq(aiInterventions.directMentionMessageId, deniedMessageId)),
    ).toEqual([]);

    const admittedMessageId = randomUUID();
    const admitted = await harness.room.sendMessage(
      harness.daniel.id,
      harness.caseId,
      {
        text: "@Emorapy help us name the difference.",
        clientMessageId: admittedMessageId,
        expectedRoomVersion: harness.approved.room.roomVersion,
        facilitatorRequested: true,
        idempotencyKey: "ux003c2-admitted-atomic-prepare",
      },
    );
    expect(
      admitted.room.messages.find(
        (message) => message.id === admittedMessageId,
      ),
    ).toMatchObject({
      authorType: "human",
      facilitatorRequested: true,
      text: "@Emorapy help us name the difference.",
    });
    expect(
      await connection.database
        .select({
          id: aiInterventions.id,
          status: aiInterventions.status,
          taskId: aiInterventions.taskId,
          directMentionMessageId: aiInterventions.directMentionMessageId,
        })
        .from(aiInterventions)
        .where(eq(aiInterventions.directMentionMessageId, admittedMessageId)),
    ).toEqual([
      expect.objectContaining({
        status: "pending",
        taskId: "AI-SHR-CONVERSE-001",
        directMentionMessageId: admittedMessageId,
      }),
    ]);
  });

  it("[EMO-READY-001][FR-CASE-008][NFR-PRIV-001] derives room_ready only from both exact current private paths", async () => {
    const { caseId, daniel, maya, readiness } = await createHarness();

    const mayaReady = await readiness.changeReadiness(maya.id, caseId, {
      action: "mark_ready",
      expectedReadinessVersion: 0,
      expectedPreparationVersion: 1,
      idempotencyKey: "ready-mark-maya-001",
    });
    expect(mayaReady.readiness).toMatchObject({
      caseState: "partner_preparing",
      self: { state: "ready", readinessVersion: 1, blockers: [] },
      partnerState: "not_ready",
      handoff: null,
    });

    const danielReady = await readiness.changeReadiness(daniel.id, caseId, {
      action: "mark_ready",
      expectedReadinessVersion: 0,
      expectedPreparationVersion: 2,
      idempotencyKey: "ready-mark-daniel-001",
    });
    expect(danielReady.readiness).toMatchObject({
      caseState: "room_ready",
      self: { state: "ready", readinessVersion: 1, blockers: [] },
      partnerState: "ready",
      handoff: {
        state: "room_ready",
        roomAvailable: true,
      },
    });
    const mayaView = await readiness.getReadiness(maya.id, caseId);
    expect(mayaView).toMatchObject({
      caseState: "room_ready",
      self: { state: "ready" },
      partnerState: "ready",
    });
    expect(JSON.stringify(mayaView)).not.toMatch(
      /DANIEL_PRIVATE|capsuleId|capsuleCount|readyAt|rejected|model/i,
    );
    const [stableCase] = await connection.database
      .select({ status: repairCases.status })
      .from(repairCases)
      .where(eq(repairCases.id, caseId));
    expect(stableCase?.status).toBe("room_ready");
    await expect(
      connection.database
        .select({ nextActionCode: caseParticipants.nextActionCode })
        .from(caseParticipants)
        .where(eq(caseParticipants.caseId, caseId)),
    ).resolves.toEqual([
      { nextActionCode: "enter_when_available" },
      { nextActionCode: "enter_when_available" },
    ]);
  });

  it("[EMO-ACTIVE-002] prevents readiness from committing after a waiting pause", async () => {
    const { caseId, fixtureNamespace, maya, readiness } = await createHarness();
    const relationshipId = await relationshipIdForCase(
      connection,
      fixtureNamespace,
      caseId,
    );
    const barrier = await holdPausedRelationshipTransition(
      connection,
      fixtureNamespace,
      relationshipId,
    );
    let released = false;
    try {
      const pending = readiness
        .changeReadiness(maya.id, caseId, {
          action: "mark_ready",
          expectedReadinessVersion: 0,
          expectedPreparationVersion: 1,
          idempotencyKey: "serialized-readiness-change",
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
          .from(caseParticipantReadinessVersions)
          .where(
            and(
              eq(caseParticipantReadinessVersions.caseId, caseId),
              eq(caseParticipantReadinessVersions.ownerUserId, maya.id),
            ),
          ),
      ).toHaveLength(0);
    } finally {
      if (!released) await barrier.rollback();
    }
  });

  it("[EMO-READY-002][FR-CON-005] invalidates stale readiness and grants no shared visibility", async () => {
    const { caseId, caseService, daniel, maya, readiness } =
      await createHarness();
    await readiness.changeReadiness(maya.id, caseId, {
      action: "mark_ready",
      expectedReadinessVersion: 0,
      expectedPreparationVersion: 1,
      idempotencyKey: "ready-stale-maya-002",
    });
    await readiness.changeReadiness(daniel.id, caseId, {
      action: "mark_ready",
      expectedReadinessVersion: 0,
      expectedPreparationVersion: 2,
      idempotencyKey: "ready-stale-daniel-002",
    });

    await caseService.updatePreparation(maya.id, caseId, {
      expectedVersion: 1,
      incidentPrompt: "MAYA_PRIVATE_CHANGED_CANARY",
    });
    const danielView = await readiness.getReadiness(daniel.id, caseId);
    expect(danielView).toMatchObject({
      caseState: "partner_preparing",
      self: { state: "ready" },
      partnerState: "not_ready",
      handoff: null,
    });
    expect(JSON.stringify(danielView)).not.toMatch(
      /MAYA_PRIVATE|capsuleId|capsuleCount|readyAt|rejected|model/i,
    );
    await expect(
      connection.database
        .select({ nextActionCode: caseParticipants.nextActionCode })
        .from(caseParticipants)
        .where(
          and(
            eq(caseParticipants.caseId, caseId),
            eq(caseParticipants.userId, daniel.id),
          ),
        ),
    ).resolves.toEqual([{ nextActionCode: "wait_for_partner" }]);
  });

  it("[EMO-READY-004][FR-CON-004..005] invalidates exact capsule or source changes", async () => {
    const first = await createHarness();
    await first.readiness.changeReadiness(first.maya.id, first.caseId, {
      action: "mark_ready",
      expectedReadinessVersion: 0,
      expectedPreparationVersion: 1,
      idempotencyKey: "ready-capsule-maya-004",
    });
    await first.readiness.changeReadiness(first.daniel.id, first.caseId, {
      action: "mark_ready",
      expectedReadinessVersion: 0,
      expectedPreparationVersion: 2,
      idempotencyKey: "ready-capsule-daniel-004",
    });
    await first.mayaPath.capsule.edit(
      first.maya.id,
      first.caseId,
      first.mayaPath.exactCapsule.id,
      {
        expectedVersion: 1,
        exactText: "The agreed dinner did not happen at the planned time.",
        claimType: "observation",
        idempotencyKey: "ready-capsule-edit-004",
      },
    );
    await expect(
      first.readiness.getReadiness(first.daniel.id, first.caseId),
    ).resolves.toMatchObject({
      caseState: "partner_preparing",
      self: { state: "ready" },
      partnerState: "not_ready",
    });

    const second = await createHarness();
    await second.readiness.changeReadiness(second.maya.id, second.caseId, {
      action: "mark_ready",
      expectedReadinessVersion: 0,
      expectedPreparationVersion: 1,
      idempotencyKey: "ready-source-maya-004",
    });
    await second.readiness.changeReadiness(second.daniel.id, second.caseId, {
      action: "mark_ready",
      expectedReadinessVersion: 0,
      expectedPreparationVersion: 2,
      idempotencyKey: "ready-source-daniel-004",
    });
    await second.mayaPath.structure.decideItem(
      second.maya.id,
      second.caseId,
      second.mayaPath.exactCapsule.sourceItemIds?.[0] ?? "",
      {
        action: "reject",
        expectedVersion: 2,
        idempotencyKey: "ready-source-reject-004",
      },
    );
    await expect(
      second.readiness.getReadiness(second.daniel.id, second.caseId),
    ).resolves.toMatchObject({
      caseState: "partner_preparing",
      self: { state: "ready" },
      partnerState: "not_ready",
    });
  });

  it("[EMO-READY-005] appends exact manifests, replays safely, and returns explicitly", async () => {
    const { caseId, maya, readiness } = await createHarness();
    const input = {
      action: "mark_ready" as const,
      expectedReadinessVersion: 0,
      expectedPreparationVersion: 1,
      idempotencyKey: "ready-replay-mark-005",
    };
    const created = await readiness.changeReadiness(maya.id, caseId, input);
    const replayed = await readiness.changeReadiness(maya.id, caseId, input);
    expect(created.receipt.idempotencyStatus).toBe("created");
    expect(replayed.receipt.idempotencyStatus).toBe("replayed");
    expect(replayed.receipt.operationId).toBe(created.receipt.operationId);
    expect(
      await connection.database
        .select()
        .from(caseParticipantReadinessVersions)
        .where(eq(caseParticipantReadinessVersions.caseId, caseId)),
    ).toHaveLength(1);
    expect(
      await connection.database
        .select()
        .from(caseParticipantReadinessCapsules)
        .where(eq(caseParticipantReadinessCapsules.caseId, caseId)),
    ).toHaveLength(1);

    const returned = await readiness.changeReadiness(maya.id, caseId, {
      action: "return_to_preparation",
      expectedReadinessVersion: 1,
      idempotencyKey: "ready-return-005",
    });
    expect(returned.readiness).toMatchObject({
      caseState: "partner_preparing",
      self: { state: "not_ready", readinessVersion: 2 },
      partnerState: "not_ready",
      handoff: null,
    });
    expect(
      await connection.database
        .select({ action: caseParticipantReadinessVersions.action })
        .from(caseParticipantReadinessVersions)
        .where(eq(caseParticipantReadinessVersions.caseId, caseId)),
    ).toEqual([{ action: "mark_ready" }, { action: "return_to_preparation" }]);
  });

  it("[EMO-READY-006] serializes simultaneous principals into one derived room handoff", async () => {
    const { caseId, daniel, maya, readiness } = await createHarness();
    const [mayaResult, danielResult] = await Promise.all([
      readiness.changeReadiness(maya.id, caseId, {
        action: "mark_ready",
        expectedReadinessVersion: 0,
        expectedPreparationVersion: 1,
        idempotencyKey: "ready-concurrent-maya-006",
      }),
      readiness.changeReadiness(daniel.id, caseId, {
        action: "mark_ready",
        expectedReadinessVersion: 0,
        expectedPreparationVersion: 2,
        idempotencyKey: "ready-concurrent-daniel-006",
      }),
    ]);
    expect(
      [mayaResult, danielResult].some(
        (result) => result.readiness.caseState === "room_ready",
      ),
    ).toBe(true);
    await expect(
      readiness.getReadiness(maya.id, caseId),
    ).resolves.toMatchObject({
      caseState: "room_ready",
      self: { state: "ready" },
      partnerState: "ready",
    });
  });

  it("[EMO-READY-008] removes readiness authority when the relationship is no longer linked", async () => {
    const { caseId, daniel, maya, readiness } = await createHarness();
    await readiness.changeReadiness(maya.id, caseId, {
      action: "mark_ready",
      expectedReadinessVersion: 0,
      expectedPreparationVersion: 1,
      idempotencyKey: "ready-authority-maya-008",
    });
    await readiness.changeReadiness(daniel.id, caseId, {
      action: "mark_ready",
      expectedReadinessVersion: 0,
      expectedPreparationVersion: 2,
      idempotencyKey: "ready-authority-daniel-008",
    });
    const [repairCase] = await connection.database
      .select({ relationshipId: repairCases.relationshipId })
      .from(repairCases)
      .where(eq(repairCases.id, caseId));
    if (!repairCase) throw new Error("Expected a repair case.");
    await connection.database
      .update(relationships)
      .set({ status: "paused", pausedAt: currentTime })
      .where(eq(relationships.id, repairCase.relationshipId));

    await expect(readiness.getReadiness(maya.id, caseId)).rejects.toMatchObject(
      {
        code: "relationship_paused",
      } satisfies Partial<ApplicationError>,
    );
    await expect(
      readiness.changeReadiness(maya.id, caseId, {
        action: "return_to_preparation",
        expectedReadinessVersion: 1,
        idempotencyKey: "ready-paused-mutation-008",
      }),
    ).rejects.toMatchObject({
      code: "relationship_paused",
    } satisfies Partial<ApplicationError>);
    await expect(
      connection.database
        .select({ status: repairCases.status })
        .from(repairCases)
        .where(eq(repairCases.id, caseId)),
    ).resolves.toEqual([{ status: "room_ready" }]);
  });

  it("[EMO-READY-009][FR-CON-005] withdraws room readiness with exact source consent", async () => {
    const { caseId, daniel, maya, mayaPath, readiness } = await createHarness();
    await readiness.changeReadiness(maya.id, caseId, {
      action: "mark_ready",
      expectedReadinessVersion: 0,
      expectedPreparationVersion: 1,
      idempotencyKey: "ready-withdraw-maya-009",
    });
    await readiness.changeReadiness(daniel.id, caseId, {
      action: "mark_ready",
      expectedReadinessVersion: 0,
      expectedPreparationVersion: 2,
      idempotencyKey: "ready-withdraw-daniel-009",
    });
    await mayaPath.capsule.decide(maya.id, caseId, mayaPath.exactCapsule.id, {
      expectedVersion: mayaPath.exactCapsule.version,
      action: "withdraw",
      idempotencyKey: "ready-withdraw-capsule-009",
    });

    await expect(
      readiness.getReadiness(daniel.id, caseId),
    ).resolves.toMatchObject({
      caseState: "partner_preparing",
      self: { state: "ready" },
      partnerState: "not_ready",
      handoff: null,
    });
  });

  it("[EMO-READY-011] denies an old case participant after relationship principal replacement", async () => {
    const { caseId, daniel, fixtureNamespace, maya, readiness } =
      await createHarness();
    const [repairCase] = await connection.database
      .select({ relationshipId: repairCases.relationshipId })
      .from(repairCases)
      .where(eq(repairCases.id, caseId));
    if (!repairCase) throw new Error("Expected a repair case.");
    const replacementUserId = randomUUID();
    await connection.database.transaction(async (transaction) => {
      await transaction.insert(users).values({
        id: replacementUserId,
        fixtureKey: "replacement",
        displayName: "Replacement",
        avatarKey: "replacement",
        status: "active",
        createdAt: currentTime,
        updatedAt: currentTime,
        version: 1,
        fixtureNamespace,
      });
      await transaction
        .update(relationshipParticipants)
        .set({ accessEndedAt: currentTime, version: 2 })
        .where(
          and(
            eq(
              relationshipParticipants.relationshipId,
              repairCase.relationshipId,
            ),
            eq(relationshipParticipants.userId, daniel.id),
          ),
        );
      await transaction.insert(relationshipParticipants).values({
        relationshipId: repairCase.relationshipId,
        userId: replacementUserId,
        joinedAt: currentTime,
        accessEndedAt: null,
        version: 1,
        fixtureNamespace,
      });
    });

    await expect(readiness.getReadiness(maya.id, caseId)).rejects.toMatchObject(
      {
        code: "relationship_unlinked",
      } satisfies Partial<ApplicationError>,
    );
    await expect(
      readiness.changeReadiness(maya.id, caseId, {
        action: "mark_ready",
        expectedReadinessVersion: 0,
        expectedPreparationVersion: 1,
        idempotencyKey: "ready-replacement-mutation-011",
      }),
    ).rejects.toMatchObject({
      code: "relationship_unlinked",
    } satisfies Partial<ApplicationError>);
  });

  it("[EMO-READY-012] denies readiness while either case participant is paused", async () => {
    const { caseId, daniel, maya, readiness } = await createHarness();
    await connection.database
      .update(caseParticipants)
      .set({ status: "paused", pausedAt: currentTime, version: 3 })
      .where(
        and(
          eq(caseParticipants.caseId, caseId),
          eq(caseParticipants.userId, daniel.id),
        ),
      );

    await expect(readiness.getReadiness(maya.id, caseId)).rejects.toMatchObject(
      {
        code: "invalid_transition",
      } satisfies Partial<ApplicationError>,
    );
    await expect(
      readiness.changeReadiness(maya.id, caseId, {
        action: "mark_ready",
        expectedReadinessVersion: 0,
        expectedPreparationVersion: 1,
        idempotencyKey: "ready-paused-participant-012",
      }),
    ).rejects.toMatchObject({
      code: "invalid_transition",
    } satisfies Partial<ApplicationError>);
  });

  it("[EMO-READY-010] persists server-only invalidation even when the eligible manifest is unchanged", async () => {
    const { caseId, daniel, maya, mayaPath, readiness } = await createHarness();
    await readiness.changeReadiness(maya.id, caseId, {
      action: "mark_ready",
      expectedReadinessVersion: 0,
      expectedPreparationVersion: 1,
      idempotencyKey: "ready-invalidate-maya-010",
    });
    await readiness.changeReadiness(daniel.id, caseId, {
      action: "mark_ready",
      expectedReadinessVersion: 0,
      expectedPreparationVersion: 2,
      idempotencyKey: "ready-invalidate-daniel-010",
    });
    const sourceItemId = mayaPath.exactCapsule.sourceItemIds[0];
    if (!sourceItemId) throw new Error("Expected an exact source item.");
    const proposed = await mayaPath.capsule.createHuman(maya.id, caseId, {
      expectedCaseVersion: 1,
      sourceItemIds: [sourceItemId],
      exactText: "This separate proposed capsule remains unapproved.",
      claimType: "perspective",
      idempotencyKey: "ready-proposed-capsule-010",
    });
    await expect(
      readiness.getReadiness(maya.id, caseId),
    ).resolves.toMatchObject({
      caseState: "room_ready",
      self: { state: "ready", readinessVersion: 1 },
    });
    const proposedCapsule = proposed.review.capsules.find(
      (capsule) =>
        capsule.exactText ===
        "This separate proposed capsule remains unapproved.",
    );
    if (!proposedCapsule) throw new Error("Expected the proposed capsule.");
    await mayaPath.capsule.decide(maya.id, caseId, proposedCapsule.id, {
      expectedVersion: proposedCapsule.version,
      action: "reject",
      idempotencyKey: "ready-reject-proposed-010",
    });

    await expect(
      readiness.getReadiness(maya.id, caseId),
    ).resolves.toMatchObject({
      caseState: "partner_preparing",
      self: { state: "not_ready", readinessVersion: 2 },
      partnerState: "ready",
    });
    expect(
      await connection.database
        .select({ action: caseParticipantReadinessVersions.action })
        .from(caseParticipantReadinessVersions)
        .where(
          and(
            eq(caseParticipantReadinessVersions.caseId, caseId),
            eq(caseParticipantReadinessVersions.ownerUserId, maya.id),
          ),
        ),
    ).toEqual([{ action: "mark_ready" }, { action: "invalidate" }]);
  });

  it("[EMO-READY-013][NFR-PRIV-001] exposes no cross-principal transition identity across role-swapped ready cycles", async () => {
    const { caseId, daniel, maya, mayaPath, readiness } = await createHarness();
    await readiness.changeReadiness(maya.id, caseId, {
      action: "mark_ready",
      expectedReadinessVersion: 0,
      expectedPreparationVersion: 1,
      idempotencyKey: "ready-private-maya-013",
    });
    await readiness.changeReadiness(daniel.id, caseId, {
      action: "mark_ready",
      expectedReadinessVersion: 0,
      expectedPreparationVersion: 2,
      idempotencyKey: "ready-private-daniel-013",
    });
    const mayaInitial = await readiness.getReadiness(maya.id, caseId);
    const danielInitial = await readiness.getReadiness(daniel.id, caseId);
    expect(Object.keys(mayaInitial.handoff ?? {}).sort()).toEqual([
      "message",
      "roomAvailable",
      "state",
    ]);
    expect(Object.keys(danielInitial.handoff ?? {}).sort()).toEqual([
      "message",
      "roomAvailable",
      "state",
    ]);

    await mayaPath.capsule.edit(maya.id, caseId, mayaPath.exactCapsule.id, {
      expectedVersion: 1,
      exactText: "The dinner plan changed after we had agreed on a time.",
      claimType: "observation",
      idempotencyKey: "ready-private-edit-maya-013",
    });
    await expect(
      readiness.getReadiness(daniel.id, caseId),
    ).resolves.toMatchObject({ partnerState: "not_ready", handoff: null });
    await mayaPath.capsule.decide(maya.id, caseId, mayaPath.exactCapsule.id, {
      expectedVersion: 2,
      action: "approve",
      idempotencyKey: "ready-private-approve-maya-013",
    });
    await readiness.changeReadiness(maya.id, caseId, {
      action: "mark_ready",
      expectedReadinessVersion: 2,
      expectedPreparationVersion: 1,
      idempotencyKey: "ready-private-reapprove-maya-013",
    });
    const danielAfterEdit = await readiness.getReadiness(daniel.id, caseId);
    expect(danielAfterEdit.handoff).toEqual(danielInitial.handoff);

    await readiness.changeReadiness(daniel.id, caseId, {
      action: "return_to_preparation",
      expectedReadinessVersion: 1,
      idempotencyKey: "ready-private-return-daniel-013",
    });
    await expect(
      readiness.getReadiness(maya.id, caseId),
    ).resolves.toMatchObject({
      partnerState: "not_ready",
      handoff: null,
    });
    await readiness.changeReadiness(daniel.id, caseId, {
      action: "mark_ready",
      expectedReadinessVersion: 2,
      expectedPreparationVersion: 2,
      idempotencyKey: "ready-private-renew-daniel-013",
    });
    const mayaRenewed = await readiness.getReadiness(maya.id, caseId);
    expect(mayaRenewed.handoff).toEqual(mayaInitial.handoff);

    await readiness.changeReadiness(maya.id, caseId, {
      action: "return_to_preparation",
      expectedReadinessVersion: 3,
      idempotencyKey: "ready-private-return-maya-013",
    });
    await expect(
      readiness.getReadiness(daniel.id, caseId),
    ).resolves.toMatchObject({ partnerState: "not_ready", handoff: null });
    await readiness.changeReadiness(maya.id, caseId, {
      action: "mark_ready",
      expectedReadinessVersion: 4,
      expectedPreparationVersion: 1,
      idempotencyKey: "ready-private-renew-maya-013",
    });
    const danielRenewed = await readiness.getReadiness(daniel.id, caseId);
    expect(danielRenewed.handoff).toEqual(danielInitial.handoff);
    expect(JSON.stringify([mayaRenewed, danielRenewed])).not.toMatch(
      /partnerReadinessVersion|caseVersion/,
    );
  });

  it("[EMO-READY-003][NFR-PRIV-001] rejects caller-supplied readiness and partner-private payload", async () => {
    expect(
      caseReadinessCommandSchema.safeParse({
        action: "mark_ready",
        expectedReadinessVersion: 0,
        expectedPreparationVersion: 1,
        ready: true,
        partnerCapsuleId: randomUUID(),
        sharedCapsuleText: "PARTNER_PRIVATE_PAYLOAD_CANARY",
      }).success,
    ).toBe(false);
    const { caseId, maya, readiness } = await createHarness();
    await expect(
      readiness.changeReadiness(maya.id, caseId, {
        action: "mark_ready",
        expectedReadinessVersion: 0,
        expectedPreparationVersion: 1,
        idempotencyKey: "ready-injection-003",
        ready: true,
      } as never),
    ).rejects.toMatchObject({
      code: "invalid_request",
    } satisfies Partial<ApplicationError>);
  });

  it("[EMO-ROOM-CHAT-001][EMO-ROOM-LEDGER-001..003][005] activates one default Listen room with equal inspect-only authority", async () => {
    const { caseId, daniel, fixtureNamespace, maya, readiness } =
      await createHarness();
    await readiness.changeReadiness(maya.id, caseId, {
      action: "mark_ready",
      expectedReadinessVersion: 0,
      expectedPreparationVersion: 1,
      idempotencyKey: "room-ready-maya-001",
    });
    await readiness.changeReadiness(daniel.id, caseId, {
      action: "mark_ready",
      expectedReadinessVersion: 0,
      expectedPreparationVersion: 2,
      idempotencyKey: "room-ready-daniel-001",
    });
    const handoff = (await readiness.getReadiness(maya.id, caseId)).handoff;
    if (!handoff) throw new Error("Expected exact room handoff.");
    const room = createRoomService({
      database: connection.database,
      fixtureNamespace,
      cursorSecret: "room-test-cursor-secret-with-sufficient-entropy",
      now: () => currentTime,
    });
    await expect(room.getRoom(maya.id, caseId)).rejects.toMatchObject({
      code: "not_found",
    } satisfies Partial<ApplicationError>);
    const input = {
      expectedSelfReadinessVersion: 1,
      idempotencyKey: "room-activate-001",
    };
    const [activated, concurrent] = await Promise.all([
      room.activate(maya.id, caseId, input),
      room.activate(daniel.id, caseId, {
        ...input,
        idempotencyKey: "room-activate-concurrent-001",
      }),
    ]);
    expect(activated).toMatchObject({
      room: {
        caseId,
        status: "room_active",
        charter: {
          version: 1,
          mode: "listen",
          ordinaryAiOutputEnabled: false,
        },
        messages: [],
        availableActions: [
          "send_message",
          "propose_charter",
          "propose_perspective_exchange",
        ],
      },
    });
    expect(activated.room.roomVersion).toBe(activated.receipt.resultingVersion);
    expect(concurrent).toMatchObject({
      room: { caseId, status: "room_active" },
    });
    expect(
      [
        activated.receipt.idempotencyStatus,
        concurrent.receipt.idempotencyStatus,
      ].sort(),
    ).toEqual(["created", "replayed"]);
    expect(await room.activate(maya.id, caseId, input)).toMatchObject({
      receipt: { idempotencyStatus: "replayed" },
    });
    const mayaRoom = await room.getRoom(maya.id, caseId);
    const danielRoom = await room.getRoom(daniel.id, caseId);
    expect(danielRoom).toMatchObject({
      caseId,
      roomVersion: activated.room.roomVersion,
      charter: { mode: "listen" },
      trustLedger: {
        aiAuthority: { mode: "listen", ordinaryAiOutputEnabled: false },
        context: {
          status: "not_assembled",
          eligibleSharedSources: [
            { key: "shared_human_conversation" },
            { key: "effective_room_charter" },
          ],
        },
        decisionCore: { status: "not_assembled" },
        consent: { privateSourceStatus: "no_private_source_in_use" },
      },
      availableActions: [
        "send_message",
        "propose_charter",
        "propose_perspective_exchange",
      ],
    });
    expect(mayaRoom.trustLedger).toEqual(danielRoom.trustLedger);
    expect(JSON.stringify(danielRoom.trustLedger)).not.toMatch(
      /MAYA_PRIVATE|DANIEL_PRIVATE|itemCount|messageCount|capsuleId|prompt|safetyState/i,
    );
    expect(
      await connection.database
        .select({
          version: roomCharterVersions.version,
          mode: roomCharterVersions.mode,
        })
        .from(roomCharterVersions)
        .where(eq(roomCharterVersions.caseId, caseId)),
    ).toEqual([{ version: 1, mode: "listen" }]);
  });

  it("[EMO-ROOM-CHARTER-001..005] requires exact bilateral increases and applies unilateral reductions", async () => {
    const { caseId, daniel, fixtureNamespace, maya, readiness } =
      await createHarness();
    await readiness.changeReadiness(maya.id, caseId, {
      action: "mark_ready",
      expectedReadinessVersion: 0,
      expectedPreparationVersion: 1,
      idempotencyKey: "charter-ready-maya-001",
    });
    await readiness.changeReadiness(daniel.id, caseId, {
      action: "mark_ready",
      expectedReadinessVersion: 0,
      expectedPreparationVersion: 2,
      idempotencyKey: "charter-ready-daniel-001",
    });
    const handoff = (await readiness.getReadiness(maya.id, caseId)).handoff;
    if (!handoff) throw new Error("Expected exact room handoff.");
    const room = createRoomService({
      database: connection.database,
      fixtureNamespace,
      cursorSecret: "room-test-cursor-secret-with-sufficient-entropy",
      now: () => currentTime,
    });
    const activated = await room.activate(maya.id, caseId, {
      expectedSelfReadinessVersion: 1,
      idempotencyKey: "charter-activate-001",
    });
    const danielBeforeCharter = await room.getRoom(daniel.id, caseId);

    const mentionPending = await room.proposeCharter(maya.id, caseId, {
      mode: "mention",
      triggerIds: [],
      expectedRoomVersion: activated.room.roomVersion,
      expectedEffectiveCharterVersion: 1,
      expectedPendingCharterVersion: null,
      idempotencyKey: "charter-propose-mention-001",
    });
    expect(mentionPending.room).toMatchObject({
      charter: { version: 1, mode: "listen" },
      pendingCharter: {
        version: 2,
        mode: "mention",
        resolutionKind: "pending_bilateral",
        decisions: [{ participantUserId: maya.id, decision: "approve" }],
      },
      availableActions: [
        "send_message",
        "propose_charter",
        "propose_perspective_exchange",
      ],
    });
    expect(await room.getRoom(daniel.id, caseId)).toMatchObject({
      charter: { version: 1, mode: "listen" },
      pendingCharter: { version: 2, mode: "mention" },
      availableActions: [
        "send_message",
        "propose_charter",
        "decide_charter",
        "propose_perspective_exchange",
      ],
    });
    const eventService = createRoomEventService({
      database: connection.database,
      fixtureNamespace,
      cursorSecret: "room-test-cursor-secret-with-sufficient-entropy",
      now: () => currentTime,
    });
    expect(
      await eventService.readEvents(
        daniel.id,
        caseId,
        danielBeforeCharter.eventCursor,
      ),
    ).toMatchObject({
      kind: "events",
      events: [
        {
          eventType: "room.snapshot_changed",
          caseVersion: mentionPending.room.roomVersion,
          payload: { reason: "charter_changed" },
        },
      ],
    });
    expect(
      await room.proposeCharter(maya.id, caseId, {
        mode: "mention",
        triggerIds: [],
        expectedRoomVersion: activated.room.roomVersion,
        expectedEffectiveCharterVersion: 1,
        expectedPendingCharterVersion: null,
        idempotencyKey: "charter-propose-mention-001",
      }),
    ).toMatchObject({ receipt: { idempotencyStatus: "replayed" } });
    await expect(
      room.proposeCharter(maya.id, caseId, {
        mode: "guide",
        triggerIds: ["clarify_fact_perspective_boundary"],
        expectedRoomVersion: activated.room.roomVersion,
        expectedEffectiveCharterVersion: 1,
        expectedPendingCharterVersion: null,
        idempotencyKey: "charter-propose-mention-001",
      }),
    ).rejects.toMatchObject({ code: "duplicate_mismatch" });
    await expect(
      room.decideCharter(daniel.id, caseId, 2, {
        decision: "approve",
        expectedRoomVersion: activated.room.roomVersion,
        expectedEffectiveCharterVersion: 1,
        expectedPendingCharterVersion: 2,
        idempotencyKey: "charter-stale-decision-001",
      }),
    ).rejects.toMatchObject({ code: "stale_version" });

    const rejected = await room.decideCharter(daniel.id, caseId, 2, {
      decision: "reject",
      expectedRoomVersion: mentionPending.room.roomVersion,
      expectedEffectiveCharterVersion: 1,
      expectedPendingCharterVersion: 2,
      idempotencyKey: "charter-reject-mention-001",
    });
    expect(rejected.room).toMatchObject({
      charter: { version: 1, mode: "listen" },
      pendingCharter: null,
    });

    const guidePending = await room.proposeCharter(daniel.id, caseId, {
      mode: "guide",
      triggerIds: ["clarify_fact_perspective_boundary"],
      expectedRoomVersion: rejected.room.roomVersion,
      expectedEffectiveCharterVersion: 1,
      expectedPendingCharterVersion: null,
      idempotencyKey: "charter-propose-guide-001",
    });
    expect(
      guidePending.room.pendingCharter?.triggers.map(({ id }) => id),
    ).toEqual(["clarify_fact_perspective_boundary"]);
    const guideEffective = await room.decideCharter(maya.id, caseId, 3, {
      decision: "approve",
      expectedRoomVersion: guidePending.room.roomVersion,
      expectedEffectiveCharterVersion: 1,
      expectedPendingCharterVersion: 3,
      idempotencyKey: "charter-approve-guide-001",
    });
    expect(
      await room.decideCharter(maya.id, caseId, 3, {
        decision: "approve",
        expectedRoomVersion: guidePending.room.roomVersion,
        expectedEffectiveCharterVersion: 1,
        expectedPendingCharterVersion: 3,
        idempotencyKey: "charter-approve-guide-001",
      }),
    ).toMatchObject({ receipt: { idempotencyStatus: "replayed" } });
    expect(guideEffective.room).toMatchObject({
      charter: {
        version: 3,
        mode: "guide",
        resolutionKind: "bilateral_approval",
        ordinaryAiOutputEnabled: false,
      },
      pendingCharter: null,
    });

    const mentionReduced = await room.proposeCharter(daniel.id, caseId, {
      mode: "mention",
      triggerIds: [],
      expectedRoomVersion: guideEffective.room.roomVersion,
      expectedEffectiveCharterVersion: 3,
      expectedPendingCharterVersion: null,
      idempotencyKey: "charter-reduce-mode-001",
    });
    expect(mentionReduced.room).toMatchObject({
      charter: {
        version: 4,
        mode: "mention",
        resolutionKind: "unilateral_reduction",
        ordinaryAiOutputEnabled: false,
      },
      pendingCharter: null,
      messages: [],
    });
    const mayaFinal = await room.getRoom(maya.id, caseId);
    const danielFinal = await room.getRoom(daniel.id, caseId);
    expect(mayaFinal.charter).toEqual(danielFinal.charter);
    expect(mayaFinal.trustLedger).toEqual(danielFinal.trustLedger);
    expect(JSON.stringify(mayaFinal)).not.toMatch(
      /MAYA_PRIVATE|DANIEL_PRIVATE|INCIDENT_CANARY|OUTCOME_CANARY|modelRequest|prompt/i,
    );
    expect(
      await connection.database
        .select({ decision: roomCharterDecisions.decision })
        .from(roomCharterDecisions)
        .where(eq(roomCharterDecisions.caseId, caseId)),
    ).toHaveLength(5);
    expect(
      await connection.database
        .select({ eventType: roomDomainEvents.eventType })
        .from(roomDomainEvents)
        .where(eq(roomDomainEvents.caseId, caseId)),
    ).toEqual([
      { eventType: "room_charter.changed" },
      { eventType: "room_charter.changed" },
      { eventType: "room_charter.changed" },
      { eventType: "room_charter.changed" },
      { eventType: "room_charter.changed" },
    ]);
  });

  it("[EMO-ROOM-CHARTER-002][003][005] serializes concurrent proposals and resets approval on replacement", async () => {
    const { caseId, daniel, fixtureNamespace, maya, readiness } =
      await createHarness();
    await readiness.changeReadiness(maya.id, caseId, {
      action: "mark_ready",
      expectedReadinessVersion: 0,
      expectedPreparationVersion: 1,
      idempotencyKey: "charter-race-ready-maya-001",
    });
    await readiness.changeReadiness(daniel.id, caseId, {
      action: "mark_ready",
      expectedReadinessVersion: 0,
      expectedPreparationVersion: 2,
      idempotencyKey: "charter-race-ready-daniel-001",
    });
    const handoff = (await readiness.getReadiness(maya.id, caseId)).handoff;
    if (!handoff) throw new Error("Expected exact room handoff.");
    const room = createRoomService({
      database: connection.database,
      fixtureNamespace,
      cursorSecret: "room-test-cursor-secret-with-sufficient-entropy",
      now: () => currentTime,
    });
    const activated = await room.activate(maya.id, caseId, {
      expectedSelfReadinessVersion: 1,
      idempotencyKey: "charter-race-activate-001",
    });
    const expected = {
      expectedRoomVersion: activated.room.roomVersion,
      expectedEffectiveCharterVersion: 1,
      expectedPendingCharterVersion: null,
    } as const;
    const attempts = await Promise.allSettled([
      room.proposeCharter(maya.id, caseId, {
        ...expected,
        mode: "mention",
        triggerIds: [],
        idempotencyKey: "charter-race-maya-001",
      }),
      room.proposeCharter(daniel.id, caseId, {
        ...expected,
        mode: "guide",
        triggerIds: ["clarify_fact_perspective_boundary"],
        idempotencyKey: "charter-race-daniel-001",
      }),
    ]);
    const succeeded = attempts.filter(
      (
        attempt,
      ): attempt is PromiseFulfilledResult<
        Awaited<ReturnType<typeof room.proposeCharter>>
      > => attempt.status === "fulfilled",
    );
    const failed = attempts.filter(
      (attempt): attempt is PromiseRejectedResult =>
        attempt.status === "rejected",
    );
    expect(succeeded).toHaveLength(1);
    expect(failed).toHaveLength(1);
    expect(failed[0]?.reason).toMatchObject({ code: "stale_version" });

    const afterRace = await room.getRoom(maya.id, caseId);
    expect(afterRace).toMatchObject({
      roomVersion: activated.room.roomVersion + 1,
      charter: { version: 1, mode: "listen" },
      pendingCharter: { version: 2, decisions: [{ decision: "approve" }] },
    });
    const replacementMode =
      afterRace.pendingCharter?.mode === "mention" ? "guide" : "mention";
    const replacement = await room.proposeCharter(maya.id, caseId, {
      mode: replacementMode,
      triggerIds:
        replacementMode === "guide"
          ? ["clarify_fact_perspective_boundary"]
          : [],
      expectedRoomVersion: afterRace.roomVersion,
      expectedEffectiveCharterVersion: 1,
      expectedPendingCharterVersion: 2,
      idempotencyKey: "charter-replace-pending-001",
    });
    expect(replacement.room).toMatchObject({
      charter: { version: 1, mode: "listen" },
      pendingCharter: {
        version: 3,
        mode: replacementMode,
        decisions: [{ participantUserId: maya.id, decision: "approve" }],
      },
    });
    expect(
      await connection.database
        .select({
          version: roomCharterVersions.version,
          status: roomCharterVersions.status,
          resolutionKind: roomCharterVersions.resolutionKind,
        })
        .from(roomCharterVersions)
        .where(eq(roomCharterVersions.caseId, caseId)),
    ).toEqual(
      expect.arrayContaining([
        { version: 1, status: "effective", resolutionKind: "default" },
        { version: 2, status: "superseded", resolutionKind: "replaced" },
        {
          version: 3,
          status: "pending",
          resolutionKind: "pending_bilateral",
        },
      ]),
    );
  });

  it("[EMO-ROOM-CHAT-004] persists server-authored role-swapped human messages before delivery-safe events", async () => {
    const { caseId, daniel, fixtureNamespace, maya, readiness } =
      await createHarness();
    await readiness.changeReadiness(maya.id, caseId, {
      action: "mark_ready",
      expectedReadinessVersion: 0,
      expectedPreparationVersion: 1,
      idempotencyKey: "room-ready-maya-004",
    });
    await readiness.changeReadiness(daniel.id, caseId, {
      action: "mark_ready",
      expectedReadinessVersion: 0,
      expectedPreparationVersion: 2,
      idempotencyKey: "room-ready-daniel-004",
    });
    const handoff = (await readiness.getReadiness(maya.id, caseId)).handoff;
    if (!handoff) throw new Error("Expected exact room handoff.");
    const room = createRoomService({
      database: connection.database,
      fixtureNamespace,
      cursorSecret: "room-test-cursor-secret-with-sufficient-entropy",
      now: () => currentTime,
    });
    const activated = await room.activate(maya.id, caseId, {
      expectedSelfReadinessVersion: 1,
      idempotencyKey: "room-activate-004",
    });
    const mayaMessageId = randomUUID();
    const mayaResult = await room.sendMessage(maya.id, caseId, {
      text: "I want to understand your view.",
      clientMessageId: mayaMessageId,
      expectedRoomVersion: activated.room.roomVersion,
      idempotencyKey: "room-message-maya-004",
    });
    const danielResult = await room.sendMessage(daniel.id, caseId, {
      text: "I can explain what I experienced.",
      clientMessageId: randomUUID(),
      expectedRoomVersion: mayaResult.room.roomVersion,
      idempotencyKey: "room-message-daniel-004",
    });
    expect(danielResult.room.messages).toHaveLength(2);
    expect(danielResult.room.messages[0]).toMatchObject({
      authorUserId: maya.id,
      isCurrentUser: false,
      status: "saved",
    });
    expect(danielResult.room.messages[1]).toMatchObject({
      authorUserId: daniel.id,
      isCurrentUser: true,
      status: "saved",
    });
    expect(JSON.stringify(danielResult.room)).not.toMatch(
      /MAYA_PRIVATE|DANIEL_PRIVATE|INCIDENT_CANARY|OUTCOME_CANARY|capsuleId|sourceItemId|modelRequest|prompt/i,
    );
    expect(
      await connection.database
        .select({ authorUserId: roomMessages.authorUserId })
        .from(roomMessages)
        .where(eq(roomMessages.caseId, caseId)),
    ).toEqual([{ authorUserId: maya.id }, { authorUserId: daniel.id }]);
    expect(
      await connection.database
        .select({ eventType: roomDomainEvents.eventType })
        .from(roomDomainEvents)
        .where(eq(roomDomainEvents.caseId, caseId)),
    ).toEqual([
      { eventType: "room_message.saved" },
      { eventType: "room_message.saved" },
    ]);
    expect(
      await room.sendMessage(maya.id, caseId, {
        text: "I want to understand your view.",
        clientMessageId: mayaMessageId,
        expectedRoomVersion: activated.room.roomVersion,
        idempotencyKey: "room-message-maya-004",
      }),
    ).toMatchObject({ receipt: { idempotencyStatus: "replayed" } });
  });

  it("[EMO-ROOM-CHAT-003][005] projects actor-bound events and requires resync for uncertain cursors", async () => {
    const { caseId, daniel, fixtureNamespace, maya, readiness } =
      await createHarness();
    await readiness.changeReadiness(maya.id, caseId, {
      action: "mark_ready",
      expectedReadinessVersion: 0,
      expectedPreparationVersion: 1,
      idempotencyKey: "room-events-ready-maya-003",
    });
    await readiness.changeReadiness(daniel.id, caseId, {
      action: "mark_ready",
      expectedReadinessVersion: 0,
      expectedPreparationVersion: 2,
      idempotencyKey: "room-events-ready-daniel-003",
    });
    const handoff = (await readiness.getReadiness(maya.id, caseId)).handoff;
    if (!handoff) throw new Error("Expected exact room handoff.");
    const cursorSecret = "room-test-cursor-secret-with-sufficient-entropy";
    const room = createRoomService({
      database: connection.database,
      fixtureNamespace,
      cursorSecret,
      now: () => currentTime,
    });
    const activated = await room.activate(maya.id, caseId, {
      expectedSelfReadinessVersion: 1,
      idempotencyKey: "room-events-activate-003",
    });
    const danielBefore = await room.getRoom(daniel.id, caseId);
    await room.sendMessage(maya.id, caseId, {
      text: "This shared message should arrive once.",
      clientMessageId: randomUUID(),
      expectedRoomVersion: activated.room.roomVersion,
      idempotencyKey: "room-events-message-003",
    });
    const events = createRoomEventService({
      database: connection.database,
      fixtureNamespace,
      cursorSecret,
      now: () => currentTime,
    });
    const delivered = await events.readEvents(
      daniel.id,
      caseId,
      danielBefore.eventCursor,
    );
    expect(delivered).toMatchObject({
      kind: "events",
      events: [
        {
          eventType: "room.message_committed",
          caseId,
          caseVersion: activated.room.roomVersion + 1,
          payloadSchemaVersion: 1,
          payload: {
            message: {
              authorUserId: maya.id,
              isCurrentUser: false,
              text: "This shared message should arrive once.",
            },
          },
        },
      ],
    });
    if (delivered.kind !== "events") throw new Error("Expected event page.");
    const replayedDelivery = await events.readEvents(
      daniel.id,
      caseId,
      danielBefore.eventCursor,
    );
    expect(replayedDelivery).toMatchObject({
      kind: "events",
      events: [{ eventId: delivered.events[0]?.eventId }],
    });
    expect(
      await events.readEvents(daniel.id, caseId, delivered.cursor),
    ).toMatchObject({ kind: "events", events: [] });
    await expect(
      events.readEvents(daniel.id, caseId, activated.room.eventCursor),
    ).rejects.toMatchObject({
      code: "forbidden",
    } satisfies Partial<ApplicationError>);

    const missingPosition = encodeRoomEventCursor(cursorSecret, {
      actorUserId: daniel.id,
      roomId: activated.room.roomId,
      streamKind: "room_events",
      eventSequence: activated.room.roomVersion + 1,
      boundaryEventId: randomUUID(),
      issuedAt: currentTime.toISOString(),
    });
    expect(
      await events.readEvents(daniel.id, caseId, missingPosition),
    ).toMatchObject({
      kind: "resync",
      event: {
        eventType: "stream.resync_required",
        payload: { reason: "cursor_gap" },
      },
    });

    const futurePosition = encodeRoomEventCursor(cursorSecret, {
      actorUserId: daniel.id,
      roomId: activated.room.roomId,
      streamKind: "room_events",
      eventSequence: activated.room.roomVersion + 2,
      boundaryEventId: randomUUID(),
      issuedAt: currentTime.toISOString(),
    });
    expect(
      await events.readEvents(daniel.id, caseId, futurePosition),
    ).toMatchObject({
      kind: "resync",
      event: { payload: { reason: "cursor_gap" } },
    });

    const expiredEvents = createRoomEventService({
      database: connection.database,
      fixtureNamespace,
      cursorSecret,
      now: () => new Date(currentTime.getTime() + 9 * 60 * 60 * 1_000),
    });
    expect(
      await expiredEvents.readEvents(
        daniel.id,
        caseId,
        danielBefore.eventCursor,
      ),
    ).toMatchObject({
      kind: "resync",
      event: { payload: { reason: "cursor_gap" } },
    });
    expect(JSON.stringify(delivered)).not.toMatch(
      /MAYA_PRIVATE|DANIEL_PRIVATE|capsule|incident|desiredOutcome|model/i,
    );
    const [repairCase] = await connection.database
      .select({ relationshipId: repairCases.relationshipId })
      .from(repairCases)
      .where(eq(repairCases.id, caseId));
    if (!repairCase) throw new Error("Expected an active repair case.");
    await connection.database
      .update(relationships)
      .set({ status: "paused", pausedAt: currentTime })
      .where(eq(relationships.id, repairCase.relationshipId));
    await expect(
      events.readEvents(daniel.id, caseId, delivered.cursor),
    ).rejects.toMatchObject({
      code: "relationship_paused",
    } satisfies Partial<ApplicationError>);
  });

  it("[EMO-ROOM-CHAT-005] denies forged principals, stale self authority, and a current readiness reversal", async () => {
    const first = await createHarness();
    await first.readiness.changeReadiness(first.maya.id, first.caseId, {
      action: "mark_ready",
      expectedReadinessVersion: 0,
      expectedPreparationVersion: 1,
      idempotencyKey: "room-ready-maya-005",
    });
    await first.readiness.changeReadiness(first.daniel.id, first.caseId, {
      action: "mark_ready",
      expectedReadinessVersion: 0,
      expectedPreparationVersion: 2,
      idempotencyKey: "room-ready-daniel-005",
    });
    const handoff = (
      await first.readiness.getReadiness(first.maya.id, first.caseId)
    ).handoff;
    if (!handoff) throw new Error("Expected exact room handoff.");
    const room = createRoomService({
      database: connection.database,
      fixtureNamespace: first.fixtureNamespace,
      cursorSecret: "room-test-cursor-secret-with-sufficient-entropy",
      now: () => currentTime,
    });
    await expect(
      room.getRoom(randomUUID(), first.caseId),
    ).rejects.toMatchObject({
      code: "not_found",
    } satisfies Partial<ApplicationError>);
    await expect(
      room.activate(first.maya.id, first.caseId, {
        expectedSelfReadinessVersion: 2,
        idempotencyKey: "room-stale-self-005",
      }),
    ).rejects.toMatchObject({
      code: "stale_version",
    } satisfies Partial<ApplicationError>);
    await first.readiness.changeReadiness(first.daniel.id, first.caseId, {
      action: "return_to_preparation",
      expectedReadinessVersion: 1,
      idempotencyKey: "room-return-daniel-005",
    });
    await expect(
      room.activate(first.maya.id, first.caseId, {
        expectedSelfReadinessVersion: 1,
        idempotencyKey: "room-reversed-005",
      }),
    ).rejects.toMatchObject({
      code: "invalid_transition",
    } satisfies Partial<ApplicationError>);
    await first.readiness.changeReadiness(first.daniel.id, first.caseId, {
      action: "mark_ready",
      expectedReadinessVersion: 2,
      expectedPreparationVersion: 2,
      idempotencyKey: "room-renewed-daniel-005",
    });
    await expect(
      room.activate(first.maya.id, first.caseId, {
        expectedSelfReadinessVersion: 1,
        idempotencyKey: "room-renewed-activate-005",
      }),
    ).resolves.toMatchObject({
      room: { status: "room_active" },
      receipt: { idempotencyStatus: "created" },
    });
  });

  it("[EMO-CORE-001..005][S09] compiles one bilateral perspective-only frame after exact Mention authority", async () => {
    const { caseId, daniel, fixtureNamespace, maya, readiness } =
      await createHarness();
    await readiness.changeReadiness(maya.id, caseId, {
      action: "mark_ready",
      expectedReadinessVersion: 0,
      expectedPreparationVersion: 1,
      idempotencyKey: "core-ready-maya-001",
    });
    await readiness.changeReadiness(daniel.id, caseId, {
      action: "mark_ready",
      expectedReadinessVersion: 0,
      expectedPreparationVersion: 2,
      idempotencyKey: "core-ready-daniel-001",
    });
    const handoff = (await readiness.getReadiness(maya.id, caseId)).handoff;
    if (!handoff) throw new Error("Expected exact room handoff.");
    const room = createRoomService({
      database: connection.database,
      fixtureNamespace,
      cursorSecret: "room-test-cursor-secret-with-sufficient-entropy",
      now: () => currentTime,
    });
    const sharedFrame = createSharedFrameService({
      database: connection.database,
      fixtureNamespace,
      now: () => currentTime,
    });
    const activated = await room.activate(maya.id, caseId, {
      expectedSelfReadinessVersion: 1,
      idempotencyKey: "core-activate-001",
    });
    await expect(
      sharedFrame.generate(maya.id, caseId, {
        expectedRoomVersion: activated.room.roomVersion,
        expectedCharterVersion: 1,
        idempotencyKey: "core-listen-denied-001",
      }),
    ).rejects.toMatchObject({ code: "charter_required" });

    const pending = await room.proposeCharter(maya.id, caseId, {
      mode: "mention",
      triggerIds: [],
      expectedRoomVersion: activated.room.roomVersion,
      expectedEffectiveCharterVersion: 1,
      expectedPendingCharterVersion: null,
      idempotencyKey: "core-mention-proposal-001",
    });
    await expect(
      sharedFrame.generate(daniel.id, caseId, {
        expectedRoomVersion: pending.room.roomVersion,
        expectedCharterVersion: 1,
        idempotencyKey: "core-pending-denied-001",
      }),
    ).rejects.toMatchObject({ code: "charter_required" });
    const approved = await room.decideCharter(daniel.id, caseId, 2, {
      decision: "approve",
      expectedRoomVersion: pending.room.roomVersion,
      expectedEffectiveCharterVersion: 1,
      expectedPendingCharterVersion: 2,
      idempotencyKey: "core-mention-approve-001",
    });
    const danielBeforeFrame = await room.getRoom(daniel.id, caseId);
    expect(danielBeforeFrame.availableActions).toContain(
      "generate_shared_frame",
    );
    const input = {
      expectedRoomVersion: approved.room.roomVersion,
      expectedCharterVersion: 2,
      idempotencyKey: "core-frame-generate-001",
    };
    await expect(
      sharedFrame.generate(randomUUID(), caseId, {
        ...input,
        idempotencyKey: "core-forged-actor-001",
      }),
    ).rejects.toMatchObject({ code: "not_found" });
    await expect(
      sharedFrame.generate(maya.id, caseId, {
        ...input,
        expectedRoomVersion: input.expectedRoomVersion - 1,
        idempotencyKey: "core-stale-room-001",
      }),
    ).rejects.toMatchObject({ code: "stale_version" });
    const generated = await sharedFrame.generate(daniel.id, caseId, input);
    expect(generated).toMatchObject({
      result: {
        roomVersion: approved.room.roomVersion + 1,
        frame: {
          version: 1,
          status: "current",
          frame: {
            facts: [],
            perspectives: [{}, {}],
            unknowns: [
              {
                sourceIds: expect.arrayContaining([
                  expect.stringMatching(/^claim:/),
                ]),
                attribution: "Current shared sources do not establish intent",
              },
            ],
            representationQuestions: [
              {
                questionId: "check_each_perspective",
                text: "Does this preserve what each person chose to share?",
              },
            ],
          },
        },
      },
      receipt: {
        commandType: "shared_frame.generate",
        idempotencyStatus: "created",
      },
    });
    expect(generated.result.frame.sources).toHaveLength(2);
    expect(generated.result.frame.frame.unknowns[0]?.sourceIds).toEqual(
      generated.result.frame.sources.map((source) => source.sourceId),
    );
    expect(
      generated.result.frame.sources.every(
        (source) => source.authority === "shared_perspective",
      ),
    ).toBe(true);
    expect(generated.result.frame.manifestHash).toMatch(/^[a-f0-9]{64}$/);

    const [mayaRoom, danielRoom] = await Promise.all([
      room.getRoom(maya.id, caseId),
      room.getRoom(daniel.id, caseId),
    ]);
    expect(mayaRoom.sharedFrame).toEqual(danielRoom.sharedFrame);
    expect(mayaRoom.availableActions).not.toContain("generate_shared_frame");
    expect(mayaRoom.trustLedger).toMatchObject({
      context: { status: "assembled_for_shared_frame" },
      decisionCore: { status: "assembled", sourceCount: 2 },
      consent: {
        privateSourceStatus: "exact_source_approved_capsules_in_use",
      },
    });
    expect(JSON.stringify(mayaRoom)).not.toMatch(
      /MAYA_PRIVATE_(READINESS|INCIDENT|OUTCOME)_CANARY|DANIEL_PRIVATE_(READINESS|INCIDENT|OUTCOME)_CANARY/,
    );

    expect(
      await connection.database
        .select()
        .from(sharedClaims)
        .where(eq(sharedClaims.caseId, caseId)),
    ).toHaveLength(2);
    expect(
      await connection.database
        .select()
        .from(decisionCoreManifests)
        .where(eq(decisionCoreManifests.caseId, caseId)),
    ).toHaveLength(1);
    const manifestItems = await connection.database
      .select()
      .from(decisionCoreManifestItems);
    expect(
      manifestItems.filter((item) =>
        generated.result.frame.sources.some(
          (source) => source.sourceId === item.sourceId,
        ),
      ),
    ).toHaveLength(2);
    expect(JSON.stringify(manifestItems)).not.toMatch(
      /felt hurt|understood the plan|PRIVATE_CANARY/i,
    );
    const claimVersions = await connection.database
      .select({ contentHash: sharedClaimVersions.contentHash })
      .from(sharedClaimVersions)
      .where(eq(sharedClaimVersions.fixtureNamespace, fixtureNamespace));
    expect(claimVersions.map((claim) => claim.contentHash).sort()).toEqual(
      manifestItems
        .filter((item) =>
          generated.result.frame.sources.some(
            (source) => source.sourceId === item.sourceId,
          ),
        )
        .map((item) => item.contentHash)
        .sort(),
    );
    expect(
      await connection.database
        .select()
        .from(sharedFrameDependencies)
        .where(eq(sharedFrameDependencies.frameId, generated.result.frame.id)),
    ).toHaveLength(2);
    expect(
      await connection.database
        .select()
        .from(sharedFrames)
        .where(eq(sharedFrames.caseId, caseId)),
    ).toHaveLength(1);
    expect(
      await connection.database
        .select()
        .from(sharedFrameRuns)
        .where(eq(sharedFrameRuns.caseId, caseId)),
    ).toHaveLength(1);

    const replay = await sharedFrame.generate(daniel.id, caseId, input);
    expect(replay.receipt.idempotencyStatus).toBe("replayed");
    await expect(
      sharedFrame.generate(daniel.id, caseId, {
        ...input,
        expectedRoomVersion: input.expectedRoomVersion + 1,
      }),
    ).rejects.toMatchObject({ code: "duplicate_mismatch" });

    const events = createRoomEventService({
      database: connection.database,
      fixtureNamespace,
      cursorSecret: "room-test-cursor-secret-with-sufficient-entropy",
      now: () => currentTime,
    });
    expect(
      await events.readEvents(daniel.id, caseId, danielBeforeFrame.eventCursor),
    ).toMatchObject({
      kind: "events",
      events: [
        {
          eventType: "room.snapshot_changed",
          payload: { reason: "shared_frame_changed" },
        },
      ],
    });
  });

  it("[EMO-CORE-003][005] withholds a legacy bare-string frame and regenerates schema v2 under current authority", async () => {
    const harness = await createMentionRoomHarness("core-legacy-frame");
    const service = createSharedFrameService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      now: () => currentTime,
    });
    const first = await service.generate(harness.maya.id, harness.caseId, {
      expectedRoomVersion: harness.approved.room.roomVersion,
      expectedCharterVersion: 2,
      idempotencyKey: "core-legacy-frame-first",
    });
    const [stored] = await connection.database
      .select({ output: sharedFrames.output })
      .from(sharedFrames)
      .where(eq(sharedFrames.id, first.result.frame.id));
    if (
      !stored ||
      stored.output === null ||
      typeof stored.output !== "object"
    ) {
      throw new Error("Expected stored Shared Frame output.");
    }
    await connection.database
      .update(sharedFrames)
      .set({
        output: {
          ...stored.output,
          schemaVersion: "1",
          unknowns: ["Daniel never intended to arrive."],
          representationQuestions: ["Did Daniel lie about the plan?"],
        },
      })
      .where(eq(sharedFrames.id, first.result.frame.id));

    const hidden = await harness.room.getRoom(
      harness.daniel.id,
      harness.caseId,
    );
    expect(hidden.sharedFrame).toBeNull();
    expect(JSON.stringify(hidden)).not.toContain("never intended");
    expect(hidden.availableActions).toContain("generate_shared_frame");

    const regenerated = await service.generate(
      harness.daniel.id,
      harness.caseId,
      {
        expectedRoomVersion: first.result.roomVersion,
        expectedCharterVersion: 2,
        idempotencyKey: "core-legacy-frame-regenerated",
      },
    );
    expect(regenerated.result.frame).toMatchObject({
      version: 2,
      frame: {
        unknowns: [{ sourceIds: expect.any(Array) }],
        representationQuestions: [{ questionId: "check_each_perspective" }],
      },
    });
    expect(
      await connection.database
        .select({ status: sharedFrames.status })
        .from(sharedFrames)
        .where(eq(sharedFrames.caseId, harness.caseId)),
    ).toEqual(
      expect.arrayContaining([
        { status: "invalidated" },
        { status: "current" },
      ]),
    );
  });

  it("[EMO-CORE-004][005] persists content-free model failure classes without changing room authority", async () => {
    const harness = await createMentionRoomHarness("core-failure");
    const service = createSharedFrameService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      now: () => currentTime,
    });
    const failures = [
      ["refusal", "model_unavailable"],
      ["timeout", "retryable_failure"],
      ["rate_limited", "rate_limited"],
      ["invalid_schema", "invalid_model_output"],
      ["extra_effect_field", "invalid_model_output"],
      ["wrong_provenance", "invalid_model_output"],
      ["hidden_content_canary", "invalid_model_output"],
      ["safety_signal", "safety_hold"],
    ] as const;
    for (const [fixture, code] of failures) {
      await expect(
        service.generate(harness.maya.id, harness.caseId, {
          expectedRoomVersion: harness.approved.room.roomVersion,
          expectedCharterVersion: 2,
          idempotencyKey: `core-failure-${fixture}`,
          fixture,
        }),
      ).rejects.toMatchObject({ code });
      expect(
        await harness.room.getRoom(harness.daniel.id, harness.caseId),
      ).toMatchObject({
        roomVersion: harness.approved.room.roomVersion,
        sharedFrame: null,
        availableActions: expect.arrayContaining([
          "send_message",
          "generate_shared_frame",
        ]),
      });
    }
    const runs = await connection.database
      .select({
        status: sharedFrameRuns.status,
        failureKind: sharedFrameRuns.failureKind,
        returnedModel: sharedFrameRuns.returnedModel,
        latencyMs: sharedFrameRuns.latencyMs,
      })
      .from(sharedFrameRuns)
      .where(eq(sharedFrameRuns.caseId, harness.caseId));
    expect(runs).toHaveLength(failures.length);
    expect(runs.every((run) => run.status === "withheld")).toBe(true);
    expect(runs.every((run) => run.returnedModel === null)).toBe(true);
    expect(runs.every((run) => run.latencyMs === null)).toBe(true);
    expect(
      await connection.database
        .select()
        .from(sharedFrames)
        .where(eq(sharedFrames.caseId, harness.caseId)),
    ).toEqual([]);
  });

  it("[EMO-ACTIVE-018][EMO-CORE-004] preserves Room authority under a distinct model-budget denial", async () => {
    const harness = await createMentionRoomHarness("core-model-budget");
    const service = createSharedFrameService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      now: () => currentTime,
      modelAdapterFactory: () => ({
        invoke: async () => {
          throw new ModelBudgetExhaustedError();
        },
      }),
    });

    await expect(
      service.generate(harness.maya.id, harness.caseId, {
        expectedRoomVersion: harness.approved.room.roomVersion,
        expectedCharterVersion: 2,
        idempotencyKey: "core-model-budget-denial",
      }),
    ).rejects.toMatchObject({
      code: "model_budget_exhausted",
      httpStatus: 429,
      retryable: true,
    });
    expect(
      await harness.room.getRoom(harness.daniel.id, harness.caseId),
    ).toMatchObject({
      roomVersion: harness.approved.room.roomVersion,
      sharedFrame: null,
      availableActions: expect.arrayContaining([
        "send_message",
        "generate_shared_frame",
      ]),
    });
    expect(
      await connection.database
        .select({
          status: sharedFrameRuns.status,
          failureKind: sharedFrameRuns.failureKind,
        })
        .from(sharedFrameRuns)
        .where(eq(sharedFrameRuns.caseId, harness.caseId)),
    ).toEqual([
      {
        status: "withheld",
        failureKind: "model_budget_exhausted",
      },
    ]);
  });

  it("[EMO-CORE-004][005] withholds provider errors and delayed authority or context changes", async () => {
    const provider = await createMentionRoomHarness("core-provider");
    const providerService = createSharedFrameService({
      database: connection.database,
      fixtureNamespace: provider.fixtureNamespace,
      now: () => currentTime,
      modelAdapterFactory: () => ({
        invoke: async () => {
          throw new Error("PROVIDER_PRIVATE_DETAIL");
        },
      }),
    });
    await expect(
      providerService.generate(provider.maya.id, provider.caseId, {
        expectedRoomVersion: provider.approved.room.roomVersion,
        expectedCharterVersion: 2,
        idempotencyKey: "core-provider-error",
      }),
    ).rejects.toMatchObject({ code: "model_unavailable" });

    const changed = await createMentionRoomHarness("core-authority");
    const changedService = createSharedFrameService({
      database: connection.database,
      fixtureNamespace: changed.fixtureNamespace,
      now: () => currentTime,
      modelAdapterFactory: (fixture) =>
        createFakeModelAdapter({
          fixture,
          beforeComplete: async () => {
            await changed.room.sendMessage(changed.daniel.id, changed.caseId, {
              text: "A human message remains available during AI work.",
              clientMessageId: randomUUID(),
              expectedRoomVersion: changed.approved.room.roomVersion,
              idempotencyKey: "core-authority-human-message",
            });
          },
        }),
    });
    await expect(
      changedService.generate(changed.maya.id, changed.caseId, {
        expectedRoomVersion: changed.approved.room.roomVersion,
        expectedCharterVersion: 2,
        idempotencyKey: "core-authority-delayed",
        fixture: "delayed_success",
      }),
    ).rejects.toMatchObject({ code: "retryable_failure" });
    expect(
      await changed.room.getRoom(changed.maya.id, changed.caseId),
    ).toMatchObject({
      sharedFrame: null,
      messages: [{ text: "A human message remains available during AI work." }],
    });

    const revoked = await createMentionRoomHarness("core-revoked");
    const revokedService = createSharedFrameService({
      database: connection.database,
      fixtureNamespace: revoked.fixtureNamespace,
      now: () => currentTime,
      modelAdapterFactory: (fixture) =>
        createFakeModelAdapter({
          fixture,
          beforeComplete: async () => {
            await revoked.room.proposeCharter(revoked.maya.id, revoked.caseId, {
              mode: "listen",
              triggerIds: [],
              expectedRoomVersion: revoked.approved.room.roomVersion,
              expectedEffectiveCharterVersion: 2,
              expectedPendingCharterVersion: null,
              idempotencyKey: "core-revoked-listen",
            });
          },
        }),
    });
    await expect(
      revokedService.generate(revoked.daniel.id, revoked.caseId, {
        expectedRoomVersion: revoked.approved.room.roomVersion,
        expectedCharterVersion: 2,
        idempotencyKey: "core-context-revoked",
        fixture: "revoked_context",
      }),
    ).rejects.toMatchObject({ code: "forbidden" });
    expect(
      await revoked.room.getRoom(revoked.daniel.id, revoked.caseId),
    ).toMatchObject({
      charter: { mode: "listen" },
      sharedFrame: null,
    });

    const participantBlocked = await createMentionRoomHarness(
      "core-participant-blocked",
    );
    const participantBlockedService = createSharedFrameService({
      database: connection.database,
      fixtureNamespace: participantBlocked.fixtureNamespace,
      now: () => currentTime,
      modelAdapterFactory: (fixture) =>
        createFakeModelAdapter({
          fixture,
          beforeComplete: async () => {
            await connection.database
              .update(caseParticipants)
              .set({ status: "paused" })
              .where(
                and(
                  eq(caseParticipants.caseId, participantBlocked.caseId),
                  eq(caseParticipants.userId, participantBlocked.daniel.id),
                  eq(
                    caseParticipants.fixtureNamespace,
                    participantBlocked.fixtureNamespace,
                  ),
                ),
              );
          },
        }),
    });
    await expect(
      participantBlockedService.generate(
        participantBlocked.maya.id,
        participantBlocked.caseId,
        {
          expectedRoomVersion: participantBlocked.approved.room.roomVersion,
          expectedCharterVersion: 2,
          idempotencyKey: "core-participant-blocked",
          fixture: "delayed_success",
        },
      ),
    ).rejects.toMatchObject({ code: "forbidden" });
    expect(
      await connection.database
        .select()
        .from(sharedFrames)
        .where(eq(sharedFrames.caseId, participantBlocked.caseId)),
    ).toEqual([]);
  });

  it("[EMO-CORE-002][005] serializes simultaneous role-equal frame requests to one current result", async () => {
    const harness = await createMentionRoomHarness("core-concurrent");
    const service = createSharedFrameService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      now: () => currentTime,
    });
    const input = {
      expectedRoomVersion: harness.approved.room.roomVersion,
      expectedCharterVersion: 2,
    };
    const results = await Promise.allSettled([
      service.generate(harness.maya.id, harness.caseId, {
        ...input,
        idempotencyKey: "core-concurrent-maya",
      }),
      service.generate(harness.daniel.id, harness.caseId, {
        ...input,
        idempotencyKey: "core-concurrent-daniel",
      }),
    ]);
    expect(
      results.filter((result) => result.status === "fulfilled"),
    ).toHaveLength(1);
    const rejected = results.find((result) => result.status === "rejected");
    expect(rejected).toBeDefined();
    expect(["forbidden", "retryable_failure"]).toContain(
      (rejected as PromiseRejectedResult).reason.code,
    );
    expect(
      await connection.database
        .select()
        .from(sharedFrames)
        .where(eq(sharedFrames.caseId, harness.caseId)),
    ).toHaveLength(1);
    const runs = await connection.database
      .select({ status: sharedFrameRuns.status })
      .from(sharedFrameRuns)
      .where(eq(sharedFrameRuns.caseId, harness.caseId));
    expect(runs.filter((run) => run.status === "validated")).toHaveLength(1);
    expect(runs.filter((run) => run.status === "withheld")).toHaveLength(1);
  });

  it("[EMO-AI-004][EMO-ROOM-CHAT-001][S10] commits one role-equal direct-Mention response from bounded visible context", async () => {
    const harness = await createDirectMentionHarness("intervention-success");
    const service = createSharedInterventionService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      now: () => currentTime,
    });
    const mentionMessageId = randomUUID();
    const sent = await harness.room.sendMessage(
      harness.maya.id,
      harness.caseId,
      {
        text: "@Emorapy, help us distinguish the observation from intent.",
        clientMessageId: mentionMessageId,
        expectedRoomVersion: harness.generated.result.roomVersion,
        facilitatorRequested: true,
        idempotencyKey: "intervention-success-message",
      },
    );
    const input = {
      directMentionMessageId: mentionMessageId,
      expectedRoomVersion: sent.room.roomVersion,
      expectedCharterVersion: 2,
      idempotencyKey: "intervention-success-request",
    };
    const created = await service.request(
      harness.maya.id,
      harness.caseId,
      input,
    );
    expect(created).toMatchObject({
      result: {
        roomVersion: sent.room.roomVersion + 1,
        message: {
          authorType: "shared_facilitator",
          authorUserId: null,
          authorDisplayName: "Shared Facilitator",
          authorAvatarKey: "emorapy",
          isCurrentUser: false,
          messageType: "facilitator_intervention",
          intervention: {
            triggerId: "explicit_mention",
            charterRuleId: "direct_mention_v1",
            charterMode: "mention",
          },
        },
      },
      receipt: {
        commandType: "shared_intervention.request",
        idempotencyStatus: "created",
      },
    });
    expect(
      created.result.message.intervention.sources.filter(
        (source) => source.usedInResponse,
      ),
    ).toEqual([expect.objectContaining({ authority: "shared_human_message" })]);

    const [mayaRoom, danielRoom] = await Promise.all([
      harness.room.getRoom(harness.maya.id, harness.caseId),
      harness.room.getRoom(harness.daniel.id, harness.caseId),
    ]);
    expect(mayaRoom.messages.at(-1)).toEqual(danielRoom.messages.at(-1));
    expect(mayaRoom.messages.at(-1)).toEqual(created.result.message);
    expect(mayaRoom.availableActions).toContain("request_direct_mention");
    expect(JSON.stringify(mayaRoom.messages.at(-1))).not.toMatch(
      /MAYA_PRIVATE|DANIEL_PRIVATE|missing-test-canary/i,
    );

    const replay = await service.request(
      harness.maya.id,
      harness.caseId,
      input,
    );
    expect(replay.receipt.idempotencyStatus).toBe("replayed");
    expect(replay.result.message).toEqual(created.result.message);
    await expect(
      service.request(harness.maya.id, harness.caseId, {
        ...input,
        expectedRoomVersion: input.expectedRoomVersion + 1,
      }),
    ).rejects.toMatchObject({ code: "duplicate_mismatch" });

    const [operation] = await connection.database
      .select()
      .from(aiInterventions)
      .where(eq(aiInterventions.caseId, harness.caseId));
    expect(operation).toMatchObject({
      status: "displayed",
      triggerType: "direct_mention",
      taskId: "AI-SHR-CONVERSE-001",
      failureKind: null,
    });
    if (!operation || operation.manifestId === null) {
      throw new Error(
        "Expected the legacy intervention to retain its manifest",
      );
    }
    const operationManifestId = operation.manifestId;
    const interventionItems = await connection.database
      .select()
      .from(decisionCoreManifestItems)
      .where(eq(decisionCoreManifestItems.manifestId, operationManifestId));
    expect(interventionItems).toHaveLength(1);
    expect(
      interventionItems.filter((item) => item.subjectType === "room_message"),
    ).toEqual([
      expect.objectContaining({
        roomMessageId: mentionMessageId,
        authority: "shared_human_message",
      }),
    ]);
    expect(
      await connection.database
        .select()
        .from(aiInterventionDependencies)
        .where(eq(aiInterventionDependencies.interventionId, operation.id)),
    ).toHaveLength(0);

    const danielBefore = await harness.room.getRoom(
      harness.daniel.id,
      harness.caseId,
    );
    const secondMentionId = randomUUID();
    const danielSent = await harness.room.sendMessage(
      harness.daniel.id,
      harness.caseId,
      {
        text: "@Emorapy, reflect the same distinction for both of us.",
        clientMessageId: secondMentionId,
        expectedRoomVersion: danielBefore.roomVersion,
        facilitatorRequested: true,
        idempotencyKey: "intervention-role-swap-message",
      },
    );
    const roleSwap = await service.request(harness.daniel.id, harness.caseId, {
      directMentionMessageId: secondMentionId,
      expectedRoomVersion: danielSent.room.roomVersion,
      expectedCharterVersion: 2,
      idempotencyKey: "intervention-role-swap-request",
    });
    expect(roleSwap.result.message).toMatchObject({
      authorType: "shared_facilitator",
      isCurrentUser: false,
      intervention: { triggerId: "explicit_mention" },
    });
  });

  it("[EMO-AI-CONVERSE-001][EMO-AI-CONVERSE-002][S10] stays silent for ordinary chat and answers a bounded direct mention without a Shared Frame", async () => {
    const harness = await createMentionRoomHarness("conversation-no-frame");
    expect(harness.approved.room.charter).toMatchObject({
      mode: "mention",
      boundary:
        "Emorapy on request: Emorapy replies only when one of you writes @Emorapy. A shared summary is optional and needs its own request.",
    });
    expect(harness.approved.room.availableActions).toContain(
      "request_direct_mention",
    );
    let messageOffsetMs = 0;
    const nextMessageTime = () =>
      new Date(currentTime.getTime() + ++messageOffsetMs);
    const conversationRoom = createRoomService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      cursorSecret: "room-test-cursor-secret-with-sufficient-entropy",
      now: nextMessageTime,
    });
    const service = createSharedInterventionService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      now: nextMessageTime,
    });
    const firstMessageId = randomUUID();
    const first = await conversationRoom.sendMessage(
      harness.maya.id,
      harness.caseId,
      {
        text: "I felt dismissed by the short cancellation.",
        clientMessageId: firstMessageId,
        expectedRoomVersion: harness.approved.room.roomVersion,
        idempotencyKey: "conversation-no-frame-first",
      },
    );
    const second = await conversationRoom.sendMessage(
      harness.daniel.id,
      harness.caseId,
      {
        text: "I was constrained, but I can understand that impact.",
        clientMessageId: randomUUID(),
        expectedRoomVersion: first.room.roomVersion,
        idempotencyKey: "conversation-no-frame-second",
      },
    );

    expect(
      await connection.database
        .select()
        .from(aiInterventions)
        .where(eq(aiInterventions.caseId, harness.caseId)),
    ).toHaveLength(0);

    const quotedMentionId = randomUUID();
    const quoted = await conversationRoom.sendMessage(
      harness.daniel.id,
      harness.caseId,
      {
        text: 'Maya wrote "@Emorapy, help us", but I am only quoting her.',
        clientMessageId: quotedMentionId,
        expectedRoomVersion: second.room.roomVersion,
        facilitatorRequested: false,
        idempotencyKey: "conversation-quoted-mention",
      },
    );
    await expect(
      service.request(harness.daniel.id, harness.caseId, {
        directMentionMessageId: quotedMentionId,
        expectedRoomVersion: quoted.room.roomVersion,
        expectedCharterVersion: 2,
        idempotencyKey: "conversation-quoted-request",
      }),
    ).rejects.toMatchObject({ code: "invalid_transition" });
    expect(
      await connection.database
        .select()
        .from(aiInterventions)
        .where(eq(aiInterventions.caseId, harness.caseId)),
    ).toHaveLength(0);

    const mentionMessageId = randomUUID();
    const mentioned = await conversationRoom.sendMessage(
      harness.maya.id,
      harness.caseId,
      {
        text: "@Emorapy, can you help us name what we understand so far?",
        clientMessageId: mentionMessageId,
        expectedRoomVersion: quoted.room.roomVersion,
        facilitatorRequested: true,
        idempotencyKey: "conversation-no-frame-mention",
      },
    );
    const [pendingOperation] = await connection.database
      .select()
      .from(aiInterventions)
      .where(
        and(
          eq(aiInterventions.caseId, harness.caseId),
          eq(aiInterventions.directMentionMessageId, mentionMessageId),
        ),
      );
    expect(pendingOperation).toMatchObject({
      taskId: "AI-SHR-CONVERSE-001",
      status: "pending",
      startedAt: null,
      completedAt: null,
    });
    const created = await service.request(harness.maya.id, harness.caseId, {
      directMentionMessageId: mentionMessageId,
      expectedRoomVersion: mentioned.room.roomVersion,
      expectedCharterVersion: 2,
      idempotencyKey: "conversation-no-frame-request",
    });
    expect(created.receipt.operationId).toBe(pendingOperation!.id);

    expect(created.result.message).toMatchObject({
      authorType: "shared_facilitator",
      intervention: {
        triggerId: "explicit_mention",
        charterRuleId: "direct_mention_v1",
        charterMode: "mention",
      },
    });
    const [persistedMention] = await connection.database
      .select({
        facilitatorRequested: roomMessages.facilitatorRequested,
      })
      .from(roomMessages)
      .where(eq(roomMessages.id, mentionMessageId));
    expect(persistedMention).toEqual({ facilitatorRequested: true });
    const [operation] = await connection.database
      .select()
      .from(aiInterventions)
      .where(eq(aiInterventions.caseId, harness.caseId));
    expect(operation).toMatchObject({
      taskId: "AI-SHR-CONVERSE-001",
      status: "displayed",
    });
    if (!operation || operation.manifestId === null) {
      throw new Error(
        "Expected the legacy intervention to retain its manifest",
      );
    }
    const operationManifestId = operation.manifestId;
    const manifestItems = await connection.database
      .select()
      .from(decisionCoreManifestItems)
      .where(eq(decisionCoreManifestItems.manifestId, operationManifestId))
      .orderBy(decisionCoreManifestItems.ordinal);
    expect(manifestItems).toHaveLength(4);
    expect(
      manifestItems.every(
        (item) =>
          item.subjectType === "room_message" &&
          item.authority === "shared_human_message",
      ),
    ).toBe(true);
    expect(manifestItems.at(-1)?.roomMessageId).toBe(mentionMessageId);
    expect(
      await connection.database
        .select()
        .from(aiInterventionDependencies)
        .where(eq(aiInterventionDependencies.interventionId, operation.id)),
    ).toHaveLength(0);

    const third = await conversationRoom.sendMessage(
      harness.maya.id,
      harness.caseId,
      {
        text: "I want the follow-up to stay concrete.",
        clientMessageId: randomUUID(),
        expectedRoomVersion: created.result.roomVersion,
        idempotencyKey: "conversation-context-third",
      },
    );
    const fourth = await conversationRoom.sendMessage(
      harness.daniel.id,
      harness.caseId,
      {
        text: "I can answer one concrete question.",
        clientMessageId: randomUUID(),
        expectedRoomVersion: third.room.roomVersion,
        idempotencyKey: "conversation-context-fourth",
      },
    );
    const fifth = await conversationRoom.sendMessage(
      harness.maya.id,
      harness.caseId,
      {
        text: "Please keep the question neutral.",
        clientMessageId: randomUUID(),
        expectedRoomVersion: fourth.room.roomVersion,
        idempotencyKey: "conversation-context-fifth",
      },
    );
    let latestRoomVersion = fifth.room.roomVersion;
    let oldestOverflowMessageId: string | null = null;
    for (let sequence = 1; sequence <= 10; sequence += 1) {
      const overflowMessageId = randomUUID();
      oldestOverflowMessageId ??= overflowMessageId;
      const overflow = await conversationRoom.sendMessage(
        sequence % 2 === 0 ? harness.maya.id : harness.daniel.id,
        harness.caseId,
        {
          text: `Bounded shared context message ${sequence}.`,
          clientMessageId: overflowMessageId,
          expectedRoomVersion: latestRoomVersion,
          idempotencyKey: `conversation-context-bounded-${sequence}`,
        },
      );
      latestRoomVersion = overflow.room.roomVersion;
    }
    const followUpMentionId = randomUUID();
    const followedUp = await conversationRoom.sendMessage(
      harness.daniel.id,
      harness.caseId,
      {
        text: "@Emorapy, ask us one neutral follow-up question.",
        clientMessageId: followUpMentionId,
        expectedRoomVersion: latestRoomVersion,
        facilitatorRequested: true,
        idempotencyKey: "conversation-context-follow-up",
      },
    );
    await service.request(harness.daniel.id, harness.caseId, {
      directMentionMessageId: followUpMentionId,
      expectedRoomVersion: followedUp.room.roomVersion,
      expectedCharterVersion: 2,
      idempotencyKey: "conversation-context-follow-up-request",
    });
    const [followUpOperation] = await connection.database
      .select()
      .from(aiInterventions)
      .where(
        and(
          eq(aiInterventions.caseId, harness.caseId),
          eq(aiInterventions.directMentionMessageId, followUpMentionId),
        ),
      );
    if (!followUpOperation || followUpOperation.manifestId === null) {
      throw new Error("Expected the legacy follow-up to retain its manifest");
    }
    const followUpManifestId = followUpOperation.manifestId;
    const followUpItems = await connection.database
      .select()
      .from(decisionCoreManifestItems)
      .where(eq(decisionCoreManifestItems.manifestId, followUpManifestId))
      .orderBy(decisionCoreManifestItems.ordinal);
    expect(
      followUpItems.some(
        (item) => item.authority === "shared_ai_message_context",
      ),
    ).toBe(true);
    expect(
      followUpItems.some((item) => item.authority === "shared_human_message"),
    ).toBe(true);
    expect(followUpItems.at(-1)?.roomMessageId).toBe(followUpMentionId);
    expect(followUpItems).toHaveLength(16);
    expect(
      followUpItems.some(
        (item) => item.roomMessageId === oldestOverflowMessageId,
      ),
    ).toBe(true);
    expect(
      followUpItems.some((item) => item.roomMessageId === firstMessageId),
    ).toBe(false);
  });

  it("[EMO-AI-CONVERSE-001][S10] treats direct-mention text as human-only unless the committed message carries explicit invocation intent", async () => {
    const harness = await createMentionRoomHarness(
      "conversation-structured-intent",
    );
    const conversationRoom = createRoomService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      cursorSecret: "room-test-cursor-secret-with-sufficient-entropy",
      now: () => currentTime,
    });
    const service = createSharedInterventionService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      now: () => currentTime,
    });
    const messageId = randomUUID();
    const sent = await conversationRoom.sendMessage(
      harness.maya.id,
      harness.caseId,
      {
        text: "@Emorapy, this text is intentionally sent human-to-human.",
        clientMessageId: messageId,
        expectedRoomVersion: harness.approved.room.roomVersion,
        facilitatorRequested: false,
        idempotencyKey: "conversation-structured-intent-human-only",
      },
    );

    const [persistedMessage] = await connection.database
      .select({
        facilitatorRequested: roomMessages.facilitatorRequested,
      })
      .from(roomMessages)
      .where(eq(roomMessages.id, messageId));
    expect(persistedMessage).toEqual({ facilitatorRequested: false });
    expect(
      await connection.database
        .select()
        .from(aiInterventions)
        .where(eq(aiInterventions.caseId, harness.caseId)),
    ).toHaveLength(0);
    await expect(
      service.request(harness.maya.id, harness.caseId, {
        directMentionMessageId: messageId,
        expectedRoomVersion: sent.room.roomVersion,
        expectedCharterVersion: sent.room.charter.version,
        idempotencyKey: "conversation-structured-intent-rejected-request",
      }),
    ).rejects.toMatchObject({ code: "invalid_transition" });
  });

  it.each(["same", "different"] as const)(
    "[EMO-ACTIVE-067][characterization] records concurrent pending Guide dispatch across two pools with %s keys",
    async (keyMode) => {
      const harness = await createGuideHarness(`guide-concurrent-${keyMode}`);
      const secondConnection = createDatabaseConnection(environment);
      expect(secondConnection.pool).not.toBe(connection.pool);
      let releaseWorkers = () => {};
      const workerGate = new Promise<void>((resolve) => {
        releaseWorkers = resolve;
      });
      const delegate = createFakeModelAdapter({ fixture: "success" });
      const calls: Array<{ operationId: string; sources: string[] }> = [];
      const adapter = createRecordedModelAdapter({
        adapter: {
          invoke: async (request, signal, invocation) => {
            calls.push({
              operationId: request.operationId,
              sources: request.sourceManifest
                .filter((source) => source.authority === "shared_human_message")
                .map((source) => source.sourceId),
            });
            await workerGate;
            return delegate.invoke(request, signal, invocation);
          },
        },
        profile: {
          provider: "fake",
          requestedModelForTask: () => "fake/emorapy-v0",
          reasoningEffortForTask: () => "none",
          store: false,
        },
        fixtureNamespace: harness.fixtureNamespace,
        writer: createDatabaseModelExecutionReceiptWriter(connection.database),
      });
      const makeService = (database: DatabaseConnection["database"]) =>
        createSharedGuideInterventionService({
          database,
          fixtureNamespace: harness.fixtureNamespace,
          now: () => currentTime,
          modelAdapterFactory: () => adapter,
        });
      const firstService = makeService(connection.database);
      const secondService = makeService(secondConnection.database);
      let first: Promise<unknown> | undefined;
      let second: Promise<unknown> | undefined;
      try {
        const selectedMessageId = randomUUID();
        const selected = await harness.room.sendMessage(
          harness.daniel.id,
          harness.caseId,
          {
            text: "I may have misunderstood this fictional conversation.",
            clientMessageId: selectedMessageId,
            expectedRoomVersion: harness.guide.room.roomVersion,
            idempotencyKey: `guide-concurrent-${keyMode}-selected`,
          },
        );
        const invocation = await prepareSelectedGuideInvocation(
          harness,
          harness.maya.id,
          selectedMessageId,
          1,
          selected.room.roomVersion,
          `guide-concurrent-${keyMode}`,
        );
        const [pending] = await connection.database
          .select()
          .from(aiInterventions)
          .where(
            and(
              eq(aiInterventions.fixtureNamespace, harness.fixtureNamespace),
              eq(
                aiInterventions.directMentionMessageId,
                invocation.directMentionMessageId,
              ),
            ),
          );
        expect(pending).toMatchObject({
          status: "pending",
          startedAt: null,
          taskId: "AI-SHR-INTERVENE-001",
        });
        const common = {
          directMentionMessageId: invocation.directMentionMessageId,
          selectedMessageId,
          expectedRoomVersion: invocation.prepared.room.roomVersion,
          expectedCharterVersion: invocation.prepared.room.charter.version,
        };
        first = firstService.request(harness.maya.id, harness.caseId, {
          ...common,
          idempotencyKey: "guide-concurrent-first-key",
        });
        const firstResult = first.then(
          (value) => ({ status: "fulfilled" as const, value }),
          (error: unknown) => ({ status: "rejected" as const, error }),
        );
        await expect.poll(() => calls.length, { timeout: 5_000 }).toBe(1);
        second = secondService.request(harness.maya.id, harness.caseId, {
          ...common,
          idempotencyKey:
            keyMode === "same"
              ? "guide-concurrent-first-key"
              : "guide-concurrent-second-key",
        });
        const secondResult = second.then(
          (value) => ({ status: "fulfilled" as const, value }),
          (error: unknown) => ({ status: "rejected" as const, error }),
        );
        await expect.poll(() => calls.length, { timeout: 5_000 }).toBe(2);
        expect(calls.map((call) => call.operationId)).toEqual([
          pending!.id,
          pending!.id,
        ]);
        for (const call of calls) {
          expect(call.sources).toContain(`message:${selectedMessageId}:v1`);
        }
        releaseWorkers();
        const outcomes = await Promise.all([firstResult, secondResult]);
        expect(outcomes.map((outcome) => outcome.status)).toEqual([
          "fulfilled",
          "fulfilled",
        ]);
        expect(
          outcomes.filter(
            (outcome) =>
              outcome.status === "fulfilled" && outcome.value !== null,
          ),
        ).toHaveLength(1);
        const receipts = await connection.database
          .select()
          .from(modelExecutionReceipts)
          .where(
            and(
              eq(
                modelExecutionReceipts.fixtureNamespace,
                harness.fixtureNamespace,
              ),
              eq(modelExecutionReceipts.operationId, pending!.id),
            ),
          );
        expect(receipts).toHaveLength(2);
        expect(receipts.every((receipt) => receipt.provider === "fake")).toBe(
          true,
        );
        const dispatchReceipts = await connection.database
          .select()
          .from(sharedAiSourceTimeReceipts)
          .where(
            and(
              eq(
                sharedAiSourceTimeReceipts.fixtureNamespace,
                harness.fixtureNamespace,
              ),
              eq(sharedAiSourceTimeReceipts.operationId, pending!.id),
              eq(sharedAiSourceTimeReceipts.phase, "dispatch"),
            ),
          );
        expect(dispatchReceipts).toHaveLength(1);
        const finalRoom = await harness.room.getRoom(
          harness.maya.id,
          harness.caseId,
        );
        expect(
          finalRoom.messages.some(
            (message) => message.id === selectedMessageId,
          ),
        ).toBe(true);
        expect(
          finalRoom.messages.filter(
            (message) => message.authorType === "shared_facilitator",
          ),
        ).toHaveLength(1);
      } finally {
        releaseWorkers();
        await Promise.allSettled([first, second].filter(Boolean));
        await secondConnection.close();
      }
    },
    20_000,
  );

  it("[EMO-ACTIVE-073][mixed Guide outcome] does not publish a late successful worker after another worker withholds", async () => {
    const harness = await createGuideHarness("guide-mixed-outcome");
    const secondConnection = createDatabaseConnection(environment);
    expect(secondConnection.pool).not.toBe(connection.pool);
    let releaseFirst = () => {};
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    let firstCalls = 0;
    let secondCalls = 0;
    const makeAdapter = (
      fixture: "success" | "invalid_schema",
      hold: boolean,
    ) => {
      const delegate = createFakeModelAdapter({ fixture });
      return createRecordedModelAdapter({
        adapter: {
          invoke: async (request, signal, invocation) => {
            if (hold) {
              firstCalls += 1;
              await firstGate;
            } else {
              secondCalls += 1;
            }
            return delegate.invoke(request, signal, invocation);
          },
        },
        profile: {
          provider: "fake",
          requestedModelForTask: () => "fake/emorapy-v0",
          reasoningEffortForTask: () => "none",
          store: false,
        },
        fixtureNamespace: harness.fixtureNamespace,
        writer: createDatabaseModelExecutionReceiptWriter(connection.database),
      });
    };
    const firstService = createSharedGuideInterventionService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      now: () => currentTime,
      modelAdapterFactory: () => makeAdapter("success", true),
    });
    const secondService = createSharedGuideInterventionService({
      database: secondConnection.database,
      fixtureNamespace: harness.fixtureNamespace,
      now: () => currentTime,
      modelAdapterFactory: () => makeAdapter("invalid_schema", false),
    });
    let first: Promise<unknown> | undefined;
    try {
      const selectedMessageId = randomUUID();
      const selected = await harness.room.sendMessage(
        harness.daniel.id,
        harness.caseId,
        {
          text: "A fictional selected message.",
          clientMessageId: selectedMessageId,
          expectedRoomVersion: harness.guide.room.roomVersion,
          idempotencyKey: "guide-mixed-outcome-selected",
        },
      );
      const invocation = await prepareSelectedGuideInvocation(
        harness,
        harness.maya.id,
        selectedMessageId,
        1,
        selected.room.roomVersion,
        "guide-mixed-outcome",
      );
      const [operation] = await connection.database
        .select()
        .from(aiInterventions)
        .where(
          and(
            eq(aiInterventions.fixtureNamespace, harness.fixtureNamespace),
            eq(
              aiInterventions.directMentionMessageId,
              invocation.directMentionMessageId,
            ),
          ),
        );
      if (!operation) throw new Error("Expected prepared Guide operation.");
      const beforeMessages = await connection.database
        .select({ id: roomMessages.id })
        .from(roomMessages)
        .where(
          and(
            eq(roomMessages.fixtureNamespace, harness.fixtureNamespace),
            eq(roomMessages.caseId, harness.caseId),
            eq(roomMessages.authorType, "shared_facilitator"),
          ),
        );
      const beforeEvents = await connection.database
        .select({ id: roomDomainEvents.id })
        .from(roomDomainEvents)
        .where(
          and(
            eq(roomDomainEvents.fixtureNamespace, harness.fixtureNamespace),
            eq(roomDomainEvents.caseId, harness.caseId),
          ),
        );
      const request = {
        directMentionMessageId: invocation.directMentionMessageId,
        selectedMessageId,
        expectedRoomVersion: invocation.prepared.room.roomVersion,
        expectedCharterVersion: invocation.prepared.room.charter.version,
      };
      first = firstService.request(harness.maya.id, harness.caseId, {
        ...request,
        idempotencyKey: "guide-mixed-first",
      });
      const firstOutcome = first.then(
        (value) => ({ status: "fulfilled" as const, value }),
        (error: unknown) => ({ status: "rejected" as const, error }),
      );
      await expect.poll(() => firstCalls, { timeout: 5_000 }).toBe(1);
      const second = await secondService.request(
        harness.maya.id,
        harness.caseId,
        { ...request, idempotencyKey: "guide-mixed-second" },
      );
      expect(secondCalls).toBe(1);
      expect(second).toBeNull();
      const [withheld] = await connection.database
        .select()
        .from(aiInterventions)
        .where(eq(aiInterventions.id, operation.id));
      expect(withheld).toMatchObject({
        status: "withheld",
        displayMessageId: null,
      });

      releaseFirst();
      const late = await firstOutcome;
      const [finalOperation] = await connection.database
        .select()
        .from(aiInterventions)
        .where(eq(aiInterventions.id, operation.id));
      const messages = await connection.database
        .select({ id: roomMessages.id })
        .from(roomMessages)
        .where(
          and(
            eq(roomMessages.fixtureNamespace, harness.fixtureNamespace),
            eq(roomMessages.caseId, harness.caseId),
            eq(roomMessages.authorType, "shared_facilitator"),
          ),
        );
      const events = await connection.database
        .select({ id: roomDomainEvents.id })
        .from(roomDomainEvents)
        .where(
          and(
            eq(roomDomainEvents.fixtureNamespace, harness.fixtureNamespace),
            eq(roomDomainEvents.caseId, harness.caseId),
          ),
        );
      const receipts = await connection.database
        .select()
        .from(modelExecutionReceipts)
        .where(
          and(
            eq(
              modelExecutionReceipts.fixtureNamespace,
              harness.fixtureNamespace,
            ),
            eq(modelExecutionReceipts.operationId, operation.id),
          ),
        );
      expect(receipts).toHaveLength(2);
      expect(receipts.every((receipt) => receipt.provider === "fake")).toBe(
        true,
      );
      expect
        .soft(finalOperation)
        .toMatchObject({ status: "withheld", displayMessageId: null });
      expect.soft(late).toMatchObject({ status: "fulfilled", value: null });
      expect
        .soft(messages.map((row) => row.id))
        .toEqual(beforeMessages.map((row) => row.id));
      expect
        .soft(events.map((row) => row.id))
        .toEqual(beforeEvents.map((row) => row.id));
    } finally {
      releaseFirst();
      if (first) await Promise.allSettled([first]);
      await secondConnection.close();
    }
  }, 20_000);

  it("[EMO-ACTIVE-073][reverse Guide outcome] keeps a linked displayed result when the other worker later withholds", async () => {
    const harness = await createGuideHarness("guide-reverse-outcome");
    const secondConnection = createDatabaseConnection(environment);
    expect(secondConnection.pool).not.toBe(connection.pool);
    let releaseSuccess = () => {};
    let releaseInvalid = () => {};
    const successGate = new Promise<void>((resolve) => {
      releaseSuccess = resolve;
    });
    const invalidGate = new Promise<void>((resolve) => {
      releaseInvalid = resolve;
    });
    const calls: string[] = [];
    const makeAdapter = (
      fixture: "success" | "invalid_schema",
      gate: Promise<void>,
    ) => {
      const delegate = createFakeModelAdapter({ fixture });
      return createRecordedModelAdapter({
        adapter: {
          invoke: async (request, signal, invocation) => {
            calls.push(request.operationId);
            await gate;
            return delegate.invoke(request, signal, invocation);
          },
        },
        profile: {
          provider: "fake",
          requestedModelForTask: () => "fake/emorapy-v0",
          reasoningEffortForTask: () => "none",
          store: false,
        },
        fixtureNamespace: harness.fixtureNamespace,
        writer: createDatabaseModelExecutionReceiptWriter(connection.database),
      });
    };
    const successService = createSharedGuideInterventionService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      now: () => currentTime,
      modelAdapterFactory: () => makeAdapter("success", successGate),
    });
    const invalidService = createSharedGuideInterventionService({
      database: secondConnection.database,
      fixtureNamespace: harness.fixtureNamespace,
      now: () => currentTime,
      modelAdapterFactory: () => makeAdapter("invalid_schema", invalidGate),
    });
    let success: Promise<unknown> | undefined;
    let invalid: Promise<unknown> | undefined;
    try {
      const selectedMessageId = randomUUID();
      const selected = await harness.room.sendMessage(
        harness.daniel.id,
        harness.caseId,
        {
          text: "A fictional selected message.",
          clientMessageId: selectedMessageId,
          expectedRoomVersion: harness.guide.room.roomVersion,
          idempotencyKey: "guide-reverse-outcome-selected",
        },
      );
      const invocation = await prepareSelectedGuideInvocation(
        harness,
        harness.maya.id,
        selectedMessageId,
        1,
        selected.room.roomVersion,
        "guide-reverse-outcome",
      );
      const [operation] = await connection.database
        .select()
        .from(aiInterventions)
        .where(
          and(
            eq(aiInterventions.fixtureNamespace, harness.fixtureNamespace),
            eq(
              aiInterventions.directMentionMessageId,
              invocation.directMentionMessageId,
            ),
          ),
        );
      if (!operation) throw new Error("Expected prepared Guide operation.");
      const beforeMessages = await connection.database
        .select({ id: roomMessages.id })
        .from(roomMessages)
        .where(
          and(
            eq(roomMessages.fixtureNamespace, harness.fixtureNamespace),
            eq(roomMessages.caseId, harness.caseId),
            eq(roomMessages.authorType, "shared_facilitator"),
          ),
        );
      const request = {
        directMentionMessageId: invocation.directMentionMessageId,
        selectedMessageId,
        expectedRoomVersion: invocation.prepared.room.roomVersion,
        expectedCharterVersion: invocation.prepared.room.charter.version,
      };
      success = successService.request(harness.maya.id, harness.caseId, {
        ...request,
        idempotencyKey: "guide-reverse-success",
      });
      invalid = invalidService.request(harness.maya.id, harness.caseId, {
        ...request,
        idempotencyKey: "guide-reverse-invalid",
      });
      const successOutcome = success.then(
        (value) => ({ status: "fulfilled" as const, value }),
        (error: unknown) => ({ status: "rejected" as const, error }),
      );
      const invalidOutcome = invalid.then(
        (value) => ({ status: "fulfilled" as const, value }),
        (error: unknown) => ({ status: "rejected" as const, error }),
      );
      await expect.poll(() => calls.length, { timeout: 5_000 }).toBe(2);
      expect(calls).toEqual([operation.id, operation.id]);

      releaseSuccess();
      const successResult = await successOutcome;
      expect(successResult.status).toBe("fulfilled");
      const [displayed] = await connection.database
        .select()
        .from(aiInterventions)
        .where(eq(aiInterventions.id, operation.id));
      expect(displayed?.status).toBe("displayed");
      const displayMessageId = displayed?.displayMessageId;
      if (!displayMessageId)
        throw new Error("Expected linked display message.");

      releaseInvalid();
      const late = await invalidOutcome;
      const [finalOperation] = await connection.database
        .select()
        .from(aiInterventions)
        .where(eq(aiInterventions.id, operation.id));
      const messages = await connection.database
        .select({ id: roomMessages.id })
        .from(roomMessages)
        .where(
          and(
            eq(roomMessages.fixtureNamespace, harness.fixtureNamespace),
            eq(roomMessages.caseId, harness.caseId),
            eq(roomMessages.authorType, "shared_facilitator"),
          ),
        );
      const events = await connection.database
        .select()
        .from(roomDomainEvents)
        .where(
          and(
            eq(roomDomainEvents.fixtureNamespace, harness.fixtureNamespace),
            eq(roomDomainEvents.caseId, harness.caseId),
            eq(roomDomainEvents.messageId, displayMessageId),
          ),
        );
      const receipts = await connection.database
        .select()
        .from(modelExecutionReceipts)
        .where(
          and(
            eq(
              modelExecutionReceipts.fixtureNamespace,
              harness.fixtureNamespace,
            ),
            eq(modelExecutionReceipts.operationId, operation.id),
          ),
        );
      expect(late).toMatchObject({ status: "fulfilled", value: null });
      expect(finalOperation).toMatchObject({
        status: "displayed",
        displayMessageId,
      });
      expect(
        messages.filter(
          (row) => !beforeMessages.some((before) => before.id === row.id),
        ),
      ).toEqual([{ id: displayMessageId }]);
      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({
        eventType: "room_message.saved",
        messageId: displayMessageId,
      });
      expect(receipts).toHaveLength(2);
      expect(receipts.every((receipt) => receipt.provider === "fake")).toBe(
        true,
      );
    } finally {
      releaseSuccess();
      releaseInvalid();
      await Promise.allSettled([success, invalid].filter(Boolean));
      await secondConnection.close();
    }
  }, 20_000);

  it.each(["maya", "daniel"] as const)(
    "[EMO-ACTIVE-067] projects a terminal Guide request as nonrecoverable to both participants when %s requested it",
    async (speaker) => {
      const harness = await createGuideHarness(`guide-status-${speaker}`);
      const actor = harness[speaker];
      const partner = harness[speaker === "maya" ? "daniel" : "maya"];
      const selectedMessageId = randomUUID();
      const selected = await harness.room.sendMessage(
        partner.id,
        harness.caseId,
        {
          text: "I may have misunderstood why the plan changed.",
          clientMessageId: selectedMessageId,
          expectedRoomVersion: harness.guide.room.roomVersion,
          idempotencyKey: `guide-status-${speaker}-selected`,
        },
      );
      const invocation = await prepareSelectedGuideInvocation(
        harness,
        actor.id,
        selectedMessageId,
        1,
        selected.room.roomVersion,
        `guide-status-${speaker}`,
      );
      async function readBoth() {
        return Promise.all(
          [actor.id, partner.id].map(async (actorId) => {
            const room = await harness.room.getRoom(actorId, harness.caseId);
            return room.messages.find(
              (message) => message.id === invocation.directMentionMessageId,
            );
          }),
        );
      }
      const prepared = await readBoth();
      for (const [index, message] of prepared.entries()) {
        expect(message).toMatchObject({
          facilitatorRequestKind: "selected_message_clarification",
          facilitatorRequestStatus: "pending",
          isCurrentUser: index === 0,
        });
        // A pending Guide row does not prove whether execution has started.
        // Its absent recoverability field is not authorization to redispatch.
        expect(message).not.toHaveProperty("facilitatorRequestRecoverable");
      }

      let modelFactoryCalls = 0;
      const service = createSharedGuideInterventionService({
        database: connection.database,
        fixtureNamespace: harness.fixtureNamespace,
        now: () => currentTime,
        modelAdapterFactory: (fixture) => {
          modelFactoryCalls += 1;
          return createFakeModelAdapter({ fixture });
        },
      });
      const request = {
        directMentionMessageId: invocation.directMentionMessageId,
        selectedMessageId,
        expectedRoomVersion: invocation.prepared.room.roomVersion,
        expectedCharterVersion: 3,
        idempotencyKey: `guide-status-${speaker}-request`,
        fixture: "invalid_schema" as const,
      };
      await expect(
        service.request(actor.id, harness.caseId, request),
      ).resolves.toBeNull();
      expect(modelFactoryCalls).toBe(1);
      const operationBefore = await connection.database
        .select()
        .from(aiInterventions)
        .where(
          eq(
            aiInterventions.directMentionMessageId,
            invocation.directMentionMessageId,
          ),
        );
      expect(operationBefore).toHaveLength(1);
      expect(operationBefore[0]).toMatchObject({ status: "withheld" });
      for (const [index, message] of (await readBoth()).entries()) {
        expect(message).toMatchObject({
          facilitatorRequestKind: "selected_message_clarification",
          facilitatorRequestStatus: "withheld",
          facilitatorRequestRecoverable: false,
          isCurrentUser: index === 0,
          status: "saved",
        });
        expect(message).not.toHaveProperty("failureKind");
      }
      await expect(
        service.request(actor.id, harness.caseId, request),
      ).resolves.toBeNull();
      expect(modelFactoryCalls).toBe(1);
      expect(
        await connection.database
          .select()
          .from(aiInterventions)
          .where(
            eq(
              aiInterventions.directMentionMessageId,
              invocation.directMentionMessageId,
            ),
          ),
      ).toEqual(operationBefore);
      await expect(
        harness.room.getRoom(randomUUID(), harness.caseId),
      ).rejects.toMatchObject({ code: "not_found" });
    },
  );

  it.each(["maya", "daniel"] as const)(
    "[EMO-ACTIVE-073] only the %s invocation author can dispatch its pending Guide while both participants can read the displayed result",
    async (speaker) => {
      const harness = await createGuideHarness(
        `guide-pending-author-${speaker}`,
      );
      const owner = speaker === "maya" ? harness.maya : harness.daniel;
      const partner = speaker === "maya" ? harness.daniel : harness.maya;
      const selectedMessageId = randomUUID();
      const selected = await harness.room.sendMessage(
        partner.id,
        harness.caseId,
        {
          text: "A fictional eligible message written by the other participant.",
          clientMessageId: selectedMessageId,
          expectedRoomVersion: harness.guide.room.roomVersion,
          idempotencyKey: `guide-pending-${speaker}-selected`,
        },
      );
      const invocation = await prepareSelectedGuideInvocation(
        harness,
        owner.id,
        selectedMessageId,
        1,
        selected.room.roomVersion,
        `guide-pending-${speaker}`,
      );
      let adapterCalls = 0;
      const service = createSharedGuideInterventionService({
        database: connection.database,
        fixtureNamespace: harness.fixtureNamespace,
        now: () => currentTime,
        modelAdapterFactory: (fixture) => {
          adapterCalls += 1;
          return createFakeModelAdapter({ fixture });
        },
      });
      const request = {
        directMentionMessageId: invocation.directMentionMessageId,
        selectedMessageId,
        expectedRoomVersion: invocation.prepared.room.roomVersion,
        expectedCharterVersion: 3,
        idempotencyKey: `guide-pending-${speaker}-request`,
      };
      await expect(
        service.request(partner.id, harness.caseId, request),
      ).resolves.toBeNull();
      expect(adapterCalls).toBe(0);
      const [pending] = await connection.database
        .select({
          status: aiInterventions.status,
          actorUserId: aiInterventions.actorUserId,
          startedAt: aiInterventions.startedAt,
        })
        .from(aiInterventions)
        .where(
          eq(
            aiInterventions.directMentionMessageId,
            invocation.directMentionMessageId,
          ),
        );
      expect(pending).toMatchObject({
        status: "pending",
        actorUserId: owner.id,
        startedAt: null,
      });
      const saved = await service.request(owner.id, harness.caseId, request);
      expect(saved?.result.message.status).toBe("saved");
      expect(adapterCalls).toBe(1);
      const replay = await service.request(partner.id, harness.caseId, {
        ...request,
        expectedRoomVersion: saved!.result.roomVersion,
        idempotencyKey: `guide-pending-${speaker}-partner-replay`,
      });
      expect(replay?.receipt).toMatchObject({
        operationId: saved!.receipt.operationId,
        idempotencyStatus: "replayed",
      });
      expect(adapterCalls).toBe(1);
    },
  );

  it("[EMO-ACTIVE-073] does not dispatch a pending Guide with a mismatched stored initiator", async () => {
    const harness = await createGuideHarness(
      "guide-pending-mismatched-initiator",
    );
    const selectedMessageId = randomUUID();
    const selected = await harness.room.sendMessage(
      harness.daniel.id,
      harness.caseId,
      {
        text: "A fictional eligible message.",
        clientMessageId: selectedMessageId,
        expectedRoomVersion: harness.guide.room.roomVersion,
        idempotencyKey: "guide-pending-mismatched-selected",
      },
    );
    const invocation = await prepareSelectedGuideInvocation(
      harness,
      harness.maya.id,
      selectedMessageId,
      1,
      selected.room.roomVersion,
      "guide-pending-mismatched",
    );
    await connection.database
      .update(aiInterventions)
      .set({ actorUserId: harness.daniel.id })
      .where(
        eq(
          aiInterventions.directMentionMessageId,
          invocation.directMentionMessageId,
        ),
      );
    let adapterCalls = 0;
    const service = createSharedGuideInterventionService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      now: () => currentTime,
      modelAdapterFactory: (fixture) => {
        adapterCalls += 1;
        return createFakeModelAdapter({ fixture });
      },
    });
    await expect(
      service.request(harness.maya.id, harness.caseId, {
        directMentionMessageId: invocation.directMentionMessageId,
        selectedMessageId,
        expectedRoomVersion: invocation.prepared.room.roomVersion,
        expectedCharterVersion: 3,
        idempotencyKey: "guide-pending-mismatched-request",
      }),
    ).resolves.toBeNull();
    expect(adapterCalls).toBe(0);
  });

  it("[EMO-AI-INTERVENE-003][004][005][EMO-CON-CAPSULE-004][S10] commits one server-owned Guide clarification and invalidates it with its exact source", async () => {
    const harness = await createGuideHarness("guide-clarification");
    const service = createSharedGuideInterventionService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      now: () => currentTime,
    });
    const first = await harness.room.sendMessage(
      harness.maya.id,
      harness.caseId,
      {
        text: "We both know you did not care about dinner.",
        clientMessageId: randomUUID(),
        expectedRoomVersion: harness.guide.room.roomVersion,
        idempotencyKey: "guide-clarification-first",
      },
    );
    await harness.room.sendMessage(harness.daniel.id, harness.caseId, {
      text: "I do not agree that my intent is established.",
      clientMessageId: randomUUID(),
      expectedRoomVersion: first.room.roomVersion,
      idempotencyKey: "guide-clarification-response",
    });
    const selectedMessageId = randomUUID();
    const boundary = await harness.room.sendMessage(
      harness.maya.id,
      harness.caseId,
      {
        text: "It is a fact that you did not care about dinner.",
        clientMessageId: selectedMessageId,
        expectedRoomVersion: first.room.roomVersion + 1,
        idempotencyKey: "guide-clarification-boundary",
      },
    );
    const invocation = await prepareSelectedGuideInvocation(
      harness,
      harness.daniel.id,
      selectedMessageId,
      1,
      boundary.room.roomVersion,
      "guide-clarification",
    );
    const [preparedOperation] = await connection.database
      .select()
      .from(aiInterventions)
      .where(
        eq(
          aiInterventions.directMentionMessageId,
          invocation.directMentionMessageId,
        ),
      );
    expect(preparedOperation).toMatchObject({
      status: "pending",
      taskId: "AI-SHR-INTERVENE-001",
      actorUserId: harness.daniel.id,
      directMentionMessageId: invocation.directMentionMessageId,
      boundaryMessageId: selectedMessageId,
      boundaryRoomVersion: invocation.prepared.room.roomVersion,
    });
    if (!preparedOperation || preparedOperation.manifestId === null) {
      throw new Error(
        "Expected the prepared legacy operation to retain its manifest",
      );
    }
    const preparedManifestId = preparedOperation.manifestId;
    const preparedManifestItems = await connection.database
      .select({ roomMessageId: decisionCoreManifestItems.roomMessageId })
      .from(decisionCoreManifestItems)
      .where(eq(decisionCoreManifestItems.manifestId, preparedManifestId));
    expect(preparedManifestItems).toContainEqual({
      roomMessageId: selectedMessageId,
    });
    expect(preparedManifestItems).not.toContainEqual({
      roomMessageId: invocation.directMentionMessageId,
    });
    for (const actorUserId of [harness.maya.id, harness.daniel.id]) {
      const preparedRoom = await harness.room.getRoom(
        actorUserId,
        harness.caseId,
      );
      expect(
        preparedRoom.messages.find(
          (message) => message.id === invocation.directMentionMessageId,
        ),
      ).toMatchObject({
        facilitatorRequested: true,
        facilitatorRequestKind: "selected_message_clarification",
        exactContextLinks: [
          {
            kind: "reply",
            messageId: selectedMessageId,
            messageVersion: 1,
          },
        ],
      });
    }

    const created = await service.request(harness.daniel.id, harness.caseId, {
      directMentionMessageId: invocation.directMentionMessageId,
      selectedMessageId,
      expectedRoomVersion: invocation.prepared.room.roomVersion,
      expectedCharterVersion: 3,
      idempotencyKey: "guide-clarification-request",
    });
    if (!created) throw new Error("Expected a displayed Guide intervention.");
    expect(created).toMatchObject({
      result: {
        roomVersion: invocation.prepared.room.roomVersion + 1,
        message: {
          authorType: "shared_facilitator",
          isCurrentUser: false,
          intervention: {
            triggerId: "clarify_fact_perspective_boundary",
            charterRuleId: "guide_selected_message_v1",
            charterMode: "guide",
            timing: "participant_request",
            requestedByDisplayName: harness.daniel.displayName,
            moduleOffer: null,
          },
        },
      },
      receipt: {
        commandType: "shared_guide_intervention.request",
        idempotencyStatus: "created",
      },
    });
    expect(
      created.result.message.intervention.sources.filter(
        (source) => source.authority === "shared_human_message",
      ),
    ).toHaveLength(1);
    const directService = createSharedInterventionService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      now: () => currentTime,
    });
    await expect(
      directService.request(harness.daniel.id, harness.caseId, {
        directMentionMessageId: invocation.directMentionMessageId,
        expectedRoomVersion: created.result.roomVersion,
        expectedCharterVersion: 3,
        idempotencyKey: "guide-clarification-wrong-direct-route",
      }),
    ).rejects.toMatchObject({ code: "conflict" });

    const [operation] = await connection.database
      .select()
      .from(aiInterventions)
      .where(eq(aiInterventions.caseId, harness.caseId));
    expect(operation).toMatchObject({
      initiatorType: "participant",
      actorUserId: harness.daniel.id,
      directMentionMessageId: invocation.directMentionMessageId,
      triggerType: "clarify_fact_perspective_boundary",
      boundaryRoomVersion: invocation.prepared.room.roomVersion,
      boundaryEligibleAt: null,
      status: "displayed",
    });
    if (!operation) throw new Error("Expected the persisted Guide operation.");
    expect(operation?.triggerCandidateKey).toMatch(/^[a-f0-9]{64}$/);

    const source = harness.generated.result.frame.sources.find(
      (candidate) => candidate.sourceUserId === harness.maya.id,
    );
    if (!source) throw new Error("Expected Maya's exact shared source.");
    const sourceService = createSharedSourceService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      now: () => new Date(currentTime.getTime() + 1_000),
    });
    const changed = await sourceService.change(
      harness.maya.id,
      harness.caseId,
      source.claimId,
      {
        action: "correct",
        exactText: "The dinner-plan change felt abrupt to me.",
        claimType: "perspective",
        expectedClaimVersion: source.sourceVersion,
        expectedSourceCapsuleVersion: source.sourceCapsuleVersion,
        expectedRoomVersion: created.result.roomVersion,
        idempotencyKey: "guide-clarification-source-correction",
      },
    );
    expect(changed.change).toMatchObject({
      invalidatedFrame: true,
      invalidatedInterventionCount: 1,
    });
    const [invalidatedGuide] = await connection.database
      .select({
        status: aiInterventions.status,
        invalidatedByOperationId: aiInterventions.invalidatedByOperationId,
      })
      .from(aiInterventions)
      .where(eq(aiInterventions.id, operation.id));
    expect(invalidatedGuide).toEqual({
      status: "invalidated",
      invalidatedByOperationId: changed.change.operationId,
    });
    const dependencies = await connection.database
      .select({
        invalidatedByOperationId:
          aiInterventionDependencies.invalidatedByOperationId,
      })
      .from(aiInterventionDependencies)
      .where(eq(aiInterventionDependencies.interventionId, operation.id));
    expect(dependencies.length).toBeGreaterThanOrEqual(2);
    expect(
      dependencies.every(
        (dependency) =>
          dependency.invalidatedByOperationId === changed.change.operationId,
      ),
    ).toBe(true);
    const [invalidatedMessage] = await connection.database
      .select({
        invalidatedByOperationId: roomMessages.invalidatedByOperationId,
      })
      .from(roomMessages)
      .where(eq(roomMessages.id, created.result.message.id));
    expect(invalidatedMessage).toEqual({
      invalidatedByOperationId: changed.change.operationId,
    });
    const room = await harness.room.getRoom(harness.maya.id, harness.caseId);
    expect(room.sharedFrame).toBeNull();
    expect(
      room.messages.some((message) => message.id === created.result.message.id),
    ).toBe(false);
  });

  it("[EMO-MEM-PUBLIC-RUN-030] keeps a persisted schema-v1 fixed-trigger Guide row readable as historical output", async () => {
    const harness = await createGuideHarness("legacy-guide-readback");
    const firstMessageId = randomUUID();
    const first = await harness.room.sendMessage(
      harness.maya.id,
      harness.caseId,
      {
        text: "We both know you did not care about dinner.",
        clientMessageId: firstMessageId,
        expectedRoomVersion: harness.guide.room.roomVersion,
        idempotencyKey: "legacy-guide-readback-first",
      },
    );
    const boundaryMessageId = randomUUID();
    const boundary = await harness.room.sendMessage(
      harness.maya.id,
      harness.caseId,
      {
        text: "It is a fact that you did not care about dinner.",
        clientMessageId: boundaryMessageId,
        expectedRoomVersion: first.room.roomVersion,
        idempotencyKey: "legacy-guide-readback-boundary",
      },
    );
    const evidenceMessages = [
      {
        id: firstMessageId,
        version: 1,
        authorUserId: harness.maya.id,
        text: "We both know you did not care about dinner.",
        roomVersion: first.room.roomVersion,
      },
      {
        id: boundaryMessageId,
        version: 1,
        authorUserId: harness.maya.id,
        text: "It is a fact that you did not care about dinner.",
        roomVersion: boundary.room.roomVersion,
      },
    ];
    const candidate = detectGuideTriggerCandidate({
      approvedTriggerIds: ["clarify_fact_perspective_boundary"],
      participantUserIds: [harness.maya.id, harness.daniel.id],
      messages: evidenceMessages,
    });
    if (!candidate) throw new Error("Expected the historical Guide candidate.");
    const frame = harness.generated.result.frame;
    const frameCandidates = await readExactInterventionFrameCandidates(
      connection.database,
      harness.fixtureNamespace,
      harness.caseId,
      frame,
    );
    const operationId = randomUUID();
    const compiled = compileGuideInterventionDecisionCore({
      operationId,
      caseId: harness.caseId,
      roomVersion: boundary.room.roomVersion,
      charterVersion: 3,
      charterMode: "guide",
      participantUserIds: [harness.maya.id, harness.daniel.id],
      currentFrameId: frame.id,
      currentFrameManifestHash: frame.manifestHash,
      candidates: frameCandidates,
      guideCandidate: candidate,
    });
    const [charter] = await connection.database
      .select({ id: roomCharterVersions.id })
      .from(roomCharterVersions)
      .where(
        and(
          eq(roomCharterVersions.caseId, harness.caseId),
          eq(roomCharterVersions.version, 3),
          eq(roomCharterVersions.fixtureNamespace, harness.fixtureNamespace),
        ),
      )
      .limit(1);
    if (!charter) throw new Error("Expected the historical Guide charter.");
    const manifestId = randomUUID();
    const displayMessageId = randomUUID();
    const displayText =
      "What was observed directly, and what meaning is still uncertain?";
    const sourceIds = compiled.items.map((item) => item.sourceId);
    const legacyOutput = {
      schemaVersion: "1",
      outputType: "facilitator_intervention",
      userVisibleText: displayText,
      sourceIds,
      uncertainties: ["Intent remains unknown."],
      proposedActions: ["continue_without_ai"],
      safetyCheckRequested: false,
      intervention: {
        sourceIds,
        triggerId: candidate.triggerId,
        charterRuleId: "guide_trigger_v1",
        outputType: "clarification",
        userVisibleText: displayText,
      },
      rationale:
        "The historical Guide charter permitted this exact trigger after a stable conversational boundary.",
    };
    const sourceTimeSourceSetDigest = sharedAiSourceTimeSourceSetDigest(
      compiled.items
        .filter((item) => item.subjectType === "room_message")
        .map((item) => ({
          messageId: item.roomMessageId,
          messageVersion: item.sourceVersion,
          sourceAuthorFutureUseVersion: 1,
        })),
    );

    await connection.database.transaction(async (transaction) => {
      await transaction.insert(decisionCoreManifests).values({
        id: manifestId,
        caseId: harness.caseId,
        operationId,
        taskId: "AI-SHR-INTERVENE-001",
        roomVersion: boundary.room.roomVersion,
        charterVersionId: charter.id,
        charterVersion: 3,
        charterMode: "guide",
        manifestHash: compiled.manifestHash,
        initiatorType: "server_policy",
        createdByUserId: null,
        createdAt: currentTime,
        fixtureNamespace: harness.fixtureNamespace,
      });
      await transaction.insert(decisionCoreManifestItems).values(
        compiled.items.map((item) => ({
          manifestId,
          ordinal: item.ordinal,
          subjectType: item.subjectType,
          sourceId: item.sourceId,
          sourceVersion: item.sourceVersion,
          sourceUserId: item.sourceUserId,
          claimId: item.subjectType === "shared_claim" ? item.claimId : null,
          claimVersion:
            item.subjectType === "shared_claim" ? item.claimVersion : null,
          roomMessageId:
            item.subjectType === "room_message" ? item.roomMessageId : null,
          authority: item.authority,
          contentHash: item.contentHash,
        })),
      );
      await transaction.insert(roomMessages).values({
        id: displayMessageId,
        caseId: harness.caseId,
        roomId: boundary.room.roomId,
        authorType: "shared_facilitator",
        authorUserId: null,
        messageType: "facilitator_intervention",
        displayContent: displayText,
        clientMessageId: null,
        roomVersion: boundary.room.roomVersion + 1,
        status: "saved",
        version: 1,
        createdAt: currentTime,
        fixtureNamespace: harness.fixtureNamespace,
      });
      await transaction.insert(aiInterventions).values({
        id: operationId,
        caseId: harness.caseId,
        initiatorType: "server_policy",
        actorUserId: null,
        directMentionMessageId: null,
        idempotencyKey: "legacy-guide-readback-operation",
        requestFingerprint: createHash("sha256")
          .update("legacy-guide-readback-operation")
          .digest("hex"),
        triggerType: candidate.triggerId,
        triggerCandidateKey: candidate.candidateKey,
        boundaryMessageId: candidate.boundaryMessageId,
        boundaryRoomVersion: candidate.boundaryRoomVersion,
        boundaryEligibleAt: currentTime,
        charterVersionId: charter.id,
        charterVersion: 3,
        manifestId,
        taskId: "AI-SHR-INTERVENE-001",
        taskVersion: "1.0.0",
        promptVersion: "p1",
        schemaVersion: "1",
        sourceTimeCompatibilityRevision:
          sharedAiSourceTimeCompatibilityRevision,
        sourceTimeSelectorRevision: sharedAiSourceTimeSelectorRevision,
        sourceTimeSourceSetDigest,
        output: legacyOutput,
        status: "displayed",
        failureKind: null,
        returnedModel: "fake/emorapy-v0",
        latencyMs: 1,
        displayMessageId,
        createdAt: currentTime,
        completedAt: currentTime,
        fixtureNamespace: harness.fixtureNamespace,
      });
    });

    await expect(
      readDisplayedInterventionUsing(
        connection.database,
        harness.fixtureNamespace,
        harness.caseId,
        displayMessageId,
        displayText,
        frame,
      ),
    ).resolves.toMatchObject({
      triggerId: "clarify_fact_perspective_boundary",
      charterRuleId: "guide_trigger_v1",
      timing: "conversational_boundary",
      requestedByDisplayName: null,
    });
  });

  it("[EMO-AI-INTERVENE-003][S10] keeps ordinary messages model-silent and Perspective Exchange participant-proposed", async () => {
    const guide = await createGuideHarness("guide-human-first");
    const ordinary = await guide.room.sendMessage(guide.maya.id, guide.caseId, {
      text: "I would like to keep this conversation between us for now.",
      clientMessageId: randomUUID(),
      expectedRoomVersion: guide.guide.room.roomVersion,
      idempotencyKey: "guide-human-first-message",
    });
    expect(ordinary.room.availableActions).toEqual(
      expect.arrayContaining([
        "request_guide_clarification",
        "propose_perspective_exchange",
      ]),
    );
    expect(
      await connection.database
        .select()
        .from(aiInterventions)
        .where(eq(aiInterventions.caseId, guide.caseId)),
    ).toEqual([]);

    const mention = await createDirectMentionHarness(
      "perspective-exchange-mention-independent",
    );
    const mentionRoom = await mention.room.getRoom(
      mention.maya.id,
      mention.caseId,
    );
    expect(mentionRoom.availableActions).toContain(
      "propose_perspective_exchange",
    );
    expect(mentionRoom.availableActions).not.toContain(
      "request_guide_clarification",
    );
  });

  it("[EMO-AI-INTERVENE-003][004] rejects foreign, stale, and non-Guide selected-message requests before model invocation", async () => {
    const harness = await createGuideHarness("guide-request-denials");
    const selectedMessageId = randomUUID();
    const selected = await harness.room.sendMessage(
      harness.maya.id,
      harness.caseId,
      {
        text: "I interpreted the changed plan as a sign that I did not matter.",
        clientMessageId: selectedMessageId,
        expectedRoomVersion: harness.guide.room.roomVersion,
        idempotencyKey: "guide-request-denials-message",
      },
    );
    const invocation = await prepareSelectedGuideInvocation(
      harness,
      harness.maya.id,
      selectedMessageId,
      1,
      selected.room.roomVersion,
      "guide-request-denials",
    );
    let modelFactoryCalls = 0;
    const service = createSharedGuideInterventionService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      now: () => currentTime,
      modelAdapterFactory: (fixture) => {
        modelFactoryCalls += 1;
        return createFakeModelAdapter({ fixture });
      },
    });

    await expect(
      service.request(harness.maya.id, harness.caseId, {
        directMentionMessageId: invocation.directMentionMessageId,
        selectedMessageId,
        expectedRoomVersion: invocation.prepared.room.roomVersion - 1,
        expectedCharterVersion: 3,
        idempotencyKey: "guide-request-denials-stale",
      }),
    ).rejects.toMatchObject({ code: "stale_version" });

    const foreign = await createGuideHarness("guide-request-foreign");
    const foreignMessageId = randomUUID();
    const foreignMessage = await foreign.room.sendMessage(
      foreign.maya.id,
      foreign.caseId,
      {
        text: "This message belongs to a different Room.",
        clientMessageId: foreignMessageId,
        expectedRoomVersion: foreign.guide.room.roomVersion,
        idempotencyKey: "guide-request-foreign-message",
      },
    );
    expect(foreignMessage.room.roomVersion).toBeGreaterThan(0);
    await expect(
      service.request(harness.daniel.id, harness.caseId, {
        directMentionMessageId: invocation.directMentionMessageId,
        selectedMessageId: foreignMessageId,
        expectedRoomVersion: invocation.prepared.room.roomVersion,
        expectedCharterVersion: 3,
        idempotencyKey: "guide-request-denials-foreign",
      }),
    ).resolves.toBeNull();

    const mention = await createDirectMentionHarness("guide-request-mention");
    const mentionMessageId = randomUUID();
    const mentionMessage = await mention.room.sendMessage(
      mention.maya.id,
      mention.caseId,
      {
        text: "This remains an ordinary message in Mention mode.",
        clientMessageId: mentionMessageId,
        expectedRoomVersion: mention.generated.result.roomVersion,
        idempotencyKey: "guide-request-mention-message",
      },
    );
    const mentionService = createSharedGuideInterventionService({
      database: connection.database,
      fixtureNamespace: mention.fixtureNamespace,
      now: () => currentTime,
      modelAdapterFactory: (fixture) => {
        modelFactoryCalls += 1;
        return createFakeModelAdapter({ fixture });
      },
    });
    await expect(
      mentionService.request(mention.maya.id, mention.caseId, {
        directMentionMessageId: randomUUID(),
        selectedMessageId: mentionMessageId,
        expectedRoomVersion: mentionMessage.room.roomVersion,
        expectedCharterVersion: 2,
        idempotencyKey: "guide-request-denials-mention",
      }),
    ).resolves.toBeNull();
    expect(modelFactoryCalls).toBe(0);
  });

  it("[UX-003C3A][EMO-CTX-SHR-SOURCE-006] invalidates a prepared Guide operation when its visible invocation is withdrawn", async () => {
    const harness = await createGuideHarness("guide-invocation-withdrawal");
    const selectedMessageId = randomUUID();
    const selected = await harness.room.sendMessage(
      harness.daniel.id,
      harness.caseId,
      {
        text: "I may be treating the delayed reply as proof of intent.",
        clientMessageId: selectedMessageId,
        expectedRoomVersion: harness.guide.room.roomVersion,
        idempotencyKey: "guide-invocation-withdrawal-source",
      },
    );
    const invocation = await prepareSelectedGuideInvocation(
      harness,
      harness.maya.id,
      selectedMessageId,
      1,
      selected.room.roomVersion,
      "guide-invocation-withdrawal",
    );
    const futureUse = createRoomMessageFutureAiUseService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      now: () => currentTime,
    });
    const withdrawn = await futureUse.withdrawFutureUse(
      harness.maya.id,
      harness.caseId,
      invocation.directMentionMessageId,
      {
        expectedMessageVersion: 1,
        expectedFutureUseVersion: 1,
        expectedFutureUseState: "eligible",
        expectedCompatibilityRevision: sharedAiSourceTimeCompatibilityRevision,
        idempotencyKey: "guide-invocation-withdrawal-command",
      },
    );
    expect(withdrawn.withdrawal.invalidatedPendingOperationCount).toBe(1);
    let modelFactoryCalls = 0;
    const service = createSharedGuideInterventionService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      now: () => currentTime,
      modelAdapterFactory: (fixture) => {
        modelFactoryCalls += 1;
        return createFakeModelAdapter({ fixture });
      },
    });
    await expect(
      service.request(harness.daniel.id, harness.caseId, {
        directMentionMessageId: invocation.directMentionMessageId,
        selectedMessageId,
        expectedRoomVersion: invocation.prepared.room.roomVersion,
        expectedCharterVersion: 3,
        idempotencyKey: "guide-invocation-withdrawal-execution",
      }),
    ).resolves.toBeNull();
    expect(modelFactoryCalls).toBe(0);
    await expect(
      connection.database
        .select({
          status: aiInterventions.status,
          failureKind: aiInterventions.failureKind,
        })
        .from(aiInterventions)
        .where(eq(aiInterventions.caseId, harness.caseId)),
    ).resolves.toEqual([
      { status: "withheld", failureKind: "context_revoked" },
    ]);
  });

  it("[EMO-FAIL-002][005] withholds selected-message Guide output when authority changes during model work or output fails", async () => {
    const boundaryHarness = await createGuideHarness("guide-boundary-change");
    const selectedMessageId = randomUUID();
    const boundary = await boundaryHarness.room.sendMessage(
      boundaryHarness.maya.id,
      boundaryHarness.caseId,
      {
        text: "I took the missed dinner to mean that I did not matter.",
        clientMessageId: selectedMessageId,
        expectedRoomVersion: boundaryHarness.guide.room.roomVersion,
        idempotencyKey: "guide-boundary-change-selected",
      },
    );
    const boundaryInvocation = await prepareSelectedGuideInvocation(
      boundaryHarness,
      boundaryHarness.maya.id,
      selectedMessageId,
      1,
      boundary.room.roomVersion,
      "guide-boundary-change",
    );
    const boundaryService = createSharedGuideInterventionService({
      database: connection.database,
      fixtureNamespace: boundaryHarness.fixtureNamespace,
      now: () => currentTime,
      modelAdapterFactory: (fixture) =>
        createFakeModelAdapter({
          fixture,
          beforeComplete: async () => {
            await boundaryHarness.room.sendMessage(
              boundaryHarness.daniel.id,
              boundaryHarness.caseId,
              {
                text: "A newer human message changes the Room authority version.",
                clientMessageId: randomUUID(),
                expectedRoomVersion:
                  boundaryInvocation.prepared.room.roomVersion,
                idempotencyKey: "guide-boundary-change-later",
              },
            );
          },
        }),
    });
    await expect(
      boundaryService.request(boundaryHarness.maya.id, boundaryHarness.caseId, {
        directMentionMessageId: boundaryInvocation.directMentionMessageId,
        selectedMessageId,
        expectedRoomVersion: boundaryInvocation.prepared.room.roomVersion,
        expectedCharterVersion: 3,
        idempotencyKey: "guide-boundary-change-request",
        fixture: "delayed_success",
      }),
    ).resolves.toBeNull();

    const failureHarness = await createGuideHarness("guide-model-failure");
    const failedMessageId = randomUUID();
    const failedBoundary = await failureHarness.room.sendMessage(
      failureHarness.daniel.id,
      failureHarness.caseId,
      {
        text: "I assumed the silence meant you wanted to end the discussion.",
        clientMessageId: failedMessageId,
        expectedRoomVersion: failureHarness.guide.room.roomVersion,
        idempotencyKey: "guide-model-failure-selected",
      },
    );
    const failureInvocation = await prepareSelectedGuideInvocation(
      failureHarness,
      failureHarness.maya.id,
      failedMessageId,
      1,
      failedBoundary.room.roomVersion,
      "guide-model-failure",
    );
    const failureService = createSharedGuideInterventionService({
      database: connection.database,
      fixtureNamespace: failureHarness.fixtureNamespace,
      now: () => currentTime,
    });
    await expect(
      failureService.request(failureHarness.maya.id, failureHarness.caseId, {
        directMentionMessageId: failureInvocation.directMentionMessageId,
        selectedMessageId: failedMessageId,
        expectedRoomVersion: failureInvocation.prepared.room.roomVersion,
        expectedCharterVersion: 3,
        idempotencyKey: "guide-model-failure-request",
        fixture: "invalid_schema",
      }),
    ).resolves.toBeNull();

    for (const harness of [boundaryHarness, failureHarness]) {
      const [operation] = await connection.database
        .select()
        .from(aiInterventions)
        .where(eq(aiInterventions.caseId, harness.caseId));
      expect(operation).toMatchObject({
        status: "withheld",
        output: null,
        returnedModel: null,
        latencyMs: null,
        displayMessageId: null,
      });
      const room = await harness.room.getRoom(harness.maya.id, harness.caseId);
      expect(
        room.messages.some(
          (message) => message.authorType === "shared_facilitator",
        ),
      ).toBe(false);
    }
  });

  it("[EMO-CON-CAPSULE-004][EMO-AI-004] withholds a Guide response when an exact frame source is withdrawn during model work", async () => {
    const harness = await createGuideHarness("guide-source-withdrawal");
    const first = await harness.room.sendMessage(
      harness.maya.id,
      harness.caseId,
      {
        text: "I would like a structured perspective exchange.",
        clientMessageId: randomUUID(),
        expectedRoomVersion: harness.guide.room.roomVersion,
        idempotencyKey: "guide-source-withdrawal-maya",
      },
    );
    const selectedMessageId = randomUUID();
    const boundary = await harness.room.sendMessage(
      harness.daniel.id,
      harness.caseId,
      {
        text: "I want a structured perspective exchange.",
        clientMessageId: selectedMessageId,
        expectedRoomVersion: first.room.roomVersion,
        idempotencyKey: "guide-source-withdrawal-daniel",
      },
    );
    const invocation = await prepareSelectedGuideInvocation(
      harness,
      harness.maya.id,
      selectedMessageId,
      1,
      boundary.room.roomVersion,
      "guide-source-withdrawal",
    );
    let withdrawalError: unknown;
    const service = createSharedGuideInterventionService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      now: () => currentTime,
      modelAdapterFactory: (fixture) =>
        createFakeModelAdapter({
          fixture,
          beforeComplete: async () => {
            try {
              const [approval] = await connection.database
                .select()
                .from(capsuleConsentRecords)
                .where(
                  and(
                    eq(
                      capsuleConsentRecords.capsuleId,
                      harness.mayaPath.exactCapsule.id,
                    ),
                    eq(capsuleConsentRecords.decision, "source_approve"),
                  ),
                );
              if (!approval) throw new Error("Expected source approval.");
              await connection.database.insert(capsuleConsentRecords).values({
                ...approval,
                id: randomUUID(),
                decision: "withdraw",
                operationId: randomUUID(),
                createdAt: currentTime,
              });
            } catch (error) {
              withdrawalError = error;
            }
          },
        }),
    });

    await expect(
      service.request(harness.maya.id, harness.caseId, {
        directMentionMessageId: invocation.directMentionMessageId,
        selectedMessageId,
        expectedRoomVersion: invocation.prepared.room.roomVersion,
        expectedCharterVersion: 3,
        idempotencyKey: "guide-source-withdrawal-request",
        fixture: "revoked_context",
      }),
    ).resolves.toBeNull();
    expect(withdrawalError).toBeUndefined();
    const [operation] = await connection.database
      .select({
        status: aiInterventions.status,
        failureKind: aiInterventions.failureKind,
        output: aiInterventions.output,
        displayMessageId: aiInterventions.displayMessageId,
      })
      .from(aiInterventions)
      .where(eq(aiInterventions.caseId, harness.caseId));
    expect(operation).toEqual({
      status: "withheld",
      failureKind: "context_revoked",
      output: null,
      displayMessageId: null,
    });
    const room = await harness.room.getRoom(harness.daniel.id, harness.caseId);
    expect(
      room.messages.some(
        (message) => message.authorType === "shared_facilitator",
      ),
    ).toBe(false);
  });

  it("[EMO-AI-INTERVENE-004][EMO-FAIL-005] deduplicates a selected message across principals and preserves requester attribution", async () => {
    const harness = await createGuideHarness("guide-request-replay");
    const selectedMessageId = randomUUID();
    const selected = await harness.room.sendMessage(
      harness.daniel.id,
      harness.caseId,
      {
        text: "I read the late reply as a sign that the plan was unimportant.",
        clientMessageId: selectedMessageId,
        expectedRoomVersion: harness.guide.room.roomVersion,
        idempotencyKey: "guide-request-replay-message",
      },
    );
    const invocation = await prepareSelectedGuideInvocation(
      harness,
      harness.maya.id,
      selectedMessageId,
      1,
      selected.room.roomVersion,
      "guide-request-replay",
    );
    const service = createSharedGuideInterventionService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      now: () => currentTime,
    });
    const created = await service.request(harness.maya.id, harness.caseId, {
      directMentionMessageId: invocation.directMentionMessageId,
      selectedMessageId,
      expectedRoomVersion: invocation.prepared.room.roomVersion,
      expectedCharterVersion: 3,
      idempotencyKey: "guide-request-replay-created",
    });
    if (!created)
      throw new Error("Expected the first Guide request to display.");
    const replayed = await service.request(harness.daniel.id, harness.caseId, {
      directMentionMessageId: invocation.directMentionMessageId,
      selectedMessageId,
      expectedRoomVersion: created.result.roomVersion,
      expectedCharterVersion: 3,
      idempotencyKey: "guide-request-replay-second-principal",
    });
    expect(replayed).toMatchObject({
      receipt: {
        operationId: created.receipt.operationId,
        idempotencyStatus: "replayed",
      },
      result: {
        message: {
          authorType: "shared_facilitator",
          intervention: {
            triggerId: "clarify_fact_perspective_boundary",
            timing: "participant_request",
            requestedByDisplayName: harness.maya.displayName,
          },
        },
      },
    });
    expect(
      await connection.database
        .select()
        .from(aiInterventions)
        .where(eq(aiInterventions.caseId, harness.caseId)),
    ).toHaveLength(1);
    const room = await harness.room.getRoom(harness.daniel.id, harness.caseId);
    expect(
      room.messages.filter(
        (message) => message.authorType === "shared_facilitator",
      ),
    ).toHaveLength(1);
  });

  it("[EMO-AI-004][NFR-PRIV-001] denies absent, ordinary, foreign, stale, pending, and Listen direct-Mention authority before model display", async () => {
    const absent = await createMentionRoomHarness("intervention-absent");
    const absentService = createSharedInterventionService({
      database: connection.database,
      fixtureNamespace: absent.fixtureNamespace,
      now: () => currentTime,
    });
    await expect(
      absentService.request(absent.maya.id, absent.caseId, {
        directMentionMessageId: randomUUID(),
        expectedRoomVersion: absent.approved.room.roomVersion,
        expectedCharterVersion: 2,
        idempotencyKey: "intervention-absent-request",
      }),
    ).rejects.toMatchObject({ code: "invalid_transition" });

    const harness = await createDirectMentionHarness("intervention-denials");
    const service = createSharedInterventionService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      now: () => currentTime,
    });
    const ordinaryId = randomUUID();
    const ordinary = await harness.room.sendMessage(
      harness.maya.id,
      harness.caseId,
      {
        text: "This is an ordinary human message.",
        clientMessageId: ordinaryId,
        expectedRoomVersion: harness.generated.result.roomVersion,
        idempotencyKey: "intervention-ordinary-message",
      },
    );
    await expect(
      service.request(harness.maya.id, harness.caseId, {
        directMentionMessageId: ordinaryId,
        expectedRoomVersion: ordinary.room.roomVersion,
        expectedCharterVersion: 2,
        idempotencyKey: "intervention-ordinary-request",
      }),
    ).rejects.toMatchObject({ code: "invalid_transition" });

    const mentionId = randomUUID();
    const mention = await harness.room.sendMessage(
      harness.maya.id,
      harness.caseId,
      {
        text: "@Emorapy, please clarify.",
        clientMessageId: mentionId,
        expectedRoomVersion: ordinary.room.roomVersion,
        facilitatorRequested: true,
        idempotencyKey: "intervention-denial-mention",
      },
    );
    await expect(
      service.request(harness.daniel.id, harness.caseId, {
        directMentionMessageId: mentionId,
        expectedRoomVersion: mention.room.roomVersion,
        expectedCharterVersion: 2,
        idempotencyKey: "intervention-foreign-request",
      }),
    ).rejects.toMatchObject({ code: "forbidden" });
    await expect(
      service.request(harness.maya.id, harness.caseId, {
        directMentionMessageId: mentionId,
        expectedRoomVersion: mention.room.roomVersion - 1,
        expectedCharterVersion: 2,
        idempotencyKey: "intervention-stale-request",
      }),
    ).rejects.toMatchObject({ code: "stale_version" });

    const pending = await harness.room.proposeCharter(
      harness.maya.id,
      harness.caseId,
      {
        mode: "guide",
        triggerIds: ["clarify_fact_perspective_boundary"],
        expectedRoomVersion: mention.room.roomVersion,
        expectedEffectiveCharterVersion: 2,
        expectedPendingCharterVersion: null,
        idempotencyKey: "intervention-pending-charter",
      },
    );
    const pendingMentionId = randomUUID();
    await expect(
      harness.room.sendMessage(harness.maya.id, harness.caseId, {
        text: "@Emorapy, do not answer under a pending charter.",
        clientMessageId: pendingMentionId,
        expectedRoomVersion: pending.room.roomVersion,
        facilitatorRequested: true,
        idempotencyKey: "intervention-pending-message",
      }),
    ).rejects.toMatchObject({ code: "charter_required" });

    const listen = await harness.room.proposeCharter(
      harness.daniel.id,
      harness.caseId,
      {
        mode: "listen",
        triggerIds: [],
        expectedRoomVersion: pending.room.roomVersion,
        expectedEffectiveCharterVersion: 2,
        expectedPendingCharterVersion: 3,
        idempotencyKey: "intervention-listen-charter",
      },
    );
    const listenMentionId = randomUUID();
    await expect(
      harness.room.sendMessage(harness.daniel.id, harness.caseId, {
        text: "@Emorapy, Listen mode must stay silent.",
        clientMessageId: listenMentionId,
        expectedRoomVersion: listen.room.roomVersion,
        facilitatorRequested: true,
        idempotencyKey: "intervention-listen-message",
      }),
    ).rejects.toMatchObject({ code: "charter_required" });
    const deniedOperations = await connection.database
      .select()
      .from(aiInterventions)
      .where(eq(aiInterventions.caseId, harness.caseId));
    expect(deniedOperations).toHaveLength(1);
    expect(deniedOperations[0]).toMatchObject({
      directMentionMessageId: mentionId,
      status: "withheld",
      failureKind: "authority_changed",
    });
  });

  it("[EMO-FAIL-005][EMO-AI-004] preserves every human Mention and persists content-free intervention failures without an AI message", async () => {
    const harness = await createDirectMentionHarness("intervention-failure");
    const service = createSharedInterventionService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      now: () => currentTime,
    });
    const failures = [
      ["refusal", "model_unavailable"],
      ["timeout", "delivery_unknown"],
      ["rate_limited", "rate_limited"],
      ["invalid_schema", "invalid_model_output"],
      ["extra_effect_field", "invalid_model_output"],
      ["wrong_provenance", "invalid_model_output"],
      ["hidden_content_canary", "invalid_model_output"],
      ["safety_signal", "safety_hold"],
    ] as const;
    let roomVersion = harness.generated.result.roomVersion;
    for (const [fixture, code] of failures) {
      const mentionId = randomUUID();
      const sent = await harness.room.sendMessage(
        harness.maya.id,
        harness.caseId,
        {
          text: `@Emorapy, fixture ${fixture} must preserve this message.`,
          clientMessageId: mentionId,
          expectedRoomVersion: roomVersion,
          facilitatorRequested: true,
          idempotencyKey: `intervention-failure-message-${fixture}`,
        },
      );
      roomVersion = sent.room.roomVersion;
      await expect(
        service.request(harness.maya.id, harness.caseId, {
          directMentionMessageId: mentionId,
          expectedRoomVersion: roomVersion,
          expectedCharterVersion: 2,
          idempotencyKey: `intervention-failure-request-${fixture}`,
          fixture,
        }),
      ).rejects.toMatchObject({ code });
    }
    const room = await harness.room.getRoom(harness.daniel.id, harness.caseId);
    expect(room.roomVersion).toBe(roomVersion);
    expect(
      room.messages.filter((message) => message.authorType === "human"),
    ).toHaveLength(failures.length);
    expect(
      room.messages.filter(
        (message) => message.authorType === "shared_facilitator",
      ),
    ).toEqual([]);
    const operations = await connection.database
      .select({
        status: aiInterventions.status,
        output: aiInterventions.output,
        failureKind: aiInterventions.failureKind,
        returnedModel: aiInterventions.returnedModel,
        latencyMs: aiInterventions.latencyMs,
        displayMessageId: aiInterventions.displayMessageId,
      })
      .from(aiInterventions)
      .where(eq(aiInterventions.caseId, harness.caseId));
    expect(operations).toHaveLength(failures.length);
    expect(
      operations.every(
        (operation) =>
          operation.status === "withheld" &&
          operation.output === null &&
          operation.returnedModel === null &&
          operation.latencyMs === null &&
          operation.displayMessageId === null &&
          operation.failureKind !== null,
      ),
    ).toBe(true);
  });

  it("[EMO-AI-004][EMO-FAIL-002] preserves a response anchored to its Mention after a newer ordinary human message", async () => {
    const harness = await createDirectMentionHarness("intervention-delayed");
    let messageOffsetMs = 0;
    const anchoredRoom = createRoomService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      cursorSecret: "room-test-cursor-secret-with-sufficient-entropy",
      now: () => new Date(currentTime.getTime() + ++messageOffsetMs),
    });
    const mentionId = randomUUID();
    const sent = await anchoredRoom.sendMessage(
      harness.maya.id,
      harness.caseId,
      {
        text: "@Emorapy, this request will become stale.",
        clientMessageId: mentionId,
        expectedRoomVersion: harness.generated.result.roomVersion,
        facilitatorRequested: true,
        idempotencyKey: "intervention-delayed-message",
      },
    );
    const service = createSharedInterventionService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      now: () => currentTime,
      modelAdapterFactory: (fixture) =>
        createFakeModelAdapter({
          fixture,
          beforeComplete: async () => {
            await anchoredRoom.sendMessage(harness.daniel.id, harness.caseId, {
              text: "A later human message changes the response boundary.",
              clientMessageId: randomUUID(),
              expectedRoomVersion: sent.room.roomVersion,
              idempotencyKey: "intervention-delayed-later-message",
            });
          },
        }),
    });
    const created = await service.request(harness.maya.id, harness.caseId, {
      directMentionMessageId: mentionId,
      expectedRoomVersion: sent.room.roomVersion,
      expectedCharterVersion: 2,
      idempotencyKey: "intervention-delayed-request",
      fixture: "delayed_success",
    });
    expect(created.result.message).toMatchObject({
      authorType: "shared_facilitator",
      intervention: { triggerId: "explicit_mention" },
    });
    const room = await anchoredRoom.getRoom(harness.maya.id, harness.caseId);
    expect(room.messages.map((message) => message.text)).toEqual([
      "@Emorapy, this request will become stale.",
      "A later human message changes the response boundary.",
      created.result.message.text,
    ]);
    expect(
      room.messages.filter(
        (message) => message.authorType === "shared_facilitator",
      ),
    ).toHaveLength(1);
  });

  it("[EMO-AI-CONVERSE-002][NFR-REL-001] claims direct mentions in source order and keeps the later operation recoverable", async () => {
    const harness = await createMentionRoomHarness("conversation-fifo");
    const orderedRoom = createRoomService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      cursorSecret: "room-test-cursor-secret-with-sufficient-entropy",
      now: () => currentTime,
    });
    const service = createSharedInterventionService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      now: () => currentTime,
    });
    const firstMessageId = randomUUID();
    const first = await orderedRoom.sendMessage(
      harness.maya.id,
      harness.caseId,
      {
        text: "@Emorapy, answer this first request first.",
        clientMessageId: firstMessageId,
        expectedRoomVersion: harness.approved.room.roomVersion,
        facilitatorRequested: true,
        idempotencyKey: "conversation-fifo-first-message",
      },
    );
    const secondMessageId = randomUUID();
    const second = await orderedRoom.sendMessage(
      harness.daniel.id,
      harness.caseId,
      {
        text: "@Emorapy, keep this second request queued.",
        clientMessageId: secondMessageId,
        expectedRoomVersion: first.room.roomVersion,
        facilitatorRequested: true,
        idempotencyKey: "conversation-fifo-second-message",
      },
    );

    await expect(
      service.request(harness.daniel.id, harness.caseId, {
        directMentionMessageId: secondMessageId,
        expectedRoomVersion: second.room.roomVersion,
        expectedCharterVersion: 2,
        idempotencyKey: "conversation-fifo-second-early",
      }),
    ).rejects.toMatchObject({ code: "rate_limited" });
    const firstReply = await service.request(harness.maya.id, harness.caseId, {
      directMentionMessageId: firstMessageId,
      expectedRoomVersion: second.room.roomVersion,
      expectedCharterVersion: 2,
      idempotencyKey: "conversation-fifo-first-request",
    });
    const secondReply = await service.request(
      harness.daniel.id,
      harness.caseId,
      {
        directMentionMessageId: secondMessageId,
        expectedRoomVersion: firstReply.result.roomVersion,
        expectedCharterVersion: 2,
        idempotencyKey: "conversation-fifo-second-retry",
      },
    );

    const room = await orderedRoom.getRoom(harness.maya.id, harness.caseId);
    expect(room.messages.map((message) => message.id)).toEqual([
      firstMessageId,
      secondMessageId,
      firstReply.result.message.id,
      secondReply.result.message.id,
    ]);
  });

  it("[EMO-AI-CONVERSE-002][NFR-REL-001] does not terminalize an active source when a stale retry races it", async () => {
    const harness = await createMentionRoomHarness("conversation-source-race");
    const mentionId = randomUUID();
    const sent = await harness.room.sendMessage(
      harness.maya.id,
      harness.caseId,
      {
        text: "@Emorapy, keep one durable response for this source.",
        clientMessageId: mentionId,
        expectedRoomVersion: harness.approved.room.roomVersion,
        facilitatorRequested: true,
        idempotencyKey: "conversation-source-race-message",
      },
    );
    let clock = currentTime;
    let releaseExecution!: () => void;
    let markExecutionStarted!: () => void;
    const executionStarted = new Promise<void>((resolve) => {
      markExecutionStarted = resolve;
    });
    const executionReleased = new Promise<void>((resolve) => {
      releaseExecution = resolve;
    });
    const service = createSharedInterventionService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      now: () => clock,
      modelAdapterFactory: (fixture) =>
        createFakeModelAdapter({
          fixture,
          beforeComplete: async () => {
            markExecutionStarted();
            await executionReleased;
          },
        }),
    });
    const firstRequest = service.request(harness.maya.id, harness.caseId, {
      directMentionMessageId: mentionId,
      expectedRoomVersion: sent.room.roomVersion,
      expectedCharterVersion: 2,
      idempotencyKey: "conversation-source-race-first",
      fixture: "delayed_success",
    });
    await executionStarted;
    clock = new Date(currentTime.getTime() + 1);

    try {
      await expect(
        service.request(harness.maya.id, harness.caseId, {
          directMentionMessageId: mentionId,
          expectedRoomVersion: sent.room.roomVersion,
          expectedCharterVersion: 2,
          idempotencyKey: "conversation-source-race-retry",
        }),
      ).rejects.toMatchObject({ code: "retryable_failure" });
    } finally {
      releaseExecution();
    }
    const completed = await firstRequest;
    const room = await harness.room.getRoom(harness.maya.id, harness.caseId);
    expect(completed.result.message.authorType).toBe("shared_facilitator");
    expect(
      room.messages.filter(
        (message) => message.authorType === "shared_facilitator",
      ),
    ).toHaveLength(1);
    const [operation] = await connection.database
      .select({
        status: aiInterventions.status,
        displayMessageId: aiInterventions.displayMessageId,
      })
      .from(aiInterventions)
      .where(eq(aiInterventions.directMentionMessageId, mentionId));
    expect(operation).toMatchObject({
      status: "displayed",
      displayMessageId: completed.result.message.id,
    });
  });

  it("[EMO-CON-CAPSULE-004][EMO-AI-004] does not revoke an anchored conversation response after an unrelated frame source withdrawal", async () => {
    const harness = await createDirectMentionHarness(
      "intervention-source-withdrawal",
    );
    const mentionId = randomUUID();
    const sent = await harness.room.sendMessage(
      harness.maya.id,
      harness.caseId,
      {
        text: "@Emorapy, this request must stop if its source is withdrawn.",
        clientMessageId: mentionId,
        expectedRoomVersion: harness.generated.result.roomVersion,
        facilitatorRequested: true,
        idempotencyKey: "intervention-source-withdrawal-message",
      },
    );
    let withdrawalError: unknown;
    const service = createSharedInterventionService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      now: () => currentTime,
      modelAdapterFactory: (fixture) =>
        createFakeModelAdapter({
          fixture,
          beforeComplete: async () => {
            try {
              const [approval] = await connection.database
                .select()
                .from(capsuleConsentRecords)
                .where(
                  and(
                    eq(
                      capsuleConsentRecords.capsuleId,
                      harness.mayaPath.exactCapsule.id,
                    ),
                    eq(capsuleConsentRecords.decision, "source_approve"),
                  ),
                );
              if (!approval) throw new Error("Expected source approval.");
              await connection.database.insert(capsuleConsentRecords).values({
                ...approval,
                id: randomUUID(),
                decision: "withdraw",
                operationId: randomUUID(),
                createdAt: currentTime,
              });
            } catch (error) {
              withdrawalError = error;
            }
          },
        }),
    });
    let requestError: unknown;
    let created: Awaited<ReturnType<typeof service.request>> | undefined;
    try {
      created = await service.request(harness.maya.id, harness.caseId, {
        directMentionMessageId: mentionId,
        expectedRoomVersion: sent.room.roomVersion,
        expectedCharterVersion: 2,
        idempotencyKey: "intervention-source-withdrawal-request",
        fixture: "revoked_context",
      });
    } catch (error) {
      requestError = error;
    }
    expect(withdrawalError).toBeUndefined();
    expect(requestError).toBeUndefined();
    expect(created?.result.message).toMatchObject({
      authorType: "shared_facilitator",
      intervention: { triggerId: "explicit_mention" },
    });
    const [operation] = await connection.database
      .select({
        status: aiInterventions.status,
        failureKind: aiInterventions.failureKind,
        output: aiInterventions.output,
        displayMessageId: aiInterventions.displayMessageId,
      })
      .from(aiInterventions)
      .where(eq(aiInterventions.caseId, harness.caseId));
    expect(operation).toEqual({
      status: "displayed",
      failureKind: null,
      output: expect.any(Object),
      displayMessageId: expect.any(String),
    });
  });

  it("[EMO-ACTIVE-067][EMO-AI-CONVERSE-004][NFR-REL-001] holds an unconfirmed mention without redispatch and permits human continuation", async () => {
    const harness = await createMentionRoomHarness("conversation-recovery");
    const mentionId = randomUUID();
    const sent = await harness.room.sendMessage(
      harness.maya.id,
      harness.caseId,
      {
        text: "@Emorapy, please help us identify the next useful question.",
        clientMessageId: mentionId,
        expectedRoomVersion: harness.approved.room.roomVersion,
        facilitatorRequested: true,
        idempotencyKey: "conversation-recovery-message",
      },
    );
    let calls = 0;
    const service = createSharedInterventionService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      modelAdapterFactory: (fixture) => {
        const fake = createFakeModelAdapter({ fixture });
        return {
          invoke: (request, signal, invocation) => {
            calls += 1;
            return fake.invoke(request, signal, invocation);
          },
        };
      },
    });
    const input = {
      directMentionMessageId: mentionId,
      expectedRoomVersion: sent.room.roomVersion,
      expectedCharterVersion: 2,
      idempotencyKey: "conversation-recovery-timeout",
      fixture: "timeout" as const,
    };
    await expect(
      service.request(harness.maya.id, harness.caseId, input),
    ).rejects.toMatchObject({ code: "delivery_unknown", retryable: false });
    const [withheld] = await connection.database
      .select({
        id: aiInterventions.id,
        status: aiInterventions.status,
        failureKind: aiInterventions.failureKind,
      })
      .from(aiInterventions)
      .where(eq(aiInterventions.caseId, harness.caseId));
    expect(withheld).toMatchObject({
      status: "withheld",
      failureKind: "delivery_unknown",
    });
    await expect(
      service.request(harness.maya.id, harness.caseId, input),
    ).rejects.toMatchObject({ code: "delivery_unknown" });
    await expect(
      service.request(harness.maya.id, harness.caseId, {
        ...input,
        fixture: "success",
        idempotencyKey: "conversation-recovery-second-key",
      }),
    ).rejects.toMatchObject({ code: "delivery_unknown" });

    const continued = await harness.room.sendMessage(
      harness.daniel.id,
      harness.caseId,
      {
        text: "We can continue talking without another AI request.",
        clientMessageId: randomUUID(),
        expectedRoomVersion: sent.room.roomVersion,
        facilitatorRequested: false,
        idempotencyKey: "conversation-recovery-human-continuation",
      },
    );
    await expect(
      service.request(harness.maya.id, harness.caseId, {
        ...input,
        expectedRoomVersion: continued.room.roomVersion,
        fixture: "success",
        idempotencyKey: "conversation-recovery-after-human",
      }),
    ).rejects.toMatchObject({ code: "delivery_unknown" });
    expect(calls).toBe(1);
    expect(
      await connection.database
        .select()
        .from(aiInterventions)
        .where(eq(aiInterventions.caseId, harness.caseId)),
    ).toHaveLength(1);
    for (const actor of [harness.maya, harness.daniel]) {
      const room = await harness.room.getRoom(actor.id, harness.caseId);
      expect(
        room.messages.find((message) => message.id === mentionId),
      ).toMatchObject({
        facilitatorRequestStatus: "delivery_unknown",
        facilitatorRequestRecoverable: false,
      });
      expect(
        room.messages.some(
          (message) =>
            message.text ===
            "We can continue talking without another AI request.",
        ),
      ).toBe(true);
      expect(
        room.messages.filter(
          (message) => message.authorType === "shared_facilitator",
        ),
      ).toHaveLength(0);
    }
  });
});
