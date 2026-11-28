import { expect, test } from "@playwright/test";

import type { RoomReadModel } from "@/shared/contracts/room";

import { createActiveRoom, startSession } from "./support/active-room";

test("[EMO-ACTIVE-068] older-page read applies an actual shared safety hold", async ({
  baseURL,
  browser,
}) => {
  test.setTimeout(120_000);
  if (!baseURL) throw new Error("Playwright base URL is required.");

  const identity = `shared_pagination_hold_${Date.now()}`;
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
    const visibleText = "Fictional latest Shared message before safety hold.";
    const draftText = "Fictional unsent draft before shared safety hold.";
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

    // Ensure the older-page read, rather than realtime recovery, observes hold.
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
    const draftStorageKey = `emorapy:room-draft:v1:${mayaId}:${room.roomId}`;
    const readSavedDraft = () =>
      page.evaluate((key) => {
        const value = window.sessionStorage.getItem(key);
        return value ? JSON.parse(value).text : null;
      }, draftStorageKey);
    await expect.poll(readSavedDraft).toBe(draftText);
    const older = page.getByRole("button", { name: "Load older messages" });
    await expect(older).toBeVisible();

    // Daniel starts the private check and activates the shared hold through
    // the real API; Maya's mounted component receives no synthetic event.
    const openedResponse = await daniel.request.post(
      `/api/cases/${caseId}/safety/checks`,
      {
        headers: { "Idempotency-Key": `${identity}_open_check` },
        data: { expectedCaseVersion: roomVersion },
      },
    );
    expect(openedResponse.status()).toBe(200);
    const opened = (await openedResponse.json()).data as {
      caseVersion: number;
      check: { id: string; version: number };
    };
    const heldResponse = await daniel.request.post(
      `/api/cases/${caseId}/safety/checks/${opened.check.id}/actions`,
      {
        headers: { "Idempotency-Key": `${identity}_activate_hold` },
        data: {
          expectedCheckVersion: opened.check.version,
          expectedCaseVersion: opened.caseVersion,
          action: "activate_hold",
        },
      },
    );
    expect(heldResponse.status()).toBe(200);
    expect((await heldResponse.json()).data.state).toBe("safety_hold");
    const blockedHead = await maya.request.get(`/api/rooms/${room.roomId}`);
    expect(blockedHead.status()).toBe(423);
    expect((await blockedHead.json()).error.code).toBe("safety_hold");

    let messageRequests = 0;
    let aiRequests = 0;
    page.on("request", (request) => {
      const path = new URL(request.url()).pathname;
      if (request.method() !== "POST") return;
      if (path === `/api/rooms/${room.roomId}/messages`) messageRequests += 1;
      if (path.startsWith(`/api/cases/${caseId}/interventions`))
        aiRequests += 1;
    });
    const olderRead = page.waitForResponse((response) => {
      const url = new URL(response.url());
      return (
        response.request().method() === "GET" &&
        url.pathname === `/api/rooms/${room.roomId}` &&
        url.searchParams.has("cursor")
      );
    });
    await older.click();
    expect((await olderRead).status()).toBe(423);

    await expect(
      page.getByRole("heading", { name: "Reload this room to continue." }),
    ).toBeVisible();
    await expect(page.getByText(visibleText, { exact: true })).toHaveCount(0);
    await expect(page.getByLabel("Message the room")).toHaveCount(0);
    await expect(older).toHaveCount(0);
    await expect(page.getByLabel("Preserved unsent draft")).toHaveCount(0);
    await expect(page.getByText(draftText, { exact: false })).toHaveCount(0);
    expect(await readSavedDraft()).toBe(draftText);

    const navigation = page.waitForResponse((response) => {
      const request = response.request();
      return (
        request.isNavigationRequest() &&
        new URL(response.url()).pathname === `/rooms/${room.roomId}`
      );
    });
    await page.getByRole("link", { name: "Reload room" }).click();
    expect((await navigation).status()).toBe(200);
    await expect(
      page.getByRole("heading", { name: "This shared space is unavailable." }),
    ).toBeVisible();
    await expect(page.getByText(visibleText, { exact: true })).toHaveCount(0);
    await expect(page.getByText(draftText, { exact: false })).toHaveCount(0);
    expect(await readSavedDraft()).toBe(draftText);
    await expect(
      page.getByRole("link", { name: "Continue in your private companion" }),
    ).toHaveAttribute("href", "/private");
    await expect(
      page.getByRole("link", { name: "Continue in your private companion" }),
    ).toBeVisible();
    expect(messageRequests).toBe(0);
    expect(aiRequests).toBe(0);
  } finally {
    await Promise.all([maya.close(), daniel.close()]);
  }
});
