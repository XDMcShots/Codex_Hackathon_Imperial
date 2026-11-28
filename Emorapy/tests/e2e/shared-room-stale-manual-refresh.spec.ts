import { expect, test } from "@playwright/test";

import type { RoomReadModel } from "@/shared/contracts/room";

import { createActiveRoom, startSession } from "./support/active-room";
import { openDetailsPath } from "./support/details-card";

test("[EMO-ACTIVE-067] a stale manual Room refresh cannot replace a newer human message", async ({
  baseURL,
  browser,
}) => {
  test.setTimeout(90_000);
  if (!baseURL) throw new Error("Playwright base URL is required.");
  const identity = `stale_manual_refresh_${Date.now()}`;
  const maya = await browser.newContext({
    baseURL,
    viewport: { width: 390, height: 844 },
  });
  const daniel = await browser.newContext({ baseURL });
  const page = await maya.newPage();
  const other = await daniel.newPage();
  let releaseRefresh = () => {};
  try {
    await Promise.all([
      startSession(page, "Maya"),
      startSession(other, "Daniel"),
    ]);
    const { caseId } = await createActiveRoom(maya, daniel, identity);
    const initialResponse = await maya.request.get(`/api/cases/${caseId}/room`);
    expect(initialResponse.status()).toBe(200);
    const initial = (await initialResponse.json()).data as RoomReadModel;
    const roomId = initial.roomId;
    await page.addInitScript(() => {
      class HeldEventSource extends EventTarget {
        onopen = null;
        onerror = null;
        constructor() {
          super();
          (
            window as unknown as { testRoomStreamReady: boolean }
          ).testRoomStreamReady = true;
        }
        close() {}
      }
      Object.defineProperty(window, "EventSource", { value: HeldEventSource });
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

    let capturedRoom: RoomReadModel | null = null;
    let hold = true;
    const gate = new Promise<void>((resolve) => {
      releaseRefresh = resolve;
    });
    await page.route(
      (url) =>
        url.pathname === `/api/rooms/${roomId}` &&
        !url.searchParams.has("cursor"),
      async (route) => {
        if (!hold) return route.continue();
        const response = await route.fetch();
        expect(response.status()).toBe(200);
        const payload = await response.json();
        capturedRoom = payload.data as RoomReadModel;
        await gate;
        await route.fulfill({ response, json: payload });
      },
    );
    await openDetailsPath(page, "Room settings");
    const oldResponse = page.waitForResponse((response) => {
      const url = new URL(response.url());
      return (
        response.request().method() === "GET" &&
        url.pathname === `/api/rooms/${roomId}` &&
        !url.searchParams.has("cursor")
      );
    });
    await page.getByRole("button", { name: "Refresh messages" }).click();
    await expect.poll(() => capturedRoom).not.toBeNull();
    const stale = capturedRoom!;
    await page.keyboard.press("Escape");
    const continuation = "Fictional human message saved during manual refresh.";
    await composer.fill(continuation);
    const written = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname === `/api/rooms/${roomId}/messages`,
    );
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

    hold = false;
    releaseRefresh();
    expect((await oldResponse).status()).toBe(200);
    await expect(
      page.getByText("The room changed while refreshing. Try again."),
    ).toBeVisible();
    await expect(
      page.getByLabel("Room messages").getByText(continuation, { exact: true }),
    ).toBeVisible();
    await openDetailsPath(page, "Room settings");
    const retryResponse = page.waitForResponse((response) => {
      const url = new URL(response.url());
      return (
        response.request().method() === "GET" &&
        url.pathname === `/api/rooms/${roomId}` &&
        !url.searchParams.has("cursor")
      );
    });
    await page.getByRole("button", { name: "Refresh messages" }).click();
    expect((await retryResponse).status()).toBe(200);
    await page.keyboard.press("Escape");
    await expect(
      page.getByText("Current saved messages loaded."),
    ).toBeVisible();
    await expect(
      page.getByLabel("Room messages").getByText(continuation, { exact: true }),
    ).toBeVisible();
  } finally {
    releaseRefresh();
    await Promise.all([maya.close(), daniel.close()]);
  }
});
