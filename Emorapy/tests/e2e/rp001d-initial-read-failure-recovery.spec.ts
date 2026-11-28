import { Pool } from "pg";
import { expect, test, type BrowserContext } from "@playwright/test";

import { openDetailsPath } from "./support/details-card";
import { createActiveRoom, startSession } from "./support/active-room";

type Envelope<T> = Readonly<{ data: T }>;
type RepairFitRow = Readonly<{
  id: string;
  fit: unknown;
}>;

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

async function resolveAgreementStage(
  context: BrowserContext,
  caseId: string,
  identity: string,
) {
  const roomResponse = await context.request.get(`/api/cases/${caseId}/room`);
  expect(roomResponse.status()).toBe(200);
  const room = (await roomResponse.json()) as Envelope<{
    roomVersion: number;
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

async function corruptCurrentPrivateFit(
  pool: Pool,
  caseId: string,
  fixtureNamespace: string,
) {
  const result = await pool.query<RepairFitRow>(
    `
      select fit_version.id, fit_version.fit
      from repair_plan_design_fit_versions as fit_version
      join repair_plan_design_sessions as design_session
        on design_session.id = fit_version.session_id
       and design_session.fixture_namespace = fit_version.fixture_namespace
      where design_session.case_id = $1
        and design_session.fixture_namespace = $2
        and fit_version.superseded_at is null
      order by fit_version.authorized_at desc
      limit 1
    `,
    [caseId, fixtureNamespace],
  );
  const row = result.rows[0];
  if (!row) throw new Error("Expected one current private fit row.");
  await pool.query(
    `
      update repair_plan_design_fit_versions
      set fit = $2::jsonb
      where id = $1 and fixture_namespace = $3
    `,
    [row.id, JSON.stringify({ corruptedReadModel: true }), fixtureNamespace],
  );
  return row;
}

async function restorePrivateFit(
  pool: Pool,
  row: RepairFitRow,
  fixtureNamespace: string,
) {
  await pool.query(
    `
      update repair_plan_design_fit_versions
      set fit = $2::jsonb
      where id = $1 and fixture_namespace = $3
    `,
    [row.id, JSON.stringify(row.fit), fixtureNamespace],
  );
}

test.skip(
  process.env.REPAIR_PLAN_CO_DESIGN_V1 !== "contextual",
  "RP-001D initial-read recovery proof requires the contextual profile; default-off compatibility is covered by the legacy browser suite.",
);

// Regression: RP001D-INITIAL-READ-FAILURE-RECOVERY — a read-model integrity
// failure must identify the affected planning support and leave a retry path.
// Added during RP-001D incremental verification on 2026-09-15
test("[RP-001D][NFR-PRIV-001] keeps Room access and exposes retry after an initial design read failure", async ({
  baseURL,
  browser,
}) => {
  test.setTimeout(120_000);
  if (!baseURL) throw new Error("Playwright base URL is required.");
  if (!process.env.DATABASE_URL) throw new Error("Database URL is required.");
  if (!process.env.DEMO_FIXTURE_NAMESPACE) {
    throw new Error("Fixture namespace is required.");
  }

  const identity = `rp001d_initial_read_failure_${Date.now()}`;
  const fixtureNamespace = process.env.DEMO_FIXTURE_NAMESPACE;
  const mayaContext = await browser.newContext({ baseURL });
  const danielContext = await browser.newContext({ baseURL });
  const mayaPage = await mayaContext.newPage();
  const danielPage = await danielContext.newPage();
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  let corruptedFit: RepairFitRow | null = null;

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
    await authorizeSharedFrame(
      mayaContext,
      danielContext,
      caseId,
      `${identity}_source`,
    );
    await resolveAgreementStage(mayaContext, caseId, `${identity}_source`);

    const roomResponse = await mayaContext.request.get(
      `/api/cases/${caseId}/room`,
    );
    expect(roomResponse.status()).toBe(200);
    const room = (await roomResponse.json()) as Envelope<{ roomId: string }>;

    await mayaPage.goto(`/cases/${caseId}/repair-plan`);
    await mayaPage
      .getByRole("button", {
        name: "Review the shared options privately",
      })
      .click();
    await expect(
      mayaPage.getByRole("heading", { name: "Choose your private fit" }),
    ).toBeVisible();
    await mayaPage.getByRole("button", { name: "Use my private fit" }).click();
    await expect(mayaPage.locator("body")).toContainText(
      "Your private planning preference was saved",
    );

    corruptedFit = await corruptCurrentPrivateFit(
      pool,
      caseId,
      fixtureNamespace,
    );

    await mayaPage.goto(`/cases/${caseId}/repair-plan`);
    await expect(
      mayaPage.getByTestId("repair-plan-initial-read-unavailable"),
    ).toContainText("Planning support is temporarily unavailable.");
    await expect(
      mayaPage.getByRole("link", {
        name: "Try Repair Plan again",
        exact: true,
      }),
    ).toBeVisible();

    await restorePrivateFit(pool, corruptedFit, fixtureNamespace);
    corruptedFit = null;
    await mayaPage.reload();
    await expect(
      mayaPage.getByRole("heading", { name: "Choose your private fit" }),
    ).toBeVisible();

    corruptedFit = await corruptCurrentPrivateFit(
      pool,
      caseId,
      fixtureNamespace,
    );
    await mayaPage.goto(`/rooms/${room.data.roomId}`);
    await expect(
      mayaPage.getByText("Planning support is temporarily unavailable.", {
        exact: true,
      }),
    ).toBeVisible();
    await expect(
      mayaPage.getByRole("link", {
        name: "Try Repair Plan again",
        exact: true,
      }),
    ).toBeVisible();
    await expect(mayaPage.getByLabel("Message the room")).toBeEnabled();

    await restorePrivateFit(pool, corruptedFit, fixtureNamespace);
    corruptedFit = null;
    await mayaPage
      .getByRole("link", { name: "Try Repair Plan again", exact: true })
      .click();
    await openDetailsPath(mayaPage, "Repair Plan");
    await expect(
      mayaPage.getByRole("heading", { name: "Choose your private fit" }),
    ).toBeVisible();
  } finally {
    if (corruptedFit) {
      await restorePrivateFit(pool, corruptedFit, fixtureNamespace);
    }
    await pool.end();
    await mayaContext.close();
    await danielContext.close();
  }
});
