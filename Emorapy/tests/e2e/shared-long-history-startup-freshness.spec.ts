import { expect, test } from "@playwright/test";

import type { RoomReadModel } from "@/shared/contracts/room";

import { createActiveRoom, startSession } from "./support/active-room";
import { openDetailsPath } from "./support/details-card";

test("[ACTIVE-079] Long History waits for the initial authenticated presentation", async ({
  baseURL,
  browser,
}) => {
  test.setTimeout(120_000);
  if (
    !baseURL ||
    process.env.APP_ENV !== "test" ||
    process.env.MODEL_PROVIDER !== "fake"
  ) {
    throw new Error("An isolated local fake test profile is required.");
  }
  const maya = await browser.newContext({ baseURL });
  const daniel = await browser.newContext({ baseURL });
  const page = await maya.newPage();
  let releaseFreshness = () => {};
  const freshnessGate = new Promise<void>((resolve) => {
    releaseFreshness = resolve;
  });
  try {
    await Promise.all([
      startSession(page, "Maya"),
      startSession(await daniel.newPage(), "Daniel"),
    ]);
    const { caseId } = await createActiveRoom(
      maya,
      daniel,
      `history_startup_gate_${Date.now()}`,
    );
    const actorId = (await (await maya.request.get("/api/me")).json()).data
      .id as string;
    const roomResponse = await maya.request.get(`/api/cases/${caseId}/room`);
    expect(roomResponse.status()).toBe(200);
    const room = (await roomResponse.json()).data as RoomReadModel;
    const path = `/api/rooms/${room.roomId}/long-history-charters`;
    await page.addInitScript(() => {
      const state = window as unknown as { startupContextStates: string[] };
      state.startupContextStates = [];
      const observeContext = () => {
        const record = () => {
          const context = document.getElementById(
            "mobile-room-support-context-panel",
          );
          if (!context) return;
          const hidden =
            context.getAttribute("aria-hidden") === "true" ? "true" : "false";
          if (state.startupContextStates.at(-1) !== hidden)
            state.startupContextStates.push(hidden);
        };
        record();
        new MutationObserver(record).observe(document.documentElement, {
          attributes: true,
          attributeFilter: ["aria-hidden"],
          childList: true,
          subtree: true,
        });
      };
      if (document.documentElement) observeContext();
      else
        document.addEventListener("DOMContentLoaded", observeContext, {
          once: true,
        });
      class OpenEventSource extends EventTarget {
        static OPEN = 1;
        readyState = 0;
        onopen: ((event: Event) => void) | null = null;
        onerror = null;
        constructor() {
          super();
          window.setTimeout(() => {
            if (this.readyState !== 0) return;
            this.readyState = OpenEventSource.OPEN;
            (
              window as unknown as { startupStreamOpened: boolean }
            ).startupStreamOpened = true;
            this.onopen?.(new Event("open"));
          }, 0);
        }
        close() {
          this.readyState = 2;
        }
      }
      Object.defineProperty(window, "EventSource", { value: OpenEventSource });
    });
    let freshnessHeld = false;
    let historyGets = 0;
    let historyActor: string | undefined;
    let writes = 0;
    await page.route("**/api/me", async (route) => {
      if (route.request().headers()["x-emorapy-page-freshness"] !== "1") {
        return route.continue();
      }
      const response = await route.fetch();
      expect(response.status()).toBe(200);
      expect((await response.json()).data.id).toBe(actorId);
      freshnessHeld = true;
      await freshnessGate;
      await route.fulfill({ response }).catch(() => undefined);
    });
    page.on("request", (request) => {
      const pathname = new URL(request.url()).pathname;
      if (request.method() === "GET" && pathname === path) {
        historyGets++;
        historyActor = request.headers()["x-emorapy-expected-principal"];
      }
      if (
        request.method() === "POST" &&
        (pathname.startsWith(`/api/rooms/${room.roomId}/`) ||
          pathname.startsWith(`/api/cases/${caseId}/`))
      )
        writes++;
    });
    await page.goto(`/rooms/${room.roomId}`);
    await expect.poll(() => freshnessHeld).toBe(true);
    await expect
      .poll(() =>
        page.evaluate(() =>
          Boolean(
            (window as unknown as { startupStreamOpened?: boolean })
              .startupStreamOpened,
          ),
        ),
      )
      .toBe(true);
    await expect(
      page.getByLabel("Shared long-history authority"),
    ).toBeAttached();
    await expect
      .poll(() =>
        page.evaluate(() => {
          const states = (
            window as unknown as { startupContextStates: string[] }
          ).startupContextStates;
          const hiddenIndex = states.indexOf("true");
          return hiddenIndex >= 0 && states.lastIndexOf("false") > hiddenIndex;
        }),
      )
      .toBe(true);
    expect(
      await page.evaluate(() => getComputedStyle(document.body).visibility),
    ).toBe("hidden");
    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
    expect(historyGets).toBe(0);
    releaseFreshness();
    await expect(page.locator("html")).not.toHaveAttribute(
      "data-authenticated-page-stale",
      "true",
    );
    await openDetailsPath(page, "Context & AI settings", "Shared long history");
    const panel = page.getByLabel("Shared long-history authority");
    await expect(
      panel.getByRole("button", { name: "Propose future shared history" }),
    ).toBeVisible();
    await expect(panel.getByRole("link", { name: "Reload Room" })).toHaveCount(
      0,
    );
    expect(historyGets).toBe(1);
    expect(historyActor).toBe(actorId);
    expect(writes).toBe(0);
  } finally {
    releaseFreshness();
    await Promise.all([maya.close(), daniel.close()]);
  }
});

