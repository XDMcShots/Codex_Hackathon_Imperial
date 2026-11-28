import type { DatabaseConnection } from "@/server/data/database";
import { createPrivateLearningService } from "@/server/domain/memory/private-learning-service";
import { createOutcomeService } from "@/server/domain/outcomes/outcome-service";
import { createActivityService } from "@/server/domain/room/activity-service";
import { createAgreementService } from "@/server/domain/room/agreement-service";
import { createActiveRoomHarness } from "./active-room-harness";

export async function createRegistryMemoryFixture(
  options: Readonly<{
    connection: DatabaseConnection;
    fixtureNamespace: string;
    now: Date;
    keyPrefix: string;
    relationshipAlreadyLinked?: boolean;
    principals?: NonNullable<
      Parameters<typeof createActiveRoomHarness>[0]["principals"]
    >;
  }>,
) {
  const { connection, fixtureNamespace, now, keyPrefix } = options;
  const harness = await createActiveRoomHarness(options);
  const agreement = createAgreementService({
    database: connection.database,
    fixtureNamespace,
    now: () => now,
  });
  const beforeAgreement = await harness.room.getRoom(
    harness.maya.id,
    harness.caseId,
  );
  await agreement.act(harness.maya.id, harness.caseId, null, {
    action: "skip",
    expectedRoomVersion: beforeAgreement.roomVersion,
    expectedLatestAgreementVersion: 0,
    sourceFrameId: harness.generated.result.frame.id,
    sourceFrameVersion: harness.generated.result.frame.version,
    sourceManifestHash: harness.generated.result.frame.manifestHash,
    idempotencyKey: `registry-${keyPrefix}-skip-agreement`,
  });
  const activity = createActivityService({
    database: connection.database,
    fixtureNamespace,
    now: () => now,
  });
  const room = await harness.room.getRoom(harness.maya.id, harness.caseId);
  await activity.start(harness.maya.id, harness.caseId, {
    expectedRoomVersion: room.roomVersion,
    expectedCatalogVersion: "activity_catalog_v1",
    expectedLatestAgreementVersion: room.agreement?.latestVersion ?? 0,
    expectedActiveAgreementVersion: null,
    expectedUnresolvedId: room.agreement?.latestUnresolved?.id ?? null,
    idempotencyKey: `registry-${keyPrefix}-start-activity`,
  });
  await activity.submitPreference(harness.maya.id, harness.caseId, {
    expectedRoundVersion: 1,
    expectedCatalogVersion: "activity_catalog_v1",
    preference: "decline",
    candidateId: null,
    idempotencyKey: `registry-${keyPrefix}-maya-no-option`,
  });
  await activity.submitPreference(harness.daniel.id, harness.caseId, {
    expectedRoundVersion: 1,
    expectedCatalogVersion: "activity_catalog_v1",
    preference: "decline",
    candidateId: null,
    idempotencyKey: `registry-${keyPrefix}-daniel-no-option`,
  });
  const createLearning = async (ownerUserId: string) => {
    const outcomes = createOutcomeService({
      database: connection.database,
      fixtureNamespace,
      now: () => now,
    });
    const initial = await outcomes.getOutcome(ownerUserId, harness.caseId);
    const submitted = await outcomes.write(ownerUserId, harness.caseId, {
      action: "submit",
      expectedOutcomeVersion: initial.version,
      expectedPromptSchemaVersion: "private_outcome_v1",
      answers: {
        feltHeard: "yes",
        accurateRepresentation: "partly",
        agreementRealistic: "yes",
        activityEffect: "helped",
        communicationBehavior: "yes",
        privateReflection: "MAYA_V7B_PRIVATE_REFLECTION_CANARY",
        shareableInsightDraft:
          "Clear updates when shared plans change help me stay grounded.",
        privateSupportRequested: false,
      },
      idempotencyKey: `registry-${keyPrefix}-${ownerUserId.slice(0, 6)}-submit-outcome`,
    });
    const learning = createPrivateLearningService({
      database: connection.database,
      fixtureNamespace,
      now: () => now,
    });
    if (!submitted.outcome.outcomeId)
      throw new Error("Expected submitted Outcome ID.");
    const generated = await learning.generate(ownerUserId, harness.caseId, {
      expectedOutcomeId: submitted.outcome.outcomeId,
      expectedOutcomeVersion: submitted.outcome.version,
      idempotencyKey: `registry-${keyPrefix}-${ownerUserId.slice(0, 6)}-private-draft`,
    });
    const privateProposal = generated.learning.proposal;
    if (!privateProposal) throw new Error("Expected private proposal.");
    const approved = await learning.decide(
      ownerUserId,
      harness.caseId,
      privateProposal.id,
      {
        expectedProposalVersion: privateProposal.version,
        decision: "approve",
        idempotencyKey: `registry-${keyPrefix}-${ownerUserId.slice(0, 6)}-confirm-memory`,
      },
    );
    return {
      outcomes,
      learning,
      privateProposal,
      memory: approved.learning.memory!,
      approvedProposal: approved.learning.proposal!,
      outcome: submitted.outcome,
    };
  };
  const mayaLearning = await createLearning(harness.maya.id);
  const danielLearning = await createLearning(harness.daniel.id);
  return { ...harness, fixtureNamespace, mayaLearning, danielLearning };
}
