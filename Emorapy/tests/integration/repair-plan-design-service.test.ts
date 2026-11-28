import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";

import { and, count, eq, isNull } from "drizzle-orm";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { parseDemoSessionEnvironment } from "@/server/config/demo-session-environment";
import { parseRepairPlanCoDesignEnvironment } from "@/server/config/repair-plan-co-design-environment";
import {
  createDatabaseConnection,
  type DatabaseConnection,
} from "@/server/data/database";
import {
  privateOutcomes,
  repairPlanBallotVersions,
  repairPlanCandidateSetVersions,
  repairPlanDesignFitVersions,
  repairPlanDraftConfirmations,
  repairPlanOverlapResolutions,
  repairPlanRefinementRequestVersions,
  repairPlanVersions,
  repairPlans,
  roomDomainEvents,
} from "@/server/data/schema";
import { activityCatalog } from "@/server/domain/room/activity-catalog";
import { createActivityService } from "@/server/domain/room/activity-service";
import { createAgreementService } from "@/server/domain/room/agreement-service";
import { createRepairPlanDesignService } from "@/server/domain/room/repair-plan-design-service";
import { createRepairPlanHubService } from "@/server/domain/room/repair-plan-hub-service";
import type { RepairPlanFitDisposition } from "@/shared/contracts/repair-plan-contextual-selection";

import { createActiveRoomHarness } from "./support/active-room-harness";

const migrationsFolder = fileURLToPath(
  new URL("../../drizzle", import.meta.url),
);
const baseTime = new Date("2026-08-09T12:00:00.000Z");
const enabledEnvironment = parseRepairPlanCoDesignEnvironment({
  REPAIR_PLAN_CO_DESIGN_V1: "enabled",
});
const contextualEnvironment = parseRepairPlanCoDesignEnvironment({
  REPAIR_PLAN_CO_DESIGN_V1: "contextual",
});

