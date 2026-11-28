import { test } from "./support/isolated-fictional-app";
import AxeBuilder from "@axe-core/playwright";
import { expect, type Page } from "@playwright/test";

import { createActiveRoom, startSession } from "./support/active-room";
import { openDetailsPath } from "./support/details-card";

type Envelope<T> = Readonly<{ data: T }>;

async function readCurrentSafetyHold(page: Page) {
  const held = page.getByRole("heading", {
    name: "This shared space is unavailable.",
  });
  const reload = page.getByRole("link", { name: "Reload room", exact: true });
  const messages = page.getByLabel("Room messages");
  const composer = page.getByLabel("Message the room");
  let reloaded = false;
  let heldSince: number | null = null;
  await expect
    .poll(
      async () => {
        const [reloadVisible, heldVisible] = await Promise.all([
          reload.isVisible(),
          held.isVisible(),
        ]);
        if (reloadVisible) {
          heldSince = null;
          await expect(messages).toBeHidden();
          await expect(composer).toBeHidden();
          if (!reloaded) {
            await reload.click();
            reloaded = true;
          }
          return "converging";
        }
        if (!heldVisible) {
          heldSince = null;
          return "converging";
        }
        heldSince ??= Date.now();
        return Date.now() - heldSince >= 250 ? "neutral_hold" : "converging";
      },
      { timeout: 10_000, intervals: [50, 100, 250] },
    )
    .toBe("neutral_hold");
  await expect(held).toBeVisible();
  await expect(messages).toBeHidden();
  await expect(composer).toBeHidden();
  return reloaded;
}

