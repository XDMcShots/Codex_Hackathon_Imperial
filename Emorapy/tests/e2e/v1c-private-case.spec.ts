import AxeBuilder from "@axe-core/playwright";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { homeHeading } from "./support/home";

type RelationshipOverview = Readonly<{
  data: Readonly<{
    proposal: Readonly<{
      id: string;
      version: number;
      status: string;
      currentActorDecision: "accept" | "decline" | null;
      relationshipId: string | null;
    }> | null;
    candidate: Readonly<{ id: string }> | null;
  }>;
}>;

type PrivateCase = Readonly<{
  id: string;
  version: number;
  status: string;
  privateTitle: string;
  neutralTopic: string;
  incidentPrompt: string;
}>;

type Envelope<T> = Readonly<{ data: T }>;

async function startSession(page: Page, name: "Maya" | "Daniel") {
  await page.goto("/local/session");
  await page.getByRole("button", { name: `Open ${name}'s account` }).click();
  await expect(page).toHaveURL(/\/home$/);
}

async function overview(context: BrowserContext) {
  const response = await context.request.get("/api/relationships");
  expect(response.status()).toBe(200);
  return (await response.json()) as RelationshipOverview;
}

async function ensureLinked(
  mayaContext: BrowserContext,
  danielContext: BrowserContext,
) {
  let mayaView = await overview(mayaContext);

  if (!mayaView.data.proposal) {
    const candidateId = mayaView.data.candidate?.id;
    if (!candidateId) throw new Error("Expected Daniel as a link candidate.");
    const created = await mayaContext.request.post("/api/relationships", {
      headers: { "Idempotency-Key": "case_browser_link_007" },
      data: {
        inviteeUserId: candidateId,
        neutralLabel: "Private repair partners",
        expiresAt: "2099-08-01T23:59:59.000Z",
      },
    });
    expect(created.status()).toBe(200);
    mayaView = await overview(mayaContext);
  }

  if (mayaView.data.proposal?.relationshipId) return;

  if (!mayaView.data.proposal?.currentActorDecision) {
    const response = await mayaContext.request.post(
      `/api/relationships/${mayaView.data.proposal!.id}/decisions`,
      {
        data: {
          proposalVersion: mayaView.data.proposal!.version,
          expectedVersion: mayaView.data.proposal!.version,
          decision: "accept",
        },
      },
    );
    expect(response.status()).toBe(200);
  }

  const danielView = await overview(danielContext);
  if (
    !danielView.data.proposal?.relationshipId &&
    !danielView.data.proposal?.currentActorDecision
  ) {
    const response = await danielContext.request.post(
      `/api/relationships/${danielView.data.proposal!.id}/decisions`,
      {
        data: {
          proposalVersion: danielView.data.proposal!.version,
          expectedVersion: danielView.data.proposal!.version,
          decision: "accept",
        },
      },
    );
    expect(response.status()).toBe(200);
  }

  expect(
    (await overview(mayaContext)).data.proposal?.relationshipId,
  ).toBeTruthy();
}

