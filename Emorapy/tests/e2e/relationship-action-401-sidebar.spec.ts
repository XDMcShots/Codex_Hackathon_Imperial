import { expect } from "@playwright/test";
import type { RoomReadModel } from "@/shared/contracts/room";
import { createActiveRoom, startSession } from "./support/active-room";
import { openDetailsPath } from "./support/details-card";
import { test } from "./support/isolated-fictional-app";

for (const mode of ["session-401", "action-403", "action-500"] as const) {
  test(`[ACTIVE-082 diagnostic] Relationship pause ${mode} and sibling sidebar`, async ({
    browser,
    isolatedFixture: { origin: baseURL },
  }) => {
    test.setTimeout(60_000);
    const identity = `relationship_pause_sidebar_${mode.replace("-", "_")}_${Date.now()}`;
    const maya = await browser.newContext({
      baseURL,
      viewport: { width: 390, height: 844 },
    });
    const daniel = await browser.newContext({ baseURL });
    const page = await maya.newPage();
    try {
      await Promise.all([
        startSession(page, "Maya"),
        startSession(await daniel.newPage(), "Daniel"),
      ]);
      const { caseId } = await createActiveRoom(maya, daniel, identity);
      const room = (
        await (await maya.request.get(`/api/cases/${caseId}/room`)).json()
      ).data as RoomReadModel;
      const actor = (await (await maya.request.get("/api/me")).json()).data
        .id as string;
      const storageKey = `emorapy:room-draft:v1:${actor}:${room.roomId}`;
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
      await page.goto(`/rooms/${room.roomId}`);
      const draft = "FICTIONAL_ROOM_MESSAGE_NOT_SENT";
      const composer = page.getByLabel("Message the room");
      await expect(composer).toBeEnabled();
      await composer.fill(draft);
      const storedDraft = () =>
        page.evaluate((key) => {
          const value = sessionStorage.getItem(key);
          return value ? JSON.parse(value).text : null;
        }, storageKey);
      await expect.poll(storedDraft).toBe(draft);
      await page.getByRole("button", { name: "Show chats" }).click();
      const metadata = page
        .getByRole("navigation", { name: "Conversation history" })
        .locator("[data-thread-id]")
        .first();
      await expect(metadata).toBeVisible();
      await page.getByRole("button", { name: "Hide chats" }).click();
      await openDetailsPath(
        page,
        "Room settings",
        "Relationship controls",
        "Connection",
      );
      let roomGets = 0;
      let meGets = 0;
      let pausePosts = 0;
      page.on("request", (request) => {
        const path = new URL(request.url()).pathname;
        if (request.method() === "GET" && path === `/api/rooms/${room.roomId}`)
          roomGets++;
        if (request.method() === "GET" && path === "/api/me") meGets++;
        if (
          request.method() === "POST" &&
          path === `/api/relationships/${room.relationshipId}/pause`
        )
          pausePosts++;
      });
      if (mode === "session-401") await maya.clearCookies();
      else
        await page.route(
          `**/api/relationships/${room.relationshipId}/pause`,
          (route) =>
            route.fulfill({
              status: mode === "action-403" ? 403 : 500,
              json: {
                error: {
                  code:
                    mode === "action-403" ? "forbidden" : "internal_failure",
                  message: "Fictional local action error.",
                },
              },
            }),
          { times: 1 },
        );
      const response = page.waitForResponse(
        (r) =>
          r.request().method() === "POST" &&
          new URL(r.url()).pathname ===
            `/api/relationships/${room.relationshipId}/pause`,
      );
      await page.getByRole("button", { name: "Pause shared activity" }).click();
      const status = (await response).status();
      expect(status).toBe(
        mode === "session-401" ? 401 : mode === "action-403" ? 403 : 500,
      );
      if (mode === "session-401")
        await expect(
          page.getByRole("heading", { name: "Reload this room to continue." }),
        ).toBeVisible();
      else
        await expect(
          page.getByText("Fictional local action error."),
        ).toBeVisible();
      await page.keyboard.press("Escape");
      await expect.poll(storedDraft).toBe(draft);
      const showChats = page.getByRole("button", { name: "Show chats" });
      if (await showChats.count()) await showChats.click();
      const visible = await metadata.isVisible();
      console.log(
        JSON.stringify({
          mode,
          status,
          sidebarMetadataVisible: visible,
          humanDraftPreserved: (await storedDraft()) === draft,
          roomGets,
          meGets,
          pausePosts,
        }),
      );
      expect(roomGets).toBe(0);
      expect(meGets).toBe(0);
      expect(pausePosts).toBe(1);
      if (mode === "session-401") {
        await expect.soft(metadata).toBeHidden({ timeout: 2_000 });
        await expect.soft(composer).toBeHidden({ timeout: 2_000 });
      } else {
        await expect(metadata).toBeVisible();
        await expect(
          page.getByRole("heading", { name: "Sign in to continue" }),
        ).toHaveCount(0);
      }
    } finally {
      await Promise.all([maya.close(), daniel.close()]);
    }
  });
}
