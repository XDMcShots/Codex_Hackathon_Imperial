import { expect, test } from "@playwright/test";
import { Pool } from "pg";

import { attestTestDatabaseTarget } from "../../scripts/database/postgresql-major-attestation";
import { parseTestDatabaseEnvironment } from "../../src/server/config/database-environment";
import type { RoomReadModel } from "@/shared/contracts/room";
import type { SharedLongHistoryCharterReadModel } from "@/shared/contracts/shared-long-history";
import { createActiveRoom, startSession } from "./support/active-room";
import { openDetailsPath } from "./support/details-card";

for (const switched of [true, false]) {
  test(`[ACTIVE-070] ${switched ? "switched" : "same"} principal approves shared long-history authority`, async ({
    baseURL,
    browser,
  }) => {
    test.setTimeout(120_000);
    if (!baseURL || process.env.MODEL_PROVIDER !== "fake") {
      throw new Error("An isolated fictional environment is required.");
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
      const identity = `history_identity_${switched}_${Date.now()}`;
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
      const path = `/api/rooms/${room.roomId}/long-history-charters`;
      const proposal = await observer.request.post(path, {
        headers: { "Idempotency-Key": `${identity}_propose` },
        data: {
          retrospectiveGrant: null,
          reviewAt: new Date(
            Date.now() + 14 * 24 * 60 * 60 * 1_000,
          ).toISOString(),
          expiresAt: new Date(
            Date.now() + 30 * 24 * 60 * 60 * 1_000,
          ).toISOString(),
        },
      });
      expect(proposal.status()).toBe(200);
      const before = (await proposal.json())
        .data as SharedLongHistoryCharterReadModel;
      const charter = before.currentCharter;
      if (!charter) throw new Error("Expected a fictional pending charter.");
      expect(charter.status).toBe("pending");
      expect(
        charter.participants.every(
          (participant) => participant.decision === null,
        ),
      ).toBe(true);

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
              this.readyState = OpenEventSource.OPEN;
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
        .fill("FICTIONAL_UNSENT_HISTORY_DRAFT");
      const draftKey = `emorapy:room-draft:v1:${mayaId}:${room.roomId}`;
      await expect
        .poll(() =>
          page.evaluate(
            (key) => JSON.parse(sessionStorage.getItem(key) ?? "null")?.text,
            draftKey,
          ),
        )
        .toBe("FICTIONAL_UNSENT_HISTORY_DRAFT");
      await openDetailsPath(
        page,
        "Context & AI settings",
        "Shared long history",
      );
      const panel = page.getByLabel("Shared long-history authority");
      const approve = panel.getByRole("button", {
        name: "Approve exact proposal",
      });
      await expect(approve).toBeVisible();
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
        const state = window as unknown as { identitySwitchSignals: string[] };
        state.identitySwitchSignals = [];
        for (const name of ["focus", "pageshow", "popstate"])
          window.addEventListener(name, () =>
            state.identitySwitchSignals.push(name),
          );
        document.addEventListener("visibilitychange", () =>
          state.identitySwitchSignals.push("visibilitychange"),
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
      let interceptedPayload:
        { receipt?: unknown; error?: { code?: string } } | undefined;
      if (switched) {
        await page.route(
          `**${path}/${charter.version}/decisions`,
          async (route) => {
            if (route.request().method() !== "POST") return route.continue();
            const response = await route.fetch();
            interceptedPayload = (await response.json()) as {
              receipt?: unknown;
              error?: { code?: string };
            };
            await route.fulfill({ response });
          },
        );
      }
      const responsePromise = page.waitForResponse(
        (response) =>
          response.request().method() === "POST" &&
          new URL(response.url()).pathname ===
            `${path}/${charter.version}/decisions`,
      );
      await approve.click();
      const response = await responsePromise;
      const payload = switched ? interceptedPayload : await response.json();
      const observed = await observer.request.get(path);
      expect(observed.status()).toBe(200);
      const after = (await observed.json())
        .data as SharedLongHistoryCharterReadModel;
      const decisions = await pool.query<{
        participant_user_id: string;
        decision: string;
        actor_user_id: string;
      }>(
        `select d.participant_user_id, d.decision::text, r.actor_user_id
         from room_shared_long_history_charter_decisions d
         join operation_receipts r on r.id = d.operation_id
         where r.fixture_namespace = $1 and d.charter_id = $2`,
        [database.DEMO_FIXTURE_NAMESPACE, charter.id],
      );
      console.log(
        JSON.stringify({
          switched,
          status: response.status(),
          requestExpectedActor:
            response.request().headers()["x-emorapy-expected-principal"] ??
            null,
          receiptActor: decisions.rows[0]?.actor_user_id ?? null,
          before: charter.participants.map(({ userId, decision }) => ({
            userId,
            decision,
          })),
          after: after.currentCharter?.participants.map(
            ({ userId, decision }) => ({ userId, decision }),
          ),
        }),
      );
      if (switched) {
        expect.soft(response.status()).toBe(401);
        expect.soft(interceptedPayload?.error?.code).toBe("unauthenticated");
        expect
          .soft(response.request().headers()["x-emorapy-expected-principal"])
          .toBe(mayaId);
        expect.soft(decisions.rows).toEqual([]);
        expect
          .soft(after.currentCharter?.participants)
          .toEqual(charter.participants);
        expect.soft(payload?.receipt).toBeUndefined();
        expect.soft(pageIdentityChecks).toBe(0);
        expect.soft(aiPosts).toBe(0);
        expect
          .soft(
            await page.evaluate(
              () =>
                (window as unknown as { identitySwitchSignals: string[] })
                  .identitySwitchSignals,
            ),
          )
          .toEqual([]);
        await expect(
          page.getByRole("heading", { name: "Reload this room to continue." }),
        ).toBeVisible();
        expect(
          await page.evaluate(
            (key) => JSON.parse(sessionStorage.getItem(key) ?? "null")?.text,
            draftKey,
          ),
        ).toBe("FICTIONAL_UNSENT_HISTORY_DRAFT");
      } else {
        expect(response.status()).toBe(200);
        expect(decisions.rows).toMatchObject([
          {
            participant_user_id: mayaId,
            decision: "approve",
            actor_user_id: mayaId,
          },
        ]);
      }
    } finally {
      await Promise.all([
        maya.close(),
        daniel.close(),
        observer.close(),
        pool.end(),
      ]);
    }
  });
}
