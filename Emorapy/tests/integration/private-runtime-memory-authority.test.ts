import { randomUUID } from "node:crypto";

import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { parseTestDatabaseEnvironment } from "@/server/config/database-environment";
import {
  createDatabaseConnection,
  type DatabaseConnection,
} from "@/server/data/database";
import { seedFictionalPrincipals } from "@/server/data/fixtures/fictional-principals";
import { privateThreadContextAuthorities } from "@/server/data/schema/private";
import { createPrivateConversationService } from "@/server/domain/private/private-conversation-service";
import { sha256Utf8 } from "@/server/ai/contracts/model-input-vnext-primitives";
import {
  checkPrivateRuntimeMemoryProjection,
  checkPrivateRuntimeMemoryProjectionUsing,
  loadPrivateRuntimeEffectiveMemoryProjection,
} from "@/server/domain/private/private-runtime-memory-authority";
import { privateCurrentSegmentOnlyEffectPreviewVersion } from "@/shared/contracts/private-conversation";
import { createActive107MemoryFixture } from "./support/active107-private-memory-fixture";
import { createActiveRoomHarness } from "./support/active-room-harness";

const environment = parseTestDatabaseEnvironment(process.env);
const fixtureNow = new Date("2026-07-20T23:00:00.000Z");
let connection: DatabaseConnection;

function testNamespace(label: string) {
  return `${environment.DEMO_FIXTURE_NAMESPACE}-memory-authority-${label}-${randomUUID().replaceAll("-", "").slice(0, 10)}`;
}

function commonInput(
  fixtureNamespace: string,
  ownerUserId: string,
  threadId: string,
  expectedContinuityEpoch: string,
) {
  return {
    fixtureNamespace,
    ownerUserId,
    threadId,
    expectedContinuityEpoch,
  };
}

type MemoryFixture = Awaited<ReturnType<typeof createActive107MemoryFixture>>;

