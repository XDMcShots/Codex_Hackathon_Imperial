import { expect } from "@playwright/test";

import { test } from "./support/isolated-fictional-app";
import { Pool } from "pg";

import { startSession } from "./support/active-room";

test("[ACTIVE-085] recipient sees saved terms without editable proposal fields", async ({
  browser,
  isolatedFixture,
}) => {
  test.setTimeout(60_000);
  const { origin: baseURL, databaseUrl, namespace } = isolatedFixture;
  const pool = new Pool({ connectionString: databaseUrl });
  const maya = await browser.newContext({ baseURL });
  const daniel = await browser.newContext({ baseURL });
  const danielPage = await daniel.newPage();
  try {
    await Promise.all([
      startSession(await maya.newPage(), "Maya"),
      startSession(danielPage, "Daniel"),
    ]);
    const mayaId = (await (await maya.request.get("/api/me")).json()).data
      .id as string;
    const danielId = (await (await daniel.request.get("/api/me")).json()).data
      .id as string;
    const savedLabel = "Fictional saved relationship terms";
    const savedExpiry = "2099-08-01T12:34:56.789Z";
    const created = await maya.request.post("/api/relationships", {
      headers: { "Idempotency-Key": `linking_terms_${Date.now()}` },
      data: {
        inviteeUserId: danielId,
        neutralLabel: savedLabel,
        expiresAt: savedExpiry,
      },
    });
    expect(created.status()).toBe(200);
    const proposal = (await created.json()).data;
    expect(proposal.neutralLabel).toBe(savedLabel);
    expect(proposal.expiresAt).toBe(savedExpiry);
    const firstAcceptance = await maya.request.post(
      `/api/relationships/${proposal.id}/decisions`,
      {
        data: {
          proposalVersion: proposal.version,
          expectedVersion: proposal.version,
          decision: "accept",
        },
      },
    );
    expect(firstAcceptance.status()).toBe(200);
    expect((await firstAcceptance.json()).data.status).toBe("accepted_by_one");
    let decisionPosts = 0;
    await danielPage.route(
      `**/api/relationships/${proposal.id}/decisions`,
      async (route) => {
        if (route.request().method() === "POST") decisionPosts += 1;
        await route.continue();
      },
    );
    await danielPage.goto("/relationship");
    const saved = danielPage.getByRole("region", { name: "Saved proposal" });
    await expect(saved).toBeVisible();
    await expect(saved.getByText(savedLabel, { exact: true })).toBeVisible();
    await expect(saved.getByText(savedExpiry, { exact: true })).toBeVisible();
    await expect(
      danielPage.getByLabel("Neutral relationship label"),
    ).toHaveCount(0);
    await expect(danielPage.getByLabel("Proposal expires on")).toHaveCount(0);
    await expect(
      danielPage.getByRole("button", { name: "Save changes" }),
    ).toHaveCount(0);
    await expect(
      danielPage.getByRole("button", { name: "Confirm request" }),
    ).toBeEnabled();

    const versions = await pool.query<{
      version: string;
      neutral_label: string;
      expires_at: Date;
    }>(
      `select v.version, v.neutral_label, v.expires_at from relationship_proposal_versions v
       join relationship_proposals p on p.id=v.proposal_id
       where v.proposal_id=$1 and p.fixture_namespace=$2 order by v.version`,
      [proposal.id, namespace],
    );
    const decisions = await pool.query<{
      user_id: string;
      proposal_version: string;
      decision: string;
    }>(
      `select d.user_id, d.proposal_version, d.decision from relationship_proposal_decisions d
       join relationship_proposals p on p.id=d.proposal_id
       where d.proposal_id=$1 and p.fixture_namespace=$2`,
      [proposal.id, namespace],
    );
    const links = await pool.query<{ count: string }>(
      `select count(*)::text as count from relationships where established_by_proposal_id=$1 and fixture_namespace=$2`,
      [proposal.id, namespace],
    );
    expect(versions.rows).toHaveLength(1);
    expect(Number(versions.rows[0]?.version)).toBe(proposal.version);
    expect(versions.rows[0]?.neutral_label).toBe(savedLabel);
    expect(versions.rows[0]?.expires_at.toISOString()).toBe(savedExpiry);
    expect(decisions.rows).toHaveLength(1);
    expect(decisions.rows[0]?.user_id).toBe(mayaId);
    expect(decisions.rows[0]?.decision).toBe("accept");
    expect(Number(decisions.rows[0]?.proposal_version)).toBe(proposal.version);
    expect(decisions.rows.some((row) => row.user_id === danielId)).toBe(false);
    expect(links.rows[0]?.count).toBe("0");
    expect(decisionPosts).toBe(0);
  } finally {
    await Promise.all([maya.close(), daniel.close(), pool.end()]);
  }
});
