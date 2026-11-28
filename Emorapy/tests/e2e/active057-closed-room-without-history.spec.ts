import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

import { createActiveRoom, startSession } from "./support/active-room";
import { openDetailsPath } from "./support/details-card";

test("[EMO-ACTIVE-057] both participants can leave an unavailable Room without seeing its history", async ({
  baseURL,
  browser,
}) => {
  test.setTimeout(120_000);
  if (!baseURL) throw new Error("An isolated loopback test URL is required.");
  const maya = await browser.newContext({ baseURL });
  const daniel = await browser.newContext({
    baseURL,
    viewport: { width: 320, height: 720 },
  });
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
      `active057-${Date.now()}`,
    );
    const initial = await maya.request.get(`/api/cases/${caseId}/room`);
    expect(initial.status()).toBe(200);
    const roomId: string = (await initial.json()).data.roomId;

    await mayaPage.goto(`/rooms/${roomId}`);
    await openDetailsPath(
      mayaPage,
      "Room settings",
      "Pause, close, or unlink",
      "Close this shared case",
    );
    await mayaPage.getByRole("button", { name: "Close shared case" }).click();
    const closeResponse = mayaPage.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response.url().endsWith(`/api/cases/${caseId}/closure`),
    );
    await mayaPage
      .getByRole("button", { name: "Close for both of us" })
      .click();
    expect((await closeResponse).status()).toBe(200);

    for (const [context, page] of [
      [maya, mayaPage],
      [daniel, danielPage],
    ] as const) {
      // No message alone is not enough: a Room event also counts as activity.
      // Require the actual actor-scoped service denial before checking the UI.
      const room = await context.request.get(`/api/cases/${caseId}/room`);
      expect(room.ok()).toBe(false);
      expect((await room.json()).error.code).toBe("case_closed");

      for (const path of [
        `/rooms/${roomId}`,
        `/cases/${caseId}/room`,
        `/cases/${caseId}/repair-plan`,
      ]) {
        await page.goto(path);
        await expect(
          page.getByRole("heading", { name: "This Room is unavailable." }),
        ).toBeVisible();
        await expect(
          page.getByRole("link", { name: "Return to chats" }),
        ).toHaveAttribute("href", "/chats");
        await expect(page.locator("main")).not.toContainText(
          /MAYA_PRIVATE_V5A_SETUP_CANARY|DANIEL_PRIVATE_V5A_SETUP_CANARY/,
        );
        await expect(page.getByText("This page couldn't load")).toHaveCount(0);
      }
    }
    expect(
      await danielPage.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth,
      ),
    ).toBeLessThanOrEqual(1);
    const accessibility = await new AxeBuilder({ page: danielPage })
      .include("main")
      .analyze();
    expect(accessibility.violations).toEqual([]);
  } finally {
    await Promise.all([maya.close(), daniel.close()]);
  }
});
