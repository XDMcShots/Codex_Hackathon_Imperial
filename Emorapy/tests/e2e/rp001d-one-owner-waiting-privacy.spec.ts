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

async function readActorBallot(context: BrowserContext, caseId: string) {
  const response = await context.request.get(
    `/api/cases/${caseId}/repair-plan-design`,
  );
  expect(response.status()).toBe(200);
  const design = (await response.json()) as Envelope<{
    currentSession: {
      state: string;
      actorBallot: {
        preferredCandidateId: string;
        openToCandidateId: string | null;
      } | null;
      resolution: { kind: string } | null;
    } | null;
  }>;
  return design.data.currentSession;
}

test.skip(
  process.env.REPAIR_PLAN_CO_DESIGN_V1 !== "contextual",
  "RP-001D one-owner waiting proof requires the explicit contextual profile.",
);

test("[RP-001D][NFR-PRIV-001] keeps one owner's ballot private while the partner is waiting", async ({
  baseURL,
  browser,
}) => {
  test.setTimeout(120_000);
  if (!baseURL) throw new Error("Playwright base URL is required.");

  const identity = `rp001d_one_owner_waiting_${Date.now()}`;
  const mayaContext = await browser.newContext({
    baseURL,
    timezoneId: "Europe/London",
  });
  const danielContext = await browser.newContext({
    baseURL,
    timezoneId: "Europe/London",
  });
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
    await authorizeSharedFrame(mayaContext, danielContext, caseId, identity);
    await resolveAgreementStage(mayaContext, caseId, identity);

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

    // EMO-ACTIVE-056: a reload while a private-fit save is in flight aborts
    // it, so each save must answer before Maya's page reloads.
    for (const page of [mayaPage, danielPage]) {
      const saved = page.waitForResponse(
        (response) =>
          response.request().method() === "PUT" &&
          response.url().includes("/repair-plan-design-sessions/"),
      );
      await page
        .getByRole("button", { name: "Use my private fit", exact: true })
        .click();
      expect((await saved).ok()).toBe(true);
    }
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
    await expect(
      danielPage.getByRole("heading", {
        name: "Choose privately from the shared options",
      }),
    ).toBeVisible();

    const firstCandidate = mayaPage
      .getByTestId("repair-plan-candidate")
      .first();
    await firstCandidate
      .getByRole("button", { name: "Mark preferred" })
      .click();
    await mayaPage
      .getByRole("button", { name: "Save my private choice" })
      .click();

    const mayaDesign = mayaPage.getByTestId("repair-plan-design");
    await expect(mayaDesign).toContainText(
      "Your latest ballot is saved privately",
    );
    await expect(
      mayaPage.getByRole("button", { name: "Replace my private choice" }),
    ).toBeVisible();
    await expect(
      mayaPage.getByRole("heading", { name: "A common option can be seen" }),
    ).toHaveCount(0);
    await expect(
      mayaPage.getByRole("heading", { name: "No common option was found" }),
    ).toHaveCount(0);
    await expect(
      mayaPage.getByRole("button", { name: "Continue without a Plan" }),
    ).toBeVisible();
    await expect(mayaPage.locator("body")).not.toContainText(
      "MAYA_PRIVATE_V5A_SETUP_CANARY",
    );

    const mayaSession = await readActorBallot(mayaContext, caseId);
    expect(mayaSession).toMatchObject({
      state: "ballot_open",
      actorBallot: { preferredCandidateId: expect.any(String) },
      resolution: null,
    });

    const danielDesign = danielPage.getByTestId("repair-plan-design");
    await expect(
      danielPage.getByRole("button", { name: "Save my private choice" }),
    ).toBeVisible();
    await expect(
      danielPage.getByRole("button", { name: "Replace my private choice" }),
    ).toHaveCount(0);
    await expect(danielDesign).not.toContainText(
      "Your latest ballot is saved privately",
    );
    await expect(
      danielPage.getByRole("heading", { name: "A common option can be seen" }),
    ).toHaveCount(0);
    await expect(
      danielPage.getByRole("heading", { name: "No common option was found" }),
    ).toHaveCount(0);
    await expect(
      danielPage
        .getByTestId("repair-plan-candidate")
        .first()
        .getByRole("button", { name: "Mark preferred" }),
    ).toHaveAttribute("aria-pressed", "false");
    await expect(
      danielPage.getByRole("button", { name: "Continue without a Plan" }),
    ).toBeVisible();
    await expect(danielPage.locator("body")).not.toContainText(
      "MAYA_PRIVATE_V5A_SETUP_CANARY",
    );

    const danielSession = await readActorBallot(danielContext, caseId);
    expect(danielSession).toMatchObject({
      state: "ballot_open",
      actorBallot: null,
      resolution: null,
    });
  } finally {
    await mayaContext.close();
    await danielContext.close();
  }
});
