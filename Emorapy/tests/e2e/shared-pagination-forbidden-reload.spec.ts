import { expect, test } from "@playwright/test";

import type { RoomReadModel } from "@/shared/contracts/room";

import { createActiveRoom, startSession } from "./support/active-room";

test("[EMO-ACTIVE-068] a same-principal reload recovers an inconclusive older-page denial", async ({
  baseURL,
  browser,
}) => {
  test.setTimeout(120_000);
  if (!baseURL) throw new Error("Playwright base URL is required.");

  const identity = `shared_pagination_reload_${Date.now()}`;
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
    const meResponse = await maya.request.get("/api/me");
    expect(meResponse.status()).toBe(200);
    const mayaId = (await meResponse.json()).data.id as string;
    const olderText = "Fictional earliest Room message for reload recovery.";
    const visibleText = "Fictional latest Room message for reload recovery.";
    const draftText = "Fictional same-principal unsent Room draft.";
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
              index === 0
                ? olderText
                : index === 50
                  ? visibleText
                  : `Fictional Shared history ${index}.`,
            clientMessageId: crypto.randomUUID(),
            expectedRoomVersion: roomVersion,
            facilitatorRequested: false,
          },
        },
      );
      expect(response.status()).toBe(200);
      roomVersion = ((await response.json()).data as RoomReadModel).roomVersion;
    }

    // Keep this control scoped to the pagination path, not SSE recovery.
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
    await expect(page.getByText(olderText, { exact: true })).toHaveCount(0);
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

    let olderReads = 0;
    await page.route(
      (url) =>
        url.pathname === `/api/rooms/${room.roomId}` &&
        url.searchParams.has("cursor"),
      async (route) => {
        olderReads += 1;
        if (olderReads === 1) {
          return route.fulfill({
            status: 403,
            json: { error: { code: "forbidden" } },
          });
        }
        return route.continue();
      },
    );
    const olderResponse = page.waitForResponse((response) => {
      const url = new URL(response.url());
      return (
        response.request().method() === "GET" &&
        url.pathname === `/api/rooms/${room.roomId}` &&
        url.searchParams.has("cursor")
      );
    });
    await page.getByRole("button", { name: "Load older messages" }).click();
    expect((await olderResponse).status()).toBe(403);
    await expect(
      page.getByRole("heading", { name: "Reload this room to continue." }),
    ).toBeVisible();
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
                ? element.value.includes("Fictional same-principal unsent")
                : false,
            ),
          ),
      )
      .toBe(false);
    await page.evaluate(() => {
      (window as unknown as Record<string, unknown>).__beforeRoomReload = true;
    });
    const navigation = page.waitForResponse((response) => {
      const request = response.request();
      return (
        request.isNavigationRequest() &&
        new URL(response.url()).pathname === `/rooms/${room.roomId}`
      );
    });
    await page.getByText("Reload room", { exact: true }).click();
    expect((await navigation).status()).toBe(200);
    expect(
      await page.evaluate(
        () => (window as unknown as Record<string, unknown>).__beforeRoomReload,
      ),
    ).toBeUndefined();
    const currentMe = await maya.request.get("/api/me");
    expect(currentMe.status()).toBe(200);
    expect((await currentMe.json()).data.id).toBe(mayaId);
    await expect(page.getByText(visibleText, { exact: true })).toBeVisible();
    await expect(page.getByLabel("Message the room")).toHaveValue(draftText);

    const recoveredPage = page.waitForResponse((response) => {
      const url = new URL(response.url());
      return (
        response.request().method() === "GET" &&
        url.pathname === `/api/rooms/${room.roomId}` &&
        url.searchParams.has("cursor")
      );
    });
    await page.getByRole("button", { name: "Load older messages" }).click();
    expect((await recoveredPage).status()).toBe(200);
    await expect(page.getByText(olderText, { exact: true })).toBeVisible();
    expect(olderReads).toBe(2);
    await expect(page.getByLabel("Message the room")).toHaveValue(draftText);
  } finally {
    await Promise.all([maya.close(), daniel.close()]);
  }
});
