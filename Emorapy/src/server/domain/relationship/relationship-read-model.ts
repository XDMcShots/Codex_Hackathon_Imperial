import { and, eq, inArray, isNull, or, sql } from "drizzle-orm";

import {
  relationshipParticipants,
  relationshipProposalDecisions,
  relationshipProposals,
  relationshipProposalVersions,
  relationships,
  users,
} from "@/server/data/schema";
import type {
  RelationshipDatabase,
  RelationshipProposalReadModel,
  RelationshipServiceRuntime,
} from "@/server/domain/relationship/relationship-contracts";
import { ApplicationError } from "@/shared/contracts/application-error";

export async function expireProposalIfNeeded(
  runtime: RelationshipServiceRuntime,
  proposalId: string,
  currentTime: Date,
) {
  await runtime.database
    .update(relationshipProposals)
    .set({ status: "expired", updatedAt: currentTime })
    .where(
      and(
        eq(relationshipProposals.id, proposalId),
        eq(relationshipProposals.fixtureNamespace, runtime.fixtureNamespace),
        sql`${relationshipProposals.status} in ('proposed', 'accepted_by_one')`,
        sql`exists (
          select 1
          from relationship_proposal_versions current_version
          where current_version.proposal_id = ${relationshipProposals.id}
            and current_version.version = ${relationshipProposals.currentVersion}
            and current_version.expires_at <= ${currentTime}
        )`,
      ),
    );
}

export async function readProposalUsing(
  runtime: RelationshipServiceRuntime,
  database: RelationshipDatabase,
  actorUserId: string,
  proposalId: string,
): Promise<RelationshipProposalReadModel> {
  const [proposal] = await database
    .select({
      id: relationshipProposals.id,
      version: relationshipProposals.currentVersion,
      status: relationshipProposals.status,
      initiatorUserId: relationshipProposals.initiatorUserId,
      inviteeUserId: relationshipProposals.inviteeUserId,
      neutralLabel: relationshipProposalVersions.neutralLabel,
      expiresAt: relationshipProposalVersions.expiresAt,
    })
    .from(relationshipProposals)
    .innerJoin(
      relationshipProposalVersions,
      and(
        eq(relationshipProposalVersions.proposalId, relationshipProposals.id),
        eq(
          relationshipProposalVersions.version,
          relationshipProposals.currentVersion,
        ),
      ),
    )
    .where(
      and(
        eq(relationshipProposals.id, proposalId),
        eq(relationshipProposals.fixtureNamespace, runtime.fixtureNamespace),
        or(
          eq(relationshipProposals.initiatorUserId, actorUserId),
          eq(relationshipProposals.inviteeUserId, actorUserId),
        ),
      ),
    )
    .limit(1);

  if (!proposal) {
    throw new ApplicationError("not_found");
  }

  const principals = await database
    .select({
      id: users.id,
      displayName: users.displayName,
      avatarKey: users.avatarKey,
    })
    .from(users)
    .where(
      and(
        eq(users.fixtureNamespace, runtime.fixtureNamespace),
        inArray(users.id, [proposal.initiatorUserId, proposal.inviteeUserId]),
      ),
    );
  const principalById = new Map(
    principals.map((principal) => [principal.id, principal]),
  );
  const initiator = principalById.get(proposal.initiatorUserId);
  const invitee = principalById.get(proposal.inviteeUserId);

  if (!initiator || !invitee) {
    throw new ApplicationError("internal_failure");
  }

  const decisions = await database
    .select({
      userId: relationshipProposalDecisions.userId,
      decision: relationshipProposalDecisions.decision,
    })
    .from(relationshipProposalDecisions)
    .where(
      and(
        eq(relationshipProposalDecisions.proposalId, proposal.id),
        eq(relationshipProposalDecisions.proposalVersion, proposal.version),
      ),
    );
  const currentActorDecision =
    decisions.find((decision) => decision.userId === actorUserId)?.decision ??
    null;
  const acceptanceCount = decisions.filter(
    (decision) => decision.decision === "accept",
  ).length;
  const [relationship] = await database
    .select({ id: relationships.id })
    .from(relationships)
    .innerJoin(
      relationshipParticipants,
      eq(relationshipParticipants.relationshipId, relationships.id),
    )
    .where(
      and(
        eq(relationships.establishedByProposalId, proposal.id),
        eq(relationships.fixtureNamespace, runtime.fixtureNamespace),
        eq(relationshipParticipants.userId, actorUserId),
        isNull(relationshipParticipants.accessEndedAt),
      ),
    )
    .limit(1);
  const availableActions: Array<
    "accept" | "decline" | "edit" | "open_relationship"
  > = [];

  if (
    (proposal.status === "proposed" || proposal.status === "accepted_by_one") &&
    currentActorDecision === null
  ) {
    availableActions.push("accept", "decline");
  }

  if (
    proposal.initiatorUserId === actorUserId &&
    (proposal.status === "proposed" || proposal.status === "accepted_by_one")
  ) {
    availableActions.push("edit");
  }

  if (relationship) {
    availableActions.push("open_relationship");
  }

  return {
    id: proposal.id,
    version: proposal.version,
    status: proposal.status,
    neutralLabel: proposal.neutralLabel,
    expiresAt: proposal.expiresAt.toISOString(),
    initiator,
    invitee,
    currentActorDecision,
    acceptanceCount,
    relationshipId: relationship?.id ?? null,
    availableActions,
  };
}
