import { expect } from "@playwright/test";

import { test } from "./support/isolated-fictional-app";

import { createActiveRoom, startSession } from "./support/active-room";
import { openDetailsPath } from "./support/details-card";

test("[ACTIVE-083] a late poll 401 still denies the mounted Room after lifecycle replacement", async ({
  browser,
  isolatedFixture,
}) => {
  test.setTimeout(60_000);
  const { origin: baseURL } = isolatedFixture;
  const maya = await browser.newContext({ baseURL });
  const daniel = await browser.newContext({ baseURL });
  const page = await maya.newPage();
  let releaseRead = () => {};
  const readGate = new Promise<void>((resolve) => {
    releaseRead = resolve;
  });
  let armed = false;
  let capturedStatus = 0;
  try {
    await Promise.all([
      startSession(page, "Maya"),
      startSession(await daniel.newPage(), "Daniel"),
    ]);
    const { caseId } = await createActiveRoom(
      maya,
      daniel,
      `lifecycle_late_poll_401_${Date.now()}`,
    );
    const room = (
      await (await maya.request.get(`/api/cases/${caseId}/room`)).json()
    ).data;
    await page.addInitScript(() => {
      class OpenEventSource extends EventTarget {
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
      Object.defineProperty(window, "EventSource", { value: OpenEventSource });
    });
    await page.bringToFront();
    await page.goto(`/rooms/${room.roomId}`);
    await expect(
      page.locator('[role="status"][data-state="live"]'),
    ).toHaveCount(1);
    await openDetailsPath(
      page,
      "Room settings",
      "Relationship controls",
      "Connection",
    );
    await page.getByRole("button", { name: "Pause shared activity" }).click();
    await expect(
      page.getByRole("heading", { name: "Shared activity is paused." }),
    ).toBeVisible();
    await page
      .getByText("Connection", { exact: true })
      .locator("xpath=ancestor-or-self::summary[1]")
      .click();
    await expect(
      page.getByRole("button", { name: "End relationship link" }),
    ).toBeVisible();

    await page.route(
      `**/api/relationships/${room.relationshipId}/lifecycle`,
      async (route) => {
        if (!armed) return route.continue();
        armed = false;
        const response = await route.fetch();
        capturedStatus = response.status();
        await readGate;
        await route.fulfill({ response });
      },
    );
    await maya.clearCookies();
    armed = true;
    await expect.poll(() => capturedStatus).toBe(401);
    expect(
      (
        await maya.request.post("/api/demo/session", {
          data: { fictionalPrincipalKey: "maya" },
        })
      ).status(),
    ).toBe(200);
    await page.getByRole("button", { name: "End relationship link" }).click();
    const unlinkResponse = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response.url().endsWith("/unlink"),
    );
    await page.getByRole("button", { name: "Confirm end link" }).click();
    expect((await unlinkResponse).status()).toBe(200);
    await expect(
      page.getByRole("heading", { name: "Shared activity is ended." }),
    ).toBeVisible();
    releaseRead();
    await expect(
      page.getByRole("heading", { name: "Reload this room to continue." }),
    ).toBeVisible();
  } finally {
    releaseRead();
    await Promise.all([maya.close(), daniel.close()]);
  }
});
