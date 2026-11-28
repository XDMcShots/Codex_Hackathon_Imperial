import type { DatabaseConnection } from "@/server/data/database";
import type { SharedAiSourceTimeEnvironment } from "@/server/config/shared-ai-source-time-environment";
import { seedFictionalPrincipals } from "@/server/data/fixtures/fictional-principals";
import { createCaseReadinessService } from "@/server/domain/case/case-readiness-service";
import { createPrivateCaseService } from "@/server/domain/case/private-case-service";
import { createStructuredReflectionService } from "@/server/domain/case/structured-reflection-service";
import { createContextCapsuleService } from "@/server/domain/consent/context-capsule-service";
import { createInvitationService } from "@/server/domain/invitation/invitation-service";
import { createRelationshipService } from "@/server/domain/relationship/relationship-service";
import { createRelationshipLifecycleService } from "@/server/domain/relationship/relationship-lifecycle-service";
import { createRoomService } from "@/server/domain/room/room-service";
import { createSharedFrameService } from "@/server/domain/room/shared-frame-service";
import { setSharedAiSourceTimeControlUsing } from "@/server/domain/room/shared-ai-source-time-authority";

const cursorSecret = "room-test-cursor-secret-with-sufficient-entropy";

type HarnessOptions = Readonly<{
  connection: DatabaseConnection;
  fixtureNamespace: string;
  now: Date;
  keyPrefix: string;
  relationshipAlreadyLinked?: boolean;
  sourceTimeEnvironment?: SharedAiSourceTimeEnvironment;
  principals?: ReadonlyArray<
    Awaited<ReturnType<typeof seedFictionalPrincipals>>[number]
  >;
}>;

async function createReadyPrivatePath(
  options: HarnessOptions,
  actorUserId: string,
  caseId: string,
  preparationVersion: number,
) {
  const structure = createStructuredReflectionService({
    database: options.connection.database,
    fixtureNamespace: options.fixtureNamespace,
    now: () => options.now,
  });
  const generated = await structure.runReflection(actorUserId, caseId, {
    expectedCaseVersion: preparationVersion,
    idempotencyKey: `${options.keyPrefix}-${actorUserId.slice(0, 6)}-structure`,
  });
  const observation = generated.review.items.find(
    (item) => item.itemType === "observation",
  );
  if (!observation) throw new Error("Expected an observation proposal.");
  await structure.decideItem(actorUserId, caseId, observation.id, {
    action: "confirm",
    expectedVersion: observation.version,
    idempotencyKey: `${options.keyPrefix}-${actorUserId.slice(0, 6)}-confirm`,
  });
  const capsule = createContextCapsuleService({
    database: options.connection.database,
    fixtureNamespace: options.fixtureNamespace,
    now: () => options.now,
  });
  const drafted = await capsule.generate(actorUserId, caseId, {
    expectedCaseVersion: preparationVersion,
    sourceItemIds: [observation.id],
    idempotencyKey: `${options.keyPrefix}-${actorUserId.slice(0, 6)}-capsule`,
  });
  const exactCapsule = drafted.review.capsules[0];
  if (!exactCapsule) throw new Error("Expected one Context Capsule.");
  await capsule.decide(actorUserId, caseId, exactCapsule.id, {
    expectedVersion: exactCapsule.version,
    action: "approve",
    idempotencyKey: `${options.keyPrefix}-${actorUserId.slice(0, 6)}-approve`,
  });
  return { exactCapsule };
}

