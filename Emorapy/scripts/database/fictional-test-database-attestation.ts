import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Client } from "pg";

import { parseTestDatabaseEnvironment } from "@/server/config/database-environment";
import { attestTestDatabaseTarget } from "./postgresql-major-attestation";

type EnvironmentSource = Readonly<Record<string, string | undefined>>;

export async function attestFictionalTestDatabase(
  environmentSource: EnvironmentSource,
  repositoryRoot: string,
) {
  const environment = parseTestDatabaseEnvironment(environmentSource);
  const target = await attestTestDatabaseTarget(environment.DATABASE_URL);
  const client = new Client({ connectionString: environment.DATABASE_URL });
  await client.connect();
  try {
    const {
      rows: [identity],
    } = await client.query<{ database_name: string; system_id: string }>(
      "select current_database() as database_name, system_identifier::text as system_id from pg_control_system()",
    );
    const { rows } = await client.query<{
      hash: string;
      created_at: string;
    }>("select hash, created_at from drizzle.__drizzle_migrations order by id");
    const { entries } = JSON.parse(
      readFileSync(join(repositoryRoot, "drizzle/meta/_journal.json"), "utf8"),
    ) as {
      entries: { tag: string; when: number }[];
    };
    if (
      identity?.database_name !== "emorapy_test" ||
      !/^\d+$/.test(identity.system_id) ||
      rows.length !== entries.length ||
      entries.some(({ tag, when }, index) => {
        const hash = createHash("sha256")
          .update(readFileSync(join(repositoryRoot, `drizzle/${tag}.sql`)))
          .digest("hex");
        return (
          rows[index]?.hash !== hash || Number(rows[index]?.created_at) !== when
        );
      })
    ) {
      throw new Error(
        "The integration test database must match the committed migration journal.",
      );
    }
    return Object.freeze({
      databaseUrl: environment.DATABASE_URL,
      databaseMajor: target.databaseMajor,
      systemId: identity.system_id,
      journalCount: String(rows.length),
    });
  } finally {
    await client.end();
  }
}
