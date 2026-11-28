import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { attestTestDatabaseTarget } from "../../scripts/database/postgresql-major-attestation";
import { parseTestDatabaseEnvironment } from "@/server/config/database-environment";
import {
  createDatabaseConnection,
  type DatabaseConnection,
} from "@/server/data/database";
import { compileSharedMemoryForCaseUsing } from "@/server/domain/memory/shared-memory-compiler";
import { createSharedMemoryService } from "@/server/domain/memory/shared-memory-service";
import { createRegistryMemoryFixture } from "./support/context-registry-fixture";

import {
  bindFictionalDatabaseScope,
  CURRENT_TEST_MIGRATION_COUNT,
  CURRENT_TEST_NAMESPACE_TABLE_COUNT,
} from "./support/fictional-database-scope";

bindFictionalDatabaseScope("active063-reg086-withdraw-20261029");

const namespace = process.env.DEMO_FIXTURE_NAMESPACE!;
const now = new Date("2026-10-29T12:00:00.000Z");
const secret = "active086-fictional-ack-characterization-secret-000000000";
describe("[ACTIVE-086] fictional case-limited correction and withdrawal ordering", () => {
  const environment = parseTestDatabaseEnvironment(process.env);
  let connection: DatabaseConnection;
  beforeAll(async () => {
    const endpoint = new URL(environment.DATABASE_URL);
    if (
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
  it("characterizes both commit orders with distinct database pools", async () => {
    const other = createDatabaseConnection(environment);
    try {
      const first = await createRegistryMemoryFixture({
        connection,
        fixtureNamespace: namespace,
        now,
        keyPrefix: "withdraw-first",
      });
      const second = await createRegistryMemoryFixture({
        connection,
        fixtureNamespace: namespace,
        now,
        keyPrefix: "approve-first",
        relationshipAlreadyLinked: true,
        principals: [first.maya, first.daniel],
      });
      const make = (chosen: DatabaseConnection) =>
        createSharedMemoryService({
          database: chosen.database,
          fixtureNamespace: namespace,
          now: () => now,
          decisionTokenSecret: secret,
          decisionTokenEnvironment: "test",
        } as Parameters<typeof createSharedMemoryService>[0]);
      const sourceService = make(connection),
        partnerService = make(other);
      for (const [index, fixture] of [first, second].entries()) {
        const source = first.maya,
          partner = first.daniel;
        const created = await sourceService.createProposal(
          source.id,
          fixture.caseId,
          {
            expectedPrivateProposalVersion:
              fixture.mayaLearning.approvedProposal.version,
            target: "case_limited_perspective",
            idempotencyKey: `order-${index}-create`,
          },
        );
        const proposal = created.memory.private.proposal;
        if (!proposal) throw new Error("No source proposal");
        const approved = await sourceService.decideProposal(
          source.id,
          fixture.caseId,
          proposal.id,
          {
            expectedProposalVersion: proposal.version,
            decision: "source_approve",
            idempotencyKey: `order-${index}-initial-approve`,
          },
        );
        const active = approved.memory.shared.items.find(
          (item) => item.sourceUserId === source.id && item.status === "active",
        );
        if (!active) throw new Error("No initial active item");
        const corrected = await sourceService.correctItem(
          source.id,
          fixture.caseId,
          active.id,
          {
            expectedItemVersion: active.version,
            exactText: "Fictional corrected perspective",
            idempotencyKey: `order-${index}-correct`,
          },
        );
        const pending = corrected.memory.shared.items.find(
          (item) => item.id === active.id,
        );
        const current = corrected.memory.private.proposal;
        if (
          !pending ||
          pending.status !== "correction_pending" ||
          !current ||
          current.status !== "correction_pending"
        )
          throw new Error("Missing correction state");
        const partnerBefore = await partnerService.getMemory(
          partner.id,
          fixture.caseId,
        );
        expect(
          partnerBefore.shared.items.find((item) => item.id === active.id)
            ?.availableActions,
        ).toContain("withdraw");
        const scope = corrected.memory.shared.relationshipId;
        const compiled = () =>
          compileSharedMemoryForCaseUsing(
            connection.database,
            namespace,
            scope,
            fixture.caseId,
            now,
          );
        expect(
          (await compiled()).some((item) => item.itemId === active.id),
        ).toBe(false);
        const approve = {
          expectedProposalVersion: current.version,
          decision: "source_approve" as const,
          idempotencyKey: `order-${index}-approve`,
        };
        const withdraw = {
          expectedItemVersion: pending.version,
          idempotencyKey: `order-${index}-withdraw`,
        };
        if (index === 0) {
          const stopped = await partnerService.withdrawItem(
            partner.id,
            fixture.caseId,
            active.id,
            withdraw,
          );
          expect(
            stopped.memory.shared.items.find((item) => item.id === active.id)
              ?.status,
          ).toBe("withdrawn");
          expect(
            (await compiled()).some((item) => item.itemId === active.id),
          ).toBe(false);
          await expect(
            sourceService.decideProposal(
              source.id,
              fixture.caseId,
              proposal.id,
              approve,
            ),
          ).rejects.toMatchObject({ code: "invalid_transition" });
          expect(
            (await compiled()).some((item) => item.itemId === active.id),
          ).toBe(false);
          const replay = await partnerService.withdrawItem(
            partner.id,
            fixture.caseId,
            active.id,
            withdraw,
          );
          expect(replay.receipt.idempotencyStatus).toBe("replayed");
          expect(
            replay.memory.shared.items.find((item) => item.id === active.id)
              ?.status,
          ).toBe("withdrawn");
        } else {
          const firstApproval = await sourceService.decideProposal(
            source.id,
            fixture.caseId,
            proposal.id,
            approve,
          );
          expect(
            firstApproval.memory.shared.items.find(
              (item) => item.id === active.id,
            )?.status,
          ).toBe("active");
          await expect(
            partnerService.withdrawItem(
              partner.id,
              fixture.caseId,
              active.id,
              withdraw,
            ),
          ).rejects.toMatchObject({ code: "stale_version" });
          const latest = await partnerService.getMemory(
            partner.id,
            fixture.caseId,
          );
          const item = latest.shared.items.find(
            (entry) => entry.id === active.id,
          );
          if (!item) throw new Error("Missing fresh item");
          expect(item.availableActions).toContain("withdraw");
          const stopped = await partnerService.withdrawItem(
            partner.id,
            fixture.caseId,
            active.id,
            {
              expectedItemVersion: item.version,
              idempotencyKey: `order-${index}-fresh-withdraw`,
            },
          );
          expect(
            stopped.memory.shared.items.find((entry) => entry.id === active.id)
              ?.status,
          ).toBe("withdrawn");
          expect(
            (await compiled()).some((entry) => entry.itemId === active.id),
          ).toBe(false);
          const replay = await sourceService.decideProposal(
            source.id,
            fixture.caseId,
            proposal.id,
            approve,
          );
          expect(replay.receipt.idempotencyStatus).toBe("replayed");
          expect(
            replay.memory.shared.items.find((entry) => entry.id === active.id)
              ?.status,
          ).toBe("withdrawn");
          console.info("fictional approval then stale withdrawal", {
            staleCode: "stale_version",
            freshWithdrawal: "withdrawn",
            approvalReplay: replay.receipt.idempotencyStatus,
          });
        }
      }
    } finally {
      await other.close();
    }
  }, 120000);
});
