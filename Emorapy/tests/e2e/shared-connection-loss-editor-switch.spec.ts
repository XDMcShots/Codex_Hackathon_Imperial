import { expect, test } from "@playwright/test";

import type { RoomReadModel } from "@/shared/contracts/room";

import {
  createActiveRoom,
  enableMention,
  startSession,
} from "./support/active-room";
import { openDetailsPath } from "./support/details-card";

test("[EMO-ACTIVE-070] a delayed old-actor stream read cannot reveal an unsubmitted source edit after an unobserved account switch", async ({
  baseURL,
  browser,
}) => {
  test.setTimeout(90_000);
  if (!baseURL) throw new Error("Playwright base URL is required.");
  const identity = `source_stream_editor_switch_${Date.now()}`;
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
    const mayaMe = await maya.request.get("/api/me");
    const danielMe = await daniel.request.get("/api/me");
    expect(mayaMe.status()).toBe(200);
    expect(danielMe.status()).toBe(200);
    const mayaId = (await mayaMe.json()).data.id as string;
    const danielId = (await danielMe.json()).data.id as string;
    expect(mayaId).not.toBe(danielId);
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
      (source) => source.sourceUserId === mayaId,
    );
    if (!ownerSource) throw new Error("Expected Maya's shared Frame source.");

    await page.addInitScript(() => {
      class ControlledEventSource extends EventTarget {
        static OPEN = 1;
        readyState = 0;
        onopen: ((event: Event) => void) | null = null;
        onerror: ((event: Event) => void) | null = null;
        constructor() {
          super();
          (
            window as unknown as { testRoomSource: ControlledEventSource }
          ).testRoomSource = this;
          queueMicrotask(() => {
            if (
              !(window as unknown as { holdNextStreamOpen?: boolean })
                .holdNextStreamOpen
            )
              this.open();
          });
        }
        open() {
          if (this.readyState === 2) return;
          this.readyState = 1;
          this.onopen?.(new Event("open"));
        }
        close() {
          this.readyState = 2;
        }
      }
      Object.defineProperty(window, "EventSource", {
        value: ControlledEventSource,
      });
      const originalFetch = window.fetch.bind(window);
      window.fetch = async (...args) => {
        const response = await originalFetch(...args);
        if (
          response.url &&
          /^\/api\/rooms\/[^/]+$/.test(new URL(response.url).pathname)
        ) {
          const state = window as unknown as {
            testRoomReadsDelivered?: number;
          };
          state.testRoomReadsDelivered =
            (state.testRoomReadsDelivered ?? 0) + 1;
        }
        return response;
      };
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
    const privateEdit = "A fictional Maya-only unsubmitted source correction.";
    await sourceArticle.getByLabel("Exact corrected wording").fill(privateEdit);
    await sourceArticle.getByLabel("Source label").selectOption("need");
    await expect(
      sourceArticle.getByLabel("Exact corrected wording"),
    ).toHaveValue(privateEdit);

    let sourcePosts = 0;
    let aiPosts = 0;
    page.on("request", (request) => {
      if (request.method() !== "POST") return;
      const path = new URL(request.url()).pathname;
      if (
        path.startsWith(`/api/cases/${caseId}/shared-claims/`) &&
        path.endsWith("/corrections")
      )
        sourcePosts += 1;
      if (
        path.startsWith(`/api/cases/${caseId}/interventions`) ||
        path === `/api/cases/${caseId}/frames/runs`
      )
        aiPosts += 1;
    });
    let oldReadHeld = false;
    let roomReads = 0;
    const readGate = new Promise<void>((resolve) => {
      releaseRoomRead = resolve;
    });
    await page.route(
      (url) =>
        url.pathname === `/api/rooms/${roomId}` &&
        !url.searchParams.has("cursor"),
      async (route) => {
        if (route.request().method() !== "GET") return route.continue();
        roomReads += 1;
        if (roomReads > 1) return route.continue();
        const response = await route.fetch();
        expect(response.status()).toBe(200);
        const oldRoom = (await response.json()).data as RoomReadModel;
        expect(oldRoom.roomId).toBe(roomId);
        expect(oldRoom.roomVersion).toBe(framed.roomVersion);
        expect(
          oldRoom.participants.find((participant) => participant.isCurrentUser)
            ?.id,
        ).toBe(mayaId);
        expect(
          oldRoom.sharedFrame?.sources.find(
            (source) => source.claimId === ownerSource.claimId,
          ),
        ).toMatchObject({
          sourceUserId: mayaId,
          sourceVersion: ownerSource.sourceVersion,
          sourceCapsuleVersion: ownerSource.sourceCapsuleVersion,
        });
        oldReadHeld = true;
        await readGate;
        return route.fulfill({ response });
      },
    );
    const deliveredBefore = await page.evaluate(
      () =>
        (window as unknown as { testRoomReadsDelivered?: number })
          .testRoomReadsDelivered ?? 0,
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
    await expect.poll(() => oldReadHeld).toBe(true);
    if (await page.getByRole("dialog", { name: "Room tools" }).isVisible()) {
      await page.getByRole("button", { name: "Close Room tools" }).click();
    }

    // Change the actual cookie in the same browser context without a page
    // navigation, focus event, or manually triggered protected Room read.
    const switched = await maya.request.post("/api/demo/session", {
      data: { fictionalPrincipalKey: "daniel" },
    });
    expect(switched.status()).toBe(200);
    const switchedMe = await maya.request.get("/api/me");
    expect(switchedMe.status()).toBe(200);
    expect((await switchedMe.json()).data.id).toBe(danielId);
    releaseRoomRead();
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            (window as unknown as { testRoomReadsDelivered?: number })
              .testRoomReadsDelivered ?? 0,
        ),
      )
      .toBeGreaterThan(deliveredBefore);
    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );

    // If the old Room remains reachable, try the same user-facing navigation
    // that would reopen the editor; a neutral or held view needs no recovery.
    const tools = page.getByRole("button", { name: "Open Room tools" });
    if (await tools.isVisible()) {
      await tools.click({ timeout: 2_000 }).catch(async () => {
        await expect(
          page.getByRole("heading", { name: "Reload this room to continue." }),
        ).toBeVisible();
      });
      const work = page.getByRole("tab", { name: "Work together" });
      if ((await work.isVisible()) && (await work.isEnabled())) {
        await work.click();
        const details = page.locator(
          "#mobile-room-support-work-panel #shared-frame-support",
        );
        const summary = details.locator(":scope > summary");
        if (await summary.isVisible()) {
          if ((await details.getAttribute("open")) === null)
            await summary.click();
          const origins = details.getByText("See where each point came from", {
            exact: true,
          });
          if (
            (await origins.isVisible()) &&
            (await origins
              .locator("xpath=ancestor-or-self::details[1]")
              .getAttribute("open")) === null
          ) {
            await origins.click();
          }
          const source = details
            .locator("article")
            .filter({ hasText: ownerSource.text });
          const editor = source.getByLabel("Exact corrected wording");
          const correct = source.getByRole("button", {
            name: "Correct my source",
          });
          if (
            !(await editor.isVisible()) &&
            (await correct.isVisible()) &&
            (await correct.isEnabled())
          ) {
            await correct.click();
          }
        }
      }
    }
    await expect
      .poll(() =>
        page.evaluate(
          (text) =>
            Array.from(document.querySelectorAll("textarea, input")).some(
              (element) => {
                if (!(
                  element instanceof HTMLTextAreaElement ||
                  element instanceof HTMLInputElement
                ))
                  return false;
                const style = getComputedStyle(element);
                return (
                  element.value === text &&
                  element.getClientRects().length > 0 &&
                  style.visibility !== "hidden" &&
                  !element.closest("[hidden], [inert], dialog:not([open])")
                );
              },
            ),
          privateEdit,
        ),
      )
      .toBe(false);
    await expect(page.getByText(privateEdit, { exact: true })).toBeHidden();
    const neutral = page.getByRole("heading", {
      name: "Reload this room to continue.",
    });
    if (!(await neutral.isVisible())) {
      await expect(
        page.getByText(/unsaved.*(?:lost|discard)|(?:lost|discard).*unsaved/i),
      ).toBeVisible();
      await expect(
        page.getByRole("link", { name: "Reload Room tools" }),
      ).toBeVisible();
    }
    expect(sourcePosts).toBe(0);
    expect(aiPosts).toBe(0);
  } finally {
    releaseRoomRead();
    await Promise.all([maya.close(), daniel.close()]);
  }
});