test("[ACTIVE-079] an initial Long History read failure offers explicit reload", async ({
  baseURL,
  browser,
}) => {
  test.setTimeout(120_000);
  if (
    !baseURL ||
    process.env.APP_ENV !== "test" ||
    process.env.MODEL_PROVIDER !== "fake"
  ) {
    throw new Error("An isolated local fake test profile is required.");
  }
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
      `history_initial_failure_${Date.now()}`,
    );
    const roomResponse = await maya.request.get(`/api/cases/${caseId}/room`);
    expect(roomResponse.status()).toBe(200);
    const room = (await roomResponse.json()).data as RoomReadModel;
    const path = `/api/rooms/${room.roomId}/long-history-charters`;
    const actorId = (await (await maya.request.get("/api/me")).json()).data
      .id as string;
    await page.addInitScript(() => {
      class OpenEventSource extends EventTarget {
        static OPEN = 1;
        readyState = 0;
        onopen: ((event: Event) => void) | null = null;
        onerror = null;
        constructor() {
          super();
          window.setTimeout(() => {
            if (this.readyState !== 0) return;
            this.readyState = OpenEventSource.OPEN;
            this.onopen?.(new Event("open"));
          }, 0);
        }
        close() {
          this.readyState = 2;
        }
      }
      Object.defineProperty(window, "EventSource", { value: OpenEventSource });
    });
    let historyGets = 0;
    let historyActor: string | undefined;
    let writes = 0;
    page.on("request", (request) => {
      const pathname = new URL(request.url()).pathname;
      if (
        request.method() === "POST" &&
        (pathname.startsWith(`/api/rooms/${room.roomId}/`) ||
          pathname.startsWith(`/api/cases/${caseId}/`))
      )
        writes++;
    });
    await page.route(`**${path}`, async (route) => {
      if (route.request().method() !== "GET") return route.continue();
      historyGets++;
      historyActor = route.request().headers()["x-emorapy-expected-principal"];
      await route.fulfill({
        status: 503,
        json: { error: { code: "retryable_failure" } },
      });
    });
    await page.goto(`/rooms/${room.roomId}`);
    await openDetailsPath(page, "Context & AI settings", "Shared long history");
    const panel = page.getByLabel("Shared long-history authority");
    await expect(
      panel.getByText(
        /reload this room to check the current long-history authority/i,
      ),
    ).toBeVisible();
    await expect(
      panel.getByRole("link", { name: "Reload Room" }),
    ).toHaveAttribute("href", `/rooms/${room.roomId}`);
    await expect(
      panel.getByRole("button", { name: "Propose future shared history" }),
    ).toHaveCount(0);
    expect(historyGets).toBe(1);
    expect(historyActor).toBe(actorId);
    expect(writes).toBe(0);
    await expect(page.getByLabel("Message the room")).toBeVisible();
  } finally {
    await Promise.all([maya.close(), daniel.close()]);
  }
});
