import { sql } from "drizzle-orm";

import {
  iso,
  registryWindow,
  type RegistryDatabase,
  type RegistryReadInput,
  type RegistryRow,
} from "@/server/domain/context-registry/registry-read-contract";
import type { RegistryRelationshipAuthority } from "@/server/domain/relationship/relationship-registry-authority";

export async function readSharedLongHistoryRegistryUsing(
  database: RegistryDatabase,
  input: RegistryReadInput,
  authority: RegistryRelationshipAuthority,
  runtimeEnabled: boolean,
): Promise<RegistryRow[]> {
  const result = await database.execute<{
    id: string;
    version: number;
    createdAt: string;
    roomId: string;
    status: string;
    participantSetVersion: number;
    participantSetDigest: string;
    grantCurrent: boolean;
    reviewAt: Date | null;
    expiresAt: Date;
    capabilityRevision: number;
  }>(sql`
    select i.id, i.version::integer, i.created_at::text as "createdAt", i.room_id as "roomId", i.status,
      i.participant_set_version::integer as "participantSetVersion", i.participant_set_digest as "participantSetDigest",
      i.capability_revision::integer as "capabilityRevision", i.review_at as "reviewAt", i.expires_at as "expiresAt",
      (i.retrospective_grant_id is null or exists (
        select 1 from room_message_retrospective_grants g
        where g.id = i.retrospective_grant_id and g.version = i.retrospective_grant_version
          and g.fixture_namespace = i.fixture_namespace and g.case_id = i.case_id and g.room_id = i.room_id
          and g.status = 'effective' and g.purpose = 'shared_conversation' and g.expires_at > ${input.now}
          and g.participant_set_version = ${authority.version} and g.participant_set_digest = ${authority.participantDigest}
          and g.from_sequence = i.retrospective_from_sequence and g.through_sequence = i.retrospective_through_sequence
          and g.source_set_digest = i.retrospective_source_set_digest and g.source_count = i.retrospective_source_count
      )) as "grantCurrent"
    from room_shared_long_history_charters i
    join relationship_rooms r on r.id = i.room_id and r.case_id = i.case_id and r.fixture_namespace = i.fixture_namespace
    join repair_cases c on c.id = r.case_id and c.relationship_id = r.relationship_id and c.fixture_namespace = i.fixture_namespace
    join case_participants p on p.case_id = i.case_id and p.user_id = ${input.actorUserId}::uuid and p.fixture_namespace = i.fixture_namespace
    where i.fixture_namespace = ${input.fixtureNamespace} and r.relationship_id = ${authority.id}::uuid
      and c.status = 'room_active' and p.status = 'ready'
      and not exists (select 1 from room_shared_long_history_charters newer
        where newer.fixture_namespace = i.fixture_namespace and newer.room_id = i.room_id and newer.version > i.version)
      and ${registryWindow(input, sql`i.id`, sql`i.created_at`)}
    order by i.created_at, i.id limit ${input.limit}
  `);
  return result.rows.map((row) => {
    const open = row.status === "pending" || row.status === "effective";
    const status =
      open && new Date(row.expiresAt).getTime() <= input.now.getTime()
        ? "expired"
        : open &&
            (row.participantSetVersion !== authority.version ||
              row.participantSetDigest !== authority.participantDigest)
          ? "stale_participant_set"
          : open && !row.grantCurrent
            ? "stale_retrospective_grant"
            : row.status;
    return {
      createdAt: row.createdAt,
      revision: JSON.stringify([
        row.capabilityRevision,
        row.grantCurrent,
        runtimeEnabled,
      ]),
      record: {
        id: row.id,
        version: row.version,
        title: "Shared long-history permission",
        status,
        sourceReference: `Permission ${row.id} · v${row.version} · Room ${row.roomId}`,
        audience: "Current Relationship participants",
        purpose: "Shared conversation",
        scope: "Direct mentions in this Room",
        duration: "Until expiry or withdrawal",
        reviewAt: iso(row.reviewAt),
        expiresAt: iso(row.expiresAt),
        futureEffect:
          status === "effective"
            ? runtimeEnabled
              ? "Permission is recorded as effective. Current source and task checks still apply; this is not proof of past use."
              : "Permission is recorded as effective; long-history runtime is currently unavailable. This is not proof of past use."
            : "This permission does not currently authorize long-history processing.",
        detailHref: `/rooms/${row.roomId}#mobile-room-support-context-panel`,
      },
    };
  });
}
