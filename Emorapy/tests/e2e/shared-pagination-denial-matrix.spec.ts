import { expect, test } from "@playwright/test";

import type { RoomReadModel } from "@/shared/contracts/room";

import { createActiveRoom, startSession } from "./support/active-room";

test("[EMO-ACTIVE-068] older-page denial responses preserve scoped recovery", async ({
  baseURL,
  browser,
}) => {
  test.setTimeout(120_000);
  if (!baseURL) throw new Error("Playwright base URL is required.");

  const identity = `shared_page_denial_matrix_${Date.now()}`;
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
    const draft = "Fictional same-actor draft through denied Room reads.";
    const olderText = "Fictional oldest message in the denial matrix.";
    const latestText = "Fictional latest message in the denial matrix.";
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
                  ? latestText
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

    await page.addInitScript(() => {
      class HeldEventSource extends EventTarget {
        onopen = null;
        onerror = null;
        close() {}
      }
      Object.defineProperty(window, "EventSource", { value: HeldEventSource });
    });
    await page.goto(`/rooms/${room.roomId}`);
    await expect(page.getByText(latestText, { exact: true })).toBeVisible();
    await page.getByLabel("Message the room").fill(draft);
    const storageKey = `emorapy:room-draft:v1:${mayaId}:${room.roomId}`;
    await expect
      .poll(() =>
        page.evaluate((key) => {
          const value = window.sessionStorage.getItem(key);
          return value ? JSON.parse(value).text : null;
        }, storageKey),
      )
      .toBe(draft);

    // These responses exercise client classification, not real lifecycle changes.
    const responses = [
      { status: 404, code: "not_found" },
      { status: 410, code: "relationship_unlinked" },
      { status: 410, code: "case_closed" },
      { status: 410, code: "expired" },
      { status: 500, code: "internal_failure" },
    ];
    let reads = 0;
    await page.route(
      (url) =>
        url.pathname === `/api/rooms/${room.roomId}` &&
        url.searchParams.has("cursor"),
      async (route) => {
        const next = responses[reads++];
        if (!next) return route.continue();
        return route.fulfill({
          status: next.status,
          json: { error: { code: next.code } },
        });
      },
    );

    const olderResponse = () =>
      page.waitForResponse((response) => {
        const url = new URL(response.url());
        return (
          response.request().method() === "GET" &&
          url.pathname === `/api/rooms/${room.roomId}` &&
          url.searchParams.has("cursor")
        );
      });
    for (const expected of responses.slice(0, 3)) {
      const response = olderResponse();
      await page.getByRole("button", { name: "Load older messages" }).click();
      expect((await response).status()).toBe(expected.status);
      await expect(
        page.getByRole("heading", { name: "Reload this room to continue." }),
      ).toBeVisible();
      await expect(page.getByText(latestText, { exact: true })).toHaveCount(0);
      await expect(page.getByLabel("Message the room")).toHaveCount(0);
      await expect(page.getByLabel("Preserved unsent draft")).toHaveCount(0);
      const reload = page.waitForResponse((result) => {
        const request = result.request();
        return (
          request.isNavigationRequest() &&
          new URL(result.url()).pathname === `/rooms/${room.roomId}`
        );
      });
      await page.getByRole("link", { name: "Reload room" }).click();
      expect((await reload).status()).toBe(200);
      const currentMe = await maya.request.get("/api/me");
      expect(currentMe.status()).toBe(200);
      expect((await currentMe.json()).data.id).toBe(mayaId);
      await expect(page.getByLabel("Message the room")).toHaveValue(draft);
      await expect(page.getByText(latestText, { exact: true })).toBeVisible();
    }

    for (const expected of responses.slice(3)) {
      const response = olderResponse();
      const button = page.getByRole("button", { name: "Load older messages" });
      await button.click();
      expect((await response).status()).toBe(expected.status);
      await expect(page.getByText("The room could not refresh.")).toBeVisible();
      await expect(button).toBeEnabled();
      await expect(page.getByLabel("Message the room")).toHaveValue(draft);
      await expect(page.getByText(latestText, { exact: true })).toBeVisible();
    }
    const recovered = olderResponse();
    await page.getByRole("button", { name: "Load older messages" }).click();
    expect((await recovered).status()).toBe(200);
    await expect(page.getByText(olderText, { exact: true })).toBeVisible();
    await expect(page.getByLabel("Message the room")).toHaveValue(draft);
    expect(reads).toBe(6);
  } finally {
    await Promise.all([maya.close(), daniel.close()]);
  }
});
