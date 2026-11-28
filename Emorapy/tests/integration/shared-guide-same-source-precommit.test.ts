import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { parseTestDatabaseEnvironment } from "@/server/config/database-environment";
import {
  createDatabaseConnection,
  type DatabaseConnection,
} from "@/server/data/database";
import { createRoomService } from "@/server/domain/room/room-service";

import { createActiveRoomHarness } from "./support/active-room-harness";

describe("[EMO-ACTIVE-067] Guide same-source precommit", () => {
  const environment = parseTestDatabaseEnvironment(process.env);
  const now = new Date();
  let connection: DatabaseConnection;

  beforeAll(() => {
    connection = createDatabaseConnection(environment);
  });
  afterAll(async () => {
    if (connection) await connection.close();
  });

  async function setup() {
    const fixtureNamespace = `guide-precommit-${randomUUID()}`;
    const fixture = await createActiveRoomHarness({
      connection,
      fixtureNamespace,
      now,
      keyPrefix: "guide-precommit",
    });
    const pending = await fixture.room.proposeCharter(
      fixture.maya.id,
      fixture.caseId,
      {
        mode: "guide",
        triggerIds: ["clarify_fact_perspective_boundary"],
        expectedRoomVersion: fixture.generated.result.roomVersion,
        expectedEffectiveCharterVersion: 2,
        expectedPendingCharterVersion: null,
        idempotencyKey: "guide-precommit-charter",
      },
    );
    const guide = await fixture.room.decideCharter(
      fixture.daniel.id,
      fixture.caseId,
      3,
      {
        decision: "approve",
        expectedRoomVersion: pending.room.roomVersion,
        expectedEffectiveCharterVersion: 2,
        expectedPendingCharterVersion: 3,
        idempotencyKey: "guide-precommit-approve",
      },
    );
    const firstSourceId = randomUUID();
    await fixture.room.sendMessage(fixture.daniel.id, fixture.caseId, {
      text: "Fictional first selected message.",
      clientMessageId: firstSourceId,
      expectedRoomVersion: guide.room.roomVersion,
      idempotencyKey: "guide-precommit-source-one",
    });
    const secondSourceId = randomUUID();
    await fixture.room.sendMessage(fixture.daniel.id, fixture.caseId, {
      text: "Fictional second selected message.",
      clientMessageId: secondSourceId,
      idempotencyKey: "guide-precommit-source-two",
    });
    return { ...fixture, firstSourceId, secondSourceId };
  }

  function invocation(sourceId: string, key: string, id = randomUUID()) {
    return {
      text: "@Emorapy, clarify this selected message.",
      clientMessageId: id,
      facilitatorRequested: true,
      requestKind: "selected_message_clarification" as const,
      replyTo: { messageId: sourceId, messageVersion: 1 },
      idempotencyKey: key,
    };
  }

  async function counts(fixtureNamespace: string, caseId: string) {
    const result = await connection.pool.query(
      `select
        (select version from repair_cases where fixture_namespace = $1 and id = $2) as case_version,
        (select count(*)::int from room_messages where fixture_namespace = $1) as messages,
        (select count(*)::int from operation_receipts where fixture_namespace = $1) as receipts,
        (select count(*)::int from decision_core_manifests where fixture_namespace = $1) as manifests,
        (select count(*)::int from ai_interventions where fixture_namespace = $1) as interventions,
        (select count(*)::int from room_domain_events where fixture_namespace = $1) as events,
        (select count(*)::int from model_execution_receipts where fixture_namespace = $1) as model_receipts`,
      [fixtureNamespace, caseId],
    );
    return result.rows[0];
  }

  it("rejects a new invocation for the same source without writes and preserves valid alternatives", async () => {
    const h = await setup();
    const original = invocation(h.firstSourceId, "guide-precommit-original");
    const first = await h.room.sendMessage(h.maya.id, h.caseId, original);
    const replay = await h.room.sendMessage(h.maya.id, h.caseId, original);
    expect(replay.receipt).toMatchObject({
      operationId: first.receipt.operationId,
      idempotencyStatus: "replayed",
    });
    const before = await counts(h.fixtureNamespace, h.caseId);
    const duplicate = invocation(h.firstSourceId, "guide-precommit-duplicate");
    let rejected: unknown;
    try {
      await h.room.sendMessage(h.daniel.id, h.caseId, duplicate);
    } catch (error) {
      rejected = error;
    }
    expect.soft(rejected).toMatchObject({
      code: "invalid_transition",
      currentState: "guide_source_already_requested",
    });
    expect.soft(await counts(h.fixtureNamespace, h.caseId)).toEqual(before);
    const missing = await connection.pool.query(
      "select id from room_messages where fixture_namespace = $1 and id = $2",
      [h.fixtureNamespace, duplicate.clientMessageId],
    );
    expect(missing.rowCount).toBe(0);

    const human = await h.room.sendMessage(h.maya.id, h.caseId, {
      text: "Ordinary fictional human conversation continues.",
      clientMessageId: randomUUID(),
      facilitatorRequested: false,
      idempotencyKey: "guide-precommit-human-only",
    });
    expect(
      human.room.messages.some((message) =>
        message.text.includes("Ordinary fictional"),
      ),
    ).toBe(true);
    const different = invocation(
      h.secondSourceId,
      "guide-precommit-new-source",
    );
    const another = await h.room.sendMessage(h.maya.id, h.caseId, different);
    expect(
      another.room.messages.some(
        (message) => message.id === different.clientMessageId,
      ),
    ).toBe(true);
    expect(another.receipt.idempotencyStatus).toBe("created");
  }, 120_000);

  it("serializes two new invocations for one source across database pools", async () => {
    const h = await setup();
    const second = createDatabaseConnection(environment);
    try {
      const otherRoom = createRoomService({
        database: second.database,
        fixtureNamespace: h.fixtureNamespace,
        cursorSecret: h.cursorSecret,
        now: () => now,
      });
      const before = await counts(h.fixtureNamespace, h.caseId);
      const outcomes = await Promise.allSettled([
        h.room.sendMessage(
          h.maya.id,
          h.caseId,
          invocation(h.firstSourceId, "guide-precommit-race-maya"),
        ),
        otherRoom.sendMessage(
          h.daniel.id,
          h.caseId,
          invocation(h.firstSourceId, "guide-precommit-race-daniel"),
        ),
      ]);
      expect(
        outcomes.filter((entry) => entry.status === "fulfilled"),
      ).toHaveLength(1);
      const denied = outcomes.find((entry) => entry.status === "rejected");
      expect
        .soft(denied?.status === "rejected" ? denied.reason : undefined)
        .toMatchObject({
          code: "invalid_transition",
          currentState: "guide_source_already_requested",
        });
      const after = await counts(h.fixtureNamespace, h.caseId);
      expect(after.messages - before.messages).toBe(1);
      expect(after.receipts - before.receipts).toBe(1);
      expect(after.manifests - before.manifests).toBe(1);
      expect(after.interventions - before.interventions).toBe(1);
      expect(after.model_receipts).toBe(before.model_receipts);
    } finally {
      await second.close();
    }
  }, 120_000);
});
