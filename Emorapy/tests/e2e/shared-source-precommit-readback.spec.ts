import { expect, test } from "@playwright/test";

import type { RoomReadModel } from "@/shared/contracts/room";

import {
  createActiveRoom,
  enableMention,
  startSession,
} from "./support/active-room";
import { openDetailsPath } from "./support/details-card";

test("[EMO-ACTIVE-070] a pre-correction Room read cannot restore invalidated output after reconciliation", async ({
  baseURL,
  browser,
}) => {
  test.setTimeout(90_000);
  if (!baseURL) throw new Error("Playwright base URL is required.");
  const identity = `source_precommit_read_${Date.now()}`;
  const maya = await browser.newContext({
    baseURL,
    viewport: { width: 390, height: 844 },
  });
  const daniel = await browser.newContext({ baseURL });
  const page = await maya.newPage();
  const partnerPage = await daniel.newPage();
  let releaseOldRead = () => {};
  try {
    await Promise.all([
      startSession(page, "Maya"),
      startSession(partnerPage, "Daniel"),
    ]);
    const { caseId } = await createActiveRoom(maya, daniel, identity);
    const roomId = await enableMention(maya, daniel, caseId, identity);
    const meResponse = await maya.request.get("/api/me");
    expect(meResponse.status()).toBe(200);
    const actorId = (await meResponse.json()).data.id as string;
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
    expect(framed.sharedFrame).not.toBeNull();

    const proposedResponse = await maya.request.post(
      `/api/rooms/${roomId}/charters`,
      {
        headers: { "Idempotency-Key": `${identity}_guide_proposal` },
        data: {
          mode: "guide",
          triggerIds: ["clarify_fact_perspective_boundary"],
          expectedRoomVersion: framed.roomVersion,
          expectedEffectiveCharterVersion: framed.charter.version,
          expectedPendingCharterVersion: null,
        },
      },
    );
    expect(proposedResponse.status()).toBe(200);
    const proposed = (await proposedResponse.json()).data as RoomReadModel;
    if (!proposed.pendingCharter) throw new Error("Expected a Guide proposal.");
    const approvedResponse = await daniel.request.post(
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
    expect(approvedResponse.status()).toBe(200);
    const approved = (await approvedResponse.json()).data as RoomReadModel;
    const selectedId = crypto.randomUUID();
    const selectedText = "A fictional message selected before correction.";
    const selectedResponse = await maya.request.post(
      `/api/rooms/${roomId}/messages`,
      {
        headers: {
          "Idempotency-Key": `${identity}_guide_source`,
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
      const originalJson = Response.prototype.json;
      Response.prototype.json = async function () {
        const value = await originalJson.call(this);
        if (value?.testPreCorrectionRead === true) {
          (
            window as unknown as { testPreCorrectionReadConsumed: boolean }
          ).testPreCorrectionReadConsumed = true;
        }
        return value;
      };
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
        .locator(`article[data-message-id="${selectedId}"]`)
        .getByText(selectedText, { exact: true }),
    ).toBeVisible();
    await expect(
      page.locator(`[data-message-id="${guideReply.id}"]`),
    ).toBeVisible();
    await expect(
      timeline.getByText("A shared summary is ready."),
    ).toBeVisible();
    const draft = "A fictional draft retained through source reconciliation.";
    await page.getByLabel("Message the room").fill(draft);

    let oldReadCaptured = false;
    let correctionPosts = 0;
    let staleRoom: RoomReadModel | null = null;
    const gate = new Promise<void>((resolve) => {
      releaseOldRead = resolve;
    });
    await page.route(
      (url) =>
        url.pathname.startsWith(`/api/cases/${caseId}/shared-claims/`) &&
        url.pathname.endsWith("/corrections"),
      async (route) => {
        if (route.request().method() === "POST") correctionPosts += 1;
        await route.continue();
      },
    );
    await page.route(
      (url) =>
        url.pathname === `/api/rooms/${roomId}` &&
        !url.searchParams.has("cursor"),
      async (route) => {
        if (oldReadCaptured) return route.continue();
        const response = await route.fetch();
        expect(response.status()).toBe(200);
        const payload = await response.json();
        staleRoom = payload.data as RoomReadModel;
        expect(staleRoom.sharedFrame).not.toBeNull();
        expect(
          staleRoom.messages.some((item) => item.id === guideReply.id),
        ).toBe(true);
        oldReadCaptured = true;
        await gate;
        return route.fulfill({
          response,
          json: { ...payload, testPreCorrectionRead: true },
        });
      },
    );

    await openDetailsPath(page, "Room settings");
    await page.getByRole("button", { name: "Refresh messages" }).click();
    await expect.poll(() => oldReadCaptured).toBe(true);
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
    const correction = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname.endsWith("/corrections"),
      { timeout: 10_000 },
    );
    await ownerSource
      .getByRole("button", { name: "Save exact correction" })
      .click();
    const correctionResponse = await correction;
    expect(correctionResponse.status()).toBe(200);
    const committed = (await correctionResponse.json()).data as {
      roomVersion: number;
      invalidatedFrame: boolean;
      invalidatedInterventionCount: number;
    };
    expect(committed.invalidatedFrame).toBe(true);
    expect(committed.invalidatedInterventionCount).toBeGreaterThan(0);
    await page.getByRole("button", { name: "Close Room tools" }).click();
    await expect(page.getByRole("dialog", { name: "Room tools" })).toHaveCount(
      0,
    );
    const freshResponse = await maya.request.get(`/api/rooms/${roomId}`);
    expect(freshResponse.status()).toBe(200);
    const fresh = (await freshResponse.json()).data as RoomReadModel;
    expect(fresh.roomVersion).toBeGreaterThan(staleRoom!.roomVersion);
    expect(fresh.sharedFrame).toBeNull();
    expect(fresh.messages.some((item) => item.id === guideReply.id)).toBe(
      false,
    );

    await expect(page.getByLabel("Latest shared source change")).toBeVisible({
      timeout: 10_000,
    });
    await expect(page.locator("[data-source-reconciliation]")).toHaveCount(0);
    await expect(timeline.getByText("A shared summary is ready.")).toHaveCount(
      0,
    );
    await expect(
      page.locator(`[data-message-id="${guideReply.id}"]`),
    ).toHaveCount(0);
    await expect(page.getByLabel("Message the room")).toHaveValue(draft);

    releaseOldRead();
    await page.waitForFunction(
      () =>
        Boolean(
          (window as unknown as { testPreCorrectionReadConsumed?: boolean })
            .testPreCorrectionReadConsumed,
        ),
      null,
      { timeout: 10_000 },
    );
    await page.evaluate(
      () =>
        new Promise<void>((resolve) => {
          requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
        }),
    );
    await expect(timeline.getByText("A shared summary is ready.")).toHaveCount(
      0,
    );
    await expect(
      page.locator(`[data-message-id="${guideReply.id}"]`),
    ).toHaveCount(0);
    await expect(
      timeline
        .locator(`article[data-message-id="${selectedId}"]`)
        .getByText(selectedText, { exact: true }),
    ).toBeVisible();
    await expect(page.getByLabel("Message the room")).toHaveValue(draft);
    expect(correctionPosts).toBe(1);
  } finally {
    releaseOldRead();
    await Promise.all([maya.close(), daniel.close()]);
  }
});
