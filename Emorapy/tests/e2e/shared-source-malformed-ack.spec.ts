import { expect, test } from "@playwright/test";

import type { RoomReadModel } from "@/shared/contracts/room";

import {
  createActiveRoom,
  enableMention,
  startSession,
} from "./support/active-room";
import { openDetailsPath } from "./support/details-card";

test("[EMO-ACTIVE-070] a malformed successful source acknowledgment keeps derived content held", async ({
  baseURL,
  browser,
}) => {
  test.setTimeout(90_000);
  if (!baseURL) throw new Error("Playwright base URL is required.");

  const identity = `source_malformed_ack_${Date.now()}`;
  const maya = await browser.newContext({
    baseURL,
    viewport: { width: 390, height: 844 },
  });
  const daniel = await browser.newContext({ baseURL });
  const page = await maya.newPage();
  const other = await daniel.newPage();
  let releaseAcknowledgment = () => {};
  try {
    await Promise.all([
      startSession(page, "Maya"),
      startSession(other, "Daniel"),
    ]);
    const { caseId } = await createActiveRoom(maya, daniel, identity);
    const roomId = await enableMention(maya, daniel, caseId, identity);
    const me = await maya.request.get("/api/me");
    expect(me.status()).toBe(200);
    const actorId = (await me.json()).data.id as string;
    const beforeFrame = await maya.request.get(`/api/rooms/${roomId}`);
    expect(beforeFrame.status()).toBe(200);
    const before = (await beforeFrame.json()).data as RoomReadModel;
    const frameResponse = await maya.request.post(
      `/api/cases/${caseId}/frames/runs`,
      {
        headers: { "Idempotency-Key": `${identity}_frame` },
        data: {
          expectedRoomVersion: before.roomVersion,
          expectedCharterVersion: before.charter.version,
        },
      },
    );
    expect(frameResponse.status()).toBe(200);
    const framedResponse = await maya.request.get(`/api/rooms/${roomId}`);
    expect(framedResponse.status()).toBe(200);
    const framed = (await framedResponse.json()).data as RoomReadModel;
    expect(framed.sharedFrame).not.toBeNull();

    // A direct Mention does not depend on the Shared Frame. Keep it as a
    // control against indiscriminately hiding unaffected AI messages.
    const mentionId = crypto.randomUUID();
    const mentionText = "@Emorapy, consider this fictional message.";
    const humanResponse = await maya.request.post(
      `/api/rooms/${roomId}/messages`,
      {
        headers: {
          "Idempotency-Key": `${identity}_mention`,
          "X-Emorapy-Expected-Principal": actorId,
        },
        data: {
          text: mentionText,
          clientMessageId: mentionId,
          expectedRoomVersion: framed.roomVersion,
          facilitatorRequested: true,
        },
      },
    );
    expect(humanResponse.status()).toBe(200);
    const sent = (await humanResponse.json()).data as RoomReadModel;
    const intervention = await maya.request.post(
      `/api/cases/${caseId}/interventions`,
      {
        headers: { "Idempotency-Key": `${identity}_intervention` },
        data: {
          directMentionMessageId: mentionId,
          expectedRoomVersion: sent.roomVersion,
          expectedCharterVersion: sent.charter.version,
        },
      },
    );
    expect(intervention.status()).toBe(200);
    const reply = (await intervention.json()).data.message as {
      id: string;
      text: string;
    };
    const afterDirectResponse = await maya.request.get(`/api/rooms/${roomId}`);
    expect(afterDirectResponse.status()).toBe(200);
    const afterDirect = (await afterDirectResponse.json())
      .data as RoomReadModel;
    const proposalResponse = await maya.request.post(
      `/api/rooms/${roomId}/charters`,
      {
        headers: { "Idempotency-Key": `${identity}_guide_proposal` },
        data: {
          mode: "guide",
          triggerIds: ["clarify_fact_perspective_boundary"],
          expectedRoomVersion: afterDirect.roomVersion,
          expectedEffectiveCharterVersion: afterDirect.charter.version,
          expectedPendingCharterVersion: null,
        },
      },
    );
    expect(proposalResponse.status()).toBe(200);
    const proposed = (await proposalResponse.json()).data as RoomReadModel;
    if (!proposed.pendingCharter) throw new Error("Expected a Guide proposal.");
    const approvalResponse = await daniel.request.post(
      `/api/rooms/${roomId}/charters/${proposed.pendingCharter.version}/decisions`,
      {
        headers: { "Idempotency-Key": `${identity}_guide_approval` },
        data: {
          decision: "approve",
          expectedRoomVersion: proposed.roomVersion,
          expectedEffectiveCharterVersion: proposed.charter.version,
          expectedPendingCharterVersion: proposed.pendingCharter.version,
        },
      },
    );
    expect(approvalResponse.status()).toBe(200);
    const approved = (await approvalResponse.json()).data as RoomReadModel;
    const selectedId = crypto.randomUUID();
    const selectedResponse = await maya.request.post(
      `/api/rooms/${roomId}/messages`,
      {
        headers: {
          "Idempotency-Key": `${identity}_guide_source`,
          "X-Emorapy-Expected-Principal": actorId,
        },
        data: {
          text: "A fictional message selected for Guide clarification.",
          clientMessageId: selectedId,
          expectedRoomVersion: approved.roomVersion,
          facilitatorRequested: false,
        },
      },
    );
    expect(selectedResponse.status()).toBe(200);
    const selected = (await selectedResponse.json()).data as RoomReadModel;
    const guideRequestId = crypto.randomUUID();
    const guideMessageResponse = await maya.request.post(
      `/api/rooms/${roomId}/messages`,
      {
        headers: {
          "Idempotency-Key": `${identity}_guide_message`,
          "X-Emorapy-Expected-Principal": actorId,
        },
        data: {
          text: "@Emorapy, help us clarify this selected message.",
          clientMessageId: guideRequestId,
          expectedRoomVersion: selected.roomVersion,
          facilitatorRequested: true,
          requestKind: "selected_message_clarification",
          replyTo: { messageId: selectedId, messageVersion: 1 },
        },
      },
    );
    expect(guideMessageResponse.status()).toBe(200);
    const guideMessage = (await guideMessageResponse.json())
      .data as RoomReadModel;
    const guideResponse = await maya.request.post(
      `/api/cases/${caseId}/interventions/guide`,
      {
        headers: { "Idempotency-Key": `${identity}_guide_intervention` },
        data: {
          directMentionMessageId: guideRequestId,
          selectedMessageId: selectedId,
          expectedRoomVersion: guideMessage.roomVersion,
          expectedCharterVersion: guideMessage.charter.version,
        },
      },
    );
    expect(guideResponse.status()).toBe(200);
    const guideReply = (await guideResponse.json()).data.message as {
      id: string;
    };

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
            window as unknown as { testRoomStreamReady: boolean }
          ).testRoomStreamReady = true;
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
    const timeline = page.getByLabel("Room messages", { exact: true });
    await expect(
      timeline
        .locator(`article[data-message-id="${mentionId}"]`)
        .getByText(mentionText, { exact: true }),
    ).toBeVisible();
    await expect(timeline.getByText(reply.text, { exact: true })).toBeVisible();
    await expect(
      page.locator(`[data-message-id="${guideReply.id}"]`),
    ).toBeVisible();
    await expect(
      timeline.getByText("A shared summary is ready.", { exact: true }),
    ).toBeVisible();
    const draft = "Fictional unsent human draft during source correction.";
    await page.getByLabel("Message the room").fill(draft);

    let correctionPosts = 0;
    let aiPosts = 0;
    let correctionCommitted = false;
    const acknowledgmentGate = new Promise<void>((resolve) => {
      releaseAcknowledgment = resolve;
    });
    page.on("request", (request) => {
      const path = new URL(request.url()).pathname;
      if (
        request.method() === "POST" &&
        (path.startsWith(`/api/cases/${caseId}/interventions`) ||
          path === `/api/cases/${caseId}/frames/runs`)
      ) {
        aiPosts += 1;
      }
    });
    await page.route(
      (url) =>
        url.pathname.startsWith(`/api/cases/${caseId}/shared-claims/`) &&
        url.pathname.endsWith("/corrections"),
      async (route) => {
        if (route.request().method() !== "POST") return route.continue();
        correctionPosts += 1;
        const response = await route.fetch();
        expect(response.status()).toBe(200);
        const result = await response.json();
        expect(result.data).toMatchObject({
          action: "corrected",
          invalidatedFrame: true,
          invalidatedInterventionCount: 1,
        });
        correctionCommitted = true;
        // The real command committed, but the browser receives a malformed
        // 200 body instead of its valid receipt after the held window.
        await acknowledgmentGate;
        return route.fulfill({
          status: 200,
          contentType: "application/json",
          body: '{"data":',
        });
      },
    );
    const frame = await openDetailsPath(page, "Shared summary");
    await frame
      .getByText("See where each point came from", { exact: true })
      .click();
    const ownerSource = frame
      .locator("article")
      .filter({ has: page.getByRole("button", { name: "Correct my source" }) })
      .first();
    await ownerSource
      .getByRole("button", { name: "Correct my source" })
      .click();
    await ownerSource
      .getByLabel("Exact corrected wording")
      .fill("A fictional corrected shared source.");
    await ownerSource.getByLabel("Source label").selectOption("perspective");
    const correctionResponse = page.waitForResponse(
      (response) => {
        const url = new URL(response.url());
        return (
          response.request().method() === "POST" &&
          url.pathname.startsWith(`/api/cases/${caseId}/shared-claims/`) &&
          url.pathname.endsWith("/corrections")
        );
      },
      { timeout: 10_000 },
    );
    await ownerSource
      .getByRole("button", { name: "Save exact correction" })
      .click();
    await expect.poll(() => correctionCommitted).toBe(true);

    const latestResponse = await maya.request.get(`/api/rooms/${roomId}`);
    expect(latestResponse.status()).toBe(200);
    const latest = (await latestResponse.json()).data as RoomReadModel;
    expect(latest.sharedFrame).toBeNull();
    expect(latest.latestSourceChange?.action).toBe("corrected");
    expect(latest.messages.some((message) => message.id === mentionId)).toBe(
      true,
    );
    expect(latest.messages.some((message) => message.id === reply.id)).toBe(
      true,
    );
    expect(
      latest.messages.some((message) => message.id === guideReply.id),
    ).toBe(false);

    if (await page.getByRole("dialog", { name: "Room tools" }).isVisible()) {
      await page.getByRole("button", { name: "Close Room tools" }).click();
    }
    await expect(page.getByRole("dialog", { name: "Room tools" })).toHaveCount(
      0,
    );
    // The server committed but the browser has not received the command
    // response. Hide the potentially invalid derived content immediately.
    await expect(
      page.locator('[data-source-reconciliation="submitting"]'),
    ).toBeVisible();
    await expect(
      page.getByText(
        "Some shared AI content is temporarily hidden while current authority is checked.",
        { exact: true },
      ),
    ).toBeVisible();
    await expect(
      timeline.getByText("A shared summary is ready.", { exact: true }),
    ).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "Open shared summary" }),
    ).toHaveCount(0);
    await expect(
      page.getByText("See where each point came from", { exact: true }),
    ).toHaveCount(0);
    await expect(
      page.locator("button").filter({ hasText: "Correct my source" }),
    ).toHaveCount(0);
    await expect(
      page.locator(`[data-message-id="${guideReply.id}"]`),
    ).toHaveCount(0);
    await expect(page.getByLabel("Message the room")).toHaveValue(draft);
    await expect(
      page.getByRole("button", { name: "Safety & leave" }),
    ).toBeVisible();
    await expect(
      timeline
        .locator(`article[data-message-id="${mentionId}"]`)
        .getByText(mentionText, { exact: true }),
    ).toBeVisible();
    expect(correctionPosts).toBe(1);
    expect(aiPosts).toBe(0);

    releaseAcknowledgment();
    const unconfirmedResponse = await correctionResponse;
    expect(unconfirmedResponse.status()).toBe(200);
    await expect(
      page.locator('[data-source-reconciliation="unconfirmed"]'),
    ).toBeVisible();
    // A malformed 200 cannot prove which intent committed. A normal Room read
    // alone must not release the hold or claim this command saved.
    await expect(
      page.getByText("Correction saved.", { exact: false }),
    ).toHaveCount(0);
    await expect(
      timeline.getByText("A shared summary is ready.", { exact: true }),
    ).toHaveCount(0);
    await expect(page.getByLabel("Message the room")).toHaveValue(draft);
    await expect(
      timeline
        .locator(`article[data-message-id="${mentionId}"]`)
        .getByText(mentionText, { exact: true }),
    ).toBeVisible();
    await expect(
      page.locator(`[data-message-id="${guideReply.id}"]`),
    ).toHaveCount(0);
    expect(correctionPosts).toBe(1);

    await openDetailsPath(page, "Room settings");
    const refresh = page.waitForResponse(
      (response) => {
        const url = new URL(response.url());
        return (
          response.request().method() === "GET" &&
          url.pathname === `/api/rooms/${roomId}` &&
          !url.searchParams.has("cursor")
        );
      },
      { timeout: 10_000 },
    );
    await page.getByRole("button", { name: "Refresh messages" }).click();
    expect((await refresh).status()).toBe(200);
    await expect(
      page.getByRole("button", { name: "Refresh messages" }),
    ).toBeEnabled();
    if (await page.getByRole("dialog", { name: "Room tools" }).isVisible()) {
      await page.getByRole("button", { name: "Close Room tools" }).click();
    }
    await expect(page.getByRole("dialog", { name: "Room tools" })).toHaveCount(
      0,
    );
    await expect(
      page.locator('[data-source-reconciliation="unconfirmed"]'),
    ).toBeVisible();
    await expect(
      page.getByText("Correction saved.", { exact: false }),
    ).toHaveCount(0);
    await expect(page.getByLabel("Message the room")).toHaveValue(draft);
    await expect(
      timeline.getByText("A shared summary is ready.", { exact: true }),
    ).toHaveCount(0);
    await expect(
      page.locator(`[data-message-id="${guideReply.id}"]`),
    ).toHaveCount(0);
    await expect(
      page.getByRole("button", {
        name: "Withdraw corrected source from future use",
      }),
    ).toHaveCount(0);
    expect(correctionPosts).toBe(1);
    expect(aiPosts).toBe(0);
  } finally {
    releaseAcknowledgment();
    await Promise.all([maya.close(), daniel.close()]);
  }
});
