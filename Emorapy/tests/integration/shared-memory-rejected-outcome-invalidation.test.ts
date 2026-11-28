import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";

import { migrate } from "drizzle-orm/node-postgres/migrator";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { parseTestDatabaseEnvironment } from "@/server/config/database-environment";
import {
  createDatabaseConnection,
  type DatabaseConnection,
} from "@/server/data/database";
import { createSharedMemoryService } from "@/server/domain/memory/shared-memory-service";

import { createRegistryMemoryFixture } from "./support/context-registry-fixture";

import {
  fixtureDecisionTokens,
  readPartnerDecisionToken,
} from "./support/shared-memory-decision-fixture";

const migrationsFolder = fileURLToPath(
  new URL("../../drizzle", import.meta.url),
);

describe("[EMO-ACTIVE-071] outcome invalidation of rejected correction items", () => {
  const environment = parseTestDatabaseEnvironment(process.env);
  const namespace = `${environment.DEMO_FIXTURE_NAMESPACE}-rejected-outcome-${randomUUID()}`;
  const now = new Date();
  let connection: DatabaseConnection;

  beforeAll(async () => {
    connection = createDatabaseConnection(environment);
    await migrate(connection.database, { migrationsFolder });
  });

  afterAll(async () => {
    if (connection) await connection.close();
  });

  it.each(["source_reject", "partner_decline", "awaiting_partner"] as const)(
    "publishes the item invalidation after %s",
    async (scenario) => {
      const fixtureNamespace = `${namespace}-${scenario}`;
      const fixture = await createRegistryMemoryFixture({
        connection,
        fixtureNamespace,
        now,
        keyPrefix: `outcome-invalidation-${scenario}`,
      });
      const memory = createSharedMemoryService({
        ...fixtureDecisionTokens,
        database: connection.database,
        fixtureNamespace,
        now: () => now,
      });
      const created = await memory.createProposal(
        fixture.maya.id,
        fixture.caseId,
        {
          expectedPrivateProposalVersion:
            fixture.mayaLearning.approvedProposal.version,
          target: "durable_shared_fact",
          idempotencyKey: `outcome-${scenario}-create`,
        },
      );
      const proposal = created.memory.private.proposal!;
      await memory.decideProposal(
        fixture.maya.id,
        fixture.caseId,
        proposal.id,
        {
          expectedProposalVersion: proposal.version,
          decision: "source_approve",
          idempotencyKey: `outcome-${scenario}-approve`,
        },
      );
      const active = await memory.decideProposal(
        fixture.daniel.id,
        fixture.caseId,
        proposal.id,
        {
          decisionToken: await readPartnerDecisionToken(
            memory,
            fixture.daniel.id,
            fixture.caseId,
            proposal.id,
          ),
          decision: "accept",
          idempotencyKey: `outcome-${scenario}-accept`,
        },
      );
      const item = active.memory.shared.items.find(
        (row) => row.sourceUserId === fixture.maya.id,
      )!;
      expect(item.status).toBe("active");
      const corrected = await memory.correctItem(
        fixture.maya.id,
        fixture.caseId,
        item.id,
        {
          expectedItemVersion: item.version,
          exactText: "Fictional corrected shared fact.",
          idempotencyKey: `outcome-${scenario}-correct`,
        },
      );
      const correction = corrected.memory.private.proposal!;
      expect(correction.status).toBe("correction_pending");
      if (scenario === "source_reject") {
        await memory.decideProposal(
          fixture.maya.id,
          fixture.caseId,
          proposal.id,
          {
            expectedProposalVersion: correction.version,
            decision: "source_reject",
            idempotencyKey: `outcome-${scenario}-reject`,
          },
        );
      } else {
        await memory.decideProposal(
          fixture.maya.id,
          fixture.caseId,
          proposal.id,
          {
            expectedProposalVersion: correction.version,
            decision: "source_approve",
            idempotencyKey: `outcome-${scenario}-reapprove`,
          },
        );
        if (scenario === "partner_decline") {
          await memory.decideProposal(
            fixture.daniel.id,
            fixture.caseId,
            proposal.id,
            {
              decisionToken: await readPartnerDecisionToken(
                memory,
                fixture.daniel.id,
                fixture.caseId,
                proposal.id,
              ),
              decision: "decline",
              idempotencyKey: `outcome-${scenario}-decline`,
            },
          );
        }
      }

      const beforeRead = await memory.getMemory(
        fixture.daniel.id,
        fixture.caseId,
      );
      expect(
        beforeRead.shared.items.find((row) => row.id === item.id),
      ).toMatchObject({
        version: item.version + 1,
        status: "correction_pending",
      });
      const storedProposal = await connection.pool.query<{
        current_status: string;
      }>(
        "select current_status from shared_memory_proposals where fixture_namespace = $1 and id = $2",
        [fixtureNamespace, proposal.id],
      );
      expect(storedProposal.rows[0]?.current_status).toBe(
        scenario === "awaiting_partner" ? "awaiting_partner" : "rejected",
      );
      const beforeRoom = await fixture.room.getRoom(
        fixture.daniel.id,
        fixture.caseId,
      );
      const beforeEvents = await connection.pool.query<{ count: number }>(
        "select count(*)::int as count from room_domain_events where fixture_namespace = $1 and case_id = $2 and event_type = 'room_shared_memory.changed'",
        [fixtureNamespace, fixture.caseId],
      );

      const outcomeInput = {
        action: "submit",
        expectedOutcomeVersion: fixture.mayaLearning.outcome.version,
        expectedPromptSchemaVersion: "private_outcome_v1",
        answers: {
          feltHeard: "yes",
          accurateRepresentation: "partly",
          agreementRealistic: "yes",
          activityEffect: "helped",
          communicationBehavior: "yes",
          privateReflection: "Fictional updated private reflection.",
          shareableInsightDraft: "Fictional updated source outcome.",
          privateSupportRequested: false,
        },
        idempotencyKey: `outcome-${scenario}-source-change`,
      } as const;
      const outcome = await fixture.mayaLearning.outcomes.write(
        fixture.maya.id,
        fixture.caseId,
        outcomeInput,
      );
      const afterRead = await memory.getMemory(
        fixture.daniel.id,
        fixture.caseId,
      );
      expect(
        afterRead.shared.items.find((row) => row.id === item.id),
      ).toMatchObject({
        version: item.version + 2,
        status: "invalidated",
      });
      const afterRoom = await fixture.room.getRoom(
        fixture.daniel.id,
        fixture.caseId,
      );
      const afterEvents = await connection.pool.query<{
        count: number;
        matched: number;
      }>(
        "select count(*)::int as count, count(*) filter (where invalidation_operation_id = $3)::int as matched from room_domain_events where fixture_namespace = $1 and case_id = $2 and event_type = 'room_shared_memory.changed'",
        [fixtureNamespace, fixture.caseId, outcome.receipt.operationId],
      );
      expect.soft(afterRoom.roomVersion).toBe(beforeRoom.roomVersion + 1);
      expect
        .soft(afterEvents.rows[0]?.count)
        .toBe(beforeEvents.rows[0]!.count + 1);
      expect.soft(afterEvents.rows[0]?.matched).toBe(1);

      const replay = await fixture.mayaLearning.outcomes.write(
        fixture.maya.id,
        fixture.caseId,
        outcomeInput,
      );
      expect(replay.receipt).toMatchObject({
        operationId: outcome.receipt.operationId,
        idempotencyStatus: "replayed",
      });
      expect(
        (await fixture.room.getRoom(fixture.daniel.id, fixture.caseId))
          .roomVersion,
      ).toBe(afterRoom.roomVersion);
      const replayEvents = await connection.pool.query<{ count: number }>(
        "select count(*)::int as count from room_domain_events where fixture_namespace = $1 and case_id = $2 and event_type = 'room_shared_memory.changed'",
        [fixtureNamespace, fixture.caseId],
      );
      expect(replayEvents.rows[0]?.count).toBe(afterEvents.rows[0]?.count);
      expect(
        (
          await memory.getMemory(fixture.daniel.id, fixture.caseId)
        ).shared.items.find((row) => row.id === item.id),
      ).toMatchObject({ version: item.version + 2, status: "invalidated" });
    },
    120_000,
  );
});
