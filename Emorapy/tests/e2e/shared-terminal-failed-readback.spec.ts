import { expect, test } from "@playwright/test";

import {
  createActiveRoom,
  enableMention,
  startSession,
} from "./support/active-room";

test("[EMO-ACTIVE-067] a terminal Mention with failed readback does not offer stale Resume", async ({
  baseURL,
  browser,
}) => {
  test.setTimeout(90_000);
  if (!baseURL) throw new Error("Playwright base URL is required.");

  const identity = `terminal_readback_${Date.now()}`;
  const maya = await browser.newContext({
    baseURL,
    viewport: { width: 390, height: 844 },
  });
  const daniel = await browser.newContext({ baseURL });
  const page = await maya.newPage();
  const other = await daniel.newPage();
  let releaseIntervention = () => {};

  try {
    await Promise.all([
      startSession(page, "Maya"),
      startSession(other, "Daniel"),
    ]);
    const { caseId } = await createActiveRoom(maya, daniel, identity);
    const roomId = await enableMention(maya, daniel, caseId, identity);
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
    await expect(page.getByLabel("Message the room")).toBeVisible();

    let interventionPosts = 0;
    let terminalReady = false;
    let failedReadbacks = 0;
    let failReadback = true;
    const held = new Promise<void>((resolve) => {
      releaseIntervention = resolve;
    });
    await page.route(`**/api/cases/${caseId}/interventions`, async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      interventionPosts += 1;
      const response = await route.fetch({
        headers: {
          ...route.request().headers(),
          "X-Emorapy-Fake-Outcome": "invalid_schema",
        },
      });
      expect(response.ok()).toBe(false);
      terminalReady = true;
      await held;
      return route.fulfill({ response });
    });
    await page.route(
      (url) =>
        url.pathname === `/api/rooms/${roomId}` &&
        !url.searchParams.has("cursor"),
      async (route) => {
        if (!terminalReady || !failReadback) return route.continue();
        failedReadbacks += 1;
        return route.fulfill({
          status: 500,
          json: { error: { code: "internal_failure" } },
        });
      },
    );

    const mention = "@Emorapy, help us compare these fictional options.";
    await page.getByLabel("Message the room").fill(mention);
    await page.getByRole("button", { name: "@ Emorapy" }).click();
    await page.getByRole("button", { name: "Send message" }).click();
    await expect.poll(() => terminalReady).toBe(true);
    await expect(page.getByText(mention, { exact: true })).toBeVisible();
    const authoritative = await maya.request.get(`/api/rooms/${roomId}`);
    expect(authoritative.status()).toBe(200);
    const savedRoom = (await authoritative.json()).data;
    expect(savedRoom.messages).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          text: mention,
          facilitatorRequestStatus: "withheld",
          facilitatorRequestRecoverable: false,
        }),
      ]),
    );
    expect(interventionPosts).toBe(1);

    const draft = "A fictional human continuation after an unavailable reply.";
    const composer = page.getByLabel("Message the room");
    await expect(composer).toHaveValue("");
    await composer.fill(draft);
    releaseIntervention();
    await expect.poll(() => failedReadbacks).toBe(1);
    await expect(composer).toHaveValue(draft);
    await expect(page.getByText(mention, { exact: true })).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Resume AI response" }),
    ).toHaveCount(0);
    const check = page.getByRole("button", { name: "Check AI response" });
    await expect(check).toBeVisible();
    const mentionStatus = page
      .getByRole("article")
      .filter({ hasText: mention })
      .getByLabel("AI response status");
    await expect(mentionStatus).toContainText(
      "No AI reply has been confirmed yet. This message remains saved.",
    );
    await expect(mentionStatus).toHaveAttribute(
      "data-ai-request-status",
      "unconfirmed",
    );
    await expect(mentionStatus).not.toContainText("has not started");
    failReadback = false;
    const checked = page.waitForResponse((response) => {
      const url = new URL(response.url());
      return (
        response.request().method() === "GET" &&
        url.pathname === `/api/rooms/${roomId}` &&
        !url.searchParams.has("cursor")
      );
    });
    await check.click();
    expect((await checked).status()).toBe(200);
    await expect(page.getByLabel("AI response status")).toHaveAttribute(
      "data-ai-request-status",
      "withheld",
    );
    await expect(check).toHaveCount(0);
    await expect(composer).toHaveValue(draft);
    await expect(
      page.getByRole("button", { name: "Resume AI response" }),
    ).toHaveCount(0);
    expect(interventionPosts).toBe(1);

    const continuationSaved = page.waitForResponse((response) => {
      const request = response.request();
      return (
        request.method() === "POST" &&
        new URL(response.url()).pathname === `/api/rooms/${roomId}/messages`
      );
    });
    await page.getByRole("button", { name: "Send message" }).click();
    expect((await continuationSaved).status()).toBe(200);
    await expect(
      page.getByLabel("Room messages").getByText(draft, { exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Resume AI response" }),
    ).toHaveCount(0);
    expect(interventionPosts).toBe(1);
  } finally {
    releaseIntervention();
    await Promise.all([maya.close(), daniel.close()]);
  }
});
