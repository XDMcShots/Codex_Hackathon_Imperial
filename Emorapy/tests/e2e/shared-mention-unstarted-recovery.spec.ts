import { expect, test } from "@playwright/test";

import type { RoomReadModel } from "@/shared/contracts/room";

import {
  createActiveRoom,
  enableMention,
  startSession,
} from "./support/active-room";
import { openDetailsPath } from "./support/details-card";

test("[EMO-ACTIVE-067] an unforwarded Mention response stays unknown without redispatch", async ({
  baseURL,
  browser,
}) => {
  test.setTimeout(90_000);
  if (!baseURL) throw new Error("Playwright base URL is required.");

  const identity = `shared_unstarted_resume_${Date.now()}`;
  const maya = await browser.newContext({
    baseURL,
    viewport: { width: 390, height: 844 },
  });
  const daniel = await browser.newContext({
    baseURL,
    viewport: { width: 390, height: 844 },
  });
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
    for (const currentPage of [page, other]) {
      await currentPage.addInitScript(() => {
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
      await currentPage.goto(`/rooms/${roomId}`);
    }

    let posts = 0;
    let mentionId = "";
    const interventionGate = new Promise<void>((resolve) => {
      releaseIntervention = resolve;
    });
    await page.route(`**/api/cases/${caseId}/interventions`, async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      posts += 1;
      mentionId = route.request().postDataJSON().directMentionMessageId;
      await interventionGate;
      // The request never reaches the server, leaving its saved intent unstarted.
      return route.fulfill({
        status: 503,
        json: { error: { code: "model_unavailable" } },
      });
    });

    const message = "@Emorapy, help with this fictional unstarted request.";
    await page.getByLabel("Message the room").fill(message);
    await page.getByRole("button", { name: "@ Emorapy" }).click();
    await page.getByRole("button", { name: "Send message" }).click();
    await expect.poll(() => posts).toBe(1);
    expect(mentionId).toBeTruthy();
    await expect(page.getByText(message, { exact: true })).toBeVisible();
    const actual = await maya.request.get(`/api/rooms/${roomId}`);
    expect(actual.status()).toBe(200);
    const room = (await actual.json()).data as RoomReadModel;
    expect(room.messages.find((item) => item.id === mentionId)).toMatchObject({
      facilitatorRequestKind: "direct_conversation",
      facilitatorRequestStatus: "not_started",
      facilitatorRequestRecoverable: true,
    });

    const draft = "Fictional unsent draft while the first AI request waits.";
    await expect(page.getByLabel("Message the room")).toHaveValue("");
    await page.getByLabel("Message the room").fill(draft);
    const readback = page.waitForResponse((response) => {
      const url = new URL(response.url());
      return (
        response.request().method() === "GET" &&
        url.pathname === `/api/rooms/${roomId}` &&
        !url.searchParams.has("cursor")
      );
    });
    releaseIntervention();
    expect((await readback).status()).toBe(200);
    await expect(
      page.getByRole("button", { name: "Resume AI response" }),
    ).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "Check AI response" }),
    ).toBeVisible();
    await expect(page.getByLabel("Message the room")).toHaveValue(draft);
    expect(posts).toBe(1);

    await openDetailsPath(other, "Room settings");
    const partnerRead = other.waitForResponse((response) => {
      const url = new URL(response.url());
      return (
        response.request().method() === "GET" &&
        url.pathname === `/api/rooms/${roomId}` &&
        !url.searchParams.has("cursor")
      );
    });
    await other.getByRole("button", { name: "Refresh messages" }).click();
    expect((await partnerRead).status()).toBe(200);
    await other.keyboard.press("Escape");
    await expect(other.getByText(message, { exact: true })).toBeVisible();
    await expect(
      other.getByRole("button", { name: "Resume AI response" }),
    ).toHaveCount(0);
    await expect(page.getByLabel("Message the room")).toHaveValue(draft);
    expect(posts).toBe(1);
  } finally {
    releaseIntervention();
    await Promise.all([maya.close(), daniel.close()]);
  }
});
