import { expect } from "@playwright/test";
import { test } from "./support/isolated-fictional-app";
import type { RoomReadModel } from "@/shared/contracts/room";
import {
  createActiveRoom,
  enableMention,
  startSession,
} from "./support/active-room";
import { openDetailsPath } from "./support/details-card";

test("[ACTIVE-082] a real late source correction 401 invalidates the held workspace after committed unlink", async ({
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
  const identity = `source_late_unlink_${Date.now()}`;
  const maya = await browser.newContext({ baseURL });
  const daniel = await browser.newContext({ baseURL });
  const page = await maya.newPage();
  let releaseUnlink = () => {};
  let releaseDenial = () => {};
  try {
    await Promise.all([
      startSession(page, "Maya"),
      startSession(await daniel.newPage(), "Daniel"),
    ]);
    const { caseId } = await createActiveRoom(maya, daniel, identity);
    const roomId = await enableMention(maya, daniel, caseId, identity);
    const roomResponse = await maya.request.get(`/api/rooms/${roomId}`);
    expect(roomResponse.status()).toBe(200);
    let room = (await roomResponse.json()).data as RoomReadModel;
    expect(
      (
        await maya.request.post(`/api/cases/${caseId}/frames/runs`, {
          headers: { "Idempotency-Key": `${identity}_frame` },
          data: {
            expectedRoomVersion: room.roomVersion,
            expectedCharterVersion: room.charter.version,
          },
        })
      ).status(),
    ).toBe(200);
    room = (await (await maya.request.get(`/api/rooms/${roomId}`)).json())
      .data as RoomReadModel;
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
    const draft = "FICTIONAL_LATE_SOURCE_UNLINK_DRAFT";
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
    const frame = await openDetailsPath(page, "Shared summary");
    await frame
      .getByText("See where each point came from", { exact: true })
      .click();
    const ownerSource = room.sharedFrame?.sources.find(
      (source) => source.sourceUserId === mayaId,
    );
    if (!ownerSource) throw new Error("Expected fictional actor source.");
    const article = frame
      .locator("article")
      .filter({ hasText: ownerSource.text })
      .filter({ has: page.getByRole("button", { name: "Correct my source" }) });
    await article.getByRole("button", { name: "Correct my source" }).click();
    await article
      .getByLabel("Exact corrected wording")
      .fill("FICTIONAL_LATE_SOURCE_CORRECTION");
    await article.getByLabel("Source label").selectOption("perspective");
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
    const switched = await maya.request.post("/api/demo/session", {
      data: { fictionalPrincipalKey: "daniel" },
    });
    expect(switched.status()).toBe(200);
    expect((await (await maya.request.get("/api/me")).json()).data.id).toBe(
      danielId,
    );
    let status = 0;
    let code = "";
    let correctionPosts = 0;
    const denialGate = new Promise<void>((resolve) => {
      releaseDenial = resolve;
    });
    await page.route(
      `**/api/cases/${caseId}/shared-claims/*/corrections`,
      async (route) => {
        correctionPosts++;
        expect(route.request().headers()["x-emorapy-expected-principal"]).toBe(
          mayaId,
        );
        const result = await route.fetch();
        status = result.status();
        code = (await result.json()).error.code;
        await denialGate;
        await route.fulfill({ response: result });
      },
    );
    await openDetailsPath(page, "Shared summary");
    await article
      .getByRole("button", { name: "Save exact correction" })
      .click();
    await expect.poll(() => status).toBe(401);
    expect(code).toBe("unauthenticated");
    releaseUnlink();
    // The source hold unmounts the relationship controls before their late
    // response can replace this view. Its real commit is already verified.
    await expect(page.getByLabel("Message the room")).toBeVisible();
    await expect(page.getByLabel("Message the room")).toHaveValue(draft);
    await expect(
      page.locator('[data-source-reconciliation="submitting"]'),
    ).toBeVisible();
    await expect(metadata).toBeVisible();
    const delivered = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname ===
          `/api/cases/${caseId}/shared-claims/${ownerSource.claimId}/corrections` &&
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
    expect(correctionPosts).toBe(1);
  } finally {
    releaseUnlink();
    releaseDenial();
    await Promise.all([maya.close(), daniel.close()]);
  }
});
