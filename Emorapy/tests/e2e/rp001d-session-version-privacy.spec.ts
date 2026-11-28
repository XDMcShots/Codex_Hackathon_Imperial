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

async function resolveAgreementStage(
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

async function readSession(context: BrowserContext, caseId: string) {
  const response = await context.request.get(
    `/api/cases/${caseId}/repair-plan-design`,
  );
  expect(response.status()).toBe(200);
  const design = (await response.json()) as Envelope<{
    currentSession: {
      version: number;
      state: string;
      actorFit: { version: number } | null;
      actorBallot: { version: number } | null;
    } | null;
  }>;
  if (!design.data.currentSession) {
    throw new Error("Expected the current Repair Plan design session.");
  }
  return design.data.currentSession;
}

async function readVisibleSessionVersion(
  page: Parameters<typeof startSession>[0],
) {
  const label = page.getByText(/^Session v\d+$/);
  await expect(label).toHaveCount(1);
  const text = await label.textContent();
  const match = text?.match(/^Session v(\d+)$/);
  if (!match) throw new Error(`Unexpected session label: ${text ?? ""}`);
  return Number(match[1]);
}

test.skip(
  process.env.REPAIR_PLAN_CO_DESIGN_V1 !== "contextual",
  "RP-001D session-version privacy proof requires the contextual profile.",
);

// Contract: RP001D-SESSION-VERSION-PRIVACY — private actor actions must not
// change the shared session version visible to the other participant.
// Added during RP-001D incremental verification on 2026-09-16.
test("keeps private progress out of the shared session version", async ({
  baseURL,
  browser,
}) => {
  test.setTimeout(120_000);
  if (!baseURL) throw new Error("Playwright base URL is required.");

  const identity = `rp001d_session_version_privacy_${Date.now()}`;
  const mayaContext = await browser.newContext({ baseURL });
  const danielContext = await browser.newContext({ baseURL });
  const mayaPage = await mayaContext.newPage();
  const danielPage = await danielContext.newPage();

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

    await Promise.all([
      mayaPage.goto(`/cases/${caseId}/repair-plan`),
      danielPage.goto(`/cases/${caseId}/repair-plan`),
    ]);
    await mayaPage
      .getByRole("button", { name: "Review the shared options privately" })
      .click();
    await expect(
      mayaPage.getByRole("heading", { name: "Choose your private fit" }),
    ).toBeVisible();
    await danielPage.reload();
    await expect(
      danielPage.getByRole("heading", { name: "Choose your private fit" }),
    ).toBeVisible();

    await expect(await readSession(mayaContext, caseId)).toMatchObject({
      version: 1,
      state: "repair_fit_open",
      actorFit: null,
    });
    await expect(await readSession(danielContext, caseId)).toMatchObject({
      version: 1,
      state: "repair_fit_open",
      actorFit: null,
    });
    await expect(readVisibleSessionVersion(mayaPage)).resolves.toBe(1);
    await expect(readVisibleSessionVersion(danielPage)).resolves.toBe(1);

    await mayaPage
      .getByRole("button", { name: "Use my private fit", exact: true })
      .click();
    await expect(mayaPage.getByTestId("repair-plan-design")).toContainText(
      "Your private planning preference was saved",
    );
    await danielPage.reload();

    await expect(await readSession(mayaContext, caseId)).toMatchObject({
      version: 1,
      state: "repair_fit_open",
      actorFit: { version: 1 },
    });
    await expect(await readSession(danielContext, caseId)).toMatchObject({
      version: 1,
      state: "repair_fit_open",
      actorFit: null,
    });
    await expect(readVisibleSessionVersion(mayaPage)).resolves.toBe(1);
    await expect(readVisibleSessionVersion(danielPage)).resolves.toBe(1);
    await expect(
      danielPage.getByTestId("repair-plan-design"),
    ).not.toContainText("Your current choice is saved privately");

    await danielPage
      .getByRole("button", {
        name: "Use the reviewed general options",
        exact: true,
      })
      .click();
    await mayaPage.reload();
    await mayaPage
      .getByRole("button", { name: "Prepare shared options" })
      .click();
    await expect(
      mayaPage.getByRole("heading", {
        name: "Choose privately from the shared options",
      }),
    ).toBeVisible();
    await danielPage.reload();

    await expect(await readSession(mayaContext, caseId)).toMatchObject({
      version: 2,
      state: "ballot_open",
    });
    await expect(await readSession(danielContext, caseId)).toMatchObject({
      version: 2,
      state: "ballot_open",
    });
    await expect(readVisibleSessionVersion(mayaPage)).resolves.toBe(2);
    await expect(readVisibleSessionVersion(danielPage)).resolves.toBe(2);

    await mayaPage
      .getByTestId("repair-plan-candidate")
      .first()
      .getByRole("button", { name: "Mark preferred" })
      .click();
    await mayaPage
      .getByRole("button", { name: "Save my private choice" })
      .click();
    await expect(mayaPage.getByTestId("repair-plan-design")).toContainText(
      "Your private ballot was saved",
    );
    await danielPage.reload();

    await expect(await readSession(mayaContext, caseId)).toMatchObject({
      version: 2,
      state: "ballot_open",
      actorBallot: { version: 1 },
    });
    await expect(await readSession(danielContext, caseId)).toMatchObject({
      version: 2,
      state: "ballot_open",
      actorBallot: null,
    });
    await expect(readVisibleSessionVersion(mayaPage)).resolves.toBe(2);
    await expect(readVisibleSessionVersion(danielPage)).resolves.toBe(2);
    await expect(
      danielPage.getByTestId("repair-plan-design"),
    ).not.toContainText("Your latest ballot is saved privately");
  } finally {
    await Promise.all([mayaContext.close(), danielContext.close()]);
  }
});
