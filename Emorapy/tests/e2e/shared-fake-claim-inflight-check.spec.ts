import { expect, test, type Browser, type Page } from "@playwright/test";

import type { RoomReadModel } from "../../src/shared/contracts/room";
import {
  createActiveRoom,
  enableMention,
  startSession,
} from "./support/active-room";
import { openDetailsPath } from "./support/details-card";

async function setupRoom(browser: Browser, baseURL: string, label: string) {
  const identity = `fake_check_inflight_${label}_${Date.now()}`;
  const maya = await browser.newContext({
    baseURL,
    viewport: { width: 390, height: 844 },
  });
  const daniel = await browser.newContext({ baseURL });
  const page = await maya.newPage();
  const partner = await daniel.newPage();
  await Promise.all([
    startSession(page, "Maya"),
    startSession(partner, "Daniel"),
  ]);
  const { caseId } = await createActiveRoom(maya, daniel, identity);
  const roomId = await enableMention(maya, daniel, caseId, identity);
  const principal = await maya.request.get("/api/me");
  expect(principal.status()).toBe(200);
  const actorId = (await principal.json()).data.id as string;
  const current = await maya.request.get(`/api/rooms/${roomId}`);
  expect(current.status()).toBe(200);
  const currentRoom = (await current.json()).data as RoomReadModel;
  const sourceId = crypto.randomUUID();
  const source = await maya.request.post(`/api/rooms/${roomId}/messages`, {
    headers: {
      "Idempotency-Key": `${identity}_message`,
      "X-Emorapy-Expected-Principal": actorId,
    },
    data: {
      text: "@Emorapy, consider this fictional point.",
      clientMessageId: sourceId,
      expectedRoomVersion: currentRoom.roomVersion,
      facilitatorRequested: true,
      requestKind: "direct_conversation",
      replyTo: null,
    },
  });
  expect(source.status()).toBe(200);
  const savedRoom = (await source.json()).data as RoomReadModel;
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
      }
      close() {
        this.readyState = 2;
      }
    }
    Object.defineProperty(window, "EventSource", { value: HeldEventSource });
  });
  return {
    maya,
    daniel,
    page,
    caseId,
    roomId,
    actorId,
    sourceId,
    savedRoom,
    identity,
  };
}

async function refreshRoom(page: Page, roomId: string) {
  await openDetailsPath(page, "Room settings");
  const response = page.waitForResponse(
    (candidate) =>
      candidate.request().method() === "GET" &&
      new URL(candidate.url()).pathname === `/api/rooms/${roomId}`,
  );
  await page.getByRole("button", { name: "Refresh messages" }).click();
  expect((await response).status()).toBe(200);
  await page.getByRole("button", { name: "Close Room tools" }).click();
}

test("[EMO-ACTIVE-067] a fake claim can be checked while the same page's original request is held", async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(90_000);
  if (!baseURL) throw new Error("An isolated loopback test URL is required.");
  const room = await setupRoom(browser, baseURL, "same_page");
  const { maya, daniel, page, caseId, roomId, actorId, sourceId } = room;
  let releaseOriginal = () => {};
  let signalOriginal = () => {};
  const originalHeld = new Promise<void>((resolve) => {
    signalOriginal = resolve;
  });
  const originalRelease = new Promise<void>((resolve) => {
    releaseOriginal = resolve;
  });
  let generationPosts = 0;
  let checks = 0;
  try {
    await page.route(`**/api/cases/${caseId}/interventions`, async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      generationPosts += 1;
      signalOriginal();
      await originalRelease;
      return route.fulfill({
        status: 503,
        json: { error: { code: "delivery_unknown", message: "Unconfirmed." } },
      });
    });
    await page.route(
      (url) =>
        url.pathname === `/api/rooms/${roomId}` &&
        !url.searchParams.has("cursor"),
      async (route) => {
        if (route.request().method() !== "GET") return route.continue();
        const response = await route.fetch();
        expect(response.status()).toBe(200);
        const payload = await response.json();
        if (generationPosts > 0) {
          const source = payload.data.messages.find(
            (item: { id: string }) => item.id === sourceId,
          );
          expect(source).toBeTruthy();
          source.facilitatorRequestStatus = "pending";
          source.facilitatorRequestRecoverable = true;
          source.facilitatorRequestCheckAvailable = true;
        }
        return route.fulfill({ response, json: payload });
      },
    );
    await page.route(
      `**/api/cases/${caseId}/interventions/reconcile`,
      async (route) => {
        expect(route.request().headers()["x-emorapy-expected-principal"]).toBe(
          actorId,
        );
        expect(route.request().postDataJSON()).toEqual({
          directMentionMessageId: sourceId,
        });
        checks += 1;
        return route.fulfill({
          status: 200,
          json: {
            data: { sourceMessageId: sourceId, state: "delivery_unknown" },
            meta: {
              schemaVersion: "v1",
              generatedAt: new Date().toISOString(),
            },
          },
        });
      },
    );
    await page.bringToFront();
    await page.goto(`/rooms/${roomId}`);
    // The initial recovery must settle before Resume captures its Room snapshot.
    await expect(
      page.locator('[role="status"][data-state="live"]'),
    ).toHaveCount(1);
    await page
      .getByLabel("Message the room")
      .fill("Fictional draft while the original request is held.");
    await page.getByRole("button", { name: "Resume AI response" }).click();
    await originalHeld;
    await refreshRoom(page, roomId);
    const check = page.getByRole("button", { name: "Check AI response" });
    await expect(check).toBeVisible();
    await expect(check).toBeEnabled({ timeout: 5_000 });
    await check.click();
    await expect.poll(() => checks).toBe(1);
    await expect(page.getByLabel("AI response status")).toHaveAttribute(
      "data-ai-request-status",
      "delivery_unknown",
    );
    const originalResponse = page.waitForResponse(
      (candidate) =>
        candidate.request().method() === "POST" &&
        new URL(candidate.url()).pathname ===
          `/api/cases/${caseId}/interventions`,
    );
    const followingReadback = page.waitForResponse(
      (candidate) =>
        candidate.request().method() === "GET" &&
        new URL(candidate.url()).pathname === `/api/rooms/${roomId}`,
    );
    releaseOriginal();
    expect((await originalResponse).status()).toBe(503);
    expect((await followingReadback).status()).toBe(200);
    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
    await expect(page.getByLabel("AI response status")).toHaveAttribute(
      "data-ai-request-status",
      "delivery_unknown",
    );
    await expect(page.getByLabel("Message the room")).toHaveValue(
      "Fictional draft while the original request is held.",
    );
    expect(generationPosts).toBe(1);
  } finally {
    releaseOriginal();
    await Promise.all([maya.close(), daniel.close()]);
  }
});

