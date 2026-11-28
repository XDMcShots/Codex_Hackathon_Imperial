import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parseTestDatabaseEnvironment } from "@/server/config/database-environment";
import {
  createDatabaseConnection,
  type DatabaseConnection,
} from "@/server/data/database";
import { createSharedMemoryService } from "@/server/domain/memory/shared-memory-service";
import { attestTestDatabaseTarget } from "../../scripts/database/postgresql-major-attestation";
import { createRegistryMemoryFixture } from "./support/context-registry-fixture";

import { bindFictionalDatabaseScope } from "./support/fictional-database-scope";

bindFictionalDatabaseScope("active063");

const fictionalDecisionSecret =
  "active086-fictional-expiry-decision-secret-00000000000000";

describe("[ACTIVE-105] source decision replay across expiry", () => {
  const environment = parseTestDatabaseEnvironment(process.env);
  let connection: DatabaseConnection;
  beforeAll(async () => {
    if (process.env.MODEL_PROVIDER !== "fake")
      throw new Error("fictional fake model required");
    await attestTestDatabaseTarget(environment.DATABASE_URL);
    connection = createDatabaseConnection(environment);
    if (process.env.ACTIVE063_TEST_NAMESPACE) {
      const identity = await connection.pool.query<{
        system_identifier: string;
      }>("SELECT system_identifier::text FROM pg_control_system()");
      const journal = await connection.pool.query<{ count: string }>(
        "SELECT count(*)::text AS count FROM drizzle.__drizzle_migrations",
      );
      if (
        !/^active063-[a-z0-9-]+$/.test(environment.DEMO_FIXTURE_NAMESPACE) ||
        environment.DEMO_FIXTURE_NAMESPACE !==
          process.env.ACTIVE063_TEST_NAMESPACE ||
        identity.rows[0]?.system_identifier !==
          process.env.ACTIVE063_TEST_SYSTEM_ID ||
        journal.rows[0]?.count !== process.env.ACTIVE063_TEST_JOURNAL_COUNT
      )
        throw new Error("attested fictional target mismatch");
    }
  });
  afterAll(async () => {
    if (connection) await connection.close();
  });
  for (const mode of ["committed", "not-forwarded"] as const) {
    it(`${mode}: expiry distinguishes historical replay from first dispatch`, async () => {
      const namespace = `${environment.DEMO_FIXTURE_NAMESPACE}-${mode}-${randomUUID().slice(0, 8)}`;
      const tables = await connection.pool.query<{ table_name: string }>(
        "SELECT table_name FROM information_schema.columns WHERE table_schema='public' AND column_name='fixture_namespace'",
      );
      for (const row of tables.rows) {
        const name = row.table_name.replaceAll('"', '""');
        const result = await connection.pool.query(
          `SELECT EXISTS (SELECT 1 FROM public."${name}" WHERE fixture_namespace=$1) AS present`,
          [namespace],
        );
        if (result.rows[0]?.present)
          throw new Error("fixture namespace already used");
      }
      const initialTime = new Date();
      const fixture = await createRegistryMemoryFixture({
        connection,
        fixtureNamespace: namespace,
        now: initialTime,
        keyPrefix: `decision-expiry-${mode}`,
      });
      const initial = createSharedMemoryService({
        database: connection.database,
        fixtureNamespace: namespace,
        now: () => initialTime,
        decisionTokenSecret: fictionalDecisionSecret,
        decisionTokenEnvironment: "test",
      });
      const created = await initial.createProposal(
        fixture.maya.id,
        fixture.caseId,
        {
          expectedPrivateProposalVersion:
            fixture.mayaLearning.approvedProposal.version,
          target: "case_limited_perspective",
          idempotencyKey: `expiry-${mode}-create`,
        },
      );
      const proposal = created.memory.private.proposal;
      if (!proposal) throw new Error("Expected fictional proposal");
      const input = {
        expectedProposalVersion: proposal.version,
        decision: "source_approve" as const,
        idempotencyKey: `expiry-${mode}-decision`,
      };
      const partnerBefore = await initial.getMemory(
        fixture.daniel.id,
        fixture.caseId,
      );
      const committed =
        mode === "committed"
          ? await initial.decideProposal(
              fixture.maya.id,
              fixture.caseId,
              proposal.id,
              input,
            )
          : null;
      let itemId: string | undefined;
      if (committed) {
        expect(committed.receipt).toMatchObject({
          commandType: "shared_memory.decide_proposal",
          targetId: proposal.id,
          resultingVersion: proposal.version,
          idempotencyStatus: "created",
        });
        expect(committed.memory.private.proposal).toMatchObject({
          id: proposal.id,
          status: "active",
          decisionExpired: false,
        });
        const item = committed.memory.shared.items.find(
          (entry) =>
            entry.target === "case_limited_perspective" &&
            entry.status === "active",
        );
        if (!item) throw new Error("Expected active fictional item");
        itemId = item.id;
      }
      const before = await connection.pool.query(
        "select (select count(*)::int from shared_memory_proposal_decisions where fixture_namespace=$1 and proposal_id=$2) as decisions,(select count(*)::int from operation_receipts where fixture_namespace=$1 and actor_user_id=$3 and command_type='shared_memory.decide_proposal' and idempotency_key=$4) as receipts,(select count(*)::int from shared_memory_items where fixture_namespace=$1 and proposal_id=$2) as items,(select count(*)::int from model_execution_receipts where fixture_namespace=$1) as model_receipts",
        [namespace, proposal.id, fixture.maya.id, input.idempotencyKey],
      );
      const expiredAt = new Date(Date.parse(proposal.effect.expiresAt) + 1);
      const afterExpiry = createSharedMemoryService({
        database: connection.database,
        fixtureNamespace: namespace,
        now: () => expiredAt,
        decisionTokenSecret: fictionalDecisionSecret,
        decisionTokenEnvironment: "test",
      });
      if (committed) {
        const replay = await afterExpiry.decideProposal(
          fixture.maya.id,
          fixture.caseId,
          proposal.id,
          input,
        );
        expect(replay.receipt).toEqual({
          ...committed.receipt,
          idempotencyStatus: "replayed",
        });
        expect(replay.memory.private.proposal).toMatchObject({
          id: proposal.id,
          version: proposal.version,
          status: "active",
          decisionExpired: true,
        });
        expect(
          replay.memory.shared.items.find((entry) => entry.id === itemId),
        ).toMatchObject({ status: "expired", availableActions: [] });
        const partner = await afterExpiry.getMemory(
          fixture.daniel.id,
          fixture.caseId,
        );
        expect(
          partner.shared.items.find((entry) => entry.id === itemId),
        ).toMatchObject({ status: "expired", availableActions: [] });
      } else {
        await expect(
          afterExpiry.decideProposal(
            fixture.maya.id,
            fixture.caseId,
            proposal.id,
            input,
          ),
        ).rejects.toMatchObject({ code: "expired" });
        const current = await afterExpiry.getMemory(
          fixture.maya.id,
          fixture.caseId,
        );
        expect(current.private.proposal).toMatchObject({
          id: proposal.id,
          version: proposal.version,
          status: "draft",
          decisionExpired: true,
        });
        expect(current.private.availableActions).not.toContain(
          "approve_proposal",
        );
        const partner = await afterExpiry.getMemory(
          fixture.daniel.id,
          fixture.caseId,
        );
        expect(partner.shared.items).toEqual(partnerBefore.shared.items);
        expect(partner.shared.proposals).toEqual(
          partnerBefore.shared.proposals,
        );
      }
      const after = await connection.pool.query(
        "select (select count(*)::int from shared_memory_proposal_decisions where fixture_namespace=$1 and proposal_id=$2) as decisions,(select count(*)::int from operation_receipts where fixture_namespace=$1 and actor_user_id=$3 and command_type='shared_memory.decide_proposal' and idempotency_key=$4) as receipts,(select count(*)::int from shared_memory_items where fixture_namespace=$1 and proposal_id=$2) as items,(select count(*)::int from model_execution_receipts where fixture_namespace=$1) as model_receipts",
        [namespace, proposal.id, fixture.maya.id, input.idempotencyKey],
      );
      expect(before.rows).toEqual([
        {
          decisions: mode === "committed" ? 1 : 0,
          receipts: mode === "committed" ? 1 : 0,
          items: mode === "committed" ? 1 : 0,
          model_receipts: before.rows[0].model_receipts,
        },
      ]);
      expect(after.rows).toEqual(before.rows);
    }, 120_000);
  }
});
