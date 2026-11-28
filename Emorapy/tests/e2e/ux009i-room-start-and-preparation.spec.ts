import { expect, test } from "@playwright/test";

import { createActiveRoom, startSession } from "./support/active-room";

test("[EMO-TASK-UX-009][CN-02][PR-01][PR-05][PR-07][PR-08] starting a Room and preparing privately read plainly", async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(120_000);
  if (!baseURL) throw new Error("An isolated loopback test URL is required.");
  const maya = await browser.newContext({ baseURL });
  const daniel = await browser.newContext({ baseURL });
  try {
    const mayaPage = await maya.newPage();
    const danielPage = await daniel.newPage();
    await Promise.all([
      startSession(mayaPage, "Maya"),
      startSession(danielPage, "Daniel"),
    ]);
    const { caseId } = await createActiveRoom(
      maya,
      daniel,
      `ux009i-${Date.now()}`,
    );

    await mayaPage.goto("/cases/new");
    const topics = mayaPage.getByRole("radiogroup", { name: "Neutral topic" });
    await expect(topics.getByRole("radio")).toHaveCount(6);
    await expect(
      mayaPage.getByText("Your partner sees only this topic", { exact: false }),
    ).toBeVisible();
    await expect(
      mayaPage.getByText("server-owned", { exact: false }),
    ).toHaveCount(0);

    await danielPage.goto(`/cases/${caseId}/prepare`);
    await expect(
      danielPage.getByRole("heading", {
        level: 1,
        name: "Prepare privately while the Room stays open.",
      }),
    ).toBeVisible();
    await expect(
      danielPage.getByRole("radiogroup", { name: "Neutral topic" }),
    ).toHaveCount(0);
    await expect(
      danielPage.getByRole("combobox", { name: "Neutral topic" }),
    ).toHaveCount(0);
    await expect(
      danielPage.getByText("A plan that changed").first(),
    ).toBeVisible();
    await expect(
      danielPage.getByText("Only you see this title.", { exact: true }),
    ).toBeVisible();
    // Context Capsule versions stay until its naming decision (PR-02).
    const preparation = danielPage.locator(
      "section[aria-labelledby='preparation-title']",
    );
    await expect(preparation.locator("form").getByText(/version/i)).toHaveCount(
      0,
    );
    const capsulePanel = preparation
      .locator("details")
      .filter({ hasText: "Context Capsule" });
    expect(await preparation.getByText(/Version \d/).count()).toBe(
      await capsulePanel.getByText(/Version \d/).count(),
    );
    await expect(danielPage.getByText(/case version/i)).toHaveCount(0);

    await danielPage
      .getByRole("button", { name: "Save private draft" })
      .click();
    await expect(
      danielPage.getByText("Saved privately.", { exact: true }),
    ).toBeVisible();
  } finally {
    await Promise.all([maya.close(), daniel.close()]);
  }
});
