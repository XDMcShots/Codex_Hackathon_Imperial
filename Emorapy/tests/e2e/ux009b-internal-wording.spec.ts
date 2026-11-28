import { expect, test, type Page } from "@playwright/test";

import { createActiveRoom, startSession } from "./support/active-room";
import { openDetailsPath } from "./support/details-card";

const rawStateValues = new Set([
  "sent",
  "joined",
  "declined",
  "expired",
  "withdrawn",
  "linked",
  "paused",
  "present",
  "absent",
  "active",
]);

async function expectNoRawDefinitionValues(page: Page) {
  const values = await page.locator("main dd").allInnerTexts();
  expect(values.filter((value) => rawStateValues.has(value.trim()))).toEqual(
    [],
  );
}

test("[EMO-TASK-UX-009][IV-01][IV-02][RL-04][RL-05][RPL-02][CL-03][CL-04] authenticated pages describe state without internal values", async ({
  baseURL,
  browser,
}) => {
  test.setTimeout(120_000);
  if (!baseURL) throw new Error("Playwright base URL is required.");
  const identity = `ux009b_wording_${Date.now()}`;
  const maya = await browser.newContext({ baseURL });
  const daniel = await browser.newContext({ baseURL });
  try {
    const mayaPage = await maya.newPage();
    const danielPage = await daniel.newPage();
    await Promise.all([
      startSession(mayaPage, "Maya"),
      startSession(danielPage, "Daniel"),
    ]);
    const { caseId } = await createActiveRoom(maya, daniel, identity);

    await mayaPage.goto(`/cases/${caseId}/invite`);
    await expect(
      mayaPage.getByRole("heading", { name: "Daniel joined the Room." }),
    ).toBeVisible();
    await expectNoRawDefinitionValues(mayaPage);
    await expect(mayaPage.getByText("Relationship activity")).toHaveCount(0);
    await mayaPage.getByRole("link", { name: "Open Room" }).click();
    await expect(mayaPage).toHaveURL(/\/rooms\/[0-9a-f-]{36}$/);

    await mayaPage.goto("/relationship");
    await expect(
      mayaPage.getByRole("heading", { name: "You and Daniel are linked." }),
    ).toBeVisible();
    await expectNoRawDefinitionValues(mayaPage);
    const connection = mayaPage.locator("main details").filter({
      hasText: "Connection",
    });
    await expect(connection.locator("summary")).toContainText("Linked");
    await expect(connection.locator("summary")).not.toContainText(/v\d/);
    await expect(mayaPage.getByText("Authority", { exact: true })).toHaveCount(
      0,
    );

    await mayaPage.goto(`/cases/${caseId}/repair-plan`);
    await expect(
      mayaPage.getByText("Your choices here are private"),
    ).toBeVisible();
    await expect(mayaPage.locator("body")).not.toContainText("Actor-relative");
    await expect(mayaPage.locator("body")).not.toContainText(
      "Private controls for",
    );

    await mayaPage.goto(`/cases/${caseId}/room`);
    await openDetailsPath(
      mayaPage,
      "Room settings",
      "Pause, close, or unlink",
      "Close this shared case",
    );
    await mayaPage.getByRole("button", { name: "Close shared case" }).click();
    await mayaPage
      .getByRole("button", { name: "Close for both of us" })
      .click();
    await mayaPage.getByRole("link", { name: /^Reload room$/i }).click();
    await expect(
      mayaPage.getByRole("heading", { name: "This Room is unavailable." }),
    ).toBeVisible();
    await mayaPage.goto(`/cases/${caseId}/closure`);
    await expect(
      mayaPage.getByRole("button", { name: "Export unavailable" }),
    ).toBeDisabled();
    await mayaPage.goto(`/cases/${caseId}/closure`);
    await expect(
      mayaPage.getByRole("heading", { name: "What this Room left behind" }),
    ).toBeVisible();
    await expect(
      mayaPage.getByText("Your conversation history stays readable."),
    ).toBeVisible();
    await expect(mayaPage.locator("body")).not.toContainText(
      /Permission-filtered|Closure v\d/i,
    );
    await expectNoRawDefinitionValues(mayaPage);
  } finally {
    await maya.close();
    await daniel.close();
  }
});

test("[EMO-TASK-UX-009][M-01][M-05][M-08] context registry speaks plainly about empty lists", async ({
  page,
}) => {
  await startSession(page, "Daniel");
  await page.goto("/memory");
  const longHistory = page
    .locator("main details")
    .filter({ hasText: "Shared long-history permissions" });
  await longHistory.locator("summary").click();
  await expect(longHistory).toContainText(
    "Whether each active Room may use its earlier messages.",
  );
  await expect(page.locator("main")).not.toContainText(
    /verified class|Other retained data may exist|Verified for this list/,
  );
});
