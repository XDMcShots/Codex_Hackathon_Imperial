import { expect, test } from "@playwright/test";

import type { RoomReadModel } from "@/shared/contracts/room";

import {
  createActiveRoom,
  enableMention,
  startSession,
} from "./support/active-room";
import { openDetailsPath } from "./support/details-card";

test("[EMO-ACTIVE-067] a stale Shared Frame readback cannot replace a newer human message", async ({
  baseURL,
  browser,
}) => {
  test.setTimeout(120_000);
  if (!baseURL) throw new Error("Playwright base URL is required.");
  const identity = `frame_stale_readback_${Date.now()}`;
  const maya = await browser.newContext({
    baseURL,
    viewport: { width: 390, height: 844 },
  });
  const daniel = await browser.newContext({ baseURL });
  const page = await maya.newPage();
  const other = await daniel.newPage();
  let releaseRead = () => {};
  try {
    await Promise.all([
      startSession(page, "Maya"),
      startSession(other, "Daniel"),
    ]);
    const { caseId } = await createActiveRoom(maya, daniel, identity);
    const roomId = await enableMention(maya, daniel, caseId, identity);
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
            (
              window as unknown as { testRoomStreamReady: boolean }
            ).testRoomStreamReady = true;
          });
        }
        close() {
          this.readyState = 2;
        }
      }
      Object.defineProperty(window, "EventSource", { value: HeldEventSource });
      const originalJson = Response.prototype.json;
      Response.prototype.json = async function () {
        const body = await originalJson.call(this);
        const state = window as unknown as {
          watchedRoomVersion?: number;
          watchedRoomRead?: boolean;
        };
        if (body?.data?.roomVersion === state.watchedRoomVersion) {
          state.watchedRoomRead = true;
        }
        return body;
      };
    });
    await page.goto(`/rooms/${roomId}`);
    await expect
      .poll(() =>
        page.evaluate(() =>
          Boolean(
            (window as unknown as { testRoomStreamReady?: boolean })
              .testRoomStreamReady,
          ),
        ),
      )
      .toBe(true);
    const composer = page.getByLabel("Message the room");
    await expect(composer).toBeVisible();

    let framePosts = 0;
    let frameSaved = false;
    let frameHeadCaptured = false;
    let staleRoom: RoomReadModel | null = null;
    const gate = new Promise<void>((resolve) => {
      releaseRead = resolve;
    });
    await page.route(`**/api/cases/${caseId}/frames/runs`, async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      framePosts += 1;
      const response = await route.fetch();
      expect(response.status()).toBe(200);
      frameSaved = true;
      await route.fulfill({ response });
    });
    await page.route(
      (url) =>
        url.pathname === `/api/rooms/${roomId}` &&
        !url.searchParams.has("cursor"),
      async (route) => {
        if (!frameSaved || frameHeadCaptured) return route.continue();
        const response = await route.fetch();
        expect(response.status()).toBe(200);
        const payload = await response.json();
        staleRoom = payload.data as RoomReadModel;
        frameHeadCaptured = true;
        await gate;
        await route.fulfill({ response, json: payload });
      },
    );
    await openDetailsPath(
      page,
      "Context & AI settings",
      "Emorapy in this Room",
      "What a shared summary uses",
    );
    await page
      .getByRole("button", { name: "Prepare a shared summary" })
      .click();
    await expect.poll(() => frameHeadCaptured).toBe(true);
    expect(framePosts).toBe(1);
    const stale = staleRoom!;

    // Bring this same component to the committed Frame version while its first
    // read remains held, then save a later human message.
    await openDetailsPath(page, "Room settings");
    const refreshed = page.waitForResponse((response) => {
      const url = new URL(response.url());
      return (
        response.request().method() === "GET" &&
        url.pathname === `/api/rooms/${roomId}` &&
        !url.searchParams.has("cursor")
      );
    });
    await page.getByRole("button", { name: "Refresh messages" }).click();
    expect((await refreshed).status()).toBe(200);
    await expect(
      page.getByText("Current saved messages loaded."),
    ).toBeVisible();
    await page.getByRole("button", { name: "Close Room tools" }).click();
    await expect(page.getByRole("dialog", { name: "Room tools" })).toHaveCount(
      0,
    );
    const continuation = "Fictional human message after the shared summary.";
    await composer.fill(continuation);
    await expect(composer).toHaveValue(continuation);
    await expect(
      page.getByRole("button", { name: "Send message" }),
    ).toBeEnabled();
    const written = page.waitForResponse((response) => {
      const url = new URL(response.url());
      return (
        response.request().method() === "POST" &&
        url.pathname === `/api/rooms/${roomId}/messages`
      );
    });
    await page.getByRole("button", { name: "Send message" }).click();
    expect((await written).status()).toBe(200);
    await expect(
      page.getByLabel("Room messages").getByText(continuation, { exact: true }),
    ).toBeVisible();
    const currentResponse = await maya.request.get(`/api/rooms/${roomId}`);
    expect(currentResponse.status()).toBe(200);
    const current = (await currentResponse.json()).data as RoomReadModel;
    expect(current.roomVersion).toBeGreaterThan(stale.roomVersion);
    expect(
      stale.messages.some((message) => message.text === continuation),
    ).toBe(false);
    expect(
      current.messages.some((message) => message.text === continuation),
    ).toBe(true);

    await page.evaluate((version) => {
      const state = window as unknown as {
        watchedRoomVersion: number;
        watchedRoomRead: boolean;
      };
      state.watchedRoomVersion = version;
      state.watchedRoomRead = false;
    }, stale.roomVersion);
    releaseRead();
    await expect
      .poll(() =>
        page.evaluate(() =>
          Boolean(
            (window as unknown as { watchedRoomRead?: boolean })
              .watchedRoomRead,
          ),
        ),
      )
      .toBe(true);
    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
    await expect(
      page.getByLabel("Room messages").getByText(continuation, { exact: true }),
    ).toBeVisible();
    expect(framePosts).toBe(1);
  } finally {
    releaseRead();
    await Promise.all([maya.close(), daniel.close()]);
  }
});
