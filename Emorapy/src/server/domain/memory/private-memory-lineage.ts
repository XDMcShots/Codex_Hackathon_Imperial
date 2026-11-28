import { sql, type SQLWrapper } from "drizzle-orm";

import {
  privateLearningProposalVersions,
  privateLearningProposals,
  privateMemoryItems,
  privateMemoryItemVersions,
} from "@/server/data/schema/memory";
import { operationReceipts } from "@/server/data/schema/relationship";

// Evaluate alongside the selected item and its current version in one SQL
// statement. This checks trusted service records; it is not a cryptographic
// proof against privileged database modification.
type ItemColumns = Record<
  | "proposalId"
  | "proposalVersion"
  | "fixtureNamespace"
  | "ownerUserId"
  | "caseId"
  | "sourceOutcomeId"
  | "sourceOutcomeVersion",
  SQLWrapper
>;
type ItemVersionColumns = Record<
  | "fixtureNamespace"
  | "proposalId"
  | "proposalVersion"
  | "sourceOutcomeVersion"
  | "status"
  | "operationId"
  | "exactText"
  | "claimType"
  | "purpose"
  | "duration"
  | "expectedEffect",
  SQLWrapper
>;

export function privateMemoryHasApprovedLineage(
  item: ItemColumns = privateMemoryItems,
  itemVersion: ItemVersionColumns = privateMemoryItemVersions,
) {
  return sql`exists (
  select 1
  from ${privateLearningProposals} p
  join ${privateLearningProposalVersions} pv
    on pv.proposal_id = p.id
    and pv.version = ${item.proposalVersion}
    and pv.fixture_namespace = p.fixture_namespace
  join ${operationReceipts} r
    on r.id = pv.operation_id
    and r.fixture_namespace = p.fixture_namespace
    and r.actor_user_id = p.owner_user_id
    and r.command_type = 'private_learning.decide'
    and r.target_id = p.id
    and r.resulting_version = pv.version
  where p.id = ${item.proposalId}
    and p.fixture_namespace = ${item.fixtureNamespace}
    and p.owner_user_id = ${item.ownerUserId}
    and p.case_id = ${item.caseId}
    and p.source_outcome_id = ${item.sourceOutcomeId}
    and p.source_outcome_version = ${item.sourceOutcomeVersion}
    and p.current_version = ${item.proposalVersion}
    and p.current_status = 'approved'
    and pv.status = 'approved'
    and pv.author_type = 'owner'
    and pv.source_outcome_version = ${item.sourceOutcomeVersion}
    and ${itemVersion.fixtureNamespace} = p.fixture_namespace
    and ${itemVersion.proposalId} = p.id
    and ${itemVersion.proposalVersion} = pv.version
    and ${itemVersion.sourceOutcomeVersion} = p.source_outcome_version
    and ${itemVersion.status} = 'active'
    and ${itemVersion.operationId} = pv.operation_id
    and ${itemVersion.exactText} = pv.exact_text
    and ${itemVersion.claimType} = pv.claim_type
    and ${itemVersion.purpose} = pv.purpose
    and ${itemVersion.duration} = pv.duration
    and ${itemVersion.expectedEffect} = pv.expected_effect
)`;
}
