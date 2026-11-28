import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";

import { migrate } from "drizzle-orm/node-postgres/migrator";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { parseTestDatabaseEnvironment } from "@/server/config/database-environment";
import {
  createDatabaseConnection,
  type DatabaseConnection,
} from "@/server/data/database";
import { decodeRoomEventCursor } from "@/server/domain/room/room-event-cursor";
import { createRoomEventService } from "@/server/domain/room/room-event-service";

import { createActiveRoomHarness } from "./support/active-room-harness";

const migrationsFolder = fileURLToPath(
  new URL("../../drizzle", import.meta.url),
);

describe("[EMO-ACTIVE-071] Room event page contiguity", () => {
  const environment = parseTestDatabaseEnvironment(process.env);
  const now = new Date();
  let connection: DatabaseConnection;

  beforeAll(async () => {
    connection = createDatabaseConnection(environment);
    await migrate(connection.database, { migrationsFolder });
  });
  afterAll(async () => {
    if (connection) await connection.close();
  });

  async function setup(name: string, count: number, gapAfter?: number) {
    const fixtureNamespace = `${environment.DEMO_FIXTURE_NAMESPACE}-${name}-${randomUUID()}`;
    const fixture = await createActiveRoomHarness({
      connection,
      fixtureNamespace,
      now,
      keyPrefix: `page-${name}`,
    });
    const room = await fixture.room.getRoom(fixture.daniel.id, fixture.caseId);
    const baseline = decodeRoomEventCursor(
      fixture.cursorSecret,
      fixture.daniel.id,
      room.roomId,
      room.eventCursor,
    );
    const charter = await connection.pool.query<{ charter_version_id: string }>(
      `select charter_version_id from room_domain_events
       where fixture_namespace = $1 and room_id = $2 and charter_version_id is not null
       limit 1`,
      [fixtureNamespace, room.roomId],
    );
    const charterVersionId = charter.rows[0]?.charter_version_id;
    if (!charterVersionId) throw new Error("Expected fictional Room charter.");
    async function insertEvents(number: number) {
      await connection.pool.query(
        `insert into room_domain_events
           (id, case_id, room_id, charter_version_id, event_type,
            room_version, created_at, fixture_namespace)
         select event.id, $1, $2, $3, 'room_charter.changed', $4, $5, $6
         from unnest($7::uuid[]) as event(id)`,
        [
          fixture.caseId,
          room.roomId,
          charterVersionId,
          room.roomVersion,
          now,
          fixtureNamespace,
          Array.from({ length: number }, () => randomUUID()),
        ],
      );
    }
    await insertEvents(gapAfter ?? count);
    if (gapAfter !== undefined) {
      // Simulate a counter inconsistency only in this new fictional Room.
      // The normal insertion trigger is left enabled and no event is deleted.
      const update = await connection.pool.query(
        `update relationship_rooms set event_sequence = event_sequence + 1
         where fixture_namespace = $1 and id = $2 and event_sequence = $3`,
        [fixtureNamespace, room.roomId, baseline.eventSequence + gapAfter],
      );
      expect(update.rowCount).toBe(1);
      await insertEvents(count - gapAfter);
    }
    return {
      ...fixture,
      roomId: room.roomId,
      cursor: room.eventCursor,
      events: createRoomEventService({
        database: connection.database,
        fixtureNamespace,
        cursorSecret: fixture.cursorSecret,
        now: () => now,
      }),
    };
  }

  it("requests resync instead of skipping a missing sequence inside one page", async () => {
    const h = await setup("single-gap", 2, 1);
    expect(
      await h.events.readEventsByRoomId(h.daniel.id, h.roomId, h.cursor),
    ).toMatchObject({
      kind: "resync",
      event: { payload: { reason: "cursor_gap" } },
    });
  }, 120_000);

  it("requests resync for a missing sequence after the first 50-event page", async () => {
    const h = await setup("second-page-gap", 52, 51);
    const first = await h.events.readEventsByRoomId(
      h.daniel.id,
      h.roomId,
      h.cursor,
    );
    expect(first.kind).toBe("events");
    if (first.kind !== "events") throw new Error("Expected first event page.");
    expect(first.events).toHaveLength(50);
    expect(
      await h.events.readEventsByRoomId(h.daniel.id, h.roomId, first.cursor),
    ).toMatchObject({
      kind: "resync",
      event: { payload: { reason: "cursor_gap" } },
    });
  }, 120_000);

  it("projects one Mention event despite a cross-Case malformed intervention", async () => {
    const fixtureNamespace = `${environment.DEMO_FIXTURE_NAMESPACE}-duplicate-${randomUUID()}`;
    const source = await createActiveRoomHarness({
      connection,
      fixtureNamespace,
      now,
      keyPrefix: "page-duplicate-source",
    });
    const other = await createActiveRoomHarness({
      connection,
      fixtureNamespace,
      now,
      keyPrefix: "page-duplicate-other",
      relationshipAlreadyLinked: true,
      principals: [source.maya, source.daniel],
    });
    const before = await source.room.getRoom(source.daniel.id, source.caseId);
    const mentionId = randomUUID();
    await source.room.sendMessage(source.maya.id, source.caseId, {
      text: "@Emorapy please help us understand this fictional exchange.",
      clientMessageId: mentionId,
      facilitatorRequested: true,
      idempotencyKey: "page-duplicate-mention",
    });
    // Create a deliberately inconsistent cross-Case row within this fixture;
    // the real service does not create this association. No provider is called.
    const inserted = await connection.pool.query<{ task_id: string }>(
      `insert into ai_interventions
       select (jsonb_populate_record(null::ai_interventions,
         to_jsonb(original) || jsonb_build_object(
           'id', $1::uuid,
           'case_id', $2::uuid,
           'task_id', 'AI-SHR-INTERVENE-001',
           'direct_mention_claim_runtime', null
         ))).*
       from ai_interventions original
       where original.fixture_namespace = $3 and original.case_id = $4
         and original.direct_mention_message_id = $5
       returning task_id::text as task_id`,
      [randomUUID(), other.caseId, fixtureNamespace, source.caseId, mentionId],
    );
    expect(inserted.rows).toEqual([{ task_id: "AI-SHR-INTERVENE-001" }]);
    const rows = await connection.pool.query<{
      event_sequence: string;
      joined_rows: number;
    }>(
      `select event.event_sequence, count(*)::int as joined_rows
       from room_domain_events event
       join ai_interventions intervention
         on intervention.fixture_namespace = event.fixture_namespace
         and intervention.direct_mention_message_id = event.message_id
       where event.fixture_namespace = $1 and event.room_id = $2
         and event.message_id = $3
       group by event.event_sequence`,
      [fixtureNamespace, before.roomId, mentionId],
    );
    const baseline = decodeRoomEventCursor(
      source.cursorSecret,
      source.daniel.id,
      before.roomId,
      before.eventCursor,
    );
    expect(rows.rows).toEqual([
      {
        event_sequence: String(baseline.eventSequence + 1),
        joined_rows: 2,
      },
    ]);
    const exactCaseRows = await connection.pool.query<{
      event_sequence: string;
      joined_rows: number;
    }>(
      `select event.event_sequence, count(*)::int as joined_rows
       from room_domain_events event
       join ai_interventions intervention
         on intervention.fixture_namespace = event.fixture_namespace
         and intervention.direct_mention_message_id = event.message_id
         and intervention.case_id = event.case_id
       where event.fixture_namespace = $1 and event.room_id = $2
         and event.message_id = $3 and event.case_id = $4
       group by event.event_sequence`,
      [fixtureNamespace, before.roomId, mentionId, source.caseId],
    );
    expect(exactCaseRows.rows).toEqual([
      {
        event_sequence: String(baseline.eventSequence + 1),
        joined_rows: 1,
      },
    ]);
    const events = createRoomEventService({
      database: connection.database,
      fixtureNamespace,
      cursorSecret: source.cursorSecret,
      now: () => now,
    });
    const page = await events.readEventsByRoomId(
      source.daniel.id,
      before.roomId,
      before.eventCursor,
    );
    expect(page.kind).toBe("events");
    if (page.kind !== "events") throw new Error("Expected the Mention event.");
    expect(page.events).toHaveLength(1);
    expect(new Set(page.events.map((event) => event.eventId)).size).toBe(1);
    const [mentionEvent] = page.events;
    if (
      !mentionEvent ||
      mentionEvent.eventType !== "room.message_committed" ||
      mentionEvent.payload.message.authorType !== "human"
    ) {
      throw new Error("Expected the committed human Mention event.");
    }
    expect(mentionEvent.caseId).toBe(source.caseId);
    expect(mentionEvent.payload.message.id).toBe(mentionId);
    expect(mentionEvent.payload.message.facilitatorRequestKind).toBe(
      "direct_conversation",
    );
    expect(page.cursor).toBe(mentionEvent.cursor);
    expect(
      decodeRoomEventCursor(
        source.cursorSecret,
        source.daniel.id,
        before.roomId,
        mentionEvent.cursor,
      ).eventSequence,
    ).toBe(baseline.eventSequence + 1);
  }, 120_000);

  it("keeps a Mention at the first-page boundary despite a cross-Case JOIN row", async () => {
    const source = await setup("page-boundary-duplicate", 49);
    const other = await createActiveRoomHarness({
      connection,
      fixtureNamespace: source.fixtureNamespace,
      now,
      keyPrefix: "page-boundary-other",
      relationshipAlreadyLinked: true,
      principals: [source.maya, source.daniel],
    });
    const mentionId = randomUUID();
    await source.room.sendMessage(source.maya.id, source.caseId, {
      text: "@Emorapy help with this fictional conversation.",
      clientMessageId: mentionId,
      facilitatorRequested: true,
      idempotencyKey: "page-boundary-mention",
    });
    const inserted = await connection.pool.query<{ task_id: string }>(
      `insert into ai_interventions
       select (jsonb_populate_record(null::ai_interventions,
         to_jsonb(original) || jsonb_build_object(
           'id', $1::uuid,
           'case_id', $2::uuid,
           'task_id', 'AI-SHR-INTERVENE-001',
           'direct_mention_claim_runtime', null
         ))).*
       from ai_interventions original
       where original.fixture_namespace = $3 and original.case_id = $4
         and original.direct_mention_message_id = $5
       returning task_id::text as task_id`,
      [
        randomUUID(),
        other.caseId,
        source.fixtureNamespace,
        source.caseId,
        mentionId,
      ],
    );
    expect(inserted.rows).toEqual([{ task_id: "AI-SHR-INTERVENE-001" }]);
    const followupId = randomUUID();
    await source.room.sendMessage(source.daniel.id, source.caseId, {
      text: "A normal follow-up after the Mention boundary.",
      clientMessageId: followupId,
      facilitatorRequested: false,
      idempotencyKey: "page-boundary-followup",
    });
    const rows = await connection.pool.query<{
      event_sequence: string;
      joined_rows: number;
    }>(
      `select event.event_sequence, count(*)::int as joined_rows
       from room_domain_events event
       join ai_interventions intervention
         on intervention.fixture_namespace = event.fixture_namespace
         and intervention.direct_mention_message_id = event.message_id
       where event.fixture_namespace = $1 and event.room_id = $2
         and event.message_id = $3
       group by event.event_sequence`,
      [source.fixtureNamespace, source.roomId, mentionId],
    );
    const baseline = decodeRoomEventCursor(
      source.cursorSecret,
      source.daniel.id,
      source.roomId,
      source.cursor,
    );
    expect(rows.rows).toEqual([
      {
        event_sequence: String(baseline.eventSequence + 50),
        joined_rows: 2,
      },
    ]);
    const exactCaseRows = await connection.pool.query<{
      event_sequence: string;
      joined_rows: number;
    }>(
      `select event.event_sequence, count(*)::int as joined_rows
       from room_domain_events event
       join ai_interventions intervention
         on intervention.fixture_namespace = event.fixture_namespace
         and intervention.direct_mention_message_id = event.message_id
         and intervention.case_id = event.case_id
       where event.fixture_namespace = $1 and event.room_id = $2
         and event.message_id = $3 and event.case_id = $4
       group by event.event_sequence`,
      [source.fixtureNamespace, source.roomId, mentionId, source.caseId],
    );
    expect(exactCaseRows.rows).toEqual([
      {
        event_sequence: String(baseline.eventSequence + 50),
        joined_rows: 1,
      },
    ]);
    const first = await source.events.readEventsByRoomId(
      source.daniel.id,
      source.roomId,
      source.cursor,
    );
    expect(first.kind).toBe("events");
    if (first.kind !== "events")
      throw new Error("Expected the first contiguous event page.");
    expect(first.events).toHaveLength(50);
    expect(new Set(first.events.map((event) => event.eventId)).size).toBe(50);
    const [lastFirstPageEvent] = first.events.slice(-1);
    if (
      !lastFirstPageEvent ||
      lastFirstPageEvent.eventType !== "room.message_committed" ||
      lastFirstPageEvent.payload.message.authorType !== "human"
    ) {
      throw new Error("Expected the Mention at the first-page boundary.");
    }
    expect(lastFirstPageEvent.payload.message.id).toBe(mentionId);
    expect(lastFirstPageEvent.payload.message.facilitatorRequestKind).toBe(
      "direct_conversation",
    );
    expect(
      decodeRoomEventCursor(
        source.cursorSecret,
        source.daniel.id,
        source.roomId,
        lastFirstPageEvent.cursor,
      ).eventSequence,
    ).toBe(baseline.eventSequence + 50);
    expect(
      decodeRoomEventCursor(
        source.cursorSecret,
        source.daniel.id,
        source.roomId,
        first.cursor,
      ).eventSequence,
    ).toBe(baseline.eventSequence + 50);

    const second = await source.events.readEventsByRoomId(
      source.daniel.id,
      source.roomId,
      first.cursor,
    );
    expect(second.kind).toBe("events");
    if (second.kind !== "events")
      throw new Error("Expected the second contiguous event page.");
    expect(second.events).toHaveLength(1);
    expect(new Set(second.events.map((event) => event.eventId)).size).toBe(1);
    expect(
      new Set([...first.events, ...second.events].map((event) => event.eventId))
        .size,
    ).toBe(51);
    const [followupEvent] = second.events;
    if (
      !followupEvent ||
      followupEvent.eventType !== "room.message_committed" ||
      followupEvent.payload.message.authorType !== "human"
    ) {
      throw new Error("Expected the normal 51st human event.");
    }
    expect(followupEvent.payload.message.id).toBe(followupId);
    expect(followupEvent.payload.message.facilitatorRequested).toBe(false);
    expect(second.cursor).toBe(followupEvent.cursor);
    expect(
      decodeRoomEventCursor(
        source.cursorSecret,
        source.daniel.id,
        source.roomId,
        followupEvent.cursor,
      ).eventSequence,
    ).toBe(baseline.eventSequence + 51);
  }, 120_000);

  it("leaves the normal 51st event for the next page", async () => {
    const h = await setup("contiguous-51", 51);
    const first = await h.events.readEventsByRoomId(
      h.daniel.id,
      h.roomId,
      h.cursor,
    );
    expect(first.kind).toBe("events");
    if (first.kind !== "events") throw new Error("Expected first event page.");
    expect(first.events).toHaveLength(50);
    const second = await h.events.readEventsByRoomId(
      h.daniel.id,
      h.roomId,
      first.cursor,
    );
    expect(second.kind).toBe("events");
    if (second.kind !== "events")
      throw new Error("Expected second event page.");
    expect(second.events).toHaveLength(1);
  }, 120_000);

  it("delivers a contiguous 52-event backlog over both pages", async () => {
    const h = await setup("contiguous", 52);
    const first = await h.events.readEventsByRoomId(
      h.daniel.id,
      h.roomId,
      h.cursor,
    );
    expect(first.kind).toBe("events");
    if (first.kind !== "events") throw new Error("Expected first event page.");
    expect(first.events).toHaveLength(50);
    const second = await h.events.readEventsByRoomId(
      h.daniel.id,
      h.roomId,
      first.cursor,
    );
    expect(second.kind).toBe("events");
    if (second.kind !== "events")
      throw new Error("Expected second event page.");
    expect(second.events).toHaveLength(2);
    expect(
      await h.events.readEventsByRoomId(h.daniel.id, h.roomId, second.cursor),
    ).toMatchObject({ kind: "events", events: [] });
  }, 120_000);
});
