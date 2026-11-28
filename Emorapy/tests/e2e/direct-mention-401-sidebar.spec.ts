import { expect, test } from "@playwright/test";
import type { RoomReadModel } from "@/shared/contracts/room";
import {
  createActiveRoom,
  enableMention,
  startSession,
} from "./support/active-room";

for (const mode of ["session-401", "action-403"] as const) {
  test(`[ACTIVE-082 diagnostic] Direct Mention ${mode} and sibling sidebar`, async ({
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
    const identity = `mention_sidebar_${mode.replace("-", "_")}_${Date.now()}`;
    const maya = await browser.newContext({
      baseURL,
      viewport: { width: 390, height: 844 },
    });
    const daniel = await browser.newContext({ baseURL });
    const page = await maya.newPage();
    let releaseMessage = () => {};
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
      const draft = "FICTIONAL_LATER_HUMAN_DRAFT";
      const composer = page.getByLabel("Message the room");
      await expect(composer).toBeEnabled();
      await page.getByRole("button", { name: "Show chats" }).click();
      const metadata = page
        .getByRole("navigation", { name: "Conversation history" })
        .locator("[data-thread-id]")
        .first();
      await expect(metadata).toBeVisible();
      await page.getByRole("button", { name: "Hide chats" }).click();
      await page.getByRole("button", { name: "@ Emorapy" }).click();
      await composer.fill(
        "@Emorapy please reflect on a fictional disagreement.",
      );
      let savedStatus = 0;
      let aiPosts = 0;
      let session401RequestHadCookieHeader: boolean | null = null;
      let session401RequestMethod: string | null = null;
      let session401HandlerStatus: number | null = null;
      const gate = new Promise<void>((resolve) => {
        releaseMessage = resolve;
      });
      await page.route(
        `**/api/rooms/${room.roomId}/messages`,
        async (route) => {
          const response = await route.fetch();
          savedStatus = response.status();
          await gate;
          await route.fulfill({ response });
        },
        { times: 1 },
      );
      if (mode === "action-403")
        await page.route(
          `**/api/cases/${caseId}/interventions`,
          (route) =>
            route.fulfill({
              status: 403,
              json: {
                error: {
                  code: "forbidden",
                  message: "Fictional action denied.",
                },
              },
            }),
          { times: 1 },
        );
      else
        await page.route(
          `**/api/cases/${caseId}/interventions`,
          async (route) => {
            session401RequestHadCookieHeader =
              (await route.request().headerValue("cookie")) !== null;
            session401RequestMethod = route.request().method();
            const response = await route.fetch({
              maxRedirects: 0,
              timeout: 5_000,
            });
            session401HandlerStatus = response.status();
            await route.fulfill({ response });
          },
          { times: 1 },
        );
      page.on("request", (request) => {
        if (
          request.method() === "POST" &&
          new URL(request.url()).pathname ===
            `/api/cases/${caseId}/interventions`
        )
          aiPosts++;
      });
      await page.getByRole("button", { name: "Send message" }).click();
      await expect.poll(() => savedStatus).toBe(200);
      await composer.fill(draft);
      const storedDraft = () =>
        page.evaluate((key) => {
          const value = sessionStorage.getItem(key);
          return value ? JSON.parse(value).text : null;
        }, storageKey);
      await expect.poll(storedDraft).toBe(draft);
      if (mode === "session-401") await maya.clearCookies();
      const response = page.waitForResponse(
        (r) =>
          r.request().method() === "POST" &&
          new URL(r.url()).pathname === `/api/cases/${caseId}/interventions`,
        { timeout: 10_000 },
      );
      releaseMessage();
      const status = (await response).status();
      if (mode === "session-401") {
        expect(session401RequestHadCookieHeader).toBe(false);
        expect(session401RequestMethod).toBe("POST");
        expect(session401HandlerStatus).toBe(401);
      }
      expect(status).toBe(mode === "session-401" ? 401 : 403);
      await expect(
        page.getByRole("heading", {
          name: /reload this room to continue|sign in to continue/i,
        }),
      ).toBeVisible();
      await expect(composer).toHaveCount(0);
      // Denial bodies are untrusted; an action denial requires Room readback.
      await expect(page.getByText("Fictional action denied.")).toHaveCount(0);
      await expect.poll(storedDraft).toBe(draft);
      const showChats = page.getByRole("button", { name: "Show chats" });
      if (await showChats.count()) await showChats.click();
      const visible = await metadata.isVisible();
      console.log(
        JSON.stringify({
          mode,
          status,
          savedStatus,
          aiPosts,
          sidebarMetadataVisible: visible,
          humanDraftPreserved: (await storedDraft()) === draft,
        }),
      );
      expect(aiPosts).toBe(1);
      if (mode === "session-401")
        await expect(metadata).toBeHidden({ timeout: 2000 });
      else {
        await expect(metadata).toBeVisible();
        await expect(
          page.getByRole("heading", { name: "Sign in to continue" }),
        ).toHaveCount(0);
      }
    } finally {
      releaseMessage();
      await Promise.all([maya.close(), daniel.close()]);
    }
  });
}
