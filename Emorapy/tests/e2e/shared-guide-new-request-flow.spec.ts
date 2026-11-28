import { expect, test } from "@playwright/test";

import type { RoomReadModel } from "@/shared/contracts/room";

import {
  createActiveRoom,
  enableMention,
  startSession,
} from "./support/active-room";

test("[EMO-ACTIVE-069] a new Guide request commits the human message then dispatches its exact source once", async ({
  baseURL,
  browser,
}) => {
  test.setTimeout(90_000);
  if (!baseURL) throw new Error("Playwright base URL is required.");
  const identity = `guide_new_request_${Date.now()}`;
  const maya = await browser.newContext({
    baseURL,
    viewport: { width: 390, height: 844 },
  });
  const daniel = await browser.newContext({ baseURL });
  const page = await maya.newPage();
  const partnerPage = await daniel.newPage();
  try {
    await Promise.all([
      startSession(page, "Maya"),
      startSession(partnerPage, "Daniel"),
    ]);
    const { caseId } = await createActiveRoom(maya, daniel, identity);
    const roomId = await enableMention(maya, daniel, caseId, identity);
    const initialResponse = await maya.request.get(`/api/rooms/${roomId}`);
    expect(initialResponse.status()).toBe(200);
    const initial = (await initialResponse.json()).data as RoomReadModel;
    const frame = await maya.request.post(`/api/cases/${caseId}/frames/runs`, {
      headers: { "Idempotency-Key": `${identity}_frame` },
      data: {
        expectedRoomVersion: initial.roomVersion,
        expectedCharterVersion: initial.charter.version,
      },
    });
    expect(frame.status()).toBe(200);
    const framedResponse = await maya.request.get(`/api/rooms/${roomId}`);
    expect(framedResponse.status()).toBe(200);
    const framed = (await framedResponse.json()).data as RoomReadModel;
    const proposal = await maya.request.post(`/api/rooms/${roomId}/charters`, {
      headers: { "Idempotency-Key": `${identity}_guide` },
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
    const approved = (await approvedResponse.json()).data as RoomReadModel;
    const actorResponse = await maya.request.get("/api/me");
    const partnerResponse = await daniel.request.get("/api/me");
    expect(actorResponse.status()).toBe(200);
    expect(partnerResponse.status()).toBe(200);
    const actorId = (await actorResponse.json()).data.id as string;
    const partnerId = (await partnerResponse.json()).data.id as string;
    const selectedId = crypto.randomUUID();
    const selectedText = "I felt uncertain when our fictional plan changed.";
    const selected = await daniel.request.post(
      `/api/rooms/${roomId}/messages`,
      {
        headers: {
          "Idempotency-Key": `${identity}_selected`,
          "X-Emorapy-Expected-Principal": partnerId,
        },
        data: {
          text: selectedText,
          clientMessageId: selectedId,
          expectedRoomVersion: approved.roomVersion,
          facilitatorRequested: false,
        },
      },
    );
    expect(selected.status()).toBe(200);

    await page.addInitScript(() => {
      class HeldEventSource extends EventTarget {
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
    const source = page.locator(`article[data-message-id="${selectedId}"]`);
    await expect(source).toContainText(selectedText);
    let humanPosts = 0;
    let guidePosts = 0;
    let directPosts = 0;
    let humanBody: Record<string, unknown> | null = null;
    let guideBody: Record<string, unknown> | null = null;
    let humanExpectedActor: string | undefined;
    page.on("request", (request) => {
      if (request.method() !== "POST") return;
      const pathname = new URL(request.url()).pathname;
      if (pathname === `/api/rooms/${roomId}/messages`) {
        humanPosts++;
        humanBody = request.postDataJSON();
        humanExpectedActor = request.headers()["x-emorapy-expected-principal"];
      } else if (pathname === `/api/cases/${caseId}/interventions/guide`) {
        guidePosts++;
        guideBody = request.postDataJSON();
      } else if (pathname === `/api/cases/${caseId}/interventions`) {
        directPosts++;
      }
    });
    await source.getByRole("button", { name: "Clarify with Emorapy" }).click();
    await expect(page.getByLabel("Message the room")).toHaveValue(
      "@Emorapy, help us clarify this selected message.",
    );
    const humanResponse = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname === `/api/rooms/${roomId}/messages`,
    );
    const guideResponse = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname ===
          `/api/cases/${caseId}/interventions/guide`,
    );
    await page
      .getByRole("button", { name: "Send message", exact: true })
      .click();
    const human = await humanResponse;
    expect(human.status()).toBe(200);
    const humanPayload = await human.json();
    expect(humanExpectedActor).toBe(actorId);
    expect(humanBody).toMatchObject({
      text: "@Emorapy, help us clarify this selected message.",
      facilitatorRequested: true,
      requestKind: "selected_message_clarification",
      replyTo: { messageId: selectedId, messageVersion: 1 },
    });
    const humanId = humanPayload.receipt.targetId as string;
    expect(humanPayload.receipt).toMatchObject({
      commandType: "room_message.send",
      idempotencyStatus: "created",
      targetId: (humanBody as unknown as { clientMessageId: string })
        .clientMessageId,
    });
    expect(
      humanPayload.data.messages.find(
        (message: { id: string }) => message.id === humanId,
      ),
    ).toMatchObject({
      id: humanId,
      authorType: "human",
      authorUserId: actorId,
      facilitatorRequestKind: "selected_message_clarification",
    });

    const guide = await guideResponse;
    expect(guide.status()).toBe(200);
    const result = (await guide.json()).data as {
      message: { id: string; text: string; authorType: string };
    };
    expect(guideBody).toMatchObject({
      directMentionMessageId: humanId,
      selectedMessageId: selectedId,
      expectedRoomVersion: humanPayload.data.roomVersion,
      expectedCharterVersion: approved.charter.version,
    });
    expect(result.message.authorType).toBe("shared_facilitator");
    await expect(
      page.locator(`article[data-message-id="${humanId}"]`),
    ).toBeVisible();
    await expect(
      page
        .getByLabel("Room messages", { exact: true })
        .getByText(result.message.text, { exact: true }),
    ).toBeVisible();
    expect(humanPosts).toBe(1);
    expect(guidePosts).toBe(1);
    expect(directPosts).toBe(0);
    const authoritative = await maya.request.get(`/api/rooms/${roomId}`);
    expect(authoritative.status()).toBe(200);
    const room = (await authoritative.json()).data as RoomReadModel;
    expect(
      room.messages.filter((message) => message.id === humanId),
    ).toHaveLength(1);
    expect(
      room.messages.filter((message) => message.id === result.message.id),
    ).toHaveLength(1);
  } finally {
    await Promise.all([maya.close(), daniel.close()]);
  }
});
