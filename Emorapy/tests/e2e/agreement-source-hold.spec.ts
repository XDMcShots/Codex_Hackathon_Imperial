import { expect, test } from "@playwright/test";
import type { RoomReadModel } from "@/shared/contracts/room";
import {
  createActiveRoom,
  enableMention,
  startSession,
} from "./support/active-room";
import { openDetailsPath } from "./support/details-card";

test("[ACTIVE-081] source readback masks Agreement and warns that tool drafts may be lost", async ({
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
  const identity = `agreement_source_hold_${Date.now()}`;
  const maya = await browser.newContext({
    baseURL,
    viewport: { width: 390, height: 844 },
  });
  const daniel = await browser.newContext({ baseURL });
  const page = await maya.newPage();
  try {
    await Promise.all([
      startSession(page, "Maya"),
      startSession(await daniel.newPage(), "Daniel"),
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
    const humanDraft = "FICTIONAL_HUMAN_DRAFT_AGREEMENT_SOURCE_HOLD";
    await page.getByLabel("Message the room").fill(humanDraft);
    await openDetailsPath(page, "Agreement", "Working accord");
    await page.getByRole("button", { name: "Write exact proposal" }).click();
    await page
      .getByLabel("Exact agreement wording")
      .fill("FICTIONAL_UNSAVED_AGREEMENT_DRAFT");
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
    expect(current.availableActions).not.toContain("propose_agreement");
    let agreementPosts = 0;
    page.on("request", (request) => {
      if (
        request.method() === "POST" &&
        new URL(request.url()).pathname.includes(
          `/api/cases/${caseId}/agreements`,
        )
      )
        agreementPosts++;
    });
    const agreement = await openDetailsPath(page, "Agreement");
    const reload = agreement.getByRole("link", {
      name: "Reload Room",
      exact: true,
    });
    await expect.soft(reload).toBeVisible({ timeout: 2_000 });
    await expect
      .soft(reload)
      .toHaveAttribute("href", `/rooms/${roomId}`, { timeout: 2_000 });
    await expect
      .soft(agreement.getByText(/unsaved tool drafts may be lost/i))
      .toBeVisible({ timeout: 2_000 });
    await expect
      .soft(agreement.getByRole("button", { name: "Write exact proposal" }))
      .toHaveCount(0);
    await expect
      .soft(agreement.getByLabel("Exact agreement wording"))
      .toHaveCount(0);
    expect(agreementPosts).toBe(0);
    await expect(page.getByLabel("Message the room")).toHaveValue(humanDraft);
    await expect(page.getByLabel("Message the room")).toBeEnabled();
  } finally {
    await Promise.all([maya.close(), daniel.close()]);
  }
});
