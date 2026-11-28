import { Pool } from "pg";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";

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

async function shortenSessionExpiry(pool: Pool, sessionId: string) {
  const result = await pool.query<{ expires_at: Date }>(
    `update repair_plan_design_sessions
     set expires_at = now() + interval '2 seconds'
     where id = $1
     returning expires_at`,
    [sessionId],
  );
  expect(result.rowCount).toBe(1);
  const expiresAt = result.rows[0]?.expires_at;
  if (!expiresAt) throw new Error("Expected the session expiry update.");
  return expiresAt.getTime();
}

async function setVisibility(page: Page, state: "hidden" | "visible") {
  await page.evaluate((nextState) => {
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      value: nextState,
    });
    Object.defineProperty(document, "hidden", {
      configurable: true,
      value: nextState === "hidden",
    });
    document.dispatchEvent(new Event("visibilitychange"));
  }, state);
}

test.skip(
  process.env.REPAIR_PLAN_CO_DESIGN_V1 !== "contextual",
  "RP-001D hidden expiry proof requires the explicit contextual profile.",
);

test("[RP-001D][NFR-PRIV-001] suspends expiry reads while hidden and refreshes on return", async ({
  baseURL,
  browser,
}) => {
  test.setTimeout(120_000);
  if (!baseURL) throw new Error("Playwright base URL is required.");
  if (!process.env.DATABASE_URL) throw new Error("Database URL is required.");

  const identity = `rp001d_hidden_expiry_${Date.now()}`;
  const mayaContext = await browser.newContext({ baseURL });
  const danielContext = await browser.newContext({ baseURL });
  const mayaPage = await mayaContext.newPage();
  const danielPage = await danielContext.newPage();
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });

  try {
    await Promise.all([
      startSession(mayaPage, "Maya"),
      startSession(danielPage, "Daniel"),
    ]);
    const { caseId } = await createActiveRoom(
      mayaContext,
      danielContext,
      identity,
      { neutralTopic: "A communication difficulty" },
    );
    await authorizeSharedFrame(mayaContext, danielContext, caseId, identity);
    await skipAgreement(mayaContext, caseId, identity);

    await mayaPage.goto(`/cases/${caseId}/repair-plan`);
    await mayaPage
      .getByRole("button", { name: "Review the shared options privately" })
      .click();
    const fitHeading = mayaPage.getByRole("heading", {
      name: "Choose your private fit",
    });
    await expect(fitHeading).toBeVisible();

    const beforeExpiry = await readDesign(mayaContext, caseId);
    const sessionId = beforeExpiry.data.currentSession?.id;
    if (!sessionId) throw new Error("Expected a current planning session.");
    const expiresAt = await shortenSessionExpiry(pool, sessionId);

    await mayaPage.reload();
    await expect(fitHeading).toBeVisible();

    let designReads = 0;
    await mayaPage.route(
      `**/api/cases/${caseId}/repair-plan-design`,
      async (route) => {
        if (route.request().method() === "GET") designReads += 1;
        await route.continue();
      },
    );

    await setVisibility(mayaPage, "hidden");
    await mayaPage.waitForTimeout(
      Math.max(3_000, expiresAt - Date.now() + 1_000),
    );
    expect(designReads).toBe(0);
    await expect(fitHeading).toBeVisible();

    await setVisibility(mayaPage, "visible");
    await expect.poll(() => designReads).toBeGreaterThan(0);
    await expect(fitHeading).toHaveCount(0);

    const afterExpiry = await readDesign(mayaContext, caseId);
    expect(afterExpiry.data.currentSession).toBeNull();
    expect(afterExpiry.data.history[0]?.state).toBe("expired");
  } finally {
    await pool.end();
    await mayaContext.close();
    await danielContext.close();
  }
});
