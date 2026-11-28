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
  await resolveAgreementStage(mayaContext, caseId, identity);
  return caseId;
}

test("[EMO-ARTIFACT-E2-006,009,010,014][NFR-PRIV-001] preserves a Room draft through the exact two-principal Repair Plan route", async ({
  baseURL,
  browser,
}) => {
  test.setTimeout(90_000);
  if (!baseURL) throw new Error("Playwright base URL is required.");
  const identity = `v6a_match_${Date.now()}`;
  const mayaContext = await browser.newContext({ baseURL });
  const danielContext = await browser.newContext({ baseURL });
  const mayaPage = await mayaContext.newPage();
  const danielPage = await danielContext.newPage();
  let releaseReturnAsset: (() => void) | undefined;
  let releaseReturnFreshness: (() => void) | undefined;

  try {
    await Promise.all([
      startSession(mayaPage, "Maya"),
      startSession(danielPage, "Daniel"),
    ]);
    const caseId = await openActivityPath(mayaContext, danielContext, identity);
    await Promise.all([
      mayaPage.goto(`/cases/${caseId}/room`),
      danielPage.goto(`/cases/${caseId}/room`),
    ]);
    const ordinaryDraft = "UNSENT_E2_ORDINARY_CHAT_DRAFT";
    await mayaPage.getByLabel("Message the room").fill(ordinaryDraft);
    const roomUrl = mayaPage.url();
    const mayaCard = await openDetailsPath(mayaPage, "Repair Plan");
    await mayaCard.getByRole("link", { name: "Open Repair Plan" }).click();
    await expect(
      mayaPage.getByRole("heading", { name: "Repair Plan", exact: true }),
    ).toBeFocused();
    await mayaPage
      .getByRole("button", { name: "Review options privately" })
      .click();
    await expect(
      mayaPage.getByRole("heading", { name: "Cook a simple meal together" }),
    ).toBeVisible();
    await danielPage.goto(`/cases/${caseId}/repair-plan`);
    await expect(
      danielPage.getByRole("heading", { name: "Cook a simple meal together" }),
    ).toBeVisible();
    const mayaMeal = mayaPage
      .locator("article")
      .filter({
        has: mayaPage.getByRole("heading", {
          name: "Cook a simple meal together",
        }),
      })
      .last();
    const danielMeal = danielPage
      .locator("article")
      .filter({
        has: danielPage.getByRole("heading", {
          name: "Cook a simple meal together",
        }),
      })
      .last();
    await mayaMeal.getByRole("button", { name: "Select privately" }).click();
    await expect(mayaMeal).toContainText("Selected privately");
    await expect(danielMeal).toContainText("Select privately");
    await expect(danielPage.locator("body")).not.toContainText(
      "Your current response is saved privately",
    );

    await danielMeal.getByRole("button", { name: "Select privately" }).click();
    await expect(
      danielPage.getByText("Exact mutual selection", { exact: true }),
    ).toBeVisible();
    await mayaPage.reload();
    await expect(
      mayaPage.getByText("Exact mutual selection", { exact: true }),
    ).toBeVisible();
    await expect(
      danielPage.getByText("Exact mutual selection", { exact: true }),
    ).toBeVisible();
    await mayaPage
      .getByRole("button", { name: "Confirm this exact option" })
      .click();
    await expect(
      mayaPage.getByText("Your exact confirmation is saved privately.", {
        exact: false,
      }),
    ).toBeVisible();
    await expect(
      danielPage.getByRole("button", { name: "Confirm this exact option" }),
    ).toBeVisible();
    await expect(danielPage.locator("body")).not.toContainText(
      "Your exact confirmation is saved privately.",
    );

    await danielPage
      .getByRole("button", { name: "Confirm this exact option" })
      .click();
    await expect(
      danielPage.getByText(/Shared plan · v1 · candidate v1/),
    ).toBeVisible();
    await mayaPage.reload();
    await expect(
      mayaPage.getByText(/Shared plan · v1 · candidate v1/),
    ).toBeVisible();

    await mayaPage.setViewportSize({ width: 320, height: 720 });
    const overflow = await mayaPage.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    );
    expect(overflow).toBeLessThanOrEqual(1);

    // Independently hold native navigation and the authenticated visibility gate.
    const returnFreshnessReady = new Promise<void>((resolve) => {
      releaseReturnFreshness = resolve;
    });
    await mayaPage.route("**/api/me", async (route) => {
      if (route.request().headers()["x-emorapy-page-freshness"] === "1") {
        await returnFreshnessReady;
      }
      await route.continue();
    });
    const returnAssetReady = new Promise<void>((resolve) => {
      releaseReturnAsset = resolve;
    });
    await mayaPage.route("**/__test__/room-return-load.svg", async (route) => {
      await returnAssetReady;
      await route.fulfill({
        contentType: "image/svg+xml",
        body: '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>',
      });
    });
    await mayaPage.addInitScript(() => {
      if (window.location.hash !== "#room-composer") return;
      document.addEventListener("DOMContentLoaded", () => {
        const image = document.createElement("img");
        image.src = "/__test__/room-return-load.svg";
        image.hidden = true;
        document.body.append(image);
      });
    });
    const returningToRoom = mayaPage
      .getByRole("link", { name: "Return to conversation" })
      .first()
      .click();
    await expect(mayaPage).toHaveURL(`${roomUrl}#room-composer`);
    await expect(mayaPage.getByLabel("Message the room")).toHaveValue(
      ordinaryDraft,
    );
    await mayaPage.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
    releaseReturnAsset?.();
    await returningToRoom;
    await mayaPage.waitForLoadState("load");
    await expect(mayaPage.locator("html")).toHaveAttribute(
      "data-authenticated-page-stale",
      "true",
    );
    await expect(mayaPage.getByLabel("Message the room")).toBeHidden();
    await expect(mayaPage.getByLabel("Message the room")).not.toBeFocused();
    releaseReturnFreshness?.();
    await expect(mayaPage.getByLabel("Message the room")).toBeFocused();
    // The same fragment also works without either artificial hold.
    await mayaPage.reload();
    await expect(mayaPage.getByLabel("Message the room")).toHaveValue(
      ordinaryDraft,
    );
    await expect(mayaPage.getByLabel("Message the room")).toBeFocused();
    await expect(
      mayaPage.getByText("Repair Plan selected", { exact: true }),
    ).toBeVisible();

    await danielPage
      .getByRole("button", { name: "Cancel without a reason" })
      .click();
    await expect(
      danielPage.getByText(/Cancelled record · v2 · candidate v1/),
    ).toBeVisible();
    await mayaPage.goto(`/cases/${caseId}/repair-plan`);
    await expect(
      mayaPage.getByText(/Cancelled record · v2 · candidate v1/),
    ).toBeVisible();
    await expect(mayaPage.locator("body")).not.toContainText(
      "Daniel cancelled",
    );

    for (const page of [mayaPage, danielPage]) {
      await page.goto("/plans?view=history");
      await expect(
        page.getByRole("heading", { level: 2, name: "History" }),
      ).toBeVisible();
      const historyRow = page.getByRole("listitem").filter({
        has: page.locator(`a[href="/cases/${caseId}/repair-plan"]`),
      });
      await expect(historyRow).toHaveCount(1);
      await expect(
        historyRow.getByRole("heading", {
          level: 3,
          name: "Cook a simple meal together",
        }),
      ).toBeVisible();
      await expect(historyRow).toContainText("Cancelled");
      await expect(
        historyRow.getByRole("link", { name: "Review record" }),
      ).toHaveAttribute("href", `/cases/${caseId}/repair-plan`);
      await expect(page.locator("body")).not.toContainText("Daniel cancelled");
    }

    expect(
      await mayaPage.evaluate(
        () =>
          Object.keys(window.sessionStorage).filter((key) =>
            key.startsWith("emorapy:room-draft:v1:"),
          ).length,
      ),
    ).toBe(1);
    await mayaPage.goto("/local/session");
    await mayaPage
      .getByRole("button", { name: "Switch to Daniel's account" })
      .click();
    await expect(mayaPage).toHaveURL(/\/home$/);
    expect(
      await mayaPage.evaluate(
        () =>
          Object.keys(window.sessionStorage).filter((key) =>
            key.startsWith("emorapy:room-draft:v1:"),
          ).length,
      ),
    ).toBe(0);
  } finally {
    releaseReturnAsset?.();
    releaseReturnFreshness?.();
    await mayaContext.close();
    await danielContext.close();
  }
});

