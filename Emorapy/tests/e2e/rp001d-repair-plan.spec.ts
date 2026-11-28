import AxeBuilder from "@axe-core/playwright";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";

import { createActiveRoom, startSession } from "./support/active-room";
import { openDetailsPath } from "./support/details-card";

type Envelope<T> = Readonly<{ data: T }>;
type ErrorPayload = Readonly<{
  error?: Readonly<{ code?: string }>;
}>;

function casePlanRows(page: Page, caseId: string) {
  return page.getByRole("listitem").filter({
    has: page.locator(`a[href="/cases/${caseId}/repair-plan"]`),
  });
}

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

async function authorizeActiveAgreement(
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
    sharedFrame: { id: string; version: number; manifestHash: string };
    agreement: {
      latestVersion: number;
      active: { version: number } | null;
    } | null;
  }>;
  if (!room.data.sharedFrame) throw new Error("Expected a shared frame.");

  const proposedResponse = await mayaContext.request.post(
    `/api/cases/${caseId}/agreements`,
    {
      headers: { "Idempotency-Key": `${identity}_agreement_propose` },
      data: {
        expectedRoomVersion: room.data.roomVersion,
        expectedLatestAgreementVersion: room.data.agreement?.latestVersion ?? 0,
        expectedPendingAgreementVersion: null,
        expectedActiveAgreementVersion:
          room.data.agreement?.active?.version ?? null,
        exactText: "Send a concise update when a shared plan changes.",
        purpose: "Keep practical expectations visible.",
        responsibilityKind: "both",
        responsibleUserId: null,
        responsibilities: ["Name the changed expectation when safely able."],
        expectedAction: "Send a concise update.",
        trigger: "A shared plan changes.",
        exceptions: ["Immediate safety or emergency constraints."],
        fallback: "Return to the update when safely able.",
        reviewCondition: "Either participant may request review.",
        unresolvedItems: [],
        sourceFrameId: room.data.sharedFrame.id,
        sourceFrameVersion: room.data.sharedFrame.version,
        sourceManifestHash: room.data.sharedFrame.manifestHash,
        aiRunId: null,
      },
    },
  );
  expect(proposedResponse.status()).toBe(200);
  const proposed = (await proposedResponse.json()) as Envelope<{
    id: string | null;
    pending: { version: number } | null;
  }>;
  if (!proposed.data.id || !proposed.data.pending) {
    throw new Error("Expected a pending Agreement proposal.");
  }

  for (const [context, label] of [
    [mayaContext, "maya"],
    [danielContext, "daniel"],
  ] as const) {
    const currentRoomResponse = await context.request.get(
      `/api/cases/${caseId}/room`,
    );
    expect(currentRoomResponse.status()).toBe(200);
    const currentRoom = (await currentRoomResponse.json()) as Envelope<{
      roomVersion: number;
    }>;
    const decisionResponse = await context.request.post(
      `/api/cases/${caseId}/agreements/${proposed.data.id}/versions/${proposed.data.pending.version}/decisions`,
      {
        headers: { "Idempotency-Key": `${identity}_agreement_${label}` },
        data: {
          decision: "accept",
          expectedRoomVersion: currentRoom.data.roomVersion,
          expectedAgreementVersion: proposed.data.pending.version,
        },
      },
    );
    expect(decisionResponse.status()).toBe(200);
  }

  const activeRoomResponse = await mayaContext.request.get(
    `/api/cases/${caseId}/room`,
  );
  expect(activeRoomResponse.status()).toBe(200);
  const activeRoom = (await activeRoomResponse.json()) as Envelope<{
    agreement: { active: { version: number } | null } | null;
  }>;
  expect(activeRoom.data.agreement?.active?.version).toBe(
    proposed.data.pending.version,
  );
}

async function resolveRoomId(context: BrowserContext, caseId: string) {
  const response = await context.request.get(`/api/cases/${caseId}/room`);
  expect(response.status()).toBe(200);
  const room = (await response.json()) as Envelope<{ roomId: string }>;
  return room.data.roomId;
}

async function readActorFitDisposition(
  context: BrowserContext,
  caseId: string,
) {
  const response = await context.request.get(
    `/api/cases/${caseId}/repair-plan-design`,
  );
  expect(response.status()).toBe(200);
  const payload = (await response.json()) as Envelope<{
    currentSession: {
      actorFit: { disposition: "use_fit" | "use_general_set" } | null;
    } | null;
  }>;
  return payload.data.currentSession?.actorFit?.disposition ?? null;
}

