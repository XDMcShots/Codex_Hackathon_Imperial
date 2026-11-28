import { expect, test } from "@playwright/test";

import type { RoomReadModel } from "@/shared/contracts/room";

import { createActiveRoom, startSession } from "./support/active-room";
import { openDetailsPath } from "./support/details-card";

test("[EMO-ACTIVE-068] head refresh after an account switch hides the former actor draft", async ({
  baseURL,
  browser,
}) => {
  test.setTimeout(120_000);
  if (!baseURL) throw new Error("Playwright base URL is required.");

  const identity = `shared_head_switch_${Date.now()}`;
  const maya = await browser.newContext({
    baseURL,
    viewport: { width: 390, height: 844 },
  });
  const daniel = await browser.newContext({ baseURL });
  const page = await maya.newPage();
  const other = await daniel.newPage();
  try {
    await Promise.all([
      startSession(page, "Maya"),
      startSession(other, "Daniel"),
    ]);
    const { caseId } = await createActiveRoom(maya, daniel, identity);
    const roomResponse = await maya.request.get(`/api/cases/${caseId}/room`);
    expect(roomResponse.status()).toBe(200);
    const room = (await roomResponse.json()).data as RoomReadModel;
    const mayaResponse = await maya.request.get("/api/me");
    const danielResponse = await daniel.request.get("/api/me");
    expect(mayaResponse.status()).toBe(200);
    expect(danielResponse.status()).toBe(200);
    const mayaId = (await mayaResponse.json()).data.id as string;
    const danielId = (await danielResponse.json()).data.id as string;
    expect(mayaId).not.toBe(danielId);

    // Prevent the independent SSE recovery path from detecting the switch.
    await page.addInitScript(() => {
      class HeldEventSource extends EventTarget {
        onopen = null;
        onerror = null;
        close() {}
      }
      Object.defineProperty(window, "EventSource", { value: HeldEventSource });
    });
    await page.goto(`/rooms/${room.roomId}`);
    const draftText = "Fictional Maya draft before a head refresh.";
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
    await openDetailsPath(page, "Room settings");

    const switched = await maya.request.post("/api/demo/session", {
      data: { fictionalPrincipalKey: "daniel" },
    });
    expect(switched.status()).toBe(200);
    const switchedMe = await maya.request.get("/api/me");
    expect(switchedMe.status()).toBe(200);
    expect((await switchedMe.json()).data.id).toBe(danielId);
    const headBeforeRefresh = await maya.request.get(
      `/api/rooms/${room.roomId}`,
    );
    expect(headBeforeRefresh.status()).toBe(200);
    const current = (await headBeforeRefresh.json()).data as RoomReadModel;
    expect(
      current.participants.find((participant) => participant.isCurrentUser)?.id,
    ).toBe(danielId);

    const headRead = page.waitForResponse((response) => {
      const url = new URL(response.url());
      return (
        response.request().method() === "GET" &&
        url.pathname === `/api/rooms/${room.roomId}` &&
        !url.searchParams.has("cursor")
      );
    });
    await page.getByRole("button", { name: "Refresh messages" }).click();
    expect((await headRead).status()).toBe(401);
    await expect(
      page.getByRole("heading", { name: "Reload this room to continue." }),
    ).toBeVisible();
    await expect(page.getByLabel("Message the room")).toHaveCount(0);
    await expect(page.getByLabel("Preserved unsent draft")).toHaveCount(0);
    await expect(page.getByText(draftText, { exact: false })).toHaveCount(0);
    await expect
      .poll(() =>
        page
          .locator("input, textarea")
          .evaluateAll((elements) =>
            elements.some((element) =>
              element instanceof HTMLInputElement ||
              element instanceof HTMLTextAreaElement
                ? element.value.includes("Fictional Maya draft")
                : false,
            ),
          ),
      )
      .toBe(false);
    expect(
      await page.evaluate((key) => {
        const value = window.sessionStorage.getItem(key);
        return value ? JSON.parse(value).text : null;
      }, storageKey),
    ).toBe(draftText);

    const reloaded = page.waitForResponse((response) => {
      const request = response.request();
      return (
        request.isNavigationRequest() &&
        new URL(response.url()).pathname === `/rooms/${room.roomId}`
      );
    });
    await page.reload();
    expect((await reloaded).status()).toBe(200);
    await expect(page.getByLabel("Message the room")).toHaveValue("");
    await expect(page.getByText(draftText, { exact: false })).toHaveCount(0);
    expect(
      await page.evaluate((key) => {
        const value = window.sessionStorage.getItem(key);
        return value ? JSON.parse(value).text : null;
      }, storageKey),
    ).toBe(draftText);
  } finally {
    await Promise.all([maya.close(), daniel.close()]);
  }
});
