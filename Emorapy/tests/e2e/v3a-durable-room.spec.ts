import AxeBuilder from "@axe-core/playwright";
import { expect, type BrowserContext, type Page } from "@playwright/test";
import { test } from "./support/isolated-fictional-app";

import { openDetailsPath } from "./support/details-card";

type Envelope<T> = Readonly<{ data: T }>;

async function startSession(page: Page, name: "Maya" | "Daniel") {
  await page.goto("/local/session");
  await page.getByRole("button", { name: `Open ${name}'s account` }).click();
  await expect(page).toHaveURL(/\/home$/);
}

async function relationshipOverview(context: BrowserContext) {
  const response = await context.request.get("/api/relationships");
  expect(response.status()).toBe(200);
  return (await response.json()) as Envelope<{
    proposal: {
      id: string;
      version: number;
      currentActorDecision: "accept" | "decline" | null;
      relationshipId: string | null;
    } | null;
    candidate: { id: string } | null;
  }>;
}

async function ensureLinked(
  mayaContext: BrowserContext,
  danielContext: BrowserContext,
) {
  let maya = await relationshipOverview(mayaContext);
  if (!maya.data.proposal) {
    const candidateId = maya.data.candidate?.id;
    if (!candidateId) throw new Error("Expected a relationship candidate.");
    expect(
      (
        await mayaContext.request.post("/api/relationships", {
          headers: { "Idempotency-Key": "v3a_browser_link" },
          data: {
            inviteeUserId: candidateId,
            neutralLabel: "Durable room partners",
            expiresAt: "2099-08-01T23:59:59.000Z",
          },
        })
      ).status(),
    ).toBe(200);
    maya = await relationshipOverview(mayaContext);
  }
  if (!maya.data.proposal?.currentActorDecision) {
    expect(
      (
        await mayaContext.request.post(
          `/api/relationships/${maya.data.proposal!.id}/decisions`,
          {
            data: {
              proposalVersion: maya.data.proposal!.version,
              expectedVersion: maya.data.proposal!.version,
              decision: "accept",
            },
          },
        )
      ).status(),
    ).toBe(200);
  }
  const daniel = await relationshipOverview(danielContext);
  if (
    !daniel.data.proposal?.relationshipId &&
    !daniel.data.proposal?.currentActorDecision
  ) {
    expect(
      (
        await danielContext.request.post(
          `/api/relationships/${daniel.data.proposal!.id}/decisions`,
          {
            data: {
              proposalVersion: daniel.data.proposal!.version,
              expectedVersion: daniel.data.proposal!.version,
              decision: "accept",
            },
          },
        )
      ).status(),
    ).toBe(200);
  }
}

async function openTrustLedger(page: Page) {
  const support = page.getByRole("complementary", { name: "Room support" });
  await openDetailsPath(page, "Context & AI settings", "Emorapy in this Room");
  return support.getByRole("region", { name: "What Emorapy can do here" });
}

async function prepareApprovedCapsule(
  context: BrowserContext,
  caseId: string,
  preparationVersion: number,
  identity: string,
) {
  const generated = await context.request.post(
    `/api/cases/${caseId}/structure/runs`,
    {
      headers: { "Idempotency-Key": `${identity}_structure` },
      data: { expectedCaseVersion: preparationVersion },
    },
  );
  expect(generated.status()).toBe(200);
  const review = (await generated.json()) as Envelope<{
    items: readonly { id: string; version: number; itemType: string }[];
  }>;
  const observation = review.data.items.find(
    (item) => item.itemType === "observation",
  );
  if (!observation) throw new Error("Expected an observation.");
  expect(
    (
      await context.request.patch(
        `/api/cases/${caseId}/structure/items/${observation.id}`,
        {
          headers: { "Idempotency-Key": `${identity}_confirm` },
          data: { expectedVersion: observation.version, action: "confirm" },
        },
      )
    ).status(),
  ).toBe(200);
  const drafted = await context.request.post(
    `/api/cases/${caseId}/capsules/runs`,
    {
      headers: { "Idempotency-Key": `${identity}_capsule` },
      data: {
        expectedCaseVersion: preparationVersion,
        sourceItemIds: [observation.id],
      },
    },
  );
  expect(drafted.status()).toBe(200);
  const capsules = (await drafted.json()) as Envelope<{
    capsules: readonly { id: string; version: number }[];
  }>;
  const capsule = capsules.data.capsules[0];
  if (!capsule) throw new Error("Expected a capsule.");
  expect(
    (
      await context.request.post(
        `/api/cases/${caseId}/capsules/${capsule.id}/decisions`,
        {
          headers: { "Idempotency-Key": `${identity}_approve` },
          data: { expectedVersion: capsule.version, action: "approve" },
        },
      )
    ).status(),
  ).toBe(200);
}

