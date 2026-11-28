import { expect, test } from "@playwright/test";

import type { RoomReadModel } from "@/shared/contracts/room";

import {
  createActiveRoom,
  enableMention,
  startSession,
} from "./support/active-room";
import { openDetailsPath } from "./support/details-card";

test("[EMO-ACTIVE-070] a saved source correction cannot replace a newer human message with stale readback", async ({
  baseURL,
  browser,
}) => {
  test.setTimeout(90_000);
  if (!baseURL) throw new Error("Playwright base URL is required.");

  const identity = `source_readback_race_${Date.now()}`;
  const maya = await browser.newContext({
    baseURL,
    viewport: { width: 390, height: 844 },
  });
  const daniel = await browser.newContext({ baseURL });
  const page = await maya.newPage();
  const other = await daniel.newPage();
  let releaseReadback = () => {};
  try {
    await Promise.all([
      startSession(page, "Maya"),
      startSession(other, "Daniel"),
    ]);
    const { caseId } = await createActiveRoom(maya, daniel, identity);
    const roomId = await enableMention(maya, daniel, caseId, identity);
    const roomResponse = await maya.request.get(`/api/rooms/${roomId}`);
    expect(roomResponse.status()).toBe(200);
    const room = (await roomResponse.json()).data as RoomReadModel;
    const frameResponse = await maya.request.post(
      `/api/cases/${caseId}/frames/runs`,
      {
        headers: { "Idempotency-Key": `${identity}_frame` },
        data: {
          expectedRoomVersion: room.roomVersion,
          expectedCharterVersion: room.charter.version,
        },
      },
    );
    expect(frameResponse.status()).toBe(200);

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

    let correctionSaved = false;
    let capturedRoom: RoomReadModel | null = null;
    let holdFirstReadback = true;
    const gate = new Promise<void>((resolve) => {
      releaseReadback = resolve;
    });
    await page.route(
      (url) =>
        url.pathname.startsWith(`/api/cases/${caseId}/shared-claims/`) &&
        url.pathname.endsWith("/corrections"),
      async (route) => {
        if (route.request().method() !== "POST") return route.continue();
        const response = await route.fetch();
        expect(response.status()).toBe(200);
        correctionSaved = true;
        return route.fulfill({ response });
      },
    );
    await page.route(
      (url) =>
        url.pathname === `/api/rooms/${roomId}` &&
        !url.searchParams.has("cursor"),
      async (route) => {
        if (!correctionSaved || !holdFirstReadback) return route.continue();
        holdFirstReadback = false;
        const response = await route.fetch();
        expect(response.status()).toBe(200);
        const payload = await response.json();
        capturedRoom = payload.data as RoomReadModel;
        await gate;
        return route.fulfill({ response, json: payload });
      },
    );

    const frame = await openDetailsPath(page, "Shared summary");
    await frame
      .getByText("See where each point came from", { exact: true })
      .click();
    const ownerSource = frame
      .locator("article")
      .filter({ has: page.getByRole("button", { name: "Correct my source" }) })
      .first();
    await ownerSource
      .getByRole("button", { name: "Correct my source" })
      .click();
    await ownerSource
      .getByLabel("Exact corrected wording")
      .fill("A fictional correction to my shared source.");
    await ownerSource.getByLabel("Source label").selectOption("perspective");
    await ownerSource
      .getByRole("button", { name: "Save exact correction" })
      .click();
    await expect.poll(() => correctionSaved).toBe(true);
    await expect.poll(() => capturedRoom).not.toBeNull();
    const stale = capturedRoom!;
    expect(stale.latestSourceChange?.action).toBe("corrected");

    // The correction advanced the version. A separate explicit refresh makes
    // that committed version available to the mounted component without
    // releasing the older, still pending automatic readback.
    await openDetailsPath(page, "Room settings");
    const refresh = page.waitForResponse(
      (response) => {
        const url = new URL(response.url());
        return (
          response.request().method() === "GET" &&
          url.pathname === `/api/rooms/${roomId}` &&
          !url.searchParams.has("cursor")
        );
      },
      { timeout: 10_000 },
    );
    await page.getByRole("button", { name: "Refresh messages" }).click();
    expect((await refresh).status()).toBe(200);
    await expect(
      page.getByRole("button", { name: "Refresh messages" }),
    ).toBeEnabled();
    await page.getByRole("button", { name: "Close Room tools" }).click();
    await expect(page.getByRole("dialog", { name: "Room tools" })).toHaveCount(
      0,
    );
    await expect(
      page.getByText("Current saved messages loaded.", { exact: true }),
    ).toBeVisible();

    const continuation = "Fictional human message saved after the correction.";
    const composer = page.getByLabel("Message the room");
    await expect(composer).toBeEditable();
    await composer.fill(continuation);
    await expect(composer).toHaveValue(continuation);
    const send = page.getByRole("button", { name: "Send message" });
    await expect(send).toBeEnabled({ timeout: 5_000 });
    const humanWrite = page.waitForResponse(
      (response) => {
        const url = new URL(response.url());
        return (
          response.request().method() === "POST" &&
          url.pathname === `/api/rooms/${roomId}/messages`
        );
      },
      { timeout: 10_000 },
    );
    await send.click({ timeout: 5_000 });
    expect((await humanWrite).status()).toBe(200);
    await expect(
      page.getByLabel("Room messages").getByText(continuation, { exact: true }),
    ).toBeVisible();
    const latestResponse = await maya.request.get(`/api/rooms/${roomId}`);
    expect(latestResponse.status()).toBe(200);
    const latest = (await latestResponse.json()).data as RoomReadModel;
    expect(latest.roomVersion).toBeGreaterThan(stale.roomVersion);
    expect(
      stale.messages.some((message) => message.text === continuation),
    ).toBe(false);
    expect(
      latest.messages.some((message) => message.text === continuation),
    ).toBe(true);
    expect(latest.latestSourceChange?.action).toBe("corrected");

    releaseReadback();
    await expect(
      page.getByText("Correction saved.", { exact: false }),
    ).toBeVisible();
    await expect(
      page.getByLabel("Room messages").getByText(continuation, { exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", {
        name: "Withdraw corrected source from future use",
      }),
    ).toBeVisible();
  } finally {
    releaseReadback();
    await Promise.all([maya.close(), daniel.close()]);
  }
});
