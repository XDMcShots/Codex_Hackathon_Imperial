import { expect, test } from "@playwright/test";
import type { RoomReadModel } from "@/shared/contracts/room";
import { createActiveRoom, startSession } from "./support/active-room";

test("[ACTIVE-082 diagnostic] pending freshness and list 401 must expose neutral revalidation", async ({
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
  const identity = `sidebar_guard_race_${Date.now()}`;
  const maya = await browser.newContext({
    baseURL,
    viewport: { width: 390, height: 844 },
  });
  const daniel = await browser.newContext({ baseURL });
  const page = await maya.newPage();
  let releaseList = () => {};
  let releaseFreshness = () => {};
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
    let listStatus = 0;
    let freshnessStatus = 0;
    const listGate = new Promise<void>((resolve) => {
      releaseList = resolve;
    });
    const freshnessGate = new Promise<void>((resolve) => {
      releaseFreshness = resolve;
    });
    await page.route(
      "**/api/private/threads?*",
      async (route) => {
        const response = await route.fetch();
        listStatus = response.status();
        await listGate;
        await route.fulfill({ response });
      },
      { times: 1 },
    );
    await page.route("**/api/me", async (route) => {
      const response = await route.fetch();
      freshnessStatus = response.status();
      await freshnessGate;
      await route.fulfill({ response });
    });
    await maya.clearCookies();
    await older.click();
    await expect.poll(() => listStatus).toBe(401);
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect.poll(() => freshnessStatus).toBe(401);
    await expect(page.locator("html")).toHaveAttribute(
      "data-authenticated-page-stale",
      "true",
    );
    releaseList();
    const neutral = page.getByRole("heading", {
      name: "Reload this room to continue.",
      includeHidden: true,
    });
    await expect(neutral).toHaveCount(1);
    await expect(neutral).toBeVisible();
    await expect(page.getByRole("link", { name: "Reload room" })).toBeVisible();
    await expect(
      page.getByRole("link", { name: "Reload room" }),
    ).toHaveAttribute("href", `/rooms/${room.roomId}`);
    await page.getByRole("link", { name: "Reload room" }).focus();
    await expect(page.getByRole("link", { name: "Reload room" })).toBeFocused();
    await expect(page.getByLabel("Message the room")).toHaveCount(0);
    await expect(
      page.getByRole("navigation", { name: "Conversation history" }),
    ).toHaveCount(0);
    await expect.poll(storedDraft).toBe(draft);
    const deliveredFreshness = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === "/api/me" &&
        response.status() === 401,
    );
    releaseFreshness();
    expect((await deliveredFreshness).status()).toBe(401);
    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
    console.log(
      JSON.stringify({
        listStatus,
        freshnessStatus,
        neutralCount: await neutral.count(),
        neutralVisible: await neutral.isVisible(),
        stale: await page
          .locator("html")
          .getAttribute("data-authenticated-page-stale"),
        storedDraft: await storedDraft(),
      }),
    );
    await expect.soft(neutral).toBeVisible({ timeout: 2_000 });
    await expect.poll(storedDraft).toBe(draft);
  } finally {
    releaseList();
    releaseFreshness();
    await Promise.all([maya.close(), daniel.close()]);
  }
});
