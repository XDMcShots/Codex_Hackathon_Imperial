import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Locator } from "@playwright/test";

import type { SharedLongHistoryCharterReadModel } from "@/shared/contracts/shared-long-history";
import { createActiveRoom, startSession } from "./support/active-room";
import { openDetailsPath } from "./support/details-card";

type Envelope<T> = Readonly<{ data: T }>;
type SharedLongHistoryCharter = NonNullable<
  SharedLongHistoryCharterReadModel["currentCharter"]
>;

const englishMonths = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
] as const;

function expectedEnglishUtcLongDateShortTime(value: string) {
  const date = new Date(value);
  const month = englishMonths[date.getUTCMonth()];
  if (!month || Number.isNaN(date.getTime())) {
    throw new Error("Expected a valid UTC charter date.");
  }
  const hours = String(date.getUTCHours()).padStart(2, "0");
  const minutes = String(date.getUTCMinutes()).padStart(2, "0");
  return `${date.getUTCDate()} ${month} ${date.getUTCFullYear()} at ${hours}:${minutes} UTC`;
}

async function expectCharterDates(
  panel: Locator,
  charter: SharedLongHistoryCharter,
) {
  if (!charter.reviewAt) {
    throw new Error("Expected the proposed charter to include a review time.");
  }

  const times = panel.locator("time");
  await expect(times).toHaveCount(2);
  const expires = times.nth(0);
  await expect(expires).toHaveAttribute("datetime", charter.expiresAt);
  await expect(expires).toHaveText(
    expectedEnglishUtcLongDateShortTime(charter.expiresAt),
  );

  const review = times.nth(1);
  await expect(review).toHaveAttribute("datetime", charter.reviewAt);
  await expect(review).toHaveText(
    expectedEnglishUtcLongDateShortTime(charter.reviewAt),
  );
  const reviewRow = panel.locator("p").filter({ hasText: /^Review:/ });
  if (charter.reviewDue) {
    await expect(reviewRow).toContainText("(due)");
  } else {
    await expect(reviewRow).not.toContainText("(due)");
  }
}

test("[EMO-ACTIVE-046][EMO-CTX-SHR-HISTORY-022..028][NFR-A11Y-001] renders exact authority dates in stable UTC across participant locales", async ({
  baseURL,
  browser,
}) => {
  test.setTimeout(90_000);
  if (!baseURL) throw new Error("Playwright base URL is required.");
  const identity = `ctx004b3_browser_${Date.now()}`;
  const mayaContext = await browser.newContext({
    baseURL,
    locale: "zh-HK",
    timezoneId: "Asia/Hong_Kong",
  });
  const danielContext = await browser.newContext({
    baseURL,
    locale: "fr-FR",
    timezoneId: "America/Los_Angeles",
  });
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
      openDetailsPath(mayaPage, "Context & AI settings", "Shared long history"),
      openDetailsPath(
        danielPage,
        "Context & AI settings",
        "Shared long history",
      ),
    ]);

    const mayaHistory = mayaPage.getByLabel("Shared long-history authority");
    await expect(mayaHistory).toContainText("Private sources");
    const [proposalResponse] = await Promise.all([
      mayaPage.waitForResponse((response) => {
        const request = response.request();
        return (
          request.method() === "POST" &&
          new URL(response.url()).pathname.endsWith("/long-history-charters")
        );
      }),
      mayaHistory
        .getByRole("button", { name: "Propose future shared history" })
        .click(),
    ]);
    expect(proposalResponse.status()).toBe(200);
    const proposal =
      (await proposalResponse.json()) as Envelope<SharedLongHistoryCharterReadModel>;
    const proposedCharter = proposal.data.currentCharter;
    if (!proposedCharter) {
      throw new Error("Expected the proposal response to include its charter.");
    }
    await expect(mayaHistory).toContainText("Status: pending");
    await expect(mayaHistory).toContainText("after both participants approve");
    await expectCharterDates(mayaHistory, proposedCharter);
    await mayaHistory
      .getByRole("button", { name: "Approve exact proposal" })
      .click();

    await danielPage.reload();
    await openDetailsPath(
      danielPage,
      "Context & AI settings",
      "Shared long history",
    );
    const danielHistory = danielPage.getByLabel(
      "Shared long-history authority",
    );
    await expect(danielHistory).toContainText("Status: pending");
    await expectCharterDates(danielHistory, proposedCharter);
    expect(await danielHistory.locator("time").allTextContents()).toEqual(
      await mayaHistory.locator("time").allTextContents(),
    );
    await danielHistory
      .getByRole("button", { name: "Approve exact proposal" })
      .click();
    await expect(danielHistory).toContainText("Status: effective");

    const sourceText = "Please answer this exact point, not a nearby one.";
    await mayaPage.getByLabel("Message the room").fill(sourceText);
    await mayaPage.getByRole("button", { name: "Send message" }).click();
    const sourceMessage = danielPage.locator("article").filter({
      hasText: sourceText,
    });
    await expect(sourceMessage).toBeVisible();
    await sourceMessage
      .getByRole("button", { name: "Reply to Maya with exact context" })
      .click();
    await expect(
      danielPage.getByText(`Replying to Maya`, { exact: false }),
    ).toBeVisible();

    const replyText = "I am answering the exact point you selected.";
    await danielPage.getByLabel("Message the room").fill(replyText);
    await danielPage.getByRole("button", { name: "Send message" }).click();
    const replyMessage = mayaPage
      .locator("article")
      .filter({ hasText: replyText });
    await expect(replyMessage).toContainText("Replying to exact message");
    await expect(replyMessage).toContainText(sourceText);

    await danielHistory
      .getByRole("button", { name: "Withdraw shared long history" })
      .click();
    await expect(danielHistory).toContainText("Status: withdrawn");

    const accessibility = await new AxeBuilder({ page: mayaPage })
      .exclude("[data-testid='third-party']")
      .analyze();
    expect(accessibility.violations).toEqual([]);
  } finally {
    await Promise.all([mayaContext.close(), danielContext.close()]);
  }
});
