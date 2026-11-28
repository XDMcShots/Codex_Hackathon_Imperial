import { expect, test } from "@playwright/test";

import {
  createActiveRoom,
  enableMention,
  startSession,
} from "./support/active-room";

test("[EMO-ACTIVE-068] a denied intervention readback hides the prior Room and draft", async ({
  baseURL,
  browser,
}) => {
  test.setTimeout(120_000);
  if (!baseURL) throw new Error("Playwright base URL is required.");

  const identity = `shared_intervention_denied_read_${Date.now()}`;
  const maya = await browser.newContext({
    baseURL,
    viewport: { width: 390, height: 844 },
  });
  const daniel = await browser.newContext({ baseURL });
  const page = await maya.newPage();
  const other = await daniel.newPage();
  let releaseIntervention = () => {};
  try {
    await Promise.all([
      startSession(page, "Maya"),
      startSession(other, "Daniel"),
    ]);
    const { caseId } = await createActiveRoom(maya, daniel, identity);
    const roomId = await enableMention(maya, daniel, caseId, identity);
    const meResponse = await maya.request.get("/api/me");
    expect(meResponse.status()).toBe(200);
    const mayaId = (await meResponse.json()).data.id as string;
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

    let posts = 0;
    let deniedReads = 0;
    let releaseReadback = false;
    const interventionGate = new Promise<void>((resolve) => {
      releaseIntervention = resolve;
    });
    await page.route(`**/api/cases/${caseId}/interventions`, async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      posts += 1;
      await interventionGate;
      releaseReadback = true;
      return route.fulfill({
        status: 503,
        json: { error: { code: "model_unavailable" } },
      });
    });
    await page.route(
      (url) => url.pathname === `/api/rooms/${roomId}`,
      async (route) => {
        if (route.request().method() === "GET" && releaseReadback) {
          deniedReads += 1;
          return route.fulfill({
            status: 401,
            json: { error: { code: "unauthenticated" } },
          });
        }
        return route.continue();
      },
    );
    const message = "@Emorapy, compare these fictional options.";
    await page.getByLabel("Message the room").fill(message);
    await page.getByRole("button", { name: "@ Emorapy" }).click();
    await page.getByRole("button", { name: "Send message" }).click();
    await expect.poll(() => posts).toBe(1);
    await expect(page.getByText(message, { exact: true })).toBeVisible();
    const persisted = await maya.request.get(`/api/rooms/${roomId}`);
    expect(persisted.status()).toBe(200);
    const persistedRoom = await persisted.json();
    expect(persistedRoom.data.messages).toEqual(
      expect.arrayContaining([expect.objectContaining({ text: message })]),
    );
    const draft = "Fictional unsent draft during intervention readback.";
    await expect(page.getByLabel("Message the room")).toHaveValue("");
    await page.getByLabel("Message the room").fill(draft);
    const storageKey = `emorapy:room-draft:v1:${mayaId}:${roomId}`;
    await expect
      .poll(() =>
        page.evaluate((key) => {
          const value = window.sessionStorage.getItem(key);
          return value ? JSON.parse(value).text : null;
        }, storageKey),
      )
      .toBe(draft);
    releaseIntervention();
    await expect.poll(() => deniedReads).toBe(1);
    await expect(
      page.getByRole("heading", { name: "Reload this room to continue." }),
    ).toBeVisible();
    await expect(page.getByText(message, { exact: true })).toHaveCount(0);
    await expect(page.getByLabel("Message the room")).toHaveCount(0);
    await expect(page.getByLabel("Preserved unsent draft")).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "Resume AI response" }),
    ).toHaveCount(0);
    expect(posts).toBe(1);
    expect(
      await page.evaluate((key) => {
        const value = window.sessionStorage.getItem(key);
        return value ? JSON.parse(value).text : null;
      }, storageKey),
    ).toBe(draft);
  } finally {
    releaseIntervention();
    await Promise.all([maya.close(), daniel.close()]);
  }
});
