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

async function readActorFit(context: BrowserContext, caseId: string) {
  const response = await context.request.get(
    `/api/cases/${caseId}/repair-plan-design`,
  );
  expect(response.status()).toBe(200);
  const design = (await response.json()) as Envelope<{
    currentSession: {
      state: string;
      actorFit: {
        disposition: "use_fit" | "use_general_set";
        fit: { time: string } | null;
      } | null;
    } | null;
  }>;
  return design.data.currentSession;
}

test.skip(
  process.env.REPAIR_PLAN_CO_DESIGN_V1 !== "contextual",
  "RP-001D screen-reader privacy proof requires the contextual profile; default-off compatibility is covered by the legacy browser suite.",
);

// Regression: RP001D-SCREEN-READER-PRIVACY — each private ballot control must
// identify its public candidate without exposing the other participant's state.
// Added during RP-001D incremental verification on 2026-09-15
test("[RP-001D][NFR-A11Y-001][NFR-PRIV-001] gives private ballot controls candidate-specific names without cross-owner state", async ({
  baseURL,
  browser,
}) => {
  test.setTimeout(120_000);
  if (!baseURL) throw new Error("Playwright base URL is required.");

  const identity = `rp001d_screen_reader_${Date.now()}`;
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
      .getByRole("button", {
        name: "Review the shared options privately",
      })
      .click();
    await expect(
      mayaPage.getByRole("heading", { name: "Choose your private fit" }),
    ).toBeVisible();
    await danielPage.reload();
    await expect(
      danielPage.getByRole("heading", { name: "Choose your private fit" }),
    ).toBeVisible();

    for (const page of [mayaPage, danielPage]) {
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

    const mayaCandidate = mayaPage.getByTestId("repair-plan-candidate").first();
    const danielCandidate = danielPage
      .getByTestId("repair-plan-candidate")
      .first();
    const candidateTitle = (
      await mayaCandidate.getByRole("heading", { level: 4 }).textContent()
    )?.trim();
    if (!candidateTitle) throw new Error("Expected a candidate title.");

    await expect(
      mayaCandidate.getByRole("button", {
        name: `Mark preferred — ${candidateTitle}`,
        exact: true,
      }),
    ).toBeVisible();
    await expect(
      mayaCandidate.getByRole("button", {
        name: `Mark open to — ${candidateTitle}`,
        exact: true,
      }),
    ).toBeVisible();
    await expect(
      danielCandidate.getByRole("button", {
        name: `Mark preferred — ${candidateTitle}`,
        exact: true,
      }),
    ).toBeVisible();

    const mayaPreferred = mayaCandidate.getByRole("button", {
      name: `Mark preferred — ${candidateTitle}`,
      exact: true,
    });
    await mayaPreferred.click();
    const mayaPreferredSelected = mayaCandidate.getByRole("button", {
      name: `Preferred ✓ — ${candidateTitle}`,
      exact: true,
    });
    await expect(mayaPreferredSelected).toHaveAttribute(
      "aria-label",
      `Preferred ✓ — ${candidateTitle}`,
    );
    await expect(mayaPreferredSelected).toHaveAttribute("aria-pressed", "true");

    const danielPreferred = danielCandidate.getByRole("button", {
      name: `Mark preferred — ${candidateTitle}`,
      exact: true,
    });
    await expect(danielPreferred).toHaveAttribute("aria-pressed", "false");
    await expect(
      danielCandidate.locator(`[aria-label="Preferred ✓ — ${candidateTitle}"]`),
    ).toHaveCount(0);
    await expect(danielPage.locator("body")).not.toContainText(
      "MAYA_PRIVATE_V5A_SETUP_CANARY",
    );
    await expect(mayaPage.locator("body")).not.toContainText(
      "MAYA_PRIVATE_V5A_SETUP_CANARY",
    );
  } finally {
    await mayaContext.close();
    await danielContext.close();
  }
});

// Regression: RP001D-FIT-SCREEN-READER-PRIVACY — private fit controls must
// remain addressable to the owner while the partner receives no owner-specific
// saved value or status.
// Added during RP-001D incremental verification on 2026-09-16
test("[RP-001D][NFR-A11Y-001][NFR-PRIV-001] keeps private fit controls accessible and owner-scoped", async ({
  baseURL,
  browser,
}) => {
  test.setTimeout(120_000);
  if (!baseURL) throw new Error("Playwright base URL is required.");

  const identity = `rp001d_fit_screen_reader_${Date.now()}`;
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
      .getByRole("button", {
        name: "Review the shared options privately",
      })
      .click();
    await expect(
      mayaPage.getByRole("heading", { name: "Choose your private fit" }),
    ).toBeVisible();
    await danielPage.reload();
    await expect(
      danielPage.getByRole("heading", { name: "Choose your private fit" }),
    ).toBeVisible();

    for (const page of [mayaPage, danielPage]) {
      await expect(
        page.getByRole("region", { name: "Choose your private fit" }),
      ).toBeVisible();
      await expect(
        page.getByRole("group", {
          name: "Optional boundaries for this one session",
        }),
      ).toBeVisible();
      for (const label of [
        "Time available",
        "Purchase boundary",
        "Participation shape",
        "Emotional intensity",
        "Access",
        "Novelty",
      ]) {
        await expect(
          page.getByRole("combobox", { name: label, exact: true }),
        ).toHaveCount(1);
      }
    }

    await expect(
      mayaPage.getByRole("combobox", { name: "Time available", exact: true }),
    ).toHaveValue("thirty_minutes");
    await expect(
      danielPage.getByRole("combobox", {
        name: "Time available",
        exact: true,
      }),
    ).toHaveValue("thirty_minutes");

    await mayaPage
      .getByRole("combobox", { name: "Time available", exact: true })
      .selectOption("ten_minutes");
    await mayaPage
      .getByRole("button", { name: "Use my private fit", exact: true })
      .click();
    await expect(mayaPage.locator("body")).toContainText(
      "Your private planning preference was saved",
    );
    await expect(
      mayaPage.getByRole("status").filter({
        hasText: "Your current choice is saved privately as “private fit”",
      }),
    ).toHaveCount(1);
    await expect(
      mayaPage.getByRole("combobox", { name: "Time available", exact: true }),
    ).toHaveValue("ten_minutes");

    await expect(await readActorFit(mayaContext, caseId)).toMatchObject({
      state: "repair_fit_open",
      actorFit: {
        disposition: "use_fit",
        fit: { time: "ten_minutes" },
      },
    });
    await expect(await readActorFit(danielContext, caseId)).toMatchObject({
      state: "repair_fit_open",
      actorFit: null,
    });

    await danielPage.reload();
    await expect(
      danielPage.getByRole("heading", { name: "Choose your private fit" }),
    ).toBeVisible();
    await expect(
      danielPage.getByRole("combobox", {
        name: "Time available",
        exact: true,
      }),
    ).toHaveValue("thirty_minutes");
    await expect(danielPage.locator("body")).not.toContainText(
      "Your private planning preference was saved",
    );
    await expect(danielPage.locator("body")).not.toContainText(
      "Your current choice is saved privately",
    );
    await expect(danielPage.locator("body")).not.toContainText(
      "MAYA_PRIVATE_V5A_SETUP_CANARY",
    );
  } finally {
    await mayaContext.close();
    await danielContext.close();
  }
});
