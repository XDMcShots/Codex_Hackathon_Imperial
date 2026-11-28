import { expect, test } from "@playwright/test";

import {
  createActiveRoom,
  enableMention,
  startSession,
} from "./support/active-room";

test("[EMO-TASK-UX-009][RM-08][RM-09][PR-03] Room status and tools never send a person in a circle", async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(120_000);
  if (!baseURL) throw new Error("An isolated loopback test URL is required.");
  const maya = await browser.newContext({
    baseURL,
    viewport: { width: 1280, height: 900 },
  });
  const daniel = await browser.newContext({ baseURL });
  try {
    const page = await maya.newPage();
    await Promise.all([
      startSession(page, "Maya"),
      startSession(await daniel.newPage(), "Daniel"),
    ]);
    const identity = `ux009p-${Date.now()}`;
    const { caseId } = await createActiveRoom(maya, daniel, identity);
    await enableMention(maya, daniel, caseId, identity);
    const roomId: string = (
      await (await maya.request.get(`/api/cases/${caseId}/room`)).json()
    ).data.roomId;
    await page.goto(`/rooms/${roomId}`);

    // The Emorapy status is a readable chip with the Emorapy mark.
    const status = page.locator("[data-emorapy-status]");
    await expect(status).toHaveText("Emorapy on request");
    await expect(status.locator("svg")).toHaveCount(1);
    const fontSize = await status.evaluate((element) =>
      Number.parseFloat(getComputedStyle(element).fontSize),
    );
    expect(fontSize).toBeGreaterThanOrEqual(13);

    // Private preparation is the first Work together row.
    await page.getByRole("button", { name: "Open Room tools" }).click();
    const work = page.locator("#mobile-room-support-work-panel");
    const prepare = work.getByRole("link", { name: /Prepare privately/ });
    await expect(prepare).toBeVisible();
    await expect(prepare).toHaveAttribute("href", `/cases/${caseId}/prepare`);

    // An empty Shared summary opens the Context tab instead of naming it.
    await work.getByText("Shared summary", { exact: true }).click();
    await expect(work.getByText("No shared summary yet.")).toBeVisible();
    await expect(
      work.getByText("You can prepare one under Context", { exact: false }),
    ).toHaveCount(0);
    await work
      .getByRole("button", { name: "Open Emorapy in this Room" })
      .click();
    await expect(
      page.getByRole("tab", { name: "Context", exact: true }),
    ).toHaveAttribute("aria-selected", "true");
  } finally {
    await Promise.all([maya.close(), daniel.close()]);
  }
});
