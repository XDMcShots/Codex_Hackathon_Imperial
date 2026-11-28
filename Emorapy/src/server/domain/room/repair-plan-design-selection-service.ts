import { randomUUID } from "node:crypto";

import { and, desc, eq, inArray, isNull } from "drizzle-orm";
import { z } from "zod";

import type { RepairPlanCoDesignEnvironment } from "@/server/config/repair-plan-co-design-environment";
import type { EmorapyDatabase } from "@/server/data/database";
import {
  repairPlanBallotVersions,
  repairPlanCandidateSetVersions,
  repairPlanDesignFitVersions,
  repairPlanDesignSessions,
  repairPlanOverlapResolutions,
  repairPlanRefinementRequestVersions,
} from "@/server/data/schema/repair-plan-design";
import { operationReceipts } from "@/server/data/schema/relationship";
import { activityCatalogVersion } from "@/server/domain/room/activity-catalog";
import { readCurrentActivityAgreementSourceUsing } from "@/server/domain/room/activity-source-policy";
import {
  repairPlanContextualSelectionDigest,
  selectRepairPlanCandidatePortfolio,
} from "@/server/domain/room/repair-plan-contextual-selector";
import {
  lockRepairPlanDesignCase,
  publishRepairPlanDesignChange,
  repairPlanDesignAuthorityMatches,
  repairPlanDesignCurrentSessionStates,
  repairPlanDesignSourceMatches,
  replayRepairPlanDesignCommandUsing,
  terminateRepairPlanDesignSession,
  type RepairPlanDesignServiceOptions,
  type RepairPlanDesignTransaction,
} from "@/server/domain/room/repair-plan-design-command-support";
import { readRepairPlanDesignUsing } from "@/server/domain/room/repair-plan-design-read-model";
import { projectRepairPlanSharedDependenciesUsing } from "@/server/domain/room/repair-plan-design-source-projection";
import {
  perspectiveExchangeFingerprint,
  type CommandReceipt,
} from "@/server/domain/room/perspective-exchange-service-contracts";
import {
  roomRepairPlanCandidateSetRequestSchema,
  roomRepairPlanDesignFitRequestSchema,
  roomRepairPlanRefinementRequestSchema,
} from "@/server/domain/room/room-request-schemas";
import {
  authorizeRoomCapabilityReductionUsing,
  authorizeRoomUsing,
} from "@/server/domain/room/room-service";
import { ApplicationError } from "@/shared/contracts/application-error";
import {
  repairPlanFitDispositionSchema,
  repairPlanFitPublicEffectNoticeVersion,
  repairPlanFitPurpose,
} from "@/shared/contracts/repair-plan-contextual-selection";

const idempotencyKey = z.string().regex(/^[A-Za-z0-9_-]{8,128}$/);
const fitCommandEnvelopeSchema = z
  .object({ idempotencyKey })
  .catchall(z.unknown());
const candidateSetSchema = roomRepairPlanCandidateSetRequestSchema.extend({
  idempotencyKey,
});
const refinementSchema = roomRepairPlanRefinementRequestSchema.extend({
  idempotencyKey,
});

type SelectionRuntime = Readonly<{
  environment: RepairPlanCoDesignEnvironment;
  now: () => Date;
  createId: () => string;
}>;

type AuthorizedSession = Readonly<{
  kind: "authorized";
  room: Awaited<ReturnType<typeof authorizeRoomUsing>>;
  session: typeof repairPlanDesignSessions.$inferSelect;
  currentTime: Date;
  dependenciesCurrent: boolean;
}>;

async function authorizeCurrentSessionUsing(
  transaction: RepairPlanDesignTransaction,
  options: RepairPlanDesignServiceOptions,
  runtime: SelectionRuntime,
  actorUserId: string,
  caseId: string,
  sessionId: string,
  authorityMode: "active" | "capability_reduction" = "active",
): Promise<
  | AuthorizedSession
  | Readonly<{ kind: "expired" }>
  | Readonly<{ kind: "invalidated" }>
