import { expect } from "@playwright/test";

import { test } from "./support/isolated-fictional-app";
import { Pool } from "pg";

import { startSession } from "./support/active-room";

test("[ACTIVE-085] confirmed decision with inconsistent overview terms requires reload", async ({
  browser,
  isolatedFixture,
}) => {
  test.setTimeout(60_000);
  const { origin: baseURL, databaseUrl, namespace } = isolatedFixture;
  const pool = new Pool({ connectionString: databaseUrl });
  const maya = await browser.newContext({ baseURL });
  const daniel = await browser.newContext({ baseURL });
  const page = await daniel.newPage();
  try {
    await Promise.all([
      startSession(await maya.newPage(), "Maya"),
      startSession(page, "Daniel"),
    ]);
    const danielId = (await (await daniel.request.get("/api/me")).json()).data
      .id as string;
    const created = await maya.request.post("/api/relationships", {
      headers: { "Idempotency-Key": `inconsistent_overview_${Date.now()}` },
      data: {
        inviteeUserId: danielId,
        neutralLabel: "Fictional confirmed proposal",
        expiresAt: "2099-08-01T12:34:56.789Z",
      },
    });
    expect(created.status()).toBe(200);
    const proposal = (await created.json()).data;
    const first = await maya.request.post(
      `/api/relationships/${proposal.id}/decisions`,
      {
        data: {
          proposalVersion: proposal.version,
          expectedVersion: proposal.version,
          decision: "accept",
        },
      },
    );
    expect(first.status()).toBe(200);
    await page.goto("/relationship");
    await expect(
      page.getByRole("button", { name: "Confirm request" }),
    ).toBeEnabled();
    let overviewStatus = 0;
    await page.route(
      "**/api/relationships",
      async (route) => {
        const actual = await route.fetch();
        overviewStatus = actual.status();
        expect(overviewStatus).toBe(200);
        const real = await actual.json();
        expect(real.data.proposal.id).toBe(proposal.id);
        expect(real.data.proposal.status).toBe("confirmed");
        expect(real.data.proposal.neutralLabel).toBe(
          "Fictional confirmed proposal",
        );
        expect(real.data.lifecycle.status).toBe("linked");
        await route.fulfill({
          status: 200,
          json: {
            ...real,
            data: {
              ...real.data,
              proposal: {
                ...real.data.proposal,
                neutralLabel: "Fictional inconsistent overview terms",
              },
            },
          },
        });
      },
      { times: 1 },
    );
    const decision = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response.url().endsWith(`/api/relationships/${proposal.id}/decisions`),
    );
    await page.getByRole("button", { name: "Confirm request" }).click();
    expect((await decision).status()).toBe(200);
    await expect.poll(() => overviewStatus).toBe(200);
    const committed = await pool.query<{
      status: string;
      decisions: string;
      links: string;
    }>(
      `select p.status, (select count(*)::text from relationship_proposal_decisions d where d.proposal_id=p.id and d.decision='accept') as decisions,
       (select count(*)::text from relationships r where r.established_by_proposal_id=p.id and r.fixture_namespace=p.fixture_namespace) as links
       from relationship_proposals p where p.id=$1 and p.fixture_namespace=$2`,
      [proposal.id, namespace],
    );
    expect(committed.rows[0]).toEqual({
      status: "confirmed",
      decisions: "2",
      links: "1",
    });
    await expect(
      page.getByText(
        "Your confirmation was recorded. The current connection status could not be verified",
        { exact: false },
      ),
    ).toBeVisible();
    await expect(
      page.getByRole("link", { name: "Reload relationship" }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Create proposal" }),
    ).toHaveCount(0);
    await expect(
      page.getByRole("heading", { name: "No connection is available." }),
    ).toHaveCount(0);
    await expect(
      page.getByRole("heading", { name: "Waiting for Maya to confirm." }),
    ).toHaveCount(0);
  } finally {
    await Promise.all([maya.close(), daniel.close(), pool.end()]);
  }
});
