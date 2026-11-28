import { expect, test } from "@playwright/test";
import type { RoomReadModel } from "@/shared/contracts/room";
import { createActiveRoom, startSession } from "./support/active-room";

for (const mode of ["session-401", "lifecycle-423"] as const) {
  test(`[ACTIVE-082] Room message ${mode} and sibling sidebar`, async ({
    browser,
    baseURL,
  }) => {
    test.setTimeout(60_000);
    if (
      !baseURL ||
      process.env.APP_ENV !== "test" ||
      process.env.MODEL_PROVIDER !== "fake"
    )
      throw new Error("isolated fake required");
    const identity = `room_message_sidebar_${mode.replace("-", "_")}_${Date.now()}`;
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
      if (mode === "session-401") await maya.clearCookies();
      else
        await page.route(
          `**/api/rooms/${room.roomId}/messages`,
          (route) =>
            route.fulfill({
              status: 423,
              json: { error: { code: "relationship_paused" } },
            }),
          { times: 1 },
        );
      const response = page.waitForResponse(
        (r) =>
          r.request().method() === "POST" &&
          new URL(r.url()).pathname === `/api/rooms/${room.roomId}/messages`,
      );
      await page.getByRole("button", { name: "Send message" }).click();
      const status = (await response).status();
      expect(status).toBe(mode === "session-401" ? 401 : 423);
      await expect(
        page.getByRole("heading", {
          name: "Reload this room to continue.",
        }),
      ).toBeVisible();
      await expect(
        page.getByRole("link", { name: "Reload room" }),
      ).toHaveAttribute("href", `/rooms/${room.roomId}`);
      await expect.poll(storedDraft).toBe(draft);
      if (mode === "session-401")
        await expect(metadata).toBeHidden({ timeout: 2_000 });
      else {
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
