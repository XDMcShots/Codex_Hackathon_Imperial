import { expect } from "@playwright/test";
import { test } from "./support/isolated-fictional-app";
import type { RoomReadModel } from "@/shared/contracts/room";
import {
  createActiveRoom,
  enableMention,
  startSession,
} from "./support/active-room";
import { openDetailsPath } from "./support/details-card";

test("[ACTIVE-076/082] late real Design command 401 supersedes an unlink view", async ({
  baseURL,
  browser,
}) => {
  test.setTimeout(90_000);
  if (
    !baseURL ||
    process.env.APP_ENV !== "test" ||
    process.env.MODEL_PROVIDER !== "fake" ||
    process.env.REPAIR_PLAN_CO_DESIGN_V1 !== "contextual"
  )
    throw new Error("isolated contextual fake required");
  const identity = `plan_late_unlink_${Date.now()}`;
  const maya = await browser.newContext({ baseURL });
  const daniel = await browser.newContext({ baseURL });
  const observer = await browser.newContext({ baseURL });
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
      startSession(await observer.newPage(), "Maya"),
    ]);
    const { caseId } = await createActiveRoom(maya, daniel, identity, {
      neutralTopic: "A communication difficulty",
    });
    const roomId = await enableMention(maya, daniel, caseId, identity);
    const current = (
      await (await maya.request.get(`/api/rooms/${roomId}`)).json()
    ).data as RoomReadModel;
    const frame = await maya.request.post(`/api/cases/${caseId}/frames/runs`, {
      headers: { "Idempotency-Key": `${identity}_frame` },
      data: {
        expectedRoomVersion: current.roomVersion,
        expectedCharterVersion: current.charter.version,
      },
    });
    expect(frame.status()).toBe(200);
    const framed = (
      await (await maya.request.get(`/api/rooms/${roomId}`)).json()
    ).data as RoomReadModel;
    if (!framed.sharedFrame) throw new Error("Expected shared frame.");
    const skip = await maya.request.post(
      `/api/cases/${caseId}/agreements/actions`,
      {
        headers: { "Idempotency-Key": `${identity}_skip` },
        data: {
          action: "skip",
          expectedRoomVersion: framed.roomVersion,
          expectedLatestAgreementVersion: framed.agreement?.latestVersion ?? 0,
          sourceFrameId: framed.sharedFrame.id,
          sourceFrameVersion: framed.sharedFrame.version,
          sourceManifestHash: framed.sharedFrame.manifestHash,
        },
      },
    );
    expect(skip.status()).toBe(200);
    const actor = (await (await maya.request.get("/api/me")).json()).data
      .id as string;
    const other = (await (await daniel.request.get("/api/me")).json()).data
      .id as string;
    expect(
      (
        await maya.request.post("/api/private/threads", {
          headers: { "Idempotency-Key": `${identity}_thread` },
        })
      ).status(),
    ).toBe(200);
    const beforeResponse = await observer.request.get(
      `/api/cases/${caseId}/repair-plan-design`,
    );
    expect(beforeResponse.status()).toBe(200);
    const before = (await beforeResponse.json()).data;
    expect(before.currentSession).toBeNull();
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
    const composer = page.getByLabel("Message the room");
    const draft = "FICTIONAL_PLAN_SUPPORT_SIDEBAR_DRAFT";
    await composer.fill(draft);
    const storageKey = `emorapy:room-draft:v1:${actor}:${roomId}`;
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
    const plan = await openDetailsPath(page, "Repair Plan");
    const start = plan.getByRole("button", {
      name: "Review the shared options privately",
    });
    await expect(start).toBeEnabled();
    const currentRoomResponse = await observer.request.get(
      `/api/rooms/${roomId}`,
    );
    expect(currentRoomResponse.status()).toBe(200);
    const currentRoom = (await currentRoomResponse.json())
      .data as RoomReadModel;
    // Unlink mounts an independent lifecycle read. Keep its real denial
    // pending so only the target late command 401 can invalidate this view.
    await page.route(
      `**/api/relationships/${currentRoom.relationshipId}/lifecycle`,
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
      `**/api/relationships/${currentRoom.relationshipId}/unlink`,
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
    expect(
      (
        await maya.request.post("/api/demo/session", {
          data: { fictionalPrincipalKey: "daniel" },
        })
      ).status(),
    ).toBe(200);
    expect((await (await maya.request.get("/api/me")).json()).data.id).toBe(
      other,
    );
    let deniedStatus = 0;
    let deniedCode = "";
    let startPosts = 0;
    const denialGate = new Promise<void>((resolve) => {
      releaseDenial = resolve;
    });
    await page.route(
      `**/api/cases/${caseId}/repair-plan-design-sessions`,
      async (route) => {
        startPosts++;
        expect(route.request().headers()["x-emorapy-expected-principal"]).toBe(
          actor,
        );
        const response = await route.fetch();
        deniedCode = (await response.json()).error.code;
        deniedStatus = response.status();
        await denialGate;
        await route.fulfill({ response });
      },
    );
    await openDetailsPath(page, "Repair Plan");
    await start.click();
    await expect.poll(() => deniedStatus).toBe(401);
    expect(deniedCode).toBe("unauthenticated");
    releaseUnlink();
    // Observe the earlier unlink view before delivery of the real 401.
    await expect(page.getByLabel("Preserved unsent draft")).toBeVisible();
    await expect(page.getByLabel("Preserved unsent draft")).toHaveValue(draft);
    await expect(metadata).toBeVisible();
    const delivered = page.waitForResponse(
      (candidate) =>
        candidate.request().method() === "POST" &&
        new URL(candidate.url()).pathname ===
          `/api/cases/${caseId}/repair-plan-design-sessions` &&
        candidate.status() === 401,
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
    expect(startPosts).toBe(1);
  } finally {
    releaseUnlink();
    releaseDenial();
    releaseBackground();
    await Promise.all([maya.close(), daniel.close(), observer.close()]);
  }
});
