import { sql } from "drizzle-orm";

import {
  registryWindow,
  type RegistryDatabase,
  type RegistryReadInput,
  type RegistryRow,
} from "@/server/domain/context-registry/registry-read-contract";
import type { RegistryRelationshipAuthority } from "@/server/domain/relationship/relationship-registry-authority";

export async function readContextCapsuleRegistryUsing(
  database: RegistryDatabase,
  input: RegistryReadInput,
  authority: RegistryRelationshipAuthority,
): Promise<RegistryRow[]> {
  const result = await database.execute<{
    id: string;
    version: number;
    createdAt: string;
    caseId: string;
    preparationVersion: number;
    sourcesCurrent: boolean;
    decisionState: string;
  }>(sql`
    select i.id, i.current_version::integer as version, i.created_at::text as "createdAt",
      i.case_id as "caseId", p.version::integer as "preparationVersion",
      (exists (select 1 from context_capsule_version_sources s where s.capsule_id = i.id and s.capsule_version = i.current_version)
        and not exists (
          select 1 from context_capsule_version_sources s
          left join structured_reflection_items si on si.id = s.structured_item_id
          left join structured_reflection_item_versions sv on sv.item_id = si.id and sv.version = si.current_version
          where s.capsule_id = i.id and s.capsule_version = i.current_version
            and (si.id is null or sv.item_id is null or si.fixture_namespace <> i.fixture_namespace
              or si.owner_user_id <> i.source_user_id or si.case_id <> i.case_id
              or s.structured_item_version <> si.current_version or sv.confirmation_status <> 'confirmed'
              or sv.source_entity_version <> p.version)
        )) as "sourcesCurrent",
      coalesce((select case
        when bool_or(d.decision = 'withdraw') then 'withdrawn'
        when bool_or(d.decision = 'source_approve') then 'source_approved'
        when bool_or(d.decision = 'reject') then 'rejected'
        else 'proposed_for_share' end
        from capsule_consent_records d where d.capsule_id = i.id and d.capsule_version = i.current_version
          and d.source_user_id = i.source_user_id and d.fixture_namespace = i.fixture_namespace), 'proposed_for_share') as "decisionState"
    from context_capsules i
    join case_private_preparations p on p.case_id = i.case_id and p.owner_user_id = i.source_user_id and p.fixture_namespace = i.fixture_namespace
    join repair_cases c on c.id = i.case_id and c.fixture_namespace = i.fixture_namespace
    where i.fixture_namespace = ${input.fixtureNamespace} and i.source_user_id = ${input.actorUserId}::uuid
      and c.relationship_id = ${authority.id}::uuid
      and c.status in ('private_draft', 'awaiting_partner', 'partner_preparing', 'room_ready', 'room_active')
      and ${registryWindow(input, sql`i.id`, sql`i.created_at`)}
    order by i.created_at, i.id limit ${input.limit}
  `);
  return result.rows.map((row) => ({
    createdAt: row.createdAt,
    revision: JSON.stringify([
      row.preparationVersion,
      row.sourcesCurrent,
      row.decisionState,
    ]),
    record: {
      id: row.id,
      version: row.version,
      title: "Your Context Capsule",
      status:
        row.sourcesCurrent ||
        row.decisionState === "withdrawn" ||
        row.decisionState === "rejected"
          ? row.decisionState
          : "source_changed",
      sourceReference: `Capsule ${row.id} · v${row.version} · Case ${row.caseId} current preparation v${row.preparationVersion}`,
      audience: "Your source review; Shared exposure requires source approval",
      purpose: "Repair conversation",
      scope: "Current Case",
      duration: "Until Case closure",
      reviewAt: null,
      expiresAt: null,
      futureEffect:
        row.sourcesCurrent && row.decisionState === "source_approved"
          ? "Source-approved for eligible future Case use; this is not a receipt of past use."
          : "Not currently eligible for future Case use; review the source and exact decision.",
      detailHref: `/cases/${row.caseId}/prepare`,
    },
  }));
}
