import { expect, test } from "@playwright/test";

import type { RoomReadModel } from "@/shared/contracts/room";

import {
  createActiveRoom,
  enableMention,
  startSession,
} from "./support/active-room";
import { openDetailsPath } from "./support/details-card";

test("[EMO-ACTIVE-067] a mismatched synthetic Frame is not exposed while saved readback is pending", async ({
  baseURL,
  browser,
}) => {
  test.setTimeout(90_000);
  if (!baseURL) throw new Error("Playwright base URL is required.");
  const identity = `frame_mismatch_${Date.now()}`;
  const maya = await browser.newContext({
    baseURL,
    viewport: { width: 390, height: 844 },
  });
  const daniel = await browser.newContext({ baseURL });
  const page = await maya.newPage();
  const other = await daniel.newPage();
  let releaseOldRead = () => {};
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
      const originalJson = Response.prototype.json;
      Response.prototype.json = async function () {
        const body = await originalJson.call(this);
        if (body?.testFrameMismatch === true) {
          (
            window as unknown as { testFrameMismatchRead: boolean }
          ).testFrameMismatchRead = true;
        }
        return body;
      };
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

    const existingHuman = "Fictional human message before the summary.";
    const draft = "Fictional draft while the summary is being checked.";
    const composer = page.getByLabel("Message the room");
    await composer.fill(existingHuman);
    await page.getByRole("button", { name: "Send message" }).click();
    await expect(
      page
        .getByLabel("Room messages")
        .getByText(existingHuman, { exact: true }),
    ).toBeVisible();
    await expect(composer).toHaveValue("");
    await expect(
      page.getByRole("button", { name: "Send message" }),
    ).toBeDisabled();
    await composer.fill(draft);

    let oldReadCaptured = false;
    let framePosts = 0;
    let frameSaved = false;
    let failedReads = 0;
    let savedFrame: NonNullable<RoomReadModel["sharedFrame"]> | null = null;
    const gate = new Promise<void>((resolve) => {
      releaseOldRead = resolve;
    });
    await page.route(`**/api/cases/${caseId}/frames/runs`, async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      framePosts += 1;
      const response = await route.fetch();
      expect(response.status()).toBe(200);
      const result = await response.json();
      savedFrame = result.data.frame;
      expect(savedFrame).toBeTruthy();
      frameSaved = true;
      await route.fulfill({ response, json: result });
    });
    await page.route(
      (url) =>
        url.pathname === `/api/rooms/${roomId}` &&
        !url.searchParams.has("cursor"),
      async (route) => {
        if (!oldReadCaptured && !frameSaved) {
          const response = await route.fetch();
          expect(response.status()).toBe(200);
          const payload = await response.json();
          expect(payload.data.sharedFrame).toBeNull();
          oldReadCaptured = true;
          await gate;
          if (!savedFrame) throw new Error("Expected saved fictional Frame.");
          // This is deliberately synthetic. The purpose is to verify that an
          // older, mismatching projection cannot become actionable in the hold.
          payload.data.sharedFrame = {
            ...savedFrame,
            id: crypto.randomUUID(),
            frame: {
              ...savedFrame.frame,
              summary: "Fictional mismatched stale summary must stay hidden.",
            },
          };
          payload.testFrameMismatch = true;
          await route.fulfill({ response, json: payload });
          return;
        }
        if (frameSaved) {
          failedReads += 1;
          return route.fulfill({
            status: 500,
            json: { error: { code: "internal_failure" } },
          });
        }
        return route.continue();
      },
    );

    await openDetailsPath(page, "Room settings");
    const oldResponse = page.waitForResponse((response) => {
      const url = new URL(response.url());
      return (
        response.request().method() === "GET" &&
        url.pathname === `/api/rooms/${roomId}` &&
        !url.searchParams.has("cursor") &&
        response.status() === 200
      );
    });
    await page.getByRole("button", { name: "Refresh messages" }).click();
    await expect.poll(() => oldReadCaptured).toBe(true);
    await page.keyboard.press("Escape");
    await openDetailsPath(
      page,
      "Context & AI settings",
      "Emorapy in this Room",
      "What a shared summary uses",
    );
    await page
      .getByRole("button", { name: "Prepare a shared summary" })
      .click();
    await expect.poll(() => frameSaved && failedReads > 0).toBe(true);
    await expect(
      page.getByText("The shared summary was saved.", { exact: false }),
    ).toBeVisible();
    expect(framePosts).toBe(1);
    await page.keyboard.press("Escape");
    releaseOldRead();
    expect((await oldResponse).status()).toBe(200);
    await page.waitForFunction(
      () =>
        Boolean(
          (window as unknown as { testFrameMismatchRead?: boolean })
            .testFrameMismatchRead,
        ),
      null,
      { timeout: 5_000 },
    );
    await page.evaluate(
      () =>
        new Promise<void>((resolve) => {
          requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
        }),
    );

    await expect(
      page
        .getByLabel("Room messages")
        .getByText(existingHuman, { exact: true }),
    ).toBeVisible();
    await expect(composer).toHaveValue(draft);
    await expect(
      page.getByLabel("Room messages").getByText("A shared summary is ready."),
    ).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "Open shared summary" }),
    ).toHaveCount(0);
    await expect(
      page.getByText("Fictional mismatched stale summary must stay hidden."),
    ).toHaveCount(0);
    expect(framePosts).toBe(1);
  } finally {
    releaseOldRead();
    await Promise.all([maya.close(), daniel.close()]);
  }
});
