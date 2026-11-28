import { expect } from "@playwright/test";

import { test } from "./support/isolated-fictional-app";

import { createActiveRoom, startSession } from "./support/active-room";
import { openDetailsPath } from "./support/details-card";

test("[ACTIVE-083] an older poll cannot replace a confirmed resume proposal", async ({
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
    const { caseId } = await createActiveRoom(
      maya,
      daniel,
      `lifecycle_stale_poll_${Date.now()}`,
    );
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
        blockFuture: false,
        captured: null as unknown,
        release: () => {},
      };
      Object.assign(window, { lifecyclePollGate: state });
      window.fetch = async (...args) => {
        const request = args[0];
        const url =
          typeof request === "string"
            ? request
            : request instanceof URL
              ? request.href
              : request.url;
        if (
          state.blockFuture &&
          url.includes("/api/relationships/") &&
          url.endsWith("/lifecycle")
        )
          await new Promise<void>(() => {});
        const response = await nativeFetch(...args);
        if (
          state.armed &&
          url.includes("/api/relationships/") &&
          url.endsWith("/lifecycle")
        ) {
          state.armed = false;
          const originalJson = response.json.bind(response);
          response.json = async () => {
            const body = await originalJson();
            state.captured = body;
            await new Promise<void>((resolve) => {
              state.waiting = true;
              state.release = resolve;
            });
            state.resumed = true;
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
      page.getByRole("button", { name: "Propose resuming" }),
    ).toBeVisible();
    await page.evaluate(() => {
      (
        window as unknown as { lifecyclePollGate: { armed: boolean } }
      ).lifecyclePollGate.armed = true;
    });
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            (window as unknown as { lifecyclePollGate: { waiting: boolean } })
              .lifecyclePollGate.waiting,
        ),
      )
      .toBe(true);
    const captured = await page.evaluate(
      () =>
        (
          window as unknown as {
            lifecyclePollGate: {
              captured: { data: { version: number; resumeProposal: unknown } };
            };
          }
        ).lifecyclePollGate.captured,
    );
    expect(captured.data.resumeProposal).toBeNull();
    const commandResponse = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response.url().endsWith("/resume-proposals"),
    );
    await page.getByRole("button", { name: "Propose resuming" }).click();
    const command = await commandResponse;
    expect(command.status()).toBe(200);
    const result = await command.json();
    expect(result.data.resumeProposal).not.toBeNull();
    console.log(
      JSON.stringify({
        capturedVersion: captured.data.version,
        commandVersion: result.data.version,
        oldProposal: captured.data.resumeProposal,
        commandProposalId: result.data.resumeProposal.id,
      }),
    );
    await expect(
      page.getByText("Proposal to resume shared activity"),
    ).toBeVisible();
    await page.evaluate(() => {
      const gate = (
        window as unknown as {
          lifecyclePollGate: { blockFuture: boolean; release: () => void };
        }
      ).lifecyclePollGate;
      gate.blockFuture = true;
      gate.release();
    });
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            (window as unknown as { lifecyclePollGate: { resumed: boolean } })
              .lifecyclePollGate.resumed,
        ),
      )
      .toBe(true);
    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
    await expect(
      page.getByText("Proposal to resume shared activity"),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Propose resuming" }),
    ).toHaveCount(0);
  } finally {
    await Promise.all([maya.close(), daniel.close()]);
  }
});
