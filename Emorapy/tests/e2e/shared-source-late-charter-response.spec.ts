import { expect, test } from "@playwright/test";

import type { RoomReadModel } from "@/shared/contracts/room";

import {
  createActiveRoom,
  enableMention,
  startSession,
} from "./support/active-room";
import { openDetailsPath } from "./support/details-card";

test("[EMO-ACTIVE-070] an earlier charter response cannot restore invalidated shared content", async ({
  baseURL,
  browser,
}) => {
  test.setTimeout(90_000);
  if (!baseURL) throw new Error("Playwright base URL is required.");

  const identity = `source_stale_charter_${Date.now()}`;
  const maya = await browser.newContext({
    baseURL,
    viewport: { width: 390, height: 844 },
  });
  const daniel = await browser.newContext({ baseURL });
  const page = await maya.newPage();
  const other = await daniel.newPage();
  let releaseCharter = () => {};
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
      const originalJson = Response.prototype.json;
      Response.prototype.json = async function () {
        const result = await originalJson.call(this);
        if (result?.receipt?.commandType === "room_charter.propose") {
          (
            window as unknown as { testCharterResponseConsumed: boolean }
          ).testCharterResponseConsumed = true;
        }
        return result;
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
    await expect(
      page.locator(`[data-message-id="${guideReply.id}"]`),
    ).toBeVisible();
    const draft = "Fictional draft while the charter response is held.";
    await page.getByLabel("Message the room").fill(draft);

    let charterPosts = 0;
    let capturedCharter: RoomReadModel | null = null;
    const gate = new Promise<void>((resolve) => {
      releaseCharter = resolve;
    });
    await page.route(
      (url) => url.pathname === `/api/rooms/${roomId}/charters`,
      async (route) => {
        if (route.request().method() !== "POST") return route.continue();
        charterPosts += 1;
        const response = await route.fetch();
        expect(response.status()).toBe(200);
        const payload = await response.json();
        capturedCharter = payload.data as RoomReadModel;
        expect(capturedCharter.sharedFrame).not.toBeNull();
        expect(
          capturedCharter.messages.some(
            (message) => message.id === guideReply.id,
          ),
        ).toBe(true);
        await gate;
        await route.fulfill({ response, json: payload });
      },
    );
    await openDetailsPath(
      page,
      "Context & AI settings",
      "Emorapy in this Room",
    );
    const ledger = page.getByRole("region", {
      name: "What Emorapy can do here",
    });
    await ledger.getByLabel("Setting").selectOption("listen");
    await ledger.getByRole("button", { name: "Propose this change" }).click();
    await expect.poll(() => capturedCharter).not.toBeNull();
    const oldCharter = capturedCharter as unknown as RoomReadModel;

    // The command already committed; install its current state with a separate
    // authenticated head read while its original response remains delayed.
    await openDetailsPath(page, "Room settings");
    const head = page.waitForResponse(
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
    expect((await head).status()).toBe(200);
    await expect(
      page.getByRole("button", { name: "Refresh messages" }),
    ).toBeEnabled();
    await page.getByRole("button", { name: "Close Room tools" }).click();
    await expect(page.getByRole("dialog", { name: "Room tools" })).toHaveCount(
      0,
    );
    await expect(
      page.getByText("Current saved messages loaded."),
    ).toBeVisible();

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
      .fill("A fictional correction after the earlier charter command.");
    await ownerSource.getByLabel("Source label").selectOption("perspective");
    const corrected = page.waitForResponse(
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
    expect((await corrected).status()).toBe(200);
    await expect(
      page.getByText("Correction saved.", { exact: false }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Close Room tools" }),
    ).toBeVisible();
    await page.getByRole("button", { name: "Close Room tools" }).click();
    await expect(page.getByRole("dialog", { name: "Room tools" })).toHaveCount(
      0,
    );
    const latestResponse = await maya.request.get(`/api/rooms/${roomId}`);
    expect(latestResponse.status()).toBe(200);
    const latest = (await latestResponse.json()).data as RoomReadModel;
    expect(latest.roomVersion).toBeGreaterThan(oldCharter.roomVersion);
    expect(latest.latestSourceChange?.action).toBe("corrected");
    expect(latest.sharedFrame).toBeNull();
    expect(
      latest.messages.some((message) => message.id === guideReply.id),
    ).toBe(false);
    expect(latest.messages.some((message) => message.id === reply.id)).toBe(
      true,
    );
    await expect(
      page.locator(`[data-message-id="${guideReply.id}"]`),
    ).toHaveCount(0);

    releaseCharter();
    await page.waitForFunction(
      () =>
        Boolean(
          (window as unknown as { testCharterResponseConsumed?: boolean })
            .testCharterResponseConsumed,
        ),
      null,
      { timeout: 10_000 },
    );
    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
    await expect(
      page.locator(`[data-message-id="${guideReply.id}"]`),
    ).toHaveCount(0);
    await expect(
      page
        .getByLabel("Room messages")
        .getByText("A shared summary is ready.", { exact: true }),
    ).toHaveCount(0);
    await expect(
      page.getByLabel("Room messages").getByText(reply.text, { exact: true }),
    ).toBeVisible();
    await expect(page.getByLabel("Message the room")).toHaveValue(draft);
    expect(charterPosts).toBe(1);
  } finally {
    releaseCharter();
    await Promise.all([maya.close(), daniel.close()]);
  }
});
