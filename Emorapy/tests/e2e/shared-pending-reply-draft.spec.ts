import { expect, test } from "@playwright/test";

import type { RoomReadModel } from "@/shared/contracts/room";

import { createActiveRoom, startSession } from "./support/active-room";

test("[EMO-ACTIVE-069] a new reply and draft survive an earlier human send", async ({
  baseURL,
  browser,
}) => {
  test.setTimeout(90_000);
  if (!baseURL) throw new Error("Playwright base URL is required.");
  const identity = `pending_reply_${Date.now()}`;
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
    const [mayaMe, danielMe] = await Promise.all([
      maya.request.get("/api/me"),
      daniel.request.get("/api/me"),
    ]);
    expect(mayaMe.status()).toBe(200);
    expect(danielMe.status()).toBe(200);
    const mayaId = (await mayaMe.json()).data.id as string;
    const danielId = (await danielMe.json()).data.id as string;
    const sourceId = crypto.randomUUID();
    const sourceText = "Fictional message selected for the next reply.";
    const source = await daniel.request.post(
      `/api/rooms/${room.roomId}/messages`,
      {
        headers: {
          "Idempotency-Key": `${identity}_source`,
          "X-Emorapy-Expected-Principal": danielId,
        },
        data: {
          clientMessageId: sourceId,
          text: sourceText,
          facilitatorRequested: false,
        },
      },
    );
    expect(source.status()).toBe(200);
    const sourceRoom = (await source.json()).data as RoomReadModel;
    const sourceMessage = sourceRoom.messages.find(
      (message) => message.id === sourceId,
    );
    expect(sourceMessage?.authorType).toBe("human");
    expect(sourceMessage?.version).toBe(1);

    await page.addInitScript(() => {
      class HeldEventSource extends EventTarget {
        onopen = null;
        onerror = null;
        close() {}
      }
      Object.defineProperty(window, "EventSource", { value: HeldEventSource });
    });
    await page.goto(`/rooms/${room.roomId}`);

    const firstText = "Fictional human message sent before choosing a reply.";
    const nextText = "Fictional next draft replying to Daniel.";
    const composer = page.getByLabel("Message the room");
    const sourceArticle = page.locator(`[data-message-id="${sourceId}"]`);
    const storageKey = `emorapy:room-draft:v1:${mayaId}:${room.roomId}`;
    let firstSaved = false;
    let messagePosts = 0;
    let aiPosts = 0;
    const submissions: Array<{
      key: string;
      clientMessageId: string;
      text: string;
      replyTo: { messageId: string; messageVersion: number } | null;
    }> = [];
    const gate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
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
    await page.route(`**/api/rooms/${room.roomId}/messages`, async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      messagePosts += 1;
      const body = route.request().postDataJSON();
      submissions.push({
        key: route.request().headers()["idempotency-key"] ?? "",
        clientMessageId: body.clientMessageId,
        text: body.text,
        replyTo: body.replyTo,
      });
      if (messagePosts !== 1) return route.continue();
      const response = await route.fetch();
      expect(response.status()).toBe(200);
      firstSaved = true;
      await gate;
      return route.fulfill({ response });
    });

    await composer.fill(firstText);
    const firstResponse = page.waitForResponse((response) => {
      const url = new URL(response.url());
      return (
        response.request().method() === "POST" &&
        url.pathname === `/api/rooms/${room.roomId}/messages`
      );
    });
    await page.getByRole("button", { name: "Send message" }).click();
    await expect.poll(() => firstSaved).toBe(true);
    await expect(
      page.getByRole("button", { name: "Sending message" }),
    ).toBeDisabled();
    const committed = await maya.request.get(`/api/rooms/${room.roomId}`);
    expect(committed.status()).toBe(200);
    const committedRoom = (await committed.json()).data as RoomReadModel;
    expect(
      committedRoom.messages.filter((message) => message.text === firstText),
    ).toHaveLength(1);
    await sourceArticle
      .getByRole("button", { name: "Reply to Daniel with exact context" })
      .click();
    await composer.fill(nextText);
    await expect(
      page.getByText("Replying to Daniel", { exact: true }),
    ).toBeVisible();
    await expect
      .poll(() =>
        page.evaluate((key) => {
          const value = sessionStorage.getItem(key);
          return value ? JSON.parse(value) : null;
        }, storageKey),
      )
      .toMatchObject({
        text: nextText,
        requestKind: null,
        replyTo: { messageId: sourceId, messageVersion: 1 },
      });

    releaseFirst();
    expect((await firstResponse).status()).toBe(200);
    await expect(
      page.getByRole("button", { name: "Sending message" }),
    ).toHaveCount(0);
    await expect(composer).toHaveValue(nextText);
    await expect(
      page.getByText("Replying to Daniel", { exact: true }),
    ).toBeVisible();
    await expect
      .poll(() =>
        page.evaluate((key) => {
          const value = sessionStorage.getItem(key);
          return value ? JSON.parse(value) : null;
        }, storageKey),
      )
      .toMatchObject({
        text: nextText,
        requestKind: null,
        replyTo: { messageId: sourceId, messageVersion: 1 },
      });
    expect(messagePosts).toBe(1);
    expect(aiPosts).toBe(0);

    const secondResponse = page.waitForResponse((response) => {
      const url = new URL(response.url());
      return (
        response.request().method() === "POST" &&
        url.pathname === `/api/rooms/${room.roomId}/messages`
      );
    });
    await page.getByRole("button", { name: "Send message" }).click();
    expect((await secondResponse).status()).toBe(200);
    await expect.poll(() => messagePosts).toBe(2);
    expect(submissions[0]).toMatchObject({ text: firstText, replyTo: null });
    expect(submissions[1]).toMatchObject({
      text: nextText,
      replyTo: { messageId: sourceId, messageVersion: 1 },
    });
    expect(submissions[1]?.key).not.toBe(submissions[0]?.key);
    expect(submissions[1]?.clientMessageId).not.toBe(
      submissions[0]?.clientMessageId,
    );
    const final = await maya.request.get(`/api/rooms/${room.roomId}`);
    expect(final.status()).toBe(200);
    const finalRoom = (await final.json()).data as RoomReadModel;
    expect(
      finalRoom.messages.filter((message) => message.text === firstText),
    ).toHaveLength(1);
    const replies = finalRoom.messages.filter(
      (message) => message.text === nextText,
    );
    expect(replies).toHaveLength(1);
    const reply = replies[0];
    if (!reply || reply.authorType !== "human") {
      throw new Error("Expected the next reply to be a human message.");
    }
    expect(reply.exactContextLinks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "reply",
          messageId: sourceId,
          messageVersion: 1,
        }),
      ]),
    );
    expect(aiPosts).toBe(0);
  } finally {
    releaseFirst();
    await Promise.all([maya.close(), daniel.close()]);
  }
});
