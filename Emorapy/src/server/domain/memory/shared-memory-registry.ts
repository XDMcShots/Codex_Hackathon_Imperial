import { sql } from "drizzle-orm";

import {
  iso,
  registryWindow,
  type RegistryDatabase,
  type RegistryReadInput,
  type RegistryRow,
} from "@/server/domain/context-registry/registry-read-contract";
import type { RegistryRelationshipAuthority } from "@/server/domain/relationship/relationship-registry-authority";

// Public visibility remains the predicate of shared-memory-read-model. No
// private outcome/proposal table is read, even for the source participant.
export async function readSharedMemoryRegistryUsing(
  database: RegistryDatabase,
  input: RegistryReadInput,
  authority: RegistryRelationshipAuthority,
  proposals: boolean,
): Promise<RegistryRow[]> {
  const table = proposals
    ? sql`shared_memory_proposals`
    : sql`shared_memory_items`;
  const versions = proposals
    ? sql`shared_memory_proposal_versions`
    : sql`shared_memory_item_versions`;
  const versionJoin = proposals
    ? sql`v.proposal_id = i.id`
    : sql`v.item_id = i.id`;
  const publication = proposals
    ? sql`
    ((i.current_status = 'awaiting_partner'
      and ((v.status = 'draft' and not exists (
        select 1 from shared_memory_items m where m.proposal_id = i.id
          and m.fixture_namespace = i.fixture_namespace))
        or (v.status = 'correction_pending' and exists (
          select 1 from shared_memory_items m
          join shared_memory_item_versions mv on mv.item_id = m.id
            and mv.version = m.current_version and mv.fixture_namespace = m.fixture_namespace
            and mv.proposal_id = i.id and mv.proposal_version = m.proposal_version
            and mv.target = i.target and mv.status = m.current_status
          where m.proposal_id = i.id and m.fixture_namespace = i.fixture_namespace
            and m.relationship_id = i.relationship_id and m.case_id = i.case_id
            and m.source_user_id = i.source_user_id and m.target = i.target
            and m.source_outcome_id = i.source_outcome_id
            and m.source_outcome_version = i.source_outcome_version
            and (select count(*) from shared_memory_proposal_versions cv
              where cv.fixture_namespace = i.fixture_namespace and cv.proposal_id = i.id
                and cv.operation_id = mv.operation_id and cv.status = 'correction_pending') = 1
            and exists (select 1 from shared_memory_proposal_versions cv
              where cv.fixture_namespace = i.fixture_namespace and cv.proposal_id = i.id
                and cv.operation_id = mv.operation_id and cv.status = 'correction_pending'
                and cv.version > m.proposal_version
                and cv.version <= i.current_version)
            and m.current_status = 'correction_pending'))))
      or (i.current_status = 'active' and i.target = 'case_limited_perspective'
        and i.source_user_id <> ${input.actorUserId}::uuid
        and not exists (select 1 from shared_memory_proposal_decisions d
          where d.proposal_id = i.id and d.proposal_version = i.current_version
            and d.actor_user_id = ${input.actorUserId}::uuid and d.fixture_namespace = i.fixture_namespace)
        and exists (select 1 from shared_memory_items m where m.proposal_id = i.id
          and m.fixture_namespace = i.fixture_namespace and m.current_status = 'active')))
  `
    : sql`true`;
  const result = await database.execute<{
    id: string;
    version: number;
    status: string;
    createdAt: string;
    caseId: string;
    caseStatus: string;
    target: string;
    authority: string | null;
    acknowledgment: string | null;
    purpose: string;
    scope: string;
    duration: string;
    reviewAt: Date | null;
    expiresAt: Date;
  }>(sql`
    select i.id, i.current_version::integer as version, i.current_status as status,
      i.created_at::text as "createdAt", i.case_id as "caseId", c.status as "caseStatus", i.target,
      ${proposals ? sql`null` : sql`v.authority`} as authority,
      ${proposals ? sql`null` : sql`v.acknowledgment`} as acknowledgment,
      v.purpose, v.visibility_scope as scope, v.duration, v.review_at as "reviewAt", v.expires_at as "expiresAt"
    from ${table} i join ${versions} v on ${versionJoin} and v.version = i.current_version
    join repair_cases c on c.id = i.case_id and c.fixture_namespace = i.fixture_namespace and c.relationship_id = i.relationship_id
    join case_participants p on p.case_id = i.case_id and p.user_id = ${input.actorUserId}::uuid and p.fixture_namespace = i.fixture_namespace
    where i.fixture_namespace = ${input.fixtureNamespace} and i.relationship_id = ${authority.id}::uuid
      and p.status = 'ready' and c.status in ('room_active', 'closed', 'declined', 'expired', 'withdrawn')
      and ${publication} and ${registryWindow(input, sql`i.id`, sql`i.created_at`)}
    order by i.created_at, i.id limit ${input.limit}
  `);
  return result.rows.map((row) => {
    const expired =
      new Date(row.expiresAt).getTime() <= input.now.getTime() ||
      (!proposals &&
        row.target === "case_limited_perspective" &&
        row.caseStatus !== "room_active");
    const status =
      expired &&
      (proposals || !["withdrawn", "invalidated"].includes(row.status))
        ? "expired"
        : row.status;
    return {
      createdAt: row.createdAt,
      revision: JSON.stringify([row.caseStatus, row.acknowledgment]),
      record: {
        id: row.id,
        ...(!proposals ? { version: row.version } : {}),
        title: proposals
          ? "Shared memory proposal"
          : (row.authority ?? "Shared memory").replaceAll("_", " "),
        status,
        sourceReference: proposals
          ? `Shared proposal ${row.id} · Case ${row.caseId}`
          : `Shared memory ${row.id} · v${row.version} · Case ${row.caseId}`,
        audience: "Current Relationship participants",
        purpose: row.purpose.replaceAll("_", " "),
        scope: row.scope.replaceAll("_", " "),
        duration: row.duration.replaceAll("_", " "),
        reviewAt: iso(row.reviewAt),
        expiresAt: iso(row.expiresAt),
        futureEffect: proposals
          ? "A visible proposal is not current memory authority; review the exact participant decisions."
          : status === "active"
            ? "May be eligible within its stated authority and scope. Current source, decisions and task checks still apply."
            : "This record does not currently authorize future Shared memory use.",
        detailHref: `/cases/${row.caseId}/outcome`,
      },
    };
  });
}
