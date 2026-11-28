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

const migrationsFolder = fileURLToPath(
  new URL("../../drizzle", import.meta.url),
);

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe("[ACTIVE-071] Shared Memory consistent actor snapshot", () => {
  const environment = parseTestDatabaseEnvironment(process.env);
  const fixtureNamespace = `${environment.DEMO_FIXTURE_NAMESPACE}-memory-snapshot-${randomUUID()}`;
  const now = new Date();
  let writer: DatabaseConnection;
  let reader: DatabaseConnection;

  beforeAll(async () => {
    writer = createDatabaseConnection(environment);
    reader = createDatabaseConnection(environment);
    await migrate(writer.database, { migrationsFolder });
  });

  afterAll(async () => {
    if (reader) await reader.close();
    if (writer) await writer.close();
  });

  it("does not mix a private draft with a concurrently approved public proposal", async () => {
    const fixture = await createRegistryMemoryFixture({
      connection: writer,
      fixtureNamespace,
      now,
      keyPrefix: "consistent-memory-snapshot",
    });
    const writeMemory = createSharedMemoryService({
      database: writer.database,
      fixtureNamespace,
      now: () => now,
    });
    const created = await writeMemory.createProposal(
      fixture.maya.id,
      fixture.caseId,
      {
        expectedPrivateProposalVersion:
          fixture.mayaLearning.approvedProposal.version,
        target: "durable_shared_fact",
        idempotencyKey: "consistent-memory-create",
      },
    );
    const proposal = created.memory.private.proposal;
    if (!proposal) throw new Error("Expected fictional private draft.");
    const baseline = await writeMemory.getMemory(
      fixture.maya.id,
      fixture.caseId,
    );
    expect(baseline.private.proposal?.status).toBe("draft");
    expect(
      baseline.shared.proposals.some((row) => row.id === proposal.id),
    ).toBe(false);

    const reachedSharedQuery = deferred();
    const releaseSharedQuery = deferred();
    let armed = true;
    const intercept = (target: object) => {
      const original = Reflect.get(target, "query") as (
        ...args: unknown[]
      ) => unknown;
      Reflect.set(target, "query", function (...args: unknown[]) {
        const sql =
          typeof args[0] === "string"
            ? args[0]
            : (args[0] as { text?: string } | undefined)?.text;
        if (
          armed &&
          sql?.includes('"shared_memory_proposal_decisions"') &&
          sql.includes('"shared_memory_proposals"')
        ) {
          armed = false;
          reachedSharedQuery.resolve();
          return releaseSharedQuery.promise.then(() =>
            Reflect.apply(original, target, args),
          );
        }
        return Reflect.apply(original, target, args);
      });
    };
    // Drizzle uses pool.query for non-transactional reads and a checked-out
    // client.query inside transactions. Both paths pause the same real query.
    intercept(reader.pool);
    reader.pool.on("connect", (client) => intercept(client));
    const readMemory = createSharedMemoryService({
      database: reader.database,
      fixtureNamespace,
      now: () => now,
    });
    const pendingRead = readMemory.getMemory(fixture.maya.id, fixture.caseId);
    try {
      await Promise.race([
        reachedSharedQuery.promise,
        new Promise<never>((_, reject) =>
          setTimeout(
            () => reject(new Error("Shared projection query was not reached.")),
            5_000,
          ),
        ),
      ]);
      const approved = await writeMemory.decideProposal(
        fixture.maya.id,
        fixture.caseId,
        proposal.id,
        {
          expectedProposalVersion: proposal.version,
          decision: "source_approve",
          idempotencyKey: "consistent-memory-approve",
        },
      );
      expect(approved.receipt.idempotencyStatus).toBe("created");
      const afterCommit = await writeMemory.getMemory(
        fixture.maya.id,
        fixture.caseId,
      );
      expect(afterCommit.private.proposal?.status).toBe("awaiting_partner");
      expect(
        afterCommit.shared.proposals.find((row) => row.id === proposal.id)
          ?.status,
      ).toBe("awaiting_partner");
    } finally {
      releaseSharedQuery.resolve();
    }
    const observed = await pendingRead;
    expect(observed.private.proposal?.status).toBe("draft");
    expect(
      observed.shared.proposals.some((row) => row.id === proposal.id),
    ).toBe(false);
  }, 30_000);
});