async function readActorFitTime(
  context: BrowserContext,
  caseId: string,
): Promise<string | null> {
  const response = await context.request.get(
    `/api/cases/${caseId}/repair-plan-design`,
  );
  expect(response.status()).toBe(200);
  const payload = (await response.json()) as Envelope<{
    currentSession: {
      actorFit: { fit: { time: string } | null } | null;
    } | null;
  }>;
  return payload.data.currentSession?.actorFit?.fit?.time ?? null;
}

async function returnToPlanningTab(page: Page) {
  await page.bringToFront();
  await page.evaluate(() => {
    window.dispatchEvent(new Event("focus"));
    document.dispatchEvent(new Event("visibilitychange"));
  });
}

async function readActivatedPlanBoundary(
  context: BrowserContext,
  caseId: string,
) {
  const response = await context.request.get(
    `/api/cases/${caseId}/repair-plan-design`,
  );
  expect(response.status()).toBe(200);
  const design = (await response.json()) as Envelope<{
    activePlan: {
      id: string;
      version: number;
      draftVersion: number | null;
    } | null;
    history: readonly {
      id: string;
      state: string;
      activatedPlanId: string | null;
    }[];
  }>;
  const activePlan = design.data.activePlan;
  const activation = activePlan
    ? design.data.history.find(
        (item) =>
          item.state === "activated" && item.activatedPlanId === activePlan.id,
      )
    : null;
  if (!activePlan || !activePlan.draftVersion || !activation) {
    throw new Error("Expected the activated contextual Plan boundary.");
  }
  return { activePlan, activation };
}

test.skip(
  process.env.REPAIR_PLAN_CO_DESIGN_V1 !== "contextual",
  "RP-001D browser flow requires the contextual profile; legacy/default-off compatibility is covered by v6a tests.",
);

