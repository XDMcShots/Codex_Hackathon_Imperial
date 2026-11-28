import { expect } from "@playwright/test";
import { test } from "./support/isolated-fictional-app";
import type { RoomReadModel } from "@/shared/contracts/room";
import {
  createActiveRoom,
  enableMention,
  startSession,
} from "./support/active-room";
import { openDetailsPath } from "./support/details-card";

test("[ACTIVE-082] late real Guide 401 neutralizes the prior unlink view and sidebar", async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(90_000);
  if (
    !baseURL ||
    process.env.APP_ENV !== "test" ||
    process.env.MODEL_PROVIDER !== "fake"
  )
    throw new Error("isolated fake required");
  const identity = `guide_late_unlink_${Date.now()}`;
  const maya = await browser.newContext({ baseURL });
  const daniel = await browser.newContext({ baseURL });
  const observer = await browser.newContext({ baseURL });
  const page = await maya.newPage();
  let releaseUnlink = () => {};
  let releaseDenial = () => {};
  let holdBackground = false;
  let releaseBackground = () => {};
  const backgroundGate = new Promise<void>((resolve) => {
    releaseBackground = resolve;
  });
  try {
    await Promise.all([
      startSession(page, "Maya"),
      startSession(await daniel.newPage(), "Daniel"),
      startSession(await observer.newPage(), "Maya"),
    ]);
    const { caseId } = await createActiveRoom(maya, daniel, identity);
    const roomId = await enableMention(maya, daniel, caseId, identity);
    const current = (
      await (await maya.request.get(`/api/rooms/${roomId}`)).json()
    ).data as RoomReadModel;
    const frame = await maya.request.post(`/api/cases/${caseId}/frames/runs`, {
      headers: { "Idempotency-Key": `${identity}_frame` },
      data: {
        expectedRoomVersion: current.roomVersion,
        expectedCharterVersion: current.charter.version,
      },
    });
    expect(frame.status()).toBe(200);
    const framed = (
      await (await maya.request.get(`/api/rooms/${roomId}`)).json()
    ).data as RoomReadModel;
    const proposedResponse = await maya.request.post(
      `/api/rooms/${roomId}/charters`,
      {
        headers: { "Idempotency-Key": `${identity}_guide` },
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
    if (!proposed.pendingCharter) throw new Error("Expected Guide proposal.");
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
    const actor = (await (await maya.request.get("/api/me")).json()).data
      .id as string;
    const targetId = crypto.randomUUID();
    const target = await maya.request.post(`/api/rooms/${roomId}/messages`, {
      headers: {
        "Idempotency-Key": `${identity}_selected`,
        "X-Emorapy-Expected-Principal": actor,
      },
      data: {
        text: "Fictional selected source.",
        clientMessageId: targetId,
        expectedRoomVersion: approved.roomVersion,
        facilitatorRequested: false,
      },
    });
    expect(target.status()).toBe(200);
    const selected = (await target.json()).data as RoomReadModel;
    const sourceId = crypto.randomUUID();
    const mention = await maya.request.post(`/api/rooms/${roomId}/messages`, {
      headers: {
        "Idempotency-Key": `${identity}_mention`,
        "X-Emorapy-Expected-Principal": actor,
      },
      data: {
        text: "@Emorapy, clarify this fictional message.",
        clientMessageId: sourceId,
        expectedRoomVersion: selected.roomVersion,
        facilitatorRequested: true,
        requestKind: "selected_message_clarification",
        replyTo: { messageId: targetId, messageVersion: 1 },
      },
    });
    expect(mention.status()).toBe(200);
    const prepared = (await mention.json()).data as RoomReadModel;
    expect(
      prepared.messages.find((message) => message.id === sourceId),
    ).toMatchObject({
      facilitatorRequestKind: "selected_message_clarification",
      facilitatorRequestStatus: "pending",
    });
    expect(
      (
        await maya.request.post("/api/private/threads", {
          headers: { "Idempotency-Key": `${identity}_thread` },
        })
      ).status(),
    ).toBe(200);
    await page.addInitScript(() => {
      class OpenEventSource extends EventTarget {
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
        }
        close() {
          this.readyState = 2;
        }
      }
      Object.defineProperty(window, "EventSource", { value: OpenEventSource });
    });
    await page.goto(`/rooms/${roomId}`);
    const resume = page.getByRole("button", { name: "Resume AI response" });
    await expect(resume).toBeVisible();
    const composer = page.getByLabel("Message the room");
    const draft = "FICTIONAL_GUIDE_SIDEBAR_HUMAN_DRAFT";
    await composer.fill(draft);
    const storageKey = `emorapy:room-draft:v1:${actor}:${roomId}`;
    const storedDraft = () =>
      page.evaluate(
        (key) => JSON.parse(sessionStorage.getItem(key) ?? "null")?.text,
        storageKey,
      );
    await expect.poll(storedDraft).toBe(draft);
    const metadata = page
      .getByRole("navigation", { name: "Conversation history" })
      .locator("[data-thread-id]")
      .first();
    await expect(metadata).toBeVisible();
    // Unlink mounts an independent lifecycle read. Keep its real denial
    // pending so only the target late command 401 can invalidate this view.
    await page.route(
      `**/api/relationships/${prepared.relationshipId}/lifecycle`,
      async (route) => {
        if (holdBackground && route.request().method() === "GET")
          await backgroundGate;
        await route.continue().catch(() => undefined);
      },
    );
    let unlinkSaved = false;
    const unlinkGate = new Promise<void>((resolve) => {
      releaseUnlink = resolve;
    });
    await page.route(
      `**/api/relationships/${prepared.relationshipId}/unlink`,
      async (route) => {
        const result = await route.fetch();
        expect(result.status()).toBe(200);
        unlinkSaved = true;
        await unlinkGate;
        await route.fulfill({ response: result });
      },
    );
    await openDetailsPath(
      page,
      "Room settings",
      "Relationship controls",
      "Connection",
    );
    await page.getByRole("button", { name: "End relationship link" }).click();
    await page.getByRole("button", { name: "Confirm end link" }).click();
    await expect.poll(() => unlinkSaved).toBe(true);
    holdBackground = true;
    await page.getByRole("button", { name: "Close Room tools" }).click();
    const otherId = (await (await daniel.request.get("/api/me")).json()).data
      .id as string;
    expect(
      (
        await maya.request.post("/api/demo/session", {
          data: { fictionalPrincipalKey: "daniel" },
        })
      ).status(),
    ).toBe(200);
    expect((await (await maya.request.get("/api/me")).json()).data.id).toBe(
      otherId,
    );
    let status = 0;
    let code = "";
    let guidePosts = 0;
    const denialGate = new Promise<void>((resolve) => {
      releaseDenial = resolve;
    });
    await page.route(
      `**/api/cases/${caseId}/interventions/guide`,
      async (route) => {
        guidePosts++;
        expect(route.request().headers()["x-emorapy-expected-principal"]).toBe(
          actor,
        );
        expect(route.request().postDataJSON()).toMatchObject({
          directMentionMessageId: sourceId,
          selectedMessageId: targetId,
        });
        const result = await route.fetch();
        status = result.status();
        code = (await result.json()).error.code;
        await denialGate;
        await route.fulfill({ response: result });
      },
    );
    await resume.click();
    await expect.poll(() => status).toBe(401);
    expect(code).toBe("unauthenticated");
    releaseUnlink();
    // Observe unlink view before the actual Guide denial is delivered.
    await expect(page.getByLabel("Preserved unsent draft")).toBeVisible();
    await expect(page.getByLabel("Preserved unsent draft")).toHaveValue(draft);
    await expect(metadata).toBeVisible();
    const delivered = page.waitForResponse(
      (candidate) =>
        candidate.request().method() === "POST" &&
        new URL(candidate.url()).pathname ===
          `/api/cases/${caseId}/interventions/guide` &&
        candidate.status() === 401,
    );
    releaseDenial();
    expect((await delivered).status()).toBe(401);
    await expect
      .soft(
        page.getByRole("heading", { name: "Reload this room to continue." }),
      )
      .toBeVisible({ timeout: 2_000 });
    await expect.soft(page.getByLabel("Preserved unsent draft")).toHaveCount(0);
    await expect.soft(metadata).toBeHidden({ timeout: 2_000 });
    await expect.poll(storedDraft).toBe(draft);
    expect(guidePosts).toBe(1);
  } finally {
    releaseUnlink();
    releaseDenial();
    releaseBackground();
    await Promise.all([maya.close(), daniel.close(), observer.close()]);
  }
});
