import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { drizzle } from "drizzle-orm/node-postgres";
import * as schema from "@/server/data/schema";
import { attestTestDatabaseTarget } from "../../scripts/database/postgresql-major-attestation";
import { parseTestDatabaseEnvironment } from "@/server/config/database-environment";
import {
  createDatabaseConnection,
  type DatabaseConnection,
} from "@/server/data/database";
import { decodeRoomEventCursor } from "@/server/domain/room/room-event-cursor";
import { createRoomEventService } from "@/server/domain/room/room-event-service";
import { createActiveRoomHarness } from "./support/active-room-harness";

describe("[EMO-ACTIVE-071] Room event trailing high-water gaps", () => {
  const environment = parseTestDatabaseEnvironment(process.env);
  const now = new Date();
  let reader: DatabaseConnection;
  let writer: DatabaseConnection;
  beforeAll(async () => {
    await attestTestDatabaseTarget(environment.DATABASE_URL);
    reader = createDatabaseConnection(environment);
    writer = createDatabaseConnection(environment);
  });
  afterAll(async () => {
    if (reader) await reader.close();
    if (writer) await writer.close();
  });

  async function setup(name: string) {
    const fixtureNamespace = `${environment.DEMO_FIXTURE_NAMESPACE}-tail-${name}-${randomUUID()}`;
    const fixture = await createActiveRoomHarness({
      connection: reader,
      fixtureNamespace,
      now,
      keyPrefix: `tail-${name}`,
    });
    const room = await fixture.room.getRoom(fixture.daniel.id, fixture.caseId);
    const boundary = decodeRoomEventCursor(
      fixture.cursorSecret,
      fixture.daniel.id,
      room.roomId,
      room.eventCursor,
    );
    const charter = await reader.pool.query<{ charter_version_id: string }>(
      `select charter_version_id from room_domain_events where fixture_namespace = $1 and room_id = $2 and charter_version_id is not null limit 1`,
      [fixtureNamespace, room.roomId],
    );
    const charterId = charter.rows[0]?.charter_version_id;
    if (!charterId) throw new Error("Expected fictional charter.");
    const events = createRoomEventService({
      database: reader.database,
      fixtureNamespace,
      cursorSecret: fixture.cursorSecret,
      now: () => now,
    });
    const eventParams = (count: number) => [
      fixture.caseId,
      room.roomId,
      charterId,
      room.roomVersion,
      now,
      fixtureNamespace,
      Array.from({ length: count }, () => randomUUID()),
    ];
    const eventSql = `insert into room_domain_events (id, case_id, room_id, charter_version_id, event_type, room_version, created_at, fixture_namespace)
      select event.id, $1, $2, $3, 'room_charter.changed', $4, $5, $6 from unnest($7::uuid[]) as event(id)`;
    async function drift(expectedSequence: number) {
      const updated = await reader.pool.query(
        `update relationship_rooms set event_sequence = event_sequence + 1 where fixture_namespace = $1 and id = $2 and event_sequence = $3`,
        [fixtureNamespace, room.roomId, expectedSequence],
      );
      expect(updated.rowCount).toBe(1);
    }
    return {
      ...fixture,
      fixtureNamespace,
      room,
      boundary,
      events,
      eventParams,
      eventSql,
      drift,
    };
  }

  it("requires resync when an observed head has no remaining event", async () => {
    const h = await setup("empty-missing");
    await h.drift(h.boundary.eventSequence);
    expect(
      await h.events.readEventsByRoomId(
        h.daniel.id,
        h.room.roomId,
        h.room.eventCursor,
      ),
    ).toMatchObject({
      kind: "resync",
      event: { payload: { reason: "cursor_gap" } },
    });
  });

  it("requires resync when a short contiguous page omits its observed tail", async () => {
    const h = await setup("short-missing");
    await reader.pool.query(h.eventSql, h.eventParams(2));
    await h.drift(h.boundary.eventSequence + 2);
    expect(
      await h.events.readEventsByRoomId(
        h.daniel.id,
        h.room.roomId,
        h.room.eventCursor,
      ),
    ).toMatchObject({
      kind: "resync",
      event: { payload: { reason: "cursor_gap" } },
    });
  });

  it("returns a normal empty page when the cursor reaches the observed head", async () => {
    const h = await setup("normal-empty");
    expect(
      await h.events.readEventsByRoomId(
        h.daniel.id,
        h.room.roomId,
        h.room.eventCursor,
      ),
    ).toMatchObject({ kind: "events", events: [] });
  });

  it("keeps a contiguous 51-event backlog across the page boundary", async () => {
    const h = await setup("contiguous-51");
    await writer.pool.query(h.eventSql, h.eventParams(51));
    const first = await h.events.readEventsByRoomId(
      h.daniel.id,
      h.room.roomId,
      h.room.eventCursor,
    );
    expect(first.kind).toBe("events");
    if (first.kind !== "events") throw new Error("Expected first event page.");
    expect(first.events).toHaveLength(50);
    const second = await h.events.readEventsByRoomId(
      h.daniel.id,
      h.room.roomId,
      first.cursor,
    );
    expect(second.kind).toBe("events");
    if (second.kind !== "events")
      throw new Error("Expected second event page.");
    expect(second.events).toHaveLength(1);
    expect(
      await h.events.readEventsByRoomId(
        h.daniel.id,
        h.room.roomId,
        second.cursor,
      ),
    ).toMatchObject({ kind: "events", events: [] });
  });

  it("does not flag a concurrent normal event before or after its transaction commits", async () => {
    const h = await setup("concurrent");
    const other = await writer.pool.connect();
    let committed = false;
    try {
      await other.query("begin");
      await other.query(h.eventSql, h.eventParams(1));
      expect(
        await h.events.readEventsByRoomId(
          h.daniel.id,
          h.room.roomId,
          h.room.eventCursor,
        ),
      ).toMatchObject({ kind: "events", events: [] });
      await other.query("commit");
      committed = true;
      const page = await h.events.readEventsByRoomId(
        h.daniel.id,
        h.room.roomId,
        h.room.eventCursor,
      );
      expect(page.kind).toBe("events");
      if (page.kind !== "events") throw new Error("Expected committed event.");
      expect(page.events).toHaveLength(1);
      expect(
        await h.events.readEventsByRoomId(
          h.daniel.id,
          h.room.roomId,
          page.cursor,
        ),
      ).toMatchObject({ kind: "events", events: [] });
    } finally {
      if (!committed) await other.query("rollback");
      other.release();
    }
  });
  it("accepts a normal event committed after the head read but before the event query", async () => {
    const h = await setup("commit-between-reads");
    let releaseRows = () => {};
    let rowQueryWaiting = false;
    const gate = new Promise<void>((resolve) => {
      releaseRows = resolve;
    });
    const gatedPool = new Proxy(reader.pool, {
      get(target, key) {
        if (key === "query") {
          return async (...args: unknown[]) => {
            const query = args[0];
            const text =
              typeof query === "string"
                ? query
                : (query as { text?: unknown } | null)?.text;
            if (
              typeof text === "string" &&
              text.includes('from "room_domain_events"') &&
              text.includes('join "room_messages"') &&
              text.includes('join "ai_interventions"')
            ) {
              rowQueryWaiting = true;
              await gate;
            }
            return Reflect.apply(target.query, target, args);
          };
        }
        const value = Reflect.get(target, key, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    const delayedEvents = createRoomEventService({
      database: drizzle(gatedPool, { schema }),
      fixtureNamespace: h.fixtureNamespace,
      cursorSecret: h.cursorSecret,
      now: () => now,
    });
    const pending = delayedEvents.readEventsByRoomId(
      h.daniel.id,
      h.room.roomId,
      h.room.eventCursor,
    );
    try {
      await expect.poll(() => rowQueryWaiting, { timeout: 5000 }).toBe(true);
      const inserted = await writer.pool.query(h.eventSql, h.eventParams(1));
      expect(inserted.rowCount).toBe(1);
      const head = await writer.pool.query<{ event_sequence: string }>(
        `select event_sequence from relationship_rooms where id = $1 and fixture_namespace = $2`,
        [h.room.roomId, h.fixtureNamespace],
      );
      expect(Number(head.rows[0]?.event_sequence)).toBe(
        h.boundary.eventSequence + 1,
      );
      releaseRows();
      const page = await pending;
      expect(page.kind).toBe("events");
      if (page.kind !== "events") throw new Error("Expected committed event.");
      expect(page.events).toHaveLength(1);
    } finally {
      releaseRows();
      await pending.catch(() => {});
    }
  });
});
