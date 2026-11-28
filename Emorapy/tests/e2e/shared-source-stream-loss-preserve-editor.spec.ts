import { expect, test } from "@playwright/test";

import type { RoomReadModel } from "@/shared/contracts/room";

import {
  createActiveRoom,
  enableMention,
  startSession,
} from "./support/active-room";
import { openDetailsPath } from "./support/details-card";

test("[EMO-ACTIVE-070] a stream hold preserves an unsubmitted source editor on the same authorized version", async ({
  baseURL,
  browser,
}) => {
  test.fixme(
    true,
    "Resolve the ACTIVE-068 current-identity boundary before enabling transport reconciliation and editor preservation.",
  );
  test.setTimeout(90_000);
  if (!baseURL) throw new Error("Playwright base URL is required.");
  const identity = `source_stream_editor_${Date.now()}`;
  const maya = await browser.newContext({
    baseURL,
    viewport: { width: 390, height: 844 },
  });
  const daniel = await browser.newContext({ baseURL });
  const page = await maya.newPage();
  const other = await daniel.newPage();
  let releaseRoomRead = () => {};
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
    if (!ownerSource) throw new Error("Expected Maya's shared Frame source.");
    const proposalResponse = await maya.request.post(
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
    expect(proposalResponse.status()).toBe(200);
    const proposal = (await proposalResponse.json()).data as RoomReadModel;
    if (!proposal.pendingCharter) throw new Error("Expected a Guide proposal.");
    const approvalResponse = await daniel.request.post(
      `/api/rooms/${roomId}/charters/${proposal.pendingCharter.version}/decisions`,
      {
        headers: { "Idempotency-Key": `${identity}_guide_approval` },
        data: {
          decision: "approve",
          expectedRoomVersion: proposal.roomVersion,
          expectedEffectiveCharterVersion: proposal.charter.version,
          expectedPendingCharterVersion: proposal.pendingCharter.version,
        },
      },
    );
    expect(approvalResponse.status()).toBe(200);
    const approved = (await approvalResponse.json()).data as RoomReadModel;
    const selectedId = crypto.randomUUID();
    const selectedText =
      "A fictional human message selected for Guide support.";
    const selectedResponse = await maya.request.post(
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
    const baselineResponse = await maya.request.get(`/api/rooms/${roomId}`);
    expect(baselineResponse.status()).toBe(200);
    const baseline = (await baselineResponse.json()).data as RoomReadModel;
    expect(baseline.sharedFrame?.id).toBe(framed.sharedFrame?.id);

    await page.addInitScript(() => {
      class ControlledEventSource extends EventTarget {
        onopen: ((event: Event) => void) | null = null;
        onerror: ((event: Event) => void) | null = null;
        constructor() {
          super();
          (
            window as unknown as { testRoomSource: ControlledEventSource }
          ).testRoomSource = this;
        }
        close() {}
      }
      Object.defineProperty(window, "EventSource", {
        value: ControlledEventSource,
      });
    });
    await page.goto(`/rooms/${roomId}`);
    await expect
      .poll(() =>
        page.evaluate(() =>
          Boolean(
            (window as unknown as { testRoomSource?: unknown }).testRoomSource,
          ),
        ),
      )
      .toBe(true);
    const timeline = page.getByLabel("Room messages", { exact: true });
    await expect(
      timeline.getByText("A shared summary is ready.", { exact: true }),
    ).toBeVisible();
    await expect(
      page.locator(`[data-message-id="${guideReply.id}"]`),
    ).toBeVisible();
    const humanDraft = "A fictional unsent conversation draft.";
    await page.getByLabel("Message the room").fill(humanDraft);

    const frame = await openDetailsPath(page, "Shared summary");
    await frame
      .getByText("See where each point came from", { exact: true })
      .click();
    const sourceArticle = frame
      .locator("article")
      .filter({ hasText: ownerSource.text })
      .filter({ has: page.getByRole("button", { name: "Correct my source" }) });
    await expect(sourceArticle).toHaveCount(1);
    await sourceArticle
      .getByRole("button", { name: "Correct my source" })
      .click();
    const editedText =
      "A fictional unsubmitted source correction retained only in this view.";
    await sourceArticle.getByLabel("Exact corrected wording").fill(editedText);
    await sourceArticle.getByLabel("Source label").selectOption("need");

    let sourcePosts = 0;
    let humanPosts = 0;
    let aiPosts = 0;
    page.on("request", (request) => {
      if (request.method() !== "POST") return;
      const path = new URL(request.url()).pathname;
      if (
        path.startsWith(`/api/cases/${caseId}/shared-claims/`) &&
        path.endsWith("/corrections")
      )
        sourcePosts += 1;
      if (path === `/api/rooms/${roomId}/messages`) humanPosts += 1;
      if (
        path.startsWith(`/api/cases/${caseId}/interventions`) ||
        path === `/api/cases/${caseId}/frames/runs`
      )
        aiPosts += 1;
    });
    let roomReadHeld = false;
    const readGate = new Promise<void>((resolve) => {
      releaseRoomRead = resolve;
    });
    await page.route(
      (url) =>
        url.pathname === `/api/rooms/${roomId}` &&
        !url.searchParams.has("cursor"),
      async (route) => {
        if (route.request().method() !== "GET") return route.continue();
        const response = await route.fetch();
        expect(response.status()).toBe(200);
        const current = (await response.json()).data as RoomReadModel;
        expect(current.roomVersion).toBe(baseline.roomVersion);
        expect(current.sharedFrame?.id).toBe(baseline.sharedFrame?.id);
        expect(
          current.sharedFrame?.sources.find(
            (source) => source.claimId === ownerSource.claimId,
          ),
        ).toMatchObject({
          sourceUserId: actorId,
          sourceVersion: ownerSource.sourceVersion,
          sourceCapsuleVersion: ownerSource.sourceCapsuleVersion,
        });
        roomReadHeld = true;
        await readGate;
        return route.fulfill({ response });
      },
    );
    await page.evaluate(() => {
      const source = (
        window as unknown as {
          testRoomSource: { onerror: ((event: Event) => void) | null };
        }
      ).testRoomSource;
      if (!source.onerror) throw new Error("Expected stream error handler.");
      source.onerror(new Event("error"));
    });
    await expect.poll(() => roomReadHeld).toBe(true);
    if (await page.getByRole("dialog", { name: "Room tools" }).isVisible()) {
      await page.getByRole("button", { name: "Close Room tools" }).click();
    }
    await expect(page.locator("[data-source-reconciliation]")).toBeVisible();
    await expect(
      timeline.getByText("A shared summary is ready.", { exact: true }),
    ).toHaveCount(0);
    await expect(
      page.locator(`[data-message-id="${guideReply.id}"]`),
    ).toHaveCount(0);
    await expect(
      timeline
        .locator(`article[data-message-id="${selectedId}"]`)
        .getByText(selectedText, { exact: true }),
    ).toBeVisible();
    await expect(page.getByLabel("Message the room")).toHaveValue(humanDraft);
    await expect(
      page.getByRole("button", { name: "Safety & leave" }),
    ).toBeVisible();
    await page.getByRole("button", { name: "Open Room tools" }).click();
    await expect(
      page.getByRole("tab", { name: "Work together" }),
    ).toBeDisabled();
    await expect(
      page.getByRole("button", { name: "Correct my source" }),
    ).toHaveCount(0);
    await page.getByRole("button", { name: "Close Room tools" }).click();
    expect(sourcePosts).toBe(0);
    expect(humanPosts).toBe(0);
    expect(aiPosts).toBe(0);

    releaseRoomRead();
    await expect(page.locator("[data-source-reconciliation]")).toHaveCount(0);
    const currentActor = await maya.request.get("/api/me");
    expect(currentActor.status()).toBe(200);
    expect((await currentActor.json()).data.id).toBe(actorId);
    await expect(page.getByLabel("Message the room")).toHaveValue(humanDraft);
    const currentFrame = await openDetailsPath(page, "Shared summary");
    const sourcesSummary = currentFrame.getByText(
      "See where each point came from",
      { exact: true },
    );
    if (
      (await sourcesSummary
        .locator("xpath=ancestor-or-self::details[1]")
        .getAttribute("open")) === null
    ) {
      await sourcesSummary.click();
    }
    const currentSource = currentFrame
      .locator("article")
      .filter({ hasText: ownerSource.text })
      .filter({ has: page.getByRole("button", { name: "Correct my source" }) });
    await expect(currentSource).toHaveCount(1);
    const input = currentSource.getByLabel("Exact corrected wording");
    if ((await input.count()) === 0) {
      await currentSource
        .getByRole("button", { name: "Correct my source" })
        .click();
    }
    await expect(input).toHaveValue(editedText);
    await expect(currentSource.getByLabel("Source label")).toHaveValue("need");
    expect(sourcePosts).toBe(0);
    expect(humanPosts).toBe(0);
    expect(aiPosts).toBe(0);
  } finally {
    releaseRoomRead();
    await Promise.all([maya.close(), daniel.close()]);
  }
});
