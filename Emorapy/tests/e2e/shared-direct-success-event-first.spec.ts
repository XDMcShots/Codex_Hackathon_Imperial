import { expect, test } from "@playwright/test";

import type { RoomReadModel } from "@/shared/contracts/room";

import {
  createActiveRoom,
  enableMention,
  startSession,
} from "./support/active-room";

test("[EMO-ACTIVE-067] direct Mention success resolves status when its event arrives before the response", async ({
  baseURL,
  browser,
}) => {
  test.setTimeout(90_000);
  if (!baseURL) throw new Error("Playwright base URL is required.");
  const identity = `direct_success_event_${Date.now()}`;
  const maya = await browser.newContext({ baseURL });
  const daniel = await browser.newContext({ baseURL });
  const page = await maya.newPage();
  const other = await daniel.newPage();
  let releaseResponse = () => {};
  try {
    await Promise.all([
      startSession(page, "Maya"),
      startSession(other, "Daniel"),
    ]);
    const { caseId } = await createActiveRoom(maya, daniel, identity);
    const roomId = await enableMention(maya, daniel, caseId, identity);
    const roomResponse = await maya.request.get(`/api/rooms/${roomId}`);
    expect(roomResponse.status()).toBe(200);
    const room = (await roomResponse.json()).data as RoomReadModel;
    const me = await maya.request.get("/api/me");
    expect(me.status()).toBe(200);
    const principalId = (await me.json()).data.id as string;
    const mentionId = crypto.randomUUID();
    const mention = await maya.request.post(`/api/rooms/${roomId}/messages`, {
      headers: {
        "Idempotency-Key": `${identity}_request`,
        "X-Emorapy-Expected-Principal": principalId,
      },
      data: {
        text: "@Emorapy, help us compare these fictional options.",
        clientMessageId: mentionId,
        expectedRoomVersion: room.roomVersion,
        facilitatorRequested: true,
        requestKind: "direct_conversation",
      },
    });
    expect(mention.status()).toBe(200);
    await page.addInitScript(() => {
      class ControlledEventSource extends EventTarget {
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
          });
          (
            window as unknown as { testRoomEventSource: EventTarget }
          ).testRoomEventSource = this;
        }
        close() {
          this.readyState = 2;
        }
      }
      Object.defineProperty(window, "EventSource", {
        value: ControlledEventSource,
      });
    });
    await page.goto(`/rooms/${roomId}`);
    const status = page
      .locator(`article[data-message-id="${mentionId}"]`)
      .getByLabel("AI response status");
    await expect(status).toHaveAttribute(
      "data-ai-request-status",
      "not_started",
    );
    await expect
      .poll(() =>
        page.evaluate(() =>
          Boolean(
            (window as unknown as { testRoomEventSource?: EventTarget })
              .testRoomEventSource,
          ),
        ),
      )
      .toBe(true);

    let posts = 0;
    let failedHeads = 0;
    let rejectHeads = true;
    let heldResult: {
      roomVersion: number;
      message: { id: string; text: string };
    } | null = null;
    const responseGate = new Promise<void>((resolve) => {
      releaseResponse = resolve;
    });
    await page.route(`**/api/cases/${caseId}/interventions`, async (route) => {
      posts += 1;
      const actual = await route.fetch();
      expect(actual.status()).toBe(200);
      heldResult = (await actual.json()).data;
      await responseGate;
      await route.fulfill({ response: actual });
    });
    await page.route(
      (url) =>
        url.pathname === `/api/rooms/${roomId}` &&
        !url.searchParams.has("cursor"),
      async (route) => {
        if (!rejectHeads) return route.continue();
        failedHeads += 1;
        await route.fulfill({
          status: 500,
          json: { error: { code: "internal_failure" } },
        });
      },
    );
    const responsePromise = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname ===
          `/api/cases/${caseId}/interventions`,
    );
    await page.getByRole("button", { name: "Resume AI response" }).click();
    await expect.poll(() => heldResult).not.toBeNull();
    const result = heldResult!;
    const savedResponse = await maya.request.get(`/api/rooms/${roomId}`);
    expect(savedResponse.status()).toBe(200);
    const saved = (await savedResponse.json()).data as RoomReadModel;
    expect(saved.roomVersion).toBe(result.roomVersion);
    const savedReply = saved.messages.find(
      (message) => message.id === result.message.id,
    );
    expect(savedReply).toMatchObject({
      authorType: "shared_facilitator",
      text: result.message.text,
    });
    await page.evaluate(
      ({ caseId, eventCursor, roomVersion, message }) => {
        const source = (
          window as unknown as { testRoomEventSource: EventTarget }
        ).testRoomEventSource;
        source.dispatchEvent(
          new MessageEvent("room.message_committed", {
            data: JSON.stringify({
              eventId: crypto.randomUUID(),
              eventType: "room.message_committed",
              occurredAt: message.createdAt,
              caseId,
              caseVersion: roomVersion,
              cursor: eventCursor,
              payloadSchemaVersion: 1,
              payload: { message },
            }),
          }),
        );
      },
      {
        caseId,
        eventCursor: saved.eventCursor,
        roomVersion: saved.roomVersion,
        message: savedReply!,
      },
    );
    await expect.poll(() => failedHeads).toBeGreaterThan(0);
    await expect(
      page.getByText(result.message.text, { exact: true }),
    ).not.toBeVisible();
    releaseResponse();
    expect((await responsePromise).status()).toBe(200);
    // A committed reply cannot override a failed current-authority read.
    await expect(
      page.getByText(result.message.text, { exact: true }),
    ).not.toBeVisible();
    expect(posts).toBe(1);
    rejectHeads = false;
    await expect(
      page.getByText(result.message.text, { exact: true }),
    ).toBeVisible();
    await expect(status).toHaveAttribute(
      "data-ai-request-status",
      "recorded_unverified",
    );
    await page
      .getByRole("button", { name: "Check AI response", exact: true })
      .click();
    await expect(status).toHaveCount(0);
    await expect(
      page.getByText(result.message.text, { exact: true }),
    ).toHaveCount(1);
    expect(posts).toBe(1);
    await expect(
      page.getByRole("button", { name: "Resume AI response" }),
    ).toHaveCount(0);
  } finally {
    releaseResponse();
    await Promise.all([maya.close(), daniel.close()]);
  }
});
