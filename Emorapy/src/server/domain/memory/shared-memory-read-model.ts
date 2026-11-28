import { and, asc, eq, ne, or, sql } from "drizzle-orm";

import type { EmorapyDatabase } from "@/server/data/database";
import {
  caseParticipants,
  operationReceipts,
  privateLearningProposalVersions,
  privateLearningProposals,
  privateOutcomes,
  relationshipParticipants,
  relationships,
  repairCases,
  sharedMemoryItems,
  sharedMemoryItemVersions,
  sharedMemoryProposalDecisions,
  sharedMemoryProposals,
  sharedMemoryProposalVersions,
  users,
} from "@/server/data/schema";
import { ApplicationError } from "@/shared/contracts/application-error";
import { createSharedMemoryDecisionToken } from "@/server/domain/memory/shared-memory-decision-token";
import type {
  SharedMemoryActorReadModel,
  SharedMemoryEffect,
  SharedMemoryItemReadModel,
  SharedMemoryPrivateReadModel,
  SharedMemoryPublicProposalReadModel,
} from "@/shared/contracts/memory";

type Database =
  | EmorapyDatabase
  | Parameters<Parameters<EmorapyDatabase["transaction"]>[0]>[0];

function correctionBlock(
  row: Readonly<{
    id: string;
    status: string;
    versionStatus: string;
    target: string;
    originCaseId: string;
    relationshipId: string;
    sourceUserId: string;
    sourceOutcomeId: string;
    sourceOutcomeVersion: number;
    itemId: string | null;
    itemStatus: string | null;
    itemTarget: string | null;
    itemCaseId: string | null;
    itemRelationshipId: string | null;
    itemSourceUserId: string | null;
    itemSourceOutcomeId: string | null;
    itemSourceOutcomeVersion: number | null;
    itemProposalVersion: number | null;
    itemVersionStatus: string | null;
    itemVersionTarget: string | null;
    itemVersionProposalId: string | null;
    itemVersionProposalVersion: number | null;
    correctionCount: number;
    correctionCurrentCount: number;
  }>,
): "withdrawn" | "invalidated" | "unavailable" | null {
  if (row.status === "draft")
    return row.versionStatus === "draft" && !row.itemId ? null : "unavailable";
  if (row.status !== "correction_pending" && row.status !== "awaiting_partner")
    return null;
  if (row.versionStatus !== "correction_pending") {
    return row.status === "awaiting_partner" &&
      row.versionStatus === "draft" &&
      !row.itemId
      ? null
      : "unavailable";
  }
  if (
    !row.itemId ||
    row.itemTarget !== row.target ||
    row.itemCaseId !== row.originCaseId ||
    row.itemRelationshipId !== row.relationshipId ||
    row.itemSourceUserId !== row.sourceUserId ||
    row.itemSourceOutcomeId !== row.sourceOutcomeId ||
    row.itemSourceOutcomeVersion !== row.sourceOutcomeVersion ||
    row.itemVersionProposalId !== row.id ||
    row.itemVersionProposalVersion !== row.itemProposalVersion ||
    row.itemVersionTarget !== row.target ||
    row.itemVersionStatus !== row.itemStatus
  )
    return "unavailable";
  if (row.itemStatus === "withdrawn" || row.itemStatus === "invalidated")
    return row.itemStatus;
  return row.itemStatus === "correction_pending" &&
    row.correctionCount === 1 &&
    row.correctionCurrentCount === 1
    ? null
    : "unavailable";
}

const correctionVersionCount = sql<number>`(select count(*)::int from shared_memory_proposal_versions cv
  where cv.fixture_namespace = ${sharedMemoryProposals.fixtureNamespace}
    and cv.proposal_id = ${sharedMemoryProposals.id}
    and cv.operation_id = ${sharedMemoryItemVersions.operationId}
    and cv.status = 'correction_pending')`;
const currentCorrectionVersionCount = sql<number>`(select count(*)::int from shared_memory_proposal_versions cv
  where cv.fixture_namespace = ${sharedMemoryProposals.fixtureNamespace}
    and cv.proposal_id = ${sharedMemoryProposals.id}
    and cv.operation_id = ${sharedMemoryItemVersions.operationId}
    and cv.status = 'correction_pending' and cv.version > ${sharedMemoryItems.proposalVersion}
    and cv.version <= ${sharedMemoryProposals.currentVersion})`;

