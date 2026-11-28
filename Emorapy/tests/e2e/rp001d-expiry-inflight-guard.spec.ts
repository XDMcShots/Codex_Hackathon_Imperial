import { Pool } from "pg";
import { expect, test, type BrowserContext } from "@playwright/test";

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

async function skipAgreement(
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

async function readDesign(context: BrowserContext, caseId: string) {
  const response = await context.request.get(
    `/api/cases/${caseId}/repair-plan-design`,
  );
  expect(response.status()).toBe(200);
  return (await response.json()) as Envelope<{
    currentSession: { id: string; state: string } | null;
    history: readonly { state: string }[];
  }>;
}

async function setSessionExpiryFromNow(pool: Pool, sessionId: string) {
  const result = await pool.query<{ expires_at: Date }>(
    `update repair_plan_design_sessions
     set expires_at = now() + interval '8 seconds'
     where id = $1
     returning expires_at`,
    [sessionId],
  );
  expect(result.rowCount).toBe(1);
  const expiresAt = result.rows[0]?.expires_at;
  if (!expiresAt) throw new Error("Expected the session expiry update.");
  return expiresAt.getTime();
}

test.skip(
  process.env.REPAIR_PLAN_CO_DESIGN_V1 !== "contextual",
  "RP-001D unattended expiry proof requires the explicit contextual profile.",
);

for (const supersede of [true, false]) {
  test(`[ACTIVE-076] an in-flight expiry read ${supersede ? "survives a later page guard" : "updates the same actor normally"}`, async ({
    baseURL,
    browser,
  }) => {
    test.setTimeout(120_000);
    if (!baseURL || !process.env.DATABASE_URL)
      throw new Error("An isolated test URL and database are required.");
    const identity = `rp_expiry_inflight_${supersede}_${Date.now()}`;
    const maya = await browser.newContext({ baseURL });
    const daniel = await browser.newContext({ baseURL });
    const page = await maya.newPage();
    const partner = await daniel.newPage();
    const pool = new Pool({ connectionString: process.env.DATABASE_URL });
    let releaseFirst = () => {};
    try {
      await Promise.all([
        startSession(page, "Maya"),
        startSession(partner, "Daniel"),
      ]);
      const mayaId = (await (await maya.request.get("/api/me")).json()).data
        .id as string;
      const { caseId } = await createActiveRoom(maya, daniel, identity, {
        neutralTopic: "A communication difficulty",
      });
      await authorizeSharedFrame(maya, daniel, caseId, identity);
      await skipAgreement(maya, caseId, identity);
      await page.goto(`/cases/${caseId}/repair-plan`);
      await page
        .getByRole("button", { name: "Review the shared options privately" })
        .click();
      await expect(
        page.getByRole("heading", { name: "Choose your private fit" }),
      ).toBeVisible();
      const initial = await readDesign(maya, caseId);
      const sessionId = initial.data.currentSession?.id;
      if (!sessionId) throw new Error("Expected a current planning session.");
      await setSessionExpiryFromNow(pool, sessionId);
      await page.reload();
      await expect(
        page.getByRole("heading", { name: "Choose your private fit" }),
      ).toBeVisible();
      await page.bringToFront();
      let captured = false;
      let readsAfterCapture = 0;
      let markCaptured = () => {};
      const firstCaptured = new Promise<void>((resolve) => {
        markCaptured = resolve;
      });
      const firstRelease = new Promise<void>((resolve) => {
        releaseFirst = resolve;
      });
      await page.route(
        `**/api/cases/${caseId}/repair-plan-design`,
        async (route) => {
          if (route.request().method() !== "GET") return route.continue();
          if (captured) {
            readsAfterCapture += 1;
            return route.continue();
          }
          const response = await route.fetch();
          expect(response.status()).toBe(200);
          const body = await response.json();
          if (
            body.data?.currentSession !== null ||
            body.data?.history?.[0]?.state !== "expired"
          ) {
            return route.fulfill({ response, json: body });
          }
          captured = true;
          markCaptured();
          await firstRelease;
          await route.fulfill({ response, json: body }).catch(() => undefined);
        },
      );
      await firstCaptured;
      const actual = await readDesign(maya, caseId);
      expect(actual.data.currentSession).toBeNull();
      expect(actual.data.history[0]?.state).toBe("expired");
      if (supersede) {
        const guard = page.waitForResponse(
          (response) =>
            response.request().method() === "GET" &&
            new URL(response.url()).pathname === "/api/me",
        );
        await page.evaluate(() =>
          window.dispatchEvent(new PopStateEvent("popstate")),
        );
        const guardResponse = await guard;
        expect(guardResponse.status()).toBe(200);
        expect((await guardResponse.json()).data.id).toBe(mayaId);
        await expect
          .poll(() =>
            page.evaluate(() =>
              document.documentElement.hasAttribute(
                "data-authenticated-page-stale",
              ),
            ),
          )
          .toBe(false);
      }
      const released = page.waitForResponse(
        (response) =>
          response.request().method() === "GET" &&
          new URL(response.url()).pathname ===
            `/api/cases/${caseId}/repair-plan-design`,
      );
      releaseFirst();
      expect((await released).status()).toBe(200);
      if (supersede)
        await expect.poll(() => readsAfterCapture, { timeout: 4_000 }).toBe(1);
      await expect(
        page.getByRole("heading", { name: "Choose your private fit" }),
      ).toHaveCount(0, { timeout: 4_000 });
      await page
        .getByText("Earlier planning sessions", { exact: true })
        .click();
      await expect(
        page.getByText("Session expired", { exact: true }),
      ).toBeVisible();
      // Observe the settled UI for delayed duplicate expiry reads as well.
      await page.waitForTimeout(1_500);
      expect(readsAfterCapture).toBe(supersede ? 1 : 0);
    } finally {
      releaseFirst();
      await Promise.all([pool.end(), maya.close(), daniel.close()]);
    }
  });
}
