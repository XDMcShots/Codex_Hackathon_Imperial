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

async function readResolution(context: BrowserContext, caseId: string) {
  const response = await context.request.get(
    `/api/cases/${caseId}/repair-plan-design`,
  );
  expect(response.status()).toBe(200);
  return (await response.json()) as Envelope<{
    currentSession: {
      state: string;
      resolution: { kind: string; candidateIds: readonly string[] } | null;
    } | null;
  }>;
}

test.skip(
  process.env.REPAIR_PLAN_CO_DESIGN_V1 !== "contextual",
  "RP-001D multiple-overlap proof requires the explicit contextual profile.",
);

test("[RP-001D][NFR-PRIV-001] reveals every common candidate without exposing private ballots", async ({
  baseURL,
  browser,
}) => {
  test.setTimeout(120_000);
  if (!baseURL) throw new Error("Playwright base URL is required.");

  const identity = `rp001d_multiple_overlap_${Date.now()}`;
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

    await mayaPage
      .getByRole("button", {
        name: "Use the reviewed general options",
        exact: true,
      })
      .click();
    await danielPage
      .getByRole("button", {
        name: "Use the reviewed general options",
        exact: true,
      })
      .click();
    await expect(mayaPage.getByTestId("repair-plan-design")).toContainText(
      "Your private planning preference was saved",
    );
    await expect(danielPage.getByTestId("repair-plan-design")).toContainText(
      "Your private planning preference was saved",
    );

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

    for (const page of [mayaPage, danielPage]) {
      const candidates = page.getByTestId("repair-plan-candidate");
      await expect(candidates).toHaveCount(3);
      await candidates
        .nth(0)
        .getByRole("button", { name: "Mark preferred" })
        .click();
      await candidates
        .nth(1)
        .getByRole("button", { name: "Mark open to" })
        .click();
      await page
        .getByRole("button", { name: "Save my private choice" })
        .click();
    }

    await expect(
      danielPage.getByRole("heading", { name: "A common option can be seen" }),
    ).toBeVisible();
    await expect(
      danielPage.getByText(
        "Only the option or options selected positively by both people are shown.",
      ),
    ).toBeVisible();
    await expect(
      danielPage.getByRole("heading", {
        level: 4,
        name: "Cook a simple meal together",
      }),
    ).toBeVisible();
    await expect(
      danielPage.getByRole("heading", {
        level: 4,
        name: "Take a short parallel walk",
      }),
    ).toBeVisible();
    await expect(
      danielPage.getByRole("button", { name: "Propose shared draft" }),
    ).toBeVisible();
    await expect(
      danielPage.getByLabel("Shared option").locator("option"),
    ).toHaveCount(2);
    await expect(danielPage.locator("body")).not.toContainText(
      "MAYA_PRIVATE_V5A_SETUP_CANARY",
    );
    await expect(danielPage.locator("body")).not.toContainText(
      "use_general_set",
    );

    const mayaResolution = await readResolution(mayaContext, caseId);
    const danielResolution = await readResolution(danielContext, caseId);
    for (const result of [mayaResolution, danielResolution]) {
      expect(result.data.currentSession).toMatchObject({
        state: "overlap_resolved",
        resolution: {
          kind: "overlap",
          candidateIds: ["cook_simple_meal", "short_parallel_walk"],
        },
      });
    }
  } finally {
    await mayaContext.close();
    await danielContext.close();
  }
});
