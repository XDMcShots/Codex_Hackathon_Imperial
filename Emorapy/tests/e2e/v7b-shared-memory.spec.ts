import AxeBuilder from "@axe-core/playwright";
import { expect, type Page } from "@playwright/test";

import { startSession } from "./support/active-room";
import { openDetailsPath } from "./support/details-card";
import { test } from "./support/isolated-fictional-app";
import {
  openNoPlanOutcome,
  submitEligibleOutcome,
} from "./support/outcome-path";

type Envelope<T> = Readonly<{ data: T }>;

async function openSharedMemory(page: Page) {
  await expect(page.locator('[role="status"][data-state="live"]')).toHaveCount(
    1,
  );
  await openDetailsPath(page, "Context & AI settings");
  const memoryCard = page.getByTestId("shared-memory-panel");
  const supportPanel = memoryCard.locator("xpath=..");
  if ((await supportPanel.getAttribute("open")) === null) {
    await supportPanel.locator(":scope > summary").click();
  }
  return memoryCard;
}

test("[EMO-OUT-MEMORY-001..005][S14][NFR-PRIV-001][NFR-A11Y-001] keeps shared-memory decisions exact and inline", async ({
  baseURL,
  browser,
}) => {
  test.setTimeout(90_000);
  if (!baseURL) throw new Error("Playwright base URL is required.");
  const identity = `v7b_shared_memory_${Date.now()}`;
  const mayaContext = await browser.newContext({ baseURL });
  const danielContext = await browser.newContext({ baseURL });
  const mayaPage = await mayaContext.newPage();
  const danielPage = await danielContext.newPage();

  try {
    await Promise.all([
      startSession(mayaPage, "Maya"),
      startSession(danielPage, "Daniel"),
    ]);
    const caseId = await openNoPlanOutcome(
      mayaContext,
      danielContext,
      identity,
    );

    await mayaPage.bringToFront();
    await mayaPage.goto(`/cases/${caseId}/outcome`);
    await submitEligibleOutcome(
      mayaPage,
      "MAYA_BROWSER_SHARED_MEMORY_PRIVATE_CANARY",
    );
    await mayaPage
      .getByRole("button", { name: "Draft a private memory note" })
      .click();
    await expect(
      mayaPage.getByRole("heading", {
        name: "Sharing requires a new exact decision.",
      }),
    ).toBeVisible();
    await mayaPage
      .getByRole("button", { name: "Review exact shared effect" })
      .click();
    await expect(
      mayaPage.getByLabel("Exact wording under private review"),
    ).toBeVisible();
    await mayaPage
      .getByLabel("Exact wording under private review")
      .fill("I need a clear update when a shared plan changes.");
    await mayaPage.getByRole("button", { name: "Save shared wording" }).click();
    await expect(
      mayaPage.getByText(
        "The exact wording was saved as a new private, unapproved version.",
        { exact: true },
      ),
    ).toBeVisible();
    await mayaPage
      .getByRole("button", { name: "Approve exact shared effect" })
      .click();
    await expect(
      mayaPage.getByText("Current proposal status: active.", {
        exact: false,
      }),
    ).toBeVisible();

    await expect
      .poll(async () => {
        const response = await danielContext.request.get(
          `/api/cases/${caseId}/shared-memory`,
        );
        if (!response.ok()) return false;
        const current = (await response.json()) as Envelope<{
          shared: { items: Array<{ exactText: string }> };
        }>;
        return current.data.shared.items.some(
          (item) =>
            item.exactText ===
            "I need a clear update when a shared plan changes.",
        );
      })
      .toBe(true);

    await danielPage.bringToFront();
    await danielPage.goto(`/cases/${caseId}/room`);
    const memoryCard = await openSharedMemory(danielPage);
    await expect(memoryCard).toBeVisible();
    await memoryCard.locator(":scope > summary").click();
    await expect(
      danielPage.getByText(
        "I need a clear update when a shared plan changes.",
        { exact: true },
      ),
    ).toBeVisible();
    await expect(danielPage.locator("body")).not.toContainText(
      "MAYA_BROWSER_SHARED_MEMORY_PRIVATE_CANARY",
    );
    const disputed = danielPage.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        /\/shared-memory\/proposals\/[^/]+\/decisions$/.test(
          new URL(response.url()).pathname,
        ),
    );
    await danielPage.getByRole("button", { name: "Mark as disputed" }).click();
    expect((await disputed).status()).toBe(200);
    await danielPage.reload();
    await openSharedMemory(danielPage);
    await memoryCard.locator(":scope > summary").click();
    await expect(
      danielPage.getByText("Source perspective", { exact: true }),
    ).toBeVisible();
    await expect(
      // UX-009P (X2-04): status and acknowledgment read as plain labels.
      danielPage.getByText(/Case perspective .* Disputed .* expires/),
    ).toBeVisible();

    const roomAfterDecision = await danielContext.request.get(
      `/api/cases/${caseId}/room`,
    );
    const currentRoom = (await roomAfterDecision.json()) as Envelope<{
      roomVersion: number;
      charter: { version: number };
      sharedFrame: null;
    }>;
    expect(currentRoom.data.sharedFrame).toBeNull();
    const frameResponse = await danielContext.request.post(
      `/api/cases/${caseId}/frames/runs`,
      {
        headers: { "Idempotency-Key": `${identity}_memory_frame` },
        data: {
          expectedRoomVersion: currentRoom.data.roomVersion,
          expectedCharterVersion: currentRoom.data.charter.version,
        },
      },
    );
    expect(frameResponse.status()).toBe(200);
    const frame = (await frameResponse.json()) as Envelope<{
      frame: {
        memorySources: readonly {
          text: string;
          authority: string;
        }[];
      };
    }>;
    expect(frame.data.frame.memorySources).toMatchObject([
      {
        text: "I need a clear update when a shared plan changes.",
        authority: "shared_perspective",
      },
    ]);

    await danielPage.reload();
    // A frame backed by memory stays held until the fresh memory read completes.
    await expect(
      danielPage.getByRole("button", {
        name: "Open shared summary",
        exact: true,
      }),
    ).toBeVisible();
    await openSharedMemory(danielPage);
    await memoryCard.locator(":scope > summary").click();
    const withdrawn = danielPage.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        /\/shared-memory\/items\/[^/]+\/withdraw$/.test(
          new URL(response.url()).pathname,
        ),
    );
    await danielPage
      .getByRole("button", { name: "Withdraw future use" })
      .click();
    expect((await withdrawn).status()).toBe(200);
    await expect(
      danielPage
        .getByText("Shared memory is unavailable until you reload this Room.", {
          exact: false,
        })
        .or(danielPage.getByText("Withdrawn", { exact: true })),
    ).toBeVisible();
    await danielPage.reload();
    await openSharedMemory(danielPage);
    await memoryCard.locator(":scope > summary").click();
    await expect(
      danielPage.getByText("Withdrawn", { exact: true }),
    ).toBeVisible();

    await danielPage.setViewportSize({ width: 320, height: 720 });
    expect(
      await danielPage.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth,
      ),
    ).toBeLessThanOrEqual(1);
    const accessibility = await new AxeBuilder({ page: danielPage })
      .include('[data-testid="shared-memory-panel"]')
      .analyze();
    expect(accessibility.violations).toEqual([]);
  } finally {
    await mayaContext.close();
    await danielContext.close();
  }
});
