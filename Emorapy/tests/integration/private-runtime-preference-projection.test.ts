import { randomUUID } from "node:crypto";

import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { parseTestDatabaseEnvironment } from "@/server/config/database-environment";
import {
  createDatabaseConnection,
  type DatabaseConnection,
} from "@/server/data/database";
import { seedFictionalPrincipals } from "@/server/data/fixtures/fictional-principals";
import { compilePrivatePersonalContextUsing } from "@/server/domain/personal-context/private-personal-context-compiler";
import { createPersonalContextService } from "@/server/domain/personal-context/personal-context-service";
import { compilePrivateConversationDeliveryPolicy } from "@/server/domain/personal-context/personal-context-policy";
import {
  loadPrivateRuntimePreferenceProjection,
  loadPrivateRuntimePreferenceProjectionUsing,
} from "@/server/domain/private/private-runtime-preference-projection";

let connection: DatabaseConnection;
const environment = parseTestDatabaseEnvironment(process.env);

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

async function waitForBlockedOwnerUpdate(blockerPid: number) {
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    const result = await connection.pool.query<{ pid: number }>(
      `select waiter.pid
       from pg_stat_activity as waiter
       where waiter.datname = current_database()
         and waiter.pid <> pg_backend_pid()
         and waiter.wait_event_type = 'Lock'
         and $1 = any(pg_blocking_pids(waiter.pid))
         and position('from users' in lower(waiter.query)) > 0
         and position('for update' in lower(waiter.query)) > 0
       limit 1`,
      [blockerPid],
    );
    const blockedPid = result.rows[0]?.pid;
    if (blockedPid !== undefined) return blockedPid;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  return null;
}

