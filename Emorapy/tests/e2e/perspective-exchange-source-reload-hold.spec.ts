import { expect, test } from "@playwright/test";
import type { RoomReadModel } from "@/shared/contracts/room";
import {
  createActiveRoom,
  enableMention,
  startSession,
} from "./support/active-room";
import { openDetailsPath } from "./support/details-card";

test("[ACTIVE-080] source readback requires an explicit Room reload for Perspective Exchange", async ({
  baseURL,
  browser,
}) => {
  test.setTimeout(90_000);
  if (
    !baseURL ||
    process.env.APP_ENV !== "test" ||
    process.env.MODEL_PROVIDER !== "fake"
  )
    throw new Error("isolated fake required");
  const identity = `exchange_source_noop_${Date.now()}`;
  const maya = await browser.newContext({
    baseURL,
    viewport: { width: 390, height: 844 },
  });
  const daniel = await browser.newContext({ baseURL });
  const page = await maya.newPage();
  const other = await daniel.newPage();
  try {
    await Promise.all([
      startSession(page, "Maya"),
      startSession(other, "Daniel"),
    ]);
    const { caseId } = await createActiveRoom(maya, daniel, identity);
    const roomId = await enableMention(maya, daniel, caseId, identity);
    const roomResponse = await maya.request.get(`/api/rooms/${roomId}`);
    expect(roomResponse.status()).toBe(200);
    const room = (await roomResponse.json()).data as RoomReadModel;
    const frame = await maya.request.post(`/api/cases/${caseId}/frames/runs`, {
      headers: { "Idempotency-Key": `${identity}_frame` },
      data: {
        expectedRoomVersion: room.roomVersion,
        expectedCharterVersion: room.charter.version,
      },
    });
    expect(frame.status()).toBe(200);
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
    await page.goto(`/rooms/${roomId}`);
    await expect(page.getByLabel("Message the room")).toBeEnabled();
    const draft = "FICTIONAL_HUMAN_DRAFT_NOOP_CONTROL";
    await page.getByLabel("Message the room").fill(draft);
    const sourceFrame = await openDetailsPath(page, "Shared summary");
    await sourceFrame
      .getByText("See where each point came from", { exact: true })
      .click();
    const source = sourceFrame
      .locator("article")
      .filter({ has: page.getByRole("button", { name: "Correct my source" }) })
      .first();
    await source.getByRole("button", { name: "Correct my source" }).click();
    await source
      .getByLabel("Exact corrected wording")
      .fill("Fictional revised shared source.");
    await source.getByLabel("Source label").selectOption("perspective");
    const correction = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname.endsWith("/corrections"),
    );
    await source.getByRole("button", { name: "Save exact correction" }).click();
    expect((await correction).status()).toBe(200);
    await expect(
      page.getByText("Correction saved.", { exact: false }),
    ).toBeVisible();
    await expect(
      page.getByRole("link", { name: "Reload Room tools" }),
    ).toBeVisible();
    const actual = await maya.request.get(`/api/rooms/${roomId}`);
    expect(actual.status()).toBe(200);
    const current = (await actual.json()).data as RoomReadModel;
    expect(current.availableActions).toContain("propose_perspective_exchange");
    let writes = 0;
    page.on("request", (request) => {
      if (
        request.method() === "POST" &&
        new URL(request.url()).pathname ===
          `/api/cases/${caseId}/modules/perspective-exchange`
      )
        writes++;
    });
    const exchange = await openDetailsPath(page, "Perspective Exchange");
    const reload = exchange.getByRole("link", {
      name: "Reload Room",
      exact: true,
    });
    await expect.soft(reload).toBeVisible({ timeout: 2_000 });
    await expect
      .soft(reload)
      .toHaveAttribute("href", `/rooms/${roomId}`, { timeout: 2_000 });
    await expect
      .soft(exchange.getByText(/unsaved tool drafts may be lost/i))
      .toBeVisible({ timeout: 2_000 });
    const propose = exchange.getByRole("button", { name: "Propose exchange" });
    await expect.soft
      .poll(
        async () => {
          return (await propose.count()) === 0 || !(await propose.isEnabled());
        },
        { timeout: 2_000 },
      )
      .toBe(true);
    expect(writes).toBe(0);
    await expect(page.getByLabel("Message the room")).toHaveValue(draft);
  } finally {
    await Promise.all([maya.close(), daniel.close()]);
  }
});
