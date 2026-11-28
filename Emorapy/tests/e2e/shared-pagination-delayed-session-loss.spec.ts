import { expect, test } from "@playwright/test";

import type { RoomReadModel } from "@/shared/contracts/room";

import { createActiveRoom, startSession } from "./support/active-room";

test("[EMO-ACTIVE-068] a delayed older-page 401 does not reveal a previous actor draft after an account switch", async ({
  baseURL,
  browser,
}) => {
  test.setTimeout(120_000);
  if (!baseURL) throw new Error("Playwright base URL is required.");

  const identity = `shared_page_delayed_session_${Date.now()}`;
  const maya = await browser.newContext({
    baseURL,
    viewport: { width: 390, height: 844 },
  });
  const daniel = await browser.newContext({ baseURL });
  const page = await maya.newPage();
  const other = await daniel.newPage();
  let releaseOlder = () => {};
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

    const visibleText = "Fictional Maya Room before a delayed 401.";
    const draftText = "Fictional Maya draft before a delayed 401.";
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
      .poll(() =>
        page.evaluate((key) => {
          const value = window.sessionStorage.getItem(key);
          return value ? JSON.parse(value).text : null;
        }, storageKey),
      )
      .toBe(draftText);

    let capturedStatus: number | null = null;
    const heldOlder = new Promise<void>((resolve) => {
      releaseOlder = resolve;
    });
    await page.route(
      (url) =>
        url.pathname === `/api/rooms/${room.roomId}` &&
        url.searchParams.has("cursor"),
      async (route) => {
        const response = await route.fetch();
        capturedStatus = response.status();
        await heldOlder;
        await route.fulfill({ response });
      },
    );
    await maya.clearCookies();
    await page.getByRole("button", { name: "Load older messages" }).click();
    await expect.poll(() => capturedStatus).toBe(401);
    const switched = await maya.request.post("/api/demo/session", {
      data: { fictionalPrincipalKey: "daniel" },
    });
    expect(switched.status()).toBe(200);
    const currentMe = await maya.request.get("/api/me");
    expect(currentMe.status()).toBe(200);
    expect((await currentMe.json()).data.id).toBe(danielId);
    const olderRead = page.waitForResponse((response) => {
      const url = new URL(response.url());
      return (
        response.request().method() === "GET" &&
        url.pathname === `/api/rooms/${room.roomId}` &&
        url.searchParams.has("cursor")
      );
    });
    releaseOlder();
    expect((await olderRead).status()).toBe(401);

    await expect(page.getByText(visibleText, { exact: true })).toHaveCount(0);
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
  } finally {
    releaseOlder();
    await Promise.all([maya.close(), daniel.close()]);
  }
});
