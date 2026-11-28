import { expect, test } from "@playwright/test";

import type { RoomReadModel } from "@/shared/contracts/room";

import {
  createActiveRoom,
  enableMention,
  startSession,
} from "./support/active-room";

test("[EMO-ACTIVE-067] a stale AI-status check cannot replace a newer human message", async ({
  baseURL,
  browser,
}) => {
  test.setTimeout(90_000);
  if (!baseURL) throw new Error("Playwright base URL is required.");
  const identity = `stale_ai_check_${Date.now()}`;
  const maya = await browser.newContext({
    baseURL,
    viewport: { width: 390, height: 844 },
  });
  const daniel = await browser.newContext({ baseURL });
  const page = await maya.newPage();
  const other = await daniel.newPage();
  let releaseCheck = () => {};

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
    const continuation = "A later fictional human message during the check.";
    let interventionPosts = 0;
    let failedReads = 0;
    let phase: "normal" | "fail" | "hold" = "normal";
    let capturedRoom: RoomReadModel | null = null;
    const gate = new Promise<void>((resolve) => {
      releaseCheck = resolve;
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
      phase = "fail";
      return route.fulfill({ response });
    });
    await page.route(
      (url) =>
        url.pathname === `/api/rooms/${roomId}` &&
        !url.searchParams.has("cursor"),
      async (route) => {
        if (phase === "fail") {
          failedReads += 1;
          return route.fulfill({
            status: 500,
            json: { error: { code: "internal_failure" } },
          });
        }
        if (phase === "hold") {
          const response = await route.fetch();
          expect(response.status()).toBe(200);
          const payload = await response.json();
          capturedRoom = payload.data as RoomReadModel;
          await gate;
          return route.fulfill({ response, json: payload });
        }
        return route.continue();
      },
    );

    await composer.fill(mention);
    await page.getByRole("button", { name: "@ Emorapy" }).click();
    await page.getByRole("button", { name: "Send message" }).click();
    await expect.poll(() => failedReads).toBe(1);
    await expect(page.getByText(mention, { exact: true })).toBeVisible();
    const check = page.getByRole("button", { name: "Check AI response" });
    await expect(check).toBeVisible();
    expect(interventionPosts).toBe(1);

    phase = "hold";
    const oldResponse = page.waitForResponse((response) => {
      const url = new URL(response.url());
      return (
        response.request().method() === "GET" &&
        url.pathname === `/api/rooms/${roomId}` &&
        !url.searchParams.has("cursor")
      );
    });
    await check.click();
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

    phase = "normal";
    releaseCheck();
    expect((await oldResponse).status()).toBe(200);
    await expect(
      page.getByText("The room changed while checking. Try again."),
    ).toBeVisible();
    await expect(
      page.getByLabel("Room messages").getByText(continuation, { exact: true }),
    ).toBeVisible();
    await expect(check).toBeVisible();
    await expect(check).toBeEnabled();
    await expect(
      page.getByRole("button", { name: "Resume AI response" }),
    ).toHaveCount(0);

    const retryResponse = page.waitForResponse((response) => {
      const url = new URL(response.url());
      return (
        response.request().method() === "GET" &&
        url.pathname === `/api/rooms/${roomId}` &&
        !url.searchParams.has("cursor")
      );
    });
    await check.click();
    expect((await retryResponse).status()).toBe(200);
    await expect(check).toHaveCount(0);
    await expect(
      page.getByLabel("Room messages").getByText(continuation, { exact: true }),
    ).toBeVisible();
    expect(interventionPosts).toBe(1);
  } finally {
    releaseCheck();
    await Promise.all([maya.close(), daniel.close()]);
  }
});