function effectFrom(
  row: Readonly<{
    audience: string;
    purpose: string;
    visibilityScope: string;
    duration: string;
    expectedEffect: string;
    reviewAt: Date | null;
    expiresAt: Date;
  }>,
): SharedMemoryEffect {
  return {
    audience: row.audience as SharedMemoryEffect["audience"],
    purpose: row.purpose as SharedMemoryEffect["purpose"],
    scope: row.visibilityScope as SharedMemoryEffect["scope"],
    duration: row.duration as SharedMemoryEffect["duration"],
    expectedEffect: row.expectedEffect,
    reviewAt: row.reviewAt?.toISOString() ?? null,
    expiresAt: row.expiresAt.toISOString(),
  };
}

async function authorizeCase(
  database: Database,
  fixtureNamespace: string,
  actorUserId: string,
  caseId: string,
) {
  const [row] = await database
    .select({
      relationshipId: repairCases.relationshipId,
      caseStatus: repairCases.status,
      relationshipStatus: relationships.status,
      relationshipAccessEndedAt: relationshipParticipants.accessEndedAt,
    })
    .from(repairCases)
    .innerJoin(
      caseParticipants,
      and(
        eq(caseParticipants.caseId, repairCases.id),
        eq(caseParticipants.userId, actorUserId),
        eq(caseParticipants.fixtureNamespace, fixtureNamespace),
      ),
    )
    .innerJoin(
      relationships,
      and(
        eq(relationships.id, repairCases.relationshipId),
        eq(relationships.fixtureNamespace, fixtureNamespace),
      ),
    )
    .innerJoin(
      relationshipParticipants,
      and(
        eq(relationshipParticipants.relationshipId, repairCases.relationshipId),
        eq(relationshipParticipants.userId, actorUserId),
        eq(relationshipParticipants.fixtureNamespace, fixtureNamespace),
      ),
    )
    .where(
      and(
        eq(repairCases.id, caseId),
        eq(repairCases.fixtureNamespace, fixtureNamespace),
      ),
    )
    .limit(1);
  if (!row) throw new ApplicationError("not_found");
  if (row.caseStatus === "safety_hold") {
    throw new ApplicationError("safety_hold");
  }
  if (
    row.relationshipStatus !== "linked" ||
    row.relationshipAccessEndedAt !== null
  ) {
    throw new ApplicationError("relationship_unlinked");
  }
  return row;
}

