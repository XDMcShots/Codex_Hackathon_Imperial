import {
  expect,
  test,
  type Browser,
  type BrowserContext,
} from "@playwright/test";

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
  process.env.REPAIR_PLAN_CO_DESIGN_V1 !== "contextual",
  "RP-001D command failure recovery requires the contextual profile; default-off compatibility is covered by the legacy browser suite.",
);

// Regression: RP001D-COMMAND-FAILURE-RECOVERY — a failed private planning
// command must leave the Room usable and permit an explicit retry.
// Added during RP-001D incremental verification on 2026-09-15
test("[RP-001D][NFR-PRIV-001] preserves the private fit and Room composer through command rejection and retry", async ({
  baseURL,
  browser,
}) => {
  await verifyFitFailure({ baseURL, browser }, "rejected");
});

test("[RP-001D][NFR-PRIV-001] holds an ambiguous fit failure without repeating the command", async ({
  baseURL,
  browser,
}) => {
  await verifyFitFailure({ baseURL, browser }, "unknown");
});

async function verifyFitFailure(
  { baseURL, browser }: { baseURL: string | undefined; browser: Browser },
  outcome: "rejected" | "unknown",
) {
  test.setTimeout(120_000);
  if (!baseURL) throw new Error("Playwright base URL is required.");

  const identity = `rp001d_command_failure_${Date.now()}`;
  const mayaContext = await browser.newContext({ baseURL });
  const danielContext = await browser.newContext({ baseURL });
  const mayaPage = await mayaContext.newPage();
  const danielPage = await danielContext.newPage();
  let releaseRead = () => {};
  const readGate = new Promise<void>((resolve) => {
    releaseRead = resolve;
  });
  let deferRead = outcome === "rejected";
  let deferredReads = 0;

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

    let fitRequests = 0;
    const idempotencyKeys: string[] = [];
    await mayaPage.route(
      `**/api/cases/${caseId}/repair-plan-design`,
      async (route) => {
        if (route.request().method() === "GET" && deferRead) {
          deferredReads += 1;
          await readGate;
        }
        await route.continue();
      },
    );
    await mayaPage.route(
      `**/api/cases/${caseId}/repair-plan-design-sessions/*/fit`,
      async (route) => {
        if (route.request().method() !== "PUT") {
          await route.continue();
          return;
        }
        fitRequests += 1;
        idempotencyKeys.push(
          route.request().headers()["idempotency-key"] ?? "",
        );
        if (fitRequests === 1) {
          await route.fulfill({
            status: outcome === "rejected" ? 429 : 503,
            contentType: "application/json",
            body: JSON.stringify({
              error: {
                code:
                  outcome === "rejected" ? "rate_limited" : "internal_failure",
              },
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

    const saveFit = design.getByRole("button", {
      name: "Use my private fit",
      exact: true,
    });
    await saveFit.click();

    if (outcome === "unknown") {
      await expect(
        design
          .getByRole("status")
          .filter({ hasText: "The result is unconfirmed." }),
      ).toBeVisible();
      await expect(saveFit).toBeDisabled();
      await expect(mayaPage.getByLabel("Message the room")).toBeEnabled();
      expect(fitRequests).toBe(1);
      return;
    }

    await expect(design.getByRole("alert")).toContainText(
      "The planning action was not confirmed. Ordinary conversation remains available.",
    );
    await expect(saveFit).toBeEnabled();
    await expect(mayaPage.getByLabel("Message the room")).toBeEnabled();
    await expect(mayaPage.locator("body")).not.toContainText(
      "MAYA_PRIVATE_V5A_SETUP_CANARY",
    );
    expect(fitRequests).toBe(1);

    // A successful background read is not acknowledgement of the failed command.
    const refresh = mayaPage.waitForResponse(
      (response) =>
        response.url().endsWith(`/api/cases/${caseId}/repair-plan-design`) &&
        response.request().method() === "GET",
      { timeout: 5_000 },
    );
    await expect.poll(() => deferredReads).toBeGreaterThan(0);
    deferRead = false;
    releaseRead();
    expect((await refresh).ok()).toBe(true);
    await expect(design.getByRole("alert")).toContainText(
      "The planning action was not confirmed. Ordinary conversation remains available.",
    );
    expect(fitRequests).toBe(1);

    await saveFit.click();
    await expect(
      design
        .getByRole("status")
        .filter({ hasText: "Your private planning preference was saved" }),
    ).toBeVisible();
    await expect(
      design.getByRole("heading", { name: "Choose your private fit" }),
    ).toBeVisible();
    await expect(mayaPage.getByLabel("Message the room")).toBeEnabled();
    expect(fitRequests).toBe(2);
    expect(idempotencyKeys[0]).toBeTruthy();
    expect(idempotencyKeys[1]).toBe(idempotencyKeys[0]);
  } finally {
    releaseRead();
    await mayaContext.close();
    await danielContext.close();
  }
}