async function navigateToPrivacySupportByKeyboard(
  page: Page,
  privateIdentifiers: readonly string[],
) {
  const contactLink = page.getByRole("link", {
    name: "Contact and privacy information",
    exact: true,
  });
  await expect(contactLink).toHaveAttribute("href", "/privacy#support");
  await expect(contactLink).toHaveAttribute("referrerpolicy", "no-referrer");

  const privacyRequestPromise = page.waitForRequest((request) => {
    const requestUrl = new URL(request.url());
    return (
      request.resourceType() === "document" &&
      requestUrl.pathname === "/privacy"
    );
  });
  await contactLink.focus();
  await expect(contactLink).toBeFocused();
  await page.keyboard.press("Enter");

  const privacyRequest = await privacyRequestPromise;
  const requestUrl = new URL(privacyRequest.url());
  const requestHeaders = await privacyRequest.allHeaders();
  expect(requestUrl.pathname).toBe("/privacy");
  expect(requestUrl.search).toBe("");
  expect(requestHeaders).not.toHaveProperty("referer");
  for (const privateIdentifier of privateIdentifiers) {
    expect(privacyRequest.url()).not.toContain(privateIdentifier);
    expect(requestHeaders.referer ?? "").not.toContain(privateIdentifier);
  }

  await expect(page).toHaveURL(/\/privacy#support$/);
  const destination = new URL(page.url());
  expect(destination.pathname).toBe("/privacy");
  expect(destination.search).toBe("");
  expect(destination.hash).toBe("#support");
  for (const privateIdentifier of privateIdentifiers) {
    expect(destination.href).not.toContain(privateIdentifier);
  }
  expect(await page.evaluate(() => document.referrer)).toBe("");
  await expect(page.locator("#support")).toBeVisible();
  await expect(
    page.getByText(
      /This inbox is not an emergency or continuously monitored service/,
    ),
  ).toBeVisible();
}

async function resumeRelationship(
  mayaContext: Parameters<typeof createActiveRoom>[0],
  danielContext: Parameters<typeof createActiveRoom>[1],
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
    throw new Error("Expected an exact resume proposal.");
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

test("[EMO-SAFE-005][EMO-SAFE-006][FR-SAFE-001][FR-SAFE-006][NFR-A11Y-001] isolates a private check and converges both principals on one neutral hold", async ({
  baseURL,
  browser,
}) => {
  test.setTimeout(90_000);
  if (!baseURL) throw new Error("Playwright base URL is required.");
  const identity = `v7d_safety_${Date.now()}`;
  const mayaContext = await browser.newContext({ baseURL });
  const danielContext = await browser.newContext({ baseURL });
  const mayaPage = await mayaContext.newPage();
  const danielPage = await danielContext.newPage();
  let releaseFreshness = () => {};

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

    const actor = (await (await mayaContext.request.get("/api/me")).json()).data
      .id as string;
    const room = (
      await (await mayaContext.request.get(`/api/cases/${caseId}/room`)).json()
    ).data as { roomId: string };
    const draftKey = `emorapy:room-draft:v1:${actor}:${room.roomId}`;
    const localDraft = "MAYA_LOCAL_SAFETY_DRAFT_NEVER_SENT";
    await mayaPage.getByLabel("Message the room").fill(localDraft);
    await openDetailsPath(
      mayaPage,
      "Room settings",
      "Safety & private exit",
      "Private support and shared safety",
    );
    const openPrivateCheck = mayaPage.getByRole("button", {
      name: "Open private check",
    });
    await openPrivateCheck.focus();
    await expect(openPrivateCheck).toBeFocused();
    await mayaPage.keyboard.press("Enter");
    const decisionHeading = mayaPage.getByRole("heading", {
      name: "Before you decide",
    });
    await expect(decisionHeading).toBeVisible();
    await expect(decisionHeading).toBeFocused();
    await expect(
      mayaPage.getByRole("button", { name: "Stop shared activity" }),
    ).toBeVisible();

    await openDetailsPath(
      danielPage,
      "Room settings",
      "Safety & private exit",
      "Private support and shared safety",
    );
    await expect(
      danielPage.getByRole("button", { name: "Open private check" }),
    ).toBeVisible();
    await expect(
      danielPage.getByRole("button", { name: "Stop shared activity" }),
    ).toHaveCount(0);

    const ordinaryPartner = await danielContext.request.get(
      `/api/cases/${caseId}/safety`,
    );
    expect(ordinaryPartner.status()).toBe(200);
    await mayaPage
      .getByRole("button", { name: "Stop shared activity" })
      .click();
    const [mayaReloaded] = await Promise.all([
      readCurrentSafetyHold(mayaPage),
      readCurrentSafetyHold(danielPage),
    ]);

    const mayaUnavailableHeading = mayaPage.getByRole("heading", {
      name: "This shared space is unavailable.",
    });
    await expect(mayaUnavailableHeading).toBeVisible();
    if (!mayaReloaded) {
      await expect(mayaPage.getByLabel("Preserved unsent draft")).toHaveValue(
        localDraft,
      );
    }
    // A fresh Safety page must focus its heading only after the authenticated
    // presentation gate releases. Keep the real /api/me response pending.
    let holdFreshness = true;
    const freshnessGate = new Promise<void>((resolve) => {
      releaseFreshness = resolve;
    });
    await mayaPage.route("**/api/me", async (route) => {
      if (
        !holdFreshness ||
        route.request().headers()["x-emorapy-page-freshness"] !== "1"
      )
        return route.continue();
      const response = await route.fetch();
      expect(response.status()).toBe(200);
      await freshnessGate;
      await route.fulfill({ response });
    });
    await mayaPage.reload();
    await expect(mayaPage.locator("#safety-hold-title")).toBeAttached();
    await expect(mayaPage.locator("#safety-hold-title")).toBeHidden();
    holdFreshness = false;
    releaseFreshness();
    await expect(mayaUnavailableHeading).toBeVisible();
    await expect(mayaUnavailableHeading).toBeFocused();
    await expect(
      danielPage.getByRole("heading", {
        name: "This shared space is unavailable.",
      }),
    ).toBeVisible();
    await expect
      .poll(() =>
        mayaPage.evaluate(
          (key) => JSON.parse(sessionStorage.getItem(key) ?? "null")?.text,
          draftKey,
        ),
      )
      .toBe(localDraft);
    // ACTIVE-068 recovery is intentionally unwired: retained storage is not
    // authority to reveal a draft on the freshly loaded Safety page.
    await expect(mayaPage.getByLabel("Preserved unsent draft")).toBeHidden();
    await expect(danielPage.locator("body")).not.toContainText(localDraft);
    expect(
      await danielPage.evaluate((key) => sessionStorage.getItem(key), draftKey),
    ).toBeNull();
    await expect(
      mayaPage.getByRole("link", {
        name: "Continue in your private companion",
      }),
    ).toBeVisible();
    await expect(
      danielPage.getByRole("link", {
        name: "Continue in your private companion",
      }),
    ).toBeVisible();
    await expect(mayaPage.getByText(/resume/i)).toHaveCount(0);
    await expect(danielPage.getByText(/resume/i)).toHaveCount(0);
    await expect(mayaPage.locator("body")).not.toContainText(
      "DANIEL_PRIVATE_V5A_SETUP_CANARY",
    );
    await expect(danielPage.locator("body")).not.toContainText(
      "MAYA_PRIVATE_V5A_SETUP_CANARY",
    );

    const [mayaHeldResponse, danielHeldResponse] = await Promise.all([
      mayaContext.request.get(`/api/cases/${caseId}/safety`),
      danielContext.request.get(`/api/cases/${caseId}/safety`),
    ]);
    expect(mayaHeldResponse.status()).toBe(200);
    expect(danielHeldResponse.status()).toBe(200);
    const mayaHeld = (await mayaHeldResponse.json()) as Envelope<unknown>;
    const danielHeld = (await danielHeldResponse.json()) as Envelope<unknown>;
    expect(danielHeld.data).toEqual(mayaHeld.data);
    expect(mayaHeld.data).not.toHaveProperty("ownerUserId");
    expect(mayaHeld.data).not.toHaveProperty("sourceType");
    expect(mayaHeld.data).not.toHaveProperty("sourceId");

    await Promise.all([mayaPage.goto("/home"), danielPage.goto("/home")]);
    for (const page of [mayaPage, danielPage]) {
      // UX-010B: a shared Room is one whole-row link in Home's shared column.
      const heldRoom = page
        .locator("section[aria-labelledby='shared-title'] a")
        .filter({
          has: page.getByText("Shared space unavailable", { exact: true }),
        });
      await expect(heldRoom).toHaveCount(1);
      await heldRoom.click();
      await expect(
        page.getByRole("heading", {
          name: "This shared space is unavailable.",
        }),
      ).toBeVisible();
    }

    const blockedRoom = await danielContext.request.get(
      `/api/cases/${caseId}/room`,
    );
    expect(blockedRoom.status()).toBe(423);
    expect((await blockedRoom.json()).error.code).toBe("safety_hold");
    const blockedCheck = await danielContext.request.post(
      `/api/cases/${caseId}/safety/checks`,
      {
        headers: { "Idempotency-Key": `${identity}_blocked_check` },
        data: { expectedCaseVersion: 1 },
      },
    );
    expect(blockedCheck.status()).toBe(423);
    expect((await blockedCheck.json()).error.code).toBe("safety_hold");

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
    releaseFreshness();
    await mayaContext.close();
    await danielContext.close();
  }
});

test("routes an owner-private safety check to support by keyboard without changing the partner state", async ({
  baseURL,
  browser,
}) => {
  test.setTimeout(90_000);
  if (!baseURL) throw new Error("Playwright base URL is required.");
  const identity = `v7d_safety_contact_private_${Date.now()}`;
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

    await openDetailsPath(
      mayaPage,
      "Room settings",
      "Safety & private exit",
      "Private support and shared safety",
    );
    const openPrivateCheck = mayaPage.getByRole("button", {
      name: "Open private check",
    });
    await openPrivateCheck.focus();
    await expect(openPrivateCheck).toBeFocused();
    await mayaPage.keyboard.press("Enter");
    await expect(
      mayaPage.getByRole("heading", { name: "Before you decide" }),
    ).toBeVisible();

    await openDetailsPath(
      danielPage,
      "Room settings",
      "Safety & private exit",
      "Private support and shared safety",
    );
    await expect(
      danielPage.getByRole("button", { name: "Open private check" }),
    ).toBeVisible();
    await expect(
      danielPage.getByRole("button", { name: "Stop shared activity" }),
    ).toHaveCount(0);

    const [mayaBeforeResponse, danielBeforeResponse] = await Promise.all([
      mayaContext.request.get(`/api/cases/${caseId}/safety`),
      danielContext.request.get(`/api/cases/${caseId}/safety`),
    ]);
    expect(mayaBeforeResponse.status()).toBe(200);
    expect(danielBeforeResponse.status()).toBe(200);
    const mayaBefore = (await mayaBeforeResponse.json()) as Envelope<{
      state: string;
      check: { id: string; version: number } | null;
    }>;
    const danielBefore = (await danielBeforeResponse.json()) as Envelope<{
      state: string;
      check: { id: string; version: number } | null;
    }>;
    expect(mayaBefore.data.state).toBe("private_check");
    if (!mayaBefore.data.check) {
      throw new Error(
        "Expected the owner's private check to remain available.",
      );
    }
    const checkId = mayaBefore.data.check.id;
    expect(danielBefore.data).toMatchObject({
      state: "ordinary_flow",
      check: null,
    });

    await mayaPage.goto(`/cases/${caseId}/safety`);
    await mayaPage
      .getByText("Private support and shared safety", { exact: true })
      .click();
    await expect(
      mayaPage.getByRole("heading", { name: "Before you decide" }),
    ).toBeVisible();

    await navigateToPrivacySupportByKeyboard(mayaPage, [
      caseId,
      checkId,
      identity,
    ]);

    const [mayaAfterResponse, danielAfterResponse] = await Promise.all([
      mayaContext.request.get(`/api/cases/${caseId}/safety`),
      danielContext.request.get(`/api/cases/${caseId}/safety`),
    ]);
    expect(mayaAfterResponse.status()).toBe(200);
    expect(danielAfterResponse.status()).toBe(200);
    const mayaAfter = (await mayaAfterResponse.json()) as Envelope<{
      state: string;
      check: { id: string; version: number } | null;
    }>;
    expect(mayaAfter.data).toMatchObject({
      state: "private_check",
      check: { id: checkId, version: mayaBefore.data.check.version },
    });
    expect(
      (
        (await danielAfterResponse.json()) as Envelope<{
          state: string;
          check: { id: string; version: number } | null;
        }>
      ).data,
    ).toMatchObject({ state: "ordinary_flow", check: null });
    await expect(
      danielPage.getByRole("button", { name: "Open private check" }),
    ).toBeVisible();
    await expect(
      danielPage.getByRole("button", { name: "Stop shared activity" }),
    ).toHaveCount(0);
  } finally {
    await mayaContext.close();
    await danielContext.close();
  }
});

