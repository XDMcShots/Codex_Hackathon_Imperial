import { expect, test } from "@playwright/test";

import type { RoomReadModel } from "@/shared/contracts/room";

import {
  createActiveRoom,
  enableMention,
  startSession,
} from "./support/active-room";
import { openDetailsPath } from "./support/details-card";

for (const outcome of ["success", "lost_ack", "not_received"] as const) {
  test(`[EMO-ACTIVE-069] a human draft edited during a pending send survives ${outcome}`, async ({
    baseURL,
    browser,
  }) => {
    test.setTimeout(90_000);
    if (!baseURL) throw new Error("Playwright base URL is required.");
    const identity = `pending_human_${outcome}_${Date.now()}`;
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
      const meResponse = await maya.request.get("/api/me");
      expect(meResponse.status()).toBe(200);
      const actorId = (await meResponse.json()).data.id as string;
      const partnerResponse = await daniel.request.get("/api/me");
      expect(partnerResponse.status()).toBe(200);
      const partnerId = (await partnerResponse.json()).data.id as string;
      const replyText = "A fictional partner message for the next reply.";
      const replyId = crypto.randomUUID();
      const seedResponse = await daniel.request.post(
        `/api/rooms/${room.roomId}/messages`,
        {
          headers: {
            "Idempotency-Key": `${identity}_reply_source`,
            "X-Emorapy-Expected-Principal": partnerId,
          },
          data: {
            text: replyText,
            clientMessageId: replyId,
            facilitatorRequested: false,
          },
        },
      );
      expect(seedResponse.status()).toBe(200);
      await page.addInitScript(() => {
        class HeldEventSource extends EventTarget {
          onopen = null;
          onerror = null;
          close() {}
        }
        Object.defineProperty(window, "EventSource", {
          value: HeldEventSource,
        });
      });
      await page.goto(`/rooms/${room.roomId}`);

      const firstText = "Fictional human message submitted before the edit.";
      const nextText =
        "Fictional next draft typed while the first was pending.";
      const composer = page.getByLabel("Message the room");
      const storageKey = `emorapy:room-draft:v1:${actorId}:${room.roomId}`;
      let firstObserved = false;
      let messagePosts = 0;
      let aiPosts = 0;
      const receiptQueries: Array<{
        key: string;
        actor: string;
        body: unknown;
      }> = [];
      const submissions: Array<{
        key: string;
        actor: string;
        clientMessageId: string;
        text: string;
        replyTo: unknown;
        body: unknown;
      }> = [];
      const gate = new Promise<void>((resolve) => {
        releaseFirst = resolve;
      });
      page.on("request", (request) => {
        if (
          request.method() === "POST" &&
          new URL(request.url()).pathname ===
            `/api/rooms/${room.roomId}/messages/receipt-query`
        ) {
          receiptQueries.push({
            key: request.headers()["idempotency-key"] ?? "",
            actor: request.headers()["x-emorapy-expected-principal"] ?? "",
            body: request.postDataJSON(),
          });
        }
        if (
          request.method() === "POST" &&
          new URL(request.url()).pathname.startsWith(
            `/api/cases/${caseId}/interventions`,
          )
        ) {
          aiPosts += 1;
        }
      });
      await page.route(
        `**/api/rooms/${room.roomId}/messages`,
        async (route) => {
          if (route.request().method() !== "POST") return route.continue();
          messagePosts += 1;
          const body = route.request().postDataJSON();
          submissions.push({
            key: route.request().headers()["idempotency-key"] ?? "",
            actor:
              route.request().headers()["x-emorapy-expected-principal"] ?? "",
            clientMessageId: body.clientMessageId,
            text: body.text,
            replyTo: body.replyTo,
            body,
          });
          if (messagePosts !== 1) return route.continue();
          const response =
            outcome === "not_received" ? null : await route.fetch();
          if (response) expect(response.status()).toBe(200);
          firstObserved = true;
          await gate;
          if (outcome === "success" && response) {
            return route.fulfill({ response });
          }
          return route.fulfill({
            status: 503,
            json: { error: { code: "internal_failure" } },
          });
        },
      );

      await composer.fill(firstText);
      const firstResponse = page.waitForResponse((response) => {
        const url = new URL(response.url());
        return (
          response.request().method() === "POST" &&
          url.pathname === `/api/rooms/${room.roomId}/messages`
        );
      });
      await page.getByRole("button", { name: "Send message" }).click();
      await expect.poll(() => firstObserved).toBe(true);
      await expect(
        page.getByRole("button", { name: "Sending message", exact: true }),
      ).toBeDisabled();
      await expect(composer).toBeEnabled();
      const committedResponse = await maya.request.get(
        `/api/rooms/${room.roomId}`,
      );
      expect(committedResponse.status()).toBe(200);
      const committed = (await committedResponse.json()).data as RoomReadModel;
      expect(
        committed.messages.filter((message) => message.text === firstText),
      ).toHaveLength(outcome === "not_received" ? 0 : 1);

      await composer.fill(nextText);
      await page
        .locator(`[data-message-id="${replyId}"]`)
        .getByRole("button", { name: "Reply to Daniel with exact context" })
        .click();
      await expect(page.locator("#room-composer")).toContainText(replyText);
      await expect
        .poll(() =>
          page.evaluate((key) => {
            const value = sessionStorage.getItem(key);
            return value ? JSON.parse(value).text : null;
          }, storageKey),
        )
        .toBe(nextText);
      releaseFirst();
      expect((await firstResponse).status()).toBe(
        outcome === "success" ? 200 : 503,
      );
      await expect(
        page.getByRole("button", { name: "Sending message", exact: true }),
      ).toHaveCount(0);

      await expect(composer).toHaveValue(nextText);
      await expect(page.locator("#room-composer")).toContainText(replyText);
      await expect
        .poll(() =>
          page.evaluate((key) => {
            const value = sessionStorage.getItem(key);
            return value ? JSON.parse(value).text : null;
          }, storageKey),
        )
        .toBe(nextText);
      if (outcome !== "success") {
        // This GET belongs to the test, not the mounted client: it proves the
        // fixture outcome but cannot reconcile the client's unknown attempt.
        await expect(
          page.locator("#room-composer button[type=submit]"),
        ).toBeDisabled();
        await expect(page.locator("#composer-status")).toContainText(
          /confirm|unknown|uncertain|check/i,
        );
        await expect(
          page.getByLabel("Room messages", { exact: true }),
        ).toContainText(firstText);
        await expect(
          page.getByLabel("Room messages", { exact: true }),
        ).not.toContainText("Not saved - edit or retry below");
        expect(messagePosts).toBe(1);
        expect(aiPosts).toBe(0);

        const receiptResponse = page.waitForResponse((response) => {
          const url = new URL(response.url());
          return (
            response.request().method() === "POST" &&
            url.pathname === `/api/rooms/${room.roomId}/messages/receipt-query`
          );
        });
        await page
          .getByRole("button", { name: "Check message status" })
          .click();
        const queried = await receiptResponse;
        expect(queried.status()).toBe(200);
        expect(queried.headers()["cache-control"]).toBe("no-store");
        expect((await queried.json()).data.state).toBe(
          outcome === "lost_ack" ? "matched" : "not_observed",
        );
        await expect.poll(() => receiptQueries).toHaveLength(1);
        expect(receiptQueries[0]).toEqual({
          key: submissions[0]?.key,
          actor: actorId,
          body: submissions[0]?.body,
        });
        // The query is read-only: a matched receipt does not send the next
        // draft, and a missing receipt does not prove that no commit can occur.
        expect(messagePosts).toBe(1);
        expect(aiPosts).toBe(0);
        await expect(composer).toHaveValue(nextText);
        await expect(page.locator("#room-composer")).toContainText(replyText);

        if (outcome === "not_received") {
          await expect(page.locator("#composer-status")).toContainText(
            "Message delivery is still unconfirmed.",
          );
          await expect(
            page.locator("#room-composer button[type=submit]"),
          ).toBeDisabled();
          // A Room snapshot that does not contain the submitted message cannot
          // prove that a delayed request will never arrive and commit.
          await openDetailsPath(page, "Room settings");
          const refresh = page.waitForResponse((response) => {
            const url = new URL(response.url());
            return (
              response.request().method() === "GET" &&
              url.pathname === `/api/rooms/${room.roomId}` &&
              !url.searchParams.has("cursor")
            );
          });
          await page.getByRole("button", { name: "Refresh messages" }).click();
          expect((await refresh).status()).toBe(200);
          await page.keyboard.press("Escape");
          await expect(composer).toHaveValue(nextText);
          await expect(
            page.locator("#room-composer button[type=submit]"),
          ).toBeDisabled();
          expect(messagePosts).toBe(1);
          expect(aiPosts).toBe(0);

          const unconfirmed = page.locator('[data-state="unconfirmed"]');
          await expect(unconfirmed).toContainText(/first time/i);
          const replayResponse = page.waitForResponse((response) => {
            const url = new URL(response.url());
            return (
              response.request().method() === "POST" &&
              url.pathname === `/api/rooms/${room.roomId}/messages`
            );
          });
          await unconfirmed
            .getByRole("button", { name: "Send original message again" })
            .click();
          expect((await replayResponse).status()).toBe(200);
          await expect.poll(() => messagePosts).toBe(2);
          expect(submissions[1]).toEqual(submissions[0]);
          expect(submissions[1]?.actor).toBe(actorId);
          await expect(unconfirmed).toHaveCount(0);
          await expect(composer).toHaveValue(nextText);
          await expect(page.locator("#room-composer")).toContainText(replyText);
          expect(aiPosts).toBe(0);
          const afterReplayResponse = await maya.request.get(
            `/api/rooms/${room.roomId}`,
          );
          expect(afterReplayResponse.status()).toBe(200);
          const afterReplay = (await afterReplayResponse.json())
            .data as RoomReadModel;
          expect(
            afterReplay.messages.filter(
              (message) => message.text === firstText,
            ),
          ).toHaveLength(1);
          expect(
            afterReplay.messages.filter((message) => message.text === nextText),
          ).toHaveLength(0);
          return;
        }
        await expect(page.locator("#composer-status")).toContainText(
          "Message confirmed. Refresh messages to see the current Room.",
        );
      }
      const sendNext = page.getByRole("button", { name: "Send message" });
      await expect(sendNext).toBeEnabled();
      const secondResponse = page.waitForResponse((response) => {
        const url = new URL(response.url());
        return (
          response.request().method() === "POST" &&
          url.pathname === `/api/rooms/${room.roomId}/messages`
        );
      });
      await sendNext.click();
      expect((await secondResponse).status()).toBe(200);
      await expect.poll(() => messagePosts).toBe(2);
      expect(submissions[0]).toMatchObject({ text: firstText });
      expect(submissions[0]?.replyTo).toBeNull();
      expect(submissions[1]).toMatchObject({
        text: nextText,
        replyTo: { messageId: replyId, messageVersion: 1 },
      });
      expect(submissions[1]?.key).not.toBe(submissions[0]?.key);
      expect(submissions[1]?.clientMessageId).not.toBe(
        submissions[0]?.clientMessageId,
      );
      const finalResponse = await maya.request.get(`/api/rooms/${room.roomId}`);
      expect(finalResponse.status()).toBe(200);
      const finalRoom = (await finalResponse.json()).data as RoomReadModel;
      expect(
        finalRoom.messages.filter((message) => message.text === firstText),
      ).toHaveLength(1);
      expect(
        finalRoom.messages.filter((message) => message.text === nextText),
      ).toHaveLength(1);
      expect(aiPosts).toBe(0);
    } finally {
      releaseFirst();
      await Promise.all([maya.close(), daniel.close()]);
    }
  });
}

