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
} from "@/server/data/schema";
import { createActivityService } from "@/server/domain/room/activity-service";
import { createAgreementService } from "@/server/domain/room/agreement-service";
import { createActiveRoomHarness } from "./support/active-room-harness";

const now = new Date("2026-07-20T20:00:00.000Z");
const candidateId = "cook_simple_meal";

describe("[ACTIVE-087] Activity no-plan and lifecycle receipts", () => {
  let connection: DatabaseConnection;
  const base = parseTestDatabaseEnvironment(process.env);

  beforeAll(async () => {
    if (process.env.MODEL_PROVIDER !== "fake")
      throw new Error("Fake provider required");
    await attestTestDatabaseTarget(base.DATABASE_URL);
    connection = createDatabaseConnection(
      parseDemoSessionEnvironment(process.env),
    );
  });
  afterAll(async () => {
    if (connection) await connection.close();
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
    if (!stored) throw new Error("Expected a durable operation receipt.");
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

  it("different private preferences resolve no plan and keep the resulting round receipt on replay", async () => {
    const h = await setup();
    const firstInput = preference(`first-${randomUUID()}`);
    const first = await h.service.submitPreference(
      h.maya.id,
      h.caseId,
      firstInput,
    );
    const firstReplay = await h.service.submitPreference(
      h.maya.id,
      h.caseId,
      firstInput,
    );
    await compareReceipts(
      first.receipt,
      firstReplay.receipt,
      h.fixtureNamespace,
      h.maya.id,
      h.roundId,
      "activity.preference",
      1,
    );
    const secondInput = {
      ...preference(`second-${randomUUID()}`),
      candidateId: "short_parallel_walk",
    };
    const second = await h.service.submitPreference(
      h.daniel.id,
      h.caseId,
      secondInput,
    );
    expect(second.activity).toMatchObject({
      version: 2,
      status: "no_plan",
      matchedCandidate: null,
      plan: null,
    });
    const replay = await h.service.submitPreference(
      h.daniel.id,
      h.caseId,
      secondInput,
    );
    expect(replay.activity).toMatchObject({
      version: 2,
      status: "no_plan",
      matchedCandidate: null,
      plan: null,
    });
    const preferences = await connection.database
      .select()
      .from(activityPreferences)
      .where(
        and(
          eq(activityPreferences.roundId, h.roundId),
          eq(activityPreferences.fixtureNamespace, h.fixtureNamespace),
        ),
      );
    const confirmations = await connection.database
      .select()
      .from(activityConfirmations)
      .where(
        and(
          eq(activityConfirmations.roundId, h.roundId),
          eq(activityConfirmations.fixtureNamespace, h.fixtureNamespace),
        ),
      );
    const plans = await connection.database
      .select()
      .from(repairPlanVersions)
      .where(
        and(
          eq(repairPlanVersions.roundId, h.roundId),
          eq(repairPlanVersions.fixtureNamespace, h.fixtureNamespace),
        ),
      );
    expect(preferences).toHaveLength(2);
    expect(new Set(preferences.map((item) => item.participantUserId))).toEqual(
      new Set([h.maya.id, h.daniel.id]),
    );
    expect(confirmations).toHaveLength(0);
    expect(plans).toHaveLength(0);
    const mayaView = await h.room.getRoom(h.maya.id, h.caseId);
    const danielView = await h.room.getRoom(h.daniel.id, h.caseId);
    expect(mayaView.activity?.actorPreference).toEqual({
      preference: "select",
      candidateId,
    });
    expect(danielView.activity?.actorPreference).toEqual({
      preference: "select",
      candidateId: "short_parallel_walk",
    });
    await compareReceipts(
      second.receipt,
      replay.receipt,
      h.fixtureNamespace,
      h.daniel.id,
      h.roundId,
      "activity.preference",
      2,
    );
  });

  it("after a real relationship pause, exact and mismatched replays deny before exposing a receipt", async () => {
    const h = await setup();
    const input = preference(`pause-${randomUUID()}`);
    const saved = await h.service.submitPreference(h.maya.id, h.caseId, input);
    const replay = await h.service.submitPreference(h.maya.id, h.caseId, input);
    await compareReceipts(
      saved.receipt,
      replay.receipt,
      h.fixtureNamespace,
      h.maya.id,
      h.roundId,
      "activity.preference",
      1,
    );
    const room = await h.room.getRoom(h.maya.id, h.caseId);
    await h.lifecycle.pause(h.daniel.id, room.relationshipId, {
      expectedVersion: 1,
      idempotencyKey: `pause-${randomUUID()}`,
    });
    await expect(
      h.service.submitPreference(h.maya.id, h.caseId, input),
    ).rejects.toMatchObject({ code: "relationship_paused" });
    await expect(
      h.service.submitPreference(h.maya.id, h.caseId, {
        ...input,
        candidateId: "short_parallel_walk",
      }),
    ).rejects.toMatchObject({ code: "relationship_paused" });
    const preferences = await connection.database
      .select()
      .from(activityPreferences)
      .where(
        and(
          eq(activityPreferences.roundId, h.roundId),
          eq(activityPreferences.fixtureNamespace, h.fixtureNamespace),
        ),
      );
    expect(preferences).toHaveLength(1);
    expect(preferences[0]?.operationId).toBe(saved.receipt.operationId);
  });
});
