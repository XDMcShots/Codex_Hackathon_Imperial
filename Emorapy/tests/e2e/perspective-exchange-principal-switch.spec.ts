import { expect, test } from "@playwright/test";
import { Pool } from "pg";

import { attestTestDatabaseTarget } from "../../scripts/database/postgresql-major-attestation";
import { parseTestDatabaseEnvironment } from "../../src/server/config/database-environment";
import type { RoomReadModel } from "@/shared/contracts/room";

import { createActiveRoom, startSession } from "./support/active-room";
import { openDetailsPath } from "./support/details-card";

for (const switched of [true, false]) {
  test(`[ACTIVE-070] Perspective Exchange ${switched ? "switched" : "same"} principal decision`, async ({
    baseURL,
    browser,
  }) => {
    test.setTimeout(120_000);
    if (!baseURL || process.env.MODEL_PROVIDER !== "fake") {
      throw new Error("An isolated fictional fake environment is required.");
    }
    const database = parseTestDatabaseEnvironment(process.env);
    await attestTestDatabaseTarget(database.DATABASE_URL);
    const pool = new Pool({ connectionString: database.DATABASE_URL });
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
      const identity = `perspective_identity_${switched}_${Date.now()}`;
      const { caseId } = await createActiveRoom(maya, daniel, identity);
      const mayaId = (await (await observer.request.get("/api/me")).json()).data
        .id as string;
      const danielId = (await (await daniel.request.get("/api/me")).json()).data
        .id as string;
      expect(mayaId).not.toBe(danielId);
      const roomResponse = await observer.request.get(
        `/api/cases/${caseId}/room`,
      );
      expect(roomResponse.status()).toBe(200);
      const room = (await roomResponse.json()).data as RoomReadModel;
      const proposal = await observer.request.post(
        `/api/cases/${caseId}/modules/perspective-exchange`,
        {
          headers: { "Idempotency-Key": `${identity}_propose` },
          data: { expectedRoomVersion: room.roomVersion },
        },
      );
      expect(proposal.status()).toBe(200);
      const exchange = (await proposal.json()).data as NonNullable<
        RoomReadModel["perspectiveExchange"]
      >;
      expect(exchange.status).toBe("offered");
      expect(exchange.actorDecision).toBeNull();
      await page.addInitScript(() => {
        class OpenEventSource extends EventTarget {
          static OPEN = 1;
          readyState = 0;
          onopen: ((event: Event) => void) | null = null;
          onerror = null;
          constructor() {
            super();
            window.setTimeout(() => {
              if (this.readyState !== 0) return;
              this.readyState = 1;
              this.onopen?.(new Event("open"));
            }, 0);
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
      await page
        .getByLabel("Message the room")
        .fill("FICTIONAL_UNSENT_PERSPECTIVE_DRAFT");
      const draftKey = `emorapy:room-draft:v1:${mayaId}:${room.roomId}`;
      await expect
        .poll(() =>
          page.evaluate(
            (key) => JSON.parse(sessionStorage.getItem(key) ?? "null")?.text,
            draftKey,
          ),
        )
        .toBe("FICTIONAL_UNSENT_PERSPECTIVE_DRAFT");
      await openDetailsPath(
        page,
        "Perspective Exchange",
        "Represent before responding",
      );
      const accept = page.getByRole("button", { name: "Accept privately" });
      await expect(accept).toBeVisible();
      let pageIdentityChecks = 0;
      let aiPosts = 0;
      page.on("request", (request) => {
        const path = new URL(request.url()).pathname;
        if (path === "/api/me") pageIdentityChecks++;
        if (
          request.method() === "POST" &&
          path.startsWith(`/api/cases/${caseId}/interventions`)
        )
          aiPosts++;
      });
      await page.evaluate(() => {
        const state = window as unknown as { perspectiveSignals: string[] };
        state.perspectiveSignals = [];
        for (const name of ["focus", "pageshow", "popstate"])
          window.addEventListener(name, () =>
            state.perspectiveSignals.push(name),
          );
        document.addEventListener("visibilitychange", () =>
          state.perspectiveSignals.push("visibilitychange"),
        );
      });
      if (switched) {
        const result = await maya.request.post("/api/demo/session", {
          data: { fictionalPrincipalKey: "daniel" },
        });
        expect(result.status()).toBe(200);
        expect((await (await maya.request.get("/api/me")).json()).data.id).toBe(
          danielId,
        );
      }
      const decisionPath = `/api/cases/${caseId}/modules/${exchange.id}/decisions`;
      let observedStatus = 0;
      let expectedPrincipal: string | undefined;
      await page.route(`**${decisionPath}`, async (route) => {
        expectedPrincipal = route.request().headers()[
          "x-emorapy-expected-principal"
        ];
        const result = await route.fetch();
        observedStatus = result.status();
        await result.body();
        await route.fulfill({ response: result });
      });
      await accept.click();
      await expect.poll(() => observedStatus).not.toBe(0);
      const rows = await pool.query<{
        participant_user_id: string;
        decision: string;
        actor_user_id: string;
      }>(
        `select d.participant_user_id, d.decision::text, r.actor_user_id
         from protocol_module_decisions d join operation_receipts r on r.id = d.operation_id
         where d.fixture_namespace = $1 and d.module_id = $2`,
        [database.DEMO_FIXTURE_NAMESPACE, exchange.id],
      );
      const read = async (context: typeof observer) => {
        const response = await context.request.get(`/api/cases/${caseId}/room`);
        expect(response.status()).toBe(200);
        return ((await response.json()).data as RoomReadModel)
          .perspectiveExchange;
      };
      const mayaView = await read(observer);
      const danielView = await read(daniel);
      expect(mayaView?.status).toBe("offered");
      expect(danielView?.status).toBe("offered");
      expect(pageIdentityChecks).toBe(0);
      expect(aiPosts).toBe(0);
      expect(
        await page.evaluate(
          () =>
            (window as unknown as { perspectiveSignals: string[] })
              .perspectiveSignals,
        ),
      ).toEqual([]);
      if (switched) {
        expect.soft(observedStatus).toBe(401);
        expect.soft(expectedPrincipal).toBe(mayaId);
        expect.soft(rows.rows).toEqual([]);
        expect.soft(mayaView?.actorDecision).toBeNull();
        expect.soft(danielView?.actorDecision).toBeNull();
        await expect
          .soft(
            page.getByRole("heading", {
              name: "Reload this room to continue.",
            }),
          )
          .toBeVisible();
        expect
          .soft(
            await page.evaluate(
              (key) => JSON.parse(sessionStorage.getItem(key) ?? "null")?.text,
              draftKey,
            ),
          )
          .toBe("FICTIONAL_UNSENT_PERSPECTIVE_DRAFT");
      } else {
        expect(observedStatus).toBe(200);
        expect(rows.rows).toMatchObject([
          {
            participant_user_id: mayaId,
            actor_user_id: mayaId,
            decision: "accept",
          },
        ]);
        expect(mayaView?.actorDecision).toBe("accept");
        expect(danielView?.actorDecision).toBeNull();
      }
    } finally {
      await pool.end();
      await Promise.all([maya.close(), daniel.close(), observer.close()]);
    }
  });
}
