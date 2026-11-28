import { expect, test } from "@playwright/test";
import type { RoomReadModel } from "@/shared/contracts/room";
import {
  createActiveRoom,
  enableMention,
  startSession,
} from "./support/active-room";
import { openDetailsPath } from "./support/details-card";

test("[ACTIVE-081] pending proposal does not silently discard later agreement text", async ({
  baseURL,
  browser,
}) => {
  test.setTimeout(60_000);
  if (
    !baseURL ||
    process.env.APP_ENV !== "test" ||
    process.env.MODEL_PROVIDER !== "fake"
  ) {
    throw new Error("An isolated fictional fake profile is required.");
  }
  const identity = `agreement_pending_edit_${Date.now()}`;
  const maya = await browser.newContext({ baseURL });
  const daniel = await browser.newContext({ baseURL });
  const page = await maya.newPage();
  let release = () => {};
  try {
    await Promise.all([
      startSession(page, "Maya"),
      startSession(await daniel.newPage(), "Daniel"),
    ]);
    const { caseId } = await createActiveRoom(maya, daniel, identity);
    const roomId = await enableMention(maya, daniel, caseId, identity);
    const initial = (
      await (await maya.request.get(`/api/rooms/${roomId}`)).json()
    ).data as RoomReadModel;
    const frame = await maya.request.post(`/api/cases/${caseId}/frames/runs`, {
      headers: { "Idempotency-Key": `${identity}_frame` },
      data: {
        expectedRoomVersion: initial.roomVersion,
        expectedCharterVersion: initial.charter.version,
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
    await openDetailsPath(page, "Agreement", "Make expectations explicit");
    await page.getByRole("button", { name: "Write exact proposal" }).click();
    const wording = page.getByLabel("Exact agreement wording");
    const original = "FICTIONAL_AGREEMENT_WORDING_A";
    const later = "FICTIONAL_UNSAVED_AGREEMENT_WORDING_B";
    await wording.fill(original);
    await page
      .getByLabel("Purpose", { exact: true })
      .fill("Fictional purpose.");
    await page.getByLabel("Responsibility detail").fill("Both people respond.");
    await page.getByLabel("Trigger").fill("Plans change.");
    await page.getByLabel("Expected action").fill("Send an update.");
    await page.getByLabel("Fallback").fill("Update later.");
    await page.getByLabel("Review condition").fill("Either asks to review.");
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let status = 0;
    let posts = 0;
    await page.route(`**/api/cases/${caseId}/agreements`, async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      posts += 1;
      const response = await route.fetch();
      status = response.status();
      await gate;
      await route.fulfill({ response });
    });
    await page.getByRole("button", { name: "Publish exact proposal" }).click();
    await expect.poll(() => status).toBe(200);
    const server = await maya.request.get(`/api/rooms/${roomId}`);
    expect(server.status()).toBe(200);
    const saved = (await server.json()).data as RoomReadModel;
    expect(saved.agreement?.pending?.exactText).toBe(original);
    const canEditPending = await wording.isEditable();
    if (canEditPending) await wording.fill(later);
    release();
    await expect(page.getByText(original, { exact: true })).toBeVisible();
    await expect(
      page.getByText(
        canEditPending
          ? "Your earlier proposal was shared. Your newer edits are not saved yet."
          : "Exact proposal shared. No acceptance was recorded for either person.",
      ),
    ).toBeVisible();
    if (canEditPending) {
      const retainedInInput = await page
        .locator("textarea, input")
        .evaluateAll(
          (elements, text) =>
            elements.some(
              (element) => (element as HTMLInputElement).value === text,
            ),
          later,
        );
      const retainedVisible = await page
        .getByText(later, { exact: true })
        .isVisible();
      console.log(
        JSON.stringify({
          status,
          posts,
          canEditPending,
          retainedInInput,
          retainedVisible,
        }),
      );
      expect(
        retainedInInput || retainedVisible,
        "Later agreement text must remain accessible if editing while publishing is allowed",
      ).toBe(true);
    }
    expect(posts).toBe(1);
  } finally {
    release();
    await Promise.all([maya.close(), daniel.close()]);
  }
});
