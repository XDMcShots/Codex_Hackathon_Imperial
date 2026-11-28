import { expect, test } from "@playwright/test";
import { Pool } from "pg";

import type { RoomReadModel } from "@/shared/contracts/room";
import { createActiveRoom, startSession } from "./support/active-room";

test("[ACTIVE-068] first message identity denial preserves actor-scoped drafts behind revalidation", async ({
  baseURL,
  browser,
}) => {
  test.setTimeout(120_000);
  if (
    !baseURL ||
    !process.env.DATABASE_URL ||
    !process.env.DEMO_FIXTURE_NAMESPACE
  )
    throw new Error("An isolated fictional environment is required.");
  const namespace = process.env.DEMO_FIXTURE_NAMESPACE;
  const identity = `message_identity_draft_${Date.now()}`;
  const maya = await browser.newContext({
    baseURL,
    viewport: { width: 390, height: 844 },
  });
  const daniel = await browser.newContext({ baseURL });
  const page = await maya.newPage();
  const other = await daniel.newPage();
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  try {
    await Promise.all([
      startSession(page, "Maya"),
      startSession(other, "Daniel"),
    ]);
    const { caseId } = await createActiveRoom(maya, daniel, identity);
    const initialResponse = await maya.request.get(`/api/cases/${caseId}/room`);
    expect(initialResponse.status()).toBe(200);
    const initial = (await initialResponse.json()).data as RoomReadModel;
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
    await page.goto(`/rooms/${initial.roomId}`);
    const composer = page.getByLabel("Message the room");
    await expect(composer).toBeEnabled();
    const draft = "Fictional Maya unsent message before the identity change.";
    const mayaKey = `emorapy:room-draft:v1:${mayaId}:${initial.roomId}`;
    const danielKey = `emorapy:room-draft:v1:${danielId}:${initial.roomId}`;
    const unrelatedKey = "fictional-unrelated-local-value";
    await composer.fill(draft);
    await expect
      .poll(() =>
        page.evaluate((key) => {
          const value = sessionStorage.getItem(key);
          return value ? JSON.parse(value).text : null;
        }, mayaKey),
      )
      .toBe(draft);
    await page.evaluate(
      ({ danielKey, unrelatedKey }) => {
        sessionStorage.setItem(
          danielKey,
          JSON.stringify({
            version: 3,
            text: "Fictional Daniel draft.",
            requestKind: null,
            replyTo: null,
          }),
        );
        sessionStorage.setItem(unrelatedKey, "unchanged");
      },
      { danielKey, unrelatedKey },
    );
    let messagePosts = 0;
    let aiPosts = 0;
    let guardRequests = 0;
    let beforeMessage = true;
    let clientMessageId = "";
    let idempotencyKey = "";
    let denialCode = "";
    await page.route(
      `**/api/rooms/${initial.roomId}/messages`,
      async (route) => {
        if (route.request().method() !== "POST") return route.continue();
        const response = await route.fetch();
        denialCode = (await response.json()).error.code;
        await route.fulfill({ response });
      },
    );
    page.on("request", (request) => {
      const url = new URL(request.url());
      if (beforeMessage && url.pathname === "/api/me") guardRequests++;
      if (request.method() !== "POST") return;
      if (url.pathname === `/api/rooms/${initial.roomId}/messages`) {
        beforeMessage = false;
        messagePosts++;
        clientMessageId = request.postDataJSON().clientMessageId;
        idempotencyKey = request.headers()["idempotency-key"] ?? "";
        expect(request.headers()["x-emorapy-expected-principal"]).toBe(mayaId);
      }
      if (url.pathname.startsWith(`/api/cases/${caseId}/interventions`))
        aiPosts++;
    });
    const switched = await maya.request.post("/api/demo/session", {
      data: { fictionalPrincipalKey: "daniel" },
    });
    expect(switched.status()).toBe(200);
    expect((await (await maya.request.get("/api/me")).json()).data.id).toBe(
      danielId,
    );
    const denied = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname ===
          `/api/rooms/${initial.roomId}/messages`,
    );
    await page.getByRole("button", { name: "Send message" }).click();
    const result = await denied;
    expect(result.status()).toBe(401);
    expect(denialCode).toBe("unauthenticated");
    await expect(
      page.getByRole("heading", { name: "Reload this room to continue." }),
    ).toBeVisible();
    await expect(page.getByLabel("Message the room")).toHaveCount(0);
    await expect(page.getByText(draft, { exact: false })).toHaveCount(0);
    const stored = await page.evaluate(
      ({ mayaKey, danielKey, unrelatedKey }) => ({
        maya: sessionStorage.getItem(mayaKey),
        daniel: sessionStorage.getItem(danielKey),
        unrelated: sessionStorage.getItem(unrelatedKey),
      }),
      { mayaKey, danielKey, unrelatedKey },
    );
    expect(stored.maya && JSON.parse(stored.maya).text).toBe(draft);
    expect(stored.daniel && JSON.parse(stored.daniel).text).toBe(
      "Fictional Daniel draft.",
    );
    expect(stored.unrelated).toBe("unchanged");
    expect(guardRequests).toBe(0);
    expect(messagePosts).toBe(1);
    expect(aiPosts).toBe(0);
    expect(clientMessageId).toBeTruthy();
    expect(idempotencyKey).toBeTruthy();
    const messages = await pool.query(
      "select id from room_messages where client_message_id = $1 and fixture_namespace = $2",
      [clientMessageId, namespace],
    );
    const receipts = await pool.query(
      "select id from operation_receipts where idempotency_key = $1 and fixture_namespace = $2",
      [idempotencyKey, namespace],
    );
    expect(messages.rowCount).toBe(0);
    expect(receipts.rowCount).toBe(0);
    const partnerRead = await daniel.request.get(
      `/api/rooms/${initial.roomId}`,
    );
    expect(partnerRead.status()).toBe(200);
    const room = (await partnerRead.json()).data as RoomReadModel;
    expect(room.messages.some((message) => message.text === draft)).toBe(false);

    await page.getByRole("link", { name: "Reload room" }).click();
    await expect(page.getByLabel("Message the room")).toHaveValue(
      "Fictional Daniel draft.",
    );
    await expect(page.getByText(draft, { exact: false })).toHaveCount(0);
    expect(
      await page.evaluate((key) => sessionStorage.getItem(key), mayaKey),
    ).toBe(stored.maya);

    const switchedBack = await maya.request.post("/api/demo/session", {
      data: { fictionalPrincipalKey: "maya" },
    });
    expect(switchedBack.status()).toBe(200);
    expect((await (await maya.request.get("/api/me")).json()).data.id).toBe(
      mayaId,
    );
    await page.reload();
    await expect(page.getByLabel("Message the room")).toHaveValue(draft);
    await expect(
      page.getByText("Fictional Daniel draft.", { exact: false }),
    ).toHaveCount(0);
    expect(messagePosts).toBe(1);
    expect(aiPosts).toBe(0);
  } finally {
    await pool.end();
    await Promise.all([maya.close(), daniel.close()]);
  }
});
