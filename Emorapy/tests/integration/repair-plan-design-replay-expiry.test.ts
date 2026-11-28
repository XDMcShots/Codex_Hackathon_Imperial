import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";

import { and, count, eq } from "drizzle-orm";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { parseDemoSessionEnvironment } from "@/server/config/demo-session-environment";
import { parseRepairPlanCoDesignEnvironment } from "@/server/config/repair-plan-co-design-environment";
import {
  createDatabaseConnection,
  type DatabaseConnection,
} from "@/server/data/database";
import { roomDomainEvents } from "@/server/data/schema";
import { createAgreementService } from "@/server/domain/room/agreement-service";
import { createRepairPlanDesignService } from "@/server/domain/room/repair-plan-design-service";

import { createActiveRoomHarness } from "./support/active-room-harness";

const migrationsFolder = fileURLToPath(
  new URL("../../drizzle", import.meta.url),
);
const baseTime = new Date("2026-08-09T12:00:00.000Z");
const enabledEnvironment = parseRepairPlanCoDesignEnvironment({
  REPAIR_PLAN_CO_DESIGN_V1: "enabled",
});

describe("Repair Plan design replay expiry", () => {
  let connection: DatabaseConnection;
  const environment = parseDemoSessionEnvironment(process.env);
  const fixtureNamespace = `${environment.DEMO_FIXTURE_NAMESPACE}-rp001d-replay-expiry-${randomUUID()}`;

  beforeAll(async () => {
    connection = createDatabaseConnection(environment);
    await migrate(connection.database, { migrationsFolder });
  });

  afterAll(async () => {
    await connection.close();
  });

  it("[EMO-RP-CO-DESIGN-011] refreshes an expired state before returning an idempotent replay", async () => {
    const harness = await createActiveRoomHarness({
      connection,
      fixtureNamespace,
      now: baseTime,
      keyPrefix: "rp1d-replay-expiry",
    });
    const agreementService = createAgreementService({
      database: connection.database,
      fixtureNamespace,
      now: () => baseTime,
    });
    const room = await harness.room.getRoom(harness.maya.id, harness.caseId);
    await agreementService.act(harness.maya.id, harness.caseId, null, {
      action: "skip",
      expectedRoomVersion: room.roomVersion,
      expectedLatestAgreementVersion: 0,
      sourceFrameId: harness.generated.result.frame.id,
      sourceFrameVersion: harness.generated.result.frame.version,
      sourceManifestHash: harness.generated.result.frame.manifestHash,
      idempotencyKey: "rp1d-replay-expiry-agreement",
    });

    let clock = baseTime;
    const designService = createRepairPlanDesignService({
      database: connection.database,
      fixtureNamespace,
      environment: enabledEnvironment,
      now: () => clock,
    });
    const beforeStart = await designService.read(
      harness.maya.id,
      harness.caseId,
    );
    if (!beforeStart.startContext) {
      throw new Error("Expected start authority.");
    }
    await designService.start(harness.maya.id, harness.caseId, {
      ...beforeStart.startContext,
      idempotencyKey: "rp1d-replay-expiry-start",
    });

    clock = new Date(baseTime.getTime() + 8 * 24 * 60 * 60 * 1_000);
    const replayed = await designService.start(
      harness.maya.id,
      harness.caseId,
      {
        ...beforeStart.startContext,
        idempotencyKey: "rp1d-replay-expiry-start",
      },
    );

    expect(replayed.receipt.idempotencyStatus).toBe("replayed");
    expect(replayed.design.currentSession).toBeNull();
    expect(replayed.design.history[0]?.state).toBe("expired");

    const [eventCount] = await connection.database
      .select({ value: count() })
      .from(roomDomainEvents)
      .where(
        and(
          eq(roomDomainEvents.caseId, harness.caseId),
          eq(roomDomainEvents.eventType, "room_repair_plan.changed"),
          eq(roomDomainEvents.fixtureNamespace, fixtureNamespace),
        ),
      );
    expect(eventCount?.value).toBe(2);
  });
});
