import { expect, test, type BrowserContext } from "@playwright/test";

import { createActiveRoom, startSession } from "./support/active-room";
import { openDetailsPath } from "./support/details-card";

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

test.skip(
  process.env.REPAIR_PLAN_CO_DESIGN_V1 !== "contextual",
  "RP-001D candidate failure recovery requires the contextual profile; default-off compatibility is covered by the legacy browser suite.",
);

// Regression: RP001D-CANDIDATE-FAILURE-RECOVERY — a failed candidate-set
// command must leave the private fit and Room usable and permit an explicit
// retry.
// Added during RP-001D incremental verification on 2026-09-15
test("[RP-001D][NFR-PRIV-001] preserves the private fit and Room composer through candidate preparation failure and retry", async ({
  baseURL,
  browser,
}) => {
  test.setTimeout(120_000);
  if (!baseURL) throw new Error("Playwright base URL is required.");

  const identity = `rp001d_candidate_failure_${Date.now()}`;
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
    const roomResponse = await mayaContext.request.get(
      `/api/cases/${caseId}/room`,
    );
    expect(roomResponse.status()).toBe(200);
    const room = (await roomResponse.json()) as Envelope<{ roomId: string }>;

    let candidateRequests = 0;
    const idempotencyKeys: string[] = [];
    await mayaPage.route(
      `**/api/cases/${caseId}/repair-plan-design-sessions/*/candidate-sets`,
      async (route) => {
        if (route.request().method() !== "POST") {
          await route.continue();
          return;
        }
        candidateRequests += 1;
        idempotencyKeys.push(
          route.request().headers()["idempotency-key"] ?? "",
        );
        if (candidateRequests === 1) {
          await route.fulfill({
            status: 429,
            contentType: "application/json",
            body: JSON.stringify({
              error: { code: "rate_limited" },
            }),
          });
          return;
        }
        await route.continue();
      },
    );

    await mayaPage.goto(`/rooms/${room.data.roomId}`);
    const repairPlanCard = await openDetailsPath(mayaPage, "Repair Plan");
    if ((await repairPlanCard.getAttribute("open")) === null) {
      await repairPlanCard.locator(":scope > summary").click();
    }
    const design = repairPlanCard.getByTestId("repair-plan-design");
    await expect(design).toBeVisible();

    await design
      .getByRole("button", { name: "Review the shared options privately" })
      .click();
    await expect(
      design.getByRole("heading", { name: "Choose your private fit" }),
    ).toBeVisible();

    await design
      .getByRole("button", {
        name: "Use the reviewed general options",
        exact: true,
      })
      .click();
    await expect(design).toContainText(
      "Your current choice is saved privately",
    );

    await danielPage.goto(`/rooms/${room.data.roomId}`);
    await openDetailsPath(danielPage, "Repair Plan");
    await expect(
      danielPage.getByRole("heading", { name: "Choose your private fit" }),
    ).toBeVisible();
    await danielPage
      .getByRole("button", {
        name: "Use the reviewed general options",
        exact: true,
      })
      .click();
    await expect(danielPage.locator("body")).toContainText(
      "Your current choice is saved privately",
    );

    await mayaPage.reload();
    await openDetailsPath(mayaPage, "Repair Plan");
    const prepare = design.getByRole("button", {
      name: "Prepare shared options",
      exact: true,
    });
    await expect(prepare).toBeVisible();
    await prepare.click();

    await expect(design.getByRole("alert")).toContainText(
      "The planning action was not confirmed. Ordinary conversation remains available.",
    );
    await expect(
      design.getByRole("heading", { name: "Choose your private fit" }),
    ).toBeVisible();
    await expect(prepare).toBeEnabled();
    await expect(mayaPage.getByLabel("Message the room")).toBeEnabled();
    await expect(mayaPage.locator("body")).not.toContainText(
      "MAYA_PRIVATE_V5A_SETUP_CANARY",
    );
    expect(candidateRequests).toBe(1);

    await prepare.click();
    await expect(
      design.getByRole("heading", {
        name: "Choose privately from the shared options",
      }),
    ).toBeVisible();
    await expect(mayaPage.getByLabel("Message the room")).toBeEnabled();
    expect(candidateRequests).toBe(2);
    expect(idempotencyKeys[0]).toBeTruthy();
    expect(idempotencyKeys[1]).toBe(idempotencyKeys[0]);
  } finally {
    await mayaContext.close();
    await danielContext.close();
  }
});
