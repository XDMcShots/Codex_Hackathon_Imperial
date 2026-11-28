import { expect, test } from "@playwright/test";

import type { RoomReadModel } from "@/shared/contracts/room";

import {
  createActiveRoom,
  enableMention,
  startSession,
} from "./support/active-room";
import { openDetailsPath } from "./support/details-card";

for (const intent of ["direct", "human"] as const) {
  test(`[EMO-ACTIVE-069] ${intent} rejected-message retry respects a source reconciliation hold`, async ({
    baseURL,
    browser,
  }) => {
    test.setTimeout(90_000);
    if (!baseURL) throw new Error("Playwright base URL is required.");
    const identity = `rejected_source_hold_${intent}_${Date.now()}`;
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
      const roomResponse = await maya.request.get(`/api/rooms/${roomId}`);
      expect(roomResponse.status()).toBe(200);
      const room = (await roomResponse.json()).data as RoomReadModel;
      const frameResponse = await maya.request.post(
        `/api/cases/${caseId}/frames/runs`,
        {
          headers: { "Idempotency-Key": `${identity}_frame` },
          data: {
            expectedRoomVersion: room.roomVersion,
            expectedCharterVersion: room.charter.version,
          },
        },
      );
      expect(frameResponse.status()).toBe(200);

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
        Object.defineProperty(window, "EventSource", {
          value: HeldEventSource,
        });
      });
      await page.goto(`/rooms/${roomId}`);
      let messagePosts = 0;
      let sourcePosts = 0;
      let aiPosts = 0;
      const submissions: Array<{ key: string; body: unknown }> = [];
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
      await page.route(`**/api/rooms/${roomId}/messages`, async (route) => {
        if (route.request().method() !== "POST") return route.continue();
        messagePosts += 1;
        submissions.push({
          key: route.request().headers()["idempotency-key"] ?? "",
          body: route.request().postDataJSON(),
        });
        if (messagePosts === 1) {
          return route.fulfill({
            status: 429,
            json: { error: { code: "rate_limited" } },
          });
        }
        return route.continue();
      });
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
          // Hold before server dispatch so no remote source change is implied.
          await sourceGate;
          return route.fulfill({
            status: 503,
            json: { error: { code: "internal_failure" } },
          });
        },
      );

      const text =
        intent === "direct"
          ? "@Emorapy, consider this fictional issue."
          : "A fictional human message to retry.";
      await page.getByLabel("Message the room").fill(text);
      if (intent === "direct") {
        await page.getByRole("button", { name: "@ Emorapy" }).click();
      }
      await page.getByRole("button", { name: "Send message" }).click();
      const retry = page.getByRole("button", {
        name: "Retry original message",
      });
      await expect(retry).toBeVisible();
      expect(messagePosts).toBe(1);
      expect(submissions[0]?.body).toMatchObject({
        text,
        facilitatorRequested: intent === "direct",
        requestKind: intent === "direct" ? "direct_conversation" : null,
      });
      expect(aiPosts).toBe(0);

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
        .fill("A fictional correction pending source verification.");
      await source
        .getByRole("button", { name: "Save exact correction" })
        .click();
      await expect.poll(() => sourcePosts).toBe(1);
      await expect(
        page.locator('[data-source-reconciliation="submitting"]'),
      ).toBeVisible();
      await page.getByRole("button", { name: "Close Room tools" }).click();

      if (intent === "direct") {
        await expect(retry).toBeDisabled();
        await expect(
          page.getByText(/check the current shared sources before retrying/i),
        ).toBeVisible();
        expect(messagePosts).toBe(1);
        expect(aiPosts).toBe(0);
      } else {
        await expect(retry).toBeEnabled();
        const retryResponse = page.waitForResponse((response) => {
          const url = new URL(response.url());
          return (
            response.request().method() === "POST" &&
            url.pathname === `/api/rooms/${roomId}/messages`
          );
        });
        await retry.click();
        expect((await retryResponse).status()).toBe(200);
        await expect.poll(() => messagePosts).toBe(2);
        expect(submissions[1]).toEqual(submissions[0]);
        expect(aiPosts).toBe(0);
      }

      const currentResponse = await maya.request.get(`/api/rooms/${roomId}`);
      expect(currentResponse.status()).toBe(200);
      const current = (await currentResponse.json()).data as RoomReadModel;
      expect(
        current.messages.filter((message) => message.text === text),
      ).toHaveLength(intent === "direct" ? 0 : 1);
      expect(aiPosts).toBe(0);
    } finally {
      releaseSource();
      await Promise.all([maya.close(), daniel.close()]);
    }
  });
}
