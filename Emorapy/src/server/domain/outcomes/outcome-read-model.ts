import { and, desc, eq, inArray } from "drizzle-orm";

import type { EmorapyDatabase } from "@/server/data/database";
import {
  caseParticipants,
  privateOutcomes,
  privateOutcomeVersions,
  repairCases,
  repairPlanCompletionReports,
  repairPlanVersions,
} from "@/server/data/schema";
import { findActivityCandidate } from "@/server/domain/room/activity-catalog";
import { ApplicationError } from "@/shared/contracts/application-error";
import {
  privateOutcomePromptSchemaVersion,
  type PrivateOutcomeReadModel,
} from "@/shared/contracts/outcome";

type OutcomeDatabase =
  | EmorapyDatabase
  | Parameters<Parameters<EmorapyDatabase["transaction"]>[0]>[0];

async function authorizeOutcomeParticipantUsing(
  database: OutcomeDatabase,
  fixtureNamespace: string,
  actorUserId: string,
  caseId: string,
) {
  const [authorized] = await database
    .select({
      caseId: repairCases.id,
      neutralTopic: repairCases.neutralTopic,
    })
    .from(caseParticipants)
    .innerJoin(repairCases, eq(repairCases.id, caseParticipants.caseId))
    .where(
      and(
        eq(caseParticipants.caseId, caseId),
        eq(caseParticipants.userId, actorUserId),
        eq(caseParticipants.fixtureNamespace, fixtureNamespace),
        eq(caseParticipants.status, "ready"),
        eq(repairCases.fixtureNamespace, fixtureNamespace),
        inArray(repairCases.status, [
          "room_active",
          "safety_hold",
          "closed",
          "declined",
          "expired",
          "withdrawn",
        ]),
      ),
    )
    .limit(1);
  if (!authorized) throw new ApplicationError("not_found");
  return authorized;
}

export async function readPrivateOutcomeUsing(
  database: OutcomeDatabase,
  fixtureNamespace: string,
  actorUserId: string,
  caseId: string,
): Promise<PrivateOutcomeReadModel> {
  const authorized = await authorizeOutcomeParticipantUsing(
    database,
    fixtureNamespace,
    actorUserId,
    caseId,
  );
  const [outcome] = await database
    .select()
    .from(privateOutcomes)
    .where(
      and(
        eq(privateOutcomes.caseId, caseId),
        eq(privateOutcomes.ownerUserId, actorUserId),
        eq(privateOutcomes.fixtureNamespace, fixtureNamespace),
      ),
    )
    .orderBy(desc(privateOutcomes.createdAt), desc(privateOutcomes.id))
    .limit(1);

  const privacyBoundary =
    "Only you can read this follow-up. It does not update the shared room or reveal whether your partner opened, saved, submitted, or skipped theirs.";

  if (!outcome) {
    return {
      caseId,
      neutralTopic: authorized.neutralTopic,
      promptSchemaVersion: privateOutcomePromptSchemaVersion,
      outcomeId: null,
      version: 0,
      status: "unavailable",
      source: null,
      completionReport: null,
      answers: null,
      submittedAt: null,
      skippedAt: null,
      privacyBoundary,
      availableActions: [],
    };
  }
  if (outcome.promptSchemaVersion !== privateOutcomePromptSchemaVersion) {
    throw new ApplicationError("internal_failure");
  }
  const [version] = await database
    .select()
    .from(privateOutcomeVersions)
    .where(
      and(
        eq(privateOutcomeVersions.outcomeId, outcome.id),
        eq(privateOutcomeVersions.version, outcome.currentVersion),
        eq(privateOutcomeVersions.fixtureNamespace, fixtureNamespace),
      ),
    )
    .limit(1);
  if (!version || version.status !== outcome.currentStatus) {
    throw new ApplicationError("internal_failure");
  }
  const [completionReport] = await database
    .select()
    .from(repairPlanCompletionReports)
    .where(
      and(
        eq(repairPlanCompletionReports.outcomeId, outcome.id),
        eq(repairPlanCompletionReports.ownerUserId, actorUserId),
        eq(repairPlanCompletionReports.fixtureNamespace, fixtureNamespace),
      ),
    )
    .limit(1);
  const [planVersion] =
    outcome.sourcePlanId && outcome.sourcePlanVersion
      ? await database
          .select({ candidateId: repairPlanVersions.candidateId })
          .from(repairPlanVersions)
          .where(
            and(
              eq(repairPlanVersions.planId, outcome.sourcePlanId),
              eq(repairPlanVersions.version, outcome.sourcePlanVersion),
              eq(repairPlanVersions.fixtureNamespace, fixtureNamespace),
            ),
          )
          .limit(1)
      : [];
  if (outcome.sourcePlanId && !planVersion) {
    throw new ApplicationError("internal_failure");
  }
  const activityTitle = planVersion
    ? (findActivityCandidate(planVersion.candidateId)?.title ?? null)
    : null;
  if (planVersion && !activityTitle)
    throw new ApplicationError("internal_failure");
  const hasAnswers =
    version.status === "draft" || version.status === "submitted";
  if (
    hasAnswers &&
    (!version.feltHeard ||
      !version.accurateRepresentation ||
      !version.agreementRealistic ||
      !version.activityEffect ||
      !version.communicationBehavior)
  ) {
    throw new ApplicationError("internal_failure");
  }

  return {
    caseId,
    neutralTopic: authorized.neutralTopic,
    promptSchemaVersion: privateOutcomePromptSchemaVersion,
    outcomeId: outcome.id,
    version: outcome.currentVersion,
    status: outcome.currentStatus,
    source: {
      roundId: outcome.sourceRoundId,
      roundVersion: outcome.sourceRoundVersion,
      planId: outcome.sourcePlanId,
      planVersion: outcome.sourcePlanVersion,
      activityTitle,
    },
    completionReport: completionReport
      ? {
          version: completionReport.currentVersion,
          value: completionReport.currentValue,
          updatedAt: completionReport.updatedAt.toISOString(),
        }
      : null,
    answers: hasAnswers
      ? {
          feltHeard: version.feltHeard!,
          accurateRepresentation: version.accurateRepresentation!,
          agreementRealistic: version.agreementRealistic!,
          activityEffect: version.activityEffect!,
          communicationBehavior: version.communicationBehavior!,
          privateReflection: version.privateReflection,
          shareableInsightDraft: version.shareableInsightDraft,
          privateSupportRequested: version.privateSupportRequested,
        }
      : null,
    submittedAt: outcome.submittedAt?.toISOString() ?? null,
    skippedAt: outcome.skippedAt?.toISOString() ?? null,
    privacyBoundary,
    availableActions:
      outcome.currentStatus === "awaiting_completion_report"
        ? ["submit_completion_report", "skip_outcome"]
        : outcome.currentStatus === "available" ||
            outcome.currentStatus === "draft"
          ? [
              "save_outcome",
              "submit_outcome",
              "skip_outcome",
              "request_private_support",
            ]
          : outcome.currentStatus === "submitted"
            ? ["save_outcome", "submit_outcome", "request_private_support"]
            : ["request_private_support"],
  };
}
