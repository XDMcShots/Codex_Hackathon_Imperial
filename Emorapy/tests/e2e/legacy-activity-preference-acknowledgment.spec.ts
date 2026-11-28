import { expect, test, type BrowserContext } from "@playwright/test";
import { Pool } from "pg";
import { attestTestDatabaseTarget } from "../../scripts/database/postgresql-major-attestation";
import { parseTestDatabaseEnvironment } from "../../src/server/config/database-environment";

import { createActiveRoom, startSession } from "./support/active-room";

type Envelope<T> = Readonly<{ data: T }>;

async function authorizeSharedFrame(
  mayaContext: BrowserContext,
  danielContext: BrowserContext,
  caseId: string,
  identity: string,
) {
  const roomResponse = await mayaContext.request.get(
    `/api/cases/${caseId}/room`,
  );
  expect(roomResponse.status()).toBe(200);
  const room = (await roomResponse.json()) as Envelope<{
    roomVersion: number;
    charter: { version: number };
  }>;
  const proposedResponse = await mayaContext.request.post(
    `/api/cases/${caseId}/charters`,
    {
      headers: { "Idempotency-Key": `${identity}_mention` },
      data: {
        mode: "mention",
        triggerIds: [],
        expectedRoomVersion: room.data.roomVersion,
        expectedEffectiveCharterVersion: room.data.charter.version,
        expectedPendingCharterVersion: null,
      },
    },
  );
  expect(proposedResponse.status()).toBe(200);
  const proposed = (await proposedResponse.json()) as Envelope<{
    roomVersion: number;
    charter: { version: number };
    pendingCharter: { version: number };
  }>;
  const approvedResponse = await danielContext.request.post(
    `/api/cases/${caseId}/charters/${proposed.data.pendingCharter.version}/decisions`,
    {
      headers: { "Idempotency-Key": `${identity}_mention_approve` },
      data: {
        decision: "approve",
        expectedRoomVersion: proposed.data.roomVersion,
        expectedEffectiveCharterVersion: proposed.data.charter.version,
        expectedPendingCharterVersion: proposed.data.pendingCharter.version,
      },
    },
  );
  expect(approvedResponse.status()).toBe(200);
  const approved = (await approvedResponse.json()) as Envelope<{
    roomVersion: number;
    charter: { version: number };
  }>;
  const frameResponse = await mayaContext.request.post(
    `/api/cases/${caseId}/frames/runs`,
    {
      headers: { "Idempotency-Key": `${identity}_shared_frame` },
      data: {
        expectedRoomVersion: approved.data.roomVersion,
        expectedCharterVersion: approved.data.charter.version,
      },
    },
  );
  expect(frameResponse.status()).toBe(200);
}

async function resolveAgreementStage(
  context: BrowserContext,
  caseId: string,
  identity: string,
) {
  const roomResponse = await context.request.get(`/api/cases/${caseId}/room`);
  expect(roomResponse.status()).toBe(200);
  const room = (await roomResponse.json()) as Envelope<{
    roomVersion: number;
    agreement: null;
    sharedFrame: { id: string; version: number; manifestHash: string };
  }>;
  const response = await context.request.post(
    `/api/cases/${caseId}/agreements/actions`,
    {
      headers: { "Idempotency-Key": `${identity}_skip_agreement` },
      data: {
        action: "skip",
        expectedRoomVersion: room.data.roomVersion,
        expectedLatestAgreementVersion: 0,
        sourceFrameId: room.data.sharedFrame.id,
        sourceFrameVersion: room.data.sharedFrame.version,
        sourceManifestHash: room.data.sharedFrame.manifestHash,
      },
    },
  );
  expect(response.status()).toBe(200);
}

async function openActivityPath(
  mayaContext: BrowserContext,
  danielContext: BrowserContext,
  identity: string,
) {
  const { caseId } = await createActiveRoom(
    mayaContext,
    danielContext,
    identity,
  );
  await authorizeSharedFrame(mayaContext, danielContext, caseId, identity);
  await resolveAgreementStage(mayaContext, caseId, identity);
  return caseId;
}

