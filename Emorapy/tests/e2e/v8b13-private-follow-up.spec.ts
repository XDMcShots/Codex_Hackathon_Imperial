import AxeBuilder from "@axe-core/playwright";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";

import { startSession } from "./support/active-room";
import {
  openNoPlanOutcome,
  submitEligibleOutcome,
} from "./support/outcome-path";

type Envelope<T> = Readonly<{ data: T }>;

async function currentRelationship(context: BrowserContext) {
  const response = await context.request.get("/api/relationships");
  expect(response.status()).toBe(200);
  const result = (await response.json()) as Envelope<{
    lifecycle: {
      id: string;
      version: number;
      status: "linked" | "paused" | "unlinked";
    } | null;
  }>;
  if (!result.data.lifecycle) throw new Error("Expected a relationship.");
  return result.data.lifecycle;
}

async function resumeRelationship(
  mayaContext: BrowserContext,
  danielContext: BrowserContext,
  relationship: Readonly<{ id: string; version: number }>,
  identity: string,
) {
  const proposed = await mayaContext.request.post(
    `/api/relationships/${relationship.id}/resume-proposals`,
    {
      headers: { "Idempotency-Key": `${identity}_resume_proposal` },
      data: {
        expectedRelationshipVersion: relationship.version,
        expiresAt: new Date(
          Date.now() + 6 * 24 * 60 * 60 * 1_000,
        ).toISOString(),
      },
    },
  );
  expect(proposed.status()).toBe(200);
  const proposal = (await proposed.json()) as Envelope<{
    resumeProposal: { id: string; version: number } | null;
  }>;
  if (!proposal.data.resumeProposal) {
    throw new Error("Expected a resume proposal.");
  }
  for (const [context, actor] of [
    [mayaContext, "maya"],
    [danielContext, "daniel"],
  ] as const) {
    const accepted = await context.request.post(
      `/api/relationships/${relationship.id}/resume-proposals/${proposal.data.resumeProposal.id}/decisions`,
      {
        headers: { "Idempotency-Key": `${identity}_resume_${actor}` },
        data: {
          proposalVersion: proposal.data.resumeProposal.version,
          expectedRelationshipVersion: relationship.version,
          decision: "accept",
        },
      },
    );
    expect(accepted.status()).toBe(200);
  }
}

async function expectPrivateFollowUp(
  page: Page,
  ownInsight: string,
  otherInsight: string,
) {
  await expect(
    page.getByRole("heading", {
      name: "Your experience does not have to match theirs.",
    }),
  ).toBeVisible();
  await expect(page.getByLabel("Possible insight · still private")).toHaveValue(
    ownInsight,
  );
  await expect(page.locator("body")).not.toContainText(otherInsight);
}

