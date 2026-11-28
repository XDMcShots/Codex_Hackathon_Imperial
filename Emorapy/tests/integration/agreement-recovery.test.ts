import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";

import { and, count, eq } from "drizzle-orm";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { createFakeModelAdapter } from "@/server/ai/fake/fake-model-adapter";
import { parseDemoSessionEnvironment } from "@/server/config/demo-session-environment";
import {
  createDatabaseConnection,
  type DatabaseConnection,
} from "@/server/data/database";
import { agreementDraftRuns } from "@/server/data/schema";
import { createAgreementDraftService } from "@/server/domain/room/agreement-draft-service";
import { createRoomService } from "@/server/domain/room/room-service";
import { createActiveRoomHarness } from "./support/active-room-harness";

describe("Agreement recovery admission", () => {
  let connection: DatabaseConnection;
  const environment = parseDemoSessionEnvironment(process.env);
  const namespace = `${environment.DEMO_FIXTURE_NAMESPACE}-agr045-${randomUUID()}`;
  let ordinal = 0;
  const now = new Date("2026-09-20T00:00:00Z");

  beforeAll(async () => {
    connection = createDatabaseConnection(environment);
    await migrate(connection.database, {
      migrationsFolder: fileURLToPath(
        new URL("../../drizzle", import.meta.url),
      ),
    });
  });
  afterAll(async () => connection.close());

  async function setup() {
    const fixtureNamespace = `${namespace}-${++ordinal}`;
    const harness = await createActiveRoomHarness({
      connection,
      fixtureNamespace,
      now,
      keyPrefix: `agr045-${ordinal}`,
    });
    const room = await harness.room.getRoom(harness.maya.id, harness.caseId);
    return {
      ...harness,
      input: {
        expectedRoomVersion: room.roomVersion,
        expectedCharterVersion: room.charter.version,
        expectedLatestAgreementVersion: 0,
        expectedPendingAgreementVersion: null,
        expectedActiveAgreementVersion: null,
        idempotencyKey: "agr045-original-operation",
      },
    };
  }

  it("[EMO-ACTIVE-045] a withheld intent rejects a different key and stays actor-private on readback", async () => {
    const h = await setup();
    const fake = createFakeModelAdapter({ fixture: "invalid_schema" });
    const invoke = vi.fn(fake.invoke);
    const service = createAgreementDraftService({
      database: connection.database,
      fixtureNamespace: h.fixtureNamespace,
      now: () => now,
      modelAdapterFactory: () => ({ invoke }),
    });
    await expect(
      service.generate(h.maya.id, h.caseId, h.input),
    ).rejects.toMatchObject({ code: "invalid_model_output" });
    await expect(
      service.generate(h.maya.id, h.caseId, {
        ...h.input,
        idempotencyKey: "agr045-different-operation",
      }),
    ).rejects.toMatchObject({ code: "conflict" });
    expect(invoke).toHaveBeenCalledTimes(1);
    const own = await h.room.getRoom(h.maya.id, h.caseId);
    expect(own.aiOperations.agreementDraft).toEqual({
      state: "withheld",
      recoveryDisposition: "none",
    });
    expect(own.availableActions).not.toContain("generate_agreement_draft");
    expect(own.availableActions).toContain("propose_agreement");
    expect(own.availableActions).toContain("send_message");
    const partner = await h.room.getRoom(h.daniel.id, h.caseId);
    expect(partner.aiOperations.agreementDraft).toEqual({
      state: "available",
      recoveryDisposition: "none",
    });
    await expect(
      service.generate(h.maya.id, h.caseId, h.input),
    ).rejects.toMatchObject({ code: "invalid_model_output" });
    expect(invoke).toHaveBeenCalledTimes(1);
  });

  it("[EMO-ACTIVE-045] concurrent keys cannot admit the same pending intent twice", async () => {
    const h = await setup();
    const fake = createFakeModelAdapter({ fixture: "success" });
    const started = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const invoke = vi.fn<typeof fake.invoke>(async (...args) => {
      started.resolve();
      await release.promise;
      return fake.invoke(...args);
    });
    const service = createAgreementDraftService({
      database: connection.database,
      fixtureNamespace: h.fixtureNamespace,
      now: () => now,
      modelAdapterFactory: () => ({ invoke }),
    });
    const first = service.generate(h.maya.id, h.caseId, h.input);
    await started.promise;
    try {
      const own = await h.room.getRoom(h.maya.id, h.caseId);
      expect(own.aiOperations.agreementDraft?.state).toBe("pending");
      await expect(
        service.generate(h.maya.id, h.caseId, {
          ...h.input,
          idempotencyKey: "agr045-concurrent-second",
        }),
      ).rejects.toMatchObject({ code: "conflict" });
    } finally {
      release.resolve();
      await first;
    }
    expect(invoke).toHaveBeenCalledTimes(1);
    const [row] = await connection.database
      .select({ total: count() })
      .from(agreementDraftRuns)
      .where(
        and(
          eq(agreementDraftRuns.caseId, h.caseId),
          eq(agreementDraftRuns.fixtureNamespace, h.fixtureNamespace),
        ),
      );
    expect(row?.total).toBe(1);
  });

  it("[EMO-ACTIVE-045] readiness does not acquire a second connection while holding admission locks", async () => {
    const h = await setup();
    const limited = createDatabaseConnection(environment);
    limited.pool.options.max = 1;
    limited.pool.options.connectionTimeoutMillis = 300;
    try {
      const service = createAgreementDraftService({
        database: limited.database,
        fixtureNamespace: h.fixtureNamespace,
        now: () => now,
      });
      await expect(
        service.generate(h.maya.id, h.caseId, {
          ...h.input,
          fixture: "invalid_schema",
        }),
      ).rejects.toMatchObject({ code: "invalid_model_output" });
    } finally {
      await limited.close();
    }
  });

  it("[EMO-ACTIVE-045] Shared readiness denies only AI admission, before a run is stored", async () => {
    const h = await setup();
    const denied = async () =>
      ({ ready: false, reason: "provider_handoff_disabled" }) as const;
    const roomService = createRoomService({
      database: connection.database,
      fixtureNamespace: h.fixtureNamespace,
      cursorSecret: "agr045-readiness-cursor-with-sufficient-entropy",
      now: () => now,
      sharedModelExecutionReadiness: denied,
    });
    const room = await roomService.getRoom(h.maya.id, h.caseId);
    expect(room.availableActions).not.toContain("generate_agreement_draft");
    expect(room.availableActions).toContain("propose_agreement");
    expect(room.aiOperations.agreementDraft?.state).toBe("not_available");
    const invoke = vi.fn();
    const service = createAgreementDraftService({
      database: connection.database,
      fixtureNamespace: h.fixtureNamespace,
      now: () => now,
      sharedModelExecutionReadiness: denied,
      modelAdapterFactory: () => ({ invoke }),
    });
    await expect(
      service.generate(h.maya.id, h.caseId, h.input),
    ).rejects.toMatchObject({
      code: "model_unavailable",
      recoveryDisposition: "none",
    });
    expect(invoke).not.toHaveBeenCalled();
    const [row] = await connection.database
      .select({ total: count() })
      .from(agreementDraftRuns)
      .where(
        and(
          eq(agreementDraftRuns.caseId, h.caseId),
          eq(agreementDraftRuns.fixtureNamespace, h.fixtureNamespace),
        ),
      );
    expect(row?.total).toBe(0);
  });
});
