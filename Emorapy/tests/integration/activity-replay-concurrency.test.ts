import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { attestTestDatabaseTarget } from "../../scripts/database/postgresql-major-attestation";
import { parseTestDatabaseEnvironment } from "@/server/config/database-environment";
import { parseDemoSessionEnvironment } from "@/server/config/demo-session-environment";
import {
  createDatabaseConnection,
  type DatabaseConnection,
} from "@/server/data/database";
import {
  activityConfirmations,
  activityPreferences,
  operationReceipts,
  repairPlanVersions,
  repairPlans,
} from "@/server/data/schema";
import { createActivityService } from "@/server/domain/room/activity-service";
import { createAgreementService } from "@/server/domain/room/agreement-service";
import { createActiveRoomHarness } from "./support/active-room-harness";

const now = new Date("2026-07-20T20:00:00.000Z");
const candidateId = "cook_simple_meal";

describe("[ACTIVE-087] Activity concurrent durable receipts", () => {
  let connection: DatabaseConnection;
  let left: DatabaseConnection;
  let right: DatabaseConnection;
  const base = parseTestDatabaseEnvironment(process.env);

  beforeAll(async () => {
    if (process.env.MODEL_PROVIDER !== "fake")
      throw new Error("Fake provider required");
    await attestTestDatabaseTarget(base.DATABASE_URL);
    const environment = parseDemoSessionEnvironment(process.env);
    connection = createDatabaseConnection(environment);
    left = createDatabaseConnection(environment);
    right = createDatabaseConnection(environment);
  });
  afterAll(async () => {
    await Promise.all([connection?.close(), left?.close(), right?.close()]);
  });

  async function setup() {
    const fixtureNamespace = `${base.DEMO_FIXTURE_NAMESPACE}-${randomUUID()}`;
    const harness = await createActiveRoomHarness({
      connection,
      fixtureNamespace,
      now,
      keyPrefix: `receipt-${randomUUID()}`,
    });
    const agreement = createAgreementService({
      database: connection.database,
      fixtureNamespace,
      now: () => now,
    });
    const room = await harness.room.getRoom(harness.maya.id, harness.caseId);
    await agreement.act(harness.maya.id, harness.caseId, null, {
      action: "skip",
      expectedRoomVersion: room.roomVersion,
      expectedLatestAgreementVersion: 0,
      sourceFrameId: harness.generated.result.frame.id,
      sourceFrameVersion: harness.generated.result.frame.version,
      sourceManifestHash: harness.generated.result.frame.manifestHash,
      idempotencyKey: `skip-${randomUUID()}`,
    });
    const service = createActivityService({
      database: connection.database,
      fixtureNamespace,
      now: () => now,
    });
    const ready = await harness.room.getRoom(harness.maya.id, harness.caseId);
    const started = await service.start(harness.maya.id, harness.caseId, {
      expectedRoomVersion: ready.roomVersion,
      expectedCatalogVersion: "activity_catalog_v1",
      expectedLatestAgreementVersion: ready.agreement?.latestVersion ?? 0,
      expectedActiveAgreementVersion: ready.agreement?.active?.version ?? null,
      expectedUnresolvedId: ready.agreement?.latestUnresolved?.id ?? null,
      idempotencyKey: `start-${randomUUID()}`,
    });
    return {
      ...harness,
      service,
      fixtureNamespace,
      roundId: started.activity.id,
    };
  }

  const preference = (key: string) => ({
    expectedRoundVersion: 1,
    expectedCatalogVersion: "activity_catalog_v1" as const,
    preference: "select" as const,
    candidateId,
    idempotencyKey: key,
  });
  const confirmation = (key: string) => ({
    expectedRoundVersion: 2,
    expectedCatalogVersion: "activity_catalog_v1" as const,
    candidateId,
    idempotencyKey: key,
  });
  type Receipt = {
    operationId: string;
    commandType: string;
    targetId: string;
    resultingVersion: number;
    idempotencyStatus: "created" | "replayed";
    committedAt: string;
  };

  async function compareReceipts(
    first: Receipt,
    replay: Receipt,
    namespace: string,
    actor: string,
    target: string,
    command: string,
    resultingVersion: number,
  ) {
    const [stored] = await connection.database
      .select()
      .from(operationReceipts)
      .where(
        and(
          eq(operationReceipts.id, first.operationId),
          eq(operationReceipts.fixtureNamespace, namespace),
        ),
      );
    expect(stored).toBeDefined();
    if (!stored) throw new Error("Expected the durable Activity receipt.");
    expect(stored.actorUserId).toBe(actor);
    expect(first.idempotencyStatus).toBe("created");
    expect(replay.idempotencyStatus).toBe("replayed");
    const expected = {
      operationId: stored.id,
      commandType: stored.commandType,
      targetId: stored.targetId,
      resultingVersion: stored.resultingVersion,
      committedAt: stored.committedAt.toISOString(),
    };
    expect(first).toEqual({ ...expected, idempotencyStatus: "created" });
    expect(replay).toEqual({ ...expected, idempotencyStatus: "replayed" });
    expect(expected).toMatchObject({
      commandType: command,
      targetId: target,
      resultingVersion,
    });
  }

  it.each(["preference", "confirmation"] as const)(
    "serializes concurrent same-key %s requests across two database pools",
    async (kind) => {
      const h = await setup();
      const key = `parallel-${kind}-${randomUUID()}`;
      const firstPreference = await h.service.submitPreference(
        h.maya.id,
        h.caseId,
        preference(kind === "preference" ? key : `first-${randomUUID()}`),
      );
      let firstConfirmation: Receipt | undefined;
      if (kind === "confirmation") {
        await h.service.submitPreference(
          h.daniel.id,
          h.caseId,
          preference(`second-${randomUUID()}`),
        );
        firstConfirmation = (
          await h.service.confirm(h.maya.id, h.caseId, confirmation(key))
        ).receipt;
      }
      const leftService = createActivityService({
        database: left.database,
        fixtureNamespace: h.fixtureNamespace,
        now: () => now,
      });
      const rightService = createActivityService({
        database: right.database,
        fixtureNamespace: h.fixtureNamespace,
        now: () => now,
      });
      const leftPid = (
        await left.pool.query<{ pid: number }>("select pg_backend_pid() as pid")
      ).rows[0]!.pid;
      const rightPid = (
        await right.pool.query<{ pid: number }>(
          "select pg_backend_pid() as pid",
        )
      ).rows[0]!.pid;
      expect(leftPid).not.toBe(rightPid);
      const blocker = await connection.pool.connect();
      await blocker.query("begin");
      await blocker.query(
        "select id from repair_cases where id = $1 and fixture_namespace = $2 for update",
        [h.caseId, h.fixtureNamespace],
      );
      const invoke = (service: typeof h.service) =>
        kind === "preference"
          ? service.submitPreference(h.daniel.id, h.caseId, preference(key))
          : service.confirm(h.daniel.id, h.caseId, confirmation(key));
      const pending = Promise.all([invoke(leftService), invoke(rightService)]);
      try {
        await expect
          .poll(
            async () => {
              const result = await connection.pool.query<{ pid: number }>(
                "select pid from pg_stat_activity where pid = any($1::int[]) and wait_event_type = 'Lock'",
                [[leftPid, rightPid]],
              );
              return result.rowCount;
            },
            { timeout: 5000 },
          )
          .toBe(2);
      } finally {
        await blocker.query("commit");
        blocker.release();
      }
      const responses = await pending;
      const created = responses.find(
        (result) => result.receipt.idempotencyStatus === "created",
      );
      const replayed = responses.find(
        (result) => result.receipt.idempotencyStatus === "replayed",
      );
      expect(created).toBeDefined();
      expect(replayed).toBeDefined();
      if (!created || !replayed)
        throw new Error("Expected created and replayed results.");
      await compareReceipts(
        created.receipt,
        replayed.receipt,
        h.fixtureNamespace,
        h.daniel.id,
        h.roundId,
        kind === "preference" ? "activity.preference" : "activity.confirm",
        kind === "preference" ? 2 : 3,
      );
      const otherReceipt =
        kind === "preference" ? firstPreference.receipt : firstConfirmation!;
      expect(otherReceipt.operationId).not.toBe(created.receipt.operationId);
      const sameKeyReceipts = await connection.database
        .select()
        .from(operationReceipts)
        .where(
          and(
            eq(operationReceipts.fixtureNamespace, h.fixtureNamespace),
            eq(
              operationReceipts.commandType,
              kind === "preference"
                ? "activity.preference"
                : "activity.confirm",
            ),
            eq(operationReceipts.idempotencyKey, key),
          ),
        );
      expect(sameKeyReceipts).toHaveLength(2);
      expect(
        new Set(sameKeyReceipts.map((receipt) => receipt.actorUserId)),
      ).toEqual(new Set([h.maya.id, h.daniel.id]));
      const decisions =
        kind === "preference"
          ? await connection.database
              .select()
              .from(activityPreferences)
              .where(
                and(
                  eq(activityPreferences.roundId, h.roundId),
                  eq(activityPreferences.fixtureNamespace, h.fixtureNamespace),
                ),
              )
          : await connection.database
              .select()
              .from(activityConfirmations)
              .where(
                and(
                  eq(activityConfirmations.roundId, h.roundId),
                  eq(
                    activityConfirmations.fixtureNamespace,
                    h.fixtureNamespace,
                  ),
                ),
              );
      expect(decisions).toHaveLength(2);
      expect(new Set(decisions.map((item) => item.participantUserId))).toEqual(
        new Set([h.maya.id, h.daniel.id]),
      );
      expect(
        decisions.find((item) => item.participantUserId === h.daniel.id)
          ?.operationId,
      ).toBe(created.receipt.operationId);
      const plans = await connection.database
        .select()
        .from(repairPlans)
        .where(
          and(
            eq(repairPlans.roundId, h.roundId),
            eq(repairPlans.fixtureNamespace, h.fixtureNamespace),
          ),
        );
      const versions = await connection.database
        .select()
        .from(repairPlanVersions)
        .where(
          and(
            eq(repairPlanVersions.roundId, h.roundId),
            eq(repairPlanVersions.fixtureNamespace, h.fixtureNamespace),
          ),
        );
      expect(plans).toHaveLength(kind === "confirmation" ? 1 : 0);
      expect(versions).toHaveLength(kind === "confirmation" ? 1 : 0);
      if (kind === "confirmation") {
        expect(versions[0]).toMatchObject({
          planId: plans[0]?.id,
          operationId: created.receipt.operationId,
        });
      }
      await expect(
        invoke(kind === "preference" ? leftService : rightService),
      ).resolves.toMatchObject({
        receipt: {
          idempotencyStatus: "replayed",
          operationId: created.receipt.operationId,
        },
      });
      const otherKey = `different-${randomUUID()}`;
      await expect(
        kind === "preference"
          ? h.service.submitPreference(
              h.daniel.id,
              h.caseId,
              preference(otherKey),
            )
          : h.service.confirm(h.daniel.id, h.caseId, confirmation(otherKey)),
      ).rejects.toMatchObject({ code: "stale_version" });
      expect(
        await connection.database
          .select()
          .from(operationReceipts)
          .where(
            and(
              eq(operationReceipts.fixtureNamespace, h.fixtureNamespace),
              eq(operationReceipts.actorUserId, h.daniel.id),
              eq(operationReceipts.idempotencyKey, otherKey),
            ),
          ),
      ).toHaveLength(0);
    },
  );
});