async function readPrivate(
  database: Database,
  fixtureNamespace: string,
  actorUserId: string,
  caseId: string,
  allowActions: boolean,
  now: Date,
): Promise<SharedMemoryPrivateReadModel> {
  const [source] = await database
    .select({
      privateProposalId: privateLearningProposals.id,
      privateProposalVersion: privateLearningProposals.currentVersion,
      privateProposalStatus: privateLearningProposals.currentStatus,
      sourceOutcomeId: privateLearningProposals.sourceOutcomeId,
      sourceOutcomeVersion: privateLearningProposals.sourceOutcomeVersion,
      exactText: privateLearningProposalVersions.exactText,
      claimType: privateLearningProposalVersions.claimType,
      currentOutcomeVersion: privateOutcomes.currentVersion,
      currentOutcomeStatus: privateOutcomes.currentStatus,
    })
    .from(privateLearningProposals)
    .innerJoin(
      privateLearningProposalVersions,
      and(
        eq(
          privateLearningProposalVersions.proposalId,
          privateLearningProposals.id,
        ),
        eq(
          privateLearningProposalVersions.version,
          privateLearningProposals.currentVersion,
        ),
      ),
    )
    .innerJoin(
      privateOutcomes,
      and(
        eq(privateOutcomes.id, privateLearningProposals.sourceOutcomeId),
        eq(privateOutcomes.fixtureNamespace, fixtureNamespace),
      ),
    )
    .where(
      and(
        eq(privateLearningProposals.fixtureNamespace, fixtureNamespace),
        eq(privateLearningProposals.caseId, caseId),
        eq(privateLearningProposals.ownerUserId, actorUserId),
      ),
    )
    .limit(1);

  const eligibleSource =
    source &&
    ["draft", "approved"].includes(source.privateProposalStatus) &&
    source.currentOutcomeStatus === "submitted" &&
    source.currentOutcomeVersion === source.sourceOutcomeVersion
      ? source
      : null;
  const [proposal] = eligibleSource
    ? await database
        .select({
          id: sharedMemoryProposals.id,
          version: sharedMemoryProposals.currentVersion,
          status: sharedMemoryProposals.currentStatus,
          versionStatus: sharedMemoryProposalVersions.status,
          target: sharedMemoryProposals.target,
          originCaseId: sharedMemoryProposals.caseId,
          relationshipId: sharedMemoryProposals.relationshipId,
          sourceUserId: sharedMemoryProposals.sourceUserId,
          sourceOutcomeId: sharedMemoryProposals.sourceOutcomeId,
          itemId: sharedMemoryItems.id,
          itemStatus: sharedMemoryItems.currentStatus,
          itemTarget: sharedMemoryItems.target,
          itemCaseId: sharedMemoryItems.caseId,
          itemRelationshipId: sharedMemoryItems.relationshipId,
          itemSourceUserId: sharedMemoryItems.sourceUserId,
          itemSourceOutcomeId: sharedMemoryItems.sourceOutcomeId,
          itemSourceOutcomeVersion: sharedMemoryItems.sourceOutcomeVersion,
          itemProposalVersion: sharedMemoryItems.proposalVersion,
          itemVersionStatus: sharedMemoryItemVersions.status,
          itemVersionTarget: sharedMemoryItemVersions.target,
          itemVersionProposalId: sharedMemoryItemVersions.proposalId,
          itemVersionProposalVersion: sharedMemoryItemVersions.proposalVersion,
          correctionCount: correctionVersionCount,
          correctionCurrentCount: currentCorrectionVersionCount,
          sourceOutcomeVersion: sharedMemoryProposals.sourceOutcomeVersion,
          exactText: sharedMemoryProposalVersions.exactText,
          claimType: sharedMemoryProposalVersions.claimType,
          audience: sharedMemoryProposalVersions.audience,
          purpose: sharedMemoryProposalVersions.purpose,
          visibilityScope: sharedMemoryProposalVersions.visibilityScope,
          duration: sharedMemoryProposalVersions.duration,
          expectedEffect: sharedMemoryProposalVersions.expectedEffect,
          reviewAt: sharedMemoryProposalVersions.reviewAt,
          expiresAt: sharedMemoryProposalVersions.expiresAt,
          createdAt: sharedMemoryProposalVersions.createdAt,
        })
        .from(sharedMemoryProposals)
        .innerJoin(
          sharedMemoryProposalVersions,
          and(
            eq(
              sharedMemoryProposalVersions.proposalId,
              sharedMemoryProposals.id,
            ),
            eq(
              sharedMemoryProposalVersions.version,
              sharedMemoryProposals.currentVersion,
            ),
          ),
        )
        .leftJoin(
          sharedMemoryItems,
          and(
            eq(sharedMemoryItems.proposalId, sharedMemoryProposals.id),
            eq(sharedMemoryItems.fixtureNamespace, fixtureNamespace),
          ),
        )
        .leftJoin(
          sharedMemoryItemVersions,
          and(
            eq(sharedMemoryItemVersions.itemId, sharedMemoryItems.id),
            eq(
              sharedMemoryItemVersions.version,
              sharedMemoryItems.currentVersion,
            ),
            eq(sharedMemoryItemVersions.fixtureNamespace, fixtureNamespace),
          ),
        )
        .where(
          and(
            eq(sharedMemoryProposals.fixtureNamespace, fixtureNamespace),
            eq(sharedMemoryProposals.caseId, caseId),
            eq(sharedMemoryProposals.sourceUserId, actorUserId),
            eq(
              sharedMemoryProposals.sourcePrivateProposalId,
              eligibleSource.privateProposalId,
            ),
          ),
        )
        .limit(1)
    : [];

  const actions: Array<
    SharedMemoryPrivateReadModel["availableActions"][number]
  > = [];
  const block = proposal ? correctionBlock(proposal) : null;
  if (allowActions && eligibleSource && !proposal) {
    actions.push("create_proposal");
  }
  if (
    allowActions &&
    (proposal?.status === "draft" || proposal?.status === "correction_pending")
  ) {
    actions.push("edit_proposal");
    if (proposal.expiresAt.getTime() > now.getTime()) {
      if (!block) actions.push("approve_proposal");
      actions.push("reject_proposal");
    }
  }
  return {
    caseId,
    source: eligibleSource
      ? {
          privateProposalId: eligibleSource.privateProposalId,
          privateProposalVersion: eligibleSource.privateProposalVersion,
          sourceOutcomeVersion: eligibleSource.sourceOutcomeVersion,
          exactText: eligibleSource.exactText,
          claimType: eligibleSource.claimType,
        }
      : null,
    proposal: proposal
      ? {
          id: proposal.id,
          version: proposal.version,
          status: proposal.status,
          ...(block ? { correctionBlock: block } : {}),
          decisionExpired: proposal.expiresAt.getTime() <= now.getTime(),
          target: proposal.target,
          exactText: proposal.exactText,
          claimType: proposal.claimType,
          effect: effectFrom(proposal),
          sourceOutcomeVersion: proposal.sourceOutcomeVersion,
          createdAt: proposal.createdAt.toISOString(),
        }
      : null,
    availableActions: actions,
    privacyBoundary:
      "This draft and its private source stay visible only to you until you approve the exact shared effect.",
  };
}

