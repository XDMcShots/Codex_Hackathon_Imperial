import { expect, test } from "@playwright/test";

import type { RoomReadModel } from "@/shared/contracts/room";

import { createActiveRoom, startSession } from "./support/active-room";

test("Shared older-page session loss hides the Room while preserving the draft", async ({
  baseURL,
  browser,
}) => {
  test.setTimeout(120_000);
  if (!baseURL) throw new Error("Playwright base URL is required.");

  const identity = `shared_pagination_session_${Date.now()}`;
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
    const principalId = (await meResponse.json()).data.id as string;
    const visibleText = "Fictional latest Shared message before session loss.";
    const draftText = "Fictional unsent Shared draft before session loss.";
    let roomVersion = room.roomVersion;
    for (let index = 0; index < 51; index += 1) {
      const response = await maya.request.post(
        `/api/rooms/${room.roomId}/messages`,
        {
          headers: {
            "Idempotency-Key": `${identity}_message_${index}`,
            "X-Emorapy-Expected-Principal": principalId,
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

    // Isolate the pagination read from SSE recovery, which otherwise could
    // independently observe the missing session and hide the Room.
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
    const draft = page.getByLabel("Message the room");
    await draft.fill(draftText);
    const storageKey = `emorapy:room-draft:v1:${principalId}:${room.roomId}`;
    const storedDraft = () =>
      page.evaluate((key) => {
        const value = window.sessionStorage.getItem(key);
        return value ? JSON.parse(value).text : null;
      }, storageKey);
    await expect.poll(storedDraft).toBe(draftText);
    const older = page.getByRole("button", { name: "Load older messages" });
    await expect(older).toBeVisible();

    let aiRequests = 0;
    let messageRequests = 0;
    page.on("request", (request) => {
      const path = new URL(request.url()).pathname;
      if (
        request.method() === "POST" &&
        path === `/api/rooms/${room.roomId}/messages`
      ) {
        messageRequests += 1;
      }
      if (
        request.method() === "POST" &&
        path.startsWith(`/api/cases/${caseId}/interventions`)
      ) {
        aiRequests += 1;
      }
    });
    await maya.clearCookies();
    const olderRead = page.waitForResponse((response) => {
      const url = new URL(response.url());
      return (
        response.request().method() === "GET" &&
        url.pathname === `/api/rooms/${room.roomId}` &&
        url.searchParams.has("cursor")
      );
    });
    await older.click();
    const response = await olderRead;
    expect(response.status()).toBe(401);

    await expect(
      page.getByRole("heading", {
        name: "Reload this room to continue.",
      }),
    ).toBeVisible();
    await expect(page.getByText(visibleText, { exact: true })).toHaveCount(0);
    await expect(draft).toHaveCount(0);
    await expect(older).toHaveCount(0);
    await expect(page.getByLabel("Preserved unsent draft")).toHaveCount(0);
    await expect(page.getByText(draftText, { exact: false })).toHaveCount(0);
    await expect.poll(storedDraft).toBe(draftText);

    const partnerRead = await daniel.request.get(`/api/rooms/${room.roomId}`);
    expect(partnerRead.status()).toBe(200);
    const partnerRoom = (await partnerRead.json()).data as RoomReadModel;
    expect(partnerRoom.messages).toEqual(
      expect.arrayContaining([expect.objectContaining({ text: visibleText })]),
    );

    await page.getByRole("link", { name: "Reload room" }).click();
    await expect(page).toHaveURL(/\/start(?:\?|$)/);
    await expect.poll(storedDraft).toBe(draftText);

    // The UI demo chooser intentionally clears all browser drafts on account
    // selection. Restore this same fictional session through its test API so
    // that this control tests the 401 recovery rather than that separate flow.
    const resumed = await maya.request.post("/api/demo/session", {
      data: { fictionalPrincipalKey: "maya" },
    });
    expect(resumed.status()).toBe(200);
    const currentMe = await maya.request.get("/api/me");
    expect(currentMe.status()).toBe(200);
    expect((await currentMe.json()).data.id).toBe(principalId);
    await page.goto(`/rooms/${room.roomId}`);
    await expect(page.getByText(visibleText, { exact: true })).toBeVisible();
    await expect(page.getByLabel("Message the room")).toHaveValue(draftText);
    expect(aiRequests).toBe(0);
    expect(messageRequests).toBe(0);
  } finally {
    await Promise.all([maya.close(), daniel.close()]);
  }
});
