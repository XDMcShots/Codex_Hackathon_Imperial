import { expect, test } from "@playwright/test";

import type { RoomReadModel } from "@/shared/contracts/room";

import {
  createActiveRoom,
  enableMention,
  startSession,
} from "./support/active-room";
import { openDetailsPath } from "./support/details-card";

for (const owner of ["Maya", "Daniel"] as const) {
  test(`[EMO-ACTIVE-070] ${owner} withdrawal holds stale content through failed readback`, async ({
    baseURL,
    browser,
  }) => {
    test.setTimeout(90_000);
    if (!baseURL) throw new Error("Playwright base URL is required.");

    const identity = `source_withdraw_${owner}_${Date.now()}`;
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
      const afterDirectResponse = await maya.request.get(
        `/api/rooms/${roomId}`,
      );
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
      if (!proposed.pendingCharter)
        throw new Error("Expected a Guide proposal.");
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

      const ownerPage = owner === "Maya" ? page : other;
      const ownerContext = owner === "Maya" ? maya : daniel;
      const partnerContext = owner === "Maya" ? daniel : maya;
      const ownerMe = await ownerContext.request.get("/api/me");
      expect(ownerMe.status()).toBe(200);
      const ownerId = (await ownerMe.json()).data.id as string;
      const beforeWithdrawResponse = await ownerContext.request.get(
        `/api/rooms/${roomId}`,
      );
      expect(beforeWithdrawResponse.status()).toBe(200);
      const beforeWithdraw = (await beforeWithdrawResponse.json())
        .data as RoomReadModel;
      const ownSource = beforeWithdraw.sharedFrame?.sources.find(
        (item) => item.sourceUserId === ownerId,
      );
      if (!ownSource)
        throw new Error("Expected the current owner's Frame source.");
      const partnerAttempt = await partnerContext.request.post(
        `/api/cases/${caseId}/shared-claims/${ownSource.claimId}/corrections`,
        {
          headers: { "Idempotency-Key": `${identity}_partner_denied` },
          data: {
            action: "withdraw",
            expectedClaimVersion: ownSource.sourceVersion,
            expectedSourceCapsuleVersion: ownSource.sourceCapsuleVersion,
            expectedRoomVersion: beforeWithdraw.roomVersion,
          },
        },
      );
      expect(partnerAttempt.status()).toBe(404);

      await ownerPage.addInitScript(() => {
        class HeldEventSource extends EventTarget {
          static OPEN = 1;
          readyState = 0;
          onopen: ((event: Event) => void) | null = null;
          onerror = null;
          constructor() {
            super();
            queueMicrotask(() => {
              if (this.readyState !== 2) {
                this.readyState = 1;
                this.onopen?.(new Event("open"));
              }
            });
            (
              window as unknown as { testRoomStreamReady: boolean }
            ).testRoomStreamReady = true;
          }
          close() {
            this.readyState = 2;
          }
        }
        Object.defineProperty(window, "EventSource", {
          value: HeldEventSource,
        });
      });
      await ownerPage.goto(`/rooms/${roomId}`);
      await expect
        .poll(() =>
          ownerPage.evaluate(() =>
            Boolean(
              (window as unknown as { testRoomStreamReady?: boolean })
                .testRoomStreamReady,
            ),
          ),
        )
        .toBe(true);
      const timeline = ownerPage.getByLabel("Room messages", { exact: true });
      await expect(
        ownerPage.locator(`[data-message-id="${guideReply.id}"]`),
      ).toBeVisible();
      const draft = `Fictional ${owner} draft during source withdrawal.`;
      await ownerPage.getByLabel("Message the room").fill(draft);
      let withdrawalPosts = 0;
      let otherAiPosts = 0;
      let committed = false;
      let denyReads = true;
      let failedReads = 0;
      ownerPage.on("request", (request) => {
        const path = new URL(request.url()).pathname;
        if (
          request.method() === "POST" &&
          (path.startsWith(`/api/cases/${caseId}/interventions`) ||
            path === `/api/cases/${caseId}/frames/runs`)
        ) {
          otherAiPosts += 1;
        }
      });
      await ownerPage.route(
        (url) =>
          url.pathname.startsWith(`/api/cases/${caseId}/shared-claims/`) &&
          url.pathname.endsWith("/corrections"),
        async (route) => {
          if (route.request().method() !== "POST") return route.continue();
          withdrawalPosts += 1;
          expect(route.request().postDataJSON().action).toBe("withdraw");
          const response = await route.fetch();
          expect(response.status()).toBe(200);
          const result = await response.json();
          expect(result.data).toMatchObject({
            action: "withdrawn",
            invalidatedFrame: true,
            invalidatedInterventionCount: 1,
          });
          committed = true;
          return route.fulfill({ response, json: result });
        },
      );
      await ownerPage.route(
        (url) =>
          url.pathname === `/api/rooms/${roomId}` &&
          !url.searchParams.has("cursor"),
        async (route) => {
          if (!committed || !denyReads) return route.continue();
          failedReads += 1;
          return route.fulfill({
            status: 500,
            json: { error: { code: "internal_failure" } },
          });
        },
      );
      const frame = await openDetailsPath(ownerPage, "Shared summary");
      await frame
        .getByText("See where each point came from", { exact: true })
        .click();
      const source = frame
        .locator("article")
        .filter({
          has: ownerPage.getByRole("button", { name: "Withdraw future use" }),
        })
        .first();
      await source.getByRole("button", { name: "Withdraw future use" }).click();
      await source.getByRole("button", { name: "Confirm withdrawal" }).click();
      await expect.poll(() => committed && failedReads > 0).toBe(true);
      const afterResponse = await ownerContext.request.get(
        `/api/rooms/${roomId}`,
      );
      expect(afterResponse.status()).toBe(200);
      const after = (await afterResponse.json()).data as RoomReadModel;
      expect(after.latestSourceChange?.action).toBe("withdrawn");
      expect(after.sharedFrame).toBeNull();
      expect(
        after.messages.some((message) => message.id === guideReply.id),
      ).toBe(false);
      expect(after.messages.some((message) => message.id === reply.id)).toBe(
        true,
      );
      await ownerPage.getByRole("button", { name: "Close Room tools" }).click();
      await expect(
        ownerPage.getByRole("dialog", { name: "Room tools" }),
      ).toHaveCount(0);
      await expect(
        ownerPage.locator('[data-source-reconciliation="confirmed"]'),
      ).toBeVisible();
      await expect(
        timeline.getByText("A shared summary is ready.", { exact: true }),
      ).toHaveCount(0);
      await expect(
        ownerPage.locator(`[data-message-id="${guideReply.id}"]`),
      ).toHaveCount(0);
      await expect(
        timeline.locator(`article[data-message-id="${mentionId}"]`),
      ).toBeVisible();
      await expect(ownerPage.getByLabel("Message the room")).toHaveValue(draft);
      await expect(
        ownerPage.getByRole("button", { name: "Safety & leave" }),
      ).toBeVisible();
      expect(withdrawalPosts).toBe(1);
      expect(otherAiPosts).toBe(0);

      denyReads = false;
      await openDetailsPath(ownerPage, "Room settings");
      const refresh = ownerPage.waitForResponse(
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
      await ownerPage.getByRole("button", { name: "Refresh messages" }).click();
      expect((await refresh).status()).toBe(200);
      await expect(
        ownerPage.getByRole("button", { name: "Refresh messages" }),
      ).toBeEnabled();
      await ownerPage.getByRole("button", { name: "Close Room tools" }).click();
      await expect(
        ownerPage.locator("[data-source-reconciliation]"),
      ).toHaveCount(0);
      await expect(
        timeline.getByText(reply.text, { exact: true }),
      ).toBeVisible();
      await expect(
        ownerPage.locator(`[data-message-id="${guideReply.id}"]`),
      ).toHaveCount(0);
      await expect(ownerPage.getByLabel("Message the room")).toHaveValue(draft);
      expect(withdrawalPosts).toBe(1);
      expect(otherAiPosts).toBe(0);
    } finally {
      await Promise.all([maya.close(), daniel.close()]);
    }
  });
}