test("[EMO-ACTIVE-069] matching a saved direct request does not dispatch AI automatically", async ({
  baseURL,
  browser,
}) => {
  test.setTimeout(90_000);
  if (!baseURL) throw new Error("Playwright base URL is required.");
  const identity = `pending_direct_matched_${Date.now()}`;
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
    const roomId = await enableMention(maya, daniel, caseId, identity);
    await page.addInitScript(() => {
      class HeldEventSource extends EventTarget {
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

    let messagePosts = 0;
    let aiPosts = 0;
    let submitted: {
      facilitatorRequested: boolean;
      requestKind: string;
    } | null = null;
    page.on("request", (request) => {
      if (
        request.method() === "POST" &&
        new URL(request.url()).pathname.startsWith(
          `/api/cases/${caseId}/interventions`,
        )
      ) {
        aiPosts += 1;
      }
    });
    await page.route(`**/api/rooms/${roomId}/messages`, async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      messagePosts += 1;
      submitted = route.request().postDataJSON();
      const response = await route.fetch();
      expect(response.status()).toBe(200);
      return route.fulfill({
        status: 503,
        json: { error: { code: "internal_failure" } },
      });
    });
    const text = "@Emorapy, compare these fictional options.";
    await page.getByLabel("Message the room").fill(text);
    await page.getByRole("button", { name: "@ Emorapy" }).click();
    await page.getByRole("button", { name: "Send message" }).click();
    await expect(
      page.getByRole("button", { name: "Check message status" }),
    ).toBeVisible();
    expect(submitted).toMatchObject({
      facilitatorRequested: true,
      requestKind: "direct_conversation",
    });
    expect(messagePosts).toBe(1);
    expect(aiPosts).toBe(0);

    const checked = page.waitForResponse((response) => {
      const url = new URL(response.url());
      return (
        response.request().method() === "POST" &&
        url.pathname === `/api/rooms/${roomId}/messages/receipt-query`
      );
    });
    await page.getByRole("button", { name: "Check message status" }).click();
    const checkResponse = await checked;
    expect(checkResponse.status()).toBe(200);
    expect((await checkResponse.json()).data.state).toBe("matched");
    await expect(page.locator("#composer-status")).toContainText(
      "Message saved.",
    );
    expect(messagePosts).toBe(1);
    expect(aiPosts).toBe(0);

    await openDetailsPath(page, "Room settings");
    const refreshed = page.waitForResponse((response) => {
      const url = new URL(response.url());
      return (
        response.request().method() === "GET" &&
        url.pathname === `/api/rooms/${roomId}` &&
        !url.searchParams.has("cursor")
      );
    });
    await page.getByRole("button", { name: "Refresh messages" }).click();
    expect((await refreshed).status()).toBe(200);
    await page.keyboard.press("Escape");
    await expect(page.getByLabel("Room messages")).toContainText(text);
    expect(messagePosts).toBe(1);
    expect(aiPosts).toBe(0);
  } finally {
    await Promise.all([maya.close(), daniel.close()]);
  }
});
