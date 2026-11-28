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
  activityRounds,
  operationReceipts,
  repairCases,
  repairPlanVersions,
  roomDomainEvents,
} from "@/server/data/schema";
import { createActivityService } from "@/server/domain/room/activity-service";
import { createAgreementService } from "@/server/domain/room/agreement-service";
import { createActiveRoomHarness } from "./support/active-room-harness";

const now = new Date("2026-07-20T20:00:00.000Z");
const candidateId = "cook_simple_meal";

describe("[ACTIVE-087] Activity durable replay receipts", () => {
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

  it("second preference resolves a match with the same resulting round receipt as storage and replay", async () => {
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
    const secondInput = preference(`second-${randomUUID()}`);
    const second = await h.service.submitPreference(
      h.daniel.id,
      h.caseId,
      secondInput,
    );
    expect(second.activity).toMatchObject({
      version: 2,
      status: "awaiting_confirmation",
    });
    const replay = await h.service.submitPreference(
      h.daniel.id,
      h.caseId,
      secondInput,
    );
    await expect(
      h.service.submitPreference(h.daniel.id, h.caseId, {
        ...secondInput,
        candidateId: "short_parallel_walk",
      }),
    ).rejects.toMatchObject({ code: "duplicate_mismatch" });
    await expect(
      h.service.submitPreference(randomUUID(), h.caseId, secondInput),
    ).rejects.toMatchObject({ code: "not_found" });
    const preferences = await connection.database
      .select()
      .from(activityPreferences)
      .where(
        and(
          eq(activityPreferences.roundId, h.roundId),
          eq(activityPreferences.fixtureNamespace, h.fixtureNamespace),
        ),
      );
    expect(preferences).toHaveLength(2);
    expect(new Set(preferences.map((item) => item.participantUserId))).toEqual(
      new Set([h.maya.id, h.daniel.id]),
    );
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

  it("second confirmation activates exactly one plan and preserves the resulting round receipt across replay", async () => {
    const h = await setup();
    await h.service.submitPreference(
      h.maya.id,
      h.caseId,
      preference(`maya-${randomUUID()}`),
    );
    await h.service.submitPreference(
      h.daniel.id,
      h.caseId,
      preference(`daniel-${randomUUID()}`),
    );
    const firstInput = confirmation(`first-${randomUUID()}`);
    const first = await h.service.confirm(h.maya.id, h.caseId, firstInput);
    const firstReplay = await h.service.confirm(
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
      "activity.confirm",
      2,
    );
    const secondInput = confirmation(`second-${randomUUID()}`);
    const second = await h.service.confirm(h.daniel.id, h.caseId, secondInput);
    expect(second.activity).toMatchObject({
      version: 3,
      status: "plan_active",
      plan: { status: "active", version: 1 },
    });
    const replay = await h.service.confirm(h.daniel.id, h.caseId, secondInput);
    await expect(
      h.service.confirm(h.daniel.id, h.caseId, {
        ...secondInput,
        expectedRoundVersion: 3,
      }),
    ).rejects.toMatchObject({ code: "duplicate_mismatch" });
    await expect(
      h.service.confirm(randomUUID(), h.caseId, secondInput),
    ).rejects.toMatchObject({ code: "not_found" });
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
    expect(confirmations).toHaveLength(2);
    expect(
      new Set(confirmations.map((item) => item.participantUserId)),
    ).toEqual(new Set([h.maya.id, h.daniel.id]));
    expect(plans).toHaveLength(1);
    await compareReceipts(
      second.receipt,
      replay.receipt,
      h.fixtureNamespace,
      h.daniel.id,
      h.roundId,
      "activity.confirm",
      3,
    );
  });

  it.each(["preference", "confirmation"] as const)(
    "rolls back receipt and activity state when the %s insert collides after receipt creation",
    async (kind) => {
      const h = await setup();
      await h.service.submitPreference(
        h.maya.id,
        h.caseId,
        preference(`rollback-first-${randomUUID()}`),
      );
      if (kind === "confirmation") {
        await h.service.submitPreference(
          h.daniel.id,
          h.caseId,
          preference(`rollback-second-${randomUUID()}`),
        );
        await h.service.confirm(
          h.maya.id,
          h.caseId,
          confirmation(`rollback-confirm-${randomUUID()}`),
        );
      }
      const beforePreferences = await connection.database
        .select()
        .from(activityPreferences)
        .where(
          and(
            eq(activityPreferences.fixtureNamespace, h.fixtureNamespace),
            eq(activityPreferences.roundId, h.roundId),
          ),
        );
      const beforeConfirmations = await connection.database
        .select()
        .from(activityConfirmations)
        .where(
          and(
            eq(activityConfirmations.fixtureNamespace, h.fixtureNamespace),
            eq(activityConfirmations.roundId, h.roundId),
          ),
        );
      const beforeRound = await connection.database
        .select()
        .from(activityRounds)
        .where(eq(activityRounds.id, h.roundId));
      const beforeCase = await connection.database
        .select()
        .from(repairCases)
        .where(eq(repairCases.id, h.caseId));
      const beforeEvents = await connection.database
        .select()
        .from(roomDomainEvents)
        .where(
          and(
            eq(roomDomainEvents.fixtureNamespace, h.fixtureNamespace),
            eq(roomDomainEvents.caseId, h.caseId),
          ),
        );
      const collisionId =
        kind === "preference"
          ? beforePreferences[0]?.id
          : beforeConfirmations[0]?.id;
      if (!collisionId)
        throw new Error(
          "Expected an existing fictional row for the collision.",
        );
      const operationId = randomUUID();
      const ids = [operationId, collisionId];
      const collidingService = createActivityService({
        database: connection.database,
        fixtureNamespace: h.fixtureNamespace,
        now: () => now,
        createId: () => {
          const id = ids.shift();
          if (!id) throw new Error("Unexpected additional identifier request.");
          return id;
        },
      });
      const key = `rollback-${kind}-${randomUUID()}`;
      const operation =
        kind === "preference"
          ? collidingService.submitPreference(
              h.daniel.id,
              h.caseId,
              preference(key),
            )
          : collidingService.confirm(h.daniel.id, h.caseId, confirmation(key));
      await expect(operation).rejects.toMatchObject({
        cause: {
          code: "23505",
          constraint: `activity_${kind === "preference" ? "preferences" : "confirmations"}_pkey`,
        },
      });
      expect(ids).toHaveLength(0);
      const receipt = await connection.database
        .select()
        .from(operationReceipts)
        .where(eq(operationReceipts.id, operationId));
      expect(receipt).toHaveLength(0);
      expect(
        await connection.database
          .select()
          .from(activityPreferences)
          .where(
            and(
              eq(activityPreferences.fixtureNamespace, h.fixtureNamespace),
              eq(activityPreferences.roundId, h.roundId),
            ),
          ),
      ).toEqual(beforePreferences);
      expect(
        await connection.database
          .select()
          .from(activityConfirmations)
          .where(
            and(
              eq(activityConfirmations.fixtureNamespace, h.fixtureNamespace),
              eq(activityConfirmations.roundId, h.roundId),
            ),
          ),
      ).toEqual(beforeConfirmations);
      expect(
        await connection.database
          .select()
          .from(activityRounds)
          .where(eq(activityRounds.id, h.roundId)),
      ).toEqual(beforeRound);
      expect(
        await connection.database
          .select()
          .from(repairCases)
          .where(eq(repairCases.id, h.caseId)),
      ).toEqual(beforeCase);
      expect(
        await connection.database
          .select()
          .from(roomDomainEvents)
          .where(
            and(
              eq(roomDomainEvents.fixtureNamespace, h.fixtureNamespace),
              eq(roomDomainEvents.caseId, h.caseId),
            ),
          ),
      ).toEqual(beforeEvents);
    },
  );
});
