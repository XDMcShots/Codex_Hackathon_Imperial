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
  const before = await maya.request.get(`/api/rooms/${roomId}`);
  expect(before.status()).toBe(200);
  const current = (await before.json()).data as RoomReadModel;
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

test("[EMO-ACTIVE-067] an inconclusive Guide request does not offer an older-source recovery hint", async ({
  baseURL,
  browser,
}) => {
  test.setTimeout(120_000);
  if (!baseURL) throw new Error("Playwright base URL is required.");
  const identity = `guide_held_older_${Date.now()}`;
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
    const { caseId, roomId, room } = await createGuideRoom(
      maya,
      daniel,
      identity,
    );
    const me = await maya.request.get("/api/me");
    expect(me.status()).toBe(200);
    const principalId = (await me.json()).data.id as string;
    const selectedId = crypto.randomUUID();
    const selectedText = "Fictional selected message in older Room history.";
    let roomVersion = room.roomVersion;
    for (let index = 0; index < 52; index += 1) {
      const response = await maya.request.post(
        `/api/rooms/${roomId}/messages`,
        {
          headers: {
            "Idempotency-Key": `${identity}_message_${index}`,
            "X-Emorapy-Expected-Principal": principalId,
          },
          data: {
            text:
              index === 0 ? selectedText : `Fictional later message ${index}.`,
            clientMessageId: index === 0 ? selectedId : crypto.randomUUID(),
            expectedRoomVersion: roomVersion,
            facilitatorRequested: false,
          },
        },
      );
      expect(response.status()).toBe(200);
      roomVersion = ((await response.json()).data as RoomReadModel).roomVersion;
    }
    const mentionId = crypto.randomUUID();
    const mention = await maya.request.post(`/api/rooms/${roomId}/messages`, {
      headers: {
        "Idempotency-Key": `${identity}_request`,
        "X-Emorapy-Expected-Principal": principalId,
      },
      data: {
        text: "@Emorapy, help us clarify this selected message.",
        clientMessageId: mentionId,
        expectedRoomVersion: roomVersion,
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
    });
    await page.goto(`/rooms/${roomId}`);
    const hint = page.getByText(
      "The selected message is not in this view. Check the conversation history before resuming.",
      { exact: true },
    );
    await expect(page.getByText(selectedText, { exact: true })).toHaveCount(0);
    await expect(hint).toBeVisible();
    await page.getByRole("button", { name: "Load older messages" }).click();
    await expect(page.getByText(selectedText, { exact: true })).toBeVisible();
    const resume = page.getByRole("button", { name: "Resume AI response" });
    await expect(resume).toBeVisible();

    let guidePosts = 0;
    await page.route(
      `**/api/cases/${caseId}/interventions/guide`,
      async (route) => {
        if (route.request().method() !== "POST") return route.continue();
        guidePosts += 1;
        return route.fulfill({ status: 204 });
      },
    );
    const reply = page.waitForResponse((response) => {
      return (
        response.request().method() === "POST" &&
        new URL(response.url()).pathname ===
          `/api/cases/${caseId}/interventions/guide`
      );
    });
    await resume.click();
    expect((await reply).status()).toBe(204);
    await expect(resume).toHaveCount(0);
    const draft = "Fictional unsent message after inconclusive Guide.";
    const composer = page.getByLabel("Message the room");
    await composer.fill(draft);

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
    await expect(page.getByText(selectedText, { exact: true })).toHaveCount(0);
    await expect(hint).toHaveCount(0);
    await expect(resume).toHaveCount(0);
    await expect(composer).toHaveValue(draft);
    expect(guidePosts).toBe(1);
    await page.getByRole("button", { name: "Send message" }).click();
    await expect(
      page.getByLabel("Room messages").getByText(draft, { exact: true }),
    ).toBeVisible();
    expect(guidePosts).toBe(1);
  } finally {
    await Promise.all([maya.close(), daniel.close()]);
  }
});
