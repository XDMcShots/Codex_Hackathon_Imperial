import { expect, type Browser } from "@playwright/test";
import { Pool } from "pg";

import type { RelationshipProposalReadModel } from "@/shared/contracts/relationship";
import { startSession } from "./support/active-room";
import { test } from "./support/isolated-fictional-app";

const savedLabel = "Fictional saved relationship terms";
const savedExpiry = "2099-08-01T12:34:56.789Z";
const editedLabel = "Fictional updated relationship terms";

async function setup(browser: Browser, baseURL: string, key: string) {
  const maya = await browser.newContext({ baseURL });
  const daniel = await browser.newContext({ baseURL });
  const mayaPage = await maya.newPage();
  const danielPage = await daniel.newPage();
  await Promise.all([
    startSession(mayaPage, "Maya"),
    startSession(danielPage, "Daniel"),
  ]);
  const danielId = (await (await daniel.request.get("/api/me")).json()).data
    .id as string;
  const response = await maya.request.post("/api/relationships", {
    headers: { "Idempotency-Key": `visible_terms_${key}_${Date.now()}` },
    data: {
      inviteeUserId: danielId,
      neutralLabel: savedLabel,
      expiresAt: savedExpiry,
    },
  });
  expect(response.status()).toBe(200);
  const proposal = (await response.json())
    .data as RelationshipProposalReadModel;
  expect(proposal.neutralLabel).toBe(savedLabel);
  expect(proposal.expiresAt).toBe(savedExpiry);
  expect(proposal.acceptanceCount).toBe(0);
  return { maya, daniel, mayaPage, danielPage, proposal };
}

test("[ACTIVE-085] recipient sees exact saved terms and cannot edit them", async ({
  browser,
  isolatedFixture: { origin: url },
}) => {
  test.setTimeout(60_000);
  const { maya, daniel, danielPage, proposal } = await setup(
    browser,
    url,
    "recipient",
  );
  try {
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
      danielPage.getByRole("button", { name: "Confirm request" }),
    ).toBeEnabled();
    const decision = danielPage.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname ===
          `/api/relationships/${proposal.id}/decisions`,
    );
    await danielPage.getByRole("button", { name: "Confirm request" }).click();
    const result = await decision;
    expect(result.status()).toBe(200);
    const accepted = (await result.json())
      .data as RelationshipProposalReadModel;
    expect(accepted.version).toBe(proposal.version);
    expect(accepted.neutralLabel).toBe(savedLabel);
    expect(accepted.expiresAt).toBe(savedExpiry);
    expect(accepted.acceptanceCount).toBe(1);
    expect(accepted.relationshipId).toBeNull();
  } finally {
    await Promise.all([maya.close(), daniel.close()]);
  }
});

