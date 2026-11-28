import { expect, test, type BrowserContext } from "@playwright/test";

import type { RoomReadModel } from "@/shared/contracts/room";

import {
  createActiveRoom,
  enableMention,
  startSession,
} from "./support/active-room";
import { openDetailsPath } from "./support/details-card";

async function createGuideRoom(
  maya: BrowserContext,
  daniel: BrowserContext,
  identity: string,
) {
  const { caseId } = await createActiveRoom(maya, daniel, identity);
  const roomId = await enableMention(maya, daniel, caseId, identity);
  const beforeFrame = await maya.request.get(`/api/rooms/${roomId}`);
  expect(beforeFrame.status()).toBe(200);
  const initial = (await beforeFrame.json()).data as RoomReadModel;
  const frame = await maya.request.post(`/api/cases/${caseId}/frames/runs`, {
    headers: { "Idempotency-Key": `${identity}_frame` },
    data: {
      expectedRoomVersion: initial.roomVersion,
      expectedCharterVersion: initial.charter.version,
    },
  });
  expect(frame.status()).toBe(200);
  const afterFrame = await maya.request.get(`/api/rooms/${roomId}`);
  expect(afterFrame.status()).toBe(200);
  const framed = (await afterFrame.json()).data as RoomReadModel;
  const proposal = await maya.request.post(`/api/rooms/${roomId}/charters`, {
    headers: { "Idempotency-Key": `${identity}_proposal` },
    data: {
      mode: "guide",
      triggerIds: ["clarify_fact_perspective_boundary"],
      expectedRoomVersion: framed.roomVersion,
      expectedEffectiveCharterVersion: framed.charter.version,
      expectedPendingCharterVersion: null,
    },
  });
  expect(proposal.status()).toBe(200);
  const proposed = (await proposal.json()).data as RoomReadModel;
  if (!proposed.pendingCharter) throw new Error("Expected a Guide proposal.");
  const decision = await daniel.request.post(
    `/api/rooms/${roomId}/charters/${proposed.pendingCharter.version}/decisions`,
    {
      headers: { "Idempotency-Key": `${identity}_decision` },
      data: {
        decision: "approve",
        expectedRoomVersion: proposed.roomVersion,
        expectedEffectiveCharterVersion: proposed.charter.version,
        expectedPendingCharterVersion: proposed.pendingCharter.version,
      },
    },
  );
  expect(decision.status()).toBe(200);
  return {
    caseId,
    roomId,
    approved: (await decision.json()).data as RoomReadModel,
  };
}

