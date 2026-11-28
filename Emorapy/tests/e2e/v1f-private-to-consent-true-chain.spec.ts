import AxeBuilder from "@axe-core/playwright";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { signOut } from "./support/account-menu";
import { homeHeading } from "./support/home";

type CapsuleReview = Readonly<{
  data: Readonly<{
    eligibleCapsuleIds: readonly string[];
    capsules: readonly Readonly<{
      version: number;
      exactText: string;
      decisionState: string;
      eligibleForFutureCaseUse: boolean;
    }>[];
  }>;
}>;

type OwnerChain = Readonly<{
  caseId: string;
  canary: string;
  capsuleText: string;
}>;

async function startSession(page: Page, name: "Maya" | "Daniel") {
  await page.goto("/local/session");
  await page.getByRole("button", { name: `Open ${name}'s account` }).click();
  await expect(page).toHaveURL(/\/home$/);
  await expect(homeHeading(page, name)).toBeVisible();
}

async function ensureLinkedThroughVisibleUi(mayaPage: Page, danielPage: Page) {
  await mayaPage.goto("/relationship");
  const linked = mayaPage.getByRole("heading", {
    name: "You and Daniel are linked.",
  });
  if (await linked.isVisible()) return;

  await expect(
    mayaPage.getByRole("heading", { name: "Invite Daniel to connect." }),
  ).toBeVisible();
  await mayaPage
    .getByLabel("Neutral relationship label")
    .fill("V1 true-chain partners");
  await mayaPage.getByRole("button", { name: "Create proposal" }).click();
  await mayaPage.getByRole("button", { name: "Confirm request" }).click();

  await danielPage.goto("/relationship");
  await expect(
    danielPage.getByRole("heading", { name: "Maya wants to connect." }),
  ).toBeVisible();
  await danielPage.getByRole("button", { name: "Confirm request" }).click();
  await expect(
    danielPage.getByRole("heading", { name: "You and Maya are linked." }),
  ).toBeVisible();
}

