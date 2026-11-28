import { expect, test } from "@playwright/test";
import { Pool } from "pg";
import { attestTestDatabaseTarget } from "../../scripts/database/postgresql-major-attestation";
import { parseTestDatabaseEnvironment } from "../../src/server/config/database-environment";

import type {
  PerspectiveExchangeReadModel,
  RoomReadModel,
} from "@/shared/contracts/room";

import {
  createActiveRoom,
  enableMention,
  startSession,
} from "./support/active-room";
import { openDetailsPath } from "./support/details-card";

test("[ACTIVE-080] old Room read must not restore pending private decision", async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(30_000);
  if (
    !baseURL ||
    process.env.APP_ENV !== "test" ||
    process.env.MODEL_PROVIDER !== "fake"
  ) {
    throw new Error("An isolated local fake test profile is required.");
  }
  const database = parseTestDatabaseEnvironment(process.env);
  await attestTestDatabaseTarget(database.DATABASE_URL);
  const pool = new Pool({ connectionString: database.DATABASE_URL });
  const identity = `exchange_stale_decision_${Date.now()}`;
  const maya = await browser.newContext({ baseURL });
  const daniel = await browser.newContext({ baseURL });
  const page = await maya.newPage();
  let releaseSave = () => {};
  try {
    await Promise.all([
      startSession(page, "Maya"),
      startSession(await daniel.newPage(), "Daniel"),
    ]);
    const { caseId } = await createActiveRoom(maya, daniel, identity);
    await enableMention(maya, daniel, caseId, identity);
    const initialResponse = await maya.request.get(`/api/cases/${caseId}/room`);
    expect(initialResponse.status()).toBe(200);
    const initial = (await initialResponse.json()).data as RoomReadModel;
    const mayaId = (await (await maya.request.get("/api/me")).json()).data
      .id as string;
    const frame = await maya.request.post(`/api/cases/${caseId}/frames/runs`, {
      headers: { "Idempotency-Key": `${identity}_frame` },
      data: {
        expectedRoomVersion: initial.roomVersion,
        expectedCharterVersion: initial.charter.version,
      },
    });
    expect(frame.status()).toBe(200);
    const framedResponse = await maya.request.get(
      `/api/rooms/${initial.roomId}`,
    );
    const framed = (await framedResponse.json()).data as RoomReadModel;
    if (!framed.sharedFrame) throw new Error("Missing fictional frame");
    const proposedAgreement = await maya.request.post(
      `/api/cases/${caseId}/agreements`,
      {
        headers: { "Idempotency-Key": `${identity}_agreement` },
        data: {
          expectedRoomVersion: framed.roomVersion,
          expectedLatestAgreementVersion: 0,
          expectedPendingAgreementVersion: null,
          expectedActiveAgreementVersion: null,
          exactText: "Fictional agreement",
          purpose: "Fictional purpose",
          responsibilityKind: "both",
          responsibleUserId: null,
          responsibilities: ["Both act"],
          expectedAction: "Update",
          trigger: "Plans change",
          exceptions: [],
          fallback: "Update later",
          reviewCondition: "Review later",
          unresolvedItems: [],
          sourceFrameId: framed.sharedFrame.id,
          sourceFrameVersion: framed.sharedFrame.version,
          sourceManifestHash: framed.sharedFrame.manifestHash,
          aiRunId: null,
        },
      },
    );
    expect(proposedAgreement.status()).toBe(200);
    const afterAgreement = (
      await (await maya.request.get(`/api/rooms/${initial.roomId}`)).json()
    ).data as RoomReadModel;
    const offered = await maya.request.post(
      `/api/cases/${caseId}/modules/perspective-exchange`,
      {
        headers: { "Idempotency-Key": `${identity}_offer` },
        data: { expectedRoomVersion: afterAgreement.roomVersion },
      },
    );
    expect(offered.status()).toBe(200);
    const proposal = (await offered.json())
      .data as PerspectiveExchangeReadModel;
    const decisionPath = `/api/cases/${caseId}/modules/${proposal.id}/decisions`;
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
    await expect(page.locator("html")).toHaveAttribute(
      "data-authenticated-page-freshness-ready",
      "true",
    );
    const agreement = await openDetailsPath(
      page,
      "Agreement",
      "Proposal · version 1",
    );
    let heldRoom: RoomReadModel | null = null;
    let heldActor: string | undefined;
    let arm = false;
    const gate = new Promise<void>((resolve) => {
      releaseSave = resolve;
    });
    await page.route(`**/api/rooms/${initial.roomId}`, async (route) => {
      if (route.request().method() !== "GET" || !arm) return route.continue();
      arm = false;
      heldActor = route.request().headers()["x-emorapy-expected-principal"];
      const response = await route.fetch();
      expect(response.status()).toBe(200);
      heldRoom = (await response.json()).data as RoomReadModel;
      await gate;
      await route.fulfill({ response });
    });
    arm = true;
    await agreement.getByRole("button", { name: "Accept exact v1" }).click();
    await expect.poll(() => Boolean(heldRoom)).toBe(true);
    expect(heldActor).toBe(mayaId);
    expect(heldRoom!.perspectiveExchange).toMatchObject({
      id: proposal.id,
      status: "offered",
      actorDecision: null,
      stateVersion: proposal.stateVersion,
      proposalVersion: proposal.proposalVersion,
    });
    await openDetailsPath(
      page,
      "Perspective Exchange",
      "Represent before responding",
    );
    const responsePromise = page.waitForResponse(
      (r) =>
        r.request().method() === "POST" &&
        new URL(r.url()).pathname === decisionPath,
    );
    await page.getByRole("button", { name: "Accept privately" }).click();
    const response = await responsePromise;
    expect(response.status()).toBe(200);
    expect(response.request().headers()["x-emorapy-expected-principal"]).toBe(
      mayaId,
    );
    const receipt = (await response.json()).receipt;
    const db = await pool.query(
      `SELECT d.participant_user_id, d.decision, d.proposal_version, r.id,
        r.actor_user_id, r.command_type, r.target_id, r.idempotency_key
      FROM protocol_module_decisions d JOIN operation_receipts r ON r.id = d.operation_id
      WHERE d.fixture_namespace = $1 AND r.fixture_namespace = $1 AND d.module_id = $2`,
      [database.DEMO_FIXTURE_NAMESPACE, proposal.id],
    );
    expect(db.rowCount).toBe(1);
    expect(db.rows[0]).toMatchObject({
      participant_user_id: mayaId,
      id: receipt.operationId,
      actor_user_id: mayaId,
      decision: "accept",
      command_type: "perspective_exchange.decide",
      target_id: proposal.id,
      idempotency_key: response.request().headers()["idempotency-key"],
    });
    expect(receipt.commandType).toBe("perspective_exchange.decide");
    expect(Number(db.rows[0].proposal_version)).toBe(proposal.proposalVersion);
    const accepted = page
      .getByLabel("Your decision")
      .getByText("Your acceptance is saved privately.", { exact: true });
    await expect(accepted).toBeVisible();
    const fresh = (
      await (await maya.request.get(`/api/rooms/${initial.roomId}`)).json()
    ).data as RoomReadModel;
    const partner = (
      await (await daniel.request.get(`/api/rooms/${initial.roomId}`)).json()
    ).data as RoomReadModel;
    expect(fresh.perspectiveExchange).toMatchObject({
      id: proposal.id,
      actorDecision: "accept",
      status: "offered",
      stateVersion: heldRoom!.perspectiveExchange!.stateVersion,
      proposalVersion: heldRoom!.perspectiveExchange!.proposalVersion,
    });
    expect(fresh.roomVersion).toBe(heldRoom!.roomVersion);
    expect(partner.perspectiveExchange).toMatchObject({
      id: proposal.id,
      actorDecision: null,
      status: "offered",
    });
    expect(partner.perspectiveExchange?.availableActions).toContain(
      "accept_perspective_exchange",
    );
    await expect(page.locator("html")).not.toHaveAttribute(
      "data-authenticated-page-stale",
      "true",
    );
    releaseSave();
    await expect(
      agreement.getByText(
        "Your acceptance was saved separately. It does not reveal or create the other person's decision.",
        { exact: true },
      ),
    ).toHaveCount(1);
    console.log(
      JSON.stringify({
        heldDecision: heldRoom!.perspectiveExchange?.actorDecision,
        freshDecision: fresh.perspectiveExchange?.actorDecision,
        partnerDecision: partner.perspectiveExchange?.actorDecision,
        roomVersion: fresh.roomVersion,
        stateVersion: fresh.perspectiveExchange?.stateVersion,
        dbDecisionRows: db.rowCount,
        displayedAccept: await page
          .getByRole("button", { name: "Accept privately" })
          .isVisible(),
        displayedAccepted: await accepted.isVisible(),
      }),
    );
    await expect(accepted).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Accept privately" }),
    ).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Not now" })).toHaveCount(0);
  } finally {
    releaseSave();
    await Promise.all([maya.close(), daniel.close(), pool.end()]);
  }
});
