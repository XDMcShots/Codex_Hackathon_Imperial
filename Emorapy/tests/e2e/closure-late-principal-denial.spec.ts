import { expect, test } from "@playwright/test";
import { Pool } from "pg";
import { attestTestDatabaseTarget } from "../../scripts/database/postgresql-major-attestation";
import { parseTestDatabaseEnvironment } from "@/server/config/database-environment";
import type { RoomReadModel } from "@/shared/contracts/room";
import { createActiveRoom, startSession } from "./support/active-room";
import { openDetailsPath } from "./support/details-card";

for (const mode of ["late-real-401", "late-controlled-403"] as const) {
  test(`[ACTIVE-089] ${mode} after connection generation changes`, async ({
    browser,
    baseURL,
  }) => {
    test.setTimeout(60_000);
    if (
      !baseURL ||
      process.env.APP_ENV !== "test" ||
      process.env.MODEL_PROVIDER !== "fake"
    )
      throw new Error("Isolated fake profile required.");
    const db = parseTestDatabaseEnvironment(process.env);
    await attestTestDatabaseTarget(db.DATABASE_URL);
    const pool = new Pool({ connectionString: db.DATABASE_URL });
    const maya = await browser.newContext({ baseURL });
    const daniel = await browser.newContext({ baseURL });
    const page = await maya.newPage();
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let observedStatus: number | null = null;
    try {
      await Promise.all([
        startSession(page, "Maya"),
        startSession(await daniel.newPage(), "Daniel"),
      ]);
      const identity = `closure_late_${mode}_${Date.now()}`;
      const { caseId } = await createActiveRoom(maya, daniel, identity);
      const room = (
        await (await maya.request.get(`/api/cases/${caseId}/room`)).json()
      ).data as RoomReadModel;
      const actor = (await (await maya.request.get("/api/me")).json()).data
        .id as string;
      const draftKey = `emorapy:room-draft:v1:${actor}:${room.roomId}`;
      expect(
        (
          await maya.request.post("/api/private/threads", {
            headers: { "Idempotency-Key": `${identity}_thread` },
          })
        ).status(),
      ).toBe(200);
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
      const draft = "Fictional draft before delayed closure response.";
      await page.getByLabel("Message the room").fill(draft);
      const stored = () =>
        page.evaluate(
          (key) => JSON.parse(sessionStorage.getItem(key) ?? "null")?.text,
          draftKey,
        );
      await expect.poll(stored).toBe(draft);
      const metadata = page
        .getByRole("navigation", { name: "Conversation history" })
        .locator("[data-thread-id]")
        .first();
      await expect(metadata).toBeVisible();
      await openDetailsPath(
        page,
        "Room settings",
        "Pause, close, or unlink",
        "Close this shared case",
      );
      await page.getByRole("button", { name: "Close shared case" }).click();
      const path = `/api/cases/${caseId}/closure`;
      await page.route(`**${path}`, async (route) => {
        if (route.request().method() !== "POST") return route.continue();
        if (mode === "late-real-401") {
          await maya.clearCookies();
          const response = await route.fetch({
            headers: { ...route.request().headers(), cookie: "" },
          });
          observedStatus = response.status();
          await gate;
          return route.fulfill({ response });
        }
        observedStatus = 403;
        await gate;
        return route.fulfill({
          status: 403,
          json: {
            error: { code: "forbidden", message: "Fictional closure denied." },
          },
        });
      });
      const responsePromise = page.waitForResponse(
        (response) =>
          response.request().method() === "POST" &&
          new URL(response.url()).pathname === path,
      );
      await page.getByRole("button", { name: "Close for both of us" }).click();
      await expect
        .poll(() => observedStatus)
        .toBe(mode === "late-real-401" ? 401 : 403);
      await page.evaluate(() => window.dispatchEvent(new Event("offline")));
      await expect(
        page.locator('[data-connection-reconciliation="pending"]'),
      ).toBeVisible();
      release();
      const response = await responsePromise;
      expect(response.status()).toBe(mode === "late-real-401" ? 401 : 403);
      expect(response.request().headers()["x-emorapy-expected-principal"]).toBe(
        actor,
      );
      await expect.poll(stored).toBe(draft);
      if (mode === "late-real-401") {
        await expect(
          page.getByRole("heading", {
            name: /reload this room to continue|sign in to continue/i,
          }),
        ).toBeVisible();
        await expect(metadata).toBeHidden();
      } else {
        await expect(metadata).toBeVisible();
        await expect(
          page.getByRole("heading", {
            name: /reload this room to continue|sign in to continue/i,
          }),
        ).toHaveCount(0);
      }
      const closures = await pool.query(
        "select id from case_closures where fixture_namespace = $1 and case_id = $2",
        [db.DEMO_FIXTURE_NAMESPACE, caseId],
      );
      expect(closures.rowCount).toBe(0);
    } finally {
      release();
      await pool.end();
      await Promise.all([maya.close(), daniel.close()]);
    }
  });
}
