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
      itemType: string;
      confirmationStatus: string;
      eligibleForCapsule: boolean;
    }>[];
    eligibleItemIds: readonly string[];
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
      headers: { "Idempotency-Key": "structure_browser_link_001" },
      data: {
        inviteeUserId: candidateId,
        neutralLabel: "Structured reflection partners",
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

test("[EMO-PRI-STRUCTURE-001..005][FR-PRI-002][NFR-PRIV-001] keeps structured review inline, owner-decided, and recoverable", async ({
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

    const created = await mayaContext.request.post("/api/cases", {
      headers: { "Idempotency-Key": "structure_browser_case_001" },
      data: {
        privateTitle: "Maya structured reflection",
        neutralTopic: "A plan that changed",
        incidentPrompt:
          "MAYA_STRUCTURE_CANARY_001: We agreed on dinner at seven, and the plan did not happen.",
        desiredOutcome: "Separate impact from assumptions about intent.",
        readiness: "ready_for_structure",
      },
    });
    expect(created.status()).toBe(200);
    const createdBody = (await created.json()) as Readonly<{
      data: Readonly<{ id: string }>;
    }>;
    const caseId = createdBody.data.id;

    const forbidden = await danielContext.request.get(
      `/api/cases/${caseId}/structure`,
    );
    expect(forbidden.status()).toBe(404);
    await danielPage.goto(`/cases/${caseId}/prepare`);
    await expect(
      danielPage.getByText("MAYA_STRUCTURE_CANARY_001", { exact: false }),
    ).toHaveCount(0);

    await mayaPage.goto(`/cases/${caseId}/prepare`);
    await mayaPage.getByText("Structured review", { exact: true }).click();
    const structureDisclosure = mayaPage.getByLabel(
      "Structured review AI processing disclosure",
    );
    await expect(structureDisclosure).toHaveAttribute(
      "data-model-provider",
      "fake",
    );
    await expect(structureDisclosure).toContainText(
      "only when you choose the generation action",
    );
    await expect(structureDisclosure).toContainText("not sent to OpenAI");
    await expect(
      mayaPage.getByText("Your wording stays in charge."),
    ).toBeVisible();
    await expect(
      mayaPage.getByText("MAYA_STRUCTURE_CANARY_001", { exact: false }).last(),
    ).toBeVisible();

    await mayaPage.route(
      `**/api/cases/${caseId}/structure/runs`,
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
      .getByRole("button", { name: "Generate suggestions" })
      .click();
    await expect(
      mayaPage.getByText("AI suggestions were withheld.", { exact: false }),
    ).toBeVisible();
    await expect(
      mayaPage.getByText("MAYA_STRUCTURE_CANARY_001", { exact: false }).last(),
    ).toBeVisible();
    await mayaPage.unroute(`**/api/cases/${caseId}/structure/runs`);

    await mayaPage.getByRole("button", { name: "Retry suggestions" }).click();
    const itemList = mayaPage.getByLabel("Structured reflection items");
    await expect(itemList.locator("article")).toHaveCount(6);
    for (const label of [
      "Observation",
      "Interpretation",
      "Feeling",
      "Need",
      "Goal",
      "Unknown",
    ]) {
      await expect(itemList.getByText(label, { exact: true })).toBeVisible();
    }

    const observation = itemList.locator("article").filter({
      has: mayaPage.getByText("Observation", { exact: true }),
    });
    await observation.getByRole("button", { name: "Confirm" }).click();
    await expect(
      observation.getByText("confirmed", { exact: true }),
    ).toBeVisible();

    const interpretation = itemList.locator("article").filter({
      has: mayaPage.getByText("Interpretation", { exact: true }),
    });
    await interpretation
      .getByRole("button", { name: "Edit or relabel" })
      .click();
    await interpretation.getByLabel("Label").selectOption("unknown");
    await interpretation
      .getByLabel("Your wording")
      .fill("The reason for the changed plan remains unknown.");
    await interpretation.getByLabel("Certainty").selectOption("unknown");
    await interpretation
      .getByRole("button", { name: "Save correction" })
      .click();
    await expect(
      itemList.getByText("The reason for the changed plan remains unknown."),
    ).toBeVisible();

    const goal = itemList.locator("article").filter({
      has: mayaPage.getByText("Goal", { exact: true }),
    });
    await goal.getByRole("button", { name: "Reject" }).click();
    await expect(
      goal.getByText("excluded from later capsule compilation", {
        exact: false,
      }),
    ).toBeVisible();

    await mayaPage
      .getByRole("button", { name: "Add your own wording" })
      .click();
    await mayaPage.getByLabel("Label").last().selectOption("feeling");
    await mayaPage
      .getByLabel("Your wording")
      .last()
      .fill("I felt disappointed.");
    await mayaPage.getByLabel("Certainty").last().selectOption("direct");
    await mayaPage.getByRole("button", { name: "Add private item" }).click();
    await expect(
      mayaPage.getByText("2 confirmed", { exact: true }),
    ).toBeVisible();

    const structureResponse = await mayaContext.request.get(
      `/api/cases/${caseId}/structure`,
    );
    expect(structureResponse.status()).toBe(200);
    const structure = (await structureResponse.json()) as StructureReview;
    expect(structure.data.eligibleItemIds).toHaveLength(2);
    expect(
      structure.data.items.find((item) => item.itemType === "goal"),
    ).toMatchObject({
      confirmationStatus: "rejected",
      eligibleForCapsule: false,
    });

    await mayaPage
      .getByLabel("What happened from your view?")
      .fill("The source account changed after private item review.");
    await mayaPage.getByRole("button", { name: "Save private draft" }).click();
    await expect(
      mayaPage.getByText("Earlier items remain in private history", {
        exact: false,
      }),
    ).toBeVisible();
    await expect(
      mayaPage.getByText("Nothing confirmed yet", { exact: true }),
    ).toBeVisible();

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
