import { expect, test } from "@playwright/test";
import { Pool } from "pg";
import { attestTestDatabaseTarget } from "../../scripts/database/postgresql-major-attestation";
import { parseTestDatabaseEnvironment } from "../../src/server/config/database-environment";
import { createActiveRoom, startSession } from "./support/active-room";
import type { RoomReadModel } from "@/shared/contracts/room";

for (const mode of ["committed-500", "inflight"] as const) {
  test(`[ACTIVE-090] filter remount must retain ${mode} hold`, async ({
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
      const identity = `archive_filter_${mode.replaceAll("-", "_")}_${Date.now()}`;
      const primary = await createActiveRoom(maya, daniel, `${identity}_one`, {
        neutralTopic: "A plan that changed",
      });
      const other = await createActiveRoom(maya, daniel, `${identity}_two`, {
        neutralTopic: "A plan that changed",
      });
      const primaryRoom = (
        await (
          await maya.request.get(`/api/cases/${primary.caseId}/room`)
        ).json()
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
        Object.defineProperty(window, "EventSource", {
          value: OpenEventSource,
        });
      });
      await page.goto(`/rooms/${primaryRoom.roomId}`);
      const draft = "FICTIONAL_FILTER_DRAFT";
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
      const filter = sidebar.getByRole("combobox", {
        name: "Filter conversations",
      });
      await filter.selectOption("all");
      const row = sidebar.locator("li").filter({
        has: page.locator(`a[href="/rooms/${primaryRoom.roomId}"]`),
      });
      const otherRow = sidebar
        .locator("li")
        .filter({ has: page.locator(`a[href="/rooms/${otherRoom.roomId}"]`) });
      await expect(otherRow).toBeVisible();
      const path = `/api/rooms/${primaryRoom.roomId}/preferences`;
      let writes = 0,
        firstStatus = 0,
        secondStatus = 0,
        indexReads = 0;
      page.on("request", (req) => {
        if (
          req.method() === "GET" &&
          (req.isNavigationRequest() || req.url().includes("_rsc="))
        )
          indexReads++;
      });
      await page.route(`**${path}`, async (route) => {
        if (route.request().method() !== "PATCH") return route.continue();
        writes++;
        if (writes === 1) {
          const actual = await route.fetch();
          firstStatus = actual.status();
          if (mode === "inflight") await gate;
          return route.fulfill({
            status: 500,
            json: {
              error: {
                code: "internal_failure",
                message: "Fictional unavailable",
              },
            },
          });
        }
        const actual = await route.fetch();
        secondStatus = actual.status();
        return route.fulfill({ response: actual });
      });
      await row.getByText("More", { exact: true }).click();
      const button = row.getByRole("button", { name: "Archive for me" });
      await button.click();
      await expect.poll(() => firstStatus).toBe(200);
      if (mode === "committed-500")
        await expect(row.getByText(/could not be confirmed/i)).toBeVisible();
      else
        await expect(
          row.getByRole("button", { name: "Saving…" }),
        ).toBeDisabled();
      const beforeReads = indexReads;
      await filter.selectOption("private");
      await expect(row).toHaveCount(0);
      await filter.selectOption("all");
      await expect(row).toHaveCount(1);
      await row.getByText("More", { exact: true }).click();
      const reappeared = row.getByRole("button", {
        name: /Archive for me|Saving…/,
      });
      const enabled = await reappeared.isEnabled();
      const readsBeforeRetry = indexReads;
      if (enabled) await reappeared.click();
      if (enabled) await expect.poll(() => secondStatus).not.toBe(0);
      const preferences = await pool.query(
        "SELECT room_id, user_id, archived_at, version FROM relationship_room_preferences WHERE fixture_namespace=$1 AND room_id = ANY($2::uuid[]) ORDER BY room_id",
        [
          database.DEMO_FIXTURE_NAMESPACE,
          [primaryRoom.roomId, otherRoom.roomId],
        ],
      );
      const caseStatus = await pool.query(
        "SELECT id,status FROM repair_cases WHERE fixture_namespace=$1 AND id = ANY($2::uuid[]) ORDER BY id",
        [database.DEMO_FIXTURE_NAMESPACE, [primary.caseId, other.caseId]],
      );
      console.log(
        JSON.stringify({
          mode,
          firstStatus,
          secondStatus,
          writes,
          enabled,
          readsBeforeFilter: beforeReads,
          readsBeforeRetry,
          draftPreserved: (await stored()) === draft,
          otherRoomVisible: await otherRow.isVisible(),
          preferences: preferences.rows.map((r) => ({
            room: r.room_id === primaryRoom.roomId ? "primary" : "other",
            correctActor: r.user_id === actor,
            archived: !!r.archived_at,
            version: Number(r.version),
          })),
          caseStatuses: caseStatus.rows.map((r) => r.status),
        }),
      );
      expect(readsBeforeRetry).toBe(beforeReads);
      await expect.poll(stored).toBe(draft);
      await expect(otherRow).toBeVisible();
      expect(preferences.rows).toHaveLength(1);
      expect(preferences.rows[0].room_id).toBe(primaryRoom.roomId);
      expect(preferences.rows[0].user_id).toBe(actor);
      expect(Number(preferences.rows[0].version)).toBe(1);
      expect(caseStatus.rows.map((r) => r.status)).toEqual([
        "room_active",
        "room_active",
      ]);
      expect(writes).toBe(1);
      await expect(reappeared).toBeDisabled();
    } finally {
      release();
      await Promise.all([maya.close(), daniel.close(), pool.end()]);
    }
  });
}
