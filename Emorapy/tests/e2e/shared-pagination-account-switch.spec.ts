import { expect, test } from "@playwright/test";

import type { RoomReadModel } from "@/shared/contracts/room";

import { createActiveRoom, startSession } from "./support/active-room";

test("[EMO-ACTIVE-068] a different principal cannot see the mounted Room or draft after an older-page read", async ({
  baseURL,
  browser,
}) => {
  test.setTimeout(120_000);
  if (!baseURL) throw new Error("Playwright base URL is required.");

  const identity = `shared_pagination_switch_${Date.now()}`;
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
    const danielHead = await daniel.request.get(`/api/rooms/${room.roomId}`);
    expect(danielHead.status()).toBe(200);
    const danielRoom = (await danielHead.json()).data as RoomReadModel;
    expect(
      danielRoom.participants.find((participant) => participant.isCurrentUser)
        ?.id,
    ).toBe(danielId);
    const visibleText = "Fictional Maya Room snapshot before account change.";
    const draftText = "Fictional Maya unsent draft before account change.";
    let roomVersion = room.roomVersion;
    for (let index = 0; index < 51; index += 1) {
      const response = await maya.request.post(
        `/api/rooms/${room.roomId}/messages`,
        {
          headers: {
            "Idempotency-Key": `${identity}_message_${index}`,
            "X-Emorapy-Expected-Principal": mayaId,
          },
          data: {
            text:
              index === 50 ? visibleText : `Fictional Shared history ${index}.`,
            clientMessageId: crypto.randomUUID(),
            expectedRoomVersion: roomVersion,
            facilitatorRequested: false,
          },
        },
      );
      expect(response.status()).toBe(200);
      roomVersion = ((await response.json()).data as RoomReadModel).roomVersion;
    }

    await page.addInitScript(() => {
      class HeldEventSource extends EventTarget {
        onopen = null;
        onerror = null;
        close() {}
      }
      Object.defineProperty(window, "EventSource", { value: HeldEventSource });
    });
    await page.goto(`/rooms/${room.roomId}`);
    await expect(page.getByText(visibleText, { exact: true })).toBeVisible();
    await page.getByLabel("Message the room").fill(draftText);
    const storageKey = `emorapy:room-draft:v1:${mayaId}:${room.roomId}`;
    await expect
      .poll(async () =>
        page.evaluate((key) => {
          const value = window.sessionStorage.getItem(key);
          return value ? JSON.parse(value).text : null;
        }, storageKey),
      )
      .toBe(draftText);
    const older = page.getByRole("button", { name: "Load older messages" });
    await expect(older).toBeVisible();

    const switched = await maya.request.post("/api/demo/session", {
      data: { fictionalPrincipalKey: "daniel" },
    });
    expect(switched.status()).toBe(200);
    const switchedMe = await maya.request.get("/api/me");
    expect(switchedMe.status()).toBe(200);
    expect((await switchedMe.json()).data.id).toBe(danielId);
    const olderRead = page.waitForResponse((response) => {
      const url = new URL(response.url());
      return (
        response.request().method() === "GET" &&
        url.pathname === `/api/rooms/${room.roomId}` &&
        url.searchParams.has("cursor")
      );
    });
    await older.click();
    expect((await olderRead).status()).toBe(401);

    await expect(page.getByText(visibleText, { exact: true })).toHaveCount(0);
    await expect(page.getByLabel("Message the room")).toHaveCount(0);
    await expect(page.getByLabel("Preserved unsent draft")).toHaveCount(0);
    await expect
      .poll(() =>
        page
          .locator("input, textarea")
          .evaluateAll((elements) =>
            elements.some((element) =>
              element instanceof HTMLInputElement ||
              element instanceof HTMLTextAreaElement
                ? element.value.includes("Fictional Maya unsent draft")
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
    await page.getByRole("link", { name: "Reload room" }).click();
    expect((await reloaded).status()).toBe(200);
    await expect(page.getByLabel("Message the room")).toHaveValue("");
    await expect(page.getByText(draftText, { exact: false })).toHaveCount(0);
    expect(
      await page.evaluate((key) => {
        const value = window.sessionStorage.getItem(key);
        return value ? JSON.parse(value).text : null;
      }, storageKey),
    ).toBe(draftText);

    const danielStillSignedIn = await daniel.request.get("/api/me");
    expect(danielStillSignedIn.status()).toBe(200);
    expect((await danielStillSignedIn.json()).data.id).toBe(danielId);
  } finally {
    await Promise.all([maya.close(), daniel.close()]);
  }
});
