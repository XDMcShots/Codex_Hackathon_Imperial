import { expect, test } from "@playwright/test";
import { Pool } from "pg";
import { attestTestDatabaseTarget } from "../../scripts/database/postgresql-major-attestation";
import { parseTestDatabaseEnvironment } from "@/server/config/database-environment";
import type { RoomReadModel } from "@/shared/contracts/room";
import { createActiveRoom, startSession } from "./support/active-room";
import { openDetailsPath } from "./support/details-card";

for (const mode of ["real-401", "controlled-403", "same-actor-200"] as const) {
  test(`[ACTIVE-088] Safety conflict readback ${mode}`, async ({
    browser,
    baseURL,
  }) => {
    test.setTimeout(60_000);
    if (
      !baseURL ||
      process.env.APP_ENV !== "test" ||
      process.env.MODEL_PROVIDER !== "fake"
    )
      throw new Error("Isolated fake test profile required.");
    const db = parseTestDatabaseEnvironment(process.env);
    await attestTestDatabaseTarget(db.DATABASE_URL);
    const pool = new Pool({ connectionString: db.DATABASE_URL });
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
      const identity = `safety_recovery_${Date.now()}`;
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
      const draft = "Fictional draft during safety conflict readback.";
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
        "Safety & private exit",
        "Private support and shared safety",
      );
      const button = page.getByRole("button", { name: "Open private check" });
      await expect(button).toBeVisible();
      await page.route(
        `**/api/relationships/${room.relationshipId}/lifecycle`,
        async (route) => {
          if (route.request().method() !== "GET") return route.continue();
          await lifecycleGate;
          return route.abort();
        },
      );
      const safetyPath = `/api/cases/${caseId}/safety`;
      let reads = 0;
      await page.route(`**${safetyPath}`, async (route) => {
        if (route.request().method() !== "GET") return route.continue();
        reads++;
        if (mode === "controlled-403")
          return route.fulfill({
            status: 403,
            json: {
              error: { code: "forbidden", message: "Fictional read denied." },
            },
          });
        return route.continue();
      });
      await page.route(`**${safetyPath}/checks`, async (route) => {
        if (route.request().method() !== "POST") return route.continue();
        if (mode === "real-401") await maya.clearCookies();
        return route.fulfill({
          status: 409,
          json: { error: { code: "conflict", message: "Fictional conflict." } },
        });
      });
      const readResponse = page.waitForResponse(
        (response) =>
          response.request().method() === "GET" &&
          new URL(response.url()).pathname === safetyPath,
      );
      await button.click();
      const read = await readResponse;
      expect(read.status()).toBe(
        mode === "real-401" ? 401 : mode === "controlled-403" ? 403 : 200,
      );
      expect(read.request().headers()["x-emorapy-expected-principal"]).toBe(
        actor,
      );
      expect(reads).toBe(1);
      await expect.poll(stored).toBe(draft);
      const checks = await pool.query(
        "select current_status from safety_holds where fixture_namespace = $1 and case_id = $2",
        [db.DEMO_FIXTURE_NAMESPACE, caseId],
      );
      expect(checks.rowCount).toBe(0);
      if (mode === "real-401") {
        await expect(
          page.getByRole("heading", {
            name: /reload this room to continue|sign in to continue/i,
          }),
        ).toBeVisible();
        await expect(metadata).toBeHidden();
        await expect(button).toBeHidden();
      } else {
        await expect(page.getByText("Fictional conflict.")).toBeVisible();
        await expect(metadata).toBeVisible();
        await expect(button).toBeVisible();
        await expect(
          page.getByRole("heading", {
            name: /reload this room to continue|sign in to continue/i,
          }),
        ).toHaveCount(0);
      }
    } finally {
      releaseLifecycle();
      await pool.end();
      await Promise.all([maya.close(), daniel.close()]);
    }
  });
}
