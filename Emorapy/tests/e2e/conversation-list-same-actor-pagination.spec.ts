import { expect, test } from "@playwright/test";

import type { RoomReadModel } from "@/shared/contracts/room";
import type { PrivateThreadListReadModel } from "@/shared/contracts/private-conversation";

import { createActiveRoom, startSession } from "./support/active-room";

test("[ACTIVE-082] same-owner Room sidebar loads older conversations and retains draft", async ({
  baseURL,
  browser,
}) => {
  test.setTimeout(90_000);
  if (
    !baseURL ||
    process.env.APP_ENV !== "test" ||
    process.env.MODEL_PROVIDER !== "fake"
  ) {
    throw new Error("An isolated fictional fake environment is required.");
  }
  const identity = `list_same_actor_${Date.now()}`;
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
    const firstPageResponse = await maya.request.get(
      "/api/private/threads?status=all",
    );
    expect(firstPageResponse.status()).toBe(200);
    const firstPage = (await firstPageResponse.json())
      .data as PrivateThreadListReadModel;
    expect(firstPage.olderCursor).toBeTruthy();
    const olderPageResponse = await maya.request.get(
      `/api/private/threads?status=all&cursor=${encodeURIComponent(firstPage.olderCursor!)}`,
    );
    expect(olderPageResponse.status()).toBe(200);
    const olderPage = (await olderPageResponse.json())
      .data as PrivateThreadListReadModel;
    const olderThread = olderPage.threads.find(
      (candidate) => candidate.status === "archived",
    );
    if (!olderThread) throw new Error("Expected an older fictional thread.");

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
    const composer = page.getByLabel("Message the room");
    const draft = "FICTIONAL_DRAFT_SURVIVES_SAME_OWNER_PAGINATION";
    await expect(composer).toBeEnabled();
    await composer.fill(draft);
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
    await navigation
      .getByRole("combobox", { name: "Filter conversations" })
      .selectOption("archived");
    const rows = navigation.locator("[data-thread-id]");
    const initialCount = await rows.count();
    expect(initialCount).toBeGreaterThan(0);
    const olderRow = navigation.locator(`[data-thread-id="${olderThread.id}"]`);
    await expect(olderRow).toHaveCount(0);
    const response = page.waitForResponse(
      (candidate) =>
        candidate.request().method() === "GET" &&
        new URL(candidate.url()).pathname === "/api/private/threads",
    );
    await page
      .getByRole("button", { name: "Load older conversations" })
      .click();
    expect((await response).status()).toBe(200);
    await expect(olderRow).toBeVisible();
    await expect.poll(() => rows.count()).toBeGreaterThan(initialCount);
    await expect(
      page.getByRole("heading", { name: "Reload this room to continue." }),
    ).toHaveCount(0);
    await expect(composer).toHaveValue(draft);
    await expect(composer).toBeEnabled();
    await expect.poll(storedDraft).toBe(draft);
  } finally {
    await Promise.all([maya.close(), daniel.close()]);
  }
});
