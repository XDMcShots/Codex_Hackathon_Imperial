import { expect, test } from "@playwright/test";

import type { RoomReadModel } from "../../src/shared/contracts/room";
import {
  createActiveRoom,
  enableMention,
  startSession,
} from "./support/active-room";
import { openDetailsPath } from "./support/details-card";

for (const scenario of ["closed", "session_revoked"] as const) {
  test(`[EMO-ACTIVE-067] immediately hides the Room after a real ${scenario} denial`, async ({
    browser,
    baseURL,
  }) => {
    test.setTimeout(90_000);
    if (!baseURL) throw new Error("An isolated loopback URL is required.");
    const maya = await browser.newContext({ baseURL });
    const daniel = await browser.newContext({ baseURL });
    const page = await maya.newPage();
    const partner = await daniel.newPage();
    let releaseCheck = () => {};
    let releaseAuthority = () => {};
    const checkGate = new Promise<void>((resolve) => {
      releaseCheck = resolve;
    });
    const authorityGate = new Promise<void>((resolve) => {
      releaseAuthority = resolve;
    });
    let checkHeld = false;
    let holdAuthority = false;
    let generationPosts = 0;
    try {
      await Promise.all([
        startSession(page, "Maya"),
        startSession(partner, "Daniel"),
      ]);
      const identity = `fake_check_held_${scenario}_${Date.now()}`;
      const { caseId } = await createActiveRoom(maya, daniel, identity);
      const roomId = await enableMention(maya, daniel, caseId, identity);
      const actorId = (await (await maya.request.get("/api/me")).json()).data
        .id;
      const before = (
        await (await maya.request.get(`/api/rooms/${roomId}`)).json()
      ).data as RoomReadModel;
      const sourceId = crypto.randomUUID();
      const source = await maya.request.post(`/api/rooms/${roomId}/messages`, {
        headers: {
          "Idempotency-Key": `${identity}_message`,
          "X-Emorapy-Expected-Principal": actorId,
        },
        data: {
          text: "@Emorapy, help with this fictional concern.",
          clientMessageId: sourceId,
          expectedRoomVersion: before.roomVersion,
          facilitatorRequested: true,
          requestKind: "direct_conversation",
          replyTo: null,
        },
      });
      expect(source.status()).toBe(200);
      await page.addInitScript(() => {
        class HeldEventSource extends EventTarget {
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
          value: HeldEventSource,
        });
      });
      await page.goto(`/rooms/${roomId}`);
      await page.route(
        (url) =>
          url.pathname === `/api/rooms/${roomId}` &&
          !url.searchParams.has("cursor"),
        async (route) => {
          if (route.request().method() !== "GET") return route.continue();
          if (holdAuthority) {
            holdAuthority = false;
            await authorityGate;
            return route.continue().catch(() => undefined);
          }
          const response = await route.fetch();
          if (!response.ok()) return route.fulfill({ response });
          const payload = await response.json();
          const message = payload.data.messages.find(
            (item: { id: string }) => item.id === sourceId,
          );
          expect(message).toBeTruthy();
          message.facilitatorRequestStatus = "pending";
          message.facilitatorRequestRecoverable = true;
          message.facilitatorRequestCheckAvailable = true;
          return route.fulfill({ response, json: payload });
        },
      );
      await openDetailsPath(page, "Room settings");
      const refresh = page.waitForResponse(
        (response) =>
          response.request().method() === "GET" &&
          new URL(response.url()).pathname === `/api/rooms/${roomId}`,
      );
      await page.getByRole("button", { name: "Refresh messages" }).click();
      expect((await refresh).status()).toBe(200);
      await page.getByRole("button", { name: "Close Room tools" }).click();
      await page.route(
        `**/api/cases/${caseId}/interventions`,
        async (route) => {
          if (route.request().method() === "POST") generationPosts += 1;
          return route.continue();
        },
      );
      await page.route(
        `**/api/cases/${caseId}/interventions/reconcile`,
        async (route) => {
          expect(
            route.request().headers()["x-emorapy-expected-principal"],
          ).toBe(actorId);
          checkHeld = true;
          await checkGate;
          return route.continue().catch(() => undefined);
        },
      );
      await page.getByRole("button", { name: "Check AI response" }).click();
      await expect.poll(() => checkHeld).toBe(true);
      const human = "A newer saved fictional human message.";
      await page.getByLabel("Message the room").fill(human);
      const sent = page.waitForResponse(
        (response) =>
          response.request().method() === "POST" &&
          new URL(response.url()).pathname === `/api/rooms/${roomId}/messages`,
      );
      await page.getByRole("button", { name: "Send message" }).click();
      expect((await sent).status()).toBe(200);
      await expect(
        page
          .locator("article[data-message-id]")
          .getByText(human, { exact: true }),
      ).toBeVisible();
      await page
        .getByLabel("Message the room")
        .fill("Fictional private draft.");
      if (scenario === "session_revoked") {
        expect((await maya.request.delete("/api/session")).status()).toBe(200);
      } else {
        await partner.goto(`/rooms/${roomId}`);
        await openDetailsPath(
          partner,
          "Room settings",
          "Pause, close, or unlink",
          "Close this shared case",
        );
        await partner
          .getByRole("button", { name: "Close shared case" })
          .click();
        await partner
          .getByRole("button", { name: "Close for both of us" })
          .click();
        const reload = partner.getByRole("link", {
          name: "Reload room",
          exact: true,
        });
        await expect(
          partner.getByText("Read-only history").or(reload).first(),
        ).toBeVisible();
        if (await reload.isVisible()) await partner.reload();
        await expect(partner.getByText("Read-only history")).toBeVisible();
      }
      const denied = page.waitForResponse(
        (response) =>
          response.request().method() === "POST" &&
          new URL(response.url()).pathname ===
            `/api/cases/${caseId}/interventions/reconcile`,
      );
      holdAuthority = true;
      releaseCheck();
      expect((await denied).status()).toBe(
        scenario === "session_revoked" ? 401 : 410,
      );
      await expect(
        page.getByLabel("Room messages", { exact: true }),
      ).toHaveCount(0);
      await expect(page.getByLabel("Message the room")).toHaveCount(0);
      await expect(page.getByText("Fictional private draft.")).toHaveCount(0);
      expect(generationPosts).toBe(0);
    } finally {
      releaseCheck();
      releaseAuthority();
      await Promise.all([maya.close(), daniel.close()]);
    }
  });
}
