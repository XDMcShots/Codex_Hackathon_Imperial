import { expect, test } from "@playwright/test";

import type { RoomReadModel } from "@/shared/contracts/room";

import {
  createActiveRoom,
  enableMention,
  startSession,
} from "./support/active-room";
import { openDetailsPath } from "./support/details-card";

test("[EMO-ACTIVE-067] a saved Shared Frame is not reported as absent when its readback fails", async ({
  baseURL,
  browser,
}) => {
  test.setTimeout(90_000);
  if (!baseURL) throw new Error("Playwright base URL is required.");
  const identity = `frame_saved_read_failure_${Date.now()}`;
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
    const roomId = await enableMention(maya, daniel, caseId, identity);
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
            (
              window as unknown as { testRoomStreamReady: boolean }
            ).testRoomStreamReady = true;
          });
        }
        close() {
          this.readyState = 2;
        }
      }
      Object.defineProperty(window, "EventSource", { value: HeldEventSource });
    });
    await page.goto(`/rooms/${roomId}`);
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
    const draft =
      "Fictional unsent draft during a shared summary read failure.";
    const composer = page.getByLabel("Message the room");
    await composer.fill(draft);

    let framePosts = 0;
    let frameSaved = false;
    let failReadback = true;
    let failedReads = 0;
    let savedFrameId = "";
    let receiptOperationId = "";
    await page.route(`**/api/cases/${caseId}/frames/runs`, async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      framePosts += 1;
      const response = await route.fetch();
      expect(response.status()).toBe(200);
      const result = await response.json();
      expect(result.receipt).toMatchObject({
        commandType: "shared_frame.generate",
        targetId: caseId,
        idempotencyStatus: "created",
      });
      savedFrameId = result.data.frame.id;
      receiptOperationId = result.receipt.operationId;
      expect(savedFrameId).toBeTruthy();
      expect(receiptOperationId).toBeTruthy();
      frameSaved = true;
      await route.fulfill({ response, json: result });
    });
    await page.route(
      (url) =>
        url.pathname === `/api/rooms/${roomId}` &&
        !url.searchParams.has("cursor"),
      async (route) => {
        if (!frameSaved || !failReadback) return route.continue();
        failedReads += 1;
        await route.fulfill({
          status: 500,
          json: { error: { code: "internal_failure" } },
        });
      },
    );
    await openDetailsPath(
      page,
      "Context & AI settings",
      "Emorapy in this Room",
      "What a shared summary uses",
    );
    await page
      .getByRole("button", { name: "Prepare a shared summary" })
      .click();
    await expect.poll(() => failedReads).toBe(1);
    await expect(
      page.getByText(
        "The shared summary was saved. Refresh messages in Room settings to see the latest conversation.",
        { exact: true },
      ),
    ).toBeVisible();
    await expect(
      page.getByText("The shared summary was not added."),
    ).toHaveCount(0);
    await expect(composer).toHaveValue(draft);
    await expect(
      page.getByRole("button", { name: /^Preparing .*shared summary/ }),
    ).toHaveCount(0);
    await expect(
      page.getByRole("button", {
        name: /^Prepare (?:a |a fresh )?shared summary$/,
        disabled: false,
      }),
    ).toHaveCount(0);
    expect(framePosts).toBe(1);

    const verified = await maya.request.get(`/api/rooms/${roomId}`);
    expect(verified.status()).toBe(200);
    const savedRoom = (await verified.json()).data as RoomReadModel;
    expect(savedRoom.sharedFrame?.id).toBe(savedFrameId);

    failReadback = false;
    await openDetailsPath(page, "Room settings");
    const refreshed = page.waitForResponse((response) => {
      const url = new URL(response.url());
      return (
        response.request().method() === "GET" &&
        url.pathname === `/api/rooms/${roomId}` &&
        !url.searchParams.has("cursor")
      );
    });
    await page.getByRole("button", { name: "Refresh messages" }).click();
    expect((await refreshed).status()).toBe(200);
    await page.keyboard.press("Escape");
    await expect(
      page.getByLabel("Room messages").getByText("A shared summary is ready."),
    ).toBeVisible();
    await expect(composer).toHaveValue(draft);
    expect(framePosts).toBe(1);
  } finally {
    await Promise.all([maya.close(), daniel.close()]);
  }
});
