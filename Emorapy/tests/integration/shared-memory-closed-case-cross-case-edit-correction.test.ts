import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";

import { migrate } from "drizzle-orm/node-postgres/migrator";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { parseTestDatabaseEnvironment } from "@/server/config/database-environment";
import {
  createDatabaseConnection,
  type DatabaseConnection,
} from "@/server/data/database";
import { createClosureService } from "@/server/domain/closure/closure-service";
import { createSharedMemoryService } from "@/server/domain/memory/shared-memory-service";

import { createRegistryMemoryFixture } from "./support/context-registry-fixture";

const migrationsFolder = fileURLToPath(
  new URL("../../drizzle", import.meta.url),
);

describe("[EMO-ACTIVE-078] closed Case Memory edit and correction", () => {
  const environment = parseTestDatabaseEnvironment(process.env);
  let connection: DatabaseConnection;

  beforeAll(async () => {
    connection = createDatabaseConnection(environment);
    await migrate(connection.database, { migrationsFolder });
  });
  afterAll(async () => {
    if (connection) await connection.close();
  });

  async function setup(name: string) {
    const fixtureNamespace = `${environment.DEMO_FIXTURE_NAMESPACE}-${name}-${randomUUID()}`;
    const now = new Date();
    const source = await createRegistryMemoryFixture({
      connection,
      fixtureNamespace,
      now,
      keyPrefix: `${name}-source`,
    });
    const other = await createRegistryMemoryFixture({
      connection,
      fixtureNamespace,
      now,
      keyPrefix: `${name}-other`,
      relationshipAlreadyLinked: true,
      principals: [source.maya, source.daniel],
    });
    expect(source.caseId).not.toBe(other.caseId);
    const cases = await connection.pool.query<{
      relationship_id: string;
      status: string;
    }>(
      "select relationship_id, status from repair_cases where fixture_namespace = $1 and id = any($2::uuid[])",
      [fixtureNamespace, [source.caseId, other.caseId]],
    );
    expect(cases.rows).toHaveLength(2);
    expect(new Set(cases.rows.map((row) => row.relationship_id)).size).toBe(1);
    expect(cases.rows.every((row) => row.status === "room_active")).toBe(true);
    const memory = createSharedMemoryService({
      database: connection.database,
      fixtureNamespace,
      now: () => now,
    });
    const created = await memory.createProposal(source.maya.id, source.caseId, {
      expectedPrivateProposalVersion:
        source.mayaLearning.approvedProposal.version,
      target: "case_limited_perspective",
      idempotencyKey: `${name}-create`,
    });
    const proposal = created.memory.private.proposal!;
    const close = async () => {
      const room = await source.room.getRoom(source.maya.id, source.caseId);
      const closure = createClosureService({
        database: connection.database,
        fixtureNamespace,
        now: () => now,
      });
      await closure.closeCase(source.maya.id, source.caseId, {
        expectedCaseVersion: room.roomVersion,
        idempotencyKey: `${name}-close`,
      });
      const statuses = await connection.pool.query<{
        id: string;
        status: string;
      }>(
        "select id, status from repair_cases where fixture_namespace = $1 and id = any($2::uuid[])",
        [fixtureNamespace, [source.caseId, other.caseId]],
      );
      expect(
        statuses.rows.find((row) => row.id === source.caseId)?.status,
      ).toBe("closed");
      expect(statuses.rows.find((row) => row.id === other.caseId)?.status).toBe(
        "room_active",
      );
    };
    return { source, other, memory, proposal, fixtureNamespace, now, close };
  }

  it("does not edit a closed Case draft through another active Case", async () => {
    const h = await setup("edit");
    await h.close();
    const input = {
      expectedProposalVersion: h.proposal.version,
      exactText: "Fictional revised draft.",
      idempotencyKey: "edit-closed-control",
    };
    await expect(
      h.memory.editProposal(
        h.source.maya.id,
        h.source.caseId,
        h.proposal.id,
        input,
      ),
    ).rejects.toMatchObject({ code: "case_closed" });
    const readPersistedState = () =>
      connection.pool.query(
        "select current_version, current_status, (select count(*)::int from shared_memory_proposal_versions where fixture_namespace = $1 and proposal_id = $2) as proposal_versions, (select count(*)::int from operation_receipts where fixture_namespace = $1 and target_id = $2) as receipts from shared_memory_proposals where fixture_namespace = $1 and id = $2",
        [h.fixtureNamespace, h.proposal.id],
      );
    const before = await readPersistedState();
    expect(before.rows).toHaveLength(1);
    let succeeded = false;
    try {
      await h.memory.editProposal(
        h.source.maya.id,
        h.other.caseId,
        h.proposal.id,
        { ...input, idempotencyKey: "edit-through-other" },
      );
      succeeded = true;
    } catch (error) {
      expect(error).toMatchObject({ code: "not_found" });
    }
    const after = await readPersistedState();
    expect.soft(succeeded).toBe(false);
    expect.soft(after.rows).toEqual(before.rows);
  }, 120_000);

  it.each(["source", "other"] as const)(
    "characterizes correction through %s Case after closure and absolute expiry",
    async (context) => {
      const h = await setup(`correction-${context}`);
      const approved = await h.memory.decideProposal(
        h.source.maya.id,
        h.source.caseId,
        h.proposal.id,
        {
          expectedProposalVersion: h.proposal.version,
          decision: "source_approve",
          idempotencyKey: `approve-${context}`,
        },
      );
      const item = approved.memory.shared.items.find(
        (entry) => entry.sourceUserId === h.source.maya.id,
      )!;
      await h.close();
      const closed = await h.memory.getMemory(
        h.source.maya.id,
        h.source.caseId,
      );
      expect(
        closed.shared.items.find((entry) => entry.id === item.id),
      ).toMatchObject({ status: "expired", version: item.version });
      const useCase = context === "source" ? h.source.caseId : h.other.caseId;
      const expiredService = createSharedMemoryService({
        database: connection.database,
        fixtureNamespace: h.fixtureNamespace,
        now: () => new Date(item.effect.expiresAt),
      });
      await expect(
        expiredService.correctItem(h.source.maya.id, useCase, item.id, {
          expectedItemVersion: item.version,
          exactText: "Fictional expired correction.",
          idempotencyKey: `expired-${context}`,
        }),
      ).rejects.toMatchObject({ code: "expired" });
      await h.memory.correctItem(h.source.maya.id, useCase, item.id, {
        expectedItemVersion: item.version,
        exactText: "Fictional post-closure correction.",
        idempotencyKey: `correct-${context}`,
      });
      const result = await connection.pool.query(
        "select current_status, current_version from shared_memory_items where fixture_namespace = $1 and id = $2",
        [h.fixtureNamespace, item.id],
      );
      expect(result.rows[0]?.current_status).toBe("correction_pending");
      expect(Number(result.rows[0]?.current_version)).toBe(item.version + 1);
    },
    120_000,
  );
});
