import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { eq } from "drizzle-orm";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parseDemoSessionEnvironment } from "@/server/config/demo-session-environment";
import {
  createDatabaseConnection,
  type DatabaseConnection,
} from "@/server/data/database";
import {
  providerOperationGraphs,
  providerScopedRolloutAuthorities,
} from "@/server/data/schema";
import { createSharedScopedRolloutService } from "@/server/runtime/shared-scoped-rollout-service";
import { sharedRolloutScopeDigest } from "@/server/ai/provider-control/shared-scoped-rollout-contract";
const clock = new Date("2026-10-03T12:00:00Z");
const profile = "a".repeat(64);
function scope() {
  return {
    roomId: randomUUID(),
    caseId: randomUUID(),
    relationshipId: randomUUID(),
    relationshipVersion: 1,
    participants: [
      { principalId: randomUUID(), caseVersion: 1, relationshipVersion: 1 },
      { principalId: randomUUID(), caseVersion: 1, relationshipVersion: 1 },
    ],
  };
}
describe("B1 durable scoped rollout authority", () => {
  let connection: DatabaseConnection;
  beforeAll(async () => {
    connection = createDatabaseConnection(
      parseDemoSessionEnvironment(process.env),
    );
    await migrate(connection.database, {
      migrationsFolder: fileURLToPath(
        new URL("../../drizzle", import.meta.url),
      ),
    });
  });
  afterAll(async () => connection.close());
  async function setup(mode: "scoped" | "disabled" = "scoped") {
    const namespace = `b1-rollout-${randomUUID()}`;
    const canonical = scope();
    let time = clock;
    const service = createSharedScopedRolloutService({
      database: connection.database,
      fixtureNamespace: namespace,
      profileDigest: profile,
      mode,
      now: () => time,
    });
    const row = {
      rolloutId: randomUUID(),
      scopeDigest: sharedRolloutScopeDigest(namespace, canonical),
      providerExecutionProfileDigest: profile,
      revision: 1,
      state: "active" as const,
      notBefore: clock,
      expiresAt: new Date(clock.getTime() + 60000),
      ceilingNanoUsd: 1000,
    };
    await service.register(row);
    const graph = async () => {
      const id = randomUUID();
      await connection.database.insert(providerOperationGraphs).values({
        graphId: id,
        operationId: id,
        taskId: "AI-SHR-CONVERSE-001",
        inputProfileId: "shared_direct_mention_v2",
        scopeKeyDigest: row.scopeDigest,
        authorizationState: "authorized",
        authorizationRevision: 1,
        authorizationDecisionDigest: profile,
        fixtureNamespace: namespace,
      });
      return id;
    };
    const read = async () => {
      const [value] = await connection.database
        .select()
        .from(providerScopedRolloutAuthorities)
        .where(eq(providerScopedRolloutAuthorities.rolloutId, row.rolloutId));
      return value!;
    };
    return {
      namespace,
      canonical,
      service,
      row,
      graph,
      read,
      setTime: (v: Date) => {
        time = v;
      },
    };
  }
  it("disables even an active row when configuration is disabled", async () => {
    const t = await setup("disabled");
    expect(await t.service.available(t.canonical)).toBe(false);
    await expect(
      connection.database.transaction((tx) =>
        t.service.claimWithin(tx, t.canonical, randomUUID(), 100),
      ),
    ).rejects.toMatchObject({ code: "model_unavailable" });
    expect((await t.read()).claimedOperationId).toBeNull();
  });
  it("does not provision a missing scope or use a different namespace/profile", async () => {
    const t = await setup();
    expect(await t.service.available(scope())).toBe(false);
    expect(await t.service.available(null)).toBe(false);
    for (const changed of [
      { fixtureNamespace: `other-${randomUUID()}`, profileDigest: profile },
      { fixtureNamespace: t.namespace, profileDigest: "b".repeat(64) },
    ]) {
      const s = createSharedScopedRolloutService({
        database: connection.database,
        ...changed,
        mode: "scoped",
        now: () => clock,
      });
      expect(await s.available(t.canonical)).toBe(false);
    }
  });
  it.each(["roomId", "caseId", "relationshipVersion", "participants"] as const)(
    "rejects changed canonical %s",
    async (field) => {
      const t = await setup();
      const changed =
        field === "participants"
          ? {
              ...t.canonical,
              participants: t.canonical.participants.map((p) => ({
                ...p,
                caseVersion: p.caseVersion + 1,
              })),
            }
          : field === "relationshipVersion"
            ? { ...t.canonical, relationshipVersion: 2 }
            : { ...t.canonical, [field]: randomUUID() };
      expect(await t.service.available(changed)).toBe(false);
      await expect(
        connection.database.transaction((tx) =>
          t.service.claimWithin(tx, changed, randomUUID(), 100),
        ),
      ).rejects.toMatchObject({ code: "model_unavailable" });
    },
  );
  it("enforces not-before, expiry, revocation and conservative exposure", async () => {
    const t = await setup();
    t.setTime(new Date(clock.getTime() - 1));
    expect(await t.service.available(t.canonical)).toBe(false);
    t.setTime(t.row.expiresAt);
    expect(await t.service.available(t.canonical)).toBe(false);
    t.setTime(clock);
    for (const cost of [0, 1001, 1.5, Number.NaN])
      await expect(
        connection.database.transaction(async (tx) =>
          t.service.claimWithin(tx, t.canonical, await t.graph(), cost),
        ),
      ).rejects.toMatchObject({ code: "model_unavailable" });
    await connection.database
      .update(providerScopedRolloutAuthorities)
      .set({ state: "revoked" })
      .where(eq(providerScopedRolloutAuthorities.rolloutId, t.row.rolloutId));
    expect(await t.service.available(t.canonical)).toBe(false);
  });
  it("commits at most one slot across concurrent operation IDs and restarts", async () => {
    const t = await setup();
    const ids = await Promise.all([t.graph(), t.graph()]);
    const results = await Promise.allSettled(
      ids.map((id) =>
        connection.database.transaction((tx) =>
          t.service.claimWithin(tx, t.canonical, id, 500),
        ),
      ),
    );
    expect(results.filter((x) => x.status === "fulfilled")).toHaveLength(1);
    expect(await t.read()).toMatchObject({
      state: "consumed",
      reservedNanoUsd: 500,
    });
    expect(await t.service.available(t.canonical)).toBe(false);
    const restarted = createSharedScopedRolloutService({
      database: connection.database,
      fixtureNamespace: t.namespace,
      profileDigest: profile,
      mode: "scoped",
      now: () => clock,
    });
    await expect(
      connection.database.transaction((tx) =>
        restarted.claimWithin(tx, t.canonical, ids[0]!, 500),
      ),
    ).rejects.toMatchObject({ code: "model_unavailable" });
  });
  it("rolls the run claim back when the surrounding write-ahead transaction fails", async () => {
    const t = await setup();
    const id = await t.graph();
    await expect(
      connection.database.transaction(async (tx) => {
        await t.service.claimWithin(tx, t.canonical, id, 500);
        throw Error("synthetic_transaction_failure");
      }),
    ).rejects.toThrow("synthetic_transaction_failure");
    expect(await t.read()).toMatchObject({
      state: "active",
      claimedOperationId: null,
      reservedNanoUsd: null,
    });
    await connection.database.transaction((tx) =>
      t.service.claimWithin(tx, t.canonical, id, 500),
    );
    expect((await t.read()).state).toBe("consumed");
  });
  it("checks expiry after waiting for the authority row lock", async () => {
    const t = await setup();
    const id = await t.graph();
    let release!: () => void;
    let locked!: () => void;
    const ready = new Promise<void>((r) => {
      locked = r;
    });
    const holding = connection.database.transaction(async (tx) => {
      await tx
        .select()
        .from(providerScopedRolloutAuthorities)
        .where(eq(providerScopedRolloutAuthorities.rolloutId, t.row.rolloutId))
        .for("update");
      locked();
      await new Promise<void>((r) => {
        release = r;
      });
    });
    await ready;
    let started!: () => void;
    const dispatchStarted = new Promise<void>((resolve) => {
      started = resolve;
    });
    const pending = connection.database.transaction((tx) => {
      const claim = t.service.claimWithin(tx, t.canonical, id, 500);
      started();
      return claim;
    });
    await dispatchStarted;
    t.setTime(t.row.expiresAt);
    release();
    await holding;
    await expect(pending).rejects.toMatchObject({ code: "model_unavailable" });
    expect((await t.read()).state).toBe("active");
  });
  it("enforces SQL claim-null, ceiling and namespace foreign-key constraints", async () => {
    const t = await setup();
    const id = await t.graph();
    await expect(
      connection.database
        .update(providerScopedRolloutAuthorities)
        .set({
          state: "consumed",
          claimedOperationId: id,
          reservedNanoUsd: null,
          claimedAt: clock,
        })
        .where(eq(providerScopedRolloutAuthorities.rolloutId, t.row.rolloutId)),
    ).rejects.toThrow();
    await expect(
      connection.database
        .update(providerScopedRolloutAuthorities)
        .set({
          state: "consumed",
          claimedOperationId: id,
          reservedNanoUsd: 1001,
          claimedAt: clock,
        })
        .where(eq(providerScopedRolloutAuthorities.rolloutId, t.row.rolloutId)),
    ).rejects.toThrow();
    await expect(
      connection.database
        .update(providerScopedRolloutAuthorities)
        .set({
          state: "consumed",
          claimedOperationId: randomUUID(),
          reservedNanoUsd: 500,
          claimedAt: clock,
        })
        .where(eq(providerScopedRolloutAuthorities.rolloutId, t.row.rolloutId)),
    ).rejects.toThrow();
    expect((await t.read()).state).toBe("active");
  });
});
