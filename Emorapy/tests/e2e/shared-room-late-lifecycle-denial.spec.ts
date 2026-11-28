import { expect, test } from "@playwright/test";

import type { RoomReadModel } from "@/shared/contracts/room";

import { createActiveRoom, startSession } from "./support/active-room";
import { openDetailsPath } from "./support/details-card";

test("[EMO-ACTIVE-068] a late lifecycle result cannot replace the neutral Room denial", async ({
  baseURL,
  browser,
}) => {
  test.setTimeout(120_000);
  if (!baseURL) throw new Error("Playwright base URL is required.");

  const identity = `room_late_lifecycle_${Date.now()}`;
  const maya = await browser.newContext({
    baseURL,
    viewport: { width: 390, height: 844 },
  });
  const daniel = await browser.newContext({ baseURL });
  const page = await maya.newPage();
  const other = await daniel.newPage();
  let releaseUnlink = () => {};
  try {
    await Promise.all([
      startSession(page, "Maya"),
      startSession(other, "Daniel"),
    ]);
    const { caseId } = await createActiveRoom(maya, daniel, identity);
    const roomResponse = await maya.request.get(`/api/cases/${caseId}/room`);
    expect(roomResponse.status()).toBe(200);
    const room = (await roomResponse.json()).data as RoomReadModel;
    const meResponse = await maya.request.get("/api/me");
    expect(meResponse.status()).toBe(200);
    const mayaId = (await meResponse.json()).data.id as string;
    const danielResponse = await daniel.request.get("/api/me");
    expect(danielResponse.status()).toBe(200);
    const danielId = (await danielResponse.json()).data.id as string;
    const draftText = "Fictional Maya draft during the delayed unlink.";

    await page.addInitScript(() => {
      class HeldEventSource extends EventTarget {
        static OPEN = 1;
        readyState = 0;
        onopen: ((event: Event) => void) | null = null;
        onerror = null;
        constructor() {
          super();
          queueMicrotask(() => {
            if (this.readyState !== 2) {
              this.readyState = 1;
              this.onopen?.(new Event("open"));
            }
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
        if (body?.data?.status === "unlinked") {
          (window as unknown as Record<string, unknown>).__unlinkBodyRead =
            true;
        }
        return body;
      };
    });
    await page.goto(`/rooms/${room.roomId}`);
    await page.getByLabel("Message the room").fill(draftText);
    const storageKey = `emorapy:room-draft:v1:${mayaId}:${room.roomId}`;
    await expect
      .poll(() =>
        page.evaluate((key) => {
          const value = window.sessionStorage.getItem(key);
          return value ? JSON.parse(value).text : null;
        }, storageKey),
      )
      .toBe(draftText);

    let unlinkSaved = false;
    const unlinkGate = new Promise<void>((resolve) => {
      releaseUnlink = resolve;
    });
    await page.route(
      `**/api/relationships/${room.relationshipId}/unlink`,
      async (route) => {
        const response = await route.fetch();
        expect(response.status()).toBe(200);
        unlinkSaved = true;
        await unlinkGate;
        await route.fulfill({ response });
      },
    );
    await openDetailsPath(
      page,
      "Room settings",
      "Relationship controls",
      "Connection",
    );
    await expect(
      page.getByRole("button", { name: "End relationship link" }),
    ).toBeVisible();
    await page.getByRole("button", { name: "End relationship link" }).click();
    await page.getByRole("button", { name: "Confirm end link" }).click();
    await expect.poll(() => unlinkSaved).toBe(true);

    const switched = await maya.request.post("/api/demo/session", {
      data: { fictionalPrincipalKey: "daniel" },
    });
    expect(switched.status()).toBe(200);
    const currentMe = await maya.request.get("/api/me");
    expect((await currentMe.json()).data.id).toBe(danielId);
    const deniedRead = page.waitForResponse((response) => {
      const url = new URL(response.url());
      return (
        response.request().method() === "GET" &&
        url.pathname === `/api/rooms/${room.roomId}` &&
        !url.searchParams.has("cursor")
      );
    });
    await page.getByRole("button", { name: "Refresh messages" }).click();
    expect((await deniedRead).status()).toBe(401);
    const neutralHeading = page.getByRole("heading", {
      name: "Reload this room to continue.",
    });
    await expect(neutralHeading).toBeVisible();
    await expect(page.getByLabel("Preserved unsent draft")).toHaveCount(0);

    releaseUnlink();
    await page.waitForFunction(
      () => (window as unknown as Record<string, unknown>).__unlinkBodyRead,
      null,
      { timeout: 5_000 },
    );
    await page.evaluate(
      () =>
        new Promise<void>((resolve) => {
          requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
        }),
    );
    await expect(neutralHeading).toBeVisible();
    await expect(page.getByLabel("Preserved unsent draft")).toHaveCount(0);
    await expect(page.getByLabel("Message the room")).toHaveCount(0);
    await expect(page.getByText(draftText, { exact: false })).toHaveCount(0);
    expect(
      await page.evaluate((key) => {
        const value = window.sessionStorage.getItem(key);
        return value ? JSON.parse(value).text : null;
      }, storageKey),
    ).toBe(draftText);
  } finally {
    releaseUnlink();
    await Promise.all([maya.close(), daniel.close()]);
  }
});
