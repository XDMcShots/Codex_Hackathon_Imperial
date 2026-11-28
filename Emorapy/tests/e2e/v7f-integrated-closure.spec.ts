import { test } from "./support/isolated-fictional-app";
import AxeBuilder from "@axe-core/playwright";
import { expect, type BrowserContext, type Page } from "@playwright/test";

import { ensureLinked, startSession } from "./support/active-room";
import { openDetailsPath } from "./support/details-card";

type Envelope<T> = Readonly<{ data: T }>;

type Principal = Readonly<{
  name: "Maya" | "Daniel";
  page: Page;
  context: BrowserContext;
}>;

type FullChain = Readonly<{
  caseId: string;
  neutralTopic: string;
}>;

async function prepareApprovedCapsule(
  principal: Principal,
  caseId: string,
  preparationVersion: number,
  identity: string,
) {
  const generated = await principal.context.request.post(
    `/api/cases/${caseId}/structure/runs`,
    {
      headers: { "Idempotency-Key": `${identity}_structure` },
      data: { expectedCaseVersion: preparationVersion },
    },
  );
  expect(generated.status()).toBe(200);
  const review = (await generated.json()) as Envelope<{
    items: readonly { id: string; version: number; itemType: string }[];
  }>;
  const observation = review.data.items.find(
    (item) => item.itemType === "observation",
  );
  if (!observation) throw new Error("Expected an observation item.");

  const confirmed = await principal.context.request.patch(
    `/api/cases/${caseId}/structure/items/${observation.id}`,
    {
      headers: { "Idempotency-Key": `${identity}_confirm` },
      data: { expectedVersion: observation.version, action: "confirm" },
    },
  );
  expect(confirmed.status()).toBe(200);
  const drafted = await principal.context.request.post(
    `/api/cases/${caseId}/capsules/runs`,
    {
      headers: { "Idempotency-Key": `${identity}_capsule` },
      data: {
        expectedCaseVersion: preparationVersion,
        sourceItemIds: [observation.id],
      },
    },
  );
  expect(drafted.status()).toBe(200);
  const capsules = (await drafted.json()) as Envelope<{
    capsules: readonly { id: string; version: number }[];
  }>;
  const capsule = capsules.data.capsules[0];
  if (!capsule) throw new Error("Expected a Context Capsule.");
  const approved = await principal.context.request.post(
    `/api/cases/${caseId}/capsules/${capsule.id}/decisions`,
    {
      headers: { "Idempotency-Key": `${identity}_approve` },
      data: { expectedVersion: capsule.version, action: "approve" },
    },
  );
  expect(approved.status()).toBe(200);
}

async function assertRenderedPrivateReview(principal: Principal) {
  await principal.page.reload();
  await expect(
    principal.page.getByRole("heading", {
      name: "Prepare privately before sharing anything.",
    }),
  ).toBeVisible();
  await principal.page.getByText("Structured review", { exact: true }).click();
  await expect(
    principal.page.getByLabel("Structured reflection items").locator("article"),
  ).toHaveCount(6);
  await principal.page.getByText("Context Capsule", { exact: true }).click();
  await expect(
    principal.page.getByText("1 source-approved", { exact: true }),
  ).toBeVisible();
}

async function markReady(principal: Principal) {
  await principal.page
    .getByRole("button", { name: "Mark this private path ready" })
    .click();
  await principal.page
    .getByLabel("Confirm readiness change")
    .getByRole("button", { name: "Confirm" })
    .click();
  await expect(
    principal.page.getByText("Your exact current private preparation", {
      exact: false,
    }),
  ).toBeVisible();
}

