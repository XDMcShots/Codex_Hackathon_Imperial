import { and, eq, inArray } from "drizzle-orm";
import { z } from "zod";

import type { RepairPlanCoDesignEnvironment } from "@/server/config/repair-plan-co-design-environment";
import {
  activityRounds,
  repairPlanVersions,
  repairPlans,
} from "@/server/data/schema/activity";
import {
  repairPlanCandidateSetVersions,
  repairPlanDesignSessions,
  repairPlanDraftConfirmations,
  repairPlanDraftVersions,
  repairPlanOverlapResolutions,
} from "@/server/data/schema/repair-plan-design";
import { operationReceipts } from "@/server/data/schema/relationship";
import {
  createPrivateOutcomeFollowUpsUsing,
  openInactivePrivateOutcomeFollowUpsUsing,
} from "@/server/domain/outcomes/outcome-follow-up";
import { readCurrentActivityAgreementSourceUsing } from "@/server/domain/room/activity-source-policy";
import {
  lockRepairPlanDesignCase,
  publishRepairPlanDesignChange,
  repairPlanDesignAuthorityMatches,
  repairPlanDesignDigest,
  repairPlanDesignSourceMatches,
  replayRepairPlanDesignCommandUsing,
  terminateRepairPlanDesignSession,
  type RepairPlanDesignServiceOptions,
} from "@/server/domain/room/repair-plan-design-command-support";
import { parseRepairPlanCandidates } from "@/server/domain/room/repair-plan-design-parsers";
import { readRepairPlanDesignUsing } from "@/server/domain/room/repair-plan-design-read-model";
import {
  perspectiveExchangeFingerprint,
  type CommandReceipt,
} from "@/server/domain/room/perspective-exchange-service-contracts";
import {
  roomRepairPlanDesignConfirmationRequestSchema,
  roomRepairPlanDesignDraftRequestSchema,
} from "@/server/domain/room/room-request-schemas";
import { authorizeRoomUsing } from "@/server/domain/room/room-service";
import { ApplicationError } from "@/shared/contracts/application-error";
import type { RepairPlanDraftContent } from "@/shared/contracts/repair-plan-design";

const idempotencyKey = z.string().regex(/^[A-Za-z0-9_-]{8,128}$/);
const draftSchema = roomRepairPlanDesignDraftRequestSchema.extend({
  idempotencyKey,
});
const confirmationSchema = roomRepairPlanDesignConfirmationRequestSchema.extend(
  { idempotencyKey },
);
const draftStates = [
  "overlap_resolved",
  "draft_open",
  "awaiting_bilateral_confirmation",
] as const;
const confirmationStates = [
  "draft_open",
  "awaiting_bilateral_confirmation",
] as const;

type Runtime = Readonly<{
  environment: RepairPlanCoDesignEnvironment;
  now: () => Date;
  createId: () => string;
}>;

function draftContent(
  input: z.output<typeof draftSchema>,
): RepairPlanDraftContent {
  return {
    objective: input.objective,
    actionSequence: input.actionSequence,
    voluntaryRoles: input.voluntaryRoles,
    timeBand: input.timeBand,
    locationMode: input.locationMode,
    stopCondition: input.stopCondition,
    fallback: input.fallback,
    reviewCondition: input.reviewCondition,
    evidenceLimitation: input.evidenceLimitation,
  };
}