async function completeOwnerChain(
  page: Page,
  context: BrowserContext,
  options: Readonly<{
    owner: "Maya" | "Daniel";
    canary: string;
    exerciseOffline: boolean;
  }>,
): Promise<OwnerChain> {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const createdResponse = await context.request.post("/api/cases", {
    headers: {
      "Idempotency-Key": `v1f_${options.owner.toLowerCase()}_private_case`,
    },
    data: {
      privateTitle: `${options.owner} integrated private case`,
      neutralTopic: "A plan that changed",
      incidentPrompt: `${options.canary}: We agreed on dinner at seven, and the plan did not happen.`,
      desiredOutcome:
        "Separate the observed event from meaning and choose exact wording.",
      readiness: "ready_for_structure",
    },
  });
  expect(createdResponse.status()).toBe(200);
  const created = (await createdResponse.json()) as Readonly<{
    data: Readonly<{ id: string }>;
  }>;
  const caseId = created.data.id;
  await page.goto(`/cases/${caseId}/prepare`);

  await expect(page.getByLabel("What happened from your view?")).toHaveValue(
    new RegExp(options.canary),
  );
  await page.getByText("Structured review", { exact: true }).click();
  await page.getByRole("button", { name: "Generate suggestions" }).click();
  const items = page.getByLabel("Structured reflection items");
  await expect(items.locator("article")).toHaveCount(6);
  const observation = items.locator("article").filter({
    has: page.getByText("Observation", { exact: true }),
  });
  await observation.getByRole("button", { name: "Confirm" }).click();
  await expect(
    observation.getByText("confirmed", { exact: true }),
  ).toBeVisible();

  await page.getByText("Context Capsule", { exact: true }).click();
  const sourceRegion = page.getByRole("region", {
    name: "Choose confirmed sources",
  });
  const checkbox = sourceRegion.getByRole("checkbox");
  await expect(checkbox).not.toBeChecked();
  await expect(checkbox).toBeEnabled();
  await expect(
    page.getByRole("button", { name: "Ask AI to draft from 0 selected" }),
  ).toBeDisabled();
  await checkbox.press("Space");
  await expect(checkbox).toBeFocused();
  await expect(checkbox).toBeChecked();
  const draftButton = page.getByRole("button", {
    name: "Ask AI to draft from 1 selected",
  });
  await draftButton.click();

  const capsuleList = page.getByLabel("Context Capsules");
  const capsule = capsuleList.locator("article").first();
  await expect(capsule).toBeVisible();
  await capsule.getByRole("button", { name: "Edit wording or label" }).click();
  await expect(capsule.getByLabel("Exact wording")).toBeFocused();
  const capsuleText =
    `${options.owner}'s exact source-labeled perspective: ${"This wording remains readable, bounded, and deliberately reviewed. ".repeat(14)}`.trim();
  await capsule.getByLabel("Exact wording").fill(capsuleText);
  await capsule.getByLabel("Claim label").selectOption("perspective");
  await capsule.getByRole("button", { name: "Save as new version" }).click();
  await expect(capsule).toBeFocused();
  await expect(capsule.getByText("Version 2", { exact: true })).toBeVisible();

  const approveButton = capsule.getByRole("button", {
    name: "Approve this exact version",
  });
  await approveButton.focus();
  await page.keyboard.press("Enter");
  await expect(capsule).toBeFocused();
  await expect(
    page.getByText("1 source-approved", { exact: true }),
  ).toBeVisible();

  const withdrawButton = capsule.getByRole("button", {
    name: "Withdraw approval",
  });
  await withdrawButton.click();
  const confirmWithdrawal = capsule.getByRole("button", {
    name: "Confirm withdrawal",
  });
  await expect(confirmWithdrawal).toBeFocused();
  await capsule.getByRole("button", { name: "Keep approval" }).click();
  await expect(capsule).toBeFocused();

  const authoritative = await context.request.get(
    `/api/cases/${caseId}/capsules`,
  );
  expect(authoritative.status()).toBe(200);
  const review = (await authoritative.json()) as CapsuleReview;
  expect(review.data.eligibleCapsuleIds).toHaveLength(1);
  expect(review.data.capsules[0]).toMatchObject({
    version: 2,
    exactText: capsuleText,
    decisionState: "source_approved",
    eligibleForFutureCaseUse: true,
  });

  await page.setViewportSize({ width: 320, height: 720 });
  await page.evaluate(() => {
    document.documentElement.style.fontSize = "200%";
  });
  await expect(capsule.getByText(capsuleText, { exact: true })).toBeVisible();
  const horizontalLayout = await page.evaluate(() => {
    const measureDocumentWidth = () =>
      Math.max(document.body.scrollWidth, document.documentElement.scrollWidth);
    const activeElement =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    const activeBounds = activeElement?.getBoundingClientRect();
    const activeStyles = activeElement
      ? window.getComputedStyle(activeElement)
      : null;
    const initialScrollX = window.scrollX;
    window.scrollTo({ left: document.documentElement.scrollWidth, top: 0 });
    const maximumScrollX = window.scrollX;
    window.scrollTo({ left: initialScrollX, top: 0 });

    const pseudoSuspects = [...document.querySelectorAll<HTMLElement>("body *")]
      .flatMap((element) =>
        (["::before", "::after"] as const).map((pseudo) => {
          const styles = window.getComputedStyle(element, pseudo);
          return {
            element: `${element.tagName.toLowerCase()}${
              element.id ? `#${element.id}` : ""
            }`,
            pseudo,
            content: styles.content,
            display: styles.display,
            position: styles.position,
            width: styles.width,
            transform: styles.transform,
          };
        }),
      )
      .filter(
        ({ content, display }) =>
          display !== "none" && content !== "none" && content !== "normal",
      );

    const pseudoDiagnostic = document.createElement("style");
    pseudoDiagnostic.textContent =
      "*::before, *::after { display: none !important; }";
    document.head.append(pseudoDiagnostic);
    const widthWithoutPseudoElements = measureDocumentWidth();
    pseudoDiagnostic.remove();

    return {
      activeElement: activeElement && {
        element: activeElement.tagName.toLowerCase(),
        outline: activeStyles?.outline,
        outlineOffset: activeStyles?.outlineOffset,
        left: activeBounds && Math.round(activeBounds.left),
        right: activeBounds && Math.round(activeBounds.right),
      },
      bodyWidth: document.body.scrollWidth,
      bodyClientWidth: document.body.clientWidth,
      bodyBounds: {
        left: Math.round(document.body.getBoundingClientRect().left),
        right: Math.round(document.body.getBoundingClientRect().right),
        width: Math.round(document.body.getBoundingClientRect().width),
      },
      documentWidth: document.documentElement.scrollWidth,
      documentClientWidth: document.documentElement.clientWidth,
      viewportWidth: window.innerWidth,
      maximumScrollX,
      widthWithoutPseudoElements,
      pseudoSuspects,
      overflowingElements: [...document.querySelectorAll<HTMLElement>("body *")]
        .map((element) => {
          const bounds = element.getBoundingClientRect();
          return {
            element: `${element.tagName.toLowerCase()}${element.id ? `#${element.id}` : ""}${
              typeof element.className === "string" && element.className
                ? `.${element.className.trim().replaceAll(/\s+/g, ".")}`
                : ""
            }`,
            parent:
              element.parentElement &&
              `${element.parentElement.tagName.toLowerCase()}${
                typeof element.parentElement.className === "string" &&
                element.parentElement.className
                  ? `.${element.parentElement.className.trim().replaceAll(/\s+/g, ".")}`
                  : ""
              }`,
            text: element.textContent?.trim().slice(0, 80),
            left: Math.round(bounds.left),
            right: Math.round(bounds.right),
            width: Math.round(bounds.width),
          };
        })
        .filter(
          ({ left, right, width }) =>
            width > 1 && (left < -1 || right > window.innerWidth + 1),
        )
        .slice(0, 12),
    };
  });
  expect(
    horizontalLayout.documentWidth,
    `Horizontal overflow at 320px and 200% text resize: ${JSON.stringify(horizontalLayout)}`,
  ).toBeLessThanOrEqual(horizontalLayout.viewportWidth);
  const axe = await new AxeBuilder({ page }).analyze();
  expect(
    axe.violations.filter(
      (violation) =>
        violation.impact === "critical" || violation.impact === "serious",
    ),
  ).toEqual([]);

  return { caseId, canary: options.canary, capsuleText };
}

async function assertPartnerDenied(
  partnerContext: BrowserContext,
  partnerPage: Page,
  ownerChain: OwnerChain,
) {
  const denied = await partnerContext.request.get(
    `/api/cases/${ownerChain.caseId}/capsules`,
  );
  expect(denied.status()).toBe(404);
  await partnerPage.goto(`/cases/${ownerChain.caseId}/prepare`);
  await expect(
    partnerPage.getByText(ownerChain.canary, { exact: false }),
  ).toHaveCount(0);
  await expect(
    partnerPage.getByText(ownerChain.capsuleText, { exact: true }),
  ).toHaveCount(0);
}

test("[EMO-V1-TRUE-001][S01-S05][NFR-PRIV-001][NFR-A11Y-001] completes the role-swapped private-to-consent chain without browser leakage", async ({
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
    await ensureLinkedThroughVisibleUi(mayaPage, danielPage);

    const mayaChain = await completeOwnerChain(mayaPage, mayaContext, {
      owner: "Maya",
      canary: "MAYA_V1_TRUE_CHAIN_CANARY_001",
      exerciseOffline: true,
    });
    await assertPartnerDenied(danielContext, danielPage, mayaChain);

    const danielChain = await completeOwnerChain(danielPage, danielContext, {
      owner: "Daniel",
      canary: "DANIEL_V1_TRUE_CHAIN_CANARY_001",
      exerciseOffline: false,
    });
    await assertPartnerDenied(mayaContext, mayaPage, danielChain);

    const switchContext = await browser.newContext({ baseURL });
    const switchPage = await switchContext.newPage();
    try {
      await startSession(switchPage, "Maya");
      await switchPage.goto(`/cases/${mayaChain.caseId}/prepare`);
      await expect(
        switchPage.getByLabel("What happened from your view?"),
      ).toHaveValue(new RegExp(mayaChain.canary));
      const mayaCookie = (await switchContext.cookies()).find(
        (cookie) => cookie.name === "emorapy_session",
      );
      expect(mayaCookie?.value).toBeTruthy();

      await switchPage.goto("/home");
      // UX-010A (X1-05): account utilities and Sign out are in the account menu.
      await signOut(switchPage);
      await expect(switchPage).toHaveURL(/\/$/);
      expect(
        (await switchContext.cookies()).filter(
          (cookie) => cookie.name === "emorapy_session",
        ),
      ).toHaveLength(0);

      await switchPage.goto("/local/session");
      await switchPage
        .getByRole("button", { name: "Open Daniel's account" })
        .click();
      await expect(switchPage).toHaveURL(/\/home$/);
      const danielCookie = (await switchContext.cookies()).find(
        (cookie) => cookie.name === "emorapy_session",
      );
      expect(danielCookie?.value).toBeTruthy();
      expect(danielCookie?.value).not.toBe(mayaCookie?.value);
      expect(
        await switchPage.evaluate(async () => ({
          localStorage: window.localStorage.length,
          sessionStorage: window.sessionStorage.length,
          cacheStorage: (await window.caches.keys()).length,
          indexedDatabases:
            typeof indexedDB.databases === "function"
              ? (await indexedDB.databases()).length
              : 0,
          serviceWorkers: (await navigator.serviceWorker.getRegistrations())
            .length,
        })),
      ).toEqual({
        localStorage: 0,
        sessionStorage: 0,
        cacheStorage: 0,
        indexedDatabases: 0,
        serviceWorkers: 0,
      });

      await switchPage.goto(`/cases/${mayaChain.caseId}/prepare`);
      await expect(
        switchPage.getByText(mayaChain.canary, { exact: false }),
      ).toHaveCount(0);
      await expect(
        switchPage.getByText(mayaChain.capsuleText, { exact: true }),
      ).toHaveCount(0);
    } finally {
      await switchContext.close();
    }
  } finally {
    await mayaContext.close();
    await danielContext.close();
  }
});