test("[EMO-OUT-CHECKIN-006][S13-S14][NFR-PRIV-001][NFR-A11Y-001] keeps role-swapped private follow-up through pause and hides unverified shared state", async ({
  baseURL,
  browser,
}) => {
  test.setTimeout(120_000);
  if (!baseURL) throw new Error("Playwright base URL is required.");
  const identity = `v8b13_pause_${Date.now()}`;
  const mayaInsight = "MAYA_V8B13_PRIVATE_INSIGHT_CANARY";
  const danielInsight = "DANIEL_V8B13_PRIVATE_INSIGHT_CANARY";
  const staleSharedDraft = "V8B13_STALE_SHARED_DRAFT_CANARY";
  const mayaContext = await browser.newContext({ baseURL });
  const danielContext = await browser.newContext({ baseURL });
  const mayaPage = await mayaContext.newPage();
  const danielPage = await danielContext.newPage();
  let pausedRelationship: Readonly<{ id: string; version: number }> | null =
    null;
  let releasePrincipal = () => {};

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
    await Promise.all([
      mayaPage.goto(`/cases/${caseId}/outcome`),
      danielPage.goto(`/cases/${caseId}/outcome`),
    ]);
    await submitEligibleOutcome(mayaPage, mayaInsight);
    await submitEligibleOutcome(danielPage, danielInsight);
    for (const page of [mayaPage, danielPage]) {
      await expect(
        page.getByText(
          "No current owner-selected learning note is eligible. Nothing can be proposed or shown to your partner.",
          { exact: true },
        ),
      ).toBeVisible();
    }

    await mayaPage
      .getByRole("button", { name: "Draft a private memory note" })
      .click();
    await mayaPage
      .getByRole("button", { name: "Review exact shared effect" })
      .click();
    await mayaPage
      .getByLabel("Exact wording under private review")
      .fill(staleSharedDraft);
    await mayaPage.getByRole("button", { name: "Save shared wording" }).click();

    let failedMemoryReads = 0;
    const principalGate = new Promise<void>((resolve) => {
      releasePrincipal = resolve;
    });
    await mayaPage.route("**/api/me", async (route) => {
      if (route.request().headers()["x-emorapy-page-freshness"] === "1")
        await principalGate;
      await route.continue();
    });
    await mayaPage.route(
      `**/api/cases/${caseId}/shared-memory`,
      async (route) => {
        if (route.request().method() === "GET") {
          failedMemoryReads += 1;
          await route.fulfill({
            status: 503,
            contentType: "application/json",
            body: JSON.stringify({
              error: {
                code: "internal_failure",
                message: "Shared memory is unavailable.",
              },
            }),
          });
          return;
        }
        await route.continue();
      },
    );
    await mayaPage.bringToFront();
    await mayaPage.reload();
    const verificationFailure = mayaPage.getByText(
      "Current shared-memory access could not be verified. Your private outcome and private memory remain available; reload before reviewing shared-memory state.",
      { exact: true },
    );
    await expect.poll(() => failedMemoryReads).toBeGreaterThan(0);
    await expect(verificationFailure).toBeAttached();
    await expect(verificationFailure).toBeHidden();
    releasePrincipal();
    await expect(verificationFailure).toBeVisible();
    await expect(verificationFailure).toBeFocused();
    await mayaPage.unroute("**/api/me");
    await expect(mayaPage.locator("body")).not.toContainText(staleSharedDraft);
    await mayaPage.unroute(`**/api/cases/${caseId}/shared-memory`);

    const relationship = await currentRelationship(mayaContext);
    const paused = await danielContext.request.post(
      `/api/relationships/${relationship.id}/pause`,
      {
        headers: { "Idempotency-Key": `${identity}_pause` },
        data: { expectedVersion: relationship.version },
      },
    );
    expect(paused.status()).toBe(200);
    pausedRelationship = {
      id: relationship.id,
      version: relationship.version + 1,
    };

    await Promise.all([
      mayaPage.goto(`/cases/${caseId}/outcome`),
      danielPage.goto(`/cases/${caseId}/outcome`),
    ]);
    await expectPrivateFollowUp(mayaPage, mayaInsight, danielInsight);
    await expectPrivateFollowUp(danielPage, danielInsight, mayaInsight);
    for (const page of [mayaPage, danielPage]) {
      await expect(
        page.getByText(
          "This case does not currently permit shared-memory review. Your private outcome and private memory remain available here. No shared wording is displayed or changed.",
          { exact: true },
        ),
      ).toBeVisible();
      await expect(page.locator("body")).not.toContainText(staleSharedDraft);
    }

    const accessibility = await new AxeBuilder({ page: danielPage })
      .include("main")
      .analyze();
    expect(accessibility.violations).toEqual([]);
    await resumeRelationship(
      mayaContext,
      danielContext,
      pausedRelationship,
      identity,
    );
    pausedRelationship = null;
  } finally {
    releasePrincipal();
    if (pausedRelationship) {
      await resumeRelationship(
        mayaContext,
        danielContext,
        pausedRelationship,
        identity,
      ).catch(() => undefined);
    }
    await mayaContext.close();
    await danielContext.close();
  }
});

