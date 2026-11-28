import { test } from "./support/isolated-fictional-app";
import { expect, type Browser, type Page } from "@playwright/test";

import type { RoomReadModel } from "../../src/shared/contracts/room";
import {
  createActiveRoom,
  enableMention,
  startSession,
} from "./support/active-room";
import { openDetailsPath } from "./support/details-card";

async function setup(browser: Browser, baseURL: string, label: string) {
  const identity = `fake_check_current_${label}_${Date.now()}`;
  const maya = await browser.newContext({ baseURL });
  const daniel = await browser.newContext({ baseURL });
  const page = await maya.newPage();
  const partner = await daniel.newPage();
  await Promise.all([
    startSession(page, "Maya"),
    startSession(partner, "Daniel"),
  ]);
  const { caseId } = await createActiveRoom(maya, daniel, identity);
  const roomId = await enableMention(maya, daniel, caseId, identity);
  const actorId = (await (await maya.request.get("/api/me")).json()).data.id;
  const before = (await (await maya.request.get(`/api/rooms/${roomId}`)).json())
    .data as RoomReadModel;
  const sourceId = crypto.randomUUID();
  const saved = await maya.request.post(`/api/rooms/${roomId}/messages`, {
    headers: {
      "Idempotency-Key": `${identity}_message`,
      "X-Emorapy-Expected-Principal": actorId,
    },
    data: {
      text: "@Emorapy, help with this fictional concern.",
      clientMessageId: sourceId,
      expectedRoomVersion: before.roomVersion,
      facilitatorRequested: true,
      requestKind: "direct_conversation",
      replyTo: null,
    },
  });
  expect(saved.status()).toBe(200);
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
  await page.goto(`/rooms/${roomId}`);
  return { maya, daniel, page, partner, caseId, roomId, actorId, sourceId };
}

async function refresh(page: Page, roomId: string) {
  await openDetailsPath(page, "Room settings");
  const response = page.waitForResponse(
    (item) =>
      item.request().method() === "GET" &&
      new URL(item.url()).pathname === `/api/rooms/${roomId}`,
  );
  await page.getByRole("button", { name: "Refresh messages" }).click();
  expect((await response).status()).toBe(200);
  await page.getByRole("button", { name: "Close Room tools" }).click();
}

for (const scenario of [
  "closed",
  "closed_source_missing",
  "session_revoked",
] as const) {
  test(`[EMO-ACTIVE-067] newer real ${scenario} denial is not discarded after a Room snapshot update`, async ({
    browser,
    baseURL,
  }) => {
    test.setTimeout(90_000);
    if (!baseURL) throw new Error("An isolated loopback test URL is required.");
    const room = await setup(browser, baseURL, scenario);
    const { page, partner, maya, daniel, roomId, caseId, actorId, sourceId } =
      room;
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let held = false;
    let generationPosts = 0;
    let omitSource = false;
    try {
      await page.route(
        (url) =>
          url.pathname === `/api/rooms/${roomId}` &&
          !url.searchParams.has("cursor"),
        async (route) => {
          if (route.request().method() !== "GET") return route.continue();
          const response = await route.fetch();
          if (!response.ok()) return route.fulfill({ response });
          const payload = await response.json();
          const source = payload.data.messages.find(
            (item: { id: string }) => item.id === sourceId,
          );
          expect(source).toBeTruthy();
          source.facilitatorRequestStatus = "pending";
          source.facilitatorRequestRecoverable = true;
          source.facilitatorRequestCheckAvailable = true;
          if (omitSource)
            payload.data.messages = payload.data.messages.filter(
              (item: { id: string }) => item.id !== sourceId,
            );
          return route.fulfill({ response, json: payload });
        },
      );
      await refresh(page, roomId);
      await expect(
        page.getByRole("button", { name: "Check AI response" }),
      ).toBeVisible();
      await page.route(
        `**/api/cases/${caseId}/interventions`,
        async (route) => {
          if (route.request().method() === "POST") generationPosts += 1;
          return route.continue();
        },
      );
      await page.route(
        `**/api/cases/${caseId}/interventions/reconcile`,
        async (route) => {
          expect(
            route.request().headers()["x-emorapy-expected-principal"],
          ).toBe(actorId);
          held = true;
          await gate;
          await route.continue();
        },
      );
      await page.getByRole("button", { name: "Check AI response" }).click();
      await expect.poll(() => held).toBe(true);
      const human = "A newer saved fictional human message.";
      await page.getByLabel("Message the room").fill(human);
      const messageResponse = page.waitForResponse(
        (response) =>
          response.request().method() === "POST" &&
          new URL(response.url()).pathname === `/api/rooms/${roomId}/messages`,
      );
      await page.getByRole("button", { name: "Send message" }).click();
      expect((await messageResponse).status()).toBe(200);
      await expect(
        page
          .locator("article[data-message-id]")
          .getByText(human, { exact: true }),
      ).toBeVisible();
      await page
        .getByLabel("Message the room")
        .fill("A fictional private unsent draft.");
      if (scenario === "closed_source_missing") {
        omitSource = true;
        await refresh(page, roomId);
        await expect(
          page.locator(`article[data-message-id="${sourceId}"]`),
        ).toHaveCount(0);
      }
      if (scenario === "session_revoked") {
        const revoked = await maya.request.delete("/api/session");
        expect(revoked.status()).toBe(200);
      } else {
        await partner.goto(`/rooms/${roomId}`);
        await openDetailsPath(
          partner,
          "Room settings",
          "Pause, close, or unlink",
          "Close this shared case",
        );
        await partner
          .getByRole("button", { name: "Close shared case" })
          .click();
        await partner
          .getByRole("button", { name: "Close for both of us" })
          .click();
        const readonly = partner.getByText("Read-only history");
        const reload = partner.getByRole("link", { name: /^Reload room$/i });
        await expect(readonly.or(reload).first()).toBeVisible();
        if (await reload.isVisible()) {
          await expect(partner.getByLabel("Message the room")).toBeHidden();
          await partner.reload();
        }
        await expect(partner.getByText("Read-only history")).toBeVisible();
      }
      const denial = page.waitForResponse(
        (response) =>
          response.request().method() === "POST" &&
          new URL(response.url()).pathname ===
            `/api/cases/${caseId}/interventions/reconcile`,
      );
      release();
      const response = await denial;
      expect(response.status()).toBe(
        scenario === "session_revoked" ? 401 : 410,
      );
      // The component may stop consuming the held fetch when its source is
      // absent. Confirm the real denial body through an independent request.
      const confirmation = await maya.request.post(
        `/api/cases/${caseId}/interventions/reconcile`,
        {
          headers: { "X-Emorapy-Expected-Principal": actorId },
          data: { directMentionMessageId: sourceId },
        },
      );
      expect(confirmation.status()).toBe(
        scenario === "session_revoked" ? 401 : 410,
      );
      expect((await confirmation.json()).error.code).toBe(
        scenario === "session_revoked" ? "unauthenticated" : "case_closed",
      );
      await expect(
        page.getByRole("heading", { name: "Reload this room to continue." }),
      ).toBeVisible();
      await expect(
        page.getByLabel("Room messages", { exact: true }),
      ).toHaveCount(0);
      await expect(page.getByLabel("Message the room")).toHaveCount(0);
      expect(generationPosts).toBe(0);
    } finally {
      release();
      await Promise.all([maya.close(), daniel.close()]);
    }
  });
}

