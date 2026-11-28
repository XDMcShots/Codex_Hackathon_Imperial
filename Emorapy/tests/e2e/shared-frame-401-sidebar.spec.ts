import { expect, test } from "@playwright/test";
import type { RoomReadModel } from "@/shared/contracts/room";
import {
  createActiveRoom,
  enableMention,
  startSession,
} from "./support/active-room";
import { openDetailsPath } from "./support/details-card";

for (const mode of ["session-401", "action-403"] as const) {
  test(`[ACTIVE-082 diagnostic] Shared Frame generation ${mode} and sibling sidebar`, async ({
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
    const identity = `frame_sidebar_${mode.replace("-", "_")}_${Date.now()}`;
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
      const roomId = await enableMention(maya, daniel, caseId, identity);
      const room = (
        await (await maya.request.get(`/api/rooms/${roomId}`)).json()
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
      let framePosts = 0;
      let interventionPosts = 0;
      page.on("request", (request) => {
        if (request.method() !== "POST") return;
        const path = new URL(request.url()).pathname;
        if (path === `/api/cases/${caseId}/frames/runs`) framePosts += 1;
        if (path.startsWith(`/api/cases/${caseId}/interventions`))
          interventionPosts += 1;
      });
      await openDetailsPath(
        page,
        "Context & AI settings",
        "Emorapy in this Room",
        "What a shared summary uses",
      );
      if (mode === "session-401") await maya.clearCookies();
      else
        await page.route(
          `**/api/cases/${caseId}/frames/runs`,
          (route) =>
            route.fulfill({
              status: 403,
              json: {
                error: {
                  code: "forbidden",
                  message: "Fictional frame action denied.",
                },
              },
            }),
          { times: 1 },
        );
      const response = page.waitForResponse(
        (r) =>
          r.request().method() === "POST" &&
          new URL(r.url()).pathname === `/api/cases/${caseId}/frames/runs`,
      );
      await page
        .getByRole("button", { name: "Prepare a shared summary" })
        .click();
      const status = (await response).status();
      expect(status).toBe(mode === "session-401" ? 401 : 403);
      if (mode === "session-401")
        await expect(
          page.getByRole("heading", {
            name: /reload this room to continue|sign in to continue/i,
          }),
        ).toBeVisible();
      else {
        await expect(
          page.getByText(
            "The shared summary could not be confirmed. It may have been added or may still be processing.",
          ),
        ).toBeVisible();
        await page.keyboard.press("Escape");
      }
      await expect.poll(storedDraft).toBe(draft);
      expect(framePosts).toBe(1);
      expect(interventionPosts).toBe(0);
      const showChats = page.getByRole("button", { name: "Show chats" });
      if (await showChats.count()) await showChats.click();
      const visible = await metadata.isVisible();
      console.log(
        JSON.stringify({
          mode,
          status,
          sidebarMetadataVisible: visible,
          humanDraftPreserved: (await storedDraft()) === draft,
        }),
      );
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
