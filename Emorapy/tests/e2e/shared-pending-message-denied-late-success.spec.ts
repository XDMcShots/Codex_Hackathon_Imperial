import { expect, test } from "@playwright/test";

import type { RoomReadModel } from "@/shared/contracts/room";

import {
  createActiveRoom,
  enableMention,
  startSession,
} from "./support/active-room";
import { openDetailsPath } from "./support/details-card";

test("[EMO-ACTIVE-069] an observed account change fences a delayed saved Mention response", async ({
  baseURL,
  browser,
}) => {
  test.setTimeout(120_000);
  if (!baseURL) throw new Error("Playwright base URL is required.");
  const identity = `pending_mention_denied_${Date.now()}`;
  const maya = await browser.newContext({
    baseURL,
    viewport: { width: 390, height: 844 },
  });
  const daniel = await browser.newContext({ baseURL });
  const page = await maya.newPage();
  const other = await daniel.newPage();
  let releaseResponse = () => {};
  try {
    await Promise.all([
      startSession(page, "Maya"),
      startSession(other, "Daniel"),
    ]);
    const { caseId } = await createActiveRoom(maya, daniel, identity);
    const roomId = await enableMention(maya, daniel, caseId, identity);
    const mayaMe = await maya.request.get("/api/me");
    const danielMe = await daniel.request.get("/api/me");
    expect(mayaMe.status()).toBe(200);
    expect(danielMe.status()).toBe(200);
    const mayaId = (await mayaMe.json()).data.id as string;
    const danielId = (await danielMe.json()).data.id as string;
    expect(mayaId).not.toBe(danielId);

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
      const originalFetch = window.fetch.bind(window);
      window.fetch = async (...args) => {
        const response = await originalFetch(...args);
        if (
          response.url &&
          /^\/api\/rooms\/[^/]+\/messages$/.test(new URL(response.url).pathname)
        ) {
          (
            window as Window & { humanResponseDelivered?: boolean }
          ).humanResponseDelivered = true;
        }
        return response;
      };
    });
    await page.goto(`/rooms/${roomId}`);
    let messagePosts = 0;
    let aiPosts = 0;
    let saved = false;
    const gate = new Promise<void>((resolve) => {
      releaseResponse = resolve;
    });
    page.on("request", (request) => {
      if (
        request.method() === "POST" &&
        new URL(request.url()).pathname.startsWith(
          `/api/cases/${caseId}/interventions`,
        )
      ) {
        aiPosts += 1;
      }
    });
    await page.route(`**/api/rooms/${roomId}/messages`, async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      messagePosts += 1;
      const response = await route.fetch();
      expect(response.status()).toBe(200);
      saved = true;
      await gate;
      return route.fulfill({ response });
    });

    const originalText = "@Emorapy, consider this fictional discussion.";
    const nextText = "Fictional Maya draft typed while the message is pending.";
    const composer = page.getByLabel("Message the room");
    await composer.fill(originalText);
    await page.getByRole("button", { name: "@ Emorapy" }).click();
    const posted = page.waitForResponse((response) => {
      const url = new URL(response.url());
      return (
        response.request().method() === "POST" &&
        url.pathname === `/api/rooms/${roomId}/messages`
      );
    });
    await page.getByRole("button", { name: "Send message" }).click();
    await expect.poll(() => saved).toBe(true);
    const savedRead = await maya.request.get(`/api/rooms/${roomId}`);
    expect(savedRead.status()).toBe(200);
    const savedRoom = (await savedRead.json()).data as RoomReadModel;
    expect(savedRoom.messages).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          text: originalText,
          authorUserId: mayaId,
          facilitatorRequested: true,
        }),
      ]),
    );
    await composer.fill(nextText);
    const storageKey = `emorapy:room-draft:v1:${mayaId}:${roomId}`;
    await expect
      .poll(() =>
        page.evaluate((key) => {
          const value = sessionStorage.getItem(key);
          return value ? JSON.parse(value).text : null;
        }, storageKey),
      )
      .toBe(nextText);
    await openDetailsPath(page, "Room settings");

    const switched = await maya.request.post("/api/demo/session", {
      data: { fictionalPrincipalKey: "daniel" },
    });
    expect(switched.status()).toBe(200);
    const switchedMe = await maya.request.get("/api/me");
    expect(switchedMe.status()).toBe(200);
    expect((await switchedMe.json()).data.id).toBe(danielId);
    const headRead = page.waitForResponse((response) => {
      const url = new URL(response.url());
      return (
        response.request().method() === "GET" &&
        url.pathname === `/api/rooms/${roomId}` &&
        !url.searchParams.has("cursor")
      );
    });
    await page.getByRole("button", { name: "Refresh messages" }).click();
    expect((await headRead).status()).toBe(401);
    await expect(
      page.getByRole("heading", { name: "Reload this room to continue." }),
    ).toBeVisible();
    await expect(composer).toHaveCount(0);
    await expect(page.getByText(nextText, { exact: false })).toHaveCount(0);

    releaseResponse();
    expect((await posted).status()).toBe(200);
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            (window as Window & { humanResponseDelivered?: boolean })
              .humanResponseDelivered === true,
        ),
      )
      .toBe(true);
    // Let the resumed response handler process the delivered response.
    await page.evaluate(
      () =>
        new Promise<void>((resolve) => requestAnimationFrame(() => resolve())),
    );
    await expect(
      page.getByRole("heading", { name: "Reload this room to continue." }),
    ).toBeVisible();
    await expect(composer).toHaveCount(0);
    expect(
      await page.evaluate((key) => {
        const value = sessionStorage.getItem(key);
        return value ? JSON.parse(value).text : null;
      }, storageKey),
    ).toBe(nextText);
    expect(messagePosts).toBe(1);
    expect(aiPosts).toBe(0);
  } finally {
    releaseResponse();
    await Promise.all([maya.close(), daniel.close()]);
  }
});