describe("Private runtime preference projection", () => {
  beforeAll(() => {
    connection = createDatabaseConnection(environment);
  });

  afterAll(async () => {
    await connection.close();
  });

  it("projects only active owner preferences and changes identity with the source set", async () => {
    const fixtureNamespace = `${environment.DEMO_FIXTURE_NAMESPACE}-private-pref-${randomUUID().replaceAll("-", "").slice(0, 12)}`;
    const [owner, otherOwner] = await seedFictionalPrincipals(
      connection.database,
      fixtureNamespace,
    );
    if (!owner || !otherOwner) {
      throw new Error("Expected two fictional principals.");
    }
    const personalContext = createPersonalContextService({
      database: connection.database,
      fixtureNamespace,
    });

    const empty = await loadPrivateRuntimePreferenceProjection(
      connection.database,
      fixtureNamespace,
      owner.id,
    );
    expect(empty).toMatchObject({
      status: "allowed",
      profileProjections: [],
      profilePolicies: [],
      dependencies: [],
      deliveryPolicy: compilePrivateConversationDeliveryPolicy([]),
    });
    const missingOwner = await loadPrivateRuntimePreferenceProjection(
      connection.database,
      fixtureNamespace,
      randomUUID(),
    );
    expect(missingOwner).toMatchObject({ status: "not_found" });

    const concise = await personalContext.create(owner.id, {
      kind: "response_length",
      value: "concise",
      idempotencyKey: `pref_concise_${randomUUID().replaceAll("-", "")}`,
    });
    const otherDetailed = await personalContext.create(otherOwner.id, {
      kind: "response_length",
      value: "detailed",
      idempotencyKey: `pref_other_${randomUUID().replaceAll("-", "")}`,
    });
    const conciseProjection = await loadPrivateRuntimePreferenceProjection(
      connection.database,
      fixtureNamespace,
      owner.id,
    );
    expect(conciseProjection.status).toBe("allowed");
    if (conciseProjection.status !== "allowed") {
      throw new Error("Expected the owner's preference projection.");
    }
    const conciseProfile = conciseProjection.profileProjections[0];
    expect(conciseProjection.profileProjections).toHaveLength(1);
    expect(conciseProfile).toMatchObject({
      ownerId: owner.id,
      profileRevision: expect.stringMatching(/^sha256:[a-f0-9]{64}$/),
      policyRevision: "1",
      entries: [
        {
          entryId: concise.item.id,
          revision: String(concise.item.version),
          kind: "preference",
          value: concise.item.effect,
          evidenceRefs: [],
          status: "user_confirmed",
          sharingPolicyRef: "personal_context_owner_only_v1",
        },
      ],
    });
    expect(conciseProjection.profilePolicies).toEqual([
      { ownerId: owner.id, revision: "1" },
    ]);
    const legacyConcise = await compilePrivatePersonalContextUsing(
      connection.database,
      fixtureNamespace,
      owner.id,
    );
    expect(conciseProjection.dependencies).toEqual(legacyConcise.dependencies);
    expect(conciseProjection.deliveryPolicy).toEqual(
      legacyConcise.deliveryPolicy,
    );
    expect(conciseProjection.dependencies).toMatchObject([
      {
        itemId: concise.item.id,
        itemVersion: concise.item.version,
        ordinal: 0,
        purpose: concise.item.purpose,
        policyVersion: expect.any(String),
        contentHash: expect.stringMatching(/^[a-f0-9]{64}$/),
      },
    ]);
    expect(JSON.stringify(conciseProjection)).not.toContain(otherOwner.id);
    expect(JSON.stringify(conciseProjection)).not.toContain(
      otherDetailed.item.id,
    );
    expect(JSON.stringify(conciseProjection)).not.toContain(
      otherDetailed.item.effect,
    );

    const corrected = await personalContext.change(owner.id, concise.item.id, {
      action: "correct",
      expectedVersion: concise.item.version,
      value: "detailed",
      idempotencyKey: `pref_correct_${randomUUID().replaceAll("-", "")}`,
    });
    const detailedProjection = await loadPrivateRuntimePreferenceProjection(
      connection.database,
      fixtureNamespace,
      owner.id,
    );
    expect(detailedProjection.status).toBe("allowed");
    if (detailedProjection.status !== "allowed") {
      throw new Error("Expected the corrected preference projection.");
    }
    const detailedProfile = detailedProjection.profileProjections[0];
    expect(detailedProfile?.profileRevision).not.toBe(
      conciseProfile?.profileRevision,
    );
    expect(detailedProfile).toMatchObject({
      entries: [
        {
          entryId: concise.item.id,
          revision: String(corrected.item.version),
          value: corrected.item.effect,
        },
      ],
    });
    expect(JSON.stringify(detailedProjection)).not.toContain(
      concise.item.effect,
    );
    const legacyDetailed = await compilePrivatePersonalContextUsing(
      connection.database,
      fixtureNamespace,
      owner.id,
    );
    expect(detailedProjection.dependencies).toEqual(
      legacyDetailed.dependencies,
    );

    const withdrawn = await personalContext.change(owner.id, concise.item.id, {
      action: "withdraw",
      expectedVersion: corrected.item.version,
      idempotencyKey: `pref_withdraw_${randomUUID().replaceAll("-", "")}`,
    });
    expect(withdrawn.item.status).toBe("withdrawn");
    const withdrawnProjection = await loadPrivateRuntimePreferenceProjection(
      connection.database,
      fixtureNamespace,
      owner.id,
    );
    expect(withdrawnProjection).toMatchObject({
      status: "allowed",
      profileProjections: [],
      profilePolicies: [],
      dependencies: [],
      deliveryPolicy: compilePrivateConversationDeliveryPolicy([]),
    });

    const restored = await personalContext.change(owner.id, concise.item.id, {
      action: "reactivate",
      expectedVersion: corrected.item.version,
      value: "concise",
      idempotencyKey: `pref_restore_${randomUUID().replaceAll("-", "")}`,
    });
    expect(restored.item.version).toBe(corrected.item.version + 1);
    const restoredProjection = await loadPrivateRuntimePreferenceProjection(
      connection.database,
      fixtureNamespace,
      owner.id,
    );
    expect(restoredProjection.status).toBe("allowed");
    if (restoredProjection.status !== "allowed") {
      throw new Error("Expected the restored preference projection.");
    }
    const restoredProfile = restoredProjection.profileProjections[0];
    expect(restoredProfile?.profileRevision).not.toBe(
      detailedProfile?.profileRevision,
    );
    expect(restoredProfile).toMatchObject({
      entries: [
        {
          entryId: concise.item.id,
          revision: String(restored.item.version),
          value: restored.item.effect,
        },
      ],
    });
  });

  it("holds the Using projection's owner share lock until its transaction ends", async () => {
    const fixtureNamespace = `${environment.DEMO_FIXTURE_NAMESPACE}-private-pref-lock-${randomUUID().replaceAll("-", "").slice(0, 12)}`;
    const [owner] = await seedFictionalPrincipals(
      connection.database,
      fixtureNamespace,
    );
    if (!owner) throw new Error("Expected a fictional principal.");
    const personalContext = createPersonalContextService({
      database: connection.database,
      fixtureNamespace,
    });
    const created = await personalContext.create(owner.id, {
      kind: "response_length",
      value: "concise",
      idempotencyKey: `pref_lock_create_${randomUUID().replaceAll("-", "")}`,
    });
    const ownerLockHeld = deferred<number>();
    const releaseOwnerLock = deferred<void>();
    const heldProjection = connection.database.transaction(
      async (transaction) => {
        const projection = await loadPrivateRuntimePreferenceProjectionUsing(
          transaction,
          fixtureNamespace,
          owner.id,
        );
        const backend = await transaction.execute(
          sql`select pg_backend_pid() as pid`,
        );
        const backendPid = Number(
          (backend.rows[0] as { pid?: number } | undefined)?.pid,
        );
        if (!Number.isInteger(backendPid) || backendPid < 1) {
          throw new Error("Expected a transaction backend PID.");
        }
        ownerLockHeld.resolve(backendPid);
        await releaseOwnerLock.promise;
        return projection;
      },
    );
    let changeSettled = false;
    let changePromise: ReturnType<typeof personalContext.change> | undefined;

    try {
      const blockerPid = await Promise.race([
        ownerLockHeld.promise,
        heldProjection.then(() => {
          throw new Error("Projection transaction ended before the barrier.");
        }),
      ]);
      changePromise = personalContext
        .change(owner.id, created.item.id, {
          action: "correct",
          expectedVersion: created.item.version,
          value: "detailed",
          idempotencyKey: `pref_lock_correct_${randomUUID().replaceAll("-", "")}`,
        })
        .finally(() => {
          changeSettled = true;
        });
      void changePromise.catch(() => undefined);
      const blockedMutationPid = await waitForBlockedOwnerUpdate(blockerPid);
      expect(blockedMutationPid).not.toBeNull();
      expect(changeSettled).toBe(false);
    } finally {
      releaseOwnerLock.resolve();
    }

    const heldResult = await heldProjection;
    if (!changePromise) throw new Error("Expected the correction request.");
    const changed = await changePromise;
    expect(heldResult).toMatchObject({ status: "allowed" });
    expect(changed.item).toMatchObject({
      version: created.item.version + 1,
      value: "detailed",
      status: "active",
    });
  });

  it("returns unavailable when an active item has no matching current version", async () => {
    const fixtureNamespace = `${environment.DEMO_FIXTURE_NAMESPACE}-private-pref-invalid-${randomUUID().replaceAll("-", "").slice(0, 12)}`;
    const [owner] = await seedFictionalPrincipals(
      connection.database,
      fixtureNamespace,
    );
    if (!owner) throw new Error("Expected a fictional principal.");
    const personalContext = createPersonalContextService({
      database: connection.database,
      fixtureNamespace,
    });
    const created = await personalContext.create(owner.id, {
      kind: "response_length",
      value: "concise",
      idempotencyKey: `pref_invalid_create_${randomUUID().replaceAll("-", "")}`,
    });

    const invalidated = await connection.database.execute(sql`
      update personal_context_items
      set current_version = ${created.item.version + 1}
      where fixture_namespace = ${fixtureNamespace}
        and owner_user_id = ${owner.id}
        and id = ${created.item.id}
    `);
    expect(invalidated.rowCount).toBe(1);

    const projection = await loadPrivateRuntimePreferenceProjection(
      connection.database,
      fixtureNamespace,
      owner.id,
    );
    expect(projection).toMatchObject({ status: "unavailable" });
  });
});