export async function createActiveRoomHarness(options: HarnessOptions) {
  await setSharedAiSourceTimeControlUsing(
    options.connection.database,
    options.fixtureNamespace,
    { executionState: "enforced", now: options.now },
  );
  const [maya, daniel] =
    options.principals ??
    (await seedFictionalPrincipals(
      options.connection.database,
      options.fixtureNamespace,
    ));
  if (!maya || !daniel) throw new Error("Expected fictional principals.");
  if (!options.relationshipAlreadyLinked) {
    const relationship = createRelationshipService({
      database: options.connection.database,
      fixtureNamespace: options.fixtureNamespace,
      now: () => options.now,
    });
    const proposal = await relationship.createProposal(maya.id, {
      inviteeUserId: daniel.id,
      neutralLabel: "Source correction test partners",
      expiresAt: new Date(options.now.getTime() + 7 * 24 * 60 * 60 * 1_000),
      idempotencyKey: `${options.keyPrefix}-relationship`,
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
  }

  const caseService = createPrivateCaseService({
    database: options.connection.database,
    fixtureNamespace: options.fixtureNamespace,
    now: () => options.now,
  });
  const created = await caseService.createCase(maya.id, {
    privateTitle: "MAYA_PRIVATE_SOURCE_CHANGE_CANARY",
    neutralTopic: "A plan that changed",
    incidentPrompt: "MAYA_PRIVATE_SOURCE_INCIDENT_CANARY",
    desiredOutcome: "MAYA_PRIVATE_SOURCE_OUTCOME_CANARY",
    readiness: "ready_for_structure",
    idempotencyKey: `${options.keyPrefix}-case`,
  });
  const invitation = createInvitationService({
    database: options.connection.database,
    fixtureNamespace: options.fixtureNamespace,
    now: () => options.now,
  });
  const sent = await invitation.send(maya.id, created.case.id, {
    expectedCaseVersion: created.case.version,
    expiresAt: new Date(options.now.getTime() + 7 * 24 * 60 * 60 * 1_000),
    idempotencyKey: `${options.keyPrefix}-invite`,
  });
  await invitation.decide(daniel.id, sent.invitation.id, {
    invitationVersion: sent.invitation.version,
    decision: "join",
    idempotencyKey: `${options.keyPrefix}-join`,
  });
  const partnerPreparation = await caseService.updatePreparation(
    daniel.id,
    created.case.id,
    {
      expectedVersion: 1,
      privateTitle: "DANIEL_PRIVATE_SOURCE_CHANGE_CANARY",
      incidentPrompt: "DANIEL_PRIVATE_SOURCE_INCIDENT_CANARY",
      desiredOutcome: "DANIEL_PRIVATE_SOURCE_OUTCOME_CANARY",
      readiness: "ready_for_structure",
    },
  );
  const mayaPath = await createReadyPrivatePath(
    options,
    maya.id,
    created.case.id,
    created.case.version,
  );
  const danielPath = await createReadyPrivatePath(
    options,
    daniel.id,
    created.case.id,
    partnerPreparation.case.version,
  );
  const readiness = createCaseReadinessService({
    database: options.connection.database,
    fixtureNamespace: options.fixtureNamespace,
    now: () => options.now,
  });
  await readiness.changeReadiness(maya.id, created.case.id, {
    action: "mark_ready",
    expectedReadinessVersion: 0,
    expectedPreparationVersion: created.case.version,
    idempotencyKey: `${options.keyPrefix}-ready-maya`,
  });
  await readiness.changeReadiness(daniel.id, created.case.id, {
    action: "mark_ready",
    expectedReadinessVersion: 0,
    expectedPreparationVersion: partnerPreparation.case.version,
    idempotencyKey: `${options.keyPrefix}-ready-daniel`,
  });
  const handoff = (await readiness.getReadiness(maya.id, created.case.id))
    .handoff;
  if (!handoff) throw new Error("Expected exact room handoff.");

  const room = createRoomService({
    database: options.connection.database,
    fixtureNamespace: options.fixtureNamespace,
    cursorSecret,
    now: () => options.now,
    ...(options.sourceTimeEnvironment === undefined
      ? {}
      : { sourceTimeEnvironment: options.sourceTimeEnvironment }),
  });
  const activated = await room.activate(maya.id, created.case.id, {
    expectedSelfReadinessVersion: 1,
    idempotencyKey: `${options.keyPrefix}-activate`,
  });
  const pending = await room.proposeCharter(maya.id, created.case.id, {
    mode: "mention",
    triggerIds: [],
    expectedRoomVersion: activated.room.roomVersion,
    expectedEffectiveCharterVersion: activated.room.charter.version,
    expectedPendingCharterVersion: null,
    idempotencyKey: `${options.keyPrefix}-mention`,
  });
  const approved = await room.decideCharter(
    daniel.id,
    created.case.id,
    pending.room.pendingCharter?.version ?? 0,
    {
      decision: "approve",
      expectedRoomVersion: pending.room.roomVersion,
      expectedEffectiveCharterVersion: activated.room.charter.version,
      expectedPendingCharterVersion: pending.room.pendingCharter?.version ?? 0,
      idempotencyKey: `${options.keyPrefix}-mention-approve`,
    },
  );
  const sharedFrame = createSharedFrameService({
    database: options.connection.database,
    fixtureNamespace: options.fixtureNamespace,
    now: () => options.now,
  });
  const generated = await sharedFrame.generate(maya.id, created.case.id, {
    expectedRoomVersion: approved.room.roomVersion,
    expectedCharterVersion: approved.room.charter.version,
    idempotencyKey: `${options.keyPrefix}-frame`,
  });
  const lifecycle = createRelationshipLifecycleService({
    database: options.connection.database,
    fixtureNamespace: options.fixtureNamespace,
    now: () => options.now,
  });

  return {
    caseId: created.case.id,
    cursorSecret,
    daniel,
    danielPath,
    fixtureNamespace: options.fixtureNamespace,
    generated,
    keyPrefix: options.keyPrefix,
    lifecycle,
    maya,
    mayaPath,
    room,
    sharedFrame,
  };
}
