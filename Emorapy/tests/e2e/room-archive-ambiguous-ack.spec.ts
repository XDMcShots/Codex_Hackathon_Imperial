import { expect, test } from "@playwright/test";
import { Pool } from "pg";
import { attestTestDatabaseTarget } from "../../scripts/database/postgresql-major-attestation";
import { parseTestDatabaseEnvironment } from "../../src/server/config/database-environment";
import type { RoomReadModel } from "@/shared/contracts/room";
import { createActiveRoom, startSession } from "./support/active-room";

for (const mode of [
  "committed-abort",
  "committed-500",
  "malformed-200",
  "controlled-403",
  "controlled-409",
] as const) {
  test(`[ACTIVE-090] archive ambiguous acknowledgment ${mode}`, async ({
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
      const caseBefore = await pool.query(
        "SELECT status, version FROM repair_cases WHERE fixture_namespace = $1 AND id = $2",
        [database.DEMO_FIXTURE_NAMESPACE, caseId],
      );
      let writes = 0;
      let actualStatus = 0;
      let actorHeader: string | undefined;
      let expectedVersion: number | undefined;
      await page.route(`**${path}`, async (route) => {
        if (route.request().method() !== "PATCH") return route.continue();
        writes++;
        actorHeader = route.request().headers()["x-emorapy-expected-principal"];
        expectedVersion = route.request().postDataJSON().expectedVersion;
        if (mode === "malformed-200") {
          actualStatus = 200;
          return route.fulfill({
            status: 200,
            json: {
              data: { roomId: room.roomId, version: 99, archivedAt: null },
            },
          });
        }
        if (mode === "committed-abort" || mode === "committed-500") {
          const actual = await route.fetch();
          actualStatus = actual.status();
          if (mode === "committed-abort") return route.abort("failed");
          return route.fulfill({
            status: 500,
            json: {
              error: {
                code: "internal_failure",
                message: "Fictional unavailable.",
              },
            },
          });
        }
        actualStatus = mode === "controlled-403" ? 403 : 409;
        return route.fulfill({
          status: actualStatus,
          json: {
            error: {
              code: mode === "controlled-403" ? "forbidden" : "stale_version",
              message: "Fictional denied.",
            },
          },
        });
      });
      await button.click();
      await expect.poll(() => actualStatus).not.toBe(0);
      expect(actorHeader).toBe(actor);
      expect(expectedVersion).toBe(0);
      expect(writes).toBe(1);
      const rows = await pool.query(
        "SELECT user_id, archived_at, version FROM relationship_room_preferences WHERE fixture_namespace = $1 AND room_id = $2 ORDER BY user_id",
        [database.DEMO_FIXTURE_NAMESPACE, room.roomId],
      );
      const caseAfter = await pool.query(
        "SELECT status, version FROM repair_cases WHERE fixture_namespace = $1 AND id = $2",
        [database.DEMO_FIXTURE_NAMESPACE, caseId],
      );
      expect(caseAfter.rows).toEqual(caseBefore.rows);
      expect(caseAfter.rows[0].status).toBe("room_active");
      const partnerRoom = await daniel.request.get(`/api/rooms/${room.roomId}`);
      expect(partnerRoom.status()).toBe(200);
      expect((await partnerRoom.json()).data.interaction).toBe("active");
      await expect.poll(stored).toBe(draft);
      if (mode === "committed-abort" || mode === "committed-500") {
        expect(actualStatus).toBe(200);
        expect(rows.rowCount).toBe(1);
        expect(rows.rows[0].user_id).toBe(actor);
        expect(rows.rows[0].user_id).not.toBe(partner);
        expect(rows.rows[0].archived_at).toBeTruthy();
        expect(Number(rows.rows[0].version)).toBe(1);
        const oldError = row.getByRole("alert");
        const unknown = row.getByText(/could not be confirmed/i);
        await expect
          .poll(
            async () =>
              (await oldError.count()) > 0 || (await unknown.count()) > 0,
          )
          .toBe(true);
        console.log(
          JSON.stringify({
            mode,
            realStatus: actualStatus,
            owner: rows.rows[0].user_id,
            preferenceVersion: Number(rows.rows[0].version),
            caseStatus: caseAfter.rows[0].status,
            draftPreserved: (await stored()) === draft,
            oldError:
              (await oldError.count()) > 0 ? await oldError.innerText() : null,
            buttonEnabled:
              (await button.count()) > 0 && (await button.isEnabled()),
            writes,
          }),
        );
        await expect(unknown).toBeVisible();
        await expect(button).toBeDisabled();
        await expect(
          row.getByText(/unsaved Room tool drafts may be lost/i),
        ).toBeVisible();
        await expect(
          row
            .getByRole("link", { name: /refresh|reload/i })
            .or(row.getByRole("button", { name: /refresh|reload/i })),
        ).toBeVisible();
        expect(writes).toBe(1);
      } else if (mode === "malformed-200") {
        expect(rows.rowCount).toBe(0);
        const unknown = row.getByText(/could not be confirmed/i);
        await expect
          .poll(
            async () =>
              (await unknown.count()) > 0 ||
              ((await button.count()) > 0 && (await button.isEnabled())),
          )
          .toBe(true);
        console.log(
          JSON.stringify({
            mode,
            responseStatus: actualStatus,
            preferenceRows: rows.rowCount,
            draftPreserved: (await stored()) === draft,
            unknown: await unknown.isVisible(),
            buttonEnabled:
              (await button.count()) > 0 && (await button.isEnabled()),
          }),
        );
        await expect(unknown).toBeVisible();
        await expect(button).toBeDisabled();
        await expect(
          row.getByText(/unsaved Room tool drafts may be lost/i),
        ).toBeVisible();
      } else {
        expect(rows.rowCount).toBe(0);
        await expect(
          row.getByText("The Room list changed. Refresh and try again."),
        ).toBeVisible();
        await expect(button).toBeEnabled();
        await expect(metadata).toBeVisible();
        await expect(page.getByText(canary, { exact: true })).toBeVisible();
      }
    } finally {
      releaseLifecycle();
      await Promise.all([maya.close(), daniel.close(), pool.end()]);
    }
  });
}
