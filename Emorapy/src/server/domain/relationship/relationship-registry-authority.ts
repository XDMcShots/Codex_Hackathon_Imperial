import { createHash } from "node:crypto";

import { sql } from "drizzle-orm";

import type { RegistryDatabase } from "@/server/domain/context-registry/registry-read-contract";

export type RegistryRelationshipAuthority = Readonly<{
  id: string;
  version: number;
  participantDigest: string;
}>;

// Select the latest boundary first. An older linked Relationship cannot be
// recovered by filtering a newer paused/unlinked boundary out of the query.
export async function readRegistryRelationshipAuthorityUsing(
  database: RegistryDatabase,
  fixtureNamespace: string,
  actorUserId: string,
): Promise<RegistryRelationshipAuthority | null> {
  const result = await database.execute<{
    id: string;
    version: string;
    status: string;
    access_ended_at: Date | null;
  }>(sql`
    select r.id, r.version, r.status, p.access_ended_at
    from relationships r join relationship_participants p
      on p.relationship_id = r.id and p.fixture_namespace = r.fixture_namespace
      and p.user_id = ${actorUserId}::uuid
    where r.fixture_namespace = ${fixtureNamespace}
    order by r.updated_at desc, r.id desc limit 1
  `);
  const current = result.rows[0];
  if (
    !current ||
    current.status !== "linked" ||
    current.access_ended_at !== null
  )
    return null;
  const participants = await database.execute<{
    userId: string;
    version: number;
    accessEndedAt: Date | null;
  }>(sql`
    select user_id as "userId", version::integer, access_ended_at as "accessEndedAt"
    from relationship_participants
    where fixture_namespace = ${fixtureNamespace} and relationship_id = ${current.id}::uuid
    order by user_id limit 3
  `);
  if (
    participants.rows.length !== 2 ||
    participants.rows.some((row) => row.accessEndedAt !== null)
  )
    return null;
  return {
    id: current.id,
    version: Number(current.version),
    participantDigest: createHash("sha256")
      .update(
        JSON.stringify(
          participants.rows.map(({ userId, version }) => ({ userId, version })),
        ),
      )
      .digest("hex"),
  };
}
