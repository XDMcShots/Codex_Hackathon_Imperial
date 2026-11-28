import { expect } from "@playwright/test";

import { test } from "./support/isolated-fictional-app";
import { Pool } from "pg";

import { startSession } from "./support/active-room";

test("[ACTIVE-085] recipient declines the exact saved proposal", async ({
  browser,
  isolatedFixture,
}) => {
  test.setTimeout(60_000);
  const { origin: baseURL, databaseUrl, namespace } = isolatedFixture;
  const pool = new Pool({ connectionString: databaseUrl });
  const maya = await browser.newContext({ baseURL });
  const daniel = await browser.newContext({ baseURL });
  const mayaPage = await maya.newPage();
  const page = await daniel.newPage();
  try {
    await Promise.all([
      startSession(mayaPage, "Maya"),
      startSession(page, "Daniel"),
    ]);
    const danielId = (await (await daniel.request.get("/api/me")).json()).data
      .id as string;
    const created = await maya.request.post("/api/relationships", {
      headers: { "Idempotency-Key": `active085_decline_${Date.now()}` },
      data: {
        inviteeUserId: danielId,
        neutralLabel: "Fictional saved decline terms",
        expiresAt: new Date(Date.now() + 8 * 86400000).toISOString(),
      },
    });
    expect(created.status()).toBe(200);
    const proposal = (await created.json()).data;
    await page.goto("/relationship");
    await expect(
      page.getByText("Fictional saved decline terms", { exact: true }),
    ).toBeVisible();
    let status = 0;
    let sent:
      | { proposalVersion: number; expectedVersion: number; decision: string }
      | undefined;
    let header: string | undefined;
    await page.route(
      `**/api/relationships/${proposal.id}/decisions`,
      async (route) => {
        sent = route.request().postDataJSON();
        header = route.request().headers()["x-emorapy-expected-principal"];
        const response = await route.fetch();
        status = response.status();
        await route.fulfill({ response });
      },
      { times: 1 },
    );
    await page
      .getByRole("button", { name: "Decline without a reason" })
      .click();
    await expect.poll(() => status).toBe(200);
    expect(header).toBe(danielId);
    expect(sent).toEqual({
      proposalVersion: proposal.version,
      expectedVersion: proposal.version,
      decision: "decline",
    });
    const decisions = await pool.query<{
      user_id: string;
      decision: string;
      proposal_version: string;
    }>(
      "select d.user_id, d.decision, d.proposal_version from relationship_proposal_decisions d join relationship_proposals p on p.id=d.proposal_id where p.id=$1 and p.fixture_namespace=$2",
      [proposal.id, namespace],
    );
    expect(decisions.rows).toHaveLength(1);
    expect(decisions.rows[0]).toMatchObject({
      user_id: danielId,
      decision: "decline",
    });
    expect(Number(decisions.rows[0]?.proposal_version)).toBe(proposal.version);
    const linked = await pool.query<{ count: string }>(
      "select count(*)::text as count from relationships where established_by_proposal_id=$1 and fixture_namespace=$2",
      [proposal.id, namespace],
    );
    expect(linked.rows[0]?.count).toBe("0");
    await expect(
      page.getByText("The proposal was declined. No reason was shared."),
    ).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "Waiting for Maya to confirm." }),
    ).toHaveCount(0);
    await expect(page.getByText(/result is unconfirmed/i)).toHaveCount(0);
  } finally {
    await Promise.all([maya.close(), daniel.close(), pool.end()]);
  }
});