test("[RP-001D][NFR-PRIV-001][NFR-A11Y-001] co-designs one exact Plan through private choices and shared overlap", async ({
  baseURL,
  browser,
}) => {
  test.setTimeout(120_000);
  if (!baseURL) throw new Error("Playwright base URL is required.");
  const identity = `rp001d_${Date.now()}`;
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
    const mayaDesign = mayaPage.getByTestId("repair-plan-design");
    const danielDesign = danielPage.getByTestId("repair-plan-design");
    await expect(mayaDesign).toBeVisible();
    await expect(danielDesign).toBeVisible();
    await expect(
      mayaPage.getByRole("heading", { name: "Choose a next step together" }),
    ).toBeVisible();
    await expect(
      danielPage.getByRole("button", {
        name: "Review the shared options privately",
      }),
    ).toBeVisible();

    const privateStart = mayaPage.getByRole("button", {
      name: "Review the shared options privately",
    });
    await mayaPage.setViewportSize({ width: 320, height: 800 });
    await mayaPage.evaluate(() => {
      document.documentElement.style.fontSize = "200%";
    });
    await expect(privateStart).toBeVisible();
    const enlargedStartLayout = await mayaPage.evaluate(() => ({
      documentWidth: Math.max(
        document.body.scrollWidth,
        document.documentElement.scrollWidth,
      ),
      overflowingElements: Array.from(
        document.body.querySelectorAll<HTMLElement>("*"),
      )
        .map((element) => {
          const bounds = element.getBoundingClientRect();
          return {
            name: element.tagName.toLowerCase(),
            text: element.textContent?.trim().slice(0, 80),
            left: Math.round(bounds.left),
            right: Math.round(bounds.right),
            width: Math.round(bounds.width),
          };
        })
        .filter(
          ({ left, right, width }) =>
            width > 1 && (left < -1 || right > window.innerWidth + 1),
        )
        .slice(0, 12),
      viewportWidth: window.innerWidth,
    }));
    expect(
      enlargedStartLayout.documentWidth,
      `Horizontal overflow at 320px and 200% text resize: ${JSON.stringify(enlargedStartLayout)}`,
    ).toBeLessThanOrEqual(enlargedStartLayout.viewportWidth);
    await privateStart.focus();
    await expect(privateStart).toBeFocused();
    await mayaPage.keyboard.press("Enter");
    await expect(
      mayaPage.getByRole("heading", { name: "Choose your private fit" }),
    ).toBeVisible();
    await mayaPage.evaluate(() => {
      document.documentElement.style.fontSize = "";
    });
    await mayaPage.setViewportSize({ width: 1280, height: 720 });
    await danielPage.reload();
    await expect(
      danielPage.getByRole("heading", { name: "Choose your private fit" }),
    ).toBeVisible();

    const mayaGeneralOptions = mayaPage.getByRole("button", {
      name: "Use the reviewed general options",
      exact: true,
    });
    await mayaGeneralOptions.focus();
    await expect(mayaGeneralOptions).toBeFocused();
    await mayaPage.keyboard.press("Enter");
    await expect(mayaDesign).toContainText(
      "Your private planning preference was saved",
    );
    await danielPage.reload();
    await danielPage
      .getByRole("button", {
        name: "Use the reviewed general options",
        exact: true,
      })
      .click();
    await expect(danielDesign).toContainText(
      "Your private planning preference was saved",
    );

    await mayaPage.reload();
    await expect(
      mayaPage.getByRole("button", { name: "Prepare shared options" }),
    ).toBeVisible();
    await mayaPage
      .getByRole("button", { name: "Prepare shared options" })
      .click();
    await expect(
      mayaPage.getByRole("heading", {
        name: "Choose privately from the shared options",
      }),
    ).toBeVisible();
    await danielPage.reload();

    const mayaCandidate = mayaPage.getByTestId("repair-plan-candidate").first();
    const danielCandidate = danielPage
      .getByTestId("repair-plan-candidate")
      .first();
    await expect(mayaCandidate).toBeVisible();
    await expect(danielCandidate).toBeVisible();
    const mayaPreferredButton = mayaCandidate.getByRole("button", {
      name: "Mark preferred",
    });
    await mayaPreferredButton.focus();
    await expect(mayaPreferredButton).toBeFocused();
    await mayaPage.keyboard.press("Enter");
    await expect(
      mayaCandidate.getByRole("button", { name: "Preferred ✓" }),
    ).toHaveAttribute("aria-pressed", "true");
    const mayaSaveChoice = mayaPage.getByRole("button", {
      name: "Save my private choice",
    });
    await mayaSaveChoice.focus();
    await expect(mayaSaveChoice).toBeFocused();
    await mayaPage.keyboard.press("Enter");
    await expect(mayaDesign).toContainText("Your private ballot was saved");

    await danielPage.reload();
    await danielPage
      .getByTestId("repair-plan-candidate")
      .first()
      .getByRole("button", { name: "Mark preferred" })
      .click();
    await danielPage
      .getByRole("button", { name: "Save my private choice" })
      .click();
    await expect(
      danielPage.getByRole("heading", { name: "A common option can be seen" }),
    ).toBeVisible();
    await expect(danielPage.locator("body")).not.toContainText(
      "MAYA_PRIVATE_V5A_SETUP_CANARY",
    );
    await expect(danielPage.locator("body")).not.toContainText(
      "use_general_set",
    );

    await mayaPage.reload();
    await expect(
      mayaPage.getByRole("heading", { name: "A common option can be seen" }),
    ).toBeVisible();
    await mayaPage
      .getByRole("button", { name: "Propose shared draft" })
      .click();
    await expect(
      mayaPage.getByRole("heading", {
        name: "Review and confirm the exact draft",
      }),
    ).toBeVisible();
    await danielPage.reload();
    await expect(
      danielPage.getByRole("heading", {
        name: "Review and confirm the exact draft",
      }),
    ).toBeVisible();

    await mayaPage
      .getByRole("button", { name: "Confirm this exact draft privately" })
      .click();
    await expect(mayaPage.locator("body")).toContainText(
      "Your confirmation was saved privately",
    );
    await danielPage.reload();
    await expect(
      danielPage.getByRole("button", {
        name: "Confirm this exact draft privately",
      }),
    ).toBeVisible();
    await expect(danielPage.locator("body")).not.toContainText(
      "Your confirmation was saved privately",
    );

    const danielConfirmDraft = danielPage.getByRole("button", {
      name: "Confirm this exact draft privately",
    });
    await danielConfirmDraft.focus();
    await expect(danielConfirmDraft).toBeFocused();
    await danielPage.keyboard.press("Enter");
    await expect(danielPage.locator("body")).toContainText(
      "Your confirmation was saved privately",
    );
    await expect(
      danielPage.getByText("Current canonical Plan", { exact: true }),
    ).toBeVisible();
    await mayaPage.reload();
    await expect(
      mayaPage.getByText("Current canonical Plan", { exact: true }),
    ).toBeVisible();

    for (const page of [mayaPage, danielPage]) {
      await page.goto("/plans");
      await expect(
        page.getByRole("heading", {
          level: 1,
          name: "Your shared next steps.",
        }),
      ).toBeVisible();
      await expect(
        page.getByRole("heading", { level: 2, name: "Current plans" }),
      ).toBeVisible();
      const currentPlanRow = casePlanRows(page, caseId);
      await expect(currentPlanRow).toHaveCount(1);
      await expect(
        currentPlanRow.getByRole("heading", {
          level: 3,
          name: "Cook a simple meal together",
        }),
      ).toBeVisible();
      await expect(
        currentPlanRow.getByText("Active plan", { exact: true }),
      ).toBeVisible();
      await expect(
        currentPlanRow.getByRole("link", { name: "Open Repair Plan" }),
      ).toBeVisible();
      await expect(
        currentPlanRow.getByRole("link", { name: "Conversation" }),
      ).toBeVisible();
      await expect(page.locator("body")).not.toContainText(
        "MAYA_PRIVATE_V5A_SETUP_CANARY",
      );
    }

    const roomId = await resolveRoomId(mayaContext, caseId);
    await mayaPage.goto(`/rooms/${roomId}`);
    const repairPlanCard = await openDetailsPath(mayaPage, "Repair Plan");
    if ((await repairPlanCard.getAttribute("open")) === null) {
      await repairPlanCard.locator(":scope > summary").click();
    }
    await expect(
      repairPlanCard.getByTestId("repair-plan-design"),
    ).toBeVisible();

    await mayaPage.setViewportSize({ width: 390, height: 844 });
    await mayaPage.goto(`/rooms/${roomId}`);
    await mayaPage.getByRole("button", { name: "Open Room tools" }).click();
    await expect(
      mayaPage.getByRole("complementary", { name: "Room support" }),
    ).toBeVisible();
    const mobileRepairPlanCard = await openDetailsPath(mayaPage, "Repair Plan");
    if ((await mobileRepairPlanCard.getAttribute("open")) === null) {
      await mobileRepairPlanCard.locator(":scope > summary").click();
    }
    await expect(
      mobileRepairPlanCard.getByTestId("repair-plan-design"),
    ).toBeVisible();
    await expect(mayaPage.locator("#mobile-room-support-sheet")).toHaveCSS(
      "opacity",
      "1",
    );
    expect(
      await mayaPage.evaluate(
        () =>
          document.documentElement.scrollWidth -
          document.documentElement.clientWidth,
      ),
    ).toBeLessThanOrEqual(0);
    const accessibility = await new AxeBuilder({ page: mayaPage }).analyze();
    expect(
      accessibility.violations.filter(
        (violation) =>
          violation.impact === "critical" || violation.impact === "serious",
      ),
    ).toEqual([]);

    const firstPlanBoundary = await readActivatedPlanBoundary(
      mayaContext,
      caseId,
    );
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
    await mayaPage
      .getByRole("button", {
        name: "Use the reviewed general options",
        exact: true,
      })
      .click();
    await danielPage.reload();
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
    await danielPage.reload();
    await mayaPage
      .getByTestId("repair-plan-candidate")
      .first()
      .getByRole("button", { name: "Mark preferred" })
      .click();
    await mayaPage
      .getByRole("button", { name: "Save my private choice" })
      .click();
    await danielPage.reload();
    await danielPage
      .getByTestId("repair-plan-candidate")
      .first()
      .getByRole("button", { name: "Mark preferred" })
      .click();
    await danielPage
      .getByRole("button", { name: "Save my private choice" })
      .click();
    await expect(
      danielPage.getByRole("heading", { name: "A common option can be seen" }),
    ).toBeVisible();
    await mayaPage.reload();
    await mayaPage
      .getByRole("button", { name: "Propose shared draft" })
      .click();
    await expect(
      mayaPage.getByRole("heading", {
        name: "Review and confirm the exact draft",
      }),
    ).toBeVisible();
    await danielPage.reload();
    await expect(
      danielPage.getByRole("heading", {
        name: "Review and confirm the exact draft",
      }),
    ).toBeVisible();
    await mayaPage
      .getByRole("button", { name: "Confirm this exact draft privately" })
      .click();
    await danielPage.reload();
    await danielPage
      .getByRole("button", { name: "Confirm this exact draft privately" })
      .click();
    await expect(danielPage.locator("body")).toContainText(
      "Your confirmation was saved privately",
    );
    await expect(
      danielPage.getByText("Current canonical Plan", { exact: true }),
    ).toBeVisible();

    const replacementPlanBoundary = await readActivatedPlanBoundary(
      mayaContext,
      caseId,
    );
    expect(replacementPlanBoundary.activePlan.id).not.toBe(
      firstPlanBoundary.activePlan.id,
    );

    for (const page of [mayaPage, danielPage]) {
      await page.goto("/plans");
      await expect(
        page.getByRole("heading", { level: 2, name: "Current plans" }),
      ).toBeVisible();
      const currentPlanRow = casePlanRows(page, caseId);
      await expect(currentPlanRow).toHaveCount(1);
      await expect(
        currentPlanRow.getByRole("heading", {
          level: 3,
          name: "Cook a simple meal together",
        }),
      ).toBeVisible();
    }

    const cancellationResponse = await danielContext.request.post(
      `/api/cases/${caseId}/repair-plans/${replacementPlanBoundary.activePlan.id}/cancel`,
      {
        headers: { "Idempotency-Key": `${identity}_history_cancel` },
        data: {
          expectedRoundVersion: null,
          expectedDesignSessionId: replacementPlanBoundary.activation.id,
          expectedDesignDraftVersion:
            replacementPlanBoundary.activePlan.draftVersion,
          expectedPlanVersion: replacementPlanBoundary.activePlan.version,
        },
      },
    );
    expect(cancellationResponse.status()).toBe(200);

    for (const page of [mayaPage, danielPage]) {
      await page.goto("/plans");
      await expect(casePlanRows(page, caseId)).toHaveCount(0);
      await page.goto("/plans?view=history");
      await expect(
        page.getByRole("heading", { level: 2, name: "History" }),
      ).toBeVisible();
      const historyRows = casePlanRows(page, caseId).filter({
        has: page.getByRole("heading", {
          level: 3,
          name: "Cook a simple meal together",
        }),
      });
      await expect(historyRows).toHaveCount(2);
      await expect(
        historyRows.filter({ hasText: "Replaced by a newer plan" }),
      ).toHaveCount(1);
      await expect(historyRows.filter({ hasText: "Cancelled" })).toHaveCount(1);
      await expect(
        historyRows.getByRole("link", { name: "Review record" }),
      ).toHaveCount(2);
      await expect(
        historyRows.getByRole("link", { name: "Review record" }).first(),
      ).toHaveAttribute("href", `/cases/${caseId}/repair-plan`);
      await expect(page.locator("body")).not.toContainText("Daniel cancelled");
      await expect(page.locator("body")).not.toContainText(
        "MAYA_PRIVATE_V5A_SETUP_CANARY",
      );
    }
  } finally {
    await mayaContext.close();
    await danielContext.close();
  }
});

