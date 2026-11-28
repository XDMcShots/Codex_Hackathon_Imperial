import { expect, test } from "@playwright/test";

import type { RoomReadModel } from "@/shared/contracts/room";

import {
  createActiveRoom,
  enableMention,
  startSession,
} from "./support/active-room";

test("[ACTIVE-067] a repeated Guide source gives clear feedback and preserves human chat", async ({
  baseURL,
  browser,
}) => {
  test.setTimeout(35_000);
  if (
    !baseURL ||
    process.env.APP_ENV !== "test" ||
    process.env.MODEL_PROVIDER !== "fake"
  ) {
    throw new Error("An isolated local fake test profile is required.");
  }
  const identity = `guide_existing_source_${Date.now()}`;
  const maya = await browser.newContext({ baseURL });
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
    const framed = (
      await (await maya.request.get(`/api/rooms/${roomId}`)).json()
    ).data as RoomReadModel;
    const charter = await maya.request.post(`/api/rooms/${roomId}/charters`, {
      headers: { "Idempotency-Key": `${identity}_guide` },
      data: {
        mode: "guide",
        triggerIds: ["clarify_fact_perspective_boundary"],
        expectedRoomVersion: framed.roomVersion,
        expectedEffectiveCharterVersion: framed.charter.version,
        expectedPendingCharterVersion: null,
      },
    });
    expect(charter.status()).toBe(200);
    const proposed = (await charter.json()).data as RoomReadModel;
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
    const approvedBody = await approvedResponse.json();
    expect(approvedResponse.status(), JSON.stringify(approvedBody)).toBe(200);
    const approved = approvedBody.data as RoomReadModel;
    const mayaId = (await (await maya.request.get("/api/me")).json()).data
      .id as string;
    const danielId = (await (await daniel.request.get("/api/me")).json()).data
      .id as string;
    const sourceId = crypto.randomUUID();
    const selected = await daniel.request.post(
      `/api/rooms/${roomId}/messages`,
      {
        headers: {
          "Idempotency-Key": `${identity}_source`,
          "X-Emorapy-Expected-Principal": danielId,
        },
        data: {
          text: "Fictional message selected for Guide clarification.",
          clientMessageId: sourceId,
          expectedRoomVersion: approved.roomVersion,
          facilitatorRequested: false,
        },
      },
    );
    expect(selected.status()).toBe(200);
    const selectedRoom = (await selected.json()).data as RoomReadModel;
    const firstInvocationId = crypto.randomUUID();
    const first = await maya.request.post(`/api/rooms/${roomId}/messages`, {
      headers: {
        "Idempotency-Key": `${identity}_first`,
        "X-Emorapy-Expected-Principal": mayaId,
      },
      data: {
        text: "@Emorapy, please clarify this fictional source.",
        clientMessageId: firstInvocationId,
        expectedRoomVersion: selectedRoom.roomVersion,
        facilitatorRequested: true,
        requestKind: "selected_message_clarification",
        replyTo: { messageId: sourceId, messageVersion: 1 },
      },
    });
    expect(first.status()).toBe(200);
    const firstRoom = (await first.json()).data as RoomReadModel;
    expect(
      firstRoom.messages.find((message) => message.id === firstInvocationId),
    ).toMatchObject({ facilitatorRequestStatus: "pending" });

    await page.addInitScript(() => {
      class OpenEventSource extends EventTarget {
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
      Object.defineProperty(window, "EventSource", { value: OpenEventSource });
    });
    await page.goto(`/rooms/${roomId}`);
    const source = page.locator(`article[data-message-id="${sourceId}"]`);
    const composer = page.getByLabel("Message the room");
    await source
      .getByRole("button", { name: "Clarify with Emorapy" })
      .click({ timeout: 8_000 });
    const draft = "@Emorapy, help us clarify this selected message.";
    await expect(composer).toHaveValue(draft);
    let guidePosts = 0;
    page.on("request", (request) => {
      if (
        request.method() === "POST" &&
        new URL(request.url()).pathname ===
          `/api/cases/${caseId}/interventions/guide`
      )
        guidePosts++;
    });
    const rejected = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname === `/api/rooms/${roomId}/messages`,
    );
    await page
      .getByRole("button", { name: "Send message", exact: true })
      .click();
    const rejection = await rejected;
    expect(rejection.status()).toBe(409);
    expect((await rejection.json()).error).toMatchObject({
      code: "invalid_transition",
      currentState: "guide_source_already_requested",
    });
    await expect(
      page.getByText(/already (?:been )?(?:requested|asked)/i).first(),
    ).toBeVisible();
    await expect(composer).toHaveValue(draft);
    await expect(
      page.getByText(/delivery could not be confirmed/i),
    ).toHaveCount(0);
    expect(guidePosts).toBe(0);

    const selectedEmorapy = page.getByRole("button", {
      name: "Emorapy selected",
    });
    if ((await selectedEmorapy.count()) > 0) await selectedEmorapy.click();
    const humanText = "A fictional human message continues the conversation.";
    await composer.fill(humanText);
    const sent = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname === `/api/rooms/${roomId}/messages`,
    );
    await page
      .getByRole("button", { name: "Send message", exact: true })
      .click();
    expect((await sent).status()).toBe(200);
    const sentHumanMessage = page
      .getByLabel("Room messages")
      .getByText(humanText, { exact: true });
    await expect(sentHumanMessage).toHaveCount(1);
    await expect(sentHumanMessage).toBeVisible();
    await expect(composer).toHaveValue("");
    expect(guidePosts).toBe(0);
  } finally {
    await Promise.all([maya.close(), daniel.close()]);
  }
});
