import { expect, test } from "@playwright/test";
import { Pool } from "pg";

import { attestTestDatabaseTarget } from "../../scripts/database/postgresql-major-attestation";
import { parseTestDatabaseEnvironment } from "../../src/server/config/database-environment";
import type { RoomReadModel } from "@/shared/contracts/room";

import { createActiveRoom, startSession } from "./support/active-room";
import { openDetailsPath } from "./support/details-card";

test.fixme("[ACTIVE-080] fictional held Room read: fixture and authority ordering need diagnosis", async ({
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
  let releasePost = () => {};
  let releaseRead = () => {};
  try {
    await Promise.all([
      startSession(page, "Maya"),
      startSession(await daniel.newPage(), "Daniel"),
      startSession(await observer.newPage(), "Maya"),
    ]);
    const identity = `perspective_readback_${Date.now()}`;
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
    const postGate = new Promise<void>((resolve) => {
      releasePost = resolve;
    });
    const readGate = new Promise<void>((resolve) => {
      releaseRead = resolve;
    });
    const draftPath = `/api/cases/${caseId}/modules/${exchange.id}/draft`;
    const roomPath = `/api/rooms/${room.roomId}`;
    let draftPosts = 0,
      readbacks = 0,
      roomGets = 0,
      interceptedReads = 0,
      roomReadStatus = 0,
      actionPosts = 0,
      aiPosts = 0,
      operationId = "",
      requestKey = "";
    let holdRead = false;
    let postFulfilled = false;
    let postFulfillError = "";
    let roomReadError = "";
    page.on("request", (request) => {
      const path = new URL(request.url()).pathname;
      if (request.method() === "GET" && path === roomPath) roomGets++;
      if (request.method() !== "POST") return;
      if (path === draftPath) draftPosts++;
      if (path === `/api/cases/${caseId}/modules/${exchange.id}/actions`)
        actionPosts++;
      if (path.startsWith(`/api/cases/${caseId}/interventions`)) aiPosts++;
    });
    await page.route(`**${roomPath}`, async (route) => {
      if (!holdRead || route.request().method() !== "GET")
        return route.continue();
      interceptedReads++;
      try {
        const response = await route.fetch();
        roomReadStatus = response.status();
        expect(response.status()).toBe(200);
        readbacks++;
        await readGate;
        await route.fulfill({ response });
      } catch (error) {
        roomReadError = error instanceof Error ? error.name : "unknown";
      }
    });
    await page.route(`**${draftPath}`, async (route) => {
      requestKey = route.request().headers()["idempotency-key"] ?? "";
      expect(route.request().headers()["x-emorapy-expected-principal"]).toBe(
        mayaId,
      );
      expect(route.request().postDataJSON()).toMatchObject({
        exactText: original,
      });
      const response = await route.fetch();
      const result = await response.json();
      expect(response.status()).toBe(200);
      expect(result.receipt).toMatchObject({
        commandType: "perspective_exchange.draft.save",
        targetId: exchange.id,
        resultingVersion: 1,
        idempotencyStatus: "created",
      });
      operationId = result.receipt.operationId;
      await postGate;
      try {
        await route.fulfill({ response, json: result });
        postFulfilled = true;
      } catch (error) {
        postFulfillError = error instanceof Error ? error.name : "unknown";
      }
    });
    await page.clock.install();
    await page.getByRole("button", { name: "Save private draft" }).click();
    await expect.poll(() => operationId).not.toBe("");
    await field.fill(later);
    await expect(field).toHaveValue(later);
    const rows = await pool.query(
      `select exact_text,owner_user_id,version::int as version from perspective_exchange_drafts where fixture_namespace=$1 and module_id=$2`,
      [database.DEMO_FIXTURE_NAMESPACE, exchange.id],
    );
    expect(rows.rows).toEqual([
      { exact_text: original, owner_user_id: mayaId, version: 1 },
    ]);
    const receipts = await pool.query(
      `select id,actor_user_id,target_id,resulting_version::int as resulting_version from operation_receipts where fixture_namespace=$1 and command_type='perspective_exchange.draft.save' and idempotency_key=$2`,
      [database.DEMO_FIXTURE_NAMESPACE, requestKey],
    );
    expect(receipts.rows).toEqual([
      {
        id: operationId,
        actor_user_id: mayaId,
        target_id: exchange.id,
        resulting_version: 1,
      },
    ]);
    const partner = await daniel.request.get(`/api/cases/${caseId}/room`);
    expect(partner.status()).toBe(200);
    expect(
      ((await partner.json()).data as RoomReadModel).perspectiveExchange
        ?.privateDraft,
    ).toBeNull();
    holdRead = true;
    releasePost();
    try {
      await expect.poll(() => readbacks).toBe(1);
    } catch (error) {
      console.log(
        JSON.stringify({
          draftPosts,
          roomGets,
          interceptedReads,
          roomReadStatus,
          readbacks,
          postFulfilled,
          postFulfillError,
          roomReadError,
          exchangeUnknownVisible: await page
            .getByText(/exchange change may have been saved/i)
            .isVisible(),
          reloadVisible: await page
            .getByRole("link", { name: "Reload Room", exact: true })
            .isVisible(),
        }),
      );
      throw error;
    }
    await expect(field).toHaveValue(later);
    await page.clock.fastForward(10001);
    await expect(
      page.getByText(
        "An exchange response was received, but the current Room could not be verified.",
        { exact: false },
      ),
    ).toBeVisible();
    await expect(
      page.getByText(/unsaved tool drafts may be lost/i),
    ).toBeVisible();
    await expect(field).toBeHidden();
    await expect(page.getByLabel("Message the room")).toHaveValue(humanDraft);
    await expect(page.getByLabel("Message the room")).toBeEnabled();
    releaseRead();
    await page.clock.runFor(100);
    await expect(
      page.getByText(
        "An exchange response was received, but the current Room could not be verified.",
        { exact: false },
      ),
    ).toBeVisible();
    expect(draftPosts).toBe(1);
    expect(actionPosts).toBe(0);
    expect(aiPosts).toBe(0);
  } finally {
    releasePost();
    releaseRead();
    await pool.end();
    await Promise.all([maya.close(), daniel.close(), observer.close()]);
  }
});
