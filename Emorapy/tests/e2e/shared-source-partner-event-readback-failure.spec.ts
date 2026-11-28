import { expect, test } from "@playwright/test";

import { parseDemoSessionEnvironment } from "@/server/config/demo-session-environment";
import { createDatabaseConnection } from "@/server/data/database";
import { createRoomEventService } from "@/server/domain/room/room-event-service";

import type { RoomReadModel } from "@/shared/contracts/room";

import {
  createActiveRoom,
  enableMention,
  startSession,
} from "./support/active-room";
import { openDetailsPath } from "./support/details-card";

test("[EMO-ACTIVE-070] a partner holds stale derived content after a source invalidation event and failed readback", async ({
  baseURL,
  browser,
}) => {
  test.setTimeout(90_000);
  if (!baseURL) throw new Error("Playwright base URL is required.");

  const identity = `source_saved_readback_${Date.now()}`;
  const maya = await browser.newContext({
    baseURL,
    viewport: { width: 390, height: 844 },
  });
  const daniel = await browser.newContext({ baseURL });
  const page = await daniel.newPage();
  const other = await maya.newPage();
  try {
    await Promise.all([
      startSession(other, "Maya"),
      startSession(page, "Daniel"),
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

    const partnerMe = await daniel.request.get("/api/me");
    expect(partnerMe.status()).toBe(200);
    const partnerId = (await partnerMe.json()).data.id as string;
    const baselineResponse = await daniel.request.get(`/api/rooms/${roomId}`);
    expect(baselineResponse.status()).toBe(200);
    const baseline = (await baselineResponse.json()).data as RoomReadModel;
    const ownSource = baseline.sharedFrame?.sources.find(
      (source) => source.sourceUserId === actorId,
    );
    if (!ownSource) throw new Error("Expected Maya's shared Frame source.");

    await page.addInitScript(() => {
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
            window as unknown as { testRoomSource: EventTarget }
          ).testRoomSource = this;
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
            (window as unknown as { testRoomSource?: EventTarget })
              .testRoomSource,
          ),
        ),
      )
      .toBe(true);
    const timeline = page.getByLabel("Room messages", { exact: true });
    await expect(
      page.locator(`[data-message-id="${guideReply.id}"]`),
    ).toBeVisible();
    await expect(
      timeline.getByText("A shared summary is ready.", { exact: true }),
    ).toBeVisible();
    const draft = "Fictional partner draft during source invalidation.";
    await page.getByLabel("Message the room").fill(draft);

    const correction = await maya.request.post(
      `/api/cases/${caseId}/shared-claims/${ownSource.claimId}/corrections`,
      {
        headers: { "Idempotency-Key": `${identity}_partner_correction` },
        data: {
          action: "correct",
          exactText: "A fictional corrected owner source.",
          claimType: "perspective",
          expectedClaimVersion: ownSource.sourceVersion,
          expectedSourceCapsuleVersion: ownSource.sourceCapsuleVersion,
          expectedRoomVersion: baseline.roomVersion,
        },
      },
    );
    expect(correction.status()).toBe(200);
    const result = await correction.json();
    expect(result.data).toMatchObject({
      action: "corrected",
      invalidatedFrame: true,
      invalidatedInterventionCount: 1,
    });
    const updatedResponse = await daniel.request.get(`/api/rooms/${roomId}`);
    expect(updatedResponse.status()).toBe(200);
    const updated = (await updatedResponse.json()).data as RoomReadModel;
    expect(
      updated.messages.some((message) => message.id === guideReply.id),
    ).toBe(false);
    expect(updated.messages.some((message) => message.id === reply.id)).toBe(
      true,
    );
    expect(updated.sharedFrame).toBeNull();

    const environment = parseDemoSessionEnvironment(process.env);
    const connection = createDatabaseConnection(environment);
    try {
      const eventService = createRoomEventService({
        database: connection.database,
        fixtureNamespace: environment.DEMO_FIXTURE_NAMESPACE,
        cursorSecret: environment.SESSION_SIGNING_SECRET,
      });
      const batch = await eventService.readEventsByRoomId(
        partnerId,
        roomId,
        baseline.eventCursor,
      );
      if (batch.kind !== "events")
        throw new Error("Expected actual Room events.");
      const invalidation = batch.events.find(
        (event) =>
          event.eventType === "room.snapshot_changed" &&
          event.payload.reason === "shared_source_invalidated",
      );
      expect(invalidation).toBeTruthy();
      expect(invalidation?.caseVersion).toBe(result.data.roomVersion);

      let failedReads = 0;
      let denyReads = true;
      await page.route(
        (url) =>
          url.pathname === `/api/rooms/${roomId}` &&
          !url.searchParams.has("cursor"),
        async (route) => {
          if (denyReads) {
            failedReads += 1;
            return route.fulfill({
              status: 500,
              json: { error: { code: "internal_failure" } },
            });
          }
          return route.continue();
        },
      );
      await page.evaluate((event) => {
        const source = (window as unknown as { testRoomSource: EventTarget })
          .testRoomSource;
        source.dispatchEvent(
          new MessageEvent("room.snapshot_changed", {
            data: JSON.stringify(event),
          }),
        );
      }, invalidation);
      await expect.poll(() => failedReads).toBeGreaterThanOrEqual(1);
      await expect(
        page.locator(`[data-message-id="${guideReply.id}"]`),
      ).toHaveCount(0);
      await expect(
        timeline.getByText("A shared summary is ready.", { exact: true }),
      ).toHaveCount(0);
      await expect(
        timeline.locator(`article[data-message-id="${mentionId}"]`),
      ).toBeVisible();
      await expect(page.getByLabel("Message the room")).toHaveValue(draft);
      await expect(
        page.getByRole("button", { name: "Safety & leave" }),
      ).toBeVisible();

      denyReads = false;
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
      await page.getByRole("button", { name: "Close Room tools" }).click();
      await expect(
        timeline.getByText(reply.text, { exact: true }),
      ).toBeVisible();
      await expect(
        page.locator(`[data-message-id="${guideReply.id}"]`),
      ).toHaveCount(0);
      await expect(page.getByLabel("Message the room")).toHaveValue(draft);
    } finally {
      await connection.close();
    }
  } finally {
    await Promise.all([maya.close(), daniel.close()]);
  }
});
