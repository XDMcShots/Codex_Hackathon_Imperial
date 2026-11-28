import AxeBuilder from "@axe-core/playwright";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";

type RelationshipOverview = Readonly<{
  data: Readonly<{
    proposal: Readonly<{
      id: string;
      version: number;
      currentActorDecision: "accept" | "decline" | null;
      relationshipId: string | null;
    }> | null;
    candidate: Readonly<{ id: string }> | null;
  }>;
}>;

type StructureReview = Readonly<{
  data: Readonly<{
    items: readonly Readonly<{
      id: string;
      version: number;
      itemType: string;
    }>[];
  }>;
}>;

type CapsuleReview = Readonly<{
  data: Readonly<{
    capsules: readonly Readonly<{
      version: number;
      decisionState: string;
      eligibleForFutureCaseUse: boolean;
    }>[];
    latestRun: Readonly<{ status: string; failureKind: string | null }> | null;
  }>;
}>;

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
    if (!candidateId) throw new Error("Expected a fictional link candidate.");
    const created = await mayaContext.request.post("/api/relationships", {
      headers: { "Idempotency-Key": "capsule_browser_link_001" },
      data: {
        inviteeUserId: candidateId,
        neutralLabel: "Context Capsule partners",
        expiresAt: "2099-08-01T23:59:59.000Z",
      },
    });
    expect(created.status()).toBe(200);
    mayaView = await overview(mayaContext);
  }
  if (mayaView.data.proposal?.relationshipId) return;

  if (!mayaView.data.proposal?.currentActorDecision) {
    const decision = await mayaContext.request.post(
      `/api/relationships/${mayaView.data.proposal!.id}/decisions`,
      {
        data: {
          proposalVersion: mayaView.data.proposal!.version,
          expectedVersion: mayaView.data.proposal!.version,
          decision: "accept",
        },
      },
    );
    expect(decision.status()).toBe(200);
  }
  const danielView = await overview(danielContext);
  if (
    !danielView.data.proposal?.relationshipId &&
    !danielView.data.proposal?.currentActorDecision
  ) {
    const decision = await danielContext.request.post(
      `/api/relationships/${danielView.data.proposal!.id}/decisions`,
      {
        data: {
          proposalVersion: danielView.data.proposal!.version,
          expectedVersion: danielView.data.proposal!.version,
          decision: "accept",
        },
      },
    );
    expect(decision.status()).toBe(200);
  }
}