describe("Repair Plan pre-activation design kernel", () => {
  let connection: DatabaseConnection;
  const environment = parseDemoSessionEnvironment(process.env);
  const runNamespace = `${environment.DEMO_FIXTURE_NAMESPACE}-rp001b1-${randomUUID()}`;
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
    agreementResolution: "none" | "skip" | "active" = "skip",
    mode: "fixed" | "contextual" = "fixed",
  ) {
    harnessIndex += 1;
    const fixtureNamespace = `${runNamespace}-${harnessIndex}`;
    const harness = await createActiveRoomHarness({
      connection,
      fixtureNamespace,
      now: baseTime,
      keyPrefix: `rp1-${label}-${harnessIndex}`,
    });
    const agreementService = createAgreementService({
      database: connection.database,
      fixtureNamespace,
      now: () => baseTime,
    });
    const room = await harness.room.getRoom(harness.maya.id, harness.caseId);
    if (agreementResolution === "skip") {
      await agreementService.act(harness.maya.id, harness.caseId, null, {
        action: "skip",
        expectedRoomVersion: room.roomVersion,
        expectedLatestAgreementVersion: 0,
        sourceFrameId: harness.generated.result.frame.id,
        sourceFrameVersion: harness.generated.result.frame.version,
        sourceManifestHash: harness.generated.result.frame.manifestHash,
        idempotencyKey: `rp1-${label}-skip-agreement`,
      });
    } else if (agreementResolution === "active") {
      const proposed = await agreementService.propose(
        harness.maya.id,
        harness.caseId,
        {
          expectedRoomVersion: room.roomVersion,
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
          idempotencyKey: `rp1-${label}-propose-agreement`,
        },
      );
      if (!proposed.agreement.id) throw new Error("Expected agreement ID.");
      await agreementService.decide(
        harness.maya.id,
        harness.caseId,
        proposed.agreement.id,
        {
          decision: "accept",
          expectedRoomVersion: room.roomVersion + 1,
          expectedAgreementVersion: 1,
          idempotencyKey: `rp1-${label}-maya-accept`,
        },
      );
      await agreementService.decide(
        harness.daniel.id,
        harness.caseId,
        proposed.agreement.id,
        {
          decision: "accept",
          expectedRoomVersion: room.roomVersion + 1,
          expectedAgreementVersion: 1,
          idempotencyKey: `rp1-${label}-daniel-accept`,
        },
      );
    }
    let clock = baseTime;
    const designService = createRepairPlanDesignService({
      database: connection.database,
      fixtureNamespace,
      environment:
        mode === "contextual" ? contextualEnvironment : enabledEnvironment,
      now: () => clock,
    });
    return {
      ...harness,
      fixtureNamespace,
      agreementService,
      designService,
      setClock: (value: Date) => {
        clock = value;
      },
    };
  }

  async function startSession(
    harness: Awaited<ReturnType<typeof createHarness>>,
    actorUserId = harness.maya.id,
    key = `rp1-start-${harness.caseId.slice(0, 8)}`,
  ) {
    const design = await harness.designService.read(
      actorUserId,
      harness.caseId,
    );
    if (!design.startContext) throw new Error("Expected start authority.");
    return harness.designService.start(actorUserId, harness.caseId, {
      ...design.startContext,
      idempotencyKey: key,
    });
  }

  async function designEventCount(
    harness: Awaited<ReturnType<typeof createHarness>>,
  ) {
    const [row] = await connection.database
      .select({ value: count() })
      .from(roomDomainEvents)
      .where(
        and(
          eq(roomDomainEvents.caseId, harness.caseId),
          eq(roomDomainEvents.eventType, "room_repair_plan.changed"),
          eq(roomDomainEvents.fixtureNamespace, harness.fixtureNamespace),
        ),
      );
    return row?.value ?? 0;
  }

  async function resolveOverlap(
    harness: Awaited<ReturnType<typeof createHarness>>,
    sessionId: string,
    keyPrefix: string,
  ) {
    await harness.designService.submitBallot(
      harness.maya.id,
      harness.caseId,
      sessionId,
      {
        expectedSessionVersion: 1,
        expectedCandidateSetVersion: 1,
        expectedBallotVersion: 0,
        preferredCandidateId: "cook_simple_meal",
        openToCandidateId: "short_parallel_walk",
        idempotencyKey: `${keyPrefix}-maya-ballot`,
      },
    );
    return harness.designService.submitBallot(
      harness.daniel.id,
      harness.caseId,
      sessionId,
      {
        expectedSessionVersion: 1,
        expectedCandidateSetVersion: 1,
        expectedBallotVersion: 0,
        preferredCandidateId: "short_parallel_walk",
        openToCandidateId: "cook_simple_meal",
        idempotencyKey: `${keyPrefix}-daniel-ballot`,
      },
    );
  }

  function draftInput(
    harness: Awaited<ReturnType<typeof createHarness>>,
    expectedSessionVersion: number,
    expectedDraftVersion: number,
    idempotencyKey: string,
  ) {
    return {
      expectedSessionVersion,
      expectedCandidateSetVersion: 1,
      expectedDraftVersion,
      selectedCandidateId: "short_parallel_walk",
      objective:
        "Make one changed plan easier to discuss without forcing agreement.",
      actionSequence: [
        "Walk side by side for ten minutes.",
        "Name one practical need before deciding a next step.",
      ],
      voluntaryRoles: [
        {
          participantUserId: harness.maya.id,
          action: "Name the changed expectation in one sentence.",
        },
        {
          participantUserId: harness.daniel.id,
          action: "Reflect back the practical need before responding.",
        },
      ],
      timeBand: "10–15 minutes",
      locationMode: "Local or indoor",
      stopCondition: "Either participant may stop without giving a reason.",
      fallback: "Return to ordinary conversation and choose no Plan.",
      reviewCondition: "Review after the walk or when either person asks.",
      evidenceLimitation:
        "Trying this Plan does not prove agreement, completion, or repair.",
      idempotencyKey,
    };
  }

  const broadContextualFit = {
    disposition: "use_fit" as const,
    fit: {
      time: "more_than_thirty_minutes" as const,
      purchase: "no_purchase" as const,
      participation: "either" as const,
      intensity: "unknown" as const,
      access: "either" as const,
      novelty: "no_preference" as const,
    },
  };

  async function setContextualFit(
    harness: Awaited<ReturnType<typeof createHarness>>,
    actorUserId: string,
    sessionId: string,
    key: string,
    fitDisposition: RepairPlanFitDisposition = broadContextualFit,
  ) {
    return harness.designService.setFit(
      actorUserId,
      harness.caseId,
      sessionId,
      {
        action: "set",
        expectedSessionVersion: 1,
        expectedFitVersion: 0,
        expectedPublicEffectNoticeVersion:
          "repair_plan_fit_public_effect_notice_v1",
        fitDisposition,
        idempotencyKey: key,
      },
    );
  }

  it("[EMO-RP-READY-001..006] derives three typed readiness states without changing ordinary Room authority", async () => {
    const sourceReady = await createHarness(
      "readiness-source-ready",
      "skip",
      "contextual",
    );
    const sourceReadyRead = await sourceReady.designService.read(
      sourceReady.maya.id,
      sourceReady.caseId,
    );
    expect(sourceReadyRead).toMatchObject({
      readiness: "co_design_available",
    });
    expect(sourceReadyRead.startContext).not.toBeNull();

    const sourceMissing = await createHarness(
      "readiness-source-missing",
      "none",
      "contextual",
    );
    const sourceMissingRead = await sourceMissing.designService.read(
      sourceMissing.maya.id,
      sourceMissing.caseId,
    );
    expect(sourceMissingRead).toMatchObject({
      readiness: "shared_source_not_ready",
      startContext: null,
    });

    const disabled = createRepairPlanDesignService({
      database: connection.database,
      fixtureNamespace: sourceReady.fixtureNamespace,
      now: () => baseTime,
    });
    const disabledRead = await disabled.read(
      sourceReady.maya.id,
      sourceReady.caseId,
    );
    expect(disabledRead).toMatchObject({
      readiness: "temporarily_unavailable",
      startContext: null,
    });
    expect(await designEventCount(sourceReady)).toBe(0);
  });

  it("[EMO-RP-FIT-001..010] keeps contextual fit owner-private, finalizes only after both dispositions, and invalidates published dependencies on withdrawal", async () => {
    const harness = await createHarness(
      "contextual-fit",
      "active",
      "contextual",
    );
    const started = await startSession(harness);
    const session = started.design.currentSession!;
    expect(session).toMatchObject({
      version: 1,
      state: "repair_fit_open",
      candidateSetVersion: null,
      candidates: [],
      actorFit: null,
    });
    expect(await designEventCount(harness)).toBe(1);

    const mayaFit = await setContextualFit(
      harness,
      harness.maya.id,
      session.id,
      "rp1-contextual-maya-fit",
    );
    expect(mayaFit.design.currentSession).toMatchObject({
      version: 1,
      state: "repair_fit_open",
      actorFit: { version: 1, disposition: "use_fit" },
    });
    const danielBeforeFit = await harness.designService.read(
      harness.daniel.id,
      harness.caseId,
    );
    expect(danielBeforeFit.currentSession?.actorFit).toBeNull();
    expect(JSON.stringify(danielBeforeFit)).not.toContain(
      "more_than_thirty_minutes",
    );
    expect(await designEventCount(harness)).toBe(1);

    const withdrawnBeforePublication = await harness.designService.setFit(
      harness.maya.id,
      harness.caseId,
      session.id,
      {
        action: "withdraw",
        expectedSessionVersion: 1,
        expectedFitVersion: 1,
        idempotencyKey: "rp1-contextual-maya-withdraw-before-publication",
      },
    );
    expect(withdrawnBeforePublication.design.currentSession).toMatchObject({
      version: 1,
      state: "repair_fit_open",
      actorFit: null,
    });
    expect(await designEventCount(harness)).toBe(1);
    const resetFit = await setContextualFit(
      harness,
      harness.maya.id,
      session.id,
      "rp1-contextual-maya-reset-fit",
    );
    expect(resetFit.design.currentSession?.actorFit?.version).toBe(2);

    const pending = await harness.designService.finalizeCandidates(
      harness.maya.id,
      harness.caseId,
      session.id,
      {
        expectedSessionVersion: 1,
        expectedCandidateSetVersion: null,
        idempotencyKey: "rp1-contextual-pending-candidates",
      },
    );
    expect(pending.design.currentSession).toMatchObject({
      version: 1,
      state: "repair_fit_open",
      candidateSetVersion: null,
    });
    expect(await designEventCount(harness)).toBe(1);

    await setContextualFit(
      harness,
      harness.daniel.id,
      session.id,
      "rp1-contextual-daniel-general",
      { disposition: "use_general_set", fit: null },
    );
    const finalized = await harness.designService.finalizeCandidates(
      harness.daniel.id,
      harness.caseId,
      session.id,
      {
        expectedSessionVersion: 1,
        expectedCandidateSetVersion: null,
        idempotencyKey: "rp1-contextual-finalize-initial",
      },
    );
    expect(finalized.design.currentSession).toMatchObject({
      version: 2,
      state: "ballot_open",
      candidateSetVersion: 1,
      selectionRegistryVersion: "repair_mechanism_registry_v1",
      selectionPolicyVersion: "repair_plan_contextual_selection_v1",
      selectionOutcome: "contextual_candidate_set",
      portfolioSlot: "initial",
      actorFit: { disposition: "use_general_set", fit: null },
    });
    expect(
      finalized.design.currentSession?.candidates.length,
    ).toBeGreaterThanOrEqual(2);
    const mayaFinalized = await harness.designService.read(
      harness.maya.id,
      harness.caseId,
    );
    expect(mayaFinalized.currentSession?.candidates).toEqual(
      finalized.design.currentSession?.candidates,
    );
    expect(mayaFinalized.currentSession?.actorFit?.disposition).toBe("use_fit");
    expect(await designEventCount(harness)).toBe(2);

    const withdrawn = await harness.designService.setFit(
      harness.maya.id,
      harness.caseId,
      session.id,
      {
        action: "withdraw",
        expectedSessionVersion: 2,
        expectedFitVersion: 2,
        idempotencyKey: "rp1-contextual-withdraw-published-fit",
      },
    );
    expect(withdrawn.design.currentSession).toBeNull();
    expect(withdrawn.design.history[0]).toMatchObject({
      id: session.id,
      state: "invalidated",
    });
    expect(await designEventCount(harness)).toBe(3);

    const currentFits = await connection.database
      .select()
      .from(repairPlanDesignFitVersions)
      .where(
        and(
          eq(repairPlanDesignFitVersions.sessionId, session.id),
          isNull(repairPlanDesignFitVersions.supersededAt),
          eq(
            repairPlanDesignFitVersions.fixtureNamespace,
            harness.fixtureNamespace,
          ),
        ),
      );
    expect(currentFits).toHaveLength(1);
    expect(currentFits[0]?.participantUserId).toBe(harness.daniel.id);
  });

  it("[EMO-RP-CANDIDATE-010..012] admits one bilateral disjoint alternative and never reuses prior ballots or private requests", async () => {
    const harness = await createHarness(
      "contextual-alternative",
      "active",
      "contextual",
    );
    const started = await startSession(harness);
    const session = started.design.currentSession!;
    await Promise.all([
      setContextualFit(
        harness,
        harness.maya.id,
        session.id,
        "rp1-alt-maya-fit",
      ),
      setContextualFit(
        harness,
        harness.daniel.id,
        session.id,
        "rp1-alt-daniel-fit",
      ),
    ]);
    const initial = await harness.designService.finalizeCandidates(
      harness.maya.id,
      harness.caseId,
      session.id,
      {
        expectedSessionVersion: 1,
        expectedCandidateSetVersion: null,
        idempotencyKey: "rp1-alt-finalize-initial",
      },
    );
    const initialCandidates = initial.design.currentSession!.candidates;
    expect(initialCandidates).toHaveLength(3);
    await harness.designService.submitBallot(
      harness.maya.id,
      harness.caseId,
      session.id,
      {
        expectedSessionVersion: 2,
        expectedCandidateSetVersion: 1,
        expectedBallotVersion: 0,
        preferredCandidateId: initialCandidates[0]!.id,
        openToCandidateId: null,
        idempotencyKey: "rp1-alt-maya-ballot",
      },
    );
    const noOverlap = await harness.designService.submitBallot(
      harness.daniel.id,
      harness.caseId,
      session.id,
      {
        expectedSessionVersion: 2,
        expectedCandidateSetVersion: 1,
        expectedBallotVersion: 0,
        preferredCandidateId: initialCandidates[1]!.id,
        openToCandidateId: null,
        idempotencyKey: "rp1-alt-daniel-ballot",
      },
    );
    expect(noOverlap.design.currentSession).toMatchObject({
      version: 3,
      state: "overlap_resolved",
      resolution: { kind: "no_overlap" },
    });

    const firstRequest = await harness.designService.requestRefinement(
      harness.maya.id,
      harness.caseId,
      session.id,
      {
        expectedSessionVersion: 3,
        expectedCandidateSetVersion: 1,
        expectedRefinementVersion: 0,
        idempotencyKey: "rp1-alt-maya-refine",
      },
    );
    expect(firstRequest.design.currentSession).toMatchObject({
      version: 3,
      state: "overlap_resolved",
      actorRefinement: { version: 1, candidateSetVersion: 1 },
    });
    const partnerBeforeOwnRequest = await harness.designService.read(
      harness.daniel.id,
      harness.caseId,
    );
    expect(partnerBeforeOwnRequest.currentSession?.actorRefinement).toBeNull();

    const jointRequest = await harness.designService.requestRefinement(
      harness.daniel.id,
      harness.caseId,
      session.id,
      {
        expectedSessionVersion: 3,
        expectedCandidateSetVersion: 1,
        expectedRefinementVersion: 0,
        idempotencyKey: "rp1-alt-daniel-refine",
      },
    );
    expect(jointRequest.design.currentSession).toMatchObject({
      version: 4,
      state: "refinement_requested",
    });
    const alternative = await harness.designService.finalizeCandidates(
      harness.daniel.id,
      harness.caseId,
      session.id,
      {
        expectedSessionVersion: 4,
        expectedCandidateSetVersion: 1,
        idempotencyKey: "rp1-alt-finalize-second",
      },
    );
    expect(alternative.design.currentSession).toMatchObject({
      version: 5,
      state: "ballot_open",
      candidateSetVersion: 2,
      portfolioSlot: "single_alternative",
      actorBallot: null,
      actorRefinement: null,
    });
    const alternativeIds = alternative.design.currentSession!.candidates.map(
      (candidate) => candidate.id,
    );
    expect(alternativeIds).toHaveLength(3);
    expect(
      alternativeIds.some((candidateId) =>
        initialCandidates.some((candidate) => candidate.id === candidateId),
      ),
    ).toBe(false);

    const firstAlternativeBallot = await harness.designService.submitBallot(
      harness.maya.id,
      harness.caseId,
      session.id,
      {
        expectedSessionVersion: 5,
        expectedCandidateSetVersion: 2,
        expectedBallotVersion: 0,
        preferredCandidateId: alternativeIds[0]!,
        openToCandidateId: null,
        idempotencyKey: "rp1-alt-maya-second-ballot",
      },
    );
    expect(
      firstAlternativeBallot.design.currentSession?.actorBallot,
    ).toMatchObject({
      version: 2,
      preferredCandidateId: alternativeIds[0],
    });
    const secondAlternativeBallot = await harness.designService.submitBallot(
      harness.daniel.id,
      harness.caseId,
      session.id,
      {
        expectedSessionVersion: 5,
        expectedCandidateSetVersion: 2,
        expectedBallotVersion: 0,
        preferredCandidateId: alternativeIds[0]!,
        openToCandidateId: null,
        idempotencyKey: "rp1-alt-daniel-second-ballot",
      },
    );
    expect(secondAlternativeBallot.design.currentSession).toMatchObject({
      version: 6,
      state: "overlap_resolved",
      candidateSetVersion: 2,
      resolution: { kind: "overlap", candidateIds: [alternativeIds[0]] },
      actorBallot: { version: 2 },
    });

    const [candidateSetCount] = await connection.database
      .select({ value: count() })
      .from(repairPlanCandidateSetVersions)
      .where(
        and(
          eq(repairPlanCandidateSetVersions.sessionId, session.id),
          eq(
            repairPlanCandidateSetVersions.fixtureNamespace,
            harness.fixtureNamespace,
          ),
        ),
      );
    const currentRefinements = await connection.database
      .select()
      .from(repairPlanRefinementRequestVersions)
      .where(
        and(
          eq(repairPlanRefinementRequestVersions.sessionId, session.id),
          isNull(repairPlanRefinementRequestVersions.supersededAt),
          eq(
            repairPlanRefinementRequestVersions.fixtureNamespace,
            harness.fixtureNamespace,
          ),
        ),
      );
    expect(candidateSetCount?.value).toBe(2);
    expect(currentRefinements).toHaveLength(0);
  });

  it("[EMO-RP-CANDIDATE-006..009] serializes candidate finalization, replays the winner, and publishes only one current set", async () => {
    const harness = await createHarness(
      "contextual-finalize-concurrency",
      "active",
      "contextual",
    );
    const started = await startSession(harness);
    const session = started.design.currentSession!;
    await Promise.all([
      setContextualFit(
        harness,
        harness.maya.id,
        session.id,
        "rp1-finalize-race-maya-fit",
      ),
      setContextualFit(
        harness,
        harness.daniel.id,
        session.id,
        "rp1-finalize-race-daniel-fit",
      ),
    ]);
    const commands = [
      {
        actorUserId: harness.maya.id,
        idempotencyKey: "rp1-finalize-race-maya",
      },
      {
        actorUserId: harness.daniel.id,
        idempotencyKey: "rp1-finalize-race-daniel",
      },
    ] as const;
    const outcomes = await Promise.allSettled(
      commands.map((command) =>
        harness.designService.finalizeCandidates(
          command.actorUserId,
          harness.caseId,
          session.id,
          {
            expectedSessionVersion: 1,
            expectedCandidateSetVersion: null,
            idempotencyKey: command.idempotencyKey,
          },
        ),
      ),
    );
    const fulfilled = outcomes.filter(
      (
        outcome,
      ): outcome is PromiseFulfilledResult<
        Awaited<ReturnType<typeof harness.designService.finalizeCandidates>>
      > => outcome.status === "fulfilled",
    );
    const rejected = outcomes.filter(
      (outcome): outcome is PromiseRejectedResult =>
        outcome.status === "rejected",
    );
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(rejected[0]?.reason).toMatchObject({ code: "stale_version" });
    expect(fulfilled[0]?.value.design.currentSession).toMatchObject({
      version: 2,
      state: "ballot_open",
      candidateSetVersion: 1,
    });
    const winningIndex = outcomes.findIndex(
      (outcome) => outcome.status === "fulfilled",
    );
    const winningCommand = commands[winningIndex];
    if (!winningCommand) throw new Error("Expected one winning command.");
    const replayed = await harness.designService.finalizeCandidates(
      winningCommand.actorUserId,
      harness.caseId,
      session.id,
      {
        expectedSessionVersion: 1,
        expectedCandidateSetVersion: null,
        idempotencyKey: winningCommand.idempotencyKey,
      },
    );
    expect(replayed.receipt.idempotencyStatus).toBe("replayed");

    const [candidateSetCount] = await connection.database
      .select({ value: count() })
      .from(repairPlanCandidateSetVersions)
      .where(
        and(
          eq(repairPlanCandidateSetVersions.sessionId, session.id),
          eq(
            repairPlanCandidateSetVersions.fixtureNamespace,
            harness.fixtureNamespace,
          ),
        ),
      );
    expect(candidateSetCount?.value).toBe(1);
    expect(await designEventCount(harness)).toBe(2);
  });

  it("[EMO-RP-CANDIDATE-009] fails closed when a claimed general fallback drifts from the exact catalog", async () => {
    const harness = await createHarness("general-fallback-drift");
    const started = await startSession(harness);
    const session = started.design.currentSession!;

    await connection.database
      .update(repairPlanCandidateSetVersions)
      .set({ candidateSnapshots: [...activityCatalog].reverse() })
      .where(
        and(
          eq(repairPlanCandidateSetVersions.sessionId, session.id),
          eq(
            repairPlanCandidateSetVersions.fixtureNamespace,
            harness.fixtureNamespace,
          ),
        ),
      );

    await expect(
      harness.designService.read(harness.maya.id, harness.caseId),
    ).rejects.toMatchObject({ code: "internal_failure" });
  });

  it("[EMO-RP-FIT-007..010] invalidates a contextual session before publication when its exact Shared source changes", async () => {
    const harness = await createHarness(
      "contextual-source-invalidation",
      "active",
      "contextual",
    );
    const started = await startSession(harness);
    const session = started.design.currentSession!;
    await Promise.all([
      setContextualFit(
        harness,
        harness.maya.id,
        session.id,
        "rp1-contextual-source-maya-fit",
      ),
      setContextualFit(
        harness,
        harness.daniel.id,
        session.id,
        "rp1-contextual-source-daniel-fit",
      ),
    ]);
    const room = await harness.room.getRoom(harness.maya.id, harness.caseId);
    if (!room.agreement?.id || !room.agreement.active) {
      throw new Error("Expected active Agreement.");
    }
    await harness.agreementService.act(
      harness.maya.id,
      harness.caseId,
      room.agreement.id,
      {
        action: "retire",
        expectedRoomVersion: room.roomVersion,
        expectedAgreementVersion: room.agreement.active.version,
        idempotencyKey: "rp1-contextual-source-retire",
      },
    );
    await expect(
      harness.designService.finalizeCandidates(
        harness.daniel.id,
        harness.caseId,
        session.id,
        {
          expectedSessionVersion: 1,
          expectedCandidateSetVersion: null,
          idempotencyKey: "rp1-contextual-source-finalize",
        },
      ),
    ).rejects.toMatchObject({ code: "stale_version" });
    const readback = await harness.designService.read(
      harness.daniel.id,
      harness.caseId,
    );
    expect(readback.currentSession).toBeNull();
    expect(readback.history[0]).toMatchObject({
      id: session.id,
      state: "invalidated",
    });
    const [candidateSetCount] = await connection.database
      .select({ value: count() })
      .from(repairPlanCandidateSetVersions)
      .where(
        and(
          eq(repairPlanCandidateSetVersions.sessionId, session.id),
          eq(
            repairPlanCandidateSetVersions.fixtureNamespace,
            harness.fixtureNamespace,
          ),
        ),
      );
    expect(candidateSetCount?.value).toBe(0);
  });

  it("[EMO-RP-FIT-005..006] preserves owner withdrawal while a Relationship is paused and denies new fit expansion", async () => {
    const harness = await createHarness(
      "contextual-paused-withdrawal",
      "active",
      "contextual",
    );
    const started = await startSession(harness);
    const session = started.design.currentSession!;
    await setContextualFit(
      harness,
      harness.maya.id,
      session.id,
      "rp1-paused-maya-fit",
    );
    await harness.lifecycle.pause(
      harness.maya.id,
      started.design.relationshipId,
      {
        expectedVersion: 1,
        idempotencyKey: "rp1-paused-before-fit-withdrawal",
      },
    );
    await expect(
      setContextualFit(
        harness,
        harness.daniel.id,
        session.id,
        "rp1-paused-daniel-new-fit",
      ),
    ).rejects.toMatchObject({ code: "relationship_paused" });
    const withdrawn = await harness.designService.setFit(
      harness.maya.id,
      harness.caseId,
      session.id,
      {
        action: "withdraw",
        expectedSessionVersion: 1,
        expectedFitVersion: 1,
        idempotencyKey: "rp1-paused-maya-withdraw-fit",
      },
    );
    expect(withdrawn.design).toMatchObject({
      readiness: "temporarily_unavailable",
      currentSession: {
        id: session.id,
        version: 1,
        state: "repair_fit_open",
        actorFit: null,
      },
    });
    expect(await designEventCount(harness)).toBe(1);
  });

  it("[EMO-RP-CO-DESIGN-003..006] keeps ballots owner-private, reveals only overlap, permits neutral continuation, and starts a later session", async () => {
    const harness = await createHarness("overlap");
    const started = await startSession(harness);
    const session = started.design.currentSession;
    if (!session) throw new Error("Expected current session.");
    expect(session).toMatchObject({
      version: 1,
      state: "ballot_open",
      candidateSetVersion: 1,
      actorBallot: null,
      resolution: null,
    });
    expect(session.candidates).toHaveLength(3);
    expect(await designEventCount(harness)).toBe(1);

    const first = await harness.designService.submitBallot(
      harness.maya.id,
      harness.caseId,
      session.id,
      {
        expectedSessionVersion: 1,
        expectedCandidateSetVersion: 1,
        expectedBallotVersion: 0,
        preferredCandidateId: "cook_simple_meal",
        openToCandidateId: "short_parallel_walk",
        idempotencyKey: "rp1-maya-ballot-first",
      },
    );
    expect(first.design.currentSession?.actorBallot).toMatchObject({
      version: 1,
      preferredCandidateId: "cook_simple_meal",
      openToCandidateId: "short_parallel_walk",
    });
    const partnerBeforeOwnBallot = await harness.designService.read(
      harness.daniel.id,
      harness.caseId,
    );
    expect(partnerBeforeOwnBallot.currentSession?.actorBallot).toBeNull();
    expect(partnerBeforeOwnBallot.currentSession?.resolution).toBeNull();
    expect(await designEventCount(harness)).toBe(1);

    await harness.designService.submitBallot(
      harness.maya.id,
      harness.caseId,
      session.id,
      {
        expectedSessionVersion: 1,
        expectedCandidateSetVersion: 1,
        expectedBallotVersion: 1,
        preferredCandidateId: "short_parallel_walk",
        openToCandidateId: "cook_simple_meal",
        idempotencyKey: "rp1-maya-ballot-replace",
      },
    );
    expect(await designEventCount(harness)).toBe(1);
    const resolved = await harness.designService.submitBallot(
      harness.daniel.id,
      harness.caseId,
      session.id,
      {
        expectedSessionVersion: 1,
        expectedCandidateSetVersion: 1,
        expectedBallotVersion: 0,
        preferredCandidateId: "ten_minute_planning_checkin",
        openToCandidateId: "short_parallel_walk",
        idempotencyKey: "rp1-daniel-ballot-overlap",
      },
    );
    expect(resolved.design.currentSession).toMatchObject({
      version: 2,
      state: "overlap_resolved",
      resolution: {
        kind: "overlap",
        candidateIds: ["short_parallel_walk"],
      },
    });
    const mayaResolved = await harness.designService.read(
      harness.maya.id,
      harness.caseId,
    );
    expect(mayaResolved.currentSession?.resolution).toEqual(
      resolved.design.currentSession?.resolution,
    );
    expect(mayaResolved.currentSession?.actorBallot).toMatchObject({
      preferredCandidateId: "short_parallel_walk",
      openToCandidateId: "cook_simple_meal",
    });
    expect(resolved.design.currentSession?.actorBallot).toMatchObject({
      preferredCandidateId: "ten_minute_planning_checkin",
      openToCandidateId: "short_parallel_walk",
    });
    expect(await designEventCount(harness)).toBe(2);
    const replayed = await harness.designService.submitBallot(
      harness.daniel.id,
      harness.caseId,
      session.id,
      {
        expectedSessionVersion: 1,
        expectedCandidateSetVersion: 1,
        expectedBallotVersion: 0,
        preferredCandidateId: "ten_minute_planning_checkin",
        openToCandidateId: "short_parallel_walk",
        idempotencyKey: "rp1-daniel-ballot-overlap",
      },
    );
    expect(replayed.receipt.idempotencyStatus).toBe("replayed");
    expect(await designEventCount(harness)).toBe(2);

    const [plans] = await connection.database
      .select({ value: count() })
      .from(repairPlans)
      .where(
        and(
          eq(repairPlans.caseId, harness.caseId),
          eq(repairPlans.fixtureNamespace, harness.fixtureNamespace),
        ),
      );
    expect(plans?.value).toBe(0);
    await expect(
      harness.designService.read(randomUUID(), harness.caseId),
    ).rejects.toMatchObject({ code: "not_found" });

    const continued = await harness.designService.continueWithoutPlan(
      harness.maya.id,
      harness.caseId,
      session.id,
      {
        expectedSessionVersion: 2,
        idempotencyKey: "rp1-continue-without-plan",
      },
    );
    expect(continued.design.currentSession).toBeNull();
    expect(continued.design.history[0]).toMatchObject({
      id: session.id,
      state: "continued_without_plan",
      resolution: { kind: "overlap" },
    });
    expect(continued.design.startContext).not.toBeNull();
    const later = await startSession(
      harness,
      harness.daniel.id,
      "rp1-start-second-session",
    );
    expect(later.design.currentSession?.id).not.toBe(session.id);
    expect(later.design.history).toHaveLength(1);
  });

  it.each([
    ["maya-first", "cook_simple_meal", "short_parallel_walk"],
    ["daniel-first", "short_parallel_walk", "cook_simple_meal"],
  ] as const)(
    "[EMO-RP-CO-DESIGN-007] resolves role-swapped %s no-overlap without ballot disclosure",
    async (label, firstCandidateId, secondCandidateId) => {
      const harness = await createHarness(label);
      const started = await startSession(harness);
      const session = started.design.currentSession!;
      const firstActor = label === "maya-first" ? harness.maya : harness.daniel;
      const secondActor =
        label === "maya-first" ? harness.daniel : harness.maya;
      await harness.designService.submitBallot(
        firstActor.id,
        harness.caseId,
        session.id,
        {
          expectedSessionVersion: 1,
          expectedCandidateSetVersion: 1,
          expectedBallotVersion: 0,
          preferredCandidateId: firstCandidateId,
          openToCandidateId: null,
          idempotencyKey: `rp1-${label}-first-ballot`,
        },
      );
      const result = await harness.designService.submitBallot(
        secondActor.id,
        harness.caseId,
        session.id,
        {
          expectedSessionVersion: 1,
          expectedCandidateSetVersion: 1,
          expectedBallotVersion: 0,
          preferredCandidateId: secondCandidateId,
          openToCandidateId: null,
          idempotencyKey: `rp1-${label}-second-ballot`,
        },
      );
      expect(result.design.currentSession?.resolution).toEqual({
        kind: "no_overlap",
        candidateIds: [],
        resolvedAt: baseTime.toISOString(),
      });
      const firstView = await harness.designService.read(
        firstActor.id,
        harness.caseId,
      );
      expect(firstView.currentSession?.actorBallot?.preferredCandidateId).toBe(
        firstCandidateId,
      );
      expect(
        result.design.currentSession?.actorBallot?.preferredCandidateId,
      ).toBe(secondCandidateId);
    },
  );

  it("[EMO-RP-CO-DESIGN-008] serializes concurrent bilateral ballots into one public resolution", async () => {
    const harness = await createHarness("concurrency");
    const started = await startSession(harness);
    const session = started.design.currentSession!;
    await Promise.all([
      harness.designService.submitBallot(
        harness.maya.id,
        harness.caseId,
        session.id,
        {
          expectedSessionVersion: 1,
          expectedCandidateSetVersion: 1,
          expectedBallotVersion: 0,
          preferredCandidateId: "cook_simple_meal",
          openToCandidateId: "short_parallel_walk",
          idempotencyKey: "rp1-concurrent-maya",
        },
      ),
      harness.designService.submitBallot(
        harness.daniel.id,
        harness.caseId,
        session.id,
        {
          expectedSessionVersion: 1,
          expectedCandidateSetVersion: 1,
          expectedBallotVersion: 0,
          preferredCandidateId: "short_parallel_walk",
          openToCandidateId: "cook_simple_meal",
          idempotencyKey: "rp1-concurrent-daniel",
        },
      ),
    ]);
    const [resolutionCount] = await connection.database
      .select({ value: count() })
      .from(repairPlanOverlapResolutions)
      .where(
        and(
          eq(repairPlanOverlapResolutions.sessionId, session.id),
          eq(
            repairPlanOverlapResolutions.fixtureNamespace,
            harness.fixtureNamespace,
          ),
        ),
      );
    expect(resolutionCount?.value).toBe(1);
    expect(await designEventCount(harness)).toBe(2);
  });

  it("[EMO-RP-CO-DESIGN-009] materializes expiry and source invalidation without accepting the stale ballot", async () => {
    const expiredHarness = await createHarness("expiry");
    const expiredStart = await startSession(expiredHarness);
    const expiredSession = expiredStart.design.currentSession!;
    expiredHarness.setClock(
      new Date(baseTime.getTime() + 8 * 24 * 60 * 60 * 1_000),
    );
    await expect(
      expiredHarness.designService.submitBallot(
        expiredHarness.maya.id,
        expiredHarness.caseId,
        expiredSession.id,
        {
          expectedSessionVersion: 1,
          expectedCandidateSetVersion: 1,
          expectedBallotVersion: 0,
          preferredCandidateId: "cook_simple_meal",
          openToCandidateId: null,
          idempotencyKey: "rp1-expired-ballot",
        },
      ),
    ).rejects.toMatchObject({ code: "expired" });
    const expiredRead = await expiredHarness.designService.read(
      expiredHarness.maya.id,
      expiredHarness.caseId,
    );
    expect(expiredRead.currentSession).toBeNull();
    expect(expiredRead.history[0]?.state).toBe("expired");

    const staleHarness = await createHarness("stale-source", "active");
    const staleStart = await startSession(staleHarness);
    const staleSession = staleStart.design.currentSession!;
    const room = await staleHarness.room.getRoom(
      staleHarness.maya.id,
      staleHarness.caseId,
    );
    if (!room.agreement?.id || !room.agreement.active) {
      throw new Error("Expected active Agreement.");
    }
    await staleHarness.agreementService.act(
      staleHarness.maya.id,
      staleHarness.caseId,
      room.agreement.id,
      {
        action: "retire",
        expectedRoomVersion: room.roomVersion,
        expectedAgreementVersion: room.agreement.active.version,
        idempotencyKey: "rp1-retire-source",
      },
    );
    await expect(
      staleHarness.designService.submitBallot(
        staleHarness.daniel.id,
        staleHarness.caseId,
        staleSession.id,
        {
          expectedSessionVersion: 1,
          expectedCandidateSetVersion: 1,
          expectedBallotVersion: 0,
          preferredCandidateId: "short_parallel_walk",
          openToCandidateId: null,
          idempotencyKey: "rp1-stale-source-ballot",
        },
      ),
    ).rejects.toMatchObject({ code: "stale_version" });
    const staleRead = await staleHarness.designService.read(
      staleHarness.daniel.id,
      staleHarness.caseId,
    );
    expect(staleRead.currentSession).toBeNull();
    expect(staleRead.history[0]?.state).toBe("invalidated");
    const [acceptedStaleBallots] = await connection.database
      .select({ value: count() })
      .from(repairPlanBallotVersions)
      .where(
        and(
          eq(repairPlanBallotVersions.sessionId, staleSession.id),
          isNull(repairPlanBallotVersions.supersededAt),
          eq(
            repairPlanBallotVersions.fixtureNamespace,
            staleHarness.fixtureNamespace,
          ),
        ),
      );
    expect(acceptedStaleBallots?.value).toBe(0);
  });

  it("[EMO-RP-CO-DESIGN-011..016] versions exact drafts, activates and replaces one canonical Plan, preserves Plan-scoped outcomes, and admits repeated same-Case Hub history", async () => {
    const harness = await createHarness("canonical-plan");
    const started = await startSession(
      harness,
      harness.maya.id,
      "rp1-canonical-start-first",
    );
    const firstSession = started.design.currentSession!;
    await resolveOverlap(harness, firstSession.id, "rp1-canonical-first");
    const firstDraft = await harness.designService.proposeDraft(
      harness.maya.id,
      harness.caseId,
      firstSession.id,
      draftInput(harness, 2, 0, "rp1-canonical-first-draft"),
    );
    expect(firstDraft.design.currentSession).toMatchObject({
      version: 3,
      state: "awaiting_bilateral_confirmation",
      draft: { version: 1, actorConfirmed: false },
    });
    const eventCountBeforePrivateConfirmation = await designEventCount(harness);
    await harness.designService.confirmDraft(
      harness.maya.id,
      harness.caseId,
      firstSession.id,
      {
        expectedSessionVersion: 3,
        expectedDraftVersion: 1,
        idempotencyKey: "rp1-canonical-first-maya-confirm-old",
      },
    );
    expect(await designEventCount(harness)).toBe(
      eventCountBeforePrivateConfirmation,
    );
    const partnerAfterPrivateConfirmation = await harness.designService.read(
      harness.daniel.id,
      harness.caseId,
    );
    expect(partnerAfterPrivateConfirmation.currentSession?.draft).toMatchObject(
      {
        version: 1,
        actorConfirmed: false,
      },
    );

    const revised = await harness.designService.proposeDraft(
      harness.daniel.id,
      harness.caseId,
      firstSession.id,
      {
        ...draftInput(harness, 3, 1, "rp1-canonical-first-revision"),
        reviewCondition: "Review after ten minutes or sooner if either asks.",
      },
    );
    expect(revised.design.currentSession).toMatchObject({
      version: 4,
      draft: { version: 2, actorConfirmed: false },
    });
    const [oldConfirmationCount] = await connection.database
      .select({ value: count() })
      .from(repairPlanDraftConfirmations)
      .where(
        and(
          eq(repairPlanDraftConfirmations.sessionId, firstSession.id),
          eq(repairPlanDraftConfirmations.draftVersion, 1),
          eq(
            repairPlanDraftConfirmations.fixtureNamespace,
            harness.fixtureNamespace,
          ),
        ),
      );
    expect(oldConfirmationCount?.value).toBe(1);
    await expect(
      harness.designService.confirmDraft(
        harness.maya.id,
        harness.caseId,
        firstSession.id,
        {
          expectedSessionVersion: 4,
          expectedDraftVersion: 1,
          idempotencyKey: "rp1-canonical-stale-draft-confirm",
        },
      ),
    ).rejects.toMatchObject({ code: "stale_version" });

    await harness.designService.confirmDraft(
      harness.maya.id,
      harness.caseId,
      firstSession.id,
      {
        expectedSessionVersion: 4,
        expectedDraftVersion: 2,
        idempotencyKey: "rp1-canonical-first-maya-confirm-current",
      },
    );
    const activated = await harness.designService.confirmDraft(
      harness.daniel.id,
      harness.caseId,
      firstSession.id,
      {
        expectedSessionVersion: 4,
        expectedDraftVersion: 2,
        idempotencyKey: "rp1-canonical-first-daniel-confirm-current",
      },
    );
    expect(activated.design.currentSession).toBeNull();
    expect(activated.design.activePlan).toMatchObject({
      version: 1,
      status: "active",
      origin: "co_design_session",
      draftVersion: 2,
    });
    const firstPlanId = activated.design.activePlan!.id;
    expect(
      activated.design.history.find((item) => item.id === firstSession.id),
    ).toMatchObject({ state: "activated", activatedPlanId: firstPlanId });

    const replacementRead = await harness.designService.read(
      harness.daniel.id,
      harness.caseId,
    );
    expect(replacementRead.startContext).toMatchObject({
      expectedReplacedPlanId: firstPlanId,
      expectedReplacedPlanVersion: 1,
    });
    const replacementStarted = await harness.designService.start(
      harness.daniel.id,
      harness.caseId,
      {
        ...replacementRead.startContext!,
        idempotencyKey: "rp1-canonical-start-replacement",
      },
    );
    const replacementSession = replacementStarted.design.currentSession!;
    expect(replacementStarted.design.activePlan?.id).toBe(firstPlanId);
    await resolveOverlap(
      harness,
      replacementSession.id,
      "rp1-canonical-replacement",
    );
    await harness.designService.proposeDraft(
      harness.daniel.id,
      harness.caseId,
      replacementSession.id,
      draftInput(harness, 2, 0, "rp1-canonical-replacement-draft"),
    );
    await harness.designService.confirmDraft(
      harness.daniel.id,
      harness.caseId,
      replacementSession.id,
      {
        expectedSessionVersion: 3,
        expectedDraftVersion: 1,
        idempotencyKey: "rp1-canonical-replacement-daniel-confirm",
      },
    );
    const replacementActivated = await harness.designService.confirmDraft(
      harness.maya.id,
      harness.caseId,
      replacementSession.id,
      {
        expectedSessionVersion: 3,
        expectedDraftVersion: 1,
        idempotencyKey: "rp1-canonical-replacement-maya-confirm",
      },
    );
    const replacementPlan = replacementActivated.design.activePlan!;
    expect(replacementPlan.id).not.toBe(firstPlanId);
    const [firstPlan] = await connection.database
      .select()
      .from(repairPlans)
      .where(eq(repairPlans.id, firstPlanId))
      .limit(1);
    expect(firstPlan).toMatchObject({
      currentVersion: 2,
      currentStatus: "superseded_for_replacement",
    });
    const [firstPlanVersion] = await connection.database
      .select()
      .from(repairPlanVersions)
      .where(
        and(
          eq(repairPlanVersions.planId, firstPlanId),
          eq(repairPlanVersions.version, 2),
        ),
      )
      .limit(1);
    expect(firstPlanVersion?.status).toBe("superseded_for_replacement");

    const hub = createRepairPlanHubService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      cursorSecret: environment.SESSION_SIGNING_SECRET,
      now: () => baseTime,
    });
    const currentHub = await hub.getCurrent(harness.maya.id);
    expect(currentHub).toMatchObject({ status: "available" });
    if (currentHub.status !== "available") {
      throw new Error("Expected current Hub readback.");
    }
    expect(currentHub.plans).toHaveLength(1);
    expect(currentHub.plans[0]?.planId).toBe(replacementPlan.id);
    const firstHistory = await hub.getHistory(harness.maya.id);
    expect(firstHistory.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          caseId: harness.caseId,
          planId: firstPlanId,
          state: "superseded",
        }),
      ]),
    );

    const activityService = createActivityService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      now: () => baseTime,
    });
    const cancelled = await activityService.cancel(
      harness.maya.id,
      harness.caseId,
      replacementPlan.id,
      {
        expectedRoundVersion: null,
        expectedDesignSessionId: replacementSession.id,
        expectedDesignDraftVersion: 1,
        expectedPlanVersion: 1,
        idempotencyKey: "rp1-canonical-cancel-replacement",
      },
    );
    expect(cancelled.activity).toBeNull();
    const afterCancellation = await harness.designService.read(
      harness.maya.id,
      harness.caseId,
    );
    expect(afterCancellation.activePlan).toBeNull();
    const finalHistory = await hub.getHistory(harness.maya.id);
    expect(
      finalHistory.items.filter((item) => item.caseId === harness.caseId),
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ planId: firstPlanId, state: "superseded" }),
        expect.objectContaining({
          planId: replacementPlan.id,
          state: "cancelled",
        }),
      ]),
    );
    const outcomes = await connection.database
      .select()
      .from(privateOutcomes)
      .where(
        and(
          eq(privateOutcomes.caseId, harness.caseId),
          eq(privateOutcomes.fixtureNamespace, harness.fixtureNamespace),
        ),
      );
    expect(outcomes).toHaveLength(4);
    expect(
      outcomes.every((outcome) => outcome.currentStatus === "available"),
    ).toBe(true);
  });

  it("[EMO-RP-CO-DESIGN-017] serializes bilateral draft confirmation into exactly one canonical Plan and replays both owner receipts", async () => {
    const harness = await createHarness("canonical-plan-concurrency");
    const started = await startSession(
      harness,
      harness.maya.id,
      "rp1-canonical-concurrent-start",
    );
    const session = started.design.currentSession!;
    await resolveOverlap(
      harness,
      session.id,
      "rp1-canonical-concurrent-overlap",
    );
    await harness.designService.proposeDraft(
      harness.maya.id,
      harness.caseId,
      session.id,
      draftInput(harness, 2, 0, "rp1-canonical-concurrent-draft"),
    );

    const confirmations = await Promise.all([
      harness.designService.confirmDraft(
        harness.maya.id,
        harness.caseId,
        session.id,
        {
          expectedSessionVersion: 3,
          expectedDraftVersion: 1,
          idempotencyKey: "rp1-canonical-concurrent-maya",
        },
      ),
      harness.designService.confirmDraft(
        harness.daniel.id,
        harness.caseId,
        session.id,
        {
          expectedSessionVersion: 3,
          expectedDraftVersion: 1,
          idempotencyKey: "rp1-canonical-concurrent-daniel",
        },
      ),
    ]);
    expect(
      confirmations.some((confirmation) =>
        Boolean(confirmation.design.activePlan),
      ),
    ).toBe(true);

    const [planCount] = await connection.database
      .select({ value: count() })
      .from(repairPlans)
      .where(
        and(
          eq(repairPlans.caseId, harness.caseId),
          eq(repairPlans.fixtureNamespace, harness.fixtureNamespace),
        ),
      );
    const [confirmationCount] = await connection.database
      .select({ value: count() })
      .from(repairPlanDraftConfirmations)
      .where(
        and(
          eq(repairPlanDraftConfirmations.sessionId, session.id),
          eq(repairPlanDraftConfirmations.draftVersion, 1),
          eq(
            repairPlanDraftConfirmations.fixtureNamespace,
            harness.fixtureNamespace,
          ),
        ),
      );
    expect(planCount?.value).toBe(1);
    expect(confirmationCount?.value).toBe(2);

    const replayed = await harness.designService.confirmDraft(
      harness.maya.id,
      harness.caseId,
      session.id,
      {
        expectedSessionVersion: 3,
        expectedDraftVersion: 1,
        idempotencyKey: "rp1-canonical-concurrent-maya",
      },
    );
    expect(replayed.receipt.idempotencyStatus).toBe("replayed");
    expect(replayed.design.activePlan).toMatchObject({
      status: "active",
      origin: "co_design_session",
    });
  });

  it("[EMO-RP-CO-DESIGN-010] denies creation while default-off but retains paused read, neutral exit, and replay", async () => {
    const harness = await createHarness("default-off");
    const disabled = createRepairPlanDesignService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      now: () => baseTime,
    });
    const read = await disabled.read(harness.maya.id, harness.caseId);
    expect(read).toMatchObject({
      readiness: "temporarily_unavailable",
      currentSession: null,
      startContext: null,
    });
    const enabledRead = await harness.designService.read(
      harness.maya.id,
      harness.caseId,
    );
    await expect(
      disabled.start(harness.maya.id, harness.caseId, {
        ...enabledRead.startContext!,
        idempotencyKey: "rp1-default-off-start",
      }),
    ).rejects.toMatchObject({ code: "invalid_transition" });
    const started = await startSession(
      harness,
      harness.maya.id,
      "rp1-rollback-existing-session",
    );
    const session = started.design.currentSession!;
    await harness.lifecycle.pause(harness.maya.id, enabledRead.relationshipId, {
      expectedVersion: 1,
      idempotencyKey: "rp1-pause-before-rollback-exit",
    });
    const pausedRead = await disabled.read(harness.daniel.id, harness.caseId);
    expect(pausedRead).toMatchObject({
      readiness: "temporarily_unavailable",
      currentSession: { id: session.id, state: "ballot_open" },
      startContext: null,
    });
    const continued = await disabled.continueWithoutPlan(
      harness.daniel.id,
      harness.caseId,
      session.id,
      {
        expectedSessionVersion: 1,
        idempotencyKey: "rp1-paused-rollback-exit",
      },
    );
    expect(continued.design).toMatchObject({
      readiness: "temporarily_unavailable",
      currentSession: null,
      history: [{ id: session.id, state: "continued_without_plan" }],
    });
    const replayed = await disabled.continueWithoutPlan(
      harness.daniel.id,
      harness.caseId,
      session.id,
      {
        expectedSessionVersion: 1,
        idempotencyKey: "rp1-paused-rollback-exit",
      },
    );
    expect(replayed.receipt.idempotencyStatus).toBe("replayed");
  });
});
