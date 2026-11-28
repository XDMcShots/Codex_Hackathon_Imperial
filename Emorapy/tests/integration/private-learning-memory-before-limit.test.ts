import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { attestTestDatabaseTarget } from "../../scripts/database/postgresql-major-attestation";
import { parseTestDatabaseEnvironment } from "@/server/config/database-environment";
import {
  createDatabaseConnection,
  type DatabaseConnection,
} from "@/server/data/database";
import { compilePrivateMemoryUsing } from "@/server/domain/memory/private-memory-read-model";
import { createActive107MemoryFixture } from "./support/active107-private-memory-fixture";

import {
  bindFictionalDatabaseScope,
  CURRENT_TEST_MIGRATION_COUNT,
  CURRENT_TEST_NAMESPACE_TABLE_COUNT,
} from "./support/fictional-database-scope";

bindFictionalDatabaseScope("active063-learning112-limit");

const namespace = process.env.DEMO_FIXTURE_NAMESPACE ?? "";
const environment = parseTestDatabaseEnvironment(process.env);
let first: DatabaseConnection;
let second: DatabaseConnection;

describe("[ACTIVE-112] private Memory eligible-before-limit", () => {
  beforeAll(async () => {
    const endpoint = new URL(environment.DATABASE_URL);
    if (
      process.env.APP_ENV !== "test" ||
      process.env.MODEL_PROVIDER !== "fake" ||
      !/^active063-learning112-limit-[a-z0-9-]+$/.test(namespace) ||
      process.env.ACTIVE063_TEST_NAMESPACE !== namespace ||
      endpoint.hostname !== "127.0.0.1" ||
      endpoint.pathname !== "/emorapy_test" ||
      endpoint.search ||
      endpoint.hash
    ) {
      throw new Error("Unexpected fictional target");
    }
    await attestTestDatabaseTarget(environment.DATABASE_URL);
    first = createDatabaseConnection(environment);
    second = createDatabaseConnection(environment);
    const identity = await first.pool.query<{
      database_name: string;
      system_identifier: string;
    }>(
      "SELECT current_database() AS database_name, system_identifier::text FROM pg_control_system()",
    );
    if (
      identity.rows[0]?.database_name !== "emorapy_test" ||
      identity.rows[0]?.system_identifier !==
        process.env.ACTIVE063_TEST_SYSTEM_ID
    )
      throw new Error("Database identity mismatch");
    const entries = (
      JSON.parse(readFileSync("drizzle/meta/_journal.json", "utf8")) as {
        entries: Array<{ tag: string; when: number }>;
      }
    ).entries;
    const journal = await first.pool.query<{
      hash: string;
      created_at: string;
    }>("SELECT hash, created_at FROM drizzle.__drizzle_migrations ORDER BY id");
    const approved = new Map([
      [
        "0132_active063_reflection_claim",
        "c1bc6568075b9ea053b639a3ec1016b6a8907a2d223fde8a33fe603a3188d934",
      ],
      [
        "0133_active063_budget_denial_proof",
        "dee860ce9550dbcddf1b5debf2477fe11674cfdbcdcfce1b03bb485d47fecf0e",
      ],
      [
        "0134_shared_public_qualification_successor",
        "26e5666b13fe71b899ad7accc4219d3078d171f2307250650e68668665d4ae07",
      ],
    ]);
    if (
      entries.length !== CURRENT_TEST_MIGRATION_COUNT ||
      journal.rows.length !== entries.length ||
      [...approved.keys()].some(
        (tag) => !entries.some((entry) => entry.tag === tag),
      ) ||
      entries.some((entry, index) => {
        const hash = createHash("sha256")
          .update(readFileSync(`drizzle/${entry.tag}.sql`))
          .digest("hex");
        return (
          (approved.has(entry.tag) && approved.get(entry.tag) !== hash) ||
          journal.rows[index]?.hash !== hash ||
          Number(journal.rows[index]?.created_at) !== entry.when
        );
      })
    )
      throw new Error("Migration journal mismatch");
    const tables = await first.pool.query<{ table_name: string }>(
      "SELECT table_name FROM information_schema.columns WHERE table_schema='public' AND column_name='fixture_namespace'",
    );
    if (tables.rows.length !== CURRENT_TEST_NAMESPACE_TABLE_COUNT)
      throw new Error("Unexpected namespace table count");
    for (const table of tables.rows) {
      const name = table.table_name.replaceAll('"', '""');
      const result = await first.pool.query(
        `SELECT EXISTS (SELECT 1 FROM public."${name}" WHERE fixture_namespace=$1) AS present`,
        [namespace],
      );
      if (result.rows[0]?.present) throw new Error("Namespace already used");
    }
  }, 30000);
  afterAll(async () => {
    await first?.close();
    await second?.close();
  });
  it("retains the 32nd valid item when 31 newer candidates have invalid lineage", async () => {
    const valid = await createActive107MemoryFixture(first, second, namespace);
    const ownerId = valid.harness.maya.id;
    const validRows = await first.pool.query<{
      proposal_version: string;
      current_version: string;
    }>(
      "select proposal_version,current_version from private_memory_items where fixture_namespace=$1 and id=$2 and owner_user_id=$3",
      [namespace, valid.memory.id, ownerId],
    );
    expect(Number(validRows.rows[0]?.proposal_version)).toBeGreaterThan(
      Number(validRows.rows[0]?.current_version),
    );
    expect(
      (
        await compilePrivateMemoryUsing(
          first.database,
          namespace,
          ownerId,
          "future_private_support",
        )
      ).map((x) => x.id),
    ).toContain(valid.memory.id);
    const invalidIds: string[] = [];
    for (let i = 0; i < 31; i++) {
      const fixture = await createActive107MemoryFixture(
        first,
        second,
        namespace,
        {
          keyPrefix: `active112-limit-${i}`,
          principals: [valid.harness.maya, valid.harness.daniel],
        },
      );
      invalidIds.push(fixture.memory.id);
    }
    expect(new Set(invalidIds).size).toBe(31);
    // Scoped synthetic corruption; each item's version still points to the prior approved version.
    const changed = await first.pool.query(
      "update private_memory_items set proposal_version=proposal_version+1, updated_at=$1 where fixture_namespace=$2 and owner_user_id=$3 and current_status='active' and id=any($4::uuid[]) returning id",
      [new Date("2026-07-21T23:00:00Z"), namespace, ownerId, invalidIds],
    );
    expect(changed.rowCount).toBe(31);
    const ordered = await first.pool.query<{ id: string }>(
      "select id from private_memory_items where fixture_namespace=$1 and owner_user_id=$2 and current_status='active' order by updated_at desc,id desc",
      [namespace, ownerId],
    );
    expect(ordered.rows).toHaveLength(32);
    expect(ordered.rows[31]?.id).toBe(valid.memory.id);
    expect(
      ordered.rows.slice(0, 31).every(({ id }) => invalidIds.includes(id)),
    ).toBe(true);
    const result = await compilePrivateMemoryUsing(
      first.database,
      namespace,
      ownerId,
      "future_private_support",
    );
    const invalidSelected = result.filter((item) =>
      invalidIds.includes(item.id),
    ).length;
    const validSelected = result.some((item) => item.id === valid.memory.id);
    console.log(
      JSON.stringify({
        candidates: ordered.rows.length,
        invalidSelected,
        validSelected,
        validProposalVersion: Number(validRows.rows[0]?.proposal_version),
        validItemVersion: Number(validRows.rows[0]?.current_version),
      }),
    );
    expect.soft(invalidSelected).toBe(0);
    expect.soft(validSelected).toBe(true);
    expect(
      await compilePrivateMemoryUsing(
        first.database,
        namespace,
        valid.harness.daniel.id,
        "future_private_support",
      ),
    ).toEqual([]);
  }, 120000);
});
