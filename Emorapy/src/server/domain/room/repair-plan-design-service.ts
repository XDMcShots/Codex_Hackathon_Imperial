import { randomUUID } from "node:crypto";

import { and, desc, eq, inArray, isNull } from "drizzle-orm";
import { z } from "zod";

import { disabledRepairPlanCoDesignEnvironment } from "@/server/config/repair-plan-co-design-environment";
import type { EmorapyDatabase } from "@/server/data/database";
import {
  activityRounds,
  operationReceipts,
  repairPlanBallotVersions,
  repairPlanCandidateSetVersions,
  repairPlanDesignSessions,
  repairPlanOverlapResolutions,
  repairPlans,
} from "@/server/data/schema";
import {
  activityCatalog,
  activityCatalogVersion,
} from "@/server/domain/room/activity-catalog";
import { readCurrentActivityAgreementSourceUsing } from "@/server/domain/room/activity-source-policy";
import { createRepairPlanDesignActivationCommands } from "@/server/domain/room/repair-plan-design-activation-service";
import { createRepairPlanDesignSelectionCommands } from "@/server/domain/room/repair-plan-design-selection-service";
import {
  lockRepairPlanDesignCase as lockCase,
  publishRepairPlanDesignChange as publishDesignChange,
  repairPlanDesignAuthorityMatches as authorityMatches,
  repairPlanDesignCurrentSessionStates as currentSessionStates,
  repairPlanDesignDigest as digest,
  repairPlanDesignPreActivationStates as preActivationMutableStates,
  repairPlanDesignReadinessPolicyVersion as readinessPolicyVersion,
  repairPlanDesignSelectionPolicyVersion as selectionPolicyVersion,
  repairPlanDesignSessionLifetimeMs as sessionLifetimeMs,
  repairPlanDesignSourceMatches as sourceMatches,
  materializeExpiredRepairPlanDesignSessionUsing,
  replayRepairPlanDesignCommandUsing,
  terminateRepairPlanDesignSession as terminateStaleSession,
  type RepairPlanDesignServiceOptions as Options,
  type RepairPlanDesignTransaction as Transaction,
} from "@/server/domain/room/repair-plan-design-command-support";
import {
  perspectiveExchangeFingerprint,
  type CommandReceipt,
} from "@/server/domain/room/perspective-exchange-service-contracts";
import { readRepairPlanDesignUsing } from "@/server/domain/room/repair-plan-design-read-model";
import {
  roomRepairPlanDesignBallotRequestSchema,
  roomRepairPlanDesignContinueRequestSchema,
  roomRepairPlanDesignStartRequestSchema,
} from "@/server/domain/room/room-request-schemas";
import {
  authorizeRoomCapabilityReductionUsing,
  authorizeRoomUsing,
} from "@/server/domain/room/room-service";
import { ApplicationError } from "@/shared/contracts/application-error";

const idempotencyKey = z.string().regex(/^[A-Za-z0-9_-]{8,128}$/);
const startSchema = roomRepairPlanDesignStartRequestSchema.extend({
  idempotencyKey,
});
const ballotSchema = roomRepairPlanDesignBallotRequestSchema.extend({
  idempotencyKey,
});
const continueSchema = roomRepairPlanDesignContinueRequestSchema.extend({
  idempotencyKey,
});

