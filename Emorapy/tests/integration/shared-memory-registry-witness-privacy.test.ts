import { createHash, createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { attestTestDatabaseTarget } from "../../scripts/database/postgresql-major-attestation";
import { readContextRegistryUsing } from "@/server/application/context-registry";
import { parseTestDatabaseEnvironment } from "@/server/config/database-environment";
import {
  createDatabaseConnection,
  type DatabaseConnection,
} from "@/server/data/database";
import { createSharedMemoryService } from "@/server/domain/memory/shared-memory-service";
import { createRegistryMemoryFixture } from "./support/context-registry-fixture";

import {
  bindFictionalDatabaseScope,
  CURRENT_TEST_MIGRATION_COUNT,
  CURRENT_TEST_NAMESPACE_TABLE_COUNT,
} from "./support/fictional-database-scope";

bindFictionalDatabaseScope("active063");

const namespace = process.env.ACTIVE063_TEST_NAMESPACE ?? "";
const systemId = process.env.ACTIVE063_TEST_SYSTEM_ID;
const secret = "active086-fictional-registry-secret-0000000000000000";
const decisionSecret = "active086-fictional-decision-secret-000000000000000";
const now = new Date("2026-10-29T12:00:00.000Z");
function decisionToken(args: {
  relationshipId: string;
  caseId: string;
  proposalId: string;
  actorId: string;
  version: number;
  status: string;
  target: string;
}) {
  const derived = createHmac("sha256", decisionSecret)
    .update("emorapy.shared-memory.decision-key.v1")
    .digest();
  const message = JSON.stringify([
    "shared_memory.decision.v1",
    "test",
    namespace,
    args.relationshipId,
    args.caseId,
    args.caseId,
    args.proposalId,
    args.actorId,
    args.version,
    args.status,
    args.target,
  ]);
  return `sm1.${createHmac("sha256", derived).update(message).digest("base64url")}`;
}

describe("[ACTIVE-086] fictional Registry witness privacy", () => {
  const environment = parseTestDatabaseEnvironment(process.env);
  let connection: DatabaseConnection;
  beforeAll(async () => {
    const endpoint = new URL(environment.DATABASE_URL);
    if (
      !/^active063-[a-z0-9-]+$/.test(namespace) ||
      environment.DEMO_FIXTURE_NAMESPACE !== namespace ||
      process.env.ACTIVE063_TEST_NAMESPACE !== namespace ||
      process.env.MODEL_PROVIDER !== "fake" ||
      process.env.APP_ENV !== "test" ||
      endpoint.hostname !== "127.0.0.1" ||
      endpoint.pathname !== "/emorapy_test"
    )
      throw new Error("Unexpected test target");
    await attestTestDatabaseTarget(environment.DATABASE_URL);
    connection = createDatabaseConnection(environment);
    const identity = await connection.pool.query<{
      database_name: string;
      system_identifier: string;
    }>(
      "SELECT current_database() AS database_name, system_identifier::text FROM pg_control_system()",
    );
    if (
      identity.rows[0]?.database_name !== "emorapy_test" ||
      identity.rows[0]?.system_identifier !== systemId
    )
      throw new Error("Database identity mismatch");
    const entries = (
      JSON.parse(readFileSync("drizzle/meta/_journal.json", "utf8")) as {
        entries: Array<{ tag: string; when: number }>;
      }
    ).entries;
    const journal = await connection.pool.query<{
      hash: string;
      created_at: string;
    }>(
      "SELECT hash, created_at FROM drizzle.__drizzle_migrations ORDER BY created_at",
    );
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
      journal.rows.length !== CURRENT_TEST_MIGRATION_COUNT ||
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
    const tables = await connection.pool.query<{ table_name: string }>(
      "SELECT table_name FROM information_schema.columns WHERE table_schema='public' AND column_name='fixture_namespace'",
    );
    if (tables.rows.length !== CURRENT_TEST_NAMESPACE_TABLE_COUNT)
      throw new Error("Unexpected namespace table count");
    for (const row of tables.rows) {
      const name = row.table_name.replaceAll('"', '""');
      const found = await connection.pool.query(
        `SELECT EXISTS (SELECT 1 FROM public."${name}" WHERE fixture_namespace=$1) AS present`,
        [namespace],
      );
      if (found.rows[0]?.present) throw new Error("Namespace is not empty");
    }
  }, 30000);
  afterAll(async () => {
    await connection?.close();
  });
  it("retains stable partner cursor across source-private edits while fencing actual visible changes", async () => {
    const fixtures: Awaited<ReturnType<typeof createRegistryMemoryFixture>>[] =
      [];
    for (let i = 0; i < 8; i++) {
      const first = fixtures[0];
      fixtures.push(
        await createRegistryMemoryFixture({
          connection,
          fixtureNamespace: namespace,
          now,
          keyPrefix: `active086-registry-${i}`,
          relationshipAlreadyLinked: Boolean(first),
          ...(first ? { principals: [first.maya, first.daniel] } : {}),
        }),
      );
    }
    const first = fixtures[0]!;
    const service = createSharedMemoryService({
      database: connection.database,
      fixtureNamespace: namespace,
      now: () => now,
      decisionTokenSecret: decisionSecret,
      decisionTokenEnvironment: "test",
    } as Parameters<typeof createSharedMemoryService>[0]);
    const subjects: Array<{
      caseId: string;
      proposalId: string;
      itemId: string;
      itemVersion: number;
      version: number;
    }> = [];
    for (const [index, fixture] of fixtures.entries()) {
      const created = await service.createProposal(
        first.maya.id,
        fixture.caseId,
        {
          expectedPrivateProposalVersion:
            fixture.mayaLearning.approvedProposal.version,
          target: "case_limited_perspective",
          idempotencyKey: `reg086-${index}-create`,
        },
      );
      const proposal = created.memory.private.proposal;
      if (!proposal) throw new Error("Missing proposal");
      const approved = await service.decideProposal(
        first.maya.id,
        fixture.caseId,
        proposal.id,
        {
          expectedProposalVersion: proposal.version,
          decision: "source_approve",
          idempotencyKey: `reg086-${index}-approve`,
        },
      );
      const item = approved.memory.shared.items.find(
        (item) =>
          item.status === "active" && item.sourceUserId === first.maya.id,
      );
      if (!item) throw new Error("Missing active item");
      subjects.push({
        caseId: fixture.caseId,
        proposalId: proposal.id,
        itemId: item.id,
        itemVersion: item.version,
        version: proposal.version,
      });
    }
    const read = (
      actorUserId: string,
      cursor: string | null = null,
      collection: "shared_proposals" | "shared_memories" = "shared_proposals",
    ) =>
      readContextRegistryUsing({
        database: connection.database,
        fixtureNamespace: namespace,
        actorUserId,
        secret,
        collection,
        cursor,
        longHistoryRuntimeEnabled: false,
        now,
      });
    const initial = await read(first.daniel.id);
    expect(initial.state).toBe("verified");
    expect(initial.records).toHaveLength(6);
    expect(initial.nextCursor).toBeTruthy();
    const boundary = initial.records.at(-1)!;
    const continuation = await read(first.daniel.id, initial.nextCursor);
    expect(continuation.records).toHaveLength(2);
    const target = subjects.find(
      (subject) => subject.proposalId === continuation.records.at(-1)?.id,
    );
    if (!target) throw new Error("No non-boundary source item");
    const inventory = await read(first.daniel.id, null, "shared_memories");
    const itemRecord =
      inventory.records.find((item) => item.id === target.itemId) ??
      (inventory.nextCursor
        ? (
            await read(first.daniel.id, inventory.nextCursor, "shared_memories")
          ).records.find((item) => item.id === target.itemId)
        : undefined);
    expect(itemRecord?.version).toBe(target.itemVersion);
    await service.correctItem(first.maya.id, target.caseId, target.itemId, {
      expectedItemVersion: target.itemVersion,
      exactText: "Fictional correction before source edits.",
      idempotencyKey: "reg086-target-correct",
    });
    const during = await read(first.daniel.id);
    expect(during.records).toHaveLength(6);
    expect(during.nextCursor).toBeTruthy();
    expect(during.records.map((record) => record.id)).not.toContain(
      target.proposalId,
    );
    const baselineContinuation = await read(first.daniel.id, during.nextCursor);
    const correction = await service.getMemory(first.maya.id, target.caseId);
    let sourceVersion = correction.private.proposal?.version;
    if (!sourceVersion) throw new Error("Missing private correction");
    for (let edit = 0; edit < 2; edit++) {
      const result = await service.editProposal(
        first.maya.id,
        target.caseId,
        target.proposalId,
        {
          expectedProposalVersion: sourceVersion,
          exactText: `Fictional hidden edit ${edit}`,
          idempotencyKey: `reg086-private-edit-${edit}`,
        },
      );
      sourceVersion = result.memory.private.proposal?.version;
      if (!sourceVersion) throw new Error("Missing edited private revision");
      const page = await read(first.daniel.id);
      expect(page.nextCursor).toBe(during.nextCursor);
      expect(page.records).toEqual(during.records);
      expect(await read(first.daniel.id, during.nextCursor)).toEqual(
        baselineContinuation,
      );
    }
    await expect(read(first.maya.id, during.nextCursor)).rejects.toMatchObject({
      code: "forbidden",
    });
    await service.decideProposal(
      first.maya.id,
      target.caseId,
      target.proposalId,
      {
        expectedProposalVersion: sourceVersion,
        decision: "source_approve",
        idempotencyKey: "reg086-reapprove",
      },
    );
    const after = await read(first.daniel.id);
    const all = [
      ...after.records,
      ...(after.nextCursor
        ? (await read(first.daniel.id, after.nextCursor)).records
        : []),
    ];
    const reapproved = all.find((record) => record.id === target.proposalId);
    expect(reapproved).toBeTruthy();
    expect(reapproved).not.toHaveProperty("version");
    expect(reapproved?.sourceReference).not.toMatch(/\bv\d+\b/);
    const visibleBoundary = subjects.find(
      (subject) => subject.proposalId === boundary.id,
    );
    if (!visibleBoundary) throw new Error("Missing boundary subject");
    await service.correctItem(
      first.maya.id,
      visibleBoundary.caseId,
      visibleBoundary.itemId,
      {
        expectedItemVersion: visibleBoundary.itemVersion,
        exactText: "Fictional visible boundary correction.",
        idempotencyKey: "reg086-boundary-correct",
      },
    );
    await expect(
      read(first.daniel.id, initial.nextCursor),
    ).rejects.toMatchObject({ code: "stale_version" });
    const proof = decisionToken({
      relationshipId: (await service.getMemory(first.maya.id, target.caseId))
        .shared.relationshipId,
      caseId: target.caseId,
      proposalId: target.proposalId,
      actorId: first.daniel.id,
      version: sourceVersion,
      status: "active",
      target: "case_limited_perspective",
    });
    const accepted = await service.decideProposal(
      first.daniel.id,
      target.caseId,
      target.proposalId,
      {
        decisionToken: proof,
        decision: "acknowledge",
        idempotencyKey: "reg086-token-ack",
      } as never,
    );
    expect(accepted.receipt.idempotencyStatus).toBe("created");
  }, 120000);
});