test("[RP-001D][NFR-PRIV-001] recovers role-swapped no-overlap through one bounded alternative and tab refresh", async ({
  baseURL,
  browser,
}) => {
  test.setTimeout(120_000);
  if (!baseURL) throw new Error("Playwright base URL is required.");
  const identity = `rp001d_refinement_${Date.now()}`;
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
  let mayaStalePage: Page | null = null;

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

    await mayaPage
      .getByRole("button", {
        name: "Use my private fit",
        exact: true,
      })
      .click();
    await danielPage.reload();
    await danielPage
      .getByRole("button", {
        name: "Use my private fit",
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
    await expect(
      danielPage.getByRole("heading", {
        name: "Choose privately from the shared options",
      }),
    ).toBeVisible();

    // Daniel submits first to exercise the role-swapped public transition.
    await danielPage
      .getByTestId("repair-plan-candidate")
      .nth(1)
      .getByRole("button", { name: "Mark preferred" })
      .click();
    await danielPage
      .getByRole("button", { name: "Save my private choice" })
      .click();
    await expect(danielPage.locator("body")).toContainText(
      "Your private ballot was saved",
    );

    // Keep a stale Maya tab open, then return to it after the second ballot.
    mayaStalePage = await mayaContext.newPage();
    await mayaStalePage.goto(`/cases/${caseId}/repair-plan`);
    await expect(
      mayaStalePage.getByRole("heading", {
        name: "Choose privately from the shared options",
      }),
    ).toBeVisible();
    await mayaPage.bringToFront();

    await mayaPage
      .getByTestId("repair-plan-candidate")
      .nth(0)
      .getByRole("button", { name: "Mark preferred" })
      .click();
    await mayaPage
      .getByRole("button", { name: "Save my private choice" })
      .click();
    await expect(
      mayaPage.getByRole("heading", { name: "No common option was found" }),
    ).toBeVisible();

    await returnToPlanningTab(mayaStalePage);
    await expect(
      mayaStalePage.getByRole("heading", {
        name: "No common option was found",
      }),
    ).toBeVisible();
    await expect(mayaStalePage.locator("body")).not.toContainText(
      "MAYA_PRIVATE_V5A_SETUP_CANARY",
    );
    await expect(mayaStalePage.locator("body")).not.toContainText(
      "use_general_set",
    );

    await mayaStalePage
      .getByRole("button", { name: "Request one bounded alternative" })
      .click();
    await expect(mayaStalePage.locator("body")).toContainText(
      "Your request for a bounded alternative was saved privately",
    );
    await danielPage.reload();
    await danielPage
      .getByRole("button", { name: "Request one bounded alternative" })
      .click();
    await expect(danielPage.locator("body")).toContainText(
      "Your request for a bounded alternative was saved privately",
    );
    await expect(
      danielPage.getByRole("heading", {
        name: "Prepare one bounded alternative",
      }),
    ).toBeVisible();

    await mayaPage.bringToFront();
    await returnToPlanningTab(mayaStalePage);
    await expect(
      mayaStalePage.getByRole("heading", {
        name: "Prepare one bounded alternative",
      }),
    ).toBeVisible();

    await danielPage
      .getByRole("button", { name: "Prepare the bounded alternative" })
      .click();
    await expect(
      danielPage.getByRole("heading", {
        name: "Choose privately from the shared options",
      }),
    ).toBeVisible();
    await mayaPage.bringToFront();
    await returnToPlanningTab(mayaStalePage);
    await expect(
      mayaStalePage.getByRole("heading", {
        name: "Choose privately from the shared options",
      }),
    ).toBeVisible();

    await mayaStalePage
      .getByTestId("repair-plan-candidate")
      .nth(0)
      .getByRole("button", { name: "Mark preferred" })
      .click();
    await mayaStalePage
      .getByRole("button", { name: "Save my private choice" })
      .click();
    await danielPage
      .getByTestId("repair-plan-candidate")
      .nth(0)
      .getByRole("button", { name: "Mark preferred" })
      .click();
    await danielPage
      .getByRole("button", { name: "Save my private choice" })
      .click();
    await expect(
      danielPage.getByRole("heading", { name: "A common option can be seen" }),
    ).toBeVisible();
    await mayaPage.bringToFront();
    await returnToPlanningTab(mayaStalePage);
    await expect(
      mayaStalePage.getByRole("heading", {
        name: "A common option can be seen",
      }),
    ).toBeVisible();
  } finally {
    await mayaStalePage?.close();
    await mayaContext.close();
    await danielContext.close();
  }
});

test("[RP-001D][NFR-PRIV-001] invalidates a stale-source ballot without suppressing ordinary Room access", async ({
  baseURL,
  browser,
}) => {
  test.setTimeout(120_000);
  if (!baseURL) throw new Error("Playwright base URL is required.");
  const identity = `rp001d_stale_source_${Date.now()}`;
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
  let mayaStalePage: Page | null = null;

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
    await authorizeActiveAgreement(
      mayaContext,
      danielContext,
      caseId,
      identity,
    );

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

    await mayaPage
      .getByRole("button", {
        name: "Use the reviewed general options",
        exact: true,
      })
      .click();
    await danielPage.reload();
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
    await expect(
      danielPage.getByRole("heading", {
        name: "Choose privately from the shared options",
      }),
    ).toBeVisible();

    const designResponse = await mayaContext.request.get(
      `/api/cases/${caseId}/repair-plan-design`,
    );
    expect(designResponse.status()).toBe(200);
    const design = (await designResponse.json()) as Envelope<{
      currentSession: {
        id: string;
        version: number;
        candidateSetVersion: number;
        candidates: readonly { id: string }[];
        actorBallot: null;
      } | null;
    }>;
    const session = design.data.currentSession;
    const candidate = session?.candidates[0];
    if (!session || !candidate) throw new Error("Expected an open ballot.");

    mayaStalePage = await mayaContext.newPage();
    await mayaStalePage.goto(`/cases/${caseId}/repair-plan`);
    await expect(
      mayaStalePage.getByRole("heading", {
        name: "Choose privately from the shared options",
      }),
    ).toBeVisible();
    await mayaPage.bringToFront();

    const roomResponse = await mayaContext.request.get(
      `/api/cases/${caseId}/room`,
    );
    expect(roomResponse.status()).toBe(200);
    const room = (await roomResponse.json()) as Envelope<{
      roomVersion: number;
      agreement: {
        id: string | null;
        active: { version: number } | null;
      } | null;
    }>;
    if (!room.data.agreement?.id || !room.data.agreement.active) {
      throw new Error("Expected the active source Agreement.");
    }
    const retiredResponse = await mayaContext.request.post(
      `/api/cases/${caseId}/agreements/${room.data.agreement.id}/actions`,
      {
        headers: { "Idempotency-Key": `${identity}_agreement_retire` },
        data: {
          action: "retire",
          expectedRoomVersion: room.data.roomVersion,
          expectedAgreementVersion: room.data.agreement.active.version,
        },
      },
    );
    expect(retiredResponse.status()).toBe(200);

    const staleBallotResponse = await mayaContext.request.put(
      `/api/cases/${caseId}/repair-plan-design-sessions/${session.id}/ballot`,
      {
        headers: { "Idempotency-Key": `${identity}_stale_ballot` },
        data: {
          expectedSessionVersion: session.version,
          expectedCandidateSetVersion: session.candidateSetVersion,
          expectedBallotVersion: 0,
          preferredCandidateId: candidate.id,
          openToCandidateId: null,
        },
      },
    );
    expect(staleBallotResponse.status()).toBe(409);
    const staleBallot = (await staleBallotResponse.json()) as ErrorPayload;
    expect(staleBallot.error?.code).toBe("stale_version");

    await mayaStalePage.reload();
    await expect(
      mayaStalePage.getByRole("link", { name: "← Return to conversation" }),
    ).toBeVisible();
    await mayaStalePage
      .getByText("Earlier planning sessions", { exact: true })
      .click();
    await expect(
      mayaStalePage.getByText("Session invalidated and replaced", {
        exact: true,
      }),
    ).toBeVisible();
    await expect(mayaStalePage.locator("body")).not.toContainText(
      "MAYA_PRIVATE_V5A_SETUP_CANARY",
    );
    await expect(mayaStalePage.locator("body")).not.toContainText(
      "Choose privately from the shared options",
    );

    const roomId = await resolveRoomId(mayaContext, caseId);
    await mayaStalePage.goto(`/rooms/${roomId}`);
    const composer = mayaStalePage.getByLabel("Message the room");
    await expect(composer).toBeEnabled();
    await composer.fill("Continue the ordinary Room conversation.");
    await expect(composer).toHaveValue(
      "Continue the ordinary Room conversation.",
    );
  } finally {
    await mayaStalePage?.close();
    await mayaContext.close();
    await danielContext.close();
  }
});

