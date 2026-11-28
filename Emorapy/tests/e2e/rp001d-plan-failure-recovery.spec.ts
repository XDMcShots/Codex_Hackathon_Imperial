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
  "RP-001D Plan failure recovery requires the contextual profile; default-off compatibility is covered by the legacy browser suite.",
);

// Regression: RP001D-PLAN-FAILURE-RECOVERY — a failed Plan draft command
// must leave the shared overlap and Room usable and permit an explicit retry.
// Added during RP-001D incremental verification on 2026-09-15
test("[RP-001D][NFR-PRIV-001] preserves the shared overlap and Room composer through Plan draft failure and retry", async ({
  baseURL,
  browser,
}) => {
  test.setTimeout(120_000);
  if (!baseURL) throw new Error("Playwright base URL is required.");

  const identity = `rp001d_plan_failure_${Date.now()}`;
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

    let draftRequests = 0;
    const idempotencyKeys: string[] = [];
    await mayaPage.route(
      `**/api/cases/${caseId}/repair-plan-design-sessions/*/drafts`,
      async (route) => {
        if (route.request().method() !== "POST") {
          await route.continue();
          return;
        }
        draftRequests += 1;
        idempotencyKeys.push(
          route.request().headers()["idempotency-key"] ?? "",
        );
        if (draftRequests === 1) {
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
    const mayaRepairPlanCard = await openDetailsPath(mayaPage, "Repair Plan");
    if ((await mayaRepairPlanCard.getAttribute("open")) === null) {
      await mayaRepairPlanCard.locator(":scope > summary").click();
    }
    const mayaDesign = mayaRepairPlanCard.getByTestId("repair-plan-design");
    await expect(mayaDesign).toBeVisible();
    await mayaDesign
      .getByRole("button", { name: "Review the shared options privately" })
      .click();
    await expect(
      mayaDesign.getByRole("heading", { name: "Choose your private fit" }),
    ).toBeVisible();
    const [mayaFit] = await Promise.all([
      mayaPage.waitForResponse(
        (response) =>
          response.request().method() === "PUT" &&
          response
            .url()
            .includes(`/api/cases/${caseId}/repair-plan-design-sessions/`) &&
          response.url().endsWith("/fit"),
      ),
      mayaDesign
        .getByRole("button", {
          name: "Use the reviewed general options",
          exact: true,
        })
        .click(),
    ]);
    expect(mayaFit.status()).toBe(200);
    await expect(mayaDesign).toContainText(
      "Your current choice is saved privately as “reviewed general options”",
    );

    await danielPage.goto(`/rooms/${room.data.roomId}`);
    const danielRepairPlanCard = await openDetailsPath(
      danielPage,
      "Repair Plan",
    );
    if ((await danielRepairPlanCard.getAttribute("open")) === null) {
      await danielRepairPlanCard.locator(":scope > summary").click();
    }
    const danielDesign = danielRepairPlanCard.getByTestId("repair-plan-design");
    await expect(
      danielDesign.getByRole("heading", { name: "Choose your private fit" }),
    ).toBeVisible();
    const [danielFit] = await Promise.all([
      danielPage.waitForResponse(
        (response) =>
          response.request().method() === "PUT" &&
          response
            .url()
            .includes(`/api/cases/${caseId}/repair-plan-design-sessions/`) &&
          response.url().endsWith("/fit"),
      ),
      danielDesign
        .getByRole("button", {
          name: "Use the reviewed general options",
          exact: true,
        })
        .click(),
    ]);
    expect(danielFit.status()).toBe(200);
    await expect(danielDesign).toContainText(
      "Your current choice is saved privately as “reviewed general options”",
    );

    await mayaPage.reload();
    const refreshedMayaCard = await openDetailsPath(mayaPage, "Repair Plan");
    if ((await refreshedMayaCard.getAttribute("open")) === null) {
      await refreshedMayaCard.locator(":scope > summary").click();
    }
    const refreshedMayaDesign =
      refreshedMayaCard.getByTestId("repair-plan-design");
    await expect(
      refreshedMayaDesign.getByRole("button", {
        name: "Prepare shared options",
      }),
    ).toBeVisible();
    await refreshedMayaDesign
      .getByRole("button", { name: "Prepare shared options" })
      .click();
    await expect(
      refreshedMayaDesign.getByRole("heading", {
        name: "Choose privately from the shared options",
      }),
    ).toBeVisible();

    await danielPage.reload();
    const refreshedDanielCard = await openDetailsPath(
      danielPage,
      "Repair Plan",
    );
    if ((await refreshedDanielCard.getAttribute("open")) === null) {
      await refreshedDanielCard.locator(":scope > summary").click();
    }
    const refreshedDanielDesign =
      refreshedDanielCard.getByTestId("repair-plan-design");
    await expect(
      refreshedDanielDesign.getByRole("heading", {
        name: "Choose privately from the shared options",
      }),
    ).toBeVisible();

    for (const design of [refreshedMayaDesign, refreshedDanielDesign]) {
      await design
        .getByTestId("repair-plan-candidate")
        .first()
        .getByRole("button", { name: "Mark preferred" })
        .click();
      await design
        .getByRole("button", { name: "Save my private choice" })
        .click();
    }
    await expect(
      refreshedDanielDesign.getByRole("heading", {
        name: "A common option can be seen",
      }),
    ).toBeVisible();

    await mayaPage.reload();
    const overlapCard = await openDetailsPath(mayaPage, "Repair Plan");
    if ((await overlapCard.getAttribute("open")) === null) {
      await overlapCard.locator(":scope > summary").click();
    }
    const overlapDesign = overlapCard.getByTestId("repair-plan-design");
    await expect(
      overlapDesign.getByRole("heading", {
        name: "A common option can be seen",
      }),
    ).toBeVisible();

    const propose = overlapDesign.getByRole("button", {
      name: "Propose shared draft",
      exact: true,
    });
    await expect(propose).toBeVisible();
    await propose.click();

    await expect(overlapDesign.getByRole("alert")).toContainText(
      "The planning action was not confirmed. Ordinary conversation remains available.",
    );
    await expect(
      overlapDesign.getByRole("heading", {
        name: "A common option can be seen",
      }),
    ).toBeVisible();
    await expect(propose).toBeEnabled();
    await expect(mayaPage.getByLabel("Message the room")).toBeEnabled();
    await expect(mayaPage.locator("body")).not.toContainText(
      "MAYA_PRIVATE_V5A_SETUP_CANARY",
    );
    expect(draftRequests).toBe(1);

    await propose.click();
    await expect(
      overlapDesign.getByRole("heading", {
        name: "Review and confirm the exact draft",
      }),
    ).toBeVisible();
    await expect(mayaPage.getByLabel("Message the room")).toBeEnabled();
    expect(draftRequests).toBe(2);
    expect(idempotencyKeys[0]).toBeTruthy();
    expect(idempotencyKeys[1]).toBe(idempotencyKeys[0]);
  } finally {
    await mayaContext.close();
    await danielContext.close();
  }
});
