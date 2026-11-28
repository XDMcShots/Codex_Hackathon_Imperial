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
  CURRENT_TEST_NAMESPACE_TABLE_COUNT,
} from "./support/fictional-database-scope";

bindFictionalDatabaseScope("active063-reg106");

const namespace = process.env.DEMO_FIXTURE_NAMESPACE ?? "";
const now = new Date("2026-10-29T12:00:00.000Z");
const secret = "active086-fictional-ack-characterization-secret-000000000";
describe("[ACTIVE-106] fictional rejected durable correction characterization", () => {
  const environment = parseTestDatabaseEnvironment(process.env);
  let connection: DatabaseConnection;
  beforeAll(async () => {
    const endpoint = new URL(environment.DATABASE_URL);
    if (
      environment.DEMO_FIXTURE_NAMESPACE !== namespace ||
      !/^active063-reg106-[a-z0-9-]+$/.test(namespace) ||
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
      entries.length !== Number(process.env.ACTIVE063_TEST_JOURNAL_COUNT) ||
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
  it("characterizes rejection, withdrawal and expiry for both roles", async () => {
    const first = await createRegistryMemoryFixture({
      connection,
      fixtureNamespace: namespace,
      now,
      keyPrefix: "106-first",
    });
    const fixtures = [first];
    for (const key of ["106-second", "106-expiry"]) {
      fixtures.push(
        await createRegistryMemoryFixture({
          connection,
          fixtureNamespace: namespace,
          now,
          keyPrefix: key,
          relationshipAlreadyLinked: true,
          principals: [first.maya, first.daniel],
        }),
      );
    }
    let clock = now;
    const memory = createSharedMemoryService({
      database: connection.database,
      fixtureNamespace: namespace,
      now: () => clock,
      decisionTokenSecret: secret,
      decisionTokenEnvironment: "test",
    } as Parameters<typeof createSharedMemoryService>[0]);
    for (const [index, fixture] of fixtures.entries()) {
      clock = now;
      const source = index % 2 === 0 ? first.maya : first.daniel;
      const partner = index % 2 === 0 ? first.daniel : first.maya;
      const learning =
        index % 2 === 0 ? fixture.mayaLearning : fixture.danielLearning;
      const created = await memory.createProposal(source.id, fixture.caseId, {
        expectedPrivateProposalVersion: learning.approvedProposal.version,
        target: "durable_shared_fact",
        idempotencyKey: `106-${index}-create`,
      });
      const proposal = created.memory.private.proposal;
      if (!proposal) throw new Error("No proposal");
      await memory.decideProposal(source.id, fixture.caseId, proposal.id, {
        expectedProposalVersion: proposal.version,
        decision: "source_approve",
        idempotencyKey: `106-${index}-initial-approve`,
      });
      const partnerRead = await memory.getMemory(partner.id, fixture.caseId);
      const partnerProposal = partnerRead.shared.proposals.find(
        (p) => p.id === proposal.id,
      );
      if (!partnerProposal?.decisionToken) throw new Error("No partner token");
      const accepted = await memory.decideProposal(
        partner.id,
        fixture.caseId,
        proposal.id,
        {
          decisionToken: partnerProposal.decisionToken,
          decision: "accept",
          idempotencyKey: `106-${index}-initial-accept`,
        } as never,
      );
      const linked = await connection.pool.query<{ id: string }>(
        "SELECT id FROM shared_memory_items WHERE fixture_namespace=$1 AND proposal_id=$2",
        [namespace, proposal.id],
      );
      const item = accepted.memory.shared.items.find(
        (i) => i.id === linked.rows[0]?.id,
      );
      if (!item) throw new Error("No accepted item");
      if (index === 2) {
        clock = new Date(item.effect.expiresAt);
        await expect(
          memory.correctItem(partner.id, fixture.caseId, item.id, {
            expectedItemVersion: item.version,
            exactText: "Fictional expired correction",
            idempotencyKey: "106-active-expired-correction",
          }),
        ).rejects.toMatchObject({ code: "expired" });
        clock = now;
      }
      const modelBefore = await connection.pool.query(
        "SELECT receipt_id FROM model_execution_receipts WHERE fixture_namespace=$1 ORDER BY receipt_id",
        [namespace],
      );
      const correction = await memory.correctItem(
        partner.id,
        fixture.caseId,
        item.id,
        {
          expectedItemVersion: item.version,
          exactText: "Fictional rejected correction",
          idempotencyKey: `106-${index}-correction`,
        },
      );
      const pending = correction.memory.shared.items.find(
        (i) => i.id === item.id,
      );
      const sourceView = await memory.getMemory(source.id, fixture.caseId);
      const sourceProposal = sourceView.private.proposal;
      if (!pending || !sourceProposal) throw new Error("No pending correction");
      const compiled = () =>
        compileSharedMemoryForCaseUsing(
          connection.database,
          namespace,
          correction.memory.shared.relationshipId,
          fixture.caseId,
          clock,
        );
      expect((await compiled()).some((i) => i.itemId === item.id)).toBe(false);
      const partnerBefore = await memory.getMemory(partner.id, fixture.caseId);
      expect(
        partnerBefore.shared.proposals.find((p) => p.id === proposal.id),
      ).toMatchObject({
        projection: "own_submitted_correction",
        status: "correction_pending",
      });
      const eventCount = async () =>
        (
          await connection.pool.query<{ count: number }>(
            "SELECT count(*)::int AS count FROM room_domain_events WHERE fixture_namespace=$1 AND case_id=$2 AND event_type='room_shared_memory.changed'",
            [namespace, fixture.caseId],
          )
        ).rows[0]!.count;
      const beforeEvents = await eventCount();
      const reject = {
        expectedProposalVersion: sourceProposal.version,
        decision: "source_reject" as const,
        idempotencyKey: `106-${index}-reject`,
      };
      const rejected = await memory.decideProposal(
        source.id,
        fixture.caseId,
        proposal.id,
        reject,
      );
      expect(rejected.receipt.idempotencyStatus).toBe("created");
      expect(rejected.memory.private.proposal).toMatchObject({
        id: proposal.id,
        version: sourceProposal.version,
        status: "rejected",
      });
      expect(await eventCount()).toBe(beforeEvents + 1);
      const partnerAfter = await memory.getMemory(partner.id, fixture.caseId);
      expect(
        partnerAfter.shared.proposals.find((p) => p.id === proposal.id),
      ).toBeUndefined();
      expect(
        partnerAfter.shared.items.find((i) => i.id === item.id),
      ).toMatchObject({
        status: "correction_pending",
        version: pending.version,
        availableActions: ["withdraw"],
      });
      expect(rejected.memory.private.availableActions).not.toContain(
        "approve_proposal",
      );
      expect(rejected.memory.private.availableActions).not.toContain(
        "edit_proposal",
      );
      expect(rejected.memory.private.availableActions).not.toContain(
        "create_proposal",
      );
      expect((await compiled()).some((i) => i.itemId === item.id)).toBe(false);
      const replay = await memory.decideProposal(
        source.id,
        fixture.caseId,
        proposal.id,
        reject,
      );
      expect(replay.receipt.idempotencyStatus).toBe("replayed");
      expect(replay.receipt.operationId).toBe(rejected.receipt.operationId);
      const correctionReplay = await memory.correctItem(
        partner.id,
        fixture.caseId,
        item.id,
        {
          expectedItemVersion: item.version,
          exactText: "Fictional rejected correction",
          idempotencyKey: `106-${index}-correction`,
        },
      );
      expect(correctionReplay.receipt.idempotencyStatus).toBe("replayed");
      expect(correctionReplay.receipt.operationId).toBe(
        correction.receipt.operationId,
      );
      expect(
        correctionReplay.memory.shared.items.find((i) => i.id === item.id)
          ?.status,
      ).toBe("correction_pending");
      expect(await eventCount()).toBe(beforeEvents + 1);
      const state = () =>
        connection.pool.query(
          "SELECT p.current_status, p.current_version, i.current_status item_status, i.current_version item_version, (SELECT count(*)::int FROM shared_memory_proposal_decisions d WHERE d.fixture_namespace=$1 AND d.proposal_id=p.id) decisions, (SELECT count(*)::int FROM operation_receipts r WHERE r.fixture_namespace=$1 AND r.target_id IN (p.id,i.id)) receipts, (SELECT count(*)::int FROM shared_memory_item_versions v WHERE v.fixture_namespace=$1 AND v.item_id=i.id) versions FROM shared_memory_proposals p JOIN shared_memory_items i ON i.proposal_id=p.id AND i.fixture_namespace=p.fixture_namespace WHERE p.fixture_namespace=$1 AND p.id=$2",
          [namespace, proposal.id],
        );
      const before = await state();
      for (const actor of [source, partner])
        await expect(
          memory.correctItem(actor.id, fixture.caseId, item.id, {
            expectedItemVersion: pending.version,
            exactText: "Another fictional wording",
            idempotencyKey: `106-${index}-${actor.id}-recorrect`,
          }),
        ).rejects.toMatchObject({ code: "stale_version" });
      await expect(
        memory.decideProposal(source.id, fixture.caseId, proposal.id, {
          expectedProposalVersion: sourceProposal.version,
          decision: "source_approve",
          idempotencyKey: `106-${index}-reapprove`,
        }),
      ).rejects.toMatchObject({ code: "invalid_transition" });
      await expect(
        memory.editProposal(source.id, fixture.caseId, proposal.id, {
          expectedProposalVersion: sourceProposal.version,
          exactText: "Fictional revision after rejection",
          idempotencyKey: `106-${index}-edit-rejected`,
        }),
      ).rejects.toMatchObject({ code: "stale_version" });
      await expect(
        memory.createProposal(source.id, fixture.caseId, {
          expectedPrivateProposalVersion: learning.approvedProposal.version,
          target: "durable_shared_fact",
          idempotencyKey: `106-${index}-recreate`,
        }),
      ).rejects.toMatchObject({ code: "invalid_transition" });
      expect((await state()).rows).toEqual(before.rows);
      expect(await eventCount()).toBe(beforeEvents + 1);
      if (index < 2) {
        const actor = index === 0 ? source : partner;
        const withdrawal = {
          expectedItemVersion: pending.version,
          idempotencyKey: `106-${index}-withdraw`,
        };
        const stopped = await memory.withdrawItem(
          actor.id,
          fixture.caseId,
          item.id,
          withdrawal,
        );
        expect(stopped.receipt.idempotencyStatus).toBe("created");
        expect(
          stopped.memory.shared.items.find((i) => i.id === item.id)?.status,
        ).toBe("withdrawn");
        expect((await compiled()).some((i) => i.itemId === item.id)).toBe(
          false,
        );
        const afterWithdraw = await state();
        expect(
          (
            await memory.withdrawItem(
              actor.id,
              fixture.caseId,
              item.id,
              withdrawal,
            )
          ).receipt.idempotencyStatus,
        ).toBe("replayed");
        expect((await state()).rows).toEqual(afterWithdraw.rows);
        await expect(
          memory.createProposal(source.id, fixture.caseId, {
            expectedPrivateProposalVersion: learning.approvedProposal.version,
            target: "durable_shared_fact",
            idempotencyKey: `106-${index}-recreate-after-withdraw`,
          }),
        ).rejects.toMatchObject({ code: "invalid_transition" });
      } else {
        clock = new Date(pending.effect.expiresAt);
        const expiredRead = await memory.getMemory(partner.id, fixture.caseId);
        expect(
          expiredRead.shared.items.find((i) => i.id === item.id),
        ).toMatchObject({ status: "expired", availableActions: [] });
        expect((await compiled()).some((i) => i.itemId === item.id)).toBe(
          false,
        );
        const expiryState = await state();
        const attempt = await memory
          .withdrawItem(partner.id, fixture.caseId, item.id, {
            expectedItemVersion: pending.version,
            idempotencyKey: "106-expired-withdraw",
          })
          .then(
            () => "accepted",
            (error: {
              code?: string;
              constraint?: string;
              cause?: { code?: string; constraint?: string };
            }) => ({
              code: error.code ?? error.cause?.code,
              constraint: error.constraint ?? error.cause?.constraint,
            }),
          );
        console.info("fictional exact-expiry withdrawal result", attempt);
        expect(attempt).toMatchObject({ code: "expired" });
        await expect(
          memory.correctItem(partner.id, fixture.caseId, item.id, {
            expectedItemVersion: pending.version,
            exactText: "Fictional expired pending correction",
            idempotencyKey: "106-expired-pending-correction",
          }),
        ).rejects.toMatchObject({ code: "stale_version" });
        await expect(
          memory.decideProposal(source.id, fixture.caseId, proposal.id, {
            expectedProposalVersion: sourceProposal.version,
            decision: "source_approve",
            idempotencyKey: "106-expired-rejected-approval",
          }),
        ).rejects.toMatchObject({ code: "invalid_transition" });
        expect((await state()).rows).toEqual(expiryState.rows);
        expect(await eventCount()).toBe(beforeEvents + 1);
      }
      expect(
        (
          await connection.pool.query(
            "SELECT receipt_id FROM model_execution_receipts WHERE fixture_namespace=$1 ORDER BY receipt_id",
            [namespace],
          )
        ).rows,
      ).toEqual(modelBefore.rows);
    }
  }, 120000);
});
