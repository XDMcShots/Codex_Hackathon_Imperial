import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { Pool } from "pg";

import type { SharedMemoryActorReadModel } from "@/shared/contracts/memory";
import { startSession } from "./support/active-room";
import { openDetailsPath } from "./support/details-card";
import {
  openNoPlanOutcome,
  submitEligibleOutcome,
} from "./support/outcome-path";

async function makeDraft(
  maya: BrowserContext,
  daniel: BrowserContext,
  author: Page,
  identity: string,
) {
  const caseId = await openNoPlanOutcome(maya, daniel, identity);
  await author.goto(`/cases/${caseId}/outcome`);
  await submitEligibleOutcome(author, "FICTIONAL_EXPIRED_PRIVATE_CANARY");
  await author
    .getByRole("button", { name: "Draft a private memory note" })
    .click();
  await author
    .getByRole("button", { name: "Review exact shared effect" })
    .click();
  await expect(
    author.getByLabel("Exact wording under private review"),
  ).toBeVisible();
  const response = await maya.request.get(`/api/cases/${caseId}/shared-memory`);
  expect(response.status()).toBe(200);
  const memory = (await response.json()).data as SharedMemoryActorReadModel;
  const proposal = memory.private.proposal;
  if (!proposal) throw new Error("Expected case-limited source draft.");
  expect(proposal.target).toBe("case_limited_perspective");
  expect(proposal.status).toBe("draft");
  return { caseId, proposal };
}

async function waitForExpiry(pool: Pool, expiresAt: Date) {
  await expect
    .poll(
      async () =>
        (
          await pool.query<{ elapsed: boolean }>(
            "select now() >= $1::timestamptz as elapsed",
            [expiresAt],
          )
        ).rows[0]!.elapsed,
      { timeout: 15_000 },
    )
    .toBe(true);
}

async function showSharedMemory(page: Page) {
  await openDetailsPath(page, "Context & AI settings");
  const panel = page.getByTestId("shared-memory-panel");
  const outer = panel.locator("xpath=..");
  if ((await outer.getAttribute("open")) === null)
    await outer.locator(":scope > summary").click();
  if ((await panel.getAttribute("open")) === null)
    await panel.locator(":scope > summary").click();
  return panel;
}

test("[ACTIVE-071] reloaded expired case-limited item offers no stale partner decision", async ({
  baseURL,
  browser,
}) => {
  test.setTimeout(120_000);
  if (
    !baseURL ||
    !process.env.DATABASE_URL ||
    !process.env.DEMO_FIXTURE_NAMESPACE
  )
    throw new Error("Isolated fictional test configuration required.");
  const namespace = process.env.DEMO_FIXTURE_NAMESPACE;
  const identity = `expired_shared_${Date.now()}`;
  const maya = await browser.newContext({ baseURL });
  const daniel = await browser.newContext({
    baseURL,
    viewport: { width: 390, height: 844 },
  });
  const author = await maya.newPage();
  const viewer = await daniel.newPage();
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  try {
    await Promise.all([
      startSession(author, "Maya"),
      startSession(viewer, "Daniel"),
    ]);
    const { caseId } = await makeDraft(maya, daniel, author, identity);
    await author
      .getByRole("button", { name: "Approve exact shared effect" })
      .click();
    await expect(
      author.getByText("Current proposal status: active.", { exact: false }),
    ).toBeVisible();
    const initialResponse = await daniel.request.get(
      `/api/cases/${caseId}/shared-memory`,
    );
    expect(initialResponse.status()).toBe(200);
    const initial = (await initialResponse.json())
      .data as SharedMemoryActorReadModel;
    const item = initial.shared.items.find(
      (entry) => entry.status === "active",
    );
    const proposal = initial.shared.proposals.find(
      (entry) => entry.status === "active",
    );
    if (!item || !proposal)
      throw new Error(
        "Expected active case-limited item and partner receipt proposal.",
      );
    expect(proposal.availableActions).toContain("dispute");
    const adjustedProposal = await pool.query<{ expires_at: Date }>(
      `update shared_memory_proposal_versions set expires_at = now() + interval '3 seconds'
       where proposal_id = $1 and fixture_namespace = $2 and version =
         (select current_version from shared_memory_proposals where id = $1 and fixture_namespace = $2)
       returning expires_at`,
      [proposal.id, namespace],
    );
    expect(adjustedProposal.rowCount).toBe(1);
    const expiresAt = adjustedProposal.rows[0]!.expires_at;
    const adjustedItem = await pool.query(
      `update shared_memory_item_versions set expires_at = $1 where item_id = $2 and version = $3 and fixture_namespace = $4`,
      [expiresAt, item.id, item.version, namespace],
    );
    expect(adjustedItem.rowCount).toBe(1);
    await waitForExpiry(pool, expiresAt);
    const authoritative = await daniel.request.get(
      `/api/cases/${caseId}/shared-memory`,
    );
    expect(authoritative.status()).toBe(200);
    const current = (await authoritative.json())
      .data as SharedMemoryActorReadModel;
    expect(
      current.shared.items.find((entry) => entry.id === item.id),
    ).toMatchObject({ status: "expired", availableActions: [] });
    await viewer.goto(`/cases/${caseId}/room`);
    const panel = await showSharedMemory(viewer);
    const expired = panel
      .locator('article[data-status="expired"]')
      .filter({ hasText: item.exactText });
    await expect(expired).toBeVisible();
    await expect(
      panel.getByRole("button", { name: /acknowledge|disput/i }),
    ).toHaveCount(0);
    expect(
      current.shared.proposals.find((entry) => entry.id === proposal.id)
        ?.availableActions ?? [],
    ).toEqual([]);
  } finally {
    await pool.end();
    await Promise.all([maya.close(), daniel.close()]);
  }
});