> {
  const room =
    authorityMode === "capability_reduction"
      ? await authorizeRoomCapabilityReductionUsing(
          transaction,
          options.fixtureNamespace,
          actorUserId,
          caseId,
        )
      : await authorizeRoomUsing(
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
        inArray(
          repairPlanDesignSessions.state,
          repairPlanDesignCurrentSessionStates,
        ),
        eq(repairPlanDesignSessions.fixtureNamespace, options.fixtureNamespace),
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
    return { kind: "expired" };
  }
  const source = await readCurrentActivityAgreementSourceUsing(
    transaction,
    options.fixtureNamespace,
    caseId,
  );
  const dependenciesCurrent =
    repairPlanDesignAuthorityMatches(room, session) &&
    repairPlanDesignSourceMatches(source, session);
  if (!dependenciesCurrent && authorityMode === "active") {
    await terminateRepairPlanDesignSession(
      transaction,
      options,
      session,
      room.roomVersion,
      "invalidated",
      currentTime,
      runtime.createId,
    );
    return { kind: "invalidated" };
  }
  return {
    kind: "authorized",
    room,
    session,
    currentTime,
    dependenciesCurrent,
  };
}

export function createRepairPlanDesignSelectionCommands(
  options: RepairPlanDesignServiceOptions,
  runtime: SelectionRuntime = {
    environment: options.environment ?? {
      mode: "disabled",
      enabled: false,
      contextualSelectionEnabled: false,
      contractRevision: "repair_plan_co_design.contextual_runtime.v2",
    },
    now: options.now ?? (() => new Date()),
    createId: options.createId ?? randomUUID,
  },
) {
  async function replayUsing(
    database: EmorapyDatabase | RepairPlanDesignTransaction,
    actorUserId: string,
    caseId: string,
    commandType: string,
    key: string,
    requestFingerprint: string,
  ) {
    return replayRepairPlanDesignCommandUsing(
      database,
      options,
      runtime.environment.enabled,
      actorUserId,
      caseId,
      commandType,
      key,
      requestFingerprint,
    );
  }

  async function setFit(
    actorUserId: string,
    caseId: string,
    sessionId: string,
    rawInput: unknown,
  ) {
    const envelope = fitCommandEnvelopeSchema.safeParse(rawInput);
    if (!envelope.success) throw new ApplicationError("invalid_request");
    const { idempotencyKey: commandKey, ...payload } = envelope.data;
    const parsed = roomRepairPlanDesignFitRequestSchema.safeParse(payload);
    if (!parsed.success) throw new ApplicationError("invalid_request");
    if (!runtime.environment.contextualSelectionEnabled) {
      throw new ApplicationError("invalid_transition");
    }
    const input = { ...parsed.data, idempotencyKey: commandKey };
    const commandType = "repair_plan_design.fit";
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
      await lockRepairPlanDesignCase(
        transaction,
        options.fixtureNamespace,
        caseId,
      );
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
      const authority = await authorizeCurrentSessionUsing(
        transaction,
        options,
        runtime,
        actorUserId,
        caseId,
        sessionId,
        input.action === "withdraw" ? "capability_reduction" : "active",
      );
      if (authority.kind !== "authorized") return authority;
      const { room, session, currentTime } = authority;
      if (session.version !== input.expectedSessionVersion) {
        throw new ApplicationError("stale_version");
      }
      const [latestFit] = await transaction
        .select()
        .from(repairPlanDesignFitVersions)
        .where(
          and(
            eq(repairPlanDesignFitVersions.sessionId, session.id),
            eq(repairPlanDesignFitVersions.participantUserId, actorUserId),
            eq(
              repairPlanDesignFitVersions.fixtureNamespace,
              options.fixtureNamespace,
            ),
          ),
        )
        .orderBy(desc(repairPlanDesignFitVersions.version))
        .limit(1);
      const currentFit = latestFit?.supersededAt === null ? latestFit : null;
      if ((currentFit?.version ?? 0) !== input.expectedFitVersion) {
        throw new ApplicationError("stale_version");
      }
      if (input.action === "set" && session.state !== "repair_fit_open") {
        throw new ApplicationError("invalid_transition");
      }
      if (input.action === "withdraw" && !currentFit) {
        throw new ApplicationError("stale_version");
      }
      const operationId = runtime.createId();
      const invalidatesPublicArtifacts =
        input.action === "withdraw" &&
        (session.state !== "repair_fit_open" || !authority.dependenciesCurrent);
      const resultingVersion = invalidatesPublicArtifacts
        ? session.version + 1
        : session.version;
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
      if (currentFit) {
        await transaction
          .update(repairPlanDesignFitVersions)
          .set({
            supersededAt: currentTime,
            supersededByOperationId: operationId,
          })
          .where(
            and(
              eq(repairPlanDesignFitVersions.id, currentFit.id),
              isNull(repairPlanDesignFitVersions.supersededAt),
            ),
          );
      }
      if (input.action === "set") {
        await transaction.insert(repairPlanDesignFitVersions).values({
          id: runtime.createId(),
          sessionId: session.id,
          participantUserId: actorUserId,
          version: (latestFit?.version ?? 0) + 1,
          purpose: repairPlanFitPurpose,
          disposition: input.fitDisposition.disposition,
          fit: input.fitDisposition.fit,
          publicEffectNoticeVersion: repairPlanFitPublicEffectNoticeVersion,
          operationId,
          authorizedAt: currentTime,
          fixtureNamespace: options.fixtureNamespace,
        });
      } else if (invalidatesPublicArtifacts) {
        await terminateRepairPlanDesignSession(
          transaction,
          options,
          session,
          room.roomVersion,
          "invalidated",
          currentTime,
          runtime.createId,
        );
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

  async function finalizeCandidates(
    actorUserId: string,
    caseId: string,
    sessionId: string,
    rawInput: z.input<typeof candidateSetSchema>,
  ) {
    const parsed = candidateSetSchema.safeParse(rawInput);
    if (!parsed.success) throw new ApplicationError("invalid_request");
    if (!runtime.environment.contextualSelectionEnabled) {
      throw new ApplicationError("invalid_transition");
    }
    const input = parsed.data;
    const commandType = "repair_plan_design.candidate_set";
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
      await lockRepairPlanDesignCase(
        transaction,
        options.fixtureNamespace,
        caseId,
      );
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
      const authority = await authorizeCurrentSessionUsing(
        transaction,
        options,
        runtime,
        actorUserId,
        caseId,
        sessionId,
      );
      if (authority.kind !== "authorized") return authority;
      const { room, session, currentTime } = authority;
      const portfolioSlot =
        session.state === "repair_fit_open"
          ? ("initial" as const)
          : session.state === "refinement_requested"
            ? ("single_alternative" as const)
            : null;
      if (
        !portfolioSlot ||
        session.version !== input.expectedSessionVersion ||
        session.currentCandidateSetVersion !==
          input.expectedCandidateSetVersion ||
        (portfolioSlot === "initial" &&
          (session.currentCandidateSetVersion !== null ||
            session.alternativeSetCount !== 0)) ||
        (portfolioSlot === "single_alternative" &&
          (session.currentCandidateSetVersion === null ||
            session.alternativeSetCount !== 0))
      ) {
        throw new ApplicationError("stale_version");
      }
      const fits = await transaction
        .select()
        .from(repairPlanDesignFitVersions)
        .where(
          and(
            eq(repairPlanDesignFitVersions.sessionId, session.id),
            isNull(repairPlanDesignFitVersions.supersededAt),
            eq(
              repairPlanDesignFitVersions.fixtureNamespace,
              options.fixtureNamespace,
            ),
          ),
        );
      const participantIds = [...session.participantUserIds].sort();
      const fitsByOwner = new Map(
        fits.map((fit) => [fit.participantUserId, fit] as const),
      );
      const operationId = runtime.createId();
      if (
        fits.length !== participantIds.length ||
        participantIds.some((participantId) => !fitsByOwner.has(participantId))
      ) {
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
              resultingVersion: session.version,
              idempotencyStatus: "created" as const,
              committedAt: currentTime.toISOString(),
            } satisfies CommandReceipt,
          },
        };
      }
      const participantDispositions = participantIds.map((participantId) => {
        const row = fitsByOwner.get(participantId)!;
        if (
          row.purpose !== repairPlanFitPurpose ||
          row.publicEffectNoticeVersion !==
            repairPlanFitPublicEffectNoticeVersion
        ) {
          throw new ApplicationError("internal_failure");
        }
        const disposition = repairPlanFitDispositionSchema.safeParse({
          disposition: row.disposition,
          fit: row.fit,
        });
        if (!disposition.success) {
          throw new ApplicationError("internal_failure");
        }
        return disposition.data;
      });
      if (participantDispositions.length !== 2) {
        throw new ApplicationError("internal_failure");
      }
      const firstDisposition = participantDispositions[0];
      const secondDisposition = participantDispositions[1];
      if (!firstDisposition || !secondDisposition) {
        throw new ApplicationError("internal_failure");
      }
      const source = await readCurrentActivityAgreementSourceUsing(
        transaction,
        options.fixtureNamespace,
        caseId,
      );
      if (!source) throw new ApplicationError("stale_version");
      const sharedDependencies = await projectRepairPlanSharedDependenciesUsing(
        transaction,
        options.fixtureNamespace,
        caseId,
        source,
      );
      const [priorCandidateSet] = session.currentCandidateSetVersion
        ? await transaction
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
            .limit(1)
        : [];
      const priorCandidateIds = priorCandidateSet
        ? priorCandidateSet.candidateSnapshots.map((candidate) => candidate.id)
        : [];
      const selection = selectRepairPlanCandidatePortfolio({
        portfolioSlot,
        sharedDependencies: [...sharedDependencies],
        participantDispositions: [firstDisposition, secondDisposition],
        priorCandidateIds,
      });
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
      if (selection.outcome === "continue_shared_conversation") {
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
              eq(repairPlanDesignSessions.state, session.state),
            ),
          )
          .returning({ id: repairPlanDesignSessions.id });
        if (changed.length !== 1) throw new ApplicationError("stale_version");
      } else {
        const candidateSetVersion =
          (session.currentCandidateSetVersion ?? 0) + 1;
        await transaction.insert(repairPlanCandidateSetVersions).values({
          sessionId: session.id,
          version: candidateSetVersion,
          candidateSourceVersion:
            selection.outcome === "reviewed_general_set"
              ? activityCatalogVersion
              : selection.registryVersion,
          selectionRegistryVersion: selection.registryVersion,
          selectionPolicyVersion: selection.selectionVersion,
          registryDigest: selection.registryDigest,
          policyDigest: selection.policyDigest,
          portfolioSlot: selection.portfolioSlot,
          candidateSnapshots: selection.candidates,
          sharedSourceManifestDigest: selection.dependencyManifestDigest,
          publicEffectDependencyDigest: repairPlanContextualSelectionDigest({
            sharedDependencyManifestDigest: selection.dependencyManifestDigest,
            fitAuthorities: participantIds.map((participantId) => {
              const row = fitsByOwner.get(participantId)!;
              return {
                participantUserId: participantId,
                version: row.version,
                operationId: row.operationId,
              };
            }),
          }),
          selectionOutcome: selection.outcome,
          createdAt: currentTime,
          fixtureNamespace: options.fixtureNamespace,
        });
        if (portfolioSlot === "single_alternative") {
          await transaction
            .update(repairPlanBallotVersions)
            .set({ supersededAt: currentTime })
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
          await transaction
            .update(repairPlanRefinementRequestVersions)
            .set({ supersededAt: currentTime })
            .where(
              and(
                eq(repairPlanRefinementRequestVersions.sessionId, session.id),
                isNull(repairPlanRefinementRequestVersions.supersededAt),
                eq(
                  repairPlanRefinementRequestVersions.fixtureNamespace,
                  options.fixtureNamespace,
                ),
              ),
            );
        }
        const changed = await transaction
          .update(repairPlanDesignSessions)
          .set({
            version: resultingVersion,
            state: "ballot_open",
            currentCandidateSetVersion: candidateSetVersion,
            alternativeSetCount: portfolioSlot === "single_alternative" ? 1 : 0,
            updatedAt: currentTime,
          })
          .where(
            and(
              eq(repairPlanDesignSessions.id, session.id),
              eq(repairPlanDesignSessions.version, session.version),
              eq(repairPlanDesignSessions.state, session.state),
            ),
          )
          .returning({ id: repairPlanDesignSessions.id });
        if (changed.length !== 1) throw new ApplicationError("stale_version");
      }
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

  async function requestRefinement(
    actorUserId: string,
    caseId: string,
    sessionId: string,
    rawInput: z.input<typeof refinementSchema>,
  ) {
    const parsed = refinementSchema.safeParse(rawInput);
    if (!parsed.success) throw new ApplicationError("invalid_request");
    if (!runtime.environment.contextualSelectionEnabled) {
      throw new ApplicationError("invalid_transition");
    }
    const input = parsed.data;
    const commandType = "repair_plan_design.refinement";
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
      await lockRepairPlanDesignCase(
        transaction,
        options.fixtureNamespace,
        caseId,
      );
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
      const authority = await authorizeCurrentSessionUsing(
        transaction,
        options,
        runtime,
        actorUserId,
        caseId,
        sessionId,
      );
      if (authority.kind !== "authorized") return authority;
      const { room, session, currentTime } = authority;
      if (
        session.state !== "overlap_resolved" ||
        session.currentCandidateSetVersion === null ||
        session.version !== input.expectedSessionVersion ||
        session.currentCandidateSetVersion !==
          input.expectedCandidateSetVersion ||
        session.alternativeSetCount !== 0 ||
        input.expectedRefinementVersion !== 0
      ) {
        throw new ApplicationError("stale_version");
      }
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
            eq(repairPlanOverlapResolutions.resolutionClass, "no_overlap"),
            eq(
              repairPlanOverlapResolutions.fixtureNamespace,
              options.fixtureNamespace,
            ),
          ),
        )
        .limit(1);
      const [existing] = await transaction
        .select({ id: repairPlanRefinementRequestVersions.id })
        .from(repairPlanRefinementRequestVersions)
        .where(
          and(
            eq(repairPlanRefinementRequestVersions.sessionId, session.id),
            eq(
              repairPlanRefinementRequestVersions.participantUserId,
              actorUserId,
            ),
            isNull(repairPlanRefinementRequestVersions.supersededAt),
            eq(
              repairPlanRefinementRequestVersions.fixtureNamespace,
              options.fixtureNamespace,
            ),
          ),
        )
        .limit(1);
      if (!resolution || existing) {
        throw new ApplicationError("invalid_transition");
      }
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
      await transaction.insert(repairPlanRefinementRequestVersions).values({
        id: runtime.createId(),
        sessionId: session.id,
        candidateSetVersion: input.expectedCandidateSetVersion,
        participantUserId: actorUserId,
        version: 1,
        operationId,
        requestedAt: currentTime,
        fixtureNamespace: options.fixtureNamespace,
      });
      const requests = await transaction
        .select({
          participantUserId:
            repairPlanRefinementRequestVersions.participantUserId,
        })
        .from(repairPlanRefinementRequestVersions)
        .where(
          and(
            eq(repairPlanRefinementRequestVersions.sessionId, session.id),
            eq(
              repairPlanRefinementRequestVersions.candidateSetVersion,
              input.expectedCandidateSetVersion,
            ),
            isNull(repairPlanRefinementRequestVersions.supersededAt),
            eq(
              repairPlanRefinementRequestVersions.fixtureNamespace,
              options.fixtureNamespace,
            ),
          ),
        );
      const participantIds = new Set(session.participantUserIds);
      if (
        requests.some(
          (request) => !participantIds.has(request.participantUserId),
        ) ||
        requests.length > participantIds.size
      ) {
        throw new ApplicationError("internal_failure");
      }
      const jointRequest = requests.length === participantIds.size;
      const resultingVersion = jointRequest
        ? session.version + 1
        : session.version;
      if (jointRequest) {
        const changed = await transaction
          .update(repairPlanDesignSessions)
          .set({
            version: resultingVersion,
            state: "refinement_requested",
            updatedAt: currentTime,
          })
          .where(
            and(
              eq(repairPlanDesignSessions.id, session.id),
              eq(repairPlanDesignSessions.version, session.version),
              eq(repairPlanDesignSessions.state, "overlap_resolved"),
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

  return { setFit, finalizeCandidates, requestRefinement };
}
