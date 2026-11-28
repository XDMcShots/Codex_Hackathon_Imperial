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

for (const scenario of [
  "supersede",
  "no_race",
  "invalid",
  "hidden",
  "denied",
] as const) {
  test(`[ACTIVE-076] expiry refresh ${scenario}`, async ({
    baseURL,
    browser,
  }) => {
    test.setTimeout(120_000);
    if (!baseURL || !process.env.DATABASE_URL)
      throw new Error("An isolated test URL and database are required.");
    const identity = `rp_expiry_guard_${scenario}_${Date.now()}`;
    const maya = await browser.newContext({ baseURL });
    const daniel = await browser.newContext({ baseURL });
    const page = await maya.newPage();
    const partner = await daniel.newPage();
    const pool = new Pool({ connectionString: process.env.DATABASE_URL });
    let releaseFirst = () => {};
    let releaseNavigation = () => {};
    try {
      await Promise.all([
        startSession(page, "Maya"),
        startSession(partner, "Daniel"),
      ]);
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
      const expiresAt = await setSessionExpiryFromNow(pool, sessionId);
      await page.reload();
      await expect(
        page.getByRole("heading", { name: "Choose your private fit" }),
      ).toBeVisible();
      await page.bringToFront();
      let designReads = 0;
      let guardReads = 0;
      let markFirst = () => {};
      const firstSeen = new Promise<void>((resolve) => {
        markFirst = resolve;
      });
      const firstRelease = new Promise<void>((resolve) => {
        releaseFirst = resolve;
      });
      page.on("request", (request) => {
        if (
          request.method() === "GET" &&
          new URL(request.url()).pathname ===
            `/api/cases/${caseId}/repair-plan-design`
        )
          designReads += 1;
      });
      if (scenario !== "no_race") {
        await page.route("**/api/me", async (route) => {
          guardReads += 1;
          if (guardReads !== 1) return route.continue();
          const response = await route.fetch();
          markFirst();
          await firstRelease;
          await route.fulfill({ response }).catch(() => undefined);
        });
        await page.evaluate(() =>
          window.dispatchEvent(new PopStateEvent("popstate")),
        );
        await firstSeen;
        await expect
          .poll(() =>
            page.evaluate(() =>
              document.documentElement.getAttribute(
                "data-authenticated-page-stale",
              ),
            ),
          )
          .toBe("true");
        await expect
          .poll(() => Date.now(), { timeout: 15_000 })
          .toBeGreaterThan(expiresAt + 400);
        expect(designReads).toBe(0);
        if (scenario === "invalid" || scenario === "hidden") {
          await page.evaluate((state) => {
            if (state === "invalid") {
              document.documentElement.setAttribute(
                "data-authenticated-principal-invalid",
                "true",
              );
              document.documentElement.removeAttribute(
                "data-authenticated-principal-invalid",
              );
            } else {
              Object.defineProperty(document, "visibilityState", {
                configurable: true,
                value: "hidden",
              });
              document.dispatchEvent(new Event("visibilitychange"));
            }
          }, scenario);
          releaseFirst();
          await page.waitForTimeout(1_000);
          expect(designReads).toBe(0);
          return;
        }
        if (scenario === "denied") {
          const navigationGate = new Promise<void>((resolve) => {
            releaseNavigation = resolve;
          });
          let navigationStarted = false;
          await page.route(`**/cases/${caseId}/repair-plan`, async (route) => {
            if (!route.request().isNavigationRequest()) return route.continue();
            navigationStarted = true;
            await navigationGate;
            await route.continue().catch(() => undefined);
          });
          const switched = await maya.request.post("/api/demo/session", {
            data: { fictionalPrincipalKey: "daniel" },
          });
          expect(switched.status()).toBe(200);
          const denial = page.waitForResponse(
            (response) =>
              response.request().method() === "GET" &&
              new URL(response.url()).pathname ===
                `/api/cases/${caseId}/repair-plan-design`,
          );
          releaseFirst();
          expect((await denial).status()).toBe(401);
          await expect.poll(() => navigationStarted).toBe(true);
          expect(designReads).toBe(1);
          return;
        }
        await page.evaluate(() =>
          window.dispatchEvent(new PopStateEvent("popstate")),
        );
        await expect.poll(() => guardReads).toBeGreaterThanOrEqual(2);
        await expect
          .poll(() =>
            page.evaluate(() =>
              document.documentElement.hasAttribute(
                "data-authenticated-page-stale",
              ),
            ),
          )
          .toBe(false);
        releaseFirst();
        await page.waitForTimeout(1_000);
        const authority = await readDesign(maya, caseId);
        expect(authority.data.currentSession).toBeNull();
        expect(authority.data.history[0]?.state).toBe("expired");
        console.log(
          JSON.stringify({
            scenario,
            guardReads,
            designReads,
            sessionState: authority.data.history[0]?.state,
          }),
        );
      }
      await expect(
        page.getByRole("heading", { name: "Choose your private fit" }),
      ).toHaveCount(0, {
        timeout: Math.max(5_000, expiresAt - Date.now() + 8_000),
      });
      await page
        .getByText("Earlier planning sessions", { exact: true })
        .click();
      await expect(
        page.getByText("Session expired", { exact: true }),
      ).toBeVisible();
      expect(designReads).toBe(1);
    } finally {
      releaseFirst();
      releaseNavigation();
      await Promise.all([pool.end(), maya.close(), daniel.close()]);
    }
  });
}
