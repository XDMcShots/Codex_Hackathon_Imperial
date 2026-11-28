import { test } from "./support/isolated-fictional-app";
import AxeBuilder from "@axe-core/playwright";
import { expect, type BrowserContext, type Page } from "@playwright/test";

type RelationshipOverviewResponse = Readonly<{
  data: Readonly<{
    proposal: Readonly<{
      id: string;
      version: number;
      status: string;
      relationshipId: string | null;
    }> | null;
    candidate: Readonly<{ id: string }> | null;
    lifecycle: Readonly<{
      id: string;
      version: number;
      status: "linked" | "paused" | "unlinked";
      resumeProposal: Readonly<{
        id: string;
        version: number;
      }> | null;
    }> | null;
  }>;
}>;

type ProposalResponse = Readonly<{
  data: Readonly<{
    id: string;
    version: number;
    status: string;
    relationshipId: string | null;
  }>;
}>;

async function startSession(page: Page, name: "Maya" | "Daniel") {
  await page.goto("/local/session");
  await page.getByRole("button", { name: `Open ${name}'s account` }).click();
  await expect(page).toHaveURL(/\/home$/);
}

async function relationshipOverview(context: BrowserContext) {
  const response = await context.request.get("/api/relationships");
  expect(response.status()).toBe(200);
  return (await response.json()) as RelationshipOverviewResponse;
}

