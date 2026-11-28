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

bindFictionalDatabaseScope("active063-reg108-durable-20261029");

const namespace = process.env.DEMO_FIXTURE_NAMESPACE!;
const now = new Date("2026-10-29T12:00:00.000Z");
const secret = "active086-fictional-ack-characterization-secret-000000000";
describe("[ACTIVE-108] fictional durable correction and withdrawal ordering", () => {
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
  it("characterizes withdrawal-first and partner-acceptance-first across two pools", async () => {
    const other = createDatabaseConnection(environment);
    try {
      const first = await createRegistryMemoryFixture({
        connection,
        fixtureNamespace: namespace,
        now,
        keyPrefix: "durable-withdraw-first",
      });
      const second = await createRegistryMemoryFixture({
        connection,
        fixtureNamespace: namespace,
        now,
        keyPrefix: "durable-accept-first",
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
        const source = index === 0 ? first.maya : first.daniel,
          partner = index === 0 ? first.daniel : first.maya;
        const learning =
          index === 0 ? fixture.mayaLearning : fixture.danielLearning;
        const created = await sourceService.createProposal(
          source.id,
          fixture.caseId,
          {
            expectedPrivateProposalVersion: learning.approvedProposal.version,
            target: "durable_shared_fact",
            idempotencyKey: `durable-${index}-create`,
          },
        );
        const proposal = created.memory.private.proposal;
        if (!proposal) throw new Error("No source proposal");
        await sourceService.decideProposal(
          source.id,
          fixture.caseId,
          proposal.id,
          {
            expectedProposalVersion: proposal.version,
            decision: "source_approve",
            idempotencyKey: `durable-${index}-initial-source`,
          },
        );
        const initialPartner = await partnerService.getMemory(
          partner.id,
          fixture.caseId,
        );
        const initial = initialPartner.shared.proposals.find(
          (entry) => entry.id === proposal.id,
        );
        if (
          !initial?.decisionToken ||
          !initial.availableActions.includes("accept")
        )
          throw new Error("No initial partner decision token");
        const initialAcceptance = await partnerService.decideProposal(
          partner.id,
          fixture.caseId,
          proposal.id,
          {
            decisionToken: initial.decisionToken,
            decision: "accept",
            idempotencyKey: `durable-${index}-initial-partner`,
          } as never,
        );
        const active =
          initialAcceptance.memory.shared.items.find(
            (item) => item.id === initial.activeItem?.id,
          ) ??
          initialAcceptance.memory.shared.items.find(
            (item) =>
              item.sourceUserId === source.id && item.status === "active",
          );
        if (!active) throw new Error("No initial active item");
        const corrected = await sourceService.correctItem(
          source.id,
          fixture.caseId,
          active.id,
          {
            expectedItemVersion: active.version,
            exactText: "Fictional corrected durable fact",
            idempotencyKey: `durable-${index}-correct`,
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
        const sourceApproval = await sourceService.decideProposal(
          source.id,
          fixture.caseId,
          proposal.id,
          {
            expectedProposalVersion: current.version,
            decision: "source_approve",
            idempotencyKey: `durable-${index}-source-reapprove`,
          },
        );
        expect(
          sourceApproval.memory.shared.items.find(
            (item) => item.id === active.id,
          )?.status,
        ).toBe("correction_pending");
        const partnerRead = await partnerService.getMemory(
          partner.id,
          fixture.caseId,
        );
        const candidate = partnerRead.shared.proposals.find(
          (entry) => entry.id === proposal.id,
        );
        const awaitingItem = partnerRead.shared.items.find(
          (item) => item.id === active.id,
        );
        if (
          !candidate?.decisionToken ||
          candidate.status !== "awaiting_partner" ||
          !candidate.availableActions.includes("accept") ||
          !awaitingItem?.availableActions.includes("withdraw")
        )
          throw new Error("Missing concurrent partner authority");
        const scope = partnerRead.shared.relationshipId;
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
        const accept = {
          decisionToken: candidate.decisionToken,
          decision: "accept" as const,
          idempotencyKey: `durable-${index}-partner-accept`,
        };
        const withdraw = {
          expectedItemVersion: awaitingItem.version,
          idempotencyKey: `durable-${index}-withdraw`,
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
            partnerService.decideProposal(
              partner.id,
              fixture.caseId,
              proposal.id,
              accept as never,
            ),
          ).rejects.toMatchObject({ code: "invalid_transition" });
          expect(
            (await compiled()).some((entry) => entry.itemId === active.id),
          ).toBe(false);
          const replay = await partnerService.withdrawItem(
            partner.id,
            fixture.caseId,
            active.id,
            withdraw,
          );
          expect(replay.receipt.idempotencyStatus).toBe("replayed");
          expect
            .soft(
              replay.memory.shared.items.find((entry) => entry.id === active.id)
                ?.status,
            )
            .toBe("withdrawn");
        } else {
          const accepted = await partnerService.decideProposal(
            partner.id,
            fixture.caseId,
            proposal.id,
            accept as never,
          );
          expect(accepted.receipt.idempotencyStatus).toBe("created");
          expect(
            accepted.memory.shared.items.find((entry) => entry.id === active.id)
              ?.status,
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
              idempotencyKey: `durable-${index}-fresh-withdraw`,
            },
          );
          expect(
            stopped.memory.shared.items.find((entry) => entry.id === active.id)
              ?.status,
          ).toBe("withdrawn");
          expect(
            (await compiled()).some((entry) => entry.itemId === active.id),
          ).toBe(false);
          const replay = await partnerService.decideProposal(
            partner.id,
            fixture.caseId,
            proposal.id,
            accept as never,
          );
          expect(replay.receipt.idempotencyStatus).toBe("replayed");
          expect(
            replay.memory.shared.items.find((entry) => entry.id === active.id)
              ?.status,
          ).toBe("withdrawn");
        }
      }
    } finally {
      await other.close();
    }
  }, 120000);
});
