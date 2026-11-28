import { and, eq, isNull, sql } from "drizzle-orm";

import type { EmorapyDatabase } from "@/server/data/database";
import {
  caseInvitations,
  relationshipParticipants,
  relationships,
  repairCases,
} from "@/server/data/schema";
import { ApplicationError } from "@/shared/contracts/application-error";

export type RelationshipAuthorityTransaction = Parameters<
  Parameters<EmorapyDatabase["transaction"]>[0]
>[0];

export async function lockRelationshipAuthorityUsing(
  transaction: RelationshipAuthorityTransaction,
  fixtureNamespace: string,
  relationshipId: string,
) {
  await transaction.execute(sql`
    select id
    from relationships
    where id = ${relationshipId}
      and fixture_namespace = ${fixtureNamespace}
    for update
  `);
}

export async function lockRelationshipAuthorityForCaseUsing(
  transaction: RelationshipAuthorityTransaction,
  fixtureNamespace: string,
  caseId: string,
) {
  const [repairCase] = await transaction
    .select({ relationshipId: repairCases.relationshipId })
    .from(repairCases)
    .where(
      and(
        eq(repairCases.id, caseId),
        eq(repairCases.fixtureNamespace, fixtureNamespace),
      ),
    )
    .limit(1);
  if (!repairCase) throw new ApplicationError("not_found");
  await lockRelationshipAuthorityUsing(
    transaction,
    fixtureNamespace,
    repairCase.relationshipId,
  );
  return repairCase.relationshipId;
}

export async function lockRelationshipAuthorityForInvitationUsing(
  transaction: RelationshipAuthorityTransaction,
  fixtureNamespace: string,
  invitationId: string,
) {
  const [invitation] = await transaction
    .select({ relationshipId: repairCases.relationshipId })
    .from(caseInvitations)
    .innerJoin(
      repairCases,
      and(
        eq(repairCases.id, caseInvitations.caseId),
        eq(repairCases.fixtureNamespace, fixtureNamespace),
      ),
    )
    .where(
      and(
        eq(caseInvitations.id, invitationId),
        eq(caseInvitations.fixtureNamespace, fixtureNamespace),
      ),
    )
    .limit(1);
  if (!invitation) throw new ApplicationError("not_found");
  await lockRelationshipAuthorityUsing(
    transaction,
    fixtureNamespace,
    invitation.relationshipId,
  );
  return invitation.relationshipId;
}

export async function lockLinkedRelationshipForCaseCreationUsing(
  transaction: RelationshipAuthorityTransaction,
  fixtureNamespace: string,
  actorUserId: string,
) {
  const [candidate] = await transaction
    .select({ relationshipId: relationshipParticipants.relationshipId })
    .from(relationshipParticipants)
    .innerJoin(
      relationships,
      and(
        eq(relationships.id, relationshipParticipants.relationshipId),
        eq(relationships.fixtureNamespace, fixtureNamespace),
        eq(relationships.status, "linked"),
      ),
    )
    .where(
      and(
        eq(relationshipParticipants.fixtureNamespace, fixtureNamespace),
        eq(relationshipParticipants.userId, actorUserId),
        isNull(relationshipParticipants.accessEndedAt),
      ),
    )
    .limit(1);
  if (!candidate) throw new ApplicationError("forbidden");

  await lockRelationshipAuthorityUsing(
    transaction,
    fixtureNamespace,
    candidate.relationshipId,
  );

  const [current] = await transaction
    .select({ relationshipId: relationshipParticipants.relationshipId })
    .from(relationshipParticipants)
    .innerJoin(
      relationships,
      and(
        eq(relationships.id, relationshipParticipants.relationshipId),
        eq(relationships.fixtureNamespace, fixtureNamespace),
        eq(relationships.status, "linked"),
      ),
    )
    .where(
      and(
        eq(relationshipParticipants.relationshipId, candidate.relationshipId),
        eq(relationshipParticipants.fixtureNamespace, fixtureNamespace),
        eq(relationshipParticipants.userId, actorUserId),
        isNull(relationshipParticipants.accessEndedAt),
      ),
    )
    .limit(1);
  if (!current) throw new ApplicationError("forbidden");
  return current.relationshipId;
}