test("[RP-001D][NFR-PRIV-001] keeps the remaining private fit after one participant withdraws", async ({
  baseURL,
  browser,
}) => {
  test.setTimeout(120_000);
  if (!baseURL) throw new Error("Playwright base URL is required.");
  const identity = `rp001d_withdraw_fit_${Date.now()}`;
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
    await authorizeActiveAgreement(
      mayaContext,
      danielContext,
      caseId,
      identity,
    );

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

    await mayaPage
      .getByRole("button", { name: "Use my private fit", exact: true })
      .click();
    await expect(mayaPage.locator("body")).toContainText(
      "Your private planning preference was saved",
    );
    await danielPage.reload();
    await danielPage
      .getByRole("button", { name: "Use my private fit", exact: true })
      .click();
    await expect(danielPage.locator("body")).toContainText(
      "Your private planning preference was saved",
    );

    expect(await readActorFitDisposition(mayaContext, caseId)).toBe("use_fit");
    expect(await readActorFitDisposition(danielContext, caseId)).toBe(
      "use_fit",
    );

    await mayaPage.reload();
    await mayaPage.getByRole("button", { name: "Withdraw my fit" }).click();
    await expect(mayaPage.locator("body")).toContainText(
      "Your private fit was withdrawn. The shared Room remains available.",
    );
    await expect(
      mayaPage.getByRole("button", { name: "Withdraw my fit" }),
    ).toHaveCount(0);
    await expect(
      mayaPage.getByRole("button", {
        name: "Use my private fit",
        exact: true,
      }),
    ).toBeVisible();

    await expect(danielPage.locator("body")).not.toContainText(
      "MAYA_PRIVATE_V5A_SETUP_CANARY",
    );
    await danielPage.reload();
    await expect(danielPage.locator("body")).toContainText(
      "Your current choice is saved privately",
    );
    expect(await readActorFitDisposition(mayaContext, caseId)).toBeNull();
    expect(await readActorFitDisposition(danielContext, caseId)).toBe(
      "use_fit",
    );

    const roomId = await resolveRoomId(mayaContext, caseId);
    await mayaPage.goto(`/rooms/${roomId}`);
    const composer = mayaPage.getByLabel("Message the room");
    await expect(composer).toBeEnabled();
    await composer.fill("Continue the ordinary Room conversation.");
    await expect(composer).toHaveValue(
      "Continue the ordinary Room conversation.",
    );
  } finally {
    await mayaContext.close();
    await danielContext.close();
  }
});