test("keeps the neutral hold and partner denial after both principals open support contact", async ({
  baseURL,
  browser,
}) => {
  test.setTimeout(90_000);
  if (!baseURL) throw new Error("Playwright base URL is required.");
  const identity = `v7d_safety_contact_hold_${Date.now()}`;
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

    await openDetailsPath(
      mayaPage,
      "Room settings",
      "Safety & private exit",
      "Private support and shared safety",
    );
    await mayaPage.getByRole("button", { name: "Open private check" }).click();
    await expect(
      mayaPage.getByRole("heading", { name: "Before you decide" }),
    ).toBeVisible();
    const ownerCheckResponse = await mayaContext.request.get(
      `/api/cases/${caseId}/safety`,
    );
    expect(ownerCheckResponse.status()).toBe(200);
    const ownerCheck = (await ownerCheckResponse.json()) as Envelope<{
      state: string;
      check: { id: string; version: number } | null;
    }>;
    expect(ownerCheck.data.state).toBe("private_check");
    if (!ownerCheck.data.check) {
      throw new Error("Expected the owner-private check before activation.");
    }
    const checkId = ownerCheck.data.check.id;

    await openDetailsPath(
      danielPage,
      "Room settings",
      "Safety & private exit",
      "Private support and shared safety",
    );
    await expect(
      danielPage.getByRole("button", { name: "Open private check" }),
    ).toBeVisible();
    await expect(
      danielPage.getByRole("button", { name: "Stop shared activity" }),
    ).toHaveCount(0);
    await mayaPage
      .getByRole("button", { name: "Stop shared activity" })
      .click();
    await Promise.all([
      readCurrentSafetyHold(mayaPage),
      readCurrentSafetyHold(danielPage),
    ]);

    for (const page of [mayaPage, danielPage]) {
      await expect(
        page.getByRole("heading", {
          name: "This shared space is unavailable.",
        }),
      ).toBeVisible();
      await expect(
        page.getByRole("link", {
          name: "Contact and privacy information",
          exact: true,
        }),
      ).toHaveAttribute("href", "/privacy#support");
    }

    const [mayaHeldResponse, danielHeldResponse] = await Promise.all([
      mayaContext.request.get(`/api/cases/${caseId}/safety`),
      danielContext.request.get(`/api/cases/${caseId}/safety`),
    ]);
    expect(mayaHeldResponse.status()).toBe(200);
    expect(danielHeldResponse.status()).toBe(200);
    const mayaHeld = (await mayaHeldResponse.json()) as Envelope<{
      state: string;
    }>;
    const danielHeld = (await danielHeldResponse.json()) as Envelope<{
      state: string;
    }>;
    expect(mayaHeld.data.state).toBe("safety_hold");
    expect(danielHeld.data).toEqual(mayaHeld.data);

    for (const page of [mayaPage, danielPage]) {
      await navigateToPrivacySupportByKeyboard(page, [
        caseId,
        checkId,
        identity,
      ]);
    }

    const [mayaAfterResponse, danielAfterResponse] = await Promise.all([
      mayaContext.request.get(`/api/cases/${caseId}/safety`),
      danielContext.request.get(`/api/cases/${caseId}/safety`),
    ]);
    expect(mayaAfterResponse.status()).toBe(200);
    expect(danielAfterResponse.status()).toBe(200);
    const mayaAfter = (await mayaAfterResponse.json()) as Envelope<{
      state: string;
    }>;
    const danielAfter = (await danielAfterResponse.json()) as Envelope<{
      state: string;
    }>;
    expect(mayaAfter.data.state).toBe("safety_hold");
    expect(danielAfter.data).toEqual(mayaAfter.data);
    expect(mayaAfter.data).not.toHaveProperty("ownerUserId");
    expect(mayaAfter.data).not.toHaveProperty("sourceType");
    expect(mayaAfter.data).not.toHaveProperty("sourceId");

    const blockedRoom = await danielContext.request.get(
      `/api/cases/${caseId}/room`,
    );
    expect(blockedRoom.status()).toBe(423);
    expect((await blockedRoom.json()).error.code).toBe("safety_hold");
    const blockedCheck = await danielContext.request.post(
      `/api/cases/${caseId}/safety/checks`,
      {
        headers: { "Idempotency-Key": `${identity}_blocked_check` },
        data: { expectedCaseVersion: 1 },
      },
    );
    expect(blockedCheck.status()).toBe(423);
    expect((await blockedCheck.json()).error.code).toBe("safety_hold");

    await Promise.all([mayaPage.goBack(), danielPage.goBack()]);
    for (const page of [mayaPage, danielPage]) {
      await expect(
        page.getByRole("heading", {
          name: "This shared space is unavailable.",
        }),
      ).toBeVisible();
    }
  } finally {
    await mayaContext.close();
    await danielContext.close();
  }
});

