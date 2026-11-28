import { expect, test } from "@playwright/test";

import { startSession } from "./support/active-room";

const filterMessages = {
  All: "No conversations yet.",
  "Only you": "No private conversations yet.",
  Shared: "No shared Rooms yet.",
  Archived: "Nothing archived.",
} as const;

// The suite shares one fixture namespace, so every check here holds whether
// or not earlier specs left plans or conversations behind.
test("[EMO-TASK-UX-009][X3-09][R-02][R-03][C-10] destination empty states are plain and reachable", async ({
  page,
}) => {
  await startSession(page, "Maya");

  await page.goto("/plans");
  for (const term of [
    "Go to Rooms",
    "existing Room process",
    "safe overview",
    "Active describes the Plan record",
  ]) {
    await expect(page.getByText(term, { exact: false })).toHaveCount(0);
  }
  // UX-010A2 (R-01): the empty heading names the start condition when Repair
  // co-design is disabled, as in this default lane.
  if (await page.locator("#empty-title").isVisible()) {
    await expect(
      page.getByRole("link", { name: "Go to Home" }),
    ).toHaveAttribute("href", "/home");
  }

  await page.goto("/chats");
  const history = page.getByRole("navigation", {
    name: "Conversation history",
  });
  for (const [label, message] of Object.entries(filterMessages)) {
    await history.getByRole("button", { name: label, exact: true }).click();
    await expect(
      page.getByText("No loaded conversations", { exact: false }),
    ).toHaveCount(0);
    if ((await history.locator("ul > li").count()) === 0) {
      await expect(history.getByRole("status")).toHaveText(message);
    }
  }
  await history.getByRole("button", { name: "All", exact: true }).click();
});
