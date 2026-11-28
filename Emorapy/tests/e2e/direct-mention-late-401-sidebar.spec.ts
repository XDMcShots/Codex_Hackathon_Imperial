import { expect } from "@playwright/test";
import { test } from "./support/isolated-fictional-app";
import type { RoomReadModel } from "@/shared/contracts/room";
import {
  createActiveRoom,
  enableMention,
  startSession,
} from "./support/active-room";
import { openDetailsPath } from "./support/details-card";

test("[ACTIVE-082] late Direct Mention 401 supersedes unlink and hides sidebar", async ({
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
  const identity = `mention_late_unlink_${Date.now()}`;
  const maya = await browser.newContext({ baseURL });
  const daniel = await browser.newContext({ baseURL });
  const page = await maya.newPage();
  let releaseMessage = () => {};
  let releaseUnlink = () => {};
  let releaseDenial = () => {};
  let releaseBackground = () => {};
  let holdBackground = false;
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
    const room = (await (await maya.request.get(`/api/rooms/${roomId}`)).json())
      .data as RoomReadModel;
    // The unlink view mounts its own lifecycle read. Keep that independent
    // denial pending so this test measures the late Direct Mention 401 alone.
    await page.route(
      `**/api/relationships/${room.relationshipId}/lifecycle`,
      async (route) => {
        if (holdBackground && route.request().method() === "GET")
          await backgroundGate;
        await route.continue().catch(() => undefined);
      },
    );
    const mayaId = (await (await maya.request.get("/api/me")).json()).data
      .id as string;
    const danielId = (await (await daniel.request.get("/api/me")).json()).data
      .id as string;
    expect(
      (
        await maya.request.post("/api/private/threads", {
          headers: { "Idempotency-Key": `${identity}_thread` },
        })
      ).status(),
    ).toBe(200);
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
    await expect(composer).toBeEnabled();
    const metadata = page
      .getByRole("navigation", { name: "Conversation history" })
      .locator("[data-thread-id]")
      .first();
    await expect(metadata).toBeVisible();
    await page.getByRole("button", { name: "@ Emorapy" }).click();
    await composer.fill("@Emorapy please reflect on a fictional situation.");
    const messageGate = new Promise<void>((resolve) => {
      releaseMessage = resolve;
    });
    let savedStatus = 0;
    await page.route(
      `**/api/rooms/${roomId}/messages`,
      async (route) => {
        const response = await route.fetch();
        savedStatus = response.status();
        await messageGate;
        await route.fulfill({ response });
      },
      { times: 1 },
    );
    await page.getByRole("button", { name: "Send message" }).click();
    await expect.poll(() => savedStatus).toBe(200);
    const draft = "FICTIONAL_LATE_MENTION_UNSENT_DRAFT";
    await composer.fill(draft);
    const storageKey = `emorapy:room-draft:v1:${mayaId}:${roomId}`;
    const storedDraft = () =>
      page.evaluate(
        (key) => JSON.parse(sessionStorage.getItem(key) ?? "null")?.text,
        storageKey,
      );
    await expect.poll(storedDraft).toBe(draft);
    const unlinkGate = new Promise<void>((resolve) => {
      releaseUnlink = resolve;
    });
    let unlinkStatus = 0;
    await page.route(
      `**/api/relationships/${room.relationshipId}/unlink`,
      async (route) => {
        const response = await route.fetch();
        unlinkStatus = response.status();
        await unlinkGate;
        await route.fulfill({ response });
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
    await expect.poll(() => unlinkStatus).toBe(200);
    holdBackground = true;
    expect(
      (
        await maya.request.post("/api/demo/session", {
          data: { fictionalPrincipalKey: "daniel" },
        })
      ).status(),
    ).toBe(200);
    expect((await (await maya.request.get("/api/me")).json()).data.id).toBe(
      danielId,
    );
    const denialGate = new Promise<void>((resolve) => {
      releaseDenial = resolve;
    });
    let aiStatus = 0;
    let aiPosts = 0;
    await page.route(
      `**/api/cases/${caseId}/interventions`,
      async (route) => {
        aiPosts++;
        expect(route.request().headers()["x-emorapy-expected-principal"]).toBe(
          mayaId,
        );
        const response = await route.fetch();
        aiStatus = response.status();
        await denialGate;
        await route.fulfill({ response });
      },
      { times: 1 },
    );
    releaseMessage();
    await expect.poll(() => aiStatus).toBe(401);
    releaseUnlink();
    await expect(page.getByLabel("Preserved unsent draft")).toBeVisible();
    await expect(page.getByLabel("Preserved unsent draft")).toHaveValue(draft);
    await expect(metadata).toBeVisible();
    const delivered = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname ===
          `/api/cases/${caseId}/interventions` &&
        response.status() === 401,
    );
    releaseDenial();
    expect((await delivered).status()).toBe(401);
    await expect.poll(storedDraft).toBe(draft);
    console.log(
      JSON.stringify({
        savedStatus,
        unlinkStatus,
        aiStatus,
        aiPosts,
        sidebarVisible: await metadata.isVisible(),
        draftPreserved: (await storedDraft()) === draft,
      }),
    );
    await expect
      .soft(
        page.getByRole("heading", { name: "Reload this room to continue." }),
      )
      .toBeVisible({ timeout: 2000 });
    await expect.soft(metadata).toBeHidden({ timeout: 2000 });
    await expect.soft(page.getByLabel("Preserved unsent draft")).toHaveCount(0);
    expect(aiPosts).toBe(1);
  } finally {
    releaseMessage();
    releaseUnlink();
    releaseDenial();
    releaseBackground();
    await Promise.all([maya.close(), daniel.close()]);
  }
});
