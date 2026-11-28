import { and, desc, eq, inArray, sql } from "drizzle-orm";

import {
  caseParticipants,
  repairCases,
  relationshipParticipants,
  relationshipResumeProposalDecisions,
  relationshipResumeProposals,
  relationshipResumeProposalVersions,
  relationships,
  users,
} from "@/server/data/schema";
import type {
  RelationshipDatabase,
  RelationshipServiceRuntime,
} from "@/server/domain/relationship/relationship-contracts";
import { ApplicationError } from "@/shared/contracts/application-error";
import type { RelationshipLifecycleReadModel } from "@/shared/contracts/relationship";

export async function expireCurrentResumeProposalUsing(
  runtime: RelationshipServiceRuntime,
  relationshipId: string,
  currentTime: Date,
) {
  await runtime.database
    .update(relationshipResumeProposals)
    .set({
      status: "expired",
      resolvedAt: currentTime,
      updatedAt: currentTime,
    })
    .where(
      and(
        eq(relationshipResumeProposals.relationshipId, relationshipId),
        eq(
          relationshipResumeProposals.fixtureNamespace,
          runtime.fixtureNamespace,
        ),
        sql`${relationshipResumeProposals.status} in ('proposed', 'accepted_by_one')`,
        sql`exists (
          select 1
          from relationship_resume_proposal_versions current_version
          where current_version.proposal_id = ${relationshipResumeProposals.id}
            and current_version.version = ${relationshipResumeProposals.currentVersion}
            and current_version.expires_at <= ${currentTime}
        )`,
      ),
    );
}

export async function readRelationshipLifecycleForCaseUsing(
  runtime: RelationshipServiceRuntime,
  actorUserId: string,
  caseId: string,
) {
  const [repairCase] = await runtime.database
    .select({ relationshipId: repairCases.relationshipId })
    .from(repairCases)
    .innerJoin(
      caseParticipants,
      and(
        eq(caseParticipants.caseId, repairCases.id),
        eq(caseParticipants.userId, actorUserId),
        eq(caseParticipants.fixtureNamespace, runtime.fixtureNamespace),
      ),
    )
    .where(
      and(
        eq(repairCases.id, caseId),
        eq(repairCases.fixtureNamespace, runtime.fixtureNamespace),
      ),
    )
    .limit(1);
  if (!repairCase) throw new ApplicationError("not_found");
  await expireCurrentResumeProposalUsing(
    runtime,
    repairCase.relationshipId,
    runtime.now(),
  );
  return readRelationshipLifecycleUsing(
    runtime,
    runtime.database,
    actorUserId,
    repairCase.relationshipId,
  );
}

