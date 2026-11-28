import { createHash, randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { parseTestDatabaseEnvironment } from "@/server/config/database-environment";
import {
  createDatabaseConnection,
  type DatabaseConnection,
} from "@/server/data/database";
import {
  readPrivateRuntimeMemorySnapshot,
  type PrivateRuntimeMemorySnapshotItem,
} from "@/server/domain/private/private-runtime-memory-projection";
import {
  privateLearningEffect,
  type PrivateLearningReadModel,
} from "@/shared/contracts/memory";
import { createActive107MemoryFixture } from "./support/active107-private-memory-fixture";

const environment = parseTestDatabaseEnvironment(process.env);
let connection: DatabaseConnection;

function contentHash(value: string) {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function expectedItem(
  fixture: Awaited<ReturnType<typeof createActive107MemoryFixture>>,
  learning: PrivateLearningReadModel,
): PrivateRuntimeMemorySnapshotItem {
  const memory = learning.memory;
  const proposal = learning.proposal;
  const sourceOutcomeId = fixture.submitted.outcome.outcomeId;
  if (!memory || !proposal || !sourceOutcomeId) {
    throw new Error("Expected service-created approved Memory lineage.");
  }
  return {
    id: memory.id,
    version: memory.version,
    exactText: memory.exactText,
    claimType: memory.claimType,
    purpose: privateLearningEffect.purpose,
    ownerUserId: fixture.harness.maya.id,
    caseId: fixture.harness.caseId,
    sourceOutcomeId,
    sourceOutcomeVersion: memory.sourceOutcomeVersion,
    proposalId: proposal.id,
    proposalVersion: proposal.version,
    contentHash: contentHash(memory.exactText),
  };
}

describe("Private runtime Memory projection", () => {
  beforeAll(async () => {
    connection = createDatabaseConnection(environment);
  });

  afterAll(async () => {
    await connection?.close();
  });

  it("returns the complete approved owner snapshot and isolates other owners", async () => {
    const fixtureNamespace = `${environment.DEMO_FIXTURE_NAMESPACE}-memory-${randomUUID().replaceAll("-", "").slice(0, 12)}`;
    const fixture = await createActive107MemoryFixture(
      connection,
      connection,
      fixtureNamespace,
    );
    const ownerId = fixture.harness.maya.id;
    const expected = expectedItem(
      fixture,
      await fixture.learning.getLearning(ownerId, fixture.harness.caseId),
    );

    const snapshot = await readPrivateRuntimeMemorySnapshot(
      connection.database,
      { fixtureNamespace, ownerUserId: ownerId, maxSourceRows: 4 },
    );
    expect(snapshot.status).toBe("complete");
    if (snapshot.status !== "complete") {
      throw new Error("Expected a complete approved owner snapshot.");
    }
    expect(snapshot.items).toEqual([expected]);
    expect(snapshot.excludedCount).toBe(0);
    expect(snapshot.snapshotDigest).toMatch(/^[a-f0-9]{64}$/);

    const overflowingCap = await readPrivateRuntimeMemorySnapshot(
      connection.database,
      {
        fixtureNamespace,
        ownerUserId: ownerId,
        maxSourceRows: Number.MAX_SAFE_INTEGER,
      },
    );
    expect(overflowingCap).toEqual({ status: "unavailable" });

    const repeated = await readPrivateRuntimeMemorySnapshot(
      connection.database,
      { fixtureNamespace, ownerUserId: ownerId, maxSourceRows: 9 },
    );
    expect(repeated).toMatchObject({
      status: "complete",
      items: [expected],
      snapshotDigest: snapshot.snapshotDigest,
      excludedCount: 0,
    });

    const otherOwner = await readPrivateRuntimeMemorySnapshot(
      connection.database,
      {
        fixtureNamespace,
        ownerUserId: fixture.harness.daniel.id,
        maxSourceRows: 4,
      },
    );
    expect(otherOwner).toMatchObject({
      status: "complete",
      items: [],
      excludedCount: 0,
      snapshotDigest: expect.stringMatching(/^[a-f0-9]{64}$/),
    });
    if (otherOwner.status === "complete") {
      expect(otherOwner.snapshotDigest).not.toBe(snapshot.snapshotDigest);
    }

    const unknownOwner = await readPrivateRuntimeMemorySnapshot(
      connection.database,
      {
        fixtureNamespace,
        ownerUserId: randomUUID(),
        maxSourceRows: 4,
      },
    );
    expect(unknownOwner).toEqual({ status: "not_found" });
  }, 30000);

  it("fails closed at the candidate cap and tracks withdrawal in the snapshot", async () => {
    const fixtureNamespace = `${environment.DEMO_FIXTURE_NAMESPACE}-memory-${randomUUID().replaceAll("-", "").slice(0, 12)}`;
    const first = await createActive107MemoryFixture(
      connection,
      connection,
      fixtureNamespace,
    );
    const second = await createActive107MemoryFixture(
      connection,
      connection,
      fixtureNamespace,
      {
        keyPrefix: `active107-second-${randomUUID().replaceAll("-", "")}`,
        principals: [first.harness.maya, first.harness.daniel],
      },
    );
    const ownerId = first.harness.maya.id;
    const firstExpected = expectedItem(
      first,
      await first.learning.getLearning(ownerId, first.harness.caseId),
    );
    const secondExpected = expectedItem(
      second,
      await second.learning.getLearning(ownerId, second.harness.caseId),
    );

    const overflow = await readPrivateRuntimeMemorySnapshot(
      connection.database,
      { fixtureNamespace, ownerUserId: ownerId, maxSourceRows: 1 },
    );
    expect(overflow).toEqual({ status: "capacity_exceeded" });

    const complete = await readPrivateRuntimeMemorySnapshot(
      connection.database,
      { fixtureNamespace, ownerUserId: ownerId, maxSourceRows: 2 },
    );
    expect(complete.status).toBe("complete");
    if (complete.status !== "complete") {
      throw new Error("Expected both approved Memory candidates.");
    }
    const expectedItems = [firstExpected, secondExpected].sort((left, right) =>
      left.id.localeCompare(right.id),
    );
    expect(complete.items).toEqual(expectedItems);
    expect(complete.excludedCount).toBe(0);

    const withdrawn = await second.learning.withdraw(
      ownerId,
      second.harness.caseId,
      second.memory.id,
      {
        expectedMemoryVersion: second.memory.version,
        idempotencyKey: `memory-projection-withdraw-${randomUUID().replaceAll("-", "")}`,
      },
    );
    expect(withdrawn.learning.memory?.status).toBe("withdrawn");

    const afterWithdrawal = await readPrivateRuntimeMemorySnapshot(
      connection.database,
      { fixtureNamespace, ownerUserId: ownerId, maxSourceRows: 2 },
    );
    expect(afterWithdrawal.status).toBe("complete");
    if (afterWithdrawal.status !== "complete") {
      throw new Error("Expected the remaining approved Memory snapshot.");
    }
    expect(afterWithdrawal.items).toEqual([firstExpected]);
    expect(afterWithdrawal.excludedCount).toBe(0);
    expect(afterWithdrawal.snapshotDigest).not.toBe(complete.snapshotDigest);
  }, 30000);
});
