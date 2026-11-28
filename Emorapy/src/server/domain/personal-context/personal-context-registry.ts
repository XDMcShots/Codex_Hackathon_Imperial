import { sql } from "drizzle-orm";

import type {
  RegistryDatabase,
  RegistryReadInput,
  RegistryRow,
} from "@/server/domain/context-registry/registry-read-contract";

export async function readPersonalContextRegistryUsing(
  database: RegistryDatabase,
  input: RegistryReadInput,
): Promise<RegistryRow[]> {
  const result = await database.execute<{
    id: string;
    version: number;
    status: string;
    kind: string;
    createdAt: string;
  }>(sql`
    select id, current_version::integer as version, current_status as status,
      kind, created_at::text as "createdAt"
    from personal_context_items
    where fixture_namespace = ${input.fixtureNamespace} and owner_user_id = ${input.actorUserId}::uuid
    order by kind, id limit 5
  `);
  return result.rows.map((row) => ({
    createdAt: row.createdAt,
    revision: String(row.version),
    record: {
      id: row.id,
      version: row.version,
      title: row.kind.replaceAll("_", " "),
      status: row.status,
      sourceReference: `Preference ${row.id} · v${row.version}`,
      audience: "Only you",
      purpose: "Private support presentation",
      scope: "Your Private conversations",
      duration: "Until you change or withdraw it",
      reviewAt: null,
      expiresAt: null,
      futureEffect:
        row.status === "active"
          ? "May shape how Private support is presented."
          : "Withdrawn from future support presentation.",
      detailHref: "/private/context",
    },
  }));
}