test("[EMO-REL-LINK-007][FR-REL-002][FR-REL-004][NFR-PRIV-001] links only after two browser principals confirm the exact proposal", async ({
  isolatedFixture: { origin: baseURL },
  browser,
}) => {
  const mayaContext = await browser.newContext({ baseURL });
  const danielContext = await browser.newContext({ baseURL });
  const mayaPage = await mayaContext.newPage();
  const danielPage = await danielContext.newPage();

  try {
    await Promise.all([
      startSession(mayaPage, "Maya"),
      startSession(danielPage, "Daniel"),
    ]);

    const initialOverview = await relationshipOverview(mayaContext);
    expect(initialOverview.data.proposal).toBeNull();
    expect(initialOverview.data.candidate?.id).toBeTruthy();

    const forgedAuthority = await mayaContext.request.post(
      "/api/relationships",
      {
        headers: { "Idempotency-Key": "forged_authority_001" },
        data: {
          inviteeUserId: initialOverview.data.candidate?.id,
          initiatorUserId: initialOverview.data.candidate?.id,
          neutralLabel: "Working through things together",
          expiresAt: "2099-08-01T23:59:59.000Z",
        },
      },
    );
    expect(forgedAuthority.status()).toBe(400);

    await mayaPage.goto("/relationship");
    await expect(
      mayaPage.getByRole("heading", { name: "Invite Daniel to connect." }),
    ).toBeVisible();

    let createAttempts = 0;
    mayaPage.on("request", (request) => {
      if (
        request.method() === "POST" &&
        new URL(request.url()).pathname === "/api/relationships"
      ) {
        createAttempts += 1;
      }
    });
    await mayaContext.setOffline(true);
    await mayaPage.getByRole("button", { name: "Create proposal" }).click();
    await expect(
      mayaPage.getByText(
        "Your changes may already have been saved. The save is unconfirmed.",
        { exact: false },
      ),
    ).toBeVisible();
    await expect(
      mayaPage.getByText("Unsaved changes may be lost when you reload.", {
        exact: false,
      }),
    ).toBeVisible();
    await expect(
      mayaPage.getByRole("button", { name: "Create proposal" }),
    ).toBeDisabled();
    expect(createAttempts).toBe(1);
    await mayaContext.setOffline(false);
    await expect(
      mayaPage.getByRole("button", { name: "Create proposal" }),
    ).toBeDisabled();
    await mayaPage.getByRole("link", { name: "Reload relationship" }).click();
    await expect(
      mayaPage.getByRole("heading", { name: "Invite Daniel to connect." }),
    ).toBeVisible();
    expect(createAttempts).toBe(1);
    await expect(
      mayaPage.getByRole("button", { name: "Create proposal" }),
    ).toBeEnabled();
    await mayaPage.getByRole("button", { name: "Create proposal" }).click();
    await expect.poll(() => createAttempts).toBe(2);
    // UX-009R (X3-12): the created notice is announced; the card states it.
    await expect(
      mayaPage.getByText("You both need to confirm it."),
    ).toBeAttached();

    await mayaPage.getByRole("button", { name: "Confirm request" }).click();
    await expect(
      mayaPage.getByText(
        "Your confirmation is recorded. Nothing is shared until the other person confirms.",
      ),
    ).toBeVisible();

    const oneSidedOverview = await relationshipOverview(mayaContext);
    expect(oneSidedOverview.data.proposal?.status).toBe("accepted_by_one");
    expect(oneSidedOverview.data.proposal?.relationshipId).toBeNull();

    const proposalId = oneSidedOverview.data.proposal?.id;
    if (!proposalId) {
      throw new Error("Maya's proposal was not returned.");
    }

    const directRead = await danielContext.request.get(
      `/api/relationships/${proposalId}`,
    );
    expect(directRead.status()).toBe(200);
    const directProposal = (await directRead.json()) as ProposalResponse;
    expect(directProposal.data.relationshipId).toBeNull();

    await danielPage.goto("/relationship");
    await expect(
      danielPage.getByRole("heading", { name: "Maya wants to connect." }),
    ).toBeVisible();
    await danielPage.getByRole("button", { name: "Confirm request" }).click();
    await expect(
      danielPage.getByRole("heading", {
        name: "You and Maya are linked.",
      }),
    ).toBeVisible();

    const linkedOverview = await relationshipOverview(danielContext);
    expect(linkedOverview.data.proposal).toMatchObject({
      status: "confirmed",
      relationshipId: linkedOverview.data.lifecycle?.id,
    });
    expect(linkedOverview.data.lifecycle).toMatchObject({
      status: "linked",
      version: 1,
    });

    await mayaPage.reload();
    await expect(
      mayaPage.getByRole("heading", {
        name: "You and Daniel are linked.",
      }),
    ).toBeVisible();

    await mayaPage.getByText("Connection", { exact: true }).click();
    await mayaPage
      .getByRole("button", { name: "Pause shared activity" })
      .click();
    await expect(
      mayaPage.getByRole("heading", {
        name: "Shared activity with Daniel is paused.",
      }),
    ).toBeVisible();

    await danielPage.reload();
    await expect(
      danielPage.getByRole("heading", {
        name: "Shared activity with Maya is paused.",
      }),
    ).toBeVisible();
    await danielPage.getByText("Connection", { exact: true }).click();
    await danielPage.getByRole("button", { name: "Propose resuming" }).click();
    await danielPage
      .getByRole("button", { name: "Accept", exact: true })
      .click();
    await expect(danielPage.getByText("1 of 2 accepted")).toBeVisible();

    await mayaPage.reload();
    await mayaPage.getByText("Connection", { exact: true }).click();
    await mayaPage.getByRole("button", { name: "Accept", exact: true }).click();
    await expect(
      mayaPage.getByRole("heading", {
        name: "You and Daniel are linked.",
      }),
    ).toBeVisible();

    await mayaPage.setViewportSize({ width: 320, height: 720 });
    const horizontalLayout = await mayaPage.evaluate(() => ({
      contentWidth: document.documentElement.scrollWidth,
      viewportWidth: window.innerWidth,
    }));
    expect(
      horizontalLayout.contentWidth,
      `Horizontal overflow at 320px: ${JSON.stringify(horizontalLayout)}`,
    ).toBeLessThanOrEqual(horizontalLayout.viewportWidth);
    const accessibility = await new AxeBuilder({ page: mayaPage })
      .include("main")
      .analyze();
    expect(accessibility.violations).toEqual([]);
  } finally {
    await mayaContext.close();
    await danielContext.close();
  }
});