for (const outcome of ["stale", "failure"] as const) {
  test(`[EMO-ACTIVE-067] Guide saved reply requires a safe recheck after ${outcome} readback`, async ({
    baseURL,
    browser,
  }) => {
    test.setTimeout(90_000);
    if (!baseURL) throw new Error("Playwright base URL is required.");
    const identity = `guide_saved_readback_${outcome}_${Date.now()}`;
    const maya = await browser.newContext({
      baseURL,
      viewport: { width: 390, height: 844 },
    });
    const daniel = await browser.newContext({ baseURL });
    const page = await maya.newPage();
    const other = await daniel.newPage();
    let releasePost = () => {};
    let releaseRead = () => {};
    try {
      await Promise.all([
        startSession(page, "Maya"),
        startSession(other, "Daniel"),
      ]);
      const { caseId, roomId, approved } = await createGuideRoom(
        maya,
        daniel,
        identity,
      );
      const me = await maya.request.get("/api/me");
      expect(me.status()).toBe(200);
      const principalId = (await me.json()).data.id as string;
      const selectedId = crypto.randomUUID();
      const selected = await maya.request.post(
        `/api/rooms/${roomId}/messages`,
        {
          headers: {
            "Idempotency-Key": `${identity}_selected`,
            "X-Emorapy-Expected-Principal": principalId,
          },
          data: {
            text: "I felt uncertain when the fictional plan changed.",
            clientMessageId: selectedId,
            expectedRoomVersion: approved.roomVersion,
            facilitatorRequested: false,
          },
        },
      );
      expect(selected.status()).toBe(200);
      const selectedRoom = (await selected.json()).data as RoomReadModel;
      const mentionId = crypto.randomUUID();
      const mention = await maya.request.post(`/api/rooms/${roomId}/messages`, {
        headers: {
          "Idempotency-Key": `${identity}_request`,
          "X-Emorapy-Expected-Principal": principalId,
        },
        data: {
          text: "@Emorapy, help us clarify this selected message.",
          clientMessageId: mentionId,
          expectedRoomVersion: selectedRoom.roomVersion,
          facilitatorRequested: true,
          requestKind: "selected_message_clarification",
          replyTo: { messageId: selectedId, messageVersion: 1 },
        },
      });
      expect(mention.status()).toBe(200);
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
            });
          }
          close() {
            this.readyState = 2;
          }
        }
        Object.defineProperty(window, "EventSource", {
          value: HeldEventSource,
        });
      });
      await page.goto(`/rooms/${roomId}`);
      await expect(
        page.getByRole("button", { name: "Resume AI response" }),
      ).toBeVisible();

      let posts = 0;
      let savedResult: {
        roomVersion: number;
        message: { id: string; text: string };
      } | null = null;
      const postGate = new Promise<void>((resolve) => {
        releasePost = resolve;
      });
      const readGate = new Promise<void>((resolve) => {
        releaseRead = resolve;
      });
      let phase: "normal" | "project" | "hold" | "failure" = "normal";
      let projected = false;
      let heldRoom: RoomReadModel | null = null;
      let failedReads = 0;
      await page.route(
        `**/api/cases/${caseId}/interventions/guide`,
        async (route) => {
          if (route.request().method() !== "POST") return route.continue();
          posts += 1;
          const response = await route.fetch();
          expect(response.status()).toBe(200);
          savedResult = (await response.json()).data;
          await postGate;
          return route.fulfill({ response });
        },
      );
      await page.route(
        (url) =>
          url.pathname === `/api/rooms/${roomId}` &&
          !url.searchParams.has("cursor"),
        async (route) => {
          if (phase === "normal") return route.continue();
          if (phase === "failure") {
            failedReads += 1;
            return route.fulfill({
              status: 500,
              json: { error: { code: "internal_failure" } },
            });
          }
          const response = await route.fetch();
          expect(response.status()).toBe(200);
          const payload = await response.json();
          if (phase === "project") {
            payload.data.messages = payload.data.messages.filter(
              (item: { id: string }) => item.id !== savedResult!.message.id,
            );
            projected = true;
            return route.fulfill({ response, json: payload });
          }
          heldRoom = payload.data as RoomReadModel;
          await readGate;
          return route.fulfill({ response, json: payload });
        },
      );

      await page.getByRole("button", { name: "Resume AI response" }).click();
      await expect.poll(() => savedResult).not.toBeNull();
      const result = savedResult!;
      const actualRoomResponse = await maya.request.get(`/api/rooms/${roomId}`);
      expect(actualRoomResponse.status()).toBe(200);
      const actualRoom = (await actualRoomResponse.json())
        .data as RoomReadModel;
      expect(actualRoom.roomVersion).toBe(result.roomVersion);
      expect(actualRoom.messages).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            id: result.message.id,
            text: result.message.text,
          }),
        ]),
      );

      // Simulate an incomplete client projection while keeping the real Room
      // version, so the saved response must use the readback fallback.
      phase = "project";
      await openDetailsPath(page, "Room settings");
      const projectionResponse = page.waitForResponse((response) => {
        const url = new URL(response.url());
        return (
          response.request().method() === "GET" &&
          url.pathname === `/api/rooms/${roomId}` &&
          !url.searchParams.has("cursor")
        );
      });
      await page.getByRole("button", { name: "Refresh messages" }).click();
      expect((await projectionResponse).status()).toBe(200);
      await expect.poll(() => projected).toBe(true);
      await expect(
        page.getByRole("button", { name: "Refresh messages" }),
      ).toBeEnabled();
      await page.keyboard.press("Escape");
      await expect(
        page.locator(`article[data-message-id="${result.message.id}"]`),
      ).toHaveCount(0);

      phase = outcome === "stale" ? "hold" : "failure";
      releasePost();
      if (outcome === "stale") {
        await expect.poll(() => heldRoom).not.toBeNull();
        const oldRoom = heldRoom!;
        expect(oldRoom.roomVersion).toBe(result.roomVersion);
        expect(
          oldRoom.messages.some((item) => item.id === result.message.id),
        ).toBe(true);
        const continuation =
          "A newer fictional human message during Guide readback.";
        await page.getByLabel("Message the room").fill(continuation);
        const savedHuman = page.waitForResponse(
          (response) =>
            response.request().method() === "POST" &&
            new URL(response.url()).pathname ===
              `/api/rooms/${roomId}/messages`,
        );
        await page.getByRole("button", { name: "Send message" }).click();
        expect((await savedHuman).status()).toBe(200);
        await expect(
          page
            .getByLabel("Room messages")
            .getByText(continuation, { exact: true }),
        ).toBeVisible();
        const oldReadResponse = page.waitForResponse((response) => {
          const url = new URL(response.url());
          return (
            response.request().method() === "GET" &&
            url.pathname === `/api/rooms/${roomId}` &&
            !url.searchParams.has("cursor")
          );
        });
        phase = "normal";
        releaseRead();
        expect((await oldReadResponse).status()).toBe(200);
        await expect(
          page.getByText(
            "The AI reply was saved. Refresh messages in Room settings to see the latest conversation.",
          ),
        ).toBeVisible();
        await expect(
          page
            .getByLabel("Room messages")
            .getByText(continuation, { exact: true }),
        ).toBeVisible();
      } else {
        await expect.poll(() => failedReads).toBe(1);
      }
      await expect(
        page.getByText(
          "The AI reply was saved. Refresh messages in Room settings to see the latest conversation.",
        ),
      ).toBeVisible();
      await expect(
        page.getByRole("button", { name: "Resume AI response" }),
      ).toHaveCount(0);
      expect(posts).toBe(1);
    } finally {
      releasePost();
      releaseRead();
      await Promise.all([maya.close(), daniel.close()]);
    }
  });
}

