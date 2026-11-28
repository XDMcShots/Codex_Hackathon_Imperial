import { expect, test } from "@playwright/test";

import type { RoomReadModel } from "@/shared/contracts/room";

import {
  createActiveRoom,
  enableMention,
  startSession,
} from "./support/active-room";

test("[EMO-ACTIVE-067] a stale automatic AI-failure readback cannot replace a newer human message", async ({
  baseURL,
  browser,
}) => {
  test.setTimeout(90_000);
  if (!baseURL) throw new Error("Playwright base URL is required.");
  const identity = `stale_failure_readback_${Date.now()}`;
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
          });
        }
        close() {
          this.readyState = 2;
        }
      }
      Object.defineProperty(window, "EventSource", { value: HeldEventSource });
    });
    await page.goto(`/rooms/${roomId}`);
    const composer = page.getByLabel("Message the room");
    await expect(composer).toBeVisible();

    const mention = "@Emorapy, compare these fictional perspectives.";
    const continuation = "A later fictional message while readback is held.";
    let interventionPosts = 0;
    let holdNextRoomRead = false;
    let capturedRoom: RoomReadModel | null = null;
    const gate = new Promise<void>((resolve) => {
      releaseReadback = resolve;
    });

    await page.route(`**/api/cases/${caseId}/interventions`, async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      interventionPosts += 1;
      const response = await route.fetch({
        headers: {
          ...route.request().headers(),
          "X-Emorapy-Fake-Outcome": "invalid_schema",
        },
      });
      expect(response.ok()).toBe(false);
      holdNextRoomRead = true;
      return route.fulfill({ response });
    });
    await page.route(
      (url) =>
        url.pathname === `/api/rooms/${roomId}` &&
        !url.searchParams.has("cursor"),
      async (route) => {
        if (!holdNextRoomRead) return route.continue();
        holdNextRoomRead = false;
        const response = await route.fetch();
        expect(response.status()).toBe(200);
        const payload = await response.json();
        capturedRoom = payload.data as RoomReadModel;
        await gate;
        return route.fulfill({ response, json: payload });
      },
    );

    await composer.fill(mention);
    await page.getByRole("button", { name: "@ Emorapy" }).click();
    await page.getByRole("button", { name: "Send message" }).click();
    await expect.poll(() => capturedRoom !== null).toBe(true);
    const stale = capturedRoom as unknown as RoomReadModel;
    expect(stale.messages).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          text: mention,
          facilitatorRequestStatus: "withheld",
          facilitatorRequestRecoverable: false,
        }),
      ]),
    );
    expect(
      stale.messages.some((message) => message.text === continuation),
    ).toBe(false);
    expect(interventionPosts).toBe(1);

    await composer.fill(continuation);
    const humanWrite = page.waitForResponse((response) => {
      return (
        response.request().method() === "POST" &&
        new URL(response.url()).pathname === `/api/rooms/${roomId}/messages`
      );
    });
    await page.getByRole("button", { name: "Send message" }).click();
    expect((await humanWrite).status()).toBe(200);
    await expect(
      page.getByLabel("Room messages").getByText(continuation, { exact: true }),
    ).toBeVisible();
    const currentResponse = await maya.request.get(`/api/rooms/${roomId}`);
    expect(currentResponse.status()).toBe(200);
    const current = (await currentResponse.json()).data as RoomReadModel;
    expect(current.roomVersion).toBeGreaterThan(stale.roomVersion);
    expect(
      current.messages.some((message) => message.text === continuation),
    ).toBe(true);

    const oldResponse = page.waitForResponse((response) => {
      const url = new URL(response.url());
      return (
        response.request().method() === "GET" &&
        url.pathname === `/api/rooms/${roomId}` &&
        !url.searchParams.has("cursor")
      );
    });
    releaseReadback();
    expect((await oldResponse).status()).toBe(200);
    await expect(
      page.getByLabel("Room messages").getByText(continuation, { exact: true }),
    ).toBeVisible();
    const check = page.getByRole("button", { name: "Check AI response" });
    await expect(check).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Resume AI response" }),
    ).toHaveCount(0);

    const latestRead = page.waitForResponse((response) => {
      const url = new URL(response.url());
      return (
        response.request().method() === "GET" &&
        url.pathname === `/api/rooms/${roomId}` &&
        !url.searchParams.has("cursor")
      );
    });
    await check.click();
    expect((await latestRead).status()).toBe(200);
    await expect(check).toHaveCount(0);
    await expect(
      page.getByLabel("Room messages").getByText(continuation, { exact: true }),
    ).toBeVisible();
    expect(interventionPosts).toBe(1);
  } finally {
    releaseReadback();
    await Promise.all([maya.close(), daniel.close()]);
  }
});