export function createRepairPlanDesignActivationCommands(
  options: RepairPlanDesignServiceOptions,
  runtime: Runtime,
) {
  async function proposeDraft(
    actorUserId: string,
    caseId: string,
    sessionId: string,
    rawInput: z.input<typeof draftSchema>,
  ) {
    const parsed = draftSchema.safeParse(rawInput);
    if (!parsed.success) throw new ApplicationError("invalid_request");
    if (!runtime.environment.enabled) {
      throw new ApplicationError("invalid_transition");
    }
    const input = parsed.data;
    const commandType = "repair_plan_design.draft";
    const requestFingerprint = perspectiveExchangeFingerprint({
      caseId,
      sessionId,
      ...input,
      idempotencyKey: undefined,
    });
    const replay = await replayRepairPlanDesignCommandUsing(
      options.database,
      options,
      runtime.environment.enabled,
      actorUserId,
      caseId,
      commandType,
      input.idempotencyKey,
      requestFingerprint,
    );
    if (replay) return replay;

    const outcome = await options.database.transaction(async (transaction) => {
      await lockRepairPlanDesignCase(
        transaction,
        options.fixtureNamespace,
        caseId,
      );
      const transactionReplay = await replayRepairPlanDesignCommandUsing(
        transaction,
        options,
        runtime.environment.enabled,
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
            inArray(repairPlanDesignSessions.state, draftStates),
            eq(
              repairPlanDesignSessions.fixtureNamespace,
              options.fixtureNamespace,
            ),
          ),
        )
        .limit(1);
      if (!session) throw new ApplicationError("stale_version");
      const currentTime = runtime.now();
      if (session.expiresAt.getTime() <= currentTime.getTime()) {
        await terminateRepairPlanDesignSession(
          transaction,
          options,
          session,
          room.roomVersion,
          "expired",
          currentTime,
          runtime.createId,
        );
        return { kind: "expired" as const };
      }
      const source = await readCurrentActivityAgreementSourceUsing(
        transaction,
        options.fixtureNamespace,
        caseId,
      );
      if (
        !repairPlanDesignAuthorityMatches(room, session) ||
        !repairPlanDesignSourceMatches(source, session)
      ) {
        await terminateRepairPlanDesignSession(
          transaction,
          options,
          session,
          room.roomVersion,
          "invalidated",
          currentTime,
          runtime.createId,
        );
        return { kind: "invalidated" as const };
      }
      if (
        session.version !== input.expectedSessionVersion ||
        session.currentCandidateSetVersion === null ||
        session.currentCandidateSetVersion !==
          input.expectedCandidateSetVersion ||
        (session.currentDraftVersion ?? 0) !== input.expectedDraftVersion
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
      const [resolution] = await transaction
        .select()
        .from(repairPlanOverlapResolutions)
        .where(
          and(
            eq(repairPlanOverlapResolutions.sessionId, session.id),
            eq(
              repairPlanOverlapResolutions.candidateSetVersion,
              input.expectedCandidateSetVersion,
            ),
            eq(
              repairPlanOverlapResolutions.fixtureNamespace,
              options.fixtureNamespace,
            ),
          ),
        )
        .limit(1);
      const candidates = candidateSet
        ? parseRepairPlanCandidates(candidateSet.candidateSnapshots)
        : [];
      if (
        !candidateSet ||
        !resolution ||
        resolution.resolutionClass !== "overlap" ||
        !Array.isArray(resolution.candidateIds) ||
        !resolution.candidateIds.includes(input.selectedCandidateId) ||
        !candidates.some(
          (candidate) => candidate.id === input.selectedCandidateId,
        )
      ) {
        throw new ApplicationError("stale_version");
      }
      const participantIds = room.participants
        .map((participant) => participant.id)
        .sort();
      const roleParticipantIds = input.voluntaryRoles
        .map((role) => role.participantUserId)
        .sort();
      if (
        roleParticipantIds.length !== participantIds.length ||
        !roleParticipantIds.every(
          (participantUserId, index) =>
            participantUserId === participantIds[index],
        )
      ) {
        throw new ApplicationError("invalid_request");
      }
      const operationId = runtime.createId();
      const nextSessionVersion = session.version + 1;
      const nextDraftVersion = (session.currentDraftVersion ?? 0) + 1;
      const content = draftContent(input);
      await transaction.insert(operationReceipts).values({
        id: operationId,
        actorUserId,
        commandType,
        idempotencyKey: input.idempotencyKey,
        requestFingerprint,
        targetId: session.id,
        resultingVersion: nextSessionVersion,
        committedAt: currentTime,
        fixtureNamespace: options.fixtureNamespace,
      });
      await transaction.insert(repairPlanDraftVersions).values({
        sessionId: session.id,
        version: nextDraftVersion,
        candidateSetVersion: input.expectedCandidateSetVersion,
        selectedCandidateId: input.selectedCandidateId,
        content,
        sharedSourceManifestDigest: candidateSet.sharedSourceManifestDigest,
        publicEffectDependencyDigest: repairPlanDesignDigest({
          candidateSetPublicEffectDependencyDigest:
            candidateSet.publicEffectDependencyDigest,
          selectedCandidateId: input.selectedCandidateId,
          content,
        }),
        operationId,
        createdAt: currentTime,
        fixtureNamespace: options.fixtureNamespace,
      });
      const changed = await transaction
        .update(repairPlanDesignSessions)
        .set({
          version: nextSessionVersion,
          state: "awaiting_bilateral_confirmation",
          currentDraftVersion: nextDraftVersion,
          updatedAt: currentTime,
        })
        .where(
          and(
            eq(repairPlanDesignSessions.id, session.id),
            eq(repairPlanDesignSessions.version, session.version),
            inArray(repairPlanDesignSessions.state, draftStates),
          ),
        )
        .returning({ id: repairPlanDesignSessions.id });
      if (changed.length !== 1) throw new ApplicationError("stale_version");
      await publishRepairPlanDesignChange(transaction, {
        fixtureNamespace: options.fixtureNamespace,
        caseId,
        expectedRoomVersion: room.roomVersion,
        sessionId: session.id,
        eventId: runtime.createId(),
        changedAt: currentTime,
      });
      const design = await readRepairPlanDesignUsing(
        transaction,
        options.fixtureNamespace,
        actorUserId,
        caseId,
        runtime.environment.enabled,
      );
      return {
        kind: "success" as const,
        value: {
          design,
          receipt: {
            operationId,
            commandType,
            targetId: session.id,
            resultingVersion: nextSessionVersion,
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

  async function confirmDraft(
    actorUserId: string,
    caseId: string,
    sessionId: string,
    rawInput: z.input<typeof confirmationSchema>,
  ) {
    const parsed = confirmationSchema.safeParse(rawInput);
    if (!parsed.success) throw new ApplicationError("invalid_request");
    if (!runtime.environment.enabled) {
      throw new ApplicationError("invalid_transition");
    }
    const input = parsed.data;
    const commandType = "repair_plan_design.confirm";
    const requestFingerprint = perspectiveExchangeFingerprint({
      caseId,
      sessionId,
      ...input,
      idempotencyKey: undefined,
    });
    const replay = await replayRepairPlanDesignCommandUsing(
      options.database,
      options,
      runtime.environment.enabled,
      actorUserId,
      caseId,
      commandType,
      input.idempotencyKey,
      requestFingerprint,
    );
    if (replay) return replay;

    const outcome = await options.database.transaction(async (transaction) => {
      await lockRepairPlanDesignCase(
        transaction,
        options.fixtureNamespace,
        caseId,
      );
      const transactionReplay = await replayRepairPlanDesignCommandUsing(
        transaction,
        options,
        runtime.environment.enabled,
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
            inArray(repairPlanDesignSessions.state, confirmationStates),
            eq(
              repairPlanDesignSessions.fixtureNamespace,
              options.fixtureNamespace,
            ),
          ),
        )
        .limit(1);
      if (!session) throw new ApplicationError("stale_version");
      const currentTime = runtime.now();
      if (session.expiresAt.getTime() <= currentTime.getTime()) {
        await terminateRepairPlanDesignSession(
          transaction,
          options,
          session,
          room.roomVersion,
          "expired",
          currentTime,
          runtime.createId,
        );
        return { kind: "expired" as const };
      }
      const source = await readCurrentActivityAgreementSourceUsing(
        transaction,
        options.fixtureNamespace,
        caseId,
      );
      if (
        !repairPlanDesignAuthorityMatches(room, session) ||
        !repairPlanDesignSourceMatches(source, session)
      ) {
        await terminateRepairPlanDesignSession(
          transaction,
          options,
          session,
          room.roomVersion,
          "invalidated",
          currentTime,
          runtime.createId,
        );
        return { kind: "invalidated" as const };
      }
      if (
        session.version !== input.expectedSessionVersion ||
        session.currentCandidateSetVersion === null ||
        session.currentDraftVersion !== input.expectedDraftVersion
      ) {
        throw new ApplicationError("stale_version");
      }
      const [draft] = await transaction
        .select()
        .from(repairPlanDraftVersions)
        .where(
          and(
            eq(repairPlanDraftVersions.sessionId, session.id),
            eq(repairPlanDraftVersions.version, input.expectedDraftVersion),
            eq(
              repairPlanDraftVersions.fixtureNamespace,
              options.fixtureNamespace,
            ),
          ),
        )
        .limit(1);
      const [candidateSet] = await transaction
        .select()
        .from(repairPlanCandidateSetVersions)
        .where(
          and(
            eq(repairPlanCandidateSetVersions.sessionId, session.id),
            eq(
              repairPlanCandidateSetVersions.version,
              session.currentCandidateSetVersion,
            ),
            eq(
              repairPlanCandidateSetVersions.fixtureNamespace,
              options.fixtureNamespace,
            ),
          ),
        )
        .limit(1);
      const [existingConfirmation] = await transaction
        .select({ id: repairPlanDraftConfirmations.id })
        .from(repairPlanDraftConfirmations)
        .where(
          and(
            eq(repairPlanDraftConfirmations.sessionId, session.id),
            eq(
              repairPlanDraftConfirmations.draftVersion,
              input.expectedDraftVersion,
            ),
            eq(repairPlanDraftConfirmations.participantUserId, actorUserId),
            eq(
              repairPlanDraftConfirmations.fixtureNamespace,
              options.fixtureNamespace,
            ),
          ),
        )
        .limit(1);
      if (!draft || !candidateSet) {
        throw new ApplicationError("internal_failure");
      }
      if (existingConfirmation) {
        throw new ApplicationError("invalid_transition");
      }
      const candidates = parseRepairPlanCandidates(
        candidateSet.candidateSnapshots,
      );
      const candidate = candidates.find(
        (item) => item.id === draft.selectedCandidateId,
      );
      if (!candidate) throw new ApplicationError("internal_failure");
      const operationId = runtime.createId();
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
      await transaction.insert(repairPlanDraftConfirmations).values({
        id: runtime.createId(),
        sessionId: session.id,
        draftVersion: draft.version,
        participantUserId: actorUserId,
        operationId,
        confirmedAt: currentTime,
        fixtureNamespace: options.fixtureNamespace,
      });
      const confirmations = await transaction
        .select({
          participantUserId: repairPlanDraftConfirmations.participantUserId,
        })
        .from(repairPlanDraftConfirmations)
        .where(
          and(
            eq(repairPlanDraftConfirmations.sessionId, session.id),
            eq(repairPlanDraftConfirmations.draftVersion, draft.version),
            eq(
              repairPlanDraftConfirmations.fixtureNamespace,
              options.fixtureNamespace,
            ),
          ),
        );
      const participantIds = new Set(
        room.participants.map((participant) => participant.id),
      );
      if (
        confirmations.length > participantIds.size ||
        confirmations.some(
          (confirmation) => !participantIds.has(confirmation.participantUserId),
        )
      ) {
        throw new ApplicationError("internal_failure");
      }

      let resultingVersion = session.version;
      if (confirmations.length === participantIds.size) {
        const [activePlan] = await transaction
          .select()
          .from(repairPlans)
          .where(
            and(
              eq(repairPlans.caseId, caseId),
              eq(repairPlans.currentStatus, "active"),
              eq(repairPlans.fixtureNamespace, options.fixtureNamespace),
            ),
          )
          .limit(1);
        if (
          session.replacedPlanId
            ? !activePlan ||
              activePlan.id !== session.replacedPlanId ||
              activePlan.currentVersion !== session.replacedPlanVersion
            : Boolean(activePlan)
        ) {
          throw new ApplicationError("stale_version");
        }
        if (activePlan) {
          const [activePlanVersion] = await transaction
            .select()
            .from(repairPlanVersions)
            .where(
              and(
                eq(repairPlanVersions.planId, activePlan.id),
                eq(repairPlanVersions.version, activePlan.currentVersion),
                eq(
                  repairPlanVersions.fixtureNamespace,
                  options.fixtureNamespace,
                ),
              ),
            )
            .limit(1);
          if (!activePlanVersion || activePlanVersion.status !== "active") {
            throw new ApplicationError("internal_failure");
          }
          const nextPreviousPlanVersion = activePlan.currentVersion + 1;
          let nextRoundVersion: number | null = null;
          if (activePlan.roundId) {
            const [round] = await transaction
              .select()
              .from(activityRounds)
              .where(
                and(
                  eq(activityRounds.id, activePlan.roundId),
                  eq(activityRounds.caseId, caseId),
                  eq(activityRounds.fixtureNamespace, options.fixtureNamespace),
                ),
              )
              .limit(1);
            if (
              !round ||
              round.status !== "plan_active" ||
              round.planId !== activePlan.id
            ) {
              throw new ApplicationError("stale_version");
            }
            nextRoundVersion = round.version + 1;
            await transaction
              .update(activityRounds)
              .set({
                version: nextRoundVersion,
                status: "superseded_for_replacement",
                updatedAt: currentTime,
              })
              .where(eq(activityRounds.id, round.id));
          }
          await transaction.insert(repairPlanVersions).values({
            planId: activePlan.id,
            version: nextPreviousPlanVersion,
            caseId,
            roundId: activePlanVersion.roundId,
            roundVersion: nextRoundVersion ?? activePlanVersion.roundVersion,
            designSessionId: activePlanVersion.designSessionId,
            designDraftVersion: activePlanVersion.designDraftVersion,
            catalogVersion: activePlanVersion.catalogVersion,
            candidateId: activePlanVersion.candidateId,
            candidateSnapshot: activePlanVersion.candidateSnapshot,
            structuredDraft: activePlanVersion.structuredDraft,
            sharedSourceManifestDigest:
              activePlanVersion.sharedSourceManifestDigest,
            publicEffectDependencyDigest:
              activePlanVersion.publicEffectDependencyDigest,
            status: "superseded_for_replacement",
            sharedTiming: activePlanVersion.sharedTiming,
            sharedLocationMode: activePlanVersion.sharedLocationMode,
            operationId,
            createdAt: currentTime,
            fixtureNamespace: options.fixtureNamespace,
          });
          await transaction
            .update(repairPlans)
            .set({
              currentVersion: nextPreviousPlanVersion,
              currentStatus: "superseded_for_replacement",
              updatedAt: currentTime,
            })
            .where(eq(repairPlans.id, activePlan.id));
          await openInactivePrivateOutcomeFollowUpsUsing(transaction, {
            fixtureNamespace: options.fixtureNamespace,
            caseId,
            roundId: activePlan.roundId,
            roundVersion: nextRoundVersion ?? activePlanVersion.roundVersion,
            planId: activePlan.id,
            planVersion: nextPreviousPlanVersion,
            operationId,
            changedAt: currentTime,
          });
        }

        const planId = runtime.createId();
        await transaction.insert(repairPlans).values({
          id: planId,
          caseId,
          roundId: null,
          designSessionId: session.id,
          currentVersion: 1,
          currentStatus: "active",
          createdAt: currentTime,
          updatedAt: currentTime,
          fixtureNamespace: options.fixtureNamespace,
        });
        await transaction.insert(repairPlanVersions).values({
          planId,
          version: 1,
          caseId,
          roundId: null,
          roundVersion: null,
          designSessionId: session.id,
          designDraftVersion: draft.version,
          catalogVersion: null,
          candidateId: candidate.id,
          candidateSnapshot: candidate,
          structuredDraft: draft.content,
          sharedSourceManifestDigest: draft.sharedSourceManifestDigest,
          publicEffectDependencyDigest: draft.publicEffectDependencyDigest,
          status: "active",
          sharedTiming: draft.content.timeBand,
          sharedLocationMode: draft.content.locationMode,
          operationId,
          createdAt: currentTime,
          fixtureNamespace: options.fixtureNamespace,
        });
        await createPrivateOutcomeFollowUpsUsing(transaction, {
          fixtureNamespace: options.fixtureNamespace,
          caseId,
          participantUserIds: room.participants.map(
            (participant) => participant.id,
          ),
          roundId: null,
          roundVersion: null,
          planId,
          planVersion: 1,
          status: "awaiting_completion_report",
          operationId,
          createdAt: currentTime,
          createId: runtime.createId,
        });
        resultingVersion = session.version + 1;
        const changed = await transaction
          .update(repairPlanDesignSessions)
          .set({
            version: resultingVersion,
            state: "activated",
            activatedPlanId: planId,
            updatedAt: currentTime,
            resolvedAt: currentTime,
          })
          .where(
            and(
              eq(repairPlanDesignSessions.id, session.id),
              eq(repairPlanDesignSessions.version, session.version),
              inArray(repairPlanDesignSessions.state, confirmationStates),
            ),
          )
          .returning({ id: repairPlanDesignSessions.id });
        if (changed.length !== 1) throw new ApplicationError("stale_version");
        await transaction
          .update(operationReceipts)
          .set({ resultingVersion })
          .where(eq(operationReceipts.id, operationId));
        await publishRepairPlanDesignChange(transaction, {
          fixtureNamespace: options.fixtureNamespace,
          caseId,
          expectedRoomVersion: room.roomVersion,
          sessionId: session.id,
          eventId: runtime.createId(),
          changedAt: currentTime,
        });
      }
      const design = await readRepairPlanDesignUsing(
        transaction,
        options.fixtureNamespace,
        actorUserId,
        caseId,
        runtime.environment.enabled,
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

  return { proposeDraft, confirmDraft };
}
