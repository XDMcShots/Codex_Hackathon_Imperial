import { randomUUID } from "node:crypto";

import { and, eq, isNull, sql } from "drizzle-orm";
import { z } from "zod";

import type { EmorapyDatabase } from "@/server/data/database";
import { lockRelationshipAuthorityForCaseUsing } from "@/server/domain/relationship/relationship-authority-lock";
import {
  activityConfirmations,
  activityPreferences,
  activityRounds,
  operationReceipts,
  repairCases,
  repairPlanVersions,
  repairPlans,
  roomDomainEvents,
} from "@/server/data/schema";
import {
  createPrivateOutcomeFollowUpsUsing,
  openInactivePrivateOutcomeFollowUpsUsing,
} from "@/server/domain/outcomes/outcome-follow-up";
import {
  activityCatalog,
  activityCatalogVersion,
  findActivityCandidate,
} from "@/server/domain/room/activity-catalog";
import { readActivityUsing } from "@/server/domain/room/activity-read-model";
import { readCurrentActivityAgreementSourceUsing } from "@/server/domain/room/activity-source-policy";
import { publishRepairPlanDesignChange } from "@/server/domain/room/repair-plan-design-command-support";
import {
  perspectiveExchangeFingerprint,
  replayPerspectiveExchangeReceiptUsing,
} from "@/server/domain/room/perspective-exchange-service-contracts";
import {
  roomActivityConfirmationRequestSchema,
  roomActivityPreferenceRequestSchema,
  roomActivityStartRequestSchema,
  roomRepairPlanCancellationRequestSchema,
} from "@/server/domain/room/room-request-schemas";
import { authorizeRoomUsing } from "@/server/domain/room/room-service";
import { ApplicationError } from "@/shared/contracts/application-error";

type Options = Readonly<{
  database: EmorapyDatabase;
  fixtureNamespace: string;
  now?: () => Date;
  createId?: () => string;
}>;
type Transaction = Parameters<Parameters<EmorapyDatabase["transaction"]>[0]>[0];
const idempotencyKey = z.string().regex(/^[A-Za-z0-9_-]{8,128}$/);
const startSchema = roomActivityStartRequestSchema.extend({ idempotencyKey });
const preferenceSchema = roomActivityPreferenceRequestSchema.extend({
  idempotencyKey,
});
const confirmationSchema = roomActivityConfirmationRequestSchema.extend({
  idempotencyKey,
});
const cancellationSchema = roomRepairPlanCancellationRequestSchema.extend({
  idempotencyKey,
});

async function lockCase(
  transaction: Transaction,
  fixtureNamespace: string,
  caseId: string,
) {
  await lockRelationshipAuthorityForCaseUsing(
    transaction,
    fixtureNamespace,
    caseId,
  );
  await transaction.execute(sql`
    select id from repair_cases
    where id = ${caseId} and fixture_namespace = ${fixtureNamespace}
    for update
  `);
}

async function publishActivityChange(
  transaction: Transaction,
  input: Readonly<{
    fixtureNamespace: string;
    caseId: string;
    expectedRoomVersion: number;
    roundId: string;
    planId: string | null;
    eventId: string;
    changedAt: Date;
  }>,
) {
  const nextRoomVersion = input.expectedRoomVersion + 1;
  const changed = await transaction
    .update(repairCases)
    .set({ version: nextRoomVersion, updatedAt: input.changedAt })
    .where(
      and(
        eq(repairCases.id, input.caseId),
        eq(repairCases.version, input.expectedRoomVersion),
        eq(repairCases.status, "room_active"),
        eq(repairCases.fixtureNamespace, input.fixtureNamespace),
      ),
    )
    .returning({ id: repairCases.id });
  if (changed.length !== 1) throw new ApplicationError("stale_version");
  await transaction.insert(roomDomainEvents).values({
    id: input.eventId,
    caseId: input.caseId,
    activityRoundId: input.roundId,
    repairPlanId: input.planId,
    eventType: "room_activity.changed",
    roomVersion: nextRoomVersion,
    createdAt: input.changedAt,
    fixtureNamespace: input.fixtureNamespace,
  });
}