test("[EMO-ROOM-CHAT-001][003][004][005][EMO-ROOM-LEDGER-001..005][EMO-ROOM-CHARTER-001..005][EMO-CORE-001..005][S08][S09][NFR-PRIV-001][NFR-A11Y-001] activates, persists, reconnects, and governs one bounded human room", async ({
  baseURL,
  browser,
}) => {
  test.setTimeout(90_000);
  if (!baseURL) throw new Error("Playwright base URL is required.");
  const mayaContext = await browser.newContext({ baseURL });
  const danielContext = await browser.newContext({ baseURL });
  const mayaPage = await mayaContext.newPage();
  const danielPage = await danielContext.newPage();
  const mayaCanary = "MAYA_V3A_PRIVATE_CANARY";
  const danielCanary = "DANIEL_V3A_PRIVATE_CANARY";

  try {
    await Promise.all([
      startSession(mayaPage, "Maya"),
      startSession(danielPage, "Daniel"),
    ]);
    await ensureLinked(mayaContext, danielContext);
    const createdResponse = await mayaContext.request.post("/api/cases", {
      headers: { "Idempotency-Key": "v3a_browser_case" },
      data: {
        privateTitle: "Maya private room path",
        neutralTopic: "A plan that changed",
        incidentPrompt: mayaCanary,
        desiredOutcome: "Open a bounded human room.",
        readiness: "ready_for_structure",
      },
    });
    expect(createdResponse.status()).toBe(200);
    const created = (await createdResponse.json()) as Envelope<{
      id: string;
      version: number;
    }>;
    const caseId = created.data.id;
    const sentResponse = await mayaContext.request.post(
      `/api/cases/${caseId}/invitations`,
      {
        headers: { "Idempotency-Key": "v3a_browser_send" },
        data: {
          expectedCaseVersion: created.data.version,
          expiresAt: new Date(
            Date.now() + 6 * 24 * 60 * 60 * 1_000,
          ).toISOString(),
        },
      },
    );
    expect(sentResponse.status()).toBe(200);
    const sent = (await sentResponse.json()) as Envelope<{
      id: string;
      version: number;
    }>;
    expect(
      (
        await danielContext.request.post(
          `/api/invitations/${sent.data.id}/decisions`,
          {
            headers: { "Idempotency-Key": "v3a_browser_join" },
            data: { invitationVersion: sent.data.version, decision: "join" },
          },
        )
      ).status(),
    ).toBe(200);
    expect(
      (
        await danielContext.request.patch(`/api/cases/${caseId}/preparation`, {
          data: {
            expectedVersion: 1,
            privateTitle: "Daniel private room path",
            incidentPrompt: danielCanary,
            desiredOutcome: "Open a bounded human room.",
            readiness: "ready_for_structure",
          },
        })
      ).status(),
    ).toBe(200);
    await prepareApprovedCapsule(mayaContext, caseId, 1, "v3a_browser_maya");
    await prepareApprovedCapsule(
      danielContext,
      caseId,
      2,
      "v3a_browser_daniel",
    );
    expect(
      (
        await mayaContext.request.post(`/api/cases/${caseId}/readiness`, {
          headers: { "Idempotency-Key": "v3a_ready_maya" },
          data: {
            action: "mark_ready",
            expectedReadinessVersion: 0,
            expectedPreparationVersion: 1,
          },
        })
      ).status(),
    ).toBe(200);
    expect(
      (
        await danielContext.request.post(`/api/cases/${caseId}/readiness`, {
          headers: { "Idempotency-Key": "v3a_ready_daniel" },
          data: {
            action: "mark_ready",
            expectedReadinessVersion: 0,
            expectedPreparationVersion: 2,
          },
        })
      ).status(),
    ).toBe(200);

    expect(
      (await danielContext.request.get(`/api/cases/${caseId}/room`)).status(),
    ).toBe(404);
    expect(
      (
        await danielContext.request.get(
          `/api/cases/${caseId}/room?authorUserId=00000000-0000-4000-8000-000000000001`,
        )
      ).status(),
    ).toBe(400);
    await mayaPage.goto(`/cases/${caseId}/prepare`);
    await mayaPage.getByRole("button", { name: "Enter shared room" }).click();
    await expect(mayaPage).toHaveURL(/\/rooms\/[0-9a-f-]{36}$/);
    await expect(
      mayaPage.getByRole("heading", { name: "A plan that changed" }),
    ).toBeVisible();
    await expect(mayaPage.locator('[data-state="live"]')).toHaveCount(1);
    const desktopLedger = await openTrustLedger(mayaPage);
    await expect(desktopLedger).toBeVisible();
    await expect(
      desktopLedger
        .getByText("Current setting")
        .locator("..")
        .getByText("Just the two of you", { exact: true }),
    ).toBeVisible();
    await expect(
      desktopLedger.getByText("Room setting", { exact: true }),
    ).toBeVisible();
    await expect(
      desktopLedger.getByText("What Emorapy can see", { exact: true }),
    ).toBeVisible();
    await expect(
      desktopLedger.getByText("What stays private", { exact: true }),
    ).toBeVisible();
    await expect(
      desktopLedger.getByText("What a shared summary uses", { exact: true }),
    ).toBeVisible();
    await expect(
      desktopLedger.getByText("What you've shared", { exact: true }),
    ).toBeVisible();
    await desktopLedger
      .getByText("What Emorapy can see", { exact: true })
      .click();
    await expect(
      desktopLedger.getByText("No shared summary has been prepared.", {
        exact: true,
      }),
    ).toBeVisible();
    await expect(
      desktopLedger.getByText(
        "Each message shows who wrote it; Emorapy's earlier replies are context only",
        { exact: true },
      ),
    ).toBeVisible();
    await expect(desktopLedger).not.toContainText(/item count|message count/i);
    await expect(mayaPage.locator("body")).not.toContainText(danielCanary);
    await expect(mayaPage.locator("body")).not.toContainText(mayaCanary);

    await mayaPage
      .getByLabel("Message the room")
      .fill("I want to understand your view.");
    await mayaPage.getByRole("button", { name: "Send message" }).click();
    await expect(
      mayaPage
        .getByLabel("Room messages")
        .getByText("I want to understand your view.", { exact: true })
        .first(),
    ).toBeVisible();
    await danielPage.goto(`/cases/${caseId}/room`);
    await expect(danielPage.locator('[data-state="live"]')).toHaveCount(1);
    const mayaMessage = danielPage
      .locator("article")
      .filter({ hasText: "I want to understand your view." });
    await expect(mayaMessage).toBeVisible();
    await expect(mayaMessage).toContainText("Maya");
    await danielPage
      .getByLabel("Message the room")
      .fill("I can explain what I experienced.");
    await danielContext.setOffline(true);
    await expect(
      danielPage.getByText("Offline - draft preserved", { exact: true }),
    ).toBeVisible();
    await danielPage.getByRole("button", { name: "Send message" }).click();
    await expect(danielPage.getByLabel("Message the room")).toHaveValue(
      "I can explain what I experienced.",
    );
    await expect(
      danielPage.getByText("Delivery could not be confirmed.", { exact: true }),
    ).toBeVisible();
    await danielContext.setOffline(false);
    await danielPage
      .getByRole("button", { name: "Check message status" })
      .click();
    await danielPage
      .getByRole("button", { name: "Send original message again" })
      .click();
    await expect(
      danielPage
        .getByLabel("Room messages")
        .getByText("I can explain what I experienced."),
    ).toBeVisible();
    await expect(danielPage.getByLabel("Message the room")).toHaveValue("");
    await expect(danielPage.locator('[data-state="live"]')).toHaveCount(1);

    const danielMessage = danielPage
      .locator("article")
      .filter({ hasText: "I can explain what I experienced." });
    const otherBox = await mayaMessage.boundingBox();
    const ownBox = await danielMessage.boundingBox();
    expect(otherBox).not.toBeNull();
    expect(ownBox).not.toBeNull();
    expect(ownBox!.x).toBeGreaterThan(otherBox!.x);

    await expect(
      mayaPage
        .getByLabel("Room messages")
        .getByText("I can explain what I experienced.", { exact: true })
        .first(),
    ).toBeVisible();
    await expect(
      mayaPage
        .getByLabel("Room messages")
        .getByText("I can explain what I experienced."),
    ).toHaveCount(1);

    // The offline connection change holds tool authority until a fresh page.
    // Both messages have been saved and read back above; no unsent draft remains.
    await danielPage.reload();
    await expect(danielPage.getByLabel("Message the room")).toHaveValue("");
    const danielDesktopLedger = await openTrustLedger(danielPage);
    await danielPage
      .getByLabel("Message the room")
      .fill("This draft survives shared authority changes.");
    await desktopLedger.getByLabel("Setting").selectOption("mention");
    await expect(
      desktopLedger.getByText(
        "This gives Emorapy more to do. Your proposal counts as your approval; it starts only when the other person approves too.",
      ),
    ).toBeVisible();
    await desktopLedger
      .getByRole("button", { name: "Propose this change" })
      .click();
    await expect(
      danielDesktopLedger.getByText("Proposed change: Emorapy on request"),
    ).toBeVisible();
    await expect(danielPage.getByLabel("Message the room")).toHaveValue(
      "This draft survives shared authority changes.",
    );
    await danielDesktopLedger
      .getByRole("button", { name: "Approve this change" })
      .click();
    await expect(
      desktopLedger
        .getByText("Current setting")
        .locator("..")
        .getByText("Emorapy on request", { exact: true }),
    ).toBeVisible();
    await expect(
      danielDesktopLedger
        .getByText("Current setting")
        .locator("..")
        .getByText("Emorapy on request", { exact: true }),
    ).toBeVisible();
    await expect(danielPage.getByLabel("Message the room")).toHaveValue(
      "This draft survives shared authority changes.",
    );
    await expect(
      mayaPage
        .getByLabel("Room messages")
        .locator('[data-author-type="shared-facilitator"]'),
    ).toHaveCount(0);

    await danielDesktopLedger
      .getByText("What a shared summary uses", { exact: true })
      .click();
    await danielDesktopLedger
      .getByRole("button", { name: "Prepare a shared summary" })
      .click();
    const mayaFrame = mayaPage.getByRole("region", {
      name: "What is currently represented",
    });
    const danielFrame = danielPage.getByRole("region", {
      name: "What is currently represented",
    });
    const mayaTimeline = mayaPage.getByLabel("Room messages");
    const mayaSupport = mayaPage.getByRole("complementary", {
      name: "Room support",
    });
    await expect(
      mayaTimeline.getByRole("region", {
        name: "What is currently represented",
      }),
    ).toHaveCount(0);
    const openSharedFrame = mayaTimeline.getByRole("button", {
      name: "Open shared summary",
    });
    await expect(openSharedFrame).toBeVisible();
    await expect(openSharedFrame).toHaveAttribute(
      "aria-controls",
      "shared-frame-support",
    );
    await expect(mayaSupport).toContainText("Shared summary");
    await openSharedFrame.click();
    await expect(
      mayaSupport.locator("#shared-frame-support > summary"),
    ).toBeFocused();
    await openDetailsPath(danielPage, "Shared summary");
    await expect(mayaFrame).toBeVisible();
    await expect(danielFrame).toBeVisible();
    await expect(mayaFrame.getByText("Shared facts")).toBeVisible();
    await expect(
      mayaFrame.getByText("None in this summary.", { exact: true }),
    ).toHaveCount(2);
    await expect(mayaFrame.getByText("Attributed perspectives")).toBeVisible();
    await expect(
      mayaFrame.getByText("Current shared sources do not establish intent", {
        exact: true,
      }),
    ).toBeVisible();
    await expect(
      mayaFrame.getByText(
        "Does this preserve what each person chose to share?",
        { exact: true },
      ),
    ).toBeVisible();
    await expect(danielPage.getByLabel("Message the room")).toHaveValue(
      "This draft survives shared authority changes.",
    );
    await expect(mayaPage.getByLabel("Message the room")).toBeVisible();
    await expect(
      mayaPage
        .getByLabel("Room messages")
        .locator('[data-author-type="shared-facilitator"]'),
    ).toHaveCount(0);
    await danielFrame
      .getByText("See where each point came from", { exact: true })
      .click();
    await expect(danielFrame.getByText("Maya", { exact: true })).toBeVisible();
    await expect(
      danielFrame.getByText("Daniel", { exact: true }),
    ).toBeVisible();
    await expect(danielFrame).toContainText(
      "no source is promoted to shared fact",
    );
    await openTrustLedger(danielPage);
    await expect(danielDesktopLedger).toContainText("Prepared");
    await openDetailsPath(danielPage, "Shared summary");

    await expect(mayaPage.getByLabel("Message the room")).toHaveAttribute(
      "placeholder",
      "Write as yourself...",
    );
    const directMentionText =
      "@Emorapy, help us separate the observation from assumed intent.";
    await mayaPage.getByLabel("Message the room").fill(directMentionText);
    await expect(
      mayaPage.getByRole("button", { name: "Send message" }),
    ).toBeDisabled();
    await mayaPage.getByRole("button", { name: "@ Emorapy" }).click();
    await expect(
      mayaPage.getByRole("button", { name: "Emorapy selected" }),
    ).toHaveAttribute("aria-pressed", "true");
    await expect(
      mayaPage.getByRole("button", { name: "Send message" }),
    ).toBeEnabled();
    await mayaPage.getByRole("button", { name: "Send message" }).click();
    await expect(
      mayaPage
        .getByLabel("Room messages")
        .getByText(directMentionText, { exact: true })
        .first(),
    ).toBeVisible();
    const mayaFacilitatorMessage = mayaPage.locator(
      'article[data-author-type="shared-facilitator"]',
    );
    const danielFacilitatorMessage = danielPage.locator(
      'article[data-author-type="shared-facilitator"]',
    );
    await expect(mayaFacilitatorMessage).toHaveCount(1);
    await expect(danielFacilitatorMessage).toHaveCount(1);
    await expect(mayaFacilitatorMessage).toContainText("Emorapy");
    // UX-009O (RM-16): the reply names who asked.
    await expect(mayaFacilitatorMessage).toContainText(
      "Answering Maya's @Emorapy request",
    );
    await expect(mayaFacilitatorMessage).toContainText(
      "What would each of you like confirmed next?",
    );
    const roomUrlBeforeInterventionPanels = mayaPage.url();
    await mayaFacilitatorMessage.getByText("Why I stepped in").click();
    await expect(mayaFacilitatorMessage).toContainText(
      "A participant asked Emorapy to respond by writing @Emorapy.",
    );
    await mayaFacilitatorMessage
      .getByText("Sources used (1)", { exact: true })
      .click();
    await expect(mayaFacilitatorMessage).toContainText(
      "Direct mention by Maya",
    );
    await expect(mayaFacilitatorMessage).toContainText("Room message");
    await expect(mayaFacilitatorMessage).not.toContainText(
      "Recent message by Daniel",
    );
    await expect(mayaFacilitatorMessage).not.toContainText(
      "I can explain what I experienced.",
    );
    await expect(mayaFacilitatorMessage).not.toContainText(
      "I want to understand your view.",
    );
    // UX-009O (RM-12): what Emorapy could see is shown without a row.
    await expect(
      mayaFacilitatorMessage.getByText(
        "Emorapy could see only this request and the Room's recent messages",
        { exact: false },
      ),
    ).toBeVisible();
    expect(mayaPage.url()).toBe(roomUrlBeforeInterventionPanels);
    await expect(danielPage.getByLabel("Message the room")).toHaveValue(
      "This draft survives shared authority changes.",
    );
    const directMentionArticle = mayaPage
      .getByText(directMentionText, { exact: true })
      .first()
      .locator("../..");
    const mentionBox = await directMentionArticle.boundingBox();
    const facilitatorBox = await mayaFacilitatorMessage.boundingBox();
    expect(mentionBox).not.toBeNull();
    expect(facilitatorBox).not.toBeNull();
    expect(mentionBox!.x).toBeGreaterThan(facilitatorBox!.x);
    await expect(mayaPage.locator("body")).not.toContainText(danielCanary);
    await expect(mayaPage.locator("body")).not.toContainText(mayaCanary);

    await mayaFrame
      .getByText("See where each point came from", { exact: true })
      .click();
    const mayaOwnedSource = mayaFrame
      .locator("article")
      .filter({ hasText: "Maya" });
    const mayaOtherSource = mayaFrame
      .locator("article")
      .filter({ hasText: "Daniel" });
    const danielOwnedSource = danielFrame
      .locator("article")
      .filter({ hasText: "Daniel" });
    const danielOtherSource = danielFrame
      .locator("article")
      .filter({ hasText: "Maya" });
    await expect(
      mayaOwnedSource.getByRole("button", { name: "Correct my source" }),
    ).toBeVisible();
    await expect(
      mayaOtherSource.getByRole("button", { name: "Correct my source" }),
    ).toHaveCount(0);
    await expect(
      danielOwnedSource.getByRole("button", { name: "Correct my source" }),
    ).toBeVisible();
    await expect(
      danielOtherSource.getByRole("button", { name: "Correct my source" }),
    ).toHaveCount(0);
    await mayaOwnedSource
      .getByRole("button", { name: "Correct my source" })
      .click();
    const correctedSourceText =
      "I experienced the changed plan as abrupt, not intentionally dismissive.";
    await mayaOwnedSource
      .getByLabel("Exact corrected wording")
      .fill(correctedSourceText);
    await mayaOwnedSource
      .getByLabel("Source label")
      .selectOption("perspective");
    await expect(mayaOwnedSource).toContainText(
      "Saving explicitly approves this exact replacement for the same current-case repair effect.",
    );
    const [correctionResponse] = await Promise.all([
      mayaPage.waitForResponse(
        (response) =>
          response.request().method() === "POST" &&
          response.url().includes(`/api/cases/${caseId}/shared-claims/`) &&
          response.url().endsWith("/corrections"),
      ),
      mayaOwnedSource
        .getByRole("button", { name: "Save exact correction" })
        .click(),
    ]);
    expect(correctionResponse.status()).toBe(200);
    await expect(mayaFrame).toHaveCount(0);
    await expect(danielFrame).toHaveCount(0);
    await expect(mayaFacilitatorMessage).toHaveCount(1);
    await expect(danielFacilitatorMessage).toHaveCount(1);
    await expect(
      mayaPage
        .getByLabel("Room messages")
        .getByText(directMentionText, { exact: true })
        .first(),
    ).toBeVisible();
    await expect(
      mayaPage.getByRole("region", { name: "Latest shared source change" }),
    ).toContainText("Maya corrected a source.");
    await expect(
      mayaPage.getByRole("button", {
        name: "Withdraw corrected source from future use",
      }),
    ).toBeVisible();
    await expect(
      danielPage.getByRole("button", {
        name: "Withdraw corrected source from future use",
      }),
    ).toHaveCount(0);
    await expect(danielPage.locator("body")).toContainText(
      "Content another person already saw cannot be made unknown.",
    );
    await expect(danielPage.getByLabel("Message the room")).toHaveValue(
      "This draft survives shared authority changes.",
    );
    await Promise.all([mayaPage.reload(), danielPage.reload()]);
    await expect(danielPage.getByLabel("Message the room")).toHaveValue(
      "This draft survives shared authority changes.",
    );
    await openTrustLedger(danielPage);
    await danielDesktopLedger
      .getByText("What a shared summary uses", { exact: true })
      .click();
    await expect(
      danielDesktopLedger.getByRole("button", {
        name: "Prepare a fresh shared summary",
      }),
    ).toBeVisible();
    await danielDesktopLedger
      .getByRole("button", { name: "Prepare a fresh shared summary" })
      .click();
    await openDetailsPath(mayaPage, "Shared summary");
    await openDetailsPath(danielPage, "Shared summary");
    await expect(mayaFrame).toBeVisible();
    await expect(danielFrame).toBeVisible();
    await mayaFrame
      .getByText("See where each point came from", { exact: true })
      .click();
    await expect(
      mayaFrame
        .locator("article")
        .filter({ hasText: "Maya" })
        .getByText(correctedSourceText, { exact: true }),
    ).toBeVisible();
    // UX-009P (X2-04): a corrected source says so instead of version numbers.
    await expect(
      mayaFrame
        .locator("article")
        .filter({ hasText: correctedSourceText })
        .getByText("Attributed perspective · Corrected"),
    ).toBeVisible();
    await expect(danielPage.getByLabel("Message the room")).toHaveValue(
      "This draft survives shared authority changes.",
    );

    await openTrustLedger(mayaPage);
    await openTrustLedger(danielPage);
    await desktopLedger.getByLabel("Setting").selectOption("guide");
    await desktopLedger
      .getByLabel(
        "Let either of you ask Emorapy to clarify one selected message",
      )
      .check();
    await desktopLedger
      .getByRole("button", { name: "Propose this change" })
      .click();
    await expect(
      danielDesktopLedger.getByText("Proposed change: Emorapy can help guide"),
    ).toBeVisible();
    await danielDesktopLedger
      .getByRole("button", { name: "Approve this change" })
      .click();
    await expect(
      desktopLedger
        .getByText("Current setting")
        .locator("..")
        .getByText("Emorapy can help guide", { exact: true }),
    ).toBeVisible();
    await expect(
      danielDesktopLedger.getByText(
        "Let a participant request help separating observation from interpretation for one selected visible message.",
      ),
    ).toBeVisible();
    await expect(danielDesktopLedger).toContainText(
      "Ordinary messages are never checked.",
    );

    const selectedGuideMessage =
      "I read that silence as meaning you did not want to talk, but I may be wrong.";
    await mayaPage.getByLabel("Message the room").fill(selectedGuideMessage);
    await mayaPage.getByRole("button", { name: "Send message" }).click();
    await expect(
      danielPage
        .getByLabel("Room messages")
        .getByText(selectedGuideMessage, { exact: true }),
    ).toBeVisible();
    const guideMessages = mayaPage.locator(
      'article[data-author-type="shared-facilitator"]',
    );
    await expect(guideMessages).toHaveCount(1);
    const selectedMessageArticle = mayaPage
      .getByLabel("Room messages")
      .locator("article")
      .filter({ hasText: selectedGuideMessage });
    await expect(
      selectedMessageArticle.getByRole("button", {
        name: "Clarify with Emorapy",
      }),
    ).toBeVisible();
    await selectedMessageArticle
      .getByRole("button", { name: "Clarify with Emorapy" })
      .click();
    await expect(mayaPage.getByLabel("Message the room")).toHaveValue(
      "@Emorapy, help us clarify this selected message.",
    );
    await expect(
      mayaPage.getByText(`Replying to Maya: ${selectedGuideMessage}`, {
        exact: false,
      }),
    ).toBeVisible();
    await expect(guideMessages).toHaveCount(1);
    await mayaPage.getByRole("button", { name: "Send message" }).click();
    await expect(
      mayaPage
        .getByLabel("Room messages")
        .getByText("@Emorapy, help us clarify this selected message.", {
          exact: true,
        }),
    ).toBeVisible();
    await expect(guideMessages).toHaveCount(2);
    const mayaGuideMessage = guideMessages.last();
    const danielGuideMessage = danielPage
      .locator('article[data-author-type="shared-facilitator"]')
      .last();
    await expect(mayaGuideMessage).toContainText(
      "Clarifying a message for Maya",
    );
    await expect(danielGuideMessage).toContainText(
      "Clarifying a message for Maya",
    );
    await expect(mayaGuideMessage).toContainText(
      "What was observed directly, and what meaning is still uncertain?",
    );
    await mayaGuideMessage.getByText("Why I stepped in").click();
    await expect(mayaGuideMessage).toContainText(
      "Room setting: Emorapy can help guide.",
    );
    await mayaGuideMessage.getByText(/Sources used \(2\)/).click();
    await expect(
      mayaGuideMessage.getByText("Room message", { exact: true }),
    ).toHaveCount(1);
    await expect(mayaGuideMessage).toContainText(selectedGuideMessage);
    await expect(danielPage.getByLabel("Message the room")).toHaveValue(
      "This draft survives shared authority changes.",
    );
    expect(mayaPage.url()).toBe(roomUrlBeforeInterventionPanels);

    const mayaExchangeOptIn = "I would like a structured perspective exchange.";
    const danielExchangeOptIn = "I want a structured perspective exchange.";
    await mayaPage.getByLabel("Message the room").fill(mayaExchangeOptIn);
    await mayaPage.getByRole("button", { name: "Send message" }).click();
    await expect(
      danielPage
        .getByLabel("Room messages")
        .getByText(mayaExchangeOptIn, { exact: true }),
    ).toBeVisible();
    await danielPage.getByLabel("Message the room").fill(danielExchangeOptIn);
    await danielPage.getByRole("button", { name: "Send message" }).click();
    await expect(
      mayaPage
        .getByLabel("Room messages")
        .getByText(danielExchangeOptIn, { exact: true }),
    ).toBeVisible();
    await expect(guideMessages).toHaveCount(2);
    await Promise.all([
      openDetailsPath(mayaPage, "Perspective Exchange"),
      openDetailsPath(danielPage, "Perspective Exchange"),
    ]);
    await expect(
      mayaPage.getByRole("heading", {
        name: "Try a guided perspective exchange",
      }),
    ).toBeVisible();
    await expect(
      mayaPage.getByRole("button", { name: "Propose exchange" }),
    ).toBeVisible();
    await expect(
      mayaPage.getByText("Optional structured exchange"),
    ).toHaveCount(0);
    expect(mayaPage.url()).toBe(roomUrlBeforeInterventionPanels);
    await danielPage
      .getByLabel("Message the room")
      .fill("This draft survives shared authority changes.");

    await openTrustLedger(mayaPage);
    await openTrustLedger(danielPage);
    await desktopLedger.getByLabel("Setting").selectOption("listen");
    await desktopLedger
      .getByRole("button", { name: "Propose this change" })
      .click();
    await expect(
      danielDesktopLedger
        .getByText("Current setting")
        .locator("..")
        .getByText("Just the two of you", { exact: true }),
    ).toBeVisible();
    await expect(danielPage.getByLabel("Message the room")).toHaveValue(
      "This draft survives shared authority changes.",
    );

    await danielPage
      .getByRole("button", { name: "Close Room tools", exact: true })
      .click();
    await danielPage.setViewportSize({ width: 320, height: 720 });
    await danielPage
      .getByLabel("Message the room")
      .fill("This draft remains private while I inspect the ledger.");
    const roomUrlBeforeLedger = danielPage.url();
    const mobileLedger = await openTrustLedger(danielPage);
    await expect(mobileLedger).toBeVisible();
    await expect(
      danielPage.getByRole("heading", { name: "What Emorapy can do here" }),
    ).toHaveCount(1);
    await expect(
      mobileLedger.getByText("What stays private", { exact: true }),
    ).toBeVisible();
    expect(danielPage.url()).toBe(roomUrlBeforeLedger);
    await danielPage.evaluate(() => {
      document.documentElement.style.fontSize = "200%";
    });
    const drawerOverflow = await danielPage.evaluate(() =>
      [...document.querySelectorAll<HTMLElement>("body *")]
        .filter((element) => {
          const box = element.getBoundingClientRect();
          return box.right > window.innerWidth + 1 || box.left < -1;
        })
        .map((element) => ({
          tag: element.tagName,
          className: element.className,
          text: element.textContent?.trim().slice(0, 80),
          box: element.getBoundingClientRect().toJSON(),
        })),
    );
    expect(drawerOverflow).toEqual([]);
    const drawerAxe = await new AxeBuilder({ page: danielPage }).analyze();
    expect(
      drawerAxe.violations.filter(
        (violation) =>
          violation.impact === "critical" || violation.impact === "serious",
      ),
    ).toEqual([]);

    await mayaPage
      .getByLabel("Message the room")
      .fill("The ledger can stay open while our chat continues.");
    await mayaPage.getByRole("button", { name: "Send message" }).click();
    await expect(
      danielPage
        .getByLabel("Room messages")
        .getByText("The ledger can stay open while our chat continues."),
    ).toBeVisible();
    await expect(mobileLedger).toBeVisible();
    await expect(danielPage.getByLabel("Message the room")).toHaveValue(
      "This draft remains private while I inspect the ledger.",
    );
    const mobileLedgerSummary = danielPage
      .getByRole("complementary", { name: "Room support" })
      .getByText("Emorapy in this Room", { exact: true });
    await mobileLedgerSummary.click();
    await expect(mobileLedger).toBeHidden();
    await expect(mobileLedgerSummary).toBeFocused();
    await expect(danielPage.getByLabel("Message the room")).toHaveValue(
      "This draft remains private while I inspect the ledger.",
    );

    await mayaPage.reload();
    await expect(
      mayaPage
        .getByLabel("Room messages")
        .getByText("I want to understand your view.", { exact: true })
        .first(),
    ).toBeVisible();
    await expect(
      mayaPage
        .getByLabel("Room messages")
        .getByText("I can explain what I experienced.", { exact: true })
        .first(),
    ).toBeVisible();

    await mayaPage.setViewportSize({ width: 320, height: 720 });
    await mayaPage.evaluate(() => {
      document.documentElement.style.fontSize = "200%";
    });
    const overflow = await mayaPage.evaluate(() =>
      [...document.querySelectorAll<HTMLElement>("body *")]
        .filter((element) => {
          const box = element.getBoundingClientRect();
          return box.right > window.innerWidth + 1 || box.left < -1;
        })
        .map((element) => ({
          tag: element.tagName,
          className: element.className,
          text: element.textContent?.trim().slice(0, 80),
          box: element.getBoundingClientRect().toJSON(),
        })),
    );
    expect(overflow).toEqual([]);
    const axe = await new AxeBuilder({ page: mayaPage }).analyze();
    expect(
      axe.violations.filter(
        (violation) =>
          violation.impact === "critical" || violation.impact === "serious",
      ),
    ).toEqual([]);

    expect((await danielContext.request.delete("/api/session")).status()).toBe(
      200,
    );
    await expect(
      danielPage.getByRole("heading", {
        name: "Reload this room to continue.",
      }),
    ).toBeVisible();
    await expect(danielPage.getByLabel("Room messages")).toBeHidden();
    await expect(danielPage.getByLabel("Message the room")).toBeHidden();
    await expect(danielPage.locator("body")).not.toContainText(danielCanary);
    await expect(danielPage.locator("body")).not.toContainText(mayaCanary);
  } finally {
    await mayaContext.close();
    await danielContext.close();
  }
});
