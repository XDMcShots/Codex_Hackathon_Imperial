import { sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";

import {
  privateMemoryItems,
  privateMemoryItemVersions,
} from "@/server/data/schema/memory";
import { privateMemoryHasApprovedLineage } from "@/server/domain/memory/private-memory-lineage";

import {
  registryWindow,
  type RegistryDatabase,
  type RegistryReadInput,
  type RegistryRow,
} from "@/server/domain/context-registry/registry-read-contract";

export async function readPrivateMemoryRegistryUsing(
  database: RegistryDatabase,
  input: RegistryReadInput,
  proposals: boolean,
): Promise<RegistryRow[]> {
  const table = proposals
    ? sql`private_learning_proposals`
    : sql`private_memory_items`;
  const sourceJoin = proposals ? sql`join` : sql`left join`;
  const itemVersionJoin = proposals
    ? sql``
    : sql`left join private_memory_item_versions iv
        on iv.item_id = i.id and iv.version = i.current_version`;
  const lineage = proposals
    ? sql`true`
    : privateMemoryHasApprovedLineage(
        alias(privateMemoryItems, "i"),
        alias(privateMemoryItemVersions, "iv"),
      );
  const sourceMatchesProposal = proposals
    ? sql`true`
    : sql`exists (select 1 from private_learning_proposals source_proposal
        where source_proposal.id = i.proposal_id
          and source_proposal.fixture_namespace = i.fixture_namespace
          and source_proposal.owner_user_id = i.owner_user_id
          and source_proposal.case_id = i.case_id
          and source_proposal.source_outcome_id = i.source_outcome_id
          and source_proposal.source_outcome_version = i.source_outcome_version)`;
  const result = await database.execute<{
    id: string;
    version: number;
    status: string;
    createdAt: string;
    caseId: string;
    sourceId: string;
    sourceVersion: number;
    currentSourceVersion: number | null;
    currentSourceStatus: string | null;
    latestSourceId: string | null;
    reviewable: boolean;
    lineageVerified: boolean;
    sourceMatchesProposal: boolean;
  }>(sql`
    select i.id, i.current_version::integer as version, i.current_status as status,
      i.created_at::text as "createdAt", i.case_id as "caseId",
      i.source_outcome_id as "sourceId", i.source_outcome_version::integer as "sourceVersion",
      o.current_version::integer as "currentSourceVersion", o.current_status as "currentSourceStatus",
      ${lineage} as "lineageVerified",
      ${sourceMatchesProposal} as "sourceMatchesProposal",
      (select newest.id from private_outcomes newest
        where newest.fixture_namespace = i.fixture_namespace and newest.owner_user_id = i.owner_user_id
          and newest.case_id = i.case_id
        order by newest.created_at desc, newest.id desc limit 1) as "latestSourceId",
      (p.status = 'ready' and c.status in ('room_active', 'safety_hold', 'closed', 'declined', 'expired', 'withdrawn')) as reviewable
    from ${table} i
    ${itemVersionJoin}
    ${sourceJoin} private_outcomes o on o.id = i.source_outcome_id and o.case_id = i.case_id
      and o.owner_user_id = i.owner_user_id and o.fixture_namespace = i.fixture_namespace
    join repair_cases c on c.id = i.case_id and c.fixture_namespace = i.fixture_namespace
    join case_participants p on p.case_id = i.case_id and p.user_id = i.owner_user_id and p.fixture_namespace = i.fixture_namespace
    where i.fixture_namespace = ${input.fixtureNamespace} and i.owner_user_id = ${input.actorUserId}::uuid
      and ${registryWindow(input, sql`i.id`, sql`i.created_at`)}
    order by i.created_at, i.id limit ${input.limit}
  `);
  return result.rows.map((row) => {
    const sourceCurrent =
      row.currentSourceStatus === "submitted" &&
      row.sourceVersion === row.currentSourceVersion;
    const sourceUnverified =
      !proposals &&
      row.status === "active" &&
      (!row.lineageVerified || row.currentSourceVersion === null);
    const futureCandidate =
      row.status === "active" && sourceCurrent && !sourceUnverified;
    return {
      createdAt: row.createdAt,
      revision: JSON.stringify([
        row.currentSourceVersion,
        row.currentSourceStatus,
        row.reviewable,
        row.lineageVerified,
        row.sourceMatchesProposal,
        row.latestSourceId,
      ]),
      record: {
        id: row.id,
        version: row.version,
        title: proposals
          ? "Private learning proposal"
          : sourceUnverified
            ? "Private memory"
            : "Confirmed private memory",
        status: sourceUnverified
          ? "source_unverified"
          : !sourceCurrent &&
              (row.status === "active" || row.status === "draft")
            ? "source_changed"
            : row.status,
        sourceReference:
          sourceUnverified || !row.sourceMatchesProposal
            ? `Memory ${row.id} · v${row.version} · Source not verified`
            : `${proposals ? "Proposal" : "Memory"} ${row.id} · v${row.version} · Outcome ${row.sourceId} v${row.sourceVersion}`,
        audience: "Only you",
        purpose: "Future Private support",
        scope: "Your Private conversations",
        duration: "Until you withdraw it or its source becomes invalid",
        reviewAt: null,
        expiresAt: null,
        futureEffect: proposals
          ? "A proposal does not authorize future memory use; review its exact wording at the source."
          : sourceUnverified
            ? "This memory's source could not be verified. Standard Private memory use is paused."
            : futureCandidate
              ? "May be eligible for future Private support. Current task and source checks still apply."
              : "This record does not currently authorize future Private memory use.",
        detailHref:
          row.reviewable &&
          sourceCurrent &&
          !sourceUnverified &&
          row.sourceMatchesProposal &&
          row.latestSourceId === row.sourceId
            ? `/cases/${row.caseId}/outcome`
            : null,
      },
    };
  });
}
