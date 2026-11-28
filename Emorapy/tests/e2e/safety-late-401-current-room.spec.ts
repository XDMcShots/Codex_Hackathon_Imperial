import { expect, test } from "@playwright/test";
import { Pool } from "pg";
import { attestTestDatabaseTarget } from "../../scripts/database/postgresql-major-attestation";
import { parseTestDatabaseEnvironment } from "../../src/server/config/database-environment";
import type { RoomReadModel } from "@/shared/contracts/room";
import { createActiveRoom, startSession } from "./support/active-room";
import { openDetailsPath } from "./support/details-card";

test("[ACTIVE-088] a delayed real Safety 401 denies the workspace after a newer Room read", async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(90_000);
  if (
    !baseURL ||
    process.env.APP_ENV !== "test" ||
    process.env.MODEL_PROVIDER !== "fake"
  )
    throw new Error("Isolated fake profile required.");
  const database = parseTestDatabaseEnvironment(process.env);
  await attestTestDatabaseTarget(database.DATABASE_URL);
  const pool = new Pool({ connectionString: database.DATABASE_URL });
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
    const actor = (await (await maya.request.get("/api/me")).json()).data
      .id as string;
    const partner = (await (await daniel.request.get("/api/me")).json()).data
      .id as string;
    const identity = `safety_late_401_${Date.now()}`;
    const { caseId } = await createActiveRoom(maya, daniel, identity);
    const room = (
      await (await maya.request.get(`/api/cases/${caseId}/room`)).json()
    ).data as RoomReadModel;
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
    const draft = "FICTIONAL_DRAFT_DURING_LATE_401";
    const composer = page.getByLabel("Message the room");
    await composer.fill(draft);
    const storageKey = `emorapy:room-draft:v1:${actor}:${room.roomId}`;
    const stored = () =>
      page.evaluate(
        (key) => JSON.parse(sessionStorage.getItem(key) ?? "null")?.text,
        storageKey,
      );
    await expect.poll(stored).toBe(draft);
    await openDetailsPath(
      page,
      "Room settings",
      "Safety & private exit",
      "Private support and shared safety",
    );
    const path = `/api/cases/${caseId}/safety/checks`;
    let trueStatus = 0;
    let capturedHeader: string | undefined;
    let operationKey: string | undefined;
    await page.route(
      `**${path}`,
      async (route) => {
        if (route.request().method() !== "POST") return route.continue();
        capturedHeader = route.request().headers()[
          "x-emorapy-expected-principal"
        ];
        operationKey = route.request().headers()["idempotency-key"];
        const actual = await route.fetch({
          headers: { ...route.request().headers(), cookie: "" },
        });
        trueStatus = actual.status();
        await gate;
        await route.fulfill({ response: actual });
      },
      { times: 1 },
    );
    const response = page.waitForResponse(
      (r) =>
        r.request().method() === "POST" && new URL(r.url()).pathname === path,
    );
    await page.getByRole("button", { name: "Open private check" }).click();
    await expect.poll(() => trueStatus).toBe(401);
    expect(capturedHeader).toBe(actor);
    expect(operationKey).toBeTruthy();
    await expect(composer).toHaveValue(draft);
    const freshMessage = "FICTIONAL_PARTNER_MESSAGE_AFTER_SAFETY_401";
    const sent = await daniel.request.post(
      `/api/rooms/${room.roomId}/messages`,
      {
        headers: {
          "Idempotency-Key": `${identity}_message`,
          "X-Emorapy-Expected-Principal": partner,
        },
        data: {
          text: freshMessage,
          clientMessageId: crypto.randomUUID(),
          expectedRoomVersion: room.roomVersion,
          facilitatorRequested: false,
        },
      },
    );
    expect(sent.status()).toBe(200);
    expect(
      ((await sent.json()).data as RoomReadModel).roomVersion,
    ).toBeGreaterThan(room.roomVersion);
    await page.getByRole("button", { name: "Refresh messages" }).click();
    await expect(page.getByText(freshMessage, { exact: true })).toBeVisible();
    await expect(composer).toHaveValue(draft);
    await expect.poll(stored).toBe(draft);
    expect((await (await maya.request.get("/api/me")).json()).data.id).toBe(
      actor,
    );
    expect(
      await page
        .getByRole("heading", {
          name: /reload this room to continue|sign in to continue/i,
        })
        .count(),
    ).toBe(0);
    release();
    expect((await response).status()).toBe(401);
    await expect(
      page.getByRole("heading", {
        name: /reload this room to continue|sign in to continue/i,
      }),
    ).toBeVisible();
    await expect(page.getByText(freshMessage, { exact: true })).toHaveCount(0);
    await expect.poll(stored).toBe(draft);
    const checks = await pool.query(
      "SELECT id FROM safety_holds WHERE fixture_namespace = $1 AND case_id = $2",
      [database.DEMO_FIXTURE_NAMESPACE, caseId],
    );
    const receipts = await pool.query(
      "SELECT id FROM operation_receipts WHERE fixture_namespace = $1 AND idempotency_key = $2",
      [database.DEMO_FIXTURE_NAMESPACE, operationKey],
    );
    const state = await pool.query(
      "SELECT status FROM repair_cases WHERE fixture_namespace = $1 AND id = $2",
      [database.DEMO_FIXTURE_NAMESPACE, caseId],
    );
    expect(checks.rowCount).toBe(0);
    expect(receipts.rowCount).toBe(0);
    expect(state.rows[0].status).not.toBe("safety_hold");
  } finally {
    release();
    await Promise.all([maya.close(), daniel.close(), pool.end()]);
  }
});