test("[EMO-OUT-CHECKIN-006][EMO-OUT-CLOSE-005][S13-S15][NFR-PRIV-001] preserves private follow-up through safety hold, closure, and unlink", async ({
  baseURL,
  browser,
}) => {
  test.setTimeout(120_000);
  if (!baseURL) throw new Error("Playwright base URL is required.");
  const identity = `v8b13_terminal_${Date.now()}`;
  const mayaInsight = "MAYA_V8B13_TERMINAL_PRIVATE_CANARY";
  const danielInsight = "DANIEL_V8B13_TERMINAL_PRIVATE_CANARY";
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
    await Promise.all([
      mayaPage.goto(`/cases/${caseId}/outcome`),
      danielPage.goto(`/cases/${caseId}/outcome`),
    ]);
    await submitEligibleOutcome(mayaPage, mayaInsight);
    await submitEligibleOutcome(danielPage, danielInsight);

    const roomResponse = await mayaContext.request.get(
      `/api/cases/${caseId}/room`,
    );
    expect(roomResponse.status()).toBe(200);
    const room = (await roomResponse.json()) as Envelope<{
      roomVersion: number;
    }>;
    const openedResponse = await mayaContext.request.post(
      `/api/cases/${caseId}/safety/checks`,
      {
        headers: { "Idempotency-Key": `${identity}_open_check` },
        data: { expectedCaseVersion: room.data.roomVersion },
      },
    );
    expect(openedResponse.status()).toBe(200);
    const opened = (await openedResponse.json()) as Envelope<{
      check: { id: string; version: number };
      caseVersion: number;
    }>;
    const heldResponse = await mayaContext.request.post(
      `/api/cases/${caseId}/safety/checks/${opened.data.check.id}/actions`,
      {
        headers: { "Idempotency-Key": `${identity}_activate_hold` },
        data: {
          expectedCheckVersion: opened.data.check.version,
          expectedCaseVersion: opened.data.caseVersion,
          action: "activate_hold",
        },
      },
    );
    expect(heldResponse.status()).toBe(200);
    const held = (await heldResponse.json()) as Envelope<{
      caseVersion: number;
      state: "safety_hold";
    }>;
    expect(held.data.state).toBe("safety_hold");

    await Promise.all([
      mayaPage.goto(`/cases/${caseId}/outcome`),
      danielPage.goto(`/cases/${caseId}/outcome`),
    ]);
    await expectPrivateFollowUp(mayaPage, mayaInsight, danielInsight);
    await expectPrivateFollowUp(danielPage, danielInsight, mayaInsight);
    for (const page of [mayaPage, danielPage]) {
      await expect(
        page.getByRole("heading", { name: "Shared memory is unavailable." }),
      ).toBeVisible();
    }

    const closureResponse = await danielContext.request.post(
      `/api/cases/${caseId}/closure`,
      {
        headers: { "Idempotency-Key": `${identity}_close` },
        data: { expectedCaseVersion: held.data.caseVersion },
      },
    );
    expect(closureResponse.status()).toBe(200);
    const closure = (await closureResponse.json()) as Envelope<{
      reason: string;
      privateFollowUp: { href: string | null };
    }>;
    expect(closure.data.reason).toBe("closed_for_safety");
    expect(closure.data.privateFollowUp.href).toBe(`/cases/${caseId}/outcome`);
    await danielPage.goto(`/cases/${caseId}/closure`);
    await danielPage
      .getByRole("link", { name: "Open private follow-up" })
      .click();
    await expectPrivateFollowUp(danielPage, danielInsight, mayaInsight);

    const relationship = await currentRelationship(danielContext);
    const unlinked = await danielContext.request.post(
      `/api/relationships/${relationship.id}/unlink`,
      {
        headers: { "Idempotency-Key": `${identity}_unlink` },
        data: { expectedVersion: relationship.version },
      },
    );
    expect(unlinked.status()).toBe(200);
    await Promise.all([
      mayaPage.goto(`/cases/${caseId}/outcome`),
      danielPage.goto(`/cases/${caseId}/outcome`),
    ]);
    await expectPrivateFollowUp(mayaPage, mayaInsight, danielInsight);
    await expectPrivateFollowUp(danielPage, danielInsight, mayaInsight);
    for (const page of [mayaPage, danielPage]) {
      await expect(
        page.getByText(
          "This case does not currently permit shared-memory review. Your private outcome and private memory remain available here. No shared wording is displayed or changed.",
          { exact: true },
        ),
      ).toBeVisible();
    }
  } finally {
    await mayaContext.close();
    await danielContext.close();
  }
});
