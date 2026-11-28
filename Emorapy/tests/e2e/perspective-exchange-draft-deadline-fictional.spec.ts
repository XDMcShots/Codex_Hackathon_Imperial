import { expect, test } from "@playwright/test";
import { Pool } from "pg";

import { attestTestDatabaseTarget } from "../../scripts/database/postgresql-major-attestation";
import { parseTestDatabaseEnvironment } from "../../src/server/config/database-environment";
import type { RoomReadModel } from "@/shared/contracts/room";

import { createActiveRoom, startSession } from "./support/active-room";
import { openDetailsPath } from "./support/details-card";

for (const mode of ["committed", "unforwarded"] as const) {
  test(`[ACTIVE-080] fictional Perspective Exchange private draft ${mode} deadline`, async ({
    baseURL,
    browser,
  }) => {
    test.setTimeout(120_000);
    if (
      !baseURL ||
      process.env.APP_ENV !== "test" ||
      process.env.MODEL_PROVIDER !== "fake"
    )
      throw new Error("An isolated fictional fake environment is required.");
    const database = parseTestDatabaseEnvironment(process.env);
    await attestTestDatabaseTarget(database.DATABASE_URL);
    const pool = new Pool({ connectionString: database.DATABASE_URL });
    const maya = await browser.newContext({ baseURL });
    const daniel = await browser.newContext({ baseURL });
    const observer = await browser.newContext({ baseURL });
    const page = await maya.newPage();
    let releaseResponse = () => {};
    try {
      await Promise.all([
        startSession(page, "Maya"),
        startSession(await daniel.newPage(), "Daniel"),
        startSession(await observer.newPage(), "Maya"),
      ]);
      const identity = `perspective_unknown_${mode}_${Date.now()}`;
      const { caseId } = await createActiveRoom(maya, daniel, identity);
      const mayaId = (await (await observer.request.get("/api/me")).json()).data
        .id as string;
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
      const decisionPath = `/api/cases/${caseId}/modules/${exchange.id}/decisions`;
      for (const [context, role] of [
        [observer, "maya"],
        [daniel, "daniel"],
      ] as const) {
        const decision = await context.request.post(decisionPath, {
          headers: { "Idempotency-Key": `${identity}_${role}` },
          data: {
            decision: "accept",
            expectedProposalVersion: exchange.proposalVersion,
            expectedStateVersion: exchange.stateVersion,
          },
        });
        expect(decision.status()).toBe(200);
      }
      const activeResponse = await observer.request.get(
        `/api/cases/${caseId}/room`,
      );
      expect(activeResponse.status()).toBe(200);
      const active = ((await activeResponse.json()).data as RoomReadModel)
        .perspectiveExchange;
      expect(active).toMatchObject({
        id: exchange.id,
        status: "active",
        currentTurnUserId: mayaId,
      });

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
      const humanDraft = "FICTIONAL_HUMAN_DRAFT_SURVIVES_EXCHANGE_UNKNOWN";
      await page.getByLabel("Message the room").fill(humanDraft);
      await openDetailsPath(
        page,
        "Perspective Exchange",
        "Represent before responding",
      );
      const field = page.getByLabel("Draft your perspective");
      const original = "FICTIONAL_PRIVATE_EXCHANGE_SAVED_TEXT";
      const later = "FICTIONAL_PRIVATE_EXCHANGE_LATER_DRAFT";
      await field.fill(original);
      const gate = new Promise<void>((resolve) => {
        releaseResponse = resolve;
      });
      const draftPath = `/api/cases/${caseId}/modules/${exchange.id}/draft`;
      const draftKey = `emorapy:room-draft:v1:${mayaId}:${room.roomId}`;
      const stored = () =>
        page.evaluate(
          (key) => JSON.parse(sessionStorage.getItem(key) ?? "null")?.text,
          draftKey,
        );
      await expect.poll(stored).toBe(humanDraft);
      await page.clock.install();
      let operationId = "",
        requestKey = "",
        actorHeader = "",
        status = 0;
      let draftPosts = 0,
        actionPosts = 0,
        aiPosts = 0;
      page.on("request", (request) => {
        const path = new URL(request.url()).pathname;
        if (request.method() !== "POST") return;
        if (path === draftPath) draftPosts++;
        if (path === `/api/cases/${caseId}/modules/${exchange.id}/actions`)
          actionPosts++;
        if (path.startsWith(`/api/cases/${caseId}/interventions`)) aiPosts++;
      });
      await page.route(`**${draftPath}`, async (route) => {
        actorHeader =
          route.request().headers()["x-emorapy-expected-principal"] ?? "";
        requestKey = route.request().headers()["idempotency-key"] ?? "";
        expect(route.request().postDataJSON()).toMatchObject({
          exactText: original,
        });
        if (mode === "unforwarded") {
          await gate;
          await route.abort().catch(() => undefined);
          return;
        }
        const response = await route.fetch();
        const payload = await response.json();
        status = response.status();
        expect(status).toBe(200);
        expect(payload.receipt).toMatchObject({
          commandType: "perspective_exchange.draft.save",
          targetId: exchange.id,
          idempotencyStatus: "created",
        });
        operationId = payload.receipt.operationId;
        await gate;
        await route.fulfill({ response, json: payload }).catch(() => undefined);
      });
      await page.getByRole("button", { name: "Save private draft" }).click();
      await expect.poll(() => draftPosts).toBe(1);
      if (mode === "committed")
        await expect.poll(() => operationId).not.toBe("");
      expect(actorHeader).toBe(mayaId);
      expect(requestKey).toBeTruthy();
      await field.fill(later);
      await expect(field).toHaveValue(later);
      const persisted = await pool.query(
        `select exact_text, owner_user_id, version::int as version from perspective_exchange_drafts where fixture_namespace=$1 and module_id=$2`,
        [database.DEMO_FIXTURE_NAMESPACE, exchange.id],
      );
      const receipts = await pool.query(
        `select id, actor_user_id, target_id, resulting_version::int as resulting_version from operation_receipts where fixture_namespace=$1 and command_type='perspective_exchange.draft.save' and idempotency_key=$2`,
        [database.DEMO_FIXTURE_NAMESPACE, requestKey],
      );
      const observed = await observer.request.get(`/api/cases/${caseId}/room`);
      expect(observed.status()).toBe(200);
      const privateDraft = ((await observed.json()).data as RoomReadModel)
        .perspectiveExchange?.privateDraft;
      if (mode === "committed") {
        expect(status).toBe(200);
        expect(persisted.rows).toEqual([
          { exact_text: original, owner_user_id: mayaId, version: 1 },
        ]);
        expect(receipts.rows).toEqual([
          {
            id: operationId,
            actor_user_id: mayaId,
            target_id: exchange.id,
            resulting_version: 1,
          },
        ]);
        expect(privateDraft).toMatchObject({ text: original, version: 1 });
      } else {
        expect(persisted.rows).toEqual([]);
        expect(receipts.rows).toEqual([]);
        expect(privateDraft).toBeNull();
      }
      await page.clock.fastForward(10_001);
      await expect(
        page.getByText(/exchange change may have been saved/i),
      ).toBeVisible();
      await expect(
        page.getByText(/unsaved tool drafts may be lost/i),
      ).toBeVisible();
      await expect(
        page.getByRole("link", { name: "Reload Room" }),
      ).toBeVisible();
      await expect(field).toBeHidden();
      await expect(
        page.getByRole("button", { name: "Save private draft" }),
      ).toHaveCount(0);
      await expect(page.getByLabel("Message the room")).toHaveValue(humanDraft);
      await expect(page.getByLabel("Message the room")).toBeEnabled();
      await expect.poll(stored).toBe(humanDraft);
      await page.clock.fastForward(60_000);
      expect(draftPosts).toBe(1);
      expect(actionPosts).toBe(0);
      expect(aiPosts).toBe(0);
      if (mode === "committed") {
        releaseResponse();
        await page.clock.runFor(100);
        await expect(
          page.getByText(/exchange change may have been saved/i),
        ).toBeVisible();
        expect(draftPosts).toBe(1);
      }
    } finally {
      releaseResponse();
      await pool.end();
      await Promise.all([maya.close(), daniel.close(), observer.close()]);
    }
  });
}
