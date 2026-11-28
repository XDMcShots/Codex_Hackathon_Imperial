import { expect, test } from "@playwright/test";
import { Pool } from "pg";
import { attestTestDatabaseTarget } from "../../scripts/database/postgresql-major-attestation";
import { parseTestDatabaseEnvironment } from "@/server/config/database-environment";
import type { RoomReadModel } from "@/shared/contracts/room";
import { createActiveRoom, startSession } from "./support/active-room";
import { openDetailsPath } from "./support/details-card";

for (const switched of [true, false]) {
  test(`[Safety] private check ${switched ? "switched" : "same"} mounted principal`, async ({
    browser,
    baseURL,
  }) => {
    test.setTimeout(90_000);
    if (
      !baseURL ||
      process.env.APP_ENV !== "test" ||
      process.env.MODEL_PROVIDER !== "fake"
    )
      throw new Error("isolated fake required");
    const db = parseTestDatabaseEnvironment(process.env);
    await attestTestDatabaseTarget(db.DATABASE_URL);
    const pool = new Pool({ connectionString: db.DATABASE_URL });
    const maya = await browser.newContext({ baseURL });
    const daniel = await browser.newContext({ baseURL });
    const observer = await browser.newContext({ baseURL });
    const page = await maya.newPage();
    try {
      await Promise.all([
        startSession(page, "Maya"),
        startSession(await daniel.newPage(), "Daniel"),
        startSession(await observer.newPage(), "Maya"),
      ]);
      const identity = `safety_actor_${Date.now()}`;
      const { caseId } = await createActiveRoom(maya, daniel, identity);
      const room = (
        await (await observer.request.get(`/api/cases/${caseId}/room`)).json()
      ).data as RoomReadModel;
      const mayaId = (await (await observer.request.get("/api/me")).json()).data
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
        Object.defineProperty(window, "EventSource", {
          value: OpenEventSource,
        });
      });
      await page.goto(`/rooms/${room.roomId}`);
      const draft = "Fictional unsent human draft from mounted Maya.";
      await page.getByLabel("Message the room").fill(draft);
      const draftKey = `emorapy:room-draft:v1:${mayaId}:${room.roomId}`;
      const stored = () =>
        page.evaluate(
          (key) => JSON.parse(sessionStorage.getItem(key) ?? "null")?.text,
          draftKey,
        );
      await expect.poll(stored).toBe(draft);
      await openDetailsPath(
        page,
        "Room settings",
        "Safety & private exit",
        "Private support and shared safety",
      );
      await expect(
        page.getByRole("button", { name: "Open private check" }),
      ).toBeVisible();
      let meChecks = 0;
      const events: string[] = [];
      page.on("request", (request) => {
        if (new URL(request.url()).pathname === "/api/me") meChecks++;
      });
      await page.evaluate(() => {
        const state = window as unknown as { safetySignals: string[] };
        state.safetySignals = [];
        for (const name of ["focus", "pageshow", "popstate"])
          window.addEventListener(name, () => state.safetySignals.push(name));
        document.addEventListener("visibilitychange", () =>
          state.safetySignals.push("visibilitychange"),
        );
      });
      if (switched) {
        const changed = await maya.request.post("/api/demo/session", {
          data: { fictionalPrincipalKey: "daniel" },
        });
        expect(changed.status()).toBe(200);
        expect((await (await maya.request.get("/api/me")).json()).data.id).toBe(
          danielId,
        );
      }
      const requestPromise = page.waitForResponse(
        (r) =>
          r.request().method() === "POST" &&
          new URL(r.url()).pathname === `/api/cases/${caseId}/safety/checks`,
      );
      await page.getByRole("button", { name: "Open private check" }).click();
      const response = await requestPromise;
      const header = response.request().headers()[
        "x-emorapy-expected-principal"
      ];
      const rows = await pool.query(
        `select h.owner_user_id, h.current_status, r.actor_user_id, r.command_type from safety_holds h join operation_receipts r on r.target_id = h.id and r.fixture_namespace = h.fixture_namespace where h.fixture_namespace = $1 and h.case_id = $2`,
        [db.DEMO_FIXTURE_NAMESPACE, caseId],
      );
      const read = async (context: typeof observer) => {
        const r = await context.request.get(`/api/cases/${caseId}/safety`);
        expect(r.status()).toBe(200);
        return (await r.json()).data;
      };
      const mayaView = await read(observer);
      const danielView = await read(daniel);
      expect(meChecks).toBe(0);
      expect(
        await page.evaluate(
          () =>
            (window as unknown as { safetySignals: string[] }).safetySignals,
        ),
      ).toEqual(events);
      expect(await stored()).toBe(draft);
      console.log(
        JSON.stringify({
          switched,
          status: response.status(),
          headerPresent: Boolean(header),
          rows: rows.rows,
          mayaState: mayaView.state,
          danielState: danielView.state,
          draftPreserved: true,
          meChecks,
        }),
      );
      if (switched) {
        expect.soft(response.status()).toBe(401);
        expect.soft(header).toBe(mayaId);
        expect.soft(rows.rows).toEqual([]);
        expect.soft(mayaView.state).toBe("ordinary_flow");
        expect.soft(danielView.state).toBe("ordinary_flow");
        await expect
          .soft(
            page.getByRole("heading", {
              name: /reload this room to continue|sign in to continue/i,
            }),
          )
          .toBeVisible({ timeout: 2000 });
      } else {
        expect(response.status()).toBe(200);
        expect(header).toBe(mayaId);
        expect(rows.rows).toHaveLength(1);
        expect(rows.rows[0]).toMatchObject({
          owner_user_id: mayaId,
          actor_user_id: mayaId,
          current_status: "private_check",
        });
        expect(mayaView.state).toBe("private_check");
        expect(danielView.state).toBe("ordinary_flow");
        await expect(
          page.getByRole("heading", { name: "Before you decide" }),
        ).toBeVisible();
      }
    } finally {
      await pool.end();
      await Promise.all([maya.close(), daniel.close(), observer.close()]);
    }
  });
}
