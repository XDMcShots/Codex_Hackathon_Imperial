import { expect, test } from "@playwright/test";

import { createActiveRoom, startSession } from "./support/active-room";
import { openDetailsPath } from "./support/details-card";

const condition = "A Repair Plan can start after you both agree on something";

test("[EMO-TASK-UX-010][RM-01][RPL-01] a Room without a Repair Plan says how one starts", async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(120_000);
  if (!baseURL) throw new Error("An isolated loopback test URL is required.");
  const maya = await browser.newContext({ baseURL });
  const daniel = await browser.newContext({ baseURL });
  try {
    const page = await maya.newPage();
    await Promise.all([
      startSession(page, "Maya"),
      startSession(await daniel.newPage(), "Daniel"),
    ]);
    const { caseId } = await createActiveRoom(
      maya,
      daniel,
      `ux010a2-${Date.now()}`,
    );

    await page.goto(`/cases/${caseId}/room`);
    const card = await openDetailsPath(page, "Repair Plan");
    await expect(card.getByText("No Repair Plan yet")).toBeVisible();
    await expect(card.getByText(condition, { exact: false })).toBeVisible();
    await expect(
      card.getByRole("link", { name: "Open Repair Plan" }),
    ).toHaveCount(0);

    await page.goto(`/cases/${caseId}/repair-plan`);
    await expect(page.getByText("No Repair Plan yet").first()).toBeVisible();
    await expect(
      page.getByText(condition, { exact: false }).first(),
    ).toBeVisible();
    await expect(
      page.getByText(
        "No private answer from either of you is holding it back.",
      ),
    ).toBeVisible();
    await expect(
      page.getByText("resolve the shared Agreement stage", { exact: false }),
    ).toHaveCount(0);
  } finally {
    await Promise.all([maya.close(), daniel.close()]);
  }
});

test("[EMO-TASK-UX-010][R-01][X1-06] an empty Repair hub says how a Repair Plan starts", async ({
  page,
}) => {
  await startSession(page, "Maya");
  await page.goto("/plans");
  const empty = page.locator("section[aria-labelledby='empty-title']");
  // The shared browser namespace may already hold plans from earlier specs.
  test.skip(
    !(await empty.isVisible()),
    "Maya has current Repair items in this namespace.",
  );
  await expect(empty.getByText("No Repair Plan yet.")).toBeVisible();
  await expect(
    empty.getByText("after you both agree on something there", {
      exact: false,
    }),
  ).toBeVisible();
  await expect(page.getByText("No shared next step yet.")).toHaveCount(0);
});
