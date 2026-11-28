import { expect } from "@playwright/test";
import { Pool } from "pg";
import type { RoomReadModel } from "@/shared/contracts/room";
import { createActiveRoom, startSession } from "./support/active-room";
import { test } from "./support/isolated-fictional-app";
import { openDetailsPath } from "./support/details-card";

for (const mode of [
  "readback-401",
  "readback-403",
  "readback-500",
  "readback-200",
  "command-403",
] as const) {
  test(`[ACTIVE-089] Closure ${mode}`, async ({ browser, isolatedFixture }) => {
    test.setTimeout(60_000);
    const { origin: baseURL, databaseUrl, namespace } = isolatedFixture;
    const pool = new Pool({ connectionString: databaseUrl });
    const maya = await browser.newContext({ baseURL });
    const daniel = await browser.newContext({ baseURL });
    const page = await maya.newPage();
    try {
      await Promise.all([
        startSession(page, "Maya"),
        startSession(await daniel.newPage(), "Daniel"),
      ]);
      const identity = `closure_recovery_${mode}_${Date.now()}`;
      const { caseId } = await createActiveRoom(maya, daniel, identity);
      const initialRoom = (
        await (await maya.request.get(`/api/cases/${caseId}/room`)).json()
      ).data as RoomReadModel;
      const actor = (await (await maya.request.get("/api/me")).json()).data
        .id as string;
      const message = await maya.request.post(
        `/api/rooms/${initialRoom.roomId}/messages`,
        {
          headers: {
            "Idempotency-Key": `${identity}_message`,
            "X-Emorapy-Expected-Principal": actor,
          },
          data: {
            text: "Fictional shared history before closure.",
            clientMessageId: crypto.randomUUID(),
            expectedRoomVersion: initialRoom.roomVersion,
            facilitatorRequested: false,
          },
        },
      );
      expect(message.status()).toBe(200);
      const room = (
        await (await maya.request.get(`/api/cases/${caseId}/room`)).json()
      ).data as RoomReadModel;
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
      const draft = "Fictional unsent closure recovery draft.";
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
      const confirm = page.getByRole("button", {
        name: "Close for both of us",
      });
      await expect(confirm).toBeVisible();
      const path = `/api/cases/${caseId}/closure`;
      if (mode !== "command-403") {
        const partner = await daniel.request.post(path, {
          headers: { "Idempotency-Key": `${identity}_partner` },
          data: { expectedCaseVersion: room.roomVersion },
        });
        expect(partner.status()).toBe(200);
      }
      let gets = 0;
      let posts = 0;
      await page.route(`**${path}`, async (route) => {
        if (route.request().method() === "GET") {
          gets++;
          if (mode === "readback-403" || mode === "readback-500")
            return route.fulfill({
              status: mode === "readback-403" ? 403 : 500,
              json: {
                error: {
                  code:
                    mode === "readback-403" ? "forbidden" : "internal_failure",
                  message: "Fictional read denied.",
                },
              },
            });
          return route.continue();
        }
        posts++;
        if (mode === "command-403")
          return route.fulfill({
            status: 403,
            json: {
              error: {
                code: "forbidden",
                message: "Fictional closure denied.",
              },
            },
          });
        const realConflict = await route.fetch();
        expect(realConflict.status()).toBe(410);
        expect((await realConflict.json()).error.code).toBe("case_closed");
        if (mode === "readback-401") await maya.clearCookies();
        return route.fulfill({ response: realConflict });
      });
      const postPromise = page.waitForResponse(
        (response) =>
          response.request().method() === "POST" &&
          new URL(response.url()).pathname === path,
      );
      const readPromise =
        mode === "command-403"
          ? null
          : page.waitForResponse(
              (response) =>
                response.request().method() === "GET" &&
                new URL(response.url()).pathname === path,
            );
      await confirm.click();
      const post = await postPromise;
      expect(post.status()).toBe(mode === "command-403" ? 403 : 410);
      expect(post.request().headers()["x-emorapy-expected-principal"]).toBe(
        actor,
      );
      if (readPromise) {
        const read = await readPromise;
        expect(read.status()).toBe(
          mode === "readback-401"
            ? 401
            : mode === "readback-403"
              ? 403
              : mode === "readback-500"
                ? 500
                : 200,
        );
        expect(read.request().headers()["x-emorapy-expected-principal"]).toBe(
          actor,
        );
      }
      await expect.poll(stored).toBe(draft);
      expect(gets).toBe(mode === "command-403" ? 0 : 1);
      expect(posts).toBe(1);
      const closureRows = await pool.query(
        "select id from case_closures where fixture_namespace = $1 and case_id = $2",
        [namespace, caseId],
      );
      expect(closureRows.rowCount).toBe(mode === "command-403" ? 0 : 1);
      if (mode === "readback-403" || mode === "readback-500") {
        const actorReceipts = await pool.query(
          "select id from operation_receipts where fixture_namespace = $1 and actor_user_id = $2 and command_type = 'case.close'",
          [namespace, actor],
        );
        expect(actorReceipts.rowCount).toBe(0);
      }
      if (mode === "readback-401") {
        await expect(
          page.getByRole("heading", {
            name: /reload this room to continue|sign in to continue/i,
          }),
        ).toBeVisible();
        await expect(metadata).toBeHidden();
      } else if (mode === "readback-403" || mode === "readback-500") {
        await expect(
          page.getByRole("heading", { name: /closure.*(confirm|unknown)/i }),
        ).toBeVisible();
        await expect(page.getByLabel("Message the room")).toHaveCount(0);
        await expect(confirm).toHaveCount(0);
        await expect(
          page.getByRole("link", { name: /reload room/i }),
        ).toBeVisible();
        await expect(
          page.getByText(/unsaved.*tool.*(?:lost|unavailable)/i),
        ).toBeVisible();
        await expect(metadata).toBeVisible();
      } else if (mode === "readback-200") {
        await expect(
          page.getByRole("heading", { name: "This Room is closed." }),
        ).toBeVisible();
        await expect(
          page.getByRole("region", { name: "Closure controls" }),
        ).toBeVisible();
        await expect(metadata).toBeVisible();
      } else {
        await expect(metadata).toBeVisible();
        await expect(
          page.getByRole("heading", {
            name: /reload this room to continue|sign in to continue/i,
          }),
        ).toHaveCount(0);
      }
    } finally {
      await pool.end();
      await Promise.all([maya.close(), daniel.close()]);
    }
  });
}
