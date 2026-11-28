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
import { seedFictionalPrincipals } from "@/server/data/fixtures/fictional-principals";
import {
  caseClosures,
  caseClosureVersions,
  repairCases,
  sharedFrames,
} from "@/server/data/schema";
import { createClosureService } from "@/server/domain/closure/closure-service";
import { createPrivateCaseService } from "@/server/domain/case/private-case-service";
import { createInvitationService } from "@/server/domain/invitation/invitation-service";
import { createOutcomeService } from "@/server/domain/outcomes/outcome-service";
import { createPrivateLearningService } from "@/server/domain/memory/private-learning-service";
import { createSharedMemoryService } from "@/server/domain/memory/shared-memory-service";
import { createRelationshipLifecycleService } from "@/server/domain/relationship/relationship-lifecycle-service";
import { createRelationshipService } from "@/server/domain/relationship/relationship-service";
import { createActivityService } from "@/server/domain/room/activity-service";
import { createAgreementService } from "@/server/domain/room/agreement-service";
import { createSafetyService } from "@/server/domain/safety/safety-service";
import { ApplicationError } from "@/shared/contracts/application-error";
import { createActiveRoomHarness } from "./support/active-room-harness";
import {
  holdPausedRelationshipTransition,
  waitUntilBlockedBy,
} from "./support/relationship-authority-barrier";

import {
  fixtureDecisionTokens,
  readPartnerDecisionToken,
} from "./support/shared-memory-decision-fixture";

const migrationsFolder = fileURLToPath(
  new URL("../../drizzle", import.meta.url),
);
const initialTime = new Date("2026-07-20T21:00:00.000Z");
const privateAnswers = {
  feltHeard: "partly",
  accurateRepresentation: "no",
  agreementRealistic: "partly",
  activityEffect: "mixed",
  communicationBehavior: "no",
  privateReflection: "MAYA_CLOSURE_PRIVATE_OUTCOME_CANARY",
  shareableInsightDraft: null,
  privateSupportRequested: true,
} as const;

