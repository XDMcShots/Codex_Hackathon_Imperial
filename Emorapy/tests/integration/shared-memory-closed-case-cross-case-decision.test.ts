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
import { ApplicationError } from "@/shared/contracts/application-error";

import { createRegistryMemoryFixture } from "./support/context-registry-fixture";

import {
  fixtureDecisionTokens,
  readPartnerDecisionToken,
} from "./support/shared-memory-decision-fixture";

const migrationsFolder = fileURLToPath(
  new URL("../../drizzle", import.meta.url),
);

describe("[EMO-ACTIVE-078] closed Case Memory decision scope", () => {
  const environment = parseTestDatabaseEnvironment(process.env);
  const fixtureNamespace = `${environment.DEMO_FIXTURE_NAMESPACE}-memory-cross-case-${randomUUID()}`;
  const now = new Date();
  let connection: DatabaseConnection;

  beforeAll(async () => {
    connection = createDatabaseConnection(environment);
    await migrate(connection.database, { migrationsFolder });
  });

  afterAll(async () => {
    if (connection) await connection.close();
  });

  it("does not record a decision for a closed Case through a different active Case", async () => {
    const source = await createRegistryMemoryFixture({
      connection,
      fixtureNamespace,
      now,
      keyPrefix: "cross-case-source",
    });
    const other = await createRegistryMemoryFixture({
      connection,
      fixtureNamespace,
      now,
      keyPrefix: "cross-case-other",
      relationshipAlreadyLinked: true,
      principals: [source.maya, source.daniel],
    });
    expect(source.caseId).not.toBe(other.caseId);
    const cases = await connection.pool.query<{
      id: string;
      relationship_id: string;
      status: string;
    }>(
      "select id, relationship_id, status from repair_cases where fixture_namespace = $1 and id = any($2::uuid[])",
      [fixtureNamespace, [source.caseId, other.caseId]],
    );
    expect(cases.rows).toHaveLength(2);
    expect(new Set(cases.rows.map((row) => row.relationship_id)).size).toBe(1);
    expect(cases.rows.every((row) => row.status === "room_active")).toBe(true);

    const memory = createSharedMemoryService({
      ...fixtureDecisionTokens,
      database: connection.database,
      fixtureNamespace,
      now: () => now,
    });
    const created = await memory.createProposal(source.maya.id, source.caseId, {
      expectedPrivateProposalVersion:
        source.mayaLearning.approvedProposal.version,
      target: "case_limited_perspective",
      idempotencyKey: "cross-case-proposal-create",
    });
    const proposal = created.memory.private.proposal!;
    const approved = await memory.decideProposal(
      source.maya.id,
      source.caseId,
      proposal.id,
      {
        expectedProposalVersion: proposal.version,
        decision: "source_approve",
        idempotencyKey: "cross-case-source-approve",
      },
    );
    const item = approved.memory.shared.items.find(
      (entry) => entry.sourceUserId === source.maya.id,
    )!;
    expect(item).toMatchObject({ status: "active", acknowledgment: "pending" });
    const decisionToken = await readPartnerDecisionToken(
      memory,
      source.daniel.id,
      source.caseId,
      proposal.id,
    );
    const closure = createClosureService({
      database: connection.database,
      fixtureNamespace,
      now: () => now,
    });
    const beforeClose = await source.room.getRoom(
      source.maya.id,
      source.caseId,
    );
    await closure.closeCase(source.maya.id, source.caseId, {
      expectedCaseVersion: beforeClose.roomVersion,
      idempotencyKey: "cross-case-source-close",
    });
    const status = await connection.pool.query<{ id: string; status: string }>(
      "select id, status from repair_cases where fixture_namespace = $1 and id = any($2::uuid[])",
      [fixtureNamespace, [source.caseId, other.caseId]],
    );
    expect(status.rows.find((row) => row.id === source.caseId)?.status).toBe(
      "closed",
    );
    expect(status.rows.find((row) => row.id === other.caseId)?.status).toBe(
      "room_active",
    );
    const closedRead = await memory.getMemory(source.daniel.id, source.caseId);
    expect(
      closedRead.shared.items.find((entry) => entry.id === item.id),
    ).toMatchObject({
      version: item.version,
      status: "expired",
      acknowledgment: "pending",
    });
    await expect(
      memory.decideProposal(source.daniel.id, source.caseId, proposal.id, {
        decisionToken,
        decision: "acknowledge",
        idempotencyKey: "cross-case-closed-control",
      }),
    ).rejects.toMatchObject({ code: "case_closed" });

    const before = await connection.pool.query<{
      decisions: number;
      receipts: number;
      executions: number;
    }>(
      "select (select count(*)::int from shared_memory_proposal_decisions where fixture_namespace = $1 and proposal_id = $2) as decisions, (select count(*)::int from operation_receipts where fixture_namespace = $1 and target_id = $2) as receipts, (select count(*)::int from model_execution_receipts where fixture_namespace = $1) as executions",
      [fixtureNamespace, proposal.id],
    );
    let returnedReceipt: string | undefined;
    let rejected: unknown;
    try {
      const result = await memory.decideProposal(
        source.daniel.id,
        other.caseId,
        proposal.id,
        {
          decisionToken,
          decision: "acknowledge",
          idempotencyKey: "cross-case-other-attempt",
        },
      );
      returnedReceipt = result.receipt.operationId;
    } catch (error) {
      rejected = error;
    }
    expect.soft(rejected).toBeInstanceOf(ApplicationError);
    expect.soft(rejected).toMatchObject({ code: "not_found" });
    expect.soft(returnedReceipt).toBeUndefined();
    const afterRead = await memory.getMemory(source.daniel.id, source.caseId);
    expect
      .soft(afterRead.shared.items.find((entry) => entry.id === item.id))
      .toMatchObject({
        version: item.version,
        status: "expired",
        acknowledgment: "pending",
      });
    const after = await connection.pool.query<{
      decisions: number;
      receipts: number;
      executions: number;
    }>(
      "select (select count(*)::int from shared_memory_proposal_decisions where fixture_namespace = $1 and proposal_id = $2) as decisions, (select count(*)::int from operation_receipts where fixture_namespace = $1 and target_id = $2) as receipts, (select count(*)::int from model_execution_receipts where fixture_namespace = $1) as executions",
      [fixtureNamespace, proposal.id],
    );
    expect.soft(after.rows[0]).toEqual(before.rows[0]);
  }, 120_000);
});
