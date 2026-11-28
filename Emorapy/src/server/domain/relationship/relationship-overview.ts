import { and, desc, eq, inArray, isNull, or } from "drizzle-orm";

import {
  relationshipParticipants,
  relationshipProposals,
  relationships,
  users,
} from "@/server/data/schema";
import { pairedFictionalFixtureKey } from "@/server/data/fixtures/fictional-principals";
import {
  expireCurrentResumeProposalUsing,
  readRelationshipLifecycleUsing,
} from "@/server/domain/relationship/relationship-lifecycle-read-model";
import { getRelationshipRuntime } from "@/server/domain/relationship/relationship-runtime";
import type { RelationshipOverview } from "@/shared/contracts/relationship";

export type {
  RelationshipCandidate,
  RelationshipOverview,
} from "@/shared/contracts/relationship";

export async function findRelationshipCandidateByCode(
  actorUserId: string,
  connectionCode: string,
) {
  const runtime = getRelationshipRuntime();
  const normalizedCode = connectionCode.trim().toUpperCase();
  if (!/^[A-HJ-NP-Z2-9]{12}$/.test(normalizedCode)) return null;

  const [actor] = await runtime.database
    .select({ authProvider: users.authProvider })
    .from(users)
    .where(
      and(
        eq(users.id, actorUserId),
        eq(users.fixtureNamespace, runtime.fixtureNamespace),
        eq(users.status, "active"),
      ),
    )
    .limit(1);
  if (actor?.authProvider !== "clerk") return null;

  const [candidate] = await runtime.database
    .select({
      id: users.id,
      displayName: users.displayName,
      avatarKey: users.avatarKey,
    })
    .from(users)
    .where(
      and(
        eq(users.fixtureNamespace, runtime.fixtureNamespace),
        eq(users.authProvider, "clerk"),
        eq(users.connectionCode, normalizedCode),
        eq(users.status, "active"),
      ),
    )
    .limit(1);

  if (!candidate || candidate.id === actorUserId) return null;

  const [activeMembership] = await runtime.database
    .select({ userId: relationshipParticipants.userId })
    .from(relationshipParticipants)
    .where(
      and(
        eq(relationshipParticipants.fixtureNamespace, runtime.fixtureNamespace),
        inArray(relationshipParticipants.userId, [actorUserId, candidate.id]),
        isNull(relationshipParticipants.accessEndedAt),
      ),
    )
    .limit(1);

  return activeMembership ? null : candidate;
}

export async function getRelationshipOverview(
  actorUserId: string,
): Promise<RelationshipOverview> {
  const runtime = getRelationshipRuntime();
  const [relationshipRow] = await runtime.database
    .select({
      id: relationships.id,
      status: relationships.status,
      establishedByProposalId: relationships.establishedByProposalId,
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
    .where(eq(relationships.fixtureNamespace, runtime.fixtureNamespace))
    .orderBy(desc(relationships.updatedAt))
    .limit(1);
  if (relationshipRow) {
    await expireCurrentResumeProposalUsing(
      runtime.serviceRuntime,
      relationshipRow.id,
      runtime.now(),
    );
  }
  const lifecycle = relationshipRow
    ? await readRelationshipLifecycleUsing(
        runtime.serviceRuntime,
        runtime.database,
        actorUserId,
        relationshipRow.id,
      )
    : null;
  if (lifecycle && lifecycle.status !== "unlinked") {
    return {
      proposal: await runtime.service.getProposal(
        actorUserId,
        relationshipRow!.establishedByProposalId,
      ),
      candidate: null,
      lifecycle,
    };
  }
  const activeProposalRows = await runtime.database
    .select({ id: relationshipProposals.id })
    .from(relationshipProposals)
    .where(
      and(
        eq(relationshipProposals.fixtureNamespace, runtime.fixtureNamespace),
        inArray(relationshipProposals.status, ["proposed", "accepted_by_one"]),
        or(
          eq(relationshipProposals.initiatorUserId, actorUserId),
          eq(relationshipProposals.inviteeUserId, actorUserId),
        ),
      ),
    )
    .orderBy(desc(relationshipProposals.updatedAt));

  for (const row of activeProposalRows) {
    const proposal = await runtime.service.getProposal(actorUserId, row.id);

    if (proposal.status !== "expired") {
      return { proposal, candidate: null, lifecycle };
    }
  }

  const [actor] = await runtime.database
    .select({ fixtureKey: users.fixtureKey })
    .from(users)
    .where(
      and(
        eq(users.id, actorUserId),
        eq(users.fixtureNamespace, runtime.fixtureNamespace),
        eq(users.status, "active"),
      ),
    )
    .limit(1);
  const pairedFixtureKey = pairedFictionalFixtureKey(actor?.fixtureKey ?? null);

  if (!pairedFixtureKey) {
    return { proposal: null, candidate: null, lifecycle };
  }

  const [candidate] = await runtime.database
    .select({
      id: users.id,
      displayName: users.displayName,
      avatarKey: users.avatarKey,
    })
    .from(users)
    .where(
      and(
        eq(users.fixtureNamespace, runtime.fixtureNamespace),
        eq(users.status, "active"),
        eq(users.fixtureKey, pairedFixtureKey),
      ),
    )
    .orderBy(users.displayName)
    .limit(1);

  return { proposal: null, candidate: candidate ?? null, lifecycle };
}
