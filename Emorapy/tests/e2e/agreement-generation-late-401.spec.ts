import { expect, test } from "@playwright/test";
import type { RoomReadModel } from "@/shared/contracts/room";
import {
  createActiveRoom,
  enableMention,
  startSession,
} from "./support/active-room";
import { openDetailsPath } from "./support/details-card";

test("[ACTIVE-081] real late generation 401 denies the Room after connection loss", async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(120_000);
  if (
    !baseURL ||
    process.env.APP_ENV !== "test" ||
    process.env.MODEL_PROVIDER !== "fake"
  )
    throw new Error("An isolated fictional fake environment is required.");
  const maya = await browser.newContext({ baseURL });
  const daniel = await browser.newContext({ baseURL });
  const page = await maya.newPage();
  let release = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  try {
    await Promise.all([
      startSession(page, "Maya"),
      startSession(await daniel.newPage(), "Daniel"),
    ]);
    const identity = `agreement_generation_late_401_${Date.now()}`;
    const { caseId } = await createActiveRoom(maya, daniel, identity);
    await enableMention(maya, daniel, caseId, identity);
    const initial = (
      await (await maya.request.get(`/api/cases/${caseId}/room`)).json()
    ).data as RoomReadModel;
    const generated = await maya.request.post(
      `/api/cases/${caseId}/frames/runs`,
      {
        headers: { "Idempotency-Key": `${identity}_frame` },
        data: {
          expectedRoomVersion: initial.roomVersion,
          expectedCharterVersion: initial.charter.version,
        },
      },
    );
    expect(generated.status()).toBe(200);
    const actor = (await (await maya.request.get("/api/me")).json()).data
      .id as string;
    const storageKey = `emorapy:room-draft:v1:${actor}:${initial.roomId}`;
    await page.addInitScript(() => {
      class OpenEventSource extends EventTarget {
        static OPEN = 1;
        readyState = 0;
        onopen: ((event: Event) => void) | null = null;
        onerror = null;
        constructor() {
          super();
          queueMicrotask(() => {
            if (this.readyState !== 2) {
              this.readyState = 1;
              this.onopen?.(new Event("open"));
            }
          });
        }
        close() {
          this.readyState = 2;
        }
      }
      Object.defineProperty(window, "EventSource", { value: OpenEventSource });
    });
    await page.goto(`/rooms/${initial.roomId}`);
    const draft = "FICTIONAL_HUMAN_DRAFT_GENERATION_401";
    await page.getByLabel("Message the room").fill(draft);
    await expect
      .poll(() =>
        page.evaluate((key) => {
          const value = sessionStorage.getItem(key);
          return value ? JSON.parse(value).text : null;
        }, storageKey),
      )
      .toBe(draft);
    await openDetailsPath(page, "Agreement", "Working accord");
    let status = 0;
    let code = "";
    let posts = 0;
    await page.route(
      `**/api/cases/${caseId}/agreements/drafts`,
      async (route) => {
        posts++;
        const response = await route.fetch();
        status = response.status();
        code = (await response.json()).error?.code ?? "";
        await gate;
        await route.fulfill({ response });
      },
    );
    await maya.clearCookies();
    await page.getByRole("button", { name: "Draft with Emorapy" }).click();
    await expect.poll(() => status).toBe(401);
    expect(posts).toBe(1);
    await page.evaluate(() => window.dispatchEvent(new Event("offline")));
    await expect(
      page.getByText(/offline\. your draft stays on this device/i),
    ).toBeVisible();
    release();
    console.log(
      JSON.stringify({
        generationResponseStatus: status,
        errorCode: code,
        posts,
      }),
    );
    await expect
      .soft(
        page.getByRole("heading", { name: "Reload this room to continue." }),
      )
      .toBeVisible({ timeout: 3_000 });
    await expect.soft(page.getByLabel("Message the room")).toHaveCount(0);
    await expect
      .poll(() =>
        page.evaluate((key) => {
          const value = sessionStorage.getItem(key);
          return value ? JSON.parse(value).text : null;
        }, storageKey),
      )
      .toBe(draft);
  } finally {
    release();
    await Promise.all([maya.close(), daniel.close()]);
  }
});
