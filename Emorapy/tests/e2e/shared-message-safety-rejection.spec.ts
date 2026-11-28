import { expect, test } from "@playwright/test";

import type { RoomReadModel } from "@/shared/contracts/room";

import { createActiveRoom, startSession } from "./support/active-room";

test("[EMO-ACTIVE-069] a real safety-hold message rejection enters neutral Room state", async ({
  baseURL,
  browser,
}) => {
  test.setTimeout(120_000);
  if (!baseURL) throw new Error("Playwright base URL is required.");
  const identity = `shared_message_safety_rejection_${Date.now()}`;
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
    const roomResponse = await maya.request.get(`/api/cases/${caseId}/room`);
    expect(roomResponse.status()).toBe(200);
    const room = (await roomResponse.json()).data as RoomReadModel;
    const me = await maya.request.get("/api/me");
    expect(me.status()).toBe(200);
    const mayaId = (await me.json()).data.id as string;

    await page.addInitScript(() => {
      class HeldEventSource extends EventTarget {
        onopen = null;
        onerror = null;
        close() {}
      }
      Object.defineProperty(window, "EventSource", { value: HeldEventSource });
    });
    const initialRead = page.waitForResponse((response) => {
      const url = new URL(response.url());
      return (
        response.request().method() === "GET" &&
        url.pathname === `/api/rooms/${room.roomId}` &&
        !url.searchParams.has("cursor")
      );
    });
    await page.goto(`/rooms/${room.roomId}`);
    expect((await initialRead).status()).toBe(200);
    const composer = page.getByLabel("Message the room");
    const draft = "Fictional unsent human draft before a shared safety hold.";
    await composer.fill(draft);
    const storageKey = `emorapy:room-draft:v1:${mayaId}:${room.roomId}`;
    const savedDraft = () =>
      page.evaluate((key) => {
        const value = sessionStorage.getItem(key);
        return value ? JSON.parse(value).text : null;
      }, storageKey);
    await expect.poll(savedDraft).toBe(draft);

    // Activate the hold through the actual service after the page is mounted.
    // Held EventSource ensures the message command is the observed boundary.
    const openedResponse = await daniel.request.post(
      `/api/cases/${caseId}/safety/checks`,
      {
        headers: { "Idempotency-Key": `${identity}_open` },
        data: { expectedCaseVersion: room.roomVersion },
      },
    );
    expect(openedResponse.status()).toBe(200);
    const opened = (await openedResponse.json()).data as {
      caseVersion: number;
      check: { id: string; version: number };
    };
    const heldResponse = await daniel.request.post(
      `/api/cases/${caseId}/safety/checks/${opened.check.id}/actions`,
      {
        headers: { "Idempotency-Key": `${identity}_hold` },
        data: {
          expectedCheckVersion: opened.check.version,
          expectedCaseVersion: opened.caseVersion,
          action: "activate_hold",
        },
      },
    );
    expect(heldResponse.status()).toBe(200);
    expect((await heldResponse.json()).data.state).toBe("safety_hold");

    let messagePosts = 0;
    let aiPosts = 0;
    page.on("request", (request) => {
      if (request.method() !== "POST") return;
      const path = new URL(request.url()).pathname;
      if (path === `/api/rooms/${room.roomId}/messages`) messagePosts += 1;
      if (path.startsWith(`/api/cases/${caseId}/interventions`)) aiPosts += 1;
    });
    const messageResponse = page.waitForResponse((response) => {
      const url = new URL(response.url());
      return (
        response.request().method() === "POST" &&
        url.pathname === `/api/rooms/${room.roomId}/messages`
      );
    });
    await page.getByRole("button", { name: "Send message" }).click();
    const rejected = await messageResponse;
    expect(rejected.status()).toBe(423);
    expect((await rejected.json()).error.code).toBe("safety_hold");
    await expect(
      page.getByRole("heading", { name: "Reload this room to continue." }),
    ).toBeVisible();
    await expect(composer).toHaveCount(0);
    await expect(page.getByText(draft, { exact: false })).toHaveCount(0);
    await expect(page.getByLabel("Preserved unsent draft")).toHaveCount(0);
    expect(await savedDraft()).toBe(draft);
    expect(messagePosts).toBe(1);
    expect(aiPosts).toBe(0);
  } finally {
    await Promise.all([maya.close(), daniel.close()]);
  }
});

