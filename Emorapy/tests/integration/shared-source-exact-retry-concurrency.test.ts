import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";

import { and, eq, sql } from "drizzle-orm";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { parseDemoSessionEnvironment } from "@/server/config/demo-session-environment";
import {
  createDatabaseConnection,
  type DatabaseConnection,
  type EmorapyDatabase,
} from "@/server/data/database";
import {
  operationReceipts,
  sharedClaimTransitions,
} from "@/server/data/schema";
import { createSharedSourceService } from "@/server/domain/room/shared-source-service";
import { createActiveRoomHarness } from "./support/active-room-harness";
import { waitUntilBlockedBy } from "./support/relationship-authority-barrier";

const migrationsFolder = fileURLToPath(
  new URL("../../drizzle", import.meta.url),
);
const now = new Date("2026-07-21T12:00:00.000Z");

describe("Shared source exact retry with an uncommitted first operation", () => {
  const environment = parseDemoSessionEnvironment(process.env);
  const namespace = `${environment.DEMO_FIXTURE_NAMESPACE}-source-concurrency-${randomUUID()}`;
  let firstConnection: DatabaseConnection;
  let retryConnection: DatabaseConnection;

  beforeAll(async () => {
    firstConnection = createDatabaseConnection(environment);
    retryConnection = createDatabaseConnection(environment);
    await migrate(firstConnection.database, { migrationsFolder });
  });

  afterAll(async () => {
    await Promise.all([firstConnection.close(), retryConnection.close()]);
  });

  for (const action of ["correct", "withdraw"] as const) {
    it(`${action} performs one transition when an exact retry races its uncommitted original`, async () => {
      const fixtureNamespace = `${namespace}-${action}`;
      const harness = await createActiveRoomHarness({
        connection: firstConnection,
        fixtureNamespace,
        now,
        keyPrefix: `source-concurrency-${action}-${randomUUID()}`,
      });
      const source = harness.generated.result.frame.sources.find(
        (candidate) => candidate.sourceUserId === harness.maya.id,
      );
      if (!source) throw new Error("Expected Maya's shared source.");
      const boundary = {
        expectedClaimVersion: source.sourceVersion,
        expectedSourceCapsuleVersion: source.sourceCapsuleVersion,
        expectedRoomVersion: harness.generated.result.roomVersion,
        idempotencyKey: `source-concurrent-${randomUUID()}`,
      };
      const input =
        action === "correct"
          ? {
              ...boundary,
              action,
              exactText: "Fictional exact correction.",
              claimType: "perspective" as const,
            }
          : { ...boundary, action };
      const retryService = createSharedSourceService({
        database: retryConnection.database,
        fixtureNamespace,
        now: () => now,
      });
      let releaseCommit = () => {};
      let signalWritten: (pid: number) => void = () => {};
      const gate = new Promise<void>((resolve) => {
        releaseCommit = resolve;
      });
      const written = new Promise<number>((resolve) => {
        signalWritten = resolve;
      });

      const original = firstConnection.database.transaction(
        async (transaction) => {
          const pidResult = await transaction.execute<{ pid: number }>(
            sql`select pg_backend_pid() as pid`,
          );
          const pid = pidResult.rows[0]?.pid;
          if (!pid)
            throw new Error("Expected the original database backend PID.");
          const service = createSharedSourceService({
            database: transaction as unknown as EmorapyDatabase,
            fixtureNamespace,
            now: () => now,
          });
          const result = await service.change(
            harness.maya.id,
            harness.caseId,
            source.claimId,
            input,
          );
          signalWritten(pid);
          await gate;
          return result;
        },
      );

      let retry: ReturnType<typeof retryService.change> | undefined;
      try {
        const pid = await Promise.race([
          written,
          original.then(() => {
            throw new Error("Original committed before the retry.");
          }),
        ]);
        const uncommitted = await retryConnection.database
          .select({ id: operationReceipts.id })
          .from(operationReceipts)
          .where(
            and(
              eq(operationReceipts.fixtureNamespace, fixtureNamespace),
              eq(operationReceipts.actorUserId, harness.maya.id),
              eq(operationReceipts.idempotencyKey, input.idempotencyKey),
            ),
          );
        expect(uncommitted).toHaveLength(0);
        retry = retryService.change(
          harness.maya.id,
          harness.caseId,
          source.claimId,
          input,
        );
        await waitUntilBlockedBy(retryConnection, pid);
      } finally {
        releaseCommit();
      }
      if (!retry) throw new Error("The retry was not started.");
      const [created, replayed] = await Promise.all([original, retry]);
      expect(created.receipt.idempotencyStatus).toBe("created");
      expect(replayed.receipt.idempotencyStatus).toBe("replayed");
      expect(replayed.receipt.operationId).toBe(created.receipt.operationId);
      expect(replayed.change).toEqual(created.change);

      const [transitions, receipts] = await Promise.all([
        retryConnection.database
          .select({ id: sharedClaimTransitions.operationId })
          .from(sharedClaimTransitions)
          .where(
            and(
              eq(sharedClaimTransitions.fixtureNamespace, fixtureNamespace),
              eq(sharedClaimTransitions.claimId, source.claimId),
            ),
          ),
        retryConnection.database
          .select({ id: operationReceipts.id })
          .from(operationReceipts)
          .where(
            and(
              eq(operationReceipts.fixtureNamespace, fixtureNamespace),
              eq(operationReceipts.idempotencyKey, input.idempotencyKey),
            ),
          ),
      ]);
      expect(transitions.map((row) => row.id)).toEqual([
        created.receipt.operationId,
      ]);
      expect(receipts.map((row) => row.id)).toEqual([
        created.receipt.operationId,
      ]);
      await expect(
        retryService.change(harness.maya.id, harness.caseId, source.claimId, {
          ...input,
          expectedRoomVersion: input.expectedRoomVersion + 1,
        }),
      ).rejects.toMatchObject({ code: "duplicate_mismatch" });
    });
  }
});
