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
  const currentResponse = await maya.request.get(`/api/rooms/${roomId}`);
  expect(currentResponse.status()).toBe(200);
  const current = (await currentResponse.json()).data as RoomReadModel;
  const frame = await maya.request.post(`/api/cases/${caseId}/frames/runs`, {
    headers: { "Idempotency-Key": `${identity}_frame` },
    data: {
      expectedRoomVersion: current.roomVersion,
      expectedCharterVersion: current.charter.version,
    },
  });
  expect(frame.status()).toBe(200);
  const framedResponse = await maya.request.get(`/api/rooms/${roomId}`);
  expect(framedResponse.status()).toBe(200);
  const framed = (await framedResponse.json()).data as RoomReadModel;
  const proposalResponse = await maya.request.post(
    `/api/rooms/${roomId}/charters`,
    {
      headers: { "Idempotency-Key": `${identity}_guide` },
      data: {
        mode: "guide",
        triggerIds: ["clarify_fact_perspective_boundary"],
        expectedRoomVersion: framed.roomVersion,
        expectedEffectiveCharterVersion: framed.charter.version,
        expectedPendingCharterVersion: null,
      },
    },
  );
  expect(proposalResponse.status()).toBe(200);
  const proposed = (await proposalResponse.json()).data as RoomReadModel;
  if (!proposed.pendingCharter) throw new Error("Expected a Guide proposal.");
  const approvedResponse = await daniel.request.post(
    `/api/rooms/${roomId}/charters/${proposed.pendingCharter.version}/decisions`,
    {
      headers: { "Idempotency-Key": `${identity}_guide_approve` },
      data: {
        decision: "approve",
        expectedRoomVersion: proposed.roomVersion,
        expectedEffectiveCharterVersion: proposed.charter.version,
        expectedPendingCharterVersion: proposed.pendingCharter.version,
      },
    },
  );
  expect(approvedResponse.status()).toBe(200);
  return {
    caseId,
    roomId,
    room: (await approvedResponse.json()).data as RoomReadModel,
  };
}

