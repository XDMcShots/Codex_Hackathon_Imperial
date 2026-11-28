import { expect } from "@playwright/test";

import { test } from "./support/isolated-fictional-app";

import { createActiveRoom, startSession } from "./support/active-room";
import { openDetailsPath } from "./support/details-card";

test("[ACTIVE-083] a failed later poll cannot discard a successful manual refresh", async ({
  browser,
  isolatedFixture,
}) => {
  test.setTimeout(60_000);
  const { origin: baseURL } = isolatedFixture;
  const maya = await browser.newContext({ baseURL });
  const daniel = await browser.newContext({ baseURL });
  const page = await maya.newPage();
  let releaseOld = () => {};
  let releaseManual = () => {};
  const oldGate = new Promise<void>((resolve) => {
    releaseOld = resolve;
  });
  const manualGate = new Promise<void>((resolve) => {
    releaseManual = resolve;
  });
  let reads = 0;
  let oldCaptured: { version: number; resumeProposal: unknown } | null = null;
  let manualCaptured: { version: number; resumeProposal: unknown } | null =
    null;
  let failedPolls = 0;
  try {
    await Promise.all([
      startSession(page, "Maya"),
      startSession(await daniel.newPage(), "Daniel"),
    ]);
    const identity = `lifecycle_refresh_poll_${Date.now()}`;
    const { caseId } = await createActiveRoom(maya, daniel, identity);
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
      page.getByRole("button", { name: "Refresh status" }),
    ).toBeVisible();
    await page.route(
      `**/api/relationships/${room.relationshipId}/lifecycle`,
      async (route) => {
        reads++;
        if (reads <= 2) {
          const response = await route.fetch();
          expect(response.status()).toBe(200);
          const body = (await response.json()).data;
          if (reads === 1) {
            oldCaptured = body;
            await oldGate;
          } else {
            manualCaptured = body;
            await manualGate;
          }
          await route.fulfill({ response });
        } else {
          failedPolls++;
          await route.fulfill({
            status: 500,
            json: {
              error: {
                code: "fixture_failure",
                message: "Fictional poll failure",
              },
            },
          });
        }
      },
    );
    await expect.poll(() => oldCaptured).not.toBeNull();
    expect(oldCaptured!.resumeProposal).toBeNull();
    const proposed = await daniel.request.post(
      `/api/relationships/${room.relationshipId}/resume-proposals`,
      {
        headers: { "Idempotency-Key": `${identity}_proposal` },
        data: {
          expectedRelationshipVersion: oldCaptured!.version,
          expiresAt: new Date(
            Date.now() + 6 * 24 * 60 * 60 * 1_000,
          ).toISOString(),
        },
      },
    );
    expect(proposed.status()).toBe(200);
    await page.getByRole("button", { name: "Refresh status" }).click();
    await expect.poll(() => manualCaptured).not.toBeNull();
    expect(manualCaptured!.resumeProposal).not.toBeNull();
    releaseOld();
    await expect.poll(() => failedPolls).toBeGreaterThan(0);
    releaseManual();
    await expect(
      page.getByText("Proposal to resume shared activity"),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Propose resuming" }),
    ).toHaveCount(0);
  } finally {
    releaseOld();
    releaseManual();
    await Promise.all([maya.close(), daniel.close()]);
  }
});
