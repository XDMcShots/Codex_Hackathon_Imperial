import { expect, test } from "@playwright/test";

import type { RoomReadModel } from "@/shared/contracts/room";

import { createActiveRoom, startSession } from "./support/active-room";

for (const decision of ["retry", "discard"] as const) {
  test(`[EMO-ACTIVE-069] a rejected pending send preserves both drafts until an explicit ${decision}`, async ({
    baseURL,
    browser,
  }) => {
    test.setTimeout(90_000);
    if (!baseURL) throw new Error("Playwright base URL is required.");
    const identity = `pending_rejected_${decision}_${Date.now()}`;
    const maya = await browser.newContext({
      baseURL,
      viewport: { width: 390, height: 844 },
    });
    const daniel = await browser.newContext({ baseURL });
    const page = await maya.newPage();
    const other = await daniel.newPage();
    let releaseFirst = () => {};
    try {
      await Promise.all([
        startSession(page, "Maya"),
        startSession(other, "Daniel"),
      ]);
      const { caseId } = await createActiveRoom(maya, daniel, identity);
      const roomResponse = await maya.request.get(`/api/cases/${caseId}/room`);
      expect(roomResponse.status()).toBe(200);
      const room = (await roomResponse.json()).data as RoomReadModel;
      const actorResponse = await maya.request.get("/api/me");
      const partnerResponse = await daniel.request.get("/api/me");
      expect(actorResponse.status()).toBe(200);
      expect(partnerResponse.status()).toBe(200);
      const actorId = (await actorResponse.json()).data.id as string;
      const partnerId = (await partnerResponse.json()).data.id as string;
      const firstReplyId = crypto.randomUUID();
      const nextReplyId = crypto.randomUUID();
      const firstReplyText = "A fictional source for the rejected reply.";
      const nextReplyText = "A different fictional source for the next reply.";
      for (const [index, [messageId, text]] of [
        [firstReplyId, firstReplyText],
        [nextReplyId, nextReplyText],
      ].entries()) {
        const seeded = await daniel.request.post(
          `/api/rooms/${room.roomId}/messages`,
          {
            headers: {
              "Idempotency-Key": `${identity}_reply_${index}`,
              "X-Emorapy-Expected-Principal": partnerId,
            },
            data: {
              clientMessageId: messageId,
              text,
              facilitatorRequested: false,
            },
          },
        );
        expect(seeded.status()).toBe(200);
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
              if (this.readyState !== 2) {
                this.readyState = 1;
                this.onopen?.(new Event("open"));
              }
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
      await page.goto(`/rooms/${room.roomId}`);

      const firstText = "A fictional original message awaiting delivery.";
      const nextText = "A fictional next draft edited while sending.";
      const composer = page.getByLabel("Message the room");
      const storageKey = `emorapy:room-draft:v1:${actorId}:${room.roomId}`;
      const submissions: Array<{
        key: string;
        actor: string;
        body: Record<string, unknown>;
      }> = [];
      let firstObserved = false;
      let aiPosts = 0;
      let receiptQueries = 0;
      const gate = new Promise<void>((resolve) => {
        releaseFirst = resolve;
      });
      page.on("request", (request) => {
        const pathname = new URL(request.url()).pathname;
        if (request.method() !== "POST") return;
        if (pathname.startsWith(`/api/cases/${caseId}/interventions`))
          aiPosts++;
        if (pathname === `/api/rooms/${room.roomId}/messages/receipt-query`)
          receiptQueries++;
      });
      await page.route(
        `**/api/rooms/${room.roomId}/messages`,
        async (route) => {
          if (route.request().method() !== "POST") return route.continue();
          submissions.push({
            key: route.request().headers()["idempotency-key"] ?? "",
            actor:
              route.request().headers()["x-emorapy-expected-principal"] ?? "",
            body: route.request().postDataJSON(),
          });
          if (submissions.length !== 1) return route.continue();
          // A synthetic pre-commit rejection: the first request is never sent to
          // the server. The user's subsequent decision determines any write.
          firstObserved = true;
          await gate;
          return route.fulfill({
            status: 429,
            json: {
              error: { code: "rate_limited", message: "Try again later." },
            },
          });
        },
      );

      await page
        .locator(`[data-message-id="${firstReplyId}"]`)
        .getByRole("button", { name: "Reply to Daniel with exact context" })
        .click();
      await composer.fill(firstText);
      const rejectedResponse = page.waitForResponse((response) => {
        const url = new URL(response.url());
        return (
          response.request().method() === "POST" &&
          url.pathname === `/api/rooms/${room.roomId}/messages`
        );
      });
      await page
        .getByRole("button", { name: "Send message", exact: true })
        .click();
      await expect.poll(() => firstObserved).toBe(true);
      await composer.fill(nextText);
      await page
        .locator(`[data-message-id="${nextReplyId}"]`)
        .getByRole("button", { name: "Reply to Daniel with exact context" })
        .click();
      await expect(page.locator("#room-composer")).toContainText(nextReplyText);
      releaseFirst();
      expect((await rejectedResponse).status()).toBe(429);
      await expect(
        page.getByRole("button", { name: "Sending message", exact: true }),
      ).toHaveCount(0);

      const original = page.locator('[data-state="failed"]');
      await expect(original).toContainText(firstText);
      await expect(original).toContainText(/message (?:was )?not sent/i);
      await expect(
        page.locator("#room-composer button[type=submit]"),
      ).toBeDisabled();
      await expect(composer).toHaveValue(nextText);
      await expect(page.locator("#room-composer")).toContainText(nextReplyText);
      await expect
        .poll(() =>
          page.evaluate((key) => {
            const value = sessionStorage.getItem(key);
            return value ? JSON.parse(value).text : null;
          }, storageKey),
        )
        .toBe(nextText);
      await expect
        .poll(() =>
          page.evaluate((key) => {
            const value = sessionStorage.getItem(key);
            return value ? JSON.parse(value).replyTo : null;
          }, storageKey),
        )
        .toEqual({ messageId: nextReplyId, messageVersion: 1 });
      expect(submissions).toHaveLength(1);
      expect(submissions[0]).toMatchObject({
        actor: actorId,
        body: {
          text: firstText,
          replyTo: { messageId: firstReplyId, messageVersion: 1 },
        },
      });
      expect(aiPosts).toBe(0);
      expect(receiptQueries).toBe(0);

      if (decision === "retry") {
        const retried = page.waitForResponse(
          (response) =>
            response.request().method() === "POST" &&
            new URL(response.url()).pathname ===
              `/api/rooms/${room.roomId}/messages`,
        );
        await original
          .getByRole("button", { name: "Retry original message" })
          .click();
        expect((await retried).status()).toBe(200);
        await expect.poll(() => submissions).toHaveLength(2);
        expect(submissions[1]).toEqual(submissions[0]);
      } else {
        await original
          .getByRole("button", { name: "Discard original message" })
          .click();
        expect(submissions).toHaveLength(1);
      }
      await expect(original).toHaveCount(0);
      await expect(composer).toHaveValue(nextText);
      await expect(page.locator("#room-composer")).toContainText(nextReplyText);
      const nextResponse = page.waitForResponse(
        (response) =>
          response.request().method() === "POST" &&
          new URL(response.url()).pathname ===
            `/api/rooms/${room.roomId}/messages`,
      );
      await page
        .getByRole("button", { name: "Send message", exact: true })
        .click();
      expect((await nextResponse).status()).toBe(200);
      const next = submissions.at(-1);
      expect(next?.key).not.toBe(submissions[0]?.key);
      expect(next?.body.clientMessageId).not.toBe(
        submissions[0]?.body.clientMessageId,
      );
      expect(next?.body).toMatchObject({
        text: nextText,
        replyTo: { messageId: nextReplyId, messageVersion: 1 },
      });
      expect(aiPosts).toBe(0);
      expect(receiptQueries).toBe(0);
      const readback = await maya.request.get(`/api/rooms/${room.roomId}`);
      expect(readback.status()).toBe(200);
      const current = (await readback.json()).data as RoomReadModel;
      expect(
        current.messages.filter((message) => message.text === firstText),
      ).toHaveLength(decision === "retry" ? 1 : 0);
      expect(
        current.messages.filter((message) => message.text === nextText),
      ).toHaveLength(1);
    } finally {
      releaseFirst();
      await Promise.all([maya.close(), daniel.close()]);
    }
  });
}