test("[EMO-ACTIVE-069] a real safety hold fences an unknown-message receipt check", async ({
  baseURL,
  browser,
}) => {
  test.setTimeout(120_000);
  if (!baseURL) throw new Error("Playwright base URL is required.");
  const identity = `shared_receipt_safety_${Date.now()}`;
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
    const roomResponse = await maya.request.get(`/api/cases/${caseId}/room`);
    expect(roomResponse.status()).toBe(200);
    const room = (await roomResponse.json()).data as RoomReadModel;
    const me = await maya.request.get("/api/me");
    expect(me.status()).toBe(200);
    const mayaId = (await me.json()).data.id as string;
    await page.addInitScript(() => {
      class HeldEventSource extends EventTarget {
        onopen = null;
        onerror = null;
        close() {}
      }
      Object.defineProperty(window, "EventSource", { value: HeldEventSource });
    });
    const initialRead = page.waitForResponse((response) => {
      const url = new URL(response.url());
      return (
        response.request().method() === "GET" &&
        url.pathname === `/api/rooms/${room.roomId}` &&
        !url.searchParams.has("cursor")
      );
    });
    await page.goto(`/rooms/${room.roomId}`);
    expect((await initialRead).status()).toBe(200);

    let messagePosts = 0;
    let receiptChecks = 0;
    let aiPosts = 0;
    page.on("request", (request) => {
      if (request.method() !== "POST") return;
      const path = new URL(request.url()).pathname;
      if (path === `/api/rooms/${room.roomId}/messages`) messagePosts += 1;
      if (path === `/api/rooms/${room.roomId}/messages/receipt-query`)
        receiptChecks += 1;
      if (path.startsWith(`/api/cases/${caseId}/interventions`)) aiPosts += 1;
    });
    await page.route(`**/api/rooms/${room.roomId}/messages`, async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      // The command never reaches the server; the client sees an ambiguous 503.
      return route.fulfill({
        status: 503,
        json: { error: { code: "internal_failure" } },
      });
    });
    const draft = "Fictional unsent text while the message outcome is unknown.";
    const storageKey = `emorapy:room-draft:v1:${mayaId}:${room.roomId}`;
    const savedDraft = () =>
      page.evaluate((key) => {
        const value = sessionStorage.getItem(key);
        return value ? JSON.parse(value).text : null;
      }, storageKey);
    const composer = page.getByLabel("Message the room");
    await composer.fill(draft);
    await expect.poll(savedDraft).toBe(draft);
    await page.getByRole("button", { name: "Send message" }).click();
    await expect(
      page.getByRole("button", { name: "Check message status" }),
    ).toBeVisible();
    expect(messagePosts).toBe(1);

    const openedResponse = await daniel.request.post(
      `/api/cases/${caseId}/safety/checks`,
      {
        headers: { "Idempotency-Key": `${identity}_open` },
        data: { expectedCaseVersion: room.roomVersion },
      },
    );
    expect(openedResponse.status()).toBe(200);
    const opened = (await openedResponse.json()).data as {
      caseVersion: number;
      check: { id: string; version: number };
    };
    const heldResponse = await daniel.request.post(
      `/api/cases/${caseId}/safety/checks/${opened.check.id}/actions`,
      {
        headers: { "Idempotency-Key": `${identity}_hold` },
        data: {
          expectedCheckVersion: opened.check.version,
          expectedCaseVersion: opened.caseVersion,
          action: "activate_hold",
        },
      },
    );
    expect(heldResponse.status()).toBe(200);
    expect((await heldResponse.json()).data.state).toBe("safety_hold");
    const receiptResponse = page.waitForResponse((response) => {
      const url = new URL(response.url());
      return (
        response.request().method() === "POST" &&
        url.pathname === `/api/rooms/${room.roomId}/messages/receipt-query`
      );
    });
    await page.getByRole("button", { name: "Check message status" }).click();
    const rejected = await receiptResponse;
    expect(rejected.status()).toBe(423);
    expect((await rejected.json()).error.code).toBe("safety_hold");
    await expect(
      page.getByRole("heading", { name: "Reload this room to continue." }),
    ).toBeVisible();
    await expect(composer).toHaveCount(0);
    await expect(page.getByText(draft, { exact: false })).toHaveCount(0);
    expect(await savedDraft()).toBe(draft);
    expect(messagePosts).toBe(1);
    expect(receiptChecks).toBe(1);
    expect(aiPosts).toBe(0);
  } finally {
    await Promise.all([maya.close(), daniel.close()]);
  }
});