export async function readRelationshipLifecycleUsing(
  runtime: RelationshipServiceRuntime,
  database: RelationshipDatabase,
  actorUserId: string,
  relationshipId: string,
): Promise<RelationshipLifecycleReadModel> {
  const [relationship] = await database
    .select({
      id: relationships.id,
      status: relationships.status,
      version: relationships.version,
      pausedAt: relationships.pausedAt,
      unlinkedAt: relationships.unlinkedAt,
      actorAccessEndedAt: relationshipParticipants.accessEndedAt,
    })
    .from(relationships)
    .innerJoin(
      relationshipParticipants,
      and(
        eq(relationshipParticipants.relationshipId, relationships.id),
        eq(relationshipParticipants.userId, actorUserId),
        eq(relationshipParticipants.fixtureNamespace, runtime.fixtureNamespace),
      ),
    )
    .where(
      and(
        eq(relationships.id, relationshipId),
        eq(relationships.fixtureNamespace, runtime.fixtureNamespace),
      ),
    )
    .limit(1);

  if (!relationship) {
    throw new ApplicationError("not_found");
  }

  const participants = await database
    .select({
      id: users.id,
      displayName: users.displayName,
      avatarKey: users.avatarKey,
    })
    .from(relationshipParticipants)
    .innerJoin(
      users,
      and(
        eq(users.id, relationshipParticipants.userId),
        eq(users.fixtureNamespace, runtime.fixtureNamespace),
      ),
    )
    .where(
      and(
        eq(relationshipParticipants.relationshipId, relationshipId),
        eq(relationshipParticipants.fixtureNamespace, runtime.fixtureNamespace),
      ),
    );
  const otherParticipant = participants.find(
    (participant) => participant.id !== actorUserId,
  );
  if (participants.length !== 2 || !otherParticipant) {
    throw new ApplicationError("internal_failure");
  }

  const [proposal] = await database
    .select({
      id: relationshipResumeProposals.id,
      version: relationshipResumeProposals.currentVersion,
      status: relationshipResumeProposals.status,
      relationshipVersion:
        relationshipResumeProposalVersions.relationshipVersion,
      effectCopy: relationshipResumeProposalVersions.effectCopy,
      expiresAt: relationshipResumeProposalVersions.expiresAt,
      createdByUserId: relationshipResumeProposals.createdByUserId,
    })
    .from(relationshipResumeProposals)
    .innerJoin(
      relationshipResumeProposalVersions,
      and(
        eq(
          relationshipResumeProposalVersions.proposalId,
          relationshipResumeProposals.id,
        ),
        eq(
          relationshipResumeProposalVersions.version,
          relationshipResumeProposals.currentVersion,
        ),
      ),
    )
    .where(
      and(
        eq(relationshipResumeProposals.relationshipId, relationshipId),
        eq(
          relationshipResumeProposals.fixtureNamespace,
          runtime.fixtureNamespace,
        ),
        inArray(relationshipResumeProposals.status, [
          "proposed",
          "accepted_by_one",
        ]),
      ),
    )
    .orderBy(desc(relationshipResumeProposals.updatedAt))
    .limit(1);

  let resumeProposal: RelationshipLifecycleReadModel["resumeProposal"] = null;
  if (proposal) {
    const decisions = await database
      .select({
        userId: relationshipResumeProposalDecisions.userId,
        decision: relationshipResumeProposalDecisions.decision,
      })
      .from(relationshipResumeProposalDecisions)
      .where(
        and(
          eq(relationshipResumeProposalDecisions.proposalId, proposal.id),
          eq(
            relationshipResumeProposalDecisions.proposalVersion,
            proposal.version,
          ),
          eq(
            relationshipResumeProposalDecisions.fixtureNamespace,
            runtime.fixtureNamespace,
          ),
        ),
      );
    resumeProposal = {
      id: proposal.id,
      version: proposal.version,
      relationshipVersion: proposal.relationshipVersion,
      status: proposal.status,
      effectCopy: proposal.effectCopy,
      expiresAt: proposal.expiresAt.toISOString(),
      currentActorDecision:
        decisions.find((decision) => decision.userId === actorUserId)
          ?.decision ?? null,
      acceptanceCount: decisions.filter(
        (decision) => decision.decision === "accept",
      ).length,
    };
  }

  const availableActions: RelationshipLifecycleReadModel["availableActions"][number][] =
    [];
  if (
    relationship.actorAccessEndedAt === null &&
    relationship.status === "linked"
  ) {
    availableActions.push("pause", "unlink");
  }
  if (
    relationship.actorAccessEndedAt === null &&
    relationship.status === "paused"
  ) {
    if (!proposal) {
      availableActions.push("create_resume_proposal");
    } else if (resumeProposal?.currentActorDecision === null) {
      availableActions.push("accept_resume", "decline_resume");
    }
    if (proposal?.createdByUserId === actorUserId) {
      availableActions.push("withdraw_resume");
    }
    availableActions.push("unlink");
  }

  return {
    id: relationship.id,
    version: relationship.version,
    status: relationship.status,
    otherParticipant,
    pausedAt: relationship.pausedAt?.toISOString() ?? null,
    unlinkedAt: relationship.unlinkedAt?.toISOString() ?? null,
    resumeProposal,
    availableActions,
  };
}