test("[EMO-ARTIFACT-E2-006,007,010][NFR-PRIV-001] keeps a dedicated-route mismatch neutral and actor-free", async ({
  baseURL,
  browser,
}) => {
  test.setTimeout(90_000);
  if (!baseURL) throw new Error("Playwright base URL is required.");
  const identity = `v6a_mismatch_${Date.now()}`;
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
    await Promise.all([
      mayaPage.goto(`/cases/${caseId}/room`),
      danielPage.goto(`/cases/${caseId}/room`),
    ]);
    const mayaCard = await openDetailsPath(mayaPage, "Repair Plan");
    await mayaCard.getByRole("link", { name: "Open Repair Plan" }).click();
    await mayaPage
      .getByRole("button", { name: "Review options privately" })
      .click();
    await expect(
      mayaPage.getByRole("heading", { name: "Cook a simple meal together" }),
    ).toBeVisible();
    await danielPage.goto(`/cases/${caseId}/repair-plan`);
    await mayaPage
      .locator("article")
      .filter({ hasText: "Cook a simple meal together" })
      .last()
      .getByRole("button", { name: "Select privately" })
      .click();
    await danielPage
      .locator("article")
      .filter({ hasText: "Take a short parallel walk" })
      .last()
      .getByRole("button", { name: "Select privately" })
      .click();
    await expect(
      danielPage.getByText("No-plan continuation", { exact: true }),
    ).toBeVisible();
    await mayaPage.reload();
    for (const page of [mayaPage, danielPage]) {
      await expect(
        page.getByText("No-plan continuation", { exact: true }),
      ).toBeVisible();
      await expect(
        page.getByText(
          "No joint activity was selected. You can continue without an activity.",
          { exact: true },
        ),
      ).toBeVisible();
      await expect(page.locator("body")).not.toContainText("selected Cook");
      await expect(page.locator("body")).not.toContainText("selected walk");
    }
  } finally {
    await mayaContext.close();
    await danielContext.close();
  }
});

