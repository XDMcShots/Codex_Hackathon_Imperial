import { expect, test } from "@playwright/test";
import { Pool } from "pg";
import { attestTestDatabaseTarget } from "../../scripts/database/postgresql-major-attestation";
import { parseTestDatabaseEnvironment } from "@/server/config/database-environment";
import type { RoomReadModel } from "@/shared/contracts/room";
import { createActiveRoom, startSession } from "./support/active-room";
import { openDetailsPath } from "./support/details-card";

for (const mode of ["real-401", "controlled-403", "same-actor-200"] as const) {
  test(`[ACTIVE-082] Safety private-check ${mode} sibling workspace`, async ({
    browser,
    baseURL,
  }) => {
    test.setTimeout(90_000);
    if (
      !baseURL ||
      process.env.APP_ENV !== "test" ||
      process.env.MODEL_PROVIDER !== "fake"
    )
      throw new Error("isolated fake required");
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
      const identity = `safety_sidebar_${Date.now()}`;
      const { caseId } = await createActiveRoom(maya, daniel, identity);
      const room = (
        await (await maya.request.get(`/api/cases/${caseId}/room`)).json()
      ).data as RoomReadModel;
      const actor = (await (await maya.request.get("/api/me")).json()).data
        .id as string;
      const key = `emorapy:room-draft:v1:${actor}:${room.roomId}`;
      expect(
        (
          await maya.request.post("/api/private/threads", {
            headers: { "Idempotency-Key": `${identity}_thread` },
          })
        ).status(),
      ).toBe(200);
      const canary = "Fictional Room history before safety check.";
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
              if (this.readyState === 2) return;
              this.readyState = 1;
              this.onopen?.(new Event("open"));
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
      const draft = "Fictional unsent human draft before safety check.";
      await page.getByLabel("Message the room").fill(draft);
      const stored = () =>
        page.evaluate(
          (key) => JSON.parse(sessionStorage.getItem(key) ?? "null")?.text,
          key,
        );
      await expect.poll(stored).toBe(draft);
      const sidebar = page.getByRole("navigation", {
        name: "Conversation history",
      });
      const metadata = sidebar.locator("[data-thread-id]").first();
      await expect(metadata).toBeVisible();
      await expect(page.getByText(canary, { exact: true })).toBeVisible();
      await openDetailsPath(
        page,
        "Room settings",
        "Safety & private exit",
        "Private support and shared safety",
      );
      await expect(
        page.getByRole("button", { name: "Open private check" }),
      ).toBeVisible();
      const before = await pool.query(
        "select id from safety_holds where fixture_namespace = $1 and case_id = $2",
        [db.DEMO_FIXTURE_NAMESPACE, caseId],
      );
      expect(before.rowCount).toBe(0);
      const other401: string[] = [];
      page.on("response", (response) => {
        if (
          response.status() === 401 &&
          new URL(response.url()).pathname !==
            `/api/cases/${caseId}/safety/checks`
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
      let postCount = 0;
      await page.route(
        `**/api/cases/${caseId}/safety/checks`,
        async (route) => {
          if (route.request().method() !== "POST") return route.continue();
          postCount++;
          if (mode === "controlled-403")
            return route.fulfill({
              status: 403,
              json: {
                error: {
                  code: "forbidden",
                  message: "Fictional action denied.",
                },
              },
            });
          return route.continue();
        },
      );
      if (mode === "real-401") await maya.clearCookies();
      const responsePromise = page.waitForResponse(
        (r) =>
          r.request().method() === "POST" &&
          new URL(r.url()).pathname === `/api/cases/${caseId}/safety/checks`,
      );
      await page.getByRole("button", { name: "Open private check" }).click();
      const response = await responsePromise;
      expect(response.status()).toBe(
        mode === "real-401" ? 401 : mode === "controlled-403" ? 403 : 200,
      );
      await expect.poll(stored).toBe(draft);
      const checks = await pool.query(
        "select id, owner_user_id, current_status from safety_holds where fixture_namespace = $1 and case_id = $2",
        [db.DEMO_FIXTURE_NAMESPACE, caseId],
      );
      expect(postCount).toBe(1);
      expect(other401).toEqual([]);
      if (mode === "same-actor-200") {
        expect(checks.rowCount).toBe(1);
        expect(checks.rows[0]).toMatchObject({
          owner_user_id: actor,
          current_status: "private_check",
        });
        await expect(
          page.getByRole("heading", { name: "Before you decide" }),
        ).toBeVisible();
        await expect(metadata).toBeVisible();
        const partnerSafety = await daniel.request.get(
          `/api/cases/${caseId}/safety`,
        );
        expect(partnerSafety.status()).toBe(200);
        expect((await partnerSafety.json()).data.state).toBe("ordinary_flow");
      } else {
        expect(checks.rowCount).toBe(0);
        if (mode === "controlled-403") {
          await expect(
            page.getByText("Fictional action denied."),
          ).toBeVisible();
          await expect(metadata).toBeVisible();
          await expect(page.getByText(canary, { exact: true })).toBeVisible();
          await expect(
            page.getByRole("heading", {
              name: /reload this room to continue|sign in to continue/i,
            }),
          ).toHaveCount(0);
        } else {
          console.log(
            JSON.stringify({
              mode,
              status: response.status(),
              other401,
              postCount,
              checkRows: checks.rowCount,
              sidebarVisible: await metadata.isVisible(),
              messageVisible: await page
                .getByText(canary, { exact: true })
                .isVisible(),
              draftPreserved: (await stored()) === draft,
            }),
          );
          await expect(
            page.getByRole("heading", {
              name: /reload this room to continue|sign in to continue/i,
            }),
          ).toBeVisible({ timeout: 2000 });
          await expect(metadata).toBeHidden();
          await expect(page.getByText(canary, { exact: true })).toBeHidden();
        }
      }
    } finally {
      releaseLifecycle();
      await pool.end();
      await Promise.all([maya.close(), daniel.close()]);
    }
  });
}
