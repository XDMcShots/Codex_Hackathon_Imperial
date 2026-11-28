import { expect, test } from "@playwright/test";

import type { RoomReadModel } from "@/shared/contracts/room";
import type { SharedLongHistoryCharterReadModel } from "@/shared/contracts/shared-long-history";

import { createActiveRoom, startSession } from "./support/active-room";
import { openDetailsPath } from "./support/details-card";

test("[ACTIVE-079] a Long History read held across page freshness cannot restore old controls", async ({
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
  let releaseHistory = () => {};
  let releaseFreshness = () => {};
  const historyGate = new Promise<void>((resolve) => {
    releaseHistory = resolve;
  });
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
      `history_stale_get_${Date.now()}`,
    );
    const actorId = (await (await maya.request.get("/api/me")).json()).data
      .id as string;
    const roomResponse = await maya.request.get(`/api/cases/${caseId}/room`);
    expect(roomResponse.status()).toBe(200);
    const room = (await roomResponse.json()).data as RoomReadModel;
    const path = `/api/rooms/${room.roomId}/long-history-charters`;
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
    let historyHeld = false;
    let freshnessHeld = false;
    let expectedPrincipal: string | undefined;
    let historyGets = 0;
    let writes = 0;
    page.on("request", (request) => {
      const pathname = new URL(request.url()).pathname;
      if (
        request.method() === "POST" &&
        (pathname.startsWith(path) ||
          pathname.startsWith(`/api/cases/${caseId}/interventions`))
      )
        writes++;
    });
    await page.route(`**${path}`, async (route) => {
      if (route.request().method() !== "GET") return route.continue();
      historyGets++;
      const response = await route.fetch();
      expect(response.status()).toBe(200);
      const data = (await response.json())
        .data as SharedLongHistoryCharterReadModel;
      expect(data.roomId).toBe(room.roomId);
      expect(data.currentCharter).toBeNull();
      expect(data.availableActions).toContain("propose");
      expectedPrincipal = route.request().headers()[
        "x-emorapy-expected-principal"
      ];
      historyHeld = true;
      await historyGate;
      await route.fulfill({ response }).catch(() => undefined);
    });
    await page.goto(`/rooms/${room.roomId}`);
    await expect.poll(() => historyHeld).toBe(true);
    await page.route("**/api/me", async (route) => {
      if (route.request().headers()["x-emorapy-page-freshness"] !== "1")
        return route.continue();
      const response = await route.fetch();
      expect(response.status()).toBe(200);
      expect((await response.json()).data.id).toBe(actorId);
      freshnessHeld = true;
      await freshnessGate;
      await route.fulfill({ response }).catch(() => undefined);
    });
    await page.evaluate(() => {
      Object.defineProperty(document, "hasFocus", {
        configurable: true,
        value: () => true,
      });
      window.dispatchEvent(new Event("pagehide"));
      window.dispatchEvent(new Event("pageshow"));
    });
    await expect.poll(() => freshnessHeld).toBe(true);
    await expect(page.locator("html")).toHaveAttribute(
      "data-authenticated-page-stale",
      "true",
    );
    const delivered = page.waitForResponse(
      (response) =>
        response.request().method() === "GET" &&
        new URL(response.url()).pathname === path,
    );
    releaseHistory();
    expect((await delivered).status()).toBe(200);
    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
    releaseFreshness();
    await expect(page.locator("html")).not.toHaveAttribute(
      "data-authenticated-page-stale",
      "true",
    );
    await openDetailsPath(page, "Context & AI settings", "Shared long history");
    const panel = page.getByLabel("Shared long-history authority");
    await expect(
      panel.getByRole("button", { name: "Propose future shared history" }),
    ).toHaveCount(0);
    await expect(
      panel.getByText(
        /reload this room to check the current long-history authority/i,
      ),
    ).toBeVisible();
    await expect(
      panel.getByText(/unsaved tool drafts may be lost/i),
    ).toBeVisible();
    await expect(
      panel.getByRole("link", { name: "Reload Room" }),
    ).toHaveAttribute("href", `/rooms/${room.roomId}`);
    expect(historyGets).toBe(1);
    expect(expectedPrincipal).toBe(actorId);
    expect(writes).toBe(0);
    await expect(page.getByLabel("Message the room")).toBeVisible();
  } finally {
    releaseHistory();
    releaseFreshness();
    await Promise.all([maya.close(), daniel.close()]);
  }
});
