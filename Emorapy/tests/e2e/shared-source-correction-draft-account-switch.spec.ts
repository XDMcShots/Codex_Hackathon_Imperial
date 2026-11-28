import { expect, test } from "@playwright/test";

import type { RoomReadModel } from "@/shared/contracts/room";

import {
  createActiveRoom,
  enableMention,
  startSession,
} from "./support/active-room";
import { openDetailsPath } from "./support/details-card";

test("[EMO-ACTIVE-070] delayed owner readback cannot reveal a correction draft after an account switch", async ({
  baseURL,
  browser,
}) => {
  test.setTimeout(90_000);
  if (!baseURL) throw new Error("Playwright base URL is required.");

  const identity = `source_draft_actor_race_${Date.now()}`;
  const maya = await browser.newContext({
    baseURL,
    viewport: { width: 390, height: 844 },
  });
  const daniel = await browser.newContext({ baseURL });
  const page = await maya.newPage();
  const partnerPage = await daniel.newPage();
  let releaseReadback = () => {};
  try {
    await Promise.all([
      startSession(page, "Maya"),
      startSession(partnerPage, "Daniel"),
    ]);
    const { caseId } = await createActiveRoom(maya, daniel, identity);
    const roomId = await enableMention(maya, daniel, caseId, identity);
    const actorResponse = await maya.request.get("/api/me");
    const partnerResponse = await daniel.request.get("/api/me");
    expect(actorResponse.status()).toBe(200);
    expect(partnerResponse.status()).toBe(200);
    const actorId = (await actorResponse.json()).data.id as string;
    const partnerId = (await partnerResponse.json()).data.id as string;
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
    const roomResponse = await maya.request.get(`/api/rooms/${roomId}`);
    expect(roomResponse.status()).toBe(200);
    const room = (await roomResponse.json()).data as RoomReadModel;
    const ownerSource = room.sharedFrame?.sources.find(
      (source) => source.sourceUserId === actorId,
    );
    if (!ownerSource) throw new Error("Expected Maya's shared Frame source.");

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
        const payload = await originalJson.call(this);
        if (payload?.testHeldSourceReadback === true) {
          (
            window as unknown as { testHeldSourceReadbackConsumed: boolean }
          ).testHeldSourceReadbackConsumed = true;
        }
        return payload;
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
    const editedText = "A fictional exact correction the owner wants to keep.";
    await sourceArticle.getByLabel("Exact corrected wording").fill(editedText);
    await sourceArticle.getByLabel("Source label").selectOption("need");

    // A real partner message advances Room version; the mounted owner view
    // intentionally misses the SSE event, so its correction gets a real 409.
    const partnerMessage = await daniel.request.post(
      `/api/rooms/${roomId}/messages`,
      {
        headers: {
          "Idempotency-Key": `${identity}_partner_message`,
          "X-Emorapy-Expected-Principal": partnerId,
        },
        data: {
          text: "A fictional partner message advances the Room.",
          clientMessageId: crypto.randomUUID(),
          expectedRoomVersion: room.roomVersion,
          facilitatorRequested: false,
        },
      },
    );
    expect(partnerMessage.status()).toBe(200);
    const advanced = (await partnerMessage.json()).data as RoomReadModel;
    expect(advanced.roomVersion).toBeGreaterThan(room.roomVersion);

    let rejectedSource = false;
    let ownerReadCaptured = false;
    let correctionPosts = 0;
    let captureOnce = true;
    const gate = new Promise<void>((resolve) => {
      releaseReadback = resolve;
    });
    await page.route(
      (url) =>
        url.pathname.startsWith(`/api/cases/${caseId}/shared-claims/`) &&
        url.pathname.endsWith("/corrections"),
      async (route) => {
        if (route.request().method() !== "POST") return route.continue();
        correctionPosts += 1;
        const response = await route.fetch();
        expect(response.status()).toBe(409);
        const payload = await response.json();
        expect(payload.error?.code).toBe("stale_version");
        rejectedSource = true;
        return route.fulfill({ response, json: payload });
      },
    );
    await page.route(
      (url) =>
        url.pathname === `/api/rooms/${roomId}` &&
        !url.searchParams.has("cursor"),
      async (route) => {
        if (
          !rejectedSource ||
          !captureOnce ||
          route.request().method() !== "GET"
        )
          return route.continue();
        captureOnce = false;
        const response = await route.fetch();
        expect(response.status()).toBe(200);
        const payload = await response.json();
        const captured = payload.data as RoomReadModel;
        expect(captured.roomVersion).toBe(advanced.roomVersion);
        expect(
          captured.participants.find((item) => item.isCurrentUser)?.id,
        ).toBe(actorId);
        expect(
          captured.sharedFrame?.sources.find(
            (item) => item.claimId === ownerSource.claimId,
          ),
        ).toMatchObject({
          sourceUserId: actorId,
          sourceVersion: ownerSource.sourceVersion,
          sourceCapsuleVersion: ownerSource.sourceCapsuleVersion,
        });
        ownerReadCaptured = true;
        await gate;
        return route.fulfill({
          response,
          json: { ...payload, testHeldSourceReadback: true },
        });
      },
    );
    await sourceArticle
      .getByRole("button", { name: "Save exact correction" })
      .click();
    await expect.poll(() => ownerReadCaptured, { timeout: 10_000 }).toBe(true);
    await expect(page.locator("[data-source-reconciliation]")).toBeVisible();
    expect(correctionPosts).toBe(1);

    // Switch the real demo session via the same browser context without a
    // navigation/focus event. The held GET still represents the old session.
    const switched = await maya.request.post("/api/demo/session", {
      data: { fictionalPrincipalKey: "daniel" },
    });
    expect(switched.status()).toBe(200);
    const currentMe = await maya.request.get("/api/me");
    expect(currentMe.status()).toBe(200);
    expect((await currentMe.json()).data.id).toBe(partnerId);
    releaseReadback();
    await page.waitForFunction(
      () =>
        Boolean(
          (window as unknown as { testHeldSourceReadbackConsumed?: boolean })
            .testHeldSourceReadbackConsumed,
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

    // A safe implementation may keep the hold, invalidate the page, or show a
    // fresh server-authorized view. Try the prior source editor only if the old
    // Room remains mounted and source controls are actually offered.
    const hold = page.locator("[data-source-reconciliation]");
    const unavailable = page.getByRole("heading", {
      name: "Reload this room to continue.",
    });
    if (
      (await hold.count()) === 0 &&
      (await unavailable.count()) === 0 &&
      (await page.getByRole("button", { name: "Open Room tools" }).count()) > 0
    ) {
      const reopenedFrame = await openDetailsPath(page, "Shared summary");
      await reopenedFrame
        .getByText("See where each point came from", { exact: true })
        .click();
      const priorSource = reopenedFrame
        .locator("article")
        .filter({ hasText: ownerSource.text });
      const correct = priorSource.getByRole("button", {
        name: "Correct my source",
      });
      if ((await correct.count()) > 0) await correct.click();
    }
    await expect
      .poll(() =>
        page
          .locator("textarea, input")
          .evaluateAll(
            (elements, text) =>
              elements.some(
                (element) =>
                  (element instanceof HTMLTextAreaElement ||
                    element instanceof HTMLInputElement) &&
                  element.value.includes(text),
              ),
            editedText,
          ),
      )
      .toBe(false);
    expect(correctionPosts).toBe(1);
  } finally {
    releaseReadback();
    await Promise.all([maya.close(), daniel.close()]);
  }
});
