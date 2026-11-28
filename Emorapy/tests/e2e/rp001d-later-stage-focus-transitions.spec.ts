import { expect, test, type BrowserContext, type Page } from "@playwright/test";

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

async function saveGeneralOptions(page: Page) {
  await page
    .getByRole("button", {
      name: "Use the reviewed general options",
      exact: true,
    })
    .click();
  await expect(page.locator("body")).toContainText(
    "Your private planning preference was saved",
  );
}

test.skip(
  process.env.REPAIR_PLAN_CO_DESIGN_V1 !== "contextual",
  "RP-001D later-stage focus proof requires the explicit contextual profile.",
);

// Regression: RP001D-LATER-STAGE-FOCUS — every public planning-stage
// transition must place keyboard and screen-reader users at the newly rendered
// stage, including the final canonical Plan projection.
test("[RP-001D][NFR-A11Y-001] restores focus across later planning stages", async ({
  baseURL,
  browser,
}) => {
  test.setTimeout(120_000);
  if (!baseURL) throw new Error("Playwright base URL is required.");

  const identity = `rp001d_later_stage_focus_${Date.now()}`;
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
    await authorizeSharedFrame(mayaContext, danielContext, caseId, identity);
    await skipAgreement(mayaContext, caseId, identity);

    await Promise.all([
      mayaPage.goto(`/cases/${caseId}/repair-plan`),
      danielPage.goto(`/cases/${caseId}/repair-plan`),
    ]);
    const startButton = mayaPage.getByRole("button", {
      name: "Review the shared options privately",
    });
    await startButton.focus();
    await mayaPage.keyboard.press("Enter");
    const fitHeading = mayaPage.getByRole("heading", {
      name: "Choose your private fit",
    });
    await expect(fitHeading).toBeFocused();

    await danielPage.reload();
    await expect(
      danielPage.getByRole("heading", { name: "Choose your private fit" }),
    ).toBeVisible();
    await saveGeneralOptions(mayaPage);
    await danielPage.reload();
    await saveGeneralOptions(danielPage);

    await mayaPage.reload();
    const prepareButton = mayaPage.getByRole("button", {
      name: "Prepare shared options",
    });
    await prepareButton.click();
    const ballotHeading = mayaPage.getByRole("heading", {
      name: "Choose privately from the shared options",
    });
    await expect(ballotHeading).toBeFocused();

    await danielPage.reload();
    const danielBallotHeading = danielPage.getByRole("heading", {
      name: "Choose privately from the shared options",
    });
    await expect(danielBallotHeading).toBeVisible();

    const mayaCandidate = mayaPage.getByTestId("repair-plan-candidate").first();
    const candidateTitle = (
      await mayaCandidate.getByRole("heading", { level: 4 }).textContent()
    )?.trim();
    if (!candidateTitle) throw new Error("Expected a candidate title.");
    await mayaCandidate
      .getByRole("button", {
        name: `Mark preferred — ${candidateTitle}`,
        exact: true,
      })
      .click();
    await mayaPage
      .getByRole("button", { name: "Save my private choice" })
      .click();

    await danielPage.reload();
    const danielCandidate = danielPage
      .getByTestId("repair-plan-candidate")
      .first();
    await danielCandidate
      .getByRole("button", {
        name: `Mark preferred — ${candidateTitle}`,
        exact: true,
      })
      .click();
    await danielPage
      .getByRole("button", { name: "Save my private choice" })
      .click();
    const overlapHeading = danielPage.getByRole("heading", {
      name: "A common option can be seen",
    });
    await expect(overlapHeading).toBeFocused();

    await mayaPage.reload();
    await mayaPage
      .getByRole("button", { name: "Propose shared draft" })
      .click();
    const draftHeading = mayaPage.getByRole("heading", {
      name: "Review and confirm the exact draft",
    });
    await expect(draftHeading).toBeFocused();

    await mayaPage
      .getByRole("button", { name: "Confirm this exact draft privately" })
      .click();
    await danielPage.reload();
    await danielPage
      .getByRole("button", { name: "Confirm this exact draft privately" })
      .click();
    const activePlanHeading = danielPage.getByRole("heading", {
      level: 3,
      name: candidateTitle,
      exact: true,
    });
    await expect(activePlanHeading).toBeFocused();
  } finally {
    await mayaContext.close();
    await danielContext.close();
  }
});
