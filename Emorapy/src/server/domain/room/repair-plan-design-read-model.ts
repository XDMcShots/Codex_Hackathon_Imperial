import { and, desc, eq, inArray, isNull } from "drizzle-orm";
import type { EmorapyDatabase } from "@/server/data/database";
import {
  activityRounds,
  repairPlanBallotVersions,
  repairPlanCandidateSetVersions,
  repairPlanDesignFitVersions,
  repairPlanDesignSessions,
  repairPlanDraftConfirmations,
  repairPlanDraftVersions,
  repairPlanOverlapResolutions,
  repairPlanRefinementRequestVersions,
  repairPlanVersions,
  repairPlans,
} from "@/server/data/schema";
import {
  activityCatalog,
  activityCatalogVersion,
  findActivityCandidate,
} from "@/server/domain/room/activity-catalog";
import { readCurrentActivityAgreementSourceUsing } from "@/server/domain/room/activity-source-policy";
import {
  parseRepairPlanCandidates,
  parseRepairPlanDraftContent,
  repairPlanActivityCandidateSchema,
} from "@/server/domain/room/repair-plan-design-parsers";
import { authorizeRoomHistoryForCaseUsing } from "@/server/domain/room/room-service";
import { ApplicationError } from "@/shared/contracts/application-error";
import type {
  RepairPlanDesignActivatedPlanReadModel,
  RepairPlanDesignHistoryReadModel,
  RepairPlanDesignReadModel,
  RepairPlanDesignResolutionReadModel,
  RepairPlanDesignSessionReadModel,
} from "@/shared/contracts/repair-plan-design";
import {
  repairPlanFitPublicEffectNoticeVersion,
  repairPlanFitPurpose,
  repairPlanSessionFitSchema,
} from "@/shared/contracts/repair-plan-contextual-selection";

type DesignDatabase =
  | EmorapyDatabase
  | Parameters<Parameters<EmorapyDatabase["transaction"]>[0]>[0];

const currentSessionStates = [
  "repair_fit_open",
  "ballot_open",
  "overlap_resolved",
  "refinement_requested",
  "draft_open",
  "awaiting_bilateral_confirmation",
] as const;
const terminalSessionStates = [
  "activated",
  "continued_without_plan",
  "expired",
  "invalidated",
] as const;

async function readCanonicalPlanUsing(
  database: DesignDatabase,
  fixtureNamespace: string,
  plan: typeof repairPlans.$inferSelect | undefined,
): Promise<RepairPlanDesignActivatedPlanReadModel | null> {
  if (!plan) return null;
  const [version] = await database
    .select()
    .from(repairPlanVersions)
    .where(
      and(
        eq(repairPlanVersions.planId, plan.id),
        eq(repairPlanVersions.version, plan.currentVersion),
        eq(repairPlanVersions.fixtureNamespace, fixtureNamespace),
      ),
    )
    .limit(1);
  if (!version || version.status !== plan.currentStatus) {
    throw new ApplicationError("internal_failure");
  }
  const candidate = version.candidateSnapshot
    ? repairPlanActivityCandidateSchema.safeParse(version.candidateSnapshot)
    : null;
  const legacyCandidate = version.candidateSnapshot
    ? null
    : findActivityCandidate(version.candidateId);
  if ((candidate && !candidate.success) || (!candidate && !legacyCandidate)) {
    throw new ApplicationError("internal_failure");
  }
  return {
    id: plan.id,
    version: version.version,
    status: version.status,
    origin: plan.designSessionId
      ? "co_design_session"
      : "legacy_activity_round",
    draftVersion: version.designDraftVersion,
    candidate: candidate?.success ? candidate.data : legacyCandidate!,
    draft: version.structuredDraft
      ? parseRepairPlanDraftContent(version.structuredDraft)
      : null,
    createdAt: plan.createdAt.toISOString(),
  };
}

function sourceBasis(session: typeof repairPlanDesignSessions.$inferSelect) {
  return session.sourceAgreementActiveVersion
    ? ({
        kind: "active_agreement",
        latestAgreementVersion: session.sourceAgreementLatestVersion,
        activeAgreementVersion: session.sourceAgreementActiveVersion,
      } as const)
    : ({
        kind: "unresolved",
        latestAgreementVersion: session.sourceAgreementLatestVersion,
      } as const);
}

