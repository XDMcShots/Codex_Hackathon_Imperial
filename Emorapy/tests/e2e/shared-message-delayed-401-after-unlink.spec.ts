import { expect } from "@playwright/test";
import { test } from "./support/isolated-fictional-app";
import { Pool } from "pg";

import type { RoomReadModel } from "@/shared/contracts/room";
import { createActiveRoom, startSession } from "./support/active-room";
import { openDetailsPath } from "./support/details-card";

test("[ACTIVE-068] a delayed real message 401 supersedes a prior unlink view", async ({
  baseURL,
  browser,
  isolatedFixture,
}) => {
  test.setTimeout(120_000);
  if (
    !baseURL ||
    process.env.APP_ENV !== "test" ||
    process.env.MODEL_PROVIDER !== "fake" ||
    !process.env.DATABASE_URL ||
    !process.env.DEMO_FIXTURE_NAMESPACE
  ) {
    throw new Error("An isolated fictional test profile is required.");
  }
  const namespace = isolatedFixture.namespace;
  const identity = `message_late_401_unlink_${Date.now()}`;
  const maya = await browser.newContext({ baseURL });
  const daniel = await browser.newContext({ baseURL });
  const page = await maya.newPage();
  const other = await daniel.newPage();
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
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
      startSession(other, "Daniel"),
    ]);
    const { caseId } = await createActiveRoom(maya, daniel, identity);
    const response = await maya.request.get(`/api/cases/${caseId}/room`);
    expect(response.status()).toBe(200);
    const room = (await response.json()).data as RoomReadModel;
    // Keep unrelated lifecycle identity denial pending until the target response.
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
    expect(mayaId).not.toBe(danielId);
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
    await page.goto(`/rooms/${room.roomId}`);
    const draft = "FICTIONAL_MAYA_PRIVATE_DRAFT_LATE_401";
    const key = `emorapy:room-draft:v1:${mayaId}:${room.roomId}`;
    await page.getByLabel("Message the room").fill(draft);
    await expect
      .poll(() =>
        page.evaluate((storageKey) => {
          const value = sessionStorage.getItem(storageKey);
          return value ? JSON.parse(value).text : null;
        }, key),
      )
      .toBe(draft);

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
    let messagePosts = 0;
    let aiPosts = 0;
    let clientMessageId = "";
    let idempotencyKey = "";
    let denialStatus = 0;
    let denialCode = "";
    const denialGate = new Promise<void>((resolve) => {
      releaseDenial = resolve;
    });
    await page.route(`**/api/rooms/${room.roomId}/messages`, async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      messagePosts++;
      expect(route.request().headers()["x-emorapy-expected-principal"]).toBe(
        mayaId,
      );
      clientMessageId = route.request().postDataJSON().clientMessageId;
      idempotencyKey = route.request().headers()["idempotency-key"] ?? "";
      const result = await route.fetch();
      denialCode = (await result.json()).error.code;
      denialStatus = result.status();
      await denialGate;
      await route.fulfill({ response: result });
    });
    page.on("request", (request) => {
      if (
        request.method() === "POST" &&
        new URL(request.url()).pathname.startsWith(
          `/api/cases/${caseId}/interventions`,
        )
      )
        aiPosts++;
    });
    await page.getByRole("button", { name: "Send message" }).click();
    await expect.poll(() => denialStatus).toBe(401);
    expect(denialCode).toBe("unauthenticated");

    releaseUnlink();
    // The unlink view is deliberately observed before the held denial is
    // delivered. This test does not assert that period is identity-safe.
    await expect(page.getByLabel("Preserved unsent draft")).toBeVisible();
    await expect(page.getByLabel("Preserved unsent draft")).toHaveValue(draft);
    releaseDenial();
    await expect
      .soft(
        page.getByRole("heading", { name: "Reload this room to continue." }),
      )
      .toBeVisible();
    await expect.soft(page.getByLabel("Preserved unsent draft")).toHaveCount(0);
    await expect.soft(page.getByLabel("Message the room")).toHaveCount(0);
    await expect.soft(page.getByText(draft, { exact: false })).toHaveCount(0);
    expect(
      await page.evaluate((storageKey) => {
        const value = sessionStorage.getItem(storageKey);
        return value ? JSON.parse(value).text : null;
      }, key),
    ).toBe(draft);
    expect(messagePosts).toBe(1);
    expect(aiPosts).toBe(0);
    expect(clientMessageId).toBeTruthy();
    expect(idempotencyKey).toBeTruthy();
    expect(
      (
        await pool.query(
          "select id from room_messages where client_message_id = $1 and fixture_namespace = $2",
          [clientMessageId, namespace],
        )
      ).rowCount,
    ).toBe(0);
    expect(
      (
        await pool.query(
          "select id from operation_receipts where idempotency_key = $1 and fixture_namespace = $2",
          [idempotencyKey, namespace],
        )
      ).rowCount,
    ).toBe(0);
  } finally {
    releaseUnlink();
    releaseDenial();
    releaseBackground();
    await pool.end();
    await Promise.all([maya.close(), daniel.close()]);
  }
});