export function createRepairPlanDesignService(options: Options) {
  const environment =
    options.environment ?? disabledRepairPlanCoDesignEnvironment;
  const now = options.now ?? (() => new Date());
  const createId = options.createId ?? randomUUID;
  const activationCommands = createRepairPlanDesignActivationCommands(options, {
    environment,
    now,
    createId,
  });
  const selectionCommands = createRepairPlanDesignSelectionCommands(options, {
    environment,
    now,
    createId,
  });

  async function materializeExpiryIfNeeded(
    actorUserId: string,
    caseId: string,
  ) {
    return options.database.transaction(async (transaction) => {
      await lockCase(transaction, options.fixtureNamespace, caseId);
      return materializeExpiredRepairPlanDesignSessionUsing(
        transaction,
        options,
        actorUserId,
        caseId,
        now(),
        createId,
      );
    });
  }

  async function read(actorUserId: string, caseId: string) {
    const design = await readRepairPlanDesignUsing(
      options.database,
      options.fixtureNamespace,
      actorUserId,
      caseId,
      environment.enabled,
    );
    if (
      !design.currentSession ||
      new Date(design.currentSession.expiresAt).getTime() > now().getTime()
    ) {
      return design;
    }
    await materializeExpiryIfNeeded(actorUserId, caseId);
    return readRepairPlanDesignUsing(
      options.database,
      options.fixtureNamespace,
      actorUserId,
      caseId,
      environment.enabled,
    );
  }

  async function replayUsing(
    database: EmorapyDatabase | Transaction,
    actorUserId: string,
    caseId: string,
    commandType: string,
    key: string,
    requestFingerprint: string,
  ) {
    return replayRepairPlanDesignCommandUsing(
      database,
      options,
      environment.enabled,
      actorUserId,
      caseId,
      commandType,
      key,
      requestFingerprint,
    );
  }

  async function start(
    actorUserId: string,
    caseId: string,
    rawInput: z.input<typeof startSchema>,
  ) {
    const parsed = startSchema.safeParse(rawInput);
    if (!parsed.success) throw new ApplicationError("invalid_request");
    if (!environment.enabled) throw new ApplicationError("invalid_transition");
    const input = parsed.data;
    const commandType = "repair_plan_design.start";
    const requestFingerprint = perspectiveExchangeFingerprint({
      caseId,
      ...input,
      idempotencyKey: undefined,
    });
    const replay = await replayUsing(
      options.database,
      actorUserId,
      caseId,
      commandType,
      input.idempotencyKey,
      requestFingerprint,
    );
    if (replay) return replay;
    return options.database.transaction(async (transaction) => {
      await lockCase(transaction, options.fixtureNamespace, caseId);
      const transactionReplay = await replayUsing(
        transaction,
        actorUserId,
        caseId,
        commandType,
        input.idempotencyKey,
        requestFingerprint,
      );
      if (transactionReplay) return transactionReplay;
      const room = await authorizeRoomUsing(
        transaction,
        options.fixtureNamespace,
        actorUserId,
        caseId,
      );
      if (room.roomVersion !== input.expectedRoomVersion) {
        throw new ApplicationError("stale_version");
      }
      const [existing] = await transaction
        .select()
        .from(repairPlanDesignSessions)
        .where(
          and(
            eq(repairPlanDesignSessions.caseId, caseId),
            inArray(repairPlanDesignSessions.state, currentSessionStates),
            eq(
              repairPlanDesignSessions.fixtureNamespace,
              options.fixtureNamespace,
            ),
          ),
        )
        .limit(1);
      const currentTime = now();
      if (existing) {
        if (
          !preActivationMutableStates.includes(
            existing.state as (typeof preActivationMutableStates)[number],
          ) ||
          existing.expiresAt.getTime() > currentTime.getTime()
        ) {
          throw new ApplicationError("invalid_transition");
        }
        const sessionChanged = await transaction
          .update(repairPlanDesignSessions)
          .set({
            version: existing.version + 1,
            state: "expired",
            updatedAt: currentTime,
            resolvedAt: currentTime,
          })
          .where(
            and(
              eq(repairPlanDesignSessions.id, existing.id),
              eq(repairPlanDesignSessions.version, existing.version),
              inArray(
                repairPlanDesignSessions.state,
                preActivationMutableStates,
              ),
            ),
          )
          .returning({ id: repairPlanDesignSessions.id });
        if (sessionChanged.length !== 1) {
          throw new ApplicationError("stale_version");
        }
      }
      const [activePlan] = await transaction
        .select({
          id: repairPlans.id,
          version: repairPlans.currentVersion,
        })
        .from(repairPlans)
        .where(
          and(
            eq(repairPlans.caseId, caseId),
            eq(repairPlans.currentStatus, "active"),
            eq(repairPlans.fixtureNamespace, options.fixtureNamespace),
          ),
        )
        .limit(1);
      const [legacyCurrent] = await transaction
        .select({ id: activityRounds.id })
        .from(activityRounds)
        .where(
          and(
            eq(activityRounds.caseId, caseId),
            inArray(activityRounds.status, ["open", "awaiting_confirmation"]),
            eq(activityRounds.fixtureNamespace, options.fixtureNamespace),
          ),
        )
        .limit(1);
      if (
        legacyCurrent ||
        (activePlan
          ? input.expectedReplacedPlanId !== activePlan.id ||
            input.expectedReplacedPlanVersion !== activePlan.version
          : input.expectedReplacedPlanId !== null ||
            input.expectedReplacedPlanVersion !== null)
      ) {
        throw new ApplicationError("invalid_transition");
      }
      const source = await readCurrentActivityAgreementSourceUsing(
        transaction,
        options.fixtureNamespace,
        caseId,
      );
      if (
        input.expectedCatalogVersion !== activityCatalogVersion ||
        !source ||
        source.latestAgreementVersion !==
          input.expectedLatestAgreementVersion ||
        source.activeAgreementVersion !==
          input.expectedActiveAgreementVersion ||
        source.unresolvedId !== input.expectedUnresolvedId
      ) {
        throw new ApplicationError("stale_version");
      }
      const sessionId = createId();
      const operationId = createId();
      const fixedCatalogMode = !environment.contextualSelectionEnabled;
      const candidateSnapshots = fixedCatalogMode
        ? activityCatalog.map((candidate) => ({
            ...candidate,
            preparation: [...candidate.preparation],
          }))
        : [];
      const authorityFence = {
        caseId,
        roomId: room.roomId,
        relationshipId: room.relationshipId,
        participantUserIds: room.participants
          .map((participant) => participant.id)
          .sort(),
        latestAgreementVersion: source.latestAgreementVersion,
        activeAgreementVersion: source.activeAgreementVersion,
        unresolvedId: source.unresolvedId,
        readinessPolicyVersion,
      };
      const sourceManifestDigest = digest({
        latestAgreementVersion: source.latestAgreementVersion,
        activeAgreementVersion: source.activeAgreementVersion,
        unresolvedId: source.unresolvedId,
      });
      await transaction.insert(operationReceipts).values({
        id: operationId,
        actorUserId,
        commandType,
        idempotencyKey: input.idempotencyKey,
        requestFingerprint,
        targetId: sessionId,
        resultingVersion: 1,
        committedAt: currentTime,
        fixtureNamespace: options.fixtureNamespace,
      });
      await transaction.insert(repairPlanDesignSessions).values({
        id: sessionId,
        caseId,
        roomId: room.roomId,
        relationshipId: room.relationshipId,
        version: 1,
        readinessPolicyVersion,
        sourceAgreementLatestVersion: source.latestAgreementVersion,
        sourceAgreementActiveVersion: source.activeAgreementVersion,
        sourceAgreementUnresolvedId: source.unresolvedId,
        participantUserIds: authorityFence.participantUserIds,
        authorityFenceDigest: digest(authorityFence),
        state: fixedCatalogMode ? "ballot_open" : "repair_fit_open",
        currentCandidateSetVersion: fixedCatalogMode ? 1 : null,
        alternativeSetCount: 0,
        replacedPlanId: activePlan?.id ?? null,
        replacedPlanVersion: activePlan?.version ?? null,
        createdByUserId: actorUserId,
        createdAt: currentTime,
        updatedAt: currentTime,
        expiresAt: new Date(currentTime.getTime() + sessionLifetimeMs),
        fixtureNamespace: options.fixtureNamespace,
      });
      if (fixedCatalogMode) {
        await transaction.insert(repairPlanCandidateSetVersions).values({
          sessionId,
          version: 1,
          candidateSourceVersion: activityCatalogVersion,
          selectionPolicyVersion,
          candidateSnapshots,
          sharedSourceManifestDigest: sourceManifestDigest,
          publicEffectDependencyDigest: digest({
            authorityFence,
            candidateSourceVersion: activityCatalogVersion,
            candidateSnapshots,
          }),
          selectionOutcome: "reviewed_general_set",
          createdAt: currentTime,
          fixtureNamespace: options.fixtureNamespace,
        });
      }
      await publishDesignChange(transaction, {
        fixtureNamespace: options.fixtureNamespace,
        caseId,
        expectedRoomVersion: room.roomVersion,
        sessionId,
        eventId: createId(),
        changedAt: currentTime,
      });
      const design = await readRepairPlanDesignUsing(
        transaction,
        options.fixtureNamespace,
        actorUserId,
        caseId,
        environment.enabled,
      );
      return {
        design,
        receipt: {
          operationId,
          commandType,
          targetId: sessionId,
          resultingVersion: 1,
          idempotencyStatus: "created" as const,
          committedAt: currentTime.toISOString(),
        } satisfies CommandReceipt,
      };
    });
  }

  async function submitBallot(
    actorUserId: string,
    caseId: string,
    sessionId: string,
    rawInput: z.input<typeof ballotSchema>,
  ) {
    const parsed = ballotSchema.safeParse(rawInput);
    if (!parsed.success) throw new ApplicationError("invalid_request");
    if (!environment.enabled) throw new ApplicationError("invalid_transition");
    const input = parsed.data;
    const commandType = "repair_plan_design.ballot";
    const requestFingerprint = perspectiveExchangeFingerprint({
      caseId,
      sessionId,
      ...input,
      idempotencyKey: undefined,
    });
    const replay = await replayUsing(
      options.database,
      actorUserId,
      caseId,
      commandType,
      input.idempotencyKey,
      requestFingerprint,
    );
    if (replay) return replay;
    const outcome = await options.database.transaction(async (transaction) => {
      await lockCase(transaction, options.fixtureNamespace, caseId);
      const transactionReplay = await replayUsing(
        transaction,
        actorUserId,
        caseId,
        commandType,
        input.idempotencyKey,
        requestFingerprint,
      );
      if (transactionReplay) {
        return { kind: "success" as const, value: transactionReplay };
      }
      const room = await authorizeRoomUsing(
        transaction,
        options.fixtureNamespace,
        actorUserId,
        caseId,
      );
      const [session] = await transaction
        .select()
        .from(repairPlanDesignSessions)
        .where(
          and(
            eq(repairPlanDesignSessions.id, sessionId),
            eq(repairPlanDesignSessions.caseId, caseId),
            eq(
              repairPlanDesignSessions.fixtureNamespace,
              options.fixtureNamespace,
            ),
          ),
        )
        .limit(1);
      if (!session || session.state !== "ballot_open") {
        throw new ApplicationError("stale_version");
      }
      const currentTime = now();
      if (session.expiresAt.getTime() <= currentTime.getTime()) {
        await terminateStaleSession(
          transaction,
          options,
          session,
          room.roomVersion,
          "expired",
          currentTime,
          createId,
        );
        return { kind: "expired" as const };
      }
      const source = await readCurrentActivityAgreementSourceUsing(
        transaction,
        options.fixtureNamespace,
        caseId,
      );
      if (!authorityMatches(room, session) || !sourceMatches(source, session)) {
        await terminateStaleSession(
          transaction,
          options,
          session,
          room.roomVersion,
          "invalidated",
          currentTime,
          createId,
        );
        return { kind: "invalidated" as const };
      }
      if (
        session.version !== input.expectedSessionVersion ||
        session.currentCandidateSetVersion === null ||
        session.currentCandidateSetVersion !== input.expectedCandidateSetVersion
      ) {
        throw new ApplicationError("stale_version");
      }
      const [candidateSet] = await transaction
        .select()
        .from(repairPlanCandidateSetVersions)
        .where(
          and(
            eq(repairPlanCandidateSetVersions.sessionId, session.id),
            eq(
              repairPlanCandidateSetVersions.version,
              input.expectedCandidateSetVersion,
            ),
            eq(
              repairPlanCandidateSetVersions.fixtureNamespace,
              options.fixtureNamespace,
            ),
          ),
        )
        .limit(1);
      if (!candidateSet || !Array.isArray(candidateSet.candidateSnapshots)) {
        throw new ApplicationError("internal_failure");
      }
      const candidateIds = candidateSet.candidateSnapshots.map(
        (candidate) => candidate.id,
      );
      if (
        !candidateIds.includes(input.preferredCandidateId) ||
        (input.openToCandidateId !== null &&
          !candidateIds.includes(input.openToCandidateId))
      ) {
        throw new ApplicationError("invalid_request");
      }
      const [latestBallot] = await transaction
        .select()
        .from(repairPlanBallotVersions)
        .where(
          and(
            eq(repairPlanBallotVersions.sessionId, session.id),
            eq(repairPlanBallotVersions.participantUserId, actorUserId),
            eq(
              repairPlanBallotVersions.fixtureNamespace,
              options.fixtureNamespace,
            ),
          ),
        )
        .orderBy(desc(repairPlanBallotVersions.version))
        .limit(1);
      const existingBallot =
        latestBallot?.supersededAt === null ? latestBallot : null;
      if (
        (existingBallot?.version ?? 0) !== input.expectedBallotVersion ||
        (existingBallot !== null &&
          existingBallot.candidateSetVersion !==
            input.expectedCandidateSetVersion)
      ) {
        throw new ApplicationError("stale_version");
      }
      const ballotVersion = (latestBallot?.version ?? 0) + 1;
      const operationId = createId();
      await transaction.insert(operationReceipts).values({
        id: operationId,
        actorUserId,
        commandType,
        idempotencyKey: input.idempotencyKey,
        requestFingerprint,
        targetId: session.id,
        resultingVersion: session.version,
        committedAt: currentTime,
        fixtureNamespace: options.fixtureNamespace,
      });
      if (existingBallot) {
        await transaction
          .update(repairPlanBallotVersions)
          .set({ supersededAt: currentTime })
          .where(eq(repairPlanBallotVersions.id, existingBallot.id));
      }
      await transaction.insert(repairPlanBallotVersions).values({
        id: createId(),
        sessionId: session.id,
        candidateSetVersion: input.expectedCandidateSetVersion,
        participantUserId: actorUserId,
        version: ballotVersion,
        preferredCandidateId: input.preferredCandidateId,
        openToCandidateId: input.openToCandidateId,
        operationId,
        submittedAt: currentTime,
        fixtureNamespace: options.fixtureNamespace,
      });
      const ballots = await transaction
        .select({
          participantUserId: repairPlanBallotVersions.participantUserId,
          preferredCandidateId: repairPlanBallotVersions.preferredCandidateId,
          openToCandidateId: repairPlanBallotVersions.openToCandidateId,
        })
        .from(repairPlanBallotVersions)
        .where(
          and(
            eq(repairPlanBallotVersions.sessionId, session.id),
            isNull(repairPlanBallotVersions.supersededAt),
            eq(
              repairPlanBallotVersions.fixtureNamespace,
              options.fixtureNamespace,
            ),
          ),
        );
      const participantIds = new Set(
        room.participants.map((participant) => participant.id),
      );
      if (
        ballots.some(
          (ballot) => !participantIds.has(ballot.participantUserId),
        ) ||
        ballots.length > participantIds.size
      ) {
        throw new ApplicationError("internal_failure");
      }
      let resultingVersion = session.version;
      if (ballots.length === participantIds.size) {
        const positiveSets = ballots.map(
          (ballot) =>
            new Set(
              [ballot.preferredCandidateId, ballot.openToCandidateId].filter(
                (candidateId): candidateId is string => candidateId !== null,
              ),
            ),
        );
        const overlapCandidateIds = candidateIds.filter((candidateId) =>
          positiveSets.every((positive) => positive.has(candidateId)),
        );
        resultingVersion = session.version + 1;
        await transaction.insert(repairPlanOverlapResolutions).values({
          id: createId(),
          sessionId: session.id,
          candidateSetVersion: input.expectedCandidateSetVersion,
          candidateIds: overlapCandidateIds,
          resolutionClass:
            overlapCandidateIds.length > 0 ? "overlap" : "no_overlap",
          operationId,
          resolvedAt: currentTime,
          fixtureNamespace: options.fixtureNamespace,
        });
        const sessionChanged = await transaction
          .update(repairPlanDesignSessions)
          .set({
            version: resultingVersion,
            state: "overlap_resolved",
            updatedAt: currentTime,
          })
          .where(
            and(
              eq(repairPlanDesignSessions.id, session.id),
              eq(repairPlanDesignSessions.version, session.version),
              eq(repairPlanDesignSessions.state, "ballot_open"),
            ),
          )
          .returning({ id: repairPlanDesignSessions.id });
        if (sessionChanged.length !== 1) {
          throw new ApplicationError("stale_version");
        }
        await transaction
          .update(operationReceipts)
          .set({ resultingVersion })
          .where(eq(operationReceipts.id, operationId));
        await publishDesignChange(transaction, {
          fixtureNamespace: options.fixtureNamespace,
          caseId,
          expectedRoomVersion: room.roomVersion,
          sessionId: session.id,
          eventId: createId(),
          changedAt: currentTime,
        });
      }
      const design = await readRepairPlanDesignUsing(
        transaction,
        options.fixtureNamespace,
        actorUserId,
        caseId,
        environment.enabled,
      );
      return {
        kind: "success" as const,
        value: {
          design,
          receipt: {
            operationId,
            commandType,
            targetId: session.id,
            resultingVersion,
            idempotencyStatus: "created" as const,
            committedAt: currentTime.toISOString(),
          } satisfies CommandReceipt,
        },
      };
    });
    if (outcome.kind === "expired") throw new ApplicationError("expired");
    if (outcome.kind === "invalidated") {
      throw new ApplicationError("stale_version");
    }
    return outcome.value;
  }

  async function continueWithoutPlan(
    actorUserId: string,
    caseId: string,
    sessionId: string,
    rawInput: z.input<typeof continueSchema>,
  ) {
    const parsed = continueSchema.safeParse(rawInput);
    if (!parsed.success) throw new ApplicationError("invalid_request");
    const input = parsed.data;
    const commandType = "repair_plan_design.continue_without_plan";
    const requestFingerprint = perspectiveExchangeFingerprint({
      caseId,
      sessionId,
      ...input,
      idempotencyKey: undefined,
    });
    const replay = await replayUsing(
      options.database,
      actorUserId,
      caseId,
      commandType,
      input.idempotencyKey,
      requestFingerprint,
    );
    if (replay) return replay;
    const outcome = await options.database.transaction(async (transaction) => {
      await lockCase(transaction, options.fixtureNamespace, caseId);
      const transactionReplay = await replayUsing(
        transaction,
        actorUserId,
        caseId,
        commandType,
        input.idempotencyKey,
        requestFingerprint,
      );
      if (transactionReplay) {
        return { kind: "success" as const, value: transactionReplay };
      }
      const room = await authorizeRoomCapabilityReductionUsing(
        transaction,
        options.fixtureNamespace,
        actorUserId,
        caseId,
      );
      const [session] = await transaction
        .select()
        .from(repairPlanDesignSessions)
        .where(
          and(
            eq(repairPlanDesignSessions.id, sessionId),
            eq(repairPlanDesignSessions.caseId, caseId),
            inArray(repairPlanDesignSessions.state, preActivationMutableStates),
            eq(
              repairPlanDesignSessions.fixtureNamespace,
              options.fixtureNamespace,
            ),
          ),
        )
        .limit(1);
      if (!session || session.version !== input.expectedSessionVersion) {
        throw new ApplicationError("stale_version");
      }
      const currentTime = now();
      if (session.expiresAt.getTime() <= currentTime.getTime()) {
        await terminateStaleSession(
          transaction,
          options,
          session,
          room.roomVersion,
          "expired",
          currentTime,
          createId,
        );
        return { kind: "expired" as const };
      }
      const operationId = createId();
      const resultingVersion = session.version + 1;
      await transaction.insert(operationReceipts).values({
        id: operationId,
        actorUserId,
        commandType,
        idempotencyKey: input.idempotencyKey,
        requestFingerprint,
        targetId: session.id,
        resultingVersion,
        committedAt: currentTime,
        fixtureNamespace: options.fixtureNamespace,
      });
      const changed = await transaction
        .update(repairPlanDesignSessions)
        .set({
          version: resultingVersion,
          state: "continued_without_plan",
          updatedAt: currentTime,
          resolvedAt: currentTime,
        })
        .where(
          and(
            eq(repairPlanDesignSessions.id, session.id),
            eq(repairPlanDesignSessions.version, session.version),
            inArray(repairPlanDesignSessions.state, preActivationMutableStates),
          ),
        )
        .returning({ id: repairPlanDesignSessions.id });
      if (changed.length !== 1) throw new ApplicationError("stale_version");
      await publishDesignChange(transaction, {
        fixtureNamespace: options.fixtureNamespace,
        caseId,
        expectedRoomVersion: room.roomVersion,
        sessionId: session.id,
        eventId: createId(),
        changedAt: currentTime,
      });
      const design = await readRepairPlanDesignUsing(
        transaction,
        options.fixtureNamespace,
        actorUserId,
        caseId,
        environment.enabled,
      );
      return {
        kind: "success" as const,
        value: {
          design,
          receipt: {
            operationId,
            commandType,
            targetId: session.id,
            resultingVersion,
            idempotencyStatus: "created" as const,
            committedAt: currentTime.toISOString(),
          } satisfies CommandReceipt,
        },
      };
    });
    if (outcome.kind === "expired") throw new ApplicationError("expired");
    return outcome.value;
  }

  return {
    read,
    start,
    submitBallot,
    continueWithoutPlan,
    ...selectionCommands,
    ...activationCommands,
  };
}
