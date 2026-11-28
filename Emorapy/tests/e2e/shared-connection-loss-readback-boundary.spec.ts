import { expect, test } from "@playwright/test";

import type { RoomReadModel } from "@/shared/contracts/room";

import {
  createActiveRoom,
  enableMention,
  startSession,
} from "./support/active-room";

for (const memoryReadback of [
  "current",
  "failure",
  "session-denied",
] as const) {
  test(`[EMO-ACTIVE-070] connection recovery requires ${memoryReadback} Memory readback`, async ({
    baseURL,
    browser,
  }) => {
    test.setTimeout(90_000);
    if (!baseURL) throw new Error("Playwright base URL is required.");
    const identity = `source_stream_loss_${Date.now()}`;
    const maya = await browser.newContext({ baseURL });
    const daniel = await browser.newContext({
      baseURL,
      viewport: { width: 390, height: 844 },
    });
    const ownerPage = await maya.newPage();
    const partnerPage = await daniel.newPage();
    let releaseFailure = () => {};
    let releaseCurrentRead = () => {};
    try {
      await Promise.all([
        startSession(ownerPage, "Maya"),
        startSession(partnerPage, "Daniel"),
      ]);
      const { caseId } = await createActiveRoom(maya, daniel, identity);
      const roomId = await enableMention(maya, daniel, caseId, identity);
      const me = await maya.request.get("/api/me");
      expect(me.status()).toBe(200);
      const actorId = (await me.json()).data.id as string;
      const initialResponse = await maya.request.get(`/api/rooms/${roomId}`);
      expect(initialResponse.status()).toBe(200);
      const initial = (await initialResponse.json()).data as RoomReadModel;
      const frameResponse = await maya.request.post(
        `/api/cases/${caseId}/frames/runs`,
        {
          headers: { "Idempotency-Key": `${identity}_frame` },
          data: {
            expectedRoomVersion: initial.roomVersion,
            expectedCharterVersion: initial.charter.version,
          },
        },
      );
      expect(frameResponse.status()).toBe(200);
      const framedResponse = await maya.request.get(`/api/rooms/${roomId}`);
      expect(framedResponse.status()).toBe(200);
      const framed = (await framedResponse.json()).data as RoomReadModel;
      const ownerSource = framed.sharedFrame?.sources.find(
        (source) => source.sourceUserId === actorId,
      );
      if (!ownerSource) throw new Error("Expected Maya's shared source.");

      // The direct response is independent of the Frame and provides a control
      // for restoring unaffected content after a current authorized read.
      const mentionId = crypto.randomUUID();
      const mention = await maya.request.post(`/api/rooms/${roomId}/messages`, {
        headers: {
          "Idempotency-Key": `${identity}_mention`,
          "X-Emorapy-Expected-Principal": actorId,
        },
        data: {
          text: "@Emorapy, consider this fictional question.",
          clientMessageId: mentionId,
          expectedRoomVersion: framed.roomVersion,
          facilitatorRequested: true,
        },
      });
      expect(mention.status()).toBe(200);
      const sent = (await mention.json()).data as RoomReadModel;
      const directResponse = await maya.request.post(
        `/api/cases/${caseId}/interventions`,
        {
          headers: { "Idempotency-Key": `${identity}_direct` },
          data: {
            directMentionMessageId: mentionId,
            expectedRoomVersion: sent.roomVersion,
            expectedCharterVersion: sent.charter.version,
          },
        },
      );
      expect(directResponse.status()).toBe(200);
      const directReply = (await directResponse.json()).data.message as {
        id: string;
        text: string;
      };
      const afterDirectResponse = await maya.request.get(
        `/api/rooms/${roomId}`,
      );
      expect(afterDirectResponse.status()).toBe(200);
      const afterDirect = (await afterDirectResponse.json())
        .data as RoomReadModel;
      const proposal = await maya.request.post(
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
      expect(proposal.status()).toBe(200);
      const proposed = (await proposal.json()).data as RoomReadModel;
      if (!proposed.pendingCharter)
        throw new Error("Expected a Guide proposal.");
      const approval = await daniel.request.post(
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
      expect(approval.status()).toBe(200);
      const approved = (await approval.json()).data as RoomReadModel;
      const selectedId = crypto.randomUUID();
      const selectedText =
        "A fictional message selected for Guide clarification.";
      const selected = await maya.request.post(
        `/api/rooms/${roomId}/messages`,
        {
          headers: {
            "Idempotency-Key": `${identity}_selected`,
            "X-Emorapy-Expected-Principal": actorId,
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
      const selectedRoom = (await selected.json()).data as RoomReadModel;
      const guideRequestId = crypto.randomUUID();
      const guideMessage = await maya.request.post(
        `/api/rooms/${roomId}/messages`,
        {
          headers: {
            "Idempotency-Key": `${identity}_guide_message`,
            "X-Emorapy-Expected-Principal": actorId,
          },
          data: {
            text: "@Emorapy, help us clarify this selected message.",
            clientMessageId: guideRequestId,
            expectedRoomVersion: selectedRoom.roomVersion,
            facilitatorRequested: true,
            requestKind: "selected_message_clarification",
            replyTo: { messageId: selectedId, messageVersion: 1 },
          },
        },
      );
      expect(guideMessage.status()).toBe(200);
      const guideRoom = (await guideMessage.json()).data as RoomReadModel;
      const guideResponse = await maya.request.post(
        `/api/cases/${caseId}/interventions/guide`,
        {
          headers: { "Idempotency-Key": `${identity}_guide_intervention` },
          data: {
            directMentionMessageId: guideRequestId,
            selectedMessageId: selectedId,
            expectedRoomVersion: guideRoom.roomVersion,
            expectedCharterVersion: guideRoom.charter.version,
          },
        },
      );
      expect(guideResponse.status()).toBe(200);
      const guideReply = (await guideResponse.json()).data.message as {
        id: string;
        text: string;
      };
      const baselineResponse = await maya.request.get(`/api/rooms/${roomId}`);
      expect(baselineResponse.status()).toBe(200);
      const baseline = (await baselineResponse.json()).data as RoomReadModel;
      expect(baseline.sharedFrame).not.toBeNull();

      await partnerPage.addInitScript(() => {
        class ControlledEventSource extends EventTarget {
          static OPEN = 1;
          readyState = 0;
          onopen: ((event: Event) => void) | null = null;
          onerror: ((event: Event) => void) | null = null;
          constructor() {
            super();
            (
              window as unknown as { testRoomSource: ControlledEventSource }
            ).testRoomSource = this;
            queueMicrotask(() => {
              if (
                !(window as unknown as { holdNextStreamOpen?: boolean })
                  .holdNextStreamOpen
              )
                this.open();
            });
          }
          open() {
            if (this.readyState === 2) return;
            this.readyState = 1;
            this.onopen?.(new Event("open"));
          }
          close() {
            this.readyState = 2;
          }
        }
        Object.defineProperty(window, "EventSource", {
          value: ControlledEventSource,
        });
      });
      await partnerPage.goto(`/rooms/${roomId}`);
      await expect
        .poll(() =>
          partnerPage.evaluate(() =>
            Boolean(
              (window as unknown as { testRoomSource?: unknown })
                .testRoomSource,
            ),
          ),
        )
        .toBe(true);
      const timeline = partnerPage.getByLabel("Room messages", { exact: true });
      await expect(
        timeline.getByText(directReply.text, { exact: true }),
      ).toBeVisible();
      await expect(
        partnerPage.locator(`[data-message-id="${guideReply.id}"]`),
      ).toBeVisible();
      await expect(
        timeline.getByText("A shared summary is ready.", { exact: true }),
      ).toBeVisible();
      const draft =
        "Fictional Daniel draft while the Room stream is disconnected.";
      await partnerPage.getByLabel("Message the room").fill(draft);

      let humanWrites = 0;
      let sourceWrites = 0;
      let aiPosts = 0;
      partnerPage.on("request", (request) => {
        const path = new URL(request.url()).pathname;
        if (request.method() !== "POST") return;
        if (path === `/api/rooms/${roomId}/messages`) humanWrites += 1;
        if (
          path.startsWith(`/api/cases/${caseId}/shared-claims/`) &&
          path.endsWith("/corrections")
        )
          sourceWrites += 1;
        if (
          path.startsWith(`/api/cases/${caseId}/interventions`) ||
          path === `/api/cases/${caseId}/frames/runs`
        )
          aiPosts += 1;
      });
      let readMode: "first" | "current" = "first";
      let firstReadStarted = false;
      let failedReads = 0;
      let currentReadStarted = false;
      const failureGate = new Promise<void>((resolve) => {
        releaseFailure = resolve;
      });
      const currentGate = new Promise<void>((resolve) => {
        releaseCurrentRead = resolve;
      });
      await partnerPage.route(
        (url) =>
          url.pathname === `/api/rooms/${roomId}` &&
          !url.searchParams.has("cursor"),
        async (route) => {
          if (route.request().method() !== "GET") return route.continue();
          if (readMode === "first") {
            firstReadStarted = true;
            await failureGate;
            failedReads += 1;
            return route.fulfill({
              status: 503,
              json: { error: { code: "internal_failure" } },
            });
          }
          const response = await route.fetch();
          expect(response.status()).toBe(200);
          const current = (await response.json()).data as RoomReadModel;
          expect(current.roomVersion).toBeGreaterThan(baseline.roomVersion);
          expect(current.sharedFrame).toBeNull();
          expect(
            current.messages.some((message) => message.id === guideReply.id),
          ).toBe(false);
          expect(
            current.messages.some((message) => message.id === directReply.id),
          ).toBe(true);
          currentReadStarted = true;
          await currentGate;
          return route.fulfill({ response });
        },
      );

      // The controlled stream loses delivery before the real owner correction.
      // No invalidation event is delivered to this participant.
      await partnerPage.evaluate(() => {
        const source = (
          window as unknown as {
            testRoomSource: { onerror: ((event: Event) => void) | null };
          }
        ).testRoomSource;
        if (!source.onerror) throw new Error("Expected stream error handler.");
        source.onerror(new Event("error"));
      });
      await expect.poll(() => firstReadStarted).toBe(true);
      const correction = await maya.request.post(
        `/api/cases/${caseId}/shared-claims/${ownerSource.claimId}/corrections`,
        {
          headers: {
            "Idempotency-Key": `${identity}_correction`,
            "X-Emorapy-Expected-Principal": actorId,
          },
          data: {
            action: "correct",
            exactText:
              "A fictional source corrected while Daniel is disconnected.",
            claimType: "perspective",
            expectedClaimVersion: ownerSource.sourceVersion,
            expectedSourceCapsuleVersion: ownerSource.sourceCapsuleVersion,
            expectedRoomVersion: baseline.roomVersion,
          },
        },
      );
      expect(correction.status()).toBe(200);
      expect((await correction.json()).data).toMatchObject({
        action: "corrected",
        invalidatedFrame: true,
        invalidatedInterventionCount: 1,
      });
      const actual = await daniel.request.get(`/api/rooms/${roomId}`);
      expect(actual.status()).toBe(200);
      const current = (await actual.json()).data as RoomReadModel;
      expect(current.sharedFrame).toBeNull();
      expect(
        current.messages.some((message) => message.id === guideReply.id),
      ).toBe(false);
      expect(
        current.messages.some((message) => message.id === directReply.id),
      ).toBe(true);

      // A separate authorized GET from the test does not update Daniel's page.
      await expect(
        partnerPage.locator("[data-connection-reconciliation]"),
      ).toBeVisible();
      await expect(
        timeline.getByText("A shared summary is ready.", { exact: true }),
      ).toHaveCount(0);
      await expect(
        partnerPage.locator(`[data-message-id="${guideReply.id}"]`),
      ).toHaveCount(0);
      await expect(
        timeline.getByText(directReply.text, { exact: true }),
      ).toHaveCount(0);
      await expect(
        timeline
          .locator(`article[data-message-id="${selectedId}"]`)
          .getByText(selectedText, { exact: true }),
      ).toBeVisible();
      await expect(partnerPage.getByLabel("Message the room")).toHaveValue(
        draft,
      );
      await expect(
        partnerPage.getByRole("button", { name: "Safety & leave" }),
      ).toBeVisible();
      expect(humanWrites).toBe(0);
      expect(sourceWrites).toBe(0);
      expect(aiPosts).toBe(0);

      let memoryReads = 0;
      await partnerPage.route(
        `**/api/cases/${caseId}/shared-memory`,
        async (route) => {
          expect(route.request().method()).toBe("GET");
          memoryReads += 1;
          if (memoryReadback === "current") return route.continue();
          return route.fulfill({
            status: memoryReadback === "failure" ? 503 : 401,
            json: { error: { code: "internal_failure" } },
          });
        },
      );
      readMode = "current";
      releaseFailure();
      await expect.poll(() => failedReads).toBe(1);
      await expect(
        partnerPage.locator("[data-connection-reconciliation]"),
      ).toBeVisible();
      await expect(
        timeline.getByText("A shared summary is ready.", { exact: true }),
      ).toHaveCount(0);
      await expect(
        partnerPage.locator(`[data-message-id="${guideReply.id}"]`),
      ).toHaveCount(0);
      await expect.poll(() => currentReadStarted).toBe(true);
      await expect(
        partnerPage.locator("[data-connection-reconciliation]"),
      ).toBeVisible();
      await expect(
        timeline.getByText(directReply.text, { exact: true }),
      ).toHaveCount(0);
      await expect(partnerPage.getByLabel("Message the room")).toHaveValue(
        draft,
      );
      releaseCurrentRead();
      await expect(
        partnerPage.locator("[data-connection-reconciliation]"),
      ).toHaveCount(0);
      await expect.poll(() => memoryReads).toBe(1);
      if (memoryReadback !== "current") {
        await expect(
          timeline.getByText(directReply.text, { exact: true }),
        ).toHaveCount(0);
        if (memoryReadback === "session-denied") {
          await expect(
            partnerPage.getByRole("heading", {
              name: /reload this room to continue|sign in to continue/i,
            }),
          ).toBeVisible();
        } else {
          await expect(partnerPage.getByLabel("Message the room")).toHaveValue(
            draft,
          );
          await expect(
            partnerPage.getByRole("link", { name: "Reload Room tools" }),
          ).toBeVisible();
        }
        expect(humanWrites).toBe(0);
        expect(sourceWrites).toBe(0);
        expect(aiPosts).toBe(0);
        return;
      }
      await expect(
        timeline.getByText(directReply.text, { exact: true }),
      ).toBeVisible();
      await expect(
        partnerPage.locator(`[data-message-id="${guideReply.id}"]`),
      ).toHaveCount(0);
      await expect(partnerPage.getByLabel("Message the room")).toHaveValue(
        draft,
      );
      await expect(
        partnerPage.getByText(
          /unsaved.*(?:lost|discard)|(?:lost|discard).*unsaved/i,
        ),
      ).toBeVisible();
      await expect(
        partnerPage.getByRole("link", { name: "Reload Room tools" }),
      ).toBeVisible();
      await partnerPage
        .getByRole("button", { name: "Open Room tools" })
        .click();
      await expect(
        partnerPage.getByRole("tab", { name: "Work together" }),
      ).toBeDisabled();
      await expect(
        partnerPage.getByRole("tab", { name: /context/i }),
      ).toBeDisabled();
      await expect(
        partnerPage.getByRole("tab", { name: "Room" }),
      ).toBeEnabled();
      await partnerPage
        .getByRole("button", { name: "Close Room tools" })
        .click();
      await partnerPage.getByRole("button", { name: "Safety & leave" }).click();
      await expect(
        partnerPage.getByRole("link", {
          name: "Prepare privately",
          exact: true,
        }),
      ).toBeVisible();
      await partnerPage.keyboard.press("Escape");
      await expect(partnerPage.getByLabel("Message the room")).toHaveValue(
        draft,
      );
      expect(humanWrites).toBe(0);
      expect(sourceWrites).toBe(0);
      expect(aiPosts).toBe(0);
    } finally {
      releaseFailure();
      releaseCurrentRead();
      await Promise.all([maya.close(), daniel.close()]);
    }
  });
}
