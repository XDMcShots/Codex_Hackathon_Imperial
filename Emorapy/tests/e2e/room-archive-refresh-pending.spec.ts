import { expect, test } from "@playwright/test";
import { Pool } from "pg";
import { attestTestDatabaseTarget } from "../../scripts/database/postgresql-major-attestation";
import { parseTestDatabaseEnvironment } from "../../src/server/config/database-environment";
import { createActiveRoom, startSession } from "./support/active-room";
import type { RoomReadModel } from "@/shared/contracts/room";

test("[ACTIVE-090] real archive receipt stays pending until RSC readback", async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(120_000);
  if (
    !baseURL ||
    process.env.APP_ENV !== "test" ||
    process.env.MODEL_PROVIDER !== "fake"
  )
    throw new Error("Isolated fake required");
  const database = parseTestDatabaseEnvironment(process.env);
  await attestTestDatabaseTarget(database.DATABASE_URL);
  const pool = new Pool({ connectionString: database.DATABASE_URL });
  const maya = await browser.newContext({ baseURL });
  const daniel = await browser.newContext({ baseURL });
  const page = await maya.newPage();
  let release = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  try {
    await Promise.all([
      startSession(page, "Maya"),
      startSession(await daniel.newPage(), "Daniel"),
    ]);
    const actor = (await (await maya.request.get("/api/me")).json()).data
      .id as string;
    const identity = `archive_refresh_pending_${Date.now()}`;
    const primary = await createActiveRoom(maya, daniel, `${identity}_one`);
    const other = await createActiveRoom(maya, daniel, `${identity}_two`);
    const primaryRoom = (
      await (await maya.request.get(`/api/cases/${primary.caseId}/room`)).json()
    ).data as RoomReadModel;
    const otherRoom = (
      await (await maya.request.get(`/api/cases/${other.caseId}/room`)).json()
    ).data as RoomReadModel;
    await page.addInitScript(() => {
      class OpenEventSource extends EventTarget {
        static OPEN = 1;
        readyState = 0;
        onopen: ((event: Event) => void) | null = null;
        onerror = null;
        constructor() {
          super();
          queueMicrotask(() => {
            if (this.readyState !== 2) {
              this.readyState = 1;
              this.onopen?.(new Event("open"));
            }
          });
        }
        close() {
          this.readyState = 2;
        }
      }
      Object.defineProperty(window, "EventSource", { value: OpenEventSource });
    });
    await page.goto(`/rooms/${primaryRoom.roomId}`);
    const draft = "FICTIONAL_REFRESH_PENDING_DRAFT";
    await page.getByLabel("Message the room").fill(draft);
    const key = `emorapy:room-draft:v1:${actor}:${primaryRoom.roomId}`;
    const stored = () =>
      page.evaluate(
        (k) => JSON.parse(sessionStorage.getItem(k) ?? "null")?.text,
        key,
      );
    await expect.poll(stored).toBe(draft);
    const sidebar = page.getByRole("navigation", {
      name: "Conversation history",
    });
    await sidebar
      .getByRole("combobox", { name: "Filter conversations" })
      .selectOption("all");
    const row = sidebar
      .locator("li")
      .filter({ has: page.locator(`a[href="/rooms/${primaryRoom.roomId}"]`) });
    const otherRow = sidebar
      .locator("li")
      .filter({ has: page.locator(`a[href="/rooms/${otherRoom.roomId}"]`) });
    await expect(otherRow).toBeVisible();
    let rscHeld = 0,
      writes = 0,
      firstStatus = 0,
      secondStatus = 0;
    let receipt:
      | { data: { roomId: string; version: number; archivedAt: string } }
      | undefined;
    let actorHeader = "";
    await page.route(`**/rooms/${primaryRoom.roomId}**`, async (route) => {
      if (
        route.request().method() === "GET" &&
        route.request().headers()["rsc"] === "1"
      ) {
        rscHeld++;
        await gate;
      }
      return route.continue();
    });
    await page.route(
      `**/api/rooms/${primaryRoom.roomId}/preferences`,
      async (route) => {
        if (route.request().method() !== "PATCH") return route.continue();
        writes++;
        const actual = await route.fetch();
        if (writes === 1) {
          firstStatus = actual.status();
          receipt = await actual.json();
          actorHeader =
            route.request().headers()["x-emorapy-expected-principal"] ?? "";
        } else secondStatus = actual.status();
        return route.fulfill({ response: actual });
      },
    );
    await row.getByText("More", { exact: true }).click();
    await row.getByRole("button", { name: "Archive for me" }).click();
    await expect.poll(() => firstStatus).toBe(200);
    await expect.poll(() => rscHeld).toBe(1);
    const button = row.getByRole("button", { name: /Archive for me|Saving…/ });
    const enabled = await button.isEnabled();
    if (enabled) await button.click();
    if (enabled) await expect.poll(() => secondStatus).not.toBe(0);
    const preferences = await pool.query(
      "SELECT room_id, user_id, archived_at, version FROM relationship_room_preferences WHERE fixture_namespace=$1 AND room_id = ANY($2::uuid[]) ORDER BY room_id",
      [database.DEMO_FIXTURE_NAMESPACE, [primaryRoom.roomId, otherRoom.roomId]],
    );
    console.log(
      JSON.stringify({
        firstStatus,
        secondStatus,
        writes,
        rscHeld,
        enabled,
        actorHeaderCorrect: actorHeader === actor,
        receipt,
        draftPreserved: (await stored()) === draft,
        otherRoomVisible: await otherRow.isVisible(),
        preferences: preferences.rows.map((r) => ({
          room: r.room_id === primaryRoom.roomId ? "primary" : "other",
          correctActor: r.user_id === actor,
          archived: !!r.archived_at,
          version: Number(r.version),
        })),
      }),
    );
    expect(actorHeader).toBe(actor);
    expect(receipt?.data.roomId).toBe(primaryRoom.roomId);
    expect(receipt?.data.version).toBe(1);
    expect(Number.isNaN(Date.parse(receipt?.data.archivedAt ?? ""))).toBe(
      false,
    );
    expect(preferences.rows).toHaveLength(1);
    expect(preferences.rows[0].room_id).toBe(primaryRoom.roomId);
    expect(preferences.rows[0].user_id).toBe(actor);
    expect(Number(preferences.rows[0].version)).toBe(1);
    await expect.poll(stored).toBe(draft);
    await expect(otherRow).toBeVisible();
    expect(writes).toBe(1);
    await expect(button).toBeDisabled();
    await expect(row.getByText(/change was saved.*waiting/i)).toBeVisible();

    release();
    await expect(row).toHaveCount(0);
    await sidebar
      .getByRole("combobox", { name: "Filter conversations" })
      .selectOption("archived");
    await expect(row).toHaveCount(1);
    await row.getByText("More", { exact: true }).click();
    const unarchive = row.getByRole("button", { name: "Unarchive" });
    await expect(unarchive).toBeEnabled();
    await unarchive.click();
    await expect.poll(() => secondStatus).toBe(200);
    const afterUnarchive = await pool.query(
      "SELECT archived_at, version FROM relationship_room_preferences WHERE fixture_namespace=$1 AND room_id=$2 AND user_id=$3",
      [database.DEMO_FIXTURE_NAMESPACE, primaryRoom.roomId, actor],
    );
    expect(afterUnarchive.rows).toHaveLength(1);
    expect(afterUnarchive.rows[0].archived_at).toBeNull();
    expect(Number(afterUnarchive.rows[0].version)).toBe(2);
    await expect.poll(stored).toBe(draft);
  } finally {
    release();
    await Promise.all([maya.close(), daniel.close(), pool.end()]);
  }
});