test("[EMO-ARTIFACT-E2-006,007,010][FR-MOD-007][NFR-PRIV-001] keeps a role-swapped no-option response private while human chat continues", async ({
  baseURL,
  browser,
}) => {
  test.setTimeout(90_000);
  if (!baseURL) throw new Error("Playwright base URL is required.");
  const identity = `v6a_no_option_${Date.now()}`;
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
    await Promise.all([
      mayaPage.goto(`/cases/${caseId}/room`),
      danielPage.goto(`/cases/${caseId}/room`),
    ]);
    const mayaCard = await openDetailsPath(mayaPage, "Repair Plan");
    await mayaCard.getByRole("link", { name: "Open Repair Plan" }).click();
    await mayaPage
      .getByRole("button", { name: "Review options privately" })
      .click();
    // Starting the shared catalog once makes it available to both actors.
    // Wait for the saved state before opening the second actor's view.
    await expect(
      mayaPage.getByRole("heading", { name: "Cook a simple meal together" }),
    ).toBeVisible();
    await danielPage.goto(`/cases/${caseId}/repair-plan`);
    await expect(
      danielPage.getByRole("heading", { name: "Cook a simple meal together" }),
    ).toBeVisible();

    for (const oldAction of [
      "Maybe",
      "Request alternatives",
      "None of these",
      "Continue without an activity",
    ]) {
      await expect(
        danielPage.getByRole("button", { name: oldAction, exact: true }),
      ).toHaveCount(0);
    }
    await danielPage
      .getByRole("button", {
        name: "No option for me — keep chatting",
        exact: true,
      })
      .click();
    await expect(
      danielPage.getByRole("button", {
        name: "No option saved privately",
        exact: true,
      }),
    ).toBeVisible();
    await mayaPage.reload();
    await expect(mayaPage.locator("body")).not.toContainText(
      "No option saved privately",
    );
    await expect(mayaPage.locator("body")).not.toContainText(
      "Your current response is saved privately.",
    );

    await danielPage
      .getByRole("link", { name: "Return to conversation" })
      .first()
      .click();
    const chatMessage = "Human chat remains open after my private response.";
    await danielPage.getByLabel("Message the room").fill(chatMessage);
    await danielPage.getByRole("button", { name: "Send message" }).click();
    await expect(
      danielPage.getByLabel("Room messages").getByText(chatMessage),
    ).toBeVisible();
    await mayaPage.goto(`/cases/${caseId}/room`);
    await expect(
      mayaPage.getByLabel("Room messages").getByText(chatMessage),
    ).toBeVisible();

    await mayaPage.goto(`/cases/${caseId}/repair-plan`);
    await mayaPage
      .locator("article")
      .filter({ hasText: "Cook a simple meal together" })
      .last()
      .getByRole("button", { name: "Select privately" })
      .click();
    await expect(
      mayaPage.getByText("No-plan continuation", { exact: true }),
    ).toBeVisible();
    await danielPage.goto(`/cases/${caseId}/repair-plan`);
    for (const page of [mayaPage, danielPage]) {
      await expect(
        page.getByText("No-plan continuation", { exact: true }),
      ).toBeVisible();
      await expect(page.locator("body")).not.toContainText(
        "No option saved privately",
      );
      await expect(page.locator("body")).not.toContainText("Daniel declined");
    }
  } finally {
    await mayaContext.close();
    await danielContext.close();
  }
});