async function createRoomThroughRenderedStates(
  input: Readonly<{
    initiator: Principal;
    invited: Principal;
    maya: Principal;
    daniel: Principal;
    identity: string;
  }>,
): Promise<FullChain> {
  const { initiator, invited, maya, daniel, identity } = input;
  const neutralTopic = "A plan that changed";
  const initiatorCanary = `${initiator.name.toUpperCase()}_${identity}_PRIVATE`;
  const invitedCanary = `${invited.name.toUpperCase()}_${identity}_PRIVATE`;

  await ensureLinked(maya.context, daniel.context, `${identity}_link`);

  const createdResponse = await initiator.context.request.post("/api/cases", {
    headers: { "Idempotency-Key": `${identity}_private_case` },
    data: {
      privateTitle: `${initiator.name} integrated private title`,
      neutralTopic,
      incidentPrompt: `${initiatorCanary}: a shared plan changed without a clear update.`,
      desiredOutcome:
        "Keep both perspectives exact and choose a bounded next step.",
      readiness: "ready_for_structure",
    },
  });
  expect(createdResponse.status()).toBe(200);
  const created = (await createdResponse.json()) as Envelope<{ id: string }>;
  const caseId = created.data.id;
  await initiator.page.goto(`/cases/${caseId}/prepare`);
  await expect(
    initiator.page.getByRole("heading", {
      name: "Prepare privately before sharing anything.",
    }),
  ).toBeVisible();

  await prepareApprovedCapsule(initiator, caseId, 1, `${identity}_initiator`);
  await assertRenderedPrivateReview(initiator);
  await initiator.page
    .getByRole("link", { name: "Review neutral invitation" })
    .click();
  await expect(
    initiator.page.getByRole("heading", {
      name: `Here's what ${invited.name} will see.`,
    }),
  ).toBeVisible();
  await expect(initiator.page.locator("body")).not.toContainText(
    initiatorCanary,
  );
  await initiator.page.getByRole("button", { name: "Send invitation" }).click();
  await expect(
    initiator.page.getByRole("heading", { name: "Invitation sent." }),
  ).toBeVisible();

  const invitationResponse = await initiator.context.request.get(
    `/api/cases/${caseId}/invitation`,
  );
  expect(invitationResponse.status()).toBe(200);
  const invitation = (await invitationResponse.json()) as Envelope<{
    id: string;
  }>;
  await invited.page.goto(`/invites/${invitation.data.id}`);
  await expect(
    invited.page.getByRole("heading", {
      name: `${initiator.name} invited you to talk in a shared Room.`,
    }),
  ).toBeVisible();
  await expect(invited.page.locator("body")).not.toContainText(initiatorCanary);
  await invited.page.getByRole("button", { name: "Join this process" }).click();
  await invited.page.getByRole("button", { name: "Confirm decision" }).click();
  await expect(
    invited.page.getByText("You joined this case.", { exact: false }),
  ).toBeVisible();
  await invited.page
    .getByRole("link", { name: "Begin private preparation" })
    .click();
  await expect(invited.page).toHaveURL(new RegExp(`/cases/${caseId}/prepare$`));
  await invited.page
    .getByLabel("Private title")
    .fill(`${invited.name} integrated private title`);
  await invited.page
    .getByLabel("What happened from your view?")
    .fill(`${invitedCanary}: I had a constraint and did not explain it.`);
  await invited.page
    .getByLabel("What would feel useful?")
    .fill("Preserve the constraint without erasing the impact.");
  await invited.page
    .getByLabel("Private readiness")
    .selectOption("ready_for_structure");
  await invited.page
    .getByRole("button", { name: "Save private draft" })
    .click();
  await expect(
    invited.page.getByText("Saved privately.", { exact: true }),
  ).toBeVisible();
  await prepareApprovedCapsule(invited, caseId, 2, `${identity}_invited`);
  await assertRenderedPrivateReview(invited);
  await expect(invited.page.locator("body")).not.toContainText(initiatorCanary);
  await expect(initiator.page.locator("body")).not.toContainText(invitedCanary);

  await initiator.page.goto(`/cases/${caseId}/prepare`);
  await markReady(initiator);
  await markReady(invited);
  await expect(
    invited.page.getByText("Room handoff ready", { exact: true }),
  ).toBeVisible();
  await initiator.page.reload();
  await expect(
    initiator.page.getByText("Room handoff ready", { exact: true }),
  ).toBeVisible();
  await initiator.page
    .getByRole("button", { name: "Enter shared room" })
    .click();
  await expect(initiator.page).toHaveURL(/\/rooms\/[0-9a-f-]{36}$/);
  await expect
    .poll(async () =>
      (await invited.context.request.get(`/api/cases/${caseId}/room`)).status(),
    )
    .toBe(200);
  await invited.page.goto(`/cases/${caseId}/room`);
  for (const principal of [initiator, invited]) {
    await expect(
      principal.page.getByRole("heading", { name: neutralTopic }),
    ).toBeVisible();
    await expect(principal.page.getByLabel("Message the room")).toBeEnabled();
    await openDetailsPath(
      principal.page,
      "Context & AI settings",
      "Emorapy in this Room",
    );
    await expect(
      principal.page.getByText("What Emorapy can see", { exact: true }),
    ).toBeVisible();
  }

  return { caseId, neutralTopic };
}