test("[EMO-ACTIVE-067] a delayed pending check cannot replace a newly observed published reply", async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(90_000);
  if (!baseURL) throw new Error("An isolated loopback test URL is required.");
  const room = await setupRoom(browser, baseURL, "late_pending");
  const {
    maya,
    daniel,
    page,
    caseId,
    roomId,
    actorId,
    sourceId,
    savedRoom,
    identity,
  } = room;
  let projectPending = true;
  let signalCheck = () => {};
  let releaseCheck = () => {};
  const checkHeld = new Promise<void>((resolve) => {
    signalCheck = resolve;
  });
  const checkRelease = new Promise<void>((resolve) => {
    releaseCheck = resolve;
  });
  let checks = 0;
  let pageGenerationPosts = 0;
  try {
    await page.route(
      (url) =>
        url.pathname === `/api/rooms/${roomId}` &&
        !url.searchParams.has("cursor"),
      async (route) => {
        if (route.request().method() !== "GET") return route.continue();
        const response = await route.fetch();
        expect(response.status()).toBe(200);
        const payload = await response.json();
        if (projectPending) {
          const source = payload.data.messages.find(
            (item: { id: string }) => item.id === sourceId,
          );
          expect(source).toBeTruthy();
          source.facilitatorRequestStatus = "pending";
          source.facilitatorRequestRecoverable = true;
          source.facilitatorRequestCheckAvailable = true;
        }
        return route.fulfill({ response, json: payload });
      },
    );
    await page.route(`**/api/cases/${caseId}/interventions`, async (route) => {
      if (route.request().method() === "POST") pageGenerationPosts += 1;
      return route.continue();
    });
    await page.route(
      `**/api/cases/${caseId}/interventions/reconcile`,
      async (route) => {
        expect(route.request().headers()["x-emorapy-expected-principal"]).toBe(
          actorId,
        );
        expect(route.request().postDataJSON()).toEqual({
          directMentionMessageId: sourceId,
        });
        checks += 1;
        signalCheck();
        await checkRelease;
        return route.fulfill({
          status: 200,
          json: {
            data: { sourceMessageId: sourceId, state: "pending" },
            meta: {
              schemaVersion: "v1",
              generatedAt: new Date().toISOString(),
            },
          },
        });
      },
    );
    await page.goto(`/rooms/${roomId}`);
    await refreshRoom(page, roomId);
    await page
      .getByLabel("Message the room")
      .fill("Fictional unsent draft remains.");
    const check = page.getByRole("button", { name: "Check AI response" });
    await expect(check).toBeVisible({ timeout: 5_000 });
    await check.click();
    await checkHeld;

    const generated = await maya.request.post(
      `/api/cases/${caseId}/interventions`,
      {
        headers: { "Idempotency-Key": `${identity}_real_fake` },
        data: {
          directMentionMessageId: sourceId,
          expectedRoomVersion: savedRoom.roomVersion,
          expectedCharterVersion: savedRoom.charter.version,
        },
      },
    );
    expect(generated.status()).toBe(200);
    projectPending = false;
    await refreshRoom(page, roomId);
    const source = page.locator(`[data-message-id="${sourceId}"]`);
    await expect(source.getByLabel("AI response status")).toHaveCount(0);
    const response = page.waitForResponse(
      (candidate) =>
        candidate.request().method() === "POST" &&
        new URL(candidate.url()).pathname ===
          `/api/cases/${caseId}/interventions/reconcile`,
    );
    releaseCheck();
    expect((await response).status()).toBe(200);
    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
    await expect(
      page.getByText(
        "The AI response is still unconfirmed. You can check again.",
      ),
    ).toHaveCount(0);
    await expect(source.getByLabel("AI response status")).toHaveCount(0);
    await expect(page.getByLabel("Message the room")).toHaveValue(
      "Fictional unsent draft remains.",
    );
    expect(checks).toBe(1);
    expect(pageGenerationPosts).toBe(0);
  } finally {
    releaseCheck();
    await Promise.all([maya.close(), daniel.close()]);
  }
});
