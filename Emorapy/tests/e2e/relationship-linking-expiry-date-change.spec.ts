import { expect } from "@playwright/test";

import { test } from "./support/isolated-fictional-app";
import { Pool } from "pg";

import type { RelationshipProposalReadModel } from "@/shared/contracts/relationship";
import { startSession } from "./support/active-room";

test("[ACTIVE-085] a deliberate date change saves the disclosed UTC end of day", async ({
  browser,
  isolatedFixture,
}) => {
  test.setTimeout(60_000);
  const { origin: baseURL, databaseUrl } = isolatedFixture;
  const pool = new Pool({ connectionString: databaseUrl });
  const maya = await browser.newContext({ baseURL });
  const daniel = await browser.newContext({ baseURL });
  const page = await maya.newPage();
  let releaseSave = () => {};
  try {
    await Promise.all([
      startSession(page, "Maya"),
      startSession(await daniel.newPage(), "Daniel"),
    ]);
    const danielId = (await (await daniel.request.get("/api/me")).json()).data
      .id as string;
    const oldExpiry = "2099-08-01T12:34:56.789Z";
    const newExpiry = "2099-08-02T23:59:59.000Z";
    const labelText = "Fictional date-change proposal";
    const created = await maya.request.post("/api/relationships", {
      headers: { "Idempotency-Key": `date_change_${Date.now()}` },
      data: {
        inviteeUserId: danielId,
        neutralLabel: labelText,
        expiresAt: oldExpiry,
      },
    });
    expect(created.status()).toBe(200);
    const initial = (await created.json())
      .data as RelationshipProposalReadModel;
    expect(initial.expiresAt).toBe(oldExpiry);
    await page.goto("/relationship");
    const saved = page.getByRole("region", { name: "Saved proposal" });
    const date = page.getByLabel("Proposal expires on");
    const label = page.getByLabel("Neutral relationship label");
    const confirm = page.getByRole("button", { name: "Confirm request" });
    const decline = page.getByRole("button", {
      name: "Decline without a reason",
    });
    await expect(saved.getByText(oldExpiry, { exact: true })).toBeVisible();
    await expect(
      page.getByText(
        "Changing the date sets expiry to 23:59:59 UTC on that day.",
      ),
    ).toBeVisible();
    await date.fill("2099-08-02");
    await expect(date).toHaveValue("2099-08-02");
    await expect(confirm).toBeDisabled();
    await expect(decline).toBeDisabled();
    const gate = new Promise<void>((resolve) => {
      releaseSave = resolve;
    });
    const writes: Array<{
      body: {
        expectedVersion: number;
        neutralLabel: string;
        expiresAt: string;
      };
      status: number;
      data: RelationshipProposalReadModel;
    }> = [];
    await page.route(
      `**/api/relationships/${initial.id}`,
      async (route) => {
        const body = route.request().postDataJSON() as {
          expectedVersion: number;
          neutralLabel: string;
          expiresAt: string;
        };
        const response = await route.fetch();
        const data = (await response.json())
          .data as RelationshipProposalReadModel;
        writes.push({ body, status: response.status(), data });
        await gate;
        await route.fulfill({ response });
      },
      { times: 1 },
    );
    await page.getByRole("button", { name: "Save changes" }).click();
    await expect.poll(() => writes.length).toBe(1);
    const write = writes[0];
    if (!write) throw new Error("Expected date-change PATCH");
    expect(write.status).toBe(200);
    expect(write.body).toEqual({
      expectedVersion: initial.version,
      neutralLabel: labelText,
      expiresAt: newExpiry,
    });
    expect(write.data.version).toBe(initial.version + 1);
    expect(write.data.expiresAt).toBe(newExpiry);
    const versions = await pool.query<{
      version: string;
      expires_at: Date;
      neutral_label: string;
    }>(
      "select version, expires_at, neutral_label from relationship_proposal_versions where proposal_id=$1 order by version",
      [initial.id],
    );
    expect(versions.rows).toHaveLength(2);
    expect(versions.rows[0]?.expires_at.toISOString()).toBe(oldExpiry);
    expect(versions.rows[1]?.expires_at.toISOString()).toBe(newExpiry);
    expect(versions.rows[1]?.neutral_label).toBe(labelText);
    await expect(saved.getByText(oldExpiry, { exact: true })).toBeVisible();
    await expect(date).toHaveValue("2099-08-02");
    await expect(date).toBeDisabled();
    await expect(label).toBeDisabled();
    await expect(confirm).toBeDisabled();
    await expect(decline).toBeDisabled();
    releaseSave();
    await expect(saved.getByText(newExpiry, { exact: true })).toBeVisible();
    await expect(date).toHaveValue("2099-08-02");
    await expect(confirm).toBeEnabled();
    const accepted = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname ===
          `/api/relationships/${initial.id}/decisions`,
    );
    await confirm.click();
    const decision = await accepted;
    expect(decision.status()).toBe(200);
    const result = (await decision.json())
      .data as RelationshipProposalReadModel;
    expect(result.version).toBe(initial.version + 1);
    expect(result.expiresAt).toBe(newExpiry);
    expect(result.neutralLabel).toBe(labelText);
    expect(result.acceptanceCount).toBe(1);
    expect(result.relationshipId).toBeNull();
  } finally {
    releaseSave();
    await Promise.all([maya.close(), daniel.close(), pool.end()]);
  }
});
