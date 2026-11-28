import { expect, test } from "@playwright/test";

import type { RoomReadModel } from "@/shared/contracts/room";

import {
  createActiveRoom,
  enableMention,
  startSession,
} from "./support/active-room";

for (const deliveryOrder of ["response-first", "event-first"] as const) {
  test(`[EMO-ACTIVE-067] a successful Guide reply resolves pending status with ${deliveryOrder}`, async ({
    baseURL,
    browser,
  }) => {
    test.setTimeout(90_000);
    if (!baseURL) throw new Error("Playwright base URL is required.");
    const identity = `guide_success_${deliveryOrder}_${Date.now()}`;
    const maya = await browser.newContext({
      baseURL,
      viewport: { width: 390, height: 844 },
    });
    const daniel = await browser.newContext({ baseURL });
    const page = await maya.newPage();
    const partnerPage = await daniel.newPage();
    let releaseResponse = () => {};
    try {
      await Promise.all([
        startSession(page, "Maya"),
        startSession(partnerPage, "Daniel"),
      ]);
      const { caseId } = await createActiveRoom(maya, daniel, identity);
      const roomId = await enableMention(maya, daniel, caseId, identity);
      const currentResponse = await maya.request.get(`/api/rooms/${roomId}`);
      expect(currentResponse.status()).toBe(200);
      const current = (await currentResponse.json()).data as RoomReadModel;
      const frame = await maya.request.post(
        `/api/cases/${caseId}/frames/runs`,
        {
          headers: { "Idempotency-Key": `${identity}_frame` },
          data: {
            expectedRoomVersion: current.roomVersion,
            expectedCharterVersion: current.charter.version,
          },
        },
      );
      expect(frame.status()).toBe(200);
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
        throw new Error("Expected a Guide proposal.");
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
      const me = await maya.request.get("/api/me");
      expect(me.status()).toBe(200);
      const principalId = (await me.json()).data.id as string;
      const selectedId = crypto.randomUUID();
      const selected = await maya.request.post(
        `/api/rooms/${roomId}/messages`,
        {
          headers: {
            "Idempotency-Key": `${identity}_selected`,
            "X-Emorapy-Expected-Principal": principalId,
          },
          data: {
            text: "I felt uncertain when the fictional plan changed.",
            clientMessageId: selectedId,
            expectedRoomVersion: approved.roomVersion,
            facilitatorRequested: false,
          },
        },
      );
      expect(selected.status()).toBe(200);
      const selectedRoom = (await selected.json()).data as RoomReadModel;
      const mentionId = crypto.randomUUID();
      const mention = await maya.request.post(`/api/rooms/${roomId}/messages`, {
        headers: {
          "Idempotency-Key": `${identity}_request`,
          "X-Emorapy-Expected-Principal": principalId,
        },
        data: {
          text: "@Emorapy, help us clarify this selected message.",
          clientMessageId: mentionId,
          expectedRoomVersion: selectedRoom.roomVersion,
          facilitatorRequested: true,
          requestKind: "selected_message_clarification",
          replyTo: { messageId: selectedId, messageVersion: 1 },
        },
      });
      expect(mention.status()).toBe(200);
      const prepared = (await mention.json()).data as RoomReadModel;
      expect(
        prepared.messages.find((message) => message.id === mentionId),
      ).toMatchObject({
        facilitatorRequestKind: "selected_message_clarification",
        facilitatorRequestStatus: "pending",
      });

      await page.addInitScript(() => {
        class HeldEventSource extends EventTarget {
          readyState = 0;
          onopen: ((event: Event) => void) | null = null;
          onerror = null;
          constructor() {
            super();
            (
              window as unknown as { testRoomEventSource: EventTarget }
            ).testRoomEventSource = this;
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
      const requestArticle = page.locator(
        `article[data-message-id="${mentionId}"]`,
      );
      const status = requestArticle.getByLabel("AI response status");
      // Pending status is masked until the OPEN stream's Room read completes.
      await expect(status).toHaveAttribute("data-ai-request-status", "pending");
      if (deliveryOrder === "event-first") {
        await expect
          .poll(() =>
            page.evaluate(() =>
              Boolean(
                (window as unknown as { testRoomEventSource?: EventTarget })
                  .testRoomEventSource,
              ),
            ),
          )
          .toBe(true);
      }
      let guidePosts = 0;
      let headFailures = 0;
      let failHead = true;
      let heldResult: {
        roomVersion: number;
        message: { id: string; text: string; createdAt: string };
      } | null = null;
      const responseGate = new Promise<void>((resolve) => {
        releaseResponse = resolve;
      });
      await page.route(
        `**/api/cases/${caseId}/interventions/guide`,
        async (route) => {
          guidePosts += 1;
          if (deliveryOrder === "response-first") return route.continue();
          const actual = await route.fetch();
          expect(actual.status()).toBe(200);
          heldResult = (await actual.json()).data;
          await responseGate;
          await route.fulfill({ response: actual });
        },
      );
      if (deliveryOrder === "event-first") {
        await page.route(
          (url) =>
            url.pathname === `/api/rooms/${roomId}` &&
            !url.searchParams.has("cursor"),
          async (route) => {
            if (!failHead) return route.continue();
            headFailures += 1;
            await route.fulfill({
              status: 500,
              json: { error: { code: "internal_failure" } },
            });
          },
        );
      }
      const responsePromise = page.waitForResponse((response) => {
        return (
          response.request().method() === "POST" &&
          new URL(response.url()).pathname ===
            `/api/cases/${caseId}/interventions/guide`
        );
      });
      await page.getByRole("button", { name: "Resume AI response" }).click();
      if (deliveryOrder === "event-first") {
        await expect.poll(() => heldResult).not.toBeNull();
        const result = heldResult!;
        const savedResponse = await maya.request.get(`/api/rooms/${roomId}`);
        expect(savedResponse.status()).toBe(200);
        const saved = (await savedResponse.json()).data as RoomReadModel;
        expect(saved.roomVersion).toBe(result.roomVersion);
        const savedReply = saved.messages.find(
          (message) => message.id === result.message.id,
        );
        expect(savedReply).toMatchObject({
          authorType: "shared_facilitator",
          text: result.message.text,
        });
        await page.evaluate(
          ({ caseId, eventCursor, roomVersion, message }) => {
            const source = (
              window as unknown as { testRoomEventSource: EventTarget }
            ).testRoomEventSource;
            source.dispatchEvent(
              new MessageEvent("room.message_committed", {
                data: JSON.stringify({
                  eventId: crypto.randomUUID(),
                  eventType: "room.message_committed",
                  occurredAt: message.createdAt,
                  caseId,
                  caseVersion: roomVersion,
                  cursor: eventCursor,
                  payloadSchemaVersion: 1,
                  payload: { message },
                }),
              }),
            );
          },
          {
            caseId,
            eventCursor: saved.eventCursor,
            roomVersion: saved.roomVersion,
            message: savedReply!,
          },
        );
        await expect.poll(() => headFailures).toBeGreaterThan(0);
        await expect(page.getByText("Checking shared authority")).toBeVisible();
        await expect(
          page.getByText(result.message.text, { exact: true }),
        ).toHaveCount(0);
        failHead = false;
        releaseResponse();
      }
      const response = await responsePromise;
      expect(response.status()).toBe(200);
      const result = (await response.json()).data as {
        message: { id: string; text: string };
      };
      if (deliveryOrder === "event-first") {
        const reload = page.getByRole("link", { name: "Reload Room tools" });
        await expect(reload).toBeVisible();
        const navigation = page.waitForResponse(
          (candidate) =>
            candidate.request().isNavigationRequest() &&
            new URL(candidate.url()).pathname === `/rooms/${roomId}`,
        );
        await reload.click();
        expect((await navigation).status()).toBe(200);
      }
      await expect(
        page.getByText(result.message.text, { exact: true }),
      ).toBeVisible();
      await expect(
        page.getByText(result.message.text, { exact: true }),
      ).toHaveCount(1);
      await expect(status).toHaveCount(0);
      expect(guidePosts).toBe(1);
      await expect(
        page.getByRole("button", { name: "Resume AI response" }),
      ).toHaveCount(0);

      for (const [context, isCurrentUser] of [
        [maya, true],
        [daniel, false],
      ] as const) {
        const readback = await context.request.get(`/api/rooms/${roomId}`);
        expect(readback.status()).toBe(200);
        const room = (await readback.json()).data as RoomReadModel;
        expect(
          room.messages.find((message) => message.id === mentionId),
        ).toMatchObject({
          facilitatorRequestStatus: "published",
          facilitatorRequestRecoverable: false,
          isCurrentUser,
        });
        expect(
          room.messages.some((message) => message.id === result.message.id),
        ).toBe(true);
      }
    } finally {
      releaseResponse();
      await Promise.all([maya.close(), daniel.close()]);
    }
  });
}
