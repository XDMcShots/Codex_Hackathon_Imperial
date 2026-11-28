import { expect } from "@playwright/test";
import { test } from "./support/isolated-fictional-app";
import type { RoomReadModel } from "@/shared/contracts/room";
import {
  createActiveRoom,
  enableMention,
  startSession,
} from "./support/active-room";
import { openDetailsPath } from "./support/details-card";

test("[ACTIVE-074/082] a real late charter 401 neutralizes a prior unlink view and sidebar", async ({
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
  const identity = `charter_late_unlink_${Date.now()}`;
  const maya = await browser.newContext({ baseURL });
  const daniel = await browser.newContext({ baseURL });
  const page = await maya.newPage();
  let releaseUnlink = () => {};
  let releaseDenial = () => {};
  let holdBackground = false;
  let releaseBackground = () => {};
  const backgroundGate = new Promise<void>((resolve) => {
    releaseBackground = resolve;
  });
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
    const mayaId = (await (await maya.request.get("/api/me")).json()).data
      .id as string;
    const danielId = (await (await daniel.request.get("/api/me")).json()).data
      .id as string;
    const thread = await maya.request.post("/api/private/threads", {
      headers: { "Idempotency-Key": `${identity}_thread` },
    });
    expect(thread.status()).toBe(200);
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
    const draft = "FICTIONAL_LATE_CHARTER_UNLINK_DRAFT";
    const storageKey = `emorapy:room-draft:v1:${mayaId}:${roomId}`;
    await page.getByLabel("Message the room").fill(draft);
    const storedDraft = () =>
      page.evaluate(
        (key) => JSON.parse(sessionStorage.getItem(key) ?? "null")?.text,
        storageKey,
      );
    await expect.poll(storedDraft).toBe(draft);
    const metadata = page
      .getByRole("navigation", { name: "Conversation history" })
      .locator("[data-thread-id]")
      .first();
    await expect(metadata).toBeVisible();
    await openDetailsPath(
      page,
      "Context & AI settings",
      "Emorapy in this Room",
    );
    await page
      .getByRole("region", { name: "What Emorapy can do here" })
      .getByLabel("Setting")
      .selectOption("listen");
    // Unlink mounts an independent lifecycle read. Keep its real denial
    // pending so only the target late command 401 can invalidate this view.
    await page.route(
      `**/api/relationships/${room.relationshipId}/lifecycle`,
      async (route) => {
        if (holdBackground && route.request().method() === "GET")
          await backgroundGate;
        await route.continue().catch(() => undefined);
      },
    );
    let unlinkSaved = false;
    const unlinkGate = new Promise<void>((resolve) => {
      releaseUnlink = resolve;
    });
    await page.route(
      `**/api/relationships/${room.relationshipId}/unlink`,
      async (route) => {
        const result = await route.fetch();
        expect(result.status()).toBe(200);
        unlinkSaved = true;
        await unlinkGate;
        await route.fulfill({ response: result });
      },
    );
    await openDetailsPath(
      page,
      "Room settings",
      "Relationship controls",
      "Connection",
    );
    await page.getByRole("button", { name: "End relationship link" }).click();
    await page.getByRole("button", { name: "Confirm end link" }).click();
    await expect.poll(() => unlinkSaved).toBe(true);
    holdBackground = true;
    const switched = await maya.request.post("/api/demo/session", {
      data: { fictionalPrincipalKey: "daniel" },
    });
    expect(switched.status()).toBe(200);
    expect((await (await maya.request.get("/api/me")).json()).data.id).toBe(
      danielId,
    );
    let status = 0;
    let code = "";
    let charterPosts = 0;
    const denialGate = new Promise<void>((resolve) => {
      releaseDenial = resolve;
    });
    await page.route(`**/api/rooms/${roomId}/charters`, async (route) => {
      charterPosts++;
      expect(route.request().headers()["x-emorapy-expected-principal"]).toBe(
        mayaId,
      );
      const result = await route.fetch();
      status = result.status();
      code = (await result.json()).error.code;
      await denialGate;
      await route.fulfill({ response: result });
    });
    await openDetailsPath(
      page,
      "Context & AI settings",
      "Emorapy in this Room",
    );
    await page
      .getByRole("region", { name: "What Emorapy can do here" })
      .getByRole("button", { name: "Propose this change" })
      .click();
    await expect.poll(() => status).toBe(401);
    expect(code).toBe("unauthenticated");
    releaseUnlink();
    // Deliberately observe the unlink view before the real denial arrives.
    await expect(page.getByLabel("Preserved unsent draft")).toBeVisible();
    await expect(page.getByLabel("Preserved unsent draft")).toHaveValue(draft);
    await expect(metadata).toBeVisible();
    const delivered = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname === `/api/rooms/${roomId}/charters` &&
        response.status() === 401,
    );
    releaseDenial();
    expect((await delivered).status()).toBe(401);
    await expect
      .soft(
        page.getByRole("heading", { name: "Reload this room to continue." }),
      )
      .toBeVisible({ timeout: 2_000 });
    await expect.soft(page.getByLabel("Preserved unsent draft")).toHaveCount(0);
    await expect.soft(metadata).toBeHidden({ timeout: 2_000 });
    await expect.poll(storedDraft).toBe(draft);
    expect(charterPosts).toBe(1);
  } finally {
    releaseUnlink();
    releaseDenial();
    releaseBackground();
    await Promise.all([maya.close(), daniel.close()]);
  }
});