async function assertCurrentActivitySource(
  transaction: Transaction,
  options: Options,
  caseId: string,
  round: typeof activityRounds.$inferSelect,
) {
  const source = await readCurrentActivityAgreementSourceUsing(
    transaction,
    options.fixtureNamespace,
    caseId,
  );
  if (
    !source ||
    source.latestAgreementVersion !== round.sourceAgreementLatestVersion ||
    source.activeAgreementVersion !== round.sourceAgreementActiveVersion ||
    source.unresolvedId !== round.sourceAgreementUnresolvedId
  ) {
    throw new ApplicationError("stale_version");
  }
}

export function createActivityService(options: Options) {
  const now = options.now ?? (() => new Date());
  const createId = options.createId ?? randomUUID;

  async function replayUsing(
    database: EmorapyDatabase | Transaction,
    actorUserId: string,
    caseId: string,
    commandType: string,
    key: string,
    fingerprint: string,
  ) {
    const receipt = await replayPerspectiveExchangeReceiptUsing(
      database,
      options.fixtureNamespace,
      actorUserId,
      caseId,
      commandType,
      key,
      fingerprint,
    );
    if (!receipt) return null;
    const activity = await readActivityUsing(
      database,
      options.fixtureNamespace,
      actorUserId,
      caseId,
    );
    if (!activity) throw new ApplicationError("internal_failure");
    return { activity, receipt };
  }

  async function replayCancellationUsing(
    database: EmorapyDatabase | Transaction,
    actorUserId: string,
    caseId: string,
    commandType: string,
    key: string,
    fingerprint: string,
  ) {
    const receipt = await replayPerspectiveExchangeReceiptUsing(
      database,
      options.fixtureNamespace,
      actorUserId,
      caseId,
      commandType,
      key,
      fingerprint,
    );
    if (!receipt) return null;
    return {
      activity: await readActivityUsing(
        database,
        options.fixtureNamespace,
        actorUserId,
        caseId,
      ),
      receipt,
    };
  }

  async function start(
    actorUserId: string,
    caseId: string,
    rawInput: z.input<typeof startSchema>,
  ) {
    const parsed = startSchema.safeParse(rawInput);
    if (!parsed.success) throw new ApplicationError("invalid_request");
    const input = parsed.data;
    const commandType = "activity.start";
    const fingerprint = perspectiveExchangeFingerprint({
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
      fingerprint,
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
        fingerprint,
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
        .select({ id: activityRounds.id })
        .from(activityRounds)
        .where(
          and(
            eq(activityRounds.caseId, caseId),
            eq(activityRounds.fixtureNamespace, options.fixtureNamespace),
          ),
        )
        .limit(1);
      if (existing) throw new ApplicationError("invalid_transition");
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
      const currentTime = now();
      const operationId = createId();
      const roundId = createId();
      await transaction.insert(operationReceipts).values({
        id: operationId,
        actorUserId,
        commandType,
        idempotencyKey: input.idempotencyKey,
        requestFingerprint: fingerprint,
        targetId: roundId,
        resultingVersion: 1,
        committedAt: currentTime,
        fixtureNamespace: options.fixtureNamespace,
      });
      await transaction.insert(activityRounds).values({
        id: roundId,
        caseId,
        version: 1,
        catalogVersion: activityCatalogVersion,
        candidateIds: activityCatalog.map((candidate) => candidate.id),
        sourceAgreementLatestVersion: source.latestAgreementVersion,
        sourceAgreementActiveVersion: source.activeAgreementVersion,
        sourceAgreementUnresolvedId: source.unresolvedId,
        status: "open",
        createdByUserId: actorUserId,
        createdAt: currentTime,
        updatedAt: currentTime,
        fixtureNamespace: options.fixtureNamespace,
      });
      await publishActivityChange(transaction, {
        fixtureNamespace: options.fixtureNamespace,
        caseId,
        expectedRoomVersion: room.roomVersion,
        roundId,
        planId: null,
        eventId: createId(),
        changedAt: currentTime,
      });
      const activity = await readActivityUsing(
        transaction,
        options.fixtureNamespace,
        actorUserId,
        caseId,
      );
      if (!activity) throw new ApplicationError("internal_failure");
      return {
        activity,
        receipt: {
          operationId,
          commandType,
          targetId: roundId,
          resultingVersion: 1,
          idempotencyStatus: "created" as const,
          committedAt: currentTime.toISOString(),
        },
      };
    });
  }

  async function submitPreference(
    actorUserId: string,
    caseId: string,
    rawInput: z.input<typeof preferenceSchema>,
  ) {
    const parsed = preferenceSchema.safeParse(rawInput);
    if (!parsed.success) throw new ApplicationError("invalid_request");
    const input = parsed.data;
    const candidateRequired = input.preference === "select";
    if (
      candidateRequired !== (input.candidateId !== null) ||
      (input.candidateId && !findActivityCandidate(input.candidateId))
    ) {
      throw new ApplicationError("invalid_request");
    }
    const commandType = "activity.preference";
    const fingerprint = perspectiveExchangeFingerprint({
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
      fingerprint,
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
        fingerprint,
      );
      if (transactionReplay) return transactionReplay;
      const room = await authorizeRoomUsing(
        transaction,
        options.fixtureNamespace,
        actorUserId,
        caseId,
      );
      const [round] = await transaction
        .select()
        .from(activityRounds)
        .where(
          and(
            eq(activityRounds.caseId, caseId),
            eq(activityRounds.fixtureNamespace, options.fixtureNamespace),
          ),
        )
        .limit(1);
      if (
        !round ||
        round.status !== "open" ||
        round.version !== input.expectedRoundVersion ||
        round.catalogVersion !== input.expectedCatalogVersion ||
        (input.candidateId && !round.candidateIds.includes(input.candidateId))
      ) {
        throw new ApplicationError("stale_version");
      }
      await assertCurrentActivitySource(transaction, options, caseId, round);
      const currentTime = now();
      const operationId = createId();
      const [existing] = await transaction
        .select({ id: activityPreferences.id })
        .from(activityPreferences)
        .where(
          and(
            eq(activityPreferences.roundId, round.id),
            eq(activityPreferences.participantUserId, actorUserId),
            isNull(activityPreferences.supersededAt),
            eq(activityPreferences.fixtureNamespace, options.fixtureNamespace),
          ),
        )
        .limit(1);
      await transaction.insert(operationReceipts).values({
        id: operationId,
        actorUserId,
        commandType,
        idempotencyKey: input.idempotencyKey,
        requestFingerprint: fingerprint,
        targetId: round.id,
        resultingVersion: round.version,
        committedAt: currentTime,
        fixtureNamespace: options.fixtureNamespace,
      });
      if (existing) {
        await transaction
          .update(activityPreferences)
          .set({ supersededAt: currentTime })
          .where(eq(activityPreferences.id, existing.id));
      }
      await transaction.insert(activityPreferences).values({
        id: createId(),
        roundId: round.id,
        roundVersion: round.version,
        participantUserId: actorUserId,
        preference: input.preference,
        candidateId: input.candidateId,
        operationId,
        createdAt: currentTime,
        fixtureNamespace: options.fixtureNamespace,
      });
      const preferences = await transaction
        .select({
          participantUserId: activityPreferences.participantUserId,
          preference: activityPreferences.preference,
          candidateId: activityPreferences.candidateId,
        })
        .from(activityPreferences)
        .where(
          and(
            eq(activityPreferences.roundId, round.id),
            isNull(activityPreferences.supersededAt),
            eq(activityPreferences.fixtureNamespace, options.fixtureNamespace),
          ),
        );
      if (preferences.length === room.participants.length) {
        const [first, second] = preferences;
        const mutualCandidateId =
          first?.preference === "select" &&
          second?.preference === "select" &&
          first.candidateId === second.candidateId
            ? first.candidateId
            : null;
        const nextRoundVersion = round.version + 1;
        await transaction
          .update(activityRounds)
          .set({
            version: nextRoundVersion,
            status: mutualCandidateId ? "awaiting_confirmation" : "no_plan",
            matchedCandidateId: mutualCandidateId,
            updatedAt: currentTime,
            resolvedAt: mutualCandidateId ? null : currentTime,
          })
          .where(eq(activityRounds.id, round.id));
        if (!mutualCandidateId) {
          await createPrivateOutcomeFollowUpsUsing(transaction, {
            fixtureNamespace: options.fixtureNamespace,
            caseId,
            participantUserIds: room.participants.map(
              (participant) => participant.id,
            ),
            roundId: round.id,
            roundVersion: nextRoundVersion,
            planId: null,
            planVersion: null,
            status: "available",
            operationId,
            createdAt: currentTime,
            createId,
          });
        }
        await publishActivityChange(transaction, {
          fixtureNamespace: options.fixtureNamespace,
          caseId,
          expectedRoomVersion: room.roomVersion,
          roundId: round.id,
          planId: null,
          eventId: createId(),
          changedAt: currentTime,
        });
      }
      const activity = await readActivityUsing(
        transaction,
        options.fixtureNamespace,
        actorUserId,
        caseId,
      );
      if (!activity) throw new ApplicationError("internal_failure");
      await transaction
        .update(operationReceipts)
        .set({ resultingVersion: activity.version })
        .where(
          and(
            eq(operationReceipts.id, operationId),
            eq(operationReceipts.fixtureNamespace, options.fixtureNamespace),
          ),
        );
      return {
        activity,
        receipt: {
          operationId,
          commandType,
          targetId: round.id,
          resultingVersion: activity.version,
          idempotencyStatus: "created" as const,
          committedAt: currentTime.toISOString(),
        },
      };
    });
  }

  async function confirm(
    actorUserId: string,
    caseId: string,
    rawInput: z.input<typeof confirmationSchema>,
  ) {
    const parsed = confirmationSchema.safeParse(rawInput);
    if (!parsed.success) throw new ApplicationError("invalid_request");
    const input = parsed.data;
    const commandType = "activity.confirm";
    const fingerprint = perspectiveExchangeFingerprint({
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
      fingerprint,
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
        fingerprint,
      );
      if (transactionReplay) return transactionReplay;
      const room = await authorizeRoomUsing(
        transaction,
        options.fixtureNamespace,
        actorUserId,
        caseId,
      );
      const [round] = await transaction
        .select()
        .from(activityRounds)
        .where(
          and(
            eq(activityRounds.caseId, caseId),
            eq(activityRounds.fixtureNamespace, options.fixtureNamespace),
          ),
        )
        .limit(1);
      if (
        !round ||
        round.status !== "awaiting_confirmation" ||
        round.version !== input.expectedRoundVersion ||
        round.catalogVersion !== input.expectedCatalogVersion ||
        round.matchedCandidateId !== input.candidateId ||
        !findActivityCandidate(input.candidateId)
      ) {
        throw new ApplicationError("stale_version");
      }
      await assertCurrentActivitySource(transaction, options, caseId, round);
      const [existing] = await transaction
        .select({ id: activityConfirmations.id })
        .from(activityConfirmations)
        .where(
          and(
            eq(activityConfirmations.roundId, round.id),
            eq(activityConfirmations.participantUserId, actorUserId),
            eq(
              activityConfirmations.fixtureNamespace,
              options.fixtureNamespace,
            ),
          ),
        )
        .limit(1);
      if (existing) throw new ApplicationError("invalid_transition");
      const currentTime = now();
      const operationId = createId();
      await transaction.insert(operationReceipts).values({
        id: operationId,
        actorUserId,
        commandType,
        idempotencyKey: input.idempotencyKey,
        requestFingerprint: fingerprint,
        targetId: round.id,
        resultingVersion: round.version,
        committedAt: currentTime,
        fixtureNamespace: options.fixtureNamespace,
      });
      await transaction.insert(activityConfirmations).values({
        id: createId(),
        roundId: round.id,
        roundVersion: round.version,
        candidateId: input.candidateId,
        participantUserId: actorUserId,
        operationId,
        createdAt: currentTime,
        fixtureNamespace: options.fixtureNamespace,
      });
      const confirmations = await transaction
        .select({ participantUserId: activityConfirmations.participantUserId })
        .from(activityConfirmations)
        .where(
          and(
            eq(activityConfirmations.roundId, round.id),
            eq(
              activityConfirmations.fixtureNamespace,
              options.fixtureNamespace,
            ),
          ),
        );
      let planId: string | null = null;
      if (confirmations.length === room.participants.length) {
        planId = createId();
        const nextRoundVersion = round.version + 1;
        const candidate = findActivityCandidate(input.candidateId)!;
        await transaction.insert(repairPlans).values({
          id: planId,
          caseId,
          roundId: round.id,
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
          roundId: round.id,
          roundVersion: nextRoundVersion,
          catalogVersion: activityCatalogVersion,
          candidateId: input.candidateId,
          status: "active",
          sharedTiming: candidate.duration,
          sharedLocationMode: candidate.locationMode,
          operationId,
          createdAt: currentTime,
          fixtureNamespace: options.fixtureNamespace,
        });
        await transaction
          .update(activityRounds)
          .set({
            version: nextRoundVersion,
            status: "plan_active",
            planId,
            resolvedAt: currentTime,
            updatedAt: currentTime,
          })
          .where(eq(activityRounds.id, round.id));
        await createPrivateOutcomeFollowUpsUsing(transaction, {
          fixtureNamespace: options.fixtureNamespace,
          caseId,
          participantUserIds: room.participants.map(
            (participant) => participant.id,
          ),
          roundId: round.id,
          roundVersion: nextRoundVersion,
          planId,
          planVersion: 1,
          status: "awaiting_completion_report",
          operationId,
          createdAt: currentTime,
          createId,
        });
        await publishActivityChange(transaction, {
          fixtureNamespace: options.fixtureNamespace,
          caseId,
          expectedRoomVersion: room.roomVersion,
          roundId: round.id,
          planId,
          eventId: createId(),
          changedAt: currentTime,
        });
      }
      const activity = await readActivityUsing(
        transaction,
        options.fixtureNamespace,
        actorUserId,
        caseId,
      );
      if (!activity) throw new ApplicationError("internal_failure");
      await transaction
        .update(operationReceipts)
        .set({ resultingVersion: activity.version })
        .where(
          and(
            eq(operationReceipts.id, operationId),
            eq(operationReceipts.fixtureNamespace, options.fixtureNamespace),
          ),
        );
      return {
        activity,
        receipt: {
          operationId,
          commandType,
          targetId: round.id,
          resultingVersion: activity.version,
          idempotencyStatus: "created" as const,
          committedAt: currentTime.toISOString(),
        },
      };
    });
  }

  async function cancel(
    actorUserId: string,
    caseId: string,
    planId: string,
    rawInput: z.input<typeof cancellationSchema>,
  ) {
    const parsed = cancellationSchema.safeParse(rawInput);
    if (!parsed.success) throw new ApplicationError("invalid_request");
    const input = parsed.data;
    const commandType = "repair_plan.cancel";
    const fingerprint = perspectiveExchangeFingerprint({
      caseId,
      planId,
      ...input,
      idempotencyKey: undefined,
    });
    const replay = await replayCancellationUsing(
      options.database,
      actorUserId,
      caseId,
      commandType,
      input.idempotencyKey,
      fingerprint,
    );
    if (replay) return replay;
    return options.database.transaction(async (transaction) => {
      await lockCase(transaction, options.fixtureNamespace, caseId);
      const transactionReplay = await replayCancellationUsing(
        transaction,
        actorUserId,
        caseId,
        commandType,
        input.idempotencyKey,
        fingerprint,
      );
      if (transactionReplay) return transactionReplay;
      const room = await authorizeRoomUsing(
        transaction,
        options.fixtureNamespace,
        actorUserId,
        caseId,
      );
      const [plan] = await transaction
        .select()
        .from(repairPlans)
        .where(
          and(
            eq(repairPlans.id, planId),
            eq(repairPlans.caseId, caseId),
            eq(repairPlans.fixtureNamespace, options.fixtureNamespace),
          ),
        )
        .limit(1);
      const [currentPlan] = plan
        ? await transaction
            .select()
            .from(repairPlanVersions)
            .where(
              and(
                eq(repairPlanVersions.planId, plan.id),
                eq(repairPlanVersions.version, plan.currentVersion),
                eq(
                  repairPlanVersions.fixtureNamespace,
                  options.fixtureNamespace,
                ),
              ),
            )
            .limit(1)
        : [];
      const [round] = plan?.roundId
        ? await transaction
            .select()
            .from(activityRounds)
            .where(
              and(
                eq(activityRounds.id, plan.roundId),
                eq(activityRounds.caseId, caseId),
                eq(activityRounds.fixtureNamespace, options.fixtureNamespace),
              ),
            )
            .limit(1)
        : [];
      const legacyOrigin = Boolean(plan?.roundId);
      const coDesignOrigin = Boolean(plan?.designSessionId);
      if (
        !plan ||
        !currentPlan ||
        plan.currentStatus !== "active" ||
        plan.currentVersion !== input.expectedPlanVersion ||
        legacyOrigin === coDesignOrigin ||
        (legacyOrigin &&
          (!round ||
            round.status !== "plan_active" ||
            round.planId !== planId ||
            round.version !== input.expectedRoundVersion ||
            input.expectedDesignSessionId !== null ||
            input.expectedDesignDraftVersion !== null)) ||
        (coDesignOrigin &&
          (input.expectedRoundVersion !== null ||
            input.expectedDesignSessionId !== plan.designSessionId ||
            input.expectedDesignDraftVersion !==
              currentPlan.designDraftVersion))
      ) {
        throw new ApplicationError("stale_version");
      }
      const currentTime = now();
      const operationId = createId();
      const nextPlanVersion = plan.currentVersion + 1;
      const nextRoundVersion = round ? round.version + 1 : null;
      await transaction.insert(operationReceipts).values({
        id: operationId,
        actorUserId,
        commandType,
        idempotencyKey: input.idempotencyKey,
        requestFingerprint: fingerprint,
        targetId: planId,
        resultingVersion: nextPlanVersion,
        committedAt: currentTime,
        fixtureNamespace: options.fixtureNamespace,
      });
      await transaction.insert(repairPlanVersions).values({
        planId,
        version: nextPlanVersion,
        caseId,
        roundId: currentPlan.roundId,
        roundVersion: nextRoundVersion ?? currentPlan.roundVersion,
        designSessionId: currentPlan.designSessionId,
        designDraftVersion: currentPlan.designDraftVersion,
        catalogVersion: currentPlan.catalogVersion,
        candidateId: currentPlan.candidateId,
        candidateSnapshot: currentPlan.candidateSnapshot,
        structuredDraft: currentPlan.structuredDraft,
        sharedSourceManifestDigest: currentPlan.sharedSourceManifestDigest,
        publicEffectDependencyDigest: currentPlan.publicEffectDependencyDigest,
        status: "cancelled",
        sharedTiming: currentPlan.sharedTiming,
        sharedLocationMode: currentPlan.sharedLocationMode,
        operationId,
        createdAt: currentTime,
        fixtureNamespace: options.fixtureNamespace,
      });
      await transaction
        .update(repairPlans)
        .set({
          currentVersion: nextPlanVersion,
          currentStatus: "cancelled",
          updatedAt: currentTime,
        })
        .where(eq(repairPlans.id, planId));
      if (round && nextRoundVersion) {
        await transaction
          .update(activityRounds)
          .set({
            version: nextRoundVersion,
            status: "cancelled",
            updatedAt: currentTime,
          })
          .where(eq(activityRounds.id, round.id));
      }
      await openInactivePrivateOutcomeFollowUpsUsing(transaction, {
        fixtureNamespace: options.fixtureNamespace,
        caseId,
        roundId: plan.roundId,
        roundVersion: nextRoundVersion ?? currentPlan.roundVersion,
        planId,
        planVersion: nextPlanVersion,
        operationId,
        changedAt: currentTime,
      });
      if (round) {
        await publishActivityChange(transaction, {
          fixtureNamespace: options.fixtureNamespace,
          caseId,
          expectedRoomVersion: room.roomVersion,
          roundId: round.id,
          planId,
          eventId: createId(),
          changedAt: currentTime,
        });
      } else {
        await publishRepairPlanDesignChange(transaction, {
          fixtureNamespace: options.fixtureNamespace,
          caseId,
          expectedRoomVersion: room.roomVersion,
          sessionId: plan.designSessionId!,
          eventId: createId(),
          changedAt: currentTime,
        });
      }
      const activity = round
        ? await readActivityUsing(
            transaction,
            options.fixtureNamespace,
            actorUserId,
            caseId,
          )
        : null;
      if (round && !activity) throw new ApplicationError("internal_failure");
      return {
        activity,
        receipt: {
          operationId,
          commandType,
          targetId: planId,
          resultingVersion: nextPlanVersion,
          idempotencyStatus: "created" as const,
          committedAt: currentTime.toISOString(),
        },
      };
    });
  }

  return { start, submitPreference, confirm, cancel };
}
