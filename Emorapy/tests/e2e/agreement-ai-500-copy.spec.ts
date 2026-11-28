import { expect, test } from "@playwright/test";
import type { RoomReadModel } from "@/shared/contracts/room";
import {
  createActiveRoom,
  enableMention,
  startSession,
} from "./support/active-room";
import { openDetailsPath } from "./support/details-card";

test("[ACTIVE-081] 500 after AI draft commit is described as unconfirmed", async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(45_000);
  if (
    !baseURL ||
    process.env.APP_ENV !== "test" ||
    process.env.MODEL_PROVIDER !== "fake"
  )
    throw new Error("isolated fake required");
  const identity = `agr_ai_500_copy_${Date.now()}`;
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
    const room = (await (await maya.request.get(`/api/rooms/${roomId}`)).json())
      .data as RoomReadModel;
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
    await openDetailsPath(page, "Agreement", "Make expectations explicit");
    await page.getByRole("button", { name: "Write exact proposal" }).click();
    const terms = "FICTIONAL_UNSENT_HUMAN_TERMS";
    await page.getByLabel("Exact agreement wording").fill(terms);
    let realStatus = 0;
    let draftPosts = 0;
    let recoveryGets = 0;
    let recover = false;
    let heldStatus = 0;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route(
      `**/api/cases/${caseId}/agreements/drafts`,
      async (route) => {
        draftPosts++;
        const response = await route.fetch();
        realStatus = response.status();
        expect(realStatus).toBe(200);
        await route.fulfill({
          status: 500,
          json: { error: { code: "internal_failure" } },
        });
      },
    );
    await page.route(`**/api/rooms/${roomId}`, async (route) => {
      if (!recover || route.request().method() !== "GET")
        return route.continue();
      recover = false;
      recoveryGets++;
      const response = await route.fetch();
      heldStatus = response.status();
      await gate;
      await route.fulfill({ response });
    });
    await page.getByRole("button", { name: "Draft with Emorapy" }).click();
    await expect.poll(() => realStatus).toBe(200);
    await expect(
      page.getByText(
        /AI drafting did not complete|draft.*(?:unconfirmed|not confirmed|could not be confirmed)/i,
      ),
    ).toBeVisible();
    const actual = await maya.request.get(`/api/rooms/${roomId}`);
    expect(actual.status()).toBe(200);
    const current = (await actual.json()).data as RoomReadModel;
    expect(current.agreement?.pending?.exactText).toBe(
      "If a plan changes, send a brief update when reasonably able.",
    );
    await expect
      .soft(
        page.getByText(
          /draft.*(?:unconfirmed|not confirmed|could not be confirmed)/i,
        ),
      )
      .toBeVisible({ timeout: 1500 });
    recover = true;
    await page.getByRole("button", { name: "Check saved agreement" }).click();
    await expect.poll(() => heldStatus).toBe(200);
    await page.getByRole("tab", { name: "Context" }).click();
    await page.getByRole("tab", { name: "Work together" }).click();
    release();
    await expect(
      page.getByText(
        "Current saved agreement state loaded. No AI generation was requested.",
      ),
    ).toBeVisible();
    await expect(page.getByLabel("Exact agreement wording")).toHaveValue(terms);
    await expect(
      page.getByText(/agreement state could not be confirmed/i),
    ).toHaveCount(0);
    expect(draftPosts).toBe(1);
    expect(recoveryGets).toBe(1);
    console.log(
      JSON.stringify({
        heldStatus,
        draftPosts,
        recoveryGets,
        termsPreserved: true,
      }),
    );
  } finally {
    release();
    await Promise.all([maya.close(), daniel.close()]);
  }
});