async function authorizeSharedFrame(
  proposer: Principal,
  partner: Principal,
  caseId: string,
  identity: string,
) {
  const roomResponse = await proposer.context.request.get(
    `/api/cases/${caseId}/room`,
  );
  expect(roomResponse.status()).toBe(200);
  const room = (await roomResponse.json()) as Envelope<{
    roomVersion: number;
    charter: { version: number };
  }>;
  const proposedResponse = await proposer.context.request.post(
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
  const approvedResponse = await partner.context.request.post(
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
  const frameResponse = await proposer.context.request.post(
    `/api/cases/${caseId}/frames/runs`,
    {
      headers: { "Idempotency-Key": `${identity}_frame` },
      data: {
        expectedRoomVersion: approved.data.roomVersion,
        expectedCharterVersion: approved.data.charter.version,
      },
    },
  );
  expect(frameResponse.status()).toBe(200);
  await Promise.all([proposer.page.reload(), partner.page.reload()]);
  for (const principal of [proposer, partner]) {
    await openDetailsPath(principal.page, "Shared summary");
    await expect(
      principal.page.getByRole("heading", {
        name: "What is currently represented",
      }),
    ).toBeVisible();
  }
}

async function completePerspectiveExchange(
  proposer: Principal,
  partner: Principal,
) {
  await openDetailsPath(proposer.page, "Perspective Exchange");
  await openDetailsPath(partner.page, "Perspective Exchange");
  await proposer.page.getByRole("button", { name: "Propose exchange" }).click();
  await partner.page.getByRole("button", { name: "Accept privately" }).click();
  await proposer.page.getByRole("button", { name: "Accept privately" }).click();

  const firstPerspective = `${proposer.name} described the impact without assigning intent.`;
  await proposer.page
    .getByLabel("Draft your perspective")
    .fill(firstPerspective);
  await proposer.page
    .getByRole("button", { name: "Submit perspective" })
    .click();
  await partner.page
    .getByLabel("Draft your restatement")
    .fill(`I heard the impact described by ${proposer.name}.`);
  await partner.page
    .getByRole("button", { name: "Submit restatement" })
    .click();
  await proposer.page
    .getByRole("button", { name: "Accurate enough", exact: true })
    .click();

  await partner.page
    .getByLabel("Draft your perspective")
    .fill(`${partner.name} described the constraint without erasing impact.`);
  await partner.page
    .getByRole("button", { name: "Submit perspective" })
    .click();
  await proposer.page
    .getByLabel("Draft your restatement")
    .fill(`I heard the constraint described by ${partner.name}.`);
  await proposer.page
    .getByRole("button", { name: "Submit restatement" })
    .click();
  await partner.page
    .getByRole("button", { name: "Mark unknown", exact: true })
    .click();
  for (const principal of [proposer, partner]) {
    await expect(
      principal.page.getByText("Complete; no agreement is inferred", {
        exact: true,
      }),
    ).toBeAttached();
    await openDetailsPath(
      principal.page,
      "Perspective Exchange",
      "Represent before responding",
    );
    await expect(
      principal.page.getByText("Complete; no agreement is inferred", {
        exact: true,
      }),
    ).toBeVisible();
    await expect(principal.page.getByLabel("Message the room")).toBeEnabled();
  }
}

async function openDetails(page: Page, label: string) {
  return label === "Working accord"
    ? openDetailsPath(page, "Agreement", label)
    : openDetailsPath(page, label);
}

async function activateAgreement(
  author: Principal,
  firstDecision: Principal,
  secondDecision: Principal,
) {
  await openDetails(author.page, "Working accord");
  await author.page.getByRole("button", { name: "Draft with Emorapy" }).click();
  await expect(
    author.page.getByRole("button", { name: "Accept exact v1" }),
  ).toBeAttached();
  for (const principal of [firstDecision, secondDecision]) {
    if (principal.page !== author.page) await principal.page.reload();
  }
  for (const principal of [firstDecision, secondDecision]) {
    await expect(
      principal.page.getByRole("button", {
        name: "Accept exact v1",
        includeHidden: true,
      }),
    ).toBeAttached();
    await openDetails(principal.page, "Working accord");
  }
  await firstDecision.page
    .getByRole("button", { name: "Accept exact v1" })
    .click();
  await secondDecision.page
    .getByRole("button", { name: "Accept exact v1" })
    .click();
  for (const principal of [firstDecision, secondDecision]) {
    await expect(
      principal.page.getByText("Exact version jointly active", {
        exact: true,
      }),
    ).toBeAttached();
    await openDetails(principal.page, "Working accord");
    await expect(
      principal.page.getByText("Exact version jointly active", {
        exact: true,
      }),
    ).toBeVisible();
  }
}

async function skipAgreement(actor: Principal, partner: Principal) {
  await openDetails(actor.page, "Working accord");
  await actor.page.getByRole("button", { name: "Skip for now" }).click();
  for (const principal of [actor, partner]) {
    await expect(
      principal.page.getByText("Skipped for now", { exact: true }).first(),
    ).toBeAttached();
    await openDetails(principal.page, "Working accord");
    await expect(
      principal.page.getByText("Skipped for now", { exact: true }).first(),
    ).toBeVisible();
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

async function openRepairPlan(principal: Principal) {
  await openDetails(principal.page, "Repair Plan");
  await principal.page.getByRole("link", { name: "Open Repair Plan" }).click();
  await expect(
    principal.page.getByRole("heading", {
      name: "Repair Plan",
      exact: true,
    }),
  ).toBeVisible();
}

async function activatePlan(
  starter: Principal,
  partner: Principal,
  firstConfirmation: Principal,
  secondConfirmation: Principal,
) {
  await openRepairPlan(starter);
  await starter.page
    .getByRole("button", { name: "Review options privately" })
    .click();
  await expect(
    activityCandidate(starter.page, "Cook a simple meal together"),
  ).toBeVisible();
  await openRepairPlan(partner);
  await activityCandidate(starter.page, "Cook a simple meal together")
    .getByRole("button", { name: "Select privately" })
    .click();
  await expect(
    activityCandidate(starter.page, "Cook a simple meal together"),
  ).toContainText("Selected privately");
  await activityCandidate(partner.page, "Cook a simple meal together")
    .getByRole("button", { name: "Select privately" })
    .click();
  await expect(
    partner.page.getByText("Exact mutual selection", { exact: true }),
  ).toBeVisible();
  await starter.page.reload();
  await firstConfirmation.page
    .getByRole("button", { name: "Confirm this exact option" })
    .click();
  await expect(
    firstConfirmation.page.getByText(
      "Your exact confirmation is saved privately.",
      { exact: false },
    ),
  ).toBeVisible();
  await secondConfirmation.page
    .getByRole("button", { name: "Confirm this exact option" })
    .click();
  await expect(
    secondConfirmation.page.getByText(/Shared plan · v1 · candidate v1/),
  ).toBeVisible();
  await Promise.all([starter.page.reload(), partner.page.reload()]);
  for (const principal of [starter, partner]) {
    await expect(
      principal.page.getByText(/Shared plan · v1 · candidate v1/),
    ).toBeVisible();
  }
}

async function resolveNoPlan(starter: Principal, partner: Principal) {
  await openRepairPlan(starter);
  await starter.page
    .getByRole("button", { name: "Review options privately" })
    .click();
  await expect(
    activityCandidate(starter.page, "Cook a simple meal together"),
  ).toBeVisible();
  await openRepairPlan(partner);
  await activityCandidate(starter.page, "Cook a simple meal together")
    .getByRole("button", { name: "Select privately" })
    .click();
  await expect(
    activityCandidate(starter.page, "Cook a simple meal together"),
  ).toContainText("Selected privately");
  await activityCandidate(partner.page, "Take a short parallel walk")
    .getByRole("button", { name: "Select privately" })
    .click();
  await expect(
    partner.page.getByText("No-plan continuation", { exact: true }),
  ).toBeVisible();
  await starter.page.reload();
  for (const principal of [starter, partner]) {
    await expect(
      principal.page.getByText("No-plan continuation", { exact: true }),
    ).toBeVisible();
  }
}

async function choosePositiveOutcome(page: Page) {
  await page.getByLabel("Did you feel heard?").selectOption("yes");
  await page
    .getByLabel("Was your experience represented accurately enough?")
    .selectOption("yes");
  await page
    .getByLabel("Did the agreement feel realistic?")
    .selectOption("yes");
  await page
    .getByLabel("What effect did the activity or no-plan path have?")
    .selectOption("helped");
  await page
    .getByLabel("Did the agreed communication behavior occur?")
    .selectOption("yes");
}

async function roomVersion(principal: Principal, caseId: string) {
  const response = await principal.context.request.get(
    `/api/cases/${caseId}/room`,
  );
  expect(response.status()).toBe(200);
  const room = (await response.json()) as Envelope<{ roomVersion: number }>;
  return room.data.roomVersion;
}

async function runS01ToS15(
  input: Readonly<{
    initiator: Principal;
    invited: Principal;
    maya: Principal;
    daniel: Principal;
    identity: string;
    exactPlan: boolean;
  }>,
) {
  const { initiator, invited, identity } = input;
  const { caseId, neutralTopic } = await createRoomThroughRenderedStates(input);

  const firstMessage = `${initiator.name} opened the human conversation.`;
  const secondMessage = `${invited.name} answered in the same room.`;
  await initiator.page.getByLabel("Message the room").fill(firstMessage);
  await initiator.page.getByRole("button", { name: "Send message" }).click();
  await expect(
    initiator.page.getByLabel("Room messages").getByText(firstMessage),
  ).toBeVisible();
  await invited.page.reload();
  await expect(
    invited.page.getByLabel("Room messages").getByText(firstMessage),
  ).toBeVisible();
  await invited.page.getByLabel("Message the room").fill(secondMessage);
  await invited.page.getByRole("button", { name: "Send message" }).click();
  await expect(
    invited.page.getByLabel("Room messages").getByText(secondMessage),
  ).toBeVisible();
  await Promise.all([initiator.page.reload(), invited.page.reload()]);
  for (const principal of [initiator, invited]) {
    await expect(
      principal.page.getByLabel("Room messages").getByText(firstMessage),
    ).toBeVisible();
    await expect(
      principal.page.getByLabel("Room messages").getByText(secondMessage),
    ).toBeVisible();
  }

  await authorizeSharedFrame(
    initiator,
    invited,
    caseId,
    `${identity}_shared_frame`,
  );
  await completePerspectiveExchange(initiator, invited);

  if (input.exactPlan) {
    await activateAgreement(initiator, invited, initiator);
    await activatePlan(initiator, invited, invited, initiator);
  } else {
    await skipAgreement(invited, initiator);
    await resolveNoPlan(initiator, invited);
  }

  const sharedVersionBeforePrivateWork = await roomVersion(initiator, caseId);
  // A cold document must not accept private input before React can retain it.
  let coldOutcomeWrites = 0;
  let holdingOutcomeScripts = !input.exactPlan;
  initiator.page.on("request", (request) => {
    if (
      holdingOutcomeScripts &&
      request.method() !== "GET" &&
      new URL(request.url()).pathname.startsWith(
        `/api/cases/${caseId}/outcomes`,
      )
    )
      coldOutcomeWrites++;
  });
  const outcomeScripts = Promise.withResolvers<void>();
  if (!input.exactPlan) {
    await initiator.page.route("**/_next/static/chunks/*.js", async (route) => {
      await outcomeScripts.promise;
      await route.continue();
    });
  }
  const openingOutcomes = Promise.all([
    initiator.page.getByRole("link", { name: "Open privately" }).click(),
    invited.page.getByRole("link", { name: "Open privately" }).click(),
  ]);
  try {
    if (!input.exactPlan) {
      await expect(initiator.page.locator("body")).toHaveCSS(
        "visibility",
        "hidden",
      );
      await expect(
        initiator.page.getByLabel("Did you feel heard?"),
      ).toBeDisabled();
      await expect(
        initiator.page.getByLabel("Private reflection · optional"),
      ).toBeDisabled();
      await expect(
        initiator.page.getByRole("button", {
          name: "Submit privately",
          includeHidden: true,
        }),
      ).toBeDisabled();
    }
    expect(coldOutcomeWrites).toBe(0);
  } finally {
    holdingOutcomeScripts = false;
    outcomeScripts.resolve();
    await openingOutcomes;
  }
  if (input.exactPlan) {
    await initiator.page.getByRole("radio", { name: /Completed/ }).check();
    await initiator.page
      .getByRole("button", { name: "Save my private report" })
      .click();
    await invited.page.getByRole("radio", { name: /Not completed/ }).check();
    await invited.page
      .getByRole("button", { name: "Save my private report" })
      .click();
  }

  const learningActor = initiator;
  const privateCanary = `${identity}_PRIVATE_OUTCOME_AND_LEARNING_CANARY`;
  await choosePositiveOutcome(learningActor.page);
  await learningActor.page
    .getByLabel("Private reflection · optional")
    .fill(privateCanary);
  await learningActor.page
    .getByLabel("Possible insight · still private")
    .fill(`A precise update helps ${learningActor.name} stay grounded.`);
  await learningActor.page
    .getByRole("button", { name: "Submit privately" })
    .click();
  await invited.page
    .getByRole("button", { name: "Skip this follow-up" })
    .click();
  await expect(
    learningActor.page.getByRole("heading", {
      name: "Nothing is remembered by default.",
    }),
  ).toBeVisible();
  await learningActor.page
    .getByRole("button", { name: "Draft a private memory note" })
    .click();
  await learningActor.page
    .getByLabel("Wording to review")
    .fill(`${learningActor.name} wants a clear update when plans change.`);
  await learningActor.page
    .getByRole("button", { name: "Save wording" })
    .click();
  await learningActor.page
    .getByRole("button", { name: "Approve for private use" })
    .click();
  await expect(
    learningActor.page.getByText("Confirmed private memory", { exact: true }),
  ).toBeVisible();
  await invited.page.reload();
  await expect(invited.page.locator("body")).not.toContainText(privateCanary);
  expect(await roomVersion(initiator, caseId)).toBe(
    sharedVersionBeforePrivateWork,
  );

  await Promise.all([
    initiator.page.goto(`/cases/${caseId}/room`),
    invited.page.goto(`/cases/${caseId}/room`),
  ]);
  const closeActor = invited;
  const observer = initiator;
  const localDraft = `${closeActor.name}_${identity}_UNSENT_CLOSURE_DRAFT`;
  // A returning user activates their tab before interacting with the streamed Room.
  // Wait for the revealed, hydrated surface instead of acting on hidden SSR markup.
  await closeActor.page.bringToFront();
  const composer = closeActor.page.getByLabel("Message the room");
  await expect(composer).toBeVisible();
  await expect(composer).toBeEnabled();
  await composer.fill(localDraft);
  await openDetailsPath(
    closeActor.page,
    "Room settings",
    "Pause, close, or unlink",
    "Close this shared case",
  );
  const closeButton = closeActor.page.getByRole("button", {
    name: "Close shared case",
  });
  await closeButton.focus();
  await closeActor.page.keyboard.press("Enter");
  const confirmClose = closeActor.page.getByRole("button", {
    name: "Close for both of us",
  });
  await confirmClose.focus();
  await closeActor.page.keyboard.press("Enter");
  for (const principal of [closeActor, observer]) {
    await principal.page.bringToFront();
    const readonly = principal.page.getByText("Read-only history");
    const reloadClosed = principal.page.getByRole("link", {
      name: /^Reload room$/i,
    });
    await expect(readonly.or(reloadClosed).first()).toBeVisible();
    if (await reloadClosed.isVisible()) {
      await expect(principal.page.getByLabel("Message the room")).toBeHidden();
      await principal.page.reload();
    }
    await expect(readonly).toBeVisible();
    await expect(
      principal.page.getByRole("heading", { name: neutralTopic }),
    ).toBeVisible();
    await expect(
      principal.page.getByRole("button", { name: "Export unavailable" }),
    ).toBeDisabled();
    await expect(principal.page.locator("body")).not.toContainText(
      privateCanary,
    );
  }
  await expect(closeActor.page.getByRole("textbox")).toHaveValue(localDraft);
  const closureResponse = await observer.context.request.get(
    `/api/cases/${caseId}/closure`,
  );
  expect(closureResponse.status()).toBe(200);
  const closure = (await closureResponse.json()) as Envelope<{
    reason: string;
  }>;
  expect(closure.data.reason).toBe("administrative_close");

  await closeActor.page.setViewportSize({ width: 320, height: 720 });
  await closeActor.page.evaluate(() => {
    document.documentElement.style.fontSize = "200%";
  });
  const roomTools = closeActor.page.getByRole("dialog", {
    name: "Room tools",
  });
  if (await roomTools.isVisible()) {
    await closeActor.page.keyboard.press("Escape");
  }
  await expect(roomTools).toBeHidden();
  const overflowingElements = await closeActor.page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>("main *")]
      .map((element) => {
        const bounds = element.getBoundingClientRect();
        return {
          element: element.tagName.toLowerCase(),
          className: element.className,
          text: element.textContent?.trim().slice(0, 90),
          left: Math.round(bounds.left),
          right: Math.round(bounds.right),
          width: Math.round(bounds.width),
        };
      })
      .filter(({ left, right }) => left < -1 || right > window.innerWidth + 1),
  );
  expect(overflowingElements).toEqual([]);
  expect(
    await closeActor.page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    ),
  ).toBeLessThanOrEqual(1);
  // Closed history can contain only plain messages. The scroll container must
  // remain in the keyboard sequence even when it has no interactive children.
  await closeActor.page.bringToFront();
  const transcript = closeActor.page.getByRole("region", {
    name: "Room messages",
  });
  for (let step = 0; step < 40; step += 1) {
    await closeActor.page.keyboard.press("Tab");
    if (
      await transcript.evaluate((element) => element === document.activeElement)
    ) {
      break;
    }
  }
  await expect(transcript).toBeFocused();
  expect(
    await transcript.evaluate(
      (element) => element.scrollHeight - element.clientHeight,
    ),
  ).toBeGreaterThan(0);
  await closeActor.page.keyboard.press("Home");
  await expect
    .poll(() => transcript.evaluate((element) => element.scrollTop))
    .toBe(0);
  await closeActor.page.keyboard.press("PageDown");
  await expect
    .poll(() => transcript.evaluate((element) => element.scrollTop))
    .toBeGreaterThan(0);
  const accessibility = await new AxeBuilder({ page: closeActor.page })
    .include("main")
    .analyze();
  expect(accessibility.violations).toEqual([]);
}

test("[EMO-M7-TRUE-001][S01-S15][NFR-PRIV-001][NFR-A11Y-001] composes the canonical full chain under one exact case", async ({
  baseURL,
  browser,
}) => {
  test.setTimeout(180_000);
  if (!baseURL) throw new Error("Playwright base URL is required.");
  const mayaContext = await browser.newContext({ baseURL });
  const danielContext = await browser.newContext({ baseURL });
  const maya: Principal = {
    name: "Maya",
    context: mayaContext,
    page: await mayaContext.newPage(),
  };
  const daniel: Principal = {
    name: "Daniel",
    context: danielContext,
    page: await danielContext.newPage(),
  };
  try {
    await Promise.all([
      startSession(maya.page, "Maya"),
      startSession(daniel.page, "Daniel"),
    ]);
    await runS01ToS15({
      initiator: maya,
      invited: daniel,
      maya,
      daniel,
      identity: `v7f_canonical_${Date.now()}`,
      exactPlan: true,
    });
  } finally {
    await mayaContext.close();
    await danielContext.close();
  }
});

test("[EMO-M7-TRUE-002][S01-S15][NFR-PRIV-001] composes the role-swapped unresolved full chain under one exact case", async ({
  baseURL,
  browser,
}) => {
  test.setTimeout(180_000);
  if (!baseURL) throw new Error("Playwright base URL is required.");
  const mayaContext = await browser.newContext({ baseURL });
  const danielContext = await browser.newContext({ baseURL });
  const maya: Principal = {
    name: "Maya",
    context: mayaContext,
    page: await mayaContext.newPage(),
  };
  const daniel: Principal = {
    name: "Daniel",
    context: danielContext,
    page: await danielContext.newPage(),
  };
  try {
    await Promise.all([
      startSession(maya.page, "Maya"),
      startSession(daniel.page, "Daniel"),
    ]);
    await runS01ToS15({
      initiator: daniel,
      invited: maya,
      maya,
      daniel,
      identity: `v7f_role_swap_${Date.now()}`,
      exactPlan: false,
    });
  } finally {
    await mayaContext.close();
    await danielContext.close();
  }
});