test("[EMO-ACTIVE-067] a stale-version Guide refresh does not replace a newer human message", async ({
  baseURL,
  browser,
}) => {
  test.setTimeout(90_000);
  if (!baseURL) throw new Error("Playwright base URL is required.");
  const identity = `guide_stale_refresh_${Date.now()}`;
  const maya = await browser.newContext({
    baseURL,
    viewport: { width: 390, height: 844 },
  });
  const daniel = await browser.newContext({ baseURL });
  const page = await maya.newPage();
  const other = await daniel.newPage();
  let releaseRead = () => {};
  try {
    await Promise.all([
      startSession(page, "Maya"),
      startSession(other, "Daniel"),
    ]);
    const { caseId, roomId, approved } = await createGuideRoom(
      maya,
      daniel,
      identity,
    );
    const me = await maya.request.get("/api/me");
    expect(me.status()).toBe(200);
    const principalId = (await me.json()).data.id as string;
    const selectedId = crypto.randomUUID();
    const selected = await maya.request.post(`/api/rooms/${roomId}/messages`, {
      headers: {
        "Idempotency-Key": `${identity}_selected`,
        "X-Emorapy-Expected-Principal": principalId,
      },
      data: {
        text: "A fictional message selected before a stale Guide response.",
        clientMessageId: selectedId,
        expectedRoomVersion: approved.roomVersion,
        facilitatorRequested: false,
      },
    });
    expect(selected.status()).toBe(200);
    const selectedRoom = (await selected.json()).data as RoomReadModel;
    const mentionId = crypto.randomUUID();
    const mention = await maya.request.post(`/api/rooms/${roomId}/messages`, {
      headers: {
        "Idempotency-Key": `${identity}_request`,
        "X-Emorapy-Expected-Principal": principalId,
      },
      data: {
        text: "@Emorapy, help us clarify this selected message.",
        clientMessageId: mentionId,
        expectedRoomVersion: selectedRoom.roomVersion,
        facilitatorRequested: true,
        requestKind: "selected_message_clarification",
        replyTo: { messageId: selectedId, messageVersion: 1 },
      },
    });
    expect(mention.status()).toBe(200);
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
          });
          (
            window as unknown as { testRoomEventSource: EventTarget }
          ).testRoomEventSource = this;
        }
        close() {
          this.readyState = 2;
        }
      }
      Object.defineProperty(window, "EventSource", { value: HeldEventSource });
    });
    await page.goto(`/rooms/${roomId}`);
    await expect(
      page.getByRole("button", { name: "Resume AI response" }),
    ).toBeVisible();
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

    let guidePosts = 0;
    let heldRoom: RoomReadModel | null = null;
    const readGate = new Promise<void>((resolve) => {
      releaseRead = resolve;
    });
    await page.route(
      `**/api/cases/${caseId}/interventions/guide`,
      async (route) => {
        if (route.request().method() !== "POST") return route.continue();
        guidePosts += 1;
        return route.fulfill({
          status: 409,
          json: { error: { code: "stale_version" } },
        });
      },
    );
    await page.route(
      (url) =>
        url.pathname === `/api/rooms/${roomId}` &&
        !url.searchParams.has("cursor"),
      async (route) => {
        if (guidePosts === 0) return route.continue();
        const response = await route.fetch();
        expect(response.status()).toBe(200);
        const payload = await response.json();
        heldRoom = payload.data as RoomReadModel;
        await readGate;
        return route.fulfill({ response, json: payload });
      },
    );
    const guideResponse = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname ===
          `/api/cases/${caseId}/interventions/guide`,
    );
    await page.getByRole("button", { name: "Resume AI response" }).click();
    expect((await guideResponse).status()).toBe(409);
    await expect.poll(() => heldRoom).not.toBeNull();
    const oldRoom = heldRoom as unknown as RoomReadModel;
    const continuation =
      "A newer fictional human message during Guide refresh.";
    expect(
      oldRoom.messages.some((message) => message.text === continuation),
    ).toBe(false);
    await page.getByLabel("Message the room").fill(continuation);
    const humanResponse = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname === `/api/rooms/${roomId}/messages`,
    );
    await page.getByRole("button", { name: "Send message" }).click();
    expect((await humanResponse).status()).toBe(200);
    await expect(
      page.getByLabel("Room messages").getByText(continuation, { exact: true }),
    ).toBeVisible();
    const saved = await maya.request.get(`/api/rooms/${roomId}`);
    expect(saved.status()).toBe(200);
    expect(
      ((await saved.json()).data as RoomReadModel).roomVersion,
    ).toBeGreaterThan(oldRoom.roomVersion);

    const oldResponse = page.waitForResponse((response) => {
      const url = new URL(response.url());
      return (
        response.request().method() === "GET" &&
        url.pathname === `/api/rooms/${roomId}` &&
        !url.searchParams.has("cursor")
      );
    });
    releaseRead();
    expect((await oldResponse).status()).toBe(200);
    await expect(
      page.getByText("The room changed while refreshing. Try again."),
    ).toBeVisible();
    await expect(
      page.getByLabel("Room messages").getByText(continuation, { exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Resume AI response" }),
    ).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "Check AI response" }),
    ).toBeVisible();
    expect(guidePosts).toBe(1);
  } finally {
    releaseRead();
    await Promise.all([maya.close(), daniel.close()]);
  }
});
