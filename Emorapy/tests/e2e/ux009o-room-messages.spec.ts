import {
  expect,
  test,
  type APIRequestContext,
  type Locator,
} from "@playwright/test";

import {
  createActiveRoom,
  enableMention,
  startSession,
} from "./support/active-room";

async function seedMessage(
  request: APIRequestContext,
  roomId: string,
  text: string,
) {
  const principal = await (await request.get("/api/me")).json();
  const response = await request.post(`/api/rooms/${roomId}/messages`, {
    headers: {
      "Idempotency-Key": `ux009o-seed-${crypto.randomUUID()}`,
      "X-Emorapy-Expected-Principal": principal.data.id,
    },
    data: {
      text,
      clientMessageId: crypto.randomUUID(),
      facilitatorRequested: false,
      replyTo: null,
    },
  });
  expect(response.status()).toBe(200);
}

// Kept for assistive technology but not shown: a 1px clipped box.
async function expectScreenReaderOnly(locator: Locator) {
  await expect(locator).toBeAttached();
  expect((await locator.boundingBox())?.width ?? 0).toBeLessThanOrEqual(1);
}

async function backgroundAlpha(locator: Locator) {
  return locator.evaluate((element) => {
    const inner =
      getComputedStyle(element).backgroundColor.match(/rgba?\(([^)]+)\)/)?.[1];
    if (!inner) return 0;
    const parts = inner.split(/[\s,/]+/).filter(Boolean);
    return parts.length > 3 ? Number(parts[3]) : 1;
  });
}

test("[EMO-TASK-UX-009][RM-12][RM-14][RM-16][RM-17][X3-07] Room timeline reads like a shared chat", async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(120_000);
  if (!baseURL) throw new Error("An isolated loopback test URL is required.");
  const maya = await browser.newContext({
    baseURL,
    viewport: { width: 1280, height: 900 },
  });
  const daniel = await browser.newContext({ baseURL });
  try {
    const page = await maya.newPage();
    await Promise.all([
      startSession(page, "Maya"),
      startSession(await daniel.newPage(), "Daniel"),
    ]);
    const identity = `ux009o-${Date.now()}`;
    const { caseId } = await createActiveRoom(maya, daniel, identity);
    await enableMention(maya, daniel, caseId, identity);
    const roomId: string = (
      await (await maya.request.get(`/api/cases/${caseId}/room`)).json()
    ).data.roomId;
    const first = `First Maya line ${identity}`;
    const second = `Second Maya line ${identity}`;
    const reply = `Daniel answer ${identity}`;
    await seedMessage(maya.request, roomId, first);
    await seedMessage(maya.request, roomId, second);
    await seedMessage(daniel.request, roomId, reply);

    await page.goto(`/rooms/${roomId}`);
    const timeline = page.getByLabel("Room messages");
    const firstMessage = timeline.locator("article").filter({ hasText: first });
    const secondMessage = timeline
      .locator("article")
      .filter({ hasText: second });
    const danielMessage = timeline
      .locator("article")
      .filter({ hasText: reply });

    // One name and one time per cluster; the time sits inside the bubble.
    await expect(firstMessage.getByText("Maya", { exact: true })).toBeVisible();
    await expectScreenReaderOnly(
      secondMessage.getByText("Maya", { exact: true }),
    );
    await expectScreenReaderOnly(firstMessage.locator("time"));
    await expect(firstMessage.locator("time")).toHaveAttribute(
      "datetime",
      /Z$/,
    );
    const secondTime = secondMessage.locator("time");
    await expect(secondTime).toBeVisible();
    const timeBox = (await secondTime.boundingBox())!;
    const bubbleBox = (await secondMessage
      .locator("p", { hasText: second })
      .locator("..")
      .boundingBox())!;
    expect(timeBox.x + timeBox.width).toBeLessThanOrEqual(
      bubbleBox.x + bubbleBox.width + 1,
    );
    expect(timeBox.y + timeBox.height).toBeLessThanOrEqual(
      bubbleBox.y + bubbleBox.height + 1,
    );

    // The other person's bubble carries a visible tint.
    const danielBubble = danielMessage
      .locator("p", { hasText: reply })
      .locator("..");
    expect(await backgroundAlpha(danielBubble)).toBeGreaterThan(0.5);

    // Reply appears on hover or keyboard focus on a hover device.
    const replyAction = danielMessage.getByRole("button", {
      name: "Reply to Daniel with exact context",
    });
    await expect(replyAction).toHaveCSS("opacity", "0");
    await danielMessage.hover();
    await expect(replyAction).toHaveCSS("opacity", "1");
    await page.mouse.move(0, 0);
    await expect(replyAction).toHaveCSS("opacity", "0");
    await replyAction.focus();
    await expect(replyAction).toHaveCSS("opacity", "1");

    // A successful send is announced without a visible notice.
    const thirdMessage = `Third line ${identity}`;
    await page.route(`**/api/rooms/${roomId}/messages`, async (route) => {
      const request = route.request();
      if (
        request.method() !== "POST" ||
        request.postDataJSON()?.text !== thirdMessage
      ) {
        return route.continue();
      }
      const response = await route.fetch();
      expect(response.status()).toBe(200);
      // Wait for the saved message from the live event rather than the draft.
      await expect(
        timeline.locator("[data-message-id]").getByText(thirdMessage, {
          exact: true,
        }),
      ).toBeVisible();
      await route.fulfill({ response });
    });
    await page.getByLabel("Message the room").fill(thirdMessage);
    await page
      .getByRole("button", { name: "Send message", exact: true })
      .click();
    await expect(timeline).toContainText(thirdMessage);
    const status = page.locator("#composer-status");
    await expect(status).toHaveText("Message saved.");
    await expectScreenReaderOnly(status);

    // Emorapy names who asked and shows what it could see.
    await page
      .getByLabel("Message the room")
      .fill("@Emorapy, help us see both views.");
    await page.getByRole("button", { name: "@ Emorapy" }).click();
    await page.getByRole("button", { name: "Send message" }).click();
    const aiReply = page.locator(
      'article[data-author-type="shared-facilitator"]',
    );
    await expect(aiReply).toHaveCount(1, { timeout: 30_000 });
    await expect(aiReply).toContainText("Answering Maya's @Emorapy request");
    await expect(
      aiReply.getByText("Emorapy could see only this request", {
        exact: false,
      }),
    ).toBeVisible();
  } finally {
    await Promise.all([maya.close(), daniel.close()]);
  }
});
