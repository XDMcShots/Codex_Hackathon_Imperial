import { expect, test } from "@playwright/test";
import { Pool } from "pg";
import { attestTestDatabaseTarget } from "../../scripts/database/postgresql-major-attestation";
import { parseTestDatabaseEnvironment } from "../../src/server/config/database-environment";
import type { RoomReadModel } from "@/shared/contracts/room";
import { createActiveRoom, startSession } from "./support/active-room";
import { openDetailsPath } from "./support/details-card";

for (const mode of [
  "missing-receipt",
  "wrong-target",
  "wrong-version",
] as const) {
  test(`[ACTIVE-089] closure malformed acknowledgment ${mode}`, async ({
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
    try {
      await Promise.all([
        startSession(page, "Maya"),
        startSession(await daniel.newPage(), "Daniel"),
      ]);
      const actor = (await (await maya.request.get("/api/me")).json()).data
        .id as string;
      const identity = `closure_read_failure_${Date.now()}`;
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
        Object.defineProperty(window, "EventSource", {
          value: OpenEventSource,
        });
      });
      await page.goto(`/rooms/${room.roomId}`);
      const draft = "FICTIONAL_UNSENT_CLOSURE_DRAFT";
      await page.getByLabel("Message the room").fill(draft);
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
        "Pause, close, or unlink",
        "Close this shared case",
      );
      await page.getByRole("button", { name: "Close shared case" }).click();
      const closurePath = `/api/cases/${caseId}/closure`;
      let committed = false;
      let realPayload: {
        data: { caseId: string; id: string };
        receipt: {
          operationId: string;
          targetId: string;
          resultingVersion: number;
        };
      } = {
        data: { caseId: "", id: "" },
        receipt: { operationId: "", targetId: "", resultingVersion: 0 },
      };
      let failedRoomReads = 0;
      let roomReadHeader: string | undefined;
      await page.route(`**/api/rooms/${room.roomId}`, async (route) => {
        if (!committed || route.request().method() !== "GET")
          return route.continue();
        failedRoomReads++;
        roomReadHeader = route.request().headers()[
          "x-emorapy-expected-principal"
        ];
        return route.fulfill({
          status: 500,
          json: {
            error: {
              code: "internal_failure",
              message: "Fictional Room read failure.",
            },
          },
        });
      });
      await page.route(`**${closurePath}`, async (route) => {
        if (route.request().method() !== "POST") return route.continue();
        const actual = await route.fetch();
        expect(actual.status()).toBe(200);
        realPayload = await actual.json();
        committed = true;
        const changed: {
          data: typeof realPayload.data;
          receipt?: typeof realPayload.receipt;
        } = structuredClone(realPayload);
        if (mode === "missing-receipt") delete changed.receipt;
        if (mode === "wrong-target")
          changed.receipt!.targetId = crypto.randomUUID();
        if (mode === "wrong-version") changed.receipt!.resultingVersion += 1;
        await route.fulfill({ status: 200, json: changed });
      });
      const closureResponse = page.waitForResponse(
        (r) =>
          r.request().method() === "POST" &&
          new URL(r.url()).pathname === closurePath,
      );
      await page.getByRole("button", { name: "Close for both of us" }).click();
      const response = await closureResponse;
      expect(response.status()).toBe(200);
      expect(response.request().headers()["x-emorapy-expected-principal"]).toBe(
        actor,
      );
      expect(realPayload.data.caseId).toBe(caseId);
      const db = await pool.query(
        `SELECT c.status, cc.id AS closure_id, r.id AS operation_id, r.actor_user_id, r.command_type
      FROM repair_cases c JOIN case_closures cc ON cc.case_id = c.id AND cc.fixture_namespace = c.fixture_namespace
      JOIN operation_receipts r ON r.id = cc.operation_id AND r.fixture_namespace = c.fixture_namespace
      WHERE c.fixture_namespace = $1 AND c.id = $2`,
        [database.DEMO_FIXTURE_NAMESPACE, caseId],
      );
      expect(db.rowCount).toBe(1);
      expect(db.rows[0]).toMatchObject({
        status: "closed",
        closure_id: realPayload.data.id,
        operation_id: realPayload.receipt.operationId,
        actor_user_id: actor,
        command_type: "case.close",
      });
      await expect.poll(stored).toBe(draft);
      const unknown = page.getByRole("heading", {
        name: "Closure status could not be confirmed.",
      });
      const oldNotice = page.getByText(
        "The Room state could not be refreshed. Reload to review the closure.",
      );
      await expect
        .poll(
          async () =>
            (await unknown.count()) > 0 || (await oldNotice.count()) > 0,
        )
        .toBe(true);
      console.log(
        JSON.stringify({
          mode,
          realPostStatus: response.status(),
          dbStatus: db.rows[0].status,
          failedRoomReads,
          actorBound: roomReadHeader === actor,
          displayedUnknown: await unknown.isVisible(),
          draftPreserved: (await stored()) === draft,
        }),
      );
      await expect(unknown).toBeVisible();
      await expect(
        page.getByRole("button", { name: "Send message" }),
      ).toHaveCount(0);
      await expect(
        page.getByRole("link", { name: "Reload Room" }),
      ).toBeVisible();
      await expect(
        page.getByText(/unsaved Room tool drafts may be lost/i),
      ).toBeVisible();
      expect(failedRoomReads).toBe(0);
      await expect.poll(stored).toBe(draft);
    } finally {
      await Promise.all([maya.close(), daniel.close(), pool.end()]);
    }
  });
}
