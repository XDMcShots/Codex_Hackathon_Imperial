import { and, eq, isNull } from "drizzle-orm";

import type { EmorapyDatabase } from "@/server/data/database";
import {
  activityConfirmations,
  activityPreferences,
  activityRounds,
  repairPlanVersions,
  repairPlans,
} from "@/server/data/schema";
import {
  activityCatalogVersion,
  findActivityCandidate,
} from "@/server/domain/room/activity-catalog";
import { ApplicationError } from "@/shared/contracts/application-error";
import type { ActivityRoundReadModel } from "@/shared/contracts/room";

type ActivityDatabase =
  | EmorapyDatabase
  | Parameters<Parameters<EmorapyDatabase["transaction"]>[0]>[0];

export async function readActivityUsing(
  database: ActivityDatabase,
  fixtureNamespace: string,
  actorUserId: string,
  caseId: string,
): Promise<ActivityRoundReadModel | null> {
  const [round] = await database
    .select()
    .from(activityRounds)
    .where(
      and(
        eq(activityRounds.caseId, caseId),
        eq(activityRounds.fixtureNamespace, fixtureNamespace),
      ),
    )
    .limit(1);
  if (!round) return null;
  if (
    round.catalogVersion !== activityCatalogVersion ||
    !Array.isArray(round.candidateIds)
  ) {
    throw new ApplicationError("internal_failure");
  }
  const candidates = round.candidateIds.map((candidateId) => {
    const candidate = findActivityCandidate(candidateId);
    if (!candidate) throw new ApplicationError("internal_failure");
    return candidate;
  });
  const [actorPreference] = await database
    .select({
      preference: activityPreferences.preference,
      candidateId: activityPreferences.candidateId,
    })
    .from(activityPreferences)
    .where(
      and(
        eq(activityPreferences.roundId, round.id),
        eq(activityPreferences.participantUserId, actorUserId),
        isNull(activityPreferences.supersededAt),
        eq(activityPreferences.fixtureNamespace, fixtureNamespace),
      ),
    )
    .limit(1);
  const [actorConfirmation] = await database
    .select({ id: activityConfirmations.id })
    .from(activityConfirmations)
    .where(
      and(
        eq(activityConfirmations.roundId, round.id),
        eq(activityConfirmations.participantUserId, actorUserId),
        eq(activityConfirmations.fixtureNamespace, fixtureNamespace),
      ),
    )
    .limit(1);
  const [planAggregate] = round.planId
    ? await database
        .select()
        .from(repairPlans)
        .where(
          and(
            eq(repairPlans.id, round.planId),
            eq(repairPlans.fixtureNamespace, fixtureNamespace),
          ),
        )
        .limit(1)
    : [];
  const [planVersion] = planAggregate
    ? await database
        .select()
        .from(repairPlanVersions)
        .where(
          and(
            eq(repairPlanVersions.planId, planAggregate.id),
            eq(repairPlanVersions.version, planAggregate.currentVersion),
            eq(repairPlanVersions.fixtureNamespace, fixtureNamespace),
          ),
        )
        .limit(1)
    : [];
  if (round.planId && (!planAggregate || !planVersion)) {
    throw new ApplicationError("internal_failure");
  }
  const matchedCandidate = round.matchedCandidateId
    ? findActivityCandidate(round.matchedCandidateId)
    : null;
  if (round.matchedCandidateId && !matchedCandidate) {
    throw new ApplicationError("internal_failure");
  }
  const planCandidate = planVersion
    ? findActivityCandidate(planVersion.candidateId)
    : null;
  if (planVersion && !planCandidate) {
    throw new ApplicationError("internal_failure");
  }
  const availableActions: ActivityRoundReadModel["availableActions"] = [
    ...(round.status === "open"
      ? (["submit_activity_preference"] as const)
      : []),
    ...(round.status === "awaiting_confirmation" && !actorConfirmation
      ? (["confirm_activity_match"] as const)
      : []),
    ...(round.status === "plan_active"
      ? (["cancel_repair_plan"] as const)
      : []),
    ...(round.status === "no_plan" ||
    round.status === "plan_active" ||
    round.status === "cancelled"
      ? (["open_private_follow_up"] as const)
      : []),
  ];
  return {
    id: round.id,
    version: round.version,
    catalogVersion: activityCatalogVersion,
    sourceBasis: round.sourceAgreementActiveVersion
      ? {
          kind: "active_agreement",
          latestAgreementVersion: round.sourceAgreementLatestVersion,
          activeAgreementVersion: round.sourceAgreementActiveVersion,
        }
      : {
          kind: "unresolved",
          latestAgreementVersion: round.sourceAgreementLatestVersion,
        },
    status: round.status,
    candidates,
    actorPreference: actorPreference ?? null,
    matchedCandidate,
    actorConfirmed: Boolean(actorConfirmation),
    plan:
      planAggregate && planVersion && planCandidate
        ? {
            id: planAggregate.id,
            version: planVersion.version,
            status: planVersion.status,
            candidate: planCandidate,
            sharedTiming: planVersion.sharedTiming,
            sharedLocationMode: planVersion.sharedLocationMode,
            createdAt: planAggregate.createdAt.toISOString(),
            cancelledAt:
              planVersion.status === "cancelled"
                ? planVersion.createdAt.toISOString()
                : null,
          }
        : null,
    neutralResult:
      round.status === "no_plan"
        ? "No joint activity was selected. You can continue without an activity."
        : null,
    availableActions,
  };
}
