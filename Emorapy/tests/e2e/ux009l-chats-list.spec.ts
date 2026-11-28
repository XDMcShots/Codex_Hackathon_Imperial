import { expect, test } from "@playwright/test";

import { createActiveRoom, startSession } from "./support/active-room";

test("[EMO-TASK-UX-009][C-01][C-03][C-05][C-06][C-08] Chats is one full-width list with the same rules as the rail", async ({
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
    await createActiveRoom(maya, daniel, `ux009l-${Date.now()}`);

    await page.goto("/chats");
    for (const removed of [
      "A little room to continue.",
      "New private conversation",
      "Private message previews",
      "Find your private conversations",
    ]) {
      await expect(page.getByText(removed, { exact: false })).toHaveCount(0);
    }
    await expect(page.getByRole("link", { name: "New chat" })).toHaveCount(1);
    const history = page.getByRole("navigation", {
      name: "Conversation history",
    });
    const listBox = (await history.boundingBox())!;
    const mainBox = (await page.locator("main").boundingBox())!;
    expect(listBox.width / mainBox.width).toBeGreaterThan(0.9);
    for (const label of ["All", "Only you", "Shared", "Archived"]) {
      await expect(
        history.getByRole("button", { name: label, exact: true }),
      ).toBeVisible();
    }

    const roomRow = history
      .getByRole("listitem")
      .filter({ hasText: "A plan that changed" })
      .first();
    await expect(roomRow.getByText("Room active")).toHaveCount(0);
    await roomRow.getByText("More").click();
    await expect(
      roomRow.getByRole("button", { name: "Archive for me" }),
    ).toBeVisible();
    await expect(roomRow.getByText("Only your list changes.")).toBeVisible();
  } finally {
    await Promise.all([maya.close(), daniel.close()]);
  }
});