test("[EMO-CON-CAPSULE-001..006][FR-CON-007][NFR-PRIV-001] keeps capsule drafting inline, exact, reversible, and owner-private", async ({
  baseURL,
  browser,
}) => {
  if (!baseURL) throw new Error("Playwright base URL is required.");
  const mayaContext = await browser.newContext({ baseURL });
  const danielContext = await browser.newContext({ baseURL });
  const mayaPage = await mayaContext.newPage();
  const danielPage = await danielContext.newPage();

  try {
    await startSession(mayaPage, "Maya");
    await startSession(danielPage, "Daniel");
    await ensureLinked(mayaContext, danielContext);

    const created = await mayaContext.request.post("/api/cases", {
      headers: { "Idempotency-Key": "capsule_browser_case_001" },
      data: {
        privateTitle: "Maya capsule preparation",
        neutralTopic: "A plan that changed",
        incidentPrompt:
          "MAYA_CAPSULE_SOURCE_CANARY_001: We agreed on dinner at seven, and the plan did not happen.",
        desiredOutcome: "Choose the minimum wording for a repair conversation.",
        readiness: "ready_for_structure",
      },
    });
    expect(created.status()).toBe(200);
    const caseId = ((await created.json()) as { data: { id: string } }).data.id;

    const generatedStructure = await mayaContext.request.post(
      `/api/cases/${caseId}/structure/runs`,
      {
        headers: { "Idempotency-Key": "capsule_browser_structure_001" },
        data: { expectedCaseVersion: 1 },
      },
    );
    expect(generatedStructure.status()).toBe(200);
    const structure = (await generatedStructure.json()) as StructureReview;
    const observation = structure.data.items.find(
      (item) => item.itemType === "observation",
    );
    if (!observation) throw new Error("Expected an observation proposal.");
    const confirmed = await mayaContext.request.patch(
      `/api/cases/${caseId}/structure/items/${observation.id}`,
      {
        headers: { "Idempotency-Key": "capsule_browser_confirm_001" },
        data: { expectedVersion: observation.version, action: "confirm" },
      },
    );
    expect(confirmed.status()).toBe(200);

    const forbidden = await danielContext.request.get(
      `/api/cases/${caseId}/capsules`,
    );
    expect(forbidden.status()).toBe(404);
    await danielPage.goto(`/cases/${caseId}/prepare`);
    await expect(
      danielPage.getByText("MAYA_CAPSULE_SOURCE_CANARY_001", { exact: false }),
    ).toHaveCount(0);

    await mayaPage.goto(`/cases/${caseId}/prepare`);
    await mayaPage.getByText("Context Capsule", { exact: true }).click();
    const capsuleDisclosure = mayaPage.getByLabel(
      "Context Capsule AI processing disclosure",
    );
    await expect(capsuleDisclosure).toHaveAttribute(
      "data-model-provider",
      "fake",
    );
    await expect(capsuleDisclosure).toContainText(
      "only when you choose the generation action",
    );
    await expect(capsuleDisclosure).toContainText("not sent to OpenAI");
    await expect(
      mayaPage.getByRole("heading", {
        name: "Approval belongs to an exact version.",
      }),
    ).toBeVisible();
    await expect(
      mayaPage.getByText("No source is selected by default."),
    ).toBeVisible();
    await expect(
      mayaPage.getByText("It cannot make information unknown", {
        exact: false,
      }),
    ).toBeVisible();

    const sourceChoice = mayaPage.getByText(
      "The expected dinner did not happen at the agreed time.",
      { exact: true },
    );
    const checkbox = sourceChoice.locator("xpath=ancestor::label/input");
    await expect(checkbox).not.toBeChecked();
    await expect(
      mayaPage.getByRole("button", { name: "Ask AI to draft from 0 selected" }),
    ).toBeDisabled();
    await checkbox.check();

    await mayaPage.route(
      `**/api/cases/${caseId}/capsules/runs`,
      async (route) => {
        await route.continue({
          headers: {
            ...route.request().headers(),
            "X-Emorapy-Fake-Outcome": "invalid_schema",
          },
        });
      },
    );
    await mayaPage
      .getByRole("button", { name: "Ask AI to draft from 1 selected" })
      .click();
    await expect(
      mayaPage.getByText("AI wording was withheld.", { exact: false }),
    ).toBeVisible();
    const failedReview = (await (
      await mayaContext.request.get(`/api/cases/${caseId}/capsules`)
    ).json()) as CapsuleReview;
    expect(failedReview.data).toMatchObject({
      capsules: [],
      latestRun: {
        status: "withheld",
        failureKind: "invalid_output_schema",
      },
    });
    await mayaPage.unroute(`**/api/cases/${caseId}/capsules/runs`);

    await checkbox.check();
    await mayaPage
      .getByRole("button", { name: "Ask AI to draft from 1 selected" })
      .click();
    const capsuleList = mayaPage.getByLabel("Context Capsules");
    await expect(capsuleList.locator("article")).toHaveCount(1);
    await expect(
      mayaPage.getByText("0 source-approved", { exact: true }),
    ).toBeVisible();
    await capsuleList
      .getByRole("button", { name: "Approve this exact version" })
      .click();
    await expect(
      mayaPage.getByText("1 source-approved", { exact: true }),
    ).toBeVisible();
    await expect(
      mayaPage.getByText("still not visible to your partner", { exact: false }),
    ).toBeVisible();

    const stillForbidden = await danielContext.request.get(
      `/api/cases/${caseId}/capsules`,
    );
    expect(stillForbidden.status()).toBe(404);

    await capsuleList
      .getByRole("button", { name: "Edit wording or label" })
      .click();
    await capsuleList
      .getByLabel("Exact wording")
      .fill("I felt disappointed when our agreed dinner did not happen.");
    await capsuleList.getByLabel("Claim label").selectOption("feeling");
    await capsuleList
      .getByRole("button", { name: "Save as new version" })
      .click();
    await expect(
      capsuleList.getByText("Version 2", { exact: true }),
    ).toBeVisible();
    await expect(
      capsuleList.getByText("proposed for share", { exact: true }),
    ).toBeVisible();
    await capsuleList
      .getByRole("button", { name: "Approve this exact version" })
      .click();
    await capsuleList
      .getByRole("button", { name: "Withdraw approval" })
      .click();
    await expect(
      capsuleList.getByText("Withdraw future eligibility?", { exact: false }),
    ).toBeVisible();
    await capsuleList.getByRole("button", { name: "Keep approval" }).click();
    await capsuleList
      .getByRole("button", { name: "Withdraw approval" })
      .click();
    await capsuleList
      .getByRole("button", { name: "Confirm withdrawal" })
      .click();
    await expect(
      mayaPage.getByText("0 source-approved", { exact: true }),
    ).toBeVisible();

    await checkbox.check();
    await mayaPage.getByRole("button", { name: "Write without AI" }).click();
    await mayaPage.getByLabel("Claim label").last().selectOption("observation");
    await mayaPage
      .getByLabel("Exact wording")
      .last()
      .fill("Our agreed dinner did not happen at the planned time.");
    await mayaPage
      .getByRole("button", { name: "Save unapproved capsule" })
      .click();
    await expect(capsuleList.locator("article")).toHaveCount(2);
    await expect(capsuleList.getByText("You", { exact: true })).toHaveCount(2);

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
  } finally {
    await mayaContext.close();
    await danielContext.close();
  }
});