test("[EMO-ACTIVE-067] a delayed Guide 204 does not replace a decisive same-source readback", async ({
  baseURL,
  browser,
}) => {
  test.setTimeout(90_000);
  if (!baseURL) throw new Error("Playwright base URL is required.");
  const identity = `guide_delayed_terminal_${Date.now()}`;
  const maya = await browser.newContext({
    baseURL,
    viewport: { width: 390, height: 844 },
  });
  const daniel = await browser.newContext({ baseURL });
  const page = await maya.newPage();
  const other = await daniel.newPage();
  let releaseGuide = () => {};
  try {
    await Promise.all([
      startSession(page, "Maya"),
      startSession(other, "Daniel"),
    ]);
    const { caseId, roomId, room } = await createGuideRoom(
      maya,
      daniel,
      identity,
    );
    const me = await maya.request.get("/api/me");
    expect(me.status()).toBe(200);
    const principalId = (await me.json()).data.id as string;
    const selectedId = crypto.randomUUID();
    const source = await maya.request.post(`/api/rooms/${roomId}/messages`, {
      headers: {
        "Idempotency-Key": `${identity}_source`,
        "X-Emorapy-Expected-Principal": principalId,
      },
      data: {
        text: "Fictional source for delayed Guide response.",
        clientMessageId: selectedId,
        expectedRoomVersion: room.roomVersion,
        facilitatorRequested: false,
      },
    });
    expect(source.status()).toBe(200);
    const sourceRoom = (await source.json()).data as RoomReadModel;
    const mentionId = crypto.randomUUID();
    const mention = await maya.request.post(`/api/rooms/${roomId}/messages`, {
      headers: {
        "Idempotency-Key": `${identity}_request`,
        "X-Emorapy-Expected-Principal": principalId,
      },
      data: {
        text: "@Emorapy, help us clarify this selected message.",
        clientMessageId: mentionId,
        expectedRoomVersion: sourceRoom.roomVersion,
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
      Object.defineProperty(window, "EventSource", { value: HeldEventSource });
      const originalFetch = window.fetch;
      window.fetch = async (...args) => {
        const response = await originalFetch(...args);
        const pathname = new URL(response.url, window.location.href).pathname;
        if (
          pathname.endsWith("/interventions/guide") &&
          response.status === 204
        ) {
          (window as unknown as Record<string, unknown>).__guide204Delivered =
            true;
        }
        return response;
      };
    });
    await page.goto(`/rooms/${roomId}`);
    const resume = page.getByRole("button", { name: "Resume AI response" });
    await expect(resume).toBeVisible();
    const draft = "Fictional draft during delayed Guide response.";
    const composer = page.getByLabel("Message the room");
    await composer.fill(draft);

    let guidePosts = 0;
    let terminalReady = false;
    const guideGate = new Promise<void>((resolve) => {
      releaseGuide = resolve;
    });
    await page.route(
      `**/api/cases/${caseId}/interventions/guide`,
      async (route) => {
        if (route.request().method() !== "POST") return route.continue();
        guidePosts += 1;
        const response = await route.fetch({
          headers: {
            ...route.request().headers(),
            "X-Emorapy-Fake-Outcome": "invalid_schema",
          },
        });
        expect(response.status()).toBe(204);
        terminalReady = true;
        await guideGate;
        return route.fulfill({ response });
      },
    );
    const guideResponse = page.waitForResponse((response) => {
      return (
        response.request().method() === "POST" &&
        new URL(response.url()).pathname ===
          `/api/cases/${caseId}/interventions/guide`
      );
    });
    await resume.click();
    await expect.poll(() => terminalReady, { timeout: 10_000 }).toBe(true);

    const authoritative = await maya.request.get(`/api/rooms/${roomId}`);
    expect(authoritative.status()).toBe(200);
    const terminalRoom = (await authoritative.json()).data as RoomReadModel;
    expect(
      terminalRoom.messages.find((message) => message.id === mentionId),
    ).toMatchObject({
      facilitatorRequestKind: "selected_message_clarification",
      facilitatorRequestRecoverable: false,
      facilitatorRequestStatus: "withheld",
    });

    await openDetailsPath(page, "Room settings");
    const refreshed = page.waitForResponse((response) => {
      const url = new URL(response.url());
      return (
        response.request().method() === "GET" &&
        url.pathname === `/api/rooms/${roomId}` &&
        !url.searchParams.has("cursor")
      );
    });
    const refresh = page.getByRole("button", { name: "Refresh messages" });
    await refresh.click();
    expect((await refreshed).status()).toBe(200);
    await expect(refresh).toBeEnabled();
    await page.keyboard.press("Escape");
    const status = page
      .locator(`article[data-message-id="${mentionId}"]`)
      .getByLabel("AI response status");
    await expect(status).toHaveAttribute("data-ai-request-status", "withheld");
    await expect(resume).toHaveCount(0);
    await expect(composer).toHaveValue(draft);

    releaseGuide();
    expect((await guideResponse).status()).toBe(204);
    await page.waitForFunction(
      () => (window as unknown as Record<string, unknown>).__guide204Delivered,
      null,
      { timeout: 5_000 },
    );
    await page.evaluate(
      () =>
        new Promise<void>((resolve) => {
          requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
        }),
    );
    await expect(status).toHaveAttribute("data-ai-request-status", "withheld");
    await expect(
      page.getByRole("button", { name: "Check AI response" }),
    ).toHaveCount(0);
    await expect(resume).toHaveCount(0);
    await expect(composer).toHaveValue(draft);
    expect(guidePosts).toBe(1);
  } finally {
    releaseGuide();
    await Promise.all([maya.close(), daniel.close()]);
  }
});