function expectedProjection(fixture: MemoryFixture) {
  return {
    schemaVersion: "private_memory/1" as const,
    id: fixture.memory.id,
    version: fixture.memory.version,
    ownerId: fixture.harness.maya.id,
    purpose: "future_private_support" as const,
    claimType: fixture.memory.claimType,
    exactText: fixture.memory.exactText,
    contentHash: sha256Utf8(fixture.memory.exactText),
    sharingPolicyRef: "private_memory_owner_only_v1" as const,
    status: "owner_approved" as const,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

async function waitForBlockedBy(blockerPid: number) {
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    const result = await connection.pool.query<{ pid: number }>(
      `select activity.pid
       from pg_stat_activity as activity
       where activity.datname = current_database()
         and activity.pid <> pg_backend_pid()
         and activity.wait_event_type = 'Lock'
         and $1 = any(pg_blocking_pids(activity.pid))
       limit 1`,
      [blockerPid],
    );
    const pid = result.rows[0]?.pid;
    if (pid !== undefined) return pid;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  return null;
}

describe("Private runtime Memory authority", () => {
  beforeAll(() => {
    connection = createDatabaseConnection(environment);
  });

  afterAll(async () => {
    await connection?.close();
  });

  it("loads approved Memory, preserves captured sets across additions, and detects withdrawal", async () => {
    const fixtureNamespace = testNamespace("sets");
    const [owner, partner] = await seedFictionalPrincipals(
      connection.database,
      fixtureNamespace,
    );
    if (!owner || !partner) throw new Error("Expected fictional principals.");

    await createActiveRoomHarness({
      connection,
      fixtureNamespace,
      now: fixtureNow,
      keyPrefix: `memory-authority-seed-${randomUUID().replaceAll("-", "")}`,
      principals: [owner, partner],
    });
    const conversation = createPrivateConversationService({
      database: connection.database,
      fixtureNamespace,
    });
    const thread = await conversation.getOrCreateDailyThread(owner.id);
    const common = commonInput(
      fixtureNamespace,
      owner.id,
      thread.id,
      String(thread.continuityEpoch),
    );

    const originalEmpty = await loadPrivateRuntimeEffectiveMemoryProjection(
      connection.database,
      { ...common, maxSourceRows: 4 },
    );
    expect(originalEmpty.status).toBe("allowed");
    if (originalEmpty.status !== "allowed") {
      throw new Error("Expected the original empty owner projection.");
    }
    expect(originalEmpty.memoryProjections).toEqual([]);

    const first = await createActive107MemoryFixture(
      connection,
      connection,
      fixtureNamespace,
      {
        keyPrefix: `memory-authority-first-${randomUUID().replaceAll("-", "")}`,
        principals: [owner, partner],
      },
    );
    const firstProjection = await loadPrivateRuntimeEffectiveMemoryProjection(
      connection.database,
      { ...common, maxSourceRows: 4 },
    );
    expect(firstProjection.status).toBe("allowed");
    if (firstProjection.status !== "allowed") {
      throw new Error("Expected the first approved Memory projection.");
    }
    expect(firstProjection.memoryProjections).toEqual([
      expectedProjection(first),
    ]);

    const second = await createActive107MemoryFixture(
      connection,
      connection,
      fixtureNamespace,
      {
        keyPrefix: `memory-authority-second-${randomUUID().replaceAll("-", "")}`,
        principals: [owner, partner],
      },
    );
    expect(
      await checkPrivateRuntimeMemoryProjection(connection.database, {
        ...common,
        memoryProjections: firstProjection.memoryProjections,
        lockSources: false,
      }),
    ).toEqual({ status: "current" });
    expect(
      await checkPrivateRuntimeMemoryProjection(connection.database, {
        ...common,
        memoryProjections: originalEmpty.memoryProjections,
        lockSources: false,
      }),
    ).toEqual({ status: "current" });

    const freshProjection = await loadPrivateRuntimeEffectiveMemoryProjection(
      connection.database,
      { ...common, maxSourceRows: 4 },
    );
    expect(freshProjection.status).toBe("allowed");
    if (freshProjection.status !== "allowed") {
      throw new Error("Expected both approved Memory projections.");
    }
    expect(freshProjection.memoryProjections).toEqual(
      [expectedProjection(first), expectedProjection(second)].sort(
        (left, right) => left.id.localeCompare(right.id),
      ),
    );

    const withdrawal = await first.learning.withdraw(
      owner.id,
      first.harness.caseId,
      first.memory.id,
      {
        expectedMemoryVersion: first.memory.version,
        idempotencyKey: `memory-authority-withdraw-${randomUUID().replaceAll("-", "")}`,
      },
    );
    expect(withdrawal.learning.memory?.status).toBe("withdrawn");
    expect(
      await checkPrivateRuntimeMemoryProjection(connection.database, {
        ...common,
        memoryProjections: firstProjection.memoryProjections,
        lockSources: false,
      }),
    ).toEqual({ status: "changed" });
  }, 60_000);

  it("enforces thread epoch, candidate capacity, and Current Conversation Only", async () => {
    const fixtureNamespace = testNamespace("mode-capacity");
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
        keyPrefix: `memory-authority-second-${randomUUID().replaceAll("-", "")}`,
        principals: [first.harness.maya, first.harness.daniel],
      },
    );
    const ownerId = first.harness.maya.id;
    const conversation = createPrivateConversationService({
      database: connection.database,
      fixtureNamespace,
      cursorSecret: "memory-authority-current-segment-cursor-secret-v1",
      privateLifecycleEnabled: true,
    });
    const thread = await conversation.getOrCreateDailyThread(ownerId);
    const common = commonInput(
      fixtureNamespace,
      ownerId,
      thread.id,
      String(thread.continuityEpoch),
    );

    expect(
      await loadPrivateRuntimeEffectiveMemoryProjection(connection.database, {
        ...common,
        maxSourceRows: 1,
      }),
    ).toEqual({ status: "capacity_exceeded" });
    expect(
      await loadPrivateRuntimeEffectiveMemoryProjection(connection.database, {
        ...common,
        threadId: randomUUID(),
        maxSourceRows: 2,
      }),
    ).toEqual({ status: "authority_changed" });
    expect(
      await loadPrivateRuntimeEffectiveMemoryProjection(connection.database, {
        ...common,
        ownerUserId: first.harness.daniel.id,
        maxSourceRows: 2,
      }),
    ).toEqual({ status: "authority_changed" });
    const nextEpoch = (BigInt(common.expectedContinuityEpoch) + 1n).toString();
    expect(
      await loadPrivateRuntimeEffectiveMemoryProjection(connection.database, {
        ...common,
        expectedContinuityEpoch: nextEpoch,
        maxSourceRows: 2,
      }),
    ).toEqual({ status: "authority_changed" });

    const ordinary = await loadPrivateRuntimeEffectiveMemoryProjection(
      connection.database,
      { ...common, maxSourceRows: 2 },
    );
    expect(ordinary.status).toBe("allowed");
    if (ordinary.status !== "allowed") {
      throw new Error("Expected approved Memory before mode transition.");
    }
    expect(ordinary.memoryProjections).toEqual(
      [expectedProjection(first), expectedProjection(second)].sort(
        (left, right) => left.id.localeCompare(right.id),
      ),
    );
    expect(
      await checkPrivateRuntimeMemoryProjection(connection.database, {
        ...common,
        ownerUserId: first.harness.daniel.id,
        memoryProjections: ordinary.memoryProjections,
        lockSources: false,
      }),
    ).toEqual({ status: "changed" });
    expect(
      await checkPrivateRuntimeMemoryProjection(connection.database, {
        ...common,
        memoryProjections: ordinary.memoryProjections.map((memory) => ({
          ...memory,
          ownerId: first.harness.daniel.id,
        })),
        lockSources: false,
      }),
    ).toEqual({ status: "changed" });
    expect(
      await checkPrivateRuntimeMemoryProjection(connection.database, {
        ...common,
        memoryProjections: ordinary.memoryProjections.map((memory, index) =>
          index === 0
            ? { ...memory, exactText: `${memory.exactText} altered` }
            : memory,
        ),
        lockSources: false,
      }),
    ).toEqual({ status: "unavailable" });
    expect(
      await checkPrivateRuntimeMemoryProjection(connection.database, {
        ...common,
        memoryProjections: [
          ordinary.memoryProjections[0]!,
          ordinary.memoryProjections[0]!,
        ],
        lockSources: false,
      }),
    ).toEqual({ status: "unavailable" });
    expect(
      await checkPrivateRuntimeMemoryProjection(connection.database, {
        ...common,
        memoryProjections: [
          null,
        ] as unknown as typeof ordinary.memoryProjections,
        lockSources: false,
      }),
    ).toEqual({ status: "unavailable" });
    expect(
      await checkPrivateRuntimeMemoryProjection(connection.database, {
        ...common,
        expectedContinuityEpoch: nextEpoch,
        memoryProjections: ordinary.memoryProjections,
        lockSources: false,
      }),
    ).toEqual({ status: "changed" });

    const threadPage = await conversation.getThreadPage(ownerId, thread.id);
    const [authority] = await connection.database
      .select()
      .from(privateThreadContextAuthorities)
      .where(
        sql`${privateThreadContextAuthorities.fixtureNamespace} = ${fixtureNamespace}
          and ${privateThreadContextAuthorities.ownerUserId} = ${ownerId}
          and ${privateThreadContextAuthorities.threadId} = ${thread.id}`,
      )
      .limit(1);
    if (!authority) throw new Error("Expected native thread authority.");
    const transition = await conversation.enterCurrentSegmentOnly(
      ownerId,
      thread.id,
      {
        effectPreviewVersion: privateCurrentSegmentOnlyEffectPreviewVersion,
        expectedThreadVersion: threadPage.version,
        expectedContextSegmentId: authority.currentContextSegmentId,
        expectedContinuityEpoch: authority.continuityEpoch,
        expectedEligibilityEpoch: authority.eligibilityEpoch,
        expectedModeVersion: authority.contextModeVersion,
      },
      `memory_authority_mode_${randomUUID().replaceAll("-", "")}`,
    );
    expect(transition.thread.contextMode).toBe("current_segment_only");

    const restricted = await loadPrivateRuntimeEffectiveMemoryProjection(
      connection.database,
      {
        ...common,
        expectedContinuityEpoch: String(transition.thread.continuityEpoch),
        maxSourceRows: 1,
      },
    );
    expect(restricted).toMatchObject({
      status: "allowed",
      memoryProjections: [],
    });
    const restrictedCommon = {
      ...common,
      expectedContinuityEpoch: String(transition.thread.continuityEpoch),
    };
    expect(
      await checkPrivateRuntimeMemoryProjection(connection.database, {
        ...restrictedCommon,
        memoryProjections: ordinary.memoryProjections,
        lockSources: false,
      }),
    ).toEqual({ status: "changed" });
    expect(
      await checkPrivateRuntimeMemoryProjection(connection.database, {
        ...restrictedCommon,
        memoryProjections: [],
        lockSources: false,
      }),
    ).toEqual({ status: "current" });
  }, 60_000);

  it("holds selected Outcome and Memory locks until the Using transaction ends", async () => {
    const fixtureNamespace = testNamespace("source-lock");
    const fixture = await createActive107MemoryFixture(
      connection,
      connection,
      fixtureNamespace,
    );
    const ownerId = fixture.harness.maya.id;
    const conversation = createPrivateConversationService({
      database: connection.database,
      fixtureNamespace,
    });
    const thread = await conversation.getOrCreateDailyThread(ownerId);
    const common = commonInput(
      fixtureNamespace,
      ownerId,
      thread.id,
      String(thread.continuityEpoch),
    );
    const projection = await loadPrivateRuntimeEffectiveMemoryProjection(
      connection.database,
      { ...common, maxSourceRows: 2 },
    );
    expect(projection.status).toBe("allowed");
    if (projection.status !== "allowed") {
      throw new Error("Expected the approved Memory projection.");
    }

    const lockHeld = deferred<number>();
    const releaseLock = deferred<void>();
    const heldCheck = connection.database.transaction(async (transaction) => {
      const result = await checkPrivateRuntimeMemoryProjectionUsing(
        transaction,
        {
          ...common,
          memoryProjections: projection.memoryProjections,
          lockSources: true,
        },
      );
      if (result.status !== "current") {
        throw new Error("Expected the captured Memory set to remain current.");
      }
      const backend = await transaction.execute(
        sql`select pg_backend_pid() as pid`,
      );
      const backendPid = Number(
        (backend.rows[0] as { pid?: number } | undefined)?.pid,
      );
      if (!Number.isInteger(backendPid) || backendPid < 1) {
        throw new Error("Expected the selected-source lock backend PID.");
      }
      lockHeld.resolve(backendPid);
      await releaseLock.promise;
      return result;
    });

    let withdrawalSettled = false;
    let withdrawalWasBlocked = false;
    let withdrawalPromise:
      ReturnType<typeof fixture.learning.withdraw> | undefined;
    let blockedPid: number | null = null;
    try {
      const blockerPid = await Promise.race([
        lockHeld.promise,
        heldCheck.then(() => {
          throw new Error(
            "The Using transaction ended before locking sources.",
          );
        }),
      ]);
      withdrawalPromise = fixture.learning
        .withdraw(ownerId, fixture.harness.caseId, fixture.memory.id, {
          expectedMemoryVersion: fixture.memory.version,
          idempotencyKey: `memory_authority_lock_withdraw_${randomUUID().replaceAll("-", "")}`,
        })
        .finally(() => {
          withdrawalSettled = true;
        });
      void withdrawalPromise.catch(() => undefined);
      blockedPid = await waitForBlockedBy(blockerPid);
      withdrawalWasBlocked = blockedPid !== null && !withdrawalSettled;
    } finally {
      releaseLock.resolve();
    }

    const heldResult = await heldCheck;
    if (!withdrawalPromise) {
      throw new Error("Expected the real Memory withdrawal request.");
    }
    const withdrawal = await withdrawalPromise;
    expect(heldResult).toEqual({ status: "current" });
    expect(withdrawalWasBlocked).toBe(true);
    expect(withdrawal.learning.memory?.status).toBe("withdrawn");
    expect(
      await checkPrivateRuntimeMemoryProjection(connection.database, {
        ...common,
        memoryProjections: projection.memoryProjections,
        lockSources: false,
      }),
    ).toEqual({ status: "changed" });
  }, 60_000);
});
