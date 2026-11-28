import { expect, test } from "@playwright/test";
import type { RoomReadModel } from "@/shared/contracts/room";
import {
  createActiveRoom,
  enableMention,
  startSession,
} from "./support/active-room";
import { openDetailsPath } from "./support/details-card";

for (const mode of ["real-401", "controlled-404"] as const) {
  test(`[ACTIVE-067/082] fake status check ${mode} applies correct sidebar scope`, async ({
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
    const identity = `check_sidebar_${mode.replaceAll("-", "_")}_${Date.now()}`;
    const maya = await browser.newContext({ baseURL });
    const daniel = await browser.newContext({ baseURL });
    const page = await maya.newPage();
    try {
      await Promise.all([
        startSession(page, "Maya"),
        startSession(await daniel.newPage(), "Daniel"),
      ]);
      const { caseId } = await createActiveRoom(maya, daniel, identity);
      const roomId = await enableMention(maya, daniel, caseId, identity);
      const actorId = (await (await maya.request.get("/api/me")).json()).data
        .id as string;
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
          text: "@Emorapy, consider this fictional point.",
          clientMessageId: sourceId,
          expectedRoomVersion: before.roomVersion,
          facilitatorRequested: true,
          requestKind: "direct_conversation",
          replyTo: null,
        },
      });
      expect(source.status()).toBe(200);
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
      await page.goto(`/rooms/${roomId}`);
      await page.route(
        (url) =>
          url.pathname === `/api/rooms/${roomId}` &&
          !url.searchParams.has("cursor"),
        async (route) => {
          if (route.request().method() !== "GET") return route.continue();
          const response = await route.fetch();
          expect(response.status()).toBe(200);
          const payload = await response.json();
          const message = payload.data.messages.find(
            (item: { id: string }) => item.id === sourceId,
          );
          expect(message).toBeTruthy();
          // Controlled projection selects the check UI, not a claim or model execution.
          message.facilitatorRequestStatus = "pending";
          message.facilitatorRequestRecoverable = true;
          message.facilitatorRequestCheckAvailable = true;
          await route.fulfill({ response, json: payload });
        },
      );
      await openDetailsPath(page, "Room settings");
      const refresh = page.waitForResponse(
        (candidate) =>
          candidate.request().method() === "GET" &&
          new URL(candidate.url()).pathname === `/api/rooms/${roomId}`,
      );
      await page.getByRole("button", { name: "Refresh messages" }).click();
      expect((await refresh).status()).toBe(200);
      await page.getByRole("button", { name: "Close Room tools" }).click();
      const check = page.getByRole("button", { name: "Check AI response" });
      await expect(check).toBeVisible();
      const composer = page.getByLabel("Message the room");
      const draft = "FICTIONAL_STATUS_CHECK_SIDEBAR_DRAFT";
      await composer.fill(draft);
      const storageKey = `emorapy:room-draft:v1:${actorId}:${roomId}`;
      const storedDraft = () =>
        page.evaluate(
          (key) => JSON.parse(sessionStorage.getItem(key) ?? "null")?.text,
          storageKey,
        );
      await expect.poll(storedDraft).toBe(draft);
      const metadata = page
        .getByRole("navigation", { name: "Conversation history" })
        .locator("[data-thread-id]")
        .first();
      await expect(metadata).toBeVisible();
      let generationPosts = 0;
      page.on("request", (request) => {
        if (
          request.method() === "POST" &&
          new URL(request.url()).pathname ===
            `/api/cases/${caseId}/interventions`
        )
          generationPosts++;
      });
      if (mode === "real-401") {
        await maya.clearCookies();
      } else {
        await page.route(
          `**/api/cases/${caseId}/interventions/reconcile`,
          (route) =>
            route.fulfill({
              status: 404,
              json: { error: { code: "not_found" } },
            }),
          { times: 1 },
        );
      }
      const response = page.waitForResponse(
        (candidate) =>
          candidate.request().method() === "POST" &&
          new URL(candidate.url()).pathname ===
            `/api/cases/${caseId}/interventions/reconcile`,
      );
      await check.click();
      const denied = await response;
      expect(denied.request().headers()["x-emorapy-expected-principal"]).toBe(
        actorId,
      );
      expect(denied.status()).toBe(mode === "real-401" ? 401 : 404);
      await expect(
        page.getByRole("heading", { name: "Reload this room to continue." }),
      ).toBeVisible();
      await expect.poll(storedDraft).toBe(draft);
      expect(generationPosts).toBe(0);
      if (mode === "real-401") {
        await expect.soft(metadata).toBeHidden({ timeout: 2_000 });
      } else {
        await expect(metadata).toBeVisible();
      }
    } finally {
      await Promise.all([maya.close(), daniel.close()]);
    }
  });
}
