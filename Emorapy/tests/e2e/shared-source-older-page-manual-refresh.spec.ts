import { expect, test } from "@playwright/test";

import type { RoomReadModel } from "@/shared/contracts/room";

import {
  createActiveRoom,
  enableMention,
  startSession,
} from "./support/active-room";
import { openDetailsPath } from "./support/details-card";

test("[EMO-ACTIVE-070] a held automatic head read does not block manual refresh or overwrite later human messages", async ({
  baseURL,
  browser,
}) => {
  test.fixme(
    true,
    "Resolve the ACTIVE-068 current-identity boundary before enabling transport reconciliation for newer history pages.",
  );
  test.setTimeout(120_000);
  if (!baseURL) throw new Error("Playwright base URL is required.");
  const identity = `source_older_manual_${Date.now()}`;
  const maya = await browser.newContext({ baseURL });
  const daniel = await browser.newContext({
    baseURL,
    viewport: { width: 390, height: 844 },
  });
  const page = await daniel.newPage();
  const other = await maya.newPage();
  let releaseHead = () => {};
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
    const initial = await maya.request.get(`/api/rooms/${roomId}`);
    expect(initial.status()).toBe(200);
    let current = (await initial.json()).data as RoomReadModel;

    // Put a real older page behind the visible latest transcript. No source
    // response or Room version below is synthesized by the test.
    for (let index = 0; index < 51; index += 1) {
      const response = await maya.request.post(
        `/api/rooms/${roomId}/messages`,
        {
          headers: {
            "Idempotency-Key": `${identity}_history_${index}`,
            "X-Emorapy-Expected-Principal": actorId,
          },
          data: {
            text: `Fictional earlier human message ${index}.`,
            clientMessageId: crypto.randomUUID(),
            expectedRoomVersion: current.roomVersion,
            facilitatorRequested: false,
          },
        },
      );
      expect(response.status()).toBe(200);
      current = (await response.json()).data as RoomReadModel;
    }
    const frame = await maya.request.post(`/api/cases/${caseId}/frames/runs`, {
      headers: { "Idempotency-Key": `${identity}_frame` },
      data: {
        expectedRoomVersion: current.roomVersion,
        expectedCharterVersion: current.charter.version,
      },
    });
    expect(frame.status()).toBe(200);
    const framedRead = await maya.request.get(`/api/rooms/${roomId}`);
    expect(framedRead.status()).toBe(200);
    current = (await framedRead.json()).data as RoomReadModel;
    const ownerSource = current.sharedFrame?.sources.find(
      (candidate) => candidate.sourceUserId === actorId,
    );
    if (!ownerSource) throw new Error("Expected Maya's shared source.");
    const proposal = await maya.request.post(`/api/rooms/${roomId}/charters`, {
      headers: { "Idempotency-Key": `${identity}_guide_proposal` },
      data: {
        mode: "guide",
        triggerIds: ["clarify_fact_perspective_boundary"],
        expectedRoomVersion: current.roomVersion,
        expectedEffectiveCharterVersion: current.charter.version,
        expectedPendingCharterVersion: null,
      },
    });
    expect(proposal.status()).toBe(200);
    const proposed = (await proposal.json()).data as RoomReadModel;
    if (!proposed.pendingCharter) throw new Error("Expected Guide proposal.");
    const approved = await daniel.request.post(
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
    expect(approved.status()).toBe(200);
    current = (await approved.json()).data as RoomReadModel;
    const selectedId = crypto.randomUUID();
    const selected = await maya.request.post(`/api/rooms/${roomId}/messages`, {
      headers: {
        "Idempotency-Key": `${identity}_selected`,
        "X-Emorapy-Expected-Principal": actorId,
      },
      data: {
        text: "A fictional selected human message.",
        clientMessageId: selectedId,
        expectedRoomVersion: current.roomVersion,
        facilitatorRequested: false,
      },
    });
    expect(selected.status()).toBe(200);
    current = (await selected.json()).data as RoomReadModel;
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
          expectedRoomVersion: current.roomVersion,
          facilitatorRequested: true,
          requestKind: "selected_message_clarification",
          replyTo: { messageId: selectedId, messageVersion: 1 },
        },
      },
    );
    expect(guideMessage.status()).toBe(200);
    current = (await guideMessage.json()).data as RoomReadModel;
    const guide = await maya.request.post(
      `/api/cases/${caseId}/interventions/guide`,
      {
        headers: { "Idempotency-Key": `${identity}_guide_intervention` },
        data: {
          directMentionMessageId: guideRequestId,
          selectedMessageId: selectedId,
          expectedRoomVersion: current.roomVersion,
          expectedCharterVersion: current.charter.version,
        },
      },
    );
    expect(guide.status()).toBe(200);
    const guideReply = (await guide.json()).data.message as { id: string };
    const baselineRead = await daniel.request.get(`/api/rooms/${roomId}`);
    expect(baselineRead.status()).toBe(200);
    const baseline = (await baselineRead.json()).data as RoomReadModel;
    expect(baseline.olderCursor).toBeTruthy();
    expect(baseline.sharedFrame).not.toBeNull();
    expect(
      baseline.messages.some((message) => message.id === guideReply.id),
    ).toBe(true);

    await page.addInitScript(() => {
      class HeldEventSource extends EventTarget {
        onopen = null;
        onerror = null;
        constructor() {
          super();
          (window as unknown as { heldSource: EventTarget }).heldSource = this;
        }
        close() {}
      }
      Object.defineProperty(window, "EventSource", { value: HeldEventSource });
    });
    await page.goto(`/rooms/${roomId}`);
    await expect
      .poll(() =>
        page.evaluate(() =>
          Boolean(
            (window as unknown as { heldSource?: EventTarget }).heldSource,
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
    const draft = "Fictional partner draft during disconnected pagination.";
    await page.getByLabel("Message the room").fill(draft);

    let headReads = 0;
    let heldHeadFetched = false;
    let heldHeadVersion = 0;
    const headGate = new Promise<void>((resolve) => {
      releaseHead = resolve;
    });
    await page.route(
      (url) =>
        url.pathname === `/api/rooms/${roomId}` &&
        !url.searchParams.has("cursor"),
      async (route) => {
        headReads += 1;
        if (headReads !== 1) return route.continue();
        const response = await route.fetch();
        expect(response.status()).toBe(200);
        heldHeadVersion = ((await response.json()).data as RoomReadModel)
          .roomVersion;
        heldHeadFetched = true;
        await headGate;
        await route.fulfill({ response });
      },
    );
    const correction = await maya.request.post(
      `/api/cases/${caseId}/shared-claims/${ownerSource.claimId}/corrections`,
      {
        headers: { "Idempotency-Key": `${identity}_correction` },
        data: {
          action: "correct",
          exactText: "A fictional corrected shared source.",
          claimType: "perspective",
          expectedClaimVersion: ownerSource.sourceVersion,
          expectedSourceCapsuleVersion: ownerSource.sourceCapsuleVersion,
          expectedRoomVersion: baseline.roomVersion,
        },
      },
    );
    expect(correction.status()).toBe(200);
    const changed = (await correction.json()).data as {
      roomVersion: number;
      invalidatedFrame: boolean;
      invalidatedInterventionCount: number;
    };
    expect(changed.invalidatedFrame).toBe(true);
    expect(changed.invalidatedInterventionCount).toBe(1);

    const pageRead = page.waitForResponse((response) => {
      const url = new URL(response.url());
      return (
        response.request().method() === "GET" &&
        url.pathname === `/api/rooms/${roomId}` &&
        url.searchParams.has("cursor")
      );
    });
    await page.getByRole("button", { name: "Load older messages" }).click();
    const response = await pageRead;
    expect(response.status()).toBe(200);
    const older = (await response.json()).data as RoomReadModel;
    expect(older.roomVersion).toBe(changed.roomVersion);
    expect(older.sharedFrame).toBeNull();
    expect(older.roomVersion).toBeGreaterThan(baseline.roomVersion);
    await expect.poll(() => heldHeadFetched).toBe(true);
    expect(heldHeadVersion).toBe(changed.roomVersion);

    await expect(
      page.locator(`[data-message-id="${guideReply.id}"]`),
    ).toHaveCount(0);
    await expect(
      timeline.getByText("A shared summary is ready.", { exact: true }),
    ).toHaveCount(0);
    await expect(page.getByLabel("Message the room")).toHaveValue(draft);
    await expect(
      page.getByRole("button", { name: "Safety & leave" }),
    ).toBeVisible();

    await openDetailsPath(page, "Room settings");
    const manualRefresh = page.getByRole("button", {
      name: "Refresh messages",
    });
    await expect(manualRefresh).toBeEnabled();
    const manualRead = page.waitForResponse((candidate) => {
      const url = new URL(candidate.url());
      return (
        candidate.request().method() === "GET" &&
        url.pathname === `/api/rooms/${roomId}` &&
        !url.searchParams.has("cursor")
      );
    });
    await manualRefresh.click();
    expect((await manualRead).status()).toBe(200);
    await expect.poll(() => headReads).toBeGreaterThanOrEqual(2);
    await expect(
      page.locator('[data-source-reconciliation="connection"]'),
    ).toHaveCount(0);
    await page.getByRole("button", { name: "Close Room tools" }).click();
    await expect(
      page.locator(`[data-message-id="${guideReply.id}"]`),
    ).toHaveCount(0);
    await expect(page.getByLabel("Message the room")).toHaveValue(draft);

    const laterText = "Fictional human message after the manual refresh.";
    await page.getByLabel("Message the room").fill(laterText);
    const sent = page.waitForResponse((candidate) => {
      const url = new URL(candidate.url());
      return (
        candidate.request().method() === "POST" &&
        url.pathname === `/api/rooms/${roomId}/messages`
      );
    });
    await page.getByRole("button", { name: "Send message" }).click();
    expect((await sent).status()).toBe(200);
    await expect(timeline.getByText(laterText, { exact: true })).toBeVisible();

    const releasedRead = page.waitForResponse((candidate) => {
      const url = new URL(candidate.url());
      return (
        candidate.request().method() === "GET" &&
        url.pathname === `/api/rooms/${roomId}` &&
        !url.searchParams.has("cursor")
      );
    });
    releaseHead();
    expect((await releasedRead).status()).toBe(200);
    // Let the held fetch body and its mounted component continuation run.
    await page.evaluate(
      () => new Promise((resolve) => setTimeout(resolve, 200)),
    );
    await expect(timeline.getByText(laterText, { exact: true })).toBeVisible();
    await expect(
      page.locator(`[data-message-id="${guideReply.id}"]`),
    ).toHaveCount(0);
    await expect(
      timeline.getByText("A shared summary is ready.", { exact: true }),
    ).toHaveCount(0);
  } finally {
    releaseHead();
    await Promise.all([maya.close(), daniel.close()]);
  }
});
