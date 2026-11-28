import { expect, test } from "@playwright/test";

import type { RoomReadModel } from "@/shared/contracts/room";

import {
  createActiveRoom,
  enableMention,
  startSession,
} from "./support/active-room";
import { openDetailsPath } from "./support/details-card";

for (const intent of ["direct", "guide"] as const) {
  test(`[EMO-ACTIVE-070] ${intent} intent can be cleared during a source hold to send a human message`, async ({
    baseURL,
    browser,
  }) => {
    test.setTimeout(90_000);
    if (!baseURL) throw new Error("Playwright base URL is required.");
    const identity = `source_hold_${intent}_${Date.now()}`;
    const maya = await browser.newContext({
      baseURL,
      viewport: { width: 390, height: 844 },
    });
    const daniel = await browser.newContext({ baseURL });
    const page = await maya.newPage();
    const other = await daniel.newPage();
    let releaseSource = () => {};
    try {
      await Promise.all([
        startSession(page, "Maya"),
        startSession(other, "Daniel"),
      ]);
      const { caseId } = await createActiveRoom(maya, daniel, identity);
      const roomId = await enableMention(maya, daniel, caseId, identity);
      const currentResponse = await maya.request.get(`/api/rooms/${roomId}`);
      expect(currentResponse.status()).toBe(200);
      const current = (await currentResponse.json()).data as RoomReadModel;
      const frameResponse = await maya.request.post(
        `/api/cases/${caseId}/frames/runs`,
        {
          headers: { "Idempotency-Key": `${identity}_frame` },
          data: {
            expectedRoomVersion: current.roomVersion,
            expectedCharterVersion: current.charter.version,
          },
        },
      );
      expect(frameResponse.status()).toBe(200);

      let selectedId = "";
      if (intent === "guide") {
        const framedResponse = await maya.request.get(`/api/rooms/${roomId}`);
        expect(framedResponse.status()).toBe(200);
        const framed = (await framedResponse.json()).data as RoomReadModel;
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
        if (!proposed.pendingCharter)
          throw new Error("Expected Guide proposal.");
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
        const meResponse = await maya.request.get("/api/me");
        expect(meResponse.status()).toBe(200);
        const actorId = (await meResponse.json()).data.id as string;
        selectedId = crypto.randomUUID();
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
      }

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
        Object.defineProperty(window, "EventSource", {
          value: HeldEventSource,
        });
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
      const composer = page.getByLabel("Message the room");
      if (intent === "direct") {
        await composer.fill("@Emorapy, help us consider this fictional issue.");
        await page.getByRole("button", { name: "@ Emorapy" }).click();
      } else {
        await page
          .locator(`article[data-message-id="${selectedId}"]`)
          .getByRole("button", { name: "Clarify with Emorapy" })
          .click();
      }
      const selectedButton = page.getByRole("button", {
        name: "Emorapy selected",
      });
      await expect(selectedButton).toHaveAttribute("aria-pressed", "true");
      const selectedDraft = await composer.inputValue();
      expect(selectedDraft).toMatch(/^@Emorapy/);

      let sourcePosts = 0;
      let aiPosts = 0;
      const sourceGate = new Promise<void>((resolve) => {
        releaseSource = resolve;
      });
      await page.route(
        (url) =>
          url.pathname.startsWith(`/api/cases/${caseId}/shared-claims/`) &&
          url.pathname.endsWith("/corrections"),
        async (route) => {
          if (route.request().method() !== "POST") return route.continue();
          sourcePosts += 1;
          // Do not dispatch the correction: this holds the submitting window
          // without changing server authority before the human message is sent.
          await sourceGate;
          await route.fulfill({
            status: 503,
            json: { error: { code: "internal_failure" } },
          });
        },
      );
      page.on("request", (request) => {
        const path = new URL(request.url()).pathname;
        if (
          request.method() === "POST" &&
          (path === `/api/cases/${caseId}/interventions` ||
            path === `/api/cases/${caseId}/interventions/guide`)
        ) {
          aiPosts += 1;
        }
      });
      const frame = await openDetailsPath(page, "Shared summary");
      await frame
        .getByText("See where each point came from", { exact: true })
        .click();
      const source = frame
        .locator("article")
        .filter({
          has: page.getByRole("button", { name: "Correct my source" }),
        })
        .first();
      await source.getByRole("button", { name: "Correct my source" }).click();
      await source
        .getByLabel("Exact corrected wording")
        .fill("A fictional correction.");
      await source.getByLabel("Source label").selectOption("perspective");
      await source
        .getByRole("button", { name: "Save exact correction" })
        .click();
      await expect.poll(() => sourcePosts).toBe(1);
      await expect(
        page.locator('[data-source-reconciliation="submitting"]'),
      ).toBeVisible();
      await page.getByRole("button", { name: "Close Room tools" }).click();
      await expect(composer).toHaveValue(selectedDraft);
      await expect(selectedButton).toBeEnabled();
      await expect(
        page.getByRole("button", { name: "Send message" }),
      ).toBeDisabled();
      await expect(page.locator("#composer-status")).toContainText(
        /Check current Room state.*cancel.*Emorapy/i,
      );

      await selectedButton.click();
      await expect(
        page.getByRole("button", { name: "@ Emorapy" }),
      ).toHaveAttribute("aria-pressed", "false");
      await expect(composer).toHaveValue(selectedDraft);
      await expect(
        page.getByRole("button", { name: "Send message" }),
      ).toBeDisabled();
      const humanText =
        "A fictional human-only message while sources are checked.";
      await composer.fill(humanText);
      const send = page.getByRole("button", { name: "Send message" });
      await expect(send).toBeEnabled();
      const saved = page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname ===
            `/api/rooms/${roomId}/messages` &&
          response.request().method() === "POST",
      );
      await send.click();
      const response = await saved;
      expect(response.status()).toBe(200);
      expect(response.request().postDataJSON()).toMatchObject({
        text: humanText,
        facilitatorRequested: false,
      });
      await expect(
        page
          .getByLabel("Room messages", { exact: true })
          .getByText(humanText, { exact: true }),
      ).toBeVisible();
      await expect(
        page.locator('[data-source-reconciliation="submitting"]'),
      ).toBeVisible();
      expect(sourcePosts).toBe(1);
      expect(aiPosts).toBe(0);
    } finally {
      releaseSource();
      await Promise.all([maya.close(), daniel.close()]);
    }
  });
}