for (const scenario of ["no-receipt-no-commit", "real-commit"] as const) {
  test(`[ACTIVE-077] preference acknowledgment ${scenario}`, async ({
    browser,
    baseURL,
  }) => {
    test.setTimeout(120_000);
    if (
      !baseURL ||
      process.env.APP_ENV !== "test" ||
      process.env.MODEL_PROVIDER !== "fake"
    )
      throw new Error("Isolated fake environment required.");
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
      const mayaId = (await (await maya.request.get("/api/me")).json()).data.id;
      const danielId = (await (await daniel.request.get("/api/me")).json()).data
        .id;
      expect(mayaId).not.toBe(danielId);
      const identity = `activity_ack_${scenario.replaceAll("-", "_")}_${Date.now()}`;
      const caseId = await openActivityPath(maya, daniel, identity);
      const surfacePath = `/api/cases/${caseId}/repair-plan`;
      const preferencePath = `/api/cases/${caseId}/activity-preferences`;
      const initial = (await (await maya.request.get(surfacePath)).json()).data;
      const start = await maya.request.post(
        `/api/cases/${caseId}/activity-candidates`,
        {
          headers: { "Idempotency-Key": `${identity}_start` },
          data: initial.startContext,
        },
      );
      expect(start.status()).toBe(200);
      const activity = (await start.json()).data;
      const candidate = activity.candidates[0];
      await page.goto(`/cases/${caseId}/repair-plan`);
      const button = page
        .locator("article")
        .filter({
          has: page.getByRole("heading", {
            name: candidate.title,
            exact: true,
          }),
        })
        .last()
        .getByRole("button", { name: "Select privately" });
      await expect(button).toBeVisible();
      let postCount = 0;
      await page.route(`**${preferencePath}`, async (route) => {
        if (route.request().method() !== "POST") return route.continue();
        postCount++;
        if (scenario === "no-receipt-no-commit")
          return route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify({ data: null }),
          });
        await route.continue();
      });
      const responsePromise = page.waitForResponse(
        (r) =>
          r.request().method() === "POST" &&
          new URL(r.url()).pathname === preferencePath,
      );
      await button.click();
      const response = await responsePromise;
      expect(response.status()).toBe(200);
      expect(response.request().headers()["x-emorapy-expected-principal"]).toBe(
        mayaId,
      );
      const key = response.request().headers()["idempotency-key"];
      expect(key).toBeTruthy();
      const responseBody = await response.json();
      const dbReceipt = await pool.query(
        "SELECT id, actor_user_id, command_type, target_id, idempotency_key FROM operation_receipts WHERE fixture_namespace = $1 AND idempotency_key = $2",
        [database.DEMO_FIXTURE_NAMESPACE, key],
      );
      const prefs = await pool.query(
        "SELECT participant_user_id, candidate_id, operation_id FROM activity_preferences WHERE fixture_namespace = $1 AND round_id = $2 AND superseded_at IS NULL",
        [database.DEMO_FIXTURE_NAMESPACE, activity.id],
      );
      const mayaAfter = (await (await maya.request.get(surfacePath)).json())
        .data.activity;
      const danielAfter = (await (await daniel.request.get(surfacePath)).json())
        .data.activity;
      expect(danielAfter.actorPreference).toBeNull();
      expect(postCount).toBe(1);
      const saved = page.getByText(
        "Your response was saved privately. No partner choice, timing, or reason is shown.",
      );
      const unknown = page.getByText(
        "The result is unconfirmed. Keep this page open and do not repeat the action.",
      );
      await expect(saved.or(unknown)).toBeVisible();
      if (scenario === "no-receipt-no-commit") {
        expect(responseBody).toEqual({ data: null });
        expect(dbReceipt.rowCount).toBe(0);
        expect(prefs.rowCount).toBe(0);
        expect(mayaAfter.actorPreference).toBeNull();
        console.log(
          JSON.stringify({
            scenario,
            receiptRows: dbReceipt.rowCount,
            preferenceRows: prefs.rowCount,
            displayedSaved: await saved.isVisible(),
            displayedUnknown: await unknown.isVisible(),
            postCount,
          }),
        );
        await expect(unknown).toBeVisible();
        await expect(saved).toHaveCount(0);
        await expect(button).toBeDisabled();
      } else {
        expect(dbReceipt.rowCount).toBe(1);
        expect(dbReceipt.rows[0]).toMatchObject({
          id: responseBody.receipt.operationId,
          actor_user_id: mayaId,
          command_type: "activity.preference",
          target_id: activity.id,
          idempotency_key: key,
        });
        expect(prefs.rowCount).toBe(1);
        expect(prefs.rows[0]).toMatchObject({
          participant_user_id: mayaId,
          candidate_id: candidate.id,
          operation_id: responseBody.receipt.operationId,
        });
        expect(mayaAfter.actorPreference.candidateId).toBe(candidate.id);
        await expect(saved).toBeVisible();
        console.log(
          JSON.stringify({
            scenario,
            receiptRows: dbReceipt.rowCount,
            preferenceRows: prefs.rowCount,
            matchedReceipt: true,
            danielPreference: danielAfter.actorPreference,
            postCount,
          }),
        );
      }
    } finally {
      await Promise.all([maya.close(), daniel.close(), pool.end()]);
    }
  });
}