test("[EMO-SAFE-001][EMO-SAFE-002][FR-SAFE-001] keeps only private dismissal available after relationship pause", async ({
  baseURL,
  browser,
}) => {
  test.setTimeout(90_000);
  if (!baseURL) throw new Error("Playwright base URL is required.");
  const identity = `v8b6_safety_pause_${Date.now()}`;
  const mayaContext = await browser.newContext({ baseURL });
  const danielContext = await browser.newContext({ baseURL });
  const mayaPage = await mayaContext.newPage();
  const danielPage = await danielContext.newPage();
  let pausedRelationship: Readonly<{ id: string; version: number }> | null =
    null;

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
    await mayaPage.goto(`/cases/${caseId}/room`);
    await openDetailsPath(
      mayaPage,
      "Room settings",
      "Safety & private exit",
      "Private support and shared safety",
    );
    await mayaPage.getByRole("button", { name: "Open private check" }).click();
    await expect(
      mayaPage.getByRole("button", { name: "Stop shared activity" }),
    ).toBeVisible();

    const relationshipResponse =
      await mayaContext.request.get("/api/relationships");
    expect(relationshipResponse.status()).toBe(200);
    const relationship = (await relationshipResponse.json()) as Envelope<{
      lifecycle: { id: string; version: number } | null;
    }>;
    if (!relationship.data.lifecycle) {
      throw new Error("Expected a linked relationship.");
    }
    const paused = await mayaContext.request.post(
      `/api/relationships/${relationship.data.lifecycle.id}/pause`,
      {
        headers: { "Idempotency-Key": `${identity}_pause` },
        data: { expectedVersion: relationship.data.lifecycle.version },
      },
    );
    if (paused.status() === 200) {
      pausedRelationship = {
        id: relationship.data.lifecycle.id,
        version: relationship.data.lifecycle.version + 1,
      };
    }
    expect(paused.status()).toBe(200);
    if (!pausedRelationship) {
      throw new Error("Expected paused relationship cleanup authority.");
    }

    await mayaPage.goto(`/cases/${caseId}/safety`);
    await mayaPage
      .getByText("Private support and shared safety", { exact: true })
      .click();
    await expect(
      mayaPage.getByText(
        "Shared availability cannot be changed from the current relationship state.",
        { exact: false },
      ),
    ).toBeVisible();
    await expect(
      mayaPage.getByRole("button", { name: "Stop shared activity" }),
    ).toHaveCount(0);
    await expect(
      mayaPage.getByRole("button", { name: "Dismiss private check" }),
    ).toBeVisible();
    await mayaPage
      .getByRole("button", { name: "Dismiss private check" })
      .click();
    const dismissedState = mayaPage.getByText(
      "This private check is dismissed. No shared action was taken.",
    );
    await expect(dismissedState).toBeVisible();
    await expect(dismissedState).toBeFocused();
    await expect(
      mayaPage.getByRole("button", { name: "Open private check" }),
    ).toHaveCount(0);
    await expect(
      mayaPage.getByRole("button", { name: "Dismiss private check" }),
    ).toHaveCount(0);

    const ownerProjection = await mayaContext.request.get(
      `/api/cases/${caseId}/safety`,
    );
    expect(ownerProjection.status()).toBe(200);
    const ownerSafety = (await ownerProjection.json()) as Envelope<{
      state: string;
      availableActions: readonly string[];
    }>;
    expect(ownerSafety.data).toMatchObject({
      state: "ordinary_flow",
      availableActions: [],
    });
    const partnerProjection = await danielContext.request.get(
      `/api/cases/${caseId}/safety`,
    );
    expect(partnerProjection.status()).not.toBe(200);
    expect((await partnerProjection.json()).error.code).toBe(
      "relationship_paused",
    );
    await resumeRelationship(
      mayaContext,
      danielContext,
      pausedRelationship,
      identity,
    );
    pausedRelationship = null;
    const restoredRelationship =
      await mayaContext.request.get("/api/relationships");
    expect(restoredRelationship.status()).toBe(200);
    expect((await restoredRelationship.json()).data.lifecycle.status).toBe(
      "linked",
    );
  } finally {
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
