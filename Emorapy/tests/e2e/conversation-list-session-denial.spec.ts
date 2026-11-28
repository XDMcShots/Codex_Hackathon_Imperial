import { expect, test } from "@playwright/test";
import type { RoomReadModel } from "@/shared/contracts/room";
import { createActiveRoom, startSession } from "./support/active-room";

test("[ACTIVE-063/068] Room sidebar list 401 hides previously mounted owner information", async ({
  baseURL,
  browser,
}) => {
  test.setTimeout(90_000);
  if (
    !baseURL ||
    process.env.APP_ENV !== "test" ||
    process.env.MODEL_PROVIDER !== "fake"
  )
    throw new Error("isolated fake required");
  const identity = `sidebar_401_${Date.now()}`;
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
    const roomResponse = await maya.request.get(`/api/cases/${caseId}/room`);
    expect(roomResponse.status()).toBe(200);
    const room = (await roomResponse.json()).data as RoomReadModel;
    const principalResponse = await maya.request.get("/api/me");
    expect(principalResponse.status()).toBe(200);
    const actorId = (await principalResponse.json()).data.id as string;
    const storageKey = `emorapy:room-draft:v1:${actorId}:${room.roomId}`;
    const existing = await maya.request.post("/api/private/threads", {
      headers: { "Idempotency-Key": `${identity}_existing` },
    });
    expect(existing.status()).toBe(200);
    let thread = (await existing.json()).data as {
      id: string;
      version: number;
    };
    for (let index = 0; index < 21; index++) {
      const next = await maya.request.post("/api/private/threads", {
        headers: { "Idempotency-Key": `${identity}_thread_${index}` },
        data: {
          command: "new_conversation",
          expectedActiveThreadId: thread.id,
          expectedActiveThreadVersion: thread.version,
        },
      });
      expect(next.status()).toBe(200);
      thread = (await next.json()).data as { id: string; version: number };
    }
    const listing = await maya.request.get("/api/private/threads?status=all");
    expect(listing.status()).toBe(200);
    const cursor = (await listing.json()).data.olderCursor as string | null;
    expect(cursor).toBeTruthy();
    const otherActor = await daniel.request.get(
      `/api/private/threads?status=all&cursor=${encodeURIComponent(cursor!)}`,
    );
    expect(otherActor.status()).toBe(403);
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
      Object.defineProperty(window, "EventSource", { value: OpenEventSource });
    });
    await page.goto(`/rooms/${room.roomId}`);
    const chat = page.getByLabel("Message the room");
    const draft = "FICTIONAL_SIDEBAR_SESSION_HUMAN_DRAFT";
    await expect(chat).toBeEnabled();
    await chat.fill(draft);
    const storedDraft = () =>
      page.evaluate((key) => {
        const value = sessionStorage.getItem(key);
        return value ? JSON.parse(value).text : null;
      }, storageKey);
    await expect.poll(storedDraft).toBe(draft);
    await page.getByRole("button", { name: "Show chats" }).click();
    const navigation = page.getByRole("navigation", {
      name: "Conversation history",
    });
    const oldMetadata = navigation.locator("[data-thread-id]").first();
    await expect(oldMetadata).toBeVisible();
    const oldThreadId = await oldMetadata.getAttribute("data-thread-id");
    expect(oldThreadId).toBeTruthy();
    const older = page.getByRole("button", {
      name: "Load older conversations",
    });
    await expect(older).toBeVisible();
    let posts = 0;
    page.on("request", (request) => {
      if (request.method() === "POST") posts++;
    });
    const urlPattern = "**/api/private/threads?*";
    for (const status of [500, 403] as const) {
      await page.route(
        urlPattern,
        (route) =>
          route.fulfill({
            status,
            json: {
              error: {
                code: status === 403 ? "forbidden" : "internal_failure",
                message: "Fictional control",
              },
            },
          }),
        { times: 1 },
      );
      const response = page.waitForResponse(
        (response) =>
          response.request().method() === "GET" &&
          new URL(response.url()).pathname === "/api/private/threads",
      );
      await older.click();
      expect((await response).status()).toBe(status);
      await expect(
        page.getByRole("alert").filter({
          hasText: "Older private conversations could not be loaded",
        }),
      ).toBeVisible();
      await expect(oldMetadata).toBeVisible();
      await expect(chat).toHaveValue(draft);
    }
    // This is an actual local session loss, with no synthetic denial and no page navigation.
    await maya.clearCookies();
    const response = page.waitForResponse(
      (response) =>
        response.request().method() === "GET" &&
        new URL(response.url()).pathname === "/api/private/threads",
    );
    await older.click();
    const denied = await response;
    expect(denied.status()).toBe(401);
    await expect
      .soft(
        page.getByRole("heading", { name: "Reload this room to continue." }),
      )
      .toBeVisible({ timeout: 2_000 });
    await expect
      .soft(page.getByRole("link", { name: "Reload room" }))
      .toBeVisible({ timeout: 2_000 });
    await expect
      .soft(page.getByRole("link", { name: "Reload room" }))
      .toHaveAttribute("href", `/rooms/${room.roomId}`);
    await expect
      .soft(page.getByText(/unsaved room tool drafts may be lost/i))
      .toBeVisible({ timeout: 2_000 });
    await expect.soft(oldMetadata).toBeHidden({ timeout: 2_000 });
    await expect.soft(chat).toBeHidden({ timeout: 2_000 });
    await expect.poll(storedDraft).toBe(draft);
    expect(posts).toBe(0);
  } finally {
    await Promise.all([maya.close(), daniel.close()]);
  }
});
