import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

import { createActiveRoom, startSession } from "./support/active-room";
import { openDetailsPath } from "./support/details-card";

test("[EMO-MOD-PERSPECTIVE-001..014][S10][NFR-PRIV-001][NFR-A11Y-001] runs an inline bilateral exchange without blocking or leaking private work", async ({
  baseURL,
  browser,
}) => {
  test.setTimeout(75_000);
  if (!baseURL) throw new Error("Playwright base URL is required.");
  const identity = `v5a_browser_${Date.now()}`;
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
    await Promise.all([
      openDetailsPath(mayaPage, "Perspective Exchange"),
      openDetailsPath(danielPage, "Perspective Exchange"),
    ]);
    await expect(
      mayaPage.getByRole("heading", { name: "A plan that changed" }),
    ).toBeVisible();
    await expect(
      mayaPage.getByRole("heading", {
        name: "Try a guided perspective exchange",
      }),
    ).toBeVisible();
    await expect(mayaPage.getByLabel("Message the room")).toBeEnabled();

    const roomUrl = mayaPage.url();
    await mayaPage.getByRole("button", { name: "Propose exchange" }).click();
    await expect(
      mayaPage.getByText("Waiting for separate decisions", { exact: true }),
    ).toBeVisible();
    await expect(
      danielPage.getByText("Waiting for separate decisions", { exact: true }),
    ).toBeVisible();
    const exchangeTitleMetrics = await mayaPage
      .getByText("Represent before responding", { exact: true })
      .evaluate((element) => {
        const bounds = element.getBoundingClientRect();
        return { height: bounds.height, width: bounds.width };
      });
    expect(exchangeTitleMetrics.width).toBeGreaterThanOrEqual(140);
    expect(exchangeTitleMetrics.height).toBeLessThanOrEqual(75);
    expect(mayaPage.url()).toBe(roomUrl);

    await mayaPage.getByRole("button", { name: "Accept privately" }).click();
    await expect(
      mayaPage.getByText("Your acceptance is saved privately.", {
        exact: false,
      }),
    ).toBeVisible();
    await expect(
      danielPage.getByRole("button", { name: "Accept privately" }),
    ).toBeVisible();
    await expect(danielPage.locator("body")).not.toContainText(
      "Your acceptance is saved privately.",
    );

    await danielPage.getByRole("button", { name: "Accept privately" }).click();
    await expect(
      mayaPage.getByText("Your private workspace", { exact: true }),
    ).toBeVisible();
    await expect(
      danielPage.getByText("Maya's turn", { exact: true }),
    ).toBeVisible();
    await expect(mayaPage.getByLabel("Message the room")).toBeEnabled();
    await expect(danielPage.getByLabel("Message the room")).toBeEnabled();

    await danielPage
      .getByLabel("Message the room")
      .fill("Ordinary chat still works during the exchange.");
    await danielPage.getByRole("button", { name: "Send message" }).click();
    await expect(
      mayaPage
        .getByLabel("Room messages")
        .getByText("Ordinary chat still works during the exchange."),
    ).toBeVisible();
    await expect(
      mayaPage.getByText("Your private workspace", { exact: true }),
    ).toBeVisible();

    const privateDraft = "MAYA_PRIVATE_V5A_DRAFT_CANARY";
    const draftField = mayaPage.getByLabel("Draft your perspective");
    await draftField.fill(privateDraft);
    await mayaPage.getByRole("button", { name: "Save private draft" }).click();
    await expect(
      mayaPage.getByText("Private draft saved. It was not published", {
        exact: false,
      }),
    ).toBeVisible();
    await expect(danielPage.locator("body")).not.toContainText(privateDraft);

    await mayaPage.reload();
    await openDetailsPath(
      mayaPage,
      "Perspective Exchange",
      "Represent before responding",
    );
    await expect(mayaPage.getByLabel("Draft your perspective")).toHaveValue(
      privateDraft,
    );
    const publicPerspective =
      "I felt overlooked when the plan changed without a note.";
    await mayaPage.getByLabel("Draft your perspective").fill(publicPerspective);
    await mayaPage.getByRole("button", { name: "Submit perspective" }).click();
    await expect(danielPage.getByText(publicPerspective)).toBeVisible();
    await expect(
      danielPage.getByText("Your private workspace", { exact: true }),
    ).toBeVisible();
    await expect(danielPage.locator("body")).not.toContainText(privateDraft);

    const restatement =
      "You felt overlooked because I did not send a note about the change.";
    await danielPage.getByLabel("Draft your restatement").fill(restatement);
    await danielPage
      .getByRole("button", { name: "Submit restatement" })
      .click();
    await expect(mayaPage.getByText(restatement)).toBeVisible();
    await expect(
      mayaPage.getByRole("group", {
        name: "How accurately were you represented?",
      }),
    ).toBeVisible();

    const privateCorrection = "MAYA_PRIVATE_V5A_CORRECTION_CANARY";
    await mayaPage
      .getByLabel("Private correction note")
      .fill(privateCorrection);
    await mayaPage.getByRole("button", { name: "Save private draft" }).click();
    await expect(danielPage.locator("body")).not.toContainText(
      privateCorrection,
    );
    await mayaPage.getByRole("button", { name: "Keep disputed" }).click();
    await expect(
      danielPage.getByText("Dispute preserved", { exact: true }),
    ).toBeVisible();
    await expect(danielPage.locator("body")).not.toContainText(
      privateCorrection,
    );
    await expect(danielPage.getByLabel("Draft your perspective")).toBeVisible();

    const ordinaryDraft = "UNSENT_ORDINARY_CHAT_DRAFT";
    await mayaPage.getByLabel("Message the room").fill(ordinaryDraft);
    const details = mayaPage.locator('details[data-status="active"]');
    const exchangeSummary = details.locator(":scope > summary");
    await exchangeSummary.click();
    await expect(details).not.toHaveAttribute("open", "");
    expect(mayaPage.url()).toBe(roomUrl);
    await expect(mayaPage.getByLabel("Message the room")).toHaveValue(
      ordinaryDraft,
    );
    await exchangeSummary.click();
    await expect(details).toHaveAttribute("open", "");

    await mayaPage.setViewportSize({ width: 320, height: 720 });
    await openDetailsPath(
      mayaPage,
      "Perspective Exchange",
      "Represent before responding",
    );
    const overflow = await mayaPage.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    );
    expect(overflow).toBeLessThanOrEqual(1);
    const accessibility = await new AxeBuilder({ page: mayaPage })
      .include('details[data-status="active"]')
      .analyze();
    expect(accessibility.violations).toEqual([]);
    await expect(mayaPage.getByLabel("Message the room")).toBeEnabled();

    const secondPerspective =
      "I felt rushed before I had enough context about the plan.";
    await danielPage
      .getByLabel("Draft your perspective")
      .fill(secondPerspective);
    await danielPage
      .getByRole("button", { name: "Submit perspective" })
      .click();
    await expect(mayaPage.getByText(secondPerspective)).toBeVisible();
    const secondRestatement =
      "You felt rushed because the context was not clear yet.";
    await mayaPage.getByLabel("Draft your restatement").fill(secondRestatement);
    await mayaPage.getByRole("button", { name: "Submit restatement" }).click();
    await expect(danielPage.getByText(secondRestatement)).toBeVisible();
    await danielPage.getByRole("button", { name: "Mark unknown" }).click();
    await expect(
      mayaPage.getByText("Complete; no agreement is inferred", { exact: true }),
    ).toBeAttached();
    const completedDetails = await openDetailsPath(
      mayaPage,
      "Perspective Exchange",
      "Represent before responding",
    );
    await expect(
      mayaPage.getByText("Complete; no agreement is inferred", { exact: true }),
    ).toBeVisible();
    await expect(mayaPage.getByLabel("Message the room")).toHaveValue(
      ordinaryDraft,
    );

    await expect(completedDetails).toHaveAttribute("data-status", "completed");
    await mayaPage
      .getByRole("button", { name: "Propose a new exchange" })
      .click();
    await mayaPage.getByRole("button", { name: "Accept privately" }).click();
    await danielPage.getByRole("button", { name: "Accept privately" }).click();
    await expect(
      danielPage.getByRole("button", { name: "Leave exchange" }),
    ).toBeVisible();
    await danielPage.getByRole("button", { name: "Leave exchange" }).click();
    const ended = mayaPage.getByText("Ended; ordinary chat remains open", {
      exact: true,
    });
    const reloadTools = mayaPage.getByRole("link", {
      name: "Reload Room tools",
    });
    await expect
      .poll(
        async () =>
          (await reloadTools.isVisible()) || (await ended.count()) > 0,
      )
      .toBe(true);
    const held = await reloadTools.isVisible();
    console.log(`Final Room tools recovery: ${held ? "reload" : "live"}`);
    if (held) await reloadTools.click();
    await openDetailsPath(
      mayaPage,
      "Perspective Exchange",
      "Represent before responding",
    );
    await expect(
      mayaPage.getByText("Ended; ordinary chat remains open", { exact: true }),
    ).toBeVisible();
    await expect(mayaPage.getByLabel("Message the room")).toBeEnabled();
  } finally {
    await mayaContext.close();
    await danielContext.close();
  }
});