test("[ACTIVE-071] expired source draft cannot be approved and editing does not extend its expiry", async ({
  baseURL,
  browser,
}) => {
  test.setTimeout(120_000);
  if (
    !baseURL ||
    !process.env.DATABASE_URL ||
    !process.env.DEMO_FIXTURE_NAMESPACE
  )
    throw new Error("Isolated fictional test configuration required.");
  const namespace = process.env.DEMO_FIXTURE_NAMESPACE;
  const identity = `expired_draft_${Date.now()}`;
  const maya = await browser.newContext({ baseURL });
  const daniel = await browser.newContext({ baseURL });
  const author = await maya.newPage();
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  try {
    await Promise.all([
      startSession(author, "Maya"),
      startSession(await daniel.newPage(), "Daniel"),
    ]);
    const { caseId, proposal } = await makeDraft(
      maya,
      daniel,
      author,
      identity,
    );
    const adjusted = await pool.query<{ expires_at: Date }>(
      `update shared_memory_proposal_versions set expires_at = now() + interval '3 seconds'
       where proposal_id = $1 and version = $2 and fixture_namespace = $3 returning expires_at`,
      [proposal.id, proposal.version, namespace],
    );
    expect(adjusted.rowCount).toBe(1);
    await waitForExpiry(pool, adjusted.rows[0]!.expires_at);
    const authoritative = await maya.request.get(
      `/api/cases/${caseId}/shared-memory`,
    );
    expect(authoritative.status()).toBe(200);
    const current = (await authoritative.json())
      .data as SharedMemoryActorReadModel;
    expect(current.private.proposal?.id).toBe(proposal.id);
    await author.reload();
    await expect(
      author.getByLabel("Exact wording under private review"),
    ).toBeVisible();
    const review = author.getByRole("region", {
      name: "Sharing requires a new exact decision.",
    });
    await expect(
      review.getByRole("button", { name: "Approve exact shared effect" }),
    ).toHaveCount(0);
    await expect(
      review.getByRole("button", { name: "Reject", exact: true }),
    ).toHaveCount(0);
    await expect(
      author.getByText(/edit.*(not|won.t).*extend|edit.*does not.*renew/i),
    ).toBeVisible();
    expect(current.private.availableActions).not.toContain("approve_proposal");
    expect(current.private.availableActions).not.toContain("reject_proposal");
  } finally {
    await pool.end();
    await Promise.all([maya.close(), daniel.close()]);
  }
});