test("[RP-001D][NFR-PRIV-001] rejects a stale private fit edit and reloads the current owner state", async ({
  baseURL,
  browser,
}) => {
  test.setTimeout(120_000);
  if (!baseURL) throw new Error("Playwright base URL is required.");
  const identity = `rp001d_concurrent_fit_${Date.now()}`;
  const mayaContext = await browser.newContext({
    baseURL,
    timezoneId: "Europe/London",
  });
  const danielContext = await browser.newContext({
    baseURL,
    timezoneId: "Europe/London",
  });
  const mayaPage = await mayaContext.newPage();
  const mayaStalePage = await mayaContext.newPage();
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
    await authorizeActiveAgreement(
      mayaContext,
      danielContext,
      caseId,
      identity,
    );

    await mayaPage.goto(`/cases/${caseId}/repair-plan`);
    await mayaPage
      .getByRole("button", {
        name: "Review the shared options privately",
      })
      .click();
    await expect(
      mayaPage.getByRole("heading", { name: "Choose your private fit" }),
    ).toBeVisible();

    await mayaStalePage.goto(`/cases/${caseId}/repair-plan`);
    await expect(
      mayaStalePage.getByRole("heading", { name: "Choose your private fit" }),
    ).toBeVisible();

    await mayaPage.getByLabel("Time available").selectOption("ten_minutes");
    await mayaPage
      .getByRole("button", { name: "Use my private fit", exact: true })
      .click();
    await expect(mayaPage.locator("body")).toContainText(
      "Your private planning preference was saved",
    );

    await mayaStalePage
      .getByLabel("Time available")
      .selectOption("more_than_thirty_minutes");
    await mayaStalePage
      .getByRole("button", { name: "Use my private fit", exact: true })
      .click();
    await expect(mayaStalePage.locator("body")).toContainText(
      "This shared planning state changed. The current permitted state was reloaded; review it before trying again.",
    );
    await expect(mayaStalePage.getByLabel("Time available")).toHaveValue(
      "ten_minutes",
    );
    await expect(mayaStalePage.locator("body")).toContainText(
      "Your current choice is saved privately",
    );
    expect(await readActorFitTime(mayaContext, caseId)).toBe("ten_minutes");
  } finally {
    await mayaStalePage.close();
    await mayaContext.close();
    await danielContext.close();
  }
});
