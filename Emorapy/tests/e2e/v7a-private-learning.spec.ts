import AxeBuilder from "@axe-core/playwright";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";

import { createActiveRoom, startSession } from "./support/active-room";

type Envelope<T> = Readonly<{ data: T }>;

async function openNoPlanOutcome(
  mayaContext: BrowserContext,
  danielContext: BrowserContext,
  identity: string,
) {
  const { caseId } = await createActiveRoom(
    mayaContext,
    danielContext,
    identity,
  );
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
      headers: { "Idempotency-Key": `${identity}_frame` },
      data: {
        expectedRoomVersion: approved.data.roomVersion,
        expectedCharterVersion: approved.data.charter.version,
      },
    },
  );
  expect(frameResponse.status()).toBe(200);
  const framedRoomResponse = await mayaContext.request.get(
    `/api/cases/${caseId}/room`,
  );
  const framedRoom = (await framedRoomResponse.json()) as Envelope<{
    roomVersion: number;
    sharedFrame: { id: string; version: number; manifestHash: string };
  }>;
  const agreementResponse = await mayaContext.request.post(
    `/api/cases/${caseId}/agreements/actions`,
    {
      headers: { "Idempotency-Key": `${identity}_skip_agreement` },
      data: {
        action: "skip",
        expectedRoomVersion: framedRoom.data.roomVersion,
        expectedLatestAgreementVersion: 0,
        sourceFrameId: framedRoom.data.sharedFrame.id,
        sourceFrameVersion: framedRoom.data.sharedFrame.version,
        sourceManifestHash: framedRoom.data.sharedFrame.manifestHash,
      },
    },
  );
  expect(agreementResponse.status()).toBe(200);
  const resolvedRoomResponse = await mayaContext.request.get(
    `/api/cases/${caseId}/room`,
  );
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
  for (const [context, candidateId, key] of [
    [mayaContext, "cook_simple_meal", `${identity}_maya_choice`],
    [danielContext, "short_parallel_walk", `${identity}_daniel_choice`],
  ] as const) {
    const response = await context.request.post(
      `/api/cases/${caseId}/activity-preferences`,
      {
        headers: { "Idempotency-Key": key },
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
  return caseId;
}

async function chooseEligibleOutcome(page: Page) {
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

test("[EMO-PRI-LEARNING-001][S14][NFR-PRIV-001][NFR-A11Y-001] reviews exact private memory without partner or room effect", async ({
  baseURL,
  browser,
}) => {
  test.setTimeout(90_000);
  if (!baseURL) throw new Error("Playwright base URL is required.");
  const identity = `v7a_private_learning_${Date.now()}`;
  const mayaContext = await browser.newContext({ baseURL });
  const danielContext = await browser.newContext({ baseURL });
  const mayaPage = await mayaContext.newPage();
  const danielPage = await danielContext.newPage();

  try {
    await Promise.all([
      startSession(mayaPage, "Maya"),
      startSession(danielPage, "Daniel"),
    ]);
    const caseId = await openNoPlanOutcome(
      mayaContext,
      danielContext,
      identity,
    );
    const roomBeforeResponse = await mayaContext.request.get(
      `/api/cases/${caseId}/room`,
    );
    const roomBefore = (await roomBeforeResponse.json()) as Envelope<{
      roomVersion: number;
    }>;

    await Promise.all([
      mayaPage.goto(`/cases/${caseId}/outcome`),
      danielPage.goto(`/cases/${caseId}/outcome`),
    ]);
    await chooseEligibleOutcome(mayaPage);
    await mayaPage
      .getByLabel("Possible insight · still private")
      .fill("MAYA_BROWSER_PRIVATE_LEARNING_CANARY");
    await mayaPage.getByRole("button", { name: "Submit privately" }).click();
    await expect(
      mayaPage.getByRole("heading", {
        name: "Nothing is remembered by default.",
      }),
    ).toBeVisible();
    const learningDisclosure = mayaPage.getByLabel(
      "Private Learning AI processing disclosure",
    );
    await expect(learningDisclosure).toHaveAttribute(
      "data-model-provider",
      "fake",
    );
    await expect(learningDisclosure).toContainText(
      "only when you choose the generation action",
    );
    await expect(learningDisclosure).toContainText("not sent to OpenAI");
    await expect(
      mayaPage.getByRole("button", { name: "Draft a private memory note" }),
    ).toBeVisible();
    await expect(danielPage.locator("body")).not.toContainText(
      "MAYA_BROWSER_PRIVATE_LEARNING_CANARY",
    );

    await mayaPage
      .getByRole("button", { name: "Draft a private memory note" })
      .click();
    await expect(
      mayaPage.getByText("Proposal v1", { exact: true }),
    ).toBeVisible();
    const wording = mayaPage.getByLabel("Wording to review");
    await wording.fill("I need a clear update when a shared plan changes.");
    await expect(wording).toHaveValue(
      "I need a clear update when a shared plan changes.",
    );
    await mayaPage.getByRole("button", { name: "Save wording" }).click();
    await expect(
      mayaPage.getByText("Proposal v2", { exact: true }),
    ).toBeVisible();
    await expect
      .poll(async () => {
        const response = await mayaContext.request.get(
          `/api/cases/${caseId}/learning`,
        );
        const current = (await response.json()) as Envelope<{
          proposal: { version: number; exactText: string } | null;
        }>;
        return current.data.proposal
          ? `${current.data.proposal.version}:${current.data.proposal.exactText}`
          : null;
      })
      .toBe("2:I need a clear update when a shared plan changes.");
    await mayaPage
      .getByRole("button", { name: "Approve for private use" })
      .click();
    await expect(
      mayaPage.getByText("Confirmed private memory", { exact: true }),
    ).toBeVisible();
    await expect(
      mayaPage.getByText("I need a clear update when a shared plan changes.", {
        exact: true,
      }),
    ).toBeVisible();

    await danielPage.reload();
    await expect(danielPage.locator("body")).not.toContainText(
      "I need a clear update when a shared plan changes.",
    );
    const danielLearningResponse = await danielContext.request.get(
      `/api/cases/${caseId}/learning`,
    );
    expect(danielLearningResponse.status()).toBe(200);
    expect(JSON.stringify(await danielLearningResponse.json())).not.toContain(
      "I need a clear update when a shared plan changes.",
    );

    await mayaPage.goto("/private");
    await mayaPage
      .getByLabel("Message your companion")
      .fill("V7A_PRIVATE_MEMORY_COMPANION_CANARY");
    await mayaPage.getByRole("button", { name: "Send privately" }).click();
    await expect(
      mayaPage.getByText(
        "It sounds like the impact matters most right now. What would you want the other person to understand first?",
      ),
    ).toBeVisible();
    const memoryReceipt = mayaPage.getByText("Used remembered context", {
      exact: true,
    });
    await expect(memoryReceipt).toBeVisible();
    await memoryReceipt.click();
    await expect(memoryReceipt.locator("..")).toContainText(
      "I need a clear update when a shared plan changes.",
    );
    await expect(danielPage.locator("body")).not.toContainText(
      "Used remembered context",
    );

    await mayaPage.goto(`/cases/${caseId}/outcome`);
    await mayaPage.getByRole("button", { name: "Withdraw future use" }).click();
    await expect(
      mayaPage.getByText(
        "Your companion no longer uses this. Replies you already saw are not erased.",
        { exact: false },
      ),
    ).toBeVisible();
    await expect(
      mayaPage.getByRole("button", { name: "Draft a private memory note" }),
    ).toBeVisible();

    const beforeCorrectionResponse = await mayaContext.request.get(
      `/api/cases/${caseId}/learning`,
    );
    const beforeCorrection =
      (await beforeCorrectionResponse.json()) as Envelope<{
        sourceOutcomeVersion: number;
      }>;
    await mayaPage
      .getByLabel("Possible insight · still private")
      .fill("A corrected owner-only insight replaces the earlier source.");
    await mayaPage
      .getByRole("button", { name: "Submit corrected private version" })
      .click();
    await expect
      .poll(async () => {
        const response = await mayaContext.request.get(
          `/api/cases/${caseId}/learning`,
        );
        const current = (await response.json()) as Envelope<{
          sourceOutcomeVersion: number;
        }>;
        return current.data.sourceOutcomeVersion;
      })
      .toBe(beforeCorrection.data.sourceOutcomeVersion + 1);
    const learningResponse = await mayaContext.request.get(
      `/api/cases/${caseId}/learning`,
    );
    const learning = (await learningResponse.json()) as Envelope<{
      sourceOutcomeId: string;
      sourceOutcomeVersion: number;
    }>;
    const failedResponse = await mayaContext.request.post(
      `/api/cases/${caseId}/learning/runs`,
      {
        headers: {
          "Idempotency-Key": `${identity}_invalid_learning_run`,
          "X-Emorapy-Fake-Outcome": "invalid_schema",
        },
        data: {
          expectedOutcomeId: learning.data.sourceOutcomeId,
          expectedOutcomeVersion: learning.data.sourceOutcomeVersion,
        },
      },
    );
    expect(failedResponse.status()).toBe(200);
    await mayaPage.reload();
    await expect(
      mayaPage.getByText(
        "A recent private drafting result could not be validated.",
        { exact: false },
      ),
    ).toBeVisible();

    const roomAfterResponse = await mayaContext.request.get(
      `/api/cases/${caseId}/room`,
    );
    const roomAfter = (await roomAfterResponse.json()) as Envelope<{
      roomVersion: number;
    }>;
    expect(roomAfter.data.roomVersion).toBe(roomBefore.data.roomVersion);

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
  } finally {
    await mayaContext.close();
    await danielContext.close();
  }
});