test("[ACTIVE-085] initiator dirty and pending edits cannot be confirmed; both accept saved version", async ({
  browser,
  isolatedFixture: { origin: url, databaseUrl },
}) => {
  test.setTimeout(60_000);
  const pool = new Pool({ connectionString: databaseUrl });
  const { maya, daniel, mayaPage, danielPage, proposal } = await setup(
    browser,
    url,
    "initiator",
  );
  let releaseSave = () => {};
  try {
    await mayaPage.goto("/relationship");
    const label = mayaPage.getByLabel("Neutral relationship label");
    const date = mayaPage.getByLabel("Proposal expires on");
    const confirm = mayaPage.getByRole("button", { name: "Confirm request" });
    const decline = mayaPage.getByRole("button", {
      name: "Decline without a reason",
    });
    await expect(confirm).toBeEnabled();
    await label.fill(editedLabel);
    await expect(confirm).toBeDisabled();
    await expect(decline).toBeDisabled();
    await mayaPage.getByRole("button", { name: "Discard changes" }).click();
    await expect(label).toHaveValue(savedLabel);
    await expect(confirm).toBeEnabled();
    await date.fill("2099-08-02");
    await expect(confirm).toBeDisabled();
    await expect(decline).toBeDisabled();
    await mayaPage.getByRole("button", { name: "Discard changes" }).click();
    await expect(date).toHaveValue("2099-08-01");
    await expect(confirm).toBeEnabled();
    const saved = mayaPage.getByRole("region", { name: "Saved proposal" });
    await expect(saved.getByText(savedLabel, { exact: true })).toBeVisible();
    await expect(saved.getByText(savedExpiry, { exact: true })).toBeVisible();

    const gate = new Promise<void>((resolve) => {
      releaseSave = resolve;
    });
    let savedVersion: RelationshipProposalReadModel | null = null;
    await mayaPage.route(
      `**/api/relationships/${proposal.id}`,
      async (route) => {
        const response = await route.fetch();
        expect(response.status()).toBe(200);
        savedVersion = (await response.json())
          .data as RelationshipProposalReadModel;
        await gate;
        await route.fulfill({ response });
      },
      { times: 1 },
    );
    await label.fill(editedLabel);
    await mayaPage.getByRole("button", { name: "Save changes" }).click();
    await expect.poll(() => savedVersion !== null).toBe(true);
    await expect(label).toBeDisabled();
    await expect(date).toBeDisabled();
    await expect(confirm).toBeDisabled();
    await expect(decline).toBeDisabled();
    await expect(saved.getByText(savedLabel, { exact: true })).toBeVisible();
    await expect(saved.getByText(savedExpiry, { exact: true })).toBeVisible();
    const versions = await pool.query<{
      version: string;
      neutral_label: string;
      expires_at: Date;
    }>(
      "select version, neutral_label, expires_at from relationship_proposal_versions where proposal_id=$1 order by version",
      [proposal.id],
    );
    expect(versions.rows).toHaveLength(2);
    expect(versions.rows[1]?.neutral_label).toBe(editedLabel);
    expect(versions.rows[1]?.expires_at.toISOString()).toBe(savedExpiry);
    releaseSave();
    await expect(saved.getByText(editedLabel, { exact: true })).toBeVisible();
    await expect(saved.getByText(savedExpiry, { exact: true })).toBeVisible();
    await expect(confirm).toBeEnabled();
    const first = mayaPage.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname ===
          `/api/relationships/${proposal.id}/decisions`,
    );
    await confirm.click();
    const firstResponse = await first;
    expect(firstResponse.status()).toBe(200);
    const firstAccepted = (await firstResponse.json())
      .data as RelationshipProposalReadModel;
    expect(firstAccepted.version).toBe(proposal.version + 1);
    expect(firstAccepted.neutralLabel).toBe(editedLabel);
    expect(firstAccepted.expiresAt).toBe(savedExpiry);
    expect(firstAccepted.relationshipId).toBeNull();
    await danielPage.goto("/relationship");
    const recipientSaved = danielPage.getByRole("region", {
      name: "Saved proposal",
    });
    await expect(
      recipientSaved.getByText(editedLabel, { exact: true }),
    ).toBeVisible();
    await expect(
      recipientSaved.getByText(savedExpiry, { exact: true }),
    ).toBeVisible();
    const second = danielPage.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname ===
          `/api/relationships/${proposal.id}/decisions`,
    );
    await danielPage.getByRole("button", { name: "Confirm request" }).click();
    const secondResponse = await second;
    expect(secondResponse.status()).toBe(200);
    const secondAccepted = (await secondResponse.json())
      .data as RelationshipProposalReadModel;
    expect(secondAccepted.version).toBe(firstAccepted.version);
    expect(secondAccepted.neutralLabel).toBe(editedLabel);
    expect(secondAccepted.expiresAt).toBe(savedExpiry);
    expect(secondAccepted.relationshipId).not.toBeNull();
    const decisions = await pool.query<{
      proposal_version: string;
      decision: string;
    }>(
      "select proposal_version, decision from relationship_proposal_decisions where proposal_id=$1 order by user_id",
      [proposal.id],
    );
    expect(decisions.rows).toHaveLength(2);
    expect(
      decisions.rows.every(
        (row) =>
          Number(row.proposal_version) === firstAccepted.version &&
          row.decision === "accept",
      ),
    ).toBe(true);
  } finally {
    releaseSave();
    await Promise.all([maya.close(), daniel.close(), pool.end()]);
  }
});
