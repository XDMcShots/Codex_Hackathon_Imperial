import AxeBuilder from "@axe-core/playwright";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";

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
          headers: { "Idempotency-Key": "v2d_browser_link" },
          data: {
            inviteeUserId: candidateId,
            neutralLabel: "Integrated readiness partners",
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

test("[EMO-READY-007][S06-S08][NFR-PRIV-001][NFR-A11Y-001] reaches and reverses the neutral room-ready handoff across two browser contexts", async ({
  baseURL,
  browser,
}) => {
  if (!baseURL) throw new Error("Playwright base URL is required.");
  const mayaContext = await browser.newContext({ baseURL });
  const danielContext = await browser.newContext({ baseURL });
  const mayaPage = await mayaContext.newPage();
  const danielPage = await danielContext.newPage();
  const mayaCanary = "MAYA_V2D_PRIVATE_CANARY_007";
  const danielCanary = "DANIEL_V2D_PRIVATE_CANARY_007";

  try {
    await Promise.all([
      startSession(mayaPage, "Maya"),
      startSession(danielPage, "Daniel"),
    ]);
    await ensureLinked(mayaContext, danielContext);
    const createdResponse = await mayaContext.request.post("/api/cases", {
      headers: { "Idempotency-Key": "v2d_browser_case_007" },
      data: {
        privateTitle: "Maya private readiness path",
        neutralTopic: "A plan that changed",
        incidentPrompt: mayaCanary,
        desiredOutcome: "Reach only the bounded readiness handoff.",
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
        headers: { "Idempotency-Key": "v2d_browser_send_007" },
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
            headers: { "Idempotency-Key": "v2d_browser_join_007" },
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
            privateTitle: "Daniel private readiness path",
            incidentPrompt: danielCanary,
            desiredOutcome: "Reach only the bounded readiness handoff.",
            readiness: "ready_for_structure",
          },
        })
      ).status(),
    ).toBe(200);
    await prepareApprovedCapsule(
      mayaContext,
      caseId,
      1,
      "v2d_browser_maya_007",
    );
    await prepareApprovedCapsule(
      danielContext,
      caseId,
      2,
      "v2d_browser_daniel_007",
    );

    const forged = await mayaContext.request.post(
      `/api/cases/${caseId}/readiness`,
      {
        headers: { "Idempotency-Key": "v2d_browser_forged_007" },
        data: {
          action: "mark_ready",
          expectedReadinessVersion: 0,
          expectedPreparationVersion: 1,
          ready: true,
          partnerCapsuleId: "00000000-0000-4000-8000-000000000001",
          sharedCapsuleText: danielCanary,
        },
      },
    );
    expect(forged.status()).toBe(400);

    await Promise.all([
      mayaPage.goto(`/cases/${caseId}/prepare`),
      danielPage.goto(`/cases/${caseId}/prepare`),
    ]);
    await expect(
      mayaPage.getByRole("heading", {
        name: "Ready is exact, private, and reversible.",
      }),
    ).toBeVisible();
    await expect(mayaPage.locator("body")).not.toContainText(danielCanary);
    await expect(danielPage.locator("body")).not.toContainText(mayaCanary);

    const mayaMarkReady = mayaPage.getByRole("button", {
      name: "Mark this private path ready",
    });
    await mayaMarkReady.focus();
    await mayaPage.keyboard.press("Enter");
    await expect(
      mayaPage.getByRole("button", { name: "Confirm" }),
    ).toBeFocused();
    await mayaPage.keyboard.press("Enter");
    const mayaReadyNotice = mayaPage.getByText(
      "Your exact current private preparation",
      { exact: false },
    );
    await expect(mayaReadyNotice).toBeVisible();
    await expect(mayaReadyNotice).toBeFocused();
    await expect(
      mayaPage.getByLabel("Readiness states").getByText("Ready", {
        exact: true,
      }),
    ).toHaveCount(1);

    await danielPage.reload();
    await danielPage
      .getByRole("button", { name: "Mark this private path ready" })
      .click();
    await danielContext.setOffline(true);
    await danielPage.getByRole("button", { name: "Confirm" }).click();
    await expect(
      danielPage.getByText("Readiness was not changed.", { exact: false }),
    ).toBeVisible();
    await danielContext.setOffline(false);
    await danielPage.getByRole("button", { name: "Confirm" }).click();
    await expect(
      danielPage.getByText("Room handoff ready", { exact: true }),
    ).toBeVisible();
    await expect(
      danielPage.getByRole("button", { name: "Enter shared room" }),
    ).toBeVisible();
    await expect(danielPage.locator("body")).not.toContainText(mayaCanary);
    await expect(danielPage.locator("a[href*='/room']")).toHaveCount(0);

    await mayaPage.reload();
    await expect(
      mayaPage.getByText("Room handoff ready", { exact: true }),
    ).toBeVisible();
    const readinessResponse = await mayaContext.request.get(
      `/api/cases/${caseId}/readiness`,
    );
    expect(readinessResponse.status()).toBe(200);
    expect(await readinessResponse.text()).not.toMatch(
      /DANIEL_V2D|capsuleId|capsuleCount|readyAt|rejected|model|partnerReadinessVersion|caseVersion/i,
    );

    await mayaPage.setViewportSize({ width: 320, height: 720 });
    await mayaPage.evaluate(() => {
      document.documentElement.style.fontSize = "200%";
    });
    expect(
      await mayaPage.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    ).toBe(true);
    const axe = await new AxeBuilder({ page: mayaPage }).analyze();
    expect(
      axe.violations.filter(
        (violation) =>
          violation.impact === "critical" || violation.impact === "serious",
      ),
    ).toEqual([]);

    const returnToPreparation = danielPage.getByRole("button", {
      name: "Return to private preparation",
    });
    await returnToPreparation.focus();
    await danielPage.keyboard.press("Enter");
    await expect(
      danielPage.getByRole("button", { name: "Confirm" }),
    ).toBeFocused();
    await danielPage.keyboard.press("Tab");
    await expect(
      danielPage.getByRole("button", { name: "Cancel" }),
    ).toBeFocused();
    await danielPage.keyboard.press("Enter");
    await expect(returnToPreparation).toBeFocused();
    await danielPage.keyboard.press("Enter");
    await expect(
      danielPage.getByRole("button", { name: "Confirm" }),
    ).toBeFocused();
    await danielPage.keyboard.press("Enter");
    await expect(
      danielPage.getByText("You returned to private preparation", {
        exact: false,
      }),
    ).toBeVisible();
    await mayaPage.reload();
    await expect(
      mayaPage.getByText("Room handoff ready", { exact: true }),
    ).toHaveCount(0);
    const returnedReadiness = await mayaContext.request.get(
      `/api/cases/${caseId}/readiness`,
    );
    expect(returnedReadiness.status()).toBe(200);
    expect(await returnedReadiness.text()).not.toMatch(
      /reason|delay|readyAt|timestamp|DANIEL_V2D|partnerReadinessVersion|caseVersion/i,
    );
    const deniedActivation = await mayaContext.request.post(
      `/api/cases/${caseId}/room`,
      {
        headers: { "Idempotency-Key": "v8b11_not_ready_activation_007" },
        data: { expectedSelfReadinessVersion: 1 },
      },
    );
    expect(deniedActivation.status()).toBe(409);
    expect(await deniedActivation.text()).not.toMatch(
      /currentVersion|caseVersion|partnerReadinessVersion/i,
    );

    await danielPage
      .getByRole("button", { name: "Mark this private path ready" })
      .click();
    await danielPage.getByRole("button", { name: "Confirm" }).click();
    await expect(
      danielPage.getByText("Room handoff ready", { exact: true }),
    ).toBeVisible();
    await mayaPage.reload();
    await expect(
      mayaPage.getByText("Room handoff ready", { exact: true }),
    ).toBeVisible();
    const renewedReadiness = await mayaContext.request.get(
      `/api/cases/${caseId}/readiness`,
    );
    expect(renewedReadiness.status()).toBe(200);
    expect(await renewedReadiness.text()).not.toMatch(
      /partnerReadinessVersion|caseVersion/i,
    );
    const legacyActivation = await mayaContext.request.post(
      `/api/cases/${caseId}/room`,
      {
        headers: { "Idempotency-Key": "v8b11_legacy_activation_007" },
        data: {
          expectedSelfReadinessVersion: 1,
          expectedCaseVersion: 1,
          expectedPartnerReadinessVersion: 3,
        },
      },
    );
    expect(legacyActivation.status()).toBe(400);
    await mayaPage.getByRole("button", { name: "Enter shared room" }).click();
    await expect(mayaPage).toHaveURL(/\/rooms\/[0-9a-f-]{36}$/);
  } finally {
    await mayaContext.close();
    await danielContext.close();
  }
});
