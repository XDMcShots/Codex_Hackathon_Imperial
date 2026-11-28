import AxeBuilder from "@axe-core/playwright";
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

async function openActivityPath(
  mayaContext: BrowserContext,
  danielContext: BrowserContext,
  identity: string,
) {
  const { caseId } = await createActiveRoom(
    mayaContext,
    danielContext,
    identity,
  );
  await authorizeSharedFrame(mayaContext, danielContext, caseId, identity);
  const roomResponse = await mayaContext.request.get(
    `/api/cases/${caseId}/room`,
  );
  expect(roomResponse.status()).toBe(200);
  const room = (await roomResponse.json()) as Envelope<{
    roomVersion: number;
    sharedFrame: { id: string; version: number; manifestHash: string };
  }>;
  const agreementResponse = await mayaContext.request.post(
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
  expect(agreementResponse.status()).toBe(200);
  const resolvedRoomResponse = await mayaContext.request.get(
    `/api/cases/${caseId}/room`,
  );
  expect(resolvedRoomResponse.status()).toBe(200);
  const resolved = (await resolvedRoomResponse.json()) as Envelope<{
    roomVersion: number;
    agreement: { latestVersion: number; latestUnresolved: { id: string } };
  }>;
  const startResponse = await mayaContext.request.post(
    `/api/cases/${caseId}/activity-candidates`,
    {
      headers: { "Idempotency-Key": `${identity}_start_activity` },
      data: {
        expectedRoomVersion: resolved.data.roomVersion,
        expectedCatalogVersion: "activity_catalog_v1",
        expectedLatestAgreementVersion: resolved.data.agreement.latestVersion,
        expectedActiveAgreementVersion: null,
        expectedUnresolvedId: resolved.data.agreement.latestUnresolved.id,
      },
    },
  );
  expect(startResponse.status()).toBe(200);
  return caseId;
}

async function selectActivity(
  context: BrowserContext,
  caseId: string,
  identity: string,
  candidateId: string,
) {
  const response = await context.request.post(
    `/api/cases/${caseId}/activity-preferences`,
    {
      headers: { "Idempotency-Key": identity },
      data: {
        expectedRoundVersion: 1,
        expectedCatalogVersion: "activity_catalog_v1",
        preference: "select",
        candidateId,
      },
    },
  );
  expect(response.status()).toBe(200);
}

async function activatePlan(
  mayaContext: BrowserContext,
  danielContext: BrowserContext,
  caseId: string,
  identity: string,
) {
  await selectActivity(
    mayaContext,
    caseId,
    `${identity}_maya_select`,
    "cook_simple_meal",
  );
  await selectActivity(
    danielContext,
    caseId,
    `${identity}_daniel_select`,
    "cook_simple_meal",
  );
  for (const [context, key] of [
    [mayaContext, `${identity}_maya_confirm`],
    [danielContext, `${identity}_daniel_confirm`],
  ] as const) {
    const response = await context.request.post(
      `/api/cases/${caseId}/activity-confirmations`,
      {
        headers: { "Idempotency-Key": key },
        data: {
          expectedRoundVersion: 2,
          expectedCatalogVersion: "activity_catalog_v1",
          candidateId: "cook_simple_meal",
        },
      },
    );
    expect(response.status()).toBe(200);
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

test("[EMO-OUT-CHECKIN-001..005][S13][NFR-PRIV-001][NFR-A11Y-001] keeps incompatible active-plan outcomes in separate private surfaces", async ({
  baseURL,
  browser,
}) => {
  test.setTimeout(90_000);
  if (!baseURL) throw new Error("Playwright base URL is required.");
  const identity = `v6b_private_${Date.now()}`;
  const mayaContext = await browser.newContext({ baseURL });
  const danielContext = await browser.newContext({ baseURL });
  const mayaPage = await mayaContext.newPage();
  const danielPage = await danielContext.newPage();

  try {
    await Promise.all([
      startSession(mayaPage, "Maya"),
      startSession(danielPage, "Daniel"),
    ]);
    const caseId = await openActivityPath(mayaContext, danielContext, identity);
    await activatePlan(mayaContext, danielContext, caseId, identity);
    await Promise.all([
      mayaPage.goto(`/cases/${caseId}/room`),
      danielPage.goto(`/cases/${caseId}/room`),
    ]);
    await Promise.all([
      mayaPage.getByRole("link", { name: "Open supporting view" }).click(),
      danielPage.getByRole("link", { name: "Open supporting view" }).click(),
    ]);
    for (const page of [mayaPage, danielPage]) {
      await expect(
        page.getByRole("link", { name: "Open privately" }),
      ).toBeVisible();
    }

    await mayaPage.getByRole("link", { name: "Open privately" }).click();
    await expect(mayaPage).toHaveURL(new RegExp(`/cases/${caseId}/outcome$`));
    await expect(
      mayaPage.getByRole("heading", {
        name: "Your experience does not have to match theirs.",
      }),
    ).toBeVisible();
    await danielPage.goto(`/cases/${caseId}/outcome`);
    await mayaPage.getByRole("radio", { name: /Completed/ }).check();
    await mayaPage
      .getByRole("button", { name: "Save my private report" })
      .click();
    await expect(
      mayaPage.getByRole("heading", { name: "Keep the parts separate." }),
    ).toBeVisible();
    await expect(
      danielPage.getByRole("button", { name: "Save my private report" }),
    ).toBeVisible();
    await expect(danielPage.locator("body")).not.toContainText(
      "Your completion report was saved privately",
    );

    await chooseOutcome(mayaPage, {
      feltHeard: "yes",
      representation: "yes",
      realistic: "yes",
      effect: "helped",
      behavior: "yes",
    });
    await mayaPage
      .getByLabel("Private reflection · optional")
      .fill("MAYA_PRIVATE_BROWSER_OUTCOME_CANARY");
    await mayaPage.getByRole("button", { name: "Submit privately" }).click();
    await expect(
      mayaPage.getByText("Your private outcome was submitted.", {
        exact: false,
      }),
    ).toBeVisible();
    await danielPage.reload();
    await expect(danielPage.locator("body")).not.toContainText(
      "MAYA_PRIVATE_BROWSER_OUTCOME_CANARY",
    );
    await expect(danielPage.locator("body")).not.toContainText(
      "Submitted privately",
    );

    await danielPage.getByRole("radio", { name: /Not completed/ }).check();
    await danielPage
      .getByRole("button", { name: "Save my private report" })
      .click();
    await chooseOutcome(danielPage, {
      feltHeard: "partly",
      representation: "no",
      realistic: "partly",
      effect: "added_stress",
      behavior: "no",
    });
    await danielPage
      .getByLabel("Private reflection · optional")
      .fill("DANIEL_PRIVATE_BROWSER_OUTCOME_CANARY");
    await danielPage
      .getByLabel("I want to continue with my companion.", {
        exact: false,
      })
      .check();
    await danielPage.getByRole("button", { name: "Submit privately" }).click();
    await mayaPage.reload();
    await expect(mayaPage.locator("body")).not.toContainText(
      "DANIEL_PRIVATE_BROWSER_OUTCOME_CANARY",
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
    await expect(mayaPage.getByLabel("Message the room")).toBeEnabled();
    await mayaPage
      .getByLabel("Message the room")
      .fill("Ordinary chat still works.");
    await mayaPage.getByRole("button", { name: "Send message" }).click();
    await danielPage.goto(`/cases/${caseId}/room`);
    await expect(
      danielPage.getByText("Ordinary chat still works.", { exact: true }),
    ).toBeVisible();
  } finally {
    await mayaContext.close();
    await danielContext.close();
  }
});

test("[EMO-OUT-CHECKIN-003,004][S13][NFR-PRIV-001] resumes one no-plan draft while the other owner skips without a signal", async ({
  baseURL,
  browser,
}) => {
  test.setTimeout(90_000);
  if (!baseURL) throw new Error("Playwright base URL is required.");
  const identity = `v6b_no_plan_${Date.now()}`;
  const mayaContext = await browser.newContext({ baseURL });
  const danielContext = await browser.newContext({ baseURL });
  const mayaPage = await mayaContext.newPage();
  const danielPage = await danielContext.newPage();

  try {
    await Promise.all([
      startSession(mayaPage, "Maya"),
      startSession(danielPage, "Daniel"),
    ]);
    const caseId = await openActivityPath(mayaContext, danielContext, identity);
    await selectActivity(
      mayaContext,
      caseId,
      `${identity}_maya_select`,
      "cook_simple_meal",
    );
    await selectActivity(
      danielContext,
      caseId,
      `${identity}_daniel_select`,
      "short_parallel_walk",
    );
    await Promise.all([
      mayaPage.goto(`/cases/${caseId}/outcome`),
      danielPage.goto(`/cases/${caseId}/outcome`),
    ]);
    await expect(
      mayaPage.getByText("No shared plan", { exact: true }),
    ).toBeVisible();
    await expect(
      danielPage.getByText("No shared plan", { exact: true }),
    ).toBeVisible();
    await chooseOutcome(mayaPage, {
      feltHeard: "partly",
      representation: "partly",
      realistic: "not_applicable",
      effect: "no_effect",
      behavior: "not_applicable",
    });
    await mayaPage
      .getByLabel("Private reflection · optional")
      .fill("MAYA_RESUMABLE_PRIVATE_DRAFT_CANARY");
    await mayaPage.getByRole("button", { name: "Save private draft" }).click();
    await expect(
      mayaPage.getByText("Your private draft was saved.", { exact: false }),
    ).toBeVisible();
    await mayaPage.reload();
    await expect(
      mayaPage.getByLabel("Private reflection · optional"),
    ).toHaveValue("MAYA_RESUMABLE_PRIVATE_DRAFT_CANARY");

    await mayaPage
      .getByLabel("Private reflection · optional")
      .fill("MAYA_UNSAVED_PRIVATE_DRAFT_CANARY");
    await mayaPage.route(`**/api/cases/${caseId}/outcomes`, async (route) => {
      await route.abort("connectionfailed");
    });
    await mayaPage.getByRole("button", { name: "Save private draft" }).click();
    await expect(
      mayaPage.getByText("The private follow-up could not be confirmed", {
        exact: false,
      }),
    ).toBeVisible();
    await expect(
      mayaPage.getByLabel("Private reflection · optional"),
    ).toHaveValue("MAYA_UNSAVED_PRIVATE_DRAFT_CANARY");
    await mayaPage.unroute(`**/api/cases/${caseId}/outcomes`);

    let abortReadback = true;
    await mayaPage.route(`**/api/cases/${caseId}/outcome`, async (route) => {
      if (route.request().method() === "GET" && abortReadback) {
        abortReadback = false;
        await route.abort("connectionfailed");
      } else {
        await route.continue();
      }
    });
    await mayaPage
      .getByRole("button", { name: "Retry same private request" })
      .click();
    await expect(
      mayaPage.getByText("Saved privately, but this view couldn't refresh.", {
        exact: false,
      }),
    ).toBeVisible();
    await expect(
      mayaPage.getByLabel("Private reflection · optional"),
    ).toHaveValue("MAYA_UNSAVED_PRIVATE_DRAFT_CANARY");
    await mayaPage.unroute(`**/api/cases/${caseId}/outcome`);

    await danielPage
      .getByRole("button", { name: "Skip this follow-up" })
      .click();
    await expect(
      danielPage.getByText("Skipped privately.", { exact: false }),
    ).toBeVisible();
    await mayaPage.reload();
    await expect(mayaPage.locator("body")).not.toContainText(
      "Skipped privately.",
    );
    await expect(
      mayaPage.getByLabel("Private reflection · optional"),
    ).toHaveValue("MAYA_UNSAVED_PRIVATE_DRAFT_CANARY");
  } finally {
    await mayaContext.close();
    await danielContext.close();
  }
});