describe("accurate case closure", () => {
  let connection: DatabaseConnection;
  const environment = parseDemoSessionEnvironment(process.env);
  const runNamespace = `${environment.DEMO_FIXTURE_NAMESPACE}-closure-${randomUUID()}`;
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
      keyPrefix: `closure-${harnessIndex}`,
    });
    const closure = createClosureService({
      database: connection.database,
      fixtureNamespace,
      now: () => initialTime,
    });
    return { ...active, closure };
  }

  async function createOutcomeHarness() {
    const harness = await createHarness();
    const agreement = createAgreementService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      now: () => initialTime,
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
      idempotencyKey: `closure-outcome-agreement-${harnessIndex}`,
    });
    const activity = createActivityService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      now: () => initialTime,
    });
    const room = await harness.room.getRoom(harness.maya.id, harness.caseId);
    await activity.start(harness.maya.id, harness.caseId, {
      expectedRoomVersion: room.roomVersion,
      expectedCatalogVersion: "activity_catalog_v1",
      expectedLatestAgreementVersion: room.agreement?.latestVersion ?? 0,
      expectedActiveAgreementVersion: null,
      expectedUnresolvedId: room.agreement?.latestUnresolved?.id ?? null,
      idempotencyKey: `closure-outcome-activity-${harnessIndex}`,
    });
    await activity.submitPreference(harness.maya.id, harness.caseId, {
      expectedRoundVersion: 1,
      expectedCatalogVersion: "activity_catalog_v1",
      preference: "select",
      candidateId: "cook_simple_meal",
      idempotencyKey: `closure-outcome-maya-pref-${harnessIndex}`,
    });
    await activity.submitPreference(harness.daniel.id, harness.caseId, {
      expectedRoundVersion: 1,
      expectedCatalogVersion: "activity_catalog_v1",
      preference: "select",
      candidateId: "short_parallel_walk",
      idempotencyKey: `closure-outcome-daniel-pref-${harnessIndex}`,
    });
    const outcome = createOutcomeService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      now: () => initialTime,
    });
    return { ...harness, outcome };
  }

  async function createInvitationHarness() {
    harnessIndex += 1;
    const fixtureNamespace = `${runNamespace}-${harnessIndex}`;
    let clock = initialTime;
    const expiry = new Date(initialTime.getTime() + 7 * 24 * 60 * 60 * 1_000);
    const [maya, daniel] = await seedFictionalPrincipals(
      connection.database,
      fixtureNamespace,
    );
    if (!maya || !daniel) throw new Error("Expected fictional principals.");
    const relationship = createRelationshipService({
      database: connection.database,
      fixtureNamespace,
      now: () => clock,
    });
    const proposal = await relationship.createProposal(maya.id, {
      inviteeUserId: daniel.id,
      neutralLabel: "Closure invitation partners",
      expiresAt: expiry,
      idempotencyKey: `closure-invite-link-${harnessIndex}`,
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
    const privateCase = await createPrivateCaseService({
      database: connection.database,
      fixtureNamespace,
      now: () => clock,
    }).createCase(maya.id, {
      privateTitle: "MAYA_CLOSURE_INVITE_PRIVATE_CANARY",
      neutralTopic: "A plan that changed",
      incidentPrompt: "MAYA_CLOSURE_INVITE_INCIDENT_CANARY",
      desiredOutcome: "MAYA_CLOSURE_INVITE_OUTCOME_CANARY",
      readiness: "ready_for_structure",
      idempotencyKey: `closure-invite-case-${harnessIndex}`,
    });
    const invitation = createInvitationService({
      database: connection.database,
      fixtureNamespace,
      now: () => clock,
    });
    const sent = await invitation.send(maya.id, privateCase.case.id, {
      expectedCaseVersion: privateCase.case.version,
      expiresAt: expiry,
      idempotencyKey: `closure-invite-send-${harnessIndex}`,
    });
    const closure = createClosureService({
      database: connection.database,
      fixtureNamespace,
      now: () => clock,
    });
    return {
      closure,
      daniel,
      expiry,
      fixtureNamespace,
      invitation,
      maya,
      privateCase,
      sent,
      setClock: (next: Date) => {
        clock = next;
      },
    };
  }

  it("[EMO-OUT-CLOSE-001,003,004,005][FR-OUT-005] closes an active case once with equal shared truth and no private copy", async () => {
    const harness = await createHarness();
    const room = await harness.room.getRoom(harness.maya.id, harness.caseId);
    const input = {
      expectedCaseVersion: room.roomVersion,
      idempotencyKey: "closure-active-maya-001",
    } as const;
    await expect(
      harness.closure.closeCase(harness.maya.id, harness.caseId, {
        expectedCaseVersion: room.roomVersion + 1,
        idempotencyKey: "closure-active-stale-001",
      }),
    ).rejects.toMatchObject({
      code: "stale_version",
    } satisfies Partial<ApplicationError>);
    const closed = await harness.closure.closeCase(
      harness.maya.id,
      harness.caseId,
      input,
    );
    const replayed = await harness.closure.closeCase(
      harness.maya.id,
      harness.caseId,
      input,
    );
    expect(closed.receipt).toMatchObject({
      commandType: "case.close",
      resultingVersion: 1,
      idempotencyStatus: "created",
    });
    expect(replayed.receipt).toMatchObject({
      operationId: closed.receipt.operationId,
      idempotencyStatus: "replayed",
    });
    await expect(
      harness.closure.closeCase(harness.maya.id, harness.caseId, {
        expectedCaseVersion: room.roomVersion + 1,
        idempotencyKey: input.idempotencyKey,
      }),
    ).rejects.toMatchObject({
      code: "duplicate_mismatch",
    } satisfies Partial<ApplicationError>);
    expect(closed.closure).toMatchObject({
      caseId: harness.caseId,
      caseVersion: room.roomVersion + 1,
      reason: "administrative_close",
      publicCaseStatus: "closed",
      minimumView: false,
      shared: {
        stageManifest: {
          room: "present",
          sharedFrame: "present",
        },
      },
      export: {
        available: false,
        label: "Export view",
      },
    });
    expect(closed.closure.shared.sharedFrames).toHaveLength(1);
    expect(closed.closure.shared.consent).toHaveLength(2);

    const partner = await harness.closure.getClosure(
      harness.daniel.id,
      harness.caseId,
    );
    expect(partner.shared).toEqual(closed.closure.shared);
    expect(partner.reason).toBe(closed.closure.reason);
    const serialized = JSON.stringify([closed.closure, partner]);
    expect(serialized).not.toContain("MAYA_PRIVATE_SOURCE_CHANGE_CANARY");
    expect(serialized).not.toContain("DANIEL_PRIVATE_SOURCE_CHANGE_CANARY");

    const [caseRow] = await connection.database
      .select({ status: repairCases.status, closedAt: repairCases.closedAt })
      .from(repairCases)
      .where(eq(repairCases.id, harness.caseId));
    expect(caseRow?.status).toBe("closed");
    expect(caseRow?.closedAt?.toISOString()).toBe(initialTime.toISOString());
    const [frame] = await connection.database
      .select({ status: sharedFrames.status })
      .from(sharedFrames)
      .where(
        and(
          eq(sharedFrames.fixtureNamespace, harness.fixtureNamespace),
          eq(sharedFrames.caseId, harness.caseId),
        ),
      );
    expect(frame?.status).toBe("invalidated");
    await expect(
      harness.room.getRoom(harness.maya.id, harness.caseId),
    ).resolves.toMatchObject({
      status: "closed",
      interaction: "read_only",
      readOnlyReason: "case_closed",
      availableActions: [],
    });
    await expect(
      harness.room.getRepairPlan(harness.maya.id, harness.caseId),
    ).resolves.toMatchObject({
      state: "read_only",
      interaction: "read_only",
      readOnlyReason: "case_closed",
      startContext: null,
    });
    const caseService = createPrivateCaseService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      now: () => initialTime,
    });
    for (const actor of [harness.maya, harness.daniel]) {
      await expect(
        caseService.listActiveCaseSummaries(actor.id),
      ).resolves.toContainEqual(
        expect.objectContaining({
          id: harness.caseId,
          roomId: room.roomId,
          publicStage: "Room closed",
          nextAction: "Open Room",
        }),
      );
    }
    await expect(
      harness.closure.closeCase(harness.daniel.id, harness.caseId, {
        expectedCaseVersion: room.roomVersion + 1,
        idempotencyKey: "closure-second-daniel-001",
      }),
    ).rejects.toMatchObject({
      code: "case_closed",
    } satisfies Partial<ApplicationError>);
    const sharedMemory = createSharedMemoryService({
      ...fixtureDecisionTokens,
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      now: () => initialTime,
    });
    await expect(
      sharedMemory.getMemory(harness.daniel.id, harness.caseId),
    ).resolves.toMatchObject({
      private: { availableActions: [] },
    });
    await expect(
      sharedMemory.createProposal(harness.daniel.id, harness.caseId, {
        expectedPrivateProposalVersion: 1,
        target: "case_limited_perspective",
        idempotencyKey: "closure-new-memory-denied-001",
      }),
    ).rejects.toMatchObject({
      code: "case_closed",
    } satisfies Partial<ApplicationError>);
    const [closureCount] = await connection.database
      .select({ value: count() })
      .from(caseClosures)
      .where(
        and(
          eq(caseClosures.fixtureNamespace, harness.fixtureNamespace),
          eq(caseClosures.caseId, harness.caseId),
        ),
      );
    expect(Number(closureCount?.value)).toBe(1);
  });

  it("[EMO-OUT-CLOSE-001] rejects linked pre-room closure", async () => {
    const harness = await createInvitationHarness();
    const [current] = await connection.database
      .select({ version: repairCases.version })
      .from(repairCases)
      .where(eq(repairCases.id, harness.privateCase.case.id));
    if (!current) throw new Error("Expected an invited case.");
    await expect(
      harness.closure.closeCase(harness.maya.id, harness.privateCase.case.id, {
        expectedCaseVersion: current.version,
        idempotencyKey: "closure-pre-room-denied-001",
      }),
    ).rejects.toMatchObject({
      code: "invalid_transition",
    } satisfies Partial<ApplicationError>);
  });

  it("[EMO-OUT-CLOSE-006][EMO-ACTIVE-010] captures exact cross-case durable dependencies without restoring reduced authority", async () => {
    const origin = await createOutcomeHarness();
    const learning = createPrivateLearningService({
      database: connection.database,
      fixtureNamespace: origin.fixtureNamespace,
      now: () => initialTime,
    });
    const memory = createSharedMemoryService({
      ...fixtureDecisionTokens,
      database: connection.database,
      fixtureNamespace: origin.fixtureNamespace,
      now: () => initialTime,
    });

    async function createProposalFor(
      actorUserId: string,
      insight: string,
      target: "case_limited_perspective" | "durable_shared_fact",
      key: string,
    ) {
      const available = await origin.outcome.getOutcome(
        actorUserId,
        origin.caseId,
      );
      const submitted = await origin.outcome.write(actorUserId, origin.caseId, {
        action: "submit",
        expectedOutcomeVersion: available.version,
        expectedPromptSchemaVersion: "private_outcome_v1",
        answers: {
          feltHeard: "yes",
          accurateRepresentation: "partly",
          agreementRealistic: "yes",
          activityEffect: "helped",
          communicationBehavior: "yes",
          privateReflection: `${key.toUpperCase()}_PRIVATE_CANARY`,
          shareableInsightDraft: insight,
          privateSupportRequested: false,
        },
        idempotencyKey: `${key}-outcome`,
      });
      if (!submitted.outcome.outcomeId)
        throw new Error("Expected submitted Outcome ID.");
      const drafted = await learning.generate(actorUserId, origin.caseId, {
        expectedOutcomeId: submitted.outcome.outcomeId,
        expectedOutcomeVersion: submitted.outcome.version,
        idempotencyKey: `${key}-learning`,
      });
      const privateProposal = drafted.learning.proposal;
      if (!privateProposal) throw new Error("Expected a private proposal.");
      const created = await memory.createProposal(actorUserId, origin.caseId, {
        expectedPrivateProposalVersion: privateProposal.version,
        target,
        idempotencyKey: `${key}-shared`,
      });
      const proposal = created.memory.private.proposal;
      if (!proposal) throw new Error("Expected a shared-memory proposal.");
      return proposal;
    }

    const durableProposal = await createProposalFor(
      origin.maya.id,
      "We both use a short update when a shared plan changes.",
      "durable_shared_fact",
      "closure-lineage-maya",
    );
    await memory.decideProposal(
      origin.maya.id,
      origin.caseId,
      durableProposal.id,
      {
        expectedProposalVersion: durableProposal.version,
        decision: "source_approve",
        idempotencyKey: "closure-lineage-durable-source",
      },
    );
    const durableAccepted = await memory.decideProposal(
      origin.daniel.id,
      origin.caseId,
      durableProposal.id,
      {
        decisionToken: await readPartnerDecisionToken(
          memory,
          origin.daniel.id,
          origin.caseId,
          durableProposal.id,
        ),
        decision: "accept",
        idempotencyKey: "closure-lineage-durable-partner",
      },
    );
    const durableItem = durableAccepted.memory.shared.items[0];
    if (!durableItem) throw new Error("Expected a durable shared item.");

    const caseLimitedProposal = await createProposalFor(
      origin.daniel.id,
      "I prefer advance notice in this case only.",
      "case_limited_perspective",
      "closure-lineage-daniel",
    );
    const caseLimitedAccepted = await memory.decideProposal(
      origin.daniel.id,
      origin.caseId,
      caseLimitedProposal.id,
      {
        expectedProposalVersion: caseLimitedProposal.version,
        decision: "source_approve",
        idempotencyKey: "closure-lineage-case-source",
      },
    );
    const caseLimitedItem = caseLimitedAccepted.memory.shared.items.find(
      (item) => item.id !== durableItem.id,
    );
    if (!caseLimitedItem) throw new Error("Expected a case-limited item.");

    const originRoom = await origin.room.getRoom(origin.maya.id, origin.caseId);
    await origin.closure.closeCase(origin.maya.id, origin.caseId, {
      expectedCaseVersion: originRoom.roomVersion,
      idempotencyKey: "closure-lineage-close-origin",
    });

    const current = await createActiveRoomHarness({
      connection,
      fixtureNamespace: origin.fixtureNamespace,
      now: initialTime,
      keyPrefix: "closure-lineage-current",
      relationshipAlreadyLinked: true,
    });
    expect(current.generated.result.frame.memorySources).toMatchObject([
      {
        memoryItemId: durableItem.id,
        sourceVersion: durableItem.version,
      },
    ]);
    expect(
      current.generated.result.frame.memorySources.some(
        (source) => source.memoryItemId === caseLimitedItem.id,
      ),
    ).toBe(false);

    const currentClosure = createClosureService({
      database: connection.database,
      fixtureNamespace: origin.fixtureNamespace,
      now: () => initialTime,
    });
    const currentRoom = await current.room.getRoom(
      current.maya.id,
      current.caseId,
    );
    const closeInput = {
      expectedCaseVersion: currentRoom.roomVersion,
      idempotencyKey: "closure-lineage-close-current",
    } as const;
    const closed = await currentClosure.closeCase(
      current.maya.id,
      current.caseId,
      closeInput,
    );
    expect(closed.closure).toMatchObject({
      lineageStatus: "complete",
      shared: {
        stageManifest: { sharedMemory: "present" },
        sharedMemory: [
          {
            id: durableItem.id,
            version: durableItem.version,
            status: "active",
          },
        ],
      },
    });
    expect(JSON.stringify(closed.closure)).not.toContain(caseLimitedItem.id);
    const partner = await currentClosure.getClosure(
      current.daniel.id,
      current.caseId,
    );
    expect(partner.shared).toEqual(closed.closure.shared);
    expect(partner.lineageStatus).toBe("complete");
    const replayed = await currentClosure.closeCase(
      current.maya.id,
      current.caseId,
      closeInput,
    );
    expect(replayed.receipt).toMatchObject({
      operationId: closed.receipt.operationId,
      idempotencyStatus: "replayed",
    });

    const corrected = await memory.correctItem(
      origin.maya.id,
      origin.caseId,
      durableItem.id,
      {
        expectedItemVersion: durableItem.version,
        exactText: "We need to review this wording before any future use.",
        idempotencyKey: "closure-lineage-correct-durable",
      },
    );
    expect(
      corrected.memory.shared.items.find((item) => item.id === durableItem.id)
        ?.version,
    ).toBeGreaterThan(durableItem.version);
    const afterSupersession = await currentClosure.getClosure(
      current.maya.id,
      current.caseId,
    );
    expect(afterSupersession.shared.sharedMemory).toEqual([]);

    const correctedDurableItem = corrected.memory.shared.items.find(
      (item) => item.id === durableItem.id,
    );
    if (!correctedDurableItem) {
      throw new Error("Expected the corrected durable shared item.");
    }
    await memory.withdrawItem(origin.maya.id, origin.caseId, durableItem.id, {
      expectedItemVersion: correctedDurableItem.version,
      idempotencyKey: "closure-lineage-withdraw-durable",
    });
    const afterWithdrawal = await currentClosure.getClosure(
      current.daniel.id,
      current.caseId,
    );
    expect(afterWithdrawal.shared.sharedMemory).toEqual([]);

    const [stored] = await connection.database
      .select({
        references: caseClosureVersions.sharedMemoryReferences,
        viewBasisVersion: caseClosureVersions.viewBasisVersion,
      })
      .from(caseClosureVersions)
      .where(eq(caseClosureVersions.closureId, closed.closure.id));
    expect(stored).toMatchObject({
      references: [
        {
          id: durableItem.id,
          version: durableItem.version,
          status: "active",
        },
      ],
      viewBasisVersion: 2,
    });

    await connection.database
      .update(caseClosureVersions)
      .set({ viewBasisVersion: 1 })
      .where(eq(caseClosureVersions.closureId, closed.closure.id));
    await connection.database
      .update(caseClosures)
      .set({ viewBasisVersion: 1 })
      .where(eq(caseClosures.id, closed.closure.id));
    const legacy = await currentClosure.getClosure(
      current.daniel.id,
      current.caseId,
    );
    expect(legacy.lineageStatus).toBe("legacy_incomplete");
  });

  it("[EMO-OUT-CLOSE-004] rolls back every closure effect when the immutable record cannot be written", async () => {
    const committedHarness = await createHarness();
    const committedRoom = await committedHarness.room.getRoom(
      committedHarness.maya.id,
      committedHarness.caseId,
    );
    const committed = await committedHarness.closure.closeCase(
      committedHarness.maya.id,
      committedHarness.caseId,
      {
        expectedCaseVersion: committedRoom.roomVersion,
        idempotencyKey: "closure-write-failure-source-001",
      },
    );
    const rollbackHarness = await createHarness();
    const rollbackRoom = await rollbackHarness.room.getRoom(
      rollbackHarness.maya.id,
      rollbackHarness.caseId,
    );
    const generatedIds = [randomUUID(), committed.closure.id];
    const failingClosure = createClosureService({
      database: connection.database,
      fixtureNamespace: rollbackHarness.fixtureNamespace,
      now: () => initialTime,
      createId: () => {
        const id = generatedIds.shift();
        if (!id) throw new Error("Expected a generated closure ID.");
        return id;
      },
    });

    await expect(
      failingClosure.closeCase(
        rollbackHarness.maya.id,
        rollbackHarness.caseId,
        {
          expectedCaseVersion: rollbackRoom.roomVersion,
          idempotencyKey: "closure-write-failure-rollback-001",
        },
      ),
    ).rejects.toMatchObject({
      code: "conflict",
    } satisfies Partial<ApplicationError>);
    await expect(
      failingClosure.getClosure(
        rollbackHarness.maya.id,
        rollbackHarness.caseId,
      ),
    ).rejects.toMatchObject({
      code: "not_found",
    } satisfies Partial<ApplicationError>);
    const unchangedRoom = await rollbackHarness.room.getRoom(
      rollbackHarness.maya.id,
      rollbackHarness.caseId,
    );
    expect(unchangedRoom.roomVersion).toBe(rollbackRoom.roomVersion);
    expect(unchangedRoom.sharedFrame).toMatchObject({ status: "current" });
    const [closureCount] = await connection.database
      .select({ value: count() })
      .from(caseClosures)
      .where(
        and(
          eq(caseClosures.fixtureNamespace, rollbackHarness.fixtureNamespace),
          eq(caseClosures.caseId, rollbackHarness.caseId),
        ),
      );
    expect(Number(closureCount?.value)).toBe(0);
  });

  it("[EMO-OUT-CLOSE-002,003][FR-SAFE-004] derives a neutral safety reason without copying the private hold", async () => {
    const harness = await createHarness();
    const room = await harness.room.getRoom(harness.daniel.id, harness.caseId);
    const safety = createSafetyService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      now: () => initialTime,
    });
    const check = await safety.openCheck(harness.daniel.id, harness.caseId, {
      expectedCaseVersion: room.roomVersion,
      idempotencyKey: "closure-safety-check-002",
    });
    const held = await safety.actOnCheck(
      harness.daniel.id,
      harness.caseId,
      check.safety.check!.id,
      {
        expectedCheckVersion: 1,
        expectedCaseVersion: room.roomVersion,
        action: "activate_hold",
        idempotencyKey: "closure-safety-hold-002",
      },
    );
    const closed = await harness.closure.closeCase(
      harness.maya.id,
      harness.caseId,
      {
        expectedCaseVersion: held.safety.caseVersion,
        idempotencyKey: "closure-safety-close-002",
      },
    );
    const partner = await harness.closure.getClosure(
      harness.daniel.id,
      harness.caseId,
    );
    expect(closed.closure.reason).toBe("closed_for_safety");
    expect(partner.shared).toEqual(closed.closure.shared);
    expect(JSON.stringify([closed.closure, partner])).not.toContain(
      check.safety.check!.id,
    );
  });

  it("[EMO-OUT-CLOSE-002,003][NFR-PRIV-001] gives former participants only the minimum unlinked view", async () => {
    const harness = await createHarness();
    const room = await harness.room.getRoom(harness.maya.id, harness.caseId);
    const lifecycle = createRelationshipLifecycleService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      now: () => initialTime,
    });
    const current = await lifecycle.getLifecycle(
      harness.daniel.id,
      room.relationshipId,
    );
    await lifecycle.unlink(harness.daniel.id, room.relationshipId, {
      expectedVersion: current.version,
      idempotencyKey: "closure-unlink-daniel-003",
    });
    const closed = await harness.closure.closeCase(
      harness.maya.id,
      harness.caseId,
      {
        expectedCaseVersion: room.roomVersion,
        idempotencyKey: "closure-unlinked-maya-003",
      },
    );
    const partner = await harness.closure.getClosure(
      harness.daniel.id,
      harness.caseId,
    );
    expect(closed.closure).toMatchObject({
      reason: "relationship_unlinked",
      minimumView: true,
      availableActions: ["continue_privately"],
      shared: {
        stageManifest: {
          room: "absent",
          sharedFrame: "absent",
          agreement: "absent",
          repairPlan: "absent",
          sharedMemory: "absent",
        },
        sharedFrames: [],
        agreements: [],
        repairPlan: null,
        sharedMemory: [],
        consent: [],
        unresolved: [],
      },
    });
    expect(partner.shared).toEqual(closed.closure.shared);
    expect(partner.availableActions).toEqual(["continue_privately"]);
  });

  it("[EMO-OUT-CLOSE-002,004] derives paused closure and serializes competing equal-principal commands", async () => {
    const harness = await createHarness();
    const room = await harness.room.getRoom(harness.maya.id, harness.caseId);
    const lifecycle = createRelationshipLifecycleService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      now: () => initialTime,
    });
    const current = await lifecycle.getLifecycle(
      harness.maya.id,
      room.relationshipId,
    );
    await lifecycle.pause(harness.maya.id, room.relationshipId, {
      expectedVersion: current.version,
      idempotencyKey: "closure-pause-maya-004",
    });
    const results = await Promise.allSettled([
      harness.closure.closeCase(harness.maya.id, harness.caseId, {
        expectedCaseVersion: room.roomVersion,
        idempotencyKey: "closure-pause-race-maya-004",
      }),
      harness.closure.closeCase(harness.daniel.id, harness.caseId, {
        expectedCaseVersion: room.roomVersion,
        idempotencyKey: "closure-pause-race-daniel-004",
      }),
    ]);
    const fulfilled = results.filter(
      (
        result,
      ): result is PromiseFulfilledResult<
        Awaited<ReturnType<typeof harness.closure.closeCase>>
      > => result.status === "fulfilled",
    );
    const rejected = results.filter(
      (result): result is PromiseRejectedResult => result.status === "rejected",
    );
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(fulfilled[0]?.value.closure).toMatchObject({
      reason: "paused_then_closed",
      publicCaseStatus: "closed",
      minimumView: false,
    });
    expect(fulfilled[0]?.value.closure.shared.sharedFrames).toEqual([
      expect.objectContaining({ status: "invalidated", version: 1 }),
    ]);
    expect(rejected[0]?.reason).toMatchObject({ code: "case_closed" });
  });

  it("[EMO-ACTIVE-002] binds closure reason and version after a waiting pause commits", async () => {
    const harness = await createHarness();
    const room = await harness.room.getRoom(harness.maya.id, harness.caseId);
    const barrier = await holdPausedRelationshipTransition(
      connection,
      harness.fixtureNamespace,
      room.relationshipId,
    );
    let released = false;
    try {
      const pending = harness.closure.closeCase(
        harness.maya.id,
        harness.caseId,
        {
          expectedCaseVersion: room.roomVersion,
          idempotencyKey: "serialized-closure-after-pause",
        },
      );
      await waitUntilBlockedBy(connection, barrier.blockerPid);
      await barrier.commit();
      released = true;
      const closed = await pending;
      expect(closed.closure).toMatchObject({ reason: "paused_then_closed" });
      const [stored] = await connection.database
        .select({
          reason: caseClosures.reason,
          relationshipVersion: caseClosures.relationshipVersion,
        })
        .from(caseClosures)
        .where(eq(caseClosures.caseId, harness.caseId));
      expect(stored).toEqual({
        reason: "paused_then_closed",
        relationshipVersion: 2,
      });
    } finally {
      if (!released) await barrier.rollback();
    }
  });

  it("[EMO-OUT-CLOSE-002,003,005][FR-OUT-003] keeps mixed private outcomes out of shared closure while preserving owner follow-up", async () => {
    const harness = await createOutcomeHarness();
    const mayaOutcome = await harness.outcome.getOutcome(
      harness.maya.id,
      harness.caseId,
    );
    const danielOutcome = await harness.outcome.getOutcome(
      harness.daniel.id,
      harness.caseId,
    );
    if (!mayaOutcome.outcomeId || !danielOutcome.outcomeId) {
      throw new Error("Expected separate private outcome records.");
    }
    await harness.outcome.write(harness.maya.id, harness.caseId, {
      action: "submit",
      expectedOutcomeVersion: mayaOutcome.version,
      expectedPromptSchemaVersion: "private_outcome_v1",
      answers: privateAnswers,
      idempotencyKey: "closure-mixed-maya-submit-004",
    });
    await harness.outcome.skip(
      harness.daniel.id,
      harness.caseId,
      danielOutcome.outcomeId,
      {
        expectedOutcomeVersion: danielOutcome.version,
        idempotencyKey: "closure-mixed-daniel-skip-004",
      },
    );
    const room = await harness.room.getRoom(harness.maya.id, harness.caseId);
    const closed = await harness.closure.closeCase(
      harness.maya.id,
      harness.caseId,
      {
        expectedCaseVersion: room.roomVersion,
        idempotencyKey: "closure-mixed-close-004",
      },
    );
    const partner = await harness.closure.getClosure(
      harness.daniel.id,
      harness.caseId,
    );
    expect(closed.closure.reason).toBe("administrative_close");
    expect(partner.shared).toEqual(closed.closure.shared);
    expect(closed.closure.privateFollowUp.available).toBe(true);
    expect(partner.privateFollowUp.available).toBe(true);
    const serialized = JSON.stringify([closed.closure, partner]);
    expect(serialized).not.toContain("MAYA_CLOSURE_PRIVATE_OUTCOME_CANARY");
    expect(serialized).not.toMatch(
      /privateOutcome|partnerOutcome|internalClassification|activityEffect|feltHeard/i,
    );
    await expect(
      harness.outcome.getOutcome(harness.maya.id, harness.caseId),
    ).resolves.toMatchObject({ status: "submitted" });
    await expect(
      harness.outcome.getOutcome(harness.daniel.id, harness.caseId),
    ).resolves.toMatchObject({ status: "skipped" });
  });

  it.each([
    ["declined", "declined"],
    ["expired", "invitation_expired"],
    ["withdrawn", "withdrawn"],
  ] as const)(
    "[EMO-OUT-CLOSE-002] preserves the %s public terminal state with exact closure reason",
    async (terminalStatus, expectedReason) => {
      const harness = await createInvitationHarness();
      if (terminalStatus === "declined") {
        await harness.invitation.decide(
          harness.daniel.id,
          harness.sent.invitation.id,
          {
            invitationVersion: 1,
            decision: "decline",
            idempotencyKey: `closure-terminal-decline-${harnessIndex}`,
          },
        );
      } else if (terminalStatus === "expired") {
        harness.setClock(harness.expiry);
        await harness.invitation.getForRecipient(
          harness.daniel.id,
          harness.sent.invitation.id,
        );
      } else {
        await harness.invitation.withdraw(
          harness.maya.id,
          harness.sent.invitation.id,
          {
            expectedVersion: 1,
            idempotencyKey: `closure-terminal-withdraw-${harnessIndex}`,
          },
        );
      }
      const [before] = await connection.database
        .select({
          status: repairCases.status,
          version: repairCases.version,
          closedAt: repairCases.closedAt,
        })
        .from(repairCases)
        .where(eq(repairCases.id, harness.privateCase.case.id));
      if (!before) throw new Error("Expected terminal case state.");
      expect(before.status).toBe(terminalStatus);
      const actor =
        terminalStatus === "withdrawn" ? harness.maya : harness.daniel;
      const closed = await harness.closure.closeCase(
        actor.id,
        harness.privateCase.case.id,
        {
          expectedCaseVersion: before.version,
          idempotencyKey: `closure-terminal-close-${terminalStatus}-${harnessIndex}`,
        },
      );
      expect(closed.closure).toMatchObject({
        reason: expectedReason,
        publicCaseStatus: terminalStatus,
        minimumView: false,
      });
      expect(JSON.stringify(closed.closure)).not.toContain(
        "MAYA_CLOSURE_INVITE_PRIVATE_CANARY",
      );
      const [after] = await connection.database
        .select({
          status: repairCases.status,
          version: repairCases.version,
          closedAt: repairCases.closedAt,
        })
        .from(repairCases)
        .where(eq(repairCases.id, harness.privateCase.case.id));
      expect(after?.status).toBe(terminalStatus);
      expect(after?.version).toBe(before.version + 1);
      if (before.closedAt) {
        expect(after?.closedAt?.toISOString()).toBe(
          before.closedAt.toISOString(),
        );
      }
    },
  );
});