function resolutionReadModel(
  row: typeof repairPlanOverlapResolutions.$inferSelect | undefined,
): RepairPlanDesignResolutionReadModel | null {
  if (!row) return null;
  if (!Array.isArray(row.candidateIds)) {
    throw new ApplicationError("internal_failure");
  }
  if (
    (row.resolutionClass === "overlap" && row.candidateIds.length === 0) ||
    (row.resolutionClass === "no_overlap" && row.candidateIds.length !== 0)
  ) {
    throw new ApplicationError("internal_failure");
  }
  return {
    kind: row.resolutionClass as "overlap" | "no_overlap",
    candidateIds: row.candidateIds,
    resolvedAt: row.resolvedAt.toISOString(),
  };
}

export async function readRepairPlanDesignUsing(
  database: DesignDatabase,
  fixtureNamespace: string,
  actorUserId: string,
  caseId: string,
  creationEnabled: boolean,
): Promise<RepairPlanDesignReadModel> {
  const room = await authorizeRoomHistoryForCaseUsing(
    database,
    fixtureNamespace,
    actorUserId,
    caseId,
  );
  const [session] = await database
    .select()
    .from(repairPlanDesignSessions)
    .where(
      and(
        eq(repairPlanDesignSessions.caseId, caseId),
        inArray(repairPlanDesignSessions.state, currentSessionStates),
        eq(repairPlanDesignSessions.fixtureNamespace, fixtureNamespace),
      ),
    )
    .limit(1);

  let currentSession: RepairPlanDesignSessionReadModel | null = null;
  if (session) {
    const [candidateSet] = session.currentCandidateSetVersion
      ? await database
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
                fixtureNamespace,
              ),
            ),
          )
          .limit(1)
      : [];
    const [actorFit] = await database
      .select()
      .from(repairPlanDesignFitVersions)
      .where(
        and(
          eq(repairPlanDesignFitVersions.sessionId, session.id),
          eq(repairPlanDesignFitVersions.participantUserId, actorUserId),
          isNull(repairPlanDesignFitVersions.supersededAt),
          eq(repairPlanDesignFitVersions.fixtureNamespace, fixtureNamespace),
        ),
      )
      .limit(1);
    const [actorBallot] = await database
      .select()
      .from(repairPlanBallotVersions)
      .where(
        and(
          eq(repairPlanBallotVersions.sessionId, session.id),
          eq(repairPlanBallotVersions.participantUserId, actorUserId),
          ...(session.currentCandidateSetVersion
            ? [
                eq(
                  repairPlanBallotVersions.candidateSetVersion,
                  session.currentCandidateSetVersion,
                ),
              ]
            : []),
          isNull(repairPlanBallotVersions.supersededAt),
          eq(repairPlanBallotVersions.fixtureNamespace, fixtureNamespace),
        ),
      )
      .limit(1);
    const [actorRefinement] = session.currentCandidateSetVersion
      ? await database
          .select()
          .from(repairPlanRefinementRequestVersions)
          .where(
            and(
              eq(repairPlanRefinementRequestVersions.sessionId, session.id),
              eq(
                repairPlanRefinementRequestVersions.candidateSetVersion,
                session.currentCandidateSetVersion,
              ),
              eq(
                repairPlanRefinementRequestVersions.participantUserId,
                actorUserId,
              ),
              isNull(repairPlanRefinementRequestVersions.supersededAt),
              eq(
                repairPlanRefinementRequestVersions.fixtureNamespace,
                fixtureNamespace,
              ),
            ),
          )
          .limit(1)
      : [];
    const [resolution] = session.currentCandidateSetVersion
      ? await database
          .select()
          .from(repairPlanOverlapResolutions)
          .where(
            and(
              eq(repairPlanOverlapResolutions.sessionId, session.id),
              eq(
                repairPlanOverlapResolutions.candidateSetVersion,
                session.currentCandidateSetVersion,
              ),
              eq(
                repairPlanOverlapResolutions.fixtureNamespace,
                fixtureNamespace,
              ),
            ),
          )
          .limit(1)
      : [];
    const [draftVersion] = session.currentDraftVersion
      ? await database
          .select()
          .from(repairPlanDraftVersions)
          .where(
            and(
              eq(repairPlanDraftVersions.sessionId, session.id),
              eq(repairPlanDraftVersions.version, session.currentDraftVersion),
              eq(repairPlanDraftVersions.fixtureNamespace, fixtureNamespace),
            ),
          )
          .limit(1)
      : [];
    const [actorConfirmation] = session.currentDraftVersion
      ? await database
          .select({ id: repairPlanDraftConfirmations.id })
          .from(repairPlanDraftConfirmations)
          .where(
            and(
              eq(repairPlanDraftConfirmations.sessionId, session.id),
              eq(
                repairPlanDraftConfirmations.draftVersion,
                session.currentDraftVersion,
              ),
              eq(repairPlanDraftConfirmations.participantUserId, actorUserId),
              eq(
                repairPlanDraftConfirmations.fixtureNamespace,
                fixtureNamespace,
              ),
            ),
          )
          .limit(1)
      : [];
    const candidates = candidateSet
      ? parseRepairPlanCandidates(candidateSet.candidateSnapshots)
      : [];
    const exactGeneralCandidateSet =
      JSON.stringify(candidates) === JSON.stringify(activityCatalog);
    const fixedCandidateSet =
      candidateSet?.candidateSourceVersion === activityCatalogVersion &&
      candidateSet.selectionRegistryVersion === activityCatalogVersion &&
      candidateSet.selectionPolicyVersion ===
        "repair_plan_fixed_catalog_selection_v1" &&
      candidateSet.selectionOutcome === "reviewed_general_set" &&
      candidateSet.portfolioSlot === "initial" &&
      candidateSet.registryDigest === null &&
      candidateSet.policyDigest === null &&
      exactGeneralCandidateSet;
    const contextualCandidateSet =
      candidateSet?.selectionRegistryVersion ===
        "repair_mechanism_registry_v1" &&
      candidateSet.selectionPolicyVersion ===
        "repair_plan_contextual_selection_v1" &&
      ((candidateSet.selectionOutcome === "reviewed_general_set" &&
        candidateSet.candidateSourceVersion === activityCatalogVersion &&
        candidateSet.portfolioSlot === "initial" &&
        exactGeneralCandidateSet) ||
        (candidateSet.selectionOutcome === "contextual_candidate_set" &&
          candidateSet.candidateSourceVersion ===
            "repair_mechanism_registry_v1" &&
          (candidateSet.portfolioSlot === "initial" ||
            candidateSet.portfolioSlot === "single_alternative"))) &&
      candidateSet.candidateSnapshots.length >= 2 &&
      candidateSet.candidateSnapshots.length <= 3 &&
      /^[a-f0-9]{64}$/.test(candidateSet.registryDigest ?? "") &&
      /^[a-f0-9]{64}$/.test(candidateSet.policyDigest ?? "");
    if (
      (session.state === "repair_fit_open" && candidateSet) ||
      (session.state !== "repair_fit_open" &&
        (!candidateSet || (!fixedCandidateSet && !contextualCandidateSet)))
    ) {
      throw new ApplicationError("internal_failure");
    }
    if (
      new Set(candidates.map((candidate) => candidate.id)).size !==
      candidates.length
    ) {
      throw new ApplicationError("internal_failure");
    }
    const parsedFit = actorFit?.fit
      ? repairPlanSessionFitSchema.safeParse(actorFit.fit)
      : null;
    if (
      actorFit &&
      (actorFit.purpose !== repairPlanFitPurpose ||
        actorFit.publicEffectNoticeVersion !==
          repairPlanFitPublicEffectNoticeVersion ||
        (actorFit.disposition === "use_fit" && !parsedFit?.success) ||
        (actorFit.disposition === "use_general_set" && actorFit.fit !== null) ||
        !["use_fit", "use_general_set"].includes(actorFit.disposition))
    ) {
      throw new ApplicationError("internal_failure");
    }
    const publicResolution = resolutionReadModel(resolution);
    const draftState =
      session.state === "draft_open" ||
      session.state === "awaiting_bilateral_confirmation";
    if (
      ((session.state === "repair_fit_open" ||
        session.state === "ballot_open") &&
        publicResolution !== null) ||
      (session.state !== "repair_fit_open" &&
        session.state !== "ballot_open" &&
        publicResolution === null) ||
      (draftState && (!draftVersion || !session.currentDraftVersion)) ||
      (!draftState && draftVersion)
    ) {
      throw new ApplicationError("internal_failure");
    }
    const draft = draftVersion
      ? {
          ...parseRepairPlanDraftContent(draftVersion.content),
          version: draftVersion.version,
          selectedCandidateId: draftVersion.selectedCandidateId,
          actorConfirmed: Boolean(actorConfirmation),
          createdAt: draftVersion.createdAt.toISOString(),
        }
      : null;
    const availableActions: RepairPlanDesignSessionReadModel["availableActions"] =
      session.state === "repair_fit_open"
        ? [
            actorFit ? "replace_repair_plan_fit" : "set_repair_plan_fit",
            ...(actorFit
              ? ([
                  "withdraw_repair_plan_fit",
                  "finalize_repair_plan_candidates",
                ] as const)
              : []),
            "continue_without_repair_plan",
          ]
        : session.state === "ballot_open"
          ? [
              actorBallot
                ? "replace_repair_plan_ballot"
                : "submit_repair_plan_ballot",
              "continue_without_repair_plan",
            ]
          : session.state === "overlap_resolved"
            ? [
                ...(publicResolution?.kind === "overlap"
                  ? (["propose_repair_plan_draft"] as const)
                  : session.alternativeSetCount === 0 && !actorRefinement
                    ? (["request_repair_plan_refinement"] as const)
                    : []),
                "continue_without_repair_plan",
              ]
            : session.state === "refinement_requested"
              ? [
                  "finalize_repair_plan_alternative",
                  "continue_without_repair_plan",
                ]
              : [
                  "revise_repair_plan_draft",
                  ...(!actorConfirmation
                    ? (["confirm_repair_plan_draft"] as const)
                    : []),
                  "continue_without_repair_plan",
                ];
    currentSession = {
      id: session.id,
      version: session.version,
      state: session.state as RepairPlanDesignSessionReadModel["state"],
      candidateSetVersion: candidateSet?.version ?? null,
      candidateSourceVersion:
        (candidateSet?.candidateSourceVersion as
          "activity_catalog_v1" | "repair_mechanism_registry_v1" | undefined) ??
        null,
      selectionRegistryVersion:
        (candidateSet?.selectionRegistryVersion as
          "activity_catalog_v1" | "repair_mechanism_registry_v1" | undefined) ??
        null,
      selectionPolicyVersion:
        (candidateSet?.selectionPolicyVersion as
          | "repair_plan_fixed_catalog_selection_v1"
          | "repair_plan_contextual_selection_v1"
          | undefined) ?? null,
      selectionOutcome:
        (candidateSet?.selectionOutcome as
          "reviewed_general_set" | "contextual_candidate_set" | undefined) ??
        null,
      portfolioSlot:
        (candidateSet?.portfolioSlot as
          "initial" | "single_alternative" | undefined) ?? null,
      sourceBasis: sourceBasis(session),
      candidates,
      actorFit: actorFit
        ? {
            version: actorFit.version,
            disposition: actorFit.disposition as "use_fit" | "use_general_set",
            fit: parsedFit?.success ? parsedFit.data : null,
            publicEffectNoticeVersion: repairPlanFitPublicEffectNoticeVersion,
            authorizedAt: actorFit.authorizedAt.toISOString(),
          }
        : null,
      actorBallot: actorBallot
        ? {
            version: actorBallot.version,
            preferredCandidateId: actorBallot.preferredCandidateId,
            openToCandidateId: actorBallot.openToCandidateId,
            submittedAt: actorBallot.submittedAt.toISOString(),
          }
        : null,
      actorRefinement: actorRefinement
        ? {
            version: actorRefinement.version,
            candidateSetVersion: actorRefinement.candidateSetVersion,
            requestedAt: actorRefinement.requestedAt.toISOString(),
          }
        : null,
      resolution: publicResolution,
      draft,
      activatedPlan: null,
      createdAt: session.createdAt.toISOString(),
      expiresAt: session.expiresAt.toISOString(),
      availableActions,
    };
  }

  const terminalSessions = await database
    .select()
    .from(repairPlanDesignSessions)
    .where(
      and(
        eq(repairPlanDesignSessions.caseId, caseId),
        inArray(repairPlanDesignSessions.state, terminalSessionStates),
        eq(repairPlanDesignSessions.fixtureNamespace, fixtureNamespace),
      ),
    )
    .orderBy(
      desc(repairPlanDesignSessions.resolvedAt),
      desc(repairPlanDesignSessions.id),
    )
    .limit(20);
  const terminalResolutions = terminalSessions.length
    ? await database
        .select()
        .from(repairPlanOverlapResolutions)
        .where(
          and(
            inArray(
              repairPlanOverlapResolutions.sessionId,
              terminalSessions.map((item) => item.id),
            ),
            eq(repairPlanOverlapResolutions.fixtureNamespace, fixtureNamespace),
          ),
        )
    : [];
  const resolutionBySession = new Map(
    terminalResolutions.map((row) => [row.sessionId, row] as const),
  );
  const history: RepairPlanDesignHistoryReadModel[] = terminalSessions.map(
    (item) => {
      if (!item.resolvedAt) throw new ApplicationError("internal_failure");
      return {
        id: item.id,
        version: item.version,
        state: item.state as RepairPlanDesignHistoryReadModel["state"],
        resolution: resolutionReadModel(resolutionBySession.get(item.id)),
        activatedPlanId: item.activatedPlanId,
        createdAt: item.createdAt.toISOString(),
        resolvedAt: item.resolvedAt.toISOString(),
      };
    },
  );

  const source = await readCurrentActivityAgreementSourceUsing(
    database,
    fixtureNamespace,
    caseId,
  );
  const [activePlanAggregate] = await database
    .select()
    .from(repairPlans)
    .where(
      and(
        eq(repairPlans.caseId, caseId),
        eq(repairPlans.currentStatus, "active"),
        eq(repairPlans.fixtureNamespace, fixtureNamespace),
      ),
    )
    .limit(1);
  const [legacyCurrent] = await database
    .select({ id: activityRounds.id })
    .from(activityRounds)
    .where(
      and(
        eq(activityRounds.caseId, caseId),
        inArray(activityRounds.status, ["open", "awaiting_confirmation"]),
        eq(activityRounds.fixtureNamespace, fixtureNamespace),
      ),
    )
    .limit(1);
  const activePlan = await readCanonicalPlanUsing(
    database,
    fixtureNamespace,
    activePlanAggregate,
  );
  const readiness = !room.capabilities.writeHumanMessage.allowed
    ? "temporarily_unavailable"
    : currentSession !== null
      ? "co_design_available"
      : !creationEnabled || legacyCurrent
        ? "temporarily_unavailable"
        : source
          ? "co_design_available"
          : "shared_source_not_ready";
  const startContext =
    currentSession === null && readiness === "co_design_available" && source
      ? {
          expectedRoomVersion: room.roomVersion,
          expectedCatalogVersion: "activity_catalog_v1" as const,
          expectedLatestAgreementVersion: source.latestAgreementVersion,
          expectedActiveAgreementVersion: source.activeAgreementVersion,
          expectedUnresolvedId: source.unresolvedId,
          expectedReplacedPlanId: activePlan?.id ?? null,
          expectedReplacedPlanVersion: activePlan?.version ?? null,
        }
      : null;
  return {
    caseId,
    roomId: room.roomId,
    relationshipId: room.relationshipId,
    readiness,
    currentSession,
    history,
    activePlan,
    startContext,
    roomHref: `/rooms/${room.roomId}#room-composer`,
  };
}
