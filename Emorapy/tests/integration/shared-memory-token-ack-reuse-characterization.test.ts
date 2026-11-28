import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { attestTestDatabaseTarget } from "../../scripts/database/postgresql-major-attestation";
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
const now = new Date("2026-10-29T12:00:00.000Z");
const secret = "active086-fictional-ack-characterization-secret-000000000";
describe("[ACTIVE-086] fictional case-limited token reuse characterization", () => {
  const environment = parseTestDatabaseEnvironment(process.env);
  let connection: DatabaseConnection;
  beforeAll(async () => {
    const endpoint = new URL(environment.DATABASE_URL);
    if (
      !/^active063-[a-z0-9-]+$/.test(namespace) ||
      environment.DEMO_FIXTURE_NAMESPACE !== namespace ||
      process.env.ACTIVE063_TEST_NAMESPACE !== namespace ||
      process.env.APP_ENV !== "test" ||
      process.env.MODEL_PROVIDER !== "fake" ||
      endpoint.hostname !== "127.0.0.1" ||
      endpoint.pathname !== "/emorapy_test"
    )
      throw new Error("Unexpected fictional target");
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
      identity.rows[0]?.system_identifier !==
        process.env.ACTIVE063_TEST_SYSTEM_ID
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
    for (const table of tables.rows) {
      const name = table.table_name.replaceAll('"', '""');
      const result = await connection.pool.query(
        `SELECT EXISTS (SELECT 1 FROM public."${name}" WHERE fixture_namespace=$1) AS present`,
        [namespace],
      );
      if (result.rows[0]?.present) throw new Error("Namespace already used");
    }
  }, 30000);
  afterAll(async () => {
    await connection?.close();
  });
  it("characterizes new-key reuse after acknowledgment and preserves exact-key replay", async () => {
    const first = await createRegistryMemoryFixture({
      connection,
      fixtureNamespace: namespace,
      now,
      keyPrefix: "reg086-ack-first",
    });
    const second = await createRegistryMemoryFixture({
      connection,
      fixtureNamespace: namespace,
      now,
      keyPrefix: "reg086-ack-second",
      relationshipAlreadyLinked: true,
      principals: [first.maya, first.daniel],
    });
    const service = createSharedMemoryService({
      database: connection.database,
      fixtureNamespace: namespace,
      now: () => now,
      decisionTokenSecret: secret,
      decisionTokenEnvironment: "test",
    } as Parameters<typeof createSharedMemoryService>[0]);
    for (const [index, fixture, source, partner, learning] of [
      [0, first, first.maya, first.daniel, first.mayaLearning],
      [1, second, second.daniel, second.maya, second.danielLearning],
    ] as const) {
      const created = await service.createProposal(source.id, fixture.caseId, {
        expectedPrivateProposalVersion: learning.approvedProposal.version,
        target: "case_limited_perspective",
        idempotencyKey: `reg086-ack-${index}-create`,
      });
      const proposal = created.memory.private.proposal;
      if (!proposal) throw new Error("Missing source proposal");
      const proposalId = proposal.id;
      await service.decideProposal(source.id, fixture.caseId, proposal.id, {
        expectedProposalVersion: proposal.version,
        decision: "source_approve",
        idempotencyKey: `reg086-ack-${index}-approve`,
      });
      const beforeRead = await service.getMemory(partner.id, fixture.caseId);
      const visible = beforeRead.shared.proposals.find(
        (entry) => entry.id === proposal.id,
      );
      if (
        !visible?.decisionToken ||
        !visible.activeItem ||
        !visible.availableActions.includes("acknowledge")
      )
        throw new Error("Missing authorized acknowledgment");
      const token = visible.decisionToken;
      const body = {
        decisionToken: token,
        decision: "acknowledge" as const,
        idempotencyKey: `reg086-ack-${index}-decision`,
      };
      const committed = await service.decideProposal(
        partner.id,
        fixture.caseId,
        proposal.id,
        body as never,
      );
      expect(committed.receipt.idempotencyStatus).toBe("created");
      async function state() {
        const result = await connection.pool.query<{
          decisions: string;
          items: string;
          item_version: string;
          receipts: string;
        }>(
          `SELECT (SELECT count(*)::text FROM shared_memory_proposal_decisions WHERE fixture_namespace=$1 AND proposal_id=$2) AS decisions, (SELECT count(*)::text FROM shared_memory_item_versions WHERE fixture_namespace=$1 AND item_id=$3) AS items, (SELECT current_version::text FROM shared_memory_items WHERE fixture_namespace=$1 AND id=$3) AS item_version, (SELECT count(*)::text FROM operation_receipts WHERE fixture_namespace=$1 AND actor_user_id=$4 AND command_type='shared_memory.decide_proposal' AND target_id=$2) AS receipts`,
          [namespace, proposalId, visible!.activeItem!.id, partner.id],
        );
        return result.rows[0];
      }
      const committedState = await state();
      const partnerRead = await service.getMemory(partner.id, fixture.caseId);
      const sourceRead = await service.getMemory(source.id, fixture.caseId);
      expect(
        partnerRead.shared.proposals.some((entry) => entry.id === proposal.id),
      ).toBe(false);
      expect(sourceRead.private.proposal?.id).toBe(proposal.id);
      await expect(
        service.decideProposal(source.id, fixture.caseId, proposal.id, {
          ...body,
          idempotencyKey: `reg086-ack-${index}-wrong-actor`,
        } as never),
      ).rejects.toMatchObject({ code: "invalid_request" });
      expect(await state()).toEqual(committedState);
      const wrongToken =
        token === `sm1.${"A".repeat(43)}`
          ? `sm1.${"B".repeat(43)}`
          : `sm1.${"A".repeat(43)}`;
      await expect(
        service.decideProposal(partner.id, fixture.caseId, proposal.id, {
          ...body,
          decisionToken: wrongToken,
          idempotencyKey: `reg086-ack-${index}-wrong-token`,
        } as never),
      ).rejects.toMatchObject({ code: "stale_version" });
      expect(await state()).toEqual(committedState);
      let observed: {
        name: string;
        code: string | null;
        causeCode: string | null;
      } | null = null;
      try {
        await service.decideProposal(partner.id, fixture.caseId, proposal.id, {
          ...body,
          idempotencyKey: `reg086-ack-${index}-new-key`,
        } as never);
      } catch (error) {
        const e = error as {
          name?: string;
          code?: string;
          cause?: { code?: string };
        };
        observed = {
          name: e.name ?? "unknown",
          code: e.code ?? null,
          causeCode: e.cause?.code ?? null,
        };
      }
      console.info("fictional token reuse", index, observed);
      expect.soft(observed?.code).toBe("invalid_transition");
      expect(await state()).toEqual(committedState);
      const replay = await service.decideProposal(
        partner.id,
        fixture.caseId,
        proposal.id,
        body as never,
      );
      expect(replay.receipt.idempotencyStatus).toBe("replayed");
      expect(replay.receipt.operationId).toBe(committed.receipt.operationId);
      expect(await state()).toEqual(committedState);
    }
  }, 120000);
});
