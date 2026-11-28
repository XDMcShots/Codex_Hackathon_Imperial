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

test.skip(
  process.env.REPAIR_PLAN_CO_DESIGN_V1 !== "enabled",
  "RP-001D fixed-catalog browser flow requires the explicit enabled profile.",
);

test("[RP-001D][fixed-catalog][NFR-PRIV-001] co-designs and activates one exact Plan without a private-fit stage", async ({
  baseURL,
  browser,
}) => {
  test.setTimeout(120_000);
  if (!baseURL) throw new Error("Playwright base URL is required.");

  const identity = `rp001d_fixed_catalog_${Date.now()}`;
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
    for (const page of [mayaPage, danielPage]) {
      await expect(
        page.getByRole("heading", { name: "Choose a next step together" }),
      ).toBeVisible();
      await expect(
        page.getByRole("button", {
          name: "Review the shared options privately",
        }),
      ).toBeVisible();
    }

    await mayaPage
      .getByRole("button", { name: "Review the shared options privately" })
      .click();
    await expect(
      mayaPage.getByRole("heading", {
        name: "Choose privately from the shared options",
      }),
    ).toBeVisible();
    await expect(
      mayaPage.getByRole("heading", { name: "Choose your private fit" }),
    ).toHaveCount(0);
    await expect(
      mayaPage.getByRole("button", { name: "Use my private fit" }),
    ).toHaveCount(0);
    await expect(mayaPage.getByTestId("repair-plan-candidate")).toHaveCount(3);

    await danielPage.reload();
    await expect(
      danielPage.getByRole("heading", {
        name: "Choose privately from the shared options",
      }),
    ).toBeVisible();
    await expect(
      danielPage.getByRole("heading", { name: "Choose your private fit" }),
    ).toHaveCount(0);

    for (const page of [mayaPage, danielPage]) {
      const candidate = page.getByTestId("repair-plan-candidate").first();
      await candidate.getByRole("button", { name: "Mark preferred" }).click();
      await page
        .getByRole("button", { name: "Save my private choice" })
        .click();
      await expect(page.locator("body")).toContainText(
        "Your private ballot was saved",
      );
    }

    await expect(
      danielPage.getByRole("heading", { name: "A common option can be seen" }),
    ).toBeVisible();
    await expect(danielPage.locator("body")).not.toContainText(
      "MAYA_PRIVATE_V5A_SETUP_CANARY",
    );
    await expect(danielPage.locator("body")).not.toContainText(
      "Your private planning preference",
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
    await expect(danielPage.locator("body")).not.toContainText(
      "Your confirmation was saved privately",
    );

    await danielPage
      .getByRole("button", { name: "Confirm this exact draft privately" })
      .click();
    await expect(
      danielPage.getByText("Current canonical Plan", { exact: true }),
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
      await expect(
        page.getByRole("heading", {
          level: 3,
          name: "Cook a simple meal together",
        }),
      ).toBeVisible();
      await expect(
        page.getByText("Active plan", { exact: true }),
      ).toBeVisible();
      await expect(page.locator("body")).not.toContainText(
        "MAYA_PRIVATE_V5A_SETUP_CANARY",
      );
    }
  } finally {
    await mayaContext.close();
    await danielContext.close();
  }
});
