import { expect, test, type BrowserContext } from "@playwright/test";
import { Client } from "pg";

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

for (const scenario of ["switch", "same-actor"] as const) {
  test(`[legacy Activity] ${scenario} mounted principal`, async ({
    baseURL,
    browser,
  }) => {
    test.setTimeout(120_000);
    if (
      !baseURL ||
      !process.env.DATABASE_URL ||
      !process.env.DEMO_FIXTURE_NAMESPACE
    )
      throw new Error("Isolated local test configuration required");
    const maya = await browser.newContext({ baseURL });
    const mayaIndependent = await browser.newContext({ baseURL });
    const daniel = await browser.newContext({ baseURL });
    const page = await maya.newPage();
    const db = new Client({ connectionString: process.env.DATABASE_URL });
    try {
      await db.connect();
      await Promise.all([
        startSession(page, "Maya"),
        startSession(await mayaIndependent.newPage(), "Maya"),
        startSession(await daniel.newPage(), "Daniel"),
      ]);
      const mayaId = (
        await (await mayaIndependent.request.get("/api/me")).json()
      ).data.id;
      const danielId = (await (await daniel.request.get("/api/me")).json()).data
        .id;
      expect(mayaId).not.toBe(danielId);
      const identity = `legacy_switch_${scenario}_${Date.now()}`;
      const caseId = await openActivityPath(maya, daniel, identity);
      const surfacePath = `/api/cases/${caseId}/repair-plan`;
      const preferencePath = `/api/cases/${caseId}/activity-preferences`;
      const initial = (await (await maya.request.get(surfacePath)).json()).data;
      expect(initial.startContext).toBeTruthy();
      const started = await maya.request.post(
        `/api/cases/${caseId}/activity-candidates`,
        {
          headers: { "Idempotency-Key": `${identity}_start` },
          data: initial.startContext,
        },
      );
      expect(started.status()).toBe(200);
      const activity = (await started.json()).data;
      const [candidateA, candidateB] = activity.candidates;
      expect(candidateA.id).not.toBe(candidateB.id);
      const selected = await daniel.request.post(preferencePath, {
        headers: { "Idempotency-Key": `${identity}_daniel_a` },
        data: {
          expectedRoundVersion: activity.version,
          expectedCatalogVersion: activity.catalogVersion,
          preference: "select",
          candidateId: candidateA.id,
        },
      });
      expect(selected.status()).toBe(200);
      await page.addInitScript(() => {
        const counts = {
          focus: 0,
          visibilitychange: 0,
          pageshow: 0,
          popstate: 0,
        };
        Object.assign(window, { testLegacyGuardEvents: counts });
        for (const type of ["focus", "pageshow", "popstate"] as const)
          window.addEventListener(type, () => counts[type]++);
        document.addEventListener(
          "visibilitychange",
          () => counts.visibilitychange++,
        );
      });
      await page.goto(`/cases/${caseId}/repair-plan`);
      await expect(page.locator("html")).toHaveAttribute(
        "data-authenticated-page-freshness-ready",
        "true",
      );
      await expect(page.locator("html")).not.toHaveAttribute(
        "data-authenticated-page-stale",
        "true",
      );
      await expect(
        page.getByText("No preference saved yet.", { exact: false }),
      ).toBeVisible();
      const beforeMaya = (
        await (await mayaIndependent.request.get(surfacePath)).json()
      ).data.activity;
      const beforeDaniel = (
        await (await daniel.request.get(surfacePath)).json()
      ).data.activity;
      expect(beforeMaya.actorPreference).toBeNull();
      expect(beforeDaniel.actorPreference.candidateId).toBe(candidateA.id);
      expect(beforeMaya.version).toBe(beforeDaniel.version);
      const guardBefore = await page.evaluate(() => ({
        ...(
          window as unknown as { testLegacyGuardEvents: Record<string, number> }
        ).testLegacyGuardEvents,
      }));
      let guardRequests = 0;
      page.on("request", (request) => {
        if (new URL(request.url()).pathname === "/api/me") guardRequests++;
      });
      if (scenario === "switch") {
        const switched = await maya.request.post("/api/demo/session", {
          data: { fictionalPrincipalKey: "daniel" },
        });
        expect(switched.status()).toBe(200);
      }
      const browserActor = (await (await maya.request.get("/api/me")).json())
        .data.id;
      expect(browserActor).toBe(scenario === "switch" ? danielId : mayaId);
      const submitted = page.waitForResponse(
        (response) =>
          response.request().method() === "POST" &&
          new URL(response.url()).pathname === preferencePath,
      );
      const card = page
        .locator("article")
        .filter({
          has: page.getByRole("heading", {
            name: candidateB.title,
            exact: true,
          }),
        })
        .last();
      await card.getByRole("button", { name: "Select privately" }).click();
      const result = await submitted;
      expect(result.request().headers()["x-emorapy-expected-principal"]).toBe(
        mayaId,
      );
      expect(result.status()).toBe(scenario === "switch" ? 401 : 200);
      if (scenario === "switch") {
        const operation = await db.query(
          "SELECT id FROM operation_receipts WHERE idempotency_key = $1 AND fixture_namespace = $2",
          [
            result.request().headers()["idempotency-key"],
            process.env.DEMO_FIXTURE_NAMESPACE,
          ],
        );
        expect(operation.rowCount).toBe(0);
      } else {
        const receipt = (await result.json()).receipt;
        expect(receipt.commandType).toBe("activity.preference");
        const operation = await db.query(
          "SELECT actor_user_id, command_type FROM operation_receipts WHERE id = $1 AND fixture_namespace = $2",
          [receipt.operationId, process.env.DEMO_FIXTURE_NAMESPACE],
        );
        expect(operation.rowCount).toBe(1);
        expect(operation.rows[0].actor_user_id).toBe(mayaId);
      }
      const afterMaya = (
        await (await mayaIndependent.request.get(surfacePath)).json()
      ).data.activity;
      const afterDaniel = (await (await daniel.request.get(surfacePath)).json())
        .data.activity;
      if (scenario === "switch") {
        expect(afterMaya.actorPreference).toBeNull();
        expect(afterDaniel.actorPreference.candidateId).toBe(candidateA.id);
      } else {
        expect(afterMaya.actorPreference.candidateId).toBe(candidateB.id);
        expect(afterDaniel.actorPreference.candidateId).toBe(candidateA.id);
      }
      if (scenario === "same-actor") {
        const guardAfter = await page.evaluate(() => ({
          ...(
            window as unknown as {
              testLegacyGuardEvents: Record<string, number>;
            }
          ).testLegacyGuardEvents,
        }));
        expect(guardAfter).toEqual(guardBefore);
        expect(guardRequests).toBe(0);
      }
    } finally {
      await db.end();
      await Promise.all([
        maya.close(),
        mayaIndependent.close(),
        daniel.close(),
      ]);
    }
  });
}
