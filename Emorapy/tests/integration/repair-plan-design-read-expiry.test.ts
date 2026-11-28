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

describe("Repair Plan design expiry readback", () => {
  let connection: DatabaseConnection;
  const environment = parseDemoSessionEnvironment(process.env);
  const fixtureNamespace = `${environment.DEMO_FIXTURE_NAMESPACE}-rp001d-read-expiry-${randomUUID()}`;

  beforeAll(async () => {
    connection = createDatabaseConnection(environment);
    await migrate(connection.database, { migrationsFolder });
  });

  afterAll(async () => {
    await connection.close();
  });

  it("[EMO-RP-CO-DESIGN-010] materializes expiry on a read without exposing stale actions", async () => {
    const harness = await createActiveRoomHarness({
      connection,
      fixtureNamespace,
      now: baseTime,
      keyPrefix: "rp1d-read-expiry",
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
      idempotencyKey: "rp1d-read-expiry-agreement",
    });

    let clock = baseTime;
    const designService = createRepairPlanDesignService({
      database: connection.database,
      fixtureNamespace,
      environment: enabledEnvironment,
      now: () => clock,
    });
    const beforeExpiry = await designService.read(
      harness.maya.id,
      harness.caseId,
    );
    if (!beforeExpiry.startContext) {
      throw new Error("Expected start authority.");
    }
    await designService.start(harness.maya.id, harness.caseId, {
      ...beforeExpiry.startContext,
      idempotencyKey: "rp1d-read-expiry-start",
    });

    clock = new Date(baseTime.getTime() + 8 * 24 * 60 * 60 * 1_000);
    const afterExpiry = await designService.read(
      harness.maya.id,
      harness.caseId,
    );

    expect(afterExpiry.currentSession).toBeNull();
    expect(afterExpiry.history[0]?.state).toBe("expired");
    expect(afterExpiry.startContext).toBeTruthy();

    const [eventCountAfterExpiry] = await connection.database
      .select({ value: count() })
      .from(roomDomainEvents)
      .where(
        and(
          eq(roomDomainEvents.caseId, harness.caseId),
          eq(roomDomainEvents.eventType, "room_repair_plan.changed"),
          eq(roomDomainEvents.fixtureNamespace, fixtureNamespace),
        ),
      );
    expect(eventCountAfterExpiry?.value).toBe(2);

    const repeatedRead = await designService.read(
      harness.maya.id,
      harness.caseId,
    );
    expect(repeatedRead.currentSession).toBeNull();
    expect(repeatedRead.history[0]?.state).toBe("expired");

    const [eventCountAfterRepeatedRead] = await connection.database
      .select({ value: count() })
      .from(roomDomainEvents)
      .where(
        and(
          eq(roomDomainEvents.caseId, harness.caseId),
          eq(roomDomainEvents.eventType, "room_repair_plan.changed"),
          eq(roomDomainEvents.fixtureNamespace, fixtureNamespace),
        ),
      );
    expect(eventCountAfterRepeatedRead?.value).toBe(2);
  });
});
