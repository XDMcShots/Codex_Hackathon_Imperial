import AxeBuilder from "@axe-core/playwright";
import {
  expect,
  test,
  type BrowserContext,
  type Locator,
  type Page,
} from "@playwright/test";

import { createActiveRoom, startSession } from "./support/active-room";
import { openDetailsPath } from "./support/details-card";

type Envelope<T> = Readonly<{ data: T }>;

async function authorizeSharedFrame(
  proposerContext: BrowserContext,
  partnerContext: BrowserContext,
  caseId: string,
  identity: string,
) {
  const roomResponse = await proposerContext.request.get(
    `/api/cases/${caseId}/room`,
  );
  expect(roomResponse.status()).toBe(200);
  const room = (await roomResponse.json()) as Envelope<{
    roomVersion: number;
    charter: { version: number };
  }>;
  const proposedResponse = await proposerContext.request.post(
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
  const approvedResponse = await partnerContext.request.post(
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
  const frameResponse = await proposerContext.request.post(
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

async function expectCurrentExchange(
  page: Page,
  expected: Locator,
  moduleExists = true,
) {
  await page.bringToFront();
  const reload = page.getByRole("link", {
    name: "Reload Room tools",
    exact: true,
  });
  await expect(expected.or(reload).first()).toBeVisible();
  // No checkpoint has an unsent module draft. Recover only an explicit
  // connection hold, then check the same state after acknowledged commands.
  if (await reload.isVisible()) {
    await reload.click();
    await expect(page.locator('[role="status"][data-state]')).toHaveAttribute(
      "data-state",
      "live",
    );
    await openDetailsPath(page, "Perspective Exchange");
    if (moduleExists)
      await openDetailsPath(
        page,
        "Perspective Exchange",
        "Represent before responding",
      );
  }
  await expect(expected).toBeVisible();
}

async function exchangeCommand(page: Page, name: string) {
  const response = page.waitForResponse(
    (candidate) =>
      candidate.request().method() === "POST" &&
      new URL(candidate.url()).pathname.includes("/modules/"),
  );
  await page.getByRole("button", { name, exact: true }).click();
  const acknowledged = await response;
  expect(acknowledged.status()).toBe(200);
  expect((await acknowledged.json()).receipt.operationId).toBeTruthy();
}

async function completePerspectiveExchange(
  input: Readonly<{
    proposer: Page;
    partner: Page;
    proposerPerspective: string;
    partnerRestatement: string;
    partnerPerspective: string;
    proposerRestatement: string;
    finalReview: "Accurate enough" | "Keep disputed" | "Mark unknown";
  }>,
) {
  for (const page of [input.proposer, input.partner]) {
    await page.bringToFront();
    await expect(page.locator('[role="status"][data-state]')).toHaveAttribute(
      "data-state",
      "live",
    );
    await openDetailsPath(page, "Perspective Exchange");
  }
  await expectCurrentExchange(
    input.proposer,
    input.proposer.getByRole("button", {
      name: "Propose exchange",
      exact: true,
    }),
    false,
  );
  await exchangeCommand(input.proposer, "Propose exchange");
  await expectCurrentExchange(
    input.partner,
    input.partner.getByText("Waiting for separate decisions", { exact: true }),
  );
  await exchangeCommand(input.partner, "Accept privately");
  await expect(input.proposer.locator("body")).not.toContainText(
    "Your acceptance is saved privately.",
  );
  await expectCurrentExchange(
    input.proposer,
    input.proposer.getByRole("button", {
      name: "Accept privately",
      exact: true,
    }),
  );
  await exchangeCommand(input.proposer, "Accept privately");
  await expectCurrentExchange(
    input.proposer,
    input.proposer.getByText("Your private workspace", { exact: true }),
  );
  for (const page of [input.proposer, input.partner]) {
    await expect(page.getByLabel("Message the room")).toBeEnabled();
  }

  await input.proposer
    .getByLabel("Draft your perspective")
    .fill(input.proposerPerspective);
  await exchangeCommand(input.proposer, "Submit perspective");
  await expectCurrentExchange(
    input.partner,
    input.partner.getByText(input.proposerPerspective, { exact: true }),
  );
  await input.partner
    .getByLabel("Draft your restatement")
    .fill(input.partnerRestatement);
  await exchangeCommand(input.partner, "Submit restatement");
  await expectCurrentExchange(
    input.proposer,
    input.proposer.getByRole("button", {
      name: "Accurate enough",
      exact: true,
    }),
  );
  await exchangeCommand(input.proposer, "Accurate enough");

  await expectCurrentExchange(
    input.partner,
    input.partner.getByLabel("Draft your perspective"),
  );
  await input.partner
    .getByLabel("Draft your perspective")
    .fill(input.partnerPerspective);
  await exchangeCommand(input.partner, "Submit perspective");
  await expectCurrentExchange(
    input.proposer,
    input.proposer.getByText(input.partnerPerspective, { exact: true }),
  );
  await input.proposer
    .getByLabel("Draft your restatement")
    .fill(input.proposerRestatement);
  await exchangeCommand(input.proposer, "Submit restatement");
  await expectCurrentExchange(
    input.partner,
    input.partner.getByRole("button", { name: input.finalReview, exact: true }),
  );
  await exchangeCommand(input.partner, input.finalReview);
  for (const page of [input.proposer, input.partner]) {
    await expectCurrentExchange(
      page,
      page.getByText("Complete; no agreement is inferred", { exact: true }),
    );
    await openDetailsPath(
      page,
      "Perspective Exchange",
      "Represent before responding",
    );
    await expect(
      page.getByText("Complete; no agreement is inferred", { exact: true }),
    ).toBeVisible();
    await expect(page.getByLabel("Message the room")).toBeEnabled();
  }
}

async function openDetails(page: Page, label: string) {
  return label === "Working accord"
    ? openDetailsPath(page, "Agreement", label)
    : openDetailsPath(page, label);
}

async function activateAgreement(
  author: Page,
  firstDecision: Page,
  secondDecision: Page,
) {
  await openDetails(author, "Working accord");
  await author.getByRole("button", { name: "Draft with Emorapy" }).click();
  const exactProposal =
    "If a plan changes, send a brief update when reasonably able.";
  await expect(
    author.getByRole("heading", { name: exactProposal }),
  ).toBeVisible();
  await expect(
    author.getByRole("button", { name: "Accept exact v1" }),
  ).toBeAttached();
  for (const page of [firstDecision, secondDecision]) {
    if (page !== author) await page.reload();
  }
  for (const page of [firstDecision, secondDecision]) {
    await expect(
      page.getByRole("button", {
        name: "Accept exact v1",
        includeHidden: true,
      }),
    ).toBeAttached();
    await openDetails(page, "Working accord");
  }
  await firstDecision.getByRole("button", { name: "Accept exact v1" }).click();
  await expect(secondDecision.locator("body")).not.toContainText(
    "Your acceptance is saved privately.",
  );
  await secondDecision.getByRole("button", { name: "Accept exact v1" }).click();
  for (const page of [firstDecision, secondDecision]) {
    await expect(
      page.getByText("Exact version jointly active", { exact: true }),
    ).toBeAttached();
    await openDetails(page, "Working accord");
    await expect(
      page.getByText("Exact version jointly active", { exact: true }),
    ).toBeVisible();
    await expect(page.getByLabel("Message the room")).toBeEnabled();
  }
}

async function skipAgreement(actor: Page, partner: Page) {
  await openDetails(actor, "Working accord");
  await actor.getByRole("button", { name: "Skip for now" }).click();
  for (const page of [actor, partner]) {
    await expect(
      page.getByText("Skipped for now", { exact: true }).first(),
    ).toBeAttached();
    await openDetails(page, "Working accord");
    await expect(
      page.getByText("Skipped for now", { exact: true }).first(),
    ).toBeVisible();
    await expect(page.getByLabel("Message the room")).toBeEnabled();
  }
}

function activityCandidate(page: Page, title: string) {
  return page
    .locator("article")
    .filter({
      has: page.getByRole("heading", { name: title }),
    })
    .last();
}

async function openRepairPlan(page: Page) {
  await openDetails(page, "Repair Plan");
  await page.getByRole("link", { name: "Open Repair Plan" }).click();
  await expect(
    page.getByRole("heading", { name: "Repair Plan", exact: true }),
  ).toBeVisible();
}

async function activatePlan(
  starter: Page,
  partner: Page,
  firstConfirmation: Page,
  secondConfirmation: Page,
) {
  await openRepairPlan(starter);
  await starter
    .getByRole("button", { name: "Review options privately" })
    .click();
  await expect(
    activityCandidate(starter, "Cook a simple meal together"),
  ).toBeVisible();
  await openRepairPlan(partner);
  await expect(
    activityCandidate(partner, "Cook a simple meal together"),
  ).toBeVisible();
  await activityCandidate(starter, "Cook a simple meal together")
    .getByRole("button", { name: "Select privately" })
    .click();
  await expect(
    activityCandidate(starter, "Cook a simple meal together"),
  ).toContainText("Selected privately");
  await activityCandidate(partner, "Cook a simple meal together")
    .getByRole("button", { name: "Select privately" })
    .click();
  await expect(
    partner.getByText("Exact mutual selection", { exact: true }),
  ).toBeVisible();
  await starter.reload();
  for (const page of [starter, partner]) {
    await expect(
      page.getByText("Exact mutual selection", { exact: true }),
    ).toBeVisible();
  }
  await firstConfirmation
    .getByRole("button", { name: "Confirm this exact option" })
    .click();
  await expect(
    firstConfirmation.getByText("Your exact confirmation is saved privately.", {
      exact: false,
    }),
  ).toBeVisible();
  await expect(secondConfirmation.locator("body")).not.toContainText(
    "Your exact confirmation is saved privately.",
  );
  await secondConfirmation
    .getByRole("button", { name: "Confirm this exact option" })
    .click();
  await expect(
    secondConfirmation.getByText(/Shared plan · v1 · candidate v1/),
  ).toBeVisible();
  await Promise.all([starter.reload(), partner.reload()]);
  for (const page of [starter, partner]) {
    await expect(
      page.getByText(/Shared plan · v1 · candidate v1/),
    ).toBeVisible();
  }
}

async function resolveNoPlan(starter: Page, partner: Page) {
  await openRepairPlan(starter);
  await starter
    .getByRole("button", { name: "Review options privately" })
    .click();
  await expect(
    activityCandidate(starter, "Cook a simple meal together"),
  ).toBeVisible();
  await openRepairPlan(partner);
  await activityCandidate(starter, "Cook a simple meal together")
    .getByRole("button", { name: "Select privately" })
    .click();
  await expect(
    activityCandidate(starter, "Cook a simple meal together"),
  ).toContainText("Selected privately");
  await activityCandidate(partner, "Take a short parallel walk")
    .getByRole("button", { name: "Select privately" })
    .click();
  await expect(
    partner.getByText("No-plan continuation", { exact: true }),
  ).toBeVisible();
  await starter.reload();
  for (const page of [starter, partner]) {
    await expect(
      page.getByText("No-plan continuation", { exact: true }),
    ).toBeVisible();
    await expect(page.locator("body")).not.toContainText("selected Cook");
  }
}

async function chooseOutcome(
  page: Page,
  input: Readonly<{
    feltHeard: string;
    representation: string;
    realistic: string;
    effect: string;
    behavior: string;
  }>,
) {
  await page.getByLabel("Did you feel heard?").selectOption(input.feltHeard);
  await page
    .getByLabel("Was your experience represented accurately enough?")
    .selectOption(input.representation);
  await page
    .getByLabel("Did the agreement feel realistic?")
    .selectOption(input.realistic);
  await page
    .getByLabel("What effect did the activity or no-plan path have?")
    .selectOption(input.effect);
  await page
    .getByLabel("Did the agreed communication behavior occur?")
    .selectOption(input.behavior);
}

async function roomVersion(context: BrowserContext, caseId: string) {
  const response = await context.request.get(`/api/cases/${caseId}/room`);
  expect(response.status()).toBe(200);
  const room = (await response.json()) as Envelope<{ roomVersion: number }>;
  return room.data.roomVersion;
}

test("[EMO-M6-TRUE-001][S10-S13][NFR-PRIV-001][NFR-A11Y-001] composes the exact-plan path into incompatible private outcomes without locking chat", async ({
  baseURL,
  browser,
}) => {
  test.setTimeout(120_000);
  if (!baseURL) throw new Error("Playwright base URL is required.");
  const identity = `v6c_canonical_${Date.now()}`;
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
    );
    await Promise.all([
      mayaPage.goto(`/cases/${caseId}/room`),
      danielPage.goto(`/cases/${caseId}/room`),
    ]);

    await completePerspectiveExchange({
      proposer: mayaPage,
      partner: danielPage,
      proposerPerspective: "I felt overlooked when the plan changed.",
      partnerRestatement: "You felt overlooked by the unannounced change.",
      partnerPerspective: "I felt rushed and did not explain the change.",
      proposerRestatement: "You felt rushed and did not explain it clearly.",
      finalReview: "Accurate enough",
    });
    await authorizeSharedFrame(mayaContext, danielContext, caseId, identity);
    await Promise.all([mayaPage.reload(), danielPage.reload()]);
    await activateAgreement(mayaPage, danielPage, mayaPage);
    await activatePlan(mayaPage, danielPage, mayaPage, danielPage);

    const sharedVersionBeforeOutcomes = await roomVersion(mayaContext, caseId);
    await Promise.all([
      mayaPage.getByRole("link", { name: "Open privately" }).click(),
      danielPage.getByRole("link", { name: "Open privately" }).click(),
    ]);
    await mayaPage.getByRole("radio", { name: /Completed/ }).check();
    await mayaPage
      .getByRole("button", { name: "Save my private report" })
      .click();
    await danielPage.getByRole("radio", { name: /Not completed/ }).check();
    await danielPage
      .getByRole("button", { name: "Save my private report" })
      .click();

    await chooseOutcome(mayaPage, {
      feltHeard: "yes",
      representation: "yes",
      realistic: "yes",
      effect: "helped",
      behavior: "yes",
    });
    await mayaPage
      .getByLabel("Private reflection · optional")
      .fill("MAYA_V6C_PRIVATE_POSITIVE_CANARY");
    await mayaPage.getByRole("button", { name: "Submit privately" }).click();
    await chooseOutcome(danielPage, {
      feltHeard: "partly",
      representation: "no",
      realistic: "partly",
      effect: "added_stress",
      behavior: "no",
    });
    await danielPage
      .getByLabel("Private reflection · optional")
      .fill("DANIEL_V6C_PRIVATE_NEGATIVE_CANARY");
    await danielPage.getByRole("button", { name: "Submit privately" }).click();
    await Promise.all([mayaPage.reload(), danielPage.reload()]);
    await expect(mayaPage.locator("body")).not.toContainText(
      "DANIEL_V6C_PRIVATE_NEGATIVE_CANARY",
    );
    await expect(danielPage.locator("body")).not.toContainText(
      "MAYA_V6C_PRIVATE_POSITIVE_CANARY",
    );
    expect(await roomVersion(mayaContext, caseId)).toBe(
      sharedVersionBeforeOutcomes,
    );

    await mayaPage.setViewportSize({ width: 320, height: 720 });
    expect(
      await mayaPage.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth,
      ),
    ).toBeLessThanOrEqual(1);
    const accessibility = await new AxeBuilder({ page: mayaPage })
      .include("main")
      .analyze();
    expect(accessibility.violations).toEqual([]);
    await mayaPage.getByRole("link", { name: "Return to shared room" }).click();
    await mayaPage
      .getByLabel("Message the room")
      .fill("The canonical integrated chain returned to ordinary chat.");
    await mayaPage.getByRole("button", { name: "Send message" }).click();
    await expect(
      mayaPage
        .getByLabel("Room messages")
        .getByText(
          "The canonical integrated chain returned to ordinary chat.",
          {
            exact: true,
          },
        ),
    ).toBeVisible();
    await expect(mayaPage.getByLabel("Message the room")).toHaveValue("");
    await danielPage.goto(`/cases/${caseId}/room`);
    await expect(
      danielPage.getByText(
        "The canonical integrated chain returned to ordinary chat.",
        { exact: true },
      ),
    ).toBeVisible();
  } finally {
    await mayaContext.close();
    await danielContext.close();
  }
});

test("[EMO-M6-TRUE-002][S10-S13][NFR-PRIV-001] preserves role-swapped unresolved, no-plan, draft, and skip paths", async ({
  baseURL,
  browser,
}) => {
  test.setTimeout(120_000);
  if (!baseURL) throw new Error("Playwright base URL is required.");
  const identity = `v6c_role_swap_${Date.now()}`;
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
    );
    await Promise.all([
      mayaPage.goto(`/cases/${caseId}/room`),
      danielPage.goto(`/cases/${caseId}/room`),
    ]);

    await completePerspectiveExchange({
      proposer: danielPage,
      partner: mayaPage,
      proposerPerspective: "I felt uncertain about when to raise the change.",
      partnerRestatement:
        "You felt uncertain about the right time to raise it.",
      partnerPerspective: "I needed a brief update before making assumptions.",
      proposerRestatement: "You needed an update before drawing a conclusion.",
      finalReview: "Mark unknown",
    });
    await authorizeSharedFrame(danielContext, mayaContext, caseId, identity);
    await Promise.all([mayaPage.reload(), danielPage.reload()]);
    await skipAgreement(mayaPage, danielPage);
    await resolveNoPlan(danielPage, mayaPage);

    const sharedVersionBeforeOutcomes = await roomVersion(
      danielContext,
      caseId,
    );
    await Promise.all([
      mayaPage.getByRole("link", { name: "Open privately" }).click(),
      danielPage.getByRole("link", { name: "Open privately" }).click(),
    ]);
    await chooseOutcome(mayaPage, {
      feltHeard: "partly",
      representation: "partly",
      realistic: "not_applicable",
      effect: "mixed",
      behavior: "not_applicable",
    });
    await mayaPage
      .getByLabel("Private reflection · optional")
      .fill("MAYA_V6C_PRIVATE_DRAFT_CANARY");
    await mayaPage.getByRole("button", { name: "Save private draft" }).click();
    await expect(
      mayaPage.getByText("Your private draft was saved.", { exact: false }),
    ).toBeVisible();
    await danielPage
      .getByRole("button", { name: "Skip this follow-up" })
      .click();
    await expect(
      danielPage.getByText("Skipped privately.", { exact: false }),
    ).toBeVisible();
    await Promise.all([mayaPage.reload(), danielPage.reload()]);
    await expect(
      mayaPage.getByLabel("Private reflection · optional"),
    ).toHaveValue("MAYA_V6C_PRIVATE_DRAFT_CANARY");
    await expect(mayaPage.locator("body")).not.toContainText(
      "Skipped privately.",
    );
    await expect(danielPage.locator("body")).not.toContainText(
      "MAYA_V6C_PRIVATE_DRAFT_CANARY",
    );
    expect(await roomVersion(danielContext, caseId)).toBe(
      sharedVersionBeforeOutcomes,
    );

    await danielPage
      .getByRole("link", { name: "Return to shared room" })
      .click();
    await danielPage
      .getByLabel("Message the room")
      .fill("The role-swapped path also returned to ordinary chat.");
    await danielPage.getByRole("button", { name: "Send message" }).click();
    await mayaPage.goto(`/cases/${caseId}/room`);
    await expect(
      mayaPage.getByText(
        "The role-swapped path also returned to ordinary chat.",
        { exact: true },
      ),
    ).toBeVisible();
  } finally {
    await mayaContext.close();
    await danielContext.close();
  }
});
