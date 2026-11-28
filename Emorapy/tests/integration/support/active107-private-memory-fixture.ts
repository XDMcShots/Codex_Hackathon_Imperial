import type { DatabaseConnection } from "@/server/data/database";
import { createAgreementService } from "@/server/domain/room/agreement-service";
import { createActivityService } from "@/server/domain/room/activity-service";
import { createOutcomeService } from "@/server/domain/outcomes/outcome-service";
import { createPrivateLearningService } from "@/server/domain/memory/private-learning-service";
import { createActiveRoomHarness } from "./active-room-harness";

// Builds only fictional service data in the already-attested test namespace.
// It does not create or migrate a database.
export async function createActive107MemoryFixture(
  first: DatabaseConnection,
  second: DatabaseConnection,
  namespace: string,
  options?: Readonly<{
    keyPrefix: string;
    principals: NonNullable<
      Parameters<typeof createActiveRoomHarness>[0]["principals"]
    >;
  }>,
) {
  const now = new Date("2026-07-20T23:00:00.000Z");
  const keyPrefix = options?.keyPrefix ?? "active063-race";
  const harness = await createActiveRoomHarness({
    connection: first,
    fixtureNamespace: namespace,
    now,
    keyPrefix,
    ...(options
      ? { principals: options.principals, relationshipAlreadyLinked: true }
      : {}),
  });
  const agreement = createAgreementService({
    database: first.database,
    fixtureNamespace: namespace,
    now: () => now,
  });
  const initialRoom = await harness.room.getRoom(
    harness.maya.id,
    harness.caseId,
  );
  await agreement.act(harness.maya.id, harness.caseId, null, {
    action: "skip",
    expectedRoomVersion: initialRoom.roomVersion,
    expectedLatestAgreementVersion: 0,
    sourceFrameId: harness.generated.result.frame.id,
    sourceFrameVersion: harness.generated.result.frame.version,
    sourceManifestHash: harness.generated.result.frame.manifestHash,
    idempotencyKey: `${keyPrefix}-skip`,
  });
  const activity = createActivityService({
    database: first.database,
    fixtureNamespace: namespace,
    now: () => now,
  });
  const room = await harness.room.getRoom(harness.maya.id, harness.caseId);
  await activity.start(harness.maya.id, harness.caseId, {
    expectedRoomVersion: room.roomVersion,
    expectedCatalogVersion: "activity_catalog_v1",
    expectedLatestAgreementVersion: room.agreement?.latestVersion ?? 0,
    expectedActiveAgreementVersion: null,
    expectedUnresolvedId: room.agreement?.latestUnresolved?.id ?? null,
    idempotencyKey: `${keyPrefix}-activity`,
  });
  await activity.submitPreference(harness.maya.id, harness.caseId, {
    expectedRoundVersion: 1,
    expectedCatalogVersion: "activity_catalog_v1",
    preference: "select",
    candidateId: "cook_simple_meal",
    idempotencyKey: `${keyPrefix}-maya`,
  });
  await activity.submitPreference(harness.daniel.id, harness.caseId, {
    expectedRoundVersion: 1,
    expectedCatalogVersion: "activity_catalog_v1",
    preference: "select",
    candidateId: "short_parallel_walk",
    idempotencyKey: `${keyPrefix}-daniel`,
  });
  const outcomes = createOutcomeService({
    database: second.database,
    fixtureNamespace: namespace,
    now: () => now,
  });
  const outcome = await outcomes.getOutcome(harness.maya.id, harness.caseId);
  const submitted = await outcomes.write(harness.maya.id, harness.caseId, {
    action: "submit",
    expectedOutcomeVersion: outcome.version,
    expectedPromptSchemaVersion: "private_outcome_v1",
    answers: {
      feltHeard: "yes",
      accurateRepresentation: "yes",
      agreementRealistic: "yes",
      activityEffect: "helped",
      communicationBehavior: "yes",
      privateReflection: "Fictional reflection.",
      shareableInsightDraft: "Clear updates matter.",
      privateSupportRequested: false,
    },
    idempotencyKey: `${keyPrefix}-outcome`,
  });
  const learning = createPrivateLearningService({
    database: second.database,
    fixtureNamespace: namespace,
    now: () => now,
  });
  if (!submitted.outcome.outcomeId)
    throw new Error("Expected submitted Outcome ID.");
  const generated = await learning.generate(harness.maya.id, harness.caseId, {
    expectedOutcomeId: submitted.outcome.outcomeId,
    expectedOutcomeVersion: submitted.outcome.version,
    idempotencyKey: `${keyPrefix}-learning`,
  });
  const proposal = generated.learning.proposal;
  if (!proposal) throw new Error("Missing fictional proposal");
  const approved = await learning.decide(
    harness.maya.id,
    harness.caseId,
    proposal.id,
    {
      expectedProposalVersion: proposal.version,
      decision: "approve",
      idempotencyKey: `${keyPrefix}-approve`,
    },
  );
  const memory = approved.learning.memory;
  if (!memory) throw new Error("Missing fictional memory");
  return { harness, outcomes, learning, submitted, memory };
}