test("[EMO-ACTIVE-067] delayed denial hides the old view without an automatic authority read", async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(90_000);
  if (!baseURL) throw new Error("An isolated loopback test URL is required.");
  const room = await setup(browser, baseURL, "failed_authority_recheck");
  const { page, maya, daniel, caseId, roomId, sourceId } = room;
  let release = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let held = false;
  let generationPosts = 0;
  let authorityReads = 0;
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
        const source = payload.data.messages.find(
          (item: { id: string }) => item.id === sourceId,
        );
        expect(source).toBeTruthy();
        source.facilitatorRequestStatus = "pending";
        source.facilitatorRequestRecoverable = true;
        source.facilitatorRequestCheckAvailable = true;
        return route.fulfill({ response, json: payload });
      },
    );
    await refresh(page, roomId);
    await page.route(`**/api/cases/${caseId}/interventions`, async (route) => {
      if (route.request().method() === "POST") generationPosts += 1;
      return route.continue();
    });
    await page.route(
      `**/api/cases/${caseId}/interventions/reconcile`,
      async (route) => {
        held = true;
        await gate;
        await route.fulfill({
          status: 410,
          json: { error: { code: "case_closed" } },
        });
      },
    );
    await page.getByRole("button", { name: "Check AI response" }).click();
    await expect.poll(() => held).toBe(true);
    const human = "A newer saved message before the controlled denial.";
    await page.getByLabel("Message the room").fill(human);
    const saved = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname === `/api/rooms/${roomId}/messages`,
    );
    await page.getByRole("button", { name: "Send message" }).click();
    expect((await saved).status()).toBe(200);
    await expect(
      page
        .locator("article[data-message-id]")
        .getByText(human, { exact: true }),
    ).toBeVisible();
    await page.getByLabel("Message the room").fill("A preserved draft.");
    await page.route(
      (url) => url.pathname === `/api/rooms/${roomId}`,
      async (route) => {
        if (route.request().method() !== "GET") return route.fallback();
        authorityReads += 1;
        return route.fulfill({
          status: 500,
          json: { error: { code: "internal_failure" } },
        });
      },
    );
    expect(authorityReads).toBe(0);
    release();
    await expect(
      page.getByRole("heading", { name: "Reload this room to continue." }),
    ).toBeVisible();
    expect(authorityReads).toBe(0);
    await expect(page.getByLabel("Room messages", { exact: true })).toHaveCount(
      0,
    );
    await expect(page.getByLabel("Message the room")).toHaveCount(0);
    expect(generationPosts).toBe(0);
  } finally {
    release();
    await Promise.all([maya.close(), daniel.close()]);
  }
});
