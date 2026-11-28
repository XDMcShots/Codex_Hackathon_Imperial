import { expect, test } from "@playwright/test";

import type { RoomReadModel } from "@/shared/contracts/room";

import {
  createActiveRoom,
  enableMention,
  startSession,
} from "./support/active-room";

test("[EMO-ACTIVE-067] a successful pending readback does not confirm an unsuccessful Mention request", async ({
  baseURL,
  browser,
}) => {
  test.setTimeout(120_000);
  if (!baseURL) throw new Error("Playwright base URL is required.");
  const identity = `shared_unconfirmed_readback_${Date.now()}`;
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

    const message = "@Emorapy, consider these fictional alternatives.";
    const draft = "Fictional unsent draft during unconfirmed delivery.";
    let posts = 0;
    let projectedReadbacks = 0;
    let modifyReadback = false;
    let projectedStatus: "pending" | "not_started" = "pending";
    const interventionGate = new Promise<void>((resolve) => {
      releaseIntervention = resolve;
    });
    await page.route(`**/api/cases/${caseId}/interventions`, async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      posts += 1;
      await interventionGate;
      modifyReadback = true;
      return route.fulfill({
        status: 503,
        json: { error: { code: "model_unavailable" } },
      });
    });
    await page.route(
      (url) =>
        url.pathname === `/api/rooms/${roomId}` &&
        !url.searchParams.has("cursor"),
      async (route) => {
        if (route.request().method() !== "GET" || !modifyReadback) {
          return route.continue();
        }
        const response = await route.fetch();
        expect(response.status()).toBe(200);
        const payload = (await response.json()) as { data: RoomReadModel };
        const selected = payload.data.messages.find(
          (item) => item.authorType === "human" && item.text === message,
        );
        expect(selected).toBeDefined();
        projectedReadbacks += 1;
        return route.fulfill({
          response,
          json: {
            ...payload,
            data: {
              ...payload.data,
              messages: payload.data.messages.map((item) =>
                item.id === selected!.id
                  ? {
                      ...item,
                      facilitatorRequestStatus: projectedStatus,
                      facilitatorRequestRecoverable: true,
                    }
                  : item,
              ),
            },
          },
        });
      },
    );

    await page.getByLabel("Message the room").fill(message);
    await page.getByRole("button", { name: "@ Emorapy" }).click();
    await page.getByRole("button", { name: "Send message" }).click();
    await expect.poll(() => posts).toBe(1);
    await expect(page.getByText(message, { exact: true })).toBeVisible();
    await expect(page.getByLabel("Message the room")).toHaveValue("");
    await page.getByLabel("Message the room").fill(draft);
    releaseIntervention();
    await expect.poll(() => projectedReadbacks).toBe(1);

    // The status projection is synthetic; it does not prove provider dispatch.
    await expect(
      page.getByText("The AI response could not be confirmed.", {
        exact: false,
      }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Resume AI response" }),
    ).toHaveCount(0);
    const check = page.getByRole("button", { name: "Check AI response" });
    await expect(check).toBeVisible();
    await expect(page.getByLabel("Message the room")).toHaveValue(draft);
    await check.click();
    await expect.poll(() => projectedReadbacks).toBe(2);
    await expect(
      page.getByRole("button", { name: "Resume AI response" }),
    ).toHaveCount(0);
    await expect(check).toBeVisible();
    await expect(page.getByLabel("Message the room")).toHaveValue(draft);

    projectedStatus = "not_started";
    await check.click();
    await expect.poll(() => projectedReadbacks).toBe(3);
    await expect(
      page.getByRole("button", { name: "Resume AI response" }),
    ).toHaveCount(0);
    // A synthetic not_started projection cannot prove that the failed POST
    // never dispatched. Checking status must not offer another model call.
    await expect(check).toBeVisible();
    expect(posts).toBe(1);
    await expect(page.getByText(message, { exact: true })).toBeVisible();
    await expect(page.getByLabel("Message the room")).toHaveValue(draft);

    await page.getByLabel("Message the room").fill("A later human message.");
    await page.getByRole("button", { name: "Send message" }).click();
    await expect(
      page
        .getByLabel("Room messages", { exact: true })
        .getByText("A later human message.", { exact: true }),
    ).toBeVisible();
    expect(posts).toBe(1);
  } finally {
    releaseIntervention();
    await Promise.all([maya.close(), daniel.close()]);
  }
});
