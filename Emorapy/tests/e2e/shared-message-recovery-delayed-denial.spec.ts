import { expect } from "@playwright/test";
import { test } from "./support/isolated-fictional-app";
import { Pool } from "pg";

import type { RoomReadModel } from "@/shared/contracts/room";
import { createActiveRoom, startSession } from "./support/active-room";
import { openDetailsPath } from "./support/details-card";

for (const recovery of ["check", "retry"] as const) {
  for (const switched of [true, false]) {
    test(`[ACTIVE-069] ${recovery} ${switched ? "late identity denial" : "same actor control"}`, async ({
      baseURL,
      browser,
      isolatedFixture,
    }) => {
      test.setTimeout(90_000);
      if (
        !baseURL ||
        process.env.APP_ENV !== "test" ||
        process.env.MODEL_PROVIDER !== "fake" ||
        !process.env.DATABASE_URL ||
        !process.env.DEMO_FIXTURE_NAMESPACE
      ) {
        throw new Error("An isolated fictional test profile is required.");
      }
      const namespace = isolatedFixture.namespace;
      const identity = `recovery_denial_${recovery}_${switched}_${Date.now()}`;
      const maya = await browser.newContext({ baseURL });
      const daniel = await browser.newContext({ baseURL });
      const page = await maya.newPage();
      const other = await daniel.newPage();
      const pool = new Pool({ connectionString: process.env.DATABASE_URL });
      let releaseUnlink = () => {};
      let releaseDenial = () => {};
      let holdBackground = false;
      let releaseBackground = () => {};
      const backgroundGate = new Promise<void>((resolve) => {
        releaseBackground = resolve;
      });
      try {
        await Promise.all([
          startSession(page, "Maya"),
          startSession(other, "Daniel"),
        ]);
        const { caseId } = await createActiveRoom(maya, daniel, identity);
        const roomResponse = await maya.request.get(
          `/api/cases/${caseId}/room`,
        );
        expect(roomResponse.status()).toBe(200);
        const room = (await roomResponse.json()).data as RoomReadModel;
        // Keep unrelated lifecycle identity denial pending until the target response.
        await page.route(
          `**/api/relationships/${room.relationshipId}/lifecycle`,
          async (route) => {
            if (holdBackground && route.request().method() === "GET")
              await backgroundGate;
            await route.continue().catch(() => undefined);
          },
        );
        const mayaId = (await (await maya.request.get("/api/me")).json()).data
          .id as string;
        const danielId = (await (await daniel.request.get("/api/me")).json())
          .data.id as string;
        expect(mayaId).not.toBe(danielId);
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
        const composer = page.getByLabel("Message the room");
        const original = "FICTIONAL_ORIGINAL_UNCONFIRMED_HUMAN_MESSAGE";
        const draft = "FICTIONAL_MAYA_LATER_DRAFT_RECOVERY";
        const storageKey = `emorapy:room-draft:v1:${mayaId}:${room.roomId}`;
        let messagePosts = 0;
        let receiptPosts = 0;
        let aiPosts = 0;
        let originalId = "";
        let originalKey = "";
        let denialStatus = 0;
        let denialCode = "";
        const denialGate = new Promise<void>((resolve) => {
          releaseDenial = resolve;
        });
        page.on("request", (request) => {
          const path = new URL(request.url()).pathname;
          if (request.method() !== "POST") return;
          if (path === `/api/rooms/${room.roomId}/messages/receipt-query`)
            receiptPosts++;
          if (path.startsWith(`/api/cases/${caseId}/interventions`)) aiPosts++;
        });
        await page.route(
          `**/api/rooms/${room.roomId}/messages`,
          async (route) => {
            if (route.request().method() !== "POST") return route.continue();
            messagePosts++;
            if (messagePosts === 1) {
              originalId = route.request().postDataJSON().clientMessageId;
              originalKey = route.request().headers()["idempotency-key"] ?? "";
              expect(
                route.request().headers()["x-emorapy-expected-principal"],
              ).toBe(mayaId);
              // The initial request never reaches the server. Its delivery remains
              // unknown to the mounted UI until the explicit receipt check.
              return route.fulfill({
                status: 503,
                json: { error: { code: "internal_failure" } },
              });
            }
            expect(recovery).toBe("retry");
            expect(route.request().headers()["idempotency-key"]).toBe(
              originalKey,
            );
            expect(route.request().postDataJSON().clientMessageId).toBe(
              originalId,
            );
            expect(
              route.request().headers()["x-emorapy-expected-principal"],
            ).toBe(mayaId);
            if (!switched) return route.continue();
            const response = await route.fetch();
            denialCode = (await response.json()).error.code;
            denialStatus = response.status();
            await denialGate;
            await route.fulfill({ response });
          },
        );
        await page.route(
          `**/api/rooms/${room.roomId}/messages/receipt-query`,
          async (route) => {
            expect(
              route.request().headers()["x-emorapy-expected-principal"],
            ).toBe(mayaId);
            if (!switched || recovery === "retry") return route.continue();
            const response = await route.fetch();
            denialCode = (await response.json()).error.code;
            denialStatus = response.status();
            await denialGate;
            await route.fulfill({ response });
          },
        );

        await composer.fill(original);
        const failed = page.waitForResponse(
          (response) =>
            response.request().method() === "POST" &&
            new URL(response.url()).pathname ===
              `/api/rooms/${room.roomId}/messages`,
        );
        await page
          .getByRole("button", { name: "Send message", exact: true })
          .click();
        expect((await failed).status()).toBe(503);
        await expect(
          page.getByRole("button", { name: "Check message status" }),
        ).toBeVisible();
        await composer.fill(draft);
        await expect
          .poll(() =>
            page.evaluate((key) => {
              const value = sessionStorage.getItem(key);
              return value ? JSON.parse(value).text : null;
            }, storageKey),
          )
          .toBe(draft);

        if (recovery === "retry") {
          const query = page.waitForResponse(
            (response) =>
              response.request().method() === "POST" &&
              new URL(response.url()).pathname ===
                `/api/rooms/${room.roomId}/messages/receipt-query`,
          );
          await page
            .getByRole("button", { name: "Check message status" })
            .click();
          const checked = await query;
          expect(checked.status()).toBe(200);
          expect((await checked.json()).data.state).toBe("not_observed");
          await expect(
            page.getByRole("button", { name: "Send original message again" }),
          ).toBeEnabled();
        }

        if (switched) {
          let unlinkSaved = false;
          const unlinkGate = new Promise<void>((resolve) => {
            releaseUnlink = resolve;
          });
          await page.route(
            `**/api/relationships/${room.relationshipId}/unlink`,
            async (route) => {
              const result = await route.fetch();
              expect(result.status()).toBe(200);
              unlinkSaved = true;
              await unlinkGate;
              await route.fulfill({ response: result });
            },
          );
          await openDetailsPath(
            page,
            "Room settings",
            "Relationship controls",
            "Connection",
          );
          await page
            .getByRole("button", { name: "End relationship link" })
            .click();
          await page.getByRole("button", { name: "Confirm end link" }).click();
          await expect.poll(() => unlinkSaved).toBe(true);
          holdBackground = true;
          expect(
            (
              await maya.request.post("/api/demo/session", {
                data: { fictionalPrincipalKey: "daniel" },
              })
            ).status(),
          ).toBe(200);
          expect(
            (await (await maya.request.get("/api/me")).json()).data.id,
          ).toBe(danielId);
          const lateResponse = page.waitForResponse(
            (response) =>
              response.request().method() === "POST" &&
              new URL(response.url()).pathname ===
                `/api/rooms/${room.roomId}/messages${recovery === "check" ? "/receipt-query" : ""}`,
          );
          await page
            .getByRole("button", {
              name:
                recovery === "check"
                  ? "Check message status"
                  : "Send original message again",
            })
            .click();
          await expect.poll(() => denialStatus).toBe(401);
          expect(denialCode).toBe("unauthenticated");
          releaseUnlink();
          // The earlier period is deliberately observed; this test makes no
          // claim about identity safety before the held denial is delivered.
          await expect(page.getByLabel("Preserved unsent draft")).toBeVisible();
          await expect(page.getByLabel("Preserved unsent draft")).toHaveValue(
            draft,
          );
          releaseDenial();
          expect((await lateResponse).status()).toBe(401);
          await expect
            .soft(
              page.getByRole("heading", {
                name: "Reload this room to continue.",
              }),
            )
            .toBeVisible({ timeout: 2_000 });
          await expect
            .soft(page.getByLabel("Preserved unsent draft"))
            .toHaveCount(0, { timeout: 2_000 });
          await expect
            .soft(page.getByText(draft, { exact: false }))
            .toHaveCount(0, { timeout: 2_000 });
          expect(
            await page.evaluate((key) => {
              const value = sessionStorage.getItem(key);
              return value ? JSON.parse(value).text : null;
            }, storageKey),
          ).toBe(draft);
        } else if (recovery === "check") {
          const query = page.waitForResponse(
            (response) =>
              response.request().method() === "POST" &&
              new URL(response.url()).pathname ===
                `/api/rooms/${room.roomId}/messages/receipt-query`,
          );
          await page
            .getByRole("button", { name: "Check message status" })
            .click();
          const checked = await query;
          expect(checked.status()).toBe(200);
          expect((await checked.json()).data.state).toBe("not_observed");
          await expect(composer).toHaveValue(draft);
        } else {
          const replay = page.waitForResponse(
            (response) =>
              response.request().method() === "POST" &&
              new URL(response.url()).pathname ===
                `/api/rooms/${room.roomId}/messages`,
          );
          await page
            .getByRole("button", { name: "Send original message again" })
            .click();
          expect((await replay).status()).toBe(200);
          await expect(composer).toHaveValue(draft);
        }
        expect(aiPosts).toBe(0);
        expect(messagePosts).toBe(recovery === "retry" ? 2 : 1);
        expect(receiptPosts).toBe(1);
        const messages = await pool.query<{ author_user_id: string }>(
          "select author_user_id from room_messages where client_message_id = $1 and fixture_namespace = $2",
          [originalId, namespace],
        );
        const receipts = await pool.query<{ actor_user_id: string }>(
          "select actor_user_id from operation_receipts where idempotency_key = $1 and fixture_namespace = $2",
          [originalKey, namespace],
        );
        if (!switched && recovery === "retry") {
          expect(messages.rows).toEqual([{ author_user_id: mayaId }]);
          expect(receipts.rows).toEqual([{ actor_user_id: mayaId }]);
        } else {
          expect(messages.rowCount).toBe(0);
          expect(receipts.rowCount).toBe(0);
        }
      } finally {
        releaseUnlink();
        releaseDenial();
        releaseBackground();
        await pool.end();
        await Promise.all([maya.close(), daniel.close()]);
      }
    });
  }
}