test("[EMO-PRI-CASE-007][FR-PRI-003][NFR-PRIV-001] keeps case preparation owner-private across failure, stale, and discard paths", async ({
  baseURL,
  browser,
}) => {
  if (!baseURL) throw new Error("Playwright base URL is required.");

  const mayaContext = await browser.newContext({ baseURL });
  const danielContext = await browser.newContext({ baseURL });
  const mayaPage = await mayaContext.newPage();
  const danielPage = await danielContext.newPage();

  try {
    await Promise.all([
      startSession(mayaPage, "Maya"),
      startSession(danielPage, "Daniel"),
    ]);
    await ensureLinked(mayaContext, danielContext);

    const createdResponse = await mayaContext.request.post("/api/cases", {
      headers: { "Idempotency-Key": "v1c_private_case" },
      data: {
        privateTitle: "Maya private dinner note",
        neutralTopic: "A plan that changed",
        incidentPrompt:
          "MAYA_CASE_CANARY_007: I waited after the time we discussed.",
        desiredOutcome: "Understand the missed plan without assigning intent.",
        readiness: "drafting",
      },
    });
    expect(createdResponse.status()).toBe(200);
    const created = (await createdResponse.json()) as Envelope<PrivateCase>;
    const caseId = created.data.id;
    await mayaPage.goto(`/cases/${caseId}/prepare`);

    const forged = await mayaContext.request.patch(
      `/api/cases/${caseId}/preparation`,
      {
        data: {
          expectedVersion: 1,
          privateTitle: "Forged owner edit",
          ownerUserId: "00000000-0000-4000-8000-000000000001",
        },
      },
    );
    expect(forged.status()).toBe(400);

    const forbidden = await danielContext.request.get(
      `/api/cases/${caseId}/preparation`,
    );
    expect(forbidden.status()).toBe(404);
    const danielCases = await danielContext.request.get("/api/cases");
    expect(danielCases.status()).toBe(200);
    expect(JSON.stringify(await danielCases.json())).not.toContain(
      "MAYA_CASE_CANARY_007",
    );
    await danielPage.goto(`/cases/${caseId}/prepare`);
    await expect(
      danielPage.getByText("MAYA_CASE_CANARY_007", { exact: false }),
    ).toHaveCount(0);

    await mayaPage.getByLabel("Private title").fill("Preserved unsaved edit");
    await mayaPage.route(
      `**/api/cases/${caseId}/preparation`,
      async (route) => {
        if (route.request().method() === "PATCH") {
          await route.abort("connectionfailed");
        } else {
          await route.continue();
        }
      },
    );
    await mayaPage.getByRole("button", { name: "Save private draft" }).click();
    await expect(
      mayaPage.getByText("Your private edits are still here.", {
        exact: false,
      }),
    ).toBeVisible();
    await expect(mayaPage.getByLabel("Private title")).toHaveValue(
      "Preserved unsaved edit",
    );
    await mayaPage.unroute(`**/api/cases/${caseId}/preparation`);

    let abortReadback = true;
    await mayaPage.route(
      `**/api/cases/${caseId}/preparation`,
      async (route) => {
        if (route.request().method() === "GET" && abortReadback) {
          abortReadback = false;
          await route.abort("connectionfailed");
        } else {
          await route.continue();
        }
      },
    );
    await mayaPage.getByRole("button", { name: "Save private draft" }).click();
    await expect(
      mayaPage.getByText("Saved, but this view couldn't refresh.", {
        exact: false,
      }),
    ).toBeVisible();
    await mayaPage.getByRole("button", { name: "Load current draft" }).click();
    await expect(mayaPage.getByText("Latest draft loaded.")).toBeVisible();
    await mayaPage.unroute(`**/api/cases/${caseId}/preparation`);

    const externalUpdate = await mayaContext.request.patch(
      `/api/cases/${caseId}/preparation`,
      {
        data: {
          expectedVersion: 2,
          neutralTopic: "A communication difficulty",
        },
      },
    );
    expect(externalUpdate.status()).toBe(200);
    await mayaPage
      .getByRole("radio", { name: "A shared responsibility" })
      .check();
    await mayaPage.getByRole("button", { name: "Save private draft" }).click();
    await expect(
      mayaPage.getByText("Not saved. This draft changed somewhere else.", {
        exact: false,
      }),
    ).toBeVisible();
    await mayaPage.getByRole("button", { name: "Load current draft" }).click();
    await expect(
      mayaPage.getByRole("radio", { name: "A communication difficulty" }),
    ).toBeChecked();

    await mayaPage.setViewportSize({ width: 360, height: 800 });
    const axe = await new AxeBuilder({ page: mayaPage }).analyze();
    expect(
      axe.violations.filter(
        (violation) =>
          violation.impact === "critical" || violation.impact === "serious",
      ),
    ).toEqual([]);
    expect(
      await mayaPage.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    ).toBe(true);

    const discardTrigger = mayaPage.getByRole("button", {
      name: "Discard this unshared draft",
    });
    await discardTrigger.click();
    await expect(mayaPage.getByText("End this private draft?")).toBeVisible();
    const confirmDiscard = mayaPage.getByRole("button", {
      name: "Confirm discard",
    });
    await expect(confirmDiscard).toBeFocused();
    await mayaPage.getByRole("button", { name: "Keep draft" }).click();
    await expect(mayaPage).toHaveURL(new RegExp(`/cases/${caseId}/prepare$`));
    await expect(discardTrigger).toBeFocused();
    await discardTrigger.click();
    await expect(confirmDiscard).toBeFocused();

    const discardRoute = `**/api/cases/${caseId}/discard`;
    await mayaPage.route(discardRoute, async (route) => {
      await route.fulfill({
        status: 503,
        contentType: "application/json",
        body: JSON.stringify({
          error: { message: "The draft was not discarded." },
        }),
      });
    });
    await confirmDiscard.click();
    await expect(
      mayaPage.getByText("The draft was not discarded.", { exact: true }),
    ).toBeVisible();
    await expect(confirmDiscard).toBeFocused();
    await mayaPage.unroute(discardRoute);

    await confirmDiscard.click();
    await expect(mayaPage).toHaveURL(/\/home#welcome-title$/);
    await expect(homeHeading(mayaPage, "Maya")).toBeFocused();
    await expect(
      mayaPage.locator(`a[href="/cases/${caseId}/prepare"]`),
    ).toHaveCount(0);

    const discarded = await mayaContext.request.get(
      `/api/cases/${caseId}/preparation`,
    );
    expect(discarded.status()).toBe(200);
    const discardedCase = (await discarded.json()) as Envelope<PrivateCase>;
    expect(discardedCase.data).toMatchObject({
      id: caseId,
      status: "discarded",
      version: 4,
    });
  } finally {
    await mayaContext.close();
    await danielContext.close();
  }
});
