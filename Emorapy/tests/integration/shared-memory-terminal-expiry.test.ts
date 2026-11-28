import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";

import { eq } from "drizzle-orm";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { readContextRegistryUsing } from "@/server/application/context-registry";
import { parseTestDatabaseEnvironment } from "@/server/config/database-environment";
import {
  createDatabaseConnection,
  type DatabaseConnection,
} from "@/server/data/database";
import { sharedMemoryItems } from "@/server/data/schema";
import { createSharedMemoryService } from "@/server/domain/memory/shared-memory-service";

import { createRegistryMemoryFixture } from "./support/context-registry-fixture";

import {
  fixtureDecisionTokens,
  readPartnerDecisionToken,
} from "./support/shared-memory-decision-fixture";

const migrationsFolder = fileURLToPath(
  new URL("../../drizzle", import.meta.url),
);
const initialTime = new Date("2026-07-20T23:00:00.000Z");

describe("shared memory terminal status after expiry", () => {
  let connection: DatabaseConnection;
  const environment = parseTestDatabaseEnvironment(process.env);

  beforeAll(async () => {
    connection = createDatabaseConnection(environment);
    await migrate(connection.database, { migrationsFolder });
  });
  afterAll(async () => {
    if (connection) await connection.close();
  });

  it.each(["withdrawn", "invalidated"] as const)(
    "[ACTIVE-071] retains the %s operation in item and metadata readbacks after expiry",
    async (terminalStatus) => {
      const fixtureNamespace = `${environment.DEMO_FIXTURE_NAMESPACE}-${randomUUID()}`;
      const fixture = await createRegistryMemoryFixture({
        connection,
        fixtureNamespace,
        now: initialTime,
        keyPrefix: `terminal-expiry-${terminalStatus}`,
      });
      const shared = createSharedMemoryService({
        ...fixtureDecisionTokens,
        database: connection.database,
        fixtureNamespace,
        now: () => initialTime,
      });
      const created = await shared.createProposal(
        fixture.maya.id,
        fixture.caseId,
        {
          expectedPrivateProposalVersion:
            fixture.mayaLearning.approvedProposal.version,
          target: "durable_shared_fact",
          idempotencyKey: `terminal-expiry-${terminalStatus}-create`,
        },
      );
      const proposal = created.memory.private.proposal;
      if (!proposal) throw new Error("Expected private proposal.");
      await shared.decideProposal(
        fixture.maya.id,
        fixture.caseId,
        proposal.id,
        {
          expectedProposalVersion: proposal.version,
          decision: "source_approve",
          idempotencyKey: `terminal-expiry-${terminalStatus}-source-approve`,
        },
      );
      const accepted = await shared.decideProposal(
        fixture.daniel.id,
        fixture.caseId,
        proposal.id,
        {
          decisionToken: await readPartnerDecisionToken(
            shared,
            fixture.daniel.id,
            fixture.caseId,
            proposal.id,
          ),
          decision: "accept",
          idempotencyKey: `terminal-expiry-${terminalStatus}-accept`,
        },
      );
      const item = accepted.memory.shared.items.find(
        (entry) => entry.status === "active",
      );
      if (!item) throw new Error("Expected active item.");

      if (terminalStatus === "withdrawn") {
        const withdrawn = await shared.withdrawItem(
          fixture.maya.id,
          fixture.caseId,
          item.id,
          {
            expectedItemVersion: item.version,
            idempotencyKey: "terminal-expiry-withdraw-item",
          },
        );
        expect(
          withdrawn.memory.shared.items.find((entry) => entry.id === item.id)
            ?.status,
        ).toBe("withdrawn");
      } else {
        await fixture.mayaLearning.outcomes.write(
          fixture.maya.id,
          fixture.caseId,
          {
            action: "submit",
            expectedOutcomeVersion: fixture.mayaLearning.outcome.version,
            expectedPromptSchemaVersion: "private_outcome_v1",
            answers: {
              feltHeard: "yes",
              accurateRepresentation: "partly",
              agreementRealistic: "yes",
              activityEffect: "helped",
              communicationBehavior: "yes",
              privateReflection: "FICTIONAL_CORRECTED_PRIVATE_OUTCOME",
              shareableInsightDraft: "A corrected fictional source.",
              privateSupportRequested: false,
            },
            idempotencyKey: "terminal-expiry-invalidate-source",
          },
        );
      }
      const [persisted] = await connection.database
        .select({ status: sharedMemoryItems.currentStatus })
        .from(sharedMemoryItems)
        .where(eq(sharedMemoryItems.id, item.id));
      expect(persisted?.status).toBe(terminalStatus);
      const afterExpiry = new Date(Date.parse(item.effect.expiresAt) + 1);
      const expiredClock = createSharedMemoryService({
        ...fixtureDecisionTokens,
        database: connection.database,
        fixtureNamespace,
        now: () => afterExpiry,
      });
      const memory = await expiredClock.getMemory(
        fixture.daniel.id,
        fixture.caseId,
      );
      const registry = await readContextRegistryUsing({
        database: connection.database,
        fixtureNamespace,
        actorUserId: fixture.daniel.id,
        secret: "fictional-registry-test-secret-with-sufficient-entropy",
        collection: "shared_memories",
        cursor: null,
        longHistoryRuntimeEnabled: false,
        now: afterExpiry,
      });
      expect
        .soft(memory.shared.items.find((entry) => entry.id === item.id))
        .toMatchObject({
          status: terminalStatus,
          availableActions: [],
        });
      expect
        .soft(registry.records.find((entry) => entry.id === item.id))
        .toMatchObject({
          status: terminalStatus,
        });
    },
  );
});
