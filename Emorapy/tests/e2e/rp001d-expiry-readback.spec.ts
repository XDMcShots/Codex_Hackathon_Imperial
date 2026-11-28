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

async function shortenSessionExpiry(pool: Pool, sessionId: string) {
  const result = await pool.query<{ expires_at: Date }>(
    `update repair_plan_design_sessions
     set expires_at = created_at + interval '1 second'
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
  "RP-001D expiry readback proof requires the explicit contextual profile.",
);

test("[RP-001D][NFR-PRIV-001] reflects session expiry after a focused read", async ({
  baseURL,
  browser,
}) => {
  test.setTimeout(120_000);
  if (!baseURL) throw new Error("Playwright base URL is required.");
  if (!process.env.DATABASE_URL) throw new Error("Database URL is required.");

  const identity = `rp001d_expiry_readback_${Date.now()}`;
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
    await expect(
      mayaPage.getByRole("heading", { name: "Choose your private fit" }),
    ).toBeVisible();

    const beforeExpiry = await readDesign(mayaContext, caseId);
    const sessionId = beforeExpiry.data.currentSession?.id;
    if (!sessionId) throw new Error("Expected a current planning session.");
    const expiresAt = await shortenSessionExpiry(pool, sessionId);
    await new Promise((resolve) =>
      setTimeout(resolve, Math.max(750, expiresAt - Date.now() + 250)),
    );

    await mayaPage.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect(
      mayaPage.getByRole("heading", { name: "Choose your private fit" }),
    ).toHaveCount(0);
    await mayaPage
      .getByText("Earlier planning sessions", { exact: true })
      .click();
    await expect(
      mayaPage.getByText("Session expired", { exact: true }),
    ).toBeVisible();
    await expect(
      mayaPage.getByRole("button", {
        name: "Review the shared options privately",
      }),
    ).toBeVisible();
    await expect(
      mayaPage.getByRole("link", { name: "Continue ordinary conversation" }),
    ).toBeVisible();

    const afterExpiry = await readDesign(mayaContext, caseId);
    expect(afterExpiry.data.currentSession).toBeNull();
    expect(afterExpiry.data.history[0]?.state).toBe("expired");
    await expect(mayaPage.locator("body")).not.toContainText(
      "Your current choice is saved privately",
    );
  } finally {
    await pool.end();
    await mayaContext.close();
    await danielContext.close();
  }
});
