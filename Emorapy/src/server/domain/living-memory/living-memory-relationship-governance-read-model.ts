import { and, asc, desc, eq } from "drizzle-orm";

import {
  livingMemoryRelationshipDecisions,
  livingMemoryRelationshipResolutionDecisions,
  livingMemoryRelationshipResolutions,
} from "@/server/data/schema";
import { ApplicationError } from "@/shared/contracts/application-error";
import type {
  LivingMemoryRelationshipDecisionView,
  LivingMemoryRelationshipGovernanceView,
  LivingMemoryRelationshipResolutionView,
} from "@/shared/contracts/living-memory";

import type { LivingMemoryDatabase } from "./living-memory-command-support";
import type { createLivingMemoryItemService } from "./living-memory-item-service";

type ItemService = Pick<
  ReturnType<typeof createLivingMemoryItemService>,
  "readInTransaction"
>;

function decisionView(
  row: typeof livingMemoryRelationshipDecisions.$inferSelect,
): LivingMemoryRelationshipDecisionView {
  if (row.contractVersion !== "living_memory_relationship_decision.v1") {
    throw new ApplicationError("internal_failure");
  }
  return {
    id: row.id,
    itemId: row.itemId,
    itemVersion: row.itemVersion,
    relationshipId: row.relationshipId,
    actorUserId: row.actorUserId,
    decision: row.decision,
    relationshipVersion: row.relationshipVersion,
    participantVersion: row.participantVersion,
    memoryAuthorityVersion: row.memoryAuthorityVersion,
    contractVersion: row.contractVersion,
    createdAt: row.createdAt.toISOString(),
  };
}

export async function readLivingMemoryRelationshipGovernanceUsing(
  database: LivingMemoryDatabase,
  input: Readonly<{
    fixtureNamespace: string;
    actorUserId: string;
    itemId: string;
    items: ItemService;
  }>,
): Promise<LivingMemoryRelationshipGovernanceView> {
  const item = await input.items.readInTransaction(
    database as Parameters<ItemService["readInTransaction"]>[0],
    input.actorUserId,
    input.itemId,
  );
  if (item.scope !== "relationship") {
    throw new ApplicationError("not_found");
  }
  const [resolution] = await database
    .select()
    .from(livingMemoryRelationshipResolutions)
    .where(
      and(
        eq(
          livingMemoryRelationshipResolutions.fixtureNamespace,
          input.fixtureNamespace,
        ),
        eq(livingMemoryRelationshipResolutions.itemId, input.itemId),
      ),
    )
    .orderBy(desc(livingMemoryRelationshipResolutions.proposalVersion))
    .limit(1);
  const proposalVersion = resolution?.proposalVersion ?? item.version;
  const decisions = await database
    .select()
    .from(livingMemoryRelationshipDecisions)
    .where(
      and(
        eq(
          livingMemoryRelationshipDecisions.fixtureNamespace,
          input.fixtureNamespace,
        ),
        eq(livingMemoryRelationshipDecisions.itemId, input.itemId),
        eq(livingMemoryRelationshipDecisions.itemVersion, proposalVersion),
      ),
    )
    .orderBy(
      asc(livingMemoryRelationshipDecisions.createdAt),
      asc(livingMemoryRelationshipDecisions.id),
    );
  let resolutionView: LivingMemoryRelationshipResolutionView | null = null;
  if (resolution) {
    const links = await database
      .select({
        actorUserId: livingMemoryRelationshipResolutionDecisions.actorUserId,
        decisionId: livingMemoryRelationshipResolutionDecisions.decisionId,
      })
      .from(livingMemoryRelationshipResolutionDecisions)
      .where(
        and(
          eq(
            livingMemoryRelationshipResolutionDecisions.fixtureNamespace,
            input.fixtureNamespace,
          ),
          eq(
            livingMemoryRelationshipResolutionDecisions.itemId,
            resolution.itemId,
          ),
          eq(
            livingMemoryRelationshipResolutionDecisions.proposalVersion,
            resolution.proposalVersion,
          ),
        ),
      )
      .orderBy(asc(livingMemoryRelationshipResolutionDecisions.actorUserId));
    resolutionView = {
      itemId: resolution.itemId,
      proposalVersion: resolution.proposalVersion,
      resultingVersion: resolution.resultingVersion,
      relationshipId: resolution.relationshipId,
      outcome: resolution.outcome,
      decisionIds: links.map((link) => link.decisionId),
      resolvedAt: resolution.resolvedAt.toISOString(),
    };
  }
  return {
    item,
    decisions: decisions.map(decisionView),
    resolution: resolutionView,
  };
}
