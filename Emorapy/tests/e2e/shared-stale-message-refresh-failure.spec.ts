import { expect, test } from "@playwright/test";

import type { RoomReadModel } from "@/shared/contracts/room";

import { createActiveRoom, startSession } from "./support/active-room";
import { openDetailsPath } from "./support/details-card";

test("[EMO-ACTIVE-067] a stale human send with failed refresh preserves the draft and asks for refresh", async ({
  baseURL,
  browser,
}) => {
  test.setTimeout(90_000);
  if (!baseURL) throw new Error("Playwright base URL is required.");
  const identity = `stale_send_refresh_failure_${Date.now()}`;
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
    const initialResponse = await maya.request.get(`/api/cases/${caseId}/room`);
    expect(initialResponse.status()).toBe(200);
    const room = (await initialResponse.json()).data as RoomReadModel;
    await page.addInitScript(() => {
      class HeldEventSource extends EventTarget {
        onopen = null;
        onerror = null;
        constructor() {
          super();
          (
            window as unknown as { testRoomStreamReady: boolean }
          ).testRoomStreamReady = true;
        }
        close() {}
      }
      Object.defineProperty(window, "EventSource", { value: HeldEventSource });
    });
    await page.goto(`/rooms/${room.roomId}`);
    await expect
      .poll(() =>
        page.evaluate(() =>
          Boolean(
            (window as unknown as { testRoomStreamReady?: boolean })
              .testRoomStreamReady,
          ),
        ),
      )
      .toBe(true);
    const composer = page.getByLabel("Message the room");
    await expect(composer).toBeVisible();
    let messagePosts = 0;
    let aiPosts = 0;
    let refreshReads = 0;
    await page.route(`**/api/rooms/${room.roomId}/messages`, async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      messagePosts += 1;
      await route.fulfill({
        status: 409,
        json: {
          error: { code: "stale_version", message: "The Room changed." },
        },
      });
    });
    await page.route(
      (url) =>
        url.pathname === `/api/rooms/${room.roomId}` &&
        !url.searchParams.has("cursor"),
      async (route) => {
        refreshReads += 1;
        await route.fulfill({
          status: 500,
          json: { error: { code: "internal_failure" } },
        });
      },
    );
    page.on("request", (request) => {
      if (
        request.method() === "POST" &&
        new URL(request.url()).pathname.startsWith(
          `/api/cases/${caseId}/interventions`,
        )
      )
        aiPosts += 1;
    });
    const draft = "Fictional human draft retained after stale version.";
    await composer.fill(draft);
    const sendResponse = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname ===
          `/api/rooms/${room.roomId}/messages`,
    );
    await page.getByRole("button", { name: "Send message" }).click();
    expect((await sendResponse).status()).toBe(409);
    expect(refreshReads).toBe(0);
    await expect(composer).toHaveValue(draft);
    await expect(
      page
        .getByText(
          "Message was not sent. Retry the original message or discard it to continue.",
        )
        .first(),
    ).toBeVisible();
    await openDetailsPath(page, "Room settings");
    await page.getByRole("button", { name: "Refresh messages" }).click();
    await expect.poll(() => refreshReads).toBe(1);
    await page.getByRole("button", { name: "Close Room tools" }).click();
    await expect(composer).toHaveValue(draft);
    await expect(
      page.getByRole("button", { name: "Retry original message" }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Send message", exact: true }),
    ).toBeDisabled();
    expect(messagePosts).toBe(1);
    expect(aiPosts).toBe(0);
  } finally {
    await Promise.all([maya.close(), daniel.close()]);
  }
});
