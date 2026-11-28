import { expect } from "@playwright/test";

import { test } from "./support/isolated-fictional-app";
import { createActiveRoom, startSession } from "./support/active-room";
import { openDetailsPath } from "./support/details-card";

test("[ACTIVE-083 diagnostic] old manual read must not replace a newer poll", async ({
  browser,
  isolatedFixture,
}) => {
  test.setTimeout(60_000);
  const { origin: baseURL } = isolatedFixture;
  const maya = await browser.newContext({ baseURL });
  const daniel = await browser.newContext({ baseURL });
  const page = await maya.newPage();
  try {
    await Promise.all([
      startSession(page, "Maya"),
      startSession(await daniel.newPage(), "Daniel"),
    ]);
    const identity = `manual_poll_${Date.now()}`;
    const { caseId } = await createActiveRoom(maya, daniel, identity);
    const room = (
      await (await maya.request.get(`/api/cases/${caseId}/room`)).json()
    ).data;
    await page.addInitScript(() => {
      // This test orders lifecycle reads; Room stream recovery is a separate boundary.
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
      const nativeFetch = window.fetch.bind(window);
      const state = {
        armed: false,
        waiting: false,
        resumed: false,
        newPoll: false,
        blockFuture: false,
        captured: null as unknown,
        release: () => {},
      };
      Object.assign(window, { manualPollGate: state });
      window.fetch = async (...args) => {
        const request = args[0];
        const url =
          typeof request === "string"
            ? request
            : request instanceof URL
              ? request.href
              : request.url;
        const matched =
          url.includes("/api/relationships/") && url.endsWith("/lifecycle");
        if (matched && state.blockFuture) await new Promise<void>(() => {});
        const held = matched && state.armed;
        if (held) state.armed = false;
        const response = await nativeFetch(...args);
        if (matched) {
          const originalJson = response.json.bind(response);
          response.json = async () => {
            const body = await originalJson();
            if (held) {
              state.captured = body;
              await new Promise<void>((resolve) => {
                state.waiting = true;
                state.release = resolve;
              });
              state.resumed = true;
            } else if (state.waiting && body.data?.resumeProposal) {
              state.newPoll = true;
              state.blockFuture = true;
            }
            return body;
          };
        }
        return response;
      };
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
    await page.evaluate(() => {
      (
        window as unknown as { manualPollGate: { armed: boolean } }
      ).manualPollGate.armed = true;
    });
    await page.getByRole("button", { name: "Refresh status" }).click();
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            (window as unknown as { manualPollGate: { waiting: boolean } })
              .manualPollGate.waiting,
        ),
      )
      .toBe(true);
    await expect(page.getByText("Refreshing status…")).toBeVisible();
    const captured = await page.evaluate(
      () =>
        (
          window as unknown as {
            manualPollGate: {
              captured: {
                data: { id: string; version: number; resumeProposal: unknown };
              };
            };
          }
        ).manualPollGate.captured,
    );
    expect(captured.data.resumeProposal).toBeNull();
    const response = await daniel.request.post(
      `/api/relationships/${captured.data.id}/resume-proposals`,
      {
        headers: { "Idempotency-Key": `${identity}_proposal` },
        data: {
          expectedRelationshipVersion: captured.data.version,
          expiresAt: new Date(
            Date.now() + 6 * 24 * 60 * 60 * 1000,
          ).toISOString(),
        },
      },
    );
    expect(response.status()).toBe(200);
    expect((await response.json()).data.resumeProposal).not.toBeNull();
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            (window as unknown as { manualPollGate: { newPoll: boolean } })
              .manualPollGate.newPoll,
        ),
      )
      .toBe(true);
    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
    await page.evaluate(() =>
      (
        window as unknown as { manualPollGate: { release: () => void } }
      ).manualPollGate.release(),
    );
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            (window as unknown as { manualPollGate: { resumed: boolean } })
              .manualPollGate.resumed,
        ),
      )
      .toBe(true);
    await expect(
      page.getByText("Proposal to resume shared activity"),
    ).toBeVisible({ timeout: 2500 });
  } finally {
    await Promise.all([maya.close(), daniel.close()]);
  }
});