async function readShared(
  database: Database,
  fixtureNamespace: string,
  actorUserId: string,
  caseId: string,
  now: Date,
  decisionTokenConfig?: Readonly<{ secret: string; environment: string }>,
) {
  const authority = await authorizeCase(
    database,
    fixtureNamespace,
    actorUserId,
    caseId,
  );
  const proposalRows = await database
    .select({
      id: sharedMemoryProposals.id,
      originCaseId: sharedMemoryProposals.caseId,
      proposalCreatedAt: sharedMemoryProposals.createdAt,
      version: sharedMemoryProposals.currentVersion,
      status: sharedMemoryProposals.currentStatus,
      versionStatus: sharedMemoryProposalVersions.status,
      target: sharedMemoryProposals.target,
      sourceUserId: sharedMemoryProposals.sourceUserId,
      relationshipId: sharedMemoryProposals.relationshipId,
      sourceOutcomeId: sharedMemoryProposals.sourceOutcomeId,
      sourceOutcomeVersion: sharedMemoryProposals.sourceOutcomeVersion,
      sourceDisplayName: users.displayName,
      exactText: sharedMemoryProposalVersions.exactText,
      claimType: sharedMemoryProposalVersions.claimType,
      audience: sharedMemoryProposalVersions.audience,
      purpose: sharedMemoryProposalVersions.purpose,
      visibilityScope: sharedMemoryProposalVersions.visibilityScope,
      duration: sharedMemoryProposalVersions.duration,
      expectedEffect: sharedMemoryProposalVersions.expectedEffect,
      reviewAt: sharedMemoryProposalVersions.reviewAt,
      expiresAt: sharedMemoryProposalVersions.expiresAt,
      actorDecision: sharedMemoryProposalDecisions.decision,
      activeItemId: sharedMemoryItems.id,
      activeItemVersion: sharedMemoryItems.currentVersion,
      activeItemStatus: sharedMemoryItems.currentStatus,
      itemId: sharedMemoryItems.id,
      itemStatus: sharedMemoryItems.currentStatus,
      itemTarget: sharedMemoryItems.target,
      itemCaseId: sharedMemoryItems.caseId,
      itemRelationshipId: sharedMemoryItems.relationshipId,
      itemSourceUserId: sharedMemoryItems.sourceUserId,
      itemSourceOutcomeId: sharedMemoryItems.sourceOutcomeId,
      itemSourceOutcomeVersion: sharedMemoryItems.sourceOutcomeVersion,
      itemProposalVersion: sharedMemoryItems.proposalVersion,
      itemVersionStatus: sharedMemoryItemVersions.status,
      itemVersionTarget: sharedMemoryItemVersions.target,
      itemVersionProposalId: sharedMemoryItemVersions.proposalId,
      itemVersionProposalVersion: sharedMemoryItemVersions.proposalVersion,
      correctionCount: correctionVersionCount,
      correctionCurrentCount: currentCorrectionVersionCount,
    })
    .from(sharedMemoryProposals)
    .innerJoin(
      sharedMemoryProposalVersions,
      and(
        eq(sharedMemoryProposalVersions.proposalId, sharedMemoryProposals.id),
        eq(
          sharedMemoryProposalVersions.version,
          sharedMemoryProposals.currentVersion,
        ),
      ),
    )
    .leftJoin(
      sharedMemoryProposalDecisions,
      and(
        eq(sharedMemoryProposalDecisions.proposalId, sharedMemoryProposals.id),
        eq(
          sharedMemoryProposalDecisions.proposalVersion,
          sharedMemoryProposals.currentVersion,
        ),
        eq(sharedMemoryProposalDecisions.actorUserId, actorUserId),
        eq(sharedMemoryProposalDecisions.fixtureNamespace, fixtureNamespace),
      ),
    )
    .leftJoin(
      sharedMemoryItems,
      and(
        eq(sharedMemoryItems.proposalId, sharedMemoryProposals.id),
        eq(sharedMemoryItems.fixtureNamespace, fixtureNamespace),
      ),
    )
    .leftJoin(
      sharedMemoryItemVersions,
      and(
        eq(sharedMemoryItemVersions.itemId, sharedMemoryItems.id),
        eq(sharedMemoryItemVersions.version, sharedMemoryItems.currentVersion),
        eq(sharedMemoryItemVersions.fixtureNamespace, fixtureNamespace),
      ),
    )
    .innerJoin(
      users,
      and(
        eq(users.id, sharedMemoryProposals.sourceUserId),
        eq(users.fixtureNamespace, fixtureNamespace),
      ),
    )
    .where(
      and(
        eq(sharedMemoryProposals.fixtureNamespace, fixtureNamespace),
        eq(sharedMemoryProposals.relationshipId, authority.relationshipId),
        or(
          eq(sharedMemoryProposals.currentStatus, "awaiting_partner"),
          and(
            eq(sharedMemoryProposals.currentStatus, "correction_pending"),
            eq(sharedMemoryProposals.sourceUserId, actorUserId),
          ),
          and(
            eq(sharedMemoryProposals.currentStatus, "active"),
            eq(sharedMemoryProposals.target, "case_limited_perspective"),
          ),
        ),
        or(
          ne(sharedMemoryProposals.target, "case_limited_perspective"),
          eq(sharedMemoryProposals.caseId, caseId),
        ),
      ),
    )
    .orderBy(
      asc(sharedMemoryProposals.createdAt),
      asc(sharedMemoryProposals.id),
    );

  // The current pending item version keeps the operation that began this
  // correction cycle even if the source subsequently edits privately. Its
  // proposalVersion still points at the earlier approved item, so the shared
  // operation ID (and receipt), rather than that pointer, identifies the
  // initiator's exact submitted wording.
  const submittedRows = await database
    .select({
      id: sharedMemoryProposals.id,
      originCaseId: sharedMemoryProposals.caseId,
      proposalCreatedAt: sharedMemoryProposals.createdAt,
      version: sharedMemoryProposalVersions.version,
      currentProposalVersion: sharedMemoryProposals.currentVersion,
      currentIsCorrection: sql<boolean>`exists (select 1 from shared_memory_proposal_versions current_version
        where current_version.fixture_namespace = ${sharedMemoryProposals.fixtureNamespace}
          and current_version.proposal_id = ${sharedMemoryProposals.id}
          and current_version.version = ${sharedMemoryProposals.currentVersion}
          and current_version.status = 'correction_pending')`,
      status: sharedMemoryProposals.currentStatus,
      target: sharedMemoryProposals.target,
      submittedStatus: sharedMemoryProposalVersions.status,
      submittedTarget: sharedMemoryProposalVersions.target,
      submittedItemProposalVersion: sharedMemoryItems.proposalVersion,
      sourceUserId: sharedMemoryProposals.sourceUserId,
      sourceDisplayName: users.displayName,
      authorUserId: sharedMemoryProposalVersions.createdByUserId,
      exactText: sharedMemoryProposalVersions.exactText,
      claimType: sharedMemoryProposalVersions.claimType,
      audience: sharedMemoryProposalVersions.audience,
      purpose: sharedMemoryProposalVersions.purpose,
      visibilityScope: sharedMemoryProposalVersions.visibilityScope,
      duration: sharedMemoryProposalVersions.duration,
      expectedEffect: sharedMemoryProposalVersions.expectedEffect,
      reviewAt: sharedMemoryProposalVersions.reviewAt,
      expiresAt: sharedMemoryProposalVersions.expiresAt,
      activeItemId: sharedMemoryItems.id,
      activeItemVersion: sharedMemoryItems.currentVersion,
      activeItemStatus: sharedMemoryItems.currentStatus,
    })
    .from(sharedMemoryProposals)
    .innerJoin(
      sharedMemoryItems,
      and(
        eq(sharedMemoryItems.proposalId, sharedMemoryProposals.id),
        eq(sharedMemoryItems.fixtureNamespace, fixtureNamespace),
        eq(sharedMemoryItems.relationshipId, authority.relationshipId),
        eq(sharedMemoryItems.currentStatus, "correction_pending"),
        eq(sharedMemoryItems.target, sharedMemoryProposals.target),
        eq(sharedMemoryItems.caseId, sharedMemoryProposals.caseId),
        eq(sharedMemoryItems.sourceUserId, sharedMemoryProposals.sourceUserId),
        eq(
          sharedMemoryItems.sourceOutcomeId,
          sharedMemoryProposals.sourceOutcomeId,
        ),
        eq(
          sharedMemoryItems.sourceOutcomeVersion,
          sharedMemoryProposals.sourceOutcomeVersion,
        ),
      ),
    )
    .innerJoin(
      sharedMemoryItemVersions,
      and(
        eq(sharedMemoryItemVersions.itemId, sharedMemoryItems.id),
        eq(sharedMemoryItemVersions.version, sharedMemoryItems.currentVersion),
        eq(sharedMemoryItemVersions.fixtureNamespace, fixtureNamespace),
        eq(sharedMemoryItemVersions.proposalId, sharedMemoryProposals.id),
        eq(
          sharedMemoryItemVersions.proposalVersion,
          sharedMemoryItems.proposalVersion,
        ),
        eq(sharedMemoryItemVersions.status, "correction_pending"),
        eq(sharedMemoryItemVersions.target, sharedMemoryProposals.target),
      ),
    )
    .innerJoin(
      operationReceipts,
      and(
        eq(operationReceipts.id, sharedMemoryItemVersions.operationId),
        eq(operationReceipts.fixtureNamespace, fixtureNamespace),
        eq(operationReceipts.actorUserId, actorUserId),
        eq(operationReceipts.commandType, "shared_memory.correct_item"),
        eq(operationReceipts.targetId, sharedMemoryItems.id),
        eq(
          operationReceipts.resultingVersion,
          sharedMemoryItems.currentVersion,
        ),
      ),
    )
    .innerJoin(
      sharedMemoryProposalVersions,
      and(
        eq(sharedMemoryProposalVersions.proposalId, sharedMemoryProposals.id),
        eq(sharedMemoryProposalVersions.fixtureNamespace, fixtureNamespace),
        eq(sharedMemoryProposalVersions.operationId, operationReceipts.id),
      ),
    )
    .innerJoin(
      users,
      and(
        eq(users.id, sharedMemoryProposals.sourceUserId),
        eq(users.fixtureNamespace, fixtureNamespace),
      ),
    )
    .where(
      and(
        eq(sharedMemoryProposals.fixtureNamespace, fixtureNamespace),
        eq(sharedMemoryProposals.relationshipId, authority.relationshipId),
        eq(sharedMemoryProposals.currentStatus, "correction_pending"),
        ne(sharedMemoryProposals.sourceUserId, actorUserId),
        or(
          ne(sharedMemoryProposals.target, "case_limited_perspective"),
          eq(sharedMemoryProposals.caseId, caseId),
        ),
      ),
    );
  const submittedCounts = new Map<string, number>();
  for (const row of submittedRows) {
    submittedCounts.set(row.id, (submittedCounts.get(row.id) ?? 0) + 1);
  }
  const ownSubmissions = submittedRows
    .filter(
      (row) =>
        submittedCounts.get(row.id) === 1 &&
        row.currentIsCorrection &&
        row.authorUserId === actorUserId &&
        row.submittedStatus === "correction_pending" &&
        row.submittedTarget === row.target &&
        row.version > row.submittedItemProposalVersion &&
        row.version <= row.currentProposalVersion,
    )
    .map((row) => ({
      ...row,
      actorDecision: null,
      ownSubmission: true,
      correctionBlock: null,
    }));
  const visibleProposalRows = [
    ...proposalRows.map((row) => ({
      ...row,
      ownSubmission: false,
      correctionBlock: correctionBlock(row),
    })),
    ...ownSubmissions,
  ].sort(
    (left, right) =>
      left.proposalCreatedAt.getTime() - right.proposalCreatedAt.getTime() ||
      left.id.localeCompare(right.id),
  );

  const proposals: SharedMemoryPublicProposalReadModel[] = visibleProposalRows
    .filter(
      (proposal) =>
        !proposal.correctionBlock &&
        (proposal.status !== "active" ||
          (proposal.sourceUserId !== actorUserId &&
            proposal.actorDecision === null &&
            proposal.activeItemStatus === "active")),
    )
    .map((proposal) => {
      const isSource = proposal.sourceUserId === actorUserId;
      const actions: Array<
        SharedMemoryPublicProposalReadModel["availableActions"][number]
      > = [];
      if (
        authority.caseStatus !== "closed" &&
        !isSource &&
        proposal.expiresAt.getTime() > now.getTime() &&
        (proposal.status === "awaiting_partner" ||
          (proposal.status === "active" &&
            proposal.target === "case_limited_perspective"))
      ) {
        if (proposal.target === "case_limited_perspective") {
          actions.push("acknowledge", "dispute");
        } else if (proposal.target === "durable_shared_perspective") {
          actions.push("acknowledge", "dispute_and_store", "decline");
        } else {
          actions.push("accept", "decline");
        }
      }
      if (
        actions.length > 0 &&
        (!decisionTokenConfig ||
          decisionTokenConfig.secret.length < 32 ||
          !decisionTokenConfig.environment)
      ) {
        throw new ApplicationError("internal_failure");
      }
      return {
        id: proposal.id,
        ...(proposal.ownSubmission
          ? { projection: "own_submitted_correction" as const }
          : {}),
        ...(actions.length > 0 && decisionTokenConfig
          ? {
              decisionToken: createSharedMemoryDecisionToken(
                decisionTokenConfig.secret,
                {
                  environment: decisionTokenConfig.environment,
                  fixtureNamespace,
                  relationshipId: authority.relationshipId,
                  originCaseId: proposal.originCaseId,
                  caseId,
                  proposalId: proposal.id,
                  actorId: actorUserId,
                  version: proposal.version,
                  status: proposal.status,
                  target: proposal.target,
                },
              ),
            }
          : {}),
        status:
          proposal.status as SharedMemoryPublicProposalReadModel["status"],
        decisionExpired: proposal.expiresAt.getTime() <= now.getTime(),
        target: proposal.target,
        sourceUserId: proposal.sourceUserId,
        sourceDisplayName: proposal.sourceDisplayName,
        exactText: proposal.exactText,
        claimType: proposal.claimType,
        effect: effectFrom(proposal),
        requiredDecision:
          proposal.target === "case_limited_perspective" ||
          proposal.target === "durable_shared_perspective"
            ? "acknowledge_or_dispute"
            : "accept_or_decline",
        activeItem:
          proposal.activeItemId && proposal.activeItemVersion
            ? {
                id: proposal.activeItemId,
                version: proposal.activeItemVersion,
              }
            : null,
        availableActions: actions,
      };
    });

  const itemRows = await database
    .select({
      id: sharedMemoryItems.id,
      version: sharedMemoryItems.currentVersion,
      status: sharedMemoryItems.currentStatus,
      target: sharedMemoryItems.target,
      sourceUserId: sharedMemoryItems.sourceUserId,
      sourceDisplayName: users.displayName,
      authority: sharedMemoryItemVersions.authority,
      acknowledgment: sharedMemoryItemVersions.acknowledgment,
      exactText: sharedMemoryItemVersions.exactText,
      claimType: sharedMemoryItemVersions.claimType,
      audience: sharedMemoryItemVersions.audience,
      purpose: sharedMemoryItemVersions.purpose,
      visibilityScope: sharedMemoryItemVersions.visibilityScope,
      duration: sharedMemoryItemVersions.duration,
      expectedEffect: sharedMemoryItemVersions.expectedEffect,
      reviewAt: sharedMemoryItemVersions.reviewAt,
      expiresAt: sharedMemoryItemVersions.expiresAt,
      updatedAt: sharedMemoryItems.updatedAt,
    })
    .from(sharedMemoryItems)
    .innerJoin(
      sharedMemoryItemVersions,
      and(
        eq(sharedMemoryItemVersions.itemId, sharedMemoryItems.id),
        eq(sharedMemoryItemVersions.version, sharedMemoryItems.currentVersion),
      ),
    )
    .innerJoin(
      users,
      and(
        eq(users.id, sharedMemoryItems.sourceUserId),
        eq(users.fixtureNamespace, fixtureNamespace),
      ),
    )
    .where(
      and(
        eq(sharedMemoryItems.fixtureNamespace, fixtureNamespace),
        eq(sharedMemoryItems.relationshipId, authority.relationshipId),
        or(
          ne(sharedMemoryItems.target, "case_limited_perspective"),
          eq(sharedMemoryItems.caseId, caseId),
        ),
      ),
    )
    .orderBy(asc(sharedMemoryItems.createdAt), asc(sharedMemoryItems.id));

  const items: SharedMemoryItemReadModel[] = itemRows.map((item) => {
    const expired =
      item.expiresAt.getTime() <= now.getTime() ||
      (item.target === "case_limited_perspective" &&
        authority.caseStatus !== "room_active");
    const status =
      expired && item.status !== "withdrawn" && item.status !== "invalidated"
        ? "expired"
        : item.status;
    const actions: Array<
      SharedMemoryItemReadModel["availableActions"][number]
    > = [];
    if (
      item.expiresAt.getTime() > now.getTime() &&
      (item.status === "active" || item.status === "correction_pending")
    ) {
      if (item.status === "active") {
        if (
          item.claimType !== "source_perspective" ||
          item.sourceUserId === actorUserId
        ) {
          actions.push("correct");
        }
      }
      actions.push("withdraw");
    }
    return {
      id: item.id,
      version: item.version,
      status,
      target: item.target,
      authority: item.authority,
      sourceUserId: item.sourceUserId,
      sourceDisplayName: item.sourceDisplayName,
      exactText: item.exactText,
      claimType: item.claimType,
      effect: effectFrom(item),
      acknowledgment: item.acknowledgment,
      availableActions: actions,
      updatedAt: item.updatedAt.toISOString(),
    };
  });
  return {
    caseId,
    relationshipId: authority.relationshipId,
    proposals,
    items,
    boundary:
      "Only source-approved shared wording and corrections you authored or can review appear here. Private outcomes, other private drafts, and hidden decision timing remain unavailable.",
  } as const;
}

export async function readSharedMemoryForActorUsing(
  database: Database,
  fixtureNamespace: string,
  actorUserId: string,
  caseId: string,
  now = new Date(),
  decisionTokenConfig?: Readonly<{ secret: string; environment: string }>,
): Promise<SharedMemoryActorReadModel> {
  const authority = await authorizeCase(
    database,
    fixtureNamespace,
    actorUserId,
    caseId,
  );
  return {
    private: await readPrivate(
      database,
      fixtureNamespace,
      actorUserId,
      caseId,
      authority.caseStatus !== "closed",
      now,
    ),
    shared: await readShared(
      database,
      fixtureNamespace,
      actorUserId,
      caseId,
      now,
      decisionTokenConfig,
    ),
  };
}
