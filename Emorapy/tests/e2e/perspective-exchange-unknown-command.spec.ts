import { expect, test } from "@playwright/test";
import { Pool } from "pg";

import { attestTestDatabaseTarget } from "../../scripts/database/postgresql-major-attestation";
import { parseTestDatabaseEnvironment } from "../../src/server/config/database-environment";
import type { RoomReadModel } from "@/shared/contracts/room";

import { createActiveRoom, startSession } from "./support/active-room";
import { openDetailsPath } from "./support/details-card";

for (const mode of [
  "server_error",
  "connection_abort",
  "timeout_408",
  "malformed_409",
] as const) {
  test(`[ACTIVE-070] Perspective Exchange committed private draft with ${mode} remains unconfirmed`, async ({
    baseURL,
    browser,
  }) => {
    test.setTimeout(120_000);
    if (!baseURL || process.env.MODEL_PROVIDER !== "fake")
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
      let committedOperationId = "";
      let draftPosts = 0;
      let actionPosts = 0;
      let aiPosts = 0;
      page.on("request", (request) => {
        const path = new URL(request.url()).pathname;
        if (request.method() !== "POST") return;
        if (path === draftPath) draftPosts++;
        if (path === `/api/cases/${caseId}/modules/${exchange.id}/actions`)
          actionPosts++;
        if (path.startsWith(`/api/cases/${caseId}/interventions`)) aiPosts++;
      });
      await page.route(`**${draftPath}`, async (route) => {
        const response = await route.fetch();
        expect(response.status()).toBe(200);
        committedOperationId = (await response.json()).receipt.operationId;
        await gate;
        if (mode === "server_error") {
          await route.fulfill({
            status: 500,
            json: {
              error: {
                code: "internal_failure",
                message: "The request could not be completed.",
              },
            },
          });
        } else if (mode === "timeout_408") {
          await route.fulfill({
            status: 408,
            json: { error: { code: "request_timeout", message: "Timed out." } },
          });
        } else if (mode === "malformed_409") {
          await route.fulfill({
            status: 409,
            json: { error: { message: "Conflicted." } },
          });
        } else {
          await route.abort("failed");
        }
      });
      await page.getByRole("button", { name: "Save private draft" }).click();
      await expect.poll(() => committedOperationId).not.toBe("");
      await field.fill(later);
      const persisted = await pool.query<{
        exact_text: string;
        owner_user_id: string;
      }>(
        `select exact_text, owner_user_id from perspective_exchange_drafts where fixture_namespace = $1 and module_id = $2`,
        [database.DEMO_FIXTURE_NAMESPACE, exchange.id],
      );
      expect(persisted.rows).toEqual([
        { exact_text: original, owner_user_id: mayaId },
      ]);
      const receipt = await pool.query(
        "select id from operation_receipts where fixture_namespace = $1 and id = $2",
        [database.DEMO_FIXTURE_NAMESPACE, committedOperationId],
      );
      expect(receipt.rowCount).toBe(1);
      releaseResponse();
      await expect(
        page.getByRole("button", { name: "Saving privately..." }),
      ).toHaveCount(0);
      await expect
        .soft(
          page
            .getByText(/may have been saved|(?:could not be|not) confirmed/i)
            .first(),
        )
        .toBeVisible();
      await expect.soft(field).toBeHidden();
      await expect
        .soft(
          page
            .getByText(/unsaved.*(?:draft|text).*(?:lost|unavailable)/i)
            .first(),
        )
        .toBeVisible();
      await expect
        .soft(page.getByRole("link", { name: /reload/i }).first())
        .toBeVisible();
      for (const name of ["Save private draft", "Submit perspective"]) {
        await expect.soft
          .poll(async () => {
            const button = page.getByRole("button", { name, exact: true });
            return (await button.count()) === 0 || !(await button.isEnabled());
          })
          .toBe(true);
      }
      expect.soft(draftPosts).toBe(1);
      expect.soft(actionPosts).toBe(0);
      expect.soft(aiPosts).toBe(0);
      await expect(page.getByLabel("Message the room")).toHaveValue(humanDraft);
      await expect(page.getByLabel("Message the room")).toBeEnabled();
    } finally {
      releaseResponse();
      await pool.end();
      await Promise.all([maya.close(), daniel.close(), observer.close()]);
    }
  });
}
