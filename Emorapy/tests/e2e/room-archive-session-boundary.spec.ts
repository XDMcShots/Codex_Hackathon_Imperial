import { expect, test } from "@playwright/test";
import { Pool } from "pg";
import { attestTestDatabaseTarget } from "../../scripts/database/postgresql-major-attestation";
import { parseTestDatabaseEnvironment } from "../../src/server/config/database-environment";
import type { RoomReadModel } from "@/shared/contracts/room";
import { createActiveRoom, startSession } from "./support/active-room";

for (const mode of [
  "real-401",
  "controlled-403",
  "controlled-500",
  "same-actor-200",
] as const) {
  test(`[ACTIVE-082] Room archive ${mode} preserves workspace boundary`, async ({
    browser,
    baseURL,
  }) => {
    test.setTimeout(90_000);
    if (
      !baseURL ||
      process.env.APP_ENV !== "test" ||
      process.env.MODEL_PROVIDER !== "fake"
    )
      throw new Error("Isolated fake profile required.");
    const database = parseTestDatabaseEnvironment(process.env);
    await attestTestDatabaseTarget(database.DATABASE_URL);
    const pool = new Pool({ connectionString: database.DATABASE_URL });
    const maya = await browser.newContext({ baseURL });
    const daniel = await browser.newContext({ baseURL });
    const page = await maya.newPage();
    let releaseLifecycle = () => {};
    const lifecycleGate = new Promise<void>((resolve) => {
      releaseLifecycle = resolve;
    });
    try {
      await Promise.all([
        startSession(page, "Maya"),
        startSession(await daniel.newPage(), "Daniel"),
      ]);
      const actor = (await (await maya.request.get("/api/me")).json()).data
        .id as string;
      const partner = (await (await daniel.request.get("/api/me")).json()).data
        .id as string;
      const identity = `archive_session_${mode.replaceAll("-", "_")}_${Date.now()}`;
      const { caseId } = await createActiveRoom(maya, daniel, identity);
      const room = (
        await (await maya.request.get(`/api/cases/${caseId}/room`)).json()
      ).data as RoomReadModel;
      expect(
        (
          await maya.request.post("/api/private/threads", {
            headers: { "Idempotency-Key": `${identity}_thread` },
          })
        ).status(),
      ).toBe(200);
      const canary = "Fictional Room history before archive.";
      const sent = await maya.request.post(
        `/api/rooms/${room.roomId}/messages`,
        {
          headers: {
            "Idempotency-Key": `${identity}_message`,
            "X-Emorapy-Expected-Principal": actor,
          },
          data: {
            text: canary,
            clientMessageId: crypto.randomUUID(),
            expectedRoomVersion: room.roomVersion,
            facilitatorRequested: false,
          },
        },
      );
      expect(sent.status()).toBe(200);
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
      await page.goto(`/rooms/${room.roomId}`);
      const draft = "FICTIONAL_UNSENT_ARCHIVE_DRAFT";
      await page.getByLabel("Message the room").fill(draft);
      const key = `emorapy:room-draft:v1:${actor}:${room.roomId}`;
      const stored = () =>
        page.evaluate(
          (k) => JSON.parse(sessionStorage.getItem(k) ?? "null")?.text,
          key,
        );
      await expect.poll(stored).toBe(draft);
      const sidebar = page.getByRole("navigation", {
        name: "Conversation history",
      });
      const metadata = sidebar.locator("[data-thread-id]").first();
      await expect(metadata).toBeVisible();
      await expect(page.getByText(canary, { exact: true })).toBeVisible();
      const row = sidebar
        .locator("li")
        .filter({ has: page.locator(`a[href="/rooms/${room.roomId}"]`) });
      await row.getByText("More", { exact: true }).click({ timeout: 5000 });
      const button = row.getByRole("button", { name: "Archive for me" });
      await expect(button).toBeVisible();
      const before = await pool.query(
        "SELECT user_id FROM relationship_room_preferences WHERE fixture_namespace = $1 AND room_id = $2",
        [database.DEMO_FIXTURE_NAMESPACE, room.roomId],
      );
      expect(before.rowCount).toBe(0);
      const other401: string[] = [];
      const path = `/api/rooms/${room.roomId}/preferences`;
      page.on("response", (response) => {
        if (
          response.status() === 401 &&
          new URL(response.url()).pathname !== path
        )
          other401.push(new URL(response.url()).pathname);
      });
      await page.route(
        `**/api/relationships/${room.relationshipId}/lifecycle`,
        async (route) => {
          if (route.request().method() !== "GET") return route.continue();
          await lifecycleGate;
          return route.abort();
        },
      );
      let writes = 0;
      await page.route(`**${path}`, async (route) => {
        if (route.request().method() !== "PATCH") return route.continue();
        writes++;
        if (mode === "controlled-403" || mode === "controlled-500")
          return route.fulfill({
            status: mode === "controlled-403" ? 403 : 500,
            json: {
              error: {
                code:
                  mode === "controlled-403" ? "forbidden" : "internal_failure",
                message: "Fictional archive action error.",
              },
            },
          });
        return route.continue();
      });
      if (mode === "real-401") await maya.clearCookies();
      const responsePromise = page.waitForResponse(
        (r) =>
          r.request().method() === "PATCH" &&
          new URL(r.url()).pathname === path,
      );
      await button.click();
      const response = await responsePromise;
      expect(response.status()).toBe(
        mode === "real-401"
          ? 401
          : mode === "controlled-403"
            ? 403
            : mode === "controlled-500"
              ? 500
              : 200,
      );
      expect(writes).toBe(1);
      expect(other401).toEqual([]);
      await expect.poll(stored).toBe(draft);
      const rows = await pool.query(
        "SELECT user_id, archived_at, version FROM relationship_room_preferences WHERE fixture_namespace = $1 AND room_id = $2 ORDER BY user_id",
        [database.DEMO_FIXTURE_NAMESPACE, room.roomId],
      );
      const caseState = await pool.query(
        "SELECT status FROM repair_cases WHERE fixture_namespace = $1 AND id = $2",
        [database.DEMO_FIXTURE_NAMESPACE, caseId],
      );
      expect(caseState.rows[0].status).toBe("room_active");
      if (mode === "same-actor-200") {
        expect(rows.rowCount).toBe(1);
        expect(rows.rows[0].user_id).toBe(actor);
        expect(rows.rows[0].user_id).not.toBe(partner);
        expect(rows.rows[0].archived_at).toBeTruthy();
        expect(Number(rows.rows[0].version)).toBe(1);
      } else {
        expect(rows.rowCount).toBe(0);
        if (mode === "real-401") {
          console.log(
            JSON.stringify({
              mode,
              status: response.status(),
              other401,
              writes,
              preferenceRows: rows.rowCount,
              metadataVisible: await metadata.isVisible(),
              historyVisible: await page
                .getByText(canary, { exact: true })
                .isVisible(),
              draftPreserved: (await stored()) === draft,
            }),
          );
          await expect(
            page.getByRole("heading", {
              name: /reload this room to continue|sign in to continue/i,
            }),
          ).toBeVisible();
          await expect(metadata).toHaveCount(0);
          await expect(page.getByText(canary, { exact: true })).toHaveCount(0);
        } else {
          if (mode === "controlled-500") {
            await expect(
              row.getByText(/could not be confirmed/i),
            ).toBeVisible();
            await expect(button).toBeDisabled();
            await expect(
              row.getByText(/unsaved Room tool drafts may be lost/i),
            ).toBeVisible();
          } else {
            await expect(
              page.getByText("The Room list changed. Refresh and try again."),
            ).toBeVisible();
          }
          await expect(metadata).toBeVisible();
          await expect(page.getByText(canary, { exact: true })).toBeVisible();
          await expect(
            page.getByRole("heading", {
              name: /reload this room to continue|sign in to continue/i,
            }),
          ).toHaveCount(0);
        }
      }
    } finally {
      releaseLifecycle();
      await Promise.all([maya.close(), daniel.close(), pool.end()]);
    }
  });
}
